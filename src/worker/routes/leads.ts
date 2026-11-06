/** Lead board, detail, review actions, notes and CSV export. All queries are
 *  filtered by the tenant id resolved from membership — never from the body. */
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { LEAD_STATUSES, type Extraction, type ScoreResult } from "../../shared/schemas";
import { eventStmt } from "../lib/events";
import { HttpError, newId, now, parseJson } from "../lib/util";
import { queueCompanyResearch } from "../enrich/agent";
import { processJobs } from "../pipeline/runner";
import { creditsUsedToday } from "../enrich/providers";
import { draftOutreach } from "../enrich/outreach";
import type { Person } from "../enrich/contacts";
import { BusinessProfile } from "../../shared/schemas";

export const leads = new Hono<AppEnv>();

interface BoardRow {
  id: string;
  title: string;
  demand_type: string;
  score: number;
  confidence: number;
  priority: string;
  status: string;
  position: number;
  owner_id: string | null;
  owner_name: string | null;
  created_at: number;
  updated_at: number;
  source: string;
  url: string;
  published_at: number | null;
  extraction: string | null;
  notes: number;
}

leads.get("/", async (c) => {
  const { tenantId } = c.get("tenant");
  const q = c.req.query("q")?.trim();
  const minScore = Number(c.req.query("minScore") ?? 0) || 0;
  const source = c.req.query("source");
  const includeDismissed = c.req.query("dismissed") === "1";
  const where = ["l.tenant_id = ?"];
  const binds: (string | number)[] = [tenantId];
  if (!includeDismissed) where.push("l.status != 'dismissed'");
  if (minScore) {
    where.push("l.score >= ?");
    binds.push(minScore);
  }
  if (source) {
    where.push("s.source = ?");
    binds.push(source);
  }
  if (q) {
    where.push("(l.title LIKE ? OR s.body LIKE ?)");
    binds.push(`%${q}%`, `%${q}%`);
  }
  const { results } = await c.env.DB.prepare(
    `SELECT l.id, l.title, l.demand_type, l.score, l.confidence, l.priority, l.status, l.position, l.owner_id,
            u.name AS owner_name, l.created_at, l.updated_at, s.source, s.url, s.published_at, r.extraction,
            (SELECT COUNT(*) FROM lead_notes n WHERE n.lead_id = l.id AND n.tenant_id = l.tenant_id) AS notes
     FROM leads l
     JOIN source_records s ON s.id = l.source_record_id
     JOIN research_records r ON r.id = l.research_id AND r.tenant_id = l.tenant_id
     LEFT JOIN users u ON u.id = l.owner_id
     WHERE ${where.join(" AND ")}
     ORDER BY l.position ASC LIMIT 500`,
  )
    .bind(...binds)
    .all<BoardRow>();
  return c.json({
    leads: results.map(({ extraction, ...l }) => {
      const x = parseJson<Extraction | null>(extraction, null);
      return {
        ...l,
        summary: x?.summary ?? "",
        budget: x?.fields.budget.value ?? null,
        technologies: x?.fields.technologies.value ?? null,
        serviceMatch: x?.serviceFit.match ?? null,
      };
    }),
  });
});

