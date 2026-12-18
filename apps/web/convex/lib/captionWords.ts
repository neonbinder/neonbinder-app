/**
 * NEO-856 — the sticker caption's word table, the pure half: the bounds, the
 * refusals and the keys. The one writer (`captionWords.ts`) and the admin
 * screen's checks share these, so the text a refusal says is one string.
 *
 * Jason: "I would suggest we build a table in the admin section that holds
 * these accepted abbreviations for captions and only use those." Global, like
 * `attributeTags`: no sport, set or owner key.
 *
 * Pure: no Convex imports, no env reads.
 */

import { captionWordKey } from "./stickerCaption";

export { captionWordKey };

/** The most rows the table holds; a save past it is refused. */
export const MAX_CAPTION_WORDS = 200;
/** The longest name (an abbreviation's or a droppable word's). */
export const CAPTION_WORD_NAME_MAX = 60;
/** The longest short text: what a caption has room for. */
export const CAPTION_WORD_SHORT_MAX = 15;

export type CaptionWordKind = "abbreviation" | "player" | "droppable";

/** Control characters, hidden format characters and the Unicode line separators. */
const HIDDEN_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

const KIND_LABEL: Record<CaptionWordKind, string> = {
  abbreviation: "abbreviation",
  player: "short name",
  droppable: "droppable word",
};

/** How a row of `kind` is named in a refusal. */
export function captionWordKindLabel(kind: CaptionWordKind): string {
  return KIND_LABEL[kind];
}

/** Why `raw` cannot be a name, or the name as stored (trimmed). */
export function normalizeCaptionWordName(
  raw: string,
  what: string,
): { ok: true; name: string } | { ok: false; message: string } {
  const name = raw.trim();
  if (name.length === 0) return { ok: false, message: `${capitalise(what)} can't be blank.` };
  if (HIDDEN_CHARS.test(name)) {
    return { ok: false, message: `${capitalise(what)} can't hold line breaks or control characters.` };
  }
  if (name.length > CAPTION_WORD_NAME_MAX) {
    return { ok: false, message: `${capitalise(what)} is at most ${CAPTION_WORD_NAME_MAX} characters.` };
  }
  return { ok: true, name };
}

/** Why `raw` cannot be a caption's short text, or the text as stored (trimmed). */
export function normalizeCaptionShort(
  raw: string,
): { ok: true; short: string } | { ok: false; message: string } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { ok: false, message: "The short text can't be blank." };
  if (HIDDEN_CHARS.test(trimmed)) {
    return { ok: false, message: "The short text can't hold line breaks or control characters." };
  }
  // A run of spaces is one space, as a caption says it.
  const short = trimmed.replace(/\s+/g, " ");
  if (short.length > CAPTION_WORD_SHORT_MAX) {
    return { ok: false, message: `The short text is at most ${CAPTION_WORD_SHORT_MAX} characters.` };
  }
  return { ok: true, short };
}

/** The short text must be shorter than what it stands for, or it shortens nothing. */
export function shortNotShorterProblem(short: string, name: string): string | null {
  return short.length >= name.length
    ? `"${short}" isn't shorter than "${name}", so it wouldn't shorten anything.`
    : null;
}

/** A droppable entry is one word. */
export function droppableOneWordProblem(name: string): string | null {
  return /\s/.test(name) ? "A droppable word is one word, with no spaces." : null;
}

/** The refusal when another row of the kind already holds the key. */
export function keyHeldMessage(kind: CaptionWordKind, heldName: string): string {
  return `There is already ${kind === "abbreviation" ? "an" : "a"} ${captionWordKindLabel(kind)} for "${heldName}".`;
}

export const CAPTION_WORDS_FULL_MESSAGE = `There are already ${MAX_CAPTION_WORDS} caption words. Remove one before adding another.`;
export const CAPTION_WORD_UNKNOWN_PLAYER_MESSAGE = "That player isn't in NeonBinder any more. Refresh and try again.";
export const CAPTION_WORD_WRONG_KIND_MESSAGE = "That word is in a different list. Refresh and try again.";
export const CAPTION_WORD_GONE_MESSAGE = "That word is gone. Refresh and try again.";

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
