/**
 * NEO-715 — the bilingual PDF layout: a checklist that prints every line twice
 * across the page, once in Japanese on the left and once in English on the
 * right, the two halves led by the same card number:
 *
 *   104 | 稲川 ⻯汰 | 福岡ソフトバンクホークス | ROOKIE | 104 | RyutaInagawa | Fukuoka SoftBank Hawks | ROOKIE
 *
 * Only the English half is read. This module holds the pure parts: whether a
 * document is this layout, where the English columns sit, which run goes in
 * which column, and the few cleaners that apply to this layout alone. The
 * parser (`parse-published-checklist.ts`) calls them and does the reading with
 * its own row reader, so every rule that already exists behaves as it does for
 * every other file.
 *
 * This is an additional layout, never a replacement: `isBilingualLayout` is
 * false for a document with no Japanese-left / English-right mirrored lines,
 * and such a document is read exactly as it always was. The layout is keyed on
 * its shape (two halves that mirror), never on a publisher, a set or a name.
 *
 * Pure and browser-safe: no pdf.js, no DOM.
 */
import { runsFromCells, joinRuns, lineSize, type PdfTextRun } from "./pdf-text-runs";

/** The part of a PDF line record this module reads. */
export type BilingualRecord = {
  cells: readonly string[];
  xs?: readonly number[];
  items?: readonly PdfTextRun[];
};

/** A line needs this many cells to hold a Japanese half and an English half. */
const MIN_MIRRORED_CELLS = 4;
/** A document is bilingual only with at least this many mirrored lines... */
const MIN_MIRRORED_LINES = 3;
/** ...and only when they are at least this share of its lines with 4+ cells. */
const MIN_MIRRORED_SHARE = 0.5;

/** Japanese script: Han (the Kangxi radicals are Han too), Hiragana, Katakana. */
const JAPANESE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

/** Whether the text holds any Japanese script (the same reading the layout detector uses). */
export function hasJapaneseScript(text: string): boolean {
  return JAPANESE.test(text);
}

/** A cell's leading card number: capitals and digits, joined by hyphens ("NPBR - HAS", "91-2", "104"). */
const NUMBER_RUN = /^[\p{Lu}\p{N}]+(?:\s*-\s*[\p{Lu}\p{N}]+)*/u;

function numberRun(cell: string): string {
  const found = NUMBER_RUN.exec(cell.trim());
  return found ? found[0].replace(/\s*-\s*/g, "-") : "";
}

/**
 * Where a mirrored line's English half starts, as a cell index; null when the
 * line is not mirrored. A mirrored line has four or more cells; its left half
 * holds Japanese script, its right half none, and both halves start with the
 * same number run (the right half begins at the first later cell that does).
 */
export function mirroredSplit(cells: readonly string[]): number | null {
  if (cells.length < MIN_MIRRORED_CELLS) return null;
  const lead = numberRun(cells[0]);
  if (lead === "") return null;
  let split = -1;
  for (let j = 1; j < cells.length; j++) {
    if (numberRun(cells[j]) === lead) {
      split = j;
      break;
    }
  }
  if (split < 0) return null;
  if (!cells.slice(0, split).some((c) => JAPANESE.test(c))) return null;
  if (cells.slice(split).some((c) => JAPANESE.test(c))) return null;
  return split;
}

/**
 * Whether a PDF's lines are the bilingual layout: at least three mirrored
 * lines, and mirrored lines are at least half of the lines with four or more
 * cells.
 */
export function isBilingualLayout(records: readonly BilingualRecord[]): boolean {
  let wide = 0;
  let mirrored = 0;
  for (const record of records) {
    if (record.cells.length < MIN_MIRRORED_CELLS) continue;
    wide++;
    if (mirroredSplit(record.cells) !== null) mirrored++;
  }
  return mirrored >= MIN_MIRRORED_LINES && mirrored >= wide * MIN_MIRRORED_SHARE;
}

/** The size stand-in runs are given where a document kept no text runs. */
const PSEUDO_SIZE = 10;
/** The slack a run's x gets against its cell's start (the same as the column reader's). */
const X_SLACK = 0.15;

/** A line's text runs, left to right: the kept runs, else one per cell. */
function runsOf(record: BilingualRecord): PdfTextRun[] {
  const kept =
    record.items && record.items.length > 0
      ? [...record.items]
      : runsFromCells(record.cells, record.xs ?? [], PSEUDO_SIZE);
  return kept.sort((a, b) => a.x - b.x);
}

