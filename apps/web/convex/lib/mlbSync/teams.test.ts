import { describe, expect, test } from "vitest";
import type { Id } from "../../_generated/dataModel";
import { getTeams } from "../../adapters/mlbStatsApi";
import { normalizeEntityName } from "../../../lib/entities/normalize-name";
import { suggestionStillHolds } from "../mlbSyncSuggestion";
import teamsFixture from "./__fixtures__/teams.json";
import type { MlbApiTeam } from "./apiTypes";
import type { ParentEra } from "./parents";
import {
  MAJOR_LEAGUE_IDS,
  MLB_HISTORY_LAST_SEASON,
  MLB_HISTORY_SPORTS,
  MLB_SYNC_SPORT_IDS,
  MLB_SPORTS,
  WBC_LEAGUE_IDS,
  WBC_LEAGUE_NAME,
  nbLeagueName,
} from "./sports";
import {
  detectTeam,
  eraInLeague,
  mapApiTeams,
  newLeagueInputs,
  splitClub,
  type MlbTeamInput,
  type NbTeamEra,
} from "./teams";

const S = 2026;
const tid = (s: string) => s as Id<"teams">;

async function apiTeams(): Promise<MlbApiTeam[]> {
  const fetchImpl = (async () => new Response(JSON.stringify(teamsFixture))) as typeof fetch;
  const r = await getTeams(MLB_SYNC_SPORT_IDS, S, { fetch: fetchImpl });
  if (!r.ok) throw new Error(r.error);
  return r.data;
}

const era = (
  id: string,
  full: { location?: string; name: string },
  over: Partial<NbTeamEra> = {},
): NbTeamEra => ({
  id: tid(id),
  name: full.name,
  ...(full.location ? { location: full.location } : {}),
  nameNormalized: normalizeEntityName([full.location, full.name].filter(Boolean).join(" ")),
  ...over,
});

describe("sports (ported from build.mjs)", () => {
  test("the sync asks for the eight live sports, each known", () => {
    expect([...MLB_SYNC_SPORT_IDS]).toEqual([1, 11, 12, 13, 14, 16, 17, 23]);
    for (const id of MLB_SYNC_SPORT_IDS) expect(MLB_SPORTS[id]).toBeDefined();
    expect(MAJOR_LEAGUE_IDS.has(103)).toBe(true);
  });

  test("NEO-679: the history sports skip MLB, each with its first season; the nightly list is untouched", () => {
    expect(MLB_HISTORY_SPORTS).toEqual([
      { sportId: 11, firstSeason: 1988 },
      { sportId: 12, firstSeason: 1988 },
      { sportId: 13, firstSeason: 1988 },
      { sportId: 14, firstSeason: 1988 },
      { sportId: 15, firstSeason: 1988 },
      { sportId: 5442, firstSeason: 2019 },
      { sportId: 16, firstSeason: 1988 },
      { sportId: 17, firstSeason: 1994 },
      { sportId: 23, firstSeason: 1994 },
      { sportId: 51, firstSeason: 2006 },
    ]);
    expect(MLB_HISTORY_SPORTS.some((s) => s.sportId === 1)).toBe(false);
    for (const s of MLB_HISTORY_SPORTS) expect(MLB_SPORTS[s.sportId]).toBeDefined();
    expect(MLB_HISTORY_LAST_SEASON).toBe(2025);
    expect([...MLB_SYNC_SPORT_IDS]).toEqual([1, 11, 12, 13, 14, 16, 17, 23]);
  });

  test("NEO-679: sportId 51 is an international level; the WBC and its qualifiers fold into one league name", () => {
    expect(MLB_SPORTS[51]).toEqual({ level: "international" });
    expect([...WBC_LEAGUE_IDS].sort()).toEqual([159, 160]);
    expect(nbLeagueName({ id: 160, name: "World Baseball Classic" })).toBe(WBC_LEAGUE_NAME);
    expect(nbLeagueName({ id: 159, name: "World Baseball Classic Qualifiers" })).toBe("World Baseball Classic");
    expect(nbLeagueName({ id: 475, name: "International Exhibition" })).toBe("International Exhibition");
    expect(nbLeagueName({ id: 103, name: "American League" })).toBe("Major League Baseball");
    expect(nbLeagueName(undefined)).toBeUndefined();
  });
});

