import * as React from "react";
import { toast } from "sonner";
import { ArrowLeft, ArrowRight, Check, Pencil, Rocket, Sparkles } from "lucide-react";
import { BusinessProfile, CONFIG_KINDS, ConfigSchemas, type ConfigKind, type EngineConfigs } from "@shared/schemas";
import { api, invalidate, useApi } from "@/lib/api";
import { navigate } from "@/lib/router";
import { canAdmin, useWorkspace } from "@/lib/session";
import type { ConfigsResponse } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Field, Input, TagInput, Textarea } from "@/components/ui/form";
import { Badge, Card, Empty, Skeleton } from "@/components/ui/misc";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/overlay";
import { CONFIG_META, ConfigEditor } from "@/components/config-editor";
import { Logo } from "@/components/logo";
import { runNow } from "@/components/app-shell";

const STEPS = ["Business profile", "Generate", "Review & approve"];

function Steps({ step }: { step: number }) {
  return (
    <ol className="flex items-center gap-2 text-[13px]">
      {STEPS.map((s, i) => (
        <li key={s} className="flex items-center gap-2">
          <span
            className={cn(
              "flex size-5 items-center justify-center rounded-full border text-[11px] font-semibold",
              i < step && "border-foreground bg-foreground text-background",
              i === step && "border-foreground text-foreground",
              i > step && "text-muted-foreground",
            )}
          >
            {i < step ? <Check className="size-3" /> : i + 1}
          </span>
          <span className={cn(i === step ? "font-medium" : "text-muted-foreground", "hidden sm:inline")}>{s}</span>
          {i < STEPS.length - 1 && <span className="mx-1 h-px w-6 bg-border" />}
        </li>
      ))}
    </ol>
  );
}

type ProfileForm = {
  agencyName: string;
  website: string;
  services: string[];
  technologies: string[];
  industries: string[];
  idealCustomer: string;
  regions: string[];
  minBudgetUsd: number | null;
  maxBudgetUsd: number | null;
  buyerRoles: string[];
  exclusions: string[];
};

const EMPTY: ProfileForm = {
  agencyName: "",
  website: "",
  services: [],
  technologies: [],
  industries: [],
  idealCustomer: "",
  regions: [],
  minBudgetUsd: null,
  maxBudgetUsd: null,
  buyerRoles: [],
  exclusions: [],
};

function Block({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <section className="grid gap-5 border-b py-8 last:border-b-0 md:grid-cols-[240px_1fr] md:gap-10">
      <div className="space-y-1.5">
        <h2 className="font-display text-[24px] leading-tight">{title}</h2>
        <p className="text-[13px] leading-relaxed text-muted-foreground">{description}</p>
      </div>
      <div className="grid gap-5">{children}</div>
    </section>
  );
}

