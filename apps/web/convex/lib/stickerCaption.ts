/**
 * NEO-831 — a card's sticker caption: the short line under the price
 * sticker's code, generated "sort of like the title" (Jason, 2026-12-14).
 *
 * The full form is "[Year] [Set] [Insert] [Parallel] [card number] [Last Name]
 * [Print Run]". Each piece is the title's own, never re-derived:
 *  - Year: `inputs.year`.
 *  - Set: `brandedSetName` (respects `manufacturerBrandUnknown`).
 *  - Insert: `inputs.insertName` (already role-gated by the caller).
 *  - Parallel: `inputs.parallelName`, only when `parallelIsRole` is set, so a
 *    Base card has neither (never keyed on a name).
 *  Insert and parallel names always go through the title's plural trim
 *  (`singularPlurals`: its fixed list plus "Autographed" -> "Autograph"; never
 *  the set), then `captionSingular`, which makes every other plural word
 *  singular too (caption only; Jason, 2026-12-14: "we should always drop
 *  plurals from this", "Every plural, caption only").
 *  The parallel says the words it shares with the insert's name once, as the
 *  title does (`parallelAfterInsert`).
 *  - Number: "#" + the card number, the title's number token.
 *  - Last Name: `titleSurnames` joined with the title's " & ".
 *  - Print Run: the title's tokens, "/N" and/or "PR N".
 *
 * Fit to 15 (Jason): while the caption is over 15 characters a piece drops, in
 * this order: 1 year, 2 set, 3 card number, 4 last name, 5 insert, 6 parallel,
 * 7 print run. It never drops below 2 pieces ("a numbered parallel at least
 * having "Gold /50" and a base card having at least "38 Griffey" (the # should
 * be there if it fits, if not it can be silently dropped)"). Before each drop
 * the "#" goes on its own when that brings the caption to 15 or less, and at
 * the 2-piece floor a caption still over 15 loses its "#".
 *
 * Pure and browser-safe: no Convex imports.
 */

import {
  brandedSetName,
  singularPlurals,
  titleSurnames,
  unnumberedPrintRunText,
  type ListingCardInputs,
} from "../features/generateListing";
import { parallelAfterInsert } from "../listingShortName";

/** The longest caption a save may keep: Tidy Up and the dealer override refuse more (Jason: "do not allow any saves over 20"). */
export const STICKER_CAPTION_MAX = 20;
/** What a generated caption is fitted to; over it the caption is blue. */
export const STICKER_CAPTION_FIT = 15;
/** The fewest pieces a caption keeps. */
export const STICKER_CAPTION_MIN_PIECES = 2;

/** `clean` up to 15 characters, `check` (blue) 16 to 20, `fix` (pink) over 20. */
export type StickerCaptionLevel = "clean" | "check" | "fix";

type PieceKey = "year" | "set" | "insert" | "parallel" | "number" | "name" | "run";

/** Where each piece reads in the caption, left to right. */
const READING_ORDER: readonly PieceKey[] = ["year", "set", "insert", "parallel", "number", "name", "run"];
/** The order pieces are given up while the caption is over 15. */
const DROP_ORDER: readonly PieceKey[] = ["year", "set", "number", "name", "insert", "parallel", "run"];

/** A caption's level, read live from its text. */
export function captionLevel(text: string): StickerCaptionLevel {
  const length = text.length;
  if (length > STICKER_CAPTION_MAX) return "fix";
  if (length > STICKER_CAPTION_FIT) return "check";
  return "clean";
}

/**
 * Words that only look plural, and the plurals that are not "drop the s". One
 * place for every exception to `captionSingular`; all lower case.
 */
