import { describe, expect, test } from "vitest";
import type { Id } from "../../_generated/dataModel";
import type { MlbTransaction } from "./apiTypes";
import transactionsFixture from "./__fixtures__/transactions.json";
import {
  classifyStint,
  isRehabAssignment,
  planRelease,
  rehabIndex,
  releaseToYear,
  releasesFrom,
} from "./stints";

const T = "teamA" as Id<"teams">;
const OTHER = "teamB" as Id<"teams">;
const S = 2026;

describe("classifyStint (D1)", () => {
  test("present: an open stint already covers S; a closed one that includes S; an undated one", () => {
    expect(classifyStint([{ teamId: T, fromYear: 2020 }], { teamId: T, season: S }).kind).toBe("present");
    expect(classifyStint([{ teamId: T, fromYear: 2024, toYear: 2026 }], { teamId: T, season: S }).kind).toBe("present");
    expect(classifyStint([{ teamId: T }], { teamId: T, season: S }).kind).toBe("present");
  });

  test("a rerun adds nothing: the stint a night wrote is present the next night", () => {
    const first = classifyStint([], { teamId: T, season: S });
    expect(first).toEqual({ kind: "new", stint: { teamId: T, fromYear: S, toYear: S } });
    if (first.kind !== "new") return;
    expect(classifyStint([first.stint], { teamId: T, season: S }).kind).toBe("present");
  });

  test("extend: same team and role ending S-1 extends to S, in place", () => {
    const career = [{ teamId: OTHER, fromYear: 2020, toYear: 2025 }, { teamId: T, fromYear: 2025, toYear: 2025 }];
    expect(classifyStint(career, { teamId: T, season: S })).toEqual({ kind: "extend", index: 1, toYear: S });
  });

  test("a gap (ended S-2) or another team's S-1 stint adds a new stint", () => {
    expect(classifyStint([{ teamId: T, fromYear: 2020, toYear: 2024 }], { teamId: T, season: S }).kind).toBe("new");
    expect(classifyStint([{ teamId: OTHER, fromYear: 2025, toYear: 2025 }], { teamId: T, season: S }).kind).toBe("new");
  });

  test("a manager stint is a different fact: it neither makes a playing stint present nor extends", () => {
    const career = [{ teamId: T, fromYear: 2025, toYear: 2025, role: "manager" as const }, { teamId: T, fromYear: 2026, role: "manager" as const }];
    expect(classifyStint(career, { teamId: T, season: S }).kind).toBe("new");
  });

  test("skipped-rehab: a rehab-only visit adds nothing and extends nothing, but never undoes a present stint", () => {
    expect(classifyStint([], { teamId: T, season: S, rehabOnly: true })).toEqual({ kind: "skipped-rehab" });
    expect(classifyStint([{ teamId: T, fromYear: 2025, toYear: 2025 }], { teamId: T, season: S, rehabOnly: true }).kind).toBe("skipped-rehab");
    expect(classifyStint([{ teamId: T, fromYear: 2020 }], { teamId: T, season: S, rehabOnly: true }).kind).toBe("present");
  });
});

const tx = (over: Partial<MlbTransaction> & { id: number }): MlbTransaction => over;
const rehab = (id: number, person: number, to: number): MlbTransaction =>
  tx({ id, personId: person, fromTeamId: 1, toTeamId: to, typeCode: "ASG", description: "Club sent SS Name on a rehab assignment to Team." });

