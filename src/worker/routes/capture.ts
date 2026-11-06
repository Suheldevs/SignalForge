/** SignalForge Capture (Chrome extension) endpoints.
 *
 *  POST /api/t/:tenantId/capture                 → store + research up to 25 posts now
 *  POST /api/t/:tenantId/capture/:researchId/promote → "Add anyway" for a filtered post
 *  GET  /api/ext/me                              → who/where this token belongs to
 *
 *  Captured posts are what the signed-in user was looking at, so they are stored
 *  tenant-scoped (never shared across workspaces) and skip the keyword pre-filter:
 *  the person already decided it was worth a look. Hard filters still apply.
 */
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import type { Extraction, ScoreResult } from "../../shared/schemas";
import { activeConfigs } from "../config/store";
import { eventStmt } from "../lib/events";
import { HttpError, newId, now, parseJson, sha256, utcDay } from "../lib/util";
import { toUsd } from "../pipeline/fx";
import { enqueueStmt } from "../pipeline/jobs";
import { leadInsertStmt, processJobs, researchSource, type ResearchOutcome, type SourceRow } from "../pipeline/runner";
import type { SourceMeta } from "../sources/types";

export const capture = new Hono<AppEnv>();
export const ext = new Hono<AppEnv>();

export const CAPTURE_SITES = ["upwork", "linkedin", "freelancer", "reddit", "x", "web"] as const;

const Money = z.object({
  min: z.number().nonnegative().nullable(),
  max: z.number().nonnegative().nullable(),
  currency: z.string().trim().toUpperCase().max(5).default("USD"),
  type: z.enum(["fixed", "hourly"]).default("fixed"),
});

const Item = z.object({
  site: z.enum(CAPTURE_SITES),
  externalId: z.string().trim().max(200).optional(),
  url: z.string().trim().url().max(2000),
  title: z.string().trim().min(1).max(300),
  body: z.string().trim().min(15, "Not enough text to research").max(20_000),
  author: z.string().trim().max(200).optional(),
  publishedAt: z.number().int().positive().nullable().optional(),
  budget: Money.nullable().optional(),
  skills: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  client: z.record(z.string().max(40), z.string().max(200)).optional(),
  contacts: z
    .object({
      emails: z.array(z.string().max(200)).max(10).default([]),
      phones: z.array(z.string().max(40)).max(10).default([]),
      links: z.array(z.string().max(500)).max(10).default([]),
    })
    .optional(),
});
type Item = z.infer<typeof Item>;

/** Strip fragments and tracking params so the same post dedupes across visits. */
export function canonicalUrl(raw: string): string {
  const u = new URL(raw);
  u.hash = "";
  for (const k of [...u.searchParams.keys()]) {
    if (/^(utm_|ref|refId|trackingId|trk|source|referrer|pageId)/i.test(k)) u.searchParams.delete(k);
  }
  return u.toString();
}

export function contactNote(c: Item["contacts"]): string | null {
  if (!c) return null;
  const parts = [...c.emails, ...c.phones, ...c.links].map((s) => s.trim()).filter(Boolean);
  return parts.length ? parts.slice(0, 6).join(" · ").slice(0, 500) : null;
}

/** Build the text the analyst sees. Structured extras go in as plain lines so
 *  evidence quotes can match them. */
export function captureBody(i: Item): string {
  const lines = [i.body];
  if (i.author) lines.push(`Posted by: ${i.author}`);
  if (i.budget && (i.budget.min != null || i.budget.max != null)) {
    const range = i.budget.min != null && i.budget.max != null && i.budget.min !== i.budget.max ? `${i.budget.min}-${i.budget.max}` : String(i.budget.max ?? i.budget.min);
    lines.push(`Budget: ${i.budget.currency} ${range}${i.budget.type === "hourly" ? " per hour" : ""}`);
  }
  if (i.skills?.length) lines.push(`Skills: ${i.skills.join(", ")}`);
  if (i.client && Object.keys(i.client).length) lines.push(`Client: ${Object.entries(i.client).map(([k, v]) => `${k} ${v}`).join(" · ")}`);
  return lines.join("\n\n").slice(0, 20_000);
}