const SINGULAR_KEEP: ReadonlySet<string> = new Set([
  "class", "plus", "series", "species", "bonus", "chaos", "cosmos", "canvas", "atlas", "lens",
  "christmas", "texas", "kansas", "vegas", "dallas",
]);
/** Plurals whose singular is not found by the suffix rules. */
const SINGULAR_IRREGULAR: ReadonlyMap<string, string> = new Map([
  ["heroes", "hero"],
  ["echoes", "echo"],
  ["potatoes", "potato"],
  ["tomatoes", "tomato"],
]);
/** "-ies" plurals whose singular keeps the "ie" ("Rookies" -> "Rookie", not "Rooky"). */
const SINGULAR_IE: ReadonlySet<string> = new Set([
  "rookies", "cookies", "zombies", "movies", "hippies", "brownies", "goalies", "newbies", "selfies", "hoodies",
]);
/** Endings that take "es" as their plural ("Patches" -> "Patch"). */
const SINGULAR_ES = /(?:ch|sh|x|z|ss)es$/;
/** Endings that are never a plural "s" ("Class", "Bonus", "Axis"). */
const NOT_PLURAL = /(?:ss|us|is)$/;
/** The shortest word that can be a plural; "Gs" and "Ads" stay. */
const SINGULAR_MIN_LENGTH = 4;

