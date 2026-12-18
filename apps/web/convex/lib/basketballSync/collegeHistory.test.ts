/**
 * NEO-835 (U7) - the college history's pure half. Every person is invented; the
 * only real ids are two schools' public ESPN ids, which the cutoff is keyed on.
 */
import { describe, expect, test } from "vitest";
import type { CollegeGameRosterPair, CollegePlayerCoreRow } from "../../adapters/sportsdataverse";
import type { Id } from "../../_generated/dataModel";
import {
  addSeason,
  careerWithSeasons,
  emptyHistoryRows,
  FORMER_D1_LAST_LABEL,
  labelRanges,
  parseHistoryBlob,
  planHistory,
  type HistoryPro,
  type HistoryRows,
} from "./collegeHistory";
import { BASKETBALL_HISTORY_LISTED_MAX } from "./state";

const team = (code: string) => `team-${code}` as Id<"teams">;
const HARTFORD = "42";
const NAME = "Dexter Quillfeather";

type Pair = { id: string; team: string; name?: string; jersey?: string; games?: number };
type Season = { label: number; pairs: Pair[]; core?: Array<Partial<CollegePlayerCoreRow> & { athleteId: string }> };

function load(seasons: Season[], linked = ["9000201", "9000202", HARTFORD]): HistoryRows {
  let blob = emptyHistoryRows();
  for (const { label, pairs, core = [] } of seasons) {
    blob = addSeason(blob, {
      label,
      pairs: pairs.map(
        (p): CollegeGameRosterPair => ({
          label,
          athleteId: p.id,
          teamId: p.team,
          fullName: p.name ?? NAME,
          gameRows: p.games ?? 20,
          ...(p.jersey ? { jersey: p.jersey } : {}),
        }),
      ),
      core: core.map((c) => ({ label, ...c })),
      linked: new Map(linked.map((c) => [c, team(c)])),
      unreadable: 0,
    });
  }
  // As a step reads it: through storage.
  return parseHistoryBlob(JSON.stringify(blob)) as HistoryRows;
}
const pro = (over: Partial<HistoryPro> = {}): HistoryPro => ({
  playerId: "pro1",
  name: NAME,
  nameNormalized: "dexter quillfeather",
  league: "nba",
  athleteIds: [],
  collegeStints: [],
  ...over,
});

describe("addSeason", () => {
  test("keeps linked schools, counts the rest per school, and drops a name the loader would refuse", () => {
    const blob = load([
      { label: 2003, pairs: [{ id: "1", team: "9000201" }, { id: "2", team: "9000203", games: 2 }, { id: "3", team: "9000203" }] },
      { label: 2005, pairs: [{ id: "2", team: "9000203", games: 1 }, { id: "4", team: "9000201", name: "x".repeat(500) }] },
    ]);
    expect(blob.rows.map(([id, label]) => [id, label])).toEqual([["1", 2003]]);
    expect(blob.skipped).toEqual([
      { code: "9000203", why: "not linked", firstSeason: 2003, lastSeason: 2005, rows: 3, games: 23 },
    ]);
    expect(blob.seasons.map((s) => [s.season, s.rosterRows, s.teams, s.counts.unusableNames, s.counts.skippedPlayerSeasons])).toEqual([
      [2003, 1, 1, 0, 2],
      [2005, 0, 0, 1, 1],
    ]);
  });

  test("a former D1 school is read up to its last D1 season", () => {
    const last = FORMER_D1_LAST_LABEL.get(HARTFORD) as number;
    expect(last).toBe(2023);
    const pairs = [{ id: "1", team: HARTFORD }, { id: "1", team: "9000201" }];
    const blob = load([{ label: last, pairs }, { label: last + 1, pairs }]);
    expect(blob.rows.map(([, label, school]) => [label, blob.schools[school].code])).toEqual([
      [2023, HARTFORD],
      [2023, "9000201"],
      [2024, "9000201"],
    ]);
    expect(blob.skipped).toMatchObject([{ code: HARTFORD, why: "left Division I", firstSeason: 2024, rows: 1 }]);
  });

  test("the cutoff table is the reviewed one", () => {
    expect(Object.fromEntries(FORMER_D1_LAST_LABEL)).toEqual({
      "2598": 2026, "42": 2023, "2597": 2023, "2113": 2011, "2542": 2019, "2736": 2010, "3": 2006, "2417": 2003,
    });
  });

  test("a bio keeps, field by field, the newest file that fills it", () => {
    const blob = load([
      { label: 2003, pairs: [], core: [{ athleteId: "1", birthCity: "Mirrorfield", heightInches: 78 }, { athleteId: "2" }] },
      { label: 2004, pairs: [], core: [{ athleteId: "1", birthDate: "1984-02-03", heightInches: 79 }] },
    ]);
    expect(blob.bios).toEqual({ "1": [2004, "1984-02-03", "Mirrorfield", "", 79] });
  });
});

