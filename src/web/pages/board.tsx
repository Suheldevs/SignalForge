import * as React from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCorners,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { toast } from "sonner";
import { Download, Filter, Flame, MessageSquare, Play, Search, Trash2, Inbox } from "lucide-react";
import type { LeadStatus } from "@shared/schemas";
import { api, useApi } from "@/lib/api";
import { navigate, useQuery } from "@/lib/router";
import { canAdmin, useWorkspace } from "@/lib/session";
import type { BoardLead } from "@/lib/types";
import { cn, SOURCE_LABEL, timeAgo } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { Avatar, Badge, Empty, Skeleton, Tip } from "@/components/ui/misc";
import { DropdownMenu, DropdownMenuCheckItem, DropdownMenuContent, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/overlay";
import { runNow } from "@/components/app-shell";
import { LeadSheet } from "./lead-sheet";

type Col = Exclude<LeadStatus, "dismissed">;
const COLUMNS: { id: Col; label: string; dot: string; hint: string }[] = [
  { id: "new", label: "New", dot: "bg-info", hint: "Fresh from research" },
  { id: "reviewing", label: "Reviewing", dot: "bg-warning", hint: "Being checked" },
  { id: "qualified", label: "Qualified", dot: "bg-success", hint: "Worth pursuing" },
];

type Columns = Record<Col, BoardLead[]>;

type Sort = "manual" | "score" | "newest";
function group(leads: BoardLead[], sort: Sort = "manual"): Columns {
  const out: Columns = { new: [], reviewing: [], qualified: [] };
  for (const l of leads) if (l.status !== "dismissed") out[l.status as Col].push(l);
  const by =
    sort === "score"
      ? (a: BoardLead, b: BoardLead) => b.score - a.score
      : sort === "newest"
        ? (a: BoardLead, b: BoardLead) => (b.published_at ?? b.created_at) - (a.published_at ?? a.created_at)
        : (a: BoardLead, b: BoardLead) => a.position - b.position;
  for (const k of Object.keys(out) as Col[]) out[k].sort(by);
  return out;
}

function positionAt(list: BoardLead[], index: number): number {
  const prev = list[index - 1]?.position;
  const next = list[index + 1]?.position;
  if (prev == null && next == null) return 0;
  if (prev == null) return next! - 1;
  if (next == null) return prev + 1;
  return (prev + next) / 2;
}

export function scoreTone(score: number) {
  return score >= 75 ? "text-signal" : score >= 55 ? "text-foreground/70" : "text-muted-foreground/60";
}

export function DemandBadge({ type, short }: { type: string; short?: boolean }) {
  const v = type === "active" ? "success" : type === "emerging" ? "warning" : "outline";
  const long = { active: "Active demand", emerging: "Emerging", target_account: "Target account" } as Record<string, string>;
  const brief = { active: "Active", emerging: "Emerging", target_account: "Target" } as Record<string, string>;
  return <Badge variant={v}>{(short ? brief : long)[type] ?? type}</Badge>;
}

/** Compact score: number in a tinted pill. Sunset only when it's genuinely strong. */
export function ScorePill({ score, className }: { score: number; className?: string }) {
  return (
    <span
      className={cn(
        "tabular inline-flex h-6 min-w-9 shrink-0 items-center justify-center rounded-md px-1.5 font-mono text-[12px] font-semibold",
        score >= 75 ? "bg-signal/12 text-signal" : score >= 55 ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground",
        className,
      )}
      aria-label={`Score ${score}`}
    >
      {score}
    </span>
  );
}

const SYMBOL: Record<string, string> = { USD: "$", EUR: "€", GBP: "£", INR: "₹", AUD: "A$", CAD: "C$" };
/** "USD 5000–8000" → "$5k–8k" */
export function shortBudget(v: string | null): string | null {
  if (!v) return null;
  const m = v.match(/^([A-Z]{3})\s+([\d.]+)(?:\s*[–-]\s*([\d.]+))?/);
  if (!m) return v.length > 14 ? v.slice(0, 13) + "…" : v;
  const k = (n: string) => {
    const x = Number(n);
    return x >= 1000 ? `${Math.round(x / 100) / 10}k`.replace(".0k", "k") : String(Math.round(x));
  };
  const sym = SYMBOL[m[1]!] ?? `${m[1]} `;
  return m[3] ? `${sym}${k(m[2]!)}–${k(m[3])}` : `${sym}${k(m[2]!)}`;
}

const SOURCE_DOT: Record<string, string> = {
  freelancer: "bg-[#29b2fe]",
  hackernews: "bg-[#ff6600]",
  upwork: "bg-[#14a800]",
  linkedin: "bg-[#0a66c2]",
  reddit: "bg-[#ff4500]",
  x: "bg-foreground",
  web: "bg-muted-foreground",
};

function LeadCard({ lead, overlay, onOpen }: { lead: BoardLead; overlay?: boolean; onOpen?: () => void }) {
  const tech = (lead.technologies ?? "").split(",").map((s) => s.trim()).filter(Boolean)[0];
  const budget = shortBudget(lead.budget);
  return (
    <div
      onClick={onOpen}
      className={cn(
        "group/card relative cursor-grab touch-manipulation select-none overflow-hidden rounded-lg border bg-card p-3 text-left shadow-card transition-[box-shadow,border-color] md:p-3.5",
        "hover:border-input hover:shadow-[0_1px_2px_rgb(14_59_69/0.06),0_8px_20px_-8px_rgb(14_59_69/0.2)] active:cursor-grabbing",
        lead.priority === "high" && "before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-signal",
        overlay && "rotate-[1deg] cursor-grabbing border-input shadow-lift",
      )}
    >
      <div className="flex items-center gap-2 text-[11.5px] text-muted-foreground">
        <span className={cn("size-1.5 shrink-0 rounded-full", SOURCE_DOT[lead.source] ?? "bg-muted-foreground")} />
        <span className="truncate">
          {SOURCE_LABEL[lead.source] ?? lead.source} · {timeAgo(lead.published_at ?? lead.created_at)}
        </span>
        {lead.priority === "high" && (
          <Tip content="High priority">
            <Flame className="size-3 shrink-0 text-signal" />
          </Tip>
        )}
        <ScorePill score={lead.score} className="ml-auto" />
      </div>
      <h4 className="mt-2 line-clamp-2 break-words text-[14px] font-medium leading-[1.35] tracking-[-0.01em]">{lead.title}</h4>
      {lead.summary && <p className="mt-1.5 hidden text-[12.5px] leading-relaxed text-muted-foreground md:line-clamp-2">{lead.summary}</p>}
      <div className="mt-2.5 flex min-w-0 items-center gap-1.5">
        <DemandBadge type={lead.demand_type} short />
        {budget && <span className="tabular truncate font-mono text-[11.5px] text-foreground/75">{budget}</span>}
        {tech && (
          <Badge variant="secondary" className="hidden max-w-28 truncate md:inline-flex">
            {tech}
          </Badge>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-2 text-muted-foreground">
          {lead.notes > 0 && (
            <span className="flex items-center gap-0.5 text-[11px]">
              <MessageSquare className="size-3" />
              {lead.notes}
            </span>
          )}
          {lead.owner_name && <Avatar name={lead.owner_name} className="size-5 text-[9px]" />}
        </span>
      </div>
    </div>
  );
}

function SortableLead({ lead, onOpen }: { lead: BoardLead; onOpen: () => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: lead.id, data: { status: lead.status } });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn("outline-none focus-visible:ring-2 focus-visible:ring-ring/50 rounded-lg", isDragging && "opacity-30")}
      {...attributes}
      {...listeners}
      onKeyDown={(e) => {
        if (e.key === "Enter") onOpen();
        listeners?.onKeyDown?.(e);
      }}
    >
      <LeadCard lead={lead} onOpen={onOpen} />
    </div>
  );
}

