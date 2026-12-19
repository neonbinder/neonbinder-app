/**
 * NEO-715 — a checklist's RC / ROOKIE marker is a claim about the card, never
 * text. Jason: "ROOKIE and RC should always be treated the same", and a
 * checklist's RC / ROOKIE gives the card the RC chip "every checklist".
 *
 * `rookieClaimOf` reads the text the cleaners already drop and removes
 * nothing, so every name, team, number and skip reads as it did; the only new
 * thing on a row is `rookie: true`.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { isLanguageLabelLine } from "./bilingual-layout";
import { checklistSections } from "./checklist-sections";
import { 
  LANGUAGE_LABELS,
  rookieClaimOf,
  type ChecklistCellRecord,
 } from "./parse-published-checklist";
import { readChecklistFile, type ChecklistFile } from "./read-checklist-file";
import { readPdfLines } from "./read-pdf-lines";
import { parseChecklistInput, parsePublishedChecklist, parsePublishedChecklistCells } from "@/lib/testing/checklist-parse-starting-codes";

describe("rookieClaimOf", () => {
  it.each([
    "RC",
    "ROOKIE",
    "Holliday RC",
    "Holliday ROOKIE",
    "(RC)",
    "(ROOKIE)",
    "[RC, SP]",
    "Mike Trout - RC",
    "Mike Trout, RC",
    "RC 1st",
    "Mets, RC",
    "Mets/RC",
    "Mets;RC",
    "{RC}",
  ])("%j is a claim", (text) => {
    expect(rookieClaimOf(text)).toBe(true);
  });

  it.each([
    "PPR-RC",
    "Marcus Arcos",
    "Rookie Premiere",
    "Sutrookie",
    "Rookie",
    "rookie",
    "rc",
    "Rc",
    "ROOKIES",
    "RCS",
    "ARC",
    "",
    "Mike Trout",
  ])("%j is no claim", (text) => {
    expect(rookieClaimOf(text)).toBe(false);
  });
});

describe("a row's rookie claim, with nothing else moved", () => {
  const rows = (text: string) => parsePublishedChecklist(text).rows;

  it("reads a line's RC and leaves the name and team as before", () => {
    const plain = rows("2 Jackson Holliday - Orioles")[0];
    const [row] = rows("2 Jackson Holliday RC - Orioles");
    expect(row.rookie).toBe(true);
    const { rookie: _rookie, ...rest } = row;
    expect(rest).toEqual(plain);
    expect(plain.rookie).toBeUndefined();
  });

  it("reads ROOKIE as RC; the word stays in the name as it always did", () => {
    const [row] = rows("2 Jackson Holliday ROOKIE - Orioles");
    expect(row).toEqual({
      number: "2",
      players: ["Jackson Holliday ROOKIE"],
      teams: ["Orioles"],
      rookie: true,
    });
  });

  it("reads a bracketed RC and the RC after a comma or a dash", () => {
    expect(rows("2 Jackson Holliday (RC) - Orioles")[0]).toMatchObject({ rookie: true, teams: ["Orioles"] });
    expect(rows("2 Jackson Holliday, RC")[0]).toMatchObject({ rookie: true, players: ["Jackson Holliday"] });
    expect(rows("2 Jackson Holliday - RC")[0]).toMatchObject({ rookie: true, players: ["Jackson Holliday"] });
  });

  it("leaves a card number and a lone title-case Rookie alone", () => {
    expect(rows("PPR-RC Mike Trout - Angels")[0].rookie).toBeUndefined();
    expect(rows("5 Rookie Premiere - Angels")[0]?.rookie).toBeUndefined();
  });

  it("reads a delimited file's player, team and unmapped column cells, never the number cell", () => {
    const out = parsePublishedChecklist(
      [
        "Number,Player,Team,Note",
        "1,Mike Trout RC,Angels,",
        "2,Aaron Judge,Yankees ROOKIE,",
        "3,Juan Soto,Mets,RC",
        "4,Pete Alonso,Mets,",
      ].join("\n"),
    );
    expect(out.rows.map((r) => [r.number, r.rookie])).toEqual([
      ["1", true],
      ["2", true],
      ["3", true],
      ["4", undefined],
    ]);
    expect(out.rows[0]).toMatchObject({ players: ["Mike Trout"], teams: ["Angels"] });
    // ROOKIE is not dropped from a cell (only RC is), as before; it also sets the claim.
    expect(out.rows[1]).toMatchObject({ players: ["Aaron Judge"], teams: ["Yankees ROOKIE"] });
  });

  it("reads a Last Name / First Name sheet", () => {
    const records: ChecklistCellRecord[] = [
      { line: 1, cells: ["Last Name", "First Name", "Team"] },
      { line: 2, cells: ["Trout RC", "Mike", "Angels"] },
      { line: 3, cells: ["Judge", "Aaron", "Yankees"] },
    ];
    const out = parsePublishedChecklistCells({ format: "xlsx", records });
    expect(out.rows.map((r) => r.rookie)).toEqual([true, undefined]);
    expect(out.rows.map((r) => r.players)).toEqual([["Mike Trout"], ["Aaron Judge"]]);
  });

  it("carries the claim through set mode's sections", () => {
    const parse = parsePublishedChecklist(
      ["Card Set,Number,Player,Team", "Base,1,Mike Trout RC,Angels", "Base,2,Aaron Judge,Yankees"].join("\n"),
      { mode: "set" },
    );
    expect(checklistSections(parse).sections.flatMap((s) => s.rows).map((r) => r.rookie)).toEqual([
      true,
      undefined,
    ]);
  });
});

describe("isLanguageLabelLine", () => {
  it("is true for a Japanese label beside an English one with no digit", () => {
    expect(isLanguageLabelLine(["⽇本語", "English"])).toBe(true);
    expect(isLanguageLabelLine(["日本語", "English"])).toBe(true);
  });

  it.each([
    [["日本語"]],
    [["日本語", "English", "ROOKIE"]],
    [["稲川 ⻯汰", "104"]],
    [["104 稲川", "English"]],
    [["English", "日本語"]],
    [["日本語", "日本語"]],
    [["日本語", "English 2"]],
    [["Name", "English"]],
  ])("is false for %j", (cells) => {
    expect(isLanguageLabelLine(cells)).toBe(false);
  });
});

describe("the real 2026 Topps NPB Baseball PDF", () => {
  const NAME = "2026-topps-npb-baseball.pdf";
  let input: Extract<Awaited<ReturnType<typeof readChecklistFile>>, { ok: true }>["input"];

  beforeAll(async () => {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const require = createRequire(import.meta.url);
    pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(
      require.resolve("pdfjs-dist/legacy/build/pdf.worker.min.mjs"),
    ).href;
    const bytes = new Uint8Array(readFileSync(join(__dirname, "../../playwright/fixtures/checklists", NAME)));
    const file: ChecklistFile = {
      name: NAME,
      size: bytes.length,
      arrayBuffer: async () =>
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) as ArrayBuffer,
    };
    const read = await readChecklistFile(file, { readPdf: (b) => readPdfLines(b, { pdfjs }) });
    if (!read.ok) throw new Error("the NPB PDF was not read");
    input = read.input;
  }, 30_000);

  for (const mode of ["leaf", "set"] as const) {
    it(`${mode} mode: 433 cards, three skipped lines, the language label among them`, () => {
      const parse = parseChecklistInput(input, { setYear: "2026", mode });
      expect(parse.rows).toHaveLength(433);
      expect(parse.skipped).toHaveLength(3);
      expect(parse.skipped[2]).toMatchObject({ line: 3, text: "⽇本語 | English", reason: LANGUAGE_LABELS });
    });

    it(`${mode} mode: 66 cards carry rookie, #104 Ryuta Inagawa among them`, () => {
      const parse = parseChecklistInput(input, { setYear: "2026", mode });
      expect(parse.rows.filter((r) => r.rookie)).toHaveLength(66);
      expect(parse.rows.filter((r) => r.rookie !== undefined && r.rookie !== true)).toEqual([]);
      const inagawa = parse.rows.filter((r) => r.number === "104");
      expect(inagawa).toHaveLength(1);
      expect(inagawa[0]).toMatchObject({
        players: ["Ryuta Inagawa"],
        teams: ["Fukuoka SoftBank Hawks"],
        rookie: true,
      });
    });
  }

  it("a manager card stays a manager card without a rookie claim", () => {
    const parse = parseChecklistInput(input, { setYear: "2026", mode: "leaf" });
    const manager = parse.rows.find((r) => r.number === "44");
    expect(manager).toMatchObject({ players: ["Takahiro Ikeyama"], manager: true });
    expect(manager?.rookie).toBeUndefined();
  });
});
