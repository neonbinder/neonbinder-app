/** NEO-854 — the count rules the dialog, the hook and the server share. */

import { describe, expect, test } from "vitest";
import {
  checklistCountOf,
  marketplaceCountOf,
  pairEligible,
  rowCardCount,
  usableCountLines,
  type CountLine,
} from "./parallelGroupingCounts";

describe("pairEligible", () => {
  test("strict: both counts known and equal, nothing else", () => {
    expect(pairEligible(20, 20, "strict")).toBe(true);
    expect(pairEligible(20, 10, "strict")).toBe(false);
    expect(pairEligible(undefined, 10, "strict")).toBe(false);
    expect(pairEligible(20, undefined, "strict")).toBe(false);
    expect(pairEligible(undefined, undefined, "strict")).toBe(false);
  });

  test("mismatch: only a known difference blocks", () => {
    expect(pairEligible(20, 20, "mismatch")).toBe(true);
    expect(pairEligible(20, 10, "mismatch")).toBe(false);
    expect(pairEligible(undefined, 10, "mismatch")).toBe(true);
    expect(pairEligible(20, undefined, "mismatch")).toBe(true);
    expect(pairEligible(undefined, undefined, "mismatch")).toBe(true);
  });
});

describe("a row's count", () => {
  const line = (over: Partial<CountLine>): CountLine => ({
    side: "bsc",
    kind: "checklist",
    status: "ok",
    platformValue: "a",
    rowCount: 5,
    ...over,
  });

  test("the linked sections summed; none is unknown, never zero", () => {
    expect(checklistCountOf([{ rowCount: 10 }, { rowCount: 4 }])).toBe(14);
    expect(checklistCountOf([])).toBeUndefined();
    expect(checklistCountOf([{ rowCount: 0 }])).toBeUndefined();
  });

  test("only a finished checklist fetch that said how many is read", () => {
    const lines = usableCountLines([
      line({}),
      line({ kind: "options" }),
      line({ status: "failed" }),
      line({ rowCount: undefined }),
      line({ platformValue: undefined }),
    ]);
    expect(lines).toHaveLength(1);
  });

  test("BuySportsCards first, then SportLots, summed over the sets held on a side", () => {
    const row = { platformData: { bsc: { b0: "a", b1: "b" }, sportlots: { s0: "9" } } };
    const lines = usableCountLines([
      line({ platformValue: "a", rowCount: 5 }),
      line({ platformValue: "b", rowCount: 7 }),
      line({ side: "sportlots", platformValue: "9", rowCount: 99 }),
    ]);
    expect(marketplaceCountOf(row, lines)).toBe(12);
    expect(marketplaceCountOf({ platformData: { sportlots: { s0: "9" } } }, lines)).toBe(99);
    expect(marketplaceCountOf({ platformData: {} }, lines)).toBeUndefined();
  });

  test("the checklist count wins over the marketplace's", () => {
    const row = { platformData: { bsc: { b0: "a" } } };
    const lines = usableCountLines([line({})]);
    expect(rowCardCount(3, row, lines)).toBe(3);
    expect(rowCardCount(undefined, row, lines)).toBe(5);
  });
});
