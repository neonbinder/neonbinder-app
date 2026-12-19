/**
 * NEO-714 - a "PR25812" / "PR: 25,812" on the end of a player or card-name cell
 * leaves the name and becomes the row's `unnumberedPrintRun`, in every format.
 * NEO-790 (Jason: "yes this is true of all attributes not just Print Run"): a
 * PR on the team part is read too, and a bracketed lone token in a name.
 */
import { describe, expect, it } from "vitest";
import { 
  type ChecklistCellRecord,
 } from "./parse-published-checklist";
import { parsePublishedChecklist, parsePublishedChecklistCells } from "@/lib/testing/checklist-parse-starting-codes";

describe("parsePublishedChecklist - unnumbered print run (NEO-714)", () => {
  it.each([
    ["PR25812"],
    ["PR: 25812"],
    ["PR 25812"],
    ["PR: 25,812"],
    ["pr25812"],
  ])("line format: %s comes off the player and rides on the row", (marker) => {
    const out = parsePublishedChecklist(`5 Shohei Ohtani ${marker} - Los Angeles Dodgers`);
    expect(out.format).toBe("lines");
    expect(out.rows).toEqual([
      {
        number: "5",
        players: ["Shohei Ohtani"],
        teams: ["Los Angeles Dodgers"],
        unnumberedPrintRun: 25812,
      },
    ]);
  });

  it("line format: a slash list takes the run off the last player only", () => {
    const out = parsePublishedChecklist("5 Mike Trout/Juan Soto PR500 - Angels");
    expect(out.rows).toEqual([
      { number: "5", players: ["Mike Trout", "Juan Soto"], teams: ["Angels"], unnumberedPrintRun: 500 },
    ]);
  });

  it("line format: a card-name subject (not a person) loses the run too", () => {
    const out = parsePublishedChecklist("34 Team Card PR500 - Kansas City Royals");
    expect(out.rows).toEqual([
      {
        number: "34",
        players: [],
        teams: ["Kansas City Royals"],
        cardName: "Team Card",
        unnumberedPrintRun: 500,
      },
    ]);
  });

  it("subjectOf: a not-a-person name with no team still reads as the card name, run off it", () => {
    const out = parsePublishedChecklist("5 Checklist PR500");
    expect(out.rows).toEqual([
      { number: "5", players: [], teams: [], cardName: "Checklist", unnumberedPrintRun: 500 },
    ]);
  });

  it("a row with no marker carries no unnumberedPrintRun key at all", () => {
    const out = parsePublishedChecklist("5 Mike Trout - Angels");
    expect("unnumberedPrintRun" in out.rows[0]).toBe(false);
  });

  it("a bound-breaking run is not taken: the name keeps it", () => {
    const out = parsePublishedChecklist("5 Mike Trout PR1000001 - Angels");
    expect(out.rows[0].unnumberedPrintRun).toBeUndefined();
    expect(out.rows[0].players[0]).toContain("PR1000001");
  });

  // NEO-790 reverses NEO-714's "a PR on the team stays in the team".
  it("a PR on the team part is read: it leaves the team and rides on the row", () => {
    const out = parsePublishedChecklist("5 Mike Trout - Angels PR500");
    expect(out.rows).toEqual([
      { number: "5", players: ["Mike Trout"], teams: ["Angels"], unnumberedPrintRun: 500 },
    ]);
  });

  it("header TSV: the player column gives the run", () => {
    const out = parsePublishedChecklist("#\tPlayer\tTeam\n5\tShohei Ohtani PR25812\tLos Angeles Dodgers");
    expect(out.format).toBe("tsv");
    expect(out.rows).toEqual([
      { number: "5", players: ["Shohei Ohtani"], teams: ["Los Angeles Dodgers"], unnumberedPrintRun: 25812 },
    ]);
  });

  it("header CSV: a quoted 'PR: 25,812' with its own comma is one cell and parses", () => {
    const out = parsePublishedChecklist('#,Player,Team\n5,"Shohei Ohtani PR: 25,812",Dodgers');
    expect(out.format).toBe("csv");
    expect(out.rows).toEqual([
      { number: "5", players: ["Shohei Ohtani"], teams: ["Dodgers"], unnumberedPrintRun: 25812 },
    ]);
  });

  it("header TSV: a team cell's PR is read and leaves the team", () => {
    const out = parsePublishedChecklist("No.\tPlayer\tTeam\n5\tMike Trout\tAngels PR500");
    expect(out.rows).toEqual([
      { number: "5", players: ["Mike Trout"], teams: ["Angels"], unnumberedPrintRun: 500 },
    ]);
  });

  it("header TSV: a not-a-person name cell gives the card name and the run", () => {
    const out = parsePublishedChecklist("No.\tPlayer\tTeam\n5\tChecklist PR500\tAngels");
    expect(out.rows).toEqual([
      { number: "5", players: [], teams: ["Angels"], cardName: "Checklist", unnumberedPrintRun: 500 },
    ]);
  });

  it("Last Name / First Name columns: the run on the last-name cell comes off the joined name", () => {
    const out = parsePublishedChecklist("No.\tLast Name\tFirst Name\n5\tOhtani PR25812\tShohei");
    expect(out.rows).toEqual([
      { number: "5", players: ["Shohei Ohtani"], teams: [], unnumberedPrintRun: 25812 },
    ]);
  });

  it("Last Name / First Name columns: the run on the first-name cell comes off too", () => {
    const out = parsePublishedChecklist("No.\tLast Name\tFirst Name\n5\tOhtani\tShohei PR25812");
    expect(out.rows).toEqual([
      { number: "5", players: ["Shohei Ohtani"], teams: [], unnumberedPrintRun: 25812 },
    ]);
  });
});