describe("planHistory", () => {
  test("a season after a school left Division I can't join two people", () => {
    const seasons = (school: string): Season[] => [
      { label: 2023, pairs: [{ id: "1", team: school }] },
      { label: 2024, pairs: [{ id: "2", team: school }] },
      { label: 2025, pairs: [{ id: "2", team: "9000202" }] },
    ];
    // One school, the next season: one person. Without the later season, nothing says so.
    expect(planHistory("mcbb", load(seasons("9000201")), []).people.map((p) => p.athleteIds)).toEqual([["1", "2"]]);
    expect(planHistory("mcbb", load(seasons(HARTFORD)), []).people.map((p) => p.athleteIds)).toEqual([["1"], ["2"]]);
  });

  test("someone seen only where no season counts is nobody", () => {
    const plan = planHistory("mcbb", load([{ label: 2024, pairs: [{ id: "1", team: HARTFORD }, { id: "2", team: "9000203" }] }]), []);
    expect(plan.people).toEqual([]);
    expect(plan.report.counts).toMatchObject({ people: 0, schoolsNotLinked: 1, seasonsAfterLeavingD1: 1 });
    expect(plan.report.lines).toEqual([
      "Left Division I after 2023: school 42, seasons 2024-2024 skipped, 1 player-seasons",
    ]);
    expect(plan.report.waiting).toEqual([
      { espnTeamId: "9000203", team: "ESPN college team 9000203, 20 game rows", firstSeason: 2024, lastSeason: 2024, rows: 1 },
    ]);
  });

  test("a pro with no season left is not in the plan, and his stray seasons are listed", () => {
    const blob = load([{ label: 2012, pairs: [{ id: "77", team: "9000201" }] }]);
    const plan = planHistory("mcbb", blob, [pro({ athleteIds: ["77"], firstYear: 2005 })]);
    expect(plan.people).toEqual([]);
    expect(plan.report.counts).toMatchObject({ people: 1, prosProven: 1, prosByOwnId: 1, prosWithNoSeason: 1, straySeasons: 1 });
    expect(plan.report.lines).toEqual([
      `Stray college season, not written: ${NAME}, college 77, 2012 at 9000201, for ${NAME} (pro1)`,
    ]);
  });

  test("a pro's second college id is one person with him, counted and listed", () => {
    const blob = load([
      { label: 2004, pairs: [{ id: "77", team: "9000201" }, { id: "78", team: "9000201" }], core: [{ athleteId: "77", birthDate: "1984-03-14" }] },
    ]);
    const plan = planHistory("mcbb", blob, [
      pro({ birthDate: "1984-03-14", firstYear: 2004, collegeStints: [{ school: "9000201", fromYear: 2003, toYear: 2004 }] }),
    ]);
    expect(plan.people).toMatchObject([
      { athleteIds: ["77", "78"], playerId: "pro1", seasons: [{ label: 2004, teamId: team("9000201") }] },
    ]);
    expect(plan.report.counts).toMatchObject({ people: 1, prosProven: 1, spareCollegeIds: 1, unprovenPros: 0 });
    expect(plan.report.lines).toEqual([
      `Second college id of a pro (college stint): ${NAME}, college 78, added to ${NAME} (pro1)`,
    ]);
  });

  test("an NB stint at a school the files don't give a proven pro is listed; one they do is not", () => {
    const blob = load([{ label: 2004, pairs: [{ id: "77", team: "9000201" }] }]);
    const plan = planHistory("mcbb", blob, [
      pro({
        athleteIds: ["77"],
        firstYear: 2004,
        collegeStints: [{ school: "9000201", fromYear: 2003, toYear: 2004 }, { school: "9000299", fromYear: 2000, toYear: 2001 }],
      }),
    ]);
    expect(plan.people).toMatchObject([{ playerId: "pro1", seasons: [{ label: 2004, teamId: team("9000201") }] }]);
    expect(plan.report.counts.contradictingStints).toBe(1);
    expect(plan.report.lines).toEqual([
      `NB stint at another school: ${NAME} (pro1) has 9000299 2000-2001; the files have 2004 at 9000201`,
    ]);
  });

  test("a pro's id on a college person of another name is listed, and links nobody", () => {
    const blob = load([{ label: 2004, pairs: [{ id: "77", team: "9000201", name: "Dex Quillfeather" }] }]);
    const plan = planHistory("mcbb", blob, [pro({ athleteIds: ["77"], firstYear: 2005 })]);
    expect(plan.people).toEqual([
      { athleteIds: ["77"], name: "Dex Quillfeather", seasons: [{ label: 2004, teamId: team("9000201") }] },
    ]);
    expect(plan.report.counts).toMatchObject({ prosProven: 0, sharedIdsOtherName: 1 });
    expect(plan.report.lines).toEqual([`Shared id, other name: Dex Quillfeather, college 77, and NB's ${NAME} (pro1)`]);
  });

  test("an unlinked school is listed up to the cap, the most games first, and all are counted", () => {
    const pairs = Array.from({ length: BASKETBALL_HISTORY_LISTED_MAX + 5 }, (_, i) => ({ id: String(i + 1), team: String(9500001 + i), games: i + 1 }));
    const { report } = planHistory("mcbb", load([{ label: 2004, pairs }]), []);
    expect(report.waitingTotal).toBe(BASKETBALL_HISTORY_LISTED_MAX + 5);
    expect(report.waiting).toHaveLength(BASKETBALL_HISTORY_LISTED_MAX);
    expect(report.waiting[0].espnTeamId).toBe(String(9500001 + BASKETBALL_HISTORY_LISTED_MAX + 4));
  });
});

test("careerWithSeasons: dates the one undated stint, then extends it; what is held comes back the same", () => {
  const a = team("a");
  const seasons = [2006, 2004, 2005, 2008].map((label) => ({ label, teamId: a }));
  const career = careerWithSeasons([{ teamId: a }], seasons);
  expect(career).toEqual([{ teamId: a, fromYear: 2003, toYear: 2006 }, { teamId: a, fromYear: 2007, toYear: 2008 }]);
  expect(careerWithSeasons(career, seasons)).toEqual(career);
  const coach = { teamId: a, role: "manager" as const };
  expect(careerWithSeasons([coach], seasons.slice(0, 1))).toEqual([coach, { teamId: a, fromYear: 2005, toYear: 2006 }]);
});

test("labelRanges", () => {
  expect(labelRanges([2005, 2003, 2004, 2007, 2007])).toBe("2003-2005, 2007");
});

test("a blob of another shape is not read", () => {
  expect(parseHistoryBlob("{}")).toBeNull();
  expect(parseHistoryBlob("not json")).toBeNull();
});
