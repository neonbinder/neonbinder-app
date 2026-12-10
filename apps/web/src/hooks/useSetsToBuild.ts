/**
 * NEO-780 — "Sets to build": the admin list of this year's BSC-linked sets
 * whose Base has no linked card (`convex/setsToBuild.ts`).
 *
 * Read ONCE on mount through `useConvex().query`, never `useQuery`: the query
 * walks the catalogue, so a subscription would re-run it on every write under
 * it (the `useDashboardServer` rule). A read that fails answers nothing, so
 * the hook says `failed` (the page draws one short line; the dashboard count
 * draws nothing) and the reason goes to the console only.
 *
 * `enabled` false (not an admin, still loading Clerk) reads nothing.
 */

import { useConvex } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useState } from "react";
import { api } from "@/convex/_generated/api";

export type SetsToBuild = FunctionReturnType<typeof api.setsToBuild.setsToBuild>;

export interface SetsToBuildRead {
  /** The answer, once it arrives. */
  list: SetsToBuild | undefined;
  /** The read was refused or errored; `list` stays undefined. */
  failed: boolean;
}

export function useSetsToBuild(enabled: boolean): SetsToBuildRead {
  const convex = useConvex();
  const [held, setHeld] = useState<SetsToBuild | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    convex.query(api.setsToBuild.setsToBuild, {}).then(
      (value) => {
        if (live) setHeld(value);
      },
      (error: unknown) => {
        console.warn("sets to build: the read failed", error);
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [convex, enabled]);
  return enabled ? { list: held, failed } : { list: undefined, failed: false };
}