export function captureMeta(i: Item): SourceMeta {
  const meta: SourceMeta = { site: i.site, kind: "capture", author: i.author, skills: i.skills, client: i.client };
  if (i.contacts) meta.contacts = { emails: i.contacts.emails, phones: i.contacts.phones, links: i.contacts.links };
  const b = i.budget;
  if (b && (b.min != null || b.max != null)) {
    if (b.type === "hourly") meta.hourly = { min: b.min, max: b.max, currency: b.currency };
    // Only fixed budgets feed the minimum-budget filter; an hourly rate is not a project size.
    else meta.budget = { min: b.min, max: b.max, currency: b.currency, usdMin: toUsd(b.min, b.currency), usdMax: toUsd(b.max, b.currency) };
  }
  return meta;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!, i);
      }
    }),
  );
  return out;
}

capture.post("/", async (c) => {
  const { tenantId } = c.get("tenant");
  const body = z.object({ items: z.array(Item).min(1).max(25) }).parse(await c.req.json());
  const db = c.env.DB;
  const active = await activeConfigs(db, tenantId);
  if (!active) throw new HttpError(409, "Finish onboarding (approve your configurations) before capturing");
  const ctx = {
    versions: { intelligence: active.intelligence.version, filters: active.filters.version },
    cfg: { intelligence: active.intelligence.data, filters: active.filters.data },
  };

  const t = now();
  let queued = false;
  const results = await mapLimit(body.items, 4, async (item, index) => {
    const url = canonicalUrl(item.url);
    const sourceRecordId = item.externalId || (await sha256(url));
    const text = captureBody(item);
    const meta = captureMeta(item);
    await db
      .prepare(
        `INSERT INTO source_records (id, source, source_record_id, scope_key, url, title, body, meta, published_at, collected_at, content_hash, source_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open')
         ON CONFLICT (source, source_record_id, scope_key) DO UPDATE SET
           title = excluded.title, body = excluded.body, meta = excluded.meta, collected_at = excluded.collected_at, content_hash = excluded.content_hash
         WHERE source_records.content_hash != excluded.content_hash`,
      )
      .bind(newId("src"), item.site, sourceRecordId, tenantId, url, item.title.slice(0, 300), text, JSON.stringify(meta), item.publishedAt ?? t, t, await sha256(`${item.title}\n${text}`))
      .run();
    const src = await db
      .prepare("SELECT * FROM source_records WHERE source = ? AND source_record_id = ? AND scope_key = ?")
      .bind(item.site, sourceRecordId, tenantId)
      .first<SourceRow>();
    if (!src) throw new HttpError(500, "Could not store capture");

    const note = contactNote(item.contacts);
    let out: ResearchOutcome;
    try {
      out = await researchSource(c.env, { tenantId, src, runId: null, contactNote: note, ...ctx });
    } catch (e) {
      out = { status: "budget", reasons: [`Research failed (${e instanceof Error ? e.message.slice(0, 120) : "error"}) — will retry`] };
    }
    if (out.status === "budget") {
      queued = true;
      await enqueueStmt(db, {
        tenantId,
        runId: null,
        type: "research",
        payload: { sourceRecordId: src.id, contactNote: note },
        dedupeKey: `research:${tenantId}:${src.id}`,
      }).run();
      return { index, title: item.title, url, status: "queued" as const, reasons: out.reasons };
    }
    // Re-capturing a known post can still add a contact the first capture missed.
    if (out.status === "exists" && out.leadId && note) {
      await db.prepare("UPDATE leads SET contact_note = COALESCE(contact_note, ?) WHERE id = ? AND tenant_id = ?").bind(note, out.leadId, tenantId).run();
    }
    return { index, title: item.title, url, ...out };
  });

  await eventStmt(db, tenantId, c.get("user").id, "lead", null, "captured", {
    count: results.length,
    leads: results.filter((r) => r.status === "lead").length,
  }).run();
  // Retry transient research failures soon; budget-deferred jobs simply wait for tomorrow.
  if (queued) c.executionCtx.waitUntil(processJobs(c.env, { tenantId, maxJobs: 5, budgetMs: 20_000 }).catch(() => 0));
  const usage = await db.prepare("SELECT calls FROM ai_usage WHERE tenant_id = ? AND day = ?").bind(tenantId, utcDay()).first<{ calls: number }>();
  return c.json({ results, aiCallsToday: usage?.calls ?? 0 });
});

