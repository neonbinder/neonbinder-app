/**
 * NEO-729 — `fetchLineCounts`: a marketplace set's card count from the Fetch
 * step's lines, for the Reconcile steps.
 */

import { describe, expect, test } from "vitest";
import { fetchLineCounts, type FetchCountLine } from "./fetch-line-counts";

const line = (over: Partial<FetchCountLine>): FetchCountLine => ({
  side: "bsc",
  kind: "checklist",
  status: "ok",
  platformValue: "b1",
  variantTypeId: "vtInserts",
  rowCount: 10,
  ...over,
});

describe("fetchLineCounts", () => {
  test("keys a count by side and the marketplace's own id", () => {
    const counts = fetchLineCounts(
      [line({ side: "bsc", platformValue: "b1", rowCount: 12 }), line({ side: "sportlots", platformValue: "s1", rowCount: 7 })],
      "vtInserts",
    );
    expect(counts.get("bsc:b1")).toBe(12);
    expect(counts.get("sportlots:s1")).toBe(7);
    expect(counts.size).toBe(2);
  });

  test("counts only lines that fetched ok", () => {
    const counts = fetchLineCounts(
      [
        line({ platformValue: "ok", status: "ok", rowCount: 5 }),
        line({ platformValue: "wait", status: "waiting", rowCount: 5 }),
        line({ platformValue: "busy", status: "fetching", rowCount: 5 }),
        line({ platformValue: "bad", status: "failed", rowCount: 5 }),
      ],
      "vtInserts",
    );
    expect([...counts.keys()]).toEqual(["bsc:ok"]);
  });

  test("an options line is ignored, even one that carries an id and a count", () => {
    const counts = fetchLineCounts(
      [
        line({ kind: "options", platformValue: "b1", rowCount: 99 }),
        line({ kind: "options", platformValue: "b2", rowCount: 5 }),
        line({ kind: "checklist", platformValue: "b2", rowCount: 8 }),
      ],
      "vtInserts",
    );
    expect(counts.has("bsc:b1")).toBe(false);
    expect(counts.get("bsc:b2")).toBe(8);
  });

  test("a line with no row count or no id gives nothing", () => {
    const counts = fetchLineCounts(
      [line({ platformValue: "none", rowCount: undefined }), line({ platformValue: undefined, rowCount: 3 })],
      "vtInserts",
    );
    expect(counts.size).toBe(0);
  });

  test("sums the lines a set fanned out into", () => {
    const counts = fetchLineCounts(
      [
        line({ platformValue: "b1", rowCount: 40 }),
        line({ platformValue: "b1", rowCount: 25 }),
        line({ platformValue: "b1", status: "failed", rowCount: 99 }),
      ],
      "vtInserts",
    );
    expect(counts.get("bsc:b1")).toBe(65);
  });

  test("prefers the lines under this variant type", () => {
    const counts = fetchLineCounts(
      [
        line({ platformValue: "b1", variantTypeId: "vtParallels", rowCount: 100 }),
        line({ platformValue: "b1", variantTypeId: "vtInserts", rowCount: 30 }),
        line({ platformValue: "b1", variantTypeId: "vtInserts", rowCount: 20 }),
      ],
      "vtInserts",
    );
    expect(counts.get("bsc:b1")).toBe(50);
  });

  test("falls back to another type's lines when exactly one other type holds the id", () => {
    const counts = fetchLineCounts(
      [
        line({ platformValue: "b1", variantTypeId: "vtParallels", rowCount: 18 }),
        line({ platformValue: "b1", variantTypeId: "vtParallels", rowCount: 4 }),
      ],
      "vtInserts",
    );
    expect(counts.get("bsc:b1")).toBe(22);
  });

  test("two other types holding the id is a tie, and a tie has no count", () => {
    const counts = fetchLineCounts(
      [
        line({ platformValue: "b1", variantTypeId: "vtParallels", rowCount: 18 }),
        line({ platformValue: "b1", variantTypeId: "vtOther", rowCount: 18 }),
        line({ platformValue: "b2", variantTypeId: "vtParallels", rowCount: 6 }),
      ],
      "vtInserts",
    );
    expect(counts.has("bsc:b1")).toBe(false);
    expect(counts.get("bsc:b2")).toBe(6);
  });

  test("a failed line under this type does not hide another type's count", () => {
    const counts = fetchLineCounts(
      [
        line({ platformValue: "b1", variantTypeId: "vtInserts", status: "failed", rowCount: 9 }),
        line({ platformValue: "b1", variantTypeId: "vtParallels", rowCount: 14 }),
      ],
      "vtInserts",
    );
    expect(counts.get("bsc:b1")).toBe(14);
  });
});
