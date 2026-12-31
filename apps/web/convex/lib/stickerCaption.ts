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
 *  - Number: "#" + the card number, the title's number token. A card whose
 *    number is NNO has no number piece (NEO-929; Jason, 2026-12-21: "if the
 *    number is NNO skip it"); the title does not say it either (NEO-1075).
 *  - Last Name: `titleSurnames` joined with the title's " & ".
 *  - Print Run: the title's tokens, "/N" and/or "PR N". On a sticker for a copy
 *    whose serial number is known, "146/200" stands in for the "/200"
 *    (NEO-929; Jason, 2026-12-21: "if the card in hand is number 146 and the
 *    print run is 200 we should print "Name 146/200""). See `copySerialText`.
 *
 * Fit to 15 (Jason): while the caption is over 15 characters a piece drops, in
 * this order: year, set, last name, the variant levels from the top one down,
 * card number, print run. The drops stop at 2 pieces. Before each drop the
 * "#" goes on its own when that brings the caption to 15 or less, and at the
 * 2-piece floor a caption still over 15 loses its "#".
 * The year and set go to reach 15. After them, a caption that still has its
 * card number stands at 20 or less, blue ("Black #11 Daniels", "Orange #BA-AC1
 * /49"): the last name and then the variant levels are given up only over 20
 * ("Red #BL-BI /9", before the refill). The number goes last but one, so it
 * outlasts the name and the levels (NEO-1056; Jason, 2026-12-28: "card number
 * is more valuable than name. Most names are printed on the card.", and, on a
 * long insert name leaving neither, "Drop the insert name"). The serial number
 * outlasts it (Jason: "Serial Number should always stay"; "PR N": "Keep it to
 * the end"): when the drops end on the number and print run and those are over
 * 20, the number goes too and the rest is refilled round the print run ("Black
 * Daniels /99" for a number too long to sit beside "/99"), all but the year and
 * set: they never stand in the number's place. That stands only when at least 2
 * pieces are said; otherwise the fallbacks run, as below. A number over 20 on
 * its own, which no fallback can say, goes the same way, print run or not, when
 * the card would otherwise be pink (level "Wide", a 15-letter last name and a
 * 26-character number are "Wide <name>"; NEO-1056; Jason, 2026-12-28: "we can
 * use 20 as our threshold for number as well"): the rest but the year and set is
 * refilled, and it stands only when at least 2 pieces are said, else the caption
 * stays pink. A
 * card with no number (NNO or blank) holds only its
 * last name to 20 (NEO-929; Jason, 2026-12-21: "we should drop name but at 20
 * not 15 character limits"), and its levels and print run drop to fit 15.
 *
 * Refill (NEO-1056; Jason, 2026-12-28: "yes this needs to work like Title,
 * drop things one at a time but bring back to maximize usage of the 15-20
 * characters"): when the drops come to 20 or less, the dropped pieces are
 * offered back, most valuable first (the reverse of the drop order: the variant
 * levels lowest first, last name, set, year). Each goes back in its place in
 * reading order if the caption then fits the limit it was dropped at (year and
 * set 15; last name 20; a level 20 on a card with a number, else 15);
 * otherwise it stays out and the next is tried ("Dugout Collection #7 Griffey
 * /25" is "#7 Griffey /25"). The last name and a level may cost the "#" to come
 * back, when that is the only way. The year and set never do: they come back
 * only when the "#" can stay (Jason, 2026-12-28, shown "1989 38 Griffey"
 * against "#38 Griffey": "Keep the #"), so 1989 Topps #38 Griffey is
 * "#38 Griffey" and 2024 #5 Soto still gets its year. A level may come back
 * while the one below it stays out, so a card with an insert and a long
 * parallel can name the insert alone ("DK #BL-BI Lee /9"; Jason, asked:
 * "Yes, if it fits"). As the title's refill does, a piece may come back in a
 * shorter form, the first that fits: the last names, those closed up, the
 * players' short caption names, then "Dual AU" for the last name; in full (or
 * the table's abbreviation), then without the droppable words, for a level. A
 * shorter form is chosen by the rules of the fallback of the same name, below,
 * and makes the caption blue, as a fallback is; a caption of whole pieces is
 * graded by its length.
 *
 * Abbreviations first (NEO-856; Jason: "build a table in the admin section that
 * holds these accepted abbreviations for captions and only use those"; chosen
 * 2026-12-18: used before any piece drops, "Diamond King Gold #5 Griffey" says
 * "DK Gold #5 Griffey"): when the full caption does not fit 15, every variant
 * level says the table's short text for each name it holds (`CaptionWords`,
 * whole words, singular or plural, any case, longest name first; never the set,
 * the number or a name). If a level changed, the fit test, the drops, the floor
 * and the fallbacks below go on from the shortened levels.
 *
 * The fallbacks (Jason, 2026-12-16: "if those drops all fail the last option
 * was # Name"): when the 2 pieces left are over 20 (and the number can't go, as
 * above), these are tried in order and the first that comes to 20 or less
 * stands, always blue:
 *  1. the card number and last name;
 *  2. the same with the spaces inside each last name closed up
 *     ("MontesDeOca"); a card name is never closed up, so that card skips it;
 *  3. every variant level in full, then the number and the card's player short
 *     names (NEO-856, "Black #RVA-27 PCA"; Jason approved Pete Crow-Armstrong as
 *     "PCA": a player's short name is used only when the last name makes the
 *     caption too long, and is never invented). A player with no short
 *     caption name (a field on the player record) keeps the last name, and the
 *     steps 3 to 5 are skipped when none of the card's players has one or the
 *     card has its own name as subject;
 *  4. the last variant level in full, then the number and the short names;
 *  5. the card number and the short names;
 *  6. an autographed card with exactly two players of its own, "#<number> Dual
 *     AU" (Jason: `yes "#CS-AJ-BB Dual AU" works for captions`);
 *  7. every variant level in full, then the number ("Insert Parallel #N");
 *  8. the last variant level in full, then the number;
 *  9. step 7 without the droppable words (the table's `droppable` list, one
 *     word each: Jason, "a list of droppable words, Dual would be on that list");
 * 10. step 8 without the droppable words (9 and 10 are skipped when a level
 *     would lose its whole name: "Gold" alone would name the wrong card);
 * 11. the card number alone.
 * A serial-numbered card says its "/N" last in every one of them, and a step it
 * does not fit in fails (Jason, 2026-12-16: "Serial Number should always stay
 * ... I would rather "#PTP-26 /10" over "Black #PTP-26""). An unnumbered "PR N"
 * is not on the card, so the steps leave it out.
 * From step 2 on the "#" goes only to reach 20. A card whose number is NNO has
 * the same steps without the number in them, and says "#NNO" in step 11 only,
 * when nothing else fits, so its sticker still prints (NEO-929). A card
 * with a blank number has none of these. The names or levels left out make the caption blue.
 *
 * A fallback is refilled too (NEO-1056), so a card with no print run says no
 * less than its serial-numbered twin ("DK #BL-BI Lee"): the pieces the step
 * left out come back in the same order, forms and limits as after the drops, one
 * the step already says in any form is not added again, and the caption stays
 * blue. "#NNO" is left as it is.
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
import { isNoNumber } from "../../lib/cards/card-number";

/** The longest caption a save may keep: Tidy Up and the dealer override refuse more (Jason: "do not allow any saves over 20"). */
export const STICKER_CAPTION_MAX = 20;
/** What a generated caption is fitted to; over it the caption is blue. */
export const STICKER_CAPTION_FIT = 15;
/** The fewest pieces a caption keeps. */
export const STICKER_CAPTION_MIN_PIECES = 2;

/**
 * NEO-856 — the words the admin's `captionWords` table gives a caption, read
 * once per transaction by the caller (`lib/captionWordStore.ts`) and handed in:
 * this module stays pure. An empty table is no words at all, with no code
 * fallback.
 */
export type CaptionWords = {
  /** A variant level's name (`captionWordKey`) and the caption text that stands for it. */
  abbreviations: ReadonlyArray<{ key: string; short: string }>;
  /** One-word keys (`captionWordKey`) a caption may leave out of a variant level. */
  droppable: ReadonlySet<string>;
  /**
   * The short caption names of THIS card's own linked players, read off their
   * records by player id by the caller and keyed by the name the card's inputs
   * carry for each (the NB name, and the name printed on the card). A player
   * with none is absent.
   */
  playerShortNames: ReadonlyMap<string, string>;
};

/** The words of an empty table: nothing abbreviated, nothing droppable, no short names. */
export const NO_CAPTION_WORDS: CaptionWords = {
  abbreviations: [],
  droppable: new Set(),
  playerShortNames: new Map(),
};

/** `clean` up to 15 characters, `check` (blue) 16 to 20, `fix` (pink) over 20. */
export type StickerCaptionLevel = "clean" | "check" | "fix";

type PieceKind = "year" | "set" | "level" | "number" | "name" | "run";
/**
 * One piece of the caption. A card has one "level" piece per variant level it
 * names. `of` is set on a fallback's shorter way of saying one of the card's
 * pieces: that piece.
 */
type Piece = { kind: PieceKind; text: string; of?: Piece };

/**
 * The order pieces are given up while the caption is over 15, and whether the
 * next one, `next`, is given up only when what is held is over 20. Levels go top
 * one first. `refills` (today's rule): the pieces left out are offered back
 * (`refilled`), and the number goes when it can't sit beside the print run.
 */
type DropRule = {
  order: readonly PieceKind[];
  heldTo20: (next: PieceKind, held: readonly Piece[]) => boolean;
  refills: boolean;
};

const DROP_RULE: DropRule = {
  order: ["year", "set", "name", "level", "number", "run"],
  // Past the year and set, a caption with its number stands at 20; without one, only the name is held to 20.
  heldTo20: (next, held) =>
    next !== "year" && next !== "set" && (next === "name" || held.some(({ kind }) => kind === "number")),
  refills: true,
};

/** The rule before NEO-1056, for `stickerCaptionBeforeNeo1056` alone. */
const DROP_RULE_BEFORE_NEO_1056: DropRule = {
  order: ["year", "set", "number", "name", "level", "run"],
  heldTo20: (next) => next === "name",
  refills: false,
};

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

/**
 * A caption word as the table keys it: every plural word singular, single
 * spaces, lower case. "Diamond Kings", "diamond  king" and "Diamond King" are
 * one key.
 */
export function captionWordKey(text: string): string {
  return captionSingular(text).trim().replace(/\s+/g, " ").toLowerCase();
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

type AbbreviationMatcher = { pattern: RegExp; shorts: ReadonlyMap<string, string> } | null;

/**
 * One matcher per abbreviation list, compiled the first time the list is used
 * and kept while the list is alive: the caller hands every card of a batch the
 * same list (`captionWordsFromRows`), so the sort and the pattern are built once
 * per table reading, not once per card.
 */
const matcherOfList = new WeakMap<object, AbbreviationMatcher>();

function abbreviationMatcher(abbreviations: CaptionWords["abbreviations"]): AbbreviationMatcher {
  if (matcherOfList.has(abbreviations)) return matcherOfList.get(abbreviations) ?? null;
  const usable = abbreviations
    .filter(({ key }) => key.length > 0)
    .slice()
    .sort((a, b) => b.key.length - a.key.length || a.key.localeCompare(b.key));
  let matcher: AbbreviationMatcher = null;
  if (usable.length > 0) {
    const names = usable.map(({ key }) => key.split(" ").map(escapeRegExp).join("\\s+"));
    matcher = {
      pattern: new RegExp(`(?<![\\p{L}\\p{N}'’])(?:${names.join("|")})(?![\\p{L}\\p{N}'’])`, "giu"),
      shorts: new Map(usable.map(({ key, short }) => [key, short])),
    };
  }
  matcherOfList.set(abbreviations, matcher);
  return matcher;
}

/**
 * `text` with every table name it holds as whole words replaced by its short
 * text, longest name first, in one pass (a short text is never abbreviated
 * again). `text` is a level, already singular.
 */
function abbreviated(text: string, abbreviations: CaptionWords["abbreviations"]): string {
  const matcher = abbreviationMatcher(abbreviations);
  if (matcher === null) return text;
  return text.replace(matcher.pattern, (hit) => matcher.shorts.get(captionWordKey(hit)) ?? hit);
}

/**
 * A copy's serial number as its sticker says it: "146/200". The number alone
 * takes the card's print run. Undefined when there is none, when the text is not
 * a serial number (the field is free text), or when it can't be this card's (0,
 * over the run, or out of a run that is not the card's): the caption says "/200".
 */
export function copySerialText(raw: string | undefined, printRun: number | undefined): string | undefined {
  const match = /^#?\s*(\d+)(?:\s*(?:\/|of)\s*(\d+))?$/i.exec(raw?.trim() ?? "");
  if (!match) return undefined;
  const run = match[2] ?? printRun;
  if (!run || (printRun && Number(run) !== printRun)) return undefined;
  const copy = Number(match[1]);
  return copy > 0 && copy <= Number(run) ? `${match[1]}/${run}` : undefined;
}

/** The serial piece: the copy's own number when it is known, else the card's "/N". */
function serialRun(inputs: ListingCardInputs, copySerial: string | undefined): string | undefined {
  return copySerial ?? (inputs.printRun ? `/${inputs.printRun}` : undefined);
}

/** Every piece the card has, as the title says it, in reading order. */
function piecesOf(inputs: ListingCardInputs, copySerial?: string): Piece[] {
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
  add("number", isNoNumber(inputs.cardNumber ?? "") ? undefined : inputs.cardNumber?.trim());
  add("name", titleSurnames(inputs).filter(Boolean).join(" & "));
  const run: string[] = [];
  const serial = serialRun(inputs, copySerial);
  if (serial) run.push(serial);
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

/** The pieces within `limit` with the "#" kept (a card with no number has none), else undefined. */
function fittedWithHash(pieces: readonly Piece[], limit: number): string | undefined {
  const text = render(pieces, true);
  return text.length <= limit ? text : undefined;
}

/** A generated caption and the level it is graded at, read live and never stored. */
export type StickerCaptionResult = { caption: string; level: StickerCaptionLevel };

/**
 * The pieces with every variant level saying its table abbreviations (NEO-856);
 * the same list, untouched, when no level holds one.
 */
function withAbbreviations(pieces: readonly Piece[], words: CaptionWords): readonly Piece[] {
  if (words.abbreviations.length === 0) return pieces;
  return pieces.map((piece) => {
    if (piece.kind !== "level") return piece;
    const text = abbreviated(piece.text, words.abbreviations);
    return text === piece.text ? piece : { ...piece, text };
  });
}

/**
 * The caption a card prints under its code, and its level. When the full
 * caption is over 15 the table's abbreviations are said first (`words`), then
 * pieces drop until it fits 15 or 2 are left; past the year and set, a caption
 * with its number stops at 20 (blue). The 2 left stand at 16 to 20 too. The
 * dropped pieces that then fit are put back (`refilled`). Over 20 on the number
 * and print run, the number goes and the rest but the year and set is refilled.
 * Else the fallbacks listed in the file header are tried in order
 * (`fallbackCaption`) and the first that fits 20 stands, refilled, always graded
 * blue (`check`) so the operator is
 * told the rest was left out. On a card none of them fits, the number (over 20
 * on its own) goes and the rest but the year and set is refilled, when that says
 * at least 2 pieces; else the card keeps the dropped caption, pink. Empty only
 * when the card has no piece
 * at all. The level is derived here every time; no flag is stored.
 * `copySerial` (`copySerialText`) is one copy's own serial number, for its sticker.
 */
export function stickerCaptionResult(
  inputs: ListingCardInputs,
  words: CaptionWords,
  copySerial?: string,
): StickerCaptionResult {
  return captionUnder(DROP_RULE, inputs, words, copySerial);
}

/**
 * NEO-1056 — the caption the old drop order (number before last name, only the
 * name held to 20, nothing put back) made. Only for telling a stored caption the
 * old rule generated from a hand edit (`isGeneratedStickerCaption`); never a
 * caption to show, print or store.
 */
export function stickerCaptionBeforeNeo1056(inputs: ListingCardInputs, words: CaptionWords): string {
  return captionUnder(DROP_RULE_BEFORE_NEO_1056, inputs, words).caption;
}

/**
 * NEO-1056 — whether `stored` is a caption the generator made for this card, not
 * a hand edit: today's or the old rule's, with the card's print run or without
 * it (a run typed in the card drawer does not rebuild the stored caption).
 */
export function isGeneratedStickerCaption(stored: string, inputs: ListingCardInputs, words: CaptionWords): boolean {
  return [inputs, { ...inputs, printRun: undefined }].some(
    (card) => stickerCaptionFor(card, words) === stored || stickerCaptionBeforeNeo1056(card, words) === stored,
  );
}

/** `stickerCaptionResult` under one drop rule. */
function captionUnder(
  rule: DropRule,
  inputs: ListingCardInputs,
  words: CaptionWords,
  copySerial?: string,
): StickerCaptionResult {
  const full = piecesOf(inputs, copySerial);
  const fits = fitted(full, STICKER_CAPTION_FIT);
  if (fits !== undefined) return { caption: fits, level: captionLevel(fits) };
  const all = withAbbreviations(full, words);
  let kept = all;
  const dropped: Piece[] = [];
  let stands: string | undefined;
  for (;;) {
    stands = fitted(kept, STICKER_CAPTION_FIT);
    if (stands !== undefined || kept.length <= STICKER_CAPTION_MIN_PIECES) break;
    const held = kept;
    const next = rule.order.find((kind) => held.some((piece) => piece.kind === kind));
    if (next !== undefined && rule.heldTo20(next, held)) {
      // Given up only past 20, not 15.
      stands = fitted(held, STICKER_CAPTION_MAX);
      if (stands !== undefined) break;
    }
    const at = held.findIndex((piece) => piece.kind === next);
    dropped.push(held[at]);
    kept = held.filter((_, index) => index !== at);
  }
  // At the floor, a caption still over 15 loses its "#", silently.
  const caption = stands ?? render(kept, false);
  if (caption.length <= STICKER_CAPTION_MAX) {
    if (!rule.refills) return { caption, level: captionLevel(caption) };
    const said = new Map(kept.map((piece) => [piece, piece]));
    return refilled(rule, inputs, words, { all, said, dropped, caption }).result;
  }
  // What a caption saying `said` leaves out, in the order the drops would have given it up.
  const leftOut = (said: ReadonlyMap<Piece, Piece>) =>
    all
      .filter((piece) => !said.has(piece))
      .sort((a, b) => rule.order.indexOf(a.kind) - rule.order.indexOf(b.kind));
  // NEO-1056 — the number goes and the rest is refilled, round the print run if the card has one.
  // Not the year or set: without the number they would leave a caption that does not name the card.
  const withoutNumber = (): StickerCaptionResult | undefined => {
    const run = all.find(({ kind }) => kind === "run");
    const said = new Map<Piece, Piece>(run ? [[run, run]] : []);
    const without = refilled(rule, inputs, words, {
      all,
      said,
      dropped: leftOut(said).filter(({ kind }) => kind !== "year" && kind !== "set"),
      caption: run?.text ?? "",
    });
    // At least 2 pieces; each one that came back fitted a limit of 20 or less.
    return without.pieces >= STICKER_CAPTION_MIN_PIECES ? without.result : undefined;
  };
  // The number and print run are over 20 together: the number goes, the print run stays.
  const [number, run] = kept;
  if (rule.refills && number?.kind === "number" && run?.kind === "run") {
    const result = withoutNumber();
    if (result) return result;
  }
  const fallback = fallbackCaption(inputs, all, words, copySerial);
  if (fallback === undefined) {
    // No step fits: a number over 20 on its own goes too.
    const result = rule.refills && all.some(({ kind }) => kind === "number") ? withoutNumber() : undefined;
    return result ?? { caption, level: captionLevel(caption) };
  }
  if (!rule.refills || !fallback.refill) return { caption: fallback.caption, level: "check" };
  const said = new Map(fallback.pieces.map((piece) => [piece.of ?? piece, piece]));
  const { result } = refilled(rule, inputs, words, { all, said, dropped: leftOut(said), caption: fallback.caption });
  return { caption: result.caption, level: "check" };
}

/**
 * The forms a dropped piece may come back in, in the order they are tried: the
 * piece itself, then the shorter ones the fallbacks use.
 */
function formsOf(inputs: ListingCardInputs, words: CaptionWords, piece: Piece): Piece[] {
  const shorter =
    piece.kind === "name"
      ? [closedNamePiece(inputs, piece), shortNamePiece(inputs, piece, words), dualAuPiece(inputs)]
      : piece.kind === "level"
        ? [withoutDroppable(piece, words.droppable)]
        : [];
  return [piece, ...shorter.filter((form): form is Piece => form !== undefined)];
}

/**
 * NEO-1056 — a caption with the pieces left out of it put back where they fit,
 * the last dropped first (the title's refill). `all` is every piece in reading
 * order, `said` what the caption says for each one it has, `dropped` the rest in
 * the order they were given up. A piece comes back in the first of its forms
 * (`formsOf`) that fits the limit it was dropped at; the year and set only with
 * the "#" kept. A shorter form makes the caption blue. `pieces` counts the
 * card's pieces the caption says.
 */
function refilled(
  rule: DropRule,
  inputs: ListingCardInputs,
  words: CaptionWords,
  drops: {
    all: readonly Piece[];
    said: ReadonlyMap<Piece, Piece>;
    dropped: readonly Piece[];
    caption: string;
  },
): { result: StickerCaptionResult; pieces: number } {
  const { all, dropped } = drops;
  // What each of the card's pieces says in the caption; one left out has no entry.
  const said = new Map(drops.said);
  let { caption } = drops;
  let shortened = false;
  for (const piece of [...dropped].reverse()) {
    const limit = rule.heldTo20(piece.kind, all) ? STICKER_CAPTION_MAX : STICKER_CAPTION_FIT;
    // The year and set never cost the "#"; the other pieces may.
    const fit = piece.kind === "year" || piece.kind === "set" ? fittedWithHash : fitted;
    for (const form of formsOf(inputs, words, piece)) {
      said.set(piece, form);
      const fits = fit(
        all.flatMap((each) => said.get(each) ?? []),
        limit,
      );
      if (fits === undefined) {
        said.delete(piece);
        continue;
      }
      caption = fits;
      shortened ||= form.text !== piece.text;
      break;
    }
  }
  return { result: { caption, level: shortened ? "check" : captionLevel(caption) }, pieces: said.size };
}

/** A level piece without its droppable words; undefined when nothing is left. */
function withoutDroppable(piece: Piece, droppable: ReadonlySet<string>): Piece | undefined {
  const text = piece.text
    .split(/\s+/)
    .filter((word) => !droppable.has(captionWordKey(word)))
    .join(" ");
  return text ? { ...piece, text, of: piece } : undefined;
}

/**
 * The name piece with each of the card's players that has a short caption name,
 * the others their last name (`titleSurnames`, in the same order as
 * `titleSubjectParts`' people). Undefined when the card has its own name as
 * subject, has no name piece, or none of its players has a short caption name.
 */
function shortNamePiece(inputs: ListingCardInputs, name: Piece | undefined, words: CaptionWords): Piece | undefined {
  if (!name || words.playerShortNames.size === 0) return undefined;
  const { subject, people } = titleSubjectParts(inputs, { asTyped: true });
  if (subject) return undefined;
  const surnames = titleSurnames(inputs);
  let swapped = false;
  const parts = people.map((person, index) => {
    const short = words.playerShortNames.get(person);
    if (short === undefined) return surnames[index];
    swapped = true;
    return short;
  });
  if (!swapped) return undefined;
  return { ...name, text: parts.filter(Boolean).join(" & "), of: name };
}

/**
 * The name piece with the spaces inside each last name closed up. A person's
 * last name closes up; a card-name subject (`titleSurnames` returns it whole)
 * never does.
 */
function closedNamePiece(inputs: ListingCardInputs, name: Piece | undefined): Piece | undefined {
  if (!name || titleSubjectParts(inputs, { asTyped: true }).subject) return undefined;
  const closed = titleSurnames(inputs).filter(Boolean).map((surname) => surname.replace(/\s+/g, ""));
  return { ...name, text: closed.join(" & "), of: name };
}

/** "Dual AU" in the name's place: an autographed card with two signers, its own players (not cameos). */
function dualAuPiece(inputs: ListingCardInputs): Piece | undefined {
  // Not `titleSurnames`: that is one subject when the card has its own name.
  return isAutographed(inputs) && inputs.playerNames?.length === 2 ? { kind: "name", text: "Dual AU" } : undefined;
}

/** A fallback step's caption, the pieces it says, and whether what it left out may come back. */
type Fallback = { caption: string; pieces: readonly Piece[]; refill: boolean };

/**
 * The first fallback that comes to 20 or less, in the order the file header lists
 * them, or undefined when none does (or the card's number is blank).
 */
function fallbackCaption(
  inputs: ListingCardInputs,
  all: readonly Piece[],
  words: CaptionWords,
  copySerial: string | undefined,
): Fallback | undefined {
  // An NNO card has no number piece: the steps run without it.
  if (!inputs.cardNumber?.trim()) return undefined;
  const number = all.filter(({ kind }) => kind === "number");
  const name = all.find(({ kind }) => kind === "name");
  const levels = all.filter(({ kind }) => kind === "level");
  const lastLevel = levels.slice(-1);
  // The serial number ("/10") always stays; "PR N" is not printed on the card, so it is left out here.
  const serialText = serialRun(inputs, copySerial);
  const serial: Piece[] = serialText
    ? [{ kind: "run", text: serialText, of: all.find(({ kind }) => kind === "run") }]
    : [];
  // A step within 20 (or `limit`): with the "#" if that fits, else without it.
  const step = (pieces: readonly Piece[], limit: number = STICKER_CAPTION_MAX): Fallback | undefined => {
    const caption = fitted(pieces, limit);
    return caption === undefined ? undefined : { caption, pieces, refill: true };
  };
  // Only the level pieces lose droppable words; a level with nothing left skips the step.
  const trimmed = (pieces: readonly Piece[]) => {
    const left = pieces.map((piece) => withoutDroppable(piece, words.droppable)).filter((piece): piece is Piece => piece !== undefined);
    return left.length === pieces.length ? left : [];
  };
  const withNumber = (pieces: readonly Piece[]) => (pieces.length ? step([...pieces, ...number, ...serial]) : undefined);
  const closedName = closedNamePiece(inputs, name);
  // NEO-856 — the card's players' short names, only for those that have one; the rest keep their last
  // name. None with one, or a card name as subject: no step.
  const shortName = shortNamePiece(inputs, name, words);
  const withShort = (pieces: readonly Piece[]) =>
    shortName && pieces.length ? step([...pieces, ...number, shortName, ...serial]) : undefined;
  const dualAu = dualAuPiece(inputs);
  const dual = dualAu && step([...number, { ...dualAu, of: name }, ...serial]);
  // "#NNO" only where the card could not print at all; a copy's own serial number then gives way to the card's caption.
  const nno = !number.length && !copySerial ? step([{ kind: "number", text: "NNO" }, ...serial]) : undefined;
  const candidates: (Fallback | undefined)[] = [
    name && (step([...number, name, ...serial], STICKER_CAPTION_FIT) ?? step([...number, name, ...serial])),
    closedName && step([...number, closedName, ...serial]),
    withShort(levels),
    withShort(lastLevel),
    shortName && step([...number, shortName, ...serial]),
    dual,
    withNumber(levels),
    withNumber(lastLevel),
    withNumber(trimmed(levels)),
    withNumber(trimmed(lastLevel)),
    number.length ? step([...number, ...serial]) : undefined,
    nno && { ...nno, refill: false },
  ];
  return candidates.find((candidate) => candidate !== undefined);
}

/** The caption alone, for callers that grade it by length. */
export function stickerCaptionFor(inputs: ListingCardInputs, words: CaptionWords): string {
  return stickerCaptionResult(inputs, words).caption;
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
