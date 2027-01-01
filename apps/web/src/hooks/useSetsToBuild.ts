/**
 * NEO-780 — "Sets to build": the admin list of the BSC-linked sets, from the
 * oldest year through the current one, whose Base has no linked card
 * (`convex/setsToBuild.ts`).
 *
 * `setsToBuild` is an action (NEO-1159: it reads each year in a query of its
 * own), so it is called once through `useConvex().action` and nothing
 * subscribes to the catalogue walk. It reads once on mount and again only when
 * `sportId` changes (NEO-791, the page's Sport filter) or the screen calls
 * `reread` (NEO-1159, after saving the oldest year); no `sportId` is the
 * unfiltered read the dashboard tile uses. A read that fails answers nothing,
 * so the hook says `failed` (the page draws one short line; the dashboard
 * count draws nothing) and the reason goes to the console only.
 *
 * `sports` is every sport the filter can offer, and `years` the oldest year in
 * effect with the years that can replace it (the server sends both with every
 * answer, whatever the filter). The hook keeps the last ones it saw, so the
 * selects stay filled while a re-read is out; `list` is undefined for that
 * time, never the previous sport's rows. A screen that wants to keep drawing
 * the previous answer while the re-read is out (dimmed, `aria-busy`, NEO-791)
 * reads `shown` and `pending` instead: `shown` is `list` once the answer for
 * this read lands, the previous answer only while `pending`, and nothing
 * after a failed read. `list` itself never carries a previous answer, so the
 * dashboard tile's behaviour is unchanged.
 *
 * `enabled` false (not an admin, still loading Clerk) reads nothing.
 */

import { useConvex } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useCallback, useEffect, useState } from "react";
import { api } from "@/convex/_generated/api";

export type SetsToBuild = FunctionReturnType<typeof api.setsToBuild.setsToBuild>;
export type SetsToBuildSports = SetsToBuild["sports"];
export type SetsToBuildYears = SetsToBuild["years"];

export interface SetsToBuildRead {
  /** The answer for this `sportId`, once it arrives. */
  list: SetsToBuild | undefined;
  /**
   * What to draw: `list` when it has landed, else the previous answer while
   * this `sportId`'s read is out (`pending`), else nothing. Never an answer
   * for another sport once this one's has landed or failed.
   */
  shown: SetsToBuild | undefined;
  /** This `sportId`'s read is out (no answer or failure for it yet). */
  pending: boolean;
  /** The sports the filter offers, from the latest answer; undefined until one arrives. */
  sports: SetsToBuildSports | undefined;
  /** The oldest-year choice, from the latest answer; undefined until one arrives. */
  years: SetsToBuildYears | undefined;
  /** Reads the list again for the same `sportId`, as a change of filter does. */
  reread: () => void;
  /** The read for this `sportId` was refused or errored; `list` stays undefined. */
  failed: boolean;
}

/** An answer or a failure, tagged with the filter it belongs to. */
type Held = { key: string; value: SetsToBuild } | { key: string; error: true };

/** One read of the list: the admin screen's goes over the socket, the dashboard's over the one-off lane (NEO-845). */
export type ReadSetsToBuild = (args: { sportId?: string }) => Promise<SetsToBuild>;

export function useSetsToBuild(enabled: boolean, sportId?: string): SetsToBuildRead {
  const convex = useConvex();
  const read = useCallback<ReadSetsToBuild>((args) => convex.action(api.setsToBuild.setsToBuild, args), [convex]);
  return useSetsToBuildWith(read, enabled, sportId);
}

/** `useSetsToBuild` over any reader; `read` must keep one identity. */
export function useSetsToBuildWith(read: ReadSetsToBuild, enabled: boolean, sportId?: string): SetsToBuildRead {
  // Each `reread` is a new read of the same filter.
  const [round, setRound] = useState(0);
  const reread = useCallback(() => setRound((n) => n + 1), []);
  const key = `${round}:${sportId ?? ""}`;
  const [held, setHeld] = useState<Held | undefined>(undefined);
  const [sports, setSports] = useState<SetsToBuildSports | undefined>(undefined);
  const [years, setYears] = useState<SetsToBuildYears | undefined>(undefined);
  // The latest answer that landed, for any filter; dropped when a read fails.
  const [previous, setPrevious] = useState<SetsToBuild | undefined>(undefined);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    read(sportId ? { sportId } : {}).then(
      (value) => {
        if (!live) return;
        setHeld({ key, value });
        setSports(value.sports);
        setYears(value.years);
        setPrevious(value);
      },
      (error: unknown) => {
        console.warn("sets to build: the read failed", error);
        if (!live) return;
        setHeld({ key, error: true });
        setPrevious(undefined);
      },
    );
    return () => {
      live = false;
    };
  }, [read, enabled, sportId, key]);
  if (!enabled) {
    return { list: undefined, shown: undefined, pending: false, sports: undefined, years: undefined, reread, failed: false };
  }
  const mine = held?.key === key ? held : undefined;
  const list = mine && "value" in mine ? mine.value : undefined;
  const pending = mine === undefined;
  return {
    list,
    shown: list ?? (pending ? previous : undefined),
    pending,
    sports,
    years,
    reread,
    failed: mine !== undefined && "error" in mine,
  };
}