/** The runs of a mirrored line's English half (those from its split cell on). */
export function englishRuns(record: BilingualRecord, split: number): PdfTextRun[] {
  const start = record.xs?.[split];
  if (start === undefined) return [];
  return runsOf(record).filter((run) => run.x >= start - X_SLACK);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** The English columns, left to right: number, name, team, tag. */
export const ENGLISH_COLUMNS = ["number", "name", "team", "tag"] as const;
export type EnglishColumn = (typeof ENGLISH_COLUMNS)[number];

/**
 * Where each English column starts: per run position, the median x over the
 * mirrored lines whose English half has the most runs (the way
 * `pdfColumnAnchors` takes its medians). At most one start per English column.
 */
export function englishAnchors(records: readonly BilingualRecord[]): number[] {
  let most = 0;
  let lines: PdfTextRun[][] = [];
  for (const record of records) {
    const split = mirroredSplit(record.cells);
    if (split === null) continue;
    const runs = englishRuns(record, split);
    if (runs.length > most) {
      most = runs.length;
      lines = [runs];
    } else if (runs.length === most) {
      lines.push(runs);
    }
  }
  const anchors: number[] = [];
  for (let position = 0; position < Math.min(most, ENGLISH_COLUMNS.length); position++) {
    anchors.push(median(lines.map((runs) => runs[position].x)));
  }
  return anchors;
}

/** The index of the anchor nearest `x`; -1 when there are none. */
function nearestAnchor(anchors: readonly number[], x: number): number {
  let best = -1;
  let distance = Infinity;
  anchors.forEach((anchor, i) => {
    const d = Math.abs(anchor - x);
    if (d < distance) {
      best = i;
      distance = d;
    }
  });
  return best;
}

/** What each English column holds on one line (empty when it holds nothing). */
export type EnglishCells = Record<EnglishColumn, string>;

/**
 * Put each English run under the column whose start it sits nearest, and join
 * the runs of one column. A cell the reader merged across two columns
 * ("NPBR - HAS HirotoSaiki") is read right, because the runs themselves start
 * at their own column.
 */
export function englishCells(runs: readonly PdfTextRun[], anchors: readonly number[]): EnglishCells {
  const by: PdfTextRun[][] = ENGLISH_COLUMNS.map(() => []);
  for (const run of runs) {
    const at = nearestAnchor(anchors, run.x);
    if (at >= 0) by[at].push(run);
  }
  const size = lineSize(runs) || PSEUDO_SIZE;
  const [number, name, team, tag] = by.map((column) => joinRuns(column, size));
  return { number, name, team, tag };
}

/** A card number with the spaces around its hyphens closed: "NPBR - SW" is "NPBR-SW". */
export function collapseNumber(text: string): string {
  return text.replace(/\s*-\s*/g, "-");
}

/**
 * An English name the file printed with its words run together
 * ("RyutaInagawa", "Yi-LeiSun"): a space at each lowercase to Uppercase join,
 * and one where a run of capitals meets a Capitalised word ("RAITOOkumura"
 * reads "RAITO Okumura"; the casing stays as printed). A name with no such
 * join ("HARRY HAWK", "OKUMURA") stays as printed.
 */
export function splitGluedName(name: string): string {
  return name.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2").replace(/(\p{Lu}{2,})(\p{Lu}\p{Ll})/gu, "$1 $2");
}

/** The tag column's word that makes the card a manager card. */
export function isManagerTag(tag: string): boolean {
  return tag.trim().toUpperCase() === "MANAGER";
}

/**
 * A language-label line: exactly two cells, the left one Japanese script and
 * no digit, the right one no Japanese and no digit ("日本語 | English"). It
 * names the two halves of the layout, never a card.
 */
export function isLanguageLabelLine(cells: readonly string[]): boolean {
  if (cells.length !== 2) return false;
  const [left, right] = cells;
  return JAPANESE.test(left) && !/\p{N}/u.test(left) && !JAPANESE.test(right) && !/\p{N}/u.test(right);
}

/**
 * The heading a two-cell line carries in this layout, as printed (the leading
 * "・" removed), or null when the line is not one: its English cell starts at
 * or left of the English number column. The caller decides whether the text is
 * a heading's name.
 */
export function bilingualHeadingText(
  record: BilingualRecord,
  numberColumnX: number | undefined,
): string | null {
  if (record.cells.length !== 2 || numberColumnX === undefined) return null;
  const x = record.xs?.[1];
  if (x === undefined || x > numberColumnX) return null;
  const text = record.cells[1].replace(/^[\s・]+/u, "").trim();
  return text === "" ? null : text;
}