describe("splitClub", () => {
  test("prefix, Spanish, whole name, and no hint", () => {
    expect(splitClub("Toledo Mud Hens", ["Mud Hens"])).toMatchObject({ location: "Toledo", name: "Mud Hens", how: "prefix" });
    expect(splitClub("Halcones del Valle", ["Halcones"])).toMatchObject({ location: "Valle", name: "Halcones", how: "spanish" });
    expect(splitClub("Tren del Sur", ["Tren del Sur"])).toMatchObject({ name: "Tren del Sur", how: "whole-name" });
    expect(splitClub("Aguila de Veracruz de Oro", ["Aguila"])).toMatchObject({ how: "unsplit-spanish-ambiguous" });
    expect(splitClub("Some Club", [undefined])).toMatchObject({ name: "Some Club", how: "unsplit-no-hint" });
  });
  test("a later hint can split what the first could not", () => {
    expect(splitClub("Arizona Diamondbacks", ["D-backs", "Diamondbacks"])).toMatchObject({ location: "Arizona", name: "Diamondbacks" });
  });
});

describe("mapApiTeams over the fixture", () => {
  test("Location / Name, aliases, league fold, parents", async () => {
    const r = mapApiTeams(await apiTeams(), S);
    const by = (id: number) => r.teams.find((t) => t.mlbamId === id) as MlbTeamInput;
    expect(by(900001)).toMatchObject({ location: "Harbor City", name: "Lanterns", leagueName: "Major League Baseball", leagueMlbamId: 103 });
    expect(by(900001).aliases).toBeUndefined();
    expect(by(900001).parentMlbId).toBeUndefined();
    expect(by(900002).leagueName).toBe("Major League Baseball");
    // trailing-space locationName is never read: the split comes from the name
    expect(by(900012)).toMatchObject({ location: "Millbrook", name: "Foxes" });
    // Spanish: place last, the API name stays as an alias
    expect(by(900041)).toMatchObject({ location: "Valle", name: "Halcones", aliases: ["Halcones del Valle"] });
    expect(by(900042)).toMatchObject({ name: "Tren del Sur", splitHow: "whole-name" });
    expect(by(900042).leagueName).toBeUndefined();
    expect(by(900001).yearsActive).toEqual({ from: S });
  });

  test("P1 parents: an MLB club of the response is kept with its name; the Commissioner (11) and unknown ids are not parents", async () => {
    const teams = await apiTeams();
    const r = mapApiTeams(teams, S);
    const by = (id: number) => r.teams.find((t) => t.mlbamId === id) as MlbTeamInput;
    expect(by(900011)).toMatchObject({ parentMlbId: 900001, parentName: "Harbor City Lanterns" });
    expect(by(900012).parentMlbId).toBe(900002);
    expect(by(900041).parentMlbId).toBeUndefined();
    expect(r.droppedParentIds).toContain(900099);
    const eleven = mapApiTeams([...teams, { id: 900060, name: "Eleven Club", teamName: "Club", sportId: 23, parentOrgId: 11, leagueId: 900332, leagueName: "L" }], S);
    expect(eleven.teams.find((t) => t.mlbamId === 900060)?.parentMlbId).toBeUndefined();
    expect(eleven.droppedParentIds).not.toContain(11);
  });

  test("leagues: none for AL/NL, level and class by sport, one per league", async () => {
    const r = mapApiTeams(await apiTeams(), S);
    expect(r.leagues.some((l) => l.mlbamId === 103 || l.mlbamId === 104)).toBe(false);
    expect(r.leagues.find((l) => l.mlbamId === 900301)).toEqual({
      mlbamId: 900301,
      name: "Fixture Triple-A League",
      level: "minor",
      yearsActive: { from: S },
      minorLeagueClasses: [{ class: "aaa", fromYear: S }],
    });
    expect(r.leagues.find((l) => l.mlbamId === 900321)).toMatchObject({ level: "independent" });
    expect(r.leagues.find((l) => l.mlbamId === 900321)).not.toHaveProperty("minorLeagueClasses");
    expect(newLeagueInputs(r.leagues, new Set([900301])).some((l) => l.mlbamId === 900301)).toBe(false);
    expect(newLeagueInputs(r.leagues, new Set()).length).toBe(r.leagues.length);
  });

  test("the Negro Leagues and unknown sports are excluded", async () => {
    const teams = await apiTeams();
    const r = mapApiTeams(
      [
        ...teams,
        { id: 900070, name: "Fixture Grays", sportId: 1, leagueId: 900, leagueName: "Fixture Negro National League" },
        { id: 900071, name: "Outside Club", sportId: 1, leagueId: 77, leagueName: "Other Major" },
        { id: 900072, name: "Odd Sport Club", sportId: 4242, leagueId: 5, leagueName: "L" },
      ],
      S,
    );
    expect(r.excluded.sort()).toEqual([900070, 900071, 900072]);
    expect(r.teams.some((t) => [900070, 900071, 900072].includes(t.mlbamId))).toBe(false);
  });
});

