/**
 * NEO-715 — the bilingual layout detector and its cleaners. Jason: "it is
 * important that this is a new additional type of PDF that we should be able
 * to handle and we should not lose any current processing". So the first half
 * of this file pins that the detector stays false on every file we already
 * read (real pdf.js on both PDF fixtures, every csv/xlsx fixture) and on the
 * near misses, whose parse is the one the layout-less reader gives. The rest
 * pins the pure cleaners.
 */
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  bilingualHeadingText,
  collapseNumber,
  isBilingualLayout,
  isManagerTag,
  mirroredSplit,
  splitGluedName,
  type BilingualRecord,
} from "./bilingual-layout";
import { 
  LANGUAGE_LABELS,
  TOO_MANY_COLUMNS,
  type ChecklistCellRecord,
 } from "./parse-published-checklist";
import { readChecklistFile, type ChecklistFile } from "./read-checklist-file";
import { readPdfLines } from "./read-pdf-lines";
import { parsePublishedChecklistCells } from "@/lib/testing/checklist-parse-starting-codes";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "../../playwright/fixtures/checklists");

async function nodePdfjs() {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const require = createRequire(import.meta.url);
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(
    require.resolve("pdfjs-dist/legacy/build/pdf.worker.min.mjs"),
  ).href;
  return pdfjs;
}

function fixtureFile(name: string): ChecklistFile {
  const bytes = new Uint8Array(readFileSync(join(FIXTURES, name)));
  return {
    name,
    size: bytes.length,
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) as ArrayBuffer,
  };
}

/** A PDF line: card number, then a Japanese half and an English half. */
const mirrored = (n: number): ChecklistCellRecord => ({
  line: n,
  page: 1,
  cells: [`${n}`, "稲川 ⻯汰", "福岡ソフトバンクホークス", `${n}`, `Player${"X"}${n}`, "Fukuoka Hawks"],
  xs: [72, 100, 200, 360, 400, 500],
});
/** The same shape with no Japanese script: an English-only mirrored layout. */
const englishMirrored = (n: number): ChecklistCellRecord => ({
  line: n,
  page: 1,
  cells: [`${n}`, "Ryuta Inagawa", "Fukuoka Hawks", `${n}`, "Ryuta Inagawa", "Fukuoka Hawks"],
  xs: [72, 100, 200, 360, 400, 500],
});
const ordinary = (n: number): ChecklistCellRecord => ({
  line: n,
  page: 1,
  cells: [`${n}`, `Plain Player${n}`, "Boston Red Sox"],
  xs: [72, 132, 298],
});
/** A wide line that is not mirrored: 4+ cells, no repeated number. */
const wideUnmirrored = (n: number): ChecklistCellRecord => ({
  line: n,
  page: 1,
  cells: [`${n}`, "A", "B", "C"],
  xs: [72, 132, 298, 400],
});

describe("isBilingualLayout is false for every file we already read", () => {
  it.each(["2026-topps-chrome-sample.pdf", "2026-onyx-vintage-baseball.pdf"])(
    "is false for %s read through real pdf.js",
    async (name) => {
      const pdfjs = await nodePdfjs();
      const read = await readChecklistFile(fixtureFile(name), {
        readPdf: (b) => readPdfLines(b, { pdfjs }),
      });
      if (!read.ok || read.input.kind !== "cells") throw new Error(`${name} was not read into cells`);
      expect(read.input.cells.records.length).toBeGreaterThan(10);
      expect(isBilingualLayout(read.input.cells.records)).toBe(false);
    },
    30_000,
  );

  it("is true for the NPB fixture, so the false results above are not vacuous", async () => {
    const pdfjs = await nodePdfjs();
    const read = await readChecklistFile(fixtureFile("2026-topps-npb-baseball.pdf"), {
      readPdf: (b) => readPdfLines(b, { pdfjs }),
    });
    if (!read.ok || read.input.kind !== "cells") throw new Error("the NPB PDF was not read into cells");
    expect(isBilingualLayout(read.input.cells.records)).toBe(true);
  }, 30_000);

  const spreadsheets = readdirSync(FIXTURES).filter((f) =>
    [".csv", ".tsv", ".txt", ".xlsx"].includes(extname(f).toLowerCase()),
  );

  it("covers every csv and xlsx fixture in the directory", () => {
    expect(spreadsheets.length).toBeGreaterThan(30);
  });

  it.each(spreadsheets)("is false for the records of %s", async (name) => {
    const read = await readChecklistFile(fixtureFile(name));
    if (!read.ok) throw new Error(`${name} was refused`);
    const records: BilingualRecord[] =
      read.input.kind === "cells"
        ? read.input.cells.records
        : read.input.text.split(/\r?\n/).map((line) => ({ cells: line.split(/,|\t/) }));
    expect(records.length).toBeGreaterThan(0);
    expect(isBilingualLayout(records)).toBe(false);
  });
});

