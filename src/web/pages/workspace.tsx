import * as React from "react";
import { toast } from "sonner";
import { Copy, History, KeyRound, Link2, MoreHorizontal, Pencil, Puzzle, RotateCcw, Sparkles, UserPlus } from "lucide-react";
import { CONFIG_KINDS, type ConfigKind } from "@shared/schemas";
import { api, invalidate, useApi } from "@/lib/api";
import { canAdmin, useMe, useWorkspace } from "@/lib/session";
import type { ConfigRow, ConfigsResponse, Overview } from "@/lib/types";
import { formatDate, timeAgo } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import {
  Avatar,
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  PageHeader,
  Skeleton,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/misc";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/overlay";
import { CONFIG_META, ConfigEditor } from "@/components/config-editor";
import { EditDialog } from "./onboarding";

function Page({ children, narrow }: { children: React.ReactNode; narrow?: boolean }) {
  return <div className={`mx-auto ${narrow ? "max-w-3xl" : "max-w-6xl"} px-6 py-8 animate-in-soft`}>{children}</div>;
}

/* ── Configuration ───────────────────────────────────────────────────────── */

export function ConfigPage() {
  const ws = useWorkspace();
  const q = useApi<ConfigsResponse>(`/t/${ws.id}/configs`);
  const [tab, setTab] = React.useState<ConfigKind>("crawler");
  const [editing, setEditing] = React.useState<ConfigKind | null>(null);
  const [history, setHistory] = React.useState<ConfigKind | null>(null);
  const admin = canAdmin(ws);

  return (
    <Page>
      <PageHeader
        title="Configuration"
        description="Three engines, configured for your business. Every change creates a version; runs record the versions they used."
        actions={
          admin && (
            <Button variant="outline" size="sm" onClick={() => setHistory(tab)}>
              <History /> Version history
            </Button>
          )
        }
      />
      <Tabs value={tab} onValueChange={(v) => setTab(v as ConfigKind)}>
        <TabsList>
          {CONFIG_KINDS.map((k) => (
            <TabsTrigger key={k} value={k}>
              {CONFIG_META[k].title}
              {q.data?.active[k] && <span className="font-mono text-[11px] text-muted-foreground">v{q.data.active[k]!.version}</span>}
              {q.data?.draft[k] && <Badge variant="warning">draft</Badge>}
            </TabsTrigger>
          ))}
        </TabsList>
        {CONFIG_KINDS.map((k) => {
          const row = q.data?.active[k];
          return (
            <TabsContent key={k} value={k}>
              {!q.data && <Skeleton className="h-96 rounded-xl" />}
              {q.data && !row && <p className="text-[13px] text-muted-foreground">Not configured yet — finish onboarding.</p>}
              {row && (
                <Card>
                  <CardHeader className="flex-row items-start justify-between border-b pb-5">
                    <div>
                      <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{CONFIG_META[k].eyebrow}</div>
                      <CardTitle className="mt-1">
                        Active version {row.version}
                        {row.origin === "generated" && (
                          <Badge variant="violet" className="ml-2 align-middle">
                            <Sparkles /> AI-assisted
                          </Badge>
                        )}
                      </CardTitle>
                      <CardDescription>Activated {timeAgo(row.activated_at ?? row.created_at)}</CardDescription>
                    </div>
                    {admin && (
                      <Button size="sm" onClick={() => setEditing(k)}>
                        <Pencil /> Edit
                      </Button>
                    )}
                  </CardHeader>
                  <CardContent className="pointer-events-none select-text opacity-95 [&_input]:pointer-events-none [&_button]:pointer-events-none">
                    <ConfigEditor kind={k} value={row.data} onChange={() => {}} />
                  </CardContent>
                </Card>
              )}
            </TabsContent>
          );
        })}
      </Tabs>
      {editing && q.data?.active[editing] && (
        <EditDialog
          kind={editing}
          initial={(q.data.draft[editing] ?? q.data.active[editing])!.data}
          activate
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void q.reload();
          }}
        />
      )}
      {history && <HistoryDialog kind={history} onClose={() => setHistory(null)} onChanged={() => void q.reload()} />}
    </Page>
  );
}

