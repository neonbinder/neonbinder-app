/**
 * NEO-341 — has the client SEEN the end of a checklist fetch?
 *
 * `fetchCardChecklist` publishes its candidates to `checklistCandidates`, then
 * patches BSC teams onto them in chunks through `ctx.runMutation`. A Convex
 * action's promise resolves on the action's own response, not when the
 * client's subscription has caught up with those writes — so a screen that
 * unlocks on the promise can commit the last chunk's cards without their
 * teams (and the entity-review wizard never sees those teams).
 *
 * The server writes a row `pending` only while a team lookup is outstanding
 * for it (every other row lands `ready`), so the subscription itself carries
 * the marker: this run's whole batch is present and every row is `ready`.
 * Both commit paths wait on it — the pairing dialog's Confirm and the
 * one-marketplace auto-keep.
 */

/** The parts of `getReadyCandidates`' value this reads. */
export type StreamedBatchView = {
  batchId?: string;
  total: number;
  ready: number;
  cards: readonly unknown[];
};

/** What the run knows once its fetch has resolved. */
export type StreamedBatchTarget = {
  /** `fetchCardChecklist`'s own count of the rows it published. */
  candidateCount: number;
  /**
   * The batch the subscription showed BEFORE the call. A view still showing
   * it is a stale snapshot from before this run's clear, however its counts
   * look. `undefined` means there was no batch to confuse it with.
   */
  previousBatchId: string | undefined;
};

export function streamedBatchSettled(
  live: StreamedBatchView | undefined,
  target: StreamedBatchTarget,
): boolean {
  if (!live) return false;
  if (
    target.previousBatchId !== undefined &&
    live.batchId === target.previousBatchId
  ) {
    return false;
  }
  return (
    live.total === target.candidateCount &&
    live.cards.length === live.total &&
    live.ready === live.total
  );
}

/**
 * NEO-333 — what the fetch says it published: how many candidates, in which
 * batch, and the batch's `ready` count after its last team write. See
 * `fetchCardChecklist`'s `readyAfterTeams`.
 */
export type StreamFence = {
  count: number;
  batchId?: string;
  readyAfterTeams?: number;
};

type LiveBatch = {
  batchId?: string;
  total: number;
  ready: number;
  cards: readonly unknown[];
};

/**
 * NEO-333 — has every ROW this run's fetch wrote reached the subscription?
 *
 * The batch must be THIS run's: named by the fence when the server sent one,
 * otherwise merely different from the one on screen before Sync (an abandoned
 * run's rows, same count, must never pass for this one's). Every row must be
 * there. A run whose rows never get here saves nothing
 * (`SOLO_STREAM_TIMEOUT_MESSAGE`).
 */
export function streamRowsArrived(
  live: LiveBatch,
  fence: StreamFence,
  previousBatchId: string | undefined,
): boolean {
  if (live.batchId === undefined) return false;
  if (fence.batchId !== undefined) {
    if (live.batchId !== fence.batchId) return false;
  } else if (live.batchId === previousBatchId) {
    return false;
  }
  return live.total === fence.count && live.cards.length === fence.count;
}

/**
 * NEO-333 + NEO-330 / NEO-341 — have the TEAMS this run's fetch owes reached
 * the subscription? Two conditions, both on the LIVE value:
 *
 *  - `ready` has reached the server's own post-lookup count
 *    (`readyAfterTeams`, NEO-333), so the subscription is at or past the last
 *    team write the action made before it returned.
 *  - Every row is `ready` (`streamedBatchSettled`). The server writes a row
 *    `pending` only while a BSC team lookup it is owed is outstanding
 *    (`teamPending`, `initialCandidateStatus`), so `ready === total` cannot
 *    be held back by a row that never needed one; what it adds over the fence
 *    is a lookup the action's own count could not include — the one retry
 *    `resolveCandidateTeams` schedules for a row the paged write had not
 *    reached yet, which can land after the action returned. It is also the
 *    whole signal when the server sent no fence (a server older than this
 *    client, in the deploy window).
 *
 * The fence alone would pass that retried row without its team. Callers bound
 * the wait (`awaitStreamedBatch`, `SOLO_STREAM_TIMEOUT_MS`): teams that never
 * land end it with `teamsLate`, never a hang.
 */
export function streamTeamsLanded(live: LiveBatch, fence: StreamFence): boolean {
  return (
    live.ready >= (fence.readyAfterTeams ?? 0) &&
    streamedBatchSettled(live, {
      candidateCount: fence.count,
      previousBatchId: undefined,
    })
  );
}

/**
 * NEO-333 + NEO-341 — has the candidate subscription caught up with
 * everything the fetch wrote, teams included? THIS run's whole batch
 * (`streamRowsArrived`) with every team it is owed (`streamTeamsLanded`).
 * The one gate both commit paths wait on: the auto-keep before it commits,
 * the dialog's Confirm through `streamSettled`.
 */
export function streamHasCaughtUp(
  live: LiveBatch,
  fence: StreamFence,
  previousBatchId: string | undefined,
): boolean {
  return (
    streamRowsArrived(live, fence, previousBatchId) &&
    streamTeamsLanded(live, fence)
  );
}
