/**
 * NEO-772 (C3): the college pass's row handling over the C0 fixtures: the
 * join the adapter does (reproduced here), one row per athlete id, routing by
 * classification and link, and the head-coach season rows that count.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import type { Id } from "../../_generated/dataModel";
import {
  collegeCoachEntries,
  collegeCoachesByTeam,
  collegeLoaderRow,
  collegeRosterByTeam,
  groupSameNameRows,
  sameNameRunEnd,
  sameNameRunStart,
} from "./rows";
import type { CollegeCoachRow, CollegeRosterRow } from "./types";

const json = (name: string) =>
  JSON.parse(fs.readFileSync(path.join(__dirname, "__fixtures__", name), "utf8"));
const t = (n: number) => `team${n}` as Id<"teams">;

type RawTeam = { id: number; school: string; classification: string };
type RawRoster = { id: string; firstName: string; lastName: string; team: string };
type RawCoach = {
  id: number;
  firstName: string;
  lastName: string;
  seasons: Array<{ teamId: number; games: number }>;
};

/** What the adapter's join does: roster `team` string to the same season's `/teams` `school`. */
function slimRoster(season: number): { rows: CollegeRosterRow[]; unmatched: string[] } {
  const teams = json(`teams_${season}.json`) as RawTeam[];
  const rows: CollegeRosterRow[] = [];
  const unmatched: string[] = [];
  for (const r of json(`roster_${season}.json`) as RawRoster[]) {
    const team = teams.find((x) => x.school === r.team);
    if (!team) {
      unmatched.push(r.id);
      continue;
    }
    rows.push({
      cfbdId: r.id,
      name: `${r.firstName} ${r.lastName}`,
      cfbdTeamId: team.id,
      classification: team.classification,
    });
  }
  return { rows, unmatched };
}
const slimCoaches = (season: number): CollegeCoachRow[] =>
  (json(`coaches_${season}.json`) as RawCoach[]).flatMap((c) =>
    c.seasons.map((s) => ({
      coachId: c.id,
      name: `${c.firstName} ${c.lastName}`,
      teamId: s.teamId,
      games: s.games,
    })),
  );

describe("collegeRosterByTeam", () => {
  const { rows, unmatched } = slimRoster(2025);
  const linked = new Map<number, Id<"teams">>([
    [9000101, t(9000101)], // FBS
    [9000103, t(9000103)], // FBS
    [9000111, t(9000111)], // FCS
    [9000121, t(9000121)], // Division II
  ]);
  const out = collegeRosterByTeam(rows, linked);
  const teamRows = (id: number) => out.teams.find((g) => g.cfbdTeamId === id)?.rows ?? [];

  test("a roster team with no /teams match never reaches the rows", () => {
    expect(unmatched).toEqual(["9100050"]);
  });

  test("one row per athlete id, the first wins: a repeated id on one team, and on two teams", () => {
    expect(teamRows(9000101).filter((r) => r.cfbdId === "9100040")).toHaveLength(1);
    // Mossgate (FBS, unlinked here) is listed first for 9100041; the second row, on Cragmoor State, is dropped.
    expect(teamRows(9000103).some((r) => r.cfbdId === "9100041")).toBe(false);
    const all = [...out.teams.flatMap((g) => g.rows)];
    expect(new Set(all.map((r) => r.cfbdId)).size).toBe(all.length);
  });

  test("the five-way same-name tie stays five rows on five teams (the name is the loader's to settle)", () => {
    const tie = rows.filter((r) => r.name === "Alden Marsfield");
    expect(tie.map((r) => r.cfbdId).sort()).toEqual(["9100001", "9100002", "9100003", "9100004", "9100005"]);
  });

  test("a linked FBS or FCS team is routed full; a linked Division II team extendOnly", () => {
    const route = (id: number) => out.teams.find((g) => g.cfbdTeamId === id)?.route;
    expect(route(9000101)).toBe("full");
    expect(route(9000111)).toBe("full");
    expect(route(9000121)).toBe("extendOnly");
    expect(out.teams.find((g) => g.cfbdTeamId === 9000121)?.teamId).toBe(t(9000121));
  });

  test("an unlinked FBS school waits; an unlinked Division III school is counted only", () => {
    expect(out.waiting.map((w) => w.cfbdTeamId)).toEqual(expect.arrayContaining([9000102, 9000104]));
    expect(out.waiting.every((w) => w.rows > 0)).toBe(true);
    expect(out.skipped.map((s) => s.cfbdTeamId)).toEqual(
      expect.arrayContaining([9000131, 9000132]),
    );
    // A waiting school is not also a group to write.
    expect(out.teams.some((g) => g.cfbdTeamId === 9000102)).toBe(false);
  });

  test("a name the loader would refuse is dropped and counted, after the first-wins dedupe", () => {
    const row = (cfbdId: string, name: string): CollegeRosterRow => ({
      cfbdId,
      name,
      cfbdTeamId: 9000101,
      classification: "fbs",
    });
    const res = collegeRosterByTeam(
      [row("1", "   "), row("1", "Real Name"), row("2", "x".repeat(500)), row("3", "Fine Name")],
      linked,
    );
    expect(res.held).toBe(2);
    expect(res.teams[0].rows.map((r) => r.cfbdId)).toEqual(["3"]);
  });
});

