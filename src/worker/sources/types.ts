import type { SourceId } from "../../shared/schemas";

export interface NormalizedRecord {
  sourceRecordId: string;
  url: string;
  title: string;
  body: string;
  /** Structured fields the source itself provides (treated as verified evidence). */
  meta: SourceMeta;
  publishedAt: number | null;
  status: string | null;
}

export interface SourceMeta {
  budget?: { min: number | null; max: number | null; currency: string; usdMin: number | null; usdMax: number | null };
  skills?: string[];
  projectType?: string;
  bidCount?: number;
  author?: string;
  thread?: string;
  kind?: string;
  /** Captured by the extension: which site, client details and contacts the poster wrote. */
  site?: string;
  client?: Record<string, string>;
  contacts?: { emails: string[]; phones: string[]; links: string[] };
  hourly?: { min: number | null; max: number | null; currency: string };
}

export interface FetchResult {
  records: NormalizedRecord[];
  /** Newest published timestamp seen, stored as the checkpoint. */
  newest: number | null;
}

export interface FetchParams {
  query: string;
  limit: number;
  /** Only records published after this (ms). */
  since: number;
}

export interface SourceAdapter {
  id: SourceId;
  label: string;
  /** True when the source's terms allow storing one copy for every tenant. */
  shareable: boolean;
  access: string;
  fetchPage(params: FetchParams): Promise<FetchResult>;
}

/** A fetch failure the job runner should retry, optionally after a delay. */
export class SourceError extends Error {
  constructor(
    message: string,
    public retryable: boolean,
    public retryAfterMs?: number,
  ) {
    super(message);
  }
}

const UA = "SignalForge/0.1 (lead research; contact via workspace owner)";

export async function fetchJson<T>(url: string, timeoutMs = 15_000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(url, { headers: { "user-agent": UA, accept: "application/json" }, signal: controller.signal });
  } catch {
    throw new SourceError(`Request failed or timed out: ${new URL(url).host}`, true);
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 429 || res.status === 503) {
    const ra = Number(res.headers.get("retry-after"));
    throw new SourceError(`Rate limited by ${new URL(url).host}`, true, Number.isFinite(ra) && ra > 0 ? ra * 1000 : undefined);
  }
  if (res.status >= 500) throw new SourceError(`${new URL(url).host} returned ${res.status}`, true);
  if (!res.ok) throw new SourceError(`${new URL(url).host} returned ${res.status}`, false);
  try {
    return (await res.json()) as T;
  } catch {
    throw new SourceError(`${new URL(url).host} returned invalid JSON`, true);
  }
}
