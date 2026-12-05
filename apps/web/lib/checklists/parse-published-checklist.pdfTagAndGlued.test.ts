/**
 * NEO-734 — a headerless PDF's rookie tag column and a number glued to the
 * front of the name cell, with hand-made cells (the real file is read in
 * `checklist-topps-update-pdf.test.ts`).
 */
import { describe, expect, it } from "vitest";
import {
  isRookieTagCell,
  parsePublishedChecklistCells,
  rookieClaimOf,
  type ChecklistCellRecord,
} from "./parse-published-checklist";

// The x each cell starts at: number column 52.8, name column 123.6, team column 319.6,
// tag column 454.8. A glued number-and-name cell starts left of the name column.
const COLUMN_XS = [52.8, 123.6, 319.6, 454.8];
type Line = string[] | { cells: string[]; xs: number[] };
const pdf = (
  lines: Line[],
  options: { setYear?: string; xs?: number[] } = {},
) => {
  const records: ChecklistCellRecord[] = lines.map((line, i) => {
    const cells = Array.isArray(line) ? line : line.cells;
    const xs = Array.isArray(line)
      ? options.xs?.length === cells.length
        ? options.xs
        : COLUMN_XS.slice(0, cells.length)
      : line.xs;
    return { line: i + 1, page: 1, cells, xs };
  });
  return parsePublishedChecklistCells(
    { format: "pdf", records },
    { setYear: options.setYear },
  );
};

describe("a rookie tag cell", () => {
  it("is exactly Rookie, ROOKIE, rookie or RC, and nothing longer", () => {
    for (const cell of ["Rookie", "ROOKIE", "rookie", "RC", "rc", " Rookie "]) {
      expect(isRookieTagCell(cell)).toBe(true);
    }
    for (const cell of [
      "Rookie Cup",
      "Rookies",
      "RC 1st",
      "Sutrookie",
      "",
      "Rookie Premiere",
    ]) {
      expect(isRookieTagCell(cell)).toBe(false);
    }
  });

  it("leaves rookieClaimOf as it was: title case inside a name is no claim", () => {
    expect(rookieClaimOf("Rookie")).toBe(false);
    expect(rookieClaimOf("Rookie Premiere")).toBe(false);
    expect(rookieClaimOf("Holliday RC")).toBe(true);
  });

  it.each(["Rookie", "ROOKIE", "rookie", "RC"])(
    "keeps the row and marks it rookie for %s",
    (tag) => {
      const read = pdf([["US1", "Konnor Griffin", "Pittsburgh Pirates®", tag]]);
      expect(read.skipped).toEqual([]);
      expect(read.rows).toEqual([
        {
          number: "US1",
          players: ["Konnor Griffin"],
          teams: ["Pittsburgh Pirates"],
          rookie: true,
        },
      ]);
    },
  );

  it("does not mark a card whose name merely holds the word in title case", () => {
    const read = pdf([["US2", "Rookie Premiere", "Pittsburgh Pirates"]]);
    expect(read.rows.map((r) => r.rookie)).toEqual([undefined]);
  });

  it("reads a three-cell line with no tag as before (the third cell is the team)", () => {
    const read = pdf([["US3", "Paul Skenes", "Pittsburgh Pirates"]]);
    expect(read.rows).toEqual([
      {
        number: "US3",
        players: ["Paul Skenes"],
        teams: ["Pittsburgh Pirates"],
      },
    ]);
  });
});

describe("a number glued to the front of the name cell", () => {
  it("splits a plain number, a lettered one and a letter code", () => {
    const read = pdf(
      [
        // A three-cell line is where the page's columns are read from.
        ["US1", "Konnor Griffin", "Pittsburgh Pirates"],
        ["255 Byron Buxton", "Minnesota Twins®"],
        ["US12 Adolis García", "Philadelphia Phillies®"],
        ["USA250-MIZ Jacob Misiorowski", "Milwaukee Brewers™"],
        ["MLMDA-CAN Kristian Campbell", "Boston Red Sox®"],
      ],
      { xs: [102.9, 319.6] },
    );
    expect(read.skipped).toEqual([]);
    expect(read.rows.slice(1)).toEqual([
      { number: "255", players: ["Byron Buxton"], teams: ["Minnesota Twins"] },
      {
        number: "US12",
        players: ["Adolis García"],
        teams: ["Philadelphia Phillies"],
      },
      {
        number: "USA250-MIZ",
        players: ["Jacob Misiorowski"],
        teams: ["Milwaukee Brewers"],
      },
      {
        number: "MLMDA-CAN",
        players: ["Kristian Campbell"],
        teams: ["Boston Red Sox"],
      },
    ]);
  });

  it("splits it on a line that ends in the tag", () => {
    const read = pdf([["8 Konnor Griffin", "Pittsburgh Pirates®", "Rookie"]], {
      xs: [114.1, 319.6, 454.8],
    });
    expect(read.rows).toEqual([
      {
        number: "8",
        players: ["Konnor Griffin"],
        teams: ["Pittsburgh Pirates"],
        rookie: true,
      },
    ]);
  });

  it("never reads a name as a number, nor a season or the set's year", () => {
    const read = pdf(
      [
        ["US1", "Konnor Griffin", "Pittsburgh Pirates"],
        ["Aaron Judge", "New York Yankees"],
        ["1995-96 Fort Worth Fire", "Fort Worth"],
        ["2026 Roster", "Anywhere"],
      ],
      { setYear: "2026", xs: [102.9, 319.6] },
    );
    expect(read.rows.slice(1).map((r) => [r.number, r.players[0]])).toEqual([
      ["NNO", "Aaron Judge"],
      ["NNO", "1995-96 Fort Worth Fire"],
      ["NNO", "2026 Roster"],
    ]);
  });

  it("does not split a name that starts at the name column (a year-led card name stays whole, NNO)", () => {
    const read = pdf([
      ["US1", "Konnor Griffin", "Pittsburgh Pirates"],
      {
        cells: [
          "1982 Topps Cal Ripken Rookie Stars #21 Graded",
          "Baltimore Orioles®",
        ],
        xs: [123.6, 319.6],
      },
      {
        cells: ["1989 Topps Greg Jeffries #233 Graded", "New York Mets®"],
        xs: [123.6, 319.6],
      },
    ]);
    expect(read.rows.slice(1)).toEqual([
      {
        number: "NNO",
        players: ["1982 Topps Cal Ripken Rookie Stars #21 Graded"],
        teams: ["Baltimore Orioles"],
        noNumber: true,
      },
      {
        number: "NNO",
        players: ["1989 Topps Greg Jeffries #233 Graded"],
        teams: ["New York Mets"],
        noNumber: true,
      },
    ]);
  });

  it("splits only when it knows the cell starts left of the name column", () => {
    const read = pdf([
      ["US1", "Konnor Griffin", "Pittsburgh Pirates"],
      { cells: ["255 Byron Buxton", "Minnesota Twins®"], xs: [123.6, 319.6] },
    ]);
    expect(read.rows[1]).toMatchObject({ number: "NNO", noNumber: true });
  });

  it("still reads a number cell and a name cell as two cells", () => {
    const read = pdf([["US1", "Konnor Griffin"]]);
    expect(read.rows).toEqual([
      { number: "US1", players: ["Konnor Griffin"], teams: [] },
    ]);
  });
});
