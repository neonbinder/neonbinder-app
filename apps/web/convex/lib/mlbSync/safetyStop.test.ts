import { describe, expect, test } from "vitest";
import { DEFAULT_SAFETY_THRESHOLDS, checkSafetyStop } from "./safetyStop";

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
