import { describe, expect, test } from "vitest";
import { APPLY_OVERRUN_MARGIN, DEFAULT_SAFETY_THRESHOLDS, checkApplyOverrun, checkSafetyStop } from "./safetyStop";
import { emptyCounts, safetyCountsOf } from "./runCounts";

const zero = { playersCreated: 0, teamsCreated: 0, leaguesCreated: 0, suggestionsRaised: 0 };

describe("checkSafetyStop (BC1)", () => {
  test("the named defaults", () => {
    expect(DEFAULT_SAFETY_THRESHOLDS).toEqual({
      playersCreated: 1500,
      teamsCreated: 25,
      leaguesCreated: 3,
      suggestionsRaised: 300,
    });
  });

  test("counts at the threshold pass; one over each counter stops", () => {
    expect(checkSafetyStop(DEFAULT_SAFETY_THRESHOLDS)).toEqual({ ok: true, overridden: false, exceeded: [] });
    for (const [counter, limit] of Object.entries(DEFAULT_SAFETY_THRESHOLDS)) {
      const v = checkSafetyStop({ ...zero, [counter]: limit + 1 });
      expect(v.ok).toBe(false);
      expect(v.exceeded).toEqual([{ counter, count: limit + 1, threshold: limit }]);
      if (!v.ok) expect(v.reason).toContain(`limit ${limit}`);
    }
  });

  test("the reason names every counter over its limit", () => {
    const v = checkSafetyStop({ ...zero, playersCreated: 2000, teamsCreated: 30 });
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.reason).toContain("2000 players created (limit 1500)");
      expect(v.reason).toContain("30 teams created (limit 25)");
      expect(v.reason).not.toContain("leagues");
    }
  });

  test("the override lets an over-limit night through and says what it let through", () => {
    const v = checkSafetyStop({ ...zero, leaguesCreated: 9 }, DEFAULT_SAFETY_THRESHOLDS, true);
    expect(v).toEqual({
      ok: true,
      overridden: true,
      exceeded: [{ counter: "leaguesCreated", count: 9, threshold: 3 }],
    });
  });

  test("the override on a quiet night is not 'overridden'", () => {
    expect(checkSafetyStop(zero, DEFAULT_SAFETY_THRESHOLDS, true)).toEqual({ ok: true, overridden: false, exceeded: [] });
  });

  test("custom thresholds", () => {
    expect(checkSafetyStop({ ...zero, teamsCreated: 2 }, { ...DEFAULT_SAFETY_THRESHOLDS, teamsCreated: 1 }).ok).toBe(false);
  });
});

describe("checkApplyOverrun (N1)", () => {
  const plan = { playersCreated: 100, teamsCreated: 2, leaguesCreated: 1, suggestionsRaised: 50 };

  test("running totals at the plan's count plus the margin pass; one more stops, naming the counter", () => {
    const at = { ...plan, playersCreated: plan.playersCreated + APPLY_OVERRUN_MARGIN };
    expect(checkApplyOverrun(at, plan)).toMatchObject({ ok: true, exceeded: [] });
    const over = checkApplyOverrun({ ...at, playersCreated: at.playersCreated + 1 }, plan);
    expect(over.ok).toBe(false);
    expect(over.exceeded).toEqual([
      { counter: "playersCreated", count: 111, threshold: 110 },
    ]);
    if (!over.ok) expect(over.reason).toMatch(/Safety stop: .*111 players created \(limit 110\).*No further chunk/);
  });

  test("without the override the threshold caps it too, even when the plan sat close under it", () => {
    const near = { ...zero, leaguesCreated: 3 };
    // plan 3 + margin 10 would allow 13; the threshold (3) is the ceiling.
    expect(checkApplyOverrun({ ...zero, leaguesCreated: 4 }, near).ok).toBe(false);
    expect(checkApplyOverrun({ ...zero, leaguesCreated: 3 }, near).ok).toBe(true);
  });

  test("with the override only the plan's count plus the margin caps it", () => {
    const big = { ...zero, playersCreated: 9000 };
    expect(checkApplyOverrun({ ...zero, playersCreated: 9000 + APPLY_OVERRUN_MARGIN }, big, DEFAULT_SAFETY_THRESHOLDS, true).ok).toBe(true);
    expect(checkApplyOverrun({ ...zero, playersCreated: 9000 + APPLY_OVERRUN_MARGIN + 1 }, big, DEFAULT_SAFETY_THRESHOLDS, true).ok).toBe(false);
    // And without it the same night would already have been stopped by the plan, so apply never gets this far.
    expect(checkApplyOverrun({ ...zero, playersCreated: 1501 }, big).ok).toBe(false);
  });

  test("a counter the plan did not count is held to the margin", () => {
    expect(checkApplyOverrun({ ...zero, teamsCreated: APPLY_OVERRUN_MARGIN }, zero).ok).toBe(true);
    expect(checkApplyOverrun({ ...zero, teamsCreated: APPLY_OVERRUN_MARGIN + 1 }, zero).ok).toBe(false);
  });
});

