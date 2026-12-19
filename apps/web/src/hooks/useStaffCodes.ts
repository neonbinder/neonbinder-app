import { useQuery } from "convex/react";
import { useMemo } from "react";
import { api } from "@/convex/_generated/api";
import type { StaffCodeSet } from "@/lib/cards/staff-code-tokens";

/**
 * NEO-915 — the staff codes in force (Admin -> Staff Codes), as the set the
 * published-checklist parser takes, or `undefined` while the list is loading.
 * A caller that reads a file waits for it: a file is never parsed with a list
 * nobody chose, and the file itself is kept meanwhile, so nothing is lost.
 * Admin only (`api.staffCodes.list` is `requireAdmin`), like the set builder.
 */
export function useStaffCodes(): StaffCodeSet | undefined {
  const codes = useQuery(api.staffCodes.list, {});
  return useMemo(() => (codes === undefined ? undefined : new Set(codes)), [codes]);
}
