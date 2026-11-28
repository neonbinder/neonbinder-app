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

  // KNOWN GAP (reported): a lone matching era is taken without a coverage check.
  test.fails("the only era that answers ended before the season: it is not the present row", () => {
    const det = detectTeam(
      input,
      [era("old", "Cinders", { from: 1990, to: 2019 }, ["Lakeside Sparks"]), era("new", "Embers", { from: 2020 })],
      new Map(),
    );
    expect(det).not.toMatchObject({ state: "present", eraId: "old" });
  });
});