describe("rehabIndex (D3, P3)", () => {
  test("rehab is ASG plus 'rehab assignment', never a bare 'rehab'", () => {
    expect(isRehabAssignment(rehab(1, 2, 3))).toBe(true);
    expect(isRehabAssignment(tx({ id: 1, typeCode: "SC", description: "placed on the injured list. Left elbow surgery rehab." }))).toBe(false);
    expect(isRehabAssignment(tx({ id: 1, typeCode: "OPT", description: "optioned on a rehab assignment" }))).toBe(false);
  });

  test("only rehab ASGs into that team: rehab-only; an option or any other row makes it real", () => {
    const idx = rehabIndex([rehab(1, 10, 100), rehab(2, 10, 100), rehab(3, 11, 100), tx({ id: 4, personId: 11, toTeamId: 100, typeCode: "OPT", description: "optioned" })]);
    expect(idx.isRehabOnly(10, 100)).toBe(true);
    expect(idx.isRehabOnly(11, 100)).toBe(false);
  });

  test("no transaction into the team in the window is not rehab-only; other teams do not count", () => {
    const idx = rehabIndex([rehab(1, 10, 100), tx({ id: 2, personId: 10, toTeamId: 200, typeCode: "SC" })]);
    expect(idx.isRehabOnly(10, 300)).toBe(false);
    expect(idx.isRehabOnly(10, 100)).toBe(true);
    expect(idx.isRehabOnly(99, 100)).toBe(false);
  });

  test("the fixture: the rehabber to the FCL club is rehab-only, the option is not", () => {
    const rows: MlbTransaction[] = transactionsFixture.transactions.map((t) => ({
      id: t.id,
      ...(t.person ? { personId: t.person.id } : {}),
      ...(t.toTeam ? { toTeamId: t.toTeam.id } : {}),
      typeCode: t.typeCode,
      description: t.description,
    }));
    const idx = rehabIndex(rows);
    expect(idx.isRehabOnly(900103, 900021)).toBe(true);
    expect(idx.isRehabOnly(900107, 900011)).toBe(false);
  });
});

describe("releasesFrom (D2, P4)", () => {
  test("REL with a person: the releasing team is toTeam; DFA, DES and personless rows are not releases", () => {
    const rows: MlbTransaction[] = [
      tx({ id: 1, personId: 10, toTeamId: 100, typeCode: "REL", date: "2026-06-04" }),
      tx({ id: 2, personId: 11, toTeamId: 100, typeCode: "DFA" }),
      tx({ id: 3, personId: 12, toTeamId: 100, typeCode: "DES" }),
      tx({ id: 4, toTeamId: 100, typeCode: "REL" }),
      tx({ id: 5, personId: 13, typeCode: "REL" }),
      tx({ id: 6, personId: 10, toTeamId: 100, typeCode: "REL", date: "2026-06-09" }),
    ];
    expect(releasesFrom(rows)).toEqual([{ personId: 10, teamMlbId: 100, date: "2026-06-09" }]);
  });

  test("the fixture has one release", () => {
    const rows = transactionsFixture.transactions.map((t) => ({
      id: t.id,
      ...(t.person ? { personId: t.person.id } : {}),
      ...(t.toTeam ? { toTeamId: t.toTeam.id } : {}),
      typeCode: t.typeCode,
    }));
    expect(releasesFrom(rows)).toEqual([{ personId: 900110, teamMlbId: 900011 }]);
  });
});

describe("planRelease (BC2)", () => {
  test("ends the stint at S when he is on the team's fullSeason S, else S-1", () => {
    const career = [{ teamId: T, fromYear: 2022 }];
    expect(planRelease(career, { teamId: T, season: S, onRosterThisSeason: true })).toEqual([{ index: 0, toYear: 2026 }]);
    expect(planRelease(career, { teamId: T, season: S, onRosterThisSeason: false })).toEqual([{ index: 0, toYear: 2025 }]);
  });

  test("never below fromYear", () => {
    expect(releaseToYear({ fromYear: 2026, season: S, onRosterThisSeason: false })).toBe(2026);
    expect(planRelease([{ teamId: T, fromYear: 2026 }], { teamId: T, season: S, onRosterThisSeason: false })).toEqual([{ index: 0, toYear: 2026 }]);
  });

  test("only an open stint of that team: closed stints, other teams, manager and undated stints are untouched", () => {
    const career = [
      { teamId: T, fromYear: 2020, toYear: 2024 },
      { teamId: OTHER, fromYear: 2022 },
      { teamId: T, fromYear: 2022, role: "manager" as const },
      { teamId: T },
    ];
    expect(planRelease(career, { teamId: T, season: S, onRosterThisSeason: true })).toEqual([]);
  });
});
