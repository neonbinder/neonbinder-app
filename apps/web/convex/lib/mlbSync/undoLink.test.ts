/**
 * NEO-701 / NEO-699 — what "Undo link" takes back, pure. Ids are invented
 * strings: the planner only compares them.
 */
import { describe, expect, test } from "vitest";
import type { Id } from "../../_generated/dataModel";
import { isLinkSeasonStint, planUndoLink, planUndoLinkBySeason } from "./undoLink";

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

/** NEO-835: a college basketball season labelled S is the stint `{S-1, S}`. */
describe("a season that spans two years (span 1)", () => {
  const two = { teamId: OMAHA, fromYear: S - 1, toYear: S };
  const one = { teamId: OMAHA, fromYear: S, toYear: S };
  const removed = (teamYears: Parameters<typeof planUndoLink>[0]["player"]["teamYears"], span?: 0 | 1) =>
    planUndoLink({
      player: { teamYears },
      season: S,
      mlbTeamIds: MLB_TEAMS,
      ...(span !== undefined ? { span } : {}),
    }).removeStintIndexes;

  test("takes the {S-1, S} stint an approval wrote, and only with the span", () => {
    expect(removed([two], 1)).toEqual([0]);
    expect(removed([two], 0)).toEqual([]);
    expect(removed([two])).toEqual([]);
  });

  test("leaves a one-year {S, S} stint, which no span or span 0 takes", () => {
    expect(removed([one], 1)).toEqual([]);
    expect(removed([one], 0)).toEqual([0]);
    expect(removed([one])).toEqual([0]);
  });

  test("keeps every other stint: longer, earlier, later, open, undated, manager, unlinked team", () => {
    expect(
      removed(
        [
          { teamId: OMAHA, fromYear: S - 2, toYear: S },
          { teamId: OMAHA, fromYear: S - 2, toYear: S - 1 },
          { teamId: OMAHA, fromYear: S, toYear: S + 1 },
          { teamId: OMAHA, fromYear: S - 1 },
          { teamId: OMAHA },
          { ...two, role: "manager" },
          { ...two, teamId: INDIE },
        ],
        1,
      ),
    ).toEqual([]);
  });

  test("the birth date and year follow the same rule with a span", () => {
    const player = { birthDate: "2005-03-01", birthYear: 2004, teamYears: [two] };
    expect(planUndoLink({ player, season: S, mlbTeamIds: MLB_TEAMS, span: 1 })).toEqual({
      clearBirthDate: true,
      clearBirthYear: false,
      removeStintIndexes: [0],
      removedStints: [two],
    });
  });

  test("isLinkSeasonStint reads the span", () => {
    expect(isLinkSeasonStint(two, S, 1)).toBe(true);
    expect(isLinkSeasonStint(two, S)).toBe(false);
    expect(isLinkSeasonStint({ ...two, role: "coach" }, S, 1)).toBe(false);
  });
});

/** NEO-956: soccer's leagues do not share a season label, so the season is per team. */
describe("planUndoLinkBySeason", () => {
  const MLS = team("mls-club");
  const PREMIER = team("premier-club");
  const seasons: ReadonlyMap<Id<"teams">, number> = new Map([
    [MLS, 2027],
    [PREMIER, 2026],
  ]);

  test("takes each team's stint of its own season, with the date and its year", () => {
    const stints = [
      { teamId: MLS, fromYear: 2026, toYear: 2026 },
      { teamId: PREMIER, fromYear: 2026, toYear: 2026 },
      { teamId: MLS, fromYear: 2027, toYear: 2027 },
      { teamId: PREMIER, fromYear: 2027, toYear: 2027 },
    ];
    expect(
      planUndoLinkBySeason({
        player: { birthDate: "2001-09-18", birthYear: 2001, teamYears: stints },
        seasonOfTeam: seasons,
      }),
    ).toEqual({
      clearBirthDate: true,
      clearBirthYear: true,
      removeStintIndexes: [1, 2],
      removedStints: [stints[1], stints[2]],
    });
  });

  test("a team with no season keeps its stint, as do a manager stint and a longer one", () => {
    expect(
      planUndoLinkBySeason({
        player: {
          birthYear: 2001,
          teamYears: [
            { teamId: INDIE, fromYear: 2026, toYear: 2026 },
            { teamId: PREMIER, fromYear: 2026, toYear: 2026, role: "manager" },
            { teamId: MLS, fromYear: 2026, toYear: 2027 },
            { teamId: MLS, fromYear: 2027 },
          ],
        },
        seasonOfTeam: seasons,
      }),
    ).toEqual({
      clearBirthDate: false,
      clearBirthYear: false,
      removeStintIndexes: [],
      removedStints: [],
    });
  });
});
