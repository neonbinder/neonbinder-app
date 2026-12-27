/**
 * NEO-976 — the shared photo review's limits the web reads too. No server
 * imports, so a component may import it.
 */

/** Photo ids one approve, reject or Undo call may name (`catalogPhotos.ts`). */
export const MAX_REVIEW_PHOTOS_PER_CALL = 50;

/** The review list's order (NEO-976): checklists with waiting photos first, otherwise as they came. */
export function waitingFirst<T extends { waitingCount: number }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => Number(b.waitingCount > 0) - Number(a.waitingCount > 0));
}
