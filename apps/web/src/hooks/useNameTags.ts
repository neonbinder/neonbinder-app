import { useQuery } from "convex/react";
import { useState } from "react";
import { api } from "@/convex/_generated/api";
import { nameTagSetOf, type NameTagSet } from "@/lib/cards/staff-code-tokens";

/** Said (status line and count) while a file or paste waits on the tags. */
export const READING_THE_CHECKLIST = "Reading the checklist…";

/**
 * NEO-915 — the tags a name's end may hold (Admin -> Tags, `nameTagSetOf` over
 * `api.attributeTags.list`: every tag in force, plus MGR and CO), as the set the
 * published-checklist parser takes, or `undefined` while the list is loading. A
 * caller that reads a file waits for it: a file is never parsed with a list
 * nobody chose, and the file itself is kept meanwhile, so nothing is lost.
 * Admin only (`api.attributeTags.list` is `requireAdmin`), like the set builder.
 *
 * The FIRST list that arrives is kept for as long as the caller stays mounted
 * (a dialog's lifetime), whatever the table does after. An admin who changes the
 * tags between a failed save and Try again would otherwise re-parse the file
 * with a different list, and one upload would mix two parses.
 */
export function useNameTags(): NameTagSet | undefined {
  const rows = useQuery(api.attributeTags.list, {});
  const [held, setHeld] = useState<NameTagSet | undefined>(undefined);
  // Render-phase update of this hook's own state: React re-renders at once, before anything commits.
  if (held === undefined && rows !== undefined) setHeld(nameTagSetOf(rows.map((row) => row.token)));
  return held;
}
