/** Outreach drafts: a personal first message for a lead, written from the post,
 *  the company research and the agency's own profile. Drafts only — a person
 *  always reviews and sends. */
import type { Env } from "../env";
import type { BusinessProfile, Extraction } from "../../shared/schemas";
import { callLlmJson } from "../lib/llm";
import type { Person } from "./contacts";

export type Channel = "email" | "linkedin" | "platform";
export type Tone = "concise" | "friendly" | "formal";

export interface DraftInput {
  channel: Channel;
  tone: Tone;
  lead: { title: string; source: string; url: string; body: string };
  extraction: Extraction | null;
  company: { name: string | null; summary: string | null; domain: string | null } | null;
  recipient: Person | null;
  agency: BusinessProfile | null;
  sender: { name: string };
}

export interface Draft {
  subject: string | null;
  body: string;
  placeholders: string[];
}

const LIMITS: Record<Channel, string> = {
  email: "Email: a specific subject line (max 8 words, no clickbait) and a body of 90-140 words.",
  linkedin: "LinkedIn message: no subject, max 600 characters, no greeting fluff.",
  platform: "Marketplace proposal/reply (Freelancer or Upwork): no subject, 120-180 words, open with their exact need, include 2-3 concrete steps for how you'd deliver it and one clarifying question. Do not ask them to move off-platform or share contact details.",
};

const SCHEMA = {
  type: "OBJECT",
  properties: {
    subject: { type: "STRING", nullable: true },
    body: { type: "STRING" },
    placeholders: { type: "ARRAY", items: { type: "STRING" } },
  },
  required: ["subject", "body", "placeholders"],
};

export async function draftOutreach(env: Env, d: DraftInput): Promise<{ draft: Draft; model: string }> {
  const x = d.extraction;
  const facts = x
    ? Object.entries(x.fields)
        .filter(([, f]) => f.value && f.state !== "unknown")
        .map(([k, f]) => `${k}: ${f.value}${f.state === "verified" ? "" : " (unverified)"}`)
        .join("\n")
    : "";
  const agency = d.agency
    ? [
        `Agency: ${d.agency.agencyName}${d.agency.website ? ` (${d.agency.website})` : ""}`,
        `Services: ${d.agency.services.join(", ")}`,
        d.agency.technologies.length ? `Technologies: ${d.agency.technologies.join(", ")}` : "",
        d.agency.industries.length ? `Industries: ${d.agency.industries.join(", ")}` : "",
      ]
        .filter(Boolean)
        .join("\n")
    : "Agency details unknown";

  const { data, model } = await callLlmJson<Draft>(env, {
    system: [
      "You write first-touch outreach for a software services agency to a potential client who posted a need.",
      "Rules:",
      "- Open with THEIR specific need in one sentence (paraphrase the post), not with the agency.",
      "- Show you understood: mention 1-2 concrete details from the post (scope, stack, timeline, budget if stated).",
      "- One short line on why this agency fits, using ONLY the agency facts given.",
      "- NEVER invent past clients, case studies, metrics, prices, team size or availability. If a proof point would help, insert a placeholder in square brackets like [link to similar project] and list it in placeholders.",
      "- End with one low-friction call to action (e.g. a 15-minute call this week, or a question).",
      "- Plain, human language. No buzzwords ('synergy', 'cutting-edge', 'leverage'), no emojis, no exclamation marks.",
      `- Tone: ${d.tone}.`,
      `- ${LIMITS[d.channel]}`,
      `- Sign off with the sender's first name and the agency name.`,
    ].join("\n"),
    prompt: [
      `CHANNEL: ${d.channel}`,
      `RECIPIENT: ${d.recipient ? `${d.recipient.name}${d.recipient.role ? `, ${d.recipient.role}` : ""}` : "unknown (use a neutral greeting)"}`,
      d.company?.name ? `THEIR COMPANY: ${d.company.name}${d.company.summary ? ` — ${d.company.summary}` : ""}` : "",
      `SENDER: ${d.sender.name}`,
      agency,
      `POST TITLE: ${d.lead.title}`,
      x?.summary ? `ANALYST SUMMARY: ${x.summary}` : "",
      facts ? `EXTRACTED FACTS:\n${facts}` : "",
      `POST TEXT:\n"""\n${d.lead.body.slice(0, 4000)}\n"""`,
    ]
      .filter(Boolean)
      .join("\n\n"),
    schema: SCHEMA,
    temperature: 0.5,
    maxOutputTokens: 1200,
  });
  const placeholders = [...new Set([...(data.placeholders ?? []), ...(data.body.match(/\[[^\]]{3,60}\]/g) ?? [])])];
  return {
    draft: { subject: d.channel === "email" ? (data.subject ?? "").slice(0, 120) || null : null, body: data.body.trim().slice(0, 3000), placeholders },
    model,
  };
}
