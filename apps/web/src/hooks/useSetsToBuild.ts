/**
 * NEO-780 — "Sets to build": the admin list of this year's BSC-linked sets
 * whose Base has no linked card (`convex/setsToBuild.ts`).
 *
 * Read through `useConvex().query`, never `useQuery`: the query walks the
 * catalogue, so a subscription would re-run it on every write under it (the
 * `useDashboardServer` rule). It reads once on mount and again only when
 * `sportId` changes (NEO-791, the page's Sport filter); no `sportId` is the
 * unfiltered read the dashboard tile uses. A read that fails answers nothing,
 * so the hook says `failed` (the page draws one short line; the dashboard
 * count draws nothing) and the reason goes to the console only.
 *
 * `sports` is every sport the filter can offer (the server sends it with every
 * answer, whatever the filter). The hook keeps the last one it saw, so the
 * select stays filled while a re-read is out; `list` is undefined for that
 * time, never the previous sport's rows.
 *
 * `enabled` false (not an admin, still loading Clerk) reads nothing.
 */

import { useConvex } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useState } from "react";
import { api } from "@/convex/_generated/api";

export type SetsToBuild = FunctionReturnType<typeof api.setsToBuild.setsToBuild>;
export type SetsToBuildSports = SetsToBuild["sports"];

export interface SetsToBuildRead {
  /** The answer for this `sportId`, once it arrives. */
  list: SetsToBuild | undefined;
  /** The sports the filter offers, from the latest answer; undefined until one arrives. */
  sports: SetsToBuildSports | undefined;
  /** The read for this `sportId` was refused or errored; `list` stays undefined. */
  failed: boolean;
}

/** An answer or a failure, tagged with the filter it belongs to. */
type Held = { key: string; value: SetsToBuild } | { key: string; error: true };

export function useSetsToBuild(enabled: boolean, sportId?: string): SetsToBuildRead {
  const convex = useConvex();
  const key = sportId ?? "";
  const [held, setHeld] = useState<Held | undefined>(undefined);
  const [sports, setSports] = useState<SetsToBuildSports | undefined>(undefined);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    convex.query(api.setsToBuild.setsToBuild, sportId ? { sportId } : {}).then(
      (value) => {
        if (!live) return;
        setHeld({ key, value });
        setSports(value.sports);
      },
      (error: unknown) => {
        console.warn("sets to build: the read failed", error);
        if (live) setHeld({ key, error: true });
      },
    );
    return () => {
      live = false;
    };
  }, [convex, enabled, sportId, key]);
  if (!enabled) return { list: undefined, sports: undefined, failed: false };
  const mine = held?.key === key ? held : undefined;
  return {
    list: mine && "value" in mine ? mine.value : undefined,
    sports,
    failed: mine !== undefined && "error" in mine,
  };
}