describe("parsePublishedChecklist - unnumbered print run wherever the token stands (NEO-790)", () => {
  it("line format: a token in the middle of the name leaves it", () => {
    const out = parsePublishedChecklist("5 Darian PR: 5,493 Mensah - Miami");
    expect(out.rows).toEqual([
      { number: "5", players: ["Darian Mensah"], teams: ["Miami"], unnumberedPrintRun: 5493 },
    ]);
  });

  it("line format: 'PR 123' and 'PR: 123' parse as the run", () => {
    for (const marker of ["PR 123", "PR: 123", "PR123"]) {
      const out = parsePublishedChecklist(`5 Mike Trout ${marker} - Angels`);
      expect(out.rows[0]).toMatchObject({ players: ["Mike Trout"], unnumberedPrintRun: 123 });
    }
  });

  it("line format: two different runs on one card: the last is the run, the earlier token stays in the name", () => {
    const out = parsePublishedChecklist("5 Mike PR100 Trout PR200 - Angels");
    expect(out.rows[0].unnumberedPrintRun).toBe(200);
    expect(out.rows[0].players).toEqual(["Mike PR100 Trout"]);
  });

  it("header TSV: a token in the middle of the player cell leaves it", () => {
    const out = parsePublishedChecklist("No.\tPlayer\tTeam\n5\tDarian PR5493 Mensah\tMiami");
    expect(out.rows).toEqual([
      { number: "5", players: ["Darian Mensah"], teams: ["Miami"], unnumberedPrintRun: 5493 },
    ]);
  });

  it("header TSV: two name cells that name different runs: the first cell's run wins (`??=`, as production)", () => {
    const out = parsePublishedChecklist("No.\tPlayer\tPlayer\n5\tMike Trout PR100\tJuan Soto PR200");
    expect(out.rows[0].unnumberedPrintRun).toBe(100);
  });

  describe("bilingual tag column", () => {
    const line = (n: number, tag: string): ChecklistCellRecord => ({
      line: n,
      page: 1,
      cells: [`${n}`, "稲川 ⻯汰", "福岡ソフトバンクホークス", `${n}`, `Player X${n}`, "Fukuoka Hawks", tag],
      xs: [72, 100, 200, 360, 400, 500, 600],
    });
    const parse = (records: ChecklistCellRecord[]) =>
      parsePublishedChecklistCells({ format: "pdf", records }, { setYear: "2026" });

    it("a tag that is a print-run token is the card's run, not a tag", () => {
      const out = parse([line(1, "PR5493"), line(2, "PR: 5,493"), line(3, "")]);
      expect(out.rows.map((r) => r.unnumberedPrintRun)).toEqual([5493, 5493, undefined]);
      expect(out.rows.every((r) => r.players[0] === `Player X${r.number}`)).toBe(true);
    });
  });
});

