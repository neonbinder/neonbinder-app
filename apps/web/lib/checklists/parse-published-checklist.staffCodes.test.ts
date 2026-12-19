/**
 * NEO-871 - a minor-league staff card prints a role code after the name ("Brett
 * Kennedy PC", "Jacoby Dale HC / TA", "Caitlin Haworth MP / N"). The trailing
 * run comes off the name before it is split into people, in every place the
 * parser reads a player: a free-text line, a delimited Player cell, the Last /
 * First Name columns and a bare name under a section heading. A code is dropped,
 * never stored; team cells are never touched.
 */
import { describe, expect, it } from "vitest";
import { STARTING_STAFF_CODES } from "@/lib/cards/staff-code-tokens";
import { parsePublishedChecklist, parsePublishedChecklistCells } from "@/lib/testing/checklist-parse-starting-codes";

const players = (text: string) => parsePublishedChecklist(text).rows.map((r) => r.players);

describe("a staff card's trailing role codes in a free-text line", () => {
  it.each([
    ["1 Brett Kennedy PC - Dodgers", ["Brett Kennedy"]],
    ["2 Jacoby Dale HC / TA - Dodgers", ["Jacoby Dale"]],
    ["3 Caitlin Haworth MP / N", ["Caitlin Haworth"]],
    ["4 Brian Pozos CO", ["Brian Pozos"]],
    ["5 Mar-Kun / Rine-Chan / Zu-Chan MAS", ["Mar-Kun", "Rine-Chan", "Zu-Chan"]],
    ["6 Jose Caceres / Brett Kennedy PC", ["Jose Caceres", "Brett Kennedy"]],
  ])("%j reads %j", (line, names) => {
    expect(players(line)).toEqual([names]);
  });

  it("keeps the CO chip claim off the raw text", () => {
    expect(parsePublishedChecklist("4 Brian Pozos CO").rows[0].chips).toEqual(["CO"]);
    expect(parsePublishedChecklist("4 Brian Pozos HC / CO").rows[0].chips).toEqual(["CO"]);
    expect(parsePublishedChecklist("1 Brett Kennedy PC").rows[0].chips).toBeUndefined();
  });
});

describe("a staff card's trailing role codes in a delimited Player cell", () => {
  const csv = (cell: string, team = "Dodgers") =>
    parsePublishedChecklist(`Number,Player,Team\n1,${cell},${team}`).rows[0];

  it.each([
    ["Brett Kennedy PC", ["Brett Kennedy"]],
    ["Jacoby Dale HC / TA", ["Jacoby Dale"]],
    ["Caitlin Haworth MP / N", ["Caitlin Haworth"]],
    ["Mar-Kun / Rine-Chan / Zu-Chan MAS", ["Mar-Kun", "Rine-Chan", "Zu-Chan"]],
    ["Jose Caceres / Brett Kennedy PC", ["Jose Caceres", "Brett Kennedy"]],
    // NEO-915: MGR is on the starting list.
    ["Lena Valenzuela MGR / SAGM", ["Lena Valenzuela"]],
  ])("%j reads %j", (cell, names) => {
    expect(csv(cell).players).toEqual(names);
  });

  it("keeps a lone trailing N, a code in the middle and lower or title case", () => {
    for (const cell of ["Pat Smith N", "Pat HC Smith", "HC Smith", "Pat Smith Mas", "Pat Smith Ga"]) {
      expect(csv(cell).players).toEqual([cell]);
    }
  });

  it("keeps a team card's row when a code follows its name and no team is given", () => {
    expect(csv("Kansas City Royals Team CO", "")).toMatchObject({
      players: [],
      cardName: "Kansas City Royals Team",
      chips: ["CO"],
    });
    expect(csv("Kansas City Royals Team HC", "")).toMatchObject({ cardName: "Kansas City Royals Team" });
    expect(csv("Mets TC CO", "")).toMatchObject({ players: [], cardName: "Mets" });
  });

  it("leaves a value that is only codes as it was", () => {
    expect(csv("HC / TA").players).toEqual(["HC", "TA"]);
    expect(csv("MP / N").players).toEqual(["MP", "N"]);
  });

  it("claims CO off the raw cell and never touches the team cell", () => {
    expect(csv("Brian Pozos CO")).toMatchObject({ players: ["Brian Pozos"], chips: ["CO"] });
    expect(csv("Brett Kennedy PC", "Dallas Stars").teams).toEqual(["Dallas Stars"]);
    expect(csv("Brett Kennedy PC", "Sacramento Kings").teams).toEqual(["Sacramento Kings"]);
  });

  it("stays fast on a huge cell", () => {
    const start = Date.now();
    csv(`Smith${" HC /".repeat(50_000)}`);
    expect(Date.now() - start).toBeLessThan(3000);
  });
});

describe("a staff card's trailing role codes in Last Name / First Name columns", () => {
  it("takes the run off the joined name", () => {
    const out = parsePublishedChecklist(
      "No.\tLast Name\tFirst Name\n1\tKennedy PC\tBrett\n2\tDale HC / TA\tJacoby\n3\tHaworth MP / N\tCaitlin",
    );
    expect(out.rows.map((r) => r.players)).toEqual([["Brett Kennedy"], ["Jacoby Dale"], ["Caitlin Haworth"]]);
  });
});

