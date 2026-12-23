import { useCallback, useEffect, useRef, useState } from "react";
import type { FetchLedgerStatus } from "@/components/SetUp/FetchLedger";
import {
  useFetchActions,
  useFetchDriverState,
  useStartFetch,
  type FetchCacheId,
  type FetchLine,
} from "@/components/SetUp/setUpApi";
import type { Id } from "@/convex/_generated/dataModel";

/**
 * NEO-691: the Set Up wizard's marketplace fetch, started when the wizard opens (Jason: "we should
 * start this fetch in the background as soon as the user clicks on set up so that after they've
 * uploaded the checklist hopefully a large portion of the sync from the marketplaces is done already").
 *
 * NEO-940: the fetch no longer runs in this tab. The driver (the marketplaces' lists asked once, then
 * each checklist line one request, two or three at a time, SportLots one at a time, NEO-754) is a
 * server action acting as the admin who opened the wizard (`setUpFetchDriver.drive`), so it goes on
 * with the tab closed. This hook only asks it to start (`setUpFetch.start`) and reads what it keeps on
 * the set's run (`setUpFetch.driverState`, with the lines the Fetch step already subscribes to).
 * Its return is what it always was; the Fetch step only draws it.
 *
 * Known difference from the tab: a request that threw is stored on the line as not answered, but one
 * that threw while its line reads `fetching` stays `fetching` until that attempt settles or goes stale.
 */

export interface SetUpFetchDriver {
  /** The marketplaces' lists: asked for on open, once; `failed` offers Try again. */
  listsState: "running" | "done" | "failed";
  /** Retry all is under way. */
  retryingAll: boolean;
  /** Ask the marketplaces for their lists again. */
  askAgain: () => void;
  /**
   * NEO-779: which lists asks there have been. The first ask is number 0; each `askAgain` (the Fetch
   * step's arrival, Try again, Retry all, Link remaining cards) is the next number. `asks` is the number
   * of the latest one started and `settledAsk` the highest number that has answered (-1: none), so a
   * caller can tell "an ask started after moment X has settled" without a timestamp.
   */
  asks: number;
  settledAsk: number;
  /**
   * The Fetch step opened: as on every arrival at it before NEO-691, ask the lists again and
   * forget which lines threw, so those are asked again and Base lines Map Base declared appear.
   * An arrival while the lists call is still running (the opening pass included) is remembered
   * and runs once when that call settles, done or failed, so a checklist uploaded meanwhile is
   * read (NEO-718). Several arrivals during one run make one follow-up. (The server keeps this.)
   */
  enter: () => void;
  /** One failed line again. */
  retry: (cacheId: FetchCacheId) => void;
  /** Every failed line again, one request at a time. */
  retryAll: () => void;
  /** How a line reads: its server status (a request that threw is stored as failed). */
  shown: (line: FetchLine) => FetchLedgerStatus;
}

export function useSetUpFetchDriver({
  setId,
  enabled,
}: {
  setId: Id<"selectorOptions">;
  /** False until the wizard knows the set may be set up (the Fetch step would not run for one that may not). */
  enabled: boolean;
}): SetUpFetchDriver {
  const { fetchLine } = useFetchActions(setId);
  const start = useStartFetch(setId);
  const server = useFetchDriverState(setId, enabled);

  // Until a call has landed, the state it will change reads as the tab's own did: the lists running
  // (the opening ask), `failed` when the call itself did not go through.
  const [local, setLocal] = useState<"running" | "failed" | null>("running");
  const [retryingLocal, setRetryingLocal] = useState(false);
  const call = useCallback(
    async (options?: { retryFailed?: boolean; listsOnly?: boolean }) => {
      setLocal("running");
      if (options?.retryFailed) setRetryingLocal(true);
      try {
        await start(options);
        setLocal(null);
      } catch {
        setLocal("failed");
      } finally {
        setRetryingLocal(false);
      }
    },
    [start],
  );

  // The fetch is asked for the moment the wizard opens, once.
  const started = useRef(false);
  useEffect(() => {
    if (!enabled || started.current) return;
    started.current = true;
    void call();
  }, [enabled, call]);

  const enter = useCallback(() => void call(), [call]);
  const askAgain = useCallback(() => void call({ listsOnly: true }), [call]);
  const retryAll = useCallback(() => void call({ retryFailed: true }), [call]);
  const retry = useCallback(
    (cacheId: FetchCacheId) => {
      // Idempotent on the server: a line already fetched or being fetched is left alone.
      void fetchLine(cacheId).catch(() => undefined);
    },
    [fetchLine],
  );

  const shown = (line: FetchLine): FetchLedgerStatus => {
    if (line.status === "ok") return "fetched";
    if (line.status === "failed") return "failed";
    return line.status === "fetching" ? "fetching" : "waiting";
  };

  return {
    listsState: local ?? server?.listsState ?? "running",
    retryingAll: retryingLocal || server?.retrying === true,
    askAgain,
    asks: server?.asks ?? 0,
    settledAsk: server?.settledAsk ?? -1,
    enter,
    retry,
    retryAll,
    shown,
  };
}