function Column({ col, leads, onOpen }: { col: (typeof COLUMNS)[number]; leads: BoardLead[]; onOpen: (id: string) => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: `col:${col.id}`, data: { status: col.id } });
  return (
    <div data-col={col.id} className="flex w-[calc(100vw-2rem)] shrink-0 snap-center flex-col md:w-auto md:min-w-0 md:flex-1">
      <div className="mb-2 hidden items-center gap-2 px-1 md:flex">
        <span className={cn("size-2 rounded-full", col.dot)} />
        <span className="text-[13px] font-semibold">{col.label}</span>
        <span className="tabular rounded-full bg-muted px-1.5 py-px font-mono text-[11px] text-muted-foreground">{leads.length}</span>
        <span className="ml-auto hidden text-[11px] text-muted-foreground xl:inline">{col.hint}</span>
      </div>
      <div
        ref={setNodeRef}
        className={cn(
          "scroll-thin flex min-h-48 flex-1 flex-col gap-2 rounded-xl border border-transparent bg-surface/80 p-1.5 transition-colors md:overflow-y-auto md:p-2",
          isOver && "border-dashed border-primary/40 bg-primary/[0.04]",
        )}
      >
        <SortableContext items={leads.map((l) => l.id)} strategy={verticalListSortingStrategy}>
          {leads.map((l) => (
            <SortableLead key={l.id} lead={l} onOpen={() => onOpen(l.id)} />
          ))}
        </SortableContext>
        {leads.length === 0 && (
          <div className="flex flex-1 flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-input px-4 py-10 text-center">
            <span className="text-[13px] font-medium">No {col.label.toLowerCase()} leads</span>
            <span className="text-xs text-muted-foreground">{col.id === "new" ? "Run a crawl or capture a post." : "Drag a card here."}</span>
          </div>
        )}
      </div>
    </div>
  );
}

