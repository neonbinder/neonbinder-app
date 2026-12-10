/**
 * NEO-787 — the signed-in dashboard's usage counts (`../screen/usage`):
 * `adminUsage.latest`, one document the nightly run keeps. Admin only, so
 * anyone else reads nothing. Kept apart from the screen so the demo never
 * loads Convex.
 */

import { useQuery } from "convex/react";
import { useMemo } from "react";
import { api } from "@/convex/_generated/api";
import { useIsAdmin } from "@/src/hooks/useIsAdmin";
import type { UsageState } from "../screen/usage";

export function useRealUsageSnapshot(): UsageState | null {
  const { isAdmin } = useIsAdmin();
  const latest = useQuery(api.adminUsage.latest, isAdmin ? {} : "skip");
  return useMemo<UsageState | null>(() => {
    if (!isAdmin) return null;
    if (latest === undefined) return { status: "loading" };
    if (latest === null) return { status: "none" };
    return { status: "ready", snapshot: latest };
  }, [isAdmin, latest]);
}
