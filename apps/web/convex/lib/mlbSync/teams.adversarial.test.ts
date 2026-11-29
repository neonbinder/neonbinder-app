import { describe, expect, test } from "vitest";
import type { Id } from "../../_generated/dataModel";
import { detectTeam, mapApiTeams, type MlbTeamInput, type NbTeamEra } from "./teams";

const S = 2026;
const mlbClub = { id: 900901, name: "Harbor City Lanterns", teamName: "Lanterns", sportId: 1, leagueId: 103, leagueName: "American League" };

describe("mapApiTeams: parentOrgId", () => {
  test("11 (the Commissioner's office) on winter and independent clubs is no parent and no dropped id", () => {
    const out = mapApiTeams(
      [
        mlbClub,
        { id: 900941, name: "Halcones del Valle", teamName: "Halcones", sportId: 17, leagueId: 900321, leagueName: "Fixture Winter League", parentOrgId: 11 },
        { id: 900951, name: "Quarry Town Haulers", teamName: "Haulers", sportId: 23, leagueId: 900331, leagueName: "Fixture Indy League", parentOrgId: 11 },
      ],
      S,
    );
    for (const id of [900941, 900951]) {
      const t = out.teams.find((x) => x.mlbamId === id);
      expect(t).toBeDefined();
      expect(t).not.toHaveProperty("parentMlbId");
      expect(t).not.toHaveProperty("parentName");
    }
    expect(out.droppedParentIds).toEqual([]);
  });

  test("a parent that is no MLB club of the response (an affiliate, or a Negro League record) is dropped, not linked", () => {
    const out = mapApiTeams(
      [
        mlbClub,
        { id: 900961, name: "Lakeside Sparks", teamName: "Sparks", sportId: 11, leagueId: 900301, leagueName: "Fixture Triple-A League", parentOrgId: 900962 },
        { id: 900962, name: "Fixture Negro League Club", teamName: "Club", sportId: 1, leagueId: 900999, leagueName: "Fixture Negro League" },
        { id: 900963, name: "Millbrook Foxes", teamName: "Foxes", sportId: 12, leagueId: 900302, leagueName: "Fixture Double-A League", parentOrgId: 900961 },
      ],
      S,
    );
    expect(out.excluded).toContain(900962);
    const sparks = out.teams.find((x) => x.mlbamId === 900961);
    const foxes = out.teams.find((x) => x.mlbamId === 900963);
    expect(sparks).not.toHaveProperty("parentMlbId");
    expect(foxes).not.toHaveProperty("parentMlbId");
    expect(out.droppedParentIds.sort()).toEqual([900961, 900962]);
  });

  test("an absent or zero parentOrgId is no parent", () => {
    const out = mapApiTeams(
      [
        mlbClub,
        { id: 900971, name: "Millbrook Foxes", teamName: "Foxes", sportId: 12, leagueId: 900302, leagueName: "Fixture Double-A League", parentOrgId: 0 },
      ],
      S,
    );
    expect(out.teams.find((x) => x.mlbamId === 900971)).not.toHaveProperty("parentMlbId");
    expect(out.droppedParentIds).toEqual([]);
  });
});

describe("detectTeam: the era is routed by the season", () => {
  const era = (id: string, name: string, years: { from: number; to?: number }, aliases?: string[]): NbTeamEra => ({
    id: id as Id<"teams">,
    name,
    location: "Lakeside",
    nameNormalized: `lakeside ${name.toLowerCase()}`,
    ...(aliases ? { aliases } : {}),
    yearsActive: years,
  });
  const input: MlbTeamInput = {
    mlbamId: 900511,
    sportId: 11,
    season: S,
    active: true,
    apiName: "Lakeside Sparks",
    location: "Lakeside",
    name: "Sparks",
    splitHow: "prefix",
    yearsActive: { from: S },
  };

  test("two eras answer to the name: the one covering the season is the present row", () => {
    const det = detectTeam(
      input,
      [
        era("old", "Cinders", { from: 1990, to: 2019 }, ["Lakeside Sparks"]),
        era("new", "Embers", { from: 2020 }, ["Lakeside Sparks"]),
      ],
      new Map(),
    );
    expect(det).toMatchObject({ state: "present", eraId: "new" });
  });

  test("two eras answer and both cover the season: ambiguous, the roster waits", () => {
    const det = detectTeam(
      input,
      [
        era("a", "Cinders", { from: 1990 }, ["Lakeside Sparks"]),
        era("b", "Embers", { from: 2000 }, ["Lakeside Sparks"]),
      ],
      new Map(),
    );
    expect(det.state).toBe("ambiguous");
  });

  // A1: the season is asked of a lone matching era too.
  test("the only era that answers ended before the season: the era that covers it is renamed, the roster waits", () => {
    const det = detectTeam(
      input,
      [era("old", "Cinders", { from: 1990, to: 2019 }, ["Lakeside Sparks"]), era("new", "Embers", { from: 2020 })],
      new Map(),
    );
    expect(det).toMatchObject({ state: "renamed", targetId: "new", rosterWaits: true });
    if (det.state !== "renamed") return;
    expect(det.suggestions).toEqual([
      { kind: "teamName", targetId: "new", season: S, mlbLocation: "Lakeside", mlbName: "Sparks" },
    ]);
  });

  test("a lone matching era that ended, with no era of the id covering the season: nothing is written, the roster waits", () => {
    const det = detectTeam(
      input,
      [era("old", "Cinders", { from: 1990, to: 2019 }, ["Lakeside Sparks"])],
      new Map(),
    );
    expect(det).toEqual({ state: "ambiguous", eraIds: ["old"], rosterWaits: true });
  });

  test("a lone matching era that covers the season is the present row", () => {
    const det = detectTeam(input, [era("only", "Cinders", { from: 1990 }, ["Lakeside Sparks"])], new Map());
    expect(det).toMatchObject({ state: "present", eraId: "only" });
  });

  test("a lone matching era with no recorded years is never excluded", () => {
    const undated: NbTeamEra = {
      id: "undated" as Id<"teams">,
      name: "Cinders",
      location: "Lakeside",
      nameNormalized: "lakeside cinders",
      aliases: ["Lakeside Sparks"],
    };
    expect(detectTeam(input, [undated], new Map())).toMatchObject({ state: "present", eraId: "undated" });
  });
});

