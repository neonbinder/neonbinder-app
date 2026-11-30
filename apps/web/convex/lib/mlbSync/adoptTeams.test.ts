/**
 * NEO-701 — the team test on a name link. Pure: no database, no clock.
 */
import { describe, expect, test } from "vitest";
import {
  isMlbWorldTeam,
  pickByTeams,
  stintsFitCareer,
  type StintTeamFacts,
} from "./adoptTeams";

const team = (over: Partial<StintTeamFacts> = {}): StintTeamFacts => ({
  inSport: true,
  hasParentClub: false,
  ...over,
});

describe("isMlbWorldTeam", () => {
  test.each([
    ["major", true],
    ["minor", true],
    ["college", false],
    ["international", false],
    ["independent", false],
    ["other", false],
  ] as const)("a baseball team in a %s league: %s", (leagueLevel, expected) => {
    expect(isMlbWorldTeam(team({ leagueLevel }))).toBe(expected);
  });

  test("a parent club with no league is in MLB's world", () => {
    expect(isMlbWorldTeam(team({ hasParentClub: true }))).toBe(true);
  });

  test("an independent team that carries an MLB id is not", () => {
    expect(isMlbWorldTeam(team({ leagueLevel: "independent", mlbamId: 4242 }))).toBe(false);
  });

  test("an MLB id alone does not qualify a team", () => {
    expect(isMlbWorldTeam(team({ mlbamId: 4242 }))).toBe(false);
  });

  test("another sport's major league is not", () => {
    expect(isMlbWorldTeam(team({ inSport: false, leagueLevel: "major" }))).toBe(false);
    expect(isMlbWorldTeam(team({ inSport: false, hasParentClub: true }))).toBe(false);
  });

  test("a team row that is gone is not", () => {
    expect(isMlbWorldTeam(null)).toBe(false);
  });
});

describe("stintsFitCareer", () => {
  const career = new Set([101, 102]);

  test("no stints fit", () => {
    expect(stintsFitCareer([], career)).toBe(true);
    expect(stintsFitCareer([], new Set())).toBe(true);
  });

  test("an MLB-world team MLB lists for him fits", () => {
    expect(stintsFitCareer([team({ leagueLevel: "major", mlbamId: 101 })], career)).toBe(true);
  });

  test("an MLB-world team MLB does not list for him fails", () => {
    expect(stintsFitCareer([team({ leagueLevel: "major", mlbamId: 999 })], career)).toBe(false);
  });

  test("one misfit among fits fails", () => {
    expect(
      stintsFitCareer(
        [
          team({ leagueLevel: "major", mlbamId: 101 }),
          team({ leagueLevel: "minor", mlbamId: 999 }),
        ],
        career,
      ),
    ).toBe(false);
  });

  test("an MLB-world team that was never linked to an MLB id fails", () => {
    expect(stintsFitCareer([team({ leagueLevel: "minor" })], career)).toBe(false);
    expect(stintsFitCareer([team({ hasParentClub: true })], career)).toBe(false);
  });

  test("teams outside MLB's world neither block nor confirm", () => {
    expect(
      stintsFitCareer(
        [
          team({ leagueLevel: "college" }),
          team({ leagueLevel: "independent", mlbamId: 999 }),
          team({ inSport: false, leagueLevel: "major", mlbamId: 999 }),
          team({ leagueLevel: "international", mlbamId: 101 }),
        ],
        new Set(),
      ),
    ).toBe(true);
  });

  test("a team row that is gone is ignored", () => {
    expect(stintsFitCareer([null, null], career)).toBe(true);
    expect(stintsFitCareer([null, team({ leagueLevel: "major", mlbamId: 101 })], career)).toBe(
      true,
    );
  });

  test("a stint's years are not part of the facts: only the club decides", () => {
    // The facts carry no years at all; the same club fits however long ago he left it.
    const facts = team({ leagueLevel: "major", mlbamId: 102 });
    expect(Object.keys(facts)).not.toContain("fromYear");
    expect(stintsFitCareer([facts], career)).toBe(true);
  });
});

describe("pickByTeams", () => {
  const fits = (c: { fits: boolean }) => c.fits;

  test("none fitting is null", () => {
    expect(pickByTeams([{ fits: false }, { fits: false }], fits)).toBeNull();
    expect(pickByTeams([], fits)).toBeNull();
  });

  test("exactly one fitting is that candidate", () => {
    const a = { fits: false };
    const b = { fits: true };
    expect(pickByTeams([a, b], fits)).toBe(b);
    expect(pickByTeams([b], fits)).toBe(b);
  });

  test("two fitting is null", () => {
    expect(pickByTeams([{ fits: true }, { fits: true }], fits)).toBeNull();
  });

  test("a lone candidate that does not fit is null", () => {
    expect(pickByTeams([{ fits: false }], fits)).toBeNull();
  });
});
