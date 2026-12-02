/**
 * NEO-714 - a "PR25812" / "PR: 25,812" on the end of a player or card-name cell
 * leaves the name and becomes the row's `unnumberedPrintRun`, in every format.
 * A team cell is left alone.
 */
import { describe, expect, it } from "vitest";
import { parsePublishedChecklist } from "./parse-published-checklist";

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

  it("a team cell is left alone: a PR on the team is part of its text", () => {
    const out = parsePublishedChecklist("5 Mike Trout - Angels PR500");
    expect(out.rows).toEqual([{ number: "5", players: ["Mike Trout"], teams: ["Angels PR500"] }]);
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

  it("header TSV: a team cell's PR stays in the team", () => {
    const out = parsePublishedChecklist("No.\tPlayer\tTeam\n5\tMike Trout\tAngels PR500");
    expect(out.rows).toEqual([{ number: "5", players: ["Mike Trout"], teams: ["Angels PR500"] }]);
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