describe("mapApiTeams: sportId 51 (NEO-679)", () => {
  const intl = (id: number, name: string, leagueId?: number, leagueName?: string): MlbApiTeam => ({
    id,
    name,
    teamName: name,
    sportId: 51,
    ...(leagueId !== undefined ? { leagueId, leagueName } : {}),
  });

  test("only WBC and qualifier teams are kept; exhibition, collegiate, other and league-less sides are excluded", () => {
    const r = mapApiTeams(
      [
        intl(760, "Australia", 160, "World Baseball Classic"),
        intl(776, "Brazil", 159, "World Baseball Classic Qualifiers"),
        intl(798, "Cuba", 475, "International Exhibition"),
        intl(2491, "Collegiate National Team", 508, "International Baseball (Collegiate)"),
        intl(2494, "USA Baseball 18U National Team", 580, "International Competition"),
        intl(2878, "Beijing Tigers", 551, "China Baseball Association"),
        intl(3000, "League-less Side"),
      ],
      2012,
    );
    expect(r.teams.map((t) => t.mlbamId)).toEqual([760, 776]);
    expect(r.excluded.sort((a, b) => a - b)).toEqual([798, 2491, 2494, 2878, 3000]);
  });

  test("both leagues carry NB's one WBC league name, and no league is created for either", () => {
    const r = mapApiTeams(
      [
        intl(760, "Australia", 160, "World Baseball Classic"),
        intl(776, "Brazil", 159, "World Baseball Classic Qualifiers"),
      ],
      2012,
    );
    expect(r.teams.map((t) => t.leagueName)).toEqual(["World Baseball Classic", "World Baseball Classic"]);
    expect(r.teams.every((t) => t.sportId === 51)).toBe(true);
    expect(r.leagues).toEqual([]);
  });

  test("a national side keeps one key (its API id) across WBC and qualifier seasons", () => {
    const a = mapApiTeams([intl(776, "Brazil", 159, "World Baseball Classic Qualifiers")], 2012);
    const b = mapApiTeams([intl(776, "Brazil", 160, "World Baseball Classic")], 2013);
    expect(a.teams[0].mlbamId).toBe(b.teams[0].mlbamId);
    expect(a.teams[0].name).toBe("Brazil");
  });

  test("other sports are filtered exactly as before", () => {
    const r = mapApiTeams(
      [{ id: 1, name: "Triple Club", teamName: "Club", sportId: 11, leagueId: 117, leagueName: "Pacific Coast League" }],
      2012,
    );
    expect(r.teams).toHaveLength(1);
    expect(r.leagues.map((l) => l.mlbamId)).toEqual([117]);
  });
});

