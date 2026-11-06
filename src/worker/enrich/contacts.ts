/** Pure helpers for the company research agent. No I/O — unit tested. */

export type ContactType = "email" | "phone" | "linkedin" | "website" | "social" | "address" | "form";
/** verified = published on their own site AND (for email) the domain accepts mail.
 *  published = found in a public source, not machine-checkable (phones, links).
 *  guess = pattern-generated, never seen published. */
export type ContactStatus = "verified" | "published" | "guess";

export interface Contact {
  type: ContactType;
  value: string;
  label?: string;
  source_url: string | null;
  status: ContactStatus;
}

export interface Person {
  name: string;
  role: string | null;
  linkedin: string | null;
  source_url: string | null;
  emails: Contact[];
}

/** Sites that talk about a company without being it. */
const NOT_COMPANY = [
  "linkedin.", "facebook.", "instagram.", "twitter.", "x.com", "youtube.", "wikipedia.", "google.", "bing.",
  "github.", "medium.", "quora.", "reddit.", "news.ycombinator.", "ycombinator.com", "crunchbase.", "glassdoor.",
  "indeed.", "upwork.", "freelancer.", "fiverr.", "clutch.co", "goodfirms.", "g2.com", "capterra.", "trustpilot.",
  "sourceforge.", "slashdot.", "producthunt.", "zoominfo.", "rocketreach.", "apollo.io", "signalhire.", "lusha.",
  "contactout.", "owler.", "tracxn.", "dnb.com", "bloomberg.", "pitchbook.", "wellfound.", "angel.co", "ebool.",
  "alternativeto.", "similarweb.", "yelp.", "yellowpages.", "justdial.", "indiamart.", "apps.apple.", "play.google.",
];

export const FREE_MAIL = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.in", "outlook.com", "hotmail.com", "live.com", "msn.com",
  "icloud.com", "me.com", "proton.me", "protonmail.com", "aol.com", "gmx.com", "zoho.com", "yandex.com", "mail.com",
  "rediffmail.com",
]);

const ROLE_LOCALS = /^(info|hello|hi|contact|contactus|sales|support|help|admin|office|team|hr|careers|jobs|enquir(y|ies)|inquir(y|ies)|mail|business|partners?|biz|general|marketing|press|media|service|services|ops|operations)$/i;
const NOISE_LOCALS = /(no-?reply|donotreply|noreply|example|test|privacy|legal|abuse|security|postmaster|webmaster|unsubscribe|bounce|sentry|wixpress|gdpr|dpo)/i;
const TWO_LEVEL_TLDS = new Set(["co.uk", "org.uk", "ac.uk", "com.au", "net.au", "co.in", "net.in", "org.in", "co.nz", "com.br", "com.sg", "co.za", "com.mx", "co.jp", "com.tr"]);

export function registrableDomain(hostOrUrl: string): string | null {
  let host = hostOrUrl.trim().toLowerCase();
  try {
    if (host.includes("/") || host.includes(":")) host = new URL(host.startsWith("http") ? host : `https://${host}`).hostname;
  } catch {
    return null;
  }
  host = host.replace(/^www\d?\./, "").replace(/\.$/, "");
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) return null;
  const parts = host.split(".");
  const last2 = parts.slice(-2).join(".");
  if (TWO_LEVEL_TLDS.has(last2) && parts.length >= 3) return parts.slice(-3).join(".");
  return last2;
}

export function isAggregator(url: string): boolean {
  const u = url.toLowerCase();
  return NOT_COMPANY.some((s) => u.includes(s));
}

const tokens = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !["inc", "llc", "ltd", "limited", "the", "and", "pvt", "private", "corp", "company", "technologies", "tech", "solutions", "labs", "group", "software"].includes(t));

/** A search result is the company's own site only if its domain shares a
 *  meaningful word with the company name (same rule Pilot uses). */
export function looksLikeOwnSite(url: string, companyName: string): boolean {
  if (isAggregator(url)) return false;
  const domain = registrableDomain(url);
  if (!domain) return false;
  const label = domain.split(".")[0]!.replace(/-/g, "");
  const words = tokens(companyName);
  if (!words.length) return false;
  const joined = words.join("");
  return words.some((w) => label.includes(w)) || label.includes(joined) || joined.includes(label);
}

// Plain addresses plus the common "name [at] domain [dot] com" obfuscation.
// A bare " at " is deliberately not accepted: "meet at acme.io" is not an address.
const EMAIL_RE = /[a-z0-9._%+-]+(?:@|\s*\[at\]\s*|\s*\(at\)\s*)[a-z0-9-]+(?:(?:\.|\s*\[dot\]\s*|\s*\(dot\)\s*)[a-z0-9-]+)+/gi;

export function extractEmails(text: string): string[] {
  const out = new Set<string>();
  for (const raw of text.match(EMAIL_RE) ?? []) {
    const e = raw
      .toLowerCase()
      .replace(/\s*(\[at\]|\(at\))\s*/g, "@")
      .replace(/\s*(\[dot\]|\(dot\))\s*/g, ".")
      .replace(/\s+/g, "")
      .replace(/^mailto:/, "");
    if (!/^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,24}$/.test(e)) continue;
    if (/\.(png|jpe?g|gif|webp|svg|css|js)$/.test(e)) continue;
    if (NOISE_LOCALS.test(e.split("@")[0]!)) continue;
    out.add(e);
  }
  return [...out];
}