describe("isBilingualLayout near misses", () => {
  it("is true for three mirrored lines that are all of the wide lines", () => {
    expect(isBilingualLayout([mirrored(1), mirrored(2), mirrored(3)])).toBe(true);
  });

  it("is false for an English-only mirrored layout, however many lines", () => {
    expect(isBilingualLayout([1, 2, 3, 4, 5, 6].map(englishMirrored))).toBe(false);
  });

  it("is false for two mirrored lines", () => {
    expect(isBilingualLayout([mirrored(1), mirrored(2), ordinary(3), ordinary(4)])).toBe(false);
  });

  it("is false when mirrored lines are under half of the lines with 4+ cells", () => {
    const records = [mirrored(1), mirrored(2), mirrored(3), ...[4, 5, 6, 7].map(wideUnmirrored)];
    expect(isBilingualLayout(records)).toBe(false);
  });

  it("is true at exactly half (3 mirrored among 6 wide lines)", () => {
    const records = [mirrored(1), mirrored(2), mirrored(3), ...[4, 5, 6].map(wideUnmirrored)];
    expect(isBilingualLayout(records)).toBe(true);
  });

  it("is false for no lines at all", () => {
    expect(isBilingualLayout([])).toBe(false);
  });

  it("does not count lines under 4 cells as wide, so ordinary lines never dilute the share", () => {
    const records = [mirrored(1), mirrored(2), mirrored(3), ...Array.from({ length: 50 }, (_, i) => ordinary(10 + i))];
    expect(isBilingualLayout(records)).toBe(true);
  });
});

describe("a near-miss document is read as it always was", () => {
  const parse = (records: ChecklistCellRecord[]) =>
    parsePublishedChecklistCells({ format: "pdf", records }, { setYear: "2026" });

  it("skips two mirrored lines as too many columns and reads the rest, with no manager and no name split", () => {
    const records = [mirrored(1), mirrored(2), ordinary(3), ordinary(4)];
    const out = parse(records);
    expect(out.skipped.filter((s) => s.reason === TOO_MANY_COLUMNS).map((s) => s.line)).toEqual([1, 2]);
    expect(out.rows.map((r) => r.number)).toEqual(["3", "4"]);
    expect(out.rows.every((r) => r.manager === undefined)).toBe(true);
  });

  it("skips an English-only mirrored layout line for line as too many columns", () => {
    const out = parse([1, 2, 3, 4].map(englishMirrored));
    expect(out.rows).toEqual([]);
    expect(out.skipped.filter((s) => s.reason === TOO_MANY_COLUMNS)).toHaveLength(4);
  });

  it("skips mirrored lines under half of the wide lines the same way", () => {
    const records = [mirrored(1), mirrored(2), mirrored(3), ...[4, 5, 6, 7].map(wideUnmirrored), ordinary(8)];
    const out = parse(records);
    expect(out.rows.map((r) => r.number)).toEqual(["8"]);
    expect(out.skipped.filter((s) => s.reason === TOO_MANY_COLUMNS).map((s) => s.line)).toEqual([
      1, 2, 3, 4, 5, 6, 7,
    ]);
  });

  it("leaves a glued name alone in an ordinary checklist (McDonald, DeJong)", () => {
    const out = parse([
      { line: 1, page: 1, cells: ["1", "Jake McDonald", "Boston Red Sox"], xs: [72, 132, 298] },
      { line: 2, page: 1, cells: ["2", "Travis DeJong", "Boston Red Sox"], xs: [72, 132, 298] },
      { line: 3, page: 1, cells: ["3", "RyutaInagawa", "Boston Red Sox"], xs: [72, 132, 298] },
    ]);
    expect(out.rows.map((r) => r.players[0])).toEqual(["Jake McDonald", "Travis DeJong", "RyutaInagawa"]);
  });
});

