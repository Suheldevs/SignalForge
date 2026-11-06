import { describe, expect, it } from "vitest";
import { canonicalUrl, captureBody, captureMeta, contactNote } from "../src/worker/routes/capture";

const base = {
  site: "upwork" as const,
  url: "https://www.upwork.com/jobs/~01abc",
  title: "Build a React dashboard",
  body: "We need a React + Node.js admin dashboard for our logistics SaaS.",
};

describe("capture helpers", () => {
  it("canonicalises URLs so revisits dedupe", () => {
    expect(canonicalUrl("https://www.linkedin.com/feed/update/urn:li:activity:1/?utm_source=share&trk=x#comments")).toBe(
      "https://www.linkedin.com/feed/update/urn:li:activity:1/",
    );
    expect(canonicalUrl("https://reddit.com/r/forhire/comments/abc/?sort=new")).toContain("sort=new");
  });

  it("feeds only fixed budgets into the budget filter", () => {
    const fixed = captureMeta({ ...base, budget: { min: 2000, max: 5000, currency: "USD", type: "fixed" } });
    expect(fixed.budget).toMatchObject({ usdMin: 2000, usdMax: 5000 });
    const hourly = captureMeta({ ...base, budget: { min: 25, max: 40, currency: "USD", type: "hourly" } });
    expect(hourly.budget).toBeUndefined();
    expect(hourly.hourly).toEqual({ min: 25, max: 40, currency: "USD" });
  });

  it("puts structured extras into the researched text", () => {
    const body = captureBody({
      ...base,
      author: "Jane Doe",
      budget: { min: 25, max: 40, currency: "USD", type: "hourly" },
      skills: ["React", "Node.js"],
      client: { country: "United States", spent: "$20K+" },
    });
    expect(body).toContain("Posted by: Jane Doe");
    expect(body).toContain("Budget: USD 25-40 per hour");
    expect(body).toContain("Skills: React, Node.js");
    expect(body).toContain("Client: country United States · spent $20K+");
  });

  it("joins visible contacts into a contact path", () => {
    expect(contactNote({ emails: ["cto@acme.io"], phones: ["+1 415 555 0100"], links: ["https://calendly.com/acme"] })).toBe(
      "cto@acme.io · +1 415 555 0100 · https://calendly.com/acme",
    );
    expect(contactNote({ emails: [], phones: [], links: [] })).toBeNull();
    expect(contactNote(undefined)).toBeNull();
  });
});
