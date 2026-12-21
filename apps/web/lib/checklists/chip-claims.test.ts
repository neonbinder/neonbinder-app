/**
 * NEO-743 — a checklist's card-type tokens (TC, CL, LL, AS, HL, RB, PS, AW, CO,
 * DP, 1st) are claims about the card, never text. Jason: a card gets a chip
 * "when the checklist or marketplace data says so (the same way MGR and
 * Prospect are set today)"; "Nothing is guessed from the card's name."
 *
 * `chipClaimsOf` reads the text the cleaners already drop and removes nothing,
 * so every name, team, number and skip reads as it did; the only new thing on
 * a row is `chips`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyChecklistRow } from "./apply-published-row";
import { checklistSections } from "./checklist-sections";
import { 
  chipClaimsOf,
  type ChecklistCellRecord,
 } from "./parse-published-checklist";
import { readChecklistFile } from "./read-checklist-file";
import { STARTING_NAME_TAGS, nameTagSetOf } from "../cards/staff-code-tokens";
import {
  buildChecklistPairRequests,
  pairedRowOf,
  type ChecklistLinkRow,
} from "@/components/SetSelector/checklist-match-apply";
import { parseChecklistInput, parsePublishedChecklist, parsePublishedChecklistCells } from "@/lib/testing/checklist-parse-starting-tags";

describe("chipClaimsOf", () => {
  it.each([
    ["LL", ["LL"]],
    ["Steve Bartkowski LL", ["LL"]],
    ["Checklist 1-132 CL", ["CL"]],
    ["Mets TC", ["TC"]],
    ["(AS)", ["AS"]],
    ["[RC, HL]", ["HL"]],
    ["Mike Trout - RB", ["RB"]],
    ["Mike Trout, PS", ["PS"]],
    ["Mets/AW", ["AW"]],
    ["Mets;CO", ["CO"]],
    ["{DP}", ["DP"]],
    ["Joe Montana IR", ["IR"]],
    ["(PB)", ["PB"]],
    ["Dan Marino IR, PB", ["IR", "PB"]],
    ["Mike Trout ASR", ["AS"]],
    ["Mike Trout FBC", ["1ST"]],
    ["1st", ["1ST"]],
    ["1ST", ["1ST"]],
    ["Jackson Holliday 1st Bowman", ["1ST"]],
    ["(1st)", ["1ST"]],
  ])("%j reads %j", (text, chips) => {
    expect(chipClaimsOf(text, STARTING_NAME_TAGS)).toEqual(chips);
  });

  it("reads each token once, in the catalogue's order, whatever order it is printed in", () => {
    expect(chipClaimsOf("1st DP LL AS TC LL ASR", STARTING_NAME_TAGS)).toEqual(["TC", "LL", "AS", "DP", "1ST"]);
    expect(chipClaimsOf("CL,LL", STARTING_NAME_TAGS)).toEqual(["CL", "LL"]);
    expect(chipClaimsOf("FBC 1st", STARTING_NAME_TAGS)).toEqual(["1ST"]);
  });

  it("reads only the chips on the list (NEO-915): ASR follows AS, FBC and 1st follow 1ST", () => {
    const without = (...gone: string[]) =>
      nameTagSetOf([...STARTING_NAME_TAGS].filter((token) => !gone.includes(token)));
    expect(chipClaimsOf("Smith LL AS", without("LL"))).toEqual(["AS"]);
    expect(chipClaimsOf("Smith ASR", without("AS"))).toEqual([]);
    expect(chipClaimsOf("Smith ASR", STARTING_NAME_TAGS)).toEqual(["AS"]);
    expect(chipClaimsOf("Smith FBC 1st", without("1ST"))).toEqual([]);
    expect(chipClaimsOf("Smith LL", nameTagSetOf([]))).toEqual([]);
  });

  it.each([
    "",
    "Mike Trout",
    "PPR-LL",
    "LL-1",
    "Alassan",
    "Costa Rica",
    "Hall of Fame",
    "Cl",
    "ll",
    "as",
    "Tc",
    "CLASS",
    "TCU",
    "ASRS",
    "FBCS",
    "AS1",
    "11st",
    "1stly",
    "RC",
    "ROOKIE",
    "MGR",
  ])("%j is no claim", (text) => {
    expect(chipClaimsOf(text, STARTING_NAME_TAGS)).toEqual([]);
  });
});

describe("a row's chip claim, with nothing else moved", () => {
  const rows = (text: string) => parsePublishedChecklist(text).rows;

  it("reads a line's token and leaves the name and team as before", () => {
    const plain = rows("2 Steve Bartkowski - Falcons")[0];
    const [row] = rows("2 Steve Bartkowski LL - Falcons");
    expect(row.chips).toEqual(["LL"]);
    const { chips: _chips, ...rest } = row;
    // The printed token is read, then comes out of the name, as RC does (Jason, 2026-12-06).
    expect(rest).toEqual(plain);
    expect(plain.chips).toBeUndefined();
  });

  it("takes every claimed chip token out of a name, like RC, and never a team's letters", () => {
    expect(rows("5 Mike Trout LL AS ASR - Angels")[0]).toMatchObject({
      players: ["Mike Trout"],
      teams: ["Angels"],
      chips: ["LL", "AS"],
    });
    expect(rows("6 Mike Trout RC LL - Angels")[0]).toMatchObject({ players: ["Mike Trout"], chips: ["LL"] });
    // A team cell's LEADING letters are never stripped or claimed (a delimited file's team column reads only trailing chips, NEO-790).
    expect(
      parsePublishedChecklist("Number,Player,Team\n7,Ciro Immobile LL,AS Roma").rows[0],
    ).toMatchObject({ players: ["Ciro Immobile"], teams: ["AS Roma"], chips: ["LL"] });
    expect(rows("8 Team Leaders LL")[0]).toMatchObject({ players: [], cardName: "Team Leaders", chips: ["LL"] });
    expect(rows("9 Mets TC")[0]).toMatchObject({ players: [], cardName: "Mets", chips: ["TC"] });
  });

  it("reads a line's chips from the name part, and from the team part only when it ENDS in them (NEO-790)", () => {
    // "AS Roma" and "AS Monaco" are clubs, not All-Stars (a LEADING token is part of the team).
    expect(rows("7 Ciro Immobile LL - AS Roma")[0]).toMatchObject({
      players: ["Ciro Immobile"],
      teams: ["AS Roma"],
      chips: ["LL"],
    });
    expect(rows("7 Ciro Immobile - AS Roma")[0].chips).toBeUndefined();
    expect(rows("7 Ciro Immobile, AS Monaco")[0].chips).toBeUndefined();
    // No team part: the name still claims.
    expect(rows("7 Ciro Immobile LL")[0]).toMatchObject({ players: ["Ciro Immobile"], chips: ["LL"] });
    // A bracketed note and a note piece the split sets aside still carry their tags.
    expect(rows("7 Ciro Immobile [AS] - AS Roma")[0]).toMatchObject({ teams: ["AS Roma"], chips: ["AS"] });
    expect(rows("7 Ciro Immobile - FBC")[0].chips).toEqual(["1ST"]);
  });

  it("sets a chip-only line piece aside as a marker, like RC, never the team", () => {
    const [only] = rows("7 Name - LL");
    expect(only).toMatchObject({ players: ["Name"], chips: ["LL"] });
    expect(only.teams).toEqual([]);
    expect(rows("7 Name - LL - Mets")[0]).toMatchObject({ players: ["Name"], teams: ["Mets"], chips: ["LL"] });
    expect(rows("7 Name - TC CL")[0]).toMatchObject({ players: ["Name"], chips: ["TC", "CL"] });
    expect(rows("7 Name - TC CL")[0].teams).toEqual([]);
    // A club that starts with the letters is still a team, and claims nothing.
    const [roma] = rows("7 Name - AS Roma");
    expect(roma).toMatchObject({ players: ["Name"], teams: ["AS Roma"] });
    expect(roma.chips).toBeUndefined();
  });

  it("keeps a name that holds the letters, and empties a name that is only a chip, like RC", () => {
    expect(rows("10 Alassan Costa - Angels")[0]).toMatchObject({ players: ["Alassan Costa"] });
    expect(rows("11 Lloyd Cole - Angels")[0].chips).toBeUndefined();
    expect(rows("12 LL - Angels")[0]).toMatchObject({ players: [], teams: ["Angels"], chips: ["LL"] });
    // No "" name beside a real one.
    expect(rows("13 Smith / LL - Angels")[0].players).toEqual(["Smith"]);
    // With no team either, it is skipped the way "5 RC" is.
    const rc = parsePublishedChecklist("5 RC");
    const cl = parsePublishedChecklist("394 CL");
    expect(rc.rows).toEqual([]);
    expect(cl.rows).toEqual(rc.rows);
    expect(cl.skipped.map((s) => s.reason)).toEqual(rc.skipped.map((s) => s.reason));
  });

  it("skips a bare TC subject like a bare RC, and keeps the team of a TC subject with one", () => {
    const rc = parsePublishedChecklist("5 RC");
    const tc = parsePublishedChecklist("394 TC");
    expect(tc.rows).toEqual(rc.rows);
    expect(tc.skipped.map((s) => s.reason)).toEqual(rc.skipped.map((s) => s.reason));
    const [withTeam] = rows("394 TC - Mets");
    expect(withTeam).toMatchObject({ teams: ["Mets"], chips: ["TC"] });
    expect(withTeam.cardName).toBeUndefined();
  });

  it("sets aside a line piece that mixes chips and markers, like RC", () => {
    const [mixed] = rows("7 Name - LL RC");
    expect(mixed).toMatchObject({ players: ["Name"], chips: ["LL"] });
    expect(mixed.teams).toEqual([]);
    expect(mixed.rookie).toBe(rows("7 Name - RC")[0].rookie);
    const [slash] = rows("7 Name - TC/CL");
    expect(slash).toMatchObject({ players: ["Name"], chips: ["TC", "CL"] });
    expect(slash.teams).toEqual([]);
  });

  it("sets no chips key on a row that prints none", () => {
    expect("chips" in rows("2 Steve Bartkowski - Falcons")[0]).toBe(false);
  });

  it("leaves a card number alone", () => {
    expect(rows("PPR-LL Mike Trout - Angels")[0].chips).toBeUndefined();
  });

  it("reads a delimited file's player and unmapped column cells, never the number or team cell", () => {
    const out = parsePublishedChecklist(
      [
        "Number,Player,Team,Note",
        "1,Mike Trout LL,Angels,",
        "2,Aaron Judge,Yankees,CL",
        "3,Juan Soto,Mets,AS ASR",
        "LL4,Pete Alonso,Mets,",
      ].join("\n"),
    );
    expect(out.rows.map((r) => [r.number, r.chips])).toEqual([
      ["1", ["LL"]],
      ["2", ["CL"]],
      ["3", ["AS"]],
      ["LL4", undefined],
    ]);
    expect(out.rows[0]).toMatchObject({ players: ["Mike Trout"], teams: ["Angels"] });
  });

  it("a team cell's leading letters claim nothing: AS Roma and AS Monaco are clubs, not All-Stars", () => {
    const out = parsePublishedChecklist(
      [
        "Number,Player,Team,Note",
        "1,Paulo Dybala,AS Roma,",
        "2,Wissam Ben Yedder,AS Monaco,",
        "3,Ciro Immobile LL,AS Roma,",
        "4,Mike Trout,Angels,AS",
      ].join("\n"),
    );
    expect(out.rows.map((r) => [r.number, r.teams, r.chips])).toEqual([
      ["1", ["AS Roma"], undefined],
      ["2", ["AS Monaco"], undefined],
      ["3", ["AS Roma"], ["LL"]],
      ["4", ["Angels"], ["AS"]],
    ]);
  });

  it("a team cell's leading letters claim nothing in a Last Name / First Name sheet either", () => {
    const records: ChecklistCellRecord[] = [
      { line: 1, cells: ["Last Name", "First Name", "Team"] },
      { line: 2, cells: ["Dybala", "Paulo", "AS Roma"] },
    ];
    const out = parsePublishedChecklistCells({ format: "xlsx", records });
    expect(out.rows[0].teams).toEqual(["AS Roma"]);
    expect(out.rows[0].chips).toBeUndefined();
  });

  // NEO-790, Jason: "this is true of all attributes not just Print Run". A team cell or
  // line team part that ENDS in chip letters gives the chips, read with the same
  // `takeTrailingChipTokens` BSC's team path uses; this reverses the NEO-743 "a team
  // cell claims nothing" for TRAILING chips only.
  it("a team cell that ENDS in chip letters gives the team and the chip, as BSC's team does (NEO-790)", () => {
    const out = parsePublishedChecklist(
      [
        "Number,Player,Team,Note",
        "1,Julio Rodriguez,Mariners LL,",
        "2,Cal Raleigh,Mariners AS TC,",
        "3,Paulo Dybala,AS Roma,",
        "4,Ciro Immobile LL,AS Roma LL,",
        "5,Mike Trout,Angels,AS",
        "6,Mike Trout,LL,",
      ].join("\n"),
    );
    expect(out.rows.map((r) => [r.number, r.teams, r.chips])).toEqual([
      ["1", ["Mariners"], ["LL"]],
      ["2", ["Mariners"], ["TC", "AS"]],
      ["3", ["AS Roma"], undefined],
      ["4", ["AS Roma"], ["LL"]],
      ["5", ["Angels"], ["AS"]],
      ["6", [], ["LL"]],
    ]);
  });

  it("a line's team part that ENDS in chip letters gives the team and the chip (NEO-790)", () => {
    expect(rows("1 Julio Rodriguez - Mariners LL")[0]).toMatchObject({
      players: ["Julio Rodriguez"],
      teams: ["Mariners"],
      chips: ["LL"],
    });
    expect(rows("1 Julio Rodriguez LL - Mariners CL")[0]).toMatchObject({ teams: ["Mariners"], chips: ["CL", "LL"] });
    expect(rows("1 Ciro Immobile - AS Roma")[0]).toMatchObject({ teams: ["AS Roma"] });
    expect(rows("1 Ciro Immobile - AS Roma")[0].chips).toBeUndefined();
  });

  it("a Last Name / First Name sheet's team cell that ENDS in chip letters gives the chip (NEO-790)", () => {
    const records: ChecklistCellRecord[] = [
      { line: 1, cells: ["Last Name", "First Name", "Team"] },
      { line: 2, cells: ["Rodriguez", "Julio", "Mariners LL"] },
    ];
    const out = parsePublishedChecklistCells({ format: "xlsx", records });
    expect(out.rows[0]).toMatchObject({ teams: ["Mariners"], chips: ["LL"] });
  });

  it("reads a Last Name / First Name sheet", () => {
    const records: ChecklistCellRecord[] = [
      { line: 1, cells: ["Last Name", "First Name", "Team"] },
      { line: 2, cells: ["Trout LL", "Mike", "Angels"] },
      { line: 3, cells: ["Judge", "Aaron", "Yankees"] },
    ];
    const out = parsePublishedChecklistCells({ format: "xlsx", records });
    expect(out.rows.map((r) => r.chips)).toEqual([["LL"], undefined]);
  });

  it("carries the claim through set mode's sections", () => {
    const parse = parsePublishedChecklist(
      ["Card Set,Number,Player,Team", "Base,1,Mike Trout LL,Angels", "Base,2,Aaron Judge,Yankees"].join("\n"),
      { mode: "set" },
    );
    expect(checklistSections(parse).sections.flatMap((s) => s.rows).map((r) => r.chips)).toEqual([
      ["LL"],
      undefined,
    ]);
  });
});

describe("the 1984 Topps football checklist", () => {
  const NAME = "1984-football-topps-base.csv";

  async function parse() {
    const bytes = readFileSync(join(__dirname, "../../playwright/fixtures/checklists", NAME));
    const read = await readChecklistFile({
      name: NAME,
      size: bytes.length,
      arrayBuffer: async () =>
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) as ArrayBuffer,
    });
    if (!read.ok) throw new Error("the 1984 Topps football checklist was not read");
    return parseChecklistInput(read.input, { setYear: "1984", mode: "leaf" });
  }

  it("prints League Leaders on 202-207 and Checklist on 394-396, and nothing else", async () => {
    const { rows } = await parse();
    const claimed = rows.filter((r) => r.chips !== undefined);
    expect(claimed.map((r) => [r.number, r.chips])).toEqual([
      ...["202", "203", "204", "205", "206", "207"].map((n) => [n, ["LL"]]),
      ...["394", "395", "396"].map((n) => [n, ["CL"]]),
    ]);
  });

  it("claims the token, then takes it out of the names it was read from", async () => {
    const { rows } = await parse();
    const leaders = rows.find((r) => r.number === "202");
    expect(leaders).toMatchObject({
      players: ["1983 Passing Leaders - Dan Marino", "Steve Bartkowski"],
      teams: [],
      noTeam: true,
      chips: ["LL"],
    });
    expect(rows.find((r) => r.number === "394")).toMatchObject({
      cardName: "Checklist 1-132",
      chips: ["CL"],
    });
  });
});

describe("a chip claim through match and apply", () => {
  it("applyChecklistRow carries the row's chips and changes no team and no player", () => {
    const card = { players: ["Steve Bartkowski"], teams: [] as string[] };
    const withChips = applyChecklistRow(card, { players: ["Steve Bartkowski"], teams: [], chips: ["LL", "CL"] }, () => null);
    const without = applyChecklistRow(card, { players: ["Steve Bartkowski"], teams: [] }, () => null);
    expect(withChips.chips).toEqual(["LL", "CL"]);
    const { chips: _chips, ...rest } = withChips;
    expect(rest).toEqual(without);
    expect("chips" in without).toBe(false);
  });

  it("rides along a team conflict, which still keeps the card's own team", () => {
    const r = applyChecklistRow(
      { players: ["Ryuta Inagawa"], teams: ["Giants"] },
      { players: ["Ryuta Inagawa"], teams: ["Tigers"], chips: ["AS"] },
      () => null,
    );
    expect(r.conflict?.teams).toBeDefined();
    expect(r.chips).toEqual(["AS"]);
  });

  it("a chips row keeps its chips through the client's relink request and the server's paired row", () => {
    const row: ChecklistLinkRow = {
      number: "202",
      players: ["Steve Bartkowski"],
      teams: [],
      noTeam: true,
      chips: ["LL"],
    };
    const card = { cardNumber: "202", players: [], teams: [] };
    const [request] = buildChecklistPairRequests([card], new Map([["a", 0]]), [row], () => "a");
    expect(request.row.chips).toEqual(["LL"]);
    expect(
      pairedRowOf({ ...request.row, players: request.row.players, teams: request.row.teams, cardName: "x" }).chips,
    ).toEqual(["LL"]);
  });

  it("a row with no chips sends and returns no chips key", () => {
    const row: ChecklistLinkRow = { number: "1", players: ["A"], teams: [] };
    const [request] = buildChecklistPairRequests(
      [{ cardNumber: "1", players: [], teams: [] }],
      new Map([["a", 0]]),
      [row],
      () => "a",
    );
    expect("chips" in request.row).toBe(false);
    expect("chips" in pairedRowOf({ ...request.row, cardName: "x" })).toBe(false);
  });
});
