import * as React from "react";
import { toast } from "sonner";
import { Check, Copy, ExternalLink, Mail, MessageSquareText, PenLine, Send, Sparkles } from "lucide-react";
import { api, invalidate } from "@/lib/api";
import { useWorkspace } from "@/lib/session";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/form";
import { Badge } from "@/components/ui/misc";
import type { Research } from "./company-panel";

type Channel = "email" | "linkedin" | "platform";
type Tone = "concise" | "friendly" | "formal";

const MARKETPLACES = new Set(["freelancer", "upwork"]);
const CHANNELS: { id: Channel; label: string; icon: React.ElementType }[] = [
  { id: "email", label: "Email", icon: Mail },
  { id: "linkedin", label: "LinkedIn", icon: MessageSquareText },
  { id: "platform", label: "Platform reply", icon: Send },
];

export function OutreachPanel({
  leadId,
  source,
  url,
  research,
  onChange,
}: {
  leadId: string;
  source: string;
  url: string;
  research: Research | null;
  onChange: () => void;
}) {
  const ws = useWorkspace();
  const emails = React.useMemo(() => {
    const list = [...(research?.contacts ?? []), ...(research?.people ?? []).flatMap((p) => p.emails)].filter((c) => c.type === "email");
    const order = { verified: 0, published: 1, guess: 2 } as const;
    return list.filter((c, i, a) => a.findIndex((x) => x.value === c.value) === i).sort((a, b) => order[a.status] - order[b.status]);
  }, [research]);
  const people = research?.people ?? [];
  const linkedin = people.find((p) => p.linkedin)?.linkedin ?? research?.contacts.find((c) => c.type === "linkedin")?.value ?? null;

  const defaultChannel: Channel = MARKETPLACES.has(source) && !emails.length ? "platform" : emails.length ? "email" : linkedin ? "linkedin" : "email";
  const [channel, setChannel] = React.useState<Channel>(defaultChannel);
  const [tone, setTone] = React.useState<Tone>("concise");
  const [person, setPerson] = React.useState<string>(people[0]?.name ?? "");
  const [to, setTo] = React.useState<string>(emails[0]?.value ?? "");
  const [subject, setSubject] = React.useState("");
  const [body, setBody] = React.useState("");
  const [placeholders, setPlaceholders] = React.useState<string[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [copied, setCopied] = React.useState(false);

  React.useEffect(() => {
    if (!to && emails[0]) setTo(emails[0].value);
  }, [emails, to]);

  const generate = async () => {
    setBusy(true);
    try {
      const r = await api<{ draft: { subject: string | null; body: string; placeholders: string[] } }>(`/t/${ws.id}/leads/${leadId}/draft`, {
        body: { channel, tone, person: person || undefined },
      });
      setSubject(r.draft.subject ?? "");
      setBody(r.draft.body);
      setPlaceholders(r.draft.placeholders);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not write a draft");
    } finally {
      setBusy(false);
    }
  };

  const full = channel === "email" && subject ? `Subject: ${subject}\n\n${body}` : body;
  const copy = async () => {
    await navigator.clipboard.writeText(full);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
    toast.success("Copied");
  };
  const gmail = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(to)}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  const mailto = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  const toStatus = emails.find((e) => e.value === to)?.status;

  const markContacted = async () => {
    try {
      await api(`/t/${ws.id}/leads/${leadId}/notes`, {
        body: { body: `Contacted via ${channel === "email" ? `email${to ? ` to ${to}` : ""}` : channel === "linkedin" ? "LinkedIn" : "the platform"}.\n\n${full}`.slice(0, 4000) },
      });
      await api(`/t/${ws.id}/leads/${leadId}`, { method: "PATCH", body: { status: "reviewing" } });
      invalidate(`/t/${ws.id}/leads`);
      onChange();
      toast.success("Logged as contacted");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed");
    }
  };

  return (
    <section className="mb-8 rounded-xl border bg-card shadow-card">
      <div className="flex items-center gap-2 border-b px-4 py-3">
        <PenLine className="size-4 text-primary" />
        <h3 className="flex-1 text-[14px] font-semibold">Reach out</h3>
        <span className="hidden text-[11.5px] text-muted-foreground sm:inline">Drafted for you — you review and send</span>
      </div>

      <div className="grid gap-3 p-3 md:p-4">
        {/* Channel */}
        <div className="grid grid-cols-3 rounded-lg bg-muted p-1">
          {CHANNELS.map((c) => (
            <button
              key={c.id}
              onClick={() => setChannel(c.id)}
              className={cn(
                "flex h-8 items-center justify-center gap-1.5 rounded-md text-[12.5px] font-medium transition-all",
                channel === c.id ? "bg-card text-foreground shadow-card" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <c.icon className="size-3.5" /> <span className="truncate">{c.label}</span>
            </button>
          ))}
        </div>

        {MARKETPLACES.has(source) && channel !== "platform" && (
          <p className="rounded-md bg-warning/10 px-3 py-2 text-[12px] leading-relaxed text-warning">
            This lead is on {source === "upwork" ? "Upwork" : "Freelancer"}, which doesn't allow taking clients off-platform. A platform reply is the safe route.
          </p>
        )}

        <div className="grid gap-2 sm:grid-cols-2">
          {people.length > 0 && (
            <label className="grid gap-1 text-[12px] text-muted-foreground">
              Recipient
              <select value={person} onChange={(e) => setPerson(e.target.value)} className="h-9 rounded-md border border-input bg-card px-2 text-[13px] text-foreground">
                {people.map((p) => (
                  <option key={p.name} value={p.name}>
                    {p.name}
                    {p.role ? ` — ${p.role}` : ""}
                  </option>
                ))}
                <option value="">No specific person</option>
              </select>
            </label>
          )}
          <label className="grid gap-1 text-[12px] text-muted-foreground">
            Tone
            <select value={tone} onChange={(e) => setTone(e.target.value as Tone)} className="h-9 rounded-md border border-input bg-card px-2 text-[13px] text-foreground">
              <option value="concise">Concise</option>
              <option value="friendly">Friendly</option>
              <option value="formal">Formal</option>
            </select>
          </label>
        </div>

        {channel === "email" && (
          <div className="grid gap-1 text-[12px] text-muted-foreground">
            <div className="flex items-center gap-2">
              To {toStatus && <Badge variant={toStatus === "verified" ? "success" : toStatus === "guess" ? "warning" : "outline"}>{toStatus === "guess" ? "unverified guess" : toStatus}</Badge>}
            </div>
            {emails.length ? (
              <select value={to} onChange={(e) => setTo(e.target.value)} className="h-9 rounded-md border border-input bg-card px-2 font-mono text-[12.5px] text-foreground">
                {emails.map((e) => (
                  <option key={e.value} value={e.value}>
                    {e.value} {e.status === "guess" ? "(guess)" : e.status === "verified" ? "✓" : ""}
                  </option>
                ))}
              </select>
            ) : (
              <Input value={to} onChange={(e) => setTo(e.target.value)} placeholder="No email found yet — run Find contacts or type one" className="h-9 font-mono text-[12.5px]" />
            )}
          </div>
        )}

        {!body ? (
          <Button onClick={generate} loading={busy} className="w-full">
            <Sparkles /> Write {channel === "email" ? "an email" : channel === "linkedin" ? "a LinkedIn message" : "a platform reply"}
          </Button>
        ) : (
          <>
            {channel === "email" && <Input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Subject" className="font-medium" />}
            <Textarea value={body} onChange={(e) => setBody(e.target.value)} rows={channel === "linkedin" ? 6 : 10} className="text-[13.5px] leading-relaxed" />
            <div className="flex items-center justify-between text-[11.5px] text-muted-foreground">
              <span>
                {body.length} chars{channel === "linkedin" && body.length > 600 && <span className="text-destructive"> · LinkedIn limit is ~600 for connection notes</span>}
              </span>
              <button onClick={generate} className="hover:text-foreground" disabled={busy}>
                {busy ? "Rewriting…" : "Rewrite"}
              </button>
            </div>
            {placeholders.length > 0 && (
              <p className="rounded-md bg-muted px-3 py-2 text-[12px] text-muted-foreground">
                Fill in before sending: {placeholders.map((p) => <code key={p} className="mx-0.5 font-mono text-foreground">{p}</code>)}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              {channel === "email" && (
                <>
                  <Button size="sm" asChild disabled={!to}>
                    <a href={gmail} target="_blank" rel="noreferrer">
                      <Mail /> Open in Gmail
                    </a>
                  </Button>
                  <Button size="sm" variant="outline" asChild>
                    <a href={mailto}>Mail app</a>
                  </Button>
                </>
              )}
              {channel === "linkedin" && linkedin && (
                <Button size="sm" asChild>
                  <a href={linkedin} target="_blank" rel="noreferrer" onClick={() => void navigator.clipboard.writeText(body)}>
                    <ExternalLink /> Copy & open LinkedIn
                  </a>
                </Button>
              )}
              {channel === "platform" && (
                <Button size="sm" asChild>
                  <a href={url} target="_blank" rel="noreferrer" onClick={() => void navigator.clipboard.writeText(body)}>
                    <ExternalLink /> Copy & open post
                  </a>
                </Button>
              )}
              <Button size="sm" variant="outline" onClick={copy}>
                {copied ? <Check /> : <Copy />} Copy
              </Button>
              <Button size="sm" variant="ghost" onClick={markContacted}>
                Mark as contacted
              </Button>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