describe("checkApplyOverrun: suggestions are held to the threshold, not the plan's estimate", () => {
  const plan = { playersCreated: 4000, teamsCreated: 0, leaguesCreated: 0, suggestionsRaised: 92 };
  test("with the override, suggestions past the plan but under the threshold go on", () => {
    expect(checkApplyOverrun({ ...plan, suggestionsRaised: 103 }, plan, DEFAULT_SAFETY_THRESHOLDS, true).ok).toBe(true);
    expect(
      checkApplyOverrun({ ...plan, suggestionsRaised: DEFAULT_SAFETY_THRESHOLDS.suggestionsRaised + 1 }, plan, DEFAULT_SAFETY_THRESHOLDS, true).ok,
    ).toBe(false);
  });
  test("a plan above the threshold keeps its own count plus the margin", () => {
    const big = { ...plan, suggestionsRaised: 400 };
    expect(checkApplyOverrun({ ...big, suggestionsRaised: 400 + APPLY_OVERRUN_MARGIN }, big, DEFAULT_SAFETY_THRESHOLDS, true).ok).toBe(true);
    expect(checkApplyOverrun({ ...big, suggestionsRaised: 401 + APPLY_OVERRUN_MARGIN }, big, DEFAULT_SAFETY_THRESHOLDS, true).ok).toBe(false);
  });
  test("creates still stop at the plan plus the margin", () => {
    expect(checkApplyOverrun({ ...plan, playersCreated: 4000 + APPLY_OVERRUN_MARGIN + 1 }, plan, DEFAULT_SAFETY_THRESHOLDS, true).ok).toBe(false);
  });
});

describe("swapped ids count with the suggestions (NEO-817)", () => {
  const counts = (suggestionsRaised: number, idsSwapped: number) => ({ ...emptyCounts(), suggestionsRaised, idsSwapped });

  test("the safety stop reads suggestions plus swaps and leaves the counts themselves apart", () => {
    const total = counts(200, 101);
    expect(safetyCountsOf(total).suggestionsRaised).toBe(301);
    expect(total.suggestionsRaised).toBe(200);
    expect(total.idsSwapped).toBe(101);
  });

  test("at the limit passes; one over stops, with a message that says swaps are counted", () => {
    expect(checkSafetyStop(safetyCountsOf(counts(150, 150))).ok).toBe(true);
    const v = checkSafetyStop(safetyCountsOf(counts(150, 151)));
    expect(v.ok).toBe(false);
    if (v.ok) return;
    expect(v.reason).toMatch(/301 suggestions raised \(limit 300\)\. Suggestions count the ids swapped to the newest as well\. Nothing was written/);
    expect(checkSafetyStop(safetyCountsOf(counts(0, 301)), DEFAULT_SAFETY_THRESHOLDS, true).ok).toBe(true);
  });

  test("a stop on another counter does not carry the swap note", () => {
    const v = checkSafetyStop({ ...zero, leaguesCreated: 9 });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).not.toMatch(/swapped/);
  });

  test("the apply phase stops past the same limit", () => {
    // Without the override the apply stops past the threshold, swaps counted; with it, past the plan's count plus the margin.
    const plan = safetyCountsOf(counts(0, 301));
    const v = checkApplyOverrun(safetyCountsOf(counts(0, 301)), plan);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(/301 suggestions raised \(limit 300\).* Suggestions count the ids swapped to the newest as well\./);
    expect(checkApplyOverrun(safetyCountsOf(counts(0, 301 + APPLY_OVERRUN_MARGIN)), plan, DEFAULT_SAFETY_THRESHOLDS, true).ok).toBe(true);
    expect(checkApplyOverrun(safetyCountsOf(counts(0, 302 + APPLY_OVERRUN_MARGIN)), plan, DEFAULT_SAFETY_THRESHOLDS, true).ok).toBe(false);
  });
});