describe("collegeLoaderRow", () => {
  test("keys on the cfbdAthleteId slot, tests the CFBD team this season, drops CFBD-id holders, and sends one {S,S} stint", () => {
    expect(
      collegeLoaderRow({ cfbdId: "9100010", name: "Rowan Pettibone", cfbdTeamId: 9000101 }, t(9000101), 2025),
    ).toEqual({
      key: "9100010",
      name: "Rowan Pettibone",
      sourceId: { slot: "cfbdAthleteId", value: "9100010" },
      sourceTeamIds: { slot: "cfbdTeamId", values: [9000101] },
      candidateDrop: "cfbd",
      stints: [{ teamId: t(9000101), fromYear: 2025, toYear: 2025 }],
    });
  });
});

describe("collegeCoachEntries", () => {
  const { entries, zeroGames, skipped } = collegeCoachEntries(slimCoaches(2025));

  test("a zero-game season row does not count and is tallied", () => {
    expect(entries.some((e) => e.coachId === 9200006)).toBe(false);
    expect(entries.some((e) => e.coachId === 9200005)).toBe(true);
    expect(zeroGames).toBe(1);
    expect(skipped).toBe(0);
  });

  test("an interim split on one team is two entries, each with his own games", () => {
    const npl = entries.filter((e) => e.cfbdTeamId === 9000101);
    expect(npl.map((e) => [e.coachId, e.games])).toEqual([
      [9200001, 10],
      [9200002, 2],
    ]);
  });

  test("the id is carried as decimal text", () => {
    expect(entries.find((e) => e.coachId === 9200003)?.coachKey).toBe("9200003");
  });

  test("two rows for one coach and team make one entry whose games add; sorted by team then coach", () => {
    const res = collegeCoachEntries([
      { coachId: 20, name: "B Coach", teamId: 2, games: 5 },
      { coachId: 10, name: "A Coach", teamId: 2, games: 3 },
      { coachId: 10, name: "A Coach", teamId: 2, games: 4 },
      { coachId: 30, name: "C Coach", teamId: 1, games: 1 },
    ]);
    expect(res.entries.map((e) => [e.cfbdTeamId, e.coachId, e.games])).toEqual([
      [1, 30, 1],
      [2, 10, 7],
      [2, 20, 5],
    ]);
  });

  test("an id that is not a storable cfbdCoachId is skipped and counted", () => {
    const res = collegeCoachEntries([
      { coachId: 0, name: "Zero", teamId: 1, games: 5 },
      { coachId: 1.5, name: "Frac", teamId: 1, games: 5 },
    ]);
    expect(res.entries).toEqual([]);
    expect(res.skipped).toBe(2);
  });
});

