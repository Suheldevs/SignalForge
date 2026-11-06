/** One entry point for every AI step: OpenAI (primary) → Gemini (fallback).
 *
 *  Callers describe the answer with the Gemini-style schema they already use
 *  ({ type: "OBJECT", nullable, ... }); toJsonSchema() converts it to the strict
 *  JSON Schema OpenAI's structured outputs require. Requests are sent with
 *  store: false — lead and contact data is not retained by the provider.
 */
import type { Env } from "../env";
import { callGeminiJson, GeminiError, hasGemini, type GeminiCall } from "./gemini";

export const DEFAULT_OPENAI_MODEL = "gpt-6-luna";
const OPENAI_URL = "https://api.openai.com/v1/responses";

export function hasOpenAI(env: Env): boolean {
  return !!env.OPENAI_API_KEY?.trim();
}
export function hasLlm(env: Env): boolean {
  return hasOpenAI(env) || hasGemini(env);
}
export function llmLabel(env: Env): string {
  const primary = hasOpenAI(env) ? env.OPENAI_MODEL?.trim() || DEFAULT_OPENAI_MODEL : null;
  const backup = hasGemini(env) ? env.GEMINI_MODEL?.trim() || "gemini" : null;
  return [primary, backup].filter(Boolean).join(" → ") || "not configured";
}

type GSchema = { type?: string; nullable?: boolean; enum?: string[]; items?: GSchema; properties?: Record<string, GSchema>; required?: string[] };

/** Gemini-style schema → OpenAI strict JSON Schema. Strict mode needs every
 *  property listed in `required`, so optional ones become nullable instead. */
export function toJsonSchema(s: GSchema, forceNullable = false): Record<string, unknown> {
  const nullable = !!s.nullable || forceNullable;
  const t = (s.type ?? "STRING").toLowerCase();
  const typed = (base: string) => (nullable ? [base, "null"] : base);
  if (t === "object") {
    const props = s.properties ?? {};
    const req = new Set(s.required ?? Object.keys(props));
    return {
      type: typed("object"),
      additionalProperties: false,
      properties: Object.fromEntries(Object.entries(props).map(([k, v]) => [k, toJsonSchema(v, !req.has(k))])),
      required: Object.keys(props),
    };
  }
  if (t === "array") return { type: typed("array"), items: toJsonSchema(s.items ?? { type: "STRING" }) };
  const out: Record<string, unknown> = { type: typed(t === "integer" ? "integer" : t) };
  if (s.enum) out.enum = nullable ? [...s.enum, null] : s.enum;
  return out;
}

async function callOpenAI<T>(env: Env, call: GeminiCall): Promise<{ data: T; model: string }> {
  const model = env.OPENAI_MODEL?.trim() || DEFAULT_OPENAI_MODEL;
  const body: Record<string, unknown> = {
    model,
    store: false,
    input: [
      ...(call.system ? [{ role: "system", content: call.system }] : []),
      { role: "user", content: call.prompt },
    ],
    max_output_tokens: Math.max(1024, call.maxOutputTokens ?? 2048) * 2, // reasoning tokens count too
  };
  body.text = call.schema
    ? { format: { type: "json_schema", name: "answer", strict: true, schema: toJsonSchema(call.schema as GSchema) } }
    : { format: { type: "json_object" } };

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), call.timeoutMs ?? 50_000);
  let res: Response;
  try {
    res = await fetch(OPENAI_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${env.OPENAI_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: ctl.signal,
    });
  } catch (e) {
    throw new GeminiError(e instanceof Error && e.name === "AbortError" ? "OpenAI timed out" : "Could not reach OpenAI", 504, true);
  } finally {
    clearTimeout(timer);
  }
  const d = (await res.json().catch(() => ({}))) as {
    status?: string;
    error?: { message?: string } | null;
    incomplete_details?: { reason?: string } | null;
    output?: { type: string; content?: { type: string; text?: string; refusal?: string }[] }[];
  };
  if (!res.ok || d.error) {
    throw new GeminiError(`OpenAI ${res.status}: ${(d.error?.message ?? "").slice(0, 200)}`, res.status === 429 ? 429 : 502, res.status === 429 || res.status >= 500);
  }
  const parts = (d.output ?? []).filter((o) => o.type === "message").flatMap((o) => o.content ?? []);
  const refusal = parts.find((p) => p.type === "refusal");
  if (refusal) throw new GeminiError(`OpenAI declined: ${refusal.refusal?.slice(0, 120) ?? ""}`, 422, false);
  const text = parts.map((p) => p.text ?? "").join("");
  if (!text) throw new GeminiError(`OpenAI returned no content (${d.status}${d.incomplete_details?.reason ? `: ${d.incomplete_details.reason}` : ""})`);
  try {
    return { data: JSON.parse(text) as T, model };
  } catch {
    throw new GeminiError("OpenAI answer was not valid JSON");
  }
}

/** Ask for JSON. OpenAI first; on any failure, Gemini (which has its own model fallback). */
export async function callLlmJson<T>(env: Env, call: GeminiCall): Promise<{ data: T; model: string }> {
  if (hasOpenAI(env)) {
    try {
      return await callOpenAI<T>(env, call);
    } catch (e) {
      if (!hasGemini(env)) throw e;
      console.warn("openai failed, falling back to gemini:", e instanceof Error ? e.message : e);
    }
  }
  return callGeminiJson<T>(env, call);
}