export function OnboardingPage() {
  const ws = useWorkspace();
  const profileQ = useApi<{ profile: ProfileForm | null }>(`/t/${ws.id}/profile`);
  const [step, setStep] = React.useState(ws.onboarding_state === "review" ? 2 : 0);
  const [form, setForm] = React.useState<ProfileForm>({ ...EMPTY, agencyName: ws.name });
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (profileQ.data?.profile) setForm({ ...EMPTY, ...profileQ.data.profile });
  }, [profileQ.data]);

  if (!canAdmin(ws)) {
    return (
      <div className="mx-auto max-w-lg px-6 py-24">
        <Empty title="Workspace setup in progress" icon={<Sparkles />}>
          An owner or admin needs to finish onboarding before leads appear.
        </Empty>
      </div>
    );
  }

  const set = <K extends keyof ProfileForm>(k: K, v: ProfileForm[K]) => setForm((f) => ({ ...f, [k]: v }));

  const generate = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const parsed = BusinessProfile.safeParse(form);
    if (!parsed.success) {
      toast.error(parsed.error.issues[0]?.message ?? "Check the form");
      return;
    }
    setBusy(true);
    setStep(1);
    try {
      await api(`/t/${ws.id}/profile`, { method: "PUT", body: parsed.data });
      const res = await api<{ origin: string; warning: string | null }>(`/t/${ws.id}/configs/generate`, { method: "POST" });
      if (res.warning) toast.warning(res.warning);
      else toast.success("Configurations generated", { description: "Review them before the first crawl." });
      invalidate(`/t/${ws.id}`);
      invalidate("/auth/me");
      setStep(2);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Generation failed");
      setStep(0);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-svh">
      <header className="pt-safe sticky top-0 z-20 border-b bg-background/85 backdrop-blur-md"><div className="flex h-14 items-center justify-between gap-3 px-4 md:px-6">
        <div className="flex items-center gap-2.5">
          <Logo className="size-6" />
          <span className="truncate font-display text-[19px]">{form.agencyName || ws.name}</span>
        </div>
        <Steps step={step} />
      </div></header>

      {step === 0 && (
        <form onSubmit={generate} className="mx-auto max-w-4xl px-4 pb-36 pt-8 md:px-6 md:pt-14 animate-in-soft">
          <div className="mb-4 space-y-2">
            <p className="eyebrow">Step 1 of 3</p>
            <h1 className="font-display text-[40px] leading-[1.02] md:text-[52px]">Tell us about your <span className="italic">agency</span></h1>
            <p className="max-w-2xl text-[15px] leading-relaxed text-muted-foreground">
              Answer business questions once. SignalForge turns them into three editable engine configurations: what to collect, how to research
              it and what qualifies. You don't write prompts.
            </p>
          </div>

          <Block title="The business" description="Who you are and what you sell.">
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="Agency name">
                <Input value={form.agencyName} onChange={(e) => set("agencyName", e.target.value)} required />
              </Field>
              <Field label="Website">
                <Input value={form.website} onChange={(e) => set("website", e.target.value)} placeholder="https://" />
              </Field>
            </div>
            <Field label="Services you sell" hint="Press Enter after each. e.g. web app development, mobile apps, AI automation.">
              <TagInput value={form.services} onChange={(v) => set("services", v)} placeholder="web app development" />
            </Field>
            <Field label="Technologies">
              <TagInput value={form.technologies} onChange={(v) => set("technologies", v)} placeholder="React, Next.js, Node.js…" />
            </Field>
          </Block>

          <Block title="Ideal customer" description="Who you want to work with and where.">
            <Field label="Describe your ideal customer">
              <Textarea
                value={form.idealCustomer}
                onChange={(e) => set("idealCustomer", e.target.value)}
                placeholder="Funded startups and SMBs that need a product built or rebuilt…"
              />
            </Field>
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="Industries">
                <TagInput value={form.industries} onChange={(v) => set("industries", v)} placeholder="Fintech, e-commerce…" />
              </Field>
              <Field label="Target countries / regions">
                <TagInput value={form.regions} onChange={(v) => set("regions", v)} placeholder="US, UK, Global…" />
              </Field>
            </div>
            <Field label="Buyer roles">
              <TagInput value={form.buyerRoles} onChange={(v) => set("buyerRoles", v)} placeholder="Founder, CTO, Product lead…" />
            </Field>
          </Block>

          <Block title="Deal shape" description="Budget range and what you never take on.">
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="Minimum project budget (USD)" hint="Posts with a known lower budget are filtered out.">
                <Input
                  type="number"
                  min={0}
                  value={form.minBudgetUsd ?? ""}
                  onChange={(e) => set("minBudgetUsd", e.target.value === "" ? null : Number(e.target.value))}
                  placeholder="3000"
                />
              </Field>
              <Field label="Typical maximum (USD)">
                <Input
                  type="number"
                  min={0}
                  value={form.maxBudgetUsd ?? ""}
                  onChange={(e) => set("maxBudgetUsd", e.target.value === "" ? null : Number(e.target.value))}
                  placeholder="50000"
                />
              </Field>
            </div>
            <Field label="Exclusions" hint="Work you don't take: e.g. WordPress, crypto, data entry.">
              <TagInput value={form.exclusions} onChange={(v) => set("exclusions", v)} />
            </Field>
          </Block>

          <div className="pb-safe fixed inset-x-0 bottom-0 z-20 border-t bg-background/90 backdrop-blur-md">
            <div className="mx-auto flex max-w-4xl items-center justify-between px-4 py-3 md:px-6">
              <p className="hidden text-[13px] text-muted-foreground sm:block">You can edit everything later. Every change is versioned.</p>
              <Button type="submit" variant="signal" loading={busy} className="ml-auto max-md:w-full">
                <Sparkles /> Generate configurations
              </Button>
            </div>
          </div>
        </form>
      )}

      {step === 1 && (
        <div className="mx-auto flex max-w-md flex-col items-center gap-6 px-6 py-28 text-center animate-in-soft">
          <div className="relative flex size-14 items-center justify-center rounded-2xl border bg-card shadow-card">
            <Sparkles className="size-6 animate-pulse text-signal" />
          </div>
          <div className="space-y-2">
            <h2 className="font-display text-[32px]">Building your <span className="italic">engines</span></h2>
            <p className="text-[13px] text-muted-foreground">Turning your answers into source queries, a research brief and qualification rules…</p>
          </div>
          <div className="grid w-full gap-2">
            {CONFIG_KINDS.map((k, i) => (
              <Skeleton key={k} className="h-12" style={{ animationDelay: `${i * 150}ms` }} />
            ))}
          </div>
        </div>
      )}

      {step === 2 && <ReviewStep onBack={() => setStep(0)} />}
    </div>
  );
}

