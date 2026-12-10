import { useCallback, useEffect, useRef, useState } from "react";
import type { FetchLedgerStatus } from "@/components/SetUp/FetchLedger";
import {
  useFetchActions,
  type FetchCacheId,
  type FetchLine,
  type FetchStatusView,
} from "@/components/SetUp/setUpApi";
import type { Id } from "@/convex/_generated/dataModel";

/**
 * NEO-691: the Set Up wizard's marketplace fetch, driven from the wizard rather
 * than from the Fetch step, so it starts when the wizard opens and goes on
 * while the admin moves between steps (Jason: "we should start this fetch in
 * the background as soon as the user clicks on set up so that after they've
 * uploaded the checklist hopefully a large portion of the sync from the
 * marketplaces is done already").
 *
 * This is the Fetch step's own driver, moved as it was (NEO-681): the
 * marketplaces' lists are asked for once (`fetchOptions`, which writes the
 * lines), then each checklist line is one request (`fetchLine`). Up to
 * `FETCH_LINES_IN_FLIGHT` requests are started at once (NEO-754, Jason 2026-12-08: the
 * Fetch step fetches 2-3 lines at a time; lines may finish slightly out of list
 * order), and SportLots lines start only one at a time (it has no server rate
 * gate, as BSC's `bscCallGate` is). They are started in the order the server wrote
 * them, and a line that finishes frees its place for the next one. The limit is on
 * what this driver starts by itself, not a hard cap: a per-row Retry calls `runLine`
 * directly and can briefly exceed it, on purpose, so a stuck line can always be retried. A request that threw (the server never
 * answered it) is shown as not answered and is not asked again by itself;
 * Retry is the admin's call. The Fetch step only draws what this returns.
 */

const NO_TRIES: ReadonlySet<FetchCacheId> = new Set();

/** How many checklist lines the Fetch step starts at once (SportLots-side lines: one at a time). */
export const FETCH_LINES_IN_FLIGHT = 3;

export interface SetUpFetchDriver {
  /** The marketplaces' lists: asked for on open, once; `failed` offers Try again. */
  listsState: "running" | "done" | "failed";
  /** Retry all is under way. */
  retryingAll: boolean;
  /** Ask the marketplaces for their lists again. */
  askAgain: () => void;
  /**
   * NEO-779: which lists asks there have been. The on-open ask is number 0; each `askAgain` (the Fetch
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
   * read (NEO-718). Several arrivals during one run make one follow-up.
   */
  enter: () => void;
  /** One failed line again. */
  retry: (cacheId: FetchCacheId) => void;
  /** Every failed line again, one request at a time. */
  retryAll: () => void;
  /** How a line reads: its server status, or not answered when its request threw. */
  shown: (line: FetchLine) => FetchLedgerStatus;
}

