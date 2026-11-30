import { describe, expect, test } from "vitest";
import {
  checkSafetyStop,
  DEFAULT_SAFETY_THRESHOLDS,
  SAFETY_COUNTERS,
  type SafetyCounts,
} from "./safetyStop";

const zero: SafetyCounts = { playersCreated: 0, teamsCreated: 0, leaguesCreated: 0, suggestionsRaised: 0 };

describe("checkSafetyStop at every threshold", () => {
  for (const counter of SAFETY_COUNTERS) {
    const limit = DEFAULT_SAFETY_THRESHOLDS[counter];
    test(`${counter}: exactly ${limit} passes, ${limit + 1} stops, and the override lets it through`, () => {
      expect(checkSafetyStop({ ...zero, [counter]: limit })).toEqual({
        ok: true,
        overridden: false,
        exceeded: [],
      });
      const over = checkSafetyStop({ ...zero, [counter]: limit + 1 });
      expect(over.ok).toBe(false);
      expect(over.exceeded).toEqual([{ counter, count: limit + 1, threshold: limit }]);
      const forced = checkSafetyStop({ ...zero, [counter]: limit + 1 }, DEFAULT_SAFETY_THRESHOLDS, true);
      expect(forced).toMatchObject({ ok: true, overridden: true });
    });
  }

  test("the override on a night under every limit is not reported as overridden", () => {
    expect(checkSafetyStop(zero, DEFAULT_SAFETY_THRESHOLDS, true)).toMatchObject({ ok: true, overridden: false });
  });

  test("one counter at its limit and another over it still stops, naming only the one over", () => {
    const v = checkSafetyStop({
      ...zero,
      teamsCreated: DEFAULT_SAFETY_THRESHOLDS.teamsCreated,
      playersCreated: DEFAULT_SAFETY_THRESHOLDS.playersCreated + 1,
    });
    expect(v.ok).toBe(false);
    expect(v.exceeded.map((e) => e.counter)).toEqual(["playersCreated"]);
    if (!v.ok) expect(v.reason).not.toMatch(/teams created/);
  });
});
