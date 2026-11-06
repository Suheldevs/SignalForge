/** SignalForge Worker: JSON API under /api, SPA assets for everything else,
 *  and a cron trigger that schedules crawls and drains the job queue. */
import { Hono } from "hono";
import { ZodError } from "zod";
import type { AppEnv, Env } from "./env";
import { csrfGuard, requireTenant, requireUser } from "./lib/auth";
import { HttpError } from "./lib/util";
import { auth } from "./routes/auth";
import { google } from "./routes/google";
import { workspace } from "./routes/workspace";
import { leads } from "./routes/leads";
import { runs, sources } from "./routes/runs";
import { capture, ext } from "./routes/capture";
import { enqueueDueRuns, processJobs } from "./pipeline/runner";

const app = new Hono<AppEnv>();

app.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: err.message, detail: err.detail ?? null }, err.status as 400);
  if (err instanceof ZodError) {
    return c.json({ error: err.issues[0]?.message ?? "Invalid request", detail: err.flatten() }, 422);
  }
  if (err instanceof SyntaxError) return c.json({ error: "Invalid JSON body" }, 400);
  console.error("unhandled", err);
  return c.json({ error: "Something went wrong" }, 500);
});

app.use("/api/*", async (c, next) => {
  await next();
  c.header("cache-control", "no-store");
  c.header("x-content-type-options", "nosniff");
});
app.use("/api/*", csrfGuard);

app.get("/api/health", (c) => c.json({ ok: true }));

/** Internal: drain a few jobs in this (fresh) invocation. Called by the cron via SELF. */
app.post("/api/internal/drain", async (c) => {
  const token = c.env.INTERNAL_TOKEN;
  if (!token || c.req.header("x-internal") !== token) return c.json({ error: "Not found" }, 404);
  const body = (await c.req.json().catch(() => ({}))) as { types?: ("collect" | "research" | "enrich")[]; maxJobs?: number; concurrency?: number };
  const n = await processJobs(c.env, {
    types: body.types,
    maxJobs: Math.min(body.maxJobs ?? 4, 6),
    concurrency: Math.min(body.concurrency ?? 2, 4),
    budgetMs: 25_000,
  });
  return c.json({ processed: n });
});
app.route("/api/auth/google", google);
app.route("/api/auth", auth);

app.use("/api/t/:tenantId/*", requireUser, requireTenant);
app.use("/api/t/:tenantId", requireUser, requireTenant);
app.route("/api/t/:tenantId", workspace);
app.route("/api/t/:tenantId/leads", leads);
app.route("/api/t/:tenantId/runs", runs);
app.route("/api/t/:tenantId/sources", sources);
app.route("/api/t/:tenantId/capture", capture);

app.use("/api/ext/*", requireUser);
app.route("/api/ext", ext);

app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));
app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

/** Free-plan Workers allow ~50 D1 queries per invocation and a research job uses
 *  ~8, so one invocation can't do much. Fan out to fresh invocations via SELF:
 *  5 children × 4 jobs for crawl/research, 1 child for company research. */
async function drainFanOut(env: Env) {
  if (!env.SELF || !env.INTERNAL_TOKEN) {
    await processJobs(env, { maxJobs: 4, budgetMs: 25_000, concurrency: 2 });
    return;
  }
  const call = (body: unknown) =>
    env.SELF!.fetch("https://signalforge.internal/api/internal/drain", {
      method: "POST",
      headers: { "content-type": "application/json", "x-sf": "1", "x-internal": env.INTERNAL_TOKEN! },
      body: JSON.stringify(body),
    });
  const jobs = [
    ...Array.from({ length: 5 }, () => call({ types: ["collect", "research"], maxJobs: 4, concurrency: 2 })),
    call({ types: ["enrich"], maxJobs: 1, concurrency: 1 }),
  ];
  await Promise.allSettled(jobs);
}

export default {
  fetch: app.fetch,
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      (async () => {
        await enqueueDueRuns(env);
        // Stay well inside free-plan subrequest limits: ~1 fetch per job.
        await drainFanOut(env);
      })().catch((err) => console.error("cron failed", err)),
    );
  },
} satisfies ExportedHandler<Env>;