describe("a bilingual document's non-card lines", () => {
  const parse = (records: ChecklistCellRecord[]) =>
    parsePublishedChecklistCells({ format: "pdf", records }, { setYear: "2026" });
  const cards = [mirrored(3), mirrored(4), mirrored(5)];
  const label: ChecklistCellRecord = { line: 2, page: 1, cells: ["日本語", "English"], xs: [72, 500] };
  const heading: ChecklistCellRecord = { line: 1, page: 1, cells: ["・Base Set", "Base Set"], xs: [72, 300] };
  const plainTeam: ChecklistCellRecord = {
    line: 6,
    page: 1,
    cells: ["9", "Plain Player", "Boston Red Sox"],
    xs: [72, 132, 298],
  };
  const twoCell: ChecklistCellRecord = { line: 7, page: 1, cells: ["10", "Solo Player"], xs: [72, 420] };

  it("skips a language-label line with LANGUAGE_LABELS and keeps it out of the rows", () => {
    const out = parse([label, ...cards]);
    expect(out.skipped).toEqual([expect.objectContaining({ line: 2, reason: LANGUAGE_LABELS })]);
    expect(out.rows.map((r) => r.number)).toEqual(["3", "4", "5"]);
  });

  it("sets the section from a heading line, whose leading ・ is dropped", () => {
    const out = parse([heading, label, ...cards]);
    expect(out.subsets).toEqual(["Base Set"]);
    expect(out.rows.every((r) => r.subset === "Base Set")).toBe(true);
  });

  it("reads a two-cell line right of the English number column with readPdfLine, as a card, not a heading", () => {
    const out = parse([...cards, twoCell]);
    expect(out.skipped).toEqual([]);
    expect(out.rows.map((r) => r.number)).toEqual(["3", "4", "5", "10"]);
  });

  it.each([
    ["a three-cell line", plainTeam],
    ["a wide line that is not mirrored", { line: 8, page: 1, cells: ["11", "A", "B", "C"], xs: [72, 132, 298, 400] }],
  ])("reads %s exactly as a document with no bilingual lines reads it", (_name, line) => {
    const bilingual = parse([...cards, line]);
    const alone = parse([ordinary(1), ordinary(2), ordinary(3), line]);
    const lastBilingualRow = bilingual.rows.filter((r) => r.number === line.cells[0]);
    const lastAloneRow = alone.rows.filter((r) => r.number === line.cells[0]);
    expect(lastBilingualRow.map(({ subset: _s, ...r }) => r)).toEqual(lastAloneRow.map(({ subset: _s, ...r }) => r));
    expect(bilingual.skipped.map((s) => s.reason)).toEqual(alone.skipped.map((s) => s.reason));
  });
});

describe("mirroredSplit", () => {
  it("returns the cell index where the English half starts", () => {
    expect(mirroredSplit(["104", "稲川", "ホークス", "ROOKIE", "104", "RyutaInagawa", "Hawks", "ROOKIE"])).toBe(4);
    expect(mirroredSplit(["NM-1", "ハリーホーク", "ホークス", "NM-1", "HARRY HAWK", "Hawks"])).toBe(3);
  });

  it("matches hyphen-spaced numbers on both halves (NPBR - HAS)", () => {
    expect(mirroredSplit(["NPBR - SO", "王 貞治", "LEGEND", "NPBR - SO", "Sadaharu Oh", "Giants", "LEGEND"])).toBe(3);
  });

  it("is null under four cells, when no later cell repeats the number, or when the halves are not Japanese-left", () => {
    expect(mirroredSplit(["1", "稲川", "1"])).toBeNull();
    expect(mirroredSplit(["1", "稲川", "ホークス", "2"])).toBeNull();
    expect(mirroredSplit(["1", "Ryuta", "Hawks", "1", "稲川"])).toBeNull();
    expect(mirroredSplit(["1", "Ryuta", "Hawks", "1", "Ryuta"])).toBeNull();
    expect(mirroredSplit(["", "稲川", "ホークス", ""])).toBeNull();
  });
});