describe("collegeCoachesByTeam", () => {
  const { entries } = collegeCoachEntries(slimCoaches(2025));
  const teams = json("teams_2025.json") as RawTeam[];
  const classOf = (id: number) => teams.find((x) => x.id === id)?.classification;

  test("an FCS coach on a linked team is routed full; an unlinked FBS team waits", () => {
    const linked = new Map<number, Id<"teams">>([[9000111, t(9000111)]]);
    const out = collegeCoachesByTeam(entries, linked, classOf);
    expect(out.teams.map((g) => [g.cfbdTeamId, g.route])).toEqual([[9000111, "full"]]);
    expect(out.waiting.map((w) => w.cfbdTeamId)).toEqual([9000101, 9000102, 9000103, 9000104, 9000105]);
    expect(out.skipped).toEqual([]);
  });

  test("a team missing from /teams reads as no classification: linked extends only, unlinked is counted", () => {
    const rows = [{ coachId: 1, coachKey: "1", name: "X", cfbdTeamId: 77, games: 3 }];
    expect(
      collegeCoachesByTeam(rows, new Map([[77, t(77)]]), () => undefined).teams[0].route,
    ).toBe("extendOnly");
    expect(collegeCoachesByTeam(rows, new Map(), () => undefined).skipped).toEqual([
      { cfbdTeamId: 77, rows: 1 },
    ]);
  });
});

describe("rows adversarial (NEO-772)", () => {
  const row = (cfbdId: string, name: string, cfbdTeamId: number): CollegeRosterRow => ({
    cfbdId,
    name,
    cfbdTeamId,
    classification: "fbs",
  });
  const linked = new Map<number, Id<"teams">>([
    [1, t(1)],
    [2, t(2)],
  ]);

  test("one CFBD id on two teams is one row, on the first team: never two people", () => {
    const out = collegeRosterByTeam([row("77", "Zed Yarrow", 1), row("77", "Zed Yarrow", 2)], linked);
    expect(out.teams.flatMap((g) => g.rows)).toHaveLength(1);
    expect(out.teams).toHaveLength(1);
    expect(out.teams[0].cfbdTeamId).toBe(1);
  });

  test("the same id with a different name is still one row (the first)", () => {
    const out = collegeRosterByTeam([row("77", "Zed Yarrow", 1), row("77", "Someone Else", 1)], linked);
    expect(out.teams[0].rows.map((r) => r.name)).toEqual(["Zed Yarrow"]);
  });

  test("an id whose first row has a refused name is never rescued by a later, usable row", () => {
    const out = collegeRosterByTeam([row("77", "", 1), row("77", "Zed Yarrow", 1)], linked);
    expect(out.teams.flatMap((g) => g.rows)).toEqual([]);
    expect(out.held).toBe(1);
  });

  test("a row carrying a class `year` or any extra field never changes the loader row's season", () => {
    const withYear = { ...row("77", "Zed Yarrow", 1), year: 2031 } as CollegeRosterRow;
    const wire = collegeLoaderRow(withYear, t(1), 2025);
    expect(wire.stints).toEqual([{ teamId: t(1), fromYear: 2025, toYear: 2025 }]);
    expect(JSON.stringify(wire)).not.toContain("2031");
  });

  test("an unlinked 'ii' or 'iii' team is counted, never waiting; an unlinked 'fbs' waits", () => {
    const rows = [
      { ...row("1", "A One", 10), classification: "ii" },
      { ...row("2", "B Two", 11), classification: "iii" },
      { ...row("3", "C Three", 12), classification: "ii/iii" },
      { ...row("4", "D Four", 13), classification: "fbs" },
    ];
    const out = collegeRosterByTeam(rows, new Map());
    expect(out.skipped.map((s) => s.cfbdTeamId)).toEqual([10, 11, 12]);
    expect(out.waiting.map((s) => s.cfbdTeamId)).toEqual([13]);
  });

  test("classification is exact: 'FBS' (capitals) or ' fbs' is not an FBS team and creates no one", () => {
    const out = collegeRosterByTeam(
      [{ ...row("1", "A One", 1), classification: "FBS" }, { ...row("2", "B Two", 2), classification: " fbs" }],
      linked,
    );
    expect(out.teams.map((g) => g.route)).toEqual(["extendOnly", "extendOnly"]);
  });

  test("coach seasons that are NaN, negative or zero games never count; an unstorable id is skipped", () => {
    const base = { name: "C Coach", teamId: 5 };
    const out = collegeCoachEntries([
      { ...base, coachId: 1, games: Number.NaN },
      { ...base, coachId: 2, games: -3 },
      { ...base, coachId: 3, games: 0 },
      { ...base, coachId: 0, games: 5 },
      { ...base, coachId: 1.5, games: 5 },
      { ...base, coachId: 4, games: 5 },
    ]);
    expect(out.entries.map((e) => e.coachId)).toEqual([4]);
    expect(out.zeroGames).toBe(3);
    expect(out.skipped).toBe(2);
  });

  test("a coach's two season rows on one team are one entry; on two teams, two", () => {
    const out = collegeCoachEntries([
      { coachId: 9, name: "C Coach", teamId: 5, games: 6 },
      { coachId: 9, name: "C Coach", teamId: 5, games: 7 },
      { coachId: 9, name: "C Coach", teamId: 6, games: 1 },
    ]);
    expect(out.entries.map((e) => [e.cfbdTeamId, e.games])).toEqual([
      [5, 13],
      [6, 1],
    ]);
  });
});

