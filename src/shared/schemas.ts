/**
 * Shared shapes for SignalForge. Used by the Worker (validation on every write)
 * and by the web app (types + form defaults). Zod is the single source of truth.
 */
import { z } from "zod";

export const SOURCE_IDS = ["freelancer", "hackernews"] as const;
export type SourceId = (typeof SOURCE_IDS)[number];

export const DEMAND_TYPES = ["active", "emerging", "target_account", "none"] as const;
export type DemandType = (typeof DEMAND_TYPES)[number];

export const FIELD_KEYS = [
  "need",
  "scope",
  "budget",
  "timeline",
  "technologies",
  "company",
  "buyer",
  "location",
] as const;
export type FieldKey = (typeof FIELD_KEYS)[number];

export const LEAD_STATUSES = ["new", "reviewing", "qualified", "dismissed"] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

export const ROLES = ["owner", "admin", "member"] as const;
export type Role = (typeof ROLES)[number];

const str = (max = 200) => z.string().trim().min(1).max(max);
const list = (max = 40, item = 120) => z.array(str(item)).max(max);

/* ── Onboarding: what the business tells us once ─────────────────────────── */

export const BusinessProfile = z.object({
  agencyName: str(120),
  website: z.string().trim().max(200).optional().default(""),
  services: list(20).min(1, "Add at least one service"),
  technologies: list(30).default([]),
  industries: list(20).default([]),
  idealCustomer: z.string().trim().max(600).default(""),
  regions: list(20).default([]),
  minBudgetUsd: z.number().int().min(0).max(10_000_000).nullable().default(null),
  maxBudgetUsd: z.number().int().min(0).max(10_000_000).nullable().default(null),
  buyerRoles: list(20).default([]),
  exclusions: list(30).default([]),
});
export type BusinessProfile = z.infer<typeof BusinessProfile>;

/* ── Engine configurations (versioned per tenant) ────────────────────────── */

export const SourcePlan = z.object({
  enabled: z.boolean(),
  queries: list(12, 80),
  maxPerRun: z.number().int().min(1).max(100),
});
export type SourcePlan = z.infer<typeof SourcePlan>;

export const CrawlerConfig = z.object({
  sources: z.object({ freelancer: SourcePlan, hackernews: SourcePlan }),
  /** Cheap pre-filter: a record must mention one of these before AI sees it. */
  keywords: list(60, 60),
  /** A record mentioning one of these is skipped before AI (saves budget). */
  negativeKeywords: list(60, 60),
  maxAgeDays: z.number().int().min(1).max(90),
});
export type CrawlerConfig = z.infer<typeof CrawlerConfig>;

export const IntelligenceConfig = z.object({
  serviceContext: z.string().trim().min(1).max(1500),
  researchQuestions: list(12, 240),
  requiredFields: z.array(z.enum(FIELD_KEYS)).max(FIELD_KEYS.length),
  buyingSignals: list(20, 160),
  indirectSignals: list(20, 160),
});
export type IntelligenceConfig = z.infer<typeof IntelligenceConfig>;

export const Weights = z.object({
  demand: z.number().min(0).max(100),
  serviceFit: z.number().min(0).max(100),
  buyerClarity: z.number().min(0).max(100),
  commercialClarity: z.number().min(0).max(100),
  freshness: z.number().min(0).max(100),
});
export type Weights = z.infer<typeof Weights>;

export const FilterConfig = z
  .object({
    minBudgetUsd: z.number().int().min(0).nullable(),
    excludeKeywords: list(60, 60),
    requireServiceFit: z.boolean(),
    allowedDemand: z.array(z.enum(DEMAND_TYPES)).min(1),
    weights: Weights,
    thresholds: z.object({
      review: z.number().int().min(0).max(100),
      highPriority: z.number().int().min(0).max(100),
    }),
    maxAgeDays: z.number().int().min(1).max(90),
  })
  .refine((f) => Math.round(Object.values(f.weights).reduce((a, b) => a + b, 0)) === 100, {
    message: "Score weights must add up to 100",
    path: ["weights"],
  })
  .refine((f) => f.thresholds.highPriority >= f.thresholds.review, {
    message: "High-priority threshold must be at least the review threshold",
    path: ["thresholds"],
  });
export type FilterConfig = z.infer<typeof FilterConfig>;

export const CONFIG_KINDS = ["crawler", "intelligence", "filters"] as const;
export type ConfigKind = (typeof CONFIG_KINDS)[number];

export const ConfigSchemas = {
  crawler: CrawlerConfig,
  intelligence: IntelligenceConfig,
  filters: FilterConfig,
} as const;

export type EngineConfigs = {
  crawler: CrawlerConfig;
  intelligence: IntelligenceConfig;
  filters: FilterConfig;
};

/* ── Research output ─────────────────────────────────────────────────────── */

export type FieldState = "verified" | "unverified" | "unknown";

export interface ExtractedField {
  value: string | null;
  state: FieldState;
  /** Quote from the source text (or the source field name) backing the value. */
  evidence: string | null;
  from: "source" | "text" | null;
}

export interface Budget {
  min: number | null;
  max: number | null;
  currency: string | null;
  usdMin: number | null;
  usdMax: number | null;
  /** true when the USD figures came from a static approximate rate. */
  approx: boolean;
}

export interface Extraction {
  isOpportunity: boolean;
  demandType: DemandType;
  summary: string;
  fields: Record<FieldKey, ExtractedField>;
  budget: Budget | null;
  serviceFit: { match: "strong" | "partial" | "none"; matchedServices: string[]; reason: string };
  signals: string[];
  unknowns: string[];
  suggestedAction: string;
}

export interface ScoreComponent {
  key: keyof Weights;
  label: string;
  weight: number;
  /** 0..1 */
  value: number;
  points: number;
  reason: string;
}

export interface ScoreResult {
  score: number;
  confidence: number;
  passed: boolean;
  priority: "high" | "normal" | null;
  components: ScoreComponent[];
  reasons: string[];
  rejections: string[];
  missing: string[];
}

export const FIELD_LABELS: Record<FieldKey, string> = {
  need: "Need",
  scope: "Scope",
  budget: "Budget",
  timeline: "Timeline",
  technologies: "Technology",
  company: "Company",
  buyer: "Buyer",
  location: "Location",
};
