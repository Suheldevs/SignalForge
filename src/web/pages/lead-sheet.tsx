import * as React from "react";
import { toast } from "sonner";
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  CircleDashed,
  Lightbulb,
  Send,
  X,
} from "lucide-react";
import { FIELD_KEYS, FIELD_LABELS, LEAD_STATUSES, type ExtractedField, type LeadStatus } from "@shared/schemas";
import { api, invalidate, useApi } from "@/lib/api";
import { useWorkspace } from "@/lib/session";
import type { LeadDetail } from "@/lib/types";
import { cn, formatDate, SOURCE_LABEL, timeAgo } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/form";
import { Avatar, Badge, Separator, Skeleton, Tip } from "@/components/ui/misc";
import {
  Dialog,
  DialogDescription,
  DialogTitle,
  DropdownMenu,
  DropdownMenuCheckItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
  SheetContent,
} from "@/components/ui/overlay";
import { DemandBadge, ScorePill } from "./board";
import { CompanyPanel } from "@/components/company-panel";
import { OutreachPanel } from "@/components/outreach-panel";

const STATUS_DOT: Record<LeadStatus, string> = { new: "bg-info", reviewing: "bg-warning", qualified: "bg-success", dismissed: "bg-muted-foreground" };

function StateIcon({ f }: { f: ExtractedField }) {
  if (f.state === "verified")
    return (
      <Tip content={f.from === "source" ? "Provided by the source listing" : `Evidence: “${f.evidence}”`}>
        <CheckCircle2 className="size-3.5 shrink-0 text-success" />
      </Tip>
    );
  if (f.state === "unverified")
    return (
      <Tip content="Extracted, but no supporting quote was found in the source. Verify before relying on it.">
        <AlertTriangle className="size-3.5 shrink-0 text-warning" />
      </Tip>
    );
  return <CircleDashed className="size-3.5 shrink-0 text-muted-foreground/60" />;
}

