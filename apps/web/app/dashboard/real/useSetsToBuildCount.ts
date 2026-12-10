/**
 * NEO-780 — the signed-in dashboard's "sets to build" count
 * (`../screen/setsToBuild`): `convex/setsToBuild.ts`, admin-only, read once on
 * mount (it walks the catalogue). Anyone else reads nothing. Kept apart from
 * the screen so the demo never loads Convex.
 */

import { useMemo } from "react";
import { useIsAdmin } from "@/src/hooks/useIsAdmin";
import { useSetsToBuild } from "@/src/hooks/useSetsToBuild";
import type { SetsToBuildCount } from "../screen/setsToBuild";

export function useRealSetsToBuildCount(): SetsToBuildCount | null {
  const { isAdmin } = useIsAdmin();
  const { list } = useSetsToBuild(isAdmin);
  return useMemo(() => (list ? { count: list.total, truncated: list.truncated } : null), [list]);
}
