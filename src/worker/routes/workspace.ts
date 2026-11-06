/** Workspace-level routes: overview, business profile, engine configs,
 *  settings, members and invites, activity. Mounted under /api/t/:tenantId. */
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { BusinessProfile, CONFIG_KINDS, ROLES, type ConfigKind } from "../../shared/schemas";
import { requireRole } from "../lib/auth";
import { eventStmt, logEvent } from "../lib/events";
import { HttpError, newId, now, parseJson, randomToken, sha256, utcDay } from "../lib/util";
import { activateVersion, createVersion, latestByStatus, listVersions } from "../config/store";
import { generateConfigs } from "../config/generate";
import { sourceInfo } from "../sources";
import { hasLlm, llmLabel } from "../lib/llm";
import { creditsUsedToday } from "../enrich/providers";

export const workspace = new Hono<AppEnv>();

const kindParam = (k: string): ConfigKind => {
  if (!(CONFIG_KINDS as readonly string[]).includes(k)) throw new HttpError(404, "Unknown config kind");
  return k as ConfigKind;
};

workspace.get("/", async (c) => {
  const { tenantId, role } = c.get("tenant");
  const db = c.env.DB;
  const [tenant, counts, usage, lastRun] = await Promise.all([
    db
      .prepare("SELECT id, name, slug, onboarding_state, daily_ai_budget, daily_research_credits, crawl_interval_hours, next_crawl_at, created_at FROM tenants WHERE id = ?")
      .bind(tenantId)
      .first(),
    db
      .prepare("SELECT status, COUNT(*) AS n FROM leads WHERE tenant_id = ? GROUP BY status")
      .bind(tenantId)
      .all<{ status: string; n: number }>(),
    db.prepare("SELECT calls FROM ai_usage WHERE tenant_id = ? AND day = ?").bind(tenantId, utcDay()).first<{ calls: number }>(),
    db
      .prepare("SELECT id, status, stats, created_at, finished_at FROM runs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 1")
      .bind(tenantId)
      .first<{ stats: string } & Record<string, unknown>>(),
  ]);
  return c.json({
    tenant,
    role,
    leadCounts: Object.fromEntries(counts.results.map((r) => [r.status, r.n])),
    aiCallsToday: usage?.calls ?? 0,
    researchCreditsToday: await creditsUsedToday(c.env, tenantId),
    research: { configured: !!c.env.FIRECRAWL_API_KEY },
    ai: { configured: hasLlm(c.env), model: llmLabel(c.env) },
    lastRun: lastRun ? { ...lastRun, stats: parseJson(lastRun.stats, {}) } : null,
  });
});

/* ── Business profile ────────────────────────────────────────────────────── */

workspace.get("/profile", async (c) => {
  const row = await c.env.DB.prepare("SELECT data, updated_at FROM business_profiles WHERE tenant_id = ?")
    .bind(c.get("tenant").tenantId)
    .first<{ data: string; updated_at: number }>();
  return c.json({ profile: row ? parseJson(row.data, null) : null, updatedAt: row?.updated_at ?? null });
});

