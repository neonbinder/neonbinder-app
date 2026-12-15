/**
 * NEO-834: NEO-701's team test read as "pro basketball world", one slot per ESPN league.
 */
import { describe, expect, test } from "vitest";
import {
  basketballStintsFitCareer,
  isBasketballWorldTeam,
  pickByTeams,
  type BasketballStintTeamFacts,
} from "./proWorld";

const nba = (id?: string): BasketballStintTeamFacts => ({
  inSport: true,
  leagueLevel: "major",
  ...(id !== undefined ? { espnNbaTeamId: id } : {}),
});
const wnba = (id?: string): BasketballStintTeamFacts => ({
  inSport: true,
  leagueLevel: "major",
  ...(id !== undefined ? { espnWnbaTeamId: id } : {}),
});

describe("isBasketballWorldTeam", () => {
  test("a major-league team in the sport is in; college, another sport, no league or a gone row are not", () => {
    expect(isBasketballWorldTeam(nba("3"))).toBe(true);
    expect(isBasketballWorldTeam({ inSport: true, leagueLevel: "college" })).toBe(false);
    expect(isBasketballWorldTeam({ inSport: false, leagueLevel: "major" })).toBe(false);
    expect(isBasketballWorldTeam({ inSport: true })).toBe(false);
    expect(isBasketballWorldTeam(null)).toBe(false);
  });
});

describe("basketballStintsFitCareer", () => {
  const career = new Set(["3", "7"]);
  test("every world stint's id in the slot is one ESPN lists: fits; no stints fits", () => {
    expect(basketballStintsFitCareer([nba("3"), nba("7")], career, "espnNbaTeamId")).toBe(true);
    expect(basketballStintsFitCareer([], career, "espnNbaTeamId")).toBe(true);
  });
  test("a world stint on an id ESPN does not list, or with no id, fails", () => {
    expect(basketballStintsFitCareer([nba("3"), nba("9")], career, "espnNbaTeamId")).toBe(false);
    expect(basketballStintsFitCareer([nba()], career, "espnNbaTeamId")).toBe(false);
  });
  test("the slot decides which league's id is read: an NBA-only team fails a WNBA person", () => {
    expect(basketballStintsFitCareer([nba("3")], career, "espnWnbaTeamId")).toBe(false);
    expect(basketballStintsFitCareer([wnba("3")], career, "espnWnbaTeamId")).toBe(true);
    expect(basketballStintsFitCareer([wnba("3")], career, "espnNbaTeamId")).toBe(false);
  });
  test("college stints and gone team rows neither block nor confirm", () => {
    expect(
      basketballStintsFitCareer(
        [{ inSport: true, leagueLevel: "college" }, null, nba("7")],
        career,
        "espnNbaTeamId",
      ),
    ).toBe(true);
  });
  test("pickByTeams: exactly one fitting candidate, else none", () => {
    expect(pickByTeams(["a", "b"], (c) => c === "a")).toBe("a");
    expect(pickByTeams(["a", "b"], () => true)).toBeNull();
  });
});
