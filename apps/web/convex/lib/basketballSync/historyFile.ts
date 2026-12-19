/**
 * NEO-835 - the college basketball history's staged file, as lines, so no step
 * holds more of it than it needs. Each line is one JSON value:
 *
 *   while collecting   the head (seasons read, schools, what was skipped), then
 *                      for each season a "rows" line and a "bios" line
 *   once planned       the head (the report), then the people, a part per line
 *
 * A season is added by writing a new head in front of the old lines, copied as
 * bytes: parsing them again for every season is what took a step near its memory
 * limit. The resolve step reads a line at a time, once for each part of the load
 * (`splitByName`), and keeps that part only.
 *
 * Pure: the file's bytes in, and a `Blob` to store out.
 */
import {
  emptyHistoryRows,
  type HistoryLoad,
  type HistoryPerson,
  type HistoryReport,
  type HistoryRows,
} from "./collegeHistory";

const SHAPE = "college-basketball-history-3";
const LINE_BREAK = 10;
/** Convex refuses to store a file without a type. */
const TYPE = { type: "application/json" };

type Lines = Uint8Array<ArrayBuffer>;
export type StagedRows = HistoryLoad & { phase: "rows"; lines: Lines };
export type StagedPlan = { phase: "plan"; report: HistoryReport; people(): HistoryPerson[] };

/** Each line as text, decoded one at a time. The file ends with a line break. */
function* linesOf(bytes: Lines): Generator<string> {
  const decoder = new TextDecoder();
  for (let at = 0; at < bytes.length; ) {
    const end = bytes.indexOf(LINE_BREAK, at);
    const stop = end < 0 ? bytes.length : end;
    yield decoder.decode(bytes.subarray(at, stop));
    at = stop + 1;
  }
}

const line = (value: unknown): string => `${JSON.stringify(value)}\n`;

/** The values of the lines of one kind, parsed as each is reached. */
function* valuesOf<T>(kind: "rows" | "bios", lines: Lines): Generator<T> {
  for (const text of linesOf(lines)) if (text.startsWith(`{"${kind}"`)) yield JSON.parse(text)[kind];
}

const staged = (head: HistoryRows, lines: Lines): StagedRows => ({
  phase: "rows",
  head,
  lines,
  rows: () => valuesOf("rows", lines),
  bios: () => valuesOf("bios", lines),
});

/** A run that has read nothing yet. */
export const noSeasons = (): StagedRows => staged(emptyHistoryRows(), new Uint8Array());

/** The stored file, its lines unread; `null` when it is not this version's. */
export function openHistoryFile(bytes: Lines): StagedRows | StagedPlan | null {
  const end = bytes.indexOf(LINE_BREAK);
  let head: { shape?: unknown } & ({ phase: "rows"; head: HistoryRows } | { phase: "plan"; report: HistoryReport });
  try {
    head = JSON.parse(new TextDecoder().decode(bytes.subarray(0, Math.max(end, 0))));
  } catch {
    return null;
  }
  if (head?.shape !== SHAPE) return null;
  const lines = bytes.subarray(end + 1);
  if (head.phase === "rows") return staged(head.head, lines);
  return {
    phase: "plan",
    report: head.report,
    people: () => [...linesOf(lines)].flatMap((text) => JSON.parse(text) as HistoryPerson[]),
  };
}

/** The file with one season more. `season` is `before.head` with that season added, so its rows and bios are the season's. */
export function withSeason(before: StagedRows, season: HistoryRows): Blob {
  const { other } = season;
  const head: HistoryRows = { ...season, rows: [], bios: {}, other: { ...other, rows: [], bios: {} } };
  return new Blob([
    line({ shape: SHAPE, phase: "rows", head }),
    before.lines,
    line({ rows: [season.rows, other.rows] }),
    line({ bios: [season.bios, other.bios] }),
  ], TYPE);
}

/** The plan in the rows' place. `people` are lines of `peopleLine`: blobs, so the file is not a second copy of them. */
export const planFile = (report: HistoryReport, people: Blob[]): Blob =>
  new Blob([line({ shape: SHAPE, phase: "plan", report }), ...people], TYPE);
export const peopleLine = (people: HistoryPerson[]): Blob => new Blob([line(people)]);
