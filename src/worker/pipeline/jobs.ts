/** D1-backed job queue: lease-based claiming, retries with exponential backoff
 *  (or the source's Retry-After), and run completion bookkeeping. A failure in
 *  one job never stops other connectors or tenants. */
import type { Env } from "../env";
import { newId, now } from "../lib/util";

export type JobType = "collect" | "research" | "enrich";

export interface JobRow {
  id: string;
  tenant_id: string;
  run_id: string | null;
  type: JobType;
  payload: string;
  status: string;
  attempts: number;
  max_attempts: number;
}

const LEASE_MS = 90_000;

export function enqueueStmt(
  db: D1Database,
  j: { tenantId: string; runId: string | null; type: JobType; payload: unknown; dedupeKey?: string; runAfter?: number },
): D1PreparedStatement {
  const t = now();
  return db
    .prepare(
      `INSERT OR IGNORE INTO jobs (id, tenant_id, run_id, type, payload, status, attempts, max_attempts, run_after, dedupe_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'pending', 0, 4, ?, ?, ?, ?)`,
    )
    .bind(newId("job"), j.tenantId, j.runId, j.type, JSON.stringify(j.payload), j.runAfter ?? t, j.dedupeKey ?? null, t, t);
}

/** Claim one ready job (optionally for one tenant). Returns null when idle. */
export async function claimJob(db: D1Database, tenantId?: string, types: JobType[] = ["collect", "research"]): Promise<JobRow | null> {
  const t = now();
  const where = `((status = 'pending' AND run_after <= ?1) OR (status = 'running' AND locked_until < ?1))`;
  const typeList = types.map((x) => `'${x}'`).join(",");
  const candidate = await db
    .prepare(
      `SELECT * FROM jobs WHERE ${where} AND type IN (${typeList}) ${tenantId ? "AND tenant_id = ?2" : ""}
       ORDER BY CASE type WHEN 'collect' THEN 0 ELSE 1 END, run_after LIMIT 1`,
    )
    .bind(...(tenantId ? [t, tenantId] : [t]))
    .first<JobRow>();
  if (!candidate) return null;
  const res = await db
    .prepare(`UPDATE jobs SET status = 'running', locked_until = ?2, attempts = attempts + 1, updated_at = ?1 WHERE id = ?3 AND ${where}`)
    .bind(t, t + LEASE_MS, candidate.id)
    .run();
  if (!res.meta.changes) return null; // another invocation won the race
  return { ...candidate, attempts: candidate.attempts + 1, status: "running" };
}

export async function completeJob(db: D1Database, job: JobRow): Promise<void> {
  await db.prepare("UPDATE jobs SET status = 'done', locked_until = NULL, updated_at = ? WHERE id = ?").bind(now(), job.id).run();
}

/** Put a job back without counting an attempt (e.g. daily AI budget used up). */
export async function deferJob(db: D1Database, job: JobRow, until: number, reason: string): Promise<void> {
  await db
    .prepare("UPDATE jobs SET status = 'pending', attempts = attempts - 1, run_after = ?, locked_until = NULL, last_error = ?, updated_at = ? WHERE id = ?")
    .bind(until, reason, now(), job.id)
    .run();
}

export async function failJob(
  db: D1Database,
  job: JobRow,
  err: unknown,
  retryable: boolean,
  retryAfterMs?: number,
): Promise<"retry" | "failed"> {
  const msg = (err instanceof Error ? err.message : String(err)).slice(0, 500);
  const t = now();
  if (retryable && job.attempts < job.max_attempts) {
    const backoff = retryAfterMs ?? Math.min(2 ** job.attempts * 60_000, 3_600_000);
    await db
      .prepare("UPDATE jobs SET status = 'pending', run_after = ?, locked_until = NULL, last_error = ?, updated_at = ? WHERE id = ?")
      .bind(t + backoff, msg, t, job.id)
      .run();
    return "retry";
  }
  await db
    .prepare("UPDATE jobs SET status = 'failed', locked_until = NULL, last_error = ?, updated_at = ? WHERE id = ?")
    .bind(msg, t, job.id)
    .run();
  return "failed";
}

export function bumpStatStmt(db: D1Database, runId: string, key: string, by = 1): D1PreparedStatement {
  const path = `$.${key.replace(/[^a-zA-Z0-9_]/g, "_")}`;
  return db
    .prepare(`UPDATE runs SET stats = json_set(stats, ?1, COALESCE(json_extract(stats, ?1), 0) + ?2) WHERE id = ?3`)
    .bind(path, by, runId);
}

/** Mark the run finished once it has no open jobs left. */
export async function settleRun(db: D1Database, runId: string): Promise<void> {
  const open = await db
    .prepare("SELECT COUNT(*) AS n FROM jobs WHERE run_id = ? AND status IN ('pending','running')")
    .bind(runId)
    .first<{ n: number }>();
  if ((open?.n ?? 0) > 0) return;
  const failed = await db
    .prepare("SELECT COUNT(*) AS n FROM jobs WHERE run_id = ? AND status = 'failed'")
    .bind(runId)
    .first<{ n: number }>();
  await db
    .prepare("UPDATE runs SET status = ?, finished_at = ? WHERE id = ? AND status IN ('queued','running')")
    .bind((failed?.n ?? 0) > 0 ? "partial" : "done", now(), runId)
    .run();
}

export type { Env };
