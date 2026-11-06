/** Freelancer.com public projects API (read-only search, no token needed for
 *  active project listings). Budgets come with an exchange rate, so USD values
 *  are exact rather than approximated. */
import { htmlToText } from "../lib/util";
import { fetchJson, type FetchParams, type FetchResult, type NormalizedRecord, type SourceAdapter } from "./types";

interface FlProject {
  id: number;
  title: string;
  seo_url: string;
  description?: string;
  preview_description?: string;
  time_submitted: number;
  status: string;
  type: string;
  budget?: { minimum?: number | null; maximum?: number | null };
  currency?: { code: string; exchange_rate?: number };
  bid_stats?: { bid_count?: number };
  jobs?: { name: string }[];
}

interface FlResponse {
  status: string;
  result?: { projects?: FlProject[] };
  message?: string;
}

export function normalizeFreelancer(p: FlProject): NormalizedRecord {
  const rate = p.currency?.exchange_rate ?? null;
  const min = p.budget?.minimum ?? null;
  const max = p.budget?.maximum ?? null;
  const toUsd = (v: number | null) => (v != null && rate ? Math.round(v * rate) : null);
  return {
    sourceRecordId: String(p.id),
    url: `https://www.freelancer.com/projects/${p.seo_url}`,
    title: p.title.trim(),
    body: htmlToText(p.description ?? p.preview_description ?? ""),
    publishedAt: p.time_submitted * 1000,
    status: p.status,
    meta: {
      budget: p.currency ? { min, max, currency: p.currency.code, usdMin: toUsd(min), usdMax: toUsd(max) } : undefined,
      skills: (p.jobs ?? []).map((j) => j.name),
      projectType: p.type,
      bidCount: p.bid_stats?.bid_count,
      kind: "project",
    },
  };
}

export const freelancer: SourceAdapter = {
  id: "freelancer",
  label: "Freelancer",
  shareable: true,
  access: "Public projects API (read-only search)",
  async fetchPage({ query, limit, since }: FetchParams): Promise<FetchResult> {
    const u = new URL("https://www.freelancer.com/api/projects/0.1/projects/active/");
    u.searchParams.set("query", query);
    u.searchParams.set("limit", String(Math.min(limit, 50)));
    u.searchParams.set("full_description", "true");
    u.searchParams.set("job_details", "true");
    u.searchParams.set("from_time", String(Math.floor(since / 1000)));
    const data = await fetchJson<FlResponse>(u.toString());
    const projects = data.result?.projects ?? [];
    const records = projects.map(normalizeFreelancer).filter((r) => r.publishedAt == null || r.publishedAt > since);
    const newest = records.reduce<number | null>((m, r) => (r.publishedAt && (!m || r.publishedAt > m) ? r.publishedAt : m), null);
    return { records, newest };
  },
};
