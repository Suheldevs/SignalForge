import { describe, expect, it } from "vitest";
import { BusinessProfile, CrawlerConfig, FilterConfig, IntelligenceConfig } from "../src/shared/schemas";
import { defaultConfigs } from "../src/worker/config/defaults";
import { buildExtraction, quoteInSource } from "../src/worker/pipeline/evidence";
import { mentions, prefilter } from "../src/worker/pipeline/prefilter";
import { scoreExtraction } from "../src/worker/pipeline/score";
import { normalizeFreelancer } from "../src/worker/sources/freelancer";
import { normalizeHn } from "../src/worker/sources/hackernews";
import { htmlToText } from "../src/worker/lib/util";
import type { NormalizedRecord } from "../src/worker/sources/types";

const NOW = Date.UTC(2026, 10, 6, 12);
const DAY = 86_400_000;

const profile = BusinessProfile.parse({
  agencyName: "Acme Web",
  services: ["web app development", "marketplace development"],
  technologies: ["React", "Node.js", "Next.js"],
  regions: ["US", "UK"],
  minBudgetUsd: 3000,
  exclusions: ["wordpress"],
});
const cfg = defaultConfigs(profile);

const record = (over: Partial<NormalizedRecord> = {}): NormalizedRecord => ({
  sourceRecordId: "1",
  url: "https://example.com/1",
  title: "Build a B2B marketplace",
  body: "We are looking for a team to build a marketplace with buyer and seller dashboards, offers and payments. Budget USD 5k-8k, timeline 2 months. Stack: React + Node.js.",
  meta: {},
  publishedAt: NOW - DAY,
  status: "active",
  ...over,
});

describe("generated configs", () => {
  it("are valid against the schemas", () => {
    expect(CrawlerConfig.safeParse(cfg.crawler).success).toBe(true);
    expect(IntelligenceConfig.safeParse(cfg.intelligence).success).toBe(true);
    expect(FilterConfig.safeParse(cfg.filters).success).toBe(true);
  });
  it("carry exclusions into negative keywords and the min budget into filters", () => {
    expect(cfg.crawler.negativeKeywords).toContain("wordpress");
    expect(cfg.filters.minBudgetUsd).toBe(3000);
  });
  it("rejects weights that do not add up to 100", () => {
    const bad = { ...cfg.filters, weights: { ...cfg.filters.weights, demand: 50 } };
    expect(FilterConfig.safeParse(bad).success).toBe(false);
  });
});

describe("prefilter", () => {
  it("matches whole words including punctuation terms", () => {
    expect(mentions("we use next.js daily", "Next.js")).toBe(true);
    expect(mentions("reaction time", "react")).toBe(false);
  });
  it("passes a relevant record", () => {
    expect(prefilter(record(), cfg.crawler, cfg.filters, NOW).pass).toBe(true);
  });
  it("drops job ads, exclusions, stale and cheap records before AI", () => {
    expect(prefilter(record({ meta: { thread: "Ask HN: Who is hiring? (November 2026)" } }), cfg.crawler, cfg.filters, NOW).pass).toBe(false);
    expect(prefilter(record({ body: "Fix my WordPress site and build an app" }), cfg.crawler, cfg.filters, NOW).pass).toBe(false);
    expect(prefilter(record({ publishedAt: NOW - 40 * DAY }), cfg.crawler, cfg.filters, NOW).pass).toBe(false);
    const cheap = record({ meta: { budget: { min: 100, max: 250, currency: "USD", usdMin: 100, usdMax: 250 } } });
    expect(prefilter(cheap, cfg.crawler, cfg.filters, NOW).reasons.join()).toMatch(/below minimum/);
  });
});

describe("evidence", () => {
  it("only accepts quotes literally present in the source", () => {
    const src = record().body;
    expect(quoteInSource("buyer and seller dashboards", src)).toBe(true);
    expect(quoteInSource("Buyer  and Seller dashboards", src)).toBe(true);
    expect(quoteInSource("Acme Corp is the buyer", src)).toBe(false);
    expect(quoteInSource("we", src)).toBe(false);
  });

  it("marks invented values unverified and blanks unknown", () => {
    const x = buildExtraction(
      {
        isOpportunity: true,
        demandType: "active",
        summary: "Marketplace build",
        fields: [
          { key: "need", value: "Marketplace", quote: "build a marketplace with buyer and seller dashboards" },
          { key: "company", value: "Acme Corp", quote: "Acme Corp" },
          { key: "buyer", value: "unknown", quote: null },
          { key: "timeline", value: "2 months", quote: "timeline 2 months" },
        ],
        serviceFit: { match: "strong", matchedServices: ["marketplace development"], reason: "" },
        signals: [],
        suggestedAction: "Verify company",
      },
      record(),
    );
    expect(x.fields.need.state).toBe("verified");
    expect(x.fields.company.state).toBe("unverified");
    expect(x.fields.buyer.state).toBe("unknown");
    expect(x.fields.timeline.state).toBe("verified");
    expect(x.unknowns).toContain("buyer");
  });

  it("trusts source-provided budget and skills over the model", () => {
    const r = record({ meta: { budget: { min: 5000, max: 8000, currency: "USD", usdMin: 5000, usdMax: 8000 }, skills: ["React.js", "Node.js"] } });
    const x = buildExtraction({ isOpportunity: true, demandType: "active", fields: [], serviceFit: { match: "strong" } }, r);
    expect(x.fields.budget).toMatchObject({ state: "verified", from: "source" });
    expect(x.budget?.usdMax).toBe(8000);
    expect(x.fields.technologies.value).toContain("React.js");
  });

  it("never lets a non-opportunity carry demand", () => {
    const x = buildExtraction({ isOpportunity: false, demandType: "active" }, record());
    expect(x.isOpportunity).toBe(false);
    expect(x.demandType).toBe("none");
  });
});

