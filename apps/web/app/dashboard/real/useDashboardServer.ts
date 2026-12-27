/**
 * NEO-464 — the signed-in dashboard's own Convex reads (`convex/dashboard.ts`),
 * apart from the collection store. Kept in one module so the page's tests
 * answer them without a live server.
 *
 * Which read is subscribed and which is read once (CLAUDE.md, "A subscribed
 * query stays small"):
 * - read ONCE on mount, on the one-off lane (`useOneOffQuery`, NEO-845: plain
 *   HTTP, never the shared websocket, so a slow answer holds no other section
 *   or subscription back): the completions, each set
 *   board's base checklist, each smart binder's checklist count and the
 *   cards that could fit it, what is still in intake, the sales (the
 *   sales section's gate and the orders to ship), what sold today and this
 *   week (NEO-853, its own read) and New on NeonBinder. Each
 *   walks a checklist, a binder's fits, a run's match rows, the order
 *   history or the catalog's newest cards, so none is ever subscribed. They refresh
 *   when the dashboard is opened again, or when the sets or binders asked
 *   for change.
 * - subscribed: "new since your last visit" (lines filed or moved in),
 *   Fresh Pulls' last two weeks (lines added new), at most 100 lines each,
 *   and New Listings' (lines that landed in a box), at most 60.
 * - read once on mount, too: the sync status (the cards waiting to sync and
 *   the sets whose last sync failed or held cards back).
 * - subscribed, NEO-982: the listings a marketplace refused to take down
 *   (`stuckListings.mine`: at most 20), so one leaves as it is fixed.
 * - subscribed, NEO-831: how many in-person sales wait for the seller to
 *   confirm (`inPersonSales.pending`: at most 21 rows, no card reads), so the
 *   action appears while a buyer taps at the table.
 * - the visit stamp: one mutation on mount, which answers the previous visit
 *   before it stamps this one.
 */

import { useConvex, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MarkStuckFixed } from "@/app/collection/final/data/types";
import { api } from "@/convex/_generated/api";
import { useOneOffQuery, type OneOffQuery } from "@/src/hooks/useOneOffQuery";
import type { DashboardData } from "../fake-data";

export type CompletionRaw = FunctionReturnType<typeof api.dashboard.justCompleted>[number];
export type SetBoardRaw = NonNullable<FunctionReturnType<typeof api.dashboard.setBoard>>;
export type SmartChecklistRaw = NonNullable<FunctionReturnType<typeof api.dashboard.smartChecklist>>;
export type NewSinceRaw = FunctionReturnType<typeof api.dashboard.newSince>;
export type FreshPullsRaw = FunctionReturnType<typeof api.dashboard.freshPulls>;
export type CouldFitRaw = NonNullable<FunctionReturnType<typeof api.dashboard.couldFit>>;
export type IntakeRaw = FunctionReturnType<typeof api.dashboard.intake>;
export type SalesRaw = FunctionReturnType<typeof api.dashboard.sales>;
export type SalesTotalsRaw = FunctionReturnType<typeof api.dashboard.salesTotals>;
export type NewSetRaw = FunctionReturnType<typeof api.dashboard.newSets>[number];
export type NewListingsRaw = FunctionReturnType<typeof api.dashboard.newListings>;
export type SyncAlertsRaw = FunctionReturnType<typeof api.dashboard.syncAlerts>;
export type SetProblemsRaw = FunctionReturnType<typeof api.listingSync.syncSetProblems>;

/**
 * Run `read` once per `key` (null: not yet), keep its answer, and drop an
 * answer to a key that is no longer asked. A read that fails answers
 * `fallback`, so its section stays empty instead of loading for ever. The
 * read goes over the one-off lane, never the shared socket (NEO-845), and
 * waits until Clerk says the user is signed in.
 */
