/**
 * NEO-714 - `checkPublishedChecklist` keeps `unnumberedPrintRun` only as an
 * integer 1..1,000,000 and refuses the whole upload for anything else, naming
 * the row, like `printRun`.
 */
import { ConvexError } from "convex/values";
import { describe, expect, test } from "vitest";
import { checkPublishedChecklist } from "./publishedChecklistCheck";

const withRun = (unnumberedPrintRun: number) => ({
  rows: [{ number: "1", players: ["Mike Trout"], teams: [], unnumberedPrintRun }],
});

describe("checkPublishedChecklist - unnumberedPrintRun (NEO-714)", () => {
  test.each([1, 25812, 1_000_000])("keeps %d on the stored row", (n) => {
    const checked = checkPublishedChecklist(withRun(n))!;
    expect(checked.rows[0].unnumberedPrintRun).toBe(n);
  });

  test("a row without one stores no key", () => {
    const checked = checkPublishedChecklist({
      rows: [{ number: "1", players: ["Mike Trout"], teams: [] }],
    })!;
    expect("unnumberedPrintRun" in checked.rows[0]).toBe(false);
  });

  test.each([0, -1, 1.5, 1_000_001, NaN, Infinity])("refuses %j and names the row", (n) => {
    const call = () =>
      checkPublishedChecklist({
        rows: [{ number: "9", players: ["A Guy"], teams: [] }, ...withRun(n).rows],
      });
    expect(call).toThrow(ConvexError);
    expect(call).toThrow(/Row 2 .*print run \(not numbered\) that is not a whole number from 1 to 1000000/);
  });

  test("a good serial printRun beside a bad unnumbered one still refuses", () => {
    expect(() =>
      checkPublishedChecklist({
        rows: [{ number: "1", players: ["A Guy"], teams: [], printRun: 25, unnumberedPrintRun: 0 }],
      }),
    ).toThrow(ConvexError);
  });
});
