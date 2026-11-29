import { describe, expect, test } from "vitest";
import seasons from "./__fixtures__/seasons.json";
import {
  WINDOW_DAYS,
  earliestSeasonStart,
  seasonStartDate,
  transactionWindows,
} from "./transactionWindow";

const at = (iso: string): number => Date.parse(iso);

describe("transactionWindows (P5)", () => {
  test("a rerun reads from the last successful start minus a day, through today: one window", () => {
    expect(
      transactionWindows({ lastSuccessStartedAt: at("2026-11-27T10:00:05Z"), now: at("2026-11-28T10:00:00Z") }),
    ).toEqual([{ startDate: "2026-11-26", endDate: "2026-11-28" }]);
  });

  test("the first run starts at the season start, in consecutive windows of at most a month", () => {
    const w = transactionWindows({ firstRunStartDate: "2026-03-25", now: at("2026-11-28T10:00:00Z") });
    expect(w[0].startDate).toBe("2026-03-25");
    expect(w.at(-1)?.endDate).toBe("2026-11-28");
    expect(w.length).toBeGreaterThan(1);
    for (let i = 0; i < w.length; i++) {
      const days = (Date.parse(w[i].endDate) - Date.parse(w[i].startDate)) / 86_400_000 + 1;
      expect(days).toBeLessThanOrEqual(WINDOW_DAYS);
      if (i > 0) {
        // no gap and no overlap
        expect(Date.parse(w[i].startDate) - Date.parse(w[i - 1].endDate)).toBe(86_400_000);
      }
    }
  });

  test("a cursor wins over the first-run start; neither is no windows (never a guess)", () => {
    const w = transactionWindows({
      lastSuccessStartedAt: at("2026-11-27T10:00:00Z"),
      firstRunStartDate: "2026-03-25",
      now: at("2026-11-28T10:00:00Z"),
    });
    expect(w).toHaveLength(1);
    expect(transactionWindows({ now: at("2026-11-28T10:00:00Z") })).toEqual([]);
  });

  test("a cursor older than the season start reads from the season start, never earlier (S3)", () => {
    const w = transactionWindows({
      lastSuccessStartedAt: at("2025-12-01T10:00:00Z"),
      seasonStartDate: "2026-03-25",
      now: at("2026-04-10T10:00:00Z"),
    });
    expect(w).toEqual([{ startDate: "2026-03-25", endDate: "2026-04-10" }]);
  });

  test("a cursor inside the season keeps its own day of overlap; the floor never moves it later", () => {
    expect(
      transactionWindows({
        lastSuccessStartedAt: at("2026-06-10T10:00:00Z"),
        seasonStartDate: "2026-03-25",
        now: at("2026-06-11T10:00:00Z"),
      }),
    ).toEqual([{ startDate: "2026-06-09", endDate: "2026-06-11" }]);
    // The day before the season starts is still the season's first day.
    expect(
      transactionWindows({
        lastSuccessStartedAt: at("2026-03-25T10:00:00Z"),
        seasonStartDate: "2026-03-25",
        now: at("2026-03-26T10:00:00Z"),
      }),
    ).toEqual([{ startDate: "2026-03-25", endDate: "2026-03-26" }]);
  });

  test("an unreadable season start is no floor (the cursor stands)", () => {
    expect(
      transactionWindows({
        lastSuccessStartedAt: at("2026-11-27T10:00:00Z"),
        seasonStartDate: "not a date",
        now: at("2026-11-28T10:00:00Z"),
      }),
    ).toEqual([{ startDate: "2026-11-26", endDate: "2026-11-28" }]);
  });

  test("a start in the future is clamped to today", () => {
    expect(transactionWindows({ firstRunStartDate: "2027-03-25", now: at("2026-11-28T10:00:00Z") })).toEqual([
      { startDate: "2026-11-28", endDate: "2026-11-28" },
    ]);
  });
});

describe("season start", () => {
  test("regularSeasonStartDate, else seasonStartDate; the earliest across sports", () => {
    expect(seasonStartDate({ seasonId: 2026, regularSeasonStartDate: "2026-03-25", seasonStartDate: "2026-02-20" })).toBe("2026-03-25");
    expect(seasonStartDate({ seasonId: 2026, seasonStartDate: "2026-02-20" })).toBe("2026-02-20");
    const all = Object.values(seasons).map((s) => ({ ...s.seasons[0], seasonId: Number(s.seasons[0].seasonId) }));
    expect(earliestSeasonStart(all)).toBe("2026-03-25");
    expect(earliestSeasonStart([{ seasonId: 2026 }])).toBeUndefined();
  });
});
