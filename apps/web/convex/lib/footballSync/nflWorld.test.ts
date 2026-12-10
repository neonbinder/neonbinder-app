/**
 * NEO-771 (S4): NEO-701's team test read as "NFL world" (D5).
 */
import { describe, expect, test } from "vitest";
import { isNflWorldTeam, nflStintsFitCareer, pickByTeams, type NflStintTeamFacts } from "./nflWorld";

const nfl = (code?: string): NflStintTeamFacts => ({
  inSport: true,
  leagueLevel: "major",
  ...(code !== undefined ? { nflverseTeam: code } : {}),
});

describe("isNflWorldTeam", () => {
  test("a major-league team in the sport is in; college, another sport, no league or a gone row are not", () => {
    expect(isNflWorldTeam(nfl("CHI"))).toBe(true);
    expect(isNflWorldTeam({ inSport: true, leagueLevel: "college" })).toBe(false);
    expect(isNflWorldTeam({ inSport: false, leagueLevel: "major" })).toBe(false);
    expect(isNflWorldTeam({ inSport: true })).toBe(false);
    expect(isNflWorldTeam(null)).toBe(false);
  });
});

describe("nflStintsFitCareer", () => {
  const career = new Set(["ARI", "ATL"]);
  test("every NFL-world stint's code is one nflverse lists: fits; no stints fits", () => {
    expect(nflStintsFitCareer([nfl("ARI"), nfl("ATL")], career)).toBe(true);
    expect(nflStintsFitCareer([], career)).toBe(true);
  });
  test("an NFL-world stint on a code nflverse does not list, or with no code, fails", () => {
    expect(nflStintsFitCareer([nfl("ARI"), nfl("CHI")], career)).toBe(false);
    expect(nflStintsFitCareer([nfl()], career)).toBe(false);
  });
  test("college stints and gone team rows neither block nor confirm", () => {
    expect(nflStintsFitCareer([{ inSport: true, leagueLevel: "college" }, null, nfl("ATL")], career)).toBe(true);
  });
  test("pickByTeams: exactly one fitting candidate, else none", () => {
    expect(pickByTeams(["a", "b"], (c) => c === "a")).toBe("a");
    expect(pickByTeams(["a", "b"], () => true)).toBeNull();
  });
});
