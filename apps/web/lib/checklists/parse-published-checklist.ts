/**
 * NEO-478 — read an official checklist the operator pasted or chose as a
 * file into rows of { number, players, teams }.
 *
 * Pure and browser-safe: no DOM, no Convex. The dialog previews exactly what
 * this returns, and the same rows go to `fetchCardChecklist`'s
 * `publishedChecklist`, which re-checks every limit on the server.
 *
 * Three shapes are read:
 *
 *  - **CSV / TSV with a header row.** Columns are found by header name (card
 *    number, player, team, and the subset a row belongs to, each with several
 *    spellings). A cell naming several players or teams is split on "/" or
 *    ";"; players also on a spaced "&" or "and".
 *  - **CSV / TSV without a header.** When most lines carry two or more tabs
 *    (or commas) after a one-word first cell, the columns are read by
 *    position: number, player, team.
 *  - **The published line format** a checklist page prints:
 *      `60 Rhett Lowder - Cincinnati Reds (Future Stars)`
 *      `11 Alonso/Schwarber/Soto (League Leaders)`
 *      `34 Team Card - Kansas City Royals`
 *      `1 Shohei Ohtani, Los Angeles Dodgers`
 *      `1 Mike Trout ..... Los Angeles Angels`
 *    The number leads, then the players, then the team after the last spaced
 *    dash, a run of three or more dots, or an unspaced em/en dash between
 *    words. With none of those, a line of exactly two ", " parts (a "Jr." /
 *    "Sr." / "III" suffix stays with its name) is player, team; three or
 *    more is a list of players with no team. A trailing " - SP" style
 *    segment and a bracketed note ("(League Leaders)") are notes, never the
 *    team.
 *
 * Hobby markers (RC, SP, SSP, VAR, HOF, AU, 1st, EXCH, Exchange, UER, FBC,
 * a lone "1/1", print runs "/99" and "#/99") and bracketed notes are dropped
 * from players and teams; "®" and
 * "™" from both. A subject that is not a person ("Checklist 1-100", "Royals
 * Team Card", "Mets TC", "Team Leaders") keeps the row's number but names no
 * player, so it never fills one.
 *
 * Every non-blank line that does not give a row is listed in `skipped` with
 * the reason, never dropped silently. A card number is NOT treated as unique
 * (product rule 7): two rows with the same number are both kept, and the
 * server's exactly-one guard decides what they can match. The one exception
 * is NEO-914's one-row-per-signer rule (`combineRowPerSigner`): when EVERY
 * number in a section is on two or more rows naming different players, the
 * rows of a number are one multi-player card (a dual autograph listed once
 * per signer). If only some numbers repeat, nothing is combined.
 *
 * A card printed with no number ("NNO") is kept as a row numbered "NNO" and
 * flagged `noNumber`: the matcher pairs it by player, and only when exactly
 * one unnumbered card and exactly one NNO row name that player.
 *
 * A line whose leading "number" is a season ("1995-96 Fort Worth Fire team
 * set") or the set's own year (`options.setYear`) is the checklist's title,
 * not a card, and is skipped as `LOOKS_LIKE_A_TITLE`.
 *
 * NEO-489, "No Team": a team cell (or a line's team part) that says exactly
 * "No Team", any case or spacing (`isNoTeamText`), is a claim that the card
 * shows no team. The row carries `noTeam: true` with `teams: []`; "No Team"
 * never travels as a team name. "None", "N/A", "-" and a blank cell make no
 * claim. "No Team" beside a real team, in one cell or across two team
 * columns, contradicts itself and the row is skipped as
 * `NO_TEAM_AND_A_TEAM`. A row with a number and a No Team claim but no
 * player is kept.
 *
 * Card numbers are read as printed, case kept. In a number column (a header
 * file, or a positional CSV / TSV) any one-word token of letters, digits,
 * "." and "-" is a number ("a", "PPR-DLa", "TBD", "1a"); "BDC 12" is two
 * words and is not. A line in the published line format is free text, so its
 * first word is a number only when it holds a digit or is a capitals letter
 * code ("RA-MT"): "Jean-Carlos Smith - Mets" is never card "Jean-Carlos".
 *
 * NEO-616: a file with no header the above finds, but with Subset, Name,
 * Checklist and Foil headings and colour columns of print runs after them
 * (Pro Set's foil × colour layout), is read by `foil-colour-layout.ts`:
 * cards once per subset, each foil × colour a parallel section with its
 * cards' `printRun`. Tried only where no header was found, so every other
 * file reads exactly as before.
 *
 * NEO-1131: a file whose header names a number, a name, a "Card Type" and one
 * or more "Variation" columns is read by `card-type-variation-layout.ts`: each
 * card type a section, each of its variations a parallel section with its
 * `printRun`. Its header would also pass for a plain number-and-name one, so it
 * is looked for first.
 *
 * NEO-496, whole-set checklists, spreadsheets and PDFs:
 *  - The header row is looked for in the first `HEADER_SEARCH_LINES`
 *    non-blank lines; lines above it are skipped as `ABOVE_THE_HEADER`
 *    (Panini's sheets open with a credit line).
 *  - A lone ALL-CAPS line or cell ("FUTURE STARS") is a section heading
 *    (`headingText`) and names the subset of the rows under it, unless a
 *    subset cell names them. A heading with no rows is a group label. A
 *    repeated heading continues its section when nothing came between, and
 *    is told apart ("<group> <heading>", then " (2)") when met again later.
 *  - `parsePublishedChecklistCells` reads a spreadsheet's rows or a PDF's
 *    lines (from `read-xlsx.ts` / `read-pdf-lines.ts`). A PDF line is never
 *    read as free text: its cells, split by pdf.js x-gaps, are its columns.
 *  - A workbook of several sheets (rows carrying `sheet`) is read tab by
 *    tab: each finds its own header row. A tab with no subset column is
 *    itself a section named after the tab (headings inside it are sections
 *    grouped under the tab); a tab with a subset column groups its subsets
 *    under the tab's name. A one-sheet workbook reads exactly as before.
 *  - In the default "leaf" mode the 2,000-row cap applies only when there
 *    are fewer than two subsets; with more, every row is returned and the
 *    dialog caps AFTER the operator's ticks (`capLeafRows`). "set" mode
 *    (`checklist-sections.ts`) has no per-leaf cap and skips rows outside
 *    any section as `NOT_IN_A_SECTION`.
 */

import { MAX_CARD_PLAYERS, MAX_CARD_TEAMS } from "../../convex/features/cardAttention";
import { MAX_CLAIMED_CHIPS } from "../../convex/lib/cardAttributes";
import {
  foilColourHeader,
  readFoilColourLayout,
  type FoilColourDeps,
  type FoilColourHeader,
  type FoilColourRead,
  type FoilColourRecord,
} from "./foil-colour-layout";
import {
  alignCardTypePdf,
  cardTypeVariationHeader,
  readCardTypeVariationLayout,
  type CardTypeDeps,
  type CardTypeHeader,
} from "./card-type-variation-layout";
import { cleanseExternalName } from "../entities/cleanse-name";
import { entityNameCompareKey } from "../entities/normalize-name";
import {
  readBracketedUnnumberedPrintRun,
  splitUnnumberedPrintRun,
  takeUnnumberedPrintRun,
  unnumberedPrintRunFromToken,
} from "../cards/unnumbered-print-run";
import { HOBBY_MARKER_PATTERN } from "../cards/print-run-markers";
import {
  takeTrailingChipTokens,
  CARD_TYPE_LETTERS,
  inChipOrder,
  chipClaimsOf,
  dropChipTokens,
  letterChipsOf,
  trimEndSpacesAndCommas,
} from "../cards/chip-name-tokens";
import {
  CODE_NAME_TAGS,
  isOnlyNameTags,
  tagWordsIn,
  takeNameTags,
  type NameTagSet,
} from "../cards/staff-code-tokens";
import { isNoClaimTeamText, isNoTeamText, NO_TEAM_AND_A_TEAM } from "./no-team";
import { bracketedNotesEnd, matchBrackets, readProspectCell } from "./prospect";
import { mixedProspectClaim } from "./prospect-team-text";
import {
  columnGroups,
  fontHeading,
  modeFont,
  NamePairs,
  PDF_MAX_HEADER_CELLS,
  PDF_MAX_LINE_ITEMS,
  runsByGroup,
  slotGroupRuns,
  soleFont,
  type ColumnGroup,
  type HeaderCell,
} from "./pdf-column-groups";
import { lineSize, runCells, runsFromCells, joinRuns, type PdfTextRun } from "./pdf-text-runs";
import {
  bilingualHeadingText,
  collapseNumber,
  englishAnchors,
  englishCells,
  englishRuns,
  isBilingualLayout,
  isLanguageLabelLine,
  isManagerTag,
  mirroredSplit,
  splitGluedName,
} from "./bilingual-layout";

export type PublishedChecklistRow = {
  number: string;
  players: string[];
  teams: string[];
  /**
   * NEO-645 (Jason, 2026-11-23: "A name for the card should be required, even
   * if not a player"): the subject the line printed when it names no person
   * ("Checklist", "Checklist 1-100", "Team Card", "Header Card", "Team
   * Leaders", "Mets TC"), as printed, cleaned like a name. Such a subject is
   * never a player, so `players` stays empty and nothing pairs by it; it is
   * the card's own name (`cardChecklist.cardName`) when the row makes a card.
   * Set only when `players` is empty. Never a marketplace value.
   */
  cardName?: string;
  /**
   * The checklist prints no number on this card ("NNO"); `number` is "NNO".
   * The matcher pairs such a row by player only.
   */
  noNumber?: true;
  /**
   * The checklist says this card shows no team ("No Team" in its team
   * cell). `teams` is then empty. A claim, never a team name (NEO-489).
   */
  noTeam?: true;
  /**
   * The team cell said "Prospect" or "Prospect (X)" (NEO-591,
   * `prospect.ts`): the card is a prospect. The word is a claim about the
   * card, never a team name; the X of "Prospect (X)" IS the card's printed
   * team and sits in `teams` like any other team text. A bare "Prospect" with
   * no other team also sets `noTeam`.
   */
  prospect?: true;
  /**
   * Which of `teams` sat inside the Prospect parens, when only some did
   * ("Cincinnati Reds / Prospect (Frisco)": ["Frisco"]); `[]` for a "Prospect"
   * beside plain teams. Set only for such a mixed row: absent means every
   * team was inside (or the row has none). Display only, so the claim reads
   * as printed (`prospect-team-text.ts`); `teams` and `prospect` mean what
   * they always did and nothing reads this back as data. Always a subset of
   * `teams`.
   */
  prospectClaimedTeams?: string[];
  /**
   * The publisher's note that marks this card as a variation (NEO-591): a
   * bracketed note such as "(Photo Variation)" or "[VAR Throwback]", or a
   * bare "VAR" token. Kept as the variation's name for display, bracket
   * and "VAR" keyword removed, the publisher's wording otherwise ("Photo
   * Variation", "Throwback"); a note that was only "VAR" is "Variation".
   * At most `MAX_VARIATION_NAME` characters, no control characters. Read from
   * the text the name and team cleaners already drop; it changes none of it.
   * A bare "SP" or "SSP" token is a print marker, not a note, and sets
   * nothing (`variationNameOf`).
   */
  variationName?: string;
  /**
   * The subset the row belongs to: its "card set", "set", "subset" or
   * "insert" cell when the file has such a column and the cell is not
   * blank, else the latest section heading above it (NEO-496: a single
   * ALL-CAPS cell such as "FUTURE STARS"). Never sent to the server as row
   * data: `filterRowsBySubsets` chooses rows by it, and set mode
   * (`checklist-sections.ts`) groups rows into sections by it.
   */
  subset?: string;
  /**
   * NEO-616: the print run this card has in the parallel its `subset` names
   * (Pro Set's foil × colour layout, `foil-colour-layout.ts`, and NEO-1131's
   * Variation columns, `card-type-variation-layout.ts`). Present only on a
   * row of such a parallel section, a whole number from 1 up; never on a
   * plain card.
   */
  printRun?: number;
  /**
   * NEO-714: a print run that is known but not serial numbered, printed as
   * "PR25812" or "PR: 25,812" in a name cell, a team cell or part, a bracket
   * of its own ("(PR25812)") or a line's notes (NEO-790: any source's text,
   * wherever the token stands; the last one read is the run, and a plain
   * token wins over a bracketed one in the same cell). Taken off the text it
   * stood in (`splitUnnumberedPrintRun`, `takeUnnumberedPrintRun`); a whole
   * number from 1 to 1,000,000. Never a /N.
   */
  unnumberedPrintRun?: number;
  /**
   * NEO-715: the checklist tags this card MANAGER (the bilingual layout's tag
   * column), so the card is a manager card. A claim about the card, never a
   * team or a name. Set by that layout, and (NEO-915 / NEO-1109) by an "MGR"
   * taken off a name; only ever `true`.
   */
  manager?: true;
  /**
   * NEO-715: the checklist prints this card as a rookie: a capitals "RC" or
   * "ROOKIE" token anywhere in the text the name and team cleaners drop
   * (`rookieClaimOf`), in any layout. "ROOKIE and RC should always be treated
   * the same." A claim about the card, never text: the printed word is read
   * and removed by nothing, so names, teams and numbers read as they did.
   * Only ever `true`.
   */
  rookie?: true;
  /**
   * NEO-743: the card-type chips the checklist prints for the card (TC, CL,
   * LL, AS, HL, RB, PS, AW, CO, DP, IR, PB, 1ST), read like `rookie` out of the text
   * the cleaners drop (`chipClaimsOf`), in any layout. A claim about the card,
   * never text: the printed token is read and removed by nothing, so names,
   * teams and numbers read as they did. Upper-cased, in vocabulary order,
   * never empty (absent when the row prints none). NEO-915 / NEO-1109: then the
   * other tags a name prints as their own word ("Brett Kennedy PC": PC; "SP",
   * "VAR", "ERR"), in the order printed, so a row holds at most
   * `MAX_CLAIMED_CHIPS`. RC is `rookie` and MGR is `manager`, never here.
   */
  chips?: string[];
};

export type SkippedLine = {
  /**
   * 1-based line number in the pasted text or file: the sheet's row number
   * for an .xlsx, the line counted across the document for a PDF.
   */
  line: number;
  /** For a PDF, the page the line is on. */
  page?: number;
  /** For a workbook of several sheets, the sheet the row is on. */
  sheet?: string;
  /** The line as read; a spreadsheet or PDF line's cells joined by " | ". */
  text: string;
  reason: string;
};

/** How the checklist was read: pasted or text-file lines, a delimited file, a spreadsheet, a PDF. */
export type PublishedChecklistFormat = "lines" | "csv" | "tsv" | "xlsx" | "pdf";

export type PublishedChecklistParse = {
  rows: PublishedChecklistRow[];
  skipped: SkippedLine[];
  format: PublishedChecklistFormat;
  /**
   * Present only when some row has a subset (a subset column or a section
   * heading): the distinct subsets of the kept rows, in file order. The
   * dialog lets the operator pick which belong to this set
   * (`filterRowsBySubsets`).
   */
  subsets?: string[];
  /**
   * For a subset named by a heading that sits under a group heading (a
   * heading with no rows of its own, such as Topps' "AUTOGRAPH"), the group.
   * Keyed by subset; absent when no subset has one.
   */
  groups?: Record<string, string>;
  /**
   * The text was over `PUBLISHED_CHECKLIST_MAX_TEXT` and was not read at all:
   * `rows` and `skipped` are empty. The dialog says so instead of a preview.
   */
  tooBig?: true;
};

/** The most rows one checklist may carry; the server refuses more. */
export const PUBLISHED_CHECKLIST_MAX_ROWS = 2000;
/** The longest card number, player or team name kept; longer is skipped. */
export const PUBLISHED_CHECKLIST_MAX_NAME = 120;
/**
 * The longest line read. A real checklist line is well under 200 characters;
 * a longer one is skipped with a reason before any pattern runs on it, so a
 * pasted run of whitespace or junk cannot stall the browser.
 */
export const PUBLISHED_CHECKLIST_MAX_LINE = 2000;
/**
 * The most text read, in characters: the same 2 MB the file picker allows, so
 * a paste cannot get past the limit a file is held to. Over it, nothing is
 * parsed and the result says `tooBig`.
 */
