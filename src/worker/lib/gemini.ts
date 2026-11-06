/** Minimal Gemini REST client. The key only ever comes from env; every call
 *  asks for JSON (optionally with a responseSchema) and never throws anything
 *  but GeminiError. Model is overridable via env.GEMINI_MODEL because Google
 *  retires models (see Pilot's notes). */
import type { Env } from "../env";

const API_ROOT = "https://generativelanguage.googleapis.com/v1beta";
export const DEFAULT_MODEL = "gemini-3.5-flash-lite";
/** Used once when the primary model is overloaded (503) or rate-limited (429). */
export const DEFAULT_FALLBACK_MODEL = "gemini-3.6-flash";

export class GeminiError extends Error {
  constructor(
    message: string,
    public status = 502,
    public retryable = true,
  ) {
    super(message);
    this.name = "GeminiError";
  }
  overloaded = false;
}

export function hasGemini(env: Env): boolean {
  return typeof env.GEMINI_API_KEY === "string" && env.GEMINI_API_KEY.trim().length > 0;
}

export function modelFor(env: Env): string {
  return env.GEMINI_MODEL?.trim() || DEFAULT_MODEL;
}

export interface GeminiCall {
  system?: string;
  prompt: string;
  schema?: Record<string, unknown>;
  temperature?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
}

export async function callGeminiJson<T>(env: Env, call: GeminiCall): Promise<{ data: T; model: string }> {
  if (!hasGemini(env)) throw new GeminiError("GEMINI_API_KEY is not configured", 503, false);
  const primary = modelFor(env);
  const fallback = env.GEMINI_FALLBACK_MODEL?.trim() || DEFAULT_FALLBACK_MODEL;
  try {
    return await callModel<T>(env, primary, call);
  } catch (e) {
    const overloaded = e instanceof GeminiError && (e.status === 429 || e.overloaded);
    if (!overloaded || fallback === primary) throw e;
    return callModel<T>(env, fallback, call);
  }
}

async function callModel<T>(env: Env, model: string, call: GeminiCall): Promise<{ data: T; model: string }> {
  const generationConfig: Record<string, unknown> = {
    temperature: call.temperature ?? 0.1,
    responseMimeType: "application/json",
    maxOutputTokens: call.maxOutputTokens ?? 2048,
    thinkingConfig: { thinkingLevel: "low" },
  };
  if (call.schema) generationConfig.responseSchema = call.schema;
  const body: Record<string, unknown> = {
    contents: [{ role: "user", parts: [{ text: call.prompt }] }],
    generationConfig,
  };
  if (call.system) body.systemInstruction = { parts: [{ text: call.system }] };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), call.timeoutMs ?? 25_000);
  let res: Response;
  try {
    res = await fetch(`${API_ROOT}/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY! },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    const aborted = err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError");
    throw new GeminiError(aborted ? "Gemini timed out" : "Could not reach Gemini", 504, true);
  } finally {
    clearTimeout(timer);
  }

  const text = await res.text();
  if (!res.ok) {
    // 429/5xx are worth retrying; 400/403/404 are configuration problems.
    const retryable = res.status === 429 || res.status >= 500;
    let msg = text.slice(0, 300);
    try {
      msg = (JSON.parse(text) as { error?: { message?: string } }).error?.message?.slice(0, 300) ?? msg;
    } catch {
      /* keep raw */
    }
    const err = new GeminiError(`Gemini ${res.status}: ${msg}`, res.status === 429 ? 429 : 502, retryable);
    err.overloaded = res.status === 503;
    throw err;
  }

  let envelope: { candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[] };
  try {
    envelope = JSON.parse(text);
  } catch {
    throw new GeminiError("Gemini returned a non-JSON envelope");
  }
  const candidate = envelope.candidates?.[0];
  const out = (candidate?.content?.parts ?? []).map((p) => p.text ?? "").join("");
  if (!out) throw new GeminiError(`Gemini returned no content (${candidate?.finishReason ?? "unknown"})`);
  try {
    return { data: JSON.parse(out) as T, model };
  } catch {
    throw new GeminiError("Gemini answer was not valid JSON");
  }
}