describe("detectTeam", () => {
  const input = async (id: number): Promise<MlbTeamInput> =>
    mapApiTeams(await apiTeams(), S).teams.find((t) => t.mlbamId === id) as MlbTeamInput;
  const parentEras = new Map<number, ParentEra[]>([
    [900001, [{ key: "p1", name: "Harbor City Lanterns", from: 1961, id: tid("pA") }]],
    [900002, [{ key: "p2", name: "Prairie Ridge Comets", from: 1901, id: tid("pB") }]],
  ]);

  test("new team: no NB row holds the id; its roster may run", async () => {
    const d = detectTeam(await input(900013), [], parentEras);
    expect(d).toMatchObject({ state: "new", rosterWaits: false });
  });

  test("present: the NB name matches; a rerun raises nothing", async () => {
    const lakeside = era("e1", { location: "Lakeside", name: "Sparks" }, { yearsActive: { from: 1932 }, parentClubs: [{ parentTeamId: tid("pA"), fromYear: 2000 }] });
    expect(detectTeam(await input(900011), [lakeside], parentEras)).toEqual({
      state: "present",
      eraId: "e1",
      rosterWaits: false,
      suggestions: [],
    });
  });

  test("present by an alias, and by the API's own full name (a Spanish name stored whole)", async () => {
    const viaAlias = era("e2", { name: "Valley Falcons" }, { aliases: ["Valle Halcones"] });
    expect(detectTeam(await input(900041), [viaAlias], parentEras).state).toBe("present");
    const whole = era("e3", { name: "Halcones del Valle" });
    expect(detectTeam(await input(900041), [whole], parentEras).state).toBe("present");
  });

  test("renamed or relocated: a teamName suggestion on the current era, roster waits (BC3)", async () => {
    const old = era("e4", { location: "Lakeside", name: "Flares" }, { yearsActive: { from: 1932 } });
    const older = era("e5", { location: "Lakeside", name: "Embers" }, { yearsActive: { from: 1900, to: 1931 } });
    const d = detectTeam(await input(900011), [older, old], parentEras);
    expect(d).toMatchObject({ state: "renamed", targetId: "e4", rosterWaits: true });
    if (d.state !== "renamed") return;
    expect(d.suggestions).toEqual([
      { kind: "teamName", targetId: "e4", season: S, mlbLocation: "Lakeside", mlbName: "Sparks" },
    ]);
    // the same rule the nightly re-verify sweep uses agrees it is real
    const live = { nameNormalized: old.nameNormalized };
    expect(suggestionStillHolds({ ...d.suggestions[0], updatedAt: 0 }, live)).toBe(true);
  });

  test("dismissing a rename (MLB's name added as an alias) makes the team present, so it stays quiet", async () => {
    const dismissed = era("e4", { location: "Lakeside", name: "Flares" }, { aliases: ["Lakeside Sparks"] });
    expect(detectTeam(await input(900011), [dismissed], parentEras).state).toBe("present");
  });

  test("a returning name: of two matching eras the one covering the season is used; undecidable is ambiguous", async () => {
    const a = era("e6", { location: "Lakeside", name: "Sparks" }, { yearsActive: { from: 1932 } });
    const b = era("e7", { location: "Lakeside", name: "Sparks" }, { yearsActive: { from: 1900, to: 1920 } });
    expect(detectTeam(await input(900011), [a, b], parentEras)).toMatchObject({ state: "present", eraId: "e6" });
    const c = era("e8", { location: "Lakeside", name: "Sparks" }, { yearsActive: { from: 1932 } });
    expect(detectTeam(await input(900011), [a, c], parentEras)).toMatchObject({ state: "ambiguous", rosterWaits: true });
  });

  describe("parent club", () => {
    const base = { location: "Lakeside", name: "Sparks" };
    test("same parent covering the season: nothing", async () => {
      const e = era("e1", base, { parentClubs: [{ parentTeamId: tid("pA"), fromYear: 1990 }] });
      expect(detectTeam(await input(900011), [e], parentEras)).toMatchObject({ state: "present", suggestions: [] });
    });

    test("a different parent covering the season: a teamParentClub suggestion; dismissing leaves it to re-raise", async () => {
      const e = era("e1", base, { parentClubs: [{ parentTeamId: tid("pB"), fromYear: 1990 }] });
      const d = detectTeam(await input(900011), [e], parentEras);
      if (d.state !== "present") throw new Error("present expected");
      expect(d.suggestions).toEqual([{ kind: "teamParentClub", targetId: "e1", season: S, mlbParentTeamId: "pA" }]);
      expect(d.parentFill).toBeUndefined();
      expect(suggestionStillHolds({ ...d.suggestions[0], updatedAt: 0 }, e)).toBe(true);
    });

    test("MLB names no parent but NB has one covering: a suggestion with no club", async () => {
      const e = era("e9", { location: "Harbor City", name: "Lanterns" }, { parentClubs: [{ parentTeamId: tid("pB"), fromYear: 1990 }] });
      const d = detectTeam(await input(900001), [e], parentEras);
      if (d.state !== "present") throw new Error("present expected");
      expect(d.suggestions).toEqual([{ kind: "teamParentClub", targetId: "e9", season: S }]);
    });

    test("no entry covering the season: a gap-fill, extending the same club's entry that ended last season", async () => {
      const none = era("e1", base);
      const d1 = detectTeam(await input(900011), [none], parentEras);
      if (d1.state !== "present") throw new Error("present expected");
      expect(d1.suggestions).toEqual([]);
      expect(d1.parentFill?.parentClubs).toEqual([{ parentTeamId: "pA", fromYear: S, toYear: S }]);

      const ended = era("e1", base, { parentClubs: [{ parentTeamId: tid("pA"), fromYear: 2020, toYear: 2025 }] });
      const d2 = detectTeam(await input(900011), [ended], parentEras);
      if (d2.state !== "present") throw new Error("present expected");
      expect(d2.parentFill?.parentClubs).toEqual([{ parentTeamId: "pA", fromYear: 2020, toYear: 2026 }]);
    });

    test("a parent no NB era resolves is no opinion: nothing raised or filled", async () => {
      const e = era("e1", base, { parentClubs: [{ parentTeamId: tid("pB"), fromYear: 1990 }] });
      const d = detectTeam(await input(900011), [e], new Map());
      expect(d).toMatchObject({ state: "present", suggestions: [] });
      expect(d).not.toHaveProperty("parentFill");
    });
  });
});

