/** I/O for the research agent: Firecrawl (paid, metered per tenant per day),
 *  direct page fetches (free) and MX checks over DNS-over-HTTPS. */
import type { Env } from "../env";
import { htmlToText, utcDay } from "../lib/util";

/* ── Credit metering ─────────────────────────────────────────────────────── */

export async function reserveCredits(env: Env, tenantId: string, units: number): Promise<boolean> {
  const t = await env.DB.prepare("SELECT daily_research_credits AS cap FROM tenants WHERE id = ?").bind(tenantId).first<{ cap: number }>();
  const cap = t?.cap ?? 0;
  if (cap <= 0 || units > cap) return false;
  const row = await env.DB.prepare(
    `INSERT INTO provider_usage (tenant_id, day, provider, units) VALUES (?1, ?2, 'firecrawl', ?3)
     ON CONFLICT (tenant_id, day, provider) DO UPDATE SET units = units + ?3 WHERE units + ?3 <= ?4
     RETURNING units`,
  )
    .bind(tenantId, utcDay(), units, cap)
    .first<{ units: number }>();
  return !!row;
}

export async function creditsUsedToday(env: Env, tenantId: string): Promise<number> {
  const r = await env.DB.prepare("SELECT units FROM provider_usage WHERE tenant_id = ? AND day = ? AND provider = 'firecrawl'")
    .bind(tenantId, utcDay())
    .first<{ units: number }>();
  return r?.units ?? 0;
}

/* ── Firecrawl ───────────────────────────────────────────────────────────── */

const FC = "https://api.firecrawl.dev/v2";
export const SEARCH_CREDITS = 2;
export const SCRAPE_CREDITS = 1;

export interface SearchHit {
  url: string;
  title: string;
  description: string;
}

export function hasFirecrawl(env: Env): boolean {
  return !!env.FIRECRAWL_API_KEY?.trim();
}

async function fc<T>(env: Env, path: string, body: unknown, timeoutMs = 30_000): Promise<T> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(`${FC}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${env.FIRECRAWL_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: ctl.signal,
    });
    const data = (await res.json().catch(() => ({}))) as T & { success?: boolean; error?: string };
    if (!res.ok || data.success === false) throw new Error(`Firecrawl ${res.status}: ${(data.error ?? "").slice(0, 160)}`);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

export async function firecrawlSearch(env: Env, query: string, limit = 6): Promise<SearchHit[]> {
  const d = await fc<{ data?: { web?: SearchHit[] } | SearchHit[] }>(env, "/search", { query, limit });
  const web = Array.isArray(d.data) ? d.data : (d.data?.web ?? []);
  return web.map((r) => ({ url: r.url, title: r.title ?? "", description: r.description ?? "" }));
}

export async function firecrawlScrape(env: Env, url: string): Promise<{ text: string; links: string[] }> {
  const d = await fc<{ data?: { markdown?: string; links?: string[] } }>(env, "/scrape", {
    url,
    formats: ["markdown", "links"],
    onlyMainContent: false,
    timeout: 25_000,
  });
  return { text: (d.data?.markdown ?? "").slice(0, 40_000), links: d.data?.links ?? [] };
}

/* ── Direct page reads (free) ────────────────────────────────────────────── */

export interface Page {
  url: string;
  text: string;
  hrefs: string[];
  tel: string[];
  mailto: string[];
}

const UA = "Mozilla/5.0 (compatible; SignalForgeResearch/1.0; +https://signalforge-9ny.pages.dev)";

export async function readPage(url: string, timeoutMs = 9_000): Promise<Page | null> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml" }, redirect: "follow", signal: ctl.signal });
    if (!res.ok || !(res.headers.get("content-type") ?? "").includes("html")) return null;
    const html = (await res.text()).slice(0, 600_000);
    const base = res.url || url;
    const hrefs: string[] = [];
    const tel: string[] = [];
    const mailto: string[] = [];
    for (const m of html.matchAll(/href\s*=\s*["']([^"'#]+)["']/gi)) {
      const h = m[1]!.trim();
      if (/^tel:/i.test(h)) tel.push(h);
      else if (/^mailto:/i.test(h)) mailto.push(h.slice(7).split("?")[0]!);
      else {
        try {
          hrefs.push(new URL(h, base).toString());
        } catch {
          /* skip */
        }
      }
    }
    const body = html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
      .replace(/<\/(p|div|li|h[1-6]|section|footer|header|tr|address)>/gi, "\n");
    return { url: base, text: htmlToText(body).slice(0, 40_000), hrefs: [...new Set(hrefs)].slice(0, 400), tel, mailto };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/* ── MX check (DNS-over-HTTPS) ───────────────────────────────────────────── */

/** true = domain has MX records, false = definitively none, null = couldn't tell (fail open). */
export async function hasMx(domain: string): Promise<boolean | null> {
  try {
    const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=MX`, {
      headers: { accept: "application/dns-json" },
    });
    if (!res.ok) return null;
    const d = (await res.json()) as { Status: number; Answer?: { type: number; data: string }[] };
    if (d.Status === 3) return false; // NXDOMAIN
    const mx = (d.Answer ?? []).filter((a) => a.type === 15 && !/^0\s+\.$/.test(a.data.trim()));
    return mx.length > 0;
  } catch {
    return null;
  }
}