export const PUBLISHED_CHECKLIST_MAX_TEXT = 2 * 1024 * 1024;

type Column = "number" | "players" | "teams" | "subset" | "lastName" | "firstName";

/** The words a header cell may use for each column, compared folded. */
const HEADER_SPELLINGS: Record<Column, readonly string[]> = {
  number: [
    "#",
    "no",
    "num",
    "number",
    "card",
    "card #",
    "card no",
    "card num",
    "card number",
    "cardnumber",
    "card_number",
    "card-number",
    "checklist #",
    "checklist number",
  ],
  players: [
    "player",
    "players",
    "player(s)",
    "player name",
    "player names",
    "playername",
    "player_name",
    "name",
    "names",
    "subject",
    "athlete",
    "athletes",
    "description",
    "card description",
  ],
  teams: [
    "team",
    "teams",
    "team(s)",
    "team name",
    "teamname",
    "team_name",
    "club",
    "franchise",
  ],
  // NEO-591: a publisher that prints the surname and the given name apart.
  lastName: ["last name", "last", "surname", "lastname", "last_name", "family name"],
  firstName: ["first name", "first", "given name", "firstname", "first_name", "forename"],
  subset: [
    "card set",
    "set",
    "set name",
    "subset",
    "sub set",
    "subset name",
    "insert",
    "insert name",
  ],
};

/** "Card No." → "card no". Case, dots and runs of spaces don't count. */
function foldHeader(cell: string): string {
  return cell
    .trim()
    .toLowerCase()
    .replace(/\./g, "")
    .replace(/\s+/g, " ");
}

function columnOf(header: string): Column | null {
  const folded = foldHeader(header);
  for (const key of ["number", "players", "teams", "subset", "lastName", "firstName"] as const) {
    if (HEADER_SPELLINGS[key].includes(folded)) return key;
  }
  return null;
}

/**
 * Whether a row of header columns is a header row. A number column with a
 * player, a team or a Last/First pair; or, with no number column, only the
 * pair (NEO-591): the cards are then unnumbered ("NNO") and the matcher pairs
 * them by player.
 */
function qualifiesAsHeader(columns: ReadonlyArray<Column | null>): boolean {
  const has = (column: Column) => columns.includes(column);
  const pair = has("lastName") && has("firstName");
  if (has("number")) return has("players") || has("teams") || pair;
  return pair;
}

/** One whitespace character, as `String.prototype.trim` counts it. */
const WHITESPACE = /^\s$/;

/** Split one delimited line, honouring double quotes ("" is a literal quote). */
export function splitDelimited(line: string, delimiter: "," | "\t"): string[] {
  const cells: string[] = [];
  let cell = "";
  // Whether `cell` is still all whitespace. Tracked per character rather
  // than by `cell.trim()` at each quote, which re-reads the cell every time
  // and is quadratic on a cell of many quotes.
  let blank = true;
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cell += '"';
          blank = false;
          i++;
        } else {
          quoted = false;
        }
      } else {
        cell += ch;
        if (blank && !WHITESPACE.test(ch)) blank = false;
      }
    } else if (ch === '"' && blank) {
      quoted = true;
      cell = "";
    } else if (ch === delimiter) {
      cells.push(cell);
      cell = "";
      blank = true;
    } else {
      cell += ch;
      if (blank && !WHITESPACE.test(ch)) blank = false;
    }
  }
  cells.push(cell);
  return cells.map((c) => c.trim());
}

/**
 * "Alonso / Schwarber; Soto" → ["Alonso", "Schwarber", "Soto"]. With
 * `andToo` (players only), a spaced "&" or "and" splits as well; "Anderson"
 * stays whole because the word must stand alone.
 */
function splitNames(
  cell: string,
  andToo = false,
  keep: (name: string) => boolean = () => true,
  max = Infinity,
): string[] {
  const names: string[] = [];
  for (const part of cell.split(andToo ? / & | and |[/;]/ : /[/;]/)) {
    // A comma left at either end by a dropped marker ("Trout, RC").
    const name = trimEndSpacesAndCommas(part.replace(/\s+/g, " ").replace(/^[\s,]+/, ""));
    if (name.length === 0 || !keep(name)) continue;
    names.push(name);
    // One past `max` is enough for `overLimit` to skip the row; the rest of
    // a 900-name cell is never cleaned or held.
    if (names.length > max) break;
  }
  return names;
}

/** Bracketed notes — "(Future Stars)", "[SP]", "{photo variation}" — go. */
function dropBracketed(text: string): string {
  let out = text;
  // Repeat so a note inside a note, or two notes, all go.
  for (let i = 0; i < 4; i++) {
    const next = out.replace(/\([^()]*\)|\[[^[\]]*\]|\{[^{}]*\}/g, " ");
    if (next === out) break;
    out = next;
  }
  return out;
}

/** The text of the bracketed notes `dropBracketed` takes out, whole, for a claim read from a note. */
function bracketedNotes(text: string): string {
  const notes: string[] = [];
  let out = text;
  for (let i = 0; i < 4; i++) {
    const next = out.replace(/\([^()]*\)|\[[^[\]]*\]|\{[^{}]*\}/g, (note) => {
      notes.push(note);
      return " ";
    });
    if (next === out) break;
    out = next;
  }
  return notes.join(" ");
}

/**
 * Hobby markers as whole tokens go: RC, SP, SSP, VAR, HOF, AU, 1st, EXCH /
 * Exchange (a redemption), UER (an error card), FBC (first Bowman card), a
 * lone "1/1", and the print runs "/99" and "#/99". A name that merely
 * contains the letters ("Marcus Arcos", "Austin", "Spencer", "Exchanger")
 * stays. The letter markers are matched in capitals only, as checklists print
 * them, except "Exchange", which is also printed in title case.
 */
function dropMarkers(text: string): string {
  return text
    .replace(/(^|[\s,;])1\/1(?=$|[\s,;/])/g, "$1")
    .replace(/(^|[\s,;])#?\/\d+(?=$|[\s,;/])/g, "$1")
    .replace(MARKER_TOKENS, "$1");
}

/** The marker words as whole tokens; the list lives in `lib/cards/print-run-markers.ts`. */
const MARKER_TOKENS = new RegExp(`(^|[\\s,/;])(?:${HOBBY_MARKER_PATTERN})(?=$|[\\s,/;])`, "g");

/** "®" and "™" are never part of a name. */
function dropTrademarks(text: string): string {
  return text.replace(/[®™]/g, "");
}

/** The longest `variationName` kept, in characters. */
export const MAX_VARIATION_NAME = 80;

/**
 * Words that make a note a variation note: "variation(s)", "var", "image",
 * "photo", "SP", "SSP", "short print(s)". Whole words, any case, so "Spencer"
 * and "Imagery" never match; a team bracket ("(A)", "(NL)") or "(RC)" has none.
 */
const VARIATION_WORDS = /(?<![\p{L}\p{N}])(?:variations?|vars?|image|photo|ssp|sp|short[\s-]?prints?)(?![\p{L}\p{N}])/iu;
/** The words that name a variation by what it shows, as against a print marker. */
const VARIATION_DESCRIPTIVE = /(?<![\p{L}\p{N}])(?:variations?|vars?|image|photo|short[\s-]?prints?)(?![\p{L}\p{N}])/iu;
/** The VAR keyword on its own (not "Variation"), with the dot or colon it may carry. */
const VAR_KEYWORD = /(?<![\p{L}\p{N}])var(?![\p{L}\p{N}])\.?:?/giu;
/** Cheap gate: text with none of these cannot hold a variation note. */
const MAY_HOLD_VARIATION = /var|image|photo|sp|short/i;
/**
 * Characters a name never carries: C0 and C1 controls, the bidirectional
 * format characters (U+061C, U+200E/200F, U+202A-202E, U+2066-2069) that can
 * reorder what an operator reads, the zero-width characters (U+200B-200D,
 * U+FEFF), and the line and paragraph separators U+2028/2029.
 */
const CONTROL_CHARS =
  /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/g;
/** A note that is only a print-run marker ("SP", "SSP", "SP, SSP"): no variation name. */
const PRINT_RUN_ONLY = /^(?:(?:ssp|sp)[\s,;/&-]*)+$/i;
/** The most bracket groups looked at in one text. */
const MAX_NOTE_GROUPS = 8;

/** A note as a name: VAR keyword and control characters gone, bounded. "" when nothing is left. */
function variationNameFromNote(note: string): string {
  // NEO-643: cleansed first (junk deleted inside the word), then the rest of
  // the invisible set becomes a space as it always did.
  let name = cleanseExternalName(note)
    .replace(CONTROL_CHARS, " ")
    .replace(VAR_KEYWORD, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,;:\-–—]+|[\s,;:\-–—]+$/g, "");
  if (name.length > MAX_VARIATION_NAME) {
    name = name.slice(0, MAX_VARIATION_NAME);
    // Never end on half of a surrogate pair.
    if (/[\ud800-\udbff]$/.test(name)) name = name.slice(0, -1);
    name = name.replace(/[\s,;:\-–—]+$/g, "");
  }
  return name;
}

/** "RC" or "ROOKIE" as a whole token: capitals only, as `MARKER_TOKENS` reads RC; brackets bound it too. */
const ROOKIE_TOKEN = /(^|[\s,/;()[\]{}])(?:RC|ROOKIE)(?=$|[\s,/;()[\]{}])/;

/**
 * Whether a cell, line or line part prints the card as a rookie (NEO-715):
 * "Holliday RC", "(RC)", "[RC, SP]", "- RC", ", RC", "RC 1st" and the same
 * with ROOKIE. Looks at exactly what `variationNameOf` looks at (the text the
 * cleaners drop) and removes nothing. A card number ("PPR-RC"), a name that
 * merely holds the letters ("Marcus Arcos", "Sutrookie"), title case
 * ("Rookie Premiere") and a lone lowercase "Rookie" are no claim.
 */
export function rookieClaimOf(text: string): boolean {
  return ROOKIE_TOKEN.test(text);
}

/** The chip claim reader lives in `lib/cards/chip-name-tokens.ts`, shared with the marketplace adapters (NEO-743). */
export { chipClaimsOf };

/**
 * Two chip lists as one, each token once: the card-type chips in `CHIP_ORDER`,
 * then (NEO-915) the other tags a name's end held, in the order met.
 */
function mergeChips(a: readonly string[], b: readonly string[]): string[] {
  return inChipOrder([...a, ...b]);
}

/**
 * NEO-915 (Jason, 2026-12-19: "we should store them all"): the tags a name
 * prints, as the row claims them. MGR is the existing `manager` claim and RC the
 * `rookie` one; the rest are chips, kept after the catalogue chips
 * (`mergeChips`).
 */
function claimsOfCodes(codes: readonly string[]): { chips: string[]; manager: boolean; rookie: boolean } {
  return {
    chips: codes.filter((code) => code !== "MGR" && code !== "RC"),
    manager: codes.includes("MGR"),
    rookie: codes.includes("RC"),
  };
}

/**
 * The tags a name cell prints, and its "1st": the tag reader takes "1ST" and
 * FBC only, while a checklist has always claimed "1st" in any case.
 */
function printedTagsIn(text: string, nameTags: NameTagSet): string[] {
  const codes = tagWordsIn(text, nameTags);
  return !codes.includes("1ST") && chipClaimsOf(text, nameTags).includes("1ST") ? [...codes, "1ST"] : codes;
}

/** The tags a set-aside piece may be, built once per tag set. */
const noteTagSets = new WeakMap<NameTagSet, NameTagSet>();

function noteTagsOf(nameTags: NameTagSet): NameTagSet {
  let tags = noteTagSets.get(nameTags);
  if (!tags) {
    tags = new Set([...CODE_NAME_TAGS, ...letterChipsOf(nameTags)]);
    noteTagSets.set(nameTags, tags);
  }
  return tags;
}

/**
 * A line piece set aside as a note: only markers (RC, SP, 1st), card-type
 * letters (NEO-743: " - LL", " - TC CL") or code-table letters (NEO-1109:
 * ", ERR"), never a player or a team. A staff code there is the team ("- BC",
 * ", GA").
 */
function isMarkerOnlyPart(part: string, nameTags: NameTagSet): boolean {
  // NEO-790: a piece that is only a print-run token (" - PR5493", ", PR 5493",
  // " - PR5493 RC") is a marker like RC: a note, never the team.
  const cleaned = takeUnnumberedPrintRun(cleanNamePart(part)).text;
  if (cleaned.trim() === "") return true;
  return isOnlyNameTags(cleaned, noteTagsOf(nameTags));
}

/**
 * NEO-734: a cell that is nothing but a rookie tag ("Rookie", "ROOKIE",
 * "rookie", "RC"), the whole cell. A PDF's tag column prints it beside the
 * team on the cards that are rookies. This is a column's whole cell, not a
 * claim read out of free text, so `rookieClaimOf` (title case inside a name
 * is no claim) is untouched.
 */
const ROOKIE_TAG_CELL = /^(?:rookie|rc)$/i;
export function isRookieTagCell(cell: string): boolean {
  return ROOKIE_TAG_CELL.test(cell.trim());
}

/**
 * The variation name a cell, line or line part carries, or undefined. Looks
 * at exactly what `dropBracketed` and `dropMarkers` take out and removes
 * nothing: the outermost brackets whose text holds a variation word
 * (`VARIATION_WORDS`), a note naming what it shows ("Photo Variation",
 * "Image") ahead of a bare "SP"/"SSP" note, the first such note winning; else
 * a bare "VAR" token (capitals, as `dropMarkers` reads it), named
 * "Variation". An "RC" or team bracket is no variation note.
 */
export function variationNameOf(text: string): string | undefined {
  if (!MAY_HOLD_VARIATION.test(text)) return undefined;
  const matched = matchBrackets(text);
  let marker: string | undefined;
  let groups = 0;
  for (let i = 0; i < text.length && groups < MAX_NOTE_GROUPS; i++) {
    const end = "([{".includes(text[i]) ? matched[i] : -1;
    if (end < 0) continue;
    groups++;
    const inner = text.slice(i + 1, end);
    i = end;
    if (!VARIATION_WORDS.test(inner)) continue;
    const name = variationNameFromNote(inner) || "Variation";
    // "(SP)" / "[SSP]" count a print run; they name no variation.
    if (PRINT_RUN_ONLY.test(name)) continue;
    if (VARIATION_DESCRIPTIVE.test(inner)) return name;
    marker ??= name;
  }
  if (marker !== undefined) return marker;
  const outside = stripBrackets(text, matched);
  return /(^|[\s,/;])VAR(?=$|[\s,/;])/.test(outside) ? "Variation" : undefined;
}

/** `text` with its bracketed groups blanked, so a "VAR" inside one is not read twice. */
function stripBrackets(text: string, matched: Int32Array): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const end = "([{".includes(text[i]) ? matched[i] : -1;
    if (end < 0) {
      out += text[i];
      continue;
    }
    out += " ";
    i = end;
  }
  return out;
}

/** Two-letter bracket contents that are hobby markers, never a league tag. */
const MARKER_TAGS = new Set(["RC", "SP", "AU", "TC"]);

/** A league tag: "(A)", "(N)", "(AA)", "(NL)". */
function isLeagueTag(inner: string): boolean {
  const tag = inner.trim();
  return /^[A-Za-z]{1,2}$/.test(tag) && !MARKER_TAGS.has(tag.toUpperCase());
}

/**
 * A team's brackets, on the path that reads them (NEO-591): only the FIRST
 * bracket of a team survives, and only when it is a league tag, because that
 * is what tells "New York (A)" from "New York (N)". Every later bracket, and
 * a first one that is a note, goes: "New York (A) (RC)" → "New York (A)",
 * "Seattle (RC)" → "Seattle". A team is the text between "/" or ";".
 */
function keepFirstBracket(text: string): string {
  const onlyFirst = (segment: string): string => {
    const matched = matchBrackets(segment);
    let out = "";
    let first = true;
    for (let i = 0; i < segment.length; ) {
      const open = segment[i];
      const end = "([{".includes(open) ? matched[i] : -1;
      if (end < 0) {
        out += open;
        i++;
        continue;
      }
      out += first && open === "(" && isLeagueTag(segment.slice(i + 1, end)) ? segment.slice(i, end + 1) : " ";
      first = false;
      i = end + 1;
    }
    return out;
  };
  return text
    .split(/([/;])/)
    .map((part, i) => (i % 2 === 1 ? part : onlyFirst(part)))
    .join("");
}

