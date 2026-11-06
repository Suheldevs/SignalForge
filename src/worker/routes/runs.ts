import { Hono } from "hono";
import type { AppEnv } from "../env";
import { requireRole } from "../lib/auth";
import { HttpError, parseJson } from "../lib/util";
import { processJobs, startRun } from "../pipeline/runner";
import { sourceInfo } from "../sources";

export const runs = new Hono<AppEnv>();

runs.get("/", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT id, trigger, status, crawler_version, intelligence_version, filters_version, stats, error, created_at, started_at, finished_at
     FROM runs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 50`,
  )
    .bind(c.get("tenant").tenantId)
    .all<{ stats: string } & Record<string, unknown>>();
  return c.json({ runs: results.map((r) => ({ ...r, stats: parseJson(r.stats, {}) })) });
});

/** Manual "Run now". Starts the run and drains a few jobs in the background so
 *  results start appearing before the next cron tick. */
runs.post("/", async (c) => {
  requireRole(c, "admin");
  const { tenantId } = c.get("tenant");
  const res = await startRun(c.env, tenantId, "manual", c.get("user").id);
  c.executionCtx.waitUntil(processJobs(c.env, { tenantId, maxJobs: 4, budgetMs: 25_000, concurrency: 2 }).catch(() => 0));
  return c.json(res);
});

runs.get("/:id", async (c) => {
  const { tenantId } = c.get("tenant");
  const db = c.env.DB;
  const run = await db.prepare("SELECT * FROM runs WHERE id = ? AND tenant_id = ?").bind(c.req.param("id"), tenantId).first<{ stats: string } & Record<string, unknown>>();
  if (!run) throw new HttpError(404, "Run not found");
  const [jobs, records] = await Promise.all([
    db
      .prepare("SELECT type, status, attempts, last_error, payload, updated_at FROM jobs WHERE run_id = ? AND tenant_id = ? ORDER BY created_at LIMIT 300")
      .bind(run.id, tenantId)
      .all<{ payload: string } & Record<string, unknown>>(),
    db
      .prepare(
        `SELECT r.id, r.status, r.outcome, r.reasons, s.title, s.url, s.source, l.id AS lead_id, json_extract(r.score, '$.score') AS score
         FROM research_records r JOIN source_records s ON s.id = r.source_record_id
         LEFT JOIN leads l ON l.research_id = r.id AND l.tenant_id = r.tenant_id
         WHERE r.run_id = ? AND r.tenant_id = ? ORDER BY r.created_at DESC LIMIT 300`,
      )
      .bind(run.id, tenantId)
      .all<{ reasons: string } & Record<string, unknown>>(),
  ]);
  return c.json({
    run: { ...run, stats: parseJson(run.stats, {}) },
    jobs: jobs.results.map((j) => ({ ...j, payload: parseJson(j.payload, {}) })),
    records: records.results.map((r) => ({ ...r, reasons: parseJson(r.reasons, []) })),
  });
});

export const sources = new Hono<AppEnv>();

sources.get("/", async (c) => {
  const { tenantId } = c.get("tenant");
  const { results } = await c.env.DB.prepare(
    "SELECT source, query, last_seen_at, updated_at FROM checkpoints WHERE tenant_id = ? ORDER BY source, query",
  )
    .bind(tenantId)
    .all();
  const { results: totals } = await c.env.DB.prepare(
    `SELECT s.source, COUNT(*) AS researched, SUM(CASE WHEN r.outcome = 'lead' THEN 1 ELSE 0 END) AS leads
     FROM research_records r JOIN source_records s ON s.id = r.source_record_id WHERE r.tenant_id = ? GROUP BY s.source`,
  )
    .bind(tenantId)
    .all();
  return c.json({ sources: sourceInfo(), checkpoints: results, totals });
});
