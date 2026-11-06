/** Hacker News via the Algolia search API (the search HN itself links to).
 *  Searches stories and comments; "Who is hiring" threads are job ads and are
 *  dropped by the crawler's negative keywords, which also see the thread title. */
import { htmlToText } from "../lib/util";
import { fetchJson, type FetchParams, type FetchResult, type NormalizedRecord, type SourceAdapter } from "./types";

interface HnHit {
  objectID: string;
  title?: string | null;
  story_title?: string | null;
  story_text?: string | null;
  comment_text?: string | null;
  url?: string | null;
  author?: string;
  created_at_i: number;
  _tags?: string[];
}

export function normalizeHn(h: HnHit): NormalizedRecord {
  const isComment = !h.title && !!h.comment_text;
  const text = htmlToText(h.story_text || h.comment_text || "");
  const title = h.title?.trim() || (text.split("\n")[0] ?? "").slice(0, 120) || `Comment on: ${h.story_title ?? "HN"}`;
  return {
    sourceRecordId: h.objectID,
    url: `https://news.ycombinator.com/item?id=${h.objectID}`,
    title,
    body: [text, h.url ? `Link: ${h.url}` : ""].filter(Boolean).join("\n\n"),
    publishedAt: h.created_at_i * 1000,
    status: "open",
    meta: {
      author: h.author,
      thread: isComment ? (h.story_title ?? undefined) : undefined,
      kind: isComment ? "comment" : "story",
    },
  };
}

export const hackernews: SourceAdapter = {
  id: "hackernews",
  label: "Hacker News",
  shareable: true,
  access: "Algolia HN Search API (public)",
  async fetchPage({ query, limit, since }: FetchParams): Promise<FetchResult> {
    const u = new URL("https://hn.algolia.com/api/v1/search_by_date");
    u.searchParams.set("query", query);
    u.searchParams.set("tags", "(story,comment)");
    u.searchParams.set("numericFilters", `created_at_i>${Math.floor(since / 1000)}`);
    u.searchParams.set("hitsPerPage", String(Math.min(limit, 50)));
    const data = await fetchJson<{ hits?: HnHit[] }>(u.toString());
    const records = (data.hits ?? []).map(normalizeHn).filter((r) => r.body.length > 40);
    const newest = records.reduce<number | null>((m, r) => (r.publishedAt && (!m || r.publishedAt > m) ? r.publishedAt : m), null);
    return { records, newest };
  },
};
