/** Deterministic business profile → engine configs. This is the floor: Gemini
 *  may enrich it (generate.ts), but onboarding never depends on the AI being up. */
import type {
  BusinessProfile,
  CrawlerConfig,
  EngineConfigs,
  FilterConfig,
  IntelligenceConfig,
} from "../../shared/schemas";

export const DEFAULT_WEIGHTS = {
  demand: 30,
  serviceFit: 25,
  buyerClarity: 20,
  commercialClarity: 15,
  freshness: 10,
};

/** Words that mean "a job ad", "a freelancer offering services" or chat, not a
 *  buyer looking for a delivery partner. Hiring is an indirect signal only. */
const GENERIC_NEGATIVES = [
  "full-time",
  "full time",
  "salary",
  "equity",
  "who is hiring",
  "who wants to be hired",
  "seeking work",
  "resume",
  "data entry",
  "internship",
];

const uniq = (xs: string[]) => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of xs) {
    const t = x.trim();
    const k = t.toLowerCase();
    if (t && !seen.has(k)) {
      seen.add(k);
      out.push(t);
    }
  }
  return out;
};

export function defaultCrawler(p: BusinessProfile): CrawlerConfig {
  const services = p.services.slice(0, 6);
  const tech = p.technologies.slice(0, 6);
  const freelancerQueries = uniq([...services, ...tech.slice(0, 3)]).slice(0, 8);
  const hnQueries = uniq([
    "looking for agency",
    "looking for a development partner",
    "need a developer to build",
    ...services.slice(0, 3).map((s) => `looking for ${s}`),
  ]).slice(0, 6);
  return {
    sources: {
      freelancer: { enabled: true, queries: freelancerQueries.length ? freelancerQueries : ["web development"], maxPerRun: 25 },
      hackernews: { enabled: true, queries: hnQueries, maxPerRun: 20 },
    },
    keywords: uniq([
      ...p.services,
      ...p.technologies,
      "build",
      "develop",
      "app",
      "website",
      "platform",
      "mvp",
      "agency",
      "rfp",
    ]).slice(0, 60),
    negativeKeywords: uniq([...GENERIC_NEGATIVES, ...p.exclusions]).slice(0, 60),
    maxAgeDays: 14,
  };
}

export function defaultIntelligence(p: BusinessProfile): IntelligenceConfig {
  const parts = [
    `${p.agencyName} is a software services agency offering: ${p.services.join(", ")}.`,
    p.technologies.length ? `Core technologies: ${p.technologies.join(", ")}.` : "",
    p.industries.length ? `Preferred industries: ${p.industries.join(", ")}.` : "",
    p.idealCustomer ? `Ideal customer: ${p.idealCustomer}` : "",
    p.regions.length ? `Target regions: ${p.regions.join(", ")}.` : "",
    p.exclusions.length ? `Not interested in: ${p.exclusions.join(", ")}.` : "",
  ];
  return {
    serviceContext: parts.filter(Boolean).join(" ").slice(0, 1500),
    researchQuestions: [
      "Is someone explicitly looking for an external team, agency or freelancer to build or change software?",
      "What exactly needs to be built, and which of our services does it match?",
      "Is a budget, scope or timeline stated?",
      "Who is the buyer or company, if named?",
    ],
    requiredFields: ["need", "scope", "budget", "timeline"],
    buyingSignals: [
      "Explicit request for a development team, agency or freelancer",
      "RFP, RFQ, tender or call for proposals",
      "Stated budget or deadline for a software project",
    ],
    indirectSignals: [
      "Company hiring engineers (indirect, not proof they will outsource)",
      "New funding, launch or expansion mentioned",
    ],
  };
}

export function defaultFilters(p: BusinessProfile): FilterConfig {
  return {
    minBudgetUsd: p.minBudgetUsd ?? null,
    excludeKeywords: uniq(p.exclusions).slice(0, 60),
    requireServiceFit: true,
    allowedDemand: ["active", "emerging"],
    weights: { ...DEFAULT_WEIGHTS },
    thresholds: { review: 45, highPriority: 70 },
    maxAgeDays: 21,
  };
}

export function defaultConfigs(p: BusinessProfile): EngineConfigs {
  return { crawler: defaultCrawler(p), intelligence: defaultIntelligence(p), filters: defaultFilters(p) };
}
