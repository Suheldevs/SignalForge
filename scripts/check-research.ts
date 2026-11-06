// Live smoke test for the AI + research I/O (no database).
// Usage: OK=<openai key> FK=<firecrawl key> GK=<gemini key> npx vite-node --root . scripts/check-research.ts [domain] [company]
import { researchRecord } from "../src/worker/pipeline/research";
import { buildExtraction } from "../src/worker/pipeline/evidence";
import { defaultConfigs } from "../src/worker/config/defaults";
import { BusinessProfile } from "../src/shared/schemas";
import { emailsOnDomain, extractEmails, extractPhones, looksLikeOwnSite, registrableDomain, socialLinks } from "../src/worker/enrich/contacts";
import { firecrawlSearch, hasMx, readPage } from "../src/worker/enrich/providers";

const env = {
  OPENAI_API_KEY: process.env.OK,
  OPENAI_MODEL: process.env.OM || "gpt-6-luna",
  GEMINI_API_KEY: process.env.GK,
  GEMINI_MODEL: "gemini-3.5-flash-lite",
  FIRECRAWL_API_KEY: process.env.FK,
} as never;
const domain = process.argv[2] || "basecamp.com";
const company = process.argv[3] || "Basecamp";

// 1. Post research through the primary LLM with the strict schema.
const p = BusinessProfile.parse({ agencyName: "Acme", services: ["web app development"], technologies: ["React"], minBudgetUsd: 1000 });
const rec = { sourceRecordId: "1", url: "https://example.com", title: "Need a dev agency for our SaaS dashboard", body: "Shiplane (logistics SaaS) is looking for an agency to build a React dashboard. Budget USD 8k, 6 weeks. Contact Priya, CTO.", meta: {}, publishedAt: Date.now(), status: "active" };
let t = Date.now();
const r = await researchRecord(env, defaultConfigs(p).intelligence, rec);
const x = buildExtraction(r.data, rec);
console.log(`research: ${r.model} ${Date.now() - t}ms demand=${x.demandType} company=${x.fields.company.state}:${x.fields.company.value} buyer=${x.fields.buyer.value}`);

// 2. Read a real company site.
t = Date.now();
const home = await readPage(`https://${domain}/`);
const contact = await readPage(`https://${domain}/contact`) ?? await readPage(`https://${domain}/about`);
const pages = [home, contact].filter(Boolean) as NonNullable<typeof home>[];
const text = pages.map((p) => p.text).join("\n");
const emails = emailsOnDomain(extractEmails(text + "\n" + pages.flatMap((p) => p.mailto).join("\n")), registrableDomain(domain)!);
console.log(`site: ${pages.length} pages, ${text.length} chars in ${Date.now() - t}ms`);
console.log(`  emails on domain: ${emails.slice(0, 5).join(", ") || "none"}`);
console.log(`  phones: ${extractPhones(text, pages.flatMap((p) => p.tel)).join(", ") || "none"}`);
const s = socialLinks(pages.flatMap((p) => p.hrefs));
console.log(`  linkedin: ${s.linkedinCompany ?? "none"} | other: ${s.others.map((o) => o.label).join(", ") || "none"}`);
console.log(`  MX for ${domain}: ${await hasMx(registrableDomain(domain)!)}`);

// 3. Website discovery by search (2 Firecrawl credits).
if (process.env.FK) {
  t = Date.now();
  const hits = await firecrawlSearch(env, `"${company}" official website`, 6);
  const own = hits.find((h) => looksLikeOwnSite(h.url, company));
  console.log(`search: ${hits.length} hits in ${Date.now() - t}ms → own site: ${own?.url ?? "none"}`);
}