export function emailsOnDomain(emails: string[], domain: string): string[] {
  return emails.filter((e) => {
    const d = e.split("@")[1] ?? "";
    return d === domain || d.endsWith(`.${domain}`);
  });
}

/** Phones from tel: links (most reliable) and from lines that say they are phones. */
export function extractPhones(text: string, telLinks: string[] = []): string[] {
  const out = new Map<string, string>();
  const add = (p: string) => {
    const clean = p.replace(/[^\d+()\s.-]/g, "").replace(/\s+/g, " ").trim();
    const digits = clean.replace(/\D/g, "");
    if (digits.length < 7 || digits.length > 15) return;
    if (/^(19|20)\d{2}/.test(digits) && digits.length <= 8) return; // years
    if (!out.has(digits)) out.set(digits, clean);
  };
  for (const t of telLinks) add(decodeURIComponent(t.replace(/^tel:/i, "")));
  for (const line of text.split("\n")) {
    if (!/(phone|tel|call|mobile|whatsapp|contact|☎|📞)/i.test(line)) continue;
    for (const m of line.match(/(?:\+|00)?\d[\d\s().-]{6,18}\d/g) ?? []) add(m);
  }
  return [...out.values()].slice(0, 4);
}

export interface Socials {
  linkedinCompany: string | null;
  linkedinPeople: string[];
  others: { label: string; url: string }[];
}

export function socialLinks(hrefs: string[]): Socials {
  const res: Socials = { linkedinCompany: null, linkedinPeople: [], others: [] };
  const seen = new Set<string>();
  for (const raw of hrefs) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      continue;
    }
    const h = url.hostname.replace(/^www\./, "");
    const clean = `${url.protocol}//${url.hostname}${url.pathname}`.replace(/\/+$/, "");
    if (seen.has(clean)) continue;
    seen.add(clean);
    if (h.endsWith("linkedin.com")) {
      if (/^\/company\/[^/]+/.test(url.pathname) && !res.linkedinCompany) res.linkedinCompany = clean;
      else if (/^\/in\/[^/]+/.test(url.pathname) && res.linkedinPeople.length < 5) res.linkedinPeople.push(clean);
      continue;
    }
    const label =
      h === "x.com" || h.endsWith("twitter.com")
        ? "X"
        : h.endsWith("facebook.com")
          ? "Facebook"
          : h.endsWith("instagram.com")
            ? "Instagram"
            : h.endsWith("github.com")
              ? "GitHub"
              : h === "wa.me" || h.endsWith("whatsapp.com")
                ? "WhatsApp"
                : h.endsWith("calendly.com") || h === "cal.com"
                  ? "Booking link"
                  : h.endsWith("t.me")
                    ? "Telegram"
                    : null;
    if (label && url.pathname.length > 1 && !/\/(share|sharer|intent|home)\b/.test(url.pathname) && res.others.length < 6) res.others.push({ label, url: clean });
  }
  return res;
}

export const isRoleEmail = (email: string) => ROLE_LOCALS.test(email.split("@")[0] ?? "");

/** Infer how a company formats personal addresses from ones it has published. */
export function inferPattern(publishedOnDomain: string[]): "first.last" | "first" | "flast" | null {
  const personal = publishedOnDomain.map((e) => e.split("@")[0]!).filter((l) => !ROLE_LOCALS.test(l) && /^[a-z]/.test(l));
  if (personal.some((l) => /^[a-z]+\.[a-z]+$/.test(l))) return "first.last";
  if (personal.some((l) => /^[a-z]{3,12}$/.test(l))) return "first";
  return null;
}

/** Pattern guesses for a named person — always status "guess". */
export function guessEmails(fullName: string, domain: string, pattern: ReturnType<typeof inferPattern>): string[] {
  const parts = fullName
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z\s-]/g, "")
    .split(/[\s-]+/)
    .filter(Boolean);
  if (!parts.length || !domain) return [];
  const first = parts[0]!;
  const last = parts.length > 1 ? parts[parts.length - 1]! : "";
  const all = {
    "first.last": last ? `${first}.${last}@${domain}` : null,
    first: `${first}@${domain}`,
    flast: last ? `${first[0]}${last}@${domain}` : null,
  };
  if (pattern) return [all[pattern]].filter((x): x is string => !!x);
  return [all.first, all["first.last"]].filter((x): x is string => !!x);
}

/** Best single line for the lead's contact path: verified email > phone > LinkedIn > website. */
export function bestContact(contacts: Contact[], people: Person[]): string | null {
  const rank = (c: Contact) =>
    (c.type === "email" ? (c.status === "verified" ? 0 : 3) : c.type === "phone" ? 1 : c.type === "linkedin" ? 2 : c.type === "form" ? 4 : 5) * 10 +
    (c.type === "email" && isRoleEmail(c.value) ? 1 : 0);
  const pick = contacts.filter((c) => c.status !== "guess").sort((a, b) => rank(a) - rank(b))[0];
  const person = people.find((p) => p.linkedin);
  const parts = [pick?.value, person ? `${person.name}${person.role ? ` (${person.role})` : ""}` : null].filter(Boolean);
  return parts.length ? parts.join(" · ").slice(0, 500) : null;
}
