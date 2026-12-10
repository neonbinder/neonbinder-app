import { isReportableSyncReason, isTabHeldSyncReason, tabHeldBackOf } from "@/lib/collection/sync-report";
import type {
  ListingPlatform,
  PlatformSyncStatus,
  QueuedSyncCard,
  QueuedSyncSet,
  SyncProblem,
  SyncSetResult,
  SyncStatus,
  SyncStep,
  VariantId,
} from "../../data/types";
import { PLATFORM_NAME } from "./copy";

/**
 * NEO-759 — the Sync status screen's reading of the real `SyncStatus`
 * (`./SyncStatusScreen`): the same data the platform-first view draws,
 * turned around so a set is the heading and each platform is a line under it.
 * Pure, and takes the real shape: the real tab hands the screen
 * `useSyncStatus()`, the demo hands it fake data in the same shape.
 *
 * What this screen says, in Jason's words (2026-12-08):
 * - active and queued syncs at the top;
 * - organised by set, then each platform, and whether it went through or had
 *   an error;
 * - the count of cards listed per platform per set, and any errors.
 *
 * Jason, 2026-12-10: "sync status should show the status of the sync right?
 * Right now the sync status page shows green checkmarks but the sync wasn't
 * successful." And on which holds count: "The same rules as everything else.
 * If it is an NB decision, ie missing price, price to low, etc then it does not
 * show up. However if it is an error of any sort, including May be on MySlabs
 * then it does". So a card an NB decision holds back (no price, a price out of
 * range, no condition, no photo, setup unfinished, a graded copy) is not an
 * error and is not shown at all: no "held back", no "skipped", no
 * below-minimum notice, and the set keeps its green check. A hold that is an
 * error but no reportable one (MySlabs' "may be listed") shows as held back,
 * with each card (`isTabHeldSyncReason`).
 */

/**
 * An error is a held-back reason only the crew can fix (`isReportableSyncReason`,
 * `lib/collection/sync-report`: the dashboard's own rule) or a sync that failed.
 * Every other reason is an NB decision (left out) or a hold shown as held back
 * (`heldOf`). The server sends a set's errors alone (`errors`); read off
 * `problems` for one that doesn't.
 */
export function errorsOf(set: Pick<SyncSetResult, "problems" | "errors">): SyncProblem[] {
  return set.errors ?? set.problems.filter((problem) => isReportableSyncReason(problem.reason));
}

/** How many errors a set has in all: the server's count, never fewer than are in hand. */
export function errorsTotalOf(set: Pick<SyncSetResult, "problems" | "errors" | "errorsTotal">): number {
  return Math.max(set.errorsTotal ?? 0, errorsOf(set).length);
}

/** Cards listed now on a platform: the server's own total, else what the sets in hand add up to. */
export function listedTotalOf(p: Pick<PlatformSyncStatus, "listedTotal" | "sets">): number {
  return p.listedTotal ?? p.sets.reduce((n, set) => n + (set.counts?.listed ?? 0), 0);
}

/**
 * The cards a set's last run held back that the tab shows (`isTabHeldSyncReason`:
 * an error-type hold that is not a reportable one), as many as the server named:
 * its own `held`, else read off `problems`.
 */
export function heldOf(set: Pick<SyncSetResult, "problems" | "held">): SyncProblem[] {
  return set.held ?? set.problems.filter((p) => p.cardId !== undefined && isTabHeldSyncReason(p.reason));
}

/**
 * How many cards a set holds back that the tab shows, in all: the server's own
 * count, else the same rule over `problems`; never fewer than are in hand. An NB
 * decision (no price, a price out of range, no photo, ...) is not counted.
 */
export function heldTotalOf(set: Pick<SyncSetResult, "problems" | "held" | "heldBack">): number {
  return Math.max(set.heldBack ?? tabHeldBackOf(set.problems), heldOf(set).length);
}

/** A sync going on now, on one platform. */
export interface ActiveSync {
  platform: ListingPlatform;
  setLabel: string;
  variantId?: VariantId;
  startedAt: number;
  steps: SyncStep[];
}

/**
 * What waits for the next sync in one set on one platform. `count` is the
 * server's own number for it: the queue list is a window, so it can't be
 * added up from `cards`.
 */
export interface QueuedSet extends QueuedSyncSet {
  platform: ListingPlatform;
}

/**
 * One platform's queue by set: the server's own grouping, else the cards in
 * hand grouped by their set (each set's count is then the cards it has here).
 */
export function queuedSetsOf(p: Pick<PlatformSyncStatus, "platform" | "queued" | "queuedSets">): QueuedSet[] {
  if (p.queuedSets) return p.queuedSets.map((set) => ({ ...set, platform: p.platform }));
  const bySet = new Map<VariantId, QueuedSyncCard[]>();
  for (const card of p.queued.cards) bySet.set(card.variantId, [...(bySet.get(card.variantId) ?? []), card]);
  return [...bySet.values()].map((cards) => ({
    platform: p.platform,
    variantId: cards[0].variantId,
    setLabel: cards[0].setLabel,
    count: cards.length,
    oldestAt: Math.min(...cards.map((card) => card.changedAt)),
    ...(cards.length < QUEUE_SET_LINE_FROM ? { cards } : {}),
  }));
}