describe("parsePublishedChecklist - the team part's attributes (NEO-790)", () => {
  it("line format: a PR after the team words", () => {
    const out = parsePublishedChecklist("1 Darian Mensah - Miami Hurricanes PR5493");
    expect(out.rows).toEqual([
      { number: "1", players: ["Darian Mensah"], teams: ["Miami Hurricanes"], unnumberedPrintRun: 5493 },
    ]);
  });

  it("line format: a trailing '- PR5493' piece is the run, never a team", () => {
    expect(parsePublishedChecklist("1 Darian Mensah - Miami Hurricanes - PR5493").rows).toEqual([
      { number: "1", players: ["Darian Mensah"], teams: ["Miami Hurricanes"], unnumberedPrintRun: 5493 },
    ]);
    expect(parsePublishedChecklist("1 Darian Mensah - PR5493").rows).toEqual([
      { number: "1", players: ["Darian Mensah"], teams: [], unnumberedPrintRun: 5493 },
    ]);
    expect(parsePublishedChecklist("1 Darian Mensah, PR: 5,493").rows).toEqual([
      { number: "1", players: ["Darian Mensah"], teams: [], unnumberedPrintRun: 5493 },
    ]);
  });

  it("line format: a trailing '- RC' piece and an RC on the team are markers, as before", () => {
    expect(parsePublishedChecklist("1 Darian Mensah - Miami Hurricanes - RC").rows).toEqual([
      { number: "1", players: ["Darian Mensah"], teams: ["Miami Hurricanes"], rookie: true },
    ]);
    expect(parsePublishedChecklist("1 Darian Mensah - Miami Hurricanes RC SP PR5493").rows).toEqual([
      {
        number: "1",
        players: ["Darian Mensah"],
        teams: ["Miami Hurricanes"],
        unnumberedPrintRun: 5493,
        rookie: true,
      },
    ]);
  });

  it("a name that is only a PR piece and a chip piece leaves no team", () => {
    expect(parsePublishedChecklist("1 Darian Mensah - PR5493 LL").rows).toEqual([
      { number: "1", players: ["Darian Mensah"], teams: [], unnumberedPrintRun: 5493, chips: ["LL"] },
    ]);
  });

  it("header TSV: a team cell that is only the token is the run and no team", () => {
    const out = parsePublishedChecklist("No.\tPlayer\tTeam\n5\tMike Trout\tPR5493");
    expect(out.rows).toEqual([{ number: "5", players: ["Mike Trout"], teams: [], unnumberedPrintRun: 5493 }]);
  });

  it("header TSV: a bracketed team token, any bracket", () => {
    for (const cell of ["Angels (PR500)", "Angels [PR 500]", "Angels (PR: 500)"]) {
      const out = parsePublishedChecklist(`No.\tPlayer\tTeam\n5\tMike Trout\t${cell}`);
      expect(out.rows).toEqual([
        { number: "5", players: ["Mike Trout"], teams: ["Angels"], unnumberedPrintRun: 500 },
      ]);
    }
  });

  it("a team column RC stays out of the team and claims the rookie, as before", () => {
    const out = parsePublishedChecklist("No.\tPlayer\tTeam\n5\tMike Trout\tAngels RC");
    expect(out.rows).toEqual([{ number: "5", players: ["Mike Trout"], teams: ["Angels"], rookie: true }]);
  });

  it("the name's run and the team's run: the name's wins, the team's only fills after it", () => {
    expect(parsePublishedChecklist("5 Mike Trout PR500 - Angels PR500").rows[0].unnumberedPrintRun).toBe(500);
    const out = parsePublishedChecklist("5 Mike Trout PR100 - Angels PR200");
    expect(out.rows[0].unnumberedPrintRun).toBe(100);
    expect(out.rows[0].teams).toEqual(["Angels"]);
    const tsv = parsePublishedChecklist("No.\tPlayer\tTeam\n5\tMike Trout PR100\tAngels PR200");
    expect(tsv.rows[0].unnumberedPrintRun).toBe(100);
    // A team column that comes BEFORE the name column still only fills after it.
    const teamFirst = parsePublishedChecklist("No.\tTeam\tPlayer\n5\tAngels PR200\tMike Trout PR100");
    expect(teamFirst.rows[0].unnumberedPrintRun).toBe(100);
    const teamOnly = parsePublishedChecklist("No.\tTeam\tPlayer\n5\tAngels PR200\tMike Trout");
    expect(teamOnly.rows[0].unnumberedPrintRun).toBe(200);
  });

  it("a team name that merely holds the letters stays whole", () => {
    for (const team of ["Miami Hurricanes", "PRO Hockey Club", "Sprague PR Express", "AS Roma", "Prince Rupert Rampage"]) {
      const line = parsePublishedChecklist(`5 Mike Trout - ${team}`);
      expect(line.rows[0].teams).toEqual([team]);
      expect("unnumberedPrintRun" in line.rows[0]).toBe(false);
      const tsv = parsePublishedChecklist(`No.\tPlayer\tTeam\n5\tMike Trout\t${team}`);
      expect(tsv.rows[0].teams).toEqual([team]);
    }
  });

  it("a team cell's chip letters are still no claim: 'AS Roma' claims no chip (NEO-743)", () => {
    const out = parsePublishedChecklist("No.\tPlayer\tTeam\n5\tMike Trout\tAS Roma");
    expect(out.rows[0]).not.toHaveProperty("chips");
  });
});

