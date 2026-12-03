import { CLOSED_WORD, RESOLUTION_WORDS } from "@/lib/requests/kinds";
import type { RequestResolution } from "@/lib/requests/types";

/** What `statusPill` reads of a request: its state, how it closed, who wrote last. */
export interface StatusPillRow {
  state: "open" | "closed";
  resolution?: RequestResolution;
  lastMessageFrom?: "collector" | "crew";
}

/**
 * The status pill's words and look: where the request stands, from the
 * collector's side. Pure of Convex, so the dashboard's crew rows wear the same
 * pill as the Requests list.
 */
export function statusPill(row: StatusPillRow): { word: string; cls: string } {
  if (row.state === "closed") {
    const word = row.resolution ? RESOLUTION_WORDS[row.resolution] : CLOSED_WORD;
    const cls =
      row.resolution === "fixed" || row.resolution === "added"
        ? "border-neon-green/60 text-neon-green-text"
        : "border-rule-strong text-ink-2";
    return { word, cls };
  }
  return row.lastMessageFrom === "crew"
    ? { word: "Your move", cls: "border-neon-blue/60 text-neon-blue-text" }
    : { word: "Waiting on our crew", cls: "border-rule-strong text-ink-2" };
}
