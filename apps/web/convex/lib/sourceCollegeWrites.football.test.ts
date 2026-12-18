/**
 * NEO-835 (D2) - football's half of the shared college roster path: the
 * description its mutation hands `applyCollegeRows` is what the mutation had
 * hard-coded, and the season rules it now passes a span to answer as before.
 * The behaviour itself is `collegeSync.test.ts`, unedited.
 */
import { describe, expect, test } from "vitest";
import type { Id } from "../_generated/dataModel";
import { COLLEGE_FOOTBALL_ROSTER_SOURCE } from "../collegeSyncWrites";
import { routeCollegeTeam, routeTeam } from "./collegeSync/classification";
import { routeTeamRows } from "./collegeSync/rows";
import { classifyStint, planCollegeStint, planUndatedFill, type StoredStint } from "./collegeSync/stints";
import { footballSportId } from "./footballSync/sportRow";

const TEAM = "team" as Id<"teams">;
const S = 2026;

describe("college football's description", () => {
  test("is exactly what the mutation hard-coded", () => {
    const { loaderRow, sportId, ...rest } = COLLEGE_FOOTBALL_ROSTER_SOURCE;
    expect(rest).toEqual({
      sport: "football",
      syncSource: "cfbd",
      rosterSlot: "cfbdAthleteId",
      newPeople: { by: "bridge", bridgeSlot: "espnAthleteId" },
      twinAnchorSlot: "gsisId",
      span: 0,
      notCreatedCount: "skippedNotFbsFcs",
    });
    expect(sportId).toBe(footballSportId);
    expect(loaderRow({ key: "9100010", name: "Rowan Pettibone" }, 9000101, TEAM, S)).toEqual({
      key: "9100010",
      name: "Rowan Pettibone",
      sourceId: { slot: "cfbdAthleteId", value: "9100010" },
      sourceTeamIds: { slot: "cfbdTeamId", values: [9000101] },
      stints: [{ teamId: TEAM, fromYear: S, toYear: S }],
    });
  });

  test("a season with no span is production's one-year rule", () => {
    const careers: StoredStint[][] = [
      [],
      [{ teamId: TEAM, fromYear: S - 1, toYear: S - 1 }],
      [{ teamId: TEAM, fromYear: S + 1, toYear: S + 2 }],
      [{ teamId: TEAM, fromYear: S - 1, toYear: S - 1 }, { teamId: TEAM, fromYear: S + 1 }],
      [{ teamId: TEAM, fromYear: S - 3 }],
      [{ teamId: TEAM }, { teamId: TEAM }],
      [{ teamId: TEAM, fromYear: S - 1, toYear: S, role: "manager" }],
    ];
    for (const career of careers) {
      expect(planCollegeStint(career, TEAM, S)).toEqual(classifyStint(career, { teamId: TEAM, season: S }));
    }
    expect(planCollegeStint([{ teamId: TEAM }], TEAM, S)).toEqual({ kind: "fill", index: 0, fromYear: S, toYear: S });
  });
});

describe("a two-year season's undated fill", () => {
  const fill = (career: StoredStint[]) => planUndatedFill(career, { teamId: TEAM, season: S, span: 1 });

  test("dates the one undated stint {S-1, S}", () => {
    expect(fill([{ teamId: TEAM }])).toEqual({ kind: "fill", index: 0, fromYear: S - 1, toYear: S });
    expect(fill([{ teamId: TEAM }, { teamId: TEAM }])).toBeNull();
    expect(fill([{ teamId: TEAM, role: "manager" }])).toBeNull();
  });

  test("a dated stint stops it only when it covers both years", () => {
    expect(fill([{ teamId: TEAM }, { teamId: TEAM, fromYear: S - 1, toYear: S }])).toBeNull();
    expect(fill([{ teamId: TEAM }, { teamId: TEAM, fromYear: S - 3 }])).toBeNull();
    expect(fill([{ teamId: TEAM }, { teamId: TEAM, fromYear: S - 2, toYear: S - 1 }])).toMatchObject({ index: 0 });
  });
});

describe("team routing by the caller's own fact", () => {
  test("is the classification rule with the fact said directly", () => {
    for (const linked of [true, false]) {
      expect(routeTeam(true, linked)).toBe(routeCollegeTeam("fbs", linked));
      expect(routeTeam(false, linked)).toBe(routeCollegeTeam("iii", linked));
    }
  });

  test("groups rows by any kind of team id, in first-row order", () => {
    const rows = [
      { team: "7", n: 1 },
      { team: "8", n: 2 },
      { team: "7", n: 3 },
      { team: "9", n: 4 },
      { team: "10", n: 5 },
    ];
    const listed = new Set(["7", "9"]);
    const linked = new Map([["7", TEAM], ["8", "other" as Id<"teams">]]);
    expect(routeTeamRows(rows, (r) => r.team, (r) => listed.has(r.team), linked)).toEqual({
      teams: [
        { code: "7", teamId: TEAM, route: "full", rows: [rows[0], rows[2]] },
        { code: "8", teamId: "other", route: "extendOnly", rows: [rows[1]] },
      ],
      waiting: [{ code: "9", rows: 1 }],
      skipped: [{ code: "10", rows: 1 }],
    });
  });
});
