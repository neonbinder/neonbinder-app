import { describe, expect, test } from "vitest";
import type { Id } from "../../_generated/dataModel";
import { classifyStint, planRelease, rehabIndex, releaseToYear, releasesFrom } from "./stints";

const team = (s: string) => s as Id<"teams">;
const A = team("a");
const B = team("b");
const S = 2026;

describe("classifyStint", () => {
  test("an open stint of the team covers the season; an undated one does too", () => {
    expect(classifyStint([{ teamId: A, fromYear: 2021 }], { teamId: A, season: S })).toEqual({ kind: "present" });
    expect(classifyStint([{ teamId: A }], { teamId: A, season: S })).toEqual({ kind: "present" });
  });

  test("present beats rehab: a rehab visit never undoes or re-adds an existing stint", () => {
    expect(classifyStint([{ teamId: A, fromYear: S, toYear: S }], { teamId: A, season: S, rehabOnly: true })).toEqual({
      kind: "present",
    });
  });

  test("a managing stint of the club does not count as a playing stint, nor get extended", () => {
    const career = [{ teamId: A, fromYear: 2024, toYear: S - 1, role: "manager" as const }];
    expect(classifyStint(career, { teamId: A, season: S })).toMatchObject({ kind: "new" });
  });

  test("a stint that ended two seasons ago is not extended: a new one is added", () => {
    expect(classifyStint([{ teamId: A, fromYear: 2020, toYear: S - 2 }], { teamId: A, season: S })).toMatchObject({
      kind: "new",
    });
  });

  test("a stint of another club that ended last season is not this club's to extend", () => {
    expect(classifyStint([{ teamId: B, fromYear: 2020, toYear: S - 1 }], { teamId: A, season: S })).toMatchObject({
      kind: "new",
    });
  });

  test("a rehab-only new stint is skipped, never extended", () => {
    expect(classifyStint([{ teamId: A, fromYear: 2020, toYear: S - 1 }], { teamId: A, season: S, rehabOnly: true })).toEqual({
      kind: "skipped-rehab",
    });
  });
});

describe("releases", () => {
  test("planRelease closes every open playing stint of the club and nothing else", () => {
    const career = [
      { teamId: A, fromYear: 2018, toYear: 2019 },
      { teamId: A, fromYear: 2022 },
      { teamId: B, fromYear: 2022 },
      { teamId: A, fromYear: 2023, role: "manager" as const },
      { teamId: A },
    ];
    expect(planRelease(career, { teamId: A, season: S, onRosterThisSeason: false })).toEqual([
      { index: 1, toYear: S - 1 },
    ]);
  });

  test("releaseToYear never goes below the stint's start", () => {
    expect(releaseToYear({ fromYear: S, season: S, onRosterThisSeason: false })).toBe(S);
    expect(releaseToYear({ fromYear: S + 1, season: S, onRosterThisSeason: true })).toBe(S + 1);
  });

  test("releasesFrom keeps the latest date per person and club, and only REL rows with a person and a club", () => {
    const rows = [
      { id: 1, personId: 900801, toTeamId: 900511, typeCode: "REL", date: "2026-06-01" },
      { id: 2, personId: 900801, toTeamId: 900511, typeCode: "REL", date: "2026-07-01" },
      { id: 3, personId: 900801, toTeamId: 900512, typeCode: "REL", date: "2026-05-01" },
      { id: 4, personId: 900802, toTeamId: 900511, typeCode: "DFA" },
      { id: 5, toTeamId: 900511, typeCode: "REL" },
      { id: 6, personId: 900803, typeCode: "REL" },
    ];
    expect(releasesFrom(rows)).toEqual([
      { personId: 900801, teamMlbId: 900511, date: "2026-07-01" },
      { personId: 900801, teamMlbId: 900512, date: "2026-05-01" },
    ]);
  });
});

describe("rehabIndex", () => {
  const rehab = { id: 1, personId: 900801, toTeamId: 900511, typeCode: "ASG", description: "Sent on a rehab assignment to X." };
  test("a rehab row alone is rehab-only; a later real assignment to that club is not", () => {
    expect(rehabIndex([rehab]).isRehabOnly(900801, 900511)).toBe(true);
    const real = { id: 2, personId: 900801, toTeamId: 900511, typeCode: "ASG", description: "Assigned to X." };
    expect(rehabIndex([rehab, real]).isRehabOnly(900801, 900511)).toBe(false);
  });
  test("a rehab to one club says nothing of another club, and the word alone is not a rehab", () => {
    const idx = rehabIndex([
      rehab,
      { id: 3, personId: 900802, toTeamId: 900511, typeCode: "SC", description: "Placed on the injured list; rehab ongoing." },
    ]);
    expect(idx.isRehabOnly(900801, 900512)).toBe(false);
    expect(idx.isRehabOnly(900802, 900511)).toBe(false);
  });
});
