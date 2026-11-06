/** Company research agent.
 *
 *  For one lead: identify the business behind the post → find its own website →
 *  read its home/contact/about/team pages → extract contacts and people → verify.
 *
 *  Rules that keep it honest:
 *  - Nothing is invented: people must appear in the pages read; the website must
 *    come from the post or pass the own-site check against the company name.
 *  - Every contact carries the URL it was found on and a status:
 *      verified  = published, and (emails) the domain accepts mail (MX)
 *      published = found in a public source, can't be machine-checked
 *      guess     = pattern-generated for a named person, never published
 *  - Marketplace clients (Freelancer, Upwork) are anonymous by design and those
 *    platforms prohibit taking contact off-platform: unless the poster named
 *    their business in the post, the agent stops and says "contact via platform".
 *  - Paid calls (Firecrawl) are metered against the tenant's daily credit cap;
 *    free steps always run.
 */
import type { Env } from "../env";
import type { Extraction } from "../../shared/schemas";
import { callLlmJson, hasLlm } from "../lib/llm";
import { eventStmt } from "../lib/events";
import { now, parseJson } from "../lib/util";
import type { SourceMeta } from "../sources/types";
import {
  bestContact,
  emailsOnDomain,
  extractEmails,
  extractPhones,
  FREE_MAIL,
  guessEmails,
  inferPattern,
  isAggregator,
  looksLikeOwnSite,
  registrableDomain,
  socialLinks,
  type Contact,
  type Person,
} from "./contacts";
import {
  firecrawlScrape,
  firecrawlSearch,
  hasFirecrawl,
  hasMx,
  readPage,
  reserveCredits,
  SCRAPE_CREDITS,
  SEARCH_CREDITS,
  type Page,
} from "./providers";

const MARKETPLACES = new Set(["freelancer", "upwork"]);

interface Step {
  at: number;
  step: string;
  detail: string;
}

export interface CompanyInfo {
  name: string | null;
  website: string | null;
  domain: string | null;
  summary: string | null;
  location: string | null;
  address: string | null;
  mailServer: boolean | null;
}

interface LeadInput {
  id: string;
  tenant_id: string;
  title: string;
  source: string;
  url: string;
  body: string;
  meta: string;
  extraction: string | null;
}

interface Identify {
  companyName: string | null;
  website: string | null;
  personName: string | null;
  personRole: string | null;
  location: string | null;
  searchQuery: string | null;
}

const S = { type: "STRING", nullable: true };
const IDENTIFY_SCHEMA = {
  type: "OBJECT",
  properties: { companyName: S, website: S, personName: S, personRole: S, location: S, searchQuery: S },
  required: ["companyName", "website", "personName", "personRole", "location", "searchQuery"],
};

const PEOPLE_SCHEMA = {
  type: "OBJECT",
  properties: {
    companyName: S,
    summary: S,
    location: S,
    address: S,
    people: {
      type: "ARRAY",
      items: { type: "OBJECT", properties: { name: { type: "STRING" }, role: S, sourceUrl: S }, required: ["name", "role", "sourceUrl"] },
    },
  },
  required: ["companyName", "summary", "location", "address", "people"],
};

