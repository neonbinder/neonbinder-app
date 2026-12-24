/**
 * NEO-941 (pieces) — a checklist sent in pieces of whole sections reads the same
 * as the whole paste. The server's piece import parses each piece on its own
 * (`readImportText`, the paste box's parse) and stores its sections after the
 * ones already received, so the stored checklist equals the whole parse exactly
 * when the pieces' sections, concatenated, equal the whole parse's.
 *
 * For every corpus `.csv` whose whole parse has two or more sections, the text is
 * cut at section boundaries (a group heading stays with its first section; a
 * file's own header lines are repeated at the top of each later piece, as the
 * agent guide tells it to) and the pieces' sections, keys, groups and rows are
 * compared with the whole parse's. Most corpus CSVs are one-section leaf lists with
 * nothing to cut; of the rest, the foil x colour layout (every line feeds many
 * sections) is named and left out, and any other file the cut search cannot split
 * fails the test. PDF and XLSX are out: pieces are text only.
 *
 * Lives under `lib/` beside `server-import.corpus.test.ts`; the action itself is
 * tested in `convex/publishedChecklistImport.test.ts`.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STARTING_NAME_TAGS } from "@/lib/cards/staff-code-tokens";
import { pieceProblem, readImportText, type ImportRead } from "@/convex/lib/checklists/importRead";
import { sectionKeyOf } from "@/convex/lib/publishedChecklistSections";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "../../playwright/fixtures/checklists");
const CSVS = readdirSync(FIXTURES)
  .filter((f) => extname(f).toLowerCase() === ".csv")
  .sort();

/** The fewest corpus fixtures the cut search must be able to split. Raise it, never lower it. */
const MIN_SPLIT = 1;
const MAX_PIECES = 3;
/** How far back from a section's first card the search looks for the cut (its heading and group lines). */
const LOOK_BACK = 12;
/** The leading lines tried as the header repeated at the top of every later piece. */
const HEADER_LINES = [0, 1, 2, 3];

type Read = Extract<ImportRead, { ok: true }>;
const readText = (text: string, setYear: string | null) =>
  readImportText(text, undefined, { nameTags: STARTING_NAME_TAGS, setYear });
const readOk = (text: string, setYear: string | null): Read | null => {
  const out = readText(text, setYear);
  return out.ok ? out : null;
};

/** What a section is, for comparing: name, key, group and rows. */
const shape = (read: Read) =>
  read.parsed.sections.map((s) => ({ name: s.name, key: sectionKeyOf(s.name), group: s.group, rows: s.rows }));