/**
 * A cell or line part as a name list reads it: notes, markers and ®/™ gone.
 * With `keepBrackets` a team keeps its first bracket when that is a league
 * tag: a team printed "New York (A)" or "Los Angeles (N)" says which club it
 * is by it (NEO-591); see `keepFirstBracket`.
 */
function cleanNamePart(text: string, keepBrackets = false): string {
  // NEO-643: a name read out of a file is cleansed as it comes in (BSC-style
  // "R\ios" backslashes, soft hyphens, zero-width characters gone; spacing
  // collapsed), whichever source the file was exported from.
  return cleanseExternalName(
    dropTrademarks(dropMarkers(keepBrackets ? keepFirstBracket(text) : dropBracketed(text))),
  );
}

/** Player names that are the card's subject, not a person. */
const NOT_A_PERSON = new Set(["team card", "checklist", "team checklist", "header card"]);
/**
 * Subjects that are not a person by their shape: "Checklist 1-100", "Kansas
 * City Royals Team", "Royals Team Card", "Mets TC", "Team Leaders", "AL
 * Team Leaders".
 */
const NOT_A_PERSON_SHAPES: readonly RegExp[] = [
  /^checklist\b/i,
  /\bteam$/i,
  /\bteam card$/i,
  /\bTC$/,
  /^team leaders\b/i,
  /\bteam leaders$/i,
];

function isNotAPerson(name: string): boolean {
  const folded = name.replace(/\s+/g, " ").trim().toLowerCase();
  if (NOT_A_PERSON.has(folded)) return true;
  const trimmed = name.replace(/\s+/g, " ").trim();
  return NOT_A_PERSON_SHAPES.some((shape) => shape.test(trimmed));
}

/**
 * The subject a cell prints when it names no person: the cell's own words,
 * cleaned as a name is, or "" when the cell holds a person or nothing. The
 * card's name when the card has no player (NEO-645).
 */
function notAPersonSubject(cell: string, nameTags: NameTagSet): string {
  const subject = subjectOf(cell, nameTags);
  return subject !== "" && isNotAPerson(subject) ? dropChipTokens(subject, nameTags) : "";
}

/** What `splitNames` splits a cell on (with `andToo`). */
const NAME_SEPARATORS = / & | and |[/;]/;

/**
 * The players a cell names, at most one past `MAX_CARD_PLAYERS` (enough for
 * `overLimit` to skip the row), and the unnumbered print run its last token
 * gave (NEO-714), which is off the names. `slashOnly` (NEO-1131): the file sets
 * people apart with "/", so "&" and "and" are part of a name.
 */
function readPlayers(
  cell: string,
  nameTags: NameTagSet,
  slashOnly = false,
): { names: string[]; unnumberedPrintRun?: number; codes: string[] } {
  const split = splitCellPrintRun(cell, cleanNamePart);
  // NEO-915: the card-type letters (TC, LL ...) come off with the other tags,
  // but "not a person" is still decided as origin/main decided it, on the text
  // with those letters on it ("Mets TC" is a team card, "Mets" is a name).
  const judged = takeNameTags(split.name, nameTags, { leave: CARD_TYPE_LETTERS }).name;
  return {
    names: splitNames(judged, !slashOnly, (name) => !isNotAPerson(name), MAX_CARD_PLAYERS)
      .map((name) => dropChipTokens(takeNameTags(name, nameTags).name, nameTags))
      .filter((name) => name !== ""),
    // NEO-1109: the claim is read off the cell as printed, brackets and all,
    // less a print run, which is no word of the name ("CM Punk PR847").
    codes: printedTagsIn(takeCellPrintRun(cell).text, nameTags),
    ...(split.unnumberedPrintRun !== undefined
      ? { unnumberedPrintRun: split.unnumberedPrintRun }
      : {}),
  };
}

/**
 * NEO-790: a cell's print run, with a lone token in its own brackets
 * ("(PR5493)", "[PR 5493]") read off the raw text first, because the cleaners
 * drop every bracket as a note and would take it unread, then `clean`, then the
 * token wherever it stands. A plain token wins over a bracketed one in the same
 * cell, as production ("Smith PR6 (PR5)" is Smith, run 6).
 */
function splitCellPrintRun(
  raw: string,
  clean: (text: string) => string,
): { name: string; unnumberedPrintRun?: number } {
  const bracketed = readBracketedUnnumberedPrintRun(raw);
  const split = splitUnnumberedPrintRun(clean(bracketed.name));
  const run = split.unnumberedPrintRun ?? bracketed.unnumberedPrintRun;
  return run === undefined ? { name: split.name } : { name: split.name, unnumberedPrintRun: run };
}

/**
 * NEO-790: the same for a text where the token may be ALL of it (a team cell,
 * a line piece): "PR5493" alone is the run and leaves no text. The plain token
 * wins over a bracketed one, as in `splitCellPrintRun`.
 */
function takeCellPrintRun(raw: string): { text: string; run?: number } {
  const bracketed = readBracketedUnnumberedPrintRun(raw);
  const plain = takeUnnumberedPrintRun(bracketed.name);
  const run = plain.run ?? bracketed.unnumberedPrintRun;
  return run === undefined ? { text: plain.text } : { text: plain.text, run };
}

/**
 * What one team cell or line part says. `teams` holds at most one past
 * `MAX_CARD_TEAMS` (enough for `overLimit` to skip the row) and never holds
 * "No Team": that is reported as `noTeam` instead.
 */
type TeamsRead = {
  teams: string[];
  noTeam: boolean;
  /** NEO-790: the print run the cell printed beside its team ("Miami PR5493"); off the team text. */
  unnumberedPrintRun?: number;
  /**
   * NEO-790: the chip letters the cell ENDS in ("Mariners LL"), taken off the
   * team text the way BSC's team path takes them (`takeTrailingChipTokens`):
   * only a trailing run, so "AS Roma" and "AS Monaco" stay clubs.
   */
  chips?: string[];
  /** The cell was a "Prospect" / "Prospect (X)" claim (`prospect.ts`). */
  prospect: boolean;
  /** Each X a prospect claim named, in order (they are also in `teams`). */
  claimed: string[];
};

/**
 * Where a prospect claim inside a team field starts and ends. A claim is a
 * WHOLE segment: "Prospect" or "Prospect (X)" with only the field's start or
 * end, or a separator, on each side ("/", ";" and ", " always; in a line also
 * a spaced dash and a run of dots). Text that merely holds the word ("Top
 * Prospect (Oklahoma)", "Prospect (X) Rookie") is no claim and is not listed.
 * Brackets after the first are notes and belong to the claim.
 * `readProspectCell` decides each candidate, so the client and the server
 * read a claim alike.
 */
function prospectClaimSpans(
  text: string,
  inLine: boolean,
): Array<{ start: number; end: number; team: string | null }> {
  const spans: Array<{ start: number; end: number; team: string | null }> = [];
  // One pass over the text, however many "prospect (" it repeats.
  const matched = matchBrackets(text);
  const word = /\bprospect\b/gi;
  const separator = (i: number): boolean => {
    const c = text[i];
    if (c === "/" || c === ";" || c === "," || c === "…") return true;
    if (!inLine) return false;
    if (c === "-" || c === "–" || c === "—") return /\s/.test(text[i - 1] ?? "") && /\s/.test(text[i + 1] ?? "");
    return c === "." && text.slice(Math.max(0, i - 2), i + 1) === "...";
  };
  for (let found = word.exec(text); found; found = word.exec(text)) {
    const start = found.index;
    let end = start + found[0].length;
    let at = end;
    while (text[at] === " ") at++;
    if (text[at] === "(") {
      const close = matched[at];
      // X is the first bracket; brackets after it are notes and go with it.
      if (close >= 0) end = bracketedNotesEnd(text, close + 1, matched);
    }
    word.lastIndex = end;
    let before = start - 1;
    while (before >= 0 && /\s/.test(text[before])) before--;
    let after = end;
    while (after < text.length && /\s/.test(text[after])) after++;
    // The dash after a claim (inLine) must have a space on both sides too, so
    // "after" is the dash itself or a dot run's first dot.
    const afterIsSeparator =
      after >= text.length ||
      separator(after) ||
      (inLine && text.slice(after, after + 3) === "...");
    if (before >= 0 && !separator(before)) continue;
    if (!afterIsSeparator) continue;
    const claim = readProspectCell(text.slice(start, end));
    if (claim) spans.push({ start, end, team: claim.team });
  }
  return spans;
}

/** X as the row carries it: brackets kept (a nested "(AA)" names the team), spacing collapsed. */
function prospectX(team: string | null): string {
  return team === null ? "" : cleanNamePart(team, true).replace(/\s+/g, " ").trim();
}

/** The word "Prospect" as a whole team name: never a team, whatever left it bare. */
function isBareProspectName(name: string): boolean {
  return name.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase() === "prospect";
}

/**
 * What one team cell says. A WHOLE "Prospect" / "Prospect (X)" cell, or a
 * "/"-, ";"- or ","-separated segment of one, is the prospect claim; its X is
 * the card's team and joins `teams` after the cell's other teams. The word
 * alone never travels as a team name, even when something else left it bare.
 */
function teamsFrom(
  cell: string,
  nameTags: NameTagSet,
  keepBrackets = false,
  readProspect = true,
): TeamsRead {
  // NEO-790, Jason: a PR on the team is read ("this is true of all attributes
  // not just Print Run"): "Miami Hurricanes PR5493", "(PR5493)" and a cell
  // that is only "PR5493" give the run and leave no team text behind.
  const found = takeCellPrintRun(cell);
  // And the trailing chip letters, as BSC's team path reads them ("Mariners
  // LL" is the team Mariners and the LL chip; "AS Roma" is a club).
  const trailing = takeTrailingChipTokens(found.text, nameTags);
  const read = teamsFromText(trailing.name, keepBrackets, readProspect);
  return {
    ...read,
    ...(found.run !== undefined ? { unnumberedPrintRun: found.run } : {}),
    ...(trailing.chips.length > 0 ? { chips: trailing.chips } : {}),
  };
}

function teamsFromText(cell: string, keepBrackets: boolean, readProspect: boolean): TeamsRead {
  let prospect = false;
  const claimedTeams: string[] = [];
  let text = cell;
  if (readProspect && /prospect/i.test(cell)) {
    const spans = prospectClaimSpans(cell, false);
    if (spans.length > 0) {
      prospect = true;
      let rest = "";
      let from = 0;
      for (const span of spans) {
        rest += `${cell.slice(from, span.start)}/`;
        from = span.end;
        const x = prospectX(span.team);
        if (x !== "" && !claimedTeams.includes(x)) claimedTeams.push(x);
      }
      text = rest + cell.slice(from);
    }
  }
  // "None", "N/A", "No team listed", "-": no claim, the same as blank (D2).
  if (isNoClaimTeamText(text)) {
    return { teams: [...claimedTeams], noTeam: false, prospect, claimed: claimedTeams };
  }
  let noTeam = false;
  const teams = splitNames(
    cleanNamePart(text, keepBrackets),
    false,
    (name) => {
      if (isBareProspectName(name)) return false;
      if (!isNoTeamText(name)) return true;
      noTeam = true;
      return false;
    },
    MAX_CARD_TEAMS,
  );
  for (const x of claimedTeams) if (!teams.includes(x)) teams.push(x);
  return { teams, noTeam, prospect, claimed: claimedTeams };
}

/**
 * The team fields a row carries, from what its team cells said. A bare
 * "Prospect" is the card showing no team, so it also makes the No Team claim
 * unless the row names another team (NEO-591). `conflict` is "No Team" beside
 * a team the card shows, which contradicts itself.
 */
function teamClaims(
  teams: readonly string[],
  noTeam: boolean,
  prospect: boolean,
  claimed: readonly string[] = [],
): {
  noTeam: boolean;
  conflict: boolean;
  fields: Pick<PublishedChecklistRow, "prospect" | "prospectClaimedTeams">;
} {
  const conflict = noTeam && teams.length > 0;
  const mixed = prospect ? mixedProspectClaim(teams, claimed) : undefined;
  return {
    noTeam: noTeam || (prospect && teams.length === 0),
    conflict,
    fields: prospect
      ? { prospect: true as const, ...(mixed ? { prospectClaimedTeams: mixed } : {}) }
      : {},
  };
}

/**
 * A person from a Last Name cell and a First Name cell: "Luis" + "De La
 * Torre" → "Luis De La Torre". Each part is cleaned but never split on "/",
 * "&" or "and": a surname is one thing.
 */
function personName(first: string, last: string): string {
  const part = (text: string) =>
    trimEndSpacesAndCommas(cleanNamePart(text).replace(/\s+/g, " ").replace(/^[\s,]+/, ""));
  return `${part(first)} ${part(last)}`.trim();
}

/** The subject of a player cell or part, for the "not a person" test. */
function subjectOf(cell: string, nameTags: NameTagSet): string {
  // NEO-871: read as the names are, without their tags, so a "Royals Team CO"
  // cell is the same subject on both reads. NEO-915: the card-type letters stay
  // on it ("Mets TC"), as they did before they were tags.
  const named = splitUnnumberedPrintRun(cleanNamePart(cell)).name;
  return splitNames(takeNameTags(named, nameTags, { leave: CARD_TYPE_LETTERS }).name).join(" / ");
}

/** A card number: one token with at least one digit ("60", "BDC-12", "US1", "T-34"). */
const NUMBER_TOKEN = /^#?([A-Za-z0-9][A-Za-z0-9.-]*)$/;
/**
 * An insert's letter code, capitals on both sides of a hyphen: "RA-MT",
 * "DA-TJ", "CPA-JH". Capitals only, so a hyphenated name leading a line
 * ("Jean-Carlos") is never taken for a number.
 */
const LETTER_CODE = /^[A-Z]{1,6}(?:-[A-Z]{1,6})+$/;

/**
 * A free-text line's leading number: one token that holds a digit or is a
 * capitals letter code, so a name leading a line is never read as one.
 */
function cleanNumber(raw: string): string | null {
  const token = cleanColumnNumber(raw);
  if (!token) return null;
  if (!/\d/.test(token) && !LETTER_CODE.test(token)) return null;
  return token;
}

/**
 * A number column's cell: the column says it is a card number, so any one
 * token of letters, digits, "." and "-" is read as printed, case kept ("a",
 * "PPR-DLa", "TBD", "1a"). Two words ("BDC 12") are not a number.
 */
function cleanColumnNumber(raw: string): string | null {
  const token = numberToken(raw);
  if (!token || !NUMBER_TOKEN.test(token)) return null;
  return token;
}

/** The number an unnumbered card's row carries, as checklists print it. */
export const NO_NUMBER = "NNO";
/** Said for a line that counts the set ("200 cards"). */
export const LOOKS_LIKE_A_COUNT = "Looks like a count, not a card";

function isNno(raw: string): boolean {
  return numberToken(raw).toUpperCase() === "NNO";
}

const COUNT_LINE = /^\d+ cards?\.?$/i;