leads.get("/export.csv", async (c) => {
  const { tenantId } = c.get("tenant");
  const { results } = await c.env.DB.prepare(
    `SELECT l.id, l.title, l.status, l.score, l.confidence, l.priority, l.demand_type, l.contact_note, l.created_at,
            s.source, s.url, s.published_at, r.extraction, r.score AS score_json
     FROM leads l JOIN source_records s ON s.id = l.source_record_id
     JOIN research_records r ON r.id = l.research_id AND r.tenant_id = l.tenant_id
     WHERE l.tenant_id = ? ORDER BY l.score DESC`,
  )
    .bind(tenantId)
    .all<Record<string, string | number | null>>();
  const header = ["title", "status", "score", "confidence", "priority", "demand", "need", "budget", "timeline", "technologies", "company", "buyer", "contact", "source", "url", "published", "reasons", "missing"];
  const cell = (v: unknown) => {
    const s = v == null ? "" : String(v);
    // Neutralise spreadsheet formula injection from scraped text.
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const lines = [header.join(",")];
  for (const r of results) {
    const x = parseJson<Extraction | null>(r.extraction as string, null);
    const s = parseJson<ScoreResult | null>(r.score_json as string, null);
    const f = (k: keyof Extraction["fields"]) => x?.fields[k].value ?? "";
    lines.push(
      [
        r.title, r.status, r.score, r.confidence, r.priority, r.demand_type, f("need"), f("budget"), f("timeline"),
        f("technologies"), f("company"), f("buyer"), r.contact_note ?? "", r.source, r.url,
        r.published_at ? new Date(Number(r.published_at)).toISOString() : "", s?.reasons.join("; ") ?? "", s?.missing.join("; ") ?? "",
      ]
        .map(cell)
        .join(","),
    );
  }
  await eventStmt(c.env.DB, tenantId, c.get("user").id, "lead", null, "exported", { count: results.length }).run();
  return new Response(lines.join("\n"), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="signalforge-leads-${new Date().toISOString().slice(0, 10)}.csv"`,
    },
  });
});

leads.get("/:id", async (c) => {
  const { tenantId } = c.get("tenant");
  const db = c.env.DB;
  const lead = await db
    .prepare(
      `SELECT l.*, u.name AS owner_name, r.extraction, r.score AS score_json, r.intelligence_version, r.filters_version, r.model, r.run_id,
              s.source, s.url, s.title AS source_title, s.body, s.meta, s.published_at, s.collected_at
       FROM leads l JOIN research_records r ON r.id = l.research_id AND r.tenant_id = l.tenant_id
       JOIN source_records s ON s.id = l.source_record_id
       LEFT JOIN users u ON u.id = l.owner_id
       WHERE l.id = ? AND l.tenant_id = ?`,
    )
    .bind(c.req.param("id"), tenantId)
    .first<Record<string, unknown>>();
  if (!lead) throw new HttpError(404, "Lead not found");
  const [notes, history, research] = await Promise.all([
    db
      .prepare(
        `SELECT n.id, n.body, n.created_at, u.name AS user_name FROM lead_notes n LEFT JOIN users u ON u.id = n.user_id
         WHERE n.tenant_id = ? AND n.lead_id = ? ORDER BY n.created_at DESC`,
      )
      .bind(tenantId, lead.id)
      .all(),
    db
      .prepare(
        `SELECT e.action, e.detail, e.created_at, u.name AS user_name FROM events e LEFT JOIN users u ON u.id = e.user_id
         WHERE e.tenant_id = ? AND e.entity = 'lead' AND e.entity_id = ? ORDER BY e.created_at DESC LIMIT 50`,
      )
      .bind(tenantId, lead.id)
      .all<{ detail: string } & Record<string, unknown>>(),
    db
      .prepare("SELECT status, trigger, company, contacts, people, steps, note, credits_used, updated_at FROM lead_research WHERE lead_id = ? AND tenant_id = ?")
      .bind(lead.id, tenantId)
      .first<Record<string, string | number | null>>(),
  ]);
  const { extraction, score_json, meta, ...rest } = lead;
  return c.json({
    lead: rest,
    extraction: parseJson(extraction as string, null),
    score: parseJson(score_json as string, null),
    meta: parseJson(meta as string, {}),
    notes: notes.results,
    history: history.results.map((h) => ({ ...h, detail: parseJson(h.detail, {}) })),
    research: research
      ? {
          ...research,
          company: parseJson(research.company as string, null),
          contacts: parseJson(research.contacts as string, []),
          people: parseJson(research.people as string, []),
          steps: parseJson(research.steps as string, []),
        }
      : null,
  });
});

leads.patch("/:id", async (c) => {
  const { tenantId } = c.get("tenant");
  const user = c.get("user");
  const body = z
    .object({
      status: z.enum(LEAD_STATUSES).optional(),
      position: z.number().finite().optional(),
      ownerId: z.string().max(64).nullable().optional(),
      contactNote: z.string().max(500).nullable().optional(),
    })
    .parse(await c.req.json());
  const db = c.env.DB;
  const lead = await db.prepare("SELECT id, status, owner_id FROM leads WHERE id = ? AND tenant_id = ?").bind(c.req.param("id"), tenantId).first<{ id: string; status: string; owner_id: string | null }>();
  if (!lead) throw new HttpError(404, "Lead not found");
  if (body.ownerId) {
    const m = await db.prepare("SELECT 1 AS x FROM memberships WHERE tenant_id = ? AND user_id = ?").bind(tenantId, body.ownerId).first();
    if (!m) throw new HttpError(422, "Owner must be a workspace member");
  }
  const sets: string[] = ["updated_at = ?"];
  const binds: (string | number | null)[] = [now()];
  if (body.status) (sets.push("status = ?"), binds.push(body.status));
  if (body.position !== undefined) (sets.push("position = ?"), binds.push(body.position));
  if (body.ownerId !== undefined) (sets.push("owner_id = ?"), binds.push(body.ownerId));
  if (body.contactNote !== undefined) (sets.push("contact_note = ?"), binds.push(body.contactNote));
  const stmts = [db.prepare(`UPDATE leads SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ?`).bind(...binds, lead.id, tenantId)];
  if (body.status && body.status !== lead.status) stmts.push(eventStmt(db, tenantId, user.id, "lead", lead.id, "status", { from: lead.status, to: body.status }));
  if (body.ownerId !== undefined && body.ownerId !== lead.owner_id) stmts.push(eventStmt(db, tenantId, user.id, "lead", lead.id, "owner", { to: body.ownerId }));
  if (body.contactNote !== undefined) stmts.push(eventStmt(db, tenantId, user.id, "lead", lead.id, "contact", {}));
  await db.batch(stmts);
  // Qualifying a lead is the moment contacts matter: research it if we haven't.
  if (body.status === "qualified" && lead.status !== "qualified") {
    const has = await db.prepare("SELECT 1 AS x FROM lead_research WHERE lead_id = ? AND tenant_id = ?").bind(lead.id, tenantId).first();
    if (!has) {
      await queueCompanyResearch(c.env, tenantId, lead.id, "auto", user.id);
      c.executionCtx.waitUntil(processJobs(c.env, { tenantId, maxJobs: 1, budgetMs: 60_000, concurrency: 1, types: ["enrich"] }).catch(() => 0));
    }
  }
  return c.json({ ok: true });
});

/** "Find contacts": run the company research agent for this lead now. */
leads.post("/:id/enrich", async (c) => {
  const { tenantId } = c.get("tenant");
  const db = c.env.DB;
  const lead = await db.prepare("SELECT id FROM leads WHERE id = ? AND tenant_id = ?").bind(c.req.param("id"), tenantId).first<{ id: string }>();
  if (!lead) throw new HttpError(404, "Lead not found");
  const cap = await db.prepare("SELECT daily_research_credits AS cap FROM tenants WHERE id = ?").bind(tenantId).first<{ cap: number }>();
  const used = await creditsUsedToday(c.env, tenantId);
  await queueCompanyResearch(c.env, tenantId, lead.id, "manual", c.get("user").id);
  c.executionCtx.waitUntil(processJobs(c.env, { tenantId, maxJobs: 1, budgetMs: 60_000, concurrency: 1, types: ["enrich"] }).catch(() => 0));
  return c.json({ queued: true, creditsUsedToday: used, dailyCredits: cap?.cap ?? 0 });
});

/** Draft a first message (email / LinkedIn / platform reply). Never sends anything. */
leads.post("/:id/draft", async (c) => {
  const { tenantId } = c.get("tenant");
  const body = z
    .object({
      channel: z.enum(["email", "linkedin", "platform"]),
      tone: z.enum(["concise", "friendly", "formal"]).default("concise"),
      person: z.string().max(120).optional(),
    })
    .parse(await c.req.json());
  const db = c.env.DB;
  const row = await db
    .prepare(
      `SELECT l.id, l.title, s.source, s.url, s.body, r.extraction, lr.company, lr.people, bp.data AS profile
       FROM leads l JOIN source_records s ON s.id = l.source_record_id
       JOIN research_records r ON r.id = l.research_id AND r.tenant_id = l.tenant_id
       LEFT JOIN lead_research lr ON lr.lead_id = l.id AND lr.tenant_id = l.tenant_id
       LEFT JOIN business_profiles bp ON bp.tenant_id = l.tenant_id
       WHERE l.id = ? AND l.tenant_id = ?`,
    )
    .bind(c.req.param("id"), tenantId)
    .first<{ id: string; title: string; source: string; url: string; body: string; extraction: string | null; company: string | null; people: string | null; profile: string | null }>();
  if (!row) throw new HttpError(404, "Lead not found");
  const people = parseJson<Person[]>(row.people, []);
  const recipient = (body.person ? people.find((p) => p.name === body.person) : people[0]) ?? null;
  const profile = BusinessProfile.safeParse(parseJson(row.profile, {}));
  const { draft, model } = await draftOutreach(c.env, {
    channel: body.channel,
    tone: body.tone,
    lead: { title: row.title, source: row.source, url: row.url, body: row.body },
    extraction: parseJson<Extraction | null>(row.extraction, null),
    company: parseJson(row.company, null),
    recipient,
    agency: profile.success ? profile.data : null,
    sender: { name: c.get("user").name },
  });
  await eventStmt(db, tenantId, c.get("user").id, "lead", row.id, "draft", { channel: body.channel }).run();
  return c.json({ draft, model, recipient: recipient?.name ?? null });
});

leads.post("/:id/notes", async (c) => {
  const { tenantId } = c.get("tenant");
  const { body } = z.object({ body: z.string().trim().min(1).max(4000) }).parse(await c.req.json());
  const db = c.env.DB;
  const lead = await db.prepare("SELECT id FROM leads WHERE id = ? AND tenant_id = ?").bind(c.req.param("id"), tenantId).first<{ id: string }>();
  if (!lead) throw new HttpError(404, "Lead not found");
  const id = newId("note");
  await db.batch([
    db.prepare("INSERT INTO lead_notes (id, tenant_id, lead_id, user_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?)").bind(id, tenantId, lead.id, c.get("user").id, body, now()),
    eventStmt(db, tenantId, c.get("user").id, "lead", lead.id, "note", {}),
  ]);
  return c.json({ id });
});
