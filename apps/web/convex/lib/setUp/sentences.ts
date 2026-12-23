/**
 * NEO-940 — sentences that used to live in the screens' .tsx files, held here
 * (verbatim) so `convex/` can say them too. `CardChecklist` and
 * `ParallelBuildPanel` re-export them under the names their importers know.
 */

/**
 * NEO-255 — the streamed batch never turned up in full.
 *
 * The auto-keep path commits WITHOUT the operator seeing the cards, so it may
 * only ever commit a batch it has all of. If the subscription has not caught
 * up with the count the action reported, nothing is saved and the operator is
 * told to try again — the one thing that must not happen is committing a
 * partial checklist over a real set. It is also what the two-marketplace
 * dialog shows when its Confirm gives up waiting for the same thing.
 *
 * ROWS only. A batch whose rows all arrived but whose TEAMS did not is not a
 * partial checklist and is not this message — see `TEAMS_LATE_NOTICE`.
 */
export const SOLO_STREAM_TIMEOUT_MESSAGE =
  "The fetched cards did not arrive — nothing was saved. Run the sync again.";

export const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

/**
 * "Blocked — {reason}". A block that fired partway through removing the old
 * cards says so, because the parallel is now short of cards:
 * "Blocked — {reason}, after 40 old cards were removed — build it again".
 * This clause is the ONLY "build it again" on that line: the server's
 * partial-wipe reason (`BLOCKED_CHANGED_MID_BUILD`) carries neither the
 * instruction nor its own "cleared", and it is only ever sent with a
 * `deletedCount` above zero.
 */
export function blockedText(reason?: string, deleted?: number): string {
  const base = reason ? `Blocked — ${reason}` : "Blocked";
  if (!deleted) return base;
  return `${base}, after ${plural(deleted, "old card was", "old cards were")} removed — build it again`;
}

export function failedText(message: string): string {
  return `Failed — ${message}`;
}
