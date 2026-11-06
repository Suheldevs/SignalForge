// Dev check: one real research call on a sample post. Usage:
// GK=<gemini key> GM=<model> npx vite-node --root . scripts/check-gemini.ts
import { researchRecord } from "../src/worker/pipeline/research";
import { buildExtraction } from "../src/worker/pipeline/evidence";
import { scoreExtraction } from "../src/worker/pipeline/score";
import { defaultConfigs } from "../src/worker/config/defaults";
import { BusinessProfile } from "../src/shared/schemas";
const p = BusinessProfile.parse({ agencyName: "Acme Web", services: ["web app development", "marketplace development"], technologies: ["React", "Node.js"], minBudgetUsd: 3000 });
const cfg = defaultConfigs(p);
const rec = { sourceRecordId: "1", url: "https://example.com", title: "Build a B2B marketplace", body: "Looking for a team to build a marketplace with buyer and seller dashboards, offers and payments. Budget USD 5k-8k, need it in 2 months. React + Node.js preferred. Contact: Jane, Head of Ops at Northwind Traders.", meta: {}, publishedAt: Date.now() - 3600e3, status: "active" };
const t = Date.now();
const { data, model } = await researchRecord({ GEMINI_API_KEY: process.env.GK, GEMINI_MODEL: process.env.GM } as never, cfg.intelligence, rec);
const x = buildExtraction(data, rec);
const s = scoreExtraction(x, rec.publishedAt, cfg.filters, Date.now(), cfg.intelligence.requiredFields);
console.log(model, (Date.now() - t) + "ms");
console.log(JSON.stringify({ demand: x.demandType, fit: x.serviceFit.match, fields: Object.fromEntries(Object.entries(x.fields).map(([k, v]) => [k, `${v.state}: ${v.value}`])), budget: x.budget, score: s.score, passed: s.passed, reasons: s.reasons, action: x.suggestedAction }, null, 1));
