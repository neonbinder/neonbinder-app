/**
 * NEO-734 — the real 2026 Topps Update Series checklist PDF, end to end: legacy
 * pdf.js → `readPdfLines` → `readChecklistFile`'s records mapping → the set-mode
 * parse. Three layouts in this one file used to drop or mangle rows:
 *
 *  1. a fourth "Rookie" cell (a tag column) made the line "More columns than
 *     number, player and team", or put the player in the number's place;
 *  2. a section that prints the number glued to the front of the name cell
 *     ("255 Byron Buxton", "US12 Adolis García", no number cell of its own);
 *  3. a long code ("USA250-MIZ") sitting 13.8 pt before its name, under the
 *     17.8 pt cell gap, so the reader merges the two into one cell.
 *
 * The expected values were checked against the fixture's own text lines (the
 * printed lines under each heading, counted from the reader's records), not
 * copied from the parser's output.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { 
  readChecklistFile,
  type ChecklistFile,
 } from "./read-checklist-file";
import { readPdfLines } from "./read-pdf-lines";
import { readChecklistSections } from "@/lib/testing/checklist-parse-starting-tags";

const NAME = "2026-topps-update-series-baseball.pdf";

type Sections = ReturnType<typeof readChecklistSections>;
type Row = Sections["sections"][number]["rows"][number];

let sections: Sections;
let rookieTagLines = 0;
let printedLines = 0;

beforeAll(async () => {
  // Node needs pdf.js's legacy build; its API is the browser build's.
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const require = createRequire(import.meta.url);
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(
    require.resolve("pdfjs-dist/legacy/build/pdf.worker.min.mjs"),
  ).href;
  const bytes = new Uint8Array(
    readFileSync(join(__dirname, "../../playwright/fixtures/checklists", NAME)),
  );
  const file: ChecklistFile = {
    name: NAME,
    size: bytes.length,
    arrayBuffer: async () =>
      bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.length,
      ) as ArrayBuffer,
  };
  const read = await readChecklistFile(file, {
    readPdf: (b) => readPdfLines(b, { pdfjs }),
  });
  if (!read.ok || read.input.kind !== "cells")
    throw new Error("the Topps Update PDF was not read into cells");
  const { records } = read.input.cells;
  // What the page prints, counted from the reader's lines alone.
  rookieTagLines = records.filter(
    (r) =>
      r.cells.length >= 3 &&
      /^(?:rookie|rc)$/i.test(r.cells[r.cells.length - 1]),
  ).length;
  printedLines = records.filter((r) => r.cells.length >= 2).length;
  sections = readChecklistSections(read.input);
}, 60_000);

const section = (name: string) => {
  const found = sections.sections.find((s) => s.name === name);
  if (!found) throw new Error(`no section ${name}`);
  return found;
};
const rowsFor = (sectionName: string, player: string): Row[] =>
  section(sectionName).rows.filter((r) => r.players.includes(player));
const allRows = () => sections.sections.flatMap((s) => s.rows);

describe("Topps Update Series 2026 PDF through the real reader and parser", () => {
  it("keeps every printed card line and skips only the 28 one-cell text lines", () => {
    expect(printedLines).toBe(3848);
    // NEO-914: the combos and dual autographs print one line per player, so
    // their 238 lines are 119 cards.
    expect(sections.rowCount).toBe(3729);
    expect(section("VETERAN COMBOS").rows).toHaveLength(16);
    expect(rowsFor("VETERAN COMBOS", "Shohei Ohtani").map((r) => r.players)).toEqual([
      ["Shohei Ohtani", "Kyle Tucker"],
    ]);
    expect(sections.skipped).toHaveLength(28);
    expect(new Set(sections.skipped.map((s) => s.reason))).toEqual(
      new Set(["Only one column here, so it isn't a card"]),
    );
    expect(sections.skippedSections).toEqual([]);
  });

  describe("the Rookie tag column", () => {
    it("marks every line that ends in a Rookie cell as a rookie card, and no other", () => {
      expect(rookieTagLines).toBe(1568);
      expect(allRows().filter((r) => r.rookie === true)).toHaveLength(1568);
    });

    it("keeps the sections the tag used to drop", () => {
      const counts = Object.fromEntries(
        sections.sections.map((s) => [s.name, s.rows.length]),
      );
      expect(counts).toMatchObject({
        ROOKIES: 85,
        "ROOKIE DEBUT": 40,
        "ROOKIE SENSATIONS": 10,
        "RISING ROOKIE RELIC CARDS": 39,
        "RISING ROOKIE RELIC CARDS AUTOGRAPH PARALLEL": 33,
        "REAL ONE RELICS": 18,
      });
    });

    it("reads a number, player and team with the tag beside them", () => {
      expect(rowsFor("ROOKIES", "Konnor Griffin")).toEqual([
        {
          number: "US1",
          players: ["Konnor Griffin"],
          teams: ["Pittsburgh Pirates"],
          rookie: true,
        },
      ]);
    });

    it("leaves a card with no tag unmarked", () => {
      expect(rowsFor("VETERAN I", "Adolis García")).toEqual([
        {
          number: "US12",
          players: ["Adolis García"],
          teams: ["Philadelphia Phillies"],
        },
      ]);
    });
  });

  describe("the number glued to the front of the name", () => {
    it("splits the number from the name, and keeps the tag", () => {
      expect(
        rowsFor("THE FLAGSHIP COLLECTION BASE CARDS", "Konnor Griffin"),
      ).toEqual([
        {
          number: "8",
          players: ["Konnor Griffin"],
          teams: ["Pittsburgh Pirates"],
          rookie: true,
        },
      ]);
      expect(
        rowsFor(
          "THE FLAGSHIP COLLECTION CHROME BASE CARDS",
          "Jacob Misiorowski",
        ),
      ).toEqual([
        {
          number: "89",
          players: ["Jacob Misiorowski"],
          teams: ["Milwaukee Brewers"],
          rookie: true,
        },
      ]);
    });

    it("splits a plain number with no tag", () => {
      expect(
        rowsFor(
          "FLAGSHIP REAL ONE GOLDEN MIRROR AUTOGRAPH CARDS",
          "Byron Buxton",
        ),
      ).toEqual([
        {
          number: "255",
          players: ["Byron Buxton"],
          teams: ["Minnesota Twins"],
        },
      ]);
    });

    it("splits a lettered number (US12 Adolis García)", () => {
      for (const name of [
        "FLAGSHIP REAL ONE GOLDEN MIRROR AUTOGRAPH CARDS II",
        "FLAGSHIP REAL ONE AUTOGRAPH CARDS",
      ]) {
        expect(rowsFor(name, "Adolis García")).toEqual([
          {
            number: "US12",
            players: ["Adolis García"],
            teams: ["Philadelphia Phillies"],
          },
        ]);
      }
    });

    it("keeps every row of the glued sections", () => {
      expect(
        section("FLAGSHIP REAL ONE GOLDEN MIRROR AUTOGRAPH CARDS").rows,
      ).toHaveLength(79);
      expect(
        section("FLAGSHIP REAL ONE GOLDEN MIRROR AUTOGRAPH CARDS II").rows,
      ).toHaveLength(52);
      expect(section("FLAGSHIP REAL ONE AUTOGRAPH CARDS").rows).toHaveLength(
        56,
      );
      expect(section("THE FLAGSHIP COLLECTION BASE CARDS").rows).toHaveLength(
        90,
      );
      expect(
        section("THE FLAGSHIP COLLECTION CHROME BASE CARDS").rows,
      ).toHaveLength(90);
      expect(
        section("THE FLAGSHIP COLLECTION CHROME BASE CARDS AUTOGRAPH PARALLEL")
          .rows,
      ).toHaveLength(56);
    });
  });

  describe("a long code the reader merged into the name", () => {
    it("splits USA250-MIZ from Jacob Misiorowski", () => {
      expect(
        rowsFor("USA 250 PATCH RELIC REDEMPTIONS", "Jacob Misiorowski"),
      ).toEqual([
        {
          number: "USA250-MIZ",
          players: ["Jacob Misiorowski"],
          teams: ["Milwaukee Brewers"],
        },
      ]);
      expect(section("USA 250 PATCH RELIC REDEMPTIONS").rows).toHaveLength(426);
    });

    it("splits the dual-autograph and flagship patch codes", () => {
      expect(
        rowsFor(
          "MAJOR LEAGUE MATERIAL DUAL AUTOGRAPH CARDS",
          "Kristian Campbell",
        ),
      ).toEqual([
        {
          number: "MLMDA-CAN",
          players: ["Kristian Campbell", "Roman Anthony"],
          teams: ["Boston Red Sox"],
        },
      ]);
      expect(
        section("MAJOR LEAGUE MATERIAL DUAL AUTOGRAPH CARDS").rows,
      ).toHaveLength(7);
      expect(
        rowsFor("TOPPS FLAGSHIP AUTOGRAPH PATCH CARDS", "Max Muncy"),
      ).toEqual([
        {
          number: "TFAP2-MMU",
          players: ["Max Muncy"],
          teams: ["Los Angeles Dodgers"],
        },
      ]);
      expect(section("TOPPS FLAGSHIP AUTOGRAPH PATCH CARDS").rows).toHaveLength(
        56,
      );
    });
  });

  it("leaves the really unnumbered redemption cards at NNO", () => {
    const rows = section("FANATICS AUTHENTIC REDEMPTION CARDS").rows;
    expect(rows).toHaveLength(87);
    expect(rows.every((r) => r.number === "NNO" && r.noNumber === true)).toBe(
      true,
    );
  });

  it("reads the Iconic Buyback lines as it always did: NNO, the whole line as the player", () => {
    const rows = section("ICONIC BUYBACK REDEMPTIONS").rows;
    expect(rows).toHaveLength(12);
    expect(rows.every((r) => r.number === "NNO" && r.noNumber === true)).toBe(
      true,
    );
    expect(rows[1]).toEqual({
      number: "NNO",
      players: ["1989 Topps Greg Jeffries #233 Graded"],
      teams: ["New York Mets"],
      noNumber: true,
    });
    expect(
      rows.map((r) => r.players[0]).filter((p) => /^\d{4} Topps /.test(p)),
    ).toHaveLength(12);
  });

  it("gives no other card but those the number NNO", () => {
    for (const s of sections.sections) {
      if (
        s.name === "FANATICS AUTHENTIC REDEMPTION CARDS" ||
        s.name === "ICONIC BUYBACK REDEMPTIONS"
      )
        continue;
      expect(
        s.rows.filter((r) => r.number === "NNO" || r.noNumber === true),
      ).toEqual([]);
    }
  });
});
