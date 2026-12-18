/**
 * NEO-856 — `buildCardRowForInsert` for a test that has no interest in the
 * sticker caption's words.
 *
 * The real function takes the caption words as a REQUIRED fourth argument, so a
 * production caller that forgets them is a type error. About ninety test calls
 * only read the row's title, features or attention, so they take an empty table
 * here (nothing abbreviated, nothing droppable, no short names) instead of
 * repeating it. A test about the words passes its own.
 *
 * Lives under lib/ rather than convex/ so it is never deployed as a module.
 */

import { buildCardRowForInsert as build } from "../../convex/cardRowCreate";
import { NO_CAPTION_WORDS } from "../../convex/lib/stickerCaption";

type BuildArgs = Parameters<typeof build>;

export function buildCardRowForInsert(
  card: BuildArgs[0],
  set: BuildArgs[1],
  now: BuildArgs[2],
  captionWords: BuildArgs[3] = NO_CAPTION_WORDS,
): ReturnType<typeof build> {
  return build(card, set, now, captionWords);
}
