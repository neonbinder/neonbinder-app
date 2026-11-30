/**
 * NEO-701 / NEO-699 — what "Undo link" takes back, pure. Ids are invented
 * strings: the planner only compares them.
 */
import { describe, expect, test } from "vitest";
import type { Id } from "../../_generated/dataModel";
import { isLinkSeasonStint, planUndoLink } from "./undoLink";

const S = 2026;
const team = (name: string) => name as Id<"teams">;
const OMAHA = team("omaha"); // an MLB club id
const OLD_CLUB = team("old-club"); // an MLB club id as well
const INDIE = team("indie"); // no MLB club id
const MLB_TEAMS: ReadonlySet<Id<"teams">> = new Set([OMAHA, OLD_CLUB]);

describe("planUndoLink", () => {
  test("Henry Williams: the one-season stint on an MLB club goes, the 1939 stint stays, the date and the 2001 year go", () => {
    const stints = [
      { teamId: OLD_CLUB, fromYear: 1939, toYear: 1939 },
      { teamId: OMAHA, fromYear: S, toYear: S },
    ];
    const plan = planUndoLink({
      player: { birthDate: "2001-09-18", birthYear: 2001, teamYears: stints },
      season: S,
      mlbTeamIds: MLB_TEAMS,
    });
    expect(plan).toEqual({
      clearBirthDate: true,
      clearBirthYear: true,
      removeStintIndexes: [1],
      removedStints: [stints[1]],
    });
  });

  test("a birth year that disagrees with the date is kept, the date still goes", () => {
    const plan = planUndoLink({
      player: { birthDate: "2001-09-18", birthYear: 2000 },
      season: S,
      mlbTeamIds: MLB_TEAMS,
    });
    expect(plan).toMatchObject({ clearBirthDate: true, clearBirthYear: false });
  });

  test("a birth year with no date is kept", () => {
    const plan = planUndoLink({ player: { birthYear: 2001 }, season: S, mlbTeamIds: MLB_TEAMS });
    expect(plan).toMatchObject({ clearBirthDate: false, clearBirthYear: false });
  });

  test("no birth date and no stints: nothing is cleared", () => {
    expect(planUndoLink({ player: {}, season: S, mlbTeamIds: MLB_TEAMS })).toEqual({
      clearBirthDate: false,
      clearBirthYear: false,
      removeStintIndexes: [],
      removedStints: [],
    });
  });

  test("a stint spanning two seasons ending in S is kept", () => {
    const plan = planUndoLink({
      player: { teamYears: [{ teamId: OMAHA, fromYear: S - 1, toYear: S }] },
      season: S,
      mlbTeamIds: MLB_TEAMS,
    });
    expect(plan.removeStintIndexes).toEqual([]);
  });

  test("a one-season stint on a team with no MLB club id is kept", () => {
    const plan = planUndoLink({
      player: { teamYears: [{ teamId: INDIE, fromYear: S, toYear: S }] },
      season: S,
      mlbTeamIds: MLB_TEAMS,
    });
    expect(plan.removeStintIndexes).toEqual([]);
  });

  test("a one-season stint in another year, a manager stint and an open stint are kept", () => {
    const plan = planUndoLink({
      player: {
        teamYears: [
          { teamId: OMAHA, fromYear: S - 1, toYear: S - 1 },
          { teamId: OMAHA, fromYear: S, toYear: S, role: "manager" },
          { teamId: OMAHA, fromYear: S },
          { teamId: OMAHA },
        ],
      },
      season: S,
      mlbTeamIds: MLB_TEAMS,
    });
    expect(plan.removeStintIndexes).toEqual([]);
    expect(plan.removedStints).toEqual([]);
  });

  test("every matching stint goes, indexes ascending and stints in the same order", () => {
    const a = { teamId: OMAHA, fromYear: S, toYear: S };
    const b = { teamId: OLD_CLUB, fromYear: S, toYear: S };
    const plan = planUndoLink({
      player: { teamYears: [a, { teamId: INDIE, fromYear: S, toYear: S }, b] },
      season: S,
      mlbTeamIds: MLB_TEAMS,
    });
    expect(plan.removeStintIndexes).toEqual([0, 2]);
    expect(plan.removedStints).toEqual([a, b]);
  });
});

describe("isLinkSeasonStint", () => {
  test("is true only for a playing stint that starts and ends in the season", () => {
    expect(isLinkSeasonStint({ teamId: OMAHA, fromYear: S, toYear: S }, S)).toBe(true);
    expect(isLinkSeasonStint({ teamId: OMAHA, fromYear: S, toYear: S, role: "manager" }, S)).toBe(false);
    expect(isLinkSeasonStint({ teamId: OMAHA, fromYear: S, toYear: S + 1 }, S)).toBe(false);
  });
});
