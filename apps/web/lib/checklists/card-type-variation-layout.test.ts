/**
 * NEO-1131 — the "Card Type + Variation columns" layout: its rules on small
 * inputs in every format, then the real 2026 Pieces of the Past PDF through the
 * real reader (pdf.js → `readPdfLines` → `readChecklistFile` → the parse →
 * `classifySections`). The PDF's expected values were read off its rendered
 * pages, not copied from the output.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { sharedPrintRun } from "../../convex/lib/variantPrintRun";
import { PARALLEL_NAME_TOO_LONG } from "./foil-colour-layout";
import {
  NAME_WITHOUT_A_CARD,
  NO_CARD_TYPE_ON_LINE,
  VARIATION_WITHOUT_NAME,
  badVariationRunReason,
  cardTypeVariationHeader,
  readVariation,
  variationTwiceReason,
} from "./card-type-variation-layout";
import { classifySections } from "./classify-sections";
import { ABOVE_THE_HEADER, COLUMN_HEADINGS_AGAIN } from "./parse-published-checklist";
import { readChecklistFile, type ChecklistInput } from "./read-checklist-file";
import { readPdfLines } from "./read-pdf-lines";
import {
  parsePublishedChecklist,
  parsePublishedChecklistCells,
  readChecklistSections,
} from "@/lib/testing/checklist-parse-starting-tags";

const HEADER = ["Number", "Name", "Card Type", "Variation", "Variation", "Variation"];
const csv = (rows: string[][], header = HEADER) => [header, ...rows].map((r) => r.join(",")).join("\n");
const sectionsOf = (input: ChecklistInput) =>
  readChecklistSections(input).sections.map((s) => [s.name, s.rows.map((r) => [r.number, r.printRun])]);

describe("readVariation: the /n is the print run, never part of the name", () => {
  it.each([
    ["White", { name: "White" }],
    ["Red /100", { name: "Red", printRun: 100 }],
    ["Red/100", { name: "Red", printRun: 100 }],
    ["Cracked Ice /1", { name: "Cracked Ice", printRun: 1 }],
    ["Gold #/50", { name: "Gold", printRun: 50 }],
    ["Glitter 1/1", { name: "Glitter", printRun: 1 }],
    ["Silver /1,000", { name: "Silver", printRun: 1000 }],
    ["Red/Blue", { name: "Red/Blue" }],
    ["Red/Blue /25", { name: "Red/Blue", printRun: 25 }],
    ["/100", { reason: VARIATION_WITHOUT_NAME }],
    ["1/1", { reason: VARIATION_WITHOUT_NAME }],
    ["Red /0", { reason: badVariationRunReason("Red /0") }],
    ["Red /1,000,000", { name: "Red", printRun: 1_000_000 }],
    ["Red /1,000,001", { reason: badVariationRunReason("Red /1,000,001") }],
  ])("%s", (cell, expected) => {
    expect(readVariation(cell)).toEqual(expected);
  });

  it("shortens a long cell in its reason", () => {
    const reason = badVariationRunReason(`${"x".repeat(60)} /0`);
    expect(reason).toContain(`“${"x".repeat(40)}…”`);
  });
});

describe("cardTypeVariationHeader (the signature)", () => {
  const kindOf = (cell: string) => ({ Number: "number", Name: "players", Team: "teams" })[cell] ?? null;

  it("finds each column", () => {
    expect(cardTypeVariationHeader(["Number", "Name", "Team", "Card Type", "Variation", "Variation"], kindOf)).toEqual({
      number: 0,
      name: 1,
      team: 2,
      cardType: 3,
      variations: [4, 5],
    });
  });

  it.each([
    ["no number", ["Name", "Card Type", "Variation"]],
    ["no name", ["Number", "Card Type", "Variation"]],
    ["no Card Type", ["Number", "Name", "Variation"]],
    ["no Variation", ["Number", "Name", "Card Type"]],
  ])("is not it with %s heading", (_label, cells) => {
    expect(cardTypeVariationHeader(cells, kindOf)).toBeNull();
  });
});

describe("the layout, as text and as a spreadsheet", () => {
  const rows = [
    ["1", "George Washington", "Base", "White", "Red /100", ""],
    ["2", "John Adams", "Base", "White", "Red /100", "Lava /1"],
    ["301", "George Washington", "Single Relic", "Silver", "Black /50", "Red /10"],
  ];
  const expected = [
    ["Base", [["1", undefined], ["2", undefined]]],
    ["Single Relic", [["301", undefined]]],
    ["Base White", [["1", undefined], ["2", undefined]]],
    ["Base Red", [["1", 100], ["2", 100]]],
    ["Base Lava", [["2", 1]]],
    ["Single Relic Silver", [["301", undefined]]],
    ["Single Relic Black", [["301", 50]]],
    ["Single Relic Red", [["301", 10]]],
  ];

  it("names each parallel by its card type and its cell, whatever column it is in", () => {
    expect(sectionsOf({ kind: "text", text: csv(rows) })).toEqual(expected);
  });

  it("reads an .xlsx the same", () => {
    const records = [HEADER, ...rows].map((cells, i) => ({ line: i + 1, cells }));
    expect(sectionsOf({ kind: "cells", cells: { format: "xlsx", records } })).toEqual(expected);
  });

  it("reads the card types only in leaf mode", () => {
    const parse = parsePublishedChecklist(csv(rows));
    expect(parse.subsets).toEqual(["Base", "Single Relic"]);
    expect(parse.rows.some((r) => r.printRun !== undefined)).toBe(false);
  });

  it("reads a team column when the file has one", () => {
    const text = csv([["1", "Mike Trout", "Los Angeles Angels", "Base", "Red /5"]], [
      "Number", "Name", "Team", "Card Type", "Variation",
    ]);
    expect(parsePublishedChecklist(text).rows[0].teams).toEqual(["Los Angeles Angels"]);
  });

  it("keeps cards the publisher numbered with a prefix only as unnumbered cards", () => {
    const parse = parsePublishedChecklist(csv([["OVA-", "John Adams", "Ovalocity", "Silver"], ["OVA-JAM", "James Madison", "Ovalocity", "Silver"]]));
    expect(parse.rows.map((r) => [r.number, r.noNumber])).toEqual([["NNO", true], ["OVA-JAM", undefined]]);
  });

  it("keeps 'and' in a name when the file sets people apart with a slash, and only then", () => {
    const nzinga = ["222", "Nzinga of Ndongo and Matamba", "Base", "White"];
    const duo = ["401", "John F. Kennedy/ Robert Kennedy", "Dual Relic", "Silver"];
    expect(parsePublishedChecklist(csv([nzinga, duo])).rows.map((r) => r.players)).toEqual([
      ["Nzinga of Ndongo and Matamba"],
      ["John F. Kennedy", "Robert Kennedy"],
    ]);
    expect(parsePublishedChecklist(csv([["1", "Orville Wright and Wilbur Wright", "Base", "White"]])).rows[0].players)
      .toEqual(["Orville Wright", "Wilbur Wright"]);
  });

  it("says why a line or a variation was left out", () => {
    const text = [
      "Official Checklist",
      csv([
        ["1", "George Washington", "", "White"],
        ["2", "John Adams", "Base", "/100"],
        ["3", "Thomas Jefferson", "Base", "Red /5", "Red /10", "-"],
      ]),
    ].join("\n");
    const parse = parsePublishedChecklist(text, { mode: "set" });
    expect(parse.skipped.map((s) => [s.line, s.reason])).toEqual([
      [1, ABOVE_THE_HEADER],
      [3, NO_CARD_TYPE_ON_LINE],
      [4, VARIATION_WITHOUT_NAME],
      [5, variationTwiceReason("Base Red")],
    ]);
    expect(parse.subsets).toEqual(["Base", "Base Red"]);
  });

  it.each([",", "\t"])("skips a heading row pasted again, split by %j", (delimiter) => {
    const text = [HEADER, rows[0], HEADER, rows[2]].map((r) => r.join(delimiter)).join("\n");
    const parse = parsePublishedChecklist(text, { mode: "set" });
    expect(parse.skipped.map((s) => [s.line, s.reason])).toEqual([[3, COLUMN_HEADINGS_AGAIN]]);
    expect(parse.subsets).toEqual([
      "Base",
      "Single Relic",
      "Base White",
      "Base Red",
      "Single Relic Silver",
      "Single Relic Black",
      "Single Relic Red",
    ]);
  });

  it("leaves out a card with no name, and its parallels with it", () => {
    const parse = parsePublishedChecklist(csv([["1", "", "Base", "White"], ["2", "John Adams", "Base", "White"]]), {
      mode: "set",
    });
    expect(parse.skipped.map((s) => s.line)).toEqual([2]);
    expect(parse.rows.map((r) => [r.subset, r.number])).toEqual([["Base", "2"], ["Base White", "2"]]);
  });

  it("leaves out a card type too long to name a section, and only the parallel when that is what is too long", () => {
    const long = "x".repeat(118);
    const parse = parsePublishedChecklist(
      csv([
        ["1", "George Washington", `${long}xxx`, "White"],
        ["2", "John Adams", "Base", long, "Red /5"],
      ]),
      { mode: "set" },
    );
    expect(parse.skipped.map((s) => s.line)).toEqual([2, 3]);
    expect(parse.skipped[1].reason).toBe(PARALLEL_NAME_TOO_LONG);
    expect(parse.rows.map((r) => [r.subset, r.number])).toEqual([["Base", "2"], ["Base Red", "2"]]);
  });

  it("reads one parallel printed twice on a line once", () => {
    const parse = parsePublishedChecklist(csv([["1", "George Washington", "Base", "Red /5", "Red /5"]]), { mode: "set" });
    expect(parse.skipped).toEqual([]);
    expect(parse.rows.map((r) => [r.subset, r.printRun])).toEqual([["Base", undefined], ["Base Red", 5]]);
  });

  it("reads headings, card types and variations whatever their case and spacing", () => {
    const text = csv(
      [["1", "George Washington", "Base", "Red /5"], ["2", "John Adams", " BASE ", "red /5"]],
      ["NUMBER", "NAME", "CARD  TYPE", "VARIATION"],
    );
    expect(sectionsOf({ kind: "text", text })).toEqual([
      ["Base", [["1", undefined], ["2", undefined]]],
      ["Base Red", [["1", 5], ["2", 5]]],
    ]);
  });

  it("is not the layout past 64 columns", () => {
    const wide = (n: number) => [...HEADER.slice(0, 3), ...Array<string>(n - 3).fill("Variation")];
    const row = ["1", "George Washington", "Base", "White"];
    expect(parsePublishedChecklist(csv([row], wide(64))).subsets).toEqual(["Base"]);
    expect(parsePublishedChecklist(csv([row], wide(65))).subsets).toBeUndefined();
  });

  it("reads names padded with long runs of spaces in linear time", () => {
    const line = ["1", `A${" ".repeat(1900)}B`, "Base", "Red"];
    const start = performance.now();
    parsePublishedChecklist(csv(Array<string[]>(1000).fill(line)), { mode: "set" });
    // 3.4 s when the line-break pattern rescanned the spaces; about 0.04 s now.
    expect(performance.now() - start).toBeLessThan(1500);
  });

  it("reads each line of a spreadsheet's name cell as a person", () => {
    const records = [HEADER, ["1", "Nzinga of Ndongo and Matamba\nJohn Adams", "Dual Relic", "Silver", "", ""]].map(
      (cells, i) => ({ line: i + 1, cells }),
    );
    expect(parsePublishedChecklistCells({ format: "xlsx", records }).rows[0].players).toEqual([
      "Nzinga of Ndongo and Matamba",
      "John Adams",
    ]);
  });

  it.each([
    ["no Variation column", "Number,Name,Card Type\n1,Mike Trout,Base"],
    ["no Card Type column", "Number,Name,Variation\n1,Mike Trout,Red /5"],
  ])("leaves a file with %s to the reader it always had", (_label, text) => {
    expect(parsePublishedChecklist(text).subsets).toBeUndefined();
  });
});

describe("a PDF of the layout", () => {
  const xs = [50, 100, 250, 300, 350, 400];
  const run = (text: string, x: number, end: number) => ({ text, x, end, size: 6 });
  const parse = (lines: Array<{ page?: number; items: ReturnType<typeof run>[] }>) =>
    parsePublishedChecklistCells(
      {
        format: "pdf",
        records: [
          { line: 1, page: 1, cells: HEADER, xs },
          ...lines.map(({ page = 1, items }, i) => ({
            line: i + 2,
            page,
            cells: items.map((r) => r.text),
            xs: items.map((r) => r.x),
            items,
          })),
        ],
      },
      { mode: "set" },
    );
  const card = (n: string, name: string) => [run(`${n} ${name}`, 90, 160), run("Base", 250, 262), run("White", 300, 315)];

  it("skips a repeated heading row", () => {
    const again = HEADER.map((h, i) => run(h, xs[i], xs[i] + 25));
    const read = parse([{ items: card("1", "George Washington") }, { page: 2, items: again }]);
    expect(read.skipped.map((s) => s.reason)).toEqual([COLUMN_HEADINGS_AGAIN]);
  });

  it("joins a name that wrapped with a space, and one broken early as another person", () => {
    const wrapped = parse([{ items: [run("Siddhartha Gautama of the Shakya Clan, Known as", 100, 245)] }, { items: card("1", "Buddha") }]);
    expect(wrapped.rows[0].players).toEqual(["Siddhartha Gautama of the Shakya Clan, Known as Buddha"]);
    const broken = parse([{ items: [run("Charles Dickens", 100, 145)] }, { items: card("2", "Edgar Allen Poe") }]);
    expect(broken.rows[0].players).toEqual(["Charles Dickens", "Edgar Allen Poe"]);
  });

  it("never gives a lone name to a card on the next page", () => {
    const read = parse([{ items: [run("Charles Dickens", 100, 145)] }, { page: 2, items: card("1", "George Washington") }]);
    expect(read.rows[0].players).toEqual(["George Washington"]);
    expect(read.skipped.map((s) => s.reason)).toEqual([NAME_WITHOUT_A_CARD]);
  });

  it("says so when a lone name is the last line, or sits above a line with no number", () => {
    const lone = { items: [run("Charles Dickens", 100, 145)] };
    const last = parse([{ items: card("1", "George Washington") }, lone]);
    expect(last.skipped.map((s) => s.reason)).toEqual([NAME_WITHOUT_A_CARD]);
    const unnumbered = parse([
      { items: card("1", "George Washington") },
      lone,
      { items: [run("John Adams", 100, 145), run("Base", 250, 262)] },
    ]);
    expect(unnumbered.skipped.map((s) => s.reason)).toContain(NAME_WITHOUT_A_CARD);
    expect(unnumbered.rows.some((r) => r.players.includes("Charles Dickens"))).toBe(false);
  });

  it("stops taking lone lines for one name after 40 of them", () => {
    const lone = Array.from({ length: 41 }, (_, i) => ({ items: [run(`Person ${i}`, 100, 145)] }));
    const read = parse([...lone, { items: card("1", "George Washington") }]);
    expect(read.skipped.map((s) => s.reason)).toEqual(Array<string>(40).fill(NAME_WITHOUT_A_CARD));
    expect(read.rows[0].players).toEqual(["Person 40", "George Washington"]);
  });

  it("reads the columns in another order, and lines that kept no text runs", () => {
    const heads = ["Name", "Number", "Card Type", "Variation"];
    const at = [50, 200, 250, 300];
    const cells = ["George Washington", "1", "Base", "Red /5"];
    const read = parsePublishedChecklistCells(
      { format: "pdf", records: [{ line: 1, cells: heads, xs: at }, { line: 2, cells, xs: at }] },
      { mode: "set" },
    );
    expect(read.rows.map((r) => [r.subset, r.number, r.players, r.printRun])).toEqual([
      ["Base", "1", ["George Washington"], undefined],
      ["Base Red", "1", ["George Washington"], 5],
    ]);
  });

  it("keeps a run left of the name in its own column when the number is not there", () => {
    const heads = ["Card Type", "Name", "Number", "Variation"];
    const at = [50, 120, 250, 300];
    const items = [run("Base", 50, 62), run("George Washington", 120, 180), run("1", 250, 254), run("White", 300, 315)];
    const read = parsePublishedChecklistCells(
      {
        format: "pdf",
        records: [
          { line: 1, cells: heads, xs: at },
          { line: 2, cells: items.map((r) => r.text), xs: at, items },
        ],
      },
      { mode: "set" },
    );
    expect(read.skipped).toEqual([]);
    expect(read.rows.map((r) => [r.subset, r.number, r.players])).toEqual([
      ["Base", "1", ["George Washington"]],
      ["Base White", "1", ["George Washington"]],
    ]);
  });

  it("takes the longer of two card types a fused name ends in", () => {
    const typed = (n: string, type: string) => [run(`${n} John Adams`, 90, 160), run(type, 250, 280), run("Silver", 300, 315)];
    const fused = [run("3 Princess DianaQuad Relic", 90, 280), run("Silver", 300, 315)];
    const read = parse([{ items: typed("1", "Relic") }, { items: typed("2", "Quad Relic") }, { items: fused }]);
    expect(read.rows.find((r) => r.number === "3")).toMatchObject({ players: ["Princess Diana"], subset: "Quad Relic" });
  });

  it("takes a fused card type off a name only when the file prints that type elsewhere", () => {
    const fused = [run("2 Princess DianaBase", 90, 262), run("White", 300, 315)];
    expect(parse([{ items: card("1", "George Washington") }, { items: fused }]).rows[1]).toMatchObject({
      players: ["Princess Diana"],
      subset: "Base",
    });
    expect(parse([{ items: fused }]).skipped.map((s) => s.reason)).toEqual([NO_CARD_TYPE_ON_LINE]);
  });
});

describe("2026 Pieces of the Past Historical Premium PDF", () => {
  const NAME = "2026-pieces-of-the-past-historical-premium.pdf";
  let read: ReturnType<typeof readChecklistSections>;

  beforeAll(async () => {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(
      createRequire(import.meta.url).resolve("pdfjs-dist/legacy/build/pdf.worker.min.mjs"),
    ).href;
    const bytes = new Uint8Array(readFileSync(join(__dirname, "../../playwright/fixtures/checklists", NAME)));
    const file = await readChecklistFile(
      { name: NAME, size: bytes.length, arrayBuffer: async () => bytes.slice().buffer as ArrayBuffer },
      { readPdf: (b) => readPdfLines(b, { pdfjs }) },
    );
    if (!file.ok) throw new Error(file.message);
    read = readChecklistSections(file.input, { setYear: "2026" });
  }, 30_000);

  const section = (name: string) => {
    const found = read.sections.find((s) => s.name === name);
    if (!found) throw new Error(`no section ${name}`);
    return found;
  };
  const players = (name: string, number: string) => section(name).rows.find((r) => r.number === number)?.players;

  const RELICS: Array<[string, number]> = [
    ["Single Relic", 100],
    ["Dual Relic", 25],
    ["Triple Relic", 25],
    ["Quad Relic", 25],
    ["Jumbo Relic", 25],
  ];
  const INSERTS = ["Ovalocity", "Pop Art", "Immortalized", "Greeks Gods", "Kings & Queens", "Lost World", "Retro Renaissance"];
  const ONE_OF_ONES: Array<[string, number]> = ["Swirl", "Lava", "Cracked Ice", "Glitter", "Turn Engine"].map((v) => [v, 1]);
  const VARIATIONS = {
    base: [["White", undefined], ["Silver", undefined], ["Red", 100], ["Gold", 50], ...ONE_OF_ONES],
    relic: [["Silver", undefined], ["Black", 50], ["Red", 10], ...ONE_OF_ONES],
    insert: [["Silver", undefined], ...ONE_OF_ONES],
  } as Record<string, Array<[string, number | undefined]>>;
  const TYPES: Array<[string, number, string]> = [
    ["Base", 300, "base"],
    ...RELICS.map(([name, cards]): [string, number, string] => [name, cards, "relic"]),
    ...INSERTS.map((name): [string, number, string] => [name, 20, "insert"]),
  ];

  it("reads every line of the file", () => {
    expect(read.skipped).toEqual([]);
    expect(read.skippedSections).toEqual([]);
  });

  it("has Base, each insert, and each one's variations as sections, with the variant's print run", () => {
    // `sharedPrintRun` is what a built variant takes its own print run from.
    expect(read.sections.map((s) => [s.name, s.rows.length, sharedPrintRun(s.rows)])).toEqual([
      ...TYPES.map(([type, cards]) => [type, cards, undefined]),
      ...TYPES.flatMap(([type, cards, kind]) => VARIATIONS[kind].map(([v, run]) => [`${type} ${v}`, cards, run])),
    ]);
  });

  it("ties each variation to Base or to its insert", () => {
    const numbered = (s: (typeof read.sections)[number]) => s.rows.filter((r) => !r.noNumber).map((r) => r.number);
    // As the server stores it: the first and last number, not every one.
    const { base, sections } = classifySections(
      read.sections.map((s) => ({
        name: s.name,
        rowCount: s.rows.length,
        firstNumber: numbered(s)[0],
        lastNumber: numbered(s).at(-1),
      })),
    );
    expect(base).toBe("Base");
    expect(sections).toEqual([
      { name: "Base", kind: "base" },
      ...TYPES.slice(1).map(([type]) => ({ name: type, kind: "other" })),
      ...TYPES.flatMap(([type, , kind]) =>
        VARIATIONS[kind].map(([v]) => ({
          name: `${type} ${v}`,
          kind: type === "Base" ? "base-child" : "other",
          parent: type,
        })),
      ),
    ]);
  });

  it("reads the names that run under the next columns", () => {
    expect(players("Quad Relic", "461")).toEqual([
      "Ludwig van Beethoven",
      "Wolfgang Amadeus Mozart",
      "Johann Sebastian Bach",
      "Pyotr Ilyich Tchaikovsky",
    ]);
    // Its name ends exactly where "Quad Relic" starts.
    expect(players("Quad Relic", "459")).toEqual(["Elizabeth I", "Elizabeth II", "King Charles", "Princess Diana"]);
  });

  it("reads the names printed over several lines", () => {
    expect(players("Dual Relic", "422")).toEqual(["Charles Dickens", "Edgar Allen Poe"]);
    expect(players("Triple Relic", "434")).toEqual(["Charles Dickens", "Edgar Allen Poe", "Walt Whitman"]);
    expect(players("Triple Relic", "436")).toEqual(["Johann Sebastian Bach", "Ludwig van Beethoven", "Wolfgang Amadeus Mozart"]);
    expect(players("Quad Relic", "472")).toEqual(["Charles Dickens", "Edgar Allen Poe", "Walt Whitman", "Ralph Waldo Emerson"]);
    expect(players("Quad Relic", "475")).toEqual(["Samuel Morse", "Alfred Nobel", "John Hancock", "Samuel Colt"]);
  });

  it("reads one person for every single-name card", () => {
    for (const [type] of TYPES.filter(([t]) => !/Dual|Triple|Quad/.test(t))) {
      expect(section(type).rows.filter((r) => r.players.length !== 1)).toEqual([]);
    }
    expect(players("Base", "222")).toEqual(["Nzinga of Ndongo and Matamba"]);
  });

  it("numbers the unfinished cards NNO and keeps the finished ones", () => {
    const [first, second] = section("Ovalocity").rows;
    expect(first).toEqual({ number: "OVA-GWA", players: ["George Washington"], teams: [] });
    expect(second).toEqual({ number: "NNO", players: ["John Adams"], teams: [], noNumber: true });
  });
});
