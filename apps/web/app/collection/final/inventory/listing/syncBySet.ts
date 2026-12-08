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

/** A card waiting for the next sync, with the platform it waits on. */
export interface QueuedRow {
  platform: ListingPlatform;
  card: QueuedSyncCard;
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
  queued: QueuedRow[];
  /** More cards are waiting than the queue names. */
  queuedMore: boolean;
  sets: SetGroup[];
}

/** Whether an outcome had an error: the sync failed, or a card did. */
export function hasError(outcome: PlatformOutcome): boolean {
  return outcome.syncError !== undefined || outcome.cardErrors.length > 0;
}

export function groupBySet(status: SyncStatus): SyncBySet {
  const active: ActiveSync[] = [];
  const queued: QueuedRow[] = [];
  let queuedMore = false;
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
    for (const card of p.queued.cards) queued.push({ platform: p.platform, card });
    if (p.queued.more) queuedMore = true;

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

  queued.sort((a, b) => a.card.changedAt - b.card.changedAt);
  const sets = [...bySet.values()].sort((a, b) => b.lastAt - a.lastAt);
  return { active, queued, queuedMore, sets };
}