workspace.put("/profile", async (c) => {
  requireRole(c, "admin");
  const { tenantId } = c.get("tenant");
  const profile = BusinessProfile.parse(await c.req.json());
  const db = c.env.DB;
  await db.batch([
    db
      .prepare(
        `INSERT INTO business_profiles (tenant_id, data, updated_at, updated_by) VALUES (?, ?, ?, ?)
         ON CONFLICT (tenant_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      )
      .bind(tenantId, JSON.stringify(profile), now(), c.get("user").id),
    db.prepare("UPDATE tenants SET name = ? WHERE id = ? AND onboarding_state = 'profile'").bind(profile.agencyName, tenantId),
    eventStmt(db, tenantId, c.get("user").id, "tenant", tenantId, "profile_saved"),
  ]);
  return c.json({ profile });
});

/* ── Engine configurations ───────────────────────────────────────────────── */

workspace.post("/configs/generate", async (c) => {
  requireRole(c, "admin");
  const { tenantId } = c.get("tenant");
  const db = c.env.DB;
  const row = await db.prepare("SELECT data FROM business_profiles WHERE tenant_id = ?").bind(tenantId).first<{ data: string }>();
  if (!row) throw new HttpError(409, "Save the business profile first");
  const profile = BusinessProfile.parse(parseJson(row.data, {}));
  const { configs, origin, warning } = await generateConfigs(c.env, profile);
  const userId = c.get("user").id;
  for (const kind of CONFIG_KINDS) {
    await createVersion(db, tenantId, kind, configs[kind], { origin, userId, status: "draft", note: "Generated from business profile" });
  }
  await db.batch([
    db.prepare("UPDATE tenants SET onboarding_state = 'review' WHERE id = ? AND onboarding_state = 'profile'").bind(tenantId),
    eventStmt(db, tenantId, userId, "config", null, "generated", { origin }),
  ]);
  return c.json({ origin, warning: warning ?? null, drafts: await latestByStatus(db, tenantId, "draft") });
});

workspace.get("/configs", async (c) => {
  const { tenantId } = c.get("tenant");
  const [active, draft] = await Promise.all([
    latestByStatus(c.env.DB, tenantId, "active"),
    latestByStatus(c.env.DB, tenantId, "draft"),
  ]);
  return c.json({ active, draft, sources: sourceInfo() });
});

workspace.get("/configs/:kind/versions", async (c) => {
  return c.json({ versions: await listVersions(c.env.DB, c.get("tenant").tenantId, kindParam(c.req.param("kind"))) });
});

/** Save an edited config. activate=true makes it live immediately (after onboarding). */
workspace.put("/configs/:kind", async (c) => {
  requireRole(c, "admin");
  const { tenantId } = c.get("tenant");
  const kind = kindParam(c.req.param("kind"));
  const body = z.object({ data: z.unknown(), activate: z.boolean().default(false), note: z.string().max(200).optional() }).parse(await c.req.json());
  const version = await createVersion(c.env.DB, tenantId, kind, body.data, {
    origin: "edited",
    userId: c.get("user").id,
    status: body.activate ? "active" : "draft",
    note: body.note,
  });
  await logEvent(c.env.DB, tenantId, c.get("user").id, "config", kind, body.activate ? "activated" : "draft_saved", { version });
  return c.json({ version });
});

/** Approve all pending drafts; the first approval finishes onboarding and schedules the first crawl. */
workspace.post("/configs/approve", async (c) => {
  requireRole(c, "admin");
  const { tenantId } = c.get("tenant");
  const db = c.env.DB;
  const drafts = await latestByStatus(db, tenantId, "draft");
  const activated: Record<string, number> = {};
  for (const kind of CONFIG_KINDS) {
    const d = drafts[kind];
    if (d) {
      await activateVersion(db, tenantId, kind, d.version);
      activated[kind] = d.version;
    }
  }
  const active = await latestByStatus(db, tenantId, "active");
  if (!active.crawler || !active.intelligence || !active.filters) throw new HttpError(409, "All three configurations are required");
  await db.batch([
    db
      .prepare("UPDATE tenants SET onboarding_state = 'active', next_crawl_at = COALESCE(next_crawl_at, ?) WHERE id = ?")
      .bind(now(), tenantId),
    eventStmt(db, tenantId, c.get("user").id, "config", null, "approved", activated),
  ]);
  return c.json({ activated });
});

workspace.post("/configs/:kind/:version/activate", async (c) => {
  requireRole(c, "admin");
  const { tenantId } = c.get("tenant");
  const kind = kindParam(c.req.param("kind"));
  const version = Number(c.req.param("version"));
  await activateVersion(c.env.DB, tenantId, kind, version);
  await logEvent(c.env.DB, tenantId, c.get("user").id, "config", kind, "rolled_back", { version });
  return c.json({ ok: true });
});

/* ── Settings ────────────────────────────────────────────────────────────── */

workspace.patch("/settings", async (c) => {
  requireRole(c, "admin");
  const { tenantId } = c.get("tenant");
  const body = z
    .object({
      name: z.string().trim().min(1).max(80).optional(),
      dailyAiBudget: z.number().int().min(0).max(1000).optional(),
      crawlIntervalHours: z.number().int().min(0).max(168).optional(),
      dailyResearchCredits: z.number().int().min(0).max(500).optional(),
    })
    .parse(await c.req.json());
  const db = c.env.DB;
  const stmts: D1PreparedStatement[] = [];
  if (body.name) stmts.push(db.prepare("UPDATE tenants SET name = ? WHERE id = ?").bind(body.name, tenantId));
  if (body.dailyAiBudget != null) stmts.push(db.prepare("UPDATE tenants SET daily_ai_budget = ? WHERE id = ?").bind(body.dailyAiBudget, tenantId));
  if (body.dailyResearchCredits != null) stmts.push(db.prepare("UPDATE tenants SET daily_research_credits = ? WHERE id = ?").bind(body.dailyResearchCredits, tenantId));
  if (body.crawlIntervalHours != null) {
    // 0 = manual only.
    stmts.push(
      db
        .prepare("UPDATE tenants SET crawl_interval_hours = ?, next_crawl_at = CASE WHEN ? = 0 THEN NULL ELSE COALESCE(next_crawl_at, ?) END WHERE id = ?")
        .bind(body.crawlIntervalHours, body.crawlIntervalHours, now() + body.crawlIntervalHours * 3_600_000, tenantId),
    );
  }
  stmts.push(eventStmt(db, tenantId, c.get("user").id, "tenant", tenantId, "settings_updated", body));
  await db.batch(stmts);
  return c.json({ ok: true });
});

/* ── Members + invites ───────────────────────────────────────────────────── */

workspace.get("/members", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT u.id, u.email, u.name, m.role, m.created_at FROM memberships m JOIN users u ON u.id = m.user_id
     WHERE m.tenant_id = ? ORDER BY m.created_at`,
  )
    .bind(c.get("tenant").tenantId)
    .all();
  const { results: invites } = await c.env.DB.prepare(
    "SELECT email, role, expires_at, created_at FROM invites WHERE tenant_id = ? AND used_at IS NULL AND expires_at > ? ORDER BY created_at DESC",
  )
    .bind(c.get("tenant").tenantId, now())
    .all();
  return c.json({ members: results, invites });
});

workspace.post("/invites", async (c) => {
  requireRole(c, "admin");
  const { tenantId, role: myRole } = c.get("tenant");
  const body = z
    .object({
      email: z.string().trim().toLowerCase().email().max(200).optional(),
      role: z.enum(ROLES).default("member"),
      /** Owners can mint a link that lets someone create their own workspace (internal-first growth). */
      kind: z.enum(["member", "workspace"]).default("member"),
    })
    .parse(await c.req.json());
  if (body.role === "owner" && myRole !== "owner") throw new HttpError(403, "Only owners can invite owners");
  if (body.kind === "workspace" && myRole !== "owner") throw new HttpError(403, "Only owners can create workspace invites");
  const token = randomToken(24);
  const t = now();
  await c.env.DB.batch([
    c.env.DB.prepare(
      "INSERT INTO invites (token_hash, tenant_id, email, role, created_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).bind(await sha256(token), body.kind === "workspace" ? null : tenantId, body.email ?? null, body.kind === "workspace" ? "owner" : body.role, c.get("user").id, t + 7 * 86_400_000, t),
    eventStmt(c.env.DB, tenantId, c.get("user").id, "member", null, "invited", { email: body.email ?? null, kind: body.kind }),
  ]);
  const origin = new URL(c.req.url).origin;
  return c.json({ url: `${origin}/invite/${token}`, expiresAt: t + 7 * 86_400_000 });
});

workspace.patch("/members/:userId", async (c) => {
  requireRole(c, "owner");
  const { tenantId } = c.get("tenant");
  const { role } = z.object({ role: z.enum(ROLES) }).parse(await c.req.json());
  const userId = c.req.param("userId");
  if (userId === c.get("user").id && role !== "owner") await assertAnotherOwner(c.env.DB, tenantId, userId);
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE memberships SET role = ? WHERE tenant_id = ? AND user_id = ?").bind(role, tenantId, userId),
    eventStmt(c.env.DB, tenantId, c.get("user").id, "member", userId, "role_changed", { role }),
  ]);
  return c.json({ ok: true });
});

workspace.delete("/members/:userId", async (c) => {
  const { tenantId } = c.get("tenant");
  const userId = c.req.param("userId");
  if (userId !== c.get("user").id) requireRole(c, "owner");
  await assertAnotherOwner(c.env.DB, tenantId, userId);
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM memberships WHERE tenant_id = ? AND user_id = ?").bind(tenantId, userId),
    eventStmt(c.env.DB, tenantId, c.get("user").id, "member", userId, "removed"),
  ]);
  return c.json({ ok: true });
});

