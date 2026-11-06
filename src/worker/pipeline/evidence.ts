/** Turns the model's raw answer into an Extraction where every field is
 *  verified (quote found in the source, or provided by the source itself),
 *  unverified (value without a matching quote), or unknown. The model is never
 *  trusted to say a value is verified. */
import { DEMAND_TYPES, FIELD_KEYS, type DemandType, type ExtractedField, type Extraction, type FieldKey } from "../../shared/schemas";
import type { NormalizedRecord } from "../sources/types";
import { toUsd } from "./fx";

export interface RawAnswer {
  isOpportunity?: boolean;
  demandType?: string;
  summary?: string;
  fields?: { key?: string; value?: string | null; quote?: string | null }[];
  budget?: { min?: number | null; max?: number | null; currency?: string | null } | null;
  serviceFit?: { match?: string; matchedServices?: string[]; reason?: string };
  signals?: string[];
  suggestedAction?: string;
}

/** Lowercase, unify quotes/dashes, drop punctuation and collapse whitespace. */
export function normalizeForMatch(s: string): string {
  return s
    .toLowerCase()
    .replace(/[‘’“”"'`]/g, "")
    .replace(/[–—]/g, "-")
    .replace(/[^a-z0-9$€£₹%.\-+#/ ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** A quote counts as evidence only if it is substantial and literally present. */
export function quoteInSource(quote: string | null | undefined, source: string): boolean {
  if (!quote) return false;
  const q = normalizeForMatch(quote);
  if (q.length < 6) return false;
  return normalizeForMatch(source).includes(q);
}

const UNKNOWN: ExtractedField = { value: null, state: "unknown", evidence: null, from: null };

const isBlank = (v: unknown) =>
  v == null || (typeof v === "string" && /^(|n\/?a|null|none|unknown|not (stated|specified|mentioned))$/i.test(v.trim()));

export function buildExtraction(raw: RawAnswer, r: NormalizedRecord): Extraction {
  const sourceText = `${r.title}\n${r.body}`;
  const fields = Object.fromEntries(FIELD_KEYS.map((k) => [k, { ...UNKNOWN }])) as Record<FieldKey, ExtractedField>;

  for (const f of raw.fields ?? []) {
    const key = f.key as FieldKey;
    if (!FIELD_KEYS.includes(key) || isBlank(f.value)) continue;
    const value = String(f.value).trim().slice(0, 400);
    const ok = quoteInSource(f.quote, sourceText);
    fields[key] = { value, state: ok ? "verified" : "unverified", evidence: ok ? String(f.quote).trim() : null, from: ok ? "text" : null };
  }

  // Source-provided structured data beats the model and is verified by definition.
  let budget: Extraction["budget"] = null;
  const sb = r.meta.budget;
  if (sb && (sb.min != null || sb.max != null)) {
    budget = { min: sb.min, max: sb.max, currency: sb.currency, usdMin: sb.usdMin, usdMax: sb.usdMax, approx: false };
    const range = sb.min != null && sb.max != null && sb.min !== sb.max ? `${sb.min}–${sb.max}` : String(sb.max ?? sb.min);
    fields.budget = { value: `${sb.currency} ${range}`, state: "verified", evidence: "Budget field on the source listing", from: "source" };
  } else if (raw.budget && (raw.budget.min != null || raw.budget.max != null) && fields.budget.state !== "unknown") {
    const cur = raw.budget.currency?.toUpperCase() ?? "USD";
    const min = raw.budget.min ?? null;
    const max = raw.budget.max ?? null;
    budget = { min, max, currency: cur, usdMin: toUsd(min, cur), usdMax: toUsd(max, cur), approx: cur !== "USD" };
  }
  if (r.meta.skills?.length && fields.technologies.state !== "verified") {
    fields.technologies = {
      value: r.meta.skills.slice(0, 8).join(", "),
      state: "verified",
      evidence: "Skills listed on the source listing",
      from: "source",
    };
  }

  const demand = (DEMAND_TYPES as readonly string[]).includes(raw.demandType ?? "") ? (raw.demandType as DemandType) : "none";
  const match = raw.serviceFit?.match;
  const serviceFit: Extraction["serviceFit"] = {
    match: match === "strong" || match === "partial" ? match : "none",
    matchedServices: (raw.serviceFit?.matchedServices ?? []).filter((s) => typeof s === "string").slice(0, 6),
    reason: String(raw.serviceFit?.reason ?? "").slice(0, 400),
  };

  const unknowns = FIELD_KEYS.filter((k) => fields[k].state === "unknown");

  return {
    isOpportunity: raw.isOpportunity === true && demand !== "none",
    demandType: raw.isOpportunity === true ? demand : "none",
    summary: String(raw.summary ?? "").slice(0, 600),
    fields,
    budget,
    serviceFit,
    signals: (raw.signals ?? []).filter((s) => typeof s === "string").slice(0, 6),
    unknowns,
    suggestedAction: String(raw.suggestedAction ?? "").slice(0, 300),
  };
}
