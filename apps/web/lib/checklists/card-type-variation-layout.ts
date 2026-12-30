/**
 * NEO-1131 — the "Card Type + Variation columns" checklist layout.
 *
 * One row per card; every column headed "Variation" holds one parallel of it:
 *
 *   Number | Name              | Card Type    | Variation | Variation | Variation …
 *   1      | George Washington | Base         | White     | Silver    | Red /100  …
 *   301    | George Washington | Single Relic | Silver    | Black /50 | Red /10   …
 *
 * What it reads (Jason, 2026-12-30):
 *
 *  - "each column with the title "Variation" is a parallel." The parallel is
 *    named by the CELL, never the column: the same column is Red /100 on a
 *    Base card and Black /50 on a relic.
 *  - ""Card Type" = Base is the Base variant, then anything else is the name
 *    of an insert with the columns being parallels of that insert". Each card
 *    type is a section of its cards ("Base", "Single Relic") and each of its
 *    variations one more, "<Card Type> <Variation>" ("Base Red", "Single Relic
 *    Black"), the naming `classify-sections.ts` ties a parallel to its parent by.
 *  - "if we see a /n in the name field then that should be set as the print run
 *    attribute on that variant and not included as part of the name": "Red
 *    /100" is the parallel "Red", its rows carrying `printRun: 100`. The
 *    variant's own print run is read from its cards
 *    (`convex/lib/variantPrintRun.ts`).
 *
 * And what the files themselves need:
 *
 *  - A number that is only a prefix ("OVA-", printed before the publisher gave
 *    the card its letters) is no number: the card is "NNO" and pairs by name.
 *  - In a file that sets several people apart with "/", "and" and "&" are part
 *    of a name ("Nzinga of Ndongo and Matamba").
 *  - A name cell of several lines is several people; `alignCardTypePdf` puts a
 *    PDF's stacked lines back into one cell first.
 *
 * Leaf mode (the per-variant dialog) reads the card types only, as the foil ×
 * colour layout does. The layout is recognised by its header alone: a number, a
 * name, a "Card Type" and at least one "Variation" heading.
 *
 * Pure and browser-safe. It imports only types from the parser (the parser
 * imports this file), and takes the parser's card and limit rules in `deps`.
 */

import { MAX_BSC_PRINT_RUN } from "../../convex/lib/bscAttributeTokens";
import {
  PARALLEL_NAME_TOO_LONG,
  type FoilColourDeps,
  type FoilColourRead,
  type FoilColourRecord,
} from "./foil-colour-layout";
import type { PublishedChecklistRow } from "./parse-published-checklist";
import { PDF_MAX_HEADER_CELLS } from "./pdf-column-groups";
import { joinRuns, lineSize, type PdfTextRun } from "./pdf-text-runs";

/** Said for a line whose Card Type cell is blank: the variations hang off it. */
export const NO_CARD_TYPE_ON_LINE = "No card type on this line";
/** Said for a variation cell that is only a print run. */
export const VARIATION_WITHOUT_NAME = "Variation has a print run but no name";
/** Said for a line of a stacked name with no card line under it. */
export const NAME_WITHOUT_A_CARD = "A name on its own, with no card under it";

/** Said for a variation whose "/n" is not a print run. */
export function badVariationRunReason(cell: string): string {
  const shown = cell.length > 40 ? `${cell.slice(0, 40)}…` : cell;
  return `Print run in “${shown}” isn't a whole number from 1 to ${MAX_BSC_PRINT_RUN.toLocaleString("en-US")}`;
}

/** Said for a line that gives one parallel two print runs. */
export function variationTwiceReason(parallel: string): string {
  return `Two print runs for ${parallel} on this line`;
}

/** The most lines one name is stacked over; more is not a name. */
const MAX_STACKED_LINES = 40;
/** The longest card type looked for on the end of a name (a longer one names no section). */
const MAX_FUSED_TYPE = 120;

/** The columns the header names. */
export type CardTypeHeader = {
  number: number;
  name: number;
  cardType: number;
  team: number | null;
  variations: number[];
};

export type CardTypeDeps = Omit<FoilColourDeps, "readCard"> & {
  /** [number, name, team] read by the parser's positional rules. */
  readCard: (
    cells: [string, string, string],
    options: { slashOnly: boolean },
  ) => { row: PublishedChecklistRow } | { reason: string };
};