/** "Add anyway": turn a filtered capture into a lead. */
capture.post("/:researchId/promote", async (c) => {
  const { tenantId } = c.get("tenant");
  const db = c.env.DB;
  const r = await db
    .prepare(
      `SELECT r.id, r.outcome, r.extraction, r.score, r.source_record_id, s.title, s.meta FROM research_records r
       JOIN source_records s ON s.id = r.source_record_id WHERE r.id = ? AND r.tenant_id = ?`,
    )
    .bind(c.req.param("researchId"), tenantId)
    .first<{ id: string; outcome: string; extraction: string | null; score: string | null; source_record_id: string; title: string; meta: string }>();
  if (!r) throw new HttpError(404, "Capture not found");
  const existing = await db.prepare("SELECT id FROM leads WHERE research_id = ? AND tenant_id = ?").bind(r.id, tenantId).first<{ id: string }>();
  if (existing) return c.json({ leadId: existing.id });
  const x = parseJson<Extraction | null>(r.extraction, null);
  const s = parseJson<ScoreResult | null>(r.score, null);
  if (!x || !s) throw new HttpError(409, "This capture has not been researched yet");
  const meta = parseJson<SourceMeta>(r.meta, {});
  const note = meta.contacts ? [...meta.contacts.emails, ...meta.contacts.phones, ...meta.contacts.links].slice(0, 6).join(" · ") || null : null;
  const leadId = newId("lead");
  await db.batch([
    leadInsertStmt(db, {
      leadId,
      tenantId,
      researchId: r.id,
      srcId: r.source_record_id,
      title: r.title,
      demandType: x.demandType,
      score: s.score,
      confidence: s.confidence,
      priority: "normal",
      contactNote: note,
    }),
    db.prepare("UPDATE research_records SET outcome = 'lead' WHERE id = ? AND tenant_id = ?").bind(r.id, tenantId),
    eventStmt(db, tenantId, c.get("user").id, "lead", leadId, "promoted", { score: s.score, overridden: s.rejections }),
  ]);
  return c.json({ leadId });
});

ext.get("/me", async (c) => {
  const tenantId = c.get("tokenTenant");
  if (!tenantId) throw new HttpError(400, "Use a Capture token");
  const db = c.env.DB;
  const [tenant, usage, active] = await Promise.all([
    db.prepare("SELECT id, name, daily_ai_budget, onboarding_state FROM tenants WHERE id = ?").bind(tenantId).first<{ id: string; name: string; daily_ai_budget: number; onboarding_state: string }>(),
    db.prepare("SELECT calls FROM ai_usage WHERE tenant_id = ? AND day = ?").bind(tenantId, utcDay()).first<{ calls: number }>(),
    activeConfigs(db, tenantId),
  ]);
  if (!tenant) throw new HttpError(404, "Workspace not found");
  return c.json({
    user: c.get("user"),
    workspace: { id: tenant.id, name: tenant.name, ready: tenant.onboarding_state === "active" && !!active },
    ai: { used: usage?.calls ?? 0, budget: tenant.daily_ai_budget },
  });
});