/** The raw number cell or first word, without a leading "#" or a trailing "." / ":". */
function numberToken(raw: string): string {
  return raw.trim().replace(/^#/, "").replace(/[.:]$/, "");
}

/**
 * A season, "1995-96", "2024/25", "1999–2000": a title line's leading word
 * ("1995-96 Fort Worth Fire team set"), never a card number.
 */
const SEASON = /^(19|20)\d{2}[-/–]\d{2,4}$/;

/** Said for a line whose leading number is the set's year or a season. */
export const LOOKS_LIKE_A_TITLE = "Looks like a title, not a card";

/**
 * A number that is the set's own year ("2024" on a 2024 set's heading line)
 * or a season reads as a title, not a card. `setYear` is the 4-digit year,
 * already pulled out of the set's year value.
 */
function readsAsTitle(raw: string, setYear: string | null): boolean {
  const token = numberToken(raw);
  return SEASON.test(token) || (setYear !== null && token === setYear);
}

/** "1995", "1995-96", 1995 → "1995"; anything without a leading 4-digit year → null. */
function fourDigitYear(year: string | number | null | undefined): string | null {
  if (year === null || year === undefined) return null;
  const match = /^\s*((?:19|20)\d{2})(?!\d)/.exec(String(year));
  return match ? match[1] : null;
}

/**
 * Which limit, if any, a row breaks. The name counts are the server's own
 * caps (`checkPublishedChecklist` refuses the WHOLE checklist over either),
 * and skipping such a row also keeps a file of 900-name cells from holding
 * a million names in the preview.
 */
function overLimit(row: PublishedChecklistRow): string | null {
  if (row.number.length > PUBLISHED_CHECKLIST_MAX_NAME) return "Card number is too long";
  if (row.players.length > MAX_CARD_PLAYERS) return `More than ${MAX_CARD_PLAYERS} players on one card`;
  if (row.teams.length > MAX_CARD_TEAMS) {
    return `More than ${MAX_CARD_TEAMS} teams on one card`;
  }
  if (row.players.some((p) => p.length > PUBLISHED_CHECKLIST_MAX_NAME)) {
    return "A player name is too long";
  }
  if (row.teams.some((t) => t.length > PUBLISHED_CHECKLIST_MAX_NAME)) {
    return "A team name is too long";
  }
  if (row.cardName !== undefined && row.cardName.length > PUBLISHED_CHECKLIST_MAX_NAME) {
    return "A card name is too long";
  }
  if (row.subset !== undefined && row.subset.length > PUBLISHED_CHECKLIST_MAX_NAME) {
    return "The section name is too long";
  }
  // NEO-915: the codes off a name's end are chips; a row past the cap is skipped
  // here, so one bad row cannot refuse the whole upload.
  if (row.chips !== undefined && row.chips.length > MAX_CLAIMED_CHIPS) {
    return `More than ${MAX_CLAIMED_CHIPS} tags on one card`;
  }
  return null;
}

/** A name suffix a ", " may come before without starting the team. */
const NAME_SUFFIX = /^(?:jr|sr|ii|iii|iv|v)\.?(?=$|[\s,])/i;

/**
 * The players text and the team text of a line, after its number. Bracketed
 * notes go first, so a dash or comma inside a note never splits. Separators,
 * in order: the last spaced dash (a run of 3+ dots and an unspaced em/en dash
 * between words count as one); else, with the name-suffix parts ("Jr.")
 * joined back, exactly two ", " parts are player and team, and three or more
 * are a player list with no team. A part after the first that holds only
 * markers (" - SP", ", RC") is a note, never the team.
 */
function splitPlayerAndTeam(rest: string, nameTags: NameTagSet): { playerPart: string; teamPart: string; notes: string } {
  // Whitespace runs collapse to one space first: splitting on
  // `\s+[-–—]\s+` directly backtracks over every run and is quadratic in
  // its length (100k spaces took seconds on the main thread).
  const text = dropBracketed(rest)
    .replace(/\s+/g, " ")
    .replace(/ ?(?:\.{3,}|…+) ?/g, " - ")
    .replace(/(\p{L})[–—](\p{L})/gu, "$1 - $2")
    .trim();
  // The pieces set aside as notes (" - SP", ", RC", " - 1st") are neither the
  // name nor the team; they come back as `notes`, so their tags still count.
  const notes: string[] = [];
  const parts = text
    .split(/ [-–—] /)
    .map((part) => part.replace(/^[-–—] ?| ?[-–—]$/g, "").trim())
    .filter((part, i) => {
      const keep = i === 0 || !isMarkerOnlyPart(part, nameTags);
      if (!keep) notes.push(part);
      return keep;
    });
  if (parts.length > 1) {
    // The team follows the LAST spaced dash, so a hyphenated name
    // ("Jean-Carlos", "Ryu Hyun-jin") stays in one piece.
    return {
      playerPart: parts.slice(0, -1).join(" - "),
      teamPart: parts[parts.length - 1],
      notes: notes.join(" "),
    };
  }
  // No dash: the ", " parts decide. A suffix part ("Jr.") joins the name
  // before it; a part after the first holding only markers (", RC") is a note.
  const commaParts: string[] = [];
  for (const piece of (parts[0] ?? "").split(", ")) {
    if (commaParts.length > 0 && NAME_SUFFIX.test(piece)) {
      commaParts[commaParts.length - 1] += `, ${piece}`;
    } else if (commaParts.length === 0 || !isMarkerOnlyPart(piece, nameTags)) {
      commaParts.push(piece);
    } else {
      notes.push(piece);
    }
  }
  // Exactly two: player, team ("Shohei Ohtani, Los Angeles Dodgers"). Three
  // or more is a list of players ("Alonso, Schwarber, Soto") and names no
  // team: a wrong team would be a claim that holds back the BSC lookup
  // (wrapper rule 8), so a list is never read as one.
  const noteText = notes.join(" ");
  if (commaParts.length === 2) {
    return { playerPart: commaParts[0], teamPart: commaParts[1], notes: noteText };
  }
  if (commaParts.length >= 3) {
    return { playerPart: commaParts.join(" / "), teamPart: "", notes: noteText };
  }
  return { playerPart: commaParts[0] ?? "", teamPart: "", notes: noteText };
}

/** Marks a set-aside prospect claim in a line (control characters a line cannot carry). */
const CLAIM_OPEN = "\u0001";
const CLAIM_CLOSE = "\u0002";
const CLAIM_MARK = /\u0001(\d+)\u0002/g;

/**
 * Set each whole prospect claim of a line aside as a numbered marker, so the
 * split into player and team (which drops brackets) cannot turn "Prospect
 * (X)" into a bare "Prospect". `claims[n]` is the n-th claim's raw text.
 */
function protectProspectClaims(rest: string): { text: string; claims: string[] } {
  const text = rest.replace(/[\u0001\u0002]/g, " ");
  if (!/prospect/i.test(text)) return { text, claims: [] };
  const spans = prospectClaimSpans(text, true);
  const claims: string[] = [];
  let out = "";
  let from = 0;
  for (const span of spans) {
    out += `${text.slice(from, span.start)}${CLAIM_OPEN}${claims.length}${CLAIM_CLOSE}`;
    claims.push(text.slice(span.start, span.end));
    from = span.end;
  }
  return { text: out + text.slice(from), claims };
}

/** Put the claims' own text back (a claim that sat in the player part). */
function restoreProspectClaims(text: string, claims: readonly string[]): string {
  return text.replace(CLAIM_MARK, (mark, n: string) => claims[Number(n)] ?? mark);
}

/**
 * The prospect claims in a line's team part: each marker is removed (a "/"
 * stands in, so the teams around it still split) and its claim returned as
 * the X it names, or null for a bare one.
 */
function takeProspectClaims(
  teamPart: string,
  claims: readonly string[],
): { text: string; claims: Array<string | null> } {
  const taken: Array<string | null> = [];
  const text = teamPart.replace(CLAIM_MARK, (_mark, n: string) => {
    const claim = claims[Number(n)] === undefined ? null : readProspectCell(claims[Number(n)]);
    if (claim) taken.push(claim.team);
    return "/";
  });
  return { text, claims: taken };
}

/**
 * The published line format, one line:
 * `<number> <players>[ - <teams>][ (note)]`.
 */
function parseLine(
  text: string,
  setYear: string | null,
  nameTags: NameTagSet,
): PublishedChecklistRow | { reason: string } {
  // `[\s\S]*`, not `.*`: a "\u2028" left in the line stops `.*` short of
  // the end, and the failed `$` then retries every shorter first word
  // (quadratic per line; a 2 MB file of such lines took over 2 s).
  const match = /^\s*(\S+)\s*([\s\S]*)$/.exec(text);
  if (match && readsAsTitle(match[1], setYear)) return { reason: LOOKS_LIKE_A_TITLE };
  const noNumber = match !== null && isNno(match[1]);
  const number = noNumber ? NO_NUMBER : match ? cleanNumber(match[1]) : null;
  if (!match || !number) return { reason: "No card number at the start" };
  // A line's brackets are notes ("(Future Stars)") and are dropped before the
  // team is split off, which would turn "Prospect (X)" into a bare "Prospect".
  // So each whole prospect claim is set aside first, as a marker the split
  // cannot touch, and read back from the team part afterwards.
  const protectedRest = protectProspectClaims(match[2]);
  // NEO-790: a lone PR token in its own brackets, in the name or the team part,
  // is read off the line before the split drops every bracket as a note.
  const bracketedRun = readBracketedUnnumberedPrintRun(protectedRest.text);
  const lineText = bracketedRun.name;
  // Read from the raw line, ahead of everything below that drops a note.
  const variationName = variationNameOf(match[2]);
  const rookie = rookieClaimOf(match[2]);
  const split = splitPlayerAndTeam(lineText, nameTags);
  // NEO-743: the chips a line claims are read from its name part and its notes
  // (the bracketed ones and the pieces the split sets aside). The team part
  // gives only the chips it ENDS in (NEO-790, below): "AS Roma" and "AS Monaco"
  // are clubs, not All-Stars. The name part's own tags are `readPlayers`'.
  const nameChips = chipClaimsOf([bracketedNotes(lineText), split.notes].join(" "), nameTags);
  // NEO-1109: every tag in a set-aside piece is the card's. A bracket gives the
  // code-table letters too (a name's own brackets are read by `readPlayers`);
  // team names are not read for tags, and "(GA)" beside one is Georgia.
  const noteTags = [
    ...tagWordsIn(split.notes, nameTags),
    ...tagWordsIn(bracketedNotes(lineText), nameTags).filter((code) => CODE_NAME_TAGS.includes(code)),
  ];
  let playerPart = restoreProspectClaims(split.playerPart, protectedRest.claims);
  let teamPart = split.teamPart;
  // "88 No Team": the only words after the number are the claim, so they are
  // the team part, never a player called "No Team".
  if (teamPart === "" && isNoTeamText(cleanNamePart(playerPart))) {
    teamPart = playerPart;
    playerPart = "";
  }
  const { names: players, unnumberedPrintRun: nameRun, codes } = readPlayers(playerPart, nameTags);
  // NEO-915: the codes taken off the name are the card's claims, MGR the manager one.
  const codeClaims = claimsOfCodes([...codes, ...noteTags]);
  // The claims in the team part; any other marker was in the player part and
  // is back as the text it was. What is left of the team part is plain text:
  // the word "Prospect" in it is not a claim (its brackets are gone).
  const teamClaimsRead = takeProspectClaims(teamPart, protectedRest.claims);
  const plain = teamsFrom(teamClaimsRead.text, nameTags, false, false);
  // Each claim's X is the card's printed team, after the line's other teams.
  const teams = [...plain.teams];
  const claimed: string[] = [];
  for (const claim of teamClaimsRead.claims) {
    const x = prospectX(claim);
    if (x === "") continue;
    claimed.push(x);
    if (!teams.includes(x)) teams.push(x);
  }
  const read: TeamsRead = {
    teams,
    noTeam: plain.noTeam,
    prospect: teamClaimsRead.claims.length > 0,
    claimed,
  };
  const claims = teamClaims(teams, read.noTeam, read.prospect, read.claimed);
  if (claims.conflict) return { reason: NO_TEAM_AND_A_TEAM };
  const chips = mergeChips(mergeChips(nameChips, plain.chips ?? []), codeClaims.chips);
  // NEO-790: the run may sit in the name, a bracket, the team part or a
  // set-aside piece (" - PR5493"). The name's run wins, as it always has;
  // the others only fill after it, first one in this order wins.
  const unnumberedPrintRun =
    nameRun ??
    plain.unnumberedPrintRun ??
    bracketedRun.unnumberedPrintRun ??
    takeUnnumberedPrintRun(split.notes).run;
  // A line that names no person but prints a subject ("Checklist", "Team
  // Card") keeps it as the card's name (NEO-645).
  const subject = players.length === 0 ? notAPersonSubject(playerPart, nameTags) : "";
  if (players.length === 0 && teams.length === 0 && !claims.noTeam && subject === "") {
    return { reason: "No player or team after the number" };
  }
  return {
    number,
    players,
    teams,
    ...(subject !== "" ? { cardName: subject } : {}),
    ...(noNumber ? { noNumber: true as const } : {}),
    ...(claims.noTeam ? { noTeam: true as const } : {}),
    ...claims.fields,
    ...(variationName !== undefined ? { variationName } : {}),
    ...(unnumberedPrintRun !== undefined ? { unnumberedPrintRun } : {}),
    ...(rookie || codeClaims.rookie ? { rookie: true as const } : {}),
    ...(codeClaims.manager ? { manager: true as const } : {}),
    ...(chips.length > 0 ? { chips } : {}),
  };
}

type Delimited = { delimiter: "," | "\t"; columns: Array<Column | null>; header: boolean };

function detectDelimited(firstLine: string): Delimited | null {
  for (const delimiter of ["\t", ","] as const) {
    if (!firstLine.includes(delimiter)) continue;
    const columns = splitDelimited(firstLine, delimiter).map(columnOf);
    if (qualifiesAsHeader(columns)) {
      return { delimiter, columns, header: true };
    }
  }
  return null;
}

/**
 * No header: when most non-blank lines carry two or more of one delimiter
 * after a one-word first cell ("1\tMike Trout\tLos Angeles Angels",
 * `1,Mike Trout,"Los Angeles Angels"`), the columns are number, player,
 * team. Tabs are tried first. Over-long lines don't count either way.
 */
function detectPositional(lines: readonly string[], from: number): Delimited | null {
  for (const delimiter of ["\t", ","] as const) {
    let content = 0;
    let shaped = 0;
    for (let i = from; i < lines.length; i++) {
      const line = lines[i];
      if (line.trim() === "" || line.length > PUBLISHED_CHECKLIST_MAX_LINE) continue;
      content++;
      if (!line.includes(delimiter)) continue;
      const cells = splitDelimited(line, delimiter);
      if (cells.length >= 3 && /^\S+$/.test(cells[0])) shaped++;
    }
    if (content > 0 && shaped * 2 > content) {
      return { delimiter, columns: ["number", "players", "teams"], header: false };
    }
  }
  return null;
}

/**
 * Rows a file with subsets carries, narrowed to the subsets the operator
 * chose. A row with no subset (its cell was blank and no heading came before
 * it) is kept: nothing says it belongs elsewhere. Pure; the input is not
 * touched.
 */
export function filterRowsBySubsets<T extends { subset?: string }>(
  rows: readonly T[],
  chosen: readonly string[],
): T[] {
  const keep = new Set(chosen);
  return rows.filter((row) => row.subset === undefined || keep.has(row.subset));
}

/**
 * The most rows one parse reads (NEO-496: the set-level limit). Past it a
 * row is skipped with `pastLimit`. A per-leaf checklist is then held to
 * `PUBLISHED_CHECKLIST_MAX_ROWS` AFTER the operator ticks its subsets
 * (`capLeafRows`), so a file of many subsets can still give one leaf its
 * 300 rows.
 */
export const PUBLISHED_CHECKLIST_MAX_TOTAL_ROWS = 50_000;

/**
 * Said for a row past a card limit. With `canUntick` (the default: the file
 * has sections the operator can leave out) "Over 2,000 cards. Untick a
 * section to make room."; without, the way forward is the file itself.
 */
export function pastLimit(limit: number, canUntick = true): string {
  const over = `Over ${limit.toLocaleString("en-US")} cards.`;
  return canUntick ? `${over} Untick a section to make room.` : `${over} Trim the file down to this list.`;
}

/** Said for a row past the most one checklist file may hold. */
export function pastFileLimit(limit: number): string {
  return `Over ${limit.toLocaleString("en-US")} cards. Upload just this set's checklist.`;
}

/**
 * The rows one leaf may use: the first `PUBLISHED_CHECKLIST_MAX_ROWS`, and
 * how many past it were left off. The dialog runs it on the ticked subsets'
 * rows (`filterRowsBySubsets`) and says how many were dropped.
 */
export function capLeafRows<T>(rows: readonly T[]): { rows: T[]; dropped: number } {
  if (rows.length <= PUBLISHED_CHECKLIST_MAX_ROWS) return { rows: [...rows], dropped: 0 };
  return {
    rows: rows.slice(0, PUBLISHED_CHECKLIST_MAX_ROWS),
    dropped: rows.length - PUBLISHED_CHECKLIST_MAX_ROWS,
  };
}

/** Said for a line above the header row it was found under. */
export const ABOVE_THE_HEADER = "Above the column headings";
/** How many non-blank lines (or rows) are searched for the header. */
export const HEADER_SEARCH_LINES = 20;
/** Said for a spreadsheet row or PDF line holding one cell that is not a heading. */
export const ONE_CELL_ONLY = "Only one column here, so it isn't a card";
/** Said for a PDF line with more cells than number, player and team. */
export const TOO_MANY_COLUMNS = "More columns than number, player and team";
/** Said in set mode for a row above the first section heading or with a blank subset. */
export const NOT_IN_A_SECTION = "Not under any section heading";
/** Said where a spreadsheet or PDF was too long to read to the end. */
export const NOT_READ_PAST_HERE =
  "File's too long. We stopped here. Split it and upload this set's part.";

/** What the caller knows about the set the checklist is for. */
export type PublishedChecklistOptions = {
  /**
   * NEO-915 — the tags a name's end may hold (`nameTagSetOf` over the Tags
   * list, `api.attributeTags.list`): a trailing run of them comes off a player
   * cell and is the card's claim (a chip; MGR is `manager`). Required, never
   * defaulted, so a file is never read with a list nobody chose: a caller that
   * has not got the list yet does not parse.
   */
  nameTags: NameTagSet;
  /**
   * The set's year ("1995", or a season such as "1995-96": its first year is
   * used). A line whose card number is that year is a title line, skipped
   * with `LOOKS_LIKE_A_TITLE`.
   */
  setYear?: string | number | null;
  /**
   * "leaf" (the default): with fewer than two subsets, rows past
   * `PUBLISHED_CHECKLIST_MAX_ROWS` are skipped, as the one leaf would use
   * them all. With two or more, every row (up to
   * `PUBLISHED_CHECKLIST_MAX_TOTAL_ROWS`) is returned and the caller caps
   * after the ticks (`capLeafRows`). "set": no per-leaf cap at all;
   * `checklist-sections.ts` applies the set's own limits.
   */
  mode?: "leaf" | "set";
};

/**
 * A section heading: one non-blank cell (or a whole line) in capitals, such
 * as "FUTURE STARS" or "CLASS OF 2026 COOPERSTOWN CALLS". Not a heading: a
 * lone card number or letter code ("RA-MT", "NNO"), markers only ("RC"), a
 * count ("200 CARDS"), anything with a small letter, or a name over the
 * name limit. "®" and "™" are dropped from the name.
 */
export function headingText(cells: readonly string[]): string | null {
  let only: string | null = null;
  for (const cell of cells) {
    if (cell.trim() === "") continue;
    if (only !== null) return null;
    only = cell;
  }
  if (only === null) return null;
  const text = dropTrademarks(only).replace(/\s+/g, " ").trim();
  if (text.length === 0 || text.length > PUBLISHED_CHECKLIST_MAX_NAME) return null;
  if (/\p{Ll}/u.test(text)) return null;
  if ((text.match(/\p{Lu}/gu) ?? []).length < 2) return null;
  if (isNno(text) || cleanNumber(text) !== null) return null;
  if (COUNT_LINE.test(text)) return null;
  if (cleanNamePart(text).trim() === "") return null;
  return text;
}

/**
 * Which section each row falls in, as the file goes.
 *
 * - A subset cell names its row's subset; the same name anywhere in the file
 *   is the same subset (the file says so).
 * - Otherwise the latest heading does. A heading followed straight by
 *   another heading, with no rows of its own, is a group label ("BASE",
 *   "INSERT", "AUTOGRAPH") for the headings after it.
 * - The same heading again with no other heading between (a heading
 *   repeated at the top of the next page) continues its section. Met again
 *   later, it is another section: named "<group> <heading>" when that is
 *   free, else with " (2)", " (3)"… after it.
 */
class SectionTracker {
  private heading: string | null = null;
  private assigned: string | null = null;
  private headingRows = 0;
  private group: string | null = null;
  /** In a tab with a subset column, the tab's name: its subsets' group. */
  private sheetGroup: string | null = null;
  private readonly used = new Set<string>();
  readonly groups = new Map<string, string>();
  sawHeadingRow = false;

  onHeading(name: string): void {
    if (name === this.heading) return;
    if (this.heading !== null && this.headingRows === 0) {
      // A tab's own name repeated as its first heading ("Base" tab, "BASE")
      // is the same section, not a group over it.
      const sameAsTab = this.heading.toLowerCase() === name.toLowerCase();
      if (!sameAsTab) this.group = this.heading;
    }
    this.heading = name;
    this.assigned = null;
    this.headingRows = 0;
  }

  /**
   * A workbook's next tab begins: nothing above carries over. Without a
   * subset column the tab's name is the heading its rows sit under (a heading
   * met before any row makes it their group instead); with one, the tab's
   * name is the group of the subsets it names.
   */
  startSheet(name: string, hasSubsetColumn: boolean): void {
    this.heading = null;
    this.assigned = null;
    this.headingRows = 0;
    this.group = null;
    this.sheetGroup = null;
    const clean = dropTrademarks(name).replace(/\s+/g, " ").trim();
    if (clean === "") return;
    if (hasSubsetColumn) this.sheetGroup = clean;
    else this.heading = clean;
  }

  /**
   * A new side-by-side block of a page begins (NEO-591): nothing above it
   * carries over, but the names already used stay used, so two blocks that
   * share a heading are still told apart.
   */
  startBlock(): void {
    this.heading = null;
    this.assigned = null;
    this.headingRows = 0;
    this.group = null;
  }

  /** The subset of a row about to be kept; `cell` is its subset cell ("" when none). */
  subsetFor(cell: string): string | undefined {
    this.headingRows++;
    if (cell !== "") {
      this.used.add(cell);
      if (this.sheetGroup !== null && !this.groups.has(cell)) this.groups.set(cell, this.sheetGroup);
      return cell;
    }
    if (this.heading === null) return undefined;
    if (this.assigned === null) {
      this.assigned = this.uniqueName(this.heading);
      this.used.add(this.assigned);
      const group = this.group ?? this.sheetGroup;
      if (group !== null) this.groups.set(this.assigned, group);
    }
    this.sawHeadingRow = true;
    return this.assigned;
  }

  private uniqueName(heading: string): string {
    if (!this.used.has(heading)) return heading;
    const prefixed = this.group !== null ? `${this.group} ${heading}` : heading;
    if (prefixed.length <= PUBLISHED_CHECKLIST_MAX_NAME && !this.used.has(prefixed)) return prefixed;
    const base = prefixed.length <= PUBLISHED_CHECKLIST_MAX_NAME - 6 ? prefixed : heading;
    for (let n = 2; ; n++) {
      const candidate = `${base} (${n})`;
      if (!this.used.has(candidate)) return candidate;
    }
  }
}

/** A row read from cells, or why the cells gave none. */
type CellsRead = { row: PublishedChecklistRow; subsetCell: string } | { reason: string };

/**
 * Read one row from cells already lined up with their columns. Shared by a
 * headered CSV / TSV, a positional one, a spreadsheet and a PDF.
 * `numberCells` "column" trusts any one-word token in the number column
 * (NEO-489); "free" needs a digit or a capitals letter code (a PDF line has
 * no declared column).
 */
function rowFromColumns(
  columns: ReadonlyArray<Column | null>,
  cells: readonly string[],
  setYear: string | null,
  nameTags: NameTagSet,
  numberCells: "column" | "free" = "column",
  options: { keepBrackets?: boolean; slashOnly?: boolean } = {},
): CellsRead {
  let number: string | null = null;
  let noNumber = false;
  const lastNames: string[] = [];
  const firstNames: string[] = [];
  // NEO-591: Last/First columns with no number column: unnumbered cards.
  if (
    !columns.includes("number") &&
    columns.includes("lastName") &&
    columns.includes("firstName")
  ) {
    number = NO_NUMBER;
    noNumber = true;
  }
  let numberCell = "";
  let subset = "";
  // The first subject a name cell printed that is not a person (NEO-645).
  let notAPerson = "";
  let noTeam = false;
  let prospect = false;
  const claimedTeams: string[] = [];
  const players: string[] = [];
  const teams: string[] = [];
  let variationName: string | undefined;
  let unnumberedPrintRun: number | undefined;
  // NEO-790: a run printed beside a team; it only fills after the name cells'.
  let teamPrintRun: number | undefined;
  let rookie = false;
  let chips: string[] = [];
  // NEO-915: the codes taken off the names' ends; MGR is the manager claim.
  let manager = false;
  const takeCodes = (codes: readonly string[]) => {
    const claims = claimsOfCodes(codes);
    chips = mergeChips(chips, claims.chips);
    if (claims.manager) manager = true;
  };
  columns.forEach((column, c) => {
    const cell = cells[c] ?? "";
    // The first variation note among the name and team cells; the number and
    // subset cells never hold one.
    if (variationName === undefined && column !== "number" && column !== "subset") {
      variationName = variationNameOf(cell);
    }
    // NEO-715: the same cells, read for a rookie claim.
    if (!rookie && column !== "number" && column !== "subset") rookie = rookieClaimOf(cell);
    // NEO-743: and for the card-type chips (each token once). A team cell
    // claims only the chips it ENDS in (NEO-790, below): "AS Roma" and "AS
    // Monaco" are clubs, not All-Stars. NEO-1109: a name cell's tags are read
    // with the names, below, where a tag that starts a name stays part of it.
    if (column === null) {
      chips = mergeChips(chips, chipClaimsOf(cell, nameTags));
    }
    if (column === "number" && numberCell === "") {
      numberCell = cell;
      noNumber = isNno(cell);
      number = noNumber
        ? NO_NUMBER
        : numberCells === "column"
          ? cleanColumnNumber(cell)
          : cleanNumber(cell);
    } else if (column === "players") {
      const read = readPlayers(cell, nameTags, options.slashOnly);
      const named = read.names;
      players.push(...named);
      takeCodes(read.codes);
      // NEO-714: the first name cell that prints one gives the card's run.
      unnumberedPrintRun ??= read.unnumberedPrintRun;
      // Read only when no player column names a person (a cell that names
      // one makes `players` non-empty, and the flag is then never read), so
      // a long cell is not split a second time.
      if (named.length === 0 && cell.trim() !== "" && notAPerson === "") {
        notAPerson = notAPersonSubject(cell, nameTags);
      }
    } else if (column === "lastName") {
      lastNames.push(cell);
    } else if (column === "firstName") {
      firstNames.push(cell);
    } else if (column === "teams") {
      const read = teamsFrom(cell, nameTags, options.keepBrackets);
      teams.push(...read.teams);
      if (read.noTeam) noTeam = true;
      if (read.prospect) prospect = true;
      claimedTeams.push(...read.claimed);
      // NEO-790: a run printed beside the team ("Miami PR5493").
      teamPrintRun ??= read.unnumberedPrintRun;
      if (read.chips !== undefined) chips = mergeChips(chips, read.chips);
    } else if (column === "subset" && subset === "") {
      subset = cell.replace(/\s+/g, " ").trim();
    }
  });
  for (let i = 0; i < Math.max(lastNames.length, firstNames.length); i++) {
    // The run can sit on either cell, so each is split before the two are joined.
    const firstPart = splitCellPrintRun(firstNames[i] ?? "", (t) => personName("", t));
    const lastPart = splitCellPrintRun(lastNames[i] ?? "", (t) => personName("", t));
    const joined = personName(firstPart.name, lastPart.name);
    // NEO-1109: claimed off the two cells together as printed, so "CM" beside
    // "Punk" is a name, not a tag.
    const printed = `${takeCellPrintRun(firstNames[i] ?? "").text} ${takeCellPrintRun(lastNames[i] ?? "").text}`;
    takeCodes(printedTagsIn(printed, nameTags));
    const name = takeNameTags(joined, nameTags).name;
    if (name === "") continue;
    unnumberedPrintRun ??= lastPart.unnumberedPrintRun ?? firstPart.unnumberedPrintRun;
    // NEO-915: "not a person" is decided as origin/main decided it (see `readPlayers`).
    const judged = takeNameTags(joined, nameTags, { leave: CARD_TYPE_LETTERS }).name;
    if (isNotAPerson(judged)) notAPerson ||= dropChipTokens(judged, nameTags);
    else {
      const kept = dropChipTokens(name, nameTags);
      if (kept !== "") players.push(kept);
    }
  }
  unnumberedPrintRun ??= teamPrintRun;
  if (numberCell !== "" && readsAsTitle(numberCell, setYear)) return { reason: LOOKS_LIKE_A_TITLE };
  if (!number) {
    return { reason: numberCell ? "Card number isn't one we can read" : "No card number" };
  }
  // "No Team" beside a team, in one cell or across two team columns.
  const claims = teamClaims(teams, noTeam, prospect, claimedTeams);
  if (claims.conflict) return { reason: NO_TEAM_AND_A_TEAM };
  if (players.length === 0 && teams.length === 0 && notAPerson === "" && !claims.noTeam) {
    return { reason: "No player or team on this line" };
  }
  return {
    row: {
      number,
      players,
      teams,
      // A card with a player is named for the player; the subject stands in
      // only where there is none (NEO-645).
      ...(players.length === 0 && notAPerson !== "" ? { cardName: notAPerson } : {}),
      ...(noNumber ? { noNumber: true as const } : {}),
      ...(claims.noTeam ? { noTeam: true as const } : {}),
      ...claims.fields,
      ...(variationName !== undefined ? { variationName } : {}),
      ...(unnumberedPrintRun !== undefined ? { unnumberedPrintRun } : {}),
      ...(rookie ? { rookie: true as const } : {}),
      ...(manager ? { manager: true as const } : {}),
      ...(chips.length > 0 ? { chips } : {}),
    },
    subsetCell: subset,
  };
}

/** Where a line sits beyond its number: a PDF's page, a workbook's sheet. */
type LineAt = { page?: number; sheet?: string };

type RowAt = { line: number; text: string; at: LineAt };

/**
 * NEO-914: one row per signer. Some publishers list each signer of a dual
 * autograph on a row of its own under the same card number, so the card
 * reads as two single-player cards. When every number in a section is on two
 * or more rows with different players, those rows are one multi-player card;
 * when only some numbers repeat, they are left alone.
 *
 * A section (rows sharing a `subset`; rows with none are one section) is
 * combined, whole, only when ALL of these hold; otherwise it reads as it
 * always did:
 *  1. it has at least two different card numbers;
 *  2. no row is NNO;
 *  3. every number is on two or more rows, and a number's rows sit together
 *     (two lists numbered 1-10 back to back are not signers);
 *  4. every row names exactly one player, and a number's players differ;
 *  5. no row carries a variation name or a No Team claim, and a number's rows
 *     disagree on neither print run;
 *  6. no combined row is over a limit (`overLimit`).
 * The combined row is what one "A / B" row reads as: players in file order,
 * teams in order without repeats, rookie / prospect / manager if any row has
 * it, chips merged in vocabulary order. It takes the first row's place and
 * the later rows' lines are not skipped (their data is on the card). One pass
 * over the rows, so a 50,000-row file costs no more than a read.
 */
function combineRowPerSigner(
  rows: readonly PublishedChecklistRow[],
  rowAt: readonly RowAt[],
): { rows: PublishedChecklistRow[]; rowAt: RowAt[] } {
  const bySection = new Map<string | undefined, number[]>();
  for (let i = 0; i < rows.length; i++) {
    const at = bySection.get(rows[i].subset);
    if (at) at.push(i);
    else bySection.set(rows[i].subset, [i]);
  }
  const combinedAt = new Map<number, PublishedChecklistRow>();
  const dropped = new Set<number>();
  for (const indices of bySection.values()) {
    const runs = signerRuns(rows, indices);
    if (runs === null) continue;
    const combined = runs.map((run) => combineSigners(run.map((i) => rows[i])));
    if (combined.some((row) => overLimit(row) !== null)) continue;
    runs.forEach((run, n) => {
      combinedAt.set(run[0], combined[n]);
      for (let k = 1; k < run.length; k++) dropped.add(run[k]);
    });
  }
  if (combinedAt.size === 0) return { rows: [...rows], rowAt: [...rowAt] };
  const outRows: PublishedChecklistRow[] = [];
  const outAt: RowAt[] = [];
  for (let i = 0; i < rows.length; i++) {
    if (dropped.has(i)) continue;
    outRows.push(combinedAt.get(i) ?? rows[i]);
    outAt.push(rowAt[i]);
  }
  return { rows: outRows, rowAt: outAt };
}

/**
 * The runs of one section's rows (indices into `rows`) that share a number,
 * or null when the section does not meet conditions 1 to 5 of
 * `combineRowPerSigner`.
 */
function signerRuns(
  rows: readonly PublishedChecklistRow[],
  indices: readonly number[],
): number[][] | null {
  const runs: number[][] = [];
  const seen = new Set<string>();
  let run: number[] = [];
  let players = new Set<string>();
  let printRun: number | undefined;
  let unnumberedPrintRun: number | undefined;
  const close = (): boolean => {
    if (run.length === 0) return true;
    if (run.length < 2) return false;
    runs.push(run);
    return true;
  };
  for (const i of indices) {
    const row = rows[i];
    if (row.noNumber || row.noTeam || row.variationName !== undefined) return null;
    if (row.players.length !== 1) return null;
    if (run.length > 0 && rows[run[0]].number === row.number) {
      const key = entityNameCompareKey(row.players[0]);
      if (players.has(key)) return null;
      players.add(key);
      if (printRun !== undefined && row.printRun !== undefined && printRun !== row.printRun) return null;
      if (
        unnumberedPrintRun !== undefined &&
        row.unnumberedPrintRun !== undefined &&
        unnumberedPrintRun !== row.unnumberedPrintRun
      ) {
        return null;
      }
      printRun ??= row.printRun;
      unnumberedPrintRun ??= row.unnumberedPrintRun;
      run.push(i);
      continue;
    }
    if (!close()) return null;
    if (seen.has(row.number)) return null;
    seen.add(row.number);
    run = [i];
    players = new Set([entityNameCompareKey(row.players[0])]);
    printRun = row.printRun;
    unnumberedPrintRun = row.unnumberedPrintRun;
  }
  if (!close()) return null;
  return seen.size >= 2 ? runs : null;
}

/** One card from a number's rows: what a single "A / B" row reads as. */
function combineSigners(signers: readonly PublishedChecklistRow[]): PublishedChecklistRow {
  const first = signers[0];
  const players = signers.map((r) => r.players[0]);
  const teams = [...new Set(signers.flatMap((r) => r.teams))];
  // Which teams sat inside a Prospect claim: a prospect row's own claimed
  // teams, or all of its teams when it claimed none in particular.
  const claimed = signers.flatMap((r) =>
    r.prospect ? (r.prospectClaimedTeams ?? r.teams) : [],
  );
  const prospect = signers.some((r) => r.prospect);
  const mixed = prospect ? mixedProspectClaim(teams, claimed) : undefined;
  const chips = signers.reduce<string[]>((all, r) => mergeChips(all, r.chips ?? []), []);
  const unnumberedPrintRun = signers.find((r) => r.unnumberedPrintRun !== undefined)?.unnumberedPrintRun;
  const printRun = signers.find((r) => r.printRun !== undefined)?.printRun;
  return {
    number: first.number,
    players,
    teams,
    ...(prospect ? { prospect: true as const, ...(mixed ? { prospectClaimedTeams: mixed } : {}) } : {}),
    ...(unnumberedPrintRun !== undefined ? { unnumberedPrintRun } : {}),
    ...(signers.some((r) => r.manager) ? { manager: true as const } : {}),
    ...(signers.some((r) => r.rookie) ? { rookie: true as const } : {}),
    ...(chips.length > 0 ? { chips } : {}),
    ...(first.subset !== undefined ? { subset: first.subset } : {}),
    ...(printRun !== undefined ? { printRun } : {}),
  };
}

/**
 * Collects rows and skipped lines for one parse, and finishes it: subsets,
 * groups, the per-leaf cap and the skipped list in line order.
 */

class ParseCollector {
  readonly rows: PublishedChecklistRow[] = [];
  private readonly rowAt: RowAt[] = [];
  readonly skipped: SkippedLine[] = [];
  readonly sections = new SectionTracker();

  private readonly mode: "leaf" | "set";
  modeOf(): "leaf" | "set" {
    return this.mode;
  }
  /** Rows were added already carrying their subset (`keepSectioned`). */
  private sectioned = false;

  constructor(mode: "leaf" | "set") {
    this.mode = mode;
  }

  skip(line: number, text: string, reason: string, at: LineAt = {}): void {
    this.skipped.push({
      line,
      ...(at.page !== undefined ? { page: at.page } : {}),
      ...(at.sheet !== undefined ? { sheet: at.sheet } : {}),
      text,
      reason,
    });
  }

  keep(
    line: number,
    text: string,
    row: PublishedChecklistRow,
    subsetCell: string,
    at: LineAt = {},
  ) {
    const tooLong = overLimit({ ...row, ...(subsetCell ? { subset: subsetCell } : {}) });
    if (tooLong) {
      this.skip(line, text, tooLong, at);
      return;
    }
    // Set mode holds the set's row limit by whole sections
    // (`checklist-sections.ts`), so a section is never cut part-way here.
    if (this.mode === "leaf" && this.rows.length >= PUBLISHED_CHECKLIST_MAX_TOTAL_ROWS) {
      this.skip(line, text, pastFileLimit(PUBLISHED_CHECKLIST_MAX_TOTAL_ROWS), at);
      return;
    }
    const subset = this.sections.subsetFor(subsetCell);
    if (subset === undefined && this.mode === "set") {
      this.skip(line, text, NOT_IN_A_SECTION, at);
      return;
    }
    this.rows.push(subset === undefined ? row : { ...row, subset });
    this.rowAt.push({ line, text, at });
  }

  /**
   * A row that already carries its subset (the foil × colour layout names
   * its own sections), so the heading tracker has nothing to say about it.
   */
  keepSectioned(
    line: number,
    text: string,
    row: PublishedChecklistRow,
    at: LineAt = {},
  ) {
    if (this.mode === "leaf" && this.rows.length >= PUBLISHED_CHECKLIST_MAX_TOTAL_ROWS) {
      this.skip(line, text, pastFileLimit(PUBLISHED_CHECKLIST_MAX_TOTAL_ROWS), at);
      return;
    }
    this.sectioned = true;
    this.rows.push(row);
    this.rowAt.push({ line, text, at });
  }

  /** Take a foil × colour read: its skips, then its rows in its order. */
  takeFoilColour(read: FoilColourRead): void {
    for (const s of read.skipped) this.skip(s.line, s.text, s.reason, s.at);
    for (const r of read.rows) this.keepSectioned(r.line, r.text, r.row, r.at);
  }

  finish(format: PublishedChecklistFormat, hasSubsetColumn: boolean): PublishedChecklistParse {
    const mode = this.mode;
    // NEO-914: before the per-leaf cap, so the cap counts cards, not signers.
    const combined = combineRowPerSigner(this.rows, this.rowAt);
    let rows = combined.rows;
    const withSubsets = hasSubsetColumn || this.sections.sawHeadingRow || this.sectioned;
    const subsets = withSubsets
      ? [...new Set(rows.flatMap((r) => (r.subset === undefined ? [] : [r.subset])))]
      : undefined;
    if (mode === "leaf" && (subsets?.length ?? 0) < 2 && rows.length > PUBLISHED_CHECKLIST_MAX_ROWS) {
      for (const kept of combined.rowAt.slice(PUBLISHED_CHECKLIST_MAX_ROWS)) {
        this.skip(kept.line, kept.text, pastLimit(PUBLISHED_CHECKLIST_MAX_ROWS, false), kept.at);
      }
      rows = rows.slice(0, PUBLISHED_CHECKLIST_MAX_ROWS);
      // Line order within a sheet, the sheets in the order they came.
      const sheetOrder = new Map<string | undefined, number>();
      for (const s of this.skipped) if (!sheetOrder.has(s.sheet)) sheetOrder.set(s.sheet, sheetOrder.size);
      this.skipped.sort(
        (a, b) => sheetOrder.get(a.sheet)! - sheetOrder.get(b.sheet)! || a.line - b.line,
      );
    }
    const out: PublishedChecklistParse = { rows, skipped: this.skipped, format };
    if (subsets) out.subsets = subsets;
    if (this.sections.groups.size > 0) {
      const kept = new Set(subsets ?? []);
      // Keyed by the file's text: no prototype, so a section named
      // "__proto__" is an own key like any other.
      const groups: Record<string, string> = Object.create(null);
      for (const [subset, group] of this.sections.groups) if (kept.has(subset)) groups[subset] = group;
      if (Object.keys(groups).length > 0) out.groups = groups;
    }
    return out;
  }
}

/**
 * Read a pasted or uploaded checklist. Blank lines are not content and are
 * passed over; every other line is a row, a section heading or a `skipped`
 * entry.
 */
export function parsePublishedChecklist(
  text: string,
  options: PublishedChecklistOptions,
): PublishedChecklistParse {
  const setYear = fourDigitYear(options.setYear);
  const nameTags = options.nameTags;
  const mode = options.mode ?? "leaf";
  if (text.length > PUBLISHED_CHECKLIST_MAX_TEXT) {
    return { rows: [], skipped: [], format: "lines", tooBig: true };
  }
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
  const firstIndex = lines.findIndex((l) => l.trim() !== "");
  const out = new ParseCollector(mode);
  if (firstIndex === -1) return { rows: [], skipped: [], format: "lines" };

  // NEO-1131: the Card Type + Variation header also reads as a plain one, so
  // it is looked for first.
  const cardTypes = readLayoutText(lines, firstIndex, mode, cardTypeHeader, (found, records) =>
    readCardTypeVariationLayout(found, records, cardTypeDeps(setYear, nameTags, mode)),
  );
  if (cardTypes) return cardTypes;
  // The header is looked for in the first `HEADER_SEARCH_LINES` non-blank
  // lines, so a title or a credit above it does not hide it. An over-long
  // line is never a header; it is skipped below like any other.
  let header: Delimited | null = null;
  let headerIndex = -1;
  for (let i = firstIndex, seen = 0; i < lines.length && seen < HEADER_SEARCH_LINES; i++) {
    if (lines[i].trim() === "") continue;
    seen++;
    if (lines[i].length > PUBLISHED_CHECKLIST_MAX_LINE) continue;
    header = detectDelimited(lines[i]);
    if (header) {
      headerIndex = i;
      break;
    }
  }
  if (!header) {
    // NEO-616: Pro Set's foil × colour layout, only where no other header was found.
    const foilColour = readLayoutText(lines, firstIndex, mode, foilColourHeader, (found, records) =>
      readFoilColourLayout(found, records, foilColourDeps(setYear, nameTags, mode)),
    );
    if (foilColour) return foilColour;
  }
  if (!header) header = detectPositional(lines, firstIndex);
  const format: PublishedChecklistFormat = header
    ? header.delimiter === "\t"
      ? "tsv"
      : "csv"
    : "lines";

  for (let i = firstIndex; i < lines.length; i++) {
    const raw = lines[i];
    if (raw.trim() === "") continue;
    if (i === headerIndex) continue;
    if (i < headerIndex) {
      out.skip(i + 1, clip(raw), ABOVE_THE_HEADER);
      continue;
    }
    if (raw.length > PUBLISHED_CHECKLIST_MAX_LINE) {
      out.skip(
        i + 1,
        // Only the start is kept for the preview; the line itself is junk.
        `${raw.slice(0, 200).replace(/\s+/g, " ").trim().slice(0, 80)}…`,
        `Longer than ${PUBLISHED_CHECKLIST_MAX_LINE.toLocaleString("en-US")} characters`,
      );
      continue;
    }
    if (COUNT_LINE.test(raw.trim())) {
      out.skip(i + 1, raw, LOOKS_LIKE_A_COUNT);
      continue;
    }
    const cells = header ? splitDelimited(raw, header.delimiter) : [];
    // Without a header, a line that has no second cell is read as a line
    // (a heading, a title, or a card written the published way).
    if (!header || (!header.header && cells.length < 2)) {
      const parsed = parseLine(raw, setYear, nameTags);
      if (!("reason" in parsed)) {
        out.keep(i + 1, raw, parsed, "");
        continue;
      }
      const heading = parsed.reason === LOOKS_LIKE_A_TITLE ? null : headingText([raw]);
      if (heading !== null) out.sections.onHeading(heading);
      else out.skip(i + 1, raw, parsed.reason);
      continue;
    }
    const heading = headingText(cells);
    if (heading !== null) {
      out.sections.onHeading(heading);
      continue;
    }
    const read = rowFromColumns(header.columns, cells, setYear, nameTags);
    if ("reason" in read) out.skip(i + 1, raw, read.reason);
    else out.keep(i + 1, raw, read.row, read.subsetCell);
  }
  return out.finish(format, header?.columns.includes("subset") ?? false);
}

/** What the foil × colour reader borrows from this parser (see `foil-colour-layout.ts`). */
function foilColourDeps(setYear: string | null, nameTags: NameTagSet, mode: "leaf" | "set"): FoilColourDeps {
  return {
    mode,
    maxName: PUBLISHED_CHECKLIST_MAX_NAME,
    readCard: (cells) => {
      const read = rowFromColumns(POSITIONAL, cells, setYear, nameTags);
      return "reason" in read ? read : { row: read.row };
    },
    overLimit,
  };
}

/** The Card Type + Variation header (NEO-1131), by this parser's own heading spellings. */
function cardTypeHeader(cells: readonly string[]): CardTypeHeader | null {
  return cardTypeVariationHeader(cells, columnOf);
}

/**
 * Whether a line is the Card Type + Variation header (NEO-1131). Such a PDF is
 * read from its text runs, so `read-checklist-file.ts` hands them over.
 */
export function isCardTypeHeader(cells: readonly string[]): boolean {
  return cardTypeHeader(cells) !== null;
}

/** What the Card Type + Variation reader borrows from this parser. */
function cardTypeDeps(setYear: string | null, nameTags: NameTagSet, mode: "leaf" | "set"): CardTypeDeps {
  return {
    mode,
    maxName: PUBLISHED_CHECKLIST_MAX_NAME,
    readCard: (cells, options) => {
      const read = rowFromColumns(POSITIONAL, cells, setYear, nameTags, "column", options);
      return "reason" in read ? read : { row: read.row };
    },
    overLimit,
  };
}

/**
 * A pasted or text-file checklist in a layout with its own reader (foil ×
 * colour, NEO-616; Card Type + Variation, NEO-1131), or null when `headerOf`
 * finds no header of it or `readLayout` turns the file down.
 */
function readLayoutText<H>(
  lines: readonly string[],
  firstIndex: number,
  mode: "leaf" | "set",
  headerOf: (cells: readonly string[]) => H | null,
  readLayout: (header: H, records: readonly FoilColourRecord[]) => FoilColourRead | null,
): PublishedChecklistParse | null {
  for (const delimiter of ["\t", ","] as const) {
    let found: H | null = null;
    let headerIndex = -1;
    for (let i = firstIndex, seen = 0; i < lines.length && seen < HEADER_SEARCH_LINES; i++) {
      if (lines[i].trim() === "") continue;
      seen++;
      if (lines[i].length > PUBLISHED_CHECKLIST_MAX_LINE || !lines[i].includes(delimiter)) continue;
      found = headerOf(splitDelimited(lines[i], delimiter));
      if (found) {
        headerIndex = i;
        break;
      }
    }
    if (!found) continue;
    const records: FoilColourRecord[] = [];
    for (let i = firstIndex; i < lines.length; i++) {
      const raw = lines[i];
      if (raw.trim() === "" || i === headerIndex) continue;
      const base = { line: i + 1, at: {} };
      if (i < headerIndex) {
        records.push({ ...base, text: clip(raw), cells: [], skip: ABOVE_THE_HEADER });
      } else if (raw.length > PUBLISHED_CHECKLIST_MAX_LINE) {
        records.push({
          ...base,
          text: `${raw.slice(0, 200).replace(/\s+/g, " ").trim().slice(0, 80)}…`,
          cells: [],
          skip: `Longer than ${PUBLISHED_CHECKLIST_MAX_LINE.toLocaleString("en-US")} characters`,
        });
      } else if (COUNT_LINE.test(raw.trim())) {
        records.push({ ...base, text: raw, cells: [], skip: LOOKS_LIKE_A_COUNT });
      } else {
        const cells = splitDelimited(raw, delimiter);
        // Pasted pages repeat the header; it is no card, as in a PDF or a spreadsheet.
        const again = headerOf(cells) !== null;
        records.push({ ...base, text: raw, cells, ...(again ? { skip: COLUMN_HEADINGS_AGAIN } : {}) });
      }
    }
    const read = readLayout(found, records);
    if (!read) continue;
    const out = new ParseCollector(mode);
    out.takeFoilColour(read);
    return out.finish(delimiter === "\t" ? "tsv" : "csv", false);
  }
  return null;
}

/** A skipped line's text, kept short for the preview. */
function clip(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 200 ? `${flat.slice(0, 200)}…` : flat;
}

// ── Spreadsheets and PDFs (NEO-496) ────────────────────────────────────────

/** One spreadsheet row or PDF line, already split into cells. */
export type ChecklistCellRecord = {
  /** The sheet's row number, or the PDF line counted across the document. */
  line: number;
  /** A spreadsheet's cells by column (A = 0, blanks kept); a PDF line's cells left to right. */
  cells: readonly string[];
  /** For a PDF, the x (pt) each cell starts at; lines cells up with the columns. */
  xs?: readonly number[];
  /**
   * For a PDF, the text runs the cells were merged from. Present only when
   * they say more than the cells do (`hidesAColumnGap`); a header of Last
   * Name / First Name columns is then read from them.
   */
  items?: readonly PdfTextRun[];
  /** For a PDF, the page. */
  page?: number;
  /** For a workbook of several sheets, the sheet's name. */
  sheet?: string;
};

/** A spreadsheet's or a PDF's lines, as `read-checklist-file.ts` hands them over. */
export type ChecklistCellsInput = {
  format: "xlsx" | "pdf";
  records: readonly ChecklistCellRecord[];
  /** The reader stopped early; the line after which nothing was read. */
  truncatedAfterLine?: number;
  /** With `truncatedAfterLine`, the sheet it is on, when records carry one. */
  truncatedInSheet?: string;
};

/** The header columns of a row of cells, or null when the row is not a header. */
function headerColumns(cells: readonly string[]): Array<Column | null> | null {
  const columns = cells.map((cell) => (cell.trim() === "" ? null : columnOf(cell)));
  return qualifiesAsHeader(columns) ? columns : null;
}

/**
 * Whether a line is a header row naming Last Name and First Name columns.
 * `read-checklist-file.ts` hands a PDF's text runs to the parser only for a
 * document with such a header (or a merged gap, `hidesAColumnGap`), since only
 * that layout is read from them.
 */
export function isLastFirstHeader(cells: readonly string[]): boolean {
  const columns = headerColumns(cells);
  return columns !== null && columns.includes("lastName") && columns.includes("firstName");
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** The nearest of `anchors` to `x`, by index; -1 when there are none. */
function nearest(anchors: ReadonlyArray<number | null>, x: number): number {
  let best = -1;
  let distance = Infinity;
  anchors.forEach((anchor, i) => {
    if (anchor === null) return;
    const d = Math.abs(anchor - x);
    if (d < distance) {
      best = i;
      distance = d;
    }
  });
  return best;
}

/**
 * Where a headerless PDF's number, player and team columns start, from its
 * three-cell lines: per page, else across the document. A two-cell line is
 * lined up with these, so a team card ("CT-1 … Los Angeles Dodgers") reads
 * its second cell as the team, not a player.
 */
function pdfColumnAnchors(records: readonly ChecklistCellRecord[]) {
  const all: [number[], number[], number[]] = [[], [], []];
  const byPage = new Map<number, [number[], number[], number[]]>();
  for (const record of records) {
    if (record.cells.length !== 3 || !record.xs || record.xs.length !== 3) continue;
    // NEO-734: a line ending in the tag column ("255 Byron Buxton | Team |
    // Rookie") has its cells shifted a column, so its second cell is not
    // where the name column starts. It places no column.
    if (isRookieTagCell(record.cells[2])) continue;
    const page = record.page ?? 0;
    let lists = byPage.get(page);
    if (!lists) byPage.set(page, (lists = [[], [], []]));
    for (let c = 0; c < 3; c++) {
      lists[c].push(record.xs[c]);
      all[c].push(record.xs[c]);
    }
  }
  const whole = all.map(median);
  return (page: number | undefined): Array<number | null> => {
    const lists = byPage.get(page ?? 0);
    return lists ? lists.map(median) : whole;
  };
}

/** The font height a line is given when its text runs were not kept. */
const PSEUDO_SIZE = 10;

/** A PDF line's text runs, or stand-ins made from its cells when it kept none. */
function runsOfRecord(record: ChecklistCellRecord): PdfTextRun[] {
  return record.items && record.items.length > 0 && record.items.length <= PDF_MAX_LINE_ITEMS
    ? [...record.items]
    : runsFromCells(record.cells, record.xs ?? [], PSEUDO_SIZE);
}

const POSITIONAL: ReadonlyArray<Column> = ["number", "players", "teams"];

/**
 * Read a spreadsheet's or a PDF's lines into rows. The same rules as a
 * pasted checklist: the header is looked for in the first
 * `HEADER_SEARCH_LINES` non-blank lines (lines above it are skipped as
 * `ABOVE_THE_HEADER`), a subset column or the latest heading names each
 * row's subset, and every line that gives no row is in `skipped` with the
 * reason. A PDF line is never read as a free-text line (`parseLine`): its
 * cells are its columns.
 *
 * Without a header a spreadsheet is read by position: A number, B player,
 * C team. A PDF line without a header is read by its cell count:
 *  - three cells: number, player, team;
 *  - two cells led by a card number: the number and a player, or a team
 *    when the second cell sits under the team column (a team card);
 *  - two cells not led by a number: a card printed with no number, read as
 *    player and team and numbered "NNO" (`noNumber`);
 *  - one cell: a heading when it is one, else skipped (`ONE_CELL_ONLY`);
 *  - more: skipped (`TOO_MANY_COLUMNS`).
 */
export function parsePublishedChecklistCells(
  input: ChecklistCellsInput,
  options: PublishedChecklistOptions,
): PublishedChecklistParse {
  const setYear = fourDigitYear(options.setYear);
  const nameTags = options.nameTags;
  const mode = options.mode ?? "leaf";
  const out = new ParseCollector(mode);
  const records = input.records.filter((r) => r.cells.some((c) => c.trim() !== ""));
  // A workbook's tabs, each read on its own; one run when no record names a
  // sheet (a one-sheet workbook, a PDF), which reads exactly as it always has.
  const runs: Array<{ sheet?: string; records: ChecklistCellRecord[] }> = [];
  for (const record of records) {
    const last = runs[runs.length - 1];
    if (last && last.sheet === record.sheet) last.records.push(record);
    else runs.push({ ...(record.sheet !== undefined ? { sheet: record.sheet } : {}), records: [record] });
  }
  let subsetColumn = false;
  for (const run of runs) {
    const columns = readCellsRun(run.records, run.sheet, input.format, setYear, nameTags, out);
    if (columns?.includes("subset")) subsetColumn = true;
  }
  if (input.truncatedAfterLine !== undefined) {
    out.skip(input.truncatedAfterLine + 1, "…", NOT_READ_PAST_HERE, {
      ...(input.truncatedInSheet !== undefined ? { sheet: input.truncatedInSheet } : {}),
    });
  }
  return out.finish(input.format, subsetColumn);
}

/**
 * One run of records (a whole PDF or spreadsheet, or one tab of a workbook
 * of several): its own header search, then every record a row, a heading or
 * a skip. Returns the run's header columns, or null when it has none.
 */
function readCellsRun(
  records: readonly ChecklistCellRecord[],
  sheet: string | undefined,
  format: "xlsx" | "pdf",
  setYear: string | null,
  nameTags: NameTagSet,
  out: ParseCollector,
): Array<Column | null> | null {
  const textOf = (record: ChecklistCellRecord) =>
    clip(record.cells.filter((c) => c.trim() !== "").join(" | "));
  const atOf = (record: ChecklistCellRecord): LineAt => ({
    ...(record.page !== undefined ? { page: record.page } : {}),
    ...(record.sheet !== undefined ? { sheet: record.sheet } : {}),
  });

  // NEO-1131: looked for first, since its header also reads as a plain one.
  for (let i = 0; i < Math.min(records.length, HEADER_SEARCH_LINES); i++) {
    const found = cardTypeHeader(records[i].cells);
    if (!found) continue;
    const lines = records.flatMap((record, k) => {
      if (k === i) return [];
      const skip =
        k < i ? ABOVE_THE_HEADER : isCardTypeHeader(record.cells) ? COLUMN_HEADINGS_AGAIN : undefined;
      return [
        {
          source: record,
          record: {
            line: record.line,
            text: textOf(record),
            at: atOf(record),
            cells: record.cells,
            ...(skip !== undefined ? { skip } : {}),
          },
        },
      ];
    });
    const headerXs = records[i].xs;
    const aligned =
      format === "pdf" && headerXs !== undefined && headerXs.length === records[i].cells.length
        ? alignCardTypePdf(
            found,
            headerXs,
            lines.map(({ source, record }) => ({ record, runs: runsOfRecord(source) })),
          )
        : lines.map(({ record }) => record);
    out.takeFoilColour(
      readCardTypeVariationLayout(found, aligned, cardTypeDeps(setYear, nameTags, out.modeOf())),
    );
    return null;
  }

  let headerAt = -1;
  let columns: Array<Column | null> | null = null;
  for (let i = 0; i < Math.min(records.length, HEADER_SEARCH_LINES); i++) {
    columns = headerColumns(records[i].cells);
    if (columns) {
      headerAt = i;
      break;
    }
  }
  if (!columns && format === "xlsx") {
    // NEO-616: Pro Set's foil × colour layout, only where no other header was found.
    let foilAt = -1;
    let foil: FoilColourHeader | null = null;
    for (let i = 0; i < Math.min(records.length, HEADER_SEARCH_LINES); i++) {
      foil = foilColourHeader(records[i].cells);
      if (foil) {
        foilAt = i;
        break;
      }
    }
    if (foil) {
      const foilRecords: FoilColourRecord[] = [];
      records.forEach((record, i) => {
        if (i === foilAt) return;
        foilRecords.push({
          line: record.line,
          text: textOf(record),
          at: atOf(record),
          cells: record.cells,
          ...(i < foilAt ? { skip: ABOVE_THE_HEADER } : {}),
        });
      });
      const read = readFoilColourLayout(foil, foilRecords, foilColourDeps(setYear, nameTags, out.modeOf()));
      if (read) {
        out.takeFoilColour(read);
        return null;
      }
    }
  }
  if (sheet !== undefined) out.sections.startSheet(sheet, columns?.includes("subset") ?? false);
  const headerXs = headerAt >= 0 ? records[headerAt].xs : undefined;
  // NEO-591: a PDF whose header names Last Name and First Name is read from
  // its text runs, group by group, not from the merged cells.
  if (
    format === "pdf" &&
    columns &&
    columns.includes("lastName") &&
    columns.includes("firstName") &&
    headerXs &&
    headerXs.length === records[headerAt].cells.length &&
    headerXs.length <= PDF_MAX_HEADER_CELLS &&
    headerXs.every((x, k) => k === 0 || x >= headerXs[k - 1])
  ) {
    readNamedColumns(records, headerAt, columns, setYear, nameTags, out);
    return columns;
  }
  // NEO-715: a headerless PDF whose lines print a Japanese half and an
  // English half under the same number is read from the English half. Any
  // other document goes on to the readers below, exactly as it always has.
  if (format === "pdf" && !columns && isBilingualLayout(records)) {
    readBilingualLines(records, setYear, nameTags, out);
    return columns;
  }
  const anchorsFor = format === "pdf" && !columns ? pdfColumnAnchors(records) : null;

  records.forEach((record, i) => {
    if (i === headerAt) return;
    const text = textOf(record);
    if (i < headerAt) {
      out.skip(record.line, text, ABOVE_THE_HEADER, atOf(record));
      return;
    }
    const heading = headingText(record.cells);
    if (heading !== null) {
      out.sections.onHeading(heading);
      return;
    }
    let read: CellsRead;
    if (columns) {
      let aligned: readonly string[] = record.cells;
      if (format === "pdf") {
        // Each cell goes under the header cell it sits nearest.
        const slots: string[] = columns.map(() => "");
        if (headerXs && record.xs && record.xs.length === record.cells.length) {
          record.cells.forEach((cell, c) => {
            const at = nearest(headerXs, record.xs![c]);
            if (at >= 0) slots[at] = slots[at] ? `${slots[at]} ${cell}` : cell;
          });
          aligned = slots;
        }
      }
      read = rowFromColumns(columns, aligned, setYear, nameTags);
    } else if (format === "xlsx") {
      const filled = record.cells.filter((c) => c.trim() !== "").length;
      read =
        filled < 2
          ? { reason: oneCellReason(record.cells, setYear) }
          : rowFromColumns(POSITIONAL, record.cells, setYear, nameTags);
    } else {
      read = readPdfLine(record, anchorsFor!(record.page), setYear, nameTags);
    }
    if ("reason" in read) out.skip(record.line, text, read.reason, atOf(record));
    else out.keep(record.line, text, read.row, read.subsetCell, atOf(record));
  });
  return columns;
}

/**
 * Read a PDF in the bilingual layout (NEO-715, `bilingual-layout.ts`): every
 * card line prints its Japanese half, then its English half under the same
 * number. Only the English half is read, by the same row reader as any other
 * PDF line:
 *
 *  - The English half's runs go under the English column they sit nearest
 *    (number, name, team, tag), so a cell the reader merged across two
 *    columns reads right.
 *  - The number's hyphens close up ("NPBR - SW" is "NPBR-SW"); a name the file
 *    printed run together splits at each lowercase to Uppercase join
 *    ("RyutaInagawa"). Both apply on this layout's lines only.
 *  - The tag column: MANAGER makes the card a manager card; ROOKIE and RC
 *    make it a rookie (as an RC in any cell does); LEGEND sets nothing.
 *  - A two-cell line whose English cell starts at or left of the English
 *    number column is a heading; its "・" is dropped.
 *  - A two-cell line of a Japanese label and an English label, no digit in
 *    either ("日本語 | English"), is no card and is skipped.
 *  - Any other line is read by `readPdfLine`, as it is in every PDF.
 */
function readBilingualLines(
  records: readonly ChecklistCellRecord[],
  setYear: string | null,
  nameTags: NameTagSet,
  out: ParseCollector,
): void {
  const anchors = englishAnchors(records);
  const anchorsFor = pdfColumnAnchors(records);
  for (const record of records) {
    const text = clip(record.cells.filter((c) => c.trim() !== "").join(" | "));
    const at: LineAt = {
      ...(record.page !== undefined ? { page: record.page } : {}),
      ...(record.sheet !== undefined ? { sheet: record.sheet } : {}),
    };
    const split = mirroredSplit(record.cells);
    if (split !== null) {
      const english = englishCells(englishRuns(record, split), anchors);
      const read = rowFromColumns(
        POSITIONAL,
        [collapseNumber(english.number), splitGluedName(english.name), english.team],
        setYear, nameTags,
        "column",
      );
      if ("reason" in read) out.skip(record.line, text, read.reason, at);
      else {
        const tagChips = chipClaimsOf(english.tag, nameTags);
        // NEO-790: a print-run token in the tag column is the card's run too.
        const tagRun = takeUnnumberedPrintRun(english.tag).run;
        // The cells' run wins; the tag's only fills after it.
        const bilingualRun = read.row.unnumberedPrintRun ?? tagRun;
        const row: PublishedChecklistRow = {
          ...read.row,
          ...(bilingualRun !== undefined ? { unnumberedPrintRun: bilingualRun } : {}),
          ...(isManagerTag(english.tag) ? { manager: true as const } : {}),
          // The English half's tag column is read like any cell; the Japanese half never is.
          ...(rookieClaimOf(english.tag) ? { rookie: true as const } : {}),
          // NEO-743: and for the card-type chips, merged with those the cells read.
          ...(tagChips.length > 0 ? { chips: mergeChips(read.row.chips ?? [], tagChips) } : {}),
        };
        out.keep(record.line, text, row, read.subsetCell, at);
      }
      continue;
    }
    const heading = bilingualHeadingText(record, anchors[0]);
    const name = heading === null ? null : fontHeadingName(heading, setYear);
    if (name !== null) {
      out.sections.onHeading(name);
      continue;
    }
    const caps = headingText(record.cells);
    if (caps !== null) {
      out.sections.onHeading(caps);
      continue;
    }
    // A column-label line ("日本語 | English") names a language, not a card.
    if (isLanguageLabelLine(record.cells)) {
      out.skip(record.line, text, LANGUAGE_LABELS, at);
      continue;
    }
    const read = readPdfLine(record, anchorsFor(record.page), setYear, nameTags);
    if ("reason" in read) out.skip(record.line, text, read.reason, at);
    else out.keep(record.line, text, read.row, read.subsetCell, at);
  }
}

/** Said for a bilingual layout's language-label line. */
export const LANGUAGE_LABELS = "Language labels, not a card";

/** Said for a line that repeats the column headings. */
export const COLUMN_HEADINGS_AGAIN = "Column headings again";
/** Said for a section line that names no player. */
const NO_PLAYER_ON_LINE = "No player on this line";

/**
 * A heading's name as stored: trademarks gone, spacing collapsed. A heading
 * becomes a section name, a stored link key, so it is not cleansed (NEO-643,
 * no backfill).
 */
function cleanHeadingName(text: string): string {
  return dropTrademarks(text).replace(/\s+/g, " ").trim();
}

/**
 * A heading set apart by its type (not by capitals): it must be a name, never
 * a card number, a count, the set's year or a season.
 */
function fontHeadingName(text: string, setYear: string | null): string | null {
  const name = cleanHeadingName(text);
  if (name.length === 0 || name.length > PUBLISHED_CHECKLIST_MAX_NAME) return null;
  const first = /^\s*(\S+)/.exec(name)?.[1] ?? "";
  if (readsAsTitle(first, setYear)) return null;
  if (isNno(name) || cleanNumber(name) !== null || COUNT_LINE.test(name)) return null;
  if (cleanNamePart(name).trim() === "") return null;
  return name;
}

/**
 * Read a PDF whose header row names Last Name and First Name columns
 * (NEO-591). The text runs, not the reader's cells, say which column a word
 * is in: a long surname can sit within the cell gap of the first name beside
 * it and be merged into one cell, yet the run still starts at its column.
 *
 *  - A header that repeats whole (Last, First, Last, First) is side-by-side
 *    groups; each is read from top to bottom across the pages, one after the
 *    other, as its own block of sections.
 *  - A run past the group's last header cell is the team column.
 *  - The line right above the header holds each group's heading, by capitals
 *    or by type (the header's font, not the data's). A heading by type
 *    further down, alone in its group's columns, starts a section with no
 *    column headings: each cell is one player ("Dual Autographs").
 *  - A name one run printed across two columns is split by the pair the file
 *    prints split elsewhere, when exactly one does (`NamePairs`).
 *  - The player is first name then last name; the cards carry no number
 *    ("NNO"); a team keeps its brackets ("New York (A)").
 */
function readNamedColumns(
  records: readonly ChecklistCellRecord[],
  headerAt: number,
  columns: ReadonlyArray<Column | null>,
  setYear: string | null,
  nameTags: NameTagSet,
  out: ParseCollector,
): void {
  const atOf = (record: ChecklistCellRecord): LineAt => ({
    ...(record.page !== undefined ? { page: record.page } : {}),
    ...(record.sheet !== undefined ? { sheet: record.sheet } : {}),
  });
  const textOf = (record: ChecklistCellRecord) =>
    clip(record.cells.filter((c) => c.trim() !== "").join(" | "));

  const runsCache = new Map<number, PdfTextRun[]>();
  const runsOf = (i: number): PdfTextRun[] => {
    let runs = runsCache.get(i);
    if (!runs) {
      runs = runsOfRecord(records[i]);
      runsCache.set(i, runs);
    }
    return runs;
  };

  const header = records[headerAt];
  const headerRuns = runsOf(headerAt);
  const headerSize = lineSize(headerRuns) || PSEUDO_SIZE;
  // Each header cell ends where its last run does. Both lists run left to
  // right, so one pass with two pointers finds them.
  const headerXs = header.xs!;
  const headerCells: HeaderCell[] = headerXs.map((x) => ({ x, end: x }));
  {
    let k = 0;
    for (const run of [...headerRuns].sort((p, q) => p.x - q.x)) {
      while (k + 1 < headerCells.length && run.x >= headerCells[k + 1].x - 0.15) k++;
      if (run.x >= headerCells[k].x - 0.15) headerCells[k].end = Math.max(headerCells[k].end, run.end);
    }
  }
  const groups: ColumnGroup[] = columnGroups(columns, headerCells, {
    pair: ["lastName", "firstName"],
    team: "teams",
    slack: headerSize * 1.5,
  });
  const headerFont = soleFont(headerRuns);

  // Lines after the header that repeat it.
  const again = new Set<number>();
  for (let i = headerAt + 1; i < records.length; i++) {
    if (headerColumns(records[i].cells) !== null) again.add(i);
  }
  const dataFont = modeFont(
    (function* () {
      for (let i = headerAt + 1; i < records.length; i++) if (!again.has(i)) yield runsOf(i);
    })(),
  );
  const fonts = { headerFont, dataFont, headerSize };

  const byGroupCache = new Map<number, PdfTextRun[][]>();
  const groupRuns = (i: number): PdfTextRun[][] => {
    let by = byGroupCache.get(i);
    if (!by) {
      by = runsByGroup(runsOf(i), groups);
      byGroupCache.set(i, by);
    }
    return by;
  };

  /** A group's heading on a line: by type, or (above the header, or with no fonts to go by) by capitals. */
  const headingIn = (runs: readonly PdfTextRun[], aboveHeader: boolean): string | null => {
    if (runs.length === 0) return null;
    const byType = fontHeading(runs, fonts);
    if (byType !== null) return fontHeadingName(byType, setYear);
    if (!aboveHeader && (headerFont !== undefined || dataFont !== undefined)) return null;
    const text = joinRuns(runs, lineSize(runs));
    const caps = headingText([text]);
    if (caps === null) return null;
    const first = /^\s*(\S+)/.exec(caps)?.[1] ?? "";
    return readsAsTitle(first, setYear) ? null : caps;
  };

  // The line right above the header holds the groups' headings.
  const headingLine = headerAt - 1;
  const lineHeadings: Array<string | null> =
    headingLine >= 0
      ? groupRuns(headingLine).map((runs) => headingIn(runs, true))
      : groups.map(() => null);
  const headingLineUsed = lineHeadings.some((h) => h !== null);

  type Event =
    | { kind: "heading"; name: string }
    | { kind: "headed"; i: number; slots: string[] }
    | { kind: "bare"; i: number; runs: PdfTextRun[] };
  const walk = (g: number, visit: (event: Event) => void): void => {
    const heading = lineHeadings[g];
    if (heading) visit({ kind: "heading", name: heading });
    let bare = false;
    for (let i = headerAt + 1; i < records.length; i++) {
      if (again.has(i)) {
        bare = false;
        continue;
      }
      const runs = groupRuns(i)[g];
      if (runs.length === 0) continue;
      const name = headingIn(runs, false);
      if (name !== null) {
        visit({ kind: "heading", name });
        bare = true;
      } else if (bare) {
        visit({ kind: "bare", i, runs });
      } else {
        visit({ kind: "headed", i, slots: slotGroupRuns(runs, groups[g], headerCells) });
      }
    }
  };

  const slotOf = (g: number, kind: Column) => groups[g].columns.findIndex((c) => columns[c] === kind);

  // Pass one: the pairs the file prints split across their own columns.
  const pairs = new NamePairs();
  groups.forEach((_, g) => {
    const last = slotOf(g, "lastName");
    const first = slotOf(g, "firstName");
    if (last < 0 || first < 0) return;
    walk(g, (event) => {
      if (event.kind === "headed") pairs.add(event.slots[last], event.slots[first]);
    });
  });

  // Lines above the header: the heading line was read as headings, the rest are skipped.
  for (let i = 0; i < headerAt; i++) {
    if (i === headingLine && headingLineUsed) continue;
    out.skip(records[i].line, textOf(records[i]), ABOVE_THE_HEADER, atOf(records[i]));
  }
  for (const i of again) out.skip(records[i].line, textOf(records[i]), COLUMN_HEADINGS_AGAIN, atOf(records[i]));

  // Pass two: each group in turn.
  groups.forEach((group, g) => {
    out.sections.startBlock();
    const last = slotOf(g, "lastName");
    const first = slotOf(g, "firstName");
    const groupColumns: Array<Column | null> = group.columns.map((c) => columns[c]);
    if (group.teamSlot) groupColumns.push("teams");
    walk(g, (event) => {
      if (event.kind === "heading") {
        out.sections.onHeading(event.name);
        return;
      }
      const record = records[event.i];
      if (event.kind === "bare") {
        const players: string[] = [];
        let variationName: string | undefined;
        let unnumberedPrintRun: number | undefined;
        // NEO-790: a cell that is only the token; it fills after the names' run.
        let tokenRun: number | undefined;
        let rookie = false;
        let chips: string[] = [];
        let manager = false;
        for (const cell of runCells(event.runs)) {
          // A cell that is only a print-run token is the run, not a player.
          const wholeRun = unnumberedPrintRunFromToken(cell);
          if (wholeRun !== undefined) {
            tokenRun ??= wholeRun;
            continue;
          }
          const joined = splitCellPrintRun(cell, (t) => personName("", t));
          const name = takeNameTags(joined.name, nameTags).name;
          // The printed text decides "not a person", so "Mets TC CO" keeps its row.
          if (name !== "" && !isNotAPerson(joined.name)) {
            const kept = dropChipTokens(name, nameTags);
            if (kept !== "") players.push(kept);
            variationName ??= variationNameOf(cell);
            unnumberedPrintRun ??= joined.unnumberedPrintRun;
            rookie ||= rookieClaimOf(cell);
            // NEO-915: the tags the name prints are the card's claims.
            const claims = claimsOfCodes(printedTagsIn(takeCellPrintRun(cell).text, nameTags));
            chips = mergeChips(chips, claims.chips);
            if (claims.manager) manager = true;
          }
        }
        unnumberedPrintRun ??= tokenRun;
        const text = clip(runCells(event.runs).join(" | "));
        if (players.length === 0) out.skip(record.line, text, NO_PLAYER_ON_LINE, atOf(record));
        else {
          out.keep(
            record.line,
            text,
            {
              number: NO_NUMBER,
              players,
              teams: [],
              noNumber: true,
              ...(variationName !== undefined ? { variationName } : {}),
              ...(unnumberedPrintRun !== undefined ? { unnumberedPrintRun } : {}),
              ...(rookie ? { rookie: true as const } : {}),
              ...(manager ? { manager: true as const } : {}),
              ...(chips.length > 0 ? { chips } : {}),
            },
            "",
            atOf(record),
          );
        }
        return;
      }
      const slots = [...event.slots];
      if (last >= 0 && first >= 0 && slots[last] !== "" && slots[first] === "") {
        const split = pairs.split(slots[last]);
        if (split) {
          slots[last] = split.last;
          slots[first] = split.first;
        }
      }
      const read = rowFromColumns(groupColumns, slots, setYear, nameTags, "column", { keepBrackets: true });
      const text = clip(slots.filter((c) => c !== "").join(" | "));
      if ("reason" in read) out.skip(record.line, text, read.reason, atOf(record));
      else out.keep(record.line, text, read.row, read.subsetCell, atOf(record));
    });
  });
}

/** Why a lone cell that is not a heading gives no row. */
function oneCellReason(cells: readonly string[], setYear: string | null): string {
  const only = cells.find((c) => c.trim() !== "") ?? "";
  const first = /^\s*(\S+)/.exec(only)?.[1] ?? "";
  if (COUNT_LINE.test(only.trim())) return LOOKS_LIKE_A_COUNT;
  return readsAsTitle(first, setYear) ? LOOKS_LIKE_A_TITLE : ONE_CELL_ONLY;
}

/**
 * NEO-734: a name cell that opens with the card's number and no number cell
 * stands before it ("255 Byron Buxton", "USA250-MIZ Jacob Misiorowski"): the
 * number and the name, split by the same test a free-text line's leading
 * number goes through (`cleanNumber`: one token with a digit, or a capitals
 * letter code; `readsAsTitle`: never the set's year or a season). Null when
 * the cell does not open that way.
 */
function splitLeadingNumber(
  cell: string,
  setYear: string | null,
): { number: string; name: string } | null {
  const match = /^\s*(\S+)\s+(\S[\s\S]*)$/.exec(cell);
  if (!match || readsAsTitle(match[1], setYear) || cleanNumber(match[1]) === null) return null;
  return { number: match[1], name: match[2] };
}

/**
 * A headerless PDF line, by its cell count (see `parsePublishedChecklistCells`).
 * A last cell that is exactly a rookie tag (NEO-734) is the tag column: the
 * line is read without it and its card is marked rookie.
 */
function readPdfLine(
  record: ChecklistCellRecord,
  anchors: ReadonlyArray<number | null>,
  setYear: string | null,
  nameTags: NameTagSet,
): CellsRead {
  const last = record.cells[record.cells.length - 1];
  if (record.cells.length < 3 || !isRookieTagCell(last)) return readPdfCells(record, anchors, setYear, nameTags);
  const read = readPdfCells(
    { ...record, cells: record.cells.slice(0, -1), xs: record.xs?.slice(0, -1) },
    anchors,
    setYear, nameTags,
  );
  return "row" in read ? { ...read, row: { ...read.row, rookie: true as const } } : read;
}

/**
 * NEO-734: how far left of the name column (in PDF points) a cell must start
 * to be read as a glued number and name. In the Topps Update file a glued cell
 * starts 9.5 to 33 points left of the name column (x 90 to 114 against
 * 123.6), a name at the column starts on it; 2 points keeps a cell that only
 * sits a hair left of the column (rounding, kerning) from being split.
 */
const GLUED_NUMBER_MARGIN = 2;

function readPdfCells(
  record: ChecklistCellRecord,
  anchors: ReadonlyArray<number | null>,
  setYear: string | null,
  nameTags: NameTagSet,
): CellsRead {
  const cells = record.cells;
  if (cells.length === 1) return { reason: oneCellReason(cells, setYear) };
  if (cells.length > 3) return { reason: TOO_MANY_COLUMNS };
  if (cells.length === 3) return rowFromColumns(POSITIONAL, cells, setYear, nameTags, "free");
  const [first, second] = cells;
  if (!isNno(first) && cleanNumber(first) === null) {
    // The number glued to the front of the name cell (NEO-734): only a cell
    // known to start clearly left of the name column (`GLUED_NUMBER_MARGIN`),
    // where a glued number sits. A name that starts at the column ("1982 Topps
    // Cal Ripken …") has no number before it. A position counts only when the
    // line has one x per cell.
    const x = record.xs?.length === cells.length ? record.xs[0] : undefined;
    const nameColumn = anchors[1];
    const startsBeforeName =
      x !== undefined &&
      nameColumn !== null &&
      nameColumn !== undefined &&
      x < nameColumn - GLUED_NUMBER_MARGIN;
    const glued = startsBeforeName ? splitLeadingNumber(first, setYear) : null;
    if (glued) return rowFromColumns(POSITIONAL, [glued.number, glued.name, second], setYear, nameTags, "free");
    // No number: a card printed without one (Topps' "FANATICS AUTHENTICS").
    return rowFromColumns(POSITIONAL, [NO_NUMBER, first, second], setYear, nameTags, "free");
  }
  const x = record.xs?.[1];
  const column = x === undefined ? 1 : nearest(anchors, x);
  return column === 2
    ? rowFromColumns(POSITIONAL, [first, "", second], setYear, nameTags, "free")
    : rowFromColumns(POSITIONAL, [first, second, ""], setYear, nameTags, "free");
}
