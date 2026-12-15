/**
 * NEO-834 (A4): the league table and the slot-scoped keys the plan carries.
 */
import { describe, expect, test } from "vitest";
import { BASKETBALL_LEAGUES, keysInSlot, LEAGUE_FACTS, scopeKey } from "./leagues";
import { PLAYER_SOURCE_SLOTS, SYNC_SOURCES } from "../sourceSlots";

describe("LEAGUE_FACTS", () => {
  test("each league has its own athlete, coach and team slot, and its own passes", () => {
    const slots = BASKETBALL_LEAGUES.flatMap((l) => [LEAGUE_FACTS[l].rosterSlot, LEAGUE_FACTS[l].coachSlot, LEAGUE_FACTS[l].teamSlot]);
    expect(new Set(slots).size).toBe(6);
    expect(LEAGUE_FACTS.nba.rosterSource).toBe("hoopr");
    expect(LEAGUE_FACTS.wnba.rosterSource).toBe("wehoop");
    expect(LEAGUE_FACTS.nba.rosterPass).toBe("nbaRosters");
    expect(LEAGUE_FACTS.wnba.coachPass).toBe("wnbaCoaches");
  });

  test("every player slot and source it names exists", () => {
    for (const l of BASKETBALL_LEAGUES) {
      expect(PLAYER_SOURCE_SLOTS).toContain(LEAGUE_FACTS[l].rosterSlot);
      expect(PLAYER_SOURCE_SLOTS).toContain(LEAGUE_FACTS[l].coachSlot);
      expect(SYNC_SOURCES).toContain(LEAGUE_FACTS[l].rosterSource);
    }
  });
});

describe("scoped keys", () => {
  test("the same id in two slots is two keys; each slot reads back only its own", () => {
    const scoped = [
      scopeKey("espnNbaAthleteId", "91"),
      scopeKey("espnWnbaAthleteId", "91"),
      scopeKey("espnNbaCoachId", "91"),
      scopeKey("espnNbaAthleteId", "110"),
    ];
    expect(new Set(scoped).size).toBe(4);
    expect(keysInSlot("espnNbaAthleteId", scoped)).toEqual(["91", "110"]);
    expect(keysInSlot("espnWnbaAthleteId", scoped)).toEqual(["91"]);
    expect(keysInSlot("espnWnbaCoachId", scoped)).toEqual([]);
    expect(keysInSlot("espnNbaAthleteId", undefined)).toEqual([]);
  });
});
