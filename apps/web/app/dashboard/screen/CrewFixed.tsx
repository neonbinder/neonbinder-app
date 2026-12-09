import { CheckCircleIcon } from "@heroicons/react/24/outline";
import { lazy, Suspense } from "react";
import { Link } from "react-router";
import type { SyncProblemSet } from "../fake-data";
import { MARKETPLACES } from "../dash-labels";
import { askThreadHref, type AskAwaiting, type Crew } from "./crew";

/**
 * A set whose crew report was marked fixed (NEO-720): the Sync that lands the
 * fix, or the crew's reply link. Shared by the dashboard's Sync status and the
 * Sync status tab, so both say it the same way.
 */

/** The checklist's Sync button, with the page API it speaks through: loaded only when a fixed set is on screen. */
const SyncAction = lazy(() => import("./SyncAction"));
/** The one status line and redirect those buttons share, mounted once above the list. */
export const SyncActionHost = lazy(() => import("./SyncAction").then((m) => ({ default: m.SyncActionHost })));

/** The room a Sync button takes, held while its chunk loads so the line doesn't shift when it lands. */
const SYNC_BUTTON_ROOM = "inline-block h-6 w-[4.5rem] shrink-0 max-sm:h-11";

/** What a mount last saw each fixed set await, keyed `${variantId}:${marketplace}`. */
export type FixedLatch = Map<string, { requestId: string; awaiting: AskAwaiting }>;

/**
 * A set whose report the crew marked fixed and that waits on a sync: no new Report, a Sync instead.
 * The hold list is read once, so when the sync lands and the live awaiting state clears, the set would
 * flip back to "Report to our crew" and unmount the Sync under the collector. The latch exists so the
 * Sync button pressed on a fixed set doesn't unmount when that sync lands, so it keeps only
 * `syncToSee` for this mount; any other live state (`stillHeld`) clears it and is shown as is. A
 * reopened request (an open report) still wins over it.
 */
export function fixedOf(
  crew: Crew | null,
  set: Pick<SyncProblemSet, "variantId" | "marketplace">,
  latch: FixedLatch,
): { requestId: string; awaiting: AskAwaiting } | null {
  if (!crew || !set.variantId || crew.openReportOf(set.variantId, set.marketplace)) return null;
  const key = `${set.variantId}:${set.marketplace}`;
  const live = crew.awaitingOf(set.variantId, set.marketplace);
  if (live) {
    if (live.awaiting === "syncToSee") latch.set(key, live);
    else latch.delete(key);
    return live;
  }
  return latch.get(key) ?? null;
}

/**
 * NEO-720 — a report the crew marked fixed that waits on a sync (read from the
 * server's own awaiting state, `crew.awaitingOf`). In place of "Report to our
 * crew": the Sync that lands the fix, or, after a clean sync that still held
 * cards back, the crew desk's own line with the way to reply.
 */
export function FixedByCrew({
  awaiting,
  set,
  variantId,
}: {
  awaiting: { requestId: string; awaiting: AskAwaiting };
  set: Pick<SyncProblemSet, "setLabel" | "marketplace">;
  variantId: string;
}) {
  const market = MARKETPLACES[set.marketplace].name;
  if (awaiting.awaiting === "stillHeld") {
    return (
      <p className="mt-3 text-sm text-ink-2">
        Still held back after your sync.{" "}
        <Link
          to={askThreadHref(awaiting.requestId, "closed")}
          className="rounded-sm font-semibold text-neon-blue-text underline underline-offset-2 hover:no-underline focus-outline"
        >
          Reply to tell the crew.
          <span className="sr-only">
            {" "}
            about {set.setLabel} on {market}
          </span>
        </Link>
      </p>
    );
  }
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
      <p className="flex items-center gap-2 text-sm font-semibold text-neon-green-text">
        <CheckCircleIcon aria-hidden="true" className="size-5 shrink-0" />
        <span>
          Our crew fixed it. Sync to see it land.
          <span className="sr-only">
            {" "}
            {set.setLabel} on {market}
          </span>
        </span>
      </p>
      <Suspense fallback={<span aria-hidden="true" className={SYNC_BUTTON_ROOM} />}>
        <SyncAction variantId={variantId} title={set.setLabel} />
      </Suspense>
    </div>
  );
}