/** Every platform's queue by set. */
export function queueOf(status: SyncStatus): QueuedSet[] {
  return status.platforms.flatMap(queuedSetsOf);
}

/** The server's queue window was cut on some platform, so its count is "at least". */
export function queueIsCut(status: SyncStatus): boolean {
  return status.platforms.some((p) => p.queued.more);
}

/** A queue this size or bigger is one line for its set; smaller, every card gets its own line. */
export const QUEUE_SET_LINE_FROM = 5;

/** One line of the queue: a single card, or a whole set on one platform. */
export type QueueLine =
  | { kind: "card"; platform: ListingPlatform; card: QueuedSyncCard }
  | { kind: "set"; platform: ListingPlatform; set: QueuedSet };

/**
 * The queue's lines, oldest first (Jason, 2026-12-08: "show all the cards if
 * the count is less than 5, otherwise just show the Set info").
 */
export function queueLines(queuedSets: ReadonlyArray<QueuedSet>): QueueLine[] {
  const lines: Array<{ at: number; line: QueueLine }> = [];
  for (const set of queuedSets) {
    if (set.count <= 0) continue;
    if (set.count < QUEUE_SET_LINE_FROM && set.cards !== undefined) {
      for (const card of set.cards) lines.push({ at: card.changedAt, line: { kind: "card", platform: set.platform, card } });
    } else {
      lines.push({ at: set.oldestAt, line: { kind: "set", platform: set.platform, set } });
    }
  }
  return lines.sort((a, b) => a.at - b.at).map((l) => l.line);
}

/** Cards waiting in all, for the queue's heading. */
export function queuedCardCount(queuedSets: ReadonlyArray<QueuedSet>): number {
  return queuedSets.reduce((n, set) => n + Math.max(0, set.count), 0);
}

/** One platform's last result for one set. */
export interface PlatformOutcome {
  platform: ListingPlatform;
  /** Cards listed after the last run; `null` when the run never got that far. */
  listed: number | null;
  /** When it ran (ms). */
  at?: number;
  /** The whole sync failed: NB's sentence for it. */
  syncError?: string;
  /** Cards that failed to list, in the order the server sent them. Never a card that doesn't qualify. */
  cardErrors: SyncProblem[];
  /** How many errors the set has in all; more than `cardErrors` when the server named only some. */
  cardErrorsTotal: number;
  /** Cards held back that show as held back (an error-type hold, no reportable one), in the order the server sent them. */
  held: SyncProblem[];
  /** How many cards the set holds back in all that show as held back; more than `held` when the server named only some. */
  heldTotal: number;
}

/** One set and how each platform's last sync of it went. */
export interface SetGroup {
  variantId: VariantId;
  setLabel: string;
  /** The newest of its platforms' runs (ms): sets sort on it, newest first. */
  lastAt: number;
  /** In the platforms' own order. */
  outcomes: PlatformOutcome[];
}

export interface SyncBySet {
  active: ActiveSync[];
  sets: SetGroup[];
}

/** Whether an outcome had an error: the sync failed, or a card did. */
export function hasError(outcome: PlatformOutcome): boolean {
  return outcome.syncError !== undefined || outcome.cardErrors.length > 0;
}

export function groupBySet(status: SyncStatus): SyncBySet {
  const active: ActiveSync[] = [];
  const bySet = new Map<VariantId, SetGroup>();

  for (const p of status.platforms) {
    if (p.running) {
      active.push({
        platform: p.platform,
        setLabel: p.running.setLabel ?? "a set",
        ...(p.running.variantId !== undefined ? { variantId: p.running.variantId } : {}),
        startedAt: p.running.startedAt,
        steps: p.running.steps ?? [],
      });
    }

    for (const set of p.sets) {
      // The set syncing now is drawn under "Syncing now"; nothing says it twice.
      if (set.status === "running") continue;
      const at = set.lastRunAt ?? set.lastSuccessAt;
      // Never ran: there is no result to report.
      if (at === undefined) continue;
      const failed = set.status === "error";
      const outcome: PlatformOutcome = {
        platform: p.platform,
        listed: failed ? null : (set.counts?.listed ?? null),
        at,
        ...(failed ? { syncError: set.lastError?.trim() || `${PLATFORM_NAME[p.platform]} didn't answer` } : {}),
        cardErrors: errorsOf(set),
        cardErrorsTotal: errorsTotalOf(set),
        held: heldOf(set),
        heldTotal: heldTotalOf(set),
      };
      const group = bySet.get(set.variantId);
      if (group) {
        group.outcomes.push(outcome);
        group.lastAt = Math.max(group.lastAt, at);
      } else {
        bySet.set(set.variantId, { variantId: set.variantId, setLabel: set.setLabel, lastAt: at, outcomes: [outcome] });
      }
    }
  }

  const sets = [...bySet.values()].sort((a, b) => b.lastAt - a.lastAt);
  return { active, sets };
}
