import type { SourceId } from "../../shared/schemas";
import { freelancer } from "./freelancer";
import { hackernews } from "./hackernews";
import type { SourceAdapter } from "./types";

export const SOURCES: Record<SourceId, SourceAdapter> = { freelancer, hackernews };

export function sourceInfo() {
  return Object.values(SOURCES).map((s) => ({ id: s.id, label: s.label, shareable: s.shareable, access: s.access }));
}