describe("mapApiTeams: a parent the response does not carry (P22)", () => {
  test("a parentOrgId that is no sport-1 club of the response is parentUnknown, absent and 11 are not", () => {
    const out = mapApiTeams(
      [
        mlbClub,
        { id: 900961, name: "Lakeside Sparks", teamName: "Sparks", sportId: 11, leagueId: 900301, leagueName: "Fixture Triple-A League", parentOrgId: 900962 },
        { id: 900971, name: "Millbrook Foxes", teamName: "Foxes", sportId: 12, leagueId: 900302, leagueName: "Fixture Double-A League" },
        { id: 900972, name: "Cedar Falls Owls", teamName: "Owls", sportId: 12, leagueId: 900302, leagueName: "Fixture Double-A League", parentOrgId: 11 },
        { id: 900973, name: "Kettle Hill Rams", teamName: "Rams", sportId: 12, leagueId: 900302, leagueName: "Fixture Double-A League", parentOrgId: 900901 },
      ],
      S,
    );
    const by = (id: number) => out.teams.find((t) => t.mlbamId === id);
    expect(by(900961)).toMatchObject({ parentUnknown: true });
    expect(by(900971)).not.toHaveProperty("parentUnknown");
    expect(by(900972)).not.toHaveProperty("parentUnknown");
    expect(by(900973)).toMatchObject({ parentMlbId: 900901 });
    expect(by(900973)).not.toHaveProperty("parentUnknown");
  });

  const era = (parent?: { parentTeamId: Id<"teams">; fromYear: number; toYear?: number }): NbTeamEra => ({
    id: "e" as Id<"teams">,
    name: "Sparks",
    location: "Lakeside",
    nameNormalized: "lakeside sparks",
    yearsActive: { from: 2000 },
    ...(parent ? { parentClubs: [parent] } : {}),
  });
  const input: MlbTeamInput = {
    mlbamId: 900511,
    sportId: 11,
    season: S,
    active: true,
    apiName: "Lakeside Sparks",
    location: "Lakeside",
    name: "Sparks",
    splitHow: "prefix",
    yearsActive: { from: S },
  };
  const held = { parentTeamId: "club" as Id<"teams">, fromYear: 2000 };

  test("MLB names none: a row with a parent covering the season is asked about it", () => {
    const det = detectTeam(input, [era(held)], new Map());
    expect(det).toMatchObject({ state: "present", suggestions: [{ kind: "teamParentClub", targetId: "e" }] });
  });

  test("MLB names a parent the response does not carry: no opinion, no suggestion, no fill", () => {
    const det = detectTeam({ ...input, parentUnknown: true }, [era(held)], new Map());
    expect(det).toMatchObject({ state: "present", suggestions: [] });
    expect(det).not.toHaveProperty("parentFill");
  });
});

