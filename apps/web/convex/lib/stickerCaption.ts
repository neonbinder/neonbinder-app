/**
 * NEO-831 / NEO-855 — a card's sticker caption: the short line under the price
 * sticker's code, generated "sort of like the title" (Jason, 2026-12-14).
 *
 * The full form is "[Year] [Set] [Variant levels] [card number] [Last Name]
 * [Print Run]". Each piece is the title's own, never re-derived:
 *  - Year: `inputs.year`.
 *  - Set: `brandedSetName` (respects `manufacturerBrandUnknown`).
 *  - Variant levels: every level the title names from the card's rows
 *    (`effectiveLevels`, without the features' snapshot name), top level
 *    first, whatever the variant type is called. Jason, 2026-12-16:
 *    "There should be no difference between varaints." A Base level is not
 *    said. A level says the leading words it shares with the one above it
 *    once, as the title does (`parallelAfterInsert`), and every plural word is
 *    singular (`captionSingular`; caption only, never the set).
 *  - Number: "#" + the card number, the title's number token.
 *  - Last Name: `titleSurnames` joined with the title's " & ".
 *  - Print Run: the title's tokens, "/N" and/or "PR N".
 *
 * Fit to 15 (Jason): while the caption is over 15 characters a piece drops, in
 * this order: year, set, card number, last name, the variant levels from the
 * top one down, print run. It never drops below 2 pieces. Before each drop the
 * "#" goes on its own when that brings the caption to 15 or less, and at the
 * 2-piece floor a caption still over 15 loses its "#".
 *
 * The fallbacks (Jason, 2026-12-16: "if those drops all fail the last option
 * was # Name"): when the drops leave a caption over 20, these are tried in
 * order and the first that comes to 20 or less stands, always blue:
 *  1. the card number and last name;
 *  2. the same with the spaces inside each last name closed up
 *     ("MontesDeOca"); a card name is never closed up, so that card skips it;
 *  3. an autographed card with exactly two players of its own, "#<number> Dual
 *     AU" (Jason: `yes "#CS-AJ-BB Dual AU" works for captions`);
 *  4. every variant level in full, then the number ("Insert Parallel #N");
 *  5. the last variant level in full, then the number;
 *  6. step 4 without the droppable words (`STICKER_CAPTION_DROPPABLE_WORDS`);
 *  7. step 5 without the droppable words (6 and 7 are skipped when a level
 *     would lose its whole name: "Gold" alone would name the wrong card);
 *  8. the card number alone.
 * A serial-numbered card says its "/N" last in every one of them, and a step it
 * does not fit in fails (Jason, 2026-12-16: "Serial Number should always stay
 * ... I would rather "#PTP-26 /10" over "Black #PTP-26""). An unnumbered "PR N"
 * is not on the card, so the fallbacks leave it out.
 * From step 2 on the "#" goes only to reach 20. A card with no number has none
 * of these. The names or levels left out make the caption blue.
 *
 * Pure and browser-safe: no Convex imports.
 */

