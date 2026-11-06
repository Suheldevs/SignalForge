import type { ConfigKind, EngineConfigs, Extraction, LeadStatus, ScoreResult } from "@shared/schemas";
import type { Research } from "@/components/company-panel";

export interface BoardLead {
  id: string;
  title: string;
  demand_type: string;
  score: number;
  confidence: number;
  priority: "high" | "normal";
  status: LeadStatus;
  position: number;
  owner_id: string | null;
  owner_name: string | null;
  created_at: number;
  updated_at: number;
  source: string;
  url: string;
  published_at: number | null;
  notes: number;
  summary: string;
  budget: string | null;
  technologies: string | null;
  serviceMatch: string | null;
}

export interface LeadDetail {
  lead: BoardLead & {
    contact_note: string | null;
    source_title: string;
    body: string;
    collected_at: number;
    intelligence_version: number;
    filters_version: number;
    model: string | null;
    run_id: string | null;
  };
  extraction: Extraction | null;
  score: ScoreResult | null;
  meta: Record<string, unknown>;
  notes: { id: string; body: string; created_at: number; user_name: string | null }[];
  history: { action: string; detail: Record<string, unknown>; created_at: number; user_name: string | null }[];
  research: Research | null;
}

export interface ConfigRow<K extends ConfigKind = ConfigKind> {
  id: string;
  kind: K;
  version: number;
  status: "draft" | "active" | "archived";
  data: EngineConfigs[K];
  origin: string;
  note: string | null;
  created_at: number;
  activated_at: number | null;
}

export type ConfigSet = Partial<{ [K in ConfigKind]: ConfigRow<K> }>;

export interface ConfigsResponse {
  active: ConfigSet;
  draft: ConfigSet;
  sources: { id: string; label: string; shareable: boolean; access: string }[];
}

export interface RunRow {
  id: string;
  trigger: string;
  status: "queued" | "running" | "done" | "failed" | "partial";
  crawler_version: number;
  intelligence_version: number;
  filters_version: number;
  stats: Record<string, number>;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
}

export interface Overview {
  tenant: {
    id: string;
    name: string;
    onboarding_state: string;
    daily_ai_budget: number;
    daily_research_credits: number;
    crawl_interval_hours: number;
    next_crawl_at: number | null;
  };
  role: string;
  leadCounts: Record<string, number>;
  aiCallsToday: number;
  ai: { configured: boolean; model: string };
  researchCreditsToday: number;
  research: { configured: boolean };
  lastRun: RunRow | null;
}
