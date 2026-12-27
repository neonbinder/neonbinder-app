/**
 * NEO-976 — the shared photo review's limits the web reads too. No server
 * imports, so a component may import it.
 */

/** Photo ids one approve, reject or Undo call may name (`catalogPhotos.ts`). */
export const MAX_REVIEW_PHOTOS_PER_CALL = 50;