function clean(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function fold(text: string): string {
  return clean(text).toLowerCase();
}

/**
 * The layout's header, from a row's cells; null when the row is not it.
 * `kindOf` is the parser's own reading of a heading (its number, name and team
 * spellings).
 */
export function cardTypeVariationHeader(
  cells: readonly string[],
  kindOf: (cell: string) => string | null,
): CardTypeHeader | null {
  if (cells.length > PDF_MAX_HEADER_CELLS) return null; // a PDF line is measured against each
  const cardType = cells.findIndex((c) => fold(c) === "card type");
  if (cardType < 0) return null;
  const variations = cells.flatMap((c, i) => (fold(c) === "variation" ? [i] : []));
  const kinds = cells.map((c) => (c.trim() === "" ? null : kindOf(c)));
  const number = kinds.indexOf("number");
  const name = kinds.indexOf("players");
  const team = kinds.indexOf("teams");
  if (variations.length === 0 || number < 0 || name < 0) return null;
  return { number, name, cardType, team: team < 0 ? null : team, variations };
}

/** A name, then "/100", "#/100" or a spaced "1/1". */
const NAMED_RUN = /^(.*?)(?:\s*#?\/|\s+1\/(?=1$))\s*(\d[\d,]*)$/;

/**
 * A variation cell: the parallel's name, and its print run when the cell ends
 * in one. "Red /100" is Red, 100; "Red/Blue" has no run and is all name.
 */
export function readVariation(cell: string): { name: string; printRun?: number } | { reason: string } {
  const text = clean(cell);
  const found = NAMED_RUN.exec(` ${text}`);
  if (!found) return { name: text };
  const printRun = Number(found[2].replace(/,/g, ""));
  if (!(printRun >= 1 && printRun <= MAX_BSC_PRINT_RUN)) return { reason: badVariationRunReason(text) };
  const name = found[1].trim();
  return name === "" ? { reason: VARIATION_WITHOUT_NAME } : { name, printRun };
}

/** A number the publisher left at its prefix: "OVA-". */
const PREFIX_ONLY = /^[A-Za-z0-9]+[-–]$/;

/** A cell that says anything at all ("-" and blanks do not). */
const SAYS_SOMETHING = /[\p{L}\p{N}]/u;

type Section = { name: string; rows: FoilColourRead["rows"] };

/** Read the lines under a header of this layout. */
export function readCardTypeVariationLayout(
  header: CardTypeHeader,
  records: readonly FoilColourRecord[],
  deps: CardTypeDeps,
): FoilColourRead {
  const skipped: FoilColourRead["skipped"] = [];
  const types = new Map<string, Section & { parallels: Map<string, Section> }>();
  const slashOnly = records.some(
    (r) => r.skip === undefined && /[/\r\n]/.test((r.cells[header.name] ?? "").trim()),
  );

  for (const record of records) {
    const skip = (reason: string) =>
      skipped.push({ line: record.line, text: record.text, reason, at: record.at });
    if (record.skip !== undefined) {
      skip(record.skip);
      continue;
    }
    const cell = (index: number | null) => (index === null ? "" : (record.cells[index] ?? "").trim());
    const printed = cell(header.number);
    const read = deps.readCard(
      [
        PREFIX_ONLY.test(printed) ? "NNO" : printed,
        // Split, not a `\s*` pattern, which is quadratic on a long run of spaces.
        cell(header.name).split(/[\r\n]+/).map((line) => line.trim()).join(" / "),
        cell(header.team),
      ],
      { slashOnly },
    );
    if ("reason" in read) {
      skip(read.reason);
      continue;
    }
    const typeCell = clean(cell(header.cardType));
    if (typeCell === "") {
      skip(NO_CARD_TYPE_ON_LINE);
      continue;
    }
    const tooLong = deps.overLimit({ ...read.row, subset: typeCell });
    if (tooLong) {
      skip(tooLong);
      continue;
    }

    let type = types.get(fold(typeCell));
    if (!type) {
      type = { name: typeCell, rows: [], parallels: new Map() };
      types.set(fold(typeCell), type);
    }
    const at = { line: record.line, text: record.text, at: record.at };
    type.rows.push({ row: { ...read.row, subset: type.name }, ...at });
    if (deps.mode === "leaf") continue;

    // This line's runs by parallel, so a variation it prints twice is one row.
    const onLine = new Map<string, number | undefined>();
    for (const index of header.variations) {
      if (!SAYS_SOMETHING.test(cell(index))) continue;
      const variation = readVariation(cell(index));
      if ("reason" in variation) {
        skip(variation.reason);
        continue;
      }
      const name = `${type.name} ${variation.name}`;
      if (name.length > deps.maxName) {
        skip(PARALLEL_NAME_TOO_LONG);
        continue;
      }
      const key = fold(name);
      if (onLine.has(key)) {
        if (onLine.get(key) !== variation.printRun) skip(variationTwiceReason(name));
        continue;
      }
      onLine.set(key, variation.printRun);
      let parallel = type.parallels.get(key);
      if (!parallel) type.parallels.set(key, (parallel = { name, rows: [] }));
      parallel.rows.push({
        row: {
          ...read.row,
          ...(variation.printRun !== undefined ? { printRun: variation.printRun } : {}),
          subset: parallel.name,
        },
        ...at,
      });
    }
  }

  // Every card type first, so a row limit drops parallels before cards.
  const all = [...types.values()];
  return {
    skipped,
    rows: [
      ...all.flatMap((type) => type.rows),
      ...all.flatMap((type) => [...type.parallels.values()].flatMap((p) => p.rows)),
    ],
  };
}

// ── PDF ────────────────────────────────────────────────────────────────────

/**
 * A PDF's lines put under the header's columns, and its stacked name lines put
 * back into one cell.
 *
 * The columns sit closer than the reader's cell gap ("Cracked Ice /1" beside
 * "Glitter /1") and a long list of names runs on underneath the columns to its
 * right, so the reader's cells cannot be trusted; but every text run still
 * STARTS at its column. Each run goes under the heading it starts nearest. The
 * number is set against the right of its column, so anything starting left of
 * the name column is the number, and a run that carries on into the name column
 * ("1 George Washington") is the number and then the name.
 *
 * A name cell of several lines prints as lines holding only a name, then the
 * card's own line (a spreadsheet sets its cells against the bottom). A line
 * that ended with room left for the next word was broken on purpose and is a
 * person of its own ("Charles Dickens" over "Edgar Allen Poe"), joined by a
 * line break; a full line merely wrapped and is joined by a space.
 *
 * A name that ends exactly where its card type starts comes back from pdf.js as
 * one run ("… Princess DianaQuad Relic"). When such a run leaves the Card Type
 * cell empty, the card type is taken off its end, and only one the file prints
 * in that column on another line; otherwise the line is left with none.
 */
export function alignCardTypePdf(
  header: CardTypeHeader,
  headerXs: readonly number[],
  lines: ReadonlyArray<{ record: FoilColourRecord; runs: readonly PdfTextRun[] }>,
): FoilColourRecord[] {
  const nameX = headerXs[header.name];
  const nameRight = Math.min(...headerXs.filter((x) => x > nameX), Infinity);
  const numberLeads = header.number === header.name - 1;
  const cardTypeX = headerXs[header.cardType];
  const out: FoilColourRecord[] = [];
  const cardTypes = new Set<string>();
  /** Lines whose name ran into an empty Card Type cell. */
  const fused: string[][] = [];
  let stacked: Array<{ record: FoilColourRecord; text: string; end: number; charWidth: number }> = [];
  const dropStacked = () => {
    for (const s of stacked) out.push({ ...s.record, cells: [], skip: NAME_WITHOUT_A_CARD });
    stacked = [];
  };

  for (const { record, runs } of lines) {
    if (stacked.length > 0 && stacked[0].record.at.page !== record.at.page) dropStacked();
    if (record.skip !== undefined) {
      dropStacked();
      out.push(record);
      continue;
    }
    const size = lineSize(runs);
    const slots: PdfTextRun[][] = headerXs.map(() => []);
    for (const run of runs) {
      if (numberLeads && run.x < nameX - size / 2) {
        const both = run.end > nameX ? /^\s*(\S+)\s+(\S[\s\S]*)$/.exec(run.text) : null;
        slots[header.number].push(both ? { ...run, text: both[1] } : run);
        if (both) slots[header.name].push({ ...run, text: both[2] });
        continue;
      }
      let best = 0;
      headerXs.forEach((x, i) => {
        if (Math.abs(x - run.x) < Math.abs(headerXs[best] - run.x)) best = i;
      });
      slots[best].push(run);
    }
    const cells = slots.map((slot) => joinRuns(slot, size));

    const nameOnly = cells.every((c, i) => (c !== "") === (i === header.name));
    if (nameOnly && Math.abs(runs[0].x - nameX) <= size) {
      if (stacked.length === MAX_STACKED_LINES) dropStacked();
      const end = Math.max(...runs.map((r) => r.end));
      const text = cells[header.name];
      stacked.push({ record, text, end, charWidth: (end - runs[0].x) / text.length });
      continue;
    }
    if (cells[header.cardType] !== "") cardTypes.add(cells[header.cardType]);
    else if (slots[header.name].some((run) => run.x < cardTypeX && run.end > cardTypeX)) fused.push(cells);
    if (cells[header.number] === "") dropStacked();
    // Upwards from the card's own line, each line joined to what is under it.
    for (const above of stacked.reverse()) {
      const nextWord = cells[header.name].split(/\s/, 1)[0];
      const fits = above.end + above.charWidth * (nextWord.length + 1) <= nameRight;
      cells[header.name] = `${above.text}${fits ? "\n" : " "}${cells[header.name]}`;
    }
    stacked = [];
    out.push({ ...record, cells });
  }
  dropStacked();
  for (const cells of fused) {
    const name = cells[header.name];
    // The longest ending that is a card type ("Quad Relic" before "Relic").
    for (let from = Math.max(1, name.length - MAX_FUSED_TYPE); from < name.length; from++) {
      const type = name.slice(from);
      if (!cardTypes.has(type)) continue;
      cells[header.name] = name.slice(0, from).trim();
      cells[header.cardType] = type;
      break;
    }
  }
  return out;
}