export function useSetUpFetchDriver({
  setId,
  status,
  enabled,
}: {
  setId: Id<"selectorOptions">;
  status: FetchStatusView | undefined;
  /** False until the wizard knows the set may be set up (the Fetch step would not run for one that may not). */
  enabled: boolean;
}): SetUpFetchDriver {
  const { fetchOptions, fetchLine } = useFetchActions(setId);

  // The marketplaces' lists are asked for the moment the wizard opens, once.
  const [listsState, setListsState] = useState<"running" | "done" | "failed">("running");
  const [asks, setAsks] = useState(0);
  const [settledAsk, setSettledAsk] = useState(-1);
  const asksRef = useRef(0);
  const askLists = (n: number) =>
    fetchOptions().then(
      () => {
        setListsState("done");
        setSettledAsk((prev) => Math.max(prev, n));
      },
      () => setListsState("failed"),
    );
  const started = useRef(false);
  useEffect(() => {
    if (!enabled || started.current) return;
    started.current = true;
    void askLists(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- askLists is fresh each render; opening the wizard is the trigger
  }, [enabled, fetchOptions]);
  const askAgain = () => {
    asksRef.current += 1;
    setAsks(asksRef.current);
    setListsState("running");
    void askLists(asksRef.current);
  };

  // Up to FETCH_LINES_IN_FLIGHT requests at a time, started in the order the server wrote them.
  // A request that threw (the server never answered it) is shown as not answered and is not
  // asked again by itself; Retry is the admin's call.
  const asked = useRef<Set<FetchCacheId>>(new Set());
  const inFlight = useRef<Set<FetchCacheId>>(new Set());
  const [unanswered, setUnanswered] = useState<ReadonlySet<FetchCacheId>>(NO_TRIES);
  const [turn, setTurn] = useState(0);
  const runLine = useCallback(
    async (cacheId: FetchCacheId) => {
      inFlight.current.add(cacheId);
      asked.current.add(cacheId);
      try {
        await fetchLine(cacheId);
      } catch {
        setUnanswered((prev) => new Set(prev).add(cacheId));
      } finally {
        inFlight.current.delete(cacheId);
        setTurn((n) => n + 1);
      }
    },
    [fetchLine],
  );

  const checklistLines = (status?.lines ?? []).filter((line) => line.kind === "checklist");
  useEffect(() => {
    // Once the lists call has settled, `done` or `failed`: the lines it declared before a side did not answer are fetched now.
    if (listsState === "running") return;
    const room = FETCH_LINES_IN_FLIGHT - inFlight.current.size;
    if (room <= 0) return;
    // SportLots has no server rate gate: one of its lines out at a time.
    let sportlotsBusy = checklistLines.some((line) => line.side === "sportlots" && inFlight.current.has(line.cacheId));
    let left = room;
    for (const line of checklistLines) {
      if (left <= 0) break;
      if (line.status !== "waiting" || asked.current.has(line.cacheId) || inFlight.current.has(line.cacheId)) continue;
      if (line.side === "sportlots") {
        if (sportlotsBusy) continue;
        sportlotsBusy = true;
      }
      left -= 1;
      void runLine(line.cacheId);
    }
    // `turn` re-runs this after each request ends.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- checklistLines is a fresh array each render; `status` is the real input
  }, [listsState, status, turn, runLine]);

  // Retry all: every failed line again, one request at a time.
  const [retryingAll, setRetryingAll] = useState(false);

  // NEO-718: an arrival while the lists call is out is remembered, and runs once when it settles.
  const enterPending = useRef(false);
  const arrive = () => {
    asked.current.clear();
    setUnanswered(NO_TRIES);
    askAgain();
  };
  const enter = () => {
    if (listsState === "running") {
      enterPending.current = true;
      return;
    }
    arrive();
  };
  useEffect(() => {
    if (listsState === "running" || !enterPending.current) return;
    enterPending.current = false;
    arrive();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `arrive` is fresh each render; the settle of the lists call is the trigger
  }, [listsState]);

  const retry = (cacheId: FetchCacheId) => {
    setUnanswered((prev) => {
      const out = new Set(prev);
      out.delete(cacheId);
      return out;
    });
    void runLine(cacheId);
  };

  const shown = (line: FetchLine): FetchLedgerStatus => {
    if (line.status === "ok") return "fetched";
    if (line.status === "failed" || unanswered.has(line.cacheId)) return "failed";
    return line.status === "fetching" ? "fetching" : "waiting";
  };

  const retryAll = () => {
    if (listsState === "failed") askAgain();
    const failedIds = checklistLines.filter((line) => shown(line) === "failed").map((line) => line.cacheId);
    if (failedIds.length === 0) return;
    setUnanswered(NO_TRIES);
    setRetryingAll(true);
    void (async () => {
      for (const cacheId of failedIds) await runLine(cacheId);
      setRetryingAll(false);
    })();
  };

  return { listsState, retryingAll, askAgain, asks, settledAsk, enter, retry, retryAll, shown };
}