/** The smallest line count whose parse holds `count` sections, or null (binary search: sections only ever appear). */
function linesToHold(lines: string[], count: number, setYear: string | null): number | null {
  let lo = 1;
  let hi = lines.length;
  const holds = (n: number) => (readOk(lines.slice(0, n).join("\n"), setYear)?.parsed.sections.length ?? 0) >= count;
  if (!holds(hi)) return null;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (holds(mid)) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

type Split = { pieces: string[]; header: number };

/** Cut `text` into up to MAX_PIECES pieces at section boundaries so that the pieces read as the whole does, or null. */
function split(text: string, setYear: string | null): Split | null {
  const lines = text.split(/\r?\n/);
  const whole = readOk(text, setYear);
  if (!whole) return null;
  const sections = shape(whole);
  if (sections.length < 2) return null;
  const pieceCount = Math.min(MAX_PIECES, sections.length);

  // Section counts each piece should end on.
  const ends = Array.from({ length: pieceCount - 1 }, (_, i) => Math.ceil(((i + 1) * sections.length) / pieceCount));
  for (const header of HEADER_LINES) {
    const head = lines.slice(0, header);
    const cuts: number[] = [];
    let ok = true;
    for (const endCount of ends) {
      // The line the next section's first card sits on, then back to the line its heading starts at.
      const firstCardOfNext = linesToHold(lines, endCount + 1, setYear);
      if (firstCardOfNext === null) {
        ok = false;
        break;
      }
      let found: number | null = null;
      for (let cut = firstCardOfNext - 1; cut >= Math.max(1, firstCardOfNext - LOOK_BACK); cut -= 1) {
        if (cut <= (cuts[cuts.length - 1] ?? 0)) break;
        const prefix = readOk(lines.slice(0, cut).join("\n"), setYear);
        if (prefix && JSON.stringify(shape(prefix)) === JSON.stringify(sections.slice(0, endCount))) {
          found = cut;
          break;
        }
      }
      if (found === null) {
        ok = false;
        break;
      }
      cuts.push(found);
    }
    if (!ok) continue;
    const bounds = [0, ...cuts, lines.length];
    const pieces = bounds.slice(0, -1).map((from, i) => {
      const body = lines.slice(from, bounds[i + 1]);
      return (i === 0 ? body : [...head, ...body]).join("\n");
    });
    const reads = pieces.map((p) => readOk(p, setYear));
    if (reads.some((r) => r === null)) continue;
    const joined = (reads as Read[]).flatMap(shape);
    const wholeOk = JSON.stringify(joined) === JSON.stringify(sections);
    const wholeSections = (reads as Read[]).every((r, i) => i === 0 || pieceProblem(r.parsed, "next") === undefined);
    if (wholeOk && wholeSections) return { pieces, header };
  }
  return null;
}

/**
 * The foil x colour layout feeds many sections from every line (one row, a column per colour), so no cut
 * between lines is a cut between sections. Named here so the exclusion stays visible; the test checks it
 * still has two or more sections, so it is never excluded for a reason it no longer has.
 */
const FOIL_BY_COLOUR = ["2026-pro-set-metal-sample.csv"];

describe("a checklist in pieces reads the same as the whole paste, on the corpus", () => {
  it("finds the fixtures", () => {
    expect(CSVS.length).toBeGreaterThan(30);
  });

  const applicable: string[] = [];

  for (const name of CSVS) {
    const text = readFileSync(join(FIXTURES, name), "utf8");
    const setYear = /^(\d{4})/.exec(name)?.[1] ?? null;
    const whole = readOk(text, setYear);
    const multi = whole !== null && whole.parsed.sections.length >= 2;
    if (!multi) continue; // A one-section (or no-section) file has nothing to cut between.
    if (FOIL_BY_COLOUR.includes(name)) {
      it(`${name}: the foil x colour layout, left out, still reads as two or more sections`, () => {
        expect((whole as Read).parsed.sections.length).toBeGreaterThanOrEqual(2);
      });
      continue;
    }
    applicable.push(name);
    it(`${name}: the pieces' sections, keys, groups and rows, concatenated, equal the whole parse`, () => {
      const found = split(text, setYear);
      // A new multi-section fixture that cannot be cut fails here: say why in the cut search or list it above.
      expect(found).not.toBeNull();
      const reads = (found as Split).pieces.map((p) => readOk(p, setYear)) as Read[];
      expect(reads.flatMap(shape)).toEqual(shape(whole as Read));
      expect(reads.reduce((n, r) => n + r.parsed.rowCount, 0)).toBe((whole as Read).parsed.rowCount);
      expect((found as Split).pieces.length).toBeGreaterThanOrEqual(2);
      // Every piece after the first starts at a heading: nothing the server would refuse as headless.
      for (const r of reads.slice(1)) expect(pieceProblem(r.parsed, "next")).toBeUndefined();
    }, 120_000);
  }

  it("splits at least the fixtures the corpus has today, so the check cannot go vacuous", () => {
    expect(applicable).toContain("2026-donruss-sample.csv");
    expect(applicable.length).toBeGreaterThanOrEqual(MIN_SPLIT);
  });
});

describe("a text with group labels, split by variant type", () => {
  // Each piece carries at least five lines: the parse reads the columns of a very short text differently
  // (a team stays in the player's cell), so a piece too small to show its layout is not a fair split.
  const BASE = [
    "BASE",
    "BASE CARDS",
    "1\tJuan Soto\tNew York Mets",
    "2\tAaron Judge\tNew York Yankees",
    "3\tGunnar Henderson\tBaltimore Orioles",
  ].join("\n");
  const INSERT = [
    "INSERT",
    "FUTURE STARS",
    "FS-1\tJuan Soto\tNew York Mets",
    "FS-2\tAaron Judge\tNew York Yankees",
    "SUPER FUTURE STARS",
    "SF-1\tGunnar Henderson\tBaltimore Orioles",
    "SF-2\tJackson Holliday\tBaltimore Orioles",
  ].join("\n");
  const PARALLEL = [
    "PARALLEL",
    "GOLD",
    "G-1\tJuan Soto\tNew York Mets",
    "G-2\tAaron Judge\tNew York Yankees",
    "G-3\tGunnar Henderson\tBaltimore Orioles",
  ].join("\n");

  it("pieces cut at the group headings read as the whole paste: same sections, keys, groups and rows", () => {
    const whole = readOk([BASE, INSERT, PARALLEL].join("\n"), "2026");
    expect(whole).not.toBeNull();
    const parts = [BASE, INSERT, PARALLEL].map((p) => readOk(p, "2026")) as Read[];
    expect(parts.flatMap(shape)).toEqual(shape(whole as Read));
    expect(shape(whole as Read).map((s) => [s.name, s.group])).toEqual([
      ["BASE CARDS", "BASE"],
      ["FUTURE STARS", "INSERT"],
      ["SUPER FUTURE STARS", "INSERT"],
      ["GOLD", "PARALLEL"],
    ]);
    for (const r of parts.slice(1)) expect(pieceProblem(r.parsed, "next")).toBeUndefined();
  });

  it("a piece that drops its group heading loses the group, so the guide says to start with it", () => {
    const withoutGroup = readOk(INSERT.split("\n").slice(1).join("\n"), "2026") as Read;
    expect(shape(withoutGroup).map((s) => s.group)).toEqual([undefined, undefined]);
  });

  it("a heading printed under two variant types is named by its group in the whole paste, and clashes when the types are sent apart", () => {
    const stars = (group: string) =>
      [
        group,
        "STARS",
        `${group[0]}-1\tJuan Soto\tNew York Mets`,
        `${group[0]}-2\tAaron Judge\tNew York Yankees`,
        `${group[0]}-3\tGunnar Henderson\tBaltimore Orioles`,
      ].join("\n");
    const whole = readOk([stars("INSERT"), stars("PARALLEL")].join("\n"), "2026") as Read;
    expect(whole.parsed.sections.map((s) => s.name)).toEqual(["STARS", "PARALLEL STARS"]);
    // Sent apart, the second piece reads "STARS" again: its key is one the first piece already holds,
    // so the server refuses it (publishedChecklistImport.test.ts) rather than store two of them.
    const first = readOk(stars("INSERT"), "2026") as Read;
    const second = readOk(stars("PARALLEL"), "2026") as Read;
    const received = new Set(first.parsed.sections.map((s) => sectionKeyOf(s.name)));
    expect(second.parsed.sections.map((s) => sectionKeyOf(s.name)).filter((k) => received.has(k))).toEqual(["stars"]);
  });
});
