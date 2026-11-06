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

export default {
  fetch: app.fetch,
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      (async () => {
        await enqueueDueRuns(env);
        // Stay well inside free-plan subrequest limits: ~1 fetch per job.
        await processJobs(env, { maxJobs: 16, budgetMs: 25_000, concurrency: 4 });
        // Company research is heavier (search + several page reads): a small lane of its own.
        await processJobs(env, { maxJobs: 2, budgetMs: 25_000, concurrency: 2, types: ["enrich"] });
      })().catch((err) => console.error("cron failed", err)),
    );
  },
} satisfies ExportedHandler<Env>;