function summarize(kind: ConfigKind, data: EngineConfigs[ConfigKind]): string[] {
  if (kind === "crawler") {
    const c = data as EngineConfigs["crawler"];
    return [
      ...Object.entries(c.sources).map(([id, s]) => `${id === "freelancer" ? "Freelancer" : "Hacker News"}: ${s.enabled ? `${s.queries.length} queries` : "off"}`),
      `${c.keywords.length} keywords · ${c.negativeKeywords.length} skip terms`,
      `Last ${c.maxAgeDays} days`,
    ];
  }
  if (kind === "intelligence") {
    const c = data as EngineConfigs["intelligence"];
    return [`${c.researchQuestions.length} research questions`, `${c.buyingSignals.length} buying signals`, `Required: ${c.requiredFields.join(", ")}`];
  }
  const c = data as EngineConfigs["filters"];
  return [
    c.minBudgetUsd != null ? `Min budget $${c.minBudgetUsd.toLocaleString()}` : "No budget minimum",
    `Demand: ${c.allowedDemand.join(", ")}`,
    `Review ≥ ${c.thresholds.review} · High ≥ ${c.thresholds.highPriority}`,
  ];
}

function ReviewStep({ onBack }: { onBack: () => void }) {
  const ws = useWorkspace();
  const q = useApi<ConfigsResponse>(`/t/${ws.id}/configs`);
  const [editing, setEditing] = React.useState<ConfigKind | null>(null);
  const [busy, setBusy] = React.useState(false);

  const approve = async () => {
    setBusy(true);
    try {
      await api(`/t/${ws.id}/configs/approve`, { method: "POST" });
      invalidate("/auth/me");
      invalidate(`/t/${ws.id}`);
      toast.success("Workspace is live");
      await runNow(ws.id);
      navigate(`/w/${ws.id}/leads`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Approval failed");
    } finally {
      setBusy(false);
    }
  };

  const configs = q.data ? CONFIG_KINDS.map((k) => q.data!.draft[k] ?? q.data!.active[k]) : [];

  return (
    <div className="mx-auto max-w-5xl px-4 pb-28 pt-8 md:px-6 md:pt-14 animate-in-soft">
      <div className="mb-8 space-y-2">
        <p className="eyebrow">Step 3 of 3</p>
        <h1 className="font-display text-[40px] leading-[1.02] md:text-[52px]">Review your <span className="italic">engines</span></h1>
        <p className="max-w-2xl text-muted-foreground">
          Generated from your profile. Edit anything, then approve. Each approval is stored as a version so every run can be traced to the exact rules
          it used.
        </p>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        {q.loading && CONFIG_KINDS.map((k) => <Skeleton key={k} className="h-56 rounded-xl" />)}
        {configs.map((row, i) => {
          if (!row) return null;
          const kind = CONFIG_KINDS[i]!;
          const meta = CONFIG_META[kind];
          return (
            <Card key={kind} className="group flex flex-col">
              <div className="flex-1 p-5">
                <div className="mb-3 flex items-center justify-between">
                  <span className="eyebrow">{meta.eyebrow}</span>
                  <Badge variant={row.origin === "generated" ? "violet" : "outline"}>
                    {row.origin === "generated" && <Sparkles />} v{row.version}
                  </Badge>
                </div>
                <h3 className="font-display text-[28px] leading-none">{meta.title}</h3>
                <p className="mb-4 mt-2 text-[13px] text-muted-foreground">{meta.description}</p>
                <ul className="grid gap-1.5 text-[13px]">
                  {summarize(kind, row.data).map((s) => (
                    <li key={s} className="flex gap-2">
                      <span className="mt-[7px] size-1 shrink-0 rounded-full bg-signal" />
                      <span>{s}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <div className="border-t p-3">
                <Button variant="ghost" size="sm" className="w-full" onClick={() => setEditing(kind)}>
                  <Pencil /> Review & edit
                </Button>
              </div>
            </Card>
          );
        })}
      </div>

      <div className="mt-10 flex flex-col-reverse items-stretch gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Button variant="ghost" onClick={onBack}>
          <ArrowLeft /> Edit profile
        </Button>
        <Button size="lg" variant="signal" onClick={approve} loading={busy} disabled={!q.data}>
          <Rocket /> Approve & run first crawl <ArrowRight />
        </Button>
      </div>

      {editing && q.data && (
        <EditDialog
          kind={editing}
          initial={(q.data.draft[editing] ?? q.data.active[editing])!.data}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void q.reload();
          }}
        />
      )}
    </div>
  );
}

export function EditDialog<K extends ConfigKind>({
  kind,
  initial,
  onClose,
  onSaved,
  activate = false,
}: {
  kind: K;
  initial: EngineConfigs[K];
  onClose: () => void;
  onSaved: () => void;
  activate?: boolean;
}) {
  const ws = useWorkspace();
  const [value, setValue] = React.useState<EngineConfigs[K]>(initial);
  const [busy, setBusy] = React.useState(false);
  const save = async () => {
    const parsed = ConfigSchemas[kind].safeParse(value);
    if (!parsed.success) {
      toast.error(parsed.error.issues[0]?.message ?? "Invalid configuration");
      return;
    }
    setBusy(true);
    try {
      const r = await api<{ version: number }>(`/t/${ws.id}/configs/${kind}`, { method: "PUT", body: { data: parsed.data, activate } });
      toast.success(`${CONFIG_META[kind].title} saved as v${r.version}${activate ? " and activated" : ""}`);
      invalidate(`/t/${ws.id}/configs`);
      onSaved();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Save failed");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[88svh] max-w-3xl flex-col gap-0 p-0">
        <div className="border-b px-5 py-5 md:px-6">
          <DialogTitle className="font-display text-[28px] font-normal">{CONFIG_META[kind].title}</DialogTitle>
          <DialogDescription>{CONFIG_META[kind].description}</DialogDescription>
        </div>
        <div className="scroll-thin flex-1 overflow-y-auto px-5 py-6 md:px-6">
          <ConfigEditor kind={kind} value={value} onChange={setValue} />
        </div>
        <div className="flex justify-end gap-2 border-t bg-surface/70 px-5 py-3 md:px-6">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} loading={busy}>
            {activate ? "Save & activate" : "Save draft"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
