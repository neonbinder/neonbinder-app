/**
 * NEO-772 (C3): the college stint rules: production's `classifyStint` and
 * the D16 fill (an undated stint gets {S,S}; a dated one is untouched; two
 * undated are both left alone).
 */
import { describe, expect, test } from "vitest";
import type { Id } from "../../_generated/dataModel";
import {
  applyUndatedFill,
  classifyStint,
  planCollegeStint,
  planUndatedFill,
  type StoredStint,
} from "./stints";

const TEAM = "npl" as Id<"teams">;
const OTHER = "mes" as Id<"teams">;
const S = 2025;

describe("planUndatedFill (D16)", () => {
  test("exactly one undated stint of the team: dated {S,S}", () => {
    const career: StoredStint[] = [{ teamId: TEAM }];
    expect(planUndatedFill(career, { teamId: TEAM, season: S })).toEqual({
      kind: "fill",
      index: 0,
      fromYear: S,
      toYear: S,
    });
    expect(applyUndatedFill(career, { kind: "fill", index: 0, fromYear: S, toYear: S }, { teamId: TEAM })).toEqual([
      { teamId: TEAM, fromYear: S, toYear: S },
    ]);
    // Never a mutation of the input.
    expect(career).toEqual([{ teamId: TEAM }]);
  });

  test("a stint with any year set is never touched: not filled, not counted as undated", () => {
    expect(planUndatedFill([{ teamId: TEAM, fromYear: 2022 }], { teamId: TEAM, season: S })).toBeNull();
    expect(planUndatedFill([{ teamId: TEAM, toYear: 2022 }], { teamId: TEAM, season: S })).toBeNull();
    expect(planUndatedFill([{ teamId: TEAM, fromYear: 2022, toYear: 2023 }], { teamId: TEAM, season: S })).toBeNull();
  });

  test("a dated stint of the team and role that already covers S: the undated one is not filled (the season is present)", () => {
    const covered: StoredStint[] = [{ teamId: TEAM, fromYear: 2024, toYear: 2026 }, { teamId: TEAM }];
    expect(planUndatedFill(covered, { teamId: TEAM, season: S })).toBeNull();
    // Exactly S, and an open stint that started by S, also cover it.
    expect(planUndatedFill([{ teamId: TEAM, fromYear: S, toYear: S }, { teamId: TEAM }], { teamId: TEAM, season: S })).toBeNull();
    expect(planUndatedFill([{ teamId: TEAM, fromYear: 2020 }, { teamId: TEAM }], { teamId: TEAM, season: S })).toBeNull();
    // A stint that ends before S, or starts after it, does not.
    expect(planUndatedFill([{ teamId: TEAM, fromYear: 2026 }, { teamId: TEAM }], { teamId: TEAM, season: S })).not.toBeNull();
    // Another team's or another role's covering stint does not.
    expect(planUndatedFill([{ teamId: OTHER, fromYear: 2024, toYear: 2026 }, { teamId: TEAM }], { teamId: TEAM, season: S })).not.toBeNull();
    expect(
      planUndatedFill([{ teamId: TEAM, fromYear: 2024, toYear: 2026, role: "manager" }, { teamId: TEAM }], { teamId: TEAM, season: S }),
    ).not.toBeNull();
  });

  test("two undated stints of the team and role: neither is filled", () => {
    expect(planUndatedFill([{ teamId: TEAM }, { teamId: TEAM }], { teamId: TEAM, season: S })).toBeNull();
  });

  test("a dated stint beside one undated stint does not stop the undated one being filled", () => {
    const career: StoredStint[] = [{ teamId: TEAM, fromYear: 2020, toYear: 2021 }, { teamId: TEAM }];
    expect(planUndatedFill(career, { teamId: TEAM, season: S })).toMatchObject({ index: 1 });
  });

  test("only the team and the role asked for: another team's, or a manager stint, is not filled", () => {
    expect(planUndatedFill([{ teamId: OTHER }], { teamId: TEAM, season: S })).toBeNull();
    expect(planUndatedFill([{ teamId: TEAM, role: "manager" }], { teamId: TEAM, season: S })).toBeNull();
    expect(
      planUndatedFill([{ teamId: TEAM, role: "manager" }], { teamId: TEAM, season: S, role: "manager" }),
    ).toMatchObject({ index: 0 });
  });

  test("a stale index writes nothing", () => {
    const fill = { kind: "fill" as const, index: 0, fromYear: S, toYear: S };
    expect(applyUndatedFill([{ teamId: TEAM, fromYear: 2020, toYear: 2020 }], fill, { teamId: TEAM })).toBeNull();
    expect(applyUndatedFill([], fill, { teamId: TEAM })).toBeNull();
    expect(applyUndatedFill([{ teamId: OTHER }], fill, { teamId: TEAM })).toBeNull();
  });
});

