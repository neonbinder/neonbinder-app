import type {
  ListingPlatform,
  ListingProblemReason,
  QueuedSyncCard,
  SyncProblem,
  SyncStatus,
  SyncStep,
  VariantId,
} from "../../data/types";
import { PLATFORM_NAME } from "./copy";

/**
 * NEO-759 — the Sync status proposal's reading of the real `SyncStatus`
 * (`./SyncStatusProposal`): the same data the platform-first screen draws,
 * turned around so a set is the heading and each platform is a line under it.
 * Pure, and takes the real shape, so the real tab adopts the screen by handing
 * it `useSyncStatus()` and nothing else changes.
 *
 * What this screen says, in Jason's words (2026-12-08):
 * - active and queued syncs at the top;
 * - organised by set, then each platform, and whether it went through or had
 *   an error;
 * - the count of cards listed per platform per set, and any errors. A card
 *   that does not meet the criteria for listing is not an error and is not
 *   shown at all: no "held back", no "skipped", no below-minimum notice.
 */

/**
 * The held-back reasons the proposal shows as errors: the two Jason named
 * (the marketplace turned the card down; a league the card lacks, which only
 * the crew sets). Every other reason is a card that does not meet the criteria
 * for listing, and is left out. Which of the rest are errors too is open
 * (see the report); this is the one place that decision lives.
 */
export const ERROR_REASONS: ReadonlySet<ListingProblemReason> = new Set<ListingProblemReason>(["rejected", "noLeague"]);

/** Whether a problem is an error the seller sees (and can escalate), rather than a card that simply doesn't qualify. */
export function isErrorProblem(problem: Pick<SyncProblem, "reason">): boolean {
  return ERROR_REASONS.has(problem.reason);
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
 * server's own number for it: the queue list is capped (100 cards a platform,
 * 30 named), so it can't be added up from `cards`.
 */
export interface QueuedSet {
  variantId: VariantId;
  setLabel: string;
  platform: ListingPlatform;
  count: number;
  /** When the oldest queued card changed (ms). */
  oldestAt: number;
  /** The cards themselves; only a small queue is listed card by card, so a big one may leave them out. */
  cards?: QueuedSyncCard[];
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
        cardErrors: set.problems.filter(isErrorProblem),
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
