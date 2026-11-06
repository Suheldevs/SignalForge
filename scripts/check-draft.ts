// Dev check: draft one outreach email with the live LLM. OK=<openai key> npx vite-node --root . scripts/check-draft.ts
import { draftOutreach } from "../src/worker/enrich/outreach";
import { BusinessProfile } from "../src/shared/schemas";
const env = { OPENAI_API_KEY: process.env.OK, OPENAI_MODEL: "gpt-6-luna" } as never;
const t = Date.now();
const { draft, model } = await draftOutreach(env, {
  channel: (process.argv[2] as "email") || "email",
  tone: "concise",
  lead: { title: "Migration from CakePHP to Next.js", source: "freelancer", url: "https://example.com", body: "Movesbook needs to migrate its fitness tracking platform from CakePHP to Next.js with a Node API. Existing MySQL database, about 40 screens. Budget $3,000-5,000, start this month." },
  extraction: null,
  company: { name: "Movesbook", summary: "Fitness and sports activity tracking platform", domain: "movesbook.app" },
  recipient: { name: "Marco Rossi", role: "Founder", linkedin: null, source_url: null, emails: [] },
  agency: BusinessProfile.parse({ agencyName: "suhel's agency", services: ["custom web app development", "cloud deployment and DevOps"], technologies: ["React", "Next.js", "Node.js"] }),
  sender: { name: "Mohd Suhel" },
});
console.log(model, `${Date.now() - t}ms`);
console.log("SUBJECT:", draft.subject);
console.log(draft.body);
console.log("PLACEHOLDERS:", draft.placeholders);
