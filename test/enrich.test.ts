import { describe, expect, it } from "vitest";
import {
  bestContact,
  emailsOnDomain,
  extractEmails,
  extractPhones,
  guessEmails,
  inferPattern,
  isAggregator,
  looksLikeOwnSite,
  registrableDomain,
  socialLinks,
} from "../src/worker/enrich/contacts";
import { toJsonSchema } from "../src/worker/lib/llm";

describe("company research helpers", () => {
  it("normalises domains, including two-level TLDs", () => {
    expect(registrableDomain("https://www.shipfast.io/contact?x=1")).toBe("shipfast.io");
    expect(registrableDomain("blog.acme.co.uk")).toBe("acme.co.uk");
    expect(registrableDomain("not a domain")).toBeNull();
  });

  it("accepts only the company's own site, never aggregators", () => {
    expect(looksLikeOwnSite("https://shiplane.io/", "Shiplane")).toBe(true);
    expect(looksLikeOwnSite("https://www.acme-robotics.com", "Acme Robotics Inc")).toBe(true);
    expect(looksLikeOwnSite("https://sourceforge.net/software/compare/Sendcloud-vs-Shiplane/", "Shiplane")).toBe(false);
    expect(looksLikeOwnSite("https://www.linkedin.com/company/shiplane", "Shiplane")).toBe(false);
    expect(looksLikeOwnSite("https://randomblog.com/shiplane-review", "Shiplane")).toBe(false);
    expect(isAggregator("https://clutch.co/profile/x")).toBe(true);
  });

  it("extracts emails including obfuscated ones, and drops noise", () => {
    const text = "Write to hello@shipfast.io or priya [at] shipfast [dot] io. noreply@shipfast.io logo@2x.png";
    expect(extractEmails(text).sort()).toEqual(["hello@shipfast.io", "priya@shipfast.io"]);
    expect(emailsOnDomain(["a@shipfast.io", "b@mail.shipfast.io", "c@gmail.com"], "shipfast.io")).toEqual(["a@shipfast.io", "b@mail.shipfast.io"]);
  });

  it("takes phones from tel: links and phone-labelled lines only", () => {
    const text = "Founded 2019\nCall us: +1 (415) 555-0100\nRevenue 2024: 1200000\nWhatsApp +91 98765 43210";
    const phones = extractPhones(text, ["tel:+14155550100"]);
    expect(phones).toContain("+14155550100");
    expect(phones.some((p) => p.includes("98765"))).toBe(true);
    expect(phones.some((p) => p.includes("1200000"))).toBe(false);
  });

  it("finds LinkedIn company/people and other socials", () => {
    const s = socialLinks([
      "https://www.linkedin.com/company/shipfast/",
      "https://www.linkedin.com/in/priya-sharma-123/",
      "https://twitter.com/intent/tweet?text=x",
      "https://x.com/shipfast",
      "https://calendly.com/shipfast/intro",
    ]);
    expect(s.linkedinCompany).toBe("https://www.linkedin.com/company/shipfast");
    expect(s.linkedinPeople).toEqual(["https://www.linkedin.com/in/priya-sharma-123"]);
    expect(s.others.map((o) => o.label)).toEqual(["X", "Booking link"]);
  });

  it("guesses emails from the company's own format, else common formats", () => {
    expect(inferPattern(["hello@acme.io", "john.doe@acme.io"])).toBe("first.last");
    expect(inferPattern(["info@acme.io", "sarah@acme.io"])).toBe("first");
    expect(inferPattern(["info@acme.io"])).toBeNull();
    expect(guessEmails("Priya Sharma", "acme.io", "first.last")).toEqual(["priya.sharma@acme.io"]);
    expect(guessEmails("Priya Sharma", "acme.io", null)).toEqual(["priya@acme.io", "priya.sharma@acme.io"]);
  });

  it("picks a verified personal-ish email over a role inbox, never a guess", () => {
    const line = bestContact(
      [
        { type: "email", value: "info@acme.io", source_url: "x", status: "verified" },
        { type: "email", value: "priya@acme.io", source_url: "x", status: "verified" },
        { type: "email", value: "ceo@acme.io", source_url: null, status: "guess" },
      ],
      [{ name: "Priya Sharma", role: "Founder", linkedin: "https://linkedin.com/in/p", source_url: "x", emails: [] }],
    );
    expect(line).toBe("priya@acme.io · Priya Sharma (Founder)");
  });
});

describe("OpenAI strict schema conversion", () => {
  it("makes every property required and optional ones nullable", () => {
    const s = toJsonSchema({
      type: "OBJECT",
      properties: {
        a: { type: "STRING" },
        b: { type: "NUMBER", nullable: true },
        c: { type: "STRING", enum: ["x", "y"] },
        d: { type: "ARRAY", items: { type: "OBJECT", properties: { k: { type: "STRING" } }, required: ["k"] } },
      },
      required: ["a", "c", "d"],
    });
    expect(s).toEqual({
      type: "object",
      additionalProperties: false,
      required: ["a", "b", "c", "d"],
      properties: {
        a: { type: "string" },
        b: { type: ["number", "null"] },
        c: { type: "string", enum: ["x", "y"] },
        d: {
          type: "array",
          items: { type: "object", additionalProperties: false, required: ["k"], properties: { k: { type: "string" } } },
        },
      },
    });
  });
});
