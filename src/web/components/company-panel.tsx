import * as React from "react";
import { toast } from "sonner";
import {
  AtSign,
  Building2,
  ChevronDown,
  Copy,
  ExternalLink,
  FileText,
  Globe,
  BriefcaseBusiness as Linkedin,
  Loader2,
  MapPin,
  Phone,
  Search,
  Share2,
  UserRound,
} from "lucide-react";
import { api } from "@/lib/api";
import { useWorkspace } from "@/lib/session";
import { cn, timeAgo } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/misc";

export interface Contact {
  type: "email" | "phone" | "linkedin" | "website" | "social" | "address" | "form";
  value: string;
  label?: string;
  source_url: string | null;
  status: "verified" | "published" | "guess";
}
export interface Person {
  name: string;
  role: string | null;
  linkedin: string | null;
  source_url: string | null;
  emails: Contact[];
}
export interface Research {
  status: "queued" | "running" | "done" | "skipped" | "failed";
  trigger: string;
  company: { name: string | null; website: string | null; domain: string | null; summary: string | null; location: string | null; address: string | null; mailServer: boolean | null } | null;
  contacts: Contact[];
  people: Person[];
  steps: { at: number; step: string; detail: string }[];
  note: string | null;
  credits_used: number;
  updated_at: number;
}

const ICON: Record<Contact["type"], React.ElementType> = {
  email: AtSign,
  phone: Phone,
  linkedin: Linkedin,
  website: Globe,
  social: Share2,
  address: MapPin,
  form: FileText,
};

function StatusChip({ s }: { s: Contact["status"] }) {
  if (s === "verified") return <Badge variant="success">Verified</Badge>;
  if (s === "guess") return <Badge variant="warning">Unverified guess</Badge>;
  return <Badge variant="outline">Published</Badge>;
}

function href(c: Contact): string | null {
  if (c.type === "email") return `mailto:${c.value}`;
  if (c.type === "phone") return `tel:${c.value.replace(/[^\d+]/g, "")}`;
  if (c.type === "address") return `https://www.google.com/maps/search/${encodeURIComponent(c.value)}`;
  return /^https?:/.test(c.value) ? c.value : null;
}

function display(c: Contact): string {
  if (c.type === "linkedin" || c.type === "social" || c.type === "website" || c.type === "form") {
    try {
      const u = new URL(c.value);
      return (u.hostname.replace(/^www\./, "") + u.pathname).replace(/\/$/, "");
    } catch {
      return c.value;
    }
  }
  return c.value;
}

