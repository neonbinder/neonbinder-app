import { useQuery } from "convex/react";
import { useState } from "react";
import { api } from "@/convex/_generated/api";
import type { StaffCodeSet } from "@/lib/cards/staff-code-tokens";

/** Said (status line and count) while a file or paste waits on the staff codes. */
export const READING_THE_CHECKLIST = "Reading the checklist…";

/**
 * NEO-915 — the staff codes in force (Admin -> Staff Codes), as the set the
 * published-checklist parser takes, or `undefined` while the list is loading.
 * A caller that reads a file waits for it: a file is never parsed with a list
 * nobody chose, and the file itself is kept meanwhile, so nothing is lost.
 * Admin only (`api.staffCodes.list` is `requireAdmin`), like the set builder.
 *
 * The FIRST list that arrives is kept for as long as the caller stays mounted
 * (a dialog's lifetime), whatever the table does after. An admin who changes the
 * codes between a failed save and Try again would otherwise re-parse the file
 * with a different list, and one upload would mix two parses.
 */
export function useStaffCodes(): StaffCodeSet | undefined {
  const codes = useQuery(api.staffCodes.list, {});
  const [held, setHeld] = useState<StaffCodeSet | undefined>(undefined);
  // Render-phase update of this hook's own state: React re-renders at once, before anything commits.
  if (held === undefined && codes !== undefined) setHeld(new Set(codes));
  return held;
}