function Prop({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid min-h-9 grid-cols-[108px_1fr] items-center gap-3 rounded-md px-2 py-1 text-[13px] transition-colors hover:bg-accent/60 md:grid-cols-[132px_1fr]">
      <span className="text-muted-foreground">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function Heading({ children }: { children: React.ReactNode }) {
  return <h3 className="eyebrow mb-3 flex items-center gap-3 after:h-px after:flex-1 after:bg-border">{children}</h3>;
}

export function LeadSheet({ leadId, onClose }: { leadId: string; onClose: () => void }) {
  const ws = useWorkspace();
  const path = `/t/${ws.id}/leads/${leadId}`;
  const { data, error, reload } = useApi<LeadDetail>(path);
  const members = useApi<{ members: { id: string; name: string }[] }>(`/t/${ws.id}/members`);
  const [note, setNote] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [showPost, setShowPost] = React.useState(false);

  const patch = async (body: Record<string, unknown>, ok?: string) => {
    try {
      await api(path, { method: "PATCH", body });
      invalidate(`/t/${ws.id}/leads`);
      await reload();
      if (ok) toast.success(ok);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Update failed");
    }
  };

  const addNote = async () => {
    if (!note.trim()) return;
    setBusy(true);
    try {
      await api(`${path}/notes`, { body: { body: note } });
      setNote("");
      invalidate(`/t/${ws.id}/leads`);
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not add note");
    } finally {
      setBusy(false);
    }
  };

  const lead = data?.lead;
  const x = data?.extraction;
  const s = data?.score;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <SheetContent aria-describedby={undefined}>
        <div className="pt-safe shrink-0 border-b bg-background/90 backdrop-blur"><div className="flex h-14 items-center gap-2 px-3 md:h-12 md:px-4">
          <Button variant="ghost" size="sm" className="-ml-1 md:hidden" onClick={onClose}>
            <ChevronLeft /> Board
          </Button>
          {lead && (
            <>
              <Badge variant="outline" className="hidden md:inline-flex">{SOURCE_LABEL[lead.source] ?? lead.source}</Badge>
              <span className="hidden text-xs text-muted-foreground md:inline">Published {timeAgo(lead.published_at)}</span>
            </>
          )}
          <div className="ml-auto flex items-center gap-1">
            {lead && (
              <Button variant="ghost" size="sm" asChild>
                <a href={lead.url} target="_blank" rel="noreferrer noopener">
                  <span className="hidden sm:inline">Open source</span><span className="sm:hidden">Source</span> <ArrowUpRight />
                </a>
              </Button>
            )}
            <Button variant="ghost" size="icon-sm" className="hidden md:inline-flex" onClick={onClose} aria-label="Close">
              <X />
            </Button>
          </div>
        </div></div>

        <div className="scroll-thin flex-1 overflow-y-auto overscroll-contain pb-safe">
          {error && <div className="p-8 text-[13px] text-destructive">{error.message}</div>}
          {!data && !error && (
            <div className="space-y-4 p-8">
              <Skeleton className="h-8 w-3/4" />
              <Skeleton className="h-40" />
              <Skeleton className="h-60" />
            </div>
          )}
          {lead && x && s && (
            <article className="mx-auto max-w-[640px] px-5 pb-20 pt-6 sm:px-10 md:pt-10 animate-in-soft">
              <div className="eyebrow mb-3 flex items-center gap-2">
                {SOURCE_LABEL[lead.source] ?? lead.source} <span className="text-border">/</span> {timeAgo(lead.published_at)}
              </div>
              <div className="mb-7 flex items-start gap-4">
                <DialogTitle className="min-w-0 flex-1 break-words font-display text-[22px] md:text-[26px]">{lead.title}</DialogTitle>
                <ScorePill score={lead.score} className="h-9 min-w-12 rounded-lg text-[15px]" />
              </div>
              <DialogDescription className="sr-only">Lead details, evidence and review actions</DialogDescription>

              {/* Properties (Notion-style) */}
              <div className="-mx-2 mb-8 grid gap-0.5">
                <Prop label="Status">
                  <DropdownMenu>
                    <DropdownMenuTrigger className="flex items-center gap-2 rounded-md px-1.5 py-0.5 capitalize outline-none hover:bg-accent">
                      <span className={cn("size-2 rounded-full", STATUS_DOT[lead.status])} />
                      {lead.status}
                      <ChevronDown className="size-3 text-muted-foreground" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start">
                      {LEAD_STATUSES.map((st) => (
                        <DropdownMenuCheckItem key={st} checked={lead.status === st} onSelect={() => void patch({ status: st }, `Marked ${st}`)} className="capitalize">
                          <span className={cn("size-2 rounded-full", STATUS_DOT[st])} />
                          {st}
                        </DropdownMenuCheckItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </Prop>
                <Prop label="Owner">
                  <DropdownMenu>
                    <DropdownMenuTrigger className="flex items-center gap-2 rounded-md px-1.5 py-0.5 outline-none hover:bg-accent">
                      {lead.owner_name ? (
                        <>
                          <Avatar name={lead.owner_name} className="size-5 text-[9px]" /> {lead.owner_name}
                        </>
                      ) : (
                        <span className="text-muted-foreground">Unassigned</span>
                      )}
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start">
                      <DropdownMenuCheckItem checked={!lead.owner_id} onSelect={() => void patch({ ownerId: null })}>
                        Unassigned
                      </DropdownMenuCheckItem>
                      {members.data?.members.map((m) => (
                        <DropdownMenuCheckItem key={m.id} checked={lead.owner_id === m.id} onSelect={() => void patch({ ownerId: m.id })}>
                          {m.name}
                        </DropdownMenuCheckItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </Prop>
                <Prop label="Demand">
                  <div className="flex items-center gap-2">
                    <DemandBadge type={lead.demand_type} />
                    {lead.priority === "high" && <Badge variant="warning">High priority</Badge>}
                  </div>
                </Prop>
                <Prop label="Confidence">
                  <span className="font-mono">{Math.round(lead.confidence * 100)}%</span>
                  <span className="ml-2 text-xs text-muted-foreground">of stated fields verified</span>
                </Prop>
                {FIELD_KEYS.map((k) => {
                  const f = x.fields[k];
                  return (
                    <Prop key={k} label={FIELD_LABELS[k]}>
                      <div className="flex items-center gap-2">
                        <StateIcon f={f} />
                        <span className={cn("truncate", f.state === "unknown" && "text-muted-foreground")}>
                          {f.value ?? (k === "buyer" || k === "company" ? "Not yet verified" : "Unknown")}
                        </span>
                        {k === "budget" && x.budget?.approx && <Badge variant="outline">≈ ${x.budget.usdMax ?? x.budget.usdMin}</Badge>}
                      </div>
                    </Prop>
                  );
                })}
                <Prop label="Contact path">
                  <ContactField value={lead.contact_note} onSave={(v) => patch({ contactNote: v || null }, "Contact saved")} />
                </Prop>
              </div>

              {/* Summary + suggested action */}
              {x.summary && <p className="mb-6 text-[15px] leading-relaxed text-foreground/85">{x.summary}</p>}
              {x.suggestedAction && (
                <div className="mb-9 flex gap-3 rounded-lg border border-signal/25 bg-signal/[0.05] p-4">
                  <Lightbulb className="mt-0.5 size-4 shrink-0 text-signal" />
                  <div className="text-[13px]">
                    <div className="mb-0.5 font-medium">Suggested action</div>
                    <div className="text-muted-foreground">{x.suggestedAction}</div>
                  </div>
                </div>
              )}

              <CompanyPanel leadId={lead.id} research={data.research} onChange={reload} />
              <OutreachPanel leadId={lead.id} source={lead.source} url={lead.url} research={data.research} onChange={reload} />

              {/* Why */}
              <section className="mb-8">
                <Heading>Why it matters</Heading>
                <ul className="grid gap-2 text-[13px]">
                  {s.reasons.map((r) => (
                    <li key={r} className="flex gap-2">
                      <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-success" /> {r}
                    </li>
                  ))}
                  {s.missing.map((m) => (
                    <li key={m} className="flex gap-2 text-muted-foreground">
                      <CircleDashed className="mt-0.5 size-3.5 shrink-0" /> Missing: {m}
                    </li>
                  ))}
                </ul>
              </section>

              {/* Score breakdown */}
              <section className="mb-8">
                <Heading>Score breakdown · filters v{lead.filters_version}</Heading>
                <div className="grid gap-3">
                  {s.components.map((c) => (
                    <div key={c.key} className="grid grid-cols-[120px_1fr_48px] items-center gap-3 text-[13px] md:grid-cols-[150px_1fr_52px]">
                      <span className="text-muted-foreground">{c.label}</span>
                      <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                        <div className="h-full rounded-full bg-foreground/75 transition-all" style={{ width: `${c.weight ? (c.points / c.weight) * 100 : 0}%` }} />
                      </div>
                      <span className="text-right font-mono text-xs tabular-nums">
                        {c.points}/{c.weight}
                      </span>
                    </div>
                  ))}
                </div>
              </section>

              {/* Evidence */}
              <section className="mb-8">
                <Heading>Evidence</Heading>
                <div className="grid gap-2">
                  {FIELD_KEYS.filter((k) => x.fields[k].evidence).map((k) => (
                    <figure key={k} className="border-l-2 border-primary/40 py-1 pl-4 text-[13px]">
                      <figcaption className="eyebrow mb-1">{FIELD_LABELS[k]}</figcaption>
                      <blockquote className="break-words text-[14px] leading-relaxed text-foreground/85">“{x.fields[k].evidence}”</blockquote>
                    </figure>
                  ))}
                  {!FIELD_KEYS.some((k) => x.fields[k].evidence) && <p className="text-[13px] text-muted-foreground">No quotable evidence extracted.</p>}
                </div>
                <button
                  className="mt-3 flex items-center gap-1 text-[13px] text-muted-foreground hover:text-foreground"
                  onClick={() => setShowPost((v) => !v)}
                >
                  <ChevronDown className={cn("size-3.5 transition-transform", showPost && "rotate-180")} /> Original post
                </button>
                {showPost && (
                  <div className="mt-2 whitespace-pre-wrap rounded-lg border p-4 text-[13px] leading-relaxed text-muted-foreground animate-in-soft">
                    <div className="mb-2 font-medium text-foreground">{lead.source_title}</div>
                    {lead.body}
                  </div>
                )}
              </section>

              <Separator className="mb-8" />

              {/* Notes */}
              <section className="mb-8">
                <Heading>Notes</Heading>
                <div className="mb-4 rounded-lg border focus-within:ring-[3px] focus-within:ring-ring/40">
                  <Textarea
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="Add a note…  (⌘↵ to save)"
                    className="min-h-16 border-0 shadow-none focus-visible:ring-0 dark:bg-transparent"
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") void addNote();
                    }}
                  />
                  <div className="flex justify-end px-2 pb-2">
                    <Button size="xs" onClick={addNote} loading={busy} disabled={!note.trim()}>
                      <Send /> Save
                    </Button>
                  </div>
                </div>
                <div className="grid gap-4">
                  {data.notes.map((n) => (
                    <div key={n.id} className="flex gap-3 text-[13px]">
                      <Avatar name={n.user_name ?? "?"} />
                      <div className="min-w-0">
                        <div className="mb-0.5 text-xs text-muted-foreground">
                          <span className="font-medium text-foreground">{n.user_name}</span> · {timeAgo(n.created_at)}
                        </div>
                        <p className="whitespace-pre-wrap leading-relaxed">{n.body}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              {/* History */}
              <section>
                <Heading>History</Heading>
                <ol className="relative grid gap-3 border-l pl-4 text-xs text-muted-foreground">
                  {data.history.map((h, i) => (
                    <li key={i} className="relative">
                      <span className="absolute -left-[21px] top-1 size-2 rounded-full border bg-background" />
                      <span className="text-foreground">{h.user_name ?? "SignalForge"}</span> {describe(h.action, h.detail)} · {formatDate(h.created_at)}
                    </li>
                  ))}
                </ol>
                <p className="mt-4 text-[11px] text-muted-foreground">
                  Researched with intelligence v{lead.intelligence_version} · {lead.model ?? "model n/a"} · collected {formatDate(lead.collected_at)}
                </p>
              </section>
            </article>
          )}
        </div>
      </SheetContent>
    </Dialog>
  );
}

function describe(action: string, d: Record<string, unknown>) {
  switch (action) {
    case "created":
      return `found this lead (score ${d.score})`;
    case "status":
      return `moved ${d.from} → ${d.to}`;
    case "owner":
      return d.to ? "assigned an owner" : "unassigned";
    case "note":
      return "added a note";
    case "draft":
      return `drafted a ${d.channel === "platform" ? "platform reply" : d.channel} message`;
    case "researched":
      return `researched the company (${d.contacts} contacts, ${d.people} people)`;
    case "promoted":
      return "added it despite the filters";
    case "contact":
      return "updated the contact path";
    default:
      return action;
  }
}

function ContactField({ value, onSave }: { value: string | null; onSave: (v: string) => void }) {
  const [editing, setEditing] = React.useState(false);
  const [v, setV] = React.useState(value ?? "");
  React.useEffect(() => setV(value ?? ""), [value]);
  if (!editing)
    return (
      <button className="w-full truncate rounded-md px-1.5 py-0.5 text-left hover:bg-accent" onClick={() => setEditing(true)}>
        {value || <span className="text-muted-foreground">Add how to reach the buyer…</span>}
      </button>
    );
  return (
    <Input
      autoFocus
      value={v}
      className="h-7"
      onChange={(e) => setV(e.target.value)}
      onBlur={() => {
        setEditing(false);
        if (v !== (value ?? "")) onSave(v);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") {
          setV(value ?? "");
          setEditing(false);
        }
      }}
      placeholder="e.g. Bid on Freelancer, or email from company site"
    />
  );
}