export function useReadOnce<T>(key: string | null, read: (query: OneOffQuery) => Promise<T>, fallback: T): T | undefined {
  const [held, setHeld] = useState<{ key: string; value: T } | null>(null);
  const { query, ready } = useOneOffQuery();
  const readRef = useRef(read);
  readRef.current = read;
  const fallbackRef = useRef(fallback);
  fallbackRef.current = fallback;
  useEffect(() => {
    if (key === null || !ready) return;
    let live = true;
    readRef.current(query).then(
      (value) => {
        if (live) setHeld({ key, value });
      },
      (error: unknown) => {
        console.warn("dashboard: a read failed, its section stays empty", error);
        if (live) setHeld({ key, value: fallbackRef.current });
      },
    );
    return () => {
      live = false;
    };
  }, [key, query, ready]);
  return held && held.key === key ? held.value : undefined;
}

/**
 * Where this visit's "new" starts (ms), null on the first visit ever,
 * undefined until the stamp answers. Stamps the visit once per mount.
 */
export function useVisitSince(): number | null | undefined {
  const mark = useMutation(api.dashboard.markVisit);
  const [since, setSince] = useState<number | null | undefined>(undefined);
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    mark({}).then(
      (r) => setSince(r.sinceMs),
      () => setSince(null),
    );
  }, [mark]);
  return since;
}

/** The collection lines touched since `sinceMs` (subscribed, bounded); skipped while `sinceMs` is not known. */
export function useNewSince(sinceMs: number | null | undefined): NewSinceRaw | undefined {
  return useQuery(api.dashboard.newSince, typeof sinceMs === "number" ? { sinceMs } : "skip");
}

/**
 * Fresh Pulls: the collection lines whose cards were added new since `sinceMs`
 * (the start of its window, not the visit), subscribed, so an add shows at
 * once. Never a move: that is `useNewSince`'s news, not a pull.
 */
export function useFreshPullLines(sinceMs: number): FreshPullsRaw | undefined {
  return useQuery(api.dashboard.freshPulls, { sinceMs });
}

/**
 * New Listings: the box lines whose cards landed in Inventory since `sinceMs`
 * (the start of its window), subscribed, so a card put up for sale shows at once.
 */
export function useNewListingLines(sinceMs: number): NewListingsRaw | undefined {
  return useQuery(api.dashboard.newListings, { sinceMs });
}

/** NEO-982 — the collector's stuck listings, subscribed, and the way to say one is fixed. */
export function useStuckListings(): DashboardData["stuckListings"] {
  const raw = useQuery(api.stuckListings.mine, {});
  const mark = useMutation(api.stuckListings.markFixed);
  const markFixed = useCallback<MarkStuckFixed>((platform, linkId) => mark({ platform, linkId }), [mark]);
  return useMemo(() => (raw ? { items: raw.items, more: raw.more, markFixed } : undefined), [raw, markFixed]);
}

const NO_SYNC_ALERTS: SyncAlertsRaw = { pending: [], sets: [], more: false };

/** The sync status, read once on mount. A failed read shows no sync status. */
export function useSyncAlertsRaw(): SyncAlertsRaw | undefined {
  return useReadOnce("sync-alerts", (query) => query(api.dashboard.syncAlerts, {}), NO_SYNC_ALERTS);
}

/**
 * Every held-back card of one set, read once when "Show all" opens it (a
 * one-off `convex.query`, never a subscription: the set's list can be long).
 * `omitStillUp` (NEO-982): a stuck listing is in Needs a Look, not here too.
 */
export function useSetProblemsReader(): (
  variantId: SyncAlertsRaw["sets"][number]["variantId"],
  platform: SyncAlertsRaw["sets"][number]["platform"],
) => Promise<SetProblemsRaw> {
  const convex = useConvex();
  return useCallback((variantId, platform) => convex.query(api.listingSync.syncSetProblems, { variantId, platform, omitStillUp: true }), [convex]);
}

/**
 * New on NeonBinder: the latest checklist uploads, grouped by set, read once.
 * It walks the newest cards, so a subscription would re-run on every card
 * added anywhere in the catalog.
 */