function ContactRow({ c }: { c: Contact }) {
  const Icon = ICON[c.type];
  const link = href(c);
  const copyable = c.type === "email" || c.type === "phone";
  return (
    <div className="group flex min-w-0 items-center gap-3 rounded-md px-2 py-2 hover:bg-accent/60">
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          {link ? (
            <a href={link} target={c.type === "email" || c.type === "phone" ? undefined : "_blank"} rel="noreferrer" className="truncate text-[13.5px] font-medium hover:underline">
              {display(c)}
            </a>
          ) : (
            <span className="truncate text-[13.5px] font-medium">{display(c)}</span>
          )}
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-muted-foreground">
          <StatusChip s={c.status} />
          {c.label && <span>{c.label}</span>}
          {c.source_url && (
            <a href={c.source_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 hover:text-foreground">
              source <ExternalLink className="size-3" />
            </a>
          )}
        </div>
      </div>
      {copyable && (
        <Button
          variant="ghost"
          size="icon-xs"
          className="shrink-0 opacity-70 md:opacity-0 md:group-hover:opacity-100"
          aria-label={`Copy ${c.value}`}
          onClick={() => void navigator.clipboard.writeText(c.value).then(() => toast.success("Copied"))}
        >
          <Copy />
        </Button>
      )}
    </div>
  );
}

export function CompanyPanel({ leadId, research, onChange }: { leadId: string; research: Research | null; onChange: () => void }) {
  const ws = useWorkspace();
  const [busy, setBusy] = React.useState(false);
  const [showSteps, setShowSteps] = React.useState(false);
  const pending = research?.status === "queued" || research?.status === "running";

  // Poll while the agent works.
  React.useEffect(() => {
    if (!pending) return;
    const id = setInterval(onChange, 3000);
    return () => clearInterval(id);
  }, [pending, onChange]);

  const run = async () => {
    setBusy(true);
    try {
      const r = await api<{ creditsUsedToday: number; dailyCredits: number }>(`/t/${ws.id}/leads/${leadId}/enrich`, { method: "POST" });
      toast("Researching the company…", { description: `Research credits today: ${r.creditsUsedToday}/${r.dailyCredits}` });
      onChange();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not start research");
    } finally {
      setBusy(false);
    }
  };

  const contacts = (research?.contacts ?? []).filter((c) => c.type !== "website" || !research?.company?.website);
  const company = research?.company;

  return (
    <section className="mb-8 rounded-xl border bg-card shadow-card">
      <div className="flex flex-wrap items-center gap-3 border-b px-4 py-3">
        <Building2 className="size-4 text-primary" />
        <h3 className="flex-1 text-[14px] font-semibold">Company & contacts</h3>
        {pending ? (
          <span className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" /> {research?.status === "queued" ? "Queued" : "Researching"}…
          </span>
        ) : (
          <Button size="sm" variant={research ? "outline" : "default"} onClick={run} loading={busy}>
            <Search /> {research ? "Re-run" : "Find contacts"}
          </Button>
        )}
      </div>

      <div className="px-2 py-2">
        {!research && (
          <p className="px-2 py-3 text-[13px] leading-relaxed text-muted-foreground">
            The research agent identifies the business behind this post, finds its website, and collects published contacts and decision-makers — each
            with its source.
          </p>
        )}

        {pending && !company && (
          <div className="space-y-2 px-2 py-3">
            {(research?.steps ?? []).slice(-3).map((s, i) => (
              <div key={i} className="text-[12.5px] text-muted-foreground">
                {s.detail}
              </div>
            ))}
            {!research?.steps?.length && <div className="text-[12.5px] text-muted-foreground">Reading the post…</div>}
          </div>
        )}

        {research?.note && !pending && (
          <p className={cn("mx-2 my-2 rounded-lg px-3 py-2.5 text-[13px] leading-relaxed", research.status === "failed" ? "bg-destructive/8 text-destructive" : "bg-muted text-muted-foreground")}>
            {research.note}
          </p>
        )}

        {company && (company.name || company.website) && (
          <div className="px-2 py-2">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-[15px] font-semibold">{company.name ?? company.domain}</span>
              {company.website && (
                <a href={company.website} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[12.5px] text-primary hover:underline">
                  {company.domain} <ExternalLink className="size-3" />
                </a>
              )}
            </div>
            {company.summary && <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">{company.summary}</p>}
            <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[12px] text-muted-foreground">
              {company.location && <span>{company.location}</span>}
              {company.mailServer === true && <span>Mail server ✓</span>}
              {company.mailServer === false && <span className="text-destructive">No mail server on this domain</span>}
            </div>
          </div>
        )}

        {(research?.people.length ?? 0) > 0 && (
          <div className="mt-1">
            <div className="eyebrow px-2 pb-1 pt-2">People</div>
            {research!.people.map((p) => (
              <div key={p.name} className="rounded-md px-2 py-2 hover:bg-accent/40">
                <div className="flex min-w-0 items-center gap-3">
                  <UserRound className="size-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13.5px] font-medium">
                      {p.name}
                      {p.role && <span className="font-normal text-muted-foreground"> · {p.role}</span>}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-3 text-[11.5px] text-muted-foreground">
                      {p.linkedin && (
                        <a href={p.linkedin} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">
                          <Linkedin className="size-3" /> LinkedIn
                        </a>
                      )}
                      {p.source_url && (
                        <a href={p.source_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 hover:text-foreground">
                          source <ExternalLink className="size-3" />
                        </a>
                      )}
                    </div>
                  </div>
                </div>
                {p.emails.length > 0 && (
                  <div className="ml-7 mt-1">
                    {p.emails.map((e) => (
                      <ContactRow key={e.value} c={e} />
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {contacts.length > 0 && (
          <div className="mt-1">
            <div className="eyebrow px-2 pb-1 pt-2">Contacts</div>
            {contacts.map((c) => (
              <ContactRow key={`${c.type}:${c.value}`} c={c} />
            ))}
          </div>
        )}

        {research && research.steps.length > 0 && !pending && (
          <div className="border-t px-2 pt-2">
            <button className="flex items-center gap-1 py-1 text-[12px] text-muted-foreground hover:text-foreground" onClick={() => setShowSteps((v) => !v)}>
              <ChevronDown className={cn("size-3.5 transition-transform", showSteps && "rotate-180")} />
              How this was found · {research.credits_used} credit{research.credits_used === 1 ? "" : "s"} · {timeAgo(research.updated_at)}
            </button>
            {showSteps && (
              <ol className="mb-2 mt-1 grid gap-1 border-l pl-3 text-[12px] text-muted-foreground">
                {research.steps.map((s, i) => (
                  <li key={i}>{s.detail}</li>
                ))}
              </ol>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