describe("mapApiTeams: a new league's classes (P25)", () => {
  test("a league seen under two minor sports in the season gets a range per class", () => {
    const out = mapApiTeams(
      [
        mlbClub,
        { id: 900981, name: "Pine Ridge Cubs", teamName: "Cubs", sportId: 12, leagueId: 900311, leagueName: "Fixture Crossover League" },
        { id: 900982, name: "Dune Harbor Gulls", teamName: "Gulls", sportId: 11, leagueId: 900311, leagueName: "Fixture Crossover League" },
        { id: 900983, name: "Red Mesa Wolves", teamName: "Wolves", sportId: 12, leagueId: 900312, leagueName: "Fixture Single-Class League" },
      ],
      S,
    );
    const cross = out.leagues.find((l) => l.mlbamId === 900311);
    expect(cross).toMatchObject({ level: "minor" });
    expect(cross?.minorLeagueClasses).toEqual([
      { class: "aaa", fromYear: S },
      { class: "aa", fromYear: S },
    ]);
    expect(out.leagues.find((l) => l.mlbamId === 900312)?.minorLeagueClasses).toEqual([{ class: "aa", fromYear: S }]);
  });

  test("an independent league carries no class", () => {
    const out = mapApiTeams(
      [mlbClub, { id: 900951, name: "Quarry Town Haulers", teamName: "Haulers", sportId: 23, leagueId: 900331, leagueName: "Fixture Indy League" }],
      S,
    );
    expect(out.leagues.find((l) => l.mlbamId === 900331)).not.toHaveProperty("minorLeagueClasses");
  });
});

describe("detectTeam: same name in two leagues, and a club whose years ended (round 6)", () => {
  const S6 = 2026;
  const input: MlbTeamInput = {
    mlbamId: 900541,
    sportId: 11,
    season: S6,
    active: true,
    apiName: "Ironbridge Kestrels",
    location: "Ironbridge",
    name: "Kestrels",
    splitHow: "prefix",
    leagueName: "Fixture League Two",
    leagueMlbamId: 900612,
    yearsActive: { from: S6 },
  };
  const era = (
    id: string,
    years: { from: number; to?: number } | undefined,
    league?: { name: string; mlbamId?: number },
    over: Partial<NbTeamEra> = {},
  ): NbTeamEra => ({
    id: id as Id<"teams">,
    name: "Kestrels",
    location: "Ironbridge",
    nameNormalized: "ironbridge kestrels",
    ...(years ? { yearsActive: years } : {}),
    ...(league ? { league } : {}),
    ...over,
  });

  test("two rows of the name cover the season: the one in MLB's league is the present row (by the league's MLB id)", () => {
    const det = detectTeam(
      input,
      [
        era("one", { from: 1990 }, { name: "Fixture League One", mlbamId: 900611 }),
        era("two", { from: 1990 }, { name: "Fixture League Two", mlbamId: 900612 }),
      ],
      new Map(),
    );
    expect(det).toMatchObject({ state: "present", eraId: "two" });
  });

  test("a league with no MLB id is told apart by its name", () => {
    const det = detectTeam(
      input,
      [era("one", { from: 1990 }, { name: "Fixture League One" }), era("two", { from: 1990 }, { name: "Fixture League Two" })],
      new Map(),
    );
    expect(det).toMatchObject({ state: "present", eraId: "two" });
  });

  test("none or both in MLB's league, or rows with no league: still ambiguous", () => {
    const one = { name: "Fixture League One", mlbamId: 900611 };
    expect(detectTeam(input, [era("a", { from: 1990 }, one), era("b", { from: 1990 }, one)], new Map()).state).toBe("ambiguous");
    expect(detectTeam(input, [era("a", { from: 1990 }, one), era("b", { from: 1990 })], new Map()).state).toBe("ambiguous");
    const two = { name: "Fixture League Two", mlbamId: 900612 };
    expect(detectTeam(input, [era("a", { from: 1990 }, two), era("b", { from: 1990 }, two)], new Map()).state).toBe("ambiguous");
  });

  test("the same name, ended before the season, no other row covers it: present, its years open", () => {
    const det = detectTeam(input, [era("old", { from: 1990, to: 2019 })], new Map());
    expect(det).toMatchObject({
      state: "present",
      eraId: "old",
      extend: { teamId: "old", yearsActive: { from: 1990 } },
    });
  });

  test("a row that covers the season is not extended; another row covering it makes the ended one a rename", () => {
    const covered = detectTeam(input, [era("live", { from: 1990 })], new Map());
    expect(covered).toMatchObject({ state: "present", eraId: "live" });
    expect(covered).not.toHaveProperty("extend");
    const other = detectTeam(
      input,
      [era("old", { from: 1990, to: 2019 }), era("new", { from: 2020 }, undefined, { name: "Embers", nameNormalized: "ironbridge embers" })],
      new Map(),
    );
    expect(other).toMatchObject({ state: "renamed", targetId: "new" });
  });

  test("a different name (even an alias answering to MLB's) is not extended", () => {
    const named = detectTeam(
      input,
      [era("old", { from: 1990, to: 2019 }, undefined, { name: "Cinders", nameNormalized: "ironbridge cinders", aliases: ["Ironbridge Kestrels"] })],
      new Map(),
    );
    expect(named).toMatchObject({ state: "ambiguous" });
    const renamed = detectTeam(
      input,
      [era("old", { from: 1990, to: 2019 }, undefined, { name: "Cinders", nameNormalized: "ironbridge cinders" })],
      new Map(),
    );
    expect(renamed).toMatchObject({ state: "renamed", targetId: "old" });
  });
});