export function useNewSets(): NewSetRaw[] | undefined {
  return useReadOnce("new-sets", (query) => query(api.dashboard.newSets, {}), []);
}

/** The base checklists finished at or after `sinceMs`, read once. */
export function useJustCompletedRaw(sinceMs: number): CompletionRaw[] | undefined {
  return useReadOnce(String(sinceMs), (query) => query(api.dashboard.justCompleted, { sinceMs }), []);
}

/** Each set's base checklist as bulbs, read once per set (null: no board for it). */
export function useSetBoards(setIds: readonly string[] | null): Map<string, SetBoardRaw | null> | undefined {
  const key = setIds ? setIds.join("\n") : null;
  return useReadOnce(
    key,
    async (query) => {
      const ids = key ? key.split("\n") : [];
      const boards = await Promise.all(ids.map((setId) => query(api.dashboard.setBoard, { setId })));
      return new Map(ids.map((id, i) => [id, boards[i]]));
    },
    new Map(),
  );
}

/** Each smart binder's checklist count, read once per binder (null: no honest number). */
export function useSmartChecklists(
  binderIds: readonly string[] | null,
): Map<string, SmartChecklistRaw | null> | undefined {
  const key = binderIds ? binderIds.join("\n") : null;
  return useReadOnce(
    key,
    async (query) => {
      const ids = key ? key.split("\n") : [];
      const counts = await Promise.all(ids.map((containerId) => query(api.dashboard.smartChecklist, { containerId })));
      return new Map(ids.map((id, i) => [id, counts[i]]));
    },
    new Map(),
  );
}

/** Each smart binder's could-fit cards, read once per binder (null: no honest answer). */
export function useCouldFit(binderIds: readonly string[] | null): Map<string, CouldFitRaw | null> | undefined {
  const key = binderIds ? binderIds.join("\n") : null;
  return useReadOnce(
    key,
    async (query) => {
      const ids = key ? key.split("\n") : [];
      const answers = await Promise.all(ids.map((containerId) => query(api.dashboard.couldFit, { containerId })));
      return new Map(ids.map((id, i) => [id, answers[i]]));
    },
    new Map(),
  );
}

const NO_INTAKE_RAW: IntakeRaw = {
  needsYou: 0,
  unidentified: 0,
  runs: [],
  sortedThisWeek: 0,
  sortedToday: 0,
  truncated: false,
};

/**
 * What is still in intake, read once on mount. `dayStartMs` is the viewer's
 * own midnight (NEO-853), for the runs sorted today; the server checks it.
 */
export function useIntakeRaw(dayStartMs: number): IntakeRaw | undefined {
  return useReadOnce("intake", (query) => query(api.dashboard.intake, { dayStartMs }), NO_INTAKE_RAW);
}

/** NEO-831: how many in-person sales wait for the seller (capped by the server at 21); `undefined` while loading. */
export function usePendingInPersonCount(): number | undefined {
  return useQuery(api.inPersonSales.pending, {})?.count;
}

const NO_SALES_RAW: SalesRaw = { dealer: false, orders: [], more: false };

/** The sales gate and the orders still to ship, read once on mount. A failed read shows no sales section. */
export function useSalesRaw(): SalesRaw | undefined {
  return useReadOnce("sales", (query) => query(api.dashboard.sales, {}), NO_SALES_RAW);
}

const NO_SALES_TOTALS_RAW: SalesTotalsRaw = {
  today: { cents: 0, orders: 0, more: false },
  week: { cents: 0, orders: 0, more: false },
};

/**
 * NEO-853 — what sold today (from `dayStartMs`, the viewer's own midnight)
 * and in the last 7 days, read once on mount, apart from the sales read so a
 * slow or failed one holds back nothing: a failed read answers zeros, so no
 * sales widget draws.
 */
export function useSalesTotalsRaw(dayStartMs: number): SalesTotalsRaw | undefined {
  return useReadOnce("sales-totals", (query) => query(api.dashboard.salesTotals, { dayStartMs }), NO_SALES_TOTALS_RAW);
}
