/** Orchestration: start runs, collect from sources, research, score, create
 *  leads. Called from the cron handler and from "Run now". */
import type { Env } from "../env";
import type { ConfigKind, CrawlerConfig, EngineConfigs, SourceId } from "../../shared/schemas";
import { activeConfigs } from "../config/store";
import { SOURCES } from "../sources";
import { SourceError, type NormalizedRecord, type SourceMeta } from "../sources/types";
import { GeminiError } from "../lib/gemini";
import { eventStmt } from "../lib/events";
import { HttpError, newId, now, parseJson, sha256, utcDay } from "../lib/util";
import { buildExtraction } from "./evidence";
import { bumpStatStmt, claimJob, completeJob, deferJob, enqueueStmt, failJob, settleRun, type JobRow, type JobType } from "./jobs";
import { queueCompanyResearch, researchCompany } from "../enrich/agent";
import { prefilter } from "./prefilter";
import { researchRecord } from "./research";
import { scoreExtraction } from "./score";

const HOUR = 3_600_000;

/* ── Starting runs ───────────────────────────────────────────────────────── */

export async function startRun(env: Env, tenantId: string, trigger: "schedule" | "manual", userId: string | null) {
  const db = env.DB;
  const cfg = await activeConfigs(db, tenantId);
  if (!cfg) throw new HttpError(409, "Approve the engine configurations before running a crawl");

  const busy = await db
    .prepare("SELECT id FROM runs WHERE tenant_id = ? AND status IN ('queued','running') AND created_at > ? LIMIT 1")
    .bind(tenantId, now() - 2 * HOUR)
    .first<{ id: string }>();
  if (busy) throw new HttpError(409, "A run is already in progress", { runId: busy.id });

  const runId = newId("run");
  const t = now();
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO runs (id, tenant_id, trigger, status, crawler_version, intelligence_version, filters_version, stats, created_at)
         VALUES (?, ?, ?, 'queued', ?, ?, ?, '{}', ?)`,
      )
      .bind(runId, tenantId, trigger, cfg.crawler.version, cfg.intelligence.version, cfg.filters.version, t),
  ];
  let n = 0;
  for (const [sourceId, plan] of Object.entries(cfg.crawler.data.sources) as [SourceId, CrawlerConfig["sources"]["freelancer"]][]) {
    if (!plan.enabled) continue;
    for (const query of plan.queries) {
      stmts.push(
        enqueueStmt(db, {
          tenantId,
          runId,
          type: "collect",
          payload: { source: sourceId, query, limit: plan.maxPerRun },
          dedupeKey: `collect:${runId}:${sourceId}:${query}`,
        }),
      );
      n++;
    }
  }
  if (n === 0) throw new HttpError(409, "No sources are enabled in the crawler configuration");
  stmts.push(
    db
      .prepare("UPDATE tenants SET next_crawl_at = ? + crawl_interval_hours * 3600000 WHERE id = ?")
      .bind(t, tenantId),
  );
  stmts.push(eventStmt(db, tenantId, userId, "run", runId, "started", { trigger, collectJobs: n }));
  await db.batch(stmts);
  return { runId, collectJobs: n };
}

export async function enqueueDueRuns(env: Env): Promise<number> {
  const { results } = await env.DB.prepare(
    "SELECT id FROM tenants WHERE onboarding_state = 'active' AND next_crawl_at IS NOT NULL AND next_crawl_at <= ? LIMIT 10",
  )
    .bind(now())
    .all<{ id: string }>();
  let started = 0;
  for (const t of results) {
    try {
      await startRun(env, t.id, "schedule", null);
      started++;
    } catch {
      // Busy or not configured: push the schedule forward so we don't spin.
      await env.DB.prepare("UPDATE tenants SET next_crawl_at = ? WHERE id = ?").bind(now() + HOUR, t.id).run();
    }
  }
  return started;
}

/* ── Draining the queue ──────────────────────────────────────────────────── */

/** Drain the queue with a few jobs in flight at once. Jobs are almost entirely
 *  network wait (source APIs, Gemini), so concurrency multiplies throughput
 *  without adding meaningful CPU. Claims are atomic, so lanes never collide. */
export async function processJobs(env: Env, opts: { tenantId?: string; maxJobs: number; budgetMs: number; concurrency?: number; types?: JobType[] }) {
  const deadline = now() + opts.budgetMs;
  let processed = 0;
  const lane = async () => {
    while (processed < opts.maxJobs && now() < deadline) {
      const job = await claimJob(env.DB, opts.tenantId, opts.types);
      if (!job) return;
      processed++;
      await runJob(env, job);
    }
  };
  await Promise.all(Array.from({ length: opts.concurrency ?? 4 }, lane));
  return processed;
}

async function runJob(env: Env, job: JobRow) {
  {
    try {
      if (job.run_id) {
        await env.DB.prepare("UPDATE runs SET status = 'running', started_at = COALESCE(started_at, ?) WHERE id = ? AND status = 'queued'")
          .bind(now(), job.run_id)
          .run();
      }
      if (job.type === "collect") await handleCollect(env, job);
      else if (job.type === "enrich") {
        const p = parseJson<{ leadId: string; trigger: "auto" | "manual"; userId: string | null }>(job.payload, { leadId: "", trigger: "auto", userId: null });
        await researchCompany(env, job.tenant_id, p.leadId, p.trigger, p.userId);
        await completeJob(env.DB, job);
      } else await handleResearch(env, job);
    } catch (err) {
      const retryable =
        err instanceof SourceError ? err.retryable : err instanceof GeminiError ? err.retryable : true;
      const outcome = await failJob(env.DB, job, err, retryable, err instanceof SourceError ? err.retryAfterMs : undefined);
      if (job.type === "enrich") {
        const leadId = parseJson<{ leadId: string }>(job.payload, { leadId: "" }).leadId;
        await env.DB.prepare("UPDATE lead_research SET status = ?, note = ?, updated_at = ? WHERE lead_id = ? AND tenant_id = ?")
          .bind(outcome === "retry" ? "queued" : "failed", outcome === "retry" ? "Retrying shortly…" : `Research failed: ${err instanceof Error ? err.message.slice(0, 160) : "error"}`, now(), leadId, job.tenant_id)
          .run();
      }
      if (job.run_id) await bumpStatStmt(env.DB, job.run_id, outcome === "retry" ? "retries" : `${job.type}_failed`).run();
    }
    if (job.run_id) await settleRun(env.DB, job.run_id);
  }
}

/* ── Collect ─────────────────────────────────────────────────────────────── */

interface RunRow {
  id: string;
  tenant_id: string;
  crawler_version: number;
  intelligence_version: number;
  filters_version: number;
}

async function loadRunConfigs(db: D1Database, run: RunRow): Promise<EngineConfigs> {
  const { results } = await db
    .prepare(
      `SELECT kind, data FROM config_versions WHERE tenant_id = ?1 AND (
         (kind = 'crawler' AND version = ?2) OR (kind = 'intelligence' AND version = ?3) OR (kind = 'filters' AND version = ?4))`,
    )
    .bind(run.tenant_id, run.crawler_version, run.intelligence_version, run.filters_version)
    .all<{ kind: ConfigKind; data: string }>();
  const out: Partial<EngineConfigs> = {};
  for (const r of results) (out as Record<string, unknown>)[r.kind] = parseJson(r.data, null);
  if (!out.crawler || !out.intelligence || !out.filters) throw new SourceError("Run configuration missing", false);
  return out as EngineConfigs;
}

async function loadRun(db: D1Database, job: JobRow): Promise<RunRow> {
  const run = await db
    .prepare("SELECT id, tenant_id, crawler_version, intelligence_version, filters_version FROM runs WHERE id = ? AND tenant_id = ?")
    .bind(job.run_id, job.tenant_id)
    .first<RunRow>();
  if (!run) throw new SourceError("Run not found", false);
  return run;
}

async function handleCollect(env: Env, job: JobRow) {
  const db = env.DB;
  const { source, query, limit } = parseJson<{ source: SourceId; query: string; limit: number }>(job.payload, {
    source: "freelancer",
    query: "",
    limit: 20,
  });
  const adapter = SOURCES[source];
  if (!adapter) throw new SourceError(`Unknown source ${source}`, false);
  const run = await loadRun(db, job);
  const cfg = await loadRunConfigs(db, run);
  const t = now();

  const cp = await db
    .prepare("SELECT last_seen_at FROM checkpoints WHERE tenant_id = ? AND source = ? AND query = ?")
    .bind(job.tenant_id, source, query)
    .first<{ last_seen_at: number | null }>();
  const floor = t - cfg.crawler.maxAgeDays * 86_400_000;
  // One hour overlap so records published during the last run are not missed; dedupe absorbs repeats.
  const since = Math.max(floor, (cp?.last_seen_at ?? 0) - HOUR);

  const { records, newest } = await adapter.fetchPage({ query, limit, since });
  const scopeKey = adapter.shareable ? "" : job.tenant_id;

  const stmts: D1PreparedStatement[] = [];
  for (const r of records) {
    const hash = await sha256(`${r.title}\n${r.body}\n${r.status ?? ""}`);
    stmts.push(
      db
        .prepare(
          `INSERT INTO source_records (id, source, source_record_id, scope_key, url, title, body, meta, published_at, collected_at, content_hash, source_status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (source, source_record_id, scope_key) DO UPDATE SET
             title = excluded.title, body = excluded.body, meta = excluded.meta, source_status = excluded.source_status,
             content_hash = excluded.content_hash, collected_at = excluded.collected_at
           WHERE source_records.content_hash != excluded.content_hash`,
        )
        .bind(newId("src"), source, r.sourceRecordId, scopeKey, r.url, r.title.slice(0, 300), r.body.slice(0, 20_000), JSON.stringify(r.meta), r.publishedAt, t, hash, r.status),
    );
  }
  stmts.push(
    db
      .prepare(
        `INSERT INTO checkpoints (tenant_id, source, query, cursor, last_seen_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?)
         ON CONFLICT (tenant_id, source, query) DO UPDATE SET last_seen_at = MAX(COALESCE(checkpoints.last_seen_at, 0), COALESCE(excluded.last_seen_at, 0)), updated_at = excluded.updated_at`,
      )
      .bind(job.tenant_id, source, query, newest, t),
  );
  stmts.push(bumpStatStmt(db, run.id, "collected", records.length));
  stmts.push(bumpStatStmt(db, run.id, `src_${source}`, records.length));
  await db.batch(stmts);

  if (records.length) {
    const ids = records.map((r) => r.sourceRecordId);
    const marks = ids.map(() => "?").join(",");
    const { results: rows } = await db
      .prepare(`SELECT id, source_record_id FROM source_records WHERE source = ? AND scope_key = ? AND source_record_id IN (${marks})`)
      .bind(source, scopeKey, ...ids)
      .all<{ id: string; source_record_id: string }>();
    const internal = new Map(rows.map((r) => [r.source_record_id, r.id]));
    const { results: done } = await db
      .prepare(`SELECT source_record_id FROM research_records WHERE tenant_id = ? AND source_record_id IN (${rows.map(() => "?").join(",") || "''"})`)
      .bind(job.tenant_id, ...rows.map((r) => r.id))
      .all<{ source_record_id: string }>();
    const already = new Set(done.map((d) => d.source_record_id));

    const follow: D1PreparedStatement[] = [];
    let queued = 0;
    let skipped = 0;
    for (const r of records) {
      const id = internal.get(r.sourceRecordId);
      if (!id || already.has(id)) continue;
      const pf = prefilter(r, cfg.crawler, cfg.filters, t);
      if (!pf.pass) {
        skipped++;
        follow.push(
          db
            .prepare(
              `INSERT OR IGNORE INTO research_records (id, tenant_id, source_record_id, run_id, intelligence_version, filters_version, status, outcome, reasons, created_at)
               VALUES (?, ?, ?, ?, ?, ?, 'prefiltered', 'skipped', ?, ?)`,
            )
            .bind(newId("res"), job.tenant_id, id, run.id, run.intelligence_version, run.filters_version, JSON.stringify(pf.reasons), t),
        );
      } else {
        queued++;
        follow.push(
          enqueueStmt(db, {
            tenantId: job.tenant_id,
            runId: run.id,
            type: "research",
            payload: { sourceRecordId: id },
            dedupeKey: `research:${job.tenant_id}:${id}`,
          }),
        );
      }
    }
    follow.push(bumpStatStmt(db, run.id, "prefiltered_out", skipped));
    follow.push(bumpStatStmt(db, run.id, "queued_research", queued));
    follow.push(bumpStatStmt(db, run.id, "duplicates", records.length - skipped - queued));
    await db.batch(follow);
  }
  await completeJob(db, job);
}

/* ── Research + score ────────────────────────────────────────────────────── */

export interface SourceRow {
  id: string;
  source: string;
  source_record_id: string;
  url: string;
  title: string;
  body: string;
  meta: string;
  published_at: number | null;
  source_status: string | null;
  scope_key: string;
}

export function rowToRecord(r: SourceRow): NormalizedRecord {
  return {
    sourceRecordId: r.source_record_id,
    url: r.url,
    title: r.title,
    body: r.body,
    meta: parseJson<SourceMeta>(r.meta, {}),
    publishedAt: r.published_at,
    status: r.source_status,
  };
}

/** Atomically reserve one AI call from today's budget. */
export async function reserveAiCall(db: D1Database, tenantId: string): Promise<boolean> {
  const tenant = await db.prepare("SELECT daily_ai_budget FROM tenants WHERE id = ?").bind(tenantId).first<{ daily_ai_budget: number }>();
  const limit = tenant?.daily_ai_budget ?? 0;
  if (limit <= 0) return false;
  const row = await db
    .prepare(
      `INSERT INTO ai_usage (tenant_id, day, calls) VALUES (?1, ?2, 1)
       ON CONFLICT (tenant_id, day) DO UPDATE SET calls = calls + 1 WHERE calls < ?3
       RETURNING calls`,
    )
    .bind(tenantId, utcDay(), limit)
    .first<{ calls: number }>();
  return !!row;
}

export interface ResearchOutcome {
  status: "lead" | "filtered" | "budget" | "exists";
  researchId?: string;
  leadId?: string | null;
  score?: number | null;
  reasons: string[];
  summary?: string;
  demandType?: string;
}

export interface ResearchInput {
  tenantId: string;
  src: SourceRow;
  versions: { intelligence: number; filters: number };
  cfg: Pick<EngineConfigs, "intelligence" | "filters">;
  runId: string | null;
  /** Prefilled contact path (e.g. emails the poster wrote in a captured post). */
  contactNote?: string | null;
}

/** Research one source record for one tenant, score it and create the lead if it
 *  passes. Shared by the crawler's research jobs and the Capture extension. */
export async function researchSource(env: Env, input: ResearchInput): Promise<ResearchOutcome> {
  const db = env.DB;
  const { tenantId, src, runId } = input;

  const existing = await db
    .prepare(
      `SELECT r.id, r.outcome, r.reasons, json_extract(r.score, '$.score') AS score, json_extract(r.extraction, '$.summary') AS summary,
              json_extract(r.extraction, '$.demandType') AS demand, l.id AS lead_id
       FROM research_records r LEFT JOIN leads l ON l.research_id = r.id AND l.tenant_id = r.tenant_id
       WHERE r.tenant_id = ? AND r.source_record_id = ?`,
    )
    .bind(tenantId, src.id)
    .first<{ id: string; outcome: string; reasons: string; score: number | null; summary: string | null; demand: string | null; lead_id: string | null }>();
  if (existing) {
    return {
      status: "exists",
      researchId: existing.id,
      leadId: existing.lead_id,
      score: existing.score,
      reasons: parseJson<string[]>(existing.reasons, []),
      summary: existing.summary ?? undefined,
      demandType: existing.demand ?? undefined,
    };
  }

  if (!(await reserveAiCall(db, tenantId))) return { status: "budget", reasons: ["Daily AI budget reached"] };

  const record = rowToRecord(src);
  const { data, model } = await researchRecord(env, input.cfg.intelligence, record);
  const extraction = buildExtraction(data, record);
  const t = now();
  const score = scoreExtraction(extraction, record.publishedAt, input.cfg.filters, t, input.cfg.intelligence.requiredFields);
  const researchId = newId("res");
  const reasons = score.passed ? score.reasons : score.rejections;

  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT OR IGNORE INTO research_records (id, tenant_id, source_record_id, run_id, intelligence_version, filters_version, status, extraction, score, outcome, reasons, model, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'researched', ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        researchId,
        tenantId,
        src.id,
        runId,
        input.versions.intelligence,
        input.versions.filters,
        JSON.stringify(extraction),
        JSON.stringify(score),
        score.passed ? "lead" : "filtered",
        JSON.stringify(reasons),
        model,
        t,
      ),
  ];
  if (runId) stmts.push(bumpStatStmt(db, runId, "researched"), bumpStatStmt(db, runId, score.passed ? "leads" : "filtered"));
  let leadId: string | null = null;
  if (score.passed) {
    leadId = newId("lead");
    stmts.push(
      leadInsertStmt(db, {
        leadId,
        tenantId,
        researchId,
        srcId: src.id,
        title: record.title,
        demandType: extraction.demandType,
        score: score.score,
        confidence: score.confidence,
        priority: score.priority ?? "normal",
        contactNote: input.contactNote ?? null,
      }),
      eventStmt(db, tenantId, null, "lead", leadId, "created", { score: score.score, runId }),
    );
  }
  await db.batch(stmts);
  if (leadId && score.priority === "high") await queueCompanyResearch(env, tenantId, leadId, "auto", null);
  return {
    status: score.passed ? "lead" : "filtered",
    researchId,
    leadId,
    score: score.score,
    reasons,
    summary: extraction.summary,
    demandType: extraction.demandType,
  };
}

export function leadInsertStmt(
  db: D1Database,
  l: { leadId: string; tenantId: string; researchId: string; srcId: string; title: string; demandType: string; score: number; confidence: number; priority: string; contactNote: string | null },
): D1PreparedStatement {
  const t = now();
  return db
    .prepare(
      `INSERT OR IGNORE INTO leads (id, tenant_id, research_id, source_record_id, title, demand_type, score, confidence, priority, status, position, contact_note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?, ?)`,
    )
    .bind(l.leadId, l.tenantId, l.researchId, l.srcId, l.title.slice(0, 200), l.demandType, l.score, l.confidence, l.priority, -t, l.contactNote, t, t);
}

/** Versions + configs to research with: the run's (crawler jobs) or the active ones (captures). */
async function researchContext(db: D1Database, job: JobRow) {
  if (job.run_id) {
    const run = await loadRun(db, job);
    const cfg = await loadRunConfigs(db, run);
    return { runId: run.id, versions: { intelligence: run.intelligence_version, filters: run.filters_version }, cfg };
  }
  const active = await activeConfigs(db, job.tenant_id);
  if (!active) throw new SourceError("No active configuration", false);
  return {
    runId: null,
    versions: { intelligence: active.intelligence.version, filters: active.filters.version },
    cfg: { intelligence: active.intelligence.data, filters: active.filters.data },
  };
}

async function handleResearch(env: Env, job: JobRow) {
  const db = env.DB;
  const { sourceRecordId, contactNote } = parseJson<{ sourceRecordId: string; contactNote?: string | null }>(job.payload, { sourceRecordId: "" });
  const src = await db
    .prepare("SELECT * FROM source_records WHERE id = ? AND (scope_key = '' OR scope_key = ?)")
    .bind(sourceRecordId, job.tenant_id)
    .first<SourceRow>();
  if (!src) throw new SourceError("Source record missing", false);
  const ctx = await researchContext(db, job);
  const out = await researchSource(env, { tenantId: job.tenant_id, src, ...ctx, contactNote });
  if (out.status === "budget") {
    const tomorrow = new Date(utcDay() + "T00:00:00Z").getTime() + 86_400_000 + 5 * 60_000;
    await deferJob(db, job, tomorrow, "Daily AI budget reached");
    if (ctx.runId) await bumpStatStmt(db, ctx.runId, "deferred_budget").run();
    return;
  }
  await completeJob(db, job);
}