async function assertAnotherOwner(db: D1Database, tenantId: string, leavingUserId: string) {
  const n = await db
    .prepare("SELECT COUNT(*) AS n FROM memberships WHERE tenant_id = ? AND role = 'owner' AND user_id != ?")
    .bind(tenantId, leavingUserId)
    .first<{ n: number }>();
  const isOwner = await db
    .prepare("SELECT 1 AS x FROM memberships WHERE tenant_id = ? AND user_id = ? AND role = 'owner'")
    .bind(tenantId, leavingUserId)
    .first();
  if (isOwner && (n?.n ?? 0) === 0) throw new HttpError(409, "A workspace needs at least one owner");
}

/* ── Capture extension tokens (per user, per workspace) ──────────────────── */

workspace.get("/tokens", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT id, name, last_used_at, created_at FROM api_tokens WHERE tenant_id = ? AND user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC",
  )
    .bind(c.get("tenant").tenantId, c.get("user").id)
    .all();
  return c.json({ tokens: results });
});

workspace.post("/tokens", async (c) => {
  const { tenantId } = c.get("tenant");
  const { name } = z.object({ name: z.string().trim().min(1).max(60).default("Chrome extension") }).parse(await c.req.json().catch(() => ({})));
  const n = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM api_tokens WHERE tenant_id = ? AND user_id = ? AND revoked_at IS NULL")
    .bind(tenantId, c.get("user").id)
    .first<{ n: number }>();
  if ((n?.n ?? 0) >= 10) throw new HttpError(409, "Revoke an old token first (max 10)");
  const token = `sfc_${randomToken(32)}`;
  const id = newId("tok");
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO api_tokens (id, tenant_id, user_id, name, token_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)").bind(
      id,
      tenantId,
      c.get("user").id,
      name,
      await sha256(token),
      now(),
    ),
    eventStmt(c.env.DB, tenantId, c.get("user").id, "member", c.get("user").id, "token_created", { name }),
  ]);
  // Shown once; only the hash is stored.
  return c.json({ id, token });
});

workspace.delete("/tokens/:id", async (c) => {
  const { tenantId } = c.get("tenant");
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND tenant_id = ? AND user_id = ?").bind(now(), c.req.param("id"), tenantId, c.get("user").id),
    eventStmt(c.env.DB, tenantId, c.get("user").id, "member", c.get("user").id, "token_revoked"),
  ]);
  return c.json({ ok: true });
});

/* ── Activity ────────────────────────────────────────────────────────────── */

workspace.get("/activity", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT e.id, e.entity, e.entity_id, e.action, e.detail, e.created_at, u.name AS user_name
     FROM events e LEFT JOIN users u ON u.id = e.user_id WHERE e.tenant_id = ? ORDER BY e.created_at DESC LIMIT 100`,
  )
    .bind(c.get("tenant").tenantId)
    .all<{ detail: string } & Record<string, unknown>>();
  return c.json({ events: results.map((e) => ({ ...e, detail: parseJson(e.detail, {}) })) });
});
