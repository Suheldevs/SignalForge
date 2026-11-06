import * as React from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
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
  { id: "reviewing", label: "Reviewing", dot: "bg-warning", hint: "Someone is checking it" },
  { id: "qualified", label: "Qualified", dot: "bg-success", hint: "Worth pursuing" },
];

type Columns = Record<Col, BoardLead[]>;

function group(leads: BoardLead[]): Columns {
  const out: Columns = { new: [], reviewing: [], qualified: [] };
  for (const l of leads) if (l.status !== "dismissed") out[l.status as Col].push(l);
  for (const k of Object.keys(out) as Col[]) out[k].sort((a, b) => a.position - b.position);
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
  return score >= 75 ? "text-success" : score >= 55 ? "text-warning" : "text-muted-foreground";
}

export function DemandBadge({ type }: { type: string }) {
  const v = type === "active" ? "success" : type === "emerging" ? "warning" : "outline";
  return <Badge variant={v}>{type === "target_account" ? "target" : type}</Badge>;
}

export function ScoreRing({ score, size = 30 }: { score: number; size?: number }) {
  const r = size / 2 - 2.5;
  const c = 2 * Math.PI * r;
  return (
    <div className={cn("relative shrink-0", scoreTone(score))} style={{ width: size, height: size }}>
      <svg viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} className="stroke-border" strokeWidth="2.5" fill="none" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          stroke="currentColor"
          strokeWidth="2.5"
          fill="none"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - score / 100)}
        />
      </svg>
      <span className="absolute inset-0 flex items-center justify-center font-mono text-[10px] font-semibold text-foreground">{score}</span>
    </div>
  );
}

function LeadCard({ lead, overlay, onOpen }: { lead: BoardLead; overlay?: boolean; onOpen?: () => void }) {
  const techs = (lead.technologies ?? "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 3);
  return (
    <div
      onClick={onOpen}
      className={cn(
        "group/card cursor-grab select-none rounded-lg border bg-card p-3 text-left shadow-xs transition-[box-shadow,border-color] hover:border-foreground/20 hover:shadow-sm active:cursor-grabbing",
        overlay && "rotate-[1.5deg] cursor-grabbing border-foreground/25 shadow-xl ring-1 ring-foreground/5",
      )}
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="mb-1.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
            {lead.priority === "high" && (
              <Tip content="High priority">
                <Flame className="size-3 text-warning" />
              </Tip>
            )}
            <span>{SOURCE_LABEL[lead.source] ?? lead.source}</span>
            <span>·</span>
            <span>{timeAgo(lead.published_at ?? lead.created_at)}</span>
          </div>
          <h4 className="line-clamp-2 text-[13px] font-medium leading-snug">{lead.title}</h4>
        </div>
        <ScoreRing score={lead.score} />
      </div>
      {lead.summary && <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-muted-foreground">{lead.summary}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        <DemandBadge type={lead.demand_type} />
        {lead.budget && <Badge variant="outline" className="font-mono">{lead.budget}</Badge>}
        {techs.map((t) => (
          <Badge key={t} variant="secondary">
            {t}
          </Badge>
        ))}
        <span className="ml-auto flex items-center gap-2 text-muted-foreground">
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
    <div className="flex w-[300px] shrink-0 flex-col md:w-auto md:min-w-0 md:flex-1">
      <div className="mb-2 flex items-center gap-2 px-1">
        <span className={cn("size-2 rounded-full", col.dot)} />
        <span className="text-[13px] font-medium">{col.label}</span>
        <span className="font-mono text-xs text-muted-foreground">{leads.length}</span>
        <span className="ml-auto hidden text-[11px] text-muted-foreground lg:inline">{col.hint}</span>
      </div>
      <div
        ref={setNodeRef}
        className={cn(
          "scroll-thin flex min-h-40 flex-1 flex-col gap-2 overflow-y-auto rounded-xl border border-transparent bg-muted/50 p-2 transition-colors dark:bg-muted/30",
          isOver && "border-dashed border-foreground/20 bg-accent",
        )}
      >
        <SortableContext items={leads.map((l) => l.id)} strategy={verticalListSortingStrategy}>
          {leads.map((l) => (
            <SortableLead key={l.id} lead={l} onOpen={() => onOpen(l.id)} />
          ))}
        </SortableContext>
        {leads.length === 0 && <div className="flex flex-1 items-center justify-center py-8 text-xs text-muted-foreground">Drop leads here</div>}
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
        "pointer-events-none fixed bottom-6 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2 rounded-full border bg-popover px-5 py-2.5 text-[13px] font-medium shadow-lg transition-all",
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
    if (data && !dragging) setCols(group(data.leads));
  }, [data, dragging]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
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
    const snapshot = data ? group(data.leads) : cols;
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

  return (
    <div className="flex h-svh flex-col">
      <div className="border-b px-6 pb-4 pt-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Lead board</h1>
            <p className="text-[13px] text-muted-foreground">Qualified software opportunities across your sources · {total} open</p>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" asChild>
              <a href={`/api/t/${ws.id}/leads/export.csv`} download>
                <Download /> Export
              </a>
            </Button>
            {canAdmin(ws) && (
              <Button size="sm" onClick={() => void runNow(ws.id)}>
                <Play /> Run now
              </Button>
            )}
          </div>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <div className="relative w-full max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search leads…" className="h-8 pl-8 text-[13px]" />
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" className={cn((source || minScore) && "border-foreground/30")}>
                <Filter /> Filter
                {(source || minScore > 0) && <Badge variant="default" className="ml-0.5 px-1">{(source ? 1 : 0) + (minScore ? 1 : 0)}</Badge>}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-52">
              <DropdownMenuLabel>Source</DropdownMenuLabel>
              {[null, "freelancer", "hackernews"].map((s) => (
                <DropdownMenuCheckItem key={s ?? "all"} checked={source === s} onSelect={() => setSource(s)}>
                  {s ? SOURCE_LABEL[s] : "All sources"}
                </DropdownMenuCheckItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Minimum score</DropdownMenuLabel>
              {[0, 55, 70, 85].map((n) => (
                <DropdownMenuCheckItem key={n} checked={minScore === n} onSelect={() => setMinScore(n)}>
                  {n ? `${n}+` : "Any score"}
                </DropdownMenuCheckItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-x-auto px-6 py-5">
        {loading && !data ? (
          <div className="flex gap-4">
            {COLUMNS.map((c) => (
              <div key={c.id} className="flex-1 space-y-2">
                <Skeleton className="h-5 w-24" />
                <Skeleton className="h-28" />
                <Skeleton className="h-28" />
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
            Runs collect posts, research them against your brief and score them with your filters. Qualified ones land here.
          </Empty>
        ) : (
          <DndContext sensors={sensors} collisionDetection={closestCorners} onDragStart={onDragStart} onDragOver={onDragOver} onDragEnd={onDragEnd} onDragCancel={() => setActiveId(null)}>
            <div className="flex h-full gap-4">
              {COLUMNS.map((c) => (
                <Column key={c.id} col={c} leads={cols[c.id]} onOpen={open} />
              ))}
            </div>
            <DragOverlay dropAnimation={{ duration: 180, easing: "cubic-bezier(0.16, 1, 0.3, 1)" }}>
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
