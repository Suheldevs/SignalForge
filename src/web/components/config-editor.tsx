import * as React from "react";
import {
  DEMAND_TYPES,
  FIELD_KEYS,
  FIELD_LABELS,
  type ConfigKind,
  type CrawlerConfig,
  type EngineConfigs,
  type FilterConfig,
  type IntelligenceConfig,
  type SourcePlan,
  type Weights,
} from "@shared/schemas";
import { cn, SOURCE_LABEL } from "@/lib/utils";
import { Field, Input, Switch, TagInput, Textarea } from "@/components/ui/form";
import { Badge } from "@/components/ui/misc";

/** Textarea where each line is one list item. */
function LinesInput({ value, onChange, rows = 4, placeholder }: { value: string[]; onChange: (v: string[]) => void; rows?: number; placeholder?: string }) {
  const [text, setText] = React.useState(value.join("\n"));
  React.useEffect(() => {
    if (text.split("\n").map((s) => s.trim()).filter(Boolean).join("\n") !== value.join("\n")) setText(value.join("\n"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <Textarea
      rows={rows}
      value={text}
      placeholder={placeholder}
      onChange={(e) => {
        setText(e.target.value);
        onChange(e.target.value.split("\n").map((s) => s.trim()).filter(Boolean));
      }}
    />
  );
}

function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <section className="grid min-w-0 gap-4 border-b py-6 first:pt-0 last:border-b-0 md:grid-cols-[220px_1fr] md:gap-8">
      <div className="space-y-1">
        <h3 className="font-display text-[15px]">{title}</h3>
        {description && <p className="text-xs leading-relaxed text-muted-foreground">{description}</p>}
      </div>
      <div className="grid min-w-0 gap-5">{children}</div>
    </section>
  );
}

function NumberInput({ value, onChange, min, max, prefix, suffix, placeholder }: { value: number | null; onChange: (v: number | null) => void; min?: number; max?: number; prefix?: string; suffix?: string; placeholder?: string }) {
  return (
    <div className="relative w-full max-w-48">
      {prefix && <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">{prefix}</span>}
      <Input
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        value={value ?? ""}
        placeholder={placeholder}
        className={cn("tabular-nums", prefix && "pl-7", suffix && "pr-14")}
        onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}
      />
      {suffix && <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">{suffix}</span>}
    </div>
  );
}

function ChipToggle<T extends string>({ options, value, onChange, labels }: { options: readonly T[]; value: T[]; onChange: (v: T[]) => void; labels?: Partial<Record<T, string>> }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((o) => {
        const on = value.includes(o);
        return (
          <button
            key={o}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(on ? value.filter((v) => v !== o) : [...value, o])}
            className={cn(
              "h-7 rounded-md border px-2.5 text-xs font-medium transition-colors",
              on ? "border-foreground bg-foreground text-background" : "border-input bg-card text-muted-foreground hover:text-foreground",
            )}
          >
            {labels?.[o] ?? o.replace("_", " ")}
          </button>
        );
      })}
    </div>
  );
}

/* ── Crawler ─────────────────────────────────────────────────────────────── */

function CrawlerEditor({ value, onChange }: { value: CrawlerConfig; onChange: (v: CrawlerConfig) => void }) {
  const setSource = (id: keyof CrawlerConfig["sources"], patch: Partial<SourcePlan>) =>
    onChange({ ...value, sources: { ...value.sources, [id]: { ...value.sources[id], ...patch } } });
  return (
    <div>
      <Section title="Sources" description="Where to look and what to search for. Each query is collected separately with its own checkpoint.">
        {(Object.keys(value.sources) as (keyof CrawlerConfig["sources"])[]).map((id) => {
          const s = value.sources[id];
          return (
            <div key={id} className={cn("rounded-lg border p-4 transition-opacity", !s.enabled && "opacity-60")}>
              <div className="mb-4 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="font-medium">{SOURCE_LABEL[id]}</span>
                  <Badge variant="outline">{s.queries.length} queries</Badge>
                </div>
                <Switch checked={s.enabled} onCheckedChange={(enabled) => setSource(id, { enabled })} aria-label={`Enable ${SOURCE_LABEL[id]}`} />
              </div>
              <div className="grid gap-4">
                <Field label="Search queries">
                  <TagInput value={s.queries} onChange={(queries) => setSource(id, { queries })} placeholder="Add a query and press Enter" max={12} />
                </Field>
                <Field label="Max records per query per run">
                  <NumberInput value={s.maxPerRun} min={1} max={100} onChange={(v) => setSource(id, { maxPerRun: v ?? 20 })} />
                </Field>
              </div>
            </div>
          );
        })}
      </Section>
      <Section title="Pre-filter" description="Cheap keyword gate before AI research. Saves your daily AI budget for plausible leads.">
        <Field label="Must mention one of" hint="Services, technologies and project words.">
          <TagInput value={value.keywords} onChange={(keywords) => onChange({ ...value, keywords })} max={60} />
        </Field>
        <Field label="Skip if it mentions" hint="Job-ad phrases, other industries and your exclusions.">
          <TagInput value={value.negativeKeywords} onChange={(negativeKeywords) => onChange({ ...value, negativeKeywords })} max={60} />
        </Field>
        <Field label="Collect posts from the last">
          <NumberInput value={value.maxAgeDays} min={1} max={90} suffix="days" onChange={(v) => onChange({ ...value, maxAgeDays: v ?? 14 })} />
        </Field>
      </Section>
    </div>
  );
}

