// Runs the extension's page extractor against small synthetic pages.
import { afterEach, describe, expect, it } from "vitest";
import { parseHTML } from "linkedom";
// @ts-expect-error plain JS module from the extension
import { extractPage } from "../extension/extractor.js";

type G = Record<string, unknown>;
const g = globalThis as unknown as G;
const saved: G = {};

function page(url: string, html: string, selection = "") {
  const { window, document } = parseHTML(`<!doctype html><html><head><title>T</title></head><body>${html}</body></html>`);
  // linkedom has no layout: everything is "on screen".
  (window as unknown as G).HTMLElement && ((window as unknown as { HTMLElement: { prototype: G } }).HTMLElement.prototype.getBoundingClientRect = () => ({ top: 0, bottom: 10, height: 10 }));
  const u = new URL(url);
  for (const [k, v] of Object.entries({
    document,
    location: { href: url, hostname: u.hostname, pathname: u.pathname },
    innerHeight: 900,
    getSelection: () => ({ toString: () => selection, anchorNode: null }),
  })) {
    if (!(k in saved)) saved[k] = g[k];
    g[k] = v;
  }
}
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) g[k] = v;
});

describe("extension extractor", () => {
  it("parses an Upwork search list with budgets, skills and client", () => {
    page(
      "https://www.upwork.com/nx/search/jobs/?q=react",
      `<article data-test="JobTile">
         <h2><a href="/jobs/Build-React-dashboard_~0123456789abcdef/">Build a React admin dashboard</a></h2>
         <ul><li data-test="job-type-label">Fixed price</li><li data-test="is-fixed-price">Est. budget: $2,500.00</li></ul>
         <p data-test="UpCLineClamp JobDescription">We need a React + Node.js admin dashboard for our logistics SaaS. Email ops@acme.io</p>
         <span data-test="token">React</span><span data-test="token">Node.js</span>
         <span data-test="location">Location United States</span>
         <small data-test="job-pubilshed-date">Posted 3 hours ago</small>
       </article>
       <article data-test="JobTile">
         <h2><a href="/jobs/Mobile_~0fedcba9876543210/">Flutter developer for MVP</a></h2>
         <ul><li data-test="job-type-label">Hourly: $25.00 - $40.00</li></ul>
         <p data-test="UpCLineClamp JobDescription">Looking for a Flutter developer to build our delivery app MVP.</p>
       </article>`,
    );
    const r = extractPage();
    expect(r.site).toBe("upwork");
    expect(r.kind).toBe("list");
    expect(r.items).toHaveLength(2);
    const [a, b] = r.items;
    expect(a.externalId).toBe("~0123456789abcdef");
    expect(a.budget).toEqual({ min: 2500, max: 2500, currency: "USD", type: "fixed" });
    expect(a.skills).toEqual(["React", "Node.js"]);
    expect(a.client.country).toBe("United States");
    expect(a.contacts.emails).toEqual(["ops@acme.io"]);
    expect(a.publishedAt).toBeGreaterThan(Date.now() - 4 * 3600e3);
    expect(b.budget).toEqual({ min: 25, max: 40, currency: "USD", type: "hourly" });
  });

  it("parses LinkedIn feed posts with author and contact links", () => {
    page(
      "https://www.linkedin.com/feed/",
      `<div class="feed-shared-update-v2" data-urn="urn:li:activity:7300000000000000000">
         <span class="update-components-actor__title"><span aria-hidden="true">Priya Sharma</span></span>
         <span class="update-components-actor__description">Founder at Shipfast</span>
         <span class="update-components-actor__sub-description">2h • Edited</span>
         <div class="update-components-text">We're looking for an agency to build our marketplace MVP in Next.js. Budget around $15k. Book a call: <a href="https://calendly.com/shipfast/intro">calendly</a> or WhatsApp +91 98765 43210</div>
       </div>`,
    );
    const r = extractPage();
    expect(r.site).toBe("linkedin");
    const [p] = r.items;
    expect(p.url).toBe("https://www.linkedin.com/feed/update/urn:li:activity:7300000000000000000/");
    expect(p.author).toBe("Priya Sharma");
    expect(p.body).toContain("Author headline: Founder at Shipfast");
    expect(p.contacts.links).toContain("https://calendly.com/shipfast/intro");
    expect(p.contacts.phones).toEqual(["+91 98765 43210"]);
  });

  it("parses new Reddit and X", () => {
    page(
      "https://www.reddit.com/r/forhire/",
      `<shreddit-post id="t3_abc" post-title="[Hiring] Need a dev team for a SaaS rebuild" permalink="/r/forhire/comments/abc/x/" author="founder42" subreddit-prefixed-name="r/forhire" created-timestamp="2026-11-05T10:00:00Z"><div slot="text-body">Rebuilding our SaaS in React, budget $8k.</div></shreddit-post>`,
    );
    const rd = extractPage();
    expect(rd.items[0]).toMatchObject({ site: "reddit", externalId: "t3_abc", author: "u/founder42", url: "https://www.reddit.com/r/forhire/comments/abc/x/" });
    expect(rd.items[0].body).toContain("Subreddit: r/forhire");

    page(
      "https://x.com/home",
      `<article data-testid="tweet"><div data-testid="User-Name">Sam Lee\n@samlee</div><a href="/samlee/status/1888"><time datetime="2026-11-06T08:00:00Z">2h</time></a><div data-testid="tweetText">Anyone know a good agency to build a React Native app? DM me</div></article>`,
    );
    const x = extractPage();
    expect(x.items[0]).toMatchObject({ site: "x", externalId: "1888", url: "https://x.com/samlee/status/1888" });
  });

  it("falls back to generic text and offers the highlighted selection", () => {
    page("https://example.gov/rfp/42", `<main><h1>RFP: Citizen portal</h1><p>The city invites proposals to build a citizen services portal. Contact procurement@example.gov.</p></main>`, "invites proposals to build a citizen services portal");
    const r = extractPage();
    expect(r.kind).toBe("generic");
    expect(r.items[0].site).toBe("web");
    expect(r.items[0].contacts.emails).toEqual(["procurement@example.gov"]);
    expect(r.selection.body).toBe("invites proposals to build a citizen services portal");
  });
});
