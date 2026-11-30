import { describe, expect, test } from "vitest";
import { normalizeEntityName } from "../entities/normalize-name";
import { filterReviewRows, type ReviewFilterRow } from "./review-filter";

const row = (name: string, extra: Partial<ReviewFilterRow> = {}): ReviewFilterRow => ({
  targetName: name,
  targetNameNormalized: normalizeEntityName(name),
  ...extra,
});
const names = (rows: ReviewFilterRow[]) => rows.map((r) => r.targetName);

const BASEBALL = "sport-baseball";
const HOCKEY = "sport-hockey";

describe("filterReviewRows: players", () => {
  const rows = [
    row("José Ramírez", { targetSportIds: [BASEBALL] }),
    row("Ramon Santana", { targetSportIds: [BASEBALL, HOCKEY] }),
    row("Bo Jackson", { targetSportIds: [HOCKEY] }),
  ];
  const players = (text: string, extra: { sportId?: string } = {}) =>
    names(filterReviewRows(rows, { text, screen: "players", ...extra }));

  test("empty and whitespace-only text keeps every row", () => {
    expect(players("")).toEqual(names(rows));
    expect(players("   ")).toEqual(names(rows));
  });

  test("under 2 characters reads as a lower-cased substring of the name, as the normal list does", () => {
    expect(players("j")).toEqual(["José Ramírez", "Bo Jackson"]);
    expect(players("Í")).toEqual(["José Ramírez"]);
    // No accent folding on this leg: the normal list does not fold either.
    expect(players("i")).toEqual([]);
  });

  test("from 2 characters every typed word starts a word of the stored name, accents folded", () => {
    expect(players("jose ram")).toEqual(["José Ramírez"]);
    expect(players("ramirez jose")).toEqual(["José Ramírez"]);
    expect(players("ra")).toEqual(["José Ramírez", "Ramon Santana"]);
  });

  test("from 2 characters a mid-word fragment does not match (words, not substrings)", () => {
    expect(players("amirez")).toEqual([]);
  });

  test("junk characters in the typed text are ignored", () => {
    expect(players("  José   Ramírez!! ")).toEqual(["José Ramírez"]);
  });

  test("a hyphen is read as a space on both sides", () => {
    const hyphen = [row("Smith-Jones")];
    expect(names(filterReviewRows(hyphen, { text: "smith jo", screen: "players" }))).toEqual(["Smith-Jones"]);
  });

  test("the Sport filter keeps a player whose home sport or any additional sport it names", () => {
    expect(players("", { sportId: BASEBALL })).toEqual(["José Ramírez", "Ramon Santana"]);
    expect(players("", { sportId: HOCKEY })).toEqual(["Ramon Santana", "Bo Jackson"]);
  });

  test("the Sport filter and the text both apply", () => {
    expect(players("ra", { sportId: HOCKEY })).toEqual(["Ramon Santana"]);
  });

  test("a row with no sports never matches a chosen Sport, and a missing Sport filter matches all", () => {
    const bare = [row("No Sports")];
    expect(filterReviewRows(bare, { text: "", screen: "players", sportId: BASEBALL })).toEqual([]);
    expect(filterReviewRows(bare, { text: "", screen: "players" })).toHaveLength(1);
  });

  test("an alias is not searched on players", () => {
    // Aliases are not even on a player row's fields: the name alone decides.
    expect(players("rafael")).toEqual([]);
  });

  test("does not mutate or reorder the input", () => {
    const copy = [...rows];
    filterReviewRows(rows, { text: "ra", screen: "players" });
    expect(rows).toEqual(copy);
  });
});

describe("filterReviewRows: teams", () => {
  const LEAGUE_A = "league-a";
  const LEAGUE_B = "league-b";
  const rows = [
    row("San Diego Padres", { targetLeagueId: LEAGUE_A, targetAliases: ["Friars"] }),
    row("Toledo Mud Hens", { targetLeagueId: LEAGUE_B }),
    row("Nowhere Nine"),
  ];
  const teams = (text: string, leagueFilter?: string) =>
    names(filterReviewRows(rows, { text, screen: "teams", leagueFilter }));

  test("empty text keeps every team", () => {
    expect(teams("")).toEqual(names(rows));
  });

  test("every typed word starts a word of the team's full name", () => {
    expect(teams("san diego")).toEqual(["San Diego Padres"]);
    expect(teams("padres")).toEqual(["San Diego Padres"]);
    expect(teams("diego mud")).toEqual([]);
  });

  test("a team's aliases are searched", () => {
    expect(teams("friars")).toEqual(["San Diego Padres"]);
  });

  test("a league id keeps only that league's teams", () => {
    expect(teams("", LEAGUE_B)).toEqual(["Toledo Mud Hens"]);
  });

  test('league "none" keeps only teams with no league', () => {
    expect(teams("", "none")).toEqual(["Nowhere Nine"]);
  });

  test('league "all" and an absent league keep every team', () => {
    expect(teams("", "all")).toEqual(names(rows));
    expect(teams("")).toEqual(names(rows));
  });

  test("an id that matches no team gives nothing", () => {
    expect(teams("", "league-zzz")).toEqual([]);
  });

  test("the league and the text both apply", () => {
    expect(teams("friars", LEAGUE_B)).toEqual([]);
    expect(teams("friars", LEAGUE_A)).toEqual(["San Diego Padres"]);
  });

  test("the Sport filter is ignored on the teams screen", () => {
    const withSport = [row("San Diego Padres", { targetSportIds: [BASEBALL] })];
    expect(filterReviewRows(withSport, { text: "", screen: "teams", sportId: HOCKEY })).toHaveLength(1);
  });
});