import {
  brandedSetName,
  effectiveLevels,
  isAutographed,
  singularPlurals,
  titleSubjectParts,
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

/**
 * Words a caption may leave out of a variant level when the full level will not
 * fit (NEO-863; Jason: "a list of droppable words, Dual would be on that list ...
 * We can add to that list over time"). Whole words, any case, matched after
 * `captionSingular` ("Refractors" is "Refractor"). Level pieces only, never the
 * set or a name. One input, so an admin table can replace it later (NEO-856).
 */
export const STICKER_CAPTION_DROPPABLE_WORDS: readonly string[] = ["Dual", "Refractor"];

/** `clean` up to 15 characters, `check` (blue) 16 to 20, `fix` (pink) over 20. */
export type StickerCaptionLevel = "clean" | "check" | "fix";

type PieceKind = "year" | "set" | "level" | "number" | "name" | "run";
/** One piece of the caption. A card has one "level" piece per variant level it names. */
type Piece = { kind: PieceKind; text: string };

/** The order pieces are given up while the caption is over 15; levels go top one first. */
const DROP_ORDER: readonly PieceKind[] = ["year", "set", "number", "name", "level", "run"];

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
  "christmas", "texas", "kansas", "vegas", "dallas", "topps",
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
 * A variant level's name with every plural word singular: the title's
 * fixed list first (`singularPlurals`), then every other word by suffix. The
 * caption's own rule; the title's trim list is not changed by it.
 */
export function captionSingular(text: string): string {
  return singularPlurals(text).replace(/[\p{L}\p{N}'’]+/gu, singularWordOf);
}

/** Every piece the card has, as the title says it, in reading order. */
function piecesOf(inputs: ListingCardInputs): Piece[] {
  const pieces: Piece[] = [];
  const add = (kind: PieceKind, text: string | undefined) => {
    if (text) pieces.push({ kind, text });
  };
  add("year", inputs.year?.trim());
  add("set", brandedSetName(inputs));
  let above: string | undefined;
  // With the card's rows in hand, `parallelName` adds no level of its own: it is the features'
  // snapshot, and on a variation card whose text was edited or cleared it still holds the old text.
  const levels = effectiveLevels(inputs.titleLevels ? { ...inputs, parallelName: undefined } : inputs);
  for (const level of levels) {
    if (level.base) continue;
    // The title's own rule: the leading words the level above already says are said once.
    add("level", captionSingular(parallelAfterInsert(level.name, above)));
    above = level.name;
  }
  add("number", inputs.cardNumber?.trim());
  add("name", titleSurnames(inputs).filter(Boolean).join(" & "));
  const run: string[] = [];
  if (inputs.printRun) run.push(`/${inputs.printRun}`);
  if (inputs.unnumberedPrintRun) run.push(unnumberedPrintRunText(inputs.unnumberedPrintRun));
  add("run", run.join(" "));
  return pieces;
}

function render(pieces: readonly Piece[], hash: boolean): string {
  return pieces.map(({ kind, text }) => (kind === "number" && hash ? `#${text}` : text)).join(" ");
}

/** The pieces within `limit`: with the "#", else without it, else undefined. */
function fitted(pieces: readonly Piece[], limit: number): string | undefined {
  return [render(pieces, true), render(pieces, false)].find((text) => text.length <= limit);
}

/** A generated caption and the level it is graded at, read live and never stored. */
export type StickerCaptionResult = { caption: string; level: StickerCaptionLevel };

/**
 * The caption a card prints under its code, and its level. Pieces drop until it
 * fits 15 or 2 are left. Those 2 stand at 16 to 20 (blue). Over 20, the
 * fallbacks listed in the file header are tried in order (`fallbackCaption`) and
 * the first that fits 20 stands, always graded blue (`check`) so the operator is
 * told the rest was left out; a card none of them fits keeps the dropped
 * caption, pink. Empty only when the card has no piece at all. The level is derived
 * here every time; no flag is stored.
 */
export function stickerCaptionResult(inputs: ListingCardInputs): StickerCaptionResult {
  const all = piecesOf(inputs);
  let kept = all;
  for (;;) {
    const caption = fitted(kept, STICKER_CAPTION_FIT);
    if (caption !== undefined) return { caption, level: captionLevel(caption) };
    if (kept.length <= STICKER_CAPTION_MIN_PIECES) break;
    const held = kept;
    const next = DROP_ORDER.find((kind) => held.some((piece) => piece.kind === kind));
    const at = held.findIndex((piece) => piece.kind === next);
    kept = held.filter((_, index) => index !== at);
  }
  // At the floor, a caption still over 15 loses its "#", silently.
  const floor = render(kept, false);
  if (floor.length > STICKER_CAPTION_MAX) {
    const fallback = fallbackCaption(inputs, all);
    if (fallback !== undefined) return { caption: fallback, level: "check" };
  }
  return { caption: floor, level: captionLevel(floor) };
}

/** The pieces within 20: with the "#" if that fits, else without it. */
function within20(pieces: readonly Piece[]): string | undefined {
  return fitted(pieces, STICKER_CAPTION_MAX);
}

/** A level piece without its droppable words; undefined when nothing is left. */
function withoutDroppable(piece: Piece): Piece | undefined {
  const words = STICKER_CAPTION_DROPPABLE_WORDS.map((word) => word.toLowerCase());
  const text = piece.text
    .split(/\s+/)
    .filter((word) => !words.includes(word.toLowerCase()))
    .join(" ");
  return text ? { ...piece, text } : undefined;
}

/**
 * The first fallback that comes to 20 or less, in the order the file header lists
 * them, or undefined when none does (or the card has no number).
 */
function fallbackCaption(inputs: ListingCardInputs, all: readonly Piece[]): string | undefined {
  const number = all.find(({ kind }) => kind === "number");
  if (!number) return undefined;
  const name = all.find(({ kind }) => kind === "name");
  const levels = all.filter(({ kind }) => kind === "level");
  const lastLevel = levels.slice(-1);
  // The serial number ("/10") always stays; "PR N" is not printed on the card, so it is left out here.
  const serial: Piece[] = inputs.printRun ? [{ kind: "run", text: `/${inputs.printRun}` }] : [];
  // Only the level pieces lose droppable words; a level with nothing left skips the step.
  const trimmed = (pieces: readonly Piece[]) => {
    const left = pieces.map(withoutDroppable).filter((piece): piece is Piece => piece !== undefined);
    return left.length === pieces.length ? left : [];
  };
  const withNumber = (pieces: readonly Piece[]) => (pieces.length ? within20([...pieces, number, ...serial]) : undefined);
  // A person's last name closes up; a card-name subject (`titleSurnames` returns it whole) never does.
  const closedName =
    name && !titleSubjectParts(inputs).subject
      ? { ...name, text: titleSurnames(inputs).filter(Boolean).map((surname) => surname.replace(/\s+/g, "")).join(" & ") }
      : undefined;
  // Two signers: the card's own players, not cameos and not `titleSurnames` (one subject when the card has its own name).
  const dual =
    isAutographed(inputs) && inputs.playerNames?.length === 2
      ? within20([number, { kind: "name", text: "Dual AU" }, ...serial])
      : undefined;
  const candidates: (string | undefined)[] = [
    name && (fitted([number, name, ...serial], STICKER_CAPTION_FIT) ?? within20([number, name, ...serial])),
    closedName && within20([number, closedName, ...serial]),
    dual,
    withNumber(levels),
    withNumber(lastLevel),
    withNumber(trimmed(levels)),
    withNumber(trimmed(lastLevel)),
    within20([number, ...serial]),
  ];
  return candidates.find((text) => text !== undefined);
}

/** The caption alone, for callers that grade it by length. */
export function stickerCaptionFor(inputs: ListingCardInputs): string {
  return stickerCaptionResult(inputs).caption;
}

/**
 * The level a STORED caption shows: the generator's own grade when the stored
 * text is what the generator makes for the card today (so a fallback caption
 * (number and name, "Dual AU", a level and number) stays blue), otherwise its length (a hand edit).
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