describe("planCollegeStint (P7a)", () => {
  test("a holder with one undated stint: the fill, in place of the `present` classifyStint would say", () => {
    const career: StoredStint[] = [{ teamId: TEAM }];
    expect(classifyStint(career, { teamId: TEAM, season: S })).toEqual({ kind: "present" });
    expect(planCollegeStint(career, TEAM, S)).toMatchObject({ kind: "fill", index: 0 });
  });

  test("after the first season dates the stint, the next season extends it", () => {
    const filled = applyUndatedFill([{ teamId: TEAM }], { kind: "fill", index: 0, fromYear: 2024, toYear: 2024 }, { teamId: TEAM });
    expect(planCollegeStint(filled as StoredStint[], TEAM, 2025)).toEqual({ kind: "extend", index: 0, toYear: 2025 });
  });

  test("two undated stints: nothing is filled and nothing is added (`present`)", () => {
    expect(planCollegeStint([{ teamId: TEAM }, { teamId: TEAM }], TEAM, S)).toEqual({ kind: "present" });
  });

  test("a dated stint is untouched: the season is classified as usual", () => {
    expect(planCollegeStint([{ teamId: TEAM, fromYear: 2024, toYear: 2024 }], TEAM, S)).toEqual({
      kind: "extend",
      index: 0,
      toYear: S,
    });
    expect(planCollegeStint([{ teamId: TEAM, fromYear: S, toYear: S }], TEAM, S)).toEqual({ kind: "present" });
    expect(planCollegeStint([], TEAM, S)).toEqual({
      kind: "new",
      stint: { teamId: TEAM, fromYear: S, toYear: S },
    });
  });

  test("a playing season never extends a manager stint", () => {
    expect(planCollegeStint([{ teamId: TEAM, fromYear: 2024, toYear: 2024, role: "manager" }], TEAM, S)).toMatchObject({
      kind: "new",
    });
  });

  test("the adopted-in-the-same-chunk case: the fresh career the loader left is filled by the same helper (P7b)", () => {
    // The loader adds nothing for a player holding an undated stint (`stintAlreadyPresent`):
    // the writer reads his career again and asks the same helper.
    const fresh: StoredStint[] = [{ teamId: TEAM }];
    const fill = planUndatedFill(fresh, { teamId: TEAM, season: S });
    expect(fill && applyUndatedFill(fresh, fill, { teamId: TEAM })).toEqual([
      { teamId: TEAM, fromYear: S, toYear: S },
    ]);
  });
});

describe("D16 adversarial (NEO-772)", () => {
  const fill = (career: StoredStint[], role?: "manager") =>
    planUndatedFill(career, { teamId: TEAM, season: S, ...(role ? { role } : {}) });

  test("an open stint (fromYear only) already running at S covers the season: no fill", () => {
    expect(fill([{ teamId: TEAM, fromYear: 2023 }, { teamId: TEAM }])).toBeNull();
  });

  test("a stint with only toYear = S covers the season: no fill", () => {
    expect(fill([{ teamId: TEAM, toYear: S }, { teamId: TEAM }])).toBeNull();
  });

  test("a stint with only toYear is dated: it is never the stint that gets filled", () => {
    expect(fill([{ teamId: TEAM, toYear: 2020 }])).toBeNull();
  });

  test("a dated stint that ended before S, or starts after S, does not cover it: the undated one is filled", () => {
    expect(fill([{ teamId: TEAM, fromYear: 2018, toYear: S - 1 }, { teamId: TEAM }])).toMatchObject({ index: 1 });
    expect(fill([{ teamId: TEAM, fromYear: S + 2 }, { teamId: TEAM }])).toMatchObject({ index: 1 });
  });

  test("a dated PLAYING stint covering S does not stop a manager fill, nor the reverse", () => {
    expect(fill([{ teamId: TEAM, fromYear: 2020, toYear: S }, { teamId: TEAM, role: "manager" }], "manager")).toMatchObject({
      index: 1,
    });
    expect(fill([{ teamId: TEAM, fromYear: 2020, toYear: S, role: "manager" }, { teamId: TEAM }])).toMatchObject({ index: 1 });
  });

  test("another team's undated stint is never the one filled", () => {
    expect(fill([{ teamId: OTHER }])).toBeNull();
  });

  test("a fill never mutates the career it reads, and leaves every other stint as it was", () => {
    const career: StoredStint[] = [{ teamId: OTHER, fromYear: 2019, toYear: 2020 }, { teamId: TEAM }];
    const frozen = career.map((s) => Object.freeze({ ...s }));
    const plan = fill(frozen as StoredStint[]);
    expect(plan).not.toBeNull();
    const next = applyUndatedFill(frozen as StoredStint[], plan!, { teamId: TEAM });
    expect(next).toEqual([{ teamId: OTHER, fromYear: 2019, toYear: 2020 }, { teamId: TEAM, fromYear: S, toYear: S }]);
    expect(career[1]).toEqual({ teamId: TEAM });
  });

  test("an index that now points at a dated or other-team stint writes nothing", () => {
    const f = { kind: "fill" as const, index: 0, fromYear: S, toYear: S };
    expect(applyUndatedFill([{ teamId: TEAM, toYear: 2020 }], f, { teamId: TEAM })).toBeNull();
    expect(applyUndatedFill([{ teamId: OTHER }], f, { teamId: TEAM })).toBeNull();
    expect(applyUndatedFill([{ teamId: TEAM, role: "manager" }], f, { teamId: TEAM })).toBeNull();
  });

  test("planCollegeStint: an undated stint beside a covering dated one is `present`, not a fill and not a new stint", () => {
    const got = planCollegeStint([{ teamId: TEAM, fromYear: 2023, toYear: S }, { teamId: TEAM }], TEAM, S);
    expect(got.kind).toBe("present");
  });
});
