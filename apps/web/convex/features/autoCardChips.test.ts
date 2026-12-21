/**
 * NEO-923 — the rule that puts TC and STAD on a card by itself. The fixture is
 * the distinct name / team shapes of the saved cards the rule was checked
 * against (no ids, no titles): every row's expected chips were decided before
 * the rule was written.
 */
import { describe, expect, test } from "vitest";
import fixture from "./__fixtures__/auto-card-chips-names.json";
import { autoCardChips, ruleNameOf, type AutoChip } from "./autoCardChips";
import { STARTING_NAME_TAGS } from "../../lib/cards/staff-code-tokens";

type Row = {
  name: string;
  linkedPlayers: number;
  pending?: string[];
  teams?: Array<{ location: string; name: string; aliases?: string[] }>;
  expect: AutoChip[];
};
const rows = fixture as Row[];
const TAGS = new Set([...STARTING_NAME_TAGS, "STAD"]);

const run = (name: string, over: Partial<Parameters<typeof autoCardChips>[0]> = {}) =>
  autoCardChips({
    cardName: name,
    linkedPlayerCount: 0,
    teams: [{ name: "Royals", location: "Kansas City" }],
    ...over,
  });

describe("autoCardChips: every saved shape in the fixture", () => {
  test("each row gets exactly the chips it was decided to get", () => {
    const wrong: string[] = [];
    for (const row of rows) {
      const got = autoCardChips({
        cardName: row.name,
        nameTags: TAGS,
        linkedPlayerCount: row.linkedPlayers,
        pendingPlayerNames: row.pending,
        teams: row.teams ?? [],
      });
      if (JSON.stringify(got) !== JSON.stringify(row.expect)) {
        wrong.push(`${row.name}: ${got.join(",")} != ${row.expect.join(",")}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  test("the fixture covers every agreed category", () => {
    const withTc = rows.filter((r) => r.expect.includes("TC"));
    expect(withTc.some((r) => r.name.startsWith("Team ") && !/photo/i.test(r.name))).toBe(true);
    expect(withTc.some((r) => /^(Team|Staff) Photo$/.test(r.name))).toBe(true);
    expect(withTc.some((r) => (r.pending ?? []).length > 0)).toBe(true);
    expect(rows.some((r) => r.expect.includes("STAD"))).toBe(true);
    expect(rows.some((r) => r.expect.length === 0 && r.linkedPlayers === 0)).toBe(true);
    expect(rows.some((r) => r.expect.length === 0 && r.linkedPlayers > 0)).toBe(true);
  });
});

describe("autoCardChips: TC", () => {
  test("the team's name, with or without its place", () => {
    expect(run("Royals")).toEqual(["TC"]);
    expect(run("Kansas City Royals")).toEqual(["TC"]);
    expect(run("kansas  city royals")).toEqual(["TC"]);
  });

  test("an alias, in the order the alias is written", () => {
    expect(run("Reales de Kansas City", { teams: [{ name: "Royals", location: "Kansas City", aliases: ["Reales de Kansas City"] }] })).toEqual(["TC"]);
  });

  test("accents fold", () => {
    expect(run("Águilas", { teams: [{ name: "Aguilas" }] })).toEqual(["TC"]);
  });

  test("Team <place> and a short form of the name", () => {
    const italy = [{ name: "Italy", location: "" }];
    expect(run("Team Italy", { teams: italy })).toEqual(["TC"]);
    expect(run("Team Kansas City")).toEqual(["TC"]);
    const hawks = [{ name: "SoftBank Hawks", location: "Fukuoka" }];
    expect(run("Hawks", { teams: hawks })).toEqual(["TC"]);
  });

  test("Team Photo and Staff Photo, but only on a card with a team", () => {
    expect(run("Team Photo")).toEqual(["TC"]);
    expect(run("Staff Photo")).toEqual(["TC"]);
    expect(run("Team Photo", { teams: [] })).toEqual([]);
  });

  test("a name that merely contains the team is not a team card", () => {
    expect(run("Kansas City Royals Logo")).toEqual([]);
    expect(run("Kansas City Royals WS")).toEqual([]);
    expect(run("Royals / Cubs")).toEqual([]);
    expect(run("Team Checklist Kansas City")).toEqual([]);
    expect(run("Team Rawhide")).toEqual([]);
  });

  test("no team on the card, no TC", () => {
    expect(run("Kansas City Royals", { teams: [] })).toEqual([]);
  });

  test("a linked player rules it out", () => {
    expect(run("Kansas City Royals", { linkedPlayerCount: 1 })).toEqual([]);
  });

  test("a pending player name is allowed only when it is itself a team's name", () => {
    expect(run("Kansas City Royals", { pendingPlayerNames: ["Kansas City Royals"] })).toEqual(["TC"]);
    expect(run("Kansas City Royals", { pendingPlayerNames: ["Salvador Perez"] })).toEqual([]);
    expect(run("Kansas City Royals", { pendingPlayerNames: ["Kansas City Royals", "Salvador Perez"] })).toEqual([]);
  });

  test("players in dispute: neither chip (NEO-915)", () => {
    expect(run("Kansas City Royals", { playersInDispute: true })).toEqual([]);
    expect(run("Haymarket Park", { playersInDispute: true, teams: [] })).toEqual([]);
  });

  test("an empty or punctuation-only name gets nothing", () => {
    expect(run("")).toEqual([]);
    expect(run(" - ")).toEqual([]);
  });
});

describe("autoCardChips: STAD", () => {
  const stad = (name: string, over: Partial<Parameters<typeof autoCardChips>[0]> = {}) =>
    run(name, { teams: [], ...over });

  test("a stadium word anywhere, or Park / Field at the end", () => {
    for (const name of [
      "Kauffman Stadium",
      "Stadium Club",
      "Dr Pepper Ballpark",
      "Estadio Francisco Villa",
      "Estadio Alfredo Harp Helú",
      "Oakland Coliseum",
      "Rogers Arena",
      "Haymarket Park",
      "Rickwood Field",
    ]) {
      expect(stad(name), name).toEqual(["STAD"]);
    }
  });

  test("Park or Field in the middle of a name is not a stadium", () => {
    expect(stad("Parker")).toEqual([]);
    expect(stad("Field of Dreams")).toEqual([]);
    expect(stad("Park Avenue Kid")).toEqual([]);
  });

  test("never with a linked or pending player", () => {
    expect(stad("Haymarket Park", { linkedPlayerCount: 1 })).toEqual([]);
    expect(stad("Haymarket Park", { pendingPlayerNames: ["Haymarket Park"] })).toEqual([]);
  });

  test("a stadium that is also the team's name gets both", () => {
    expect(run("Royals Stadium", { teams: [{ name: "Royals Stadium" }] })).toEqual(["TC", "STAD"]);
  });
});

describe("ruleNameOf", () => {
  test("takes the trailing tag run off, so the name ends in its last word", () => {
    const taken = ruleNameOf("Hawks Field STAD", TAGS);
    expect(taken).toEqual({ name: "Hawks Field", codes: ["STAD"] });
    expect(run(taken.name, { teams: [] })).toEqual(["STAD"]);
    expect(run("Hawks Field STAD", { teams: [] })).toEqual([]);
    expect(run("Hawks Field STAD", { teams: [], nameTags: TAGS })).toEqual(["STAD"]);
  });

  test("reads the codes of a multi-name card", () => {
    expect(ruleNameOf("Leo / Lina MAS", TAGS)).toEqual({ name: "Leo / Lina", codes: ["MAS"] });
    // OFH is a code only while the Tags list holds it: otherwise the run stops
    // at it and the name keeps its MAS (no chip), exactly as the parsers read it.
    const run3 = "Tremor / Aftershock / Crazy J MAS / OFH";
    expect(ruleNameOf(run3, TAGS)).toEqual({ name: run3, codes: [] });
    expect(ruleNameOf(run3, new Set([...TAGS, "OFH"]))).toEqual({
      name: "Tremor / Aftershock / Crazy J",
      codes: ["MAS", "OFH"],
    });
  });
});