describe("scoring", () => {
  const strong = buildExtraction(
    {
      isOpportunity: true,
      demandType: "active",
      fields: [
        { key: "need", value: "Marketplace", quote: "build a marketplace" },
        { key: "scope", value: "Dashboards, offers, payments", quote: "dashboards, offers and payments" },
        { key: "timeline", value: "2 months", quote: "timeline 2 months" },
      ],
      serviceFit: { match: "strong", matchedServices: ["marketplace development"], reason: "" },
    },
    record({ meta: { budget: { min: 5000, max: 8000, currency: "USD", usdMin: 5000, usdMax: 8000 } } }),
  );

  it("scores an explicit, fitting, fresh request highly with reasons", () => {
    const s = scoreExtraction(strong, NOW - DAY, cfg.filters, NOW, cfg.intelligence.requiredFields);
    expect(s.passed).toBe(true);
    expect(s.score).toBeGreaterThanOrEqual(cfg.filters.thresholds.review);
    expect(s.components.reduce((a, c) => a + c.weight, 0)).toBe(100);
    expect(s.reasons[0]).toMatch(/Explicit request/);
    expect(s.missing).toContain("Verified contact path");
    expect(s.confidence).toBe(1);
  });

  it("applies hard filters regardless of score", () => {
    const cheap = { ...strong, budget: { ...strong.budget!, usdMax: 900, usdMin: 500 } };
    expect(scoreExtraction(cheap, NOW - DAY, cfg.filters, NOW).rejections.join()).toMatch(/below minimum/);
    const noFit = { ...strong, serviceFit: { match: "none" as const, matchedServices: [], reason: "" } };
    expect(scoreExtraction(noFit, NOW - DAY, cfg.filters, NOW).passed).toBe(false);
    const targetOnly = { ...strong, demandType: "target_account" as const };
    expect(scoreExtraction(targetOnly, NOW - DAY, cfg.filters, NOW).rejections.join()).toMatch(/not allowed/);
  });

  it("follows tenant weights", () => {
    const freshOnly = { ...cfg.filters, weights: { demand: 0, serviceFit: 0, buyerClarity: 0, commercialClarity: 0, freshness: 100 } };
    expect(scoreExtraction(strong, NOW, freshOnly, NOW).score).toBe(100);
  });
});

describe("source normalisation", () => {
  it("freelancer: url, USD budget via exchange rate, skills", () => {
    const r = normalizeFreelancer({
      id: 42,
      title: " Dealer app ",
      seo_url: "mobile/dealer-app",
      description: "Need an <b>iOS</b> app",
      time_submitted: 1_793_955_508,
      status: "active",
      type: "fixed",
      budget: { minimum: 250000, maximum: 400000 },
      currency: { code: "INR", exchange_rate: 0.010653 },
      jobs: [{ name: "iPhone" }],
    });
    expect(r.url).toBe("https://www.freelancer.com/projects/mobile/dealer-app");
    expect(r.title).toBe("Dealer app");
    expect(r.body).toBe("Need an iOS app");
    expect(r.meta.budget?.usdMax).toBe(4261);
    expect(r.meta.skills).toEqual(["iPhone"]);
  });

  it("hacker news: comment keeps thread title for job-ad filtering", () => {
    const r = normalizeHn({
      objectID: "9",
      comment_text: "Acme | Remote | We&#x27;re hiring a <i>React</i> engineer full-time and more text here to pass length",
      story_title: "Ask HN: Who is hiring? (November 2026)",
      created_at_i: 1_793_927_253,
    });
    expect(r.meta.kind).toBe("comment");
    expect(r.meta.thread).toMatch(/Who is hiring/);
    expect(r.body).toContain("We're hiring a React engineer");
  });

  it("htmlToText decodes entities", () => {
    expect(htmlToText("a&#x2F;b &amp; c<p>d")).toBe("a/b & c\n\nd");
  });
});
