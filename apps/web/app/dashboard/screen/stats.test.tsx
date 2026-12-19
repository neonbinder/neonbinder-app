/**
 * NEO-853, NEO-912 — which stat widgets are on offer, in Jason's order, with their
 * numbers and words: sales today, sales this week, runs sorted this week, runs
 * sorted today. A zero is left out; the sales totals not answered offers none.
 */

import { describe, expect, it } from "vitest";
import type { IntakeInProgress, SalesTotals } from "../fake-data";
import { sortedLabel, sortedTodayLabel, statWidgets } from "./stats";

const intake = (week: number, today: number): IntakeInProgress => ({
  total: 0,
  needsYou: 0,
  unidentified: 0,
  uploads: [],
  sortedThisWeek: week,
  sortedToday: today,
});

const totals = (over: Partial<SalesTotals> = {}): SalesTotals => ({
  today: { cents: 4250, orders: 3, more: false },
  week: { cents: 31000, orders: 11, more: false },
  ...over,
});

const line = (w: ReturnType<typeof statWidgets>) => w.map((x) => `${x.key}: ${x.value} / ${x.words}`);

describe("statWidgets", () => {
  it("offers the four in Jason's order, dollars as the Sales tab writes them, with the order count", () => {
    expect(line(statWidgets(totals(), intake(6, 2)))).toEqual([
      "salesToday: $42.50 / 3 orders sold today",
      "salesWeek: $310.00 / 11 orders sold this week",
      "runsWeek: 6 / runs sorted this week",
      "runsToday: 2 / runs sorted today",
    ]);
  });

  it("lights sales green and runs blue", () => {
    expect(statWidgets(totals(), intake(1, 1)).map((w) => w.tone)).toEqual(["green", "green", "blue", "blue"]);
  });

  it("leaves out every widget whose number is zero", () => {
    const zero = { cents: 0, orders: 0, more: false };
    expect(statWidgets(totals({ today: zero }), intake(6, 0)).map((w) => w.key)).toEqual(["salesWeek", "runsWeek"]);
    expect(statWidgets(totals({ today: zero, week: zero }), intake(0, 0))).toEqual([]);
    expect(statWidgets(totals(), intake(0, 0)).map((w) => w.key)).toEqual(["salesToday", "salesWeek"]);
  });

  it("says one order and one run in the singular", () => {
    const w = statWidgets(totals({ today: { cents: 1000, orders: 1, more: false } }), intake(1, 1));
    expect(w[0].words).toBe("1 order sold today");
    expect(w[2].words).toBe("run sorted this week");
    expect(w[3].words).toBe("run sorted today");
    expect(sortedTodayLabel(2)).toBe("runs sorted today");
    expect(sortedLabel(1)).toBe("run sorted this week");
    expect(sortedLabel(20)).toBe("runs sorted this week");
  });

  it("draws a read that stopped early as a floor: N+ orders, and a plus on the dollars", () => {
    const w = statWidgets(totals({ week: { cents: 99900, orders: 300, more: true } }), null);
    expect(line(w)).toEqual(["salesToday: $42.50 / 3 orders sold today", "salesWeek: $999.00+ / 300+ orders sold this week"]);
    expect(statWidgets({ today: { cents: 1000, orders: 20, more: true }, week: { cents: 50000, orders: 20, more: true } }, null).map((x) => x.words)).toEqual([
      "20+ orders sold today",
      "20+ orders sold this week",
    ]);
  });

  it("the sales totals not answered: no widget at all, so a late one never lands above the runs", () => {
    expect(statWidgets(undefined, intake(6, 2))).toEqual([]);
  });

  it("the hopper still loading: the two runs widgets wait, the sales ones draw", () => {
    expect(statWidgets(totals(), null).map((w) => w.key)).toEqual(["salesToday", "salesWeek"]);
  });
});
