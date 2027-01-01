/**
 * NEO-780 — the signed-in dashboard's "sets to build" count
 * (`../screen/setsToBuild`): `convex/setsToBuild.ts`, admin-only, read once on
 * mount (an action that walks the catalogue, NEO-1159). Anyone else reads
 * nothing. Kept apart from the screen so the demo never loads Convex.
 *
 * NEO-845: the read goes over the one-off lane (`useOneOffQuery`), not the
 * shared socket, so its walk holds nothing else on the page back; the tile
 * says it is loading until the answer (or a failure) lands.
 */

import { useCallback, useMemo } from "react";
import { api } from "@/convex/_generated/api";
import { useIsAdmin } from "@/src/hooks/useIsAdmin";
import { useOneOffQuery } from "@/src/hooks/useOneOffQuery";
import { useSetsToBuildWith, type ReadSetsToBuild } from "@/src/hooks/useSetsToBuild";
import type { SetsToBuildCount, SetsToBuildLoading } from "../screen/setsToBuild";

const LOADING: SetsToBuildLoading = { loading: true };

export function useRealSetsToBuildCount(): SetsToBuildCount | SetsToBuildLoading | null {
  const { isAdmin } = useIsAdmin();
  const { action, ready } = useOneOffQuery();
  const read = useCallback<ReadSetsToBuild>((args) => action(api.setsToBuild.setsToBuild, args), [action]);
  const { list, failed } = useSetsToBuildWith(read, isAdmin && ready);
  return useMemo(() => {
    if (!isAdmin || failed) return null;
    return list ? { count: list.total, truncated: list.truncated } : LOADING;
  }, [isAdmin, list, failed]);
}