/* ── Intelligence ────────────────────────────────────────────────────────── */

function IntelligenceEditor({ value, onChange }: { value: IntelligenceConfig; onChange: (v: IntelligenceConfig) => void }) {
  return (
    <div>
      <Section title="Research brief" description="What the analyst knows about your business. Sent with every post it researches.">
        <Field label="Service context">
          <Textarea rows={5} value={value.serviceContext} onChange={(e) => onChange({ ...value, serviceContext: e.target.value })} />
        </Field>
        <Field label="Research questions" hint="One per line.">
          <LinesInput value={value.researchQuestions} onChange={(researchQuestions) => onChange({ ...value, researchQuestions })} rows={5} />
        </Field>
      </Section>
      <Section title="Signals" description="What counts as buying intent for you. Indirect signals can make a lead 'emerging' at most.">
        <Field label="Buying signals" hint="One per line.">
          <LinesInput value={value.buyingSignals} onChange={(buyingSignals) => onChange({ ...value, buyingSignals })} />
        </Field>
        <Field label="Indirect signals" hint="One per line.">
          <LinesInput value={value.indirectSignals} onChange={(indirectSignals) => onChange({ ...value, indirectSignals })} rows={3} />
        </Field>
      </Section>
      <Section title="Required fields" description="Shown as missing information on a lead when the source does not state them.">
        <ChipToggle options={FIELD_KEYS} value={value.requiredFields} onChange={(requiredFields) => onChange({ ...value, requiredFields })} labels={FIELD_LABELS} />
      </Section>
    </div>
  );
}

/* ── Filters ─────────────────────────────────────────────────────────────── */

const WEIGHT_LABELS: Record<keyof Weights, { label: string; hint: string }> = {
  demand: { label: "Demand evidence", hint: "How explicit is the buying signal?" },
  serviceFit: { label: "Service fit", hint: "Does it match what you sell?" },
  buyerClarity: { label: "Buyer / company clarity", hint: "Can the buyer be identified?" },
  commercialClarity: { label: "Commercial clarity", hint: "Budget, scope, timeline stated?" },
  freshness: { label: "Freshness", hint: "Recent and still open?" },
};
const WEIGHT_COLOR: Record<keyof Weights, string> = {
  demand: "bg-primary",
  serviceFit: "bg-signal",
  buyerClarity: "bg-info",
  commercialClarity: "bg-warning",
  freshness: "bg-muted-foreground/60",
};

