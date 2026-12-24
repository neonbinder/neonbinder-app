import { afterEach, describe, expect, test, vi } from "vitest";
import {
  DEFAULT_INTAKE_THRESHOLDS,
  INTAKE_NUMERIC_SETTINGS,
  PROPOSED_NO_BASE_SCAN_OTHER_BAR,
  PROPOSED_NO_BASE_SCAN_SONNET_BAR,
  resolveIntakeThresholds,
} from "./intakeThresholds";

afterEach(() => vi.restoreAllMocks());

describe("intake thresholds", () => {
  test("the defaults", () => {
    expect(resolveIntakeThresholds({})).toEqual({
      baseBar: 85,
      likelyBaseBar: 70,
      otherBar: 70,
      sonnetBar: 85,
      borderMaxDistance: 20,
      maxReferences: 8,
      noBaseScan: "pass",
      noBaseScanOtherBar: null,
      noBaseScanSonnetBar: null,
      cardsPerOwnerPerDay: 3000,
      cardsPerDay: 5000,
      widePicksEnabled: false,
    });
  });

  test("reads every setting inside its bounds", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(
      resolveIntakeThresholds({
        INTAKE_BASE_BAR: " 90 ",
        INTAKE_LIKELY_BASE_BAR: "75",
        INTAKE_OTHER_BAR: "72",
        INTAKE_SONNET_BAR: "88",
        INTAKE_BORDER_MAX_DISTANCE: "0",
        INTAKE_MAX_REFERENCES: "4",
        INTAKE_NO_BASE_SCAN: "likelyBase",
        INTAKE_NO_BASE_SCAN_OTHER_BAR: String(PROPOSED_NO_BASE_SCAN_OTHER_BAR),
        INTAKE_NO_BASE_SCAN_SONNET_BAR: String(PROPOSED_NO_BASE_SCAN_SONNET_BAR),
        INTAKE_CARDS_PER_OWNER_PER_DAY: "100",
        INTAKE_CARDS_PER_DAY: "200",
        INTAKE_WIDE_PICKS_ENABLED: "true",
      }),
    ).toEqual({
      baseBar: 90,
      likelyBaseBar: 75,
      otherBar: 72,
      sonnetBar: 88,
      borderMaxDistance: 0,
      maxReferences: 4,
      noBaseScan: "likelyBase",
      noBaseScanOtherBar: 80,
      noBaseScanSonnetBar: 90,
      cardsPerOwnerPerDay: 100,
      cardsPerDay: 200,
      widePicksEnabled: true,
    });
    expect(warn).not.toHaveBeenCalled();
  });

  test("an unusable value keeps the default and is warned about, not clamped", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const out = resolveIntakeThresholds({
      INTAKE_BASE_BAR: "8",
      INTAKE_SONNET_BAR: "101",
      INTAKE_BORDER_MAX_DISTANCE: "2.5",
      INTAKE_MAX_REFERENCES: "9",
      INTAKE_CARDS_PER_DAY: "lots",
      INTAKE_NO_BASE_SCAN: "always",
      INTAKE_WIDE_PICKS_ENABLED: "yes",
    });
    expect(out).toEqual(DEFAULT_INTAKE_THRESHOLDS);
    expect(warn).toHaveBeenCalledTimes(7);
  });

  test("blank is unset", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(
      resolveIntakeThresholds({ INTAKE_BASE_BAR: "  ", INTAKE_NO_BASE_SCAN: "" }),
    ).toEqual(DEFAULT_INTAKE_THRESHOLDS);
    expect(warn).not.toHaveBeenCalled();
  });

  test("every default sits inside its own bounds", () => {
    for (const [key, { min, max }] of Object.entries(INTAKE_NUMERIC_SETTINGS)) {
      const value = DEFAULT_INTAKE_THRESHOLDS[key as keyof typeof INTAKE_NUMERIC_SETTINGS];
      if (value === null) continue;
      expect(value).toBeGreaterThanOrEqual(min);
      expect(value).toBeLessThanOrEqual(max);
    }
  });
});