describe("splitGluedName", () => {
  it("splits a lowercase-to-Uppercase join", () => {
    expect(splitGluedName("RyutaInagawa")).toBe("Ryuta Inagawa");
    expect(splitGluedName("Yi-LeiSun")).toBe("Yi-Lei Sun");
  });

  it("leaves names with no lowercase-to-Uppercase join as printed", () => {
    expect(splitGluedName("HARRY HAWK")).toBe("HARRY HAWK");
    expect(splitGluedName("Ichiro")).toBe("Ichiro");
    expect(splitGluedName("")).toBe("");
  });

  it("splits a run of capitals glued to a Capitalised word, casing as printed (Jason, 2026-12-01)", () => {
    expect(splitGluedName("RAITOOkumura")).toBe("RAITO Okumura");
    expect(splitGluedName("RAITOOkumura")).not.toBe("Raito Okumura");
    // Both joins in one name.
    expect(splitGluedName("RAITOOkumuraJr")).toBe("RAITO Okumura Jr");
  });

  it("leaves a capitals run with no Capitalised word after it, and a single capital, as printed", () => {
    expect(splitGluedName("OKUMURA")).toBe("OKUMURA");
    expect(splitGluedName("RAITO OKUMURA")).toBe("RAITO OKUMURA");
    expect(splitGluedName("DJ Ono")).toBe("DJ Ono");
    expect(splitGluedName("Yi-Lei SUN")).toBe("Yi-Lei SUN");
  });

  it("splits McDonald when called, which is why the parser calls it on bilingual lines only", () => {
    expect(splitGluedName("McDonald")).toBe("Mc Donald");
  });
});

describe("collapseNumber", () => {
  it.each([
    ["NPBR - SW", "NPBR-SW"],
    ["IOBR - ICH", "IOBR-ICH"],
    ["91-2", "91-2"],
    ["104", "104"],
    ["NPBR -  SW", "NPBR-SW"],
    ["", ""],
  ])("%j becomes %j", (input, expected) => {
    expect(collapseNumber(input)).toBe(expected);
  });
});

describe("isManagerTag", () => {
  it("is true for MANAGER in any case with padding", () => {
    expect(isManagerTag("MANAGER")).toBe(true);
    expect(isManagerTag(" manager ")).toBe(true);
  });

  it("is false for other tags and for nothing", () => {
    for (const tag of ["", "LEGEND", "ROOKIE", "MGR", "MANAGERS", "Manager of the year"]) {
      expect(isManagerTag(tag)).toBe(false);
    }
  });
});

describe("bilingualHeadingText", () => {
  const heading = (cells: string[], xs: number[]): BilingualRecord => ({ cells, xs });

  it("returns the English cell of a two-cell line starting at or left of the number column", () => {
    expect(bilingualHeadingText(heading(["ベースカード", "BASE CARDS"], [59.3, 348]), 359.4)).toBe("BASE CARDS");
    expect(bilingualHeadingText(heading(["a", "BASE"], [59, 359.4]), 359.4)).toBe("BASE");
  });

  it("drops a leading ・ and surrounding spaces", () => {
    expect(bilingualHeadingText(heading(["・ベースカード", "・BASE CARDS"], [59, 348]), 359.4)).toBe("BASE CARDS");
    expect(bilingualHeadingText(heading(["x", " ・ Base Cards"], [59, 348]), 359.4)).toBe("Base Cards");
  });

  it("keeps lowercase and mixed-case headings as printed", () => {
    expect(bilingualHeadingText(heading(["マスコット", "NPB Mascots"], [59, 348]), 359.4)).toBe("NPB Mascots");
    expect(bilingualHeadingText(heading(["x", "mascots"], [59, 348]), 359.4)).toBe("mascots");
  });

  it("is null when the cell sits right of the number column, has the wrong count, or is empty", () => {
    expect(bilingualHeadingText(heading(["⽇本語", "English"], [188.4, 486]), 359.4)).toBeNull();
    expect(bilingualHeadingText(heading(["only"], [59]), 359.4)).toBeNull();
    expect(bilingualHeadingText(heading(["a", "b", "c"], [1, 2, 3]), 359.4)).toBeNull();
    expect(bilingualHeadingText(heading(["x", "・"], [59, 348]), 359.4)).toBeNull();
    expect(bilingualHeadingText(heading(["x", "BASE"], [59, 348]), undefined)).toBeNull();
    expect(bilingualHeadingText({ cells: ["x", "BASE"] }, 359.4)).toBeNull();
  });
});