describe("same-name runs (NEO-806)", () => {
  const nameOf = (r: { name: string }) => r.name;
  const people = (...names: string[]) => names.map((name, i) => ({ name, i }));

  test("rows of one normalised name become adjacent, the first of a name keeping its place", () => {
    const rows = people("Dexter Quillfeather", "Marlo Fenwick", "dexter  QUILLFEATHER", "Ada Lowe", "Marlo Fenwick");
    expect(groupSameNameRows(rows, nameOf).map((r) => r.i)).toEqual([0, 2, 1, 4, 3]);
  });

  test("a name the normaliser refuses equals nothing, even itself", () => {
    const rows = people("", "Ada Lowe", "");
    expect(groupSameNameRows(rows, nameOf).map((r) => r.i)).toEqual([0, 1, 2]);
    expect(sameNameRunEnd(rows, nameOf, 1)).toBe(1);
    expect(sameNameRunStart(rows, nameOf, 1)).toBe(1);
  });

  test("a part end moves forward past the run it would cut, and stays when it cuts none", () => {
    const rows = people("A One", "B Two", "B Two", "B Two", "C Three");
    expect(sameNameRunEnd(rows, nameOf, 2)).toBe(4);
    expect(sameNameRunEnd(rows, nameOf, 1)).toBe(1);
    expect(sameNameRunEnd(rows, nameOf, 4)).toBe(4);
    expect(sameNameRunEnd(rows, nameOf, 5)).toBe(5);
  });

  test("a stop moves back to the start of the run it would cut, never to zero", () => {
    const rows = people("A One", "B Two", "B Two", "B Two", "C Three");
    expect(sameNameRunStart(rows, nameOf, 3)).toBe(1);
    expect(sameNameRunStart(rows, nameOf, 1)).toBe(1);
    expect(sameNameRunStart(rows, nameOf, 4)).toBe(4);
    const first = people("B Two", "B Two", "C Three");
    expect(sameNameRunStart(first, nameOf, 1)).toBe(1);
  });
});