describe("parsePublishedChecklist - a bracketed PR in a name (NEO-790)", () => {
  it.each([["(PR5493)"], ["[PR 5493]"], ["(PR: 5,493)"]])("line format: %s is the run and leaves with its brackets", (marker) => {
    const out = parsePublishedChecklist(`1 Darian Mensah ${marker} - Miami`);
    expect(out.rows).toEqual([
      { number: "1", players: ["Darian Mensah"], teams: ["Miami"], unnumberedPrintRun: 5493 },
    ]);
  });

  it("line format: a bracketed token in the team part, and after a note", () => {
    expect(parsePublishedChecklist("1 Darian Mensah - Miami (PR5493)").rows).toEqual([
      { number: "1", players: ["Darian Mensah"], teams: ["Miami"], unnumberedPrintRun: 5493 },
    ]);
    expect(parsePublishedChecklist("1 Darian Mensah (Future Stars) [PR 5493] - Miami").rows[0]).toMatchObject({
      players: ["Darian Mensah"],
      unnumberedPrintRun: 5493,
    });
  });

  it("header TSV, and Last / First columns", () => {
    expect(parsePublishedChecklist("No.\tPlayer\tTeam\n1\tDarian Mensah (PR5493)\tMiami").rows).toEqual([
      { number: "1", players: ["Darian Mensah"], teams: ["Miami"], unnumberedPrintRun: 5493 },
    ]);
    expect(parsePublishedChecklist("No.\tLast Name\tFirst Name\n1\tMensah [PR5493]\tDarian").rows).toEqual([
      { number: "1", players: ["Darian Mensah"], teams: [], unnumberedPrintRun: 5493 },
    ]);
  });

  it("'(Gold PR500)' is a note with a word in it: no run, the note goes as any note does", () => {
    const line = parsePublishedChecklist("1 Darian Mensah (Gold PR500) - Miami");
    expect(line.rows).toEqual([{ number: "1", players: ["Darian Mensah"], teams: ["Miami"] }]);
    const tsv = parsePublishedChecklist("No.\tPlayer\tTeam\n1\tDarian Mensah (Gold PR500)\tMiami");
    expect("unnumberedPrintRun" in tsv.rows[0]).toBe(false);
  });

  it("two different bracketed runs: the last is the run (the brackets of the earlier one go as any note does)", () => {
    const out = parsePublishedChecklist("1 Darian Mensah (PR100) [PR200] - Miami");
    expect(out.rows[0].unnumberedPrintRun).toBe(200);
    expect(out.rows[0].players).toEqual(["Darian Mensah"]);
  });

  it("one cell with a plain and a bracketed token: the plain one is the run, as production ('Smith PR6 (PR5)')", () => {
    const player = parsePublishedChecklist("No.\tPlayer\tTeam\n1\tSmith PR6 (PR5)\tMiami");
    expect(player.rows[0].players).toEqual(["Smith"]);
    expect(player.rows[0].unnumberedPrintRun).toBe(6);
    // The same plain-first read on a team cell (`takeCellPrintRun`).
    const team = parsePublishedChecklist("No.\tPlayer\tTeam\n1\tSmith\tMiami PR6 (PR5)");
    expect(team.rows[0].teams).toEqual(["Miami"]);
    expect(team.rows[0].unnumberedPrintRun).toBe(6);
    // The bracketed token still carries the run when the cell has no plain one.
    const bracketedOnly = parsePublishedChecklist("No.\tPlayer\tTeam\n1\tSmith (PR5)\tMiami");
    expect(bracketedOnly.rows[0].players).toEqual(["Smith"]);
    expect(bracketedOnly.rows[0].unnumberedPrintRun).toBe(5);
  });

  it("bilingual tag column: a bracketed token is the run", () => {
    const line = (n: number, tag: string): ChecklistCellRecord => ({
      line: n,
      page: 1,
      cells: [`${n}`, "稲川 ⻯汰", "福岡ソフトバンクホークス", `${n}`, `Player X${n}`, "Fukuoka Hawks", tag],
      xs: [72, 100, 200, 360, 400, 500, 600],
    });
    const out = parsePublishedChecklistCells(
      { format: "pdf", records: [line(1, "(PR5493)"), line(2, "[PR: 5,493]"), line(3, "")] },
      { setYear: "2026" },
    );
    expect(out.rows.map((r) => r.unnumberedPrintRun)).toEqual([5493, 5493, undefined]);
  });
});