describe("national sides across seasons (NEO-679)", () => {
  const side = (name: string, season: number, leagueMlbamId: number): MlbTeamInput => ({
    mlbamId: 800,
    sportId: 51,
    season,
    active: true,
    apiName: name,
    name,
    splitHow: "single",
    leagueName: WBC_LEAGUE_NAME,
    leagueMlbamId,
    yearsActive: { from: season },
  });
  const wbc = { name: WBC_LEAGUE_NAME, mlbamId: 160 };
  const czechRepublic = era("c1", { name: "Czech Republic" }, { yearsActive: { from: 2012, to: 2012 }, league: wbc });
  const czechia = era("c2", { name: "Czechia" }, { yearsActive: { from: 2016 }, league: wbc });

  test("a qualifier-listed side (league 159) is in NB's one WBC league (160)", () => {
    expect(eraInLeague(czechia, side("Czechia", 2016, 159))).toBe(true);
    expect(eraInLeague(czechia, side("Czechia", 2023, 160))).toBe(true);
    expect(eraInLeague(czechia, side("Czechia", 2023, 103))).toBe(false);
  });

  test("one id, two named eras: the season and the name pick the era, qualifier or main draw", () => {
    expect(detectTeam(side("Czech Republic", 2012, 159), [czechRepublic, czechia], new Map())).toMatchObject({
      state: "present",
      eraId: "c1",
    });
    expect(detectTeam(side("Czechia", 2016, 159), [czechRepublic, czechia], new Map())).toMatchObject({
      state: "present",
      eraId: "c2",
    });
    expect(detectTeam(side("Czechia", 2023, 160), [czechRepublic, czechia], new Map())).toMatchObject({
      state: "present",
      eraId: "c2",
    });
  });

  test("two eras of one name in two leagues are told apart with the fold: a 159 side is the WBC row", () => {
    const other = era("c3", { name: "Czechia" }, { yearsActive: { from: 2016 }, league: { name: "Other", mlbamId: 500 } });
    expect(detectTeam(side("Czechia", 2016, 159), [other, czechia], new Map())).toMatchObject({
      state: "present",
      eraId: "c2",
    });
  });
});