const URL_RE = /\bhttps?:\/\/[^\s<>"')\]]+|\b(?:www\.)[a-z0-9-]+\.[a-z.]{2,}[^\s<>"')\]]*/gi;

/** Run the agent for one lead and persist the result. Never throws for "not found";
 *  throws only for transient errors the job runner should retry. */
export async function researchCompany(env: Env, tenantId: string, leadId: string, trigger: "auto" | "manual", userId: string | null): Promise<void> {
  const db = env.DB;
  const steps: Step[] = [];
  const log = (step: string, detail: string) => steps.push({ at: now(), step, detail: detail.slice(0, 300) });
  let credits = 0;

  const lead = await db
    .prepare(
      `SELECT l.id, l.tenant_id, l.title, s.source, s.url, s.body, s.meta, r.extraction
       FROM leads l JOIN source_records s ON s.id = l.source_record_id
       JOIN research_records r ON r.id = l.research_id AND r.tenant_id = l.tenant_id
       WHERE l.id = ? AND l.tenant_id = ?`,
    )
    .bind(leadId, tenantId)
    .first<LeadInput>();
  if (!lead) return;

  await save(env, tenantId, leadId, { status: "running", trigger, userId, steps });

  const meta = parseJson<SourceMeta>(lead.meta, {});
  const x = parseJson<Extraction | null>(lead.extraction, null);
  const postText = `${lead.title}\n${lead.body}`;

  /* 1. What does the post itself reveal? */
  const postEmails = extractEmails(postText).concat(meta.contacts?.emails ?? []);
  const postLinks = [...(postText.match(URL_RE) ?? []), ...(meta.contacts?.links ?? [])]
    .map((u) => (u.startsWith("http") ? u : `https://${u}`).replace(/[.,;:]+$/, ""))
    .filter((u) => !isAggregator(u));
  const candidateDomains = new Set<string>();
  for (const e of postEmails) {
    const d = e.split("@")[1];
    const rd = d && !FREE_MAIL.has(d) ? registrableDomain(d) : null;
    if (rd) candidateDomains.add(rd);
  }
  for (const u of postLinks) {
    const d = registrableDomain(u);
    if (d && !/calendly|cal\.com|wa\.me|t\.me|docs\.google|forms\.gle|typeform|notion\.site|bit\.ly/.test(d)) candidateDomains.add(d);
  }

  // Hacker News posters often put their company and email in their public profile.
  if (lead.source === "hackernews" && meta.author) {
    try {
      const res = await fetch(`https://hacker-news.firebaseio.com/v0/user/${encodeURIComponent(meta.author)}.json`);
      const u = (await res.json()) as { about?: string } | null;
      if (u?.about) {
        const about = u.about.replace(/<[^>]+>/g, " ").replace(/&#x2F;/g, "/").replace(/&#x27;/g, "'");
        for (const e of extractEmails(about)) postEmails.push(e);
        for (const link of about.match(URL_RE) ?? []) {
          const d = registrableDomain(link);
          if (d && !isAggregator(link)) candidateDomains.add(d);
        }
        log("profile", `Read HN profile of ${meta.author}`);
      }
    } catch {
      /* optional */
    }
  }

  /* 2. Identify the business with Gemini (grounded in the post). */
  let id: Identify = {
    companyName: x?.fields.company.state !== "unknown" ? x?.fields.company.value ?? null : null,
    website: null,
    personName: x?.fields.buyer.state !== "unknown" ? x?.fields.buyer.value ?? null : null,
    personRole: null,
    location: x?.fields.location.value ?? null,
    searchQuery: null,
  };
  if (hasLlm(env)) {
    try {
      const { data } = await callLlmJson<Identify>(env, {
        system:
          "Identify the organisation behind a project post so an agency can contact it. Use ONLY the text given. " +
          "Never invent a company, website or person. website must be a domain or URL that literally appears in the text, else null. " +
          "searchQuery: the best web search to find the organisation's official website (company name + distinguishing detail), or null if no organisation is identifiable.",
        prompt: [
          `SOURCE: ${lead.source} ${lead.url}`,
          meta.author ? `AUTHOR: ${meta.author}` : "",
          meta.client ? `CLIENT INFO: ${JSON.stringify(meta.client)}` : "",
          postEmails.length ? `EMAILS IN POST/PROFILE: ${postEmails.join(", ")}` : "",
          candidateDomains.size ? `DOMAINS IN POST/PROFILE: ${[...candidateDomains].join(", ")}` : "",
          `POST:\n"""\n${postText.slice(0, 6000)}\n"""`,
        ]
          .filter(Boolean)
          .join("\n\n"),
        schema: IDENTIFY_SCHEMA,
        temperature: 0,
        maxOutputTokens: 1024,
      });
      const named = data.companyName && postText.toLowerCase().includes(data.companyName.toLowerCase().slice(0, 40)) ? data.companyName : null;
      id = {
        companyName: named ?? id.companyName,
        website: data.website,
        personName: data.personName && postText.toLowerCase().includes(data.personName.toLowerCase()) ? data.personName : id.personName,
        personRole: data.personRole,
        location: data.location ?? id.location,
        searchQuery: data.searchQuery,
      };
      if (data.website) {
        const d = registrableDomain(data.website);
        if (d && (postText.toLowerCase().includes(d) || candidateDomains.has(d))) candidateDomains.add(d);
      }
    } catch (e) {
      log("identify", `AI identification failed: ${e instanceof Error ? e.message : "error"}`);
    }
  }
  log("identify", id.companyName ? `Business: ${id.companyName}` : "No business named in the post");

  /* Marketplace guard. */
  if (MARKETPLACES.has(lead.source) && !candidateDomains.size && !id.companyName) {
    await save(env, tenantId, leadId, {
      status: "skipped",
      trigger,
      userId,
      steps,
      note: `${lead.source === "upwork" ? "Upwork" : "Freelancer"} keeps client identities private and doesn't allow taking contact off-platform. Reply on the platform: ${lead.url}`,
      contacts: [{ type: "website", value: lead.url, label: "Reply on the platform", source_url: lead.url, status: "published" }],
    });
    return;
  }

  /* 3. Find the company's own website. */
  let domain = [...candidateDomains][0] ?? null;
  if (domain) log("website", `From the post: ${domain}`);
  if (!domain && id.companyName && hasFirecrawl(env)) {
    // Plain name first (it finds the official site most often); the AI's more
    // specific query only if that fails.
    const queries = [id.companyName, id.searchQuery].filter((q, i, a): q is string => !!q && a.indexOf(q) === i).slice(0, 2);
    for (const q of queries) {
      if (domain) break;
      if (!(await reserveCredits(env, tenantId, SEARCH_CREDITS))) {
        log("search", "Daily research credit limit reached — skipped web search");
        break;
      }
      credits += SEARCH_CREDITS;
      try {
        const hits = await firecrawlSearch(env, q.trim(), 6);
        // Several businesses can share a name: keep one candidate per domain and,
        // if there's more than one, let the model match them against the post.
        const own = hits.filter((h) => looksLikeOwnSite(h.url, id.companyName!)).filter((h, i, a) => a.findIndex((k) => registrableDomain(k.url) === registrableDomain(h.url)) === i);
        let pick = own[0] ?? null;
        if (own.length > 1 && hasLlm(env)) {
          try {
            const { data } = await callLlmJson<{ index: number | null; reason: string }>(env, {
              system:
                "Several websites share a company's name. Pick the one that is the organisation behind the post, judging only by the titles/descriptions given. " +
                "Return its index, or null if none clearly fits.",
              prompt: `POST:\n${postText.slice(0, 1500)}\n\nCANDIDATES:\n${own.map((h, i) => `${i}. ${h.url} — ${h.title} — ${h.description}`.slice(0, 300)).join("\n")}`,
              schema: { type: "OBJECT", properties: { index: { type: "INTEGER", nullable: true }, reason: { type: "STRING" } }, required: ["index", "reason"] },
              temperature: 0,
              maxOutputTokens: 300,
            });
            pick = data.index != null && own[data.index] ? own[data.index]! : null;
            log("match", pick ? `Chose ${registrableDomain(pick.url)} of ${own.length} same-name sites: ${data.reason}` : `None of ${own.length} same-name sites clearly matched`);
          } catch {
            /* keep the first match */
          }
        }
        domain = pick ? registrableDomain(pick.url) : null;
        log("search", pick ? `Found ${domain} for "${q}"` : `No official site among ${hits.length} results for "${q}"`);
      } catch (e) {
        log("search", `Search failed: ${e instanceof Error ? e.message : "error"}`);
        throw e; // transient: let the job retry
      }
    }
  }

  const contacts: Contact[] = [];
  const people: Person[] = [];
  const pushContact = (c: Contact) => {
    if (!contacts.some((k) => k.type === c.type && k.value.toLowerCase() === c.value.toLowerCase())) contacts.push(c);
  };

  // Contacts the poster published themselves.
  for (const e of new Set(postEmails)) pushContact({ type: "email", value: e, source_url: lead.url, status: "published", label: "In the post" });
  for (const p of meta.contacts?.phones ?? []) pushContact({ type: "phone", value: p, source_url: lead.url, status: "published", label: "In the post" });
  for (const l of meta.contacts?.links ?? []) {
    if (/linkedin\.com\/in\//.test(l)) pushContact({ type: "linkedin", value: l, source_url: lead.url, status: "published", label: "Poster" });
    else if (/calendly|cal\.com/.test(l)) pushContact({ type: "form", value: l, source_url: lead.url, status: "published", label: "Booking link" });
  }

  const company: CompanyInfo = { name: id.companyName, website: null, domain, summary: null, location: id.location, address: null, mailServer: null };

  /* 4. Read the website. */
  if (domain) {
    company.website = `https://${domain}`;
    const home = (await readPage(`https://${domain}/`)) ?? (await readPage(`https://www.${domain}/`));
    const pages: Page[] = [];
    if (home) pages.push(home);
    const sameSite = (u: string) => registrableDomain(u) === domain;
    const wanted = (home?.hrefs ?? [])
      .filter((h) => sameSite(h) && /(contact|about|team|company|people|leadership|founder|imprint|impressum|get-in-touch|reach)/i.test(new URL(h).pathname))
      .filter((h, i, a) => a.indexOf(h) === i)
      .slice(0, 4);
    if (!wanted.some((u) => /contact/i.test(u))) wanted.push(`https://${domain}/contact`);
    if (!wanted.some((u) => /about/i.test(u))) wanted.push(`https://${domain}/about`);
    const more = await Promise.all(wanted.slice(0, 5).map((u) => readPage(u)));
    for (const p of more) if (p && !pages.some((q) => q.url === p.url)) pages.push(p);
    log("read", `Read ${pages.length} page${pages.length === 1 ? "" : "s"} on ${domain}`);

    // JavaScript-built site: render once with Firecrawl.
    const textLen = pages.reduce((n, p) => n + p.text.length, 0);
    if (textLen < 800 && hasFirecrawl(env)) {
      const target = wanted.find((u) => /contact/i.test(u)) ?? `https://${domain}/`;
      if (await reserveCredits(env, tenantId, SCRAPE_CREDITS)) {
        credits += SCRAPE_CREDITS;
        try {
          const r = await firecrawlScrape(env, target);
          pages.push({ url: target, text: r.text, hrefs: r.links, tel: r.links.filter((l) => l.startsWith("tel:")), mailto: r.links.filter((l) => l.startsWith("mailto:")).map((l) => l.slice(7)) });
          log("render", `Rendered ${target} (JavaScript site)`);
        } catch (e) {
          log("render", `Render failed: ${e instanceof Error ? e.message : "error"}`);
        }
      }
    }

    // Extract per page so every contact keeps its source URL.
    const siteEmails: { email: string; url: string }[] = [];
    for (const p of pages) {
      for (const e of extractEmails(`${p.text}\n${p.mailto.join("\n")}`)) siteEmails.push({ email: e, url: p.url });
      for (const ph of extractPhones(p.text, p.tel)) pushContact({ type: "phone", value: ph, source_url: p.url, status: "published" });
    }
    const allHrefs = pages.flatMap((p) => p.hrefs);
    const socials = socialLinks(allHrefs);
    const contactPage = pages.find((p) => /contact/i.test(p.url) && p.text.length > 200);

    company.mailServer = await hasMx(domain);
    log("verify", company.mailServer === true ? `${domain} accepts email` : company.mailServer === false ? `${domain} has no mail server` : `Couldn't check mail for ${domain}`);

    const onDomain = emailsOnDomain([...new Set(siteEmails.map((s) => s.email))], domain);
    for (const e of onDomain) {
      if (company.mailServer === false) continue;
      pushContact({
        type: "email",
        value: e,
        source_url: siteEmails.find((s) => s.email === e)!.url,
        status: company.mailServer ? "verified" : "published",
      });
    }
    pushContact({ type: "website", value: company.website, source_url: company.website, status: "published" });
    if (contactPage) pushContact({ type: "form", value: contactPage.url, label: "Contact page", source_url: contactPage.url, status: "published" });
    if (socials.linkedinCompany) pushContact({ type: "linkedin", value: socials.linkedinCompany, label: "Company page", source_url: home?.url ?? null, status: "published" });
    for (const s of socials.others) pushContact({ type: "social", value: s.url, label: s.label, source_url: home?.url ?? null, status: "published" });

    // People + summary from the pages, grounded: names must appear in what we read.
    const corpus = pages.map((p) => `### ${p.url}\n${p.text.slice(0, 3500)}`).join("\n\n").slice(0, 15_000);
    if (hasLlm(env) && corpus.length > 200) {
      try {
        const { data } = await callLlmJson<{ companyName: string | null; summary: string | null; location: string | null; address: string | null; people: { name: string; role: string | null; sourceUrl: string | null }[] }>(env, {
          system:
            "Extract facts about a company from its own web pages. Use ONLY the text given. Never invent people, roles or addresses. " +
            "people: only named individuals with a leadership, founder, sales or engineering-lead role, max 5. sourceUrl = the ### URL the name appears under. " +
            "summary: one sentence on what the company does.",
          prompt: `COMPANY: ${id.companyName ?? domain}\n\n${corpus}`,
          schema: PEOPLE_SCHEMA,
          temperature: 0,
          maxOutputTokens: 1500,
        });
        const lower = corpus.toLowerCase();
        company.name = company.name ?? data.companyName;
        company.summary = data.summary;
        company.location = company.location ?? data.location;
        if (data.address && lower.includes(data.address.toLowerCase().slice(0, 18))) {
          company.address = data.address;
          pushContact({ type: "address", value: data.address, source_url: contactPage?.url ?? home?.url ?? null, status: "published" });
        }
        for (const p of data.people ?? []) {
          if (!p.name || !lower.includes(p.name.toLowerCase())) continue;
          const first = p.name.split(/\s+/)[0]!.toLowerCase();
          people.push({
            name: p.name,
            role: p.role,
            linkedin: socials.linkedinPeople.find((u) => u.toLowerCase().includes(first)) ?? null,
            source_url: p.sourceUrl ?? home?.url ?? null,
            emails: [],
          });
        }
        log("people", people.length ? `Named people: ${people.map((p) => p.name).join(", ")}` : "No named leadership on the site");
      } catch (e) {
        log("people", `AI extraction failed: ${e instanceof Error ? e.message : "error"}`);
      }
    }
  } else {
    log("website", "No company website found");
  }

  // The poster themself, when the post names them.
  if (id.personName && !people.some((p) => p.name.toLowerCase() === id.personName!.toLowerCase())) {
    const li = contacts.find((c) => c.type === "linkedin" && c.label === "Poster")?.value ?? null;
    people.unshift({ name: id.personName, role: id.personRole, linkedin: li, source_url: lead.url, emails: [] });
  }

  /* 5. Suggested emails for named people (clearly marked as guesses). */
  if (domain && company.mailServer !== false && people.length) {
    const pattern = inferPattern(emailsOnDomain(contacts.filter((c) => c.type === "email").map((c) => c.value), domain));
    for (const p of people.slice(0, 5)) {
      const published = contacts.find((c) => c.type === "email" && c.value.startsWith(p.name.split(/\s+/)[0]!.toLowerCase()));
      if (published) {
        p.emails.push(published);
        continue;
      }
      for (const g of guessEmails(p.name, domain, pattern)) {
        p.emails.push({ type: "email", value: g, label: pattern ? `Matches ${domain}'s ${pattern} format` : "Common format", source_url: null, status: "guess" });
      }
    }
  }

  const useful = contacts.filter((c) => c.type !== "website" || contacts.length === 1);
  const status = useful.length || people.length ? "done" : "skipped";
  await save(env, tenantId, leadId, {
    status,
    trigger,
    userId,
    steps,
    company,
    contacts,
    people,
    credits,
    note: status === "skipped" ? "Couldn't identify the business behind this post from public information." : null,
  });

  // Fill the lead's contact path if nobody has set one.
  const line = bestContact(contacts, people);
  if (line) {
    await db.batch([
      db.prepare("UPDATE leads SET contact_note = COALESCE(contact_note, ?), updated_at = ? WHERE id = ? AND tenant_id = ?").bind(line, now(), leadId, tenantId),
      eventStmt(db, tenantId, userId, "lead", leadId, "researched", { contacts: contacts.length, people: people.length, credits }),
    ]);
  }
}

async function save(
  env: Env,
  tenantId: string,
  leadId: string,
  r: {
    status: string;
    trigger: string;
    userId: string | null;
    steps: Step[];
    company?: CompanyInfo;
    contacts?: Contact[];
    people?: Person[];
    credits?: number;
    note?: string | null;
  },
) {
  const t = now();
  await env.DB.prepare(
    `INSERT INTO lead_research (lead_id, tenant_id, status, trigger, company, contacts, people, steps, note, credits_used, created_by, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12)
     ON CONFLICT (lead_id) DO UPDATE SET status = ?3, trigger = ?4, company = COALESCE(?5, company), contacts = ?6, people = ?7,
       steps = ?8, note = ?9, credits_used = lead_research.credits_used + ?10, updated_at = ?12
     WHERE lead_research.tenant_id = ?2`,
  )
    .bind(
      leadId,
      tenantId,
      r.status,
      r.trigger,
      r.company ? JSON.stringify(r.company) : null,
      JSON.stringify(r.contacts ?? []),
      JSON.stringify(r.people ?? []),
      JSON.stringify(r.steps),
      r.note ?? null,
      r.credits ?? 0,
      r.userId,
      t,
    )
    .run();
}

/** Queue research for a lead (idempotent per lead). */
export async function queueCompanyResearch(env: Env, tenantId: string, leadId: string, trigger: "auto" | "manual", userId: string | null) {
  const t = now();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO lead_research (lead_id, tenant_id, status, trigger, created_by, created_at, updated_at) VALUES (?, ?, 'queued', ?, ?, ?, ?)
       ON CONFLICT (lead_id) DO UPDATE SET status = 'queued', trigger = excluded.trigger, updated_at = excluded.updated_at
       WHERE lead_research.tenant_id = excluded.tenant_id`,
    ).bind(leadId, tenantId, trigger, userId, t, t),
    env.DB.prepare(
      `INSERT INTO jobs (id, tenant_id, run_id, type, payload, status, attempts, max_attempts, run_after, dedupe_key, created_at, updated_at)
       VALUES (?, ?, NULL, 'enrich', ?, 'pending', 0, 3, ?, ?, ?, ?)
       ON CONFLICT (dedupe_key) DO UPDATE SET status = 'pending', attempts = 0, run_after = excluded.run_after, updated_at = excluded.updated_at
       WHERE jobs.status IN ('done', 'failed')`,
    ).bind(`job_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`, tenantId, JSON.stringify({ leadId, trigger, userId }), t, `enrich:${tenantId}:${leadId}`, t, t),
  ]);
}
