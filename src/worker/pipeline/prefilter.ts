/** Cheap keyword gate before any AI call. Saves the daily AI budget for posts
 *  that could plausibly be a lead for this tenant. */
import type { CrawlerConfig, FilterConfig } from "../../shared/schemas";
import type { NormalizedRecord } from "../sources/types";

export interface PrefilterResult {
  pass: boolean;
  reasons: string[];
  matched: string[];
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whole-word, case-insensitive match; tolerant of punctuation in terms like "next.js" or "c++". */
export function mentions(text: string, term: string): boolean {
  const t = term.trim().toLowerCase();
  if (!t) return false;
  const re = new RegExp(`(^|[^a-z0-9])${escape(t)}($|[^a-z0-9])`, "i");
  return re.test(text);
}

export function recordText(r: NormalizedRecord): string {
  return [r.title, r.body, r.meta.thread ?? "", (r.meta.skills ?? []).join(" ")].join("\n").toLowerCase();
}

export function prefilter(
  r: NormalizedRecord,
  crawler: CrawlerConfig,
  filters: FilterConfig,
  nowTs: number,
): PrefilterResult {
  const text = recordText(r);
  const reasons: string[] = [];

  const maxAge = Math.min(crawler.maxAgeDays, filters.maxAgeDays);
  if (r.publishedAt && nowTs - r.publishedAt > maxAge * 86_400_000) {
    reasons.push(`Older than ${maxAge} days`);
  }
  if (r.status && !["active", "open"].includes(r.status)) reasons.push(`Source status is "${r.status}"`);

  const negative = [...crawler.negativeKeywords, ...filters.excludeKeywords].find((k) => mentions(text, k));
  if (negative) reasons.push(`Mentions excluded term "${negative}"`);

  const budgetUsd = r.meta.budget?.usdMax ?? null;
  if (filters.minBudgetUsd != null && budgetUsd != null && budgetUsd < filters.minBudgetUsd) {
    reasons.push(`Budget up to $${budgetUsd} is below minimum $${filters.minBudgetUsd}`);
  }

  const matched = crawler.keywords.filter((k) => mentions(text, k));
  if (crawler.keywords.length && matched.length === 0) reasons.push("No configured keyword mentioned");

  return { pass: reasons.length === 0, reasons, matched };
}
