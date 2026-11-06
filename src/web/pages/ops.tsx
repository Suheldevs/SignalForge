import * as React from "react";
import { ArrowRight, ArrowUpRight, CircleAlert, Cpu, Play, Radar, Sparkles, Workflow } from "lucide-react";
import { useApi } from "@/lib/api";
import { Link, navigate } from "@/lib/router";
import { canAdmin, useWorkspace } from "@/lib/session";
import type { BoardLead, Overview, RunRow } from "@/lib/types";
import { cn, formatDate, SOURCE_LABEL, timeAgo } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Empty, PageHeader, Skeleton } from "@/components/ui/misc";
import { runNow } from "@/components/app-shell";
import { DemandBadge, ScorePill, shortBudget } from "./board";

function Page({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto max-w-6xl px-4 py-6 md:px-8 md:py-10 animate-in-soft">{children}</div>;
}

const RUN_BADGE: Record<RunRow["status"], "info" | "success" | "warning" | "destructive" | "outline"> = {
  queued: "outline",
  running: "info",
  done: "success",
  partial: "warning",
  failed: "destructive",
};

export function RunStatus({ status }: { status: RunRow["status"] }) {
  return (
    <Badge variant={RUN_BADGE[status]} className="capitalize">
      {status === "running" && <span className="size-1.5 animate-pulse rounded-full bg-current" />}
      {status}
    </Badge>
  );
}

function Stat({ label, value, hint, icon }: { label: string; value: React.ReactNode; hint?: React.ReactNode; icon?: React.ReactNode }) {
  return (
    <Card className="min-w-0 overflow-hidden p-4 md:p-5">
      <div className="mb-3 flex min-w-0 items-center justify-between gap-2 md:mb-4">
        <span className="eyebrow truncate">{label}</span>
        <span className="hidden shrink-0 text-muted-foreground/70 sm:block [&_svg]:size-4">{icon}</span>
      </div>
      <div className="tabular truncate font-display text-[26px] leading-none md:text-[30px]">{value}</div>
      {hint && <div className="mt-2 truncate text-xs text-muted-foreground">{hint}</div>}
    </Card>
  );
}

/* ── Overview ────────────────────────────────────────────────────────────── */

export function OverviewPage() {
  const ws = useWorkspace();
  const { data } = useApi<Overview>(`/t/${ws.id}`, { refreshMs: 20_000 });
  const top = useApi<{ leads: BoardLead[] }>(`/t/${ws.id}/leads?minScore=55`);
  const best = (top.data?.leads ?? []).slice().sort((a, b) => b.score - a.score).slice(0, 5);
  const counts = data?.leadCounts ?? {};
  const open = (counts.new ?? 0) + (counts.reviewing ?? 0) + (counts.qualified ?? 0);

  return (
    <Page>
      <PageHeader
        title="Overview"
        description={data ? `Next scheduled crawl ${data.tenant.next_crawl_at ? timeAgo(data.tenant.next_crawl_at) : "— manual only"}` : " "}
        actions={
          canAdmin(ws) && (
            <Button size="sm" onClick={() => void runNow(ws.id)}>
              <Play /> Run now
            </Button>
          )
        }
      />
      {data && !data.ai.configured && (
        <div className="mb-6 flex items-center gap-3 rounded-lg border border-warning/30 bg-warning/8 px-4 py-3 text-[13px]">
          <CircleAlert className="size-4 text-warning" />
          AI research is not configured on this deployment (GEMINI_API_KEY). Posts will be collected but not researched.
        </div>
      )}
      <div className="grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-4">
        {data ? (
          <>
            <Stat label="Open leads" value={open} hint={`${counts.new ?? 0} new · ${counts.reviewing ?? 0} reviewing`} icon={<Sparkles />} />
            <Stat label="Qualified" value={counts.qualified ?? 0} hint={`${counts.dismissed ?? 0} dismissed`} icon={<ArrowUpRight />} />
            <Stat
              label="AI today"
              value={
                <>
                  {data.aiCallsToday}
                  <span className="text-lg font-medium text-muted-foreground">/{data.tenant.daily_ai_budget}</span>
                </>
              }
              hint={`posts researched · ${data.ai.model}`}
              icon={<Cpu />}
            />
            <Stat
              label="Last run"
              value={data.lastRun ? data.lastRun.stats.leads ?? 0 : "—"}
              hint={data.lastRun ? `leads, ${timeAgo(data.lastRun.created_at)}` : "No runs yet"}
              icon={<Workflow />}
            />
          </>
        ) : (
          [0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-32 rounded-xl" />)
        )}
      </div>

      <div className="mt-4 grid gap-4 md:mt-6 md:gap-6 lg:grid-cols-[1.6fr_1fr]">
        <Card className="min-w-0">
          <CardHeader className="flex-row flex-nowrap items-center justify-between">
            <div>
              <CardTitle>Top opportunities</CardTitle>
              <CardDescription>Highest scoring open leads</CardDescription>
            </div>
            <Button variant="ghost" size="sm" asChild>
              <Link to={`/w/${ws.id}/leads`}>
                Board <ArrowRight />
              </Link>
            </Button>
          </CardHeader>
          <CardContent className="grid gap-0.5 px-2 pt-2 md:px-3">
            {best.map((l) => (
              <button
                key={l.id}
                onClick={() => navigate(`/w/${ws.id}/leads/${l.id}`)}
                className="flex min-w-0 items-center gap-3 rounded-lg px-2 py-2.5 text-left transition-colors hover:bg-accent active:bg-accent"
              >
                <ScorePill score={l.score} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13.5px] font-medium">{l.title}</div>
                  <div className="truncate text-xs text-muted-foreground">
                    {SOURCE_LABEL[l.source]} · {timeAgo(l.published_at)}
                    {shortBudget(l.budget) && ` · ${shortBudget(l.budget)}`}
                  </div>
                </div>
                <span className="hidden sm:block">
                  <DemandBadge type={l.demand_type} short />
                </span>
              </button>
            ))}
            {top.data && best.length === 0 && <p className="px-2 py-8 text-center text-[13px] text-muted-foreground">No scored leads yet.</p>}
            {!top.data && <Skeleton className="h-40" />}
          </CardContent>
        </Card>

        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>Latest run</CardTitle>
            <CardDescription>Collection → pre-filter → research → qualification</CardDescription>
          </CardHeader>
          <CardContent>{data?.lastRun ? <Funnel run={data.lastRun} /> : <p className="text-[13px] text-muted-foreground">No runs yet.</p>}</CardContent>
        </Card>
      </div>
    </Page>
  );
}

function Funnel({ run }: { run: RunRow }) {
  const s = run.stats;
  const steps = [
    { label: "Collected", n: s.collected ?? 0 },
    { label: "Passed pre-filter", n: s.queued_research ?? 0 },
    { label: "Researched", n: s.researched ?? 0 },
    { label: "Qualified leads", n: s.leads ?? 0 },
  ];
  const max = Math.max(1, steps[0]!.n);
  return (
    <div className="grid gap-3">
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <RunStatus status={run.status} />
        <span>{formatDate(run.created_at)}</span>
      </div>
      {steps.map((st, i) => (
        <div key={st.label} className="grid gap-1">
          <div className="flex justify-between text-[13px]">
            <span className="text-muted-foreground">{st.label}</span>
            <span className="font-mono tabular-nums">{st.n}</span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-muted">
            <div className={cn("h-full rounded-full transition-all", i === steps.length - 1 ? "bg-signal" : "bg-foreground")} style={{ width: `${(st.n / max) * 100}%`, opacity: i === steps.length - 1 ? 1 : 1 - i * 0.2 }} />
          </div>
        </div>
      ))}
      {(s.deferred_budget ?? 0) > 0 && <p className="text-xs text-warning">{s.deferred_budget} posts waiting for tomorrow's AI budget.</p>}
    </div>
  );
}

/* ── Runs ────────────────────────────────────────────────────────────────── */

export function RunsPage() {
  const ws = useWorkspace();
  const { data } = useApi<{ runs: RunRow[] }>(`/t/${ws.id}/runs`, { refreshMs: 10_000 });
  return (
    <Page>
      <PageHeader
        title="Runs"
        description="Every crawl, with the exact config versions it used."
        actions={
          canAdmin(ws) && (
            <Button size="sm" onClick={() => void runNow(ws.id)}>
              <Play /> Run now
            </Button>
          )
        }
      />
      {!data && <Skeleton className="h-64 rounded-xl" />}
      {data && data.runs.length === 0 && <Empty icon={<Workflow />} title="No runs yet">Start one with Run now, or wait for the schedule.</Empty>}
      {data && data.runs.length > 0 && (
        <>
        <div className="grid gap-2 md:hidden">
          {data.runs.map((r) => (
            <button key={r.id} onClick={() => navigate(`/w/${ws.id}/runs/${r.id}`)} className="flex items-center gap-3 rounded-xl border bg-card p-4 text-left shadow-card active:bg-accent">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <RunStatus status={r.status} />
                  <span className="text-xs capitalize text-muted-foreground">{r.trigger} · {timeAgo(r.created_at)}</span>
                </div>
                <div className="tabular mt-2 flex gap-4 font-mono text-xs text-muted-foreground">
                  <span><b className="text-foreground">{r.stats.collected ?? 0}</b> collected</span>
                  <span><b className="text-foreground">{r.stats.researched ?? 0}</b> researched</span>
                  <span><b className="text-signal">{r.stats.leads ?? 0}</b> leads</span>
                </div>
              </div>
              <ArrowRight className="size-4 text-muted-foreground" />
            </button>
          ))}
        </div>
        <Card className="hidden overflow-hidden md:block">
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead>
                <tr className="border-b bg-surface/70 text-left">
                  {["Status", "Started", "Trigger", "Collected", "Researched", "Leads", "Configs", ""].map((h) => (
                    <th key={h} className="eyebrow px-4 py-3 font-semibold">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.runs.map((r) => (
                  <tr key={r.id} className="cursor-pointer border-b last:border-b-0 transition-colors hover:bg-accent/50" onClick={() => navigate(`/w/${ws.id}/runs/${r.id}`)}>
                    <td className="px-4 py-3">
                      <RunStatus status={r.status} />
                    </td>
                    <td className="px-4 py-3">{formatDate(r.created_at)}</td>
                    <td className="px-4 py-3 capitalize text-muted-foreground">{r.trigger}</td>
                    <td className="px-4 py-3 font-mono tabular-nums">{r.stats.collected ?? 0}</td>
                    <td className="px-4 py-3 font-mono tabular-nums">{r.stats.researched ?? 0}</td>
                    <td className="px-4 py-3 font-mono font-semibold tabular-nums text-signal">{r.stats.leads ?? 0}</td>
                    <td className="px-4 py-3 font-mono text-xs text-muted-foreground">
                      c{r.crawler_version}·i{r.intelligence_version}·f{r.filters_version}
                    </td>
                    <td className="px-4 py-3 text-right text-muted-foreground">
                      <ArrowRight className="ml-auto size-4" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
        </>
      )}
    </Page>
  );
}

interface RunDetail {
  run: RunRow;
  jobs: { type: string; status: string; attempts: number; last_error: string | null; payload: Record<string, string> }[];
  records: { id: string; status: string; outcome: string; reasons: string[]; title: string; url: string; source: string; lead_id: string | null; score: number | null }[];
}

export function RunDetailPage({ runId }: { runId: string }) {
  const ws = useWorkspace();
  const { data } = useApi<RunDetail>(`/t/${ws.id}/runs/${runId}`, { refreshMs: 8_000 });
  const [tab, setTab] = React.useState<"lead" | "filtered" | "skipped">("lead");
  if (!data) return <Page><Skeleton className="h-96 rounded-xl" /></Page>;
  const { run, jobs, records } = data;
  const failed = jobs.filter((j) => j.status === "failed" || j.last_error);
  const shown = records.filter((r) => r.outcome === tab);
  return (
    <Page>
      <div className="mb-2 text-[13px] text-muted-foreground">
        <Link to={`/w/${ws.id}/runs`} className="hover:text-foreground">
          Runs
        </Link>{" "}
        / {formatDate(run.created_at)}
      </div>
      <PageHeader
        title="Run details"
        description={`Crawler v${run.crawler_version} · Intelligence v${run.intelligence_version} · Filters v${run.filters_version}`}
        actions={<RunStatus status={run.status} />}
      />
      <div className="grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-4">
        <Stat label="Collected" value={run.stats.collected ?? 0} hint={`${run.stats.duplicates ?? 0} already seen`} />
        <Stat label="Skipped by pre-filter" value={run.stats.prefiltered_out ?? 0} hint="No AI spent" />
        <Stat label="Researched" value={run.stats.researched ?? 0} hint={`${run.stats.deferred_budget ?? 0} waiting on budget`} />
        <Stat label="Leads" value={run.stats.leads ?? 0} hint={`${run.stats.filtered ?? 0} filtered by rules`} />
      </div>

      {failed.length > 0 && (
        <Card className="mt-6 border-warning/40">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <CircleAlert className="size-4 text-warning" /> Connector issues
            </CardTitle>
            <CardDescription>A failing source or post never stops the others. Failed jobs retry with backoff.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-2 text-[13px]">
            {failed.slice(0, 10).map((j, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2">
                <Badge variant={j.status === "failed" ? "destructive" : "warning"}>{j.status}</Badge>
                <span className="font-medium">{j.type}</span>
                {j.payload.source && <span className="text-muted-foreground">{SOURCE_LABEL[j.payload.source]} · “{j.payload.query}”</span>}
                <span className="text-muted-foreground">· attempt {j.attempts}</span>
                <span className="w-full truncate font-mono text-xs text-muted-foreground">{j.last_error}</span>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <div className="no-scrollbar mt-8 mb-3 flex gap-1 overflow-x-auto">
        {(["lead", "filtered", "skipped"] as const).map((t) => (
          <Button key={t} variant={tab === t ? "secondary" : "ghost"} size="sm" onClick={() => setTab(t)} className="capitalize">
            {t === "lead" ? "Leads" : t === "filtered" ? "Filtered by rules" : "Skipped before AI"}
            <span className="font-mono text-xs text-muted-foreground">{records.filter((r) => r.outcome === t).length}</span>
          </Button>
        ))}
      </div>
      <Card className="divide-y">
        {shown.length === 0 && <p className="p-8 text-center text-[13px] text-muted-foreground">Nothing here.</p>}
        {shown.map((r) => (
          <div key={r.id} className="flex items-start gap-3 px-4 py-3">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                {r.lead_id ? (
                  <Link to={`/w/${ws.id}/leads/${r.lead_id}`} className="truncate text-[13px] font-medium hover:underline">
                    {r.title}
                  </Link>
                ) : (
                  <a href={r.url} target="_blank" rel="noreferrer" className="truncate text-[13px] font-medium hover:underline">
                    {r.title}
                  </a>
                )}
              </div>
              <div className="mt-0.5 text-xs text-muted-foreground">
                {SOURCE_LABEL[r.source]} {r.reasons.length > 0 && `· ${r.reasons.join(" · ")}`}
              </div>
            </div>
            {r.score != null && <span className={cn("font-mono text-xs tabular-nums")}>{r.score}</span>}
          </div>
        ))}
      </Card>
    </Page>
  );
}

/* ── Sources ─────────────────────────────────────────────────────────────── */

export function SourcesPage() {
  const ws = useWorkspace();
  const { data } = useApi<{
    sources: { id: string; label: string; shareable: boolean; access: string }[];
    checkpoints: { source: string; query: string; last_seen_at: number | null; updated_at: number }[];
    totals: { source: string; researched: number; leads: number }[];
  }>(`/t/${ws.id}/sources`);
  return (
    <Page>
      <PageHeader title="Sources" description="Official or public APIs first. Each connector has its own access terms and checkpoints." />
      {!data && <Skeleton className="h-64 rounded-xl" />}
      <div className="grid gap-4 md:grid-cols-2">
        {data?.sources.map((s) => {
          const t = data.totals.find((x) => x.source === s.id);
          const cps = data.checkpoints.filter((c) => c.source === s.id);
          return (
            <Card key={s.id}>
              <CardHeader className="flex-row items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-surface text-primary">
                    <Radar className="size-4" />
                  </div>
                  <div>
                    <CardTitle>{s.label}</CardTitle>
                    <CardDescription>{s.access}</CardDescription>
                  </div>
                </div>
                <Badge variant={s.shareable ? "secondary" : "outline"}>{s.shareable ? "Shared collection" : "Tenant-scoped"}</Badge>
              </CardHeader>
              <CardContent className="grid gap-4">
                <div className="flex flex-wrap gap-x-8 gap-y-3">
                  <div>
                    <div className="tabular font-display text-[24px] leading-none">{t?.researched ?? 0}</div>
                    <div className="text-xs text-muted-foreground">posts evaluated</div>
                  </div>
                  <div>
                    <div className="tabular font-display text-[24px] leading-none">{t?.leads ?? 0}</div>
                    <div className="text-xs text-muted-foreground">leads</div>
                  </div>
                  <div>
                    <div className="tabular font-display text-[24px] leading-none text-signal">{t?.researched ? Math.round(((t.leads ?? 0) / t.researched) * 100) : 0}%</div>
                    <div className="text-xs text-muted-foreground">yield</div>
                  </div>
                </div>
                <div>
                  <div className="eyebrow mb-2">Query checkpoints</div>
                  <div className="grid gap-1">
                    {cps.length === 0 && <p className="text-[13px] text-muted-foreground">Not crawled yet.</p>}
                    {cps.map((c) => (
                      <div key={c.query} className="flex justify-between gap-3 text-[13px]">
                        <span className="truncate">{c.query}</span>
                        <span className="shrink-0 text-xs text-muted-foreground">{timeAgo(c.updated_at)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
      <p className="mt-6 text-xs text-muted-foreground">
        SignalForge does not bypass logins, paywalls, CAPTCHAs or rate limits. Sources are queried with Retry-After respected and exponential backoff.
      </p>
    </Page>
  );
}