function singularWordOf(word: string): string {
  const lower = word.toLowerCase();
  // A digit ("90s") or a possessive ("Rookie's") is not a plural word.
  if (/[\p{N}'’]/u.test(word) || SINGULAR_KEEP.has(lower)) return word;
  const irregular = SINGULAR_IRREGULAR.get(lower);
  if (irregular) return word === word.toUpperCase() ? irregular.toUpperCase() : word[0] + irregular.slice(1);
  if (word.length < SINGULAR_MIN_LENGTH || !lower.endsWith("s") || NOT_PLURAL.test(lower)) return word;
  if (lower.endsWith("ies") && !SINGULAR_IE.has(lower)) {
    return `${word.slice(0, -3)}${word === word.toUpperCase() ? "Y" : "y"}`;
  }
  return SINGULAR_ES.test(lower) ? word.slice(0, -2) : word.slice(0, -1);
}

/**
 * An insert's or parallel's name with every plural word singular: the title's
 * fixed list first (`singularPlurals`), then every other word by suffix. The
 * caption's own rule; the title's trim list is not changed by it.
 */
export function captionSingular(text: string): string {
  return singularPlurals(text).replace(/[\p{L}\p{N}'’]+/gu, singularWordOf);
}

/** Every piece the card has, as the title says it. */
function piecesOf(inputs: ListingCardInputs): Partial<Record<PieceKey, string>> {
  const pieces: Partial<Record<PieceKey, string>> = {};
  const year = inputs.year?.trim();
  if (year) pieces.year = year;
  const set = brandedSetName(inputs);
  if (set) pieces.set = set;
  const insert = inputs.insertName?.trim();
  if (insert) pieces.insert = captionSingular(insert);
  const parallel = inputs.parallelName?.trim();
  if (inputs.parallelIsRole && parallel) {
    // The title's own rule: the leading words the insert already says are said once.
    const said = parallelAfterInsert(parallel, insert);
    if (said) pieces.parallel = captionSingular(said);
  }
  const number = inputs.cardNumber?.trim();
  if (number) pieces.number = number;
  const surnames = titleSurnames(inputs).filter(Boolean).join(" & ");
  if (surnames) pieces.name = surnames;
  const run: string[] = [];
  if (inputs.printRun) run.push(`/${inputs.printRun}`);
  if (inputs.unnumberedPrintRun) run.push(unnumberedPrintRunText(inputs.unnumberedPrintRun));
  if (run.length > 0) pieces.run = run.join(" ");
  return pieces;
}

function render(
  pieces: Partial<Record<PieceKey, string>>,
  kept: ReadonlySet<PieceKey>,
  hash: boolean,
): string {
  return READING_ORDER.filter((key) => kept.has(key))
    .map((key) => (key === "number" && hash ? `#${pieces[key]}` : pieces[key]))
    .join(" ");
}

/** A generated caption and the level it is graded at, read live and never stored. */
export type StickerCaptionResult = { caption: string; level: StickerCaptionLevel };

/**
 * The caption a card prints under its code, fitted to 15 characters where the
 * pieces allow, and its level. The caption may come out over 15 (blue) or over
 * 20 (pink) when the 2-piece floor holds pieces that long; the caller decides
 * what to do with it. Empty only when the card has no piece at all.
 *
 * Rule 3 (Jason, 2026-12-14: "If insert/parallel + name is too long then use
 * number + name and leave blue if that fits"): when the two pieces left are an
 * insert or parallel name and the last name, and they come to more than 15, the
 * caption is "#<number> <last name>" instead (the "#" dropping silently if it
 * must), provided that comes to 15 or under, and it is graded blue (`check`) so
 * the operator is told the caption left the insert out. Otherwise the
 * insert/parallel result stands, graded by its length. The level is derived
 * here, from the card's data, every time it is asked for; no flag is stored.
 *
 * Rule 5 (Jason, 2026-12-14: "insert + parallel counts as 2 data elements"):
 * insert + parallel is a valid two-piece stop, with no fallback; Rule 3 stays
 * for insert/parallel + last name only.
 */
export function stickerCaptionResult(inputs: ListingCardInputs): StickerCaptionResult {
  const pieces = piecesOf(inputs);
  const kept = new Set<PieceKey>(READING_ORDER.filter((key) => pieces[key] !== undefined));
  for (;;) {
    if (render(pieces, kept, true).length <= STICKER_CAPTION_FIT) {
      const caption = render(pieces, kept, true);
      return { caption, level: captionLevel(caption) };
    }
    // Before each drop, the "#" alone, if that is enough.
    if (render(pieces, kept, false).length <= STICKER_CAPTION_FIT) {
      const caption = render(pieces, kept, false);
      return { caption, level: captionLevel(caption) };
    }
    const next = DROP_ORDER.find((key) => kept.has(key));
    if (next === undefined || kept.size <= STICKER_CAPTION_MIN_PIECES) {
      // At the floor, a caption still over 15 loses its "#", silently.
      const floor = render(pieces, kept, false);
      const insertOrParallel = kept.has("insert") || kept.has("parallel");
      if (
        kept.size === STICKER_CAPTION_MIN_PIECES &&
        insertOrParallel &&
        kept.has("name") &&
        pieces.number !== undefined
      ) {
        const byNumber = new Set<PieceKey>(["number", "name"]);
        for (const hash of [true, false]) {
          const caption = render(pieces, byNumber, hash);
          if (caption.length <= STICKER_CAPTION_FIT) return { caption, level: "check" };
        }
      }
      return { caption: floor, level: captionLevel(floor) };
    }
    kept.delete(next);
  }
}

/** The caption alone, for callers that grade it by length. */
export function stickerCaptionFor(inputs: ListingCardInputs): string {
  return stickerCaptionResult(inputs).caption;
}

/**
 * The level a STORED caption shows: the generator's own grade when the stored
 * text is what the generator makes for the card today (so a number-and-name
 * caption stays blue), otherwise its length (a hand edit).
 */
export function gradedCaptionLevel(stored: string, generated: StickerCaptionResult): StickerCaptionLevel {
  return stored === generated.caption ? generated.level : captionLevel(stored);
}

/** Why a caption is refused, or its normalised text. */
export type StickerCaptionCheck = { ok: true; caption: string } | { ok: false; reason: string };

/**
 * A typed caption as a save keeps it: whitespace squashed to single spaces and
 * trimmed. Refused when blank, when it holds a control or hidden character
 * (`\p{Cc}\p{Cf}\p{Zl}\p{Zp}`, the set a title is checked against, but after
 * the whitespace squash so a tab or a line break is a space, not a refusal),
 * or when it is over 20 characters.
 */
export function normalizeStickerCaption(raw: string): StickerCaptionCheck {
  const caption = raw.replace(/\s+/g, " ").trim();
  if (!caption) return { ok: false, reason: "Caption can't be blank." };
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(caption)) {
    return { ok: false, reason: "A caption is one line, with no control or hidden characters." };
  }
  if (caption.length > STICKER_CAPTION_MAX) {
    return {
      ok: false,
      reason: `Caption is ${caption.length} characters; the limit is ${STICKER_CAPTION_MAX}.`,
    };
  }
  return { ok: true, caption };
}
