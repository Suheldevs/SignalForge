/** Tenant-specific, explainable scoring. Pure function: same extraction +
 *  same filter config version always gives the same score and reasons. */
import {
  FIELD_LABELS,
  type ExtractedField,
  type Extraction,
  type FilterConfig,
  type ScoreComponent,
  type ScoreResult,
  type Weights,
} from "../../shared/schemas";

/** Verified evidence counts fully, unverified counts half, unknown nothing. */
const credit = (f: ExtractedField) => (f.state === "verified" ? 1 : f.state === "unverified" ? 0.5 : 0);

const DEMAND_VALUE = { active: 1, emerging: 0.55, target_account: 0.25, none: 0 } as const;
const FIT_VALUE = { strong: 1, partial: 0.5, none: 0 } as const;

export function scoreExtraction(
  x: Extraction,
  publishedAt: number | null,
  f: FilterConfig,
  nowTs: number,
  requiredFields: string[] = [],
): ScoreResult {
  const parts: Record<keyof Weights, { value: number; reason: string; label: string }> = {
    demand: {
      label: "Demand evidence",
      value: DEMAND_VALUE[x.demandType],
      reason:
        x.demandType === "active"
          ? "Explicit request for a team or project"
          : x.demandType === "emerging"
            ? "Credible but indirect sign of a software need"
            : x.demandType === "target_account"
              ? "Matches target profile, no stated need"
              : "No buying signal found",
    },
    serviceFit: {
      label: "Service fit",
      value: FIT_VALUE[x.serviceFit.match],
      reason: x.serviceFit.matchedServices.length
        ? `Matches ${x.serviceFit.matchedServices.join(", ")}`
        : x.serviceFit.reason || "No matching service",
    },
    buyerClarity: (() => {
      const v = Math.min(1, 0.6 * credit(x.fields.company) + 0.4 * credit(x.fields.buyer));
      return {
        label: "Buyer / company clarity",
        value: v,
        reason: v === 0 ? "Buyer and company not identified" : `Company ${x.fields.company.state}, buyer ${x.fields.buyer.state}`,
      };
    })(),
    commercialClarity: (() => {
      const v = 0.4 * credit(x.fields.budget) + 0.3 * credit(x.fields.scope) + 0.3 * credit(x.fields.timeline);
      const known = (["budget", "scope", "timeline"] as const).filter((k) => x.fields[k].state !== "unknown");
      return {
        label: "Commercial clarity",
        value: v,
        reason: known.length ? `${known.map((k) => FIELD_LABELS[k]).join(", ")} stated` : "No budget, scope or timeline",
      };
    })(),
    freshness: (() => {
      if (!publishedAt) return { label: "Freshness", value: 0.5, reason: "Publish date unknown" };
      const days = Math.max(0, (nowTs - publishedAt) / 86_400_000);
      const v = Math.max(0, 1 - days / f.maxAgeDays);
      return { label: "Freshness", value: v, reason: days < 1 ? "Posted today" : `Posted ${Math.round(days)} days ago` };
    })(),
  };

  const components: ScoreComponent[] = (Object.keys(f.weights) as (keyof Weights)[]).map((key) => {
    const p = parts[key];
    const weight = f.weights[key];
    return { key, label: p.label, weight, value: round2(p.value), points: round1(weight * p.value), reason: p.reason };
  });
  const score = Math.round(components.reduce((s, c) => s + c.points, 0));

  // Hard filters: any failure rejects regardless of score.
  const rejections: string[] = [];
  if (!x.isOpportunity) rejections.push("Not a software opportunity");
  if (!f.allowedDemand.includes(x.demandType)) rejections.push(`Demand type "${x.demandType}" not allowed`);
  if (f.requireServiceFit && x.serviceFit.match === "none") rejections.push("No service fit");
  const usd = x.budget?.usdMax ?? x.budget?.usdMin ?? null;
  if (f.minBudgetUsd != null && usd != null && usd < f.minBudgetUsd) {
    rejections.push(`Budget ~$${usd} below minimum $${f.minBudgetUsd}`);
  }
  if (publishedAt && nowTs - publishedAt > f.maxAgeDays * 86_400_000) rejections.push(`Older than ${f.maxAgeDays} days`);
  if (score < f.thresholds.review) rejections.push(`Score ${score} below review threshold ${f.thresholds.review}`);

  const considered = Object.values(x.fields).filter((v) => v.state !== "unknown");
  const confidence = considered.length ? round2(considered.filter((v) => v.state === "verified").length / considered.length) : 0;

  const missing = [
    ...new Set([
      ...requiredFields.filter((k) => k in x.fields && x.fields[k as keyof typeof x.fields].state === "unknown"),
      "contact",
    ]),
  ].map((k) => (k === "contact" ? "Verified contact path" : FIELD_LABELS[k as keyof typeof FIELD_LABELS] ?? k));

  const passed = rejections.length === 0;
  const reasons = components
    .filter((c) => c.value >= 0.5)
    .sort((a, b) => b.points - a.points)
    .map((c) => c.reason);

  return {
    score,
    confidence,
    passed,
    priority: passed ? (score >= f.thresholds.highPriority ? "high" : "normal") : null,
    components,
    reasons,
    rejections,
    missing,
  };
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;