describe("a staff card's trailing role codes in a bare name under a heading", () => {
  const run = (text: string, x: number, size = 9.1) => ({ text, x, end: x + text.length * 4.5, size });
  const record = (line: number, items: ReturnType<typeof run>[]) => ({
    line,
    page: 1,
    cells: items.map((i) => i.text),
    xs: items.map((i) => i.x),
    items,
  });

  it("takes the run off each name", () => {
    const out = parsePublishedChecklistCells(
      {
        format: "pdf",
        records: [
          record(1, [run("Last Name", 52.5), run("First Name", 110.7), run("Team", 165.6)]),
          record(2, [run("Trout", 52.5), run("Mike", 110.7), run("Angels", 165.6)]),
          record(3, [run("COACHES", 52.5, 12)]),
          record(4, [run("Brett Kennedy PC", 52.5)]),
          record(5, [run("Jacoby Dale HC / TA", 52.5)]),
          record(6, [run("Brian Pozos CO", 52.5)]),
          record(7, [run("Mets TC CO", 52.5)]),
        ],
      },
      {},
    );
    expect(out.rows.map((r) => r.players)).toEqual([
      ["Mike Trout"],
      ["Brett Kennedy"],
      ["Jacoby Dale"],
      ["Brian Pozos"],
      // A team card with a code keeps its row, as before the run came off.
      ["Mets"],
    ]);
    expect(out.rows[3].chips).toEqual(["CO"]);
  });
});

describe("NEO-915: the codes come from the list passed in, in every place a player is read", () => {
  const added = new Set([...STARTING_STAFF_CODES, "TRAINR"]);
  const without = (code: string) => new Set([...STARTING_STAFF_CODES].filter((c) => c !== code));
  const line = (text: string, staffCodes: ReadonlySet<string>) =>
    parsePublishedChecklist(text, { staffCodes }).rows.map((r) => r.players);
  const run = (text: string, x: number, size = 9.1) => ({ text, x, end: x + text.length * 4.5, size });
  const record = (n: number, items: ReturnType<typeof run>[]) => ({
    line: n,
    page: 1,
    cells: items.map((i) => i.text),
    xs: items.map((i) => i.x),
    items,
  });

  it("a free-text line", () => {
    expect(line("1 Pat Smith TRAINR - Dodgers", added)).toEqual([["Pat Smith"]]);
    expect(line("1 Pat Smith TRAINR - Dodgers", new Set(STARTING_STAFF_CODES))).toEqual([["Pat Smith TRAINR"]]);
    expect(line("1 Pat Smith HC - Dodgers", without("HC"))).toEqual([["Pat Smith HC"]]);
  });

  it("a delimited Player cell", () => {
    const csv = (cell: string, staffCodes: ReadonlySet<string>) =>
      parsePublishedChecklist(`Number,Player,Team\n1,${cell},Dodgers`, { staffCodes }).rows[0].players;
    expect(csv("Pat Smith HC / TRAINR", added)).toEqual(["Pat Smith"]);
    expect(csv("Pat Smith TRAINR", new Set(STARTING_STAFF_CODES))).toEqual(["Pat Smith TRAINR"]);
    expect(csv("Pat Smith MGR", new Set(STARTING_STAFF_CODES))).toEqual(["Pat Smith"]);
    expect(csv("Pat Smith MGR", without("MGR"))).toEqual(["Pat Smith MGR"]);
  });

  it("Last Name / First Name columns", () => {
    const text = "No.\tLast Name\tFirst Name\n1\tSmith TRAINR\tPat";
    expect(line(text, added)).toEqual([["Pat Smith"]]);
    expect(line(text, new Set(STARTING_STAFF_CODES))).toEqual([["Pat Smith TRAINR"]]);
  });

  it("a bare name under a heading, and a PDF's cells", () => {
    const records = [
      record(1, [run("Last Name", 52.5), run("First Name", 110.7), run("Team", 165.6)]),
      record(2, [run("Trout", 52.5), run("Mike", 110.7), run("Angels", 165.6)]),
      record(3, [run("COACHES", 52.5, 12)]),
      record(4, [run("Pat Smith TRAINR", 52.5)]),
      record(5, [run("Lena Valenzuela MGR", 52.5)]),
    ];
    const names = (staffCodes: ReadonlySet<string>) =>
      parsePublishedChecklistCells({ format: "pdf", records }, { staffCodes }).rows.map((r) => r.players);
    expect(names(added)).toEqual([["Mike Trout"], ["Pat Smith"], ["Lena Valenzuela"]]);
    expect(names(without("MGR"))).toEqual([["Mike Trout"], ["Pat Smith TRAINR"], ["Lena Valenzuela MGR"]]);
  });

  it("MGR coming off a name adds no chip and drops none", () => {
    const row = (staffCodes: ReadonlySet<string>) =>
      parsePublishedChecklist("Number,Player,Team\n1,Lena Valenzuela MGR,Dodgers", { staffCodes }).rows[0];
    expect(row(new Set(STARTING_STAFF_CODES)).chips).toBeUndefined();
    expect(row(without("MGR")).chips).toBeUndefined();
    const withChip = (staffCodes: ReadonlySet<string>) =>
      parsePublishedChecklist("Number,Player,Team\n1,Lena Valenzuela MGR CO,Dodgers", { staffCodes }).rows[0].chips;
    expect(withChip(new Set(STARTING_STAFF_CODES))).toEqual(withChip(without("MGR")));
  });
});
