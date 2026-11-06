/** Tenant-configured research: one Gemini call per pre-filtered record,
 *  guided by the tenant's intelligence config and validated by evidence.ts. */
import type { Env } from "../env";
import type { IntelligenceConfig } from "../../shared/schemas";
import type { NormalizedRecord } from "../sources/types";
import { callGeminiJson } from "../lib/gemini";
import type { RawAnswer } from "./evidence";

const S = { type: "STRING" };
const NS = { type: "STRING", nullable: true };
const NN = { type: "NUMBER", nullable: true };

export const RESEARCH_SCHEMA = {
  type: "OBJECT",
  properties: {
    isOpportunity: { type: "BOOLEAN" },
    demandType: { type: "STRING", enum: ["active", "emerging", "target_account", "none"] },
    summary: S,
    fields: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          key: { type: "STRING", enum: ["need", "scope", "budget", "timeline", "technologies", "company", "buyer", "location"] },
          value: NS,
          quote: NS,
        },
        required: ["key", "value", "quote"],
      },
    },
    budget: { type: "OBJECT", nullable: true, properties: { min: NN, max: NN, currency: NS } },
    serviceFit: {
      type: "OBJECT",
      properties: {
        match: { type: "STRING", enum: ["strong", "partial", "none"] },
        matchedServices: { type: "ARRAY", items: S },
        reason: S,
      },
      required: ["match", "matchedServices", "reason"],
    },
    signals: { type: "ARRAY", items: S },
    suggestedAction: S,
  },
  required: ["isOpportunity", "demandType", "summary", "fields", "serviceFit", "signals", "suggestedAction"],
};

const SYSTEM = `You are a careful B2B research analyst for a software services agency.
Rules:
- Use ONLY the source text. Never invent a company, person, budget, date or contact.
- For every field you fill, "quote" must be an exact, contiguous excerpt (6-200 chars) copied from the source text that supports it. If you cannot quote it, set value and quote to null.
- demandType: "active" = someone explicitly wants an external team/agency/freelancer or issued an RFP/RFQ/tender; "emerging" = credible indirect sign of a future software need; "target_account" = only matches the agency's target market; "none" = no buying signal (job ads for employees, people offering their own services, discussions).
- Hiring employees is NOT active demand.
- buyer = a named person or role who is buying; company = the organisation buying. Leave null if not named.
- Keep summary to 1-2 sentences. suggestedAction is one short next step for the agency.`;

export async function researchRecord(env: Env, cfg: IntelligenceConfig, r: NormalizedRecord) {
  const prompt = [
    `AGENCY CONTEXT:\n${cfg.serviceContext}`,
    `RESEARCH QUESTIONS:\n- ${cfg.researchQuestions.join("\n- ")}`,
    `BUYING SIGNALS:\n- ${cfg.buyingSignals.join("\n- ")}`,
    `INDIRECT SIGNALS (emerging at most):\n- ${cfg.indirectSignals.join("\n- ")}`,
    `SOURCE: ${r.url}`,
    r.meta.thread ? `THREAD: ${r.meta.thread}` : "",
    r.meta.skills?.length ? `LISTED SKILLS: ${r.meta.skills.join(", ")}` : "",
    `SOURCE TEXT:\n"""\n${r.title}\n${r.body.slice(0, 6000)}\n"""`,
  ]
    .filter(Boolean)
    .join("\n\n");
  return callGeminiJson<RawAnswer>(env, { system: SYSTEM, prompt, schema: RESEARCH_SCHEMA, temperature: 0.1, maxOutputTokens: 1500 });
}
