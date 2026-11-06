/** Profile → configs with Gemini enrichment. The AI only *adds* search
 *  queries, keywords, research questions and signals on top of the
 *  deterministic defaults; numeric rules (weights, thresholds, budgets) stay
 *  deterministic so a model cannot silently change what qualifies. */
import type { Env } from "../env";
import { CrawlerConfig, IntelligenceConfig, type BusinessProfile, type EngineConfigs } from "../../shared/schemas";
import { callGeminiJson, hasGemini } from "../lib/gemini";
import { defaultConfigs } from "./defaults";

interface Suggestion {
  freelancerQueries: string[];
  hackernewsQueries: string[];
  keywords: string[];
  negativeKeywords: string[];
  researchQuestions: string[];
  buyingSignals: string[];
  indirectSignals: string[];
}

const strArr = { type: "ARRAY", items: { type: "STRING" } };
const SCHEMA = {
  type: "OBJECT",
  properties: {
    freelancerQueries: strArr,
    hackernewsQueries: strArr,
    keywords: strArr,
    negativeKeywords: strArr,
    researchQuestions: strArr,
    buyingSignals: strArr,
    indirectSignals: strArr,
  },
  required: Object.keys({
    freelancerQueries: 1,
    hackernewsQueries: 1,
    keywords: 1,
    negativeKeywords: 1,
    researchQuestions: 1,
    buyingSignals: 1,
    indirectSignals: 1,
  }),
};

const merge = (base: string[], extra: unknown, max: number, itemMax: number) => {
  const add = Array.isArray(extra) ? extra.filter((x): x is string => typeof x === "string") : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of [...base, ...add]) {
    const t = x.trim().slice(0, itemMax);
    if (t && !seen.has(t.toLowerCase())) {
      seen.add(t.toLowerCase());
      out.push(t);
    }
  }
  return out.slice(0, max);
};

export async function generateConfigs(
  env: Env,
  profile: BusinessProfile,
): Promise<{ configs: EngineConfigs; origin: "generated" | "default"; warning?: string }> {
  const base = defaultConfigs(profile);
  if (!hasGemini(env)) return { configs: base, origin: "default", warning: "AI not configured — using defaults." };

  try {
    const { data } = await callGeminiJson<Suggestion>(env, {
      system:
        "You configure a lead-discovery system for a software services agency. Return short, concrete search terms. " +
        "Freelancer queries are 1-3 word skill/project searches for freelancer.com. Hacker News queries are phrases a " +
        "founder would write when looking for an outside development team. Never include personal data.",
      prompt: `Business profile (JSON):\n${JSON.stringify(profile)}\n\nSuggest: up to 6 freelancerQueries, up to 5 hackernewsQueries, up to 25 keywords that indicate a relevant project, up to 15 negativeKeywords that indicate irrelevant posts (job ads, other industries, exclusions), up to 6 researchQuestions an analyst should answer per post, up to 6 buyingSignals and up to 4 indirectSignals specific to this business.`,
      schema: SCHEMA,
      temperature: 0.3,
    });

    const crawler = CrawlerConfig.parse({
      ...base.crawler,
      sources: {
        freelancer: { ...base.crawler.sources.freelancer, queries: merge(base.crawler.sources.freelancer.queries.slice(0, 4), data.freelancerQueries, 10, 80) },
        hackernews: { ...base.crawler.sources.hackernews, queries: merge(base.crawler.sources.hackernews.queries.slice(0, 3), data.hackernewsQueries, 8, 80) },
      },
      keywords: merge(base.crawler.keywords, data.keywords, 60, 60),
      negativeKeywords: merge(base.crawler.negativeKeywords, data.negativeKeywords, 60, 60),
    });
    const intelligence = IntelligenceConfig.parse({
      ...base.intelligence,
      researchQuestions: merge(base.intelligence.researchQuestions, data.researchQuestions, 10, 240),
      buyingSignals: merge(base.intelligence.buyingSignals, data.buyingSignals, 12, 160),
      indirectSignals: merge(base.intelligence.indirectSignals, data.indirectSignals, 8, 160),
    });
    return { configs: { crawler, intelligence, filters: base.filters }, origin: "generated" };
  } catch (err) {
    return {
      configs: base,
      origin: "default",
      warning: `AI suggestions unavailable (${err instanceof Error ? err.message : "error"}) — using defaults.`,
    };
  }
}
