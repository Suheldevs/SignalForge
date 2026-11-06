/**
 * Runs INSIDE the page (chrome.scripting.executeScript({ func: extractPage })).
 * It must be fully self-contained: no imports, no outer variables.
 *
 * Reads only what is already rendered in the user's tab. No network requests,
 * no clicking, no scrolling.
 *
 * Returns { site, kind: "single" | "list" | "generic", pageTitle, selection, items: Item[] }
 * Item matches the server's capture schema.
 */
export function extractPage() {
  const MAX_BODY = 15000;
  const host = location.hostname.replace(/^www\./, "");
  const now = Date.now();

  /* ── helpers ─────────────────────────────────────────────────────────── */
  const $ = (root, sel) => {
    for (const s of sel.split("||")) {
      const el = root.querySelector(s.trim());
      if (el) return el;
    }
    return null;
  };
  const $$ = (root, sel) => {
    for (const s of sel.split("||")) {
      const els = [...root.querySelectorAll(s.trim())];
      if (els.length) return els;
    }
    return [];
  };
  const text = (el) => (el ? (el.innerText || el.textContent || "").replace(/ /g, " ").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim() : "");
  const clip = (s, n = MAX_BODY) => (s.length > n ? s.slice(0, n) : s);
  const firstLine = (s, n = 120) => {
    const line = (s.split("\n").find((l) => l.trim().length > 3) || s).trim();
    return line.length > n ? line.slice(0, n - 1) + "…" : line;
  };
  const abs = (href) => {
    try {
      return new URL(href, location.href).toString();
    } catch {
      return null;
    }
  };

  const CURRENCY = { $: "USD", "US$": "USD", "€": "EUR", "£": "GBP", "₹": "INR", "A$": "AUD", "C$": "CAD", "¥": "JPY" };
  /** "$15.00 - $35.00 Hourly", "Fixed-price $500", "₹12,500 – 37,500 INR", "$2k-$5k" → Money */
  function parseMoney(s) {
    if (!s) return null;
    const str = s.replace(/,/g, "");
    const nums = [...str.matchAll(/(\d+(?:\.\d+)?)\s*([kK])?/g)]
      .map((m) => Number(m[1]) * (m[2] ? 1000 : 1))
      .filter((n) => n > 0 && n < 50_000_000);
    if (!nums.length || !/[$€£₹¥]|USD|EUR|GBP|INR|AUD|CAD|budget|price|rate/i.test(str)) return null;
    const code = (str.match(/\b(USD|EUR|GBP|INR|AUD|CAD|NZD|SGD|AED)\b/) || [])[1];
    const sym = (str.match(/US\$|A\$|C\$|[$€£₹¥]/) || [])[0];
    const currency = code || CURRENCY[sym] || "USD";
    const hourly = /hour|hr\b|\/h\b|hourly/i.test(str);
    const [a, b] = nums;
    return { min: b != null ? Math.min(a, b) : a, max: b != null ? Math.max(a, b) : a, currency, type: hourly ? "hourly" : "fixed" };
  }

  /** "Posted 3 hours ago", "2d", "1w •", "yesterday" → epoch ms (or null). */
  function parseAgo(s) {
    if (!s) return null;
    const t = s.toLowerCase();
    if (/just now|moments? ago|now\b/.test(t)) return now;
    if (/yesterday/.test(t)) return now - 86400000;
    const m = t.match(/(\d+)\s*(seconds?|secs?|s|months?|mos?|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|wks?|w)\b/);
    if (!m) return null;
    const n = Number(m[1]);
    const unit = m[2];
    const ms = unit.startsWith("s") ? 1e3 : unit.startsWith("mo") ? 2592e6 : unit.startsWith("m") ? 6e4 : unit.startsWith("h") ? 36e5 : unit.startsWith("d") ? 864e5 : 6048e5;
    return now - n * ms;
  }

  const SKIP_LINK = /(linkedin\.com\/(feed|search|company|jobs|posts|in\/[^/]+\/recent)|upwork\.com|freelancer\.(com|in)|reddit\.com|x\.com|twitter\.com|t\.co|lnkd\.in\/?$|google\.com|facebook\.com\/sharer)/i;
  const KEEP_LINK = /(calendly\.com|cal\.com|wa\.me|api\.whatsapp\.com|t\.me|linkedin\.com\/in\/|mailto:|docs\.google\.com\/forms|typeform\.com|forms\.gle)/i;
  /** Emails, phones and contact links the poster wrote in THIS post. */
  function contacts(el, body) {
    const emails = [...new Set((body.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,24}/gi) || []).filter((e) => !/\.(png|jpe?g|gif|webp|svg)$/i.test(e)))].slice(0, 5);
    const phones = [
      ...new Set(
        (body.match(/(?:\+|00)?\d[\d\s().-]{8,18}\d/g) || [])
          .map((p) => p.trim())
          .filter((p) => {
            const d = p.replace(/\D/g, "");
            // 10–15 digits, and not a date like 2026-11-06 12:30.
            return d.length >= 10 && d.length <= 15 && !/^(19|20)\d{2}[-/.]\d{1,2}[-/.]\d{1,2}/.test(p);
          }),
      ),
    ].slice(0, 3);
    const links = [];
    if (el) {
      for (const a of el.querySelectorAll("a[href]")) {
        const href = a.getAttribute("href") || "";
        const url = href.startsWith("mailto:") ? href : abs(href);
        if (!url) continue;
        if (url.startsWith("mailto:")) {
          const e = url.slice(7).split("?")[0];
          if (e && !emails.includes(e)) emails.push(e);
          continue;
        }
        if (KEEP_LINK.test(url) || (!SKIP_LINK.test(url) && /^https?:/.test(url) && !url.includes(location.hostname))) {
          if (!links.includes(url)) links.push(url);
        }
        if (links.length >= 5) break;
      }
    }
    return { emails, phones, links };
  }

  const item = (o) => ({
    site: o.site,
    externalId: o.externalId || undefined,
    url: o.url || location.href,
    title: (o.title || firstLine(o.body) || document.title).slice(0, 300),
    body: clip(o.body || ""),
    author: o.author || undefined,
    publishedAt: o.publishedAt || null,
    budget: o.budget || null,
    skills: o.skills && o.skills.length ? [...new Set(o.skills)].slice(0, 25) : undefined,
    client: o.client && Object.keys(o.client).length ? o.client : undefined,
    contacts: contacts(o.el, o.body || ""),
  });

  const visible = (el) => {
    const r = el.getBoundingClientRect();
    return r.height > 0 && r.bottom > -200 && r.top < innerHeight * 4; // on screen or just loaded around it
  };

  /* ── Upwork ──────────────────────────────────────────────────────────── */
  function upwork() {
    const idFrom = (href) => (href.match(/~0?[0-9a-f]{10,}/i) || [])[0];
    const detail = $(document, '[data-test="job-details-viewer"]||section.air3-card-section h4||.job-details-content');
    const onDetail = /\/(jobs|details|apply)\/.*~/.test(location.pathname) || (!!detail && /~/.test(location.href));
    if (onDetail) {
      const root = $(document, '[data-test="job-details-viewer"]||.job-details-content||main') || document.body;
      const title = text($(root, "h1||h4||h2"));
      const desc = text($(root, '[data-test="Description"]||[data-test="description"]||.job-description||[data-test="job-description-text"]')) || text(root);
      const budgetText = text($(root, '[data-test="BudgetAmount"]||[data-test="budget"]||[data-cy="fixed-price"]')) + " " + text($(root, '[data-test="JobDetails"]||ul.features||[data-test="Features"]'));
      const skills = $$(root, '[data-test="Skill"]||.air3-token||[data-test="token"]||a[data-test="attr-item"]').map(text).filter((s) => s && s.length < 50);
      const client = {};
      const loc = text($(document, '[data-qa="client-location"] strong||[data-test="client-country"]'));
      const spend = text($(document, '[data-qa="client-spend"]||[data-test="client-spend"]'));
      const hire = text($(document, '[data-qa="client-job-posting-stats"]||[data-test="client-job-posting-stats"]'));
      const verified = $(document, '[data-test="payment-verified"]||.payment-verified');
      if (loc) client.country = firstLine(loc, 60);
      if (spend) client.spent = firstLine(spend, 60);
      if (hire) client.hires = firstLine(hire, 80);
      if (verified) client.payment = "verified";
      const posted = text($(root, '[data-test="PostedOn"]||[data-test="posted-on"]||.posted-on'));
      return {
        kind: "single",
        items: [
          item({
            site: "upwork",
            el: root,
            externalId: idFrom(location.href),
            url: location.href.split("?")[0],
            title,
            body: desc,
            budget: parseMoney(budgetText),
            skills,
            client,
            publishedAt: parseAgo(posted),
          }),
        ],
      };
    }
    const tiles = $$(document, 'article[data-test="JobTile"]||section[data-test="JobTile"]||[data-ev-sublocation="job_feed_tile"]||[data-test="job-tile-list"] > *||.job-tile').filter(visible);
    return {
      kind: "list",
      items: tiles
        .map((t) => {
          const a = $(t, 'a[href*="/jobs/"]||h2 a||h3 a||a');
          const href = a ? abs(a.getAttribute("href")) : null;
          const body = text($(t, '[data-test*="JobDescription"]||[data-test="job-description-text"]||.job-description||p')) || text(t);
          const budgetText = [text($(t, '[data-test="job-type-label"]')), text($(t, '[data-test="is-fixed-price"]||[data-test="budget"]')), text($(t, '[data-test="JobInfo"]'))].join(" ");
          return item({
            site: "upwork",
            el: t,
            externalId: href ? idFrom(href) : undefined,
            url: href || location.href,
            title: text(a) || firstLine(text(t)),
            body,
            budget: parseMoney(budgetText),
            skills: $$(t, '[data-test="token"]||.air3-token||[data-test="attr-item"]').map(text).filter((s) => s && s.length < 50),
            client: (() => {
              const c = {};
              const loc = text($(t, '[data-test="location"]||[data-test="client-country"]'));
              const spent = text($(t, '[data-test="total-spent"]||[data-test="client-spendings"]'));
              if (loc) c.country = firstLine(loc.replace(/^Location\s*/i, ""), 60);
              if (spent) c.spent = firstLine(spent, 60);
              if ($(t, '[data-test="payment-verified"]||[data-test="payment-verification-status"]')) c.payment = "verified";
              return c;
            })(),
            publishedAt: parseAgo(text($(t, '[data-test="job-pubilshed-date"]||[data-test="job-published-date"]||[data-test="posted-on"]||small'))),
          });
        })
        .filter((i) => i.body.length >= 15),
    };
  }

  /* ── LinkedIn ────────────────────────────────────────────────────────── */
  function linkedin() {
    const posts = $$(document, 'div.feed-shared-update-v2[data-urn]||div[data-urn^="urn:li:activity"]||article[data-urn]||div[data-id^="urn:li:activity"]').filter(visible);
    const single = /\/(posts|feed\/update)\//.test(location.pathname);
    const parsed = posts
      .map((p) => {
        const urn = p.getAttribute("data-urn") || p.getAttribute("data-id") || "";
        const more = p.querySelector(".update-components-text, .feed-shared-update-v2__description, .feed-shared-text, .feed-shared-inline-show-more-text");
        const body = text(more) || "";
        const author = text($(p, '.update-components-actor__title span[aria-hidden="true"]||.update-components-actor__name||.feed-shared-actor__name'));
        const headline = text($(p, ".update-components-actor__description||.feed-shared-actor__description"));
        const when = text($(p, ".update-components-actor__sub-description||.feed-shared-actor__sub-description"));
        return item({
          site: "linkedin",
          el: more || p,
          externalId: urn || undefined,
          url: urn ? `https://www.linkedin.com/feed/update/${urn}/` : location.href,
          title: firstLine(body),
          body: body + (headline ? `\n\nAuthor headline: ${firstLine(headline, 200)}` : ""),
          author: firstLine(author, 100),
          publishedAt: parseAgo(when.split("•")[0]),
        });
      })
      .filter((i) => i.body.length >= 15);
    return { kind: single ? "single" : "list", items: single ? parsed.slice(0, 1) : parsed };
  }

  /* ── Reddit ──────────────────────────────────────────────────────────── */
  function reddit() {
    const neu = $$(document, "shreddit-post").filter(visible);
    if (neu.length) {
      const single = /\/comments\//.test(location.pathname);
      const items = neu.map((p) => {
        const body = text(p.querySelector('[slot="text-body"]')) || "";
        const title = p.getAttribute("post-title") || text(p.querySelector('[slot="title"]'));
        const sub = p.getAttribute("subreddit-prefixed-name") || "";
        return item({
          site: "reddit",
          el: p.querySelector('[slot="text-body"]') || p,
          externalId: p.getAttribute("id") || undefined,
          url: abs(p.getAttribute("permalink") || "") || location.href,
          title,
          body: [title, body, sub ? `Subreddit: ${sub}` : ""].filter(Boolean).join("\n\n"),
          author: p.getAttribute("author") ? `u/${p.getAttribute("author")}` : undefined,
          publishedAt: Date.parse(p.getAttribute("created-timestamp") || "") || null,
        });
      });
      return { kind: single ? "single" : "list", items: single ? items.slice(0, 1) : items };
    }
    const old = $$(document, ".thing.link").filter(visible);
    return {
      kind: /\/comments\//.test(location.pathname) ? "single" : "list",
      items: old.map((p) => {
        const title = text(p.querySelector("a.title"));
        const body = text(p.querySelector(".usertext-body"));
        return item({
          site: "reddit",
          el: p,
          externalId: p.getAttribute("data-fullname") || undefined,
          url: abs(p.getAttribute("data-permalink") || "") || location.href,
          title,
          body: [title, body, `Subreddit: r/${p.getAttribute("data-subreddit") || ""}`].filter(Boolean).join("\n\n"),
          author: p.getAttribute("data-author") ? `u/${p.getAttribute("data-author")}` : undefined,
          publishedAt: Number(p.getAttribute("data-timestamp")) || null,
        });
      }),
    };
  }

  /* ── X / Twitter ─────────────────────────────────────────────────────── */
  function xcom() {
    const tweets = $$(document, 'article[data-testid="tweet"]').filter(visible);
    const single = /\/status\/\d+/.test(location.pathname);
    const items = tweets
      .map((t) => {
        const link = [...t.querySelectorAll('a[href*="/status/"]')].find((a) => a.querySelector("time"));
        const href = link ? abs(link.getAttribute("href")) : null;
        const body = text(t.querySelector('[data-testid="tweetText"]'));
        const user = text(t.querySelector('[data-testid="User-Name"]')).split("\n");
        return item({
          site: "x",
          el: t.querySelector('[data-testid="tweetText"]') || t,
          externalId: href ? (href.match(/status\/(\d+)/) || [])[1] : undefined,
          url: href || location.href,
          title: firstLine(body),
          body,
          author: user.slice(0, 2).join(" ").trim() || undefined,
          publishedAt: Date.parse(t.querySelector("time")?.getAttribute("datetime") || "") || null,
        });
      })
      .filter((i) => i.body.length >= 15);
    return { kind: single ? "single" : "list", items: single ? items.slice(0, 1) : items };
  }

  /* ── Freelancer ──────────────────────────────────────────────────────── */
  function freelancer() {
    const cards = $$(document, ".JobSearchCard-item||fl-project-contest-card||app-search-results-projects fl-card").filter(visible);
    if (cards.length && !/\/projects\/[^/]+\/[^/]+/.test(location.pathname)) {
      return {
        kind: "list",
        items: cards
          .map((c) => {
            const a = $(c, "a.JobSearchCard-primary-heading-link||a[href*='/projects/']");
            const href = a ? abs(a.getAttribute("href")) : null;
            return item({
              site: "freelancer",
              el: c,
              externalId: href ? href.split("/").filter(Boolean).pop() : undefined,
              url: href || location.href,
              title: text(a),
              body: text($(c, ".JobSearchCard-primary-description||p")) || text(c),
              budget: parseMoney(text($(c, ".JobSearchCard-primary-price||.JobSearchCard-secondary-price||[class*='Price']"))),
              skills: $$(c, ".JobSearchCard-primary-tagsLink||a[href*='/jobs/']").map(text).filter((s) => s && s.length < 50),
              publishedAt: parseAgo(text($(c, ".JobSearchCard-primary-heading-days"))),
            });
          })
          .filter((i) => i.body.length >= 15),
      };
    }
    const root = $(document, "app-project-view-details||.PageProjectViewLogout||main") || document.body;
    const title = text($(document, "h1"));
    const body = text($(root, "[class*='ProjectDescription']||fl-text.Project-description||.project-details")) || text(root);
    const budget = parseMoney((text(root).match(/(?:Budget|Price)[^\n]{0,80}/i) || [])[0] || (text(root).match(/[$₹€£][\d,.]+\s*[–-]\s*[$₹€£]?[\d,.]+\s*[A-Z]{3}/) || [])[0]);
    return {
      kind: "single",
      items: [item({ site: "freelancer", el: root, url: location.href.split("?")[0], title, body, budget })],
    };
  }

  /* ── Any other page ──────────────────────────────────────────────────── */
  function generic() {
    const candidates = $$(document, "article||main||[role='main']||#content||.content").concat(document.body);
    const root = candidates.reduce((best, el) => (text(el).length > text(best).length * 0.8 && text(el).length < 60000 ? el : best), document.body);
    const title = document.querySelector('meta[property="og:title"]')?.content || text(document.querySelector("h1")) || document.title;
    const desc = document.querySelector('meta[name="description"]')?.content || "";
    const body = text(root) || desc;
    return { kind: "generic", items: [item({ site: "web", el: root, title, body: clip(body) })] };
  }

  /* ── dispatch ────────────────────────────────────────────────────────── */
  let site = "web";
  let result;
  try {
    if (/upwork\.com$/.test(host)) (site = "upwork"), (result = upwork());
    else if (/linkedin\.com$/.test(host)) (site = "linkedin"), (result = linkedin());
    else if (/reddit\.com$/.test(host)) (site = "reddit"), (result = reddit());
    else if (/(^|\.)x\.com$|twitter\.com$/.test(host)) (site = "x"), (result = xcom());
    else if (/freelancer\.[a-z.]+$/.test(host)) (site = "freelancer"), (result = freelancer());
  } catch (e) {
    result = null;
  }
  if (!result || !result.items.length) result = generic();

  // A highlighted passage always wins as an option: the user pointed at it.
  const sel = String(getSelection() || "").trim();
  const selection =
    sel.length >= 15
      ? item({
          site,
          el: null, // contacts come from the highlighted text only
          url: location.href,
          title: firstLine(sel),
          body: clip(sel),
        })
      : null;

  return { site, kind: result.kind, pageTitle: document.title, selection, items: result.items.slice(0, 25) };
}