function FiltersEditor({ value, onChange }: { value: FilterConfig; onChange: (v: FilterConfig) => void }) {
  const total = Object.values(value.weights).reduce((a, b) => a + b, 0);
  const setWeight = (k: keyof Weights, n: number) => onChange({ ...value, weights: { ...value.weights, [k]: n } });
  return (
    <div>
      <Section title="Hard filters" description="Any failure removes the post, whatever its score.">
        <Field label="Minimum budget" hint="Only applied when a budget is known. Leave empty for no minimum.">
          <NumberInput value={value.minBudgetUsd} prefix="$" placeholder="No minimum" onChange={(minBudgetUsd) => onChange({ ...value, minBudgetUsd })} />
        </Field>
        <Field label="Allowed demand types">
          <ChipToggle options={DEMAND_TYPES.filter((d) => d !== "none")} value={value.allowedDemand} onChange={(allowedDemand) => onChange({ ...value, allowedDemand })} />
        </Field>
        <Field label="Excluded keywords">
          <TagInput value={value.excludeKeywords} onChange={(excludeKeywords) => onChange({ ...value, excludeKeywords })} />
        </Field>
        <div className="flex items-center justify-between rounded-lg border px-4 py-3">
          <div>
            <div className="text-[13px] font-medium">Require service fit</div>
            <div className="text-xs text-muted-foreground">Reject posts that match none of your services.</div>
          </div>
          <Switch checked={value.requireServiceFit} onCheckedChange={(requireServiceFit) => onChange({ ...value, requireServiceFit })} />
        </div>
        <Field label="Ignore posts older than">
          <NumberInput value={value.maxAgeDays} min={1} max={90} suffix="days" onChange={(v) => onChange({ ...value, maxAgeDays: v ?? 21 })} />
        </Field>
      </Section>
      <Section title="Score weights" description="How the 0–100 score is built. Must add up to 100. Tune from real acceptance rates.">
        <div className="flex h-2 overflow-hidden rounded-full bg-muted">
          {(Object.keys(value.weights) as (keyof Weights)[]).map((k) => (
            <div key={k} className={cn("h-full transition-all", WEIGHT_COLOR[k])} style={{ width: `${value.weights[k]}%` }} />
          ))}
        </div>
        {(Object.keys(value.weights) as (keyof Weights)[]).map((k) => (
          <div key={k} className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1.5">
            <div className="flex items-center gap-2 text-[13px] font-medium">
              <span className={cn("size-2 rounded-full", WEIGHT_COLOR[k])} />
              {WEIGHT_LABELS[k].label}
            </div>
            <span className="font-mono text-[13px] tabular-nums">{value.weights[k]}%</span>
            <input
              type="range"
              min={0}
              max={60}
              step={5}
              value={value.weights[k]}
              onChange={(e) => setWeight(k, Number(e.target.value))}
              className="col-span-2 h-1.5 w-full cursor-pointer accent-[var(--primary)]"
              aria-label={WEIGHT_LABELS[k].label}
            />
            <p className="col-span-2 text-xs text-muted-foreground">{WEIGHT_LABELS[k].hint}</p>
          </div>
        ))}
        <div className={cn("text-[13px] font-medium", total === 100 ? "text-success" : "text-destructive")}>
          Total {total}% {total !== 100 && `— adjust by ${100 - total > 0 ? "+" : ""}${100 - total}`}
        </div>
      </Section>
      <Section title="Thresholds" description="Below the review threshold a post is filtered out. Above the high-priority threshold it is flagged.">
        <div className="flex flex-wrap gap-6">
          <Field label="Review threshold">
            <NumberInput value={value.thresholds.review} min={0} max={100} onChange={(v) => onChange({ ...value, thresholds: { ...value.thresholds, review: v ?? 0 } })} />
          </Field>
          <Field label="High priority">
            <NumberInput value={value.thresholds.highPriority} min={0} max={100} onChange={(v) => onChange({ ...value, thresholds: { ...value.thresholds, highPriority: v ?? 0 } })} />
          </Field>
        </div>
      </Section>
    </div>
  );
}

export function ConfigEditor<K extends ConfigKind>({ kind, value, onChange }: { kind: K; value: EngineConfigs[K]; onChange: (v: EngineConfigs[K]) => void }) {
  if (kind === "crawler") return <CrawlerEditor value={value as CrawlerConfig} onChange={onChange as (v: CrawlerConfig) => void} />;
  if (kind === "intelligence") return <IntelligenceEditor value={value as IntelligenceConfig} onChange={onChange as (v: IntelligenceConfig) => void} />;
  return <FiltersEditor value={value as FilterConfig} onChange={onChange as (v: FilterConfig) => void} />;
}

export const CONFIG_META: Record<ConfigKind, { title: string; eyebrow: string; description: string }> = {
  crawler: { title: "Crawler", eyebrow: "01 · Where and what to collect", description: "Sources, search queries, keywords and limits." },
  intelligence: { title: "Intelligence", eyebrow: "02 · How to investigate", description: "Research brief, questions, buying signals, required fields." },
  filters: { title: "Filters", eyebrow: "03 · What qualifies", description: "Hard filters, score weights and priority thresholds." },
};