function HistoryDialog({ kind, onClose, onChanged }: { kind: ConfigKind; onClose: () => void; onChanged: () => void }) {
  const ws = useWorkspace();
  const { data, reload } = useApi<{ versions: ConfigRow[] }>(`/t/${ws.id}/configs/${kind}/versions`);
  const activate = async (v: number) => {
    try {
      await api(`/t/${ws.id}/configs/${kind}/${v}/activate`, { method: "POST" });
      toast.success(`Version ${v} is now active`);
      invalidate(`/t/${ws.id}/configs`);
      await reload();
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Rollback failed");
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <div>
          <DialogTitle>{CONFIG_META[kind].title} versions</DialogTitle>
          <DialogDescription>Roll back to any earlier version. The current one is archived, never deleted.</DialogDescription>
        </div>
        <div className="scroll-thin -mx-2 max-h-[60svh] overflow-y-auto">
          {!data && <Skeleton className="h-40" />}
          {data?.versions.map((v) => (
            <div key={v.id} className="flex items-center gap-3 rounded-md px-2 py-2.5 hover:bg-accent/60">
              <span className="w-9 font-mono text-[13px] font-semibold">v{v.version}</span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-[13px]">
                  <Badge variant={v.status === "active" ? "success" : v.status === "draft" ? "warning" : "outline"}>{v.status}</Badge>
                  <span className="text-muted-foreground">{v.origin}</span>
                </div>
                <div className="text-xs text-muted-foreground">{formatDate(v.created_at)}</div>
              </div>
              {v.status !== "active" && (
                <Button variant="outline" size="xs" onClick={() => void activate(v.version)}>
                  <RotateCcw /> Activate
                </Button>
              )}
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* ── Members ─────────────────────────────────────────────────────────────── */

interface Member {
  id: string;
  email: string;
  name: string;
  role: "owner" | "admin" | "member";
  created_at: number;
}

export function MembersPage() {
  const ws = useWorkspace();
  const me = useMe();
  const { data, reload } = useApi<{ members: Member[]; invites: { email: string | null; role: string; expires_at: number }[] }>(`/t/${ws.id}/members`);
  const [invite, setInvite] = React.useState(false);

  const setRole = async (m: Member, role: Member["role"]) => {
    try {
      await api(`/t/${ws.id}/members/${m.id}`, { method: "PATCH", body: { role } });
      toast.success(`${m.name} is now ${role}`);
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed");
    }
  };
  const remove = async (m: Member) => {
    if (!confirm(`Remove ${m.name} from ${ws.name}?`)) return;
    try {
      await api(`/t/${ws.id}/members/${m.id}`, { method: "DELETE" });
      toast.success("Member removed");
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed");
    }
  };

  return (
    <Page narrow>
      <PageHeader
        title="Members"
        description="Everyone here sees this workspace's leads, runs and settings — nothing from other workspaces."
        actions={
          canAdmin(ws) && (
            <Button size="sm" onClick={() => setInvite(true)}>
              <UserPlus /> Invite
            </Button>
          )
        }
      />
      <Card className="divide-y">
        {!data && <Skeleton className="m-4 h-32" />}
        {data?.members.map((m) => (
          <div key={m.id} className="flex items-center gap-3 px-4 py-3">
            <Avatar name={m.name} className="size-8 text-xs" />
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-medium">
                {m.name} {m.id === me.data?.user?.id && <span className="text-muted-foreground">(you)</span>}
              </div>
              <div className="truncate text-xs text-muted-foreground">{m.email}</div>
            </div>
            <Badge variant="outline" className="capitalize">
              {m.role}
            </Badge>
            {ws.role === "owner" && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon-xs" aria-label="Member actions">
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {(["owner", "admin", "member"] as const)
                    .filter((r) => r !== m.role)
                    .map((r) => (
                      <DropdownMenuItem key={r} onSelect={() => void setRole(m, r)} className="capitalize">
                        Make {r}
                      </DropdownMenuItem>
                    ))}
                  <DropdownMenuItem onSelect={() => void remove(m)} className="text-destructive">
                    Remove
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        ))}
      </Card>
      {data && data.invites.length > 0 && (
        <>
          <h2 className="mb-3 mt-8 text-[13px] font-semibold">Pending invites</h2>
          <Card className="divide-y">
            {data.invites.map((i, n) => (
              <div key={n} className="flex items-center justify-between px-4 py-3 text-[13px]">
                <span>{i.email ?? "Anyone with the link"}</span>
                <span className="text-xs text-muted-foreground">
                  {i.role} · expires {timeAgo(i.expires_at)}
                </span>
              </div>
            ))}
          </Card>
        </>
      )}
      {invite && <InviteDialog onClose={() => (setInvite(false), void reload())} />}
    </Page>
  );
}

function InviteDialog({ onClose }: { onClose: () => void }) {
  const ws = useWorkspace();
  const [email, setEmail] = React.useState("");
  const [role, setRole] = React.useState<"member" | "admin">("member");
  const [kind, setKind] = React.useState<"member" | "workspace">("member");
  const [url, setUrl] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const create = async () => {
    setBusy(true);
    try {
      const r = await api<{ url: string }>(`/t/${ws.id}/invites`, { body: { email: email || undefined, role, kind } });
      setUrl(r.url);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <div>
          <DialogTitle>Invite</DialogTitle>
          <DialogDescription>Links expire in 7 days and work once. SignalForge doesn't send email — share the link yourself.</DialogDescription>
        </div>
        {url ? (
          <div className="grid gap-3">
            <div className="flex gap-2">
              <Input readOnly value={url} className="font-mono text-xs" onFocus={(e) => e.target.select()} />
              <Button
                variant="outline"
                size="icon"
                aria-label="Copy link"
                onClick={() => void navigator.clipboard.writeText(url).then(() => toast.success("Link copied"))}
              >
                <Copy />
              </Button>
            </div>
            <Button onClick={onClose}>Done</Button>
          </div>
        ) : (
          <div className="grid gap-4">
            {ws.role === "owner" && (
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    ["member", "Join this workspace"],
                    ["workspace", "Create their own workspace"],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    onClick={() => setKind(k)}
                    className={`rounded-lg border p-3 text-left text-[13px] transition-colors ${kind === k ? "border-foreground/50 bg-accent" : "hover:bg-accent/50"}`}
                  >
                    <div className="font-medium">{label}</div>
                    <div className="text-xs text-muted-foreground">{k === "member" ? "Teammate access" : "Another agency (tenant)"}</div>
                  </button>
                ))}
              </div>
            )}
            <Field label="Email (optional)" hint="If set, only this email can use the link.">
              <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="teammate@agency.com" />
            </Field>
            {kind === "member" && (
              <Field label="Role">
                <div className="flex gap-2">
                  {(["member", "admin"] as const).map((r) => (
                    <Button key={r} variant={role === r ? "default" : "outline"} size="sm" onClick={() => setRole(r)} className="capitalize">
                      {r}
                    </Button>
                  ))}
                </div>
              </Field>
            )}
            <Button onClick={create} loading={busy}>
              <Link2 /> Create invite link
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/* ── Activity ────────────────────────────────────────────────────────────── */

export function ActivityPage() {
  const ws = useWorkspace();
  const { data } = useApi<{ events: { id: string; entity: string; action: string; detail: Record<string, unknown>; created_at: number; user_name: string | null }[] }>(
    `/t/${ws.id}/activity`,
  );
  return (
    <Page narrow>
      <PageHeader title="Activity" description="Audit trail for this workspace." />
      {!data && <Skeleton className="h-64" />}
      <ol className="relative grid gap-5 border-l pl-6">
        {data?.events.map((e) => (
          <li key={e.id} className="relative text-[13px]">
            <span className="absolute -left-[29px] top-1 size-2.5 rounded-full border-2 border-background bg-muted-foreground/50" />
            <div>
              <span className="font-medium">{e.user_name ?? "SignalForge"}</span>{" "}
              <span className="text-muted-foreground">
                {e.action.replace(/_/g, " ")} {e.entity}
              </span>
            </div>
            <div className="text-xs text-muted-foreground">{formatDate(e.created_at)}</div>
          </li>
        ))}
      </ol>
    </Page>
  );
}

/* ── Settings ────────────────────────────────────────────────────────────── */

export function SettingsPage() {
  const ws = useWorkspace();
  const { data, reload } = useApi<Overview>(`/t/${ws.id}`);
  const [name, setName] = React.useState("");
  const [budget, setBudget] = React.useState(50);
  const [interval, setIntervalH] = React.useState(6);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    if (data) {
      setName(data.tenant.name);
      setBudget(data.tenant.daily_ai_budget);
      setIntervalH(data.tenant.crawl_interval_hours);
    }
  }, [data]);
  const admin = canAdmin(ws);
  const save = async () => {
    setBusy(true);
    try {
      await api(`/t/${ws.id}/settings`, { method: "PATCH", body: { name, dailyAiBudget: budget, crawlIntervalHours: interval } });
      toast.success("Settings saved");
      invalidate("/auth/me");
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Save failed");
    } finally {
      setBusy(false);
    }
  };
  if (!data) return <Page narrow><Skeleton className="h-80" /></Page>;
  return (
    <Page narrow>
      <PageHeader title="Settings" description="Workspace name, schedule and AI budget." />
      <div className="grid gap-6">
        <Card>
          <CardHeader>
            <CardTitle>Workspace</CardTitle>
          </CardHeader>
          <CardContent>
            <Field label="Name">
              <Input value={name} onChange={(e) => setName(e.target.value)} disabled={!admin} className="max-w-sm" />
            </Field>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Schedule</CardTitle>
            <CardDescription>How often SignalForge crawls your sources automatically.</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex flex-wrap gap-2">
              {[
                [0, "Manual only"],
                [1, "Hourly"],
                [6, "Every 6 hours"],
                [12, "Every 12 hours"],
                [24, "Daily"],
              ].map(([h, label]) => (
                <Button key={h} variant={interval === h ? "default" : "outline"} size="sm" disabled={!admin} onClick={() => setIntervalH(h as number)}>
                  {label}
                </Button>
              ))}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>AI budget</CardTitle>
            <CardDescription>
              Maximum posts researched by {data.ai.model} per day (UTC). Posts over the limit wait for the next day. Used today: {data.aiCallsToday}.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-4">
              <input
                type="range"
                min={0}
                max={300}
                step={10}
                value={budget}
                disabled={!admin}
                onChange={(e) => setBudget(Number(e.target.value))}
                className="h-1.5 flex-1 accent-foreground"
                aria-label="Daily AI budget"
              />
              <span className="w-24 text-right font-mono text-[13px] tabular-nums">{budget} / day</span>
            </div>
          </CardContent>
          {admin && (
            <CardFooter className="justify-end">
              <Button size="sm" onClick={save} loading={busy}>
                Save changes
              </Button>
            </CardFooter>
          )}
        </Card>
        <ExtensionCard />
      </div>
    </Page>
  );
}

function ExtensionCard() {
  const ws = useWorkspace();
  const { data, reload } = useApi<{ tokens: { id: string; name: string; last_used_at: number | null; created_at: number }[] }>(`/t/${ws.id}/tokens`);
  const [fresh, setFresh] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const create = async () => {
    setBusy(true);
    try {
      const r = await api<{ token: string }>(`/t/${ws.id}/tokens`, { body: { name: "Chrome extension" } });
      setFresh(r.token);
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(false);
    }
  };
  const revoke = async (id: string) => {
    if (!confirm("Revoke this token? The extension using it will be disconnected.")) return;
    await api(`/t/${ws.id}/tokens/${id}`, { method: "DELETE" });
    toast.success("Token revoked");
    await reload();
  };
  return (
    <Card id="extension">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Puzzle className="size-4" /> Chrome extension
        </CardTitle>
        <CardDescription>
          SignalForge Capture sends the post you're reading — Upwork, LinkedIn, Reddit, X, Freelancer or any page — to this workspace, where it's researched
          and scored straight away. It only reads a page when you click it.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-5">
        <ol className="grid gap-3 text-[13px]">
          {[
            <>
              <a href="/signalforge-capture.zip" download className="font-medium underline underline-offset-4">
                Download the extension
              </a>{" "}
              and unzip it.
            </>,
            <>
              Open <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">chrome://extensions</code>, turn on <b>Developer mode</b>, click{" "}
              <b>Load unpacked</b> and pick the <b>signalforge-capture</b> folder.
            </>,
            <>Create a connect token below and paste it into the extension.</>,
          ].map((step, i) => (
            <li key={i} className="flex gap-3">
              <span className="flex size-5 shrink-0 items-center justify-center rounded-full border text-[11px] font-semibold">{i + 1}</span>
              <span className="leading-relaxed">{step}</span>
            </li>
          ))}
        </ol>

        {fresh && (
          <div className="grid gap-2 rounded-lg border border-success/40 bg-success/5 p-3">
            <div className="text-[13px] font-medium">Copy your token now — it won't be shown again.</div>
            <div className="flex gap-2">
              <Input readOnly value={fresh} className="font-mono text-xs" onFocus={(e) => e.target.select()} />
              <Button variant="outline" size="icon" aria-label="Copy token" onClick={() => void navigator.clipboard.writeText(fresh).then(() => toast.success("Token copied"))}>
                <Copy />
              </Button>
            </div>
          </div>
        )}

        <div className="grid gap-1">
          {data?.tokens.map((t) => (
            <div key={t.id} className="flex items-center gap-3 rounded-md px-2 py-2 text-[13px] hover:bg-accent/50">
              <KeyRound className="size-4 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <div className="font-medium">{t.name}</div>
                <div className="text-xs text-muted-foreground">
                  Created {timeAgo(t.created_at)} · {t.last_used_at ? `last used ${timeAgo(t.last_used_at)}` : "never used"}
                </div>
              </div>
              <Button variant="ghost" size="xs" onClick={() => void revoke(t.id)}>
                Revoke
              </Button>
            </div>
          ))}
        </div>
      </CardContent>
      <CardFooter className="justify-between">
        <span className="text-xs text-muted-foreground">Tokens only allow capturing into {ws.name}.</span>
        <Button size="sm" onClick={create} loading={busy}>
          <KeyRound /> Create connect token
        </Button>
      </CardFooter>
    </Card>
  );
}