function DismissZone({ active }: { active: boolean }) {
  const { setNodeRef, isOver } = useDroppable({ id: "col:dismissed", data: { status: "dismissed" } });
  return (
    <div
      ref={setNodeRef}
      className={cn(
        "pointer-events-none fixed bottom-[calc(84px+env(safe-area-inset-bottom))] left-1/2 z-40 flex -translate-x-1/2 items-center gap-2 rounded-full border bg-popover px-5 py-3 text-[13px] font-medium shadow-lift transition-all md:bottom-6",
        active ? "pointer-events-auto translate-y-0 opacity-100" : "translate-y-4 opacity-0",
        isOver && "border-destructive bg-destructive text-white",
      )}
    >
      <Trash2 className="size-4" /> Drop to dismiss
    </div>
  );
}

export function BoardPage({ leadId }: { leadId?: string }) {
  const ws = useWorkspace();
  const query = useQuery();
  const [search, setSearch] = React.useState(query.get("q") ?? "");
  const [debounced, setDebounced] = React.useState(search);
  const [source, setSource] = React.useState<string | null>(null);
  const [minScore, setMinScore] = React.useState(0);
  const [sort, setSort] = React.useState<Sort>(() => {
    try {
      return (localStorage.getItem("sf-board-sort") as Sort) || "manual";
    } catch {
      return "manual";
    }
  });
  const chooseSort = (v: Sort) => {
    setSort(v);
    try {
      localStorage.setItem("sf-board-sort", v);
    } catch {
      /* private mode */
    }
  };
  React.useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 250);
    return () => clearTimeout(t);
  }, [search]);

  const params = new URLSearchParams();
  if (debounced) params.set("q", debounced);
  if (source) params.set("source", source);
  if (minScore) params.set("minScore", String(minScore));
  const path = `/t/${ws.id}/leads${params.size ? `?${params}` : ""}`;
  const { data, loading, mutate } = useApi<{ leads: BoardLead[] }>(path, { refreshMs: 30_000 });

  const [cols, setCols] = React.useState<Columns>({ new: [], reviewing: [], qualified: [] });
  const [activeId, setActiveId] = React.useState<string | null>(null);
  const dragging = activeId !== null;
  React.useEffect(() => {
    if (data && !dragging) setCols(group(data.leads, sort));
  }, [data, dragging, sort]);

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    // Long-press to pick up on touch, so swiping and scrolling still work.
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const findCol = (id: string): Col | null => {
    if (id.startsWith("col:")) return id.slice(4) as Col;
    return (Object.keys(cols) as Col[]).find((k) => cols[k].some((l) => l.id === id)) ?? null;
  };
  const activeLead = activeId ? Object.values(cols).flat().find((l) => l.id === activeId) ?? null : null;

  const onDragStart = (e: DragStartEvent) => setActiveId(String(e.active.id));

  const onDragOver = ({ active, over }: DragOverEvent) => {
    if (!over) return;
    const from = findCol(String(active.id));
    const to = findCol(String(over.id));
    if (!from || !to || from === to || (to as string) === "dismissed") return;
    setCols((prev) => {
      const item = prev[from].find((l) => l.id === active.id);
      if (!item) return prev;
      const overIndex = prev[to].findIndex((l) => l.id === over.id);
      const index = overIndex >= 0 ? overIndex : prev[to].length;
      const nextTo = [...prev[to]];
      nextTo.splice(index, 0, { ...item, status: to });
      return { ...prev, [from]: prev[from].filter((l) => l.id !== active.id), [to]: nextTo };
    });
  };

  const persist = async (id: string, body: { status?: LeadStatus; position?: number }, rollback: () => void) => {
    try {
      await api(`/t/${ws.id}/leads/${id}`, { method: "PATCH", body });
      mutate((prev) =>
        prev ? { leads: body.status === "dismissed" ? prev.leads.filter((l) => l.id !== id) : prev.leads.map((l) => (l.id === id ? { ...l, ...body } as BoardLead : l)) } : prev!,
      );
    } catch (e) {
      rollback();
      toast.error(e instanceof Error ? e.message : "Could not move lead");
    }
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setActiveId(null);
    const snapshot = data ? group(data.leads, sort) : cols;
    const rollback = () => setCols(snapshot);
    if (!over) return rollback();
    const id = String(active.id);
    const original = data?.leads.find((l) => l.id === id);

    if (String(over.id) === "col:dismissed") {
      setCols((prev) => {
        const c = findCol(id);
        return c ? { ...prev, [c]: prev[c].filter((l) => l.id !== id) } : prev;
      });
      void persist(id, { status: "dismissed" }, rollback);
      toast("Lead dismissed", {
        action: { label: "Undo", onClick: () => void api(`/t/${ws.id}/leads/${id}`, { method: "PATCH", body: { status: original?.status ?? "new" } }).then(() => mutate((p) => (p && original ? { leads: [...p.leads, original] } : p!))) },
      });
      return;
    }

    const col = findCol(id);
    if (!col) return rollback();
    let list = cols[col];
    const oldIndex = list.findIndex((l) => l.id === id);
    const overIndex = list.findIndex((l) => l.id === over.id);
    if (overIndex >= 0 && oldIndex !== overIndex) list = arrayMove(list, oldIndex, overIndex);
    const index = list.findIndex((l) => l.id === id);
    const position = positionAt(list, index);
    list = list.map((l) => (l.id === id ? { ...l, position, status: col } : l));
    setCols((prev) => ({ ...prev, [col]: list }));
    if (original && original.status === col && original.position === position) return;
    void persist(id, { status: col, position }, rollback);
    if (original && original.status !== col) toast.success(`Moved to ${COLUMNS.find((c) => c.id === col)?.label}`);
  };

  const total = Object.values(cols).reduce((a, c) => a + c.length, 0);
  const open = (id: string) => navigate(`/w/${ws.id}/leads/${id}`);

  // Phones: one column per screen, swipe between them; the segmented control follows.
  const scroller = React.useRef<HTMLDivElement>(null);
  const [mobileCol, setMobileCol] = React.useState<Col>("new");
  const jumpTo = (c: Col) => {
    setMobileCol(c);
    // Scroll only the board strip. scrollIntoView would also move the page
    // (iOS Safari shifts the whole document sideways).
    const el = scroller.current;
    const target = el?.querySelector<HTMLElement>(`[data-col="${c}"]`);
    if (el && target) el.scrollTo({ left: target.offsetLeft - 16, behavior: "smooth" });
  };
  const onScroll = () => {
    const el = scroller.current;
    if (!el || el.clientWidth >= 768) return;
    const i = Math.round(el.scrollLeft / (el.scrollWidth / COLUMNS.length));
    const c = COLUMNS[Math.max(0, Math.min(COLUMNS.length - 1, i))]!.id;
    if (c !== mobileCol) setMobileCol(c);
  };
  const filters = (source ? 1 : 0) + (minScore ? 1 : 0);

  return (
    <div className="flex min-h-[calc(100svh-56px)] flex-col md:h-svh md:min-h-0">
      <div className="px-4 pt-5 md:px-8 md:pt-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <h1 className="font-display text-[26px] md:text-[28px]">
              Lead board
            </h1>
            <p className="mt-1 text-[13px] text-muted-foreground">
              <span className="tabular font-mono text-foreground">{total}</span> open opportunities across your sources
            </p>
          </div>
          <div className="hidden items-center gap-2 md:flex">
            <Button variant="outline" size="sm" asChild>
              <a href={`/api/t/${ws.id}/leads/export.csv`} download>
                <Download /> Export CSV
              </a>
            </Button>
            {canAdmin(ws) && (
              <Button size="sm" onClick={() => void runNow(ws.id)}>
                <Play /> Run now
              </Button>
            )}
          </div>
        </div>
        <div className="mt-5 flex items-center gap-2 border-b pb-4">
          <div className="relative min-w-0 flex-1 md:max-w-xs md:flex-none">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search leads" className="h-9 pl-8 text-[13px]" />
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" className={cn("max-md:size-11 max-md:px-0", filters && "border-primary/50 text-primary")} aria-label="Filter">
                <Filter />
                <span className="hidden md:inline">Filter</span>
                {filters > 0 && <span className="tabular font-mono text-[11px]">{filters}</span>}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuLabel className="eyebrow">Source</DropdownMenuLabel>
              {[null, "freelancer", "hackernews", "upwork", "linkedin", "reddit", "x", "web"].map((s) => (
                <DropdownMenuCheckItem key={s ?? "all"} checked={source === s} onSelect={() => setSource(s)}>
                  {s ? SOURCE_LABEL[s] : "All sources"}
                </DropdownMenuCheckItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="eyebrow">Sort</DropdownMenuLabel>
              {(
                [
                  ["manual", "Board order"],
                  ["score", "Highest score"],
                  ["newest", "Newest first"],
                ] as const
              ).map(([v, label]) => (
                <DropdownMenuCheckItem key={v} checked={sort === v} onSelect={() => chooseSort(v)}>
                  {label}
                </DropdownMenuCheckItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="eyebrow">Minimum score</DropdownMenuLabel>
              {[0, 55, 70, 85].map((n) => (
                <DropdownMenuCheckItem key={n} checked={minScore === n} onSelect={() => setMinScore(n)}>
                  {n ? `${n} and above` : "Any score"}
                </DropdownMenuCheckItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          {canAdmin(ws) && (
            <Button size="icon" className="size-11 md:hidden" onClick={() => void runNow(ws.id)} aria-label="Run now">
              <Play />
            </Button>
          )}
        </div>

        {/* Phone column switcher */}
        <div className="mt-3 grid grid-cols-3 rounded-lg bg-muted p-1 md:hidden" role="tablist">
          {COLUMNS.map((c) => (
            <button
              key={c.id}
              role="tab"
              aria-selected={mobileCol === c.id}
              onClick={() => jumpTo(c.id)}
              className={cn(
                "flex h-9 items-center justify-center gap-1.5 rounded-md text-[13px] font-medium transition-all",
                mobileCol === c.id ? "bg-card text-foreground shadow-card" : "text-muted-foreground",
              )}
            >
              {c.label}
              <span className="tabular font-mono text-[11px] text-muted-foreground">{cols[c.id].length}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 px-4 py-4 md:px-8 md:py-5">
        {loading && !data ? (
          <div className="flex gap-4">
            {COLUMNS.map((c, i) => (
              <div key={c.id} className={cn("flex-1 space-y-2", i > 0 && "hidden md:block")}>
                <Skeleton className="h-5 w-24" />
                <Skeleton className="h-32" />
                <Skeleton className="h-32" />
              </div>
            ))}
          </div>
        ) : data && data.leads.length === 0 && !debounced && !source && !minScore ? (
          <Empty
            icon={<Inbox />}
            title="No leads yet"
            action={
              canAdmin(ws) && (
                <Button size="sm" onClick={() => void runNow(ws.id)}>
                  <Play /> Run a crawl
                </Button>
              )
            }
          >
            Runs collect posts, research them against your brief and score them with your rules. The ones worth your time land here.
          </Empty>
        ) : (
          <DndContext sensors={sensors} collisionDetection={closestCorners} onDragStart={onDragStart} onDragOver={onDragOver} onDragEnd={onDragEnd} onDragCancel={() => setActiveId(null)}>
            <div
              ref={scroller}
              onScroll={onScroll}
              className="no-scrollbar relative -mx-4 flex h-full snap-x snap-mandatory gap-3 overflow-x-auto px-4 md:mx-0 md:snap-none md:gap-4 md:overflow-visible md:px-0"
            >
              {COLUMNS.map((c) => (
                <Column key={c.id} col={c} leads={cols[c.id]} onOpen={open} />
              ))}
            </div>
            <DragOverlay dropAnimation={{ duration: 200, easing: "cubic-bezier(0.16, 1, 0.3, 1)" }}>
              {activeLead ? <LeadCard lead={activeLead} overlay /> : null}
            </DragOverlay>
            <DismissZone active={dragging} />
          </DndContext>
        )}
      </div>

      {leadId && <LeadSheet leadId={leadId} onClose={() => navigate(`/w/${ws.id}/leads`)} />}
    </div>
  );
}
