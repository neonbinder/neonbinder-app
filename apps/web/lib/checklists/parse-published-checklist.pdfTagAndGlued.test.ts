/**
 * NEO-734 — a headerless PDF's rookie tag column and a number glued to the
 * front of the name cell, with hand-made cells (the real file is read in
 * `checklist-topps-update-pdf.test.ts`).
 */
import { describe, expect, it } from "vitest";
import { 
  isRookieTagCell,
  rookieClaimOf,
  TOO_MANY_COLUMNS,
  type ChecklistCellRecord,
 } from "./parse-published-checklist";
import { parsePublishedChecklistCells } from "@/lib/testing/checklist-parse-starting-codes";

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
    // The page's name column comes from the line without a tag.
    const read = pdf([
      ["US1", "Konnor Griffin", "Pittsburgh Pirates"],
      {
        cells: ["8 Konnor Griffin", "Pittsburgh Pirates®", "Rookie"],
        xs: [114.1, 319.6, 454.8],
      },
    ]);
    expect(read.rows.slice(1)).toEqual([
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

// What a glued number-and-name cell, a team and a tag look like in the file.
const GLUED_TAG_XS = [114.1, 319.6, 454.8];
const GLUED_TEAM_XS = [102.9, 319.6];
const NAME_AT_COLUMN_XS = [123.6, 319.6];
const BASE_LINE: Line = ["US1", "Konnor Griffin", "Pittsburgh Pirates"];
const NNO_BUXTON = {
  number: "NNO",
  players: ["255 Byron Buxton"],
  teams: ["Minnesota Twins"],
  noNumber: true,
};

describe("the page's columns are read from lines that carry no tag", () => {
  it("keeps a page of glued, team and tag lines from moving the name column to the team column", () => {
    const tagged = (n: number): Line => ({
      cells: [`${n} Byron Buxton`, "Minnesota Twins®", "Rookie"],
      xs: GLUED_TAG_XS,
    });
    const read = pdf([
      BASE_LINE,
      tagged(255),
      tagged(256),
      tagged(257),
      tagged(258),
      {
        cells: ["255 Byron Buxton", "Minnesota Twins®"],
        xs: NAME_AT_COLUMN_XS,
      },
      { cells: ["256 Byron Buxton", "Minnesota Twins®"], xs: GLUED_TEAM_XS },
    ]);
    expect(read.skipped).toEqual([]);
    // The tagged lines still split and are rookies.
    expect(read.rows.slice(1, 5)).toEqual(
      [255, 256, 257, 258].map((n) => ({
        number: String(n),
        players: ["Byron Buxton"],
        teams: ["Minnesota Twins"],
        rookie: true,
      })),
    );
    // The digit-led name at the name column stays NNO; the glued cell left of it splits.
    expect(read.rows[5]).toEqual(NNO_BUXTON);
    expect(read.rows[6]).toEqual({
      number: "256",
      players: ["Byron Buxton"],
      teams: ["Minnesota Twins"],
    });
  });

  it("reads a two-cell team card under the team column although tag lines abound", () => {
    const read = pdf([
      BASE_LINE,
      {
        cells: ["1 Byron Buxton", "Minnesota Twins®", "Rookie"],
        xs: GLUED_TAG_XS,
      },
      {
        cells: ["2 Byron Buxton", "Minnesota Twins®", "Rookie"],
        xs: GLUED_TAG_XS,
      },
      { cells: ["CT-1", "Los Angeles Dodgers®"], xs: [52.8, 319.6] },
    ]);
    expect(read.rows[3]).toEqual({
      number: "CT-1",
      players: [],
      teams: ["Los Angeles Dodgers"],
    });
  });
});

describe("a glued number needs the cell clearly left of the name column", () => {
  it("leaves a cell 0.5 pt left of the column whole, NNO", () => {
    const read = pdf([
      BASE_LINE,
      { cells: ["255 Byron Buxton", "Minnesota Twins®"], xs: [123.1, 319.6] },
    ]);
    expect(read.rows[1]).toEqual(NNO_BUXTON);
  });

  it("splits one that starts 3 pt left, just past the margin", () => {
    const read = pdf([
      BASE_LINE,
      { cells: ["255 Byron Buxton", "Minnesota Twins®"], xs: [120.6, 319.6] },
    ]);
    expect(read.rows[1]).toEqual({
      number: "255",
      players: ["Byron Buxton"],
      teams: ["Minnesota Twins"],
    });
  });
});

describe("a rookie tag only counts as the last cell of a line of three or more", () => {
  // Each result below is what origin/main read for the same cells.
  it("does not mark a tag in the middle of a three-cell line", () => {
    const read = pdf([["US1", "Rookie", "Pittsburgh Pirates"]]);
    expect(read.skipped).toEqual([]);
    expect(read.rows).toEqual([
      { number: "US1", players: ["Rookie"], teams: ["Pittsburgh Pirates"] },
    ]);
  });

  it("does not mark a tag in the middle of a four-cell line", () => {
    const read = pdf([
      ["US1", "Konnor Griffin", "Rookie", "Pittsburgh Pirates"],
    ]);
    expect(read.rows).toEqual([]);
    expect(read.skipped.map((s) => s.reason)).toEqual([TOO_MANY_COLUMNS]);
  });

  it("reads a two-cell line ending in a tag as before, no rookie", () => {
    const read = pdf([BASE_LINE, ["US1", "Rookie"], ["Konnor Griffin", "RC"]]);
    expect(read.rows.slice(1)).toEqual([
      { number: "US1", players: ["Rookie"], teams: [] },
      {
        number: "NNO",
        players: ["Konnor Griffin"],
        teams: [],
        noNumber: true,
        rookie: true,
      },
    ]);
    expect(read.rows[1].rookie).toBeUndefined();
  });

  it("reads number, player and tag as a rookie with no team", () => {
    const read = pdf([["US1", "Konnor Griffin", "Rookie"]]);
    expect(read.rows).toEqual([
      { number: "US1", players: ["Konnor Griffin"], teams: [], rookie: true },
    ]);
  });

  it("keeps the skip reason, and no rookie row, when the line without its tag is a skip", () => {
    const four = pdf([
      ["Konnor Griffin", "Pittsburgh Pirates", "Extra", "Rookie"],
    ]);
    expect(four.rows).toEqual([]);
    expect(four.skipped.map((s) => s.reason)).toEqual([
      "Card number isn't one we can read",
    ]);
    const five = pdf([
      ["US1", "Konnor Griffin", "Pittsburgh Pirates", "Extra", "Rookie"],
    ]);
    expect(five.rows).toEqual([]);
    expect(five.skipped.map((s) => s.reason)).toEqual([TOO_MANY_COLUMNS]);
  });
});

describe("a glued number is split only from a known position", () => {
  const glued = (cell: string, xs?: number[]): Line[] => [
    BASE_LINE,
    xs
      ? { cells: [cell, "Minnesota Twins®"], xs }
      : { cells: [cell, "Minnesota Twins®"], xs: undefined as never },
  ];

  it("leaves a cell with no xs whole, NNO", () => {
    const records: ChecklistCellRecord[] = [
      {
        line: 1,
        page: 1,
        cells: BASE_LINE as string[],
        xs: COLUMN_XS.slice(0, 3),
      },
      { line: 2, page: 1, cells: ["255 Byron Buxton", "Minnesota Twins®"] },
    ];
    const read = parsePublishedChecklistCells({ format: "pdf", records }, {});
    expect(read.rows[1]).toEqual(NNO_BUXTON);
  });

  it("leaves a cell whose xs are the wrong length whole, NNO", () => {
    expect(pdf(glued("255 Byron Buxton", [102.9])).rows[1]).toEqual(NNO_BUXTON);
    expect(
      pdf(glued("255 Byron Buxton", [102.9, 319.6, 454.8])).rows[1],
    ).toEqual(NNO_BUXTON);
  });

  it("leaves a tagged line whose xs are the wrong length whole, NNO", () => {
    const read = pdf([
      BASE_LINE,
      {
        cells: ["255 Byron Buxton", "Minnesota Twins®", "Rookie"],
        xs: [114.1, 319.6],
      },
    ]);
    expect(read.rows[1]).toEqual({ ...NNO_BUXTON, rookie: true });
  });

  it("leaves a cell whole when no three-cell line says where the name column is", () => {
    const read = pdf([
      { cells: ["255 Byron Buxton", "Minnesota Twins®"], xs: GLUED_TEAM_XS },
    ]);
    expect(read.rows).toEqual([NNO_BUXTON]);
  });

  it("leaves a cell whole when the only three-cell lines end in a tag", () => {
    const read = pdf([
      { cells: ["US1", "Konnor Griffin", "Rookie"], xs: [52.8, 123.6, 454.8] },
      { cells: ["255 Byron Buxton", "Minnesota Twins®"], xs: GLUED_TEAM_XS },
    ]);
    expect(read.rows[1]).toEqual(NNO_BUXTON);
  });

  it("splits a year-led cell left of the column when the set has no year (what it does today)", () => {
    // Without a set year "1989" is read as a card number, as it is for any
    // cell left of the name column; the guard against a year is `setYear`.
    const read = pdf(glued("1989 Topps Greg Jeffries #233", GLUED_TEAM_XS));
    expect(read.rows[1]).toEqual({
      number: "1989",
      players: ["Topps Greg Jeffries #233"],
      teams: ["Minnesota Twins"],
    });
    // With the set's year the cell stays whole.
    const withYear = pdf(
      glued("1989 Topps Greg Jeffries #233", GLUED_TEAM_XS),
      {
        setYear: "1989",
      },
    );
    expect(withYear.rows[1].number).toBe("NNO");
  });

  it("leaves a single-token cell whole, NNO", () => {
    const read = pdf(glued("Madonna", GLUED_TEAM_XS));
    expect(read.rows[1]).toEqual({
      number: "NNO",
      players: ["Madonna"],
      teams: ["Minnesota Twins"],
      noNumber: true,
    });
  });

  it("reads a glued three-cell line with no tag as origin/main did (a skip)", () => {
    const read = pdf([
      {
        cells: ["8 Konnor Griffin", "Team", "Extra"],
        xs: [114.1, 319.6, 454.8],
      },
    ]);
    expect(read.rows).toEqual([]);
    expect(read.skipped.map((s) => s.reason)).toEqual([
      "Card number isn't one we can read",
    ]);
  });
});
