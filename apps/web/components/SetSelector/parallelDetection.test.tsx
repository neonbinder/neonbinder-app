/** NEO-854 — pair eligibility inside the prefix matcher's candidate loop. */

import { describe, expect, test } from "vitest";
import { detectGroupings } from "./parallelDetection";
import { pairEligible } from "../../convex/parallelGroupingCounts";

const rows = (...values: string[]) => values.map((value) => ({ _id: value, value }));

/** Eligible by counts under `mode`, ids being the names. */
const byCounts =
  (counts: Record<string, number>, mode: "strict" | "mismatch") => (parent: string, child: string) =>
    pairEligible(counts[parent], counts[child], mode);

const flat = (m: Map<string, string[]>) => Object.fromEntries([...m].map(([k, v]) => [k, [...v]]));

describe("detectGroupings — card counts", () => {
  test("without an eligibility check every prefix match suggests, as before", () => {
    const out = detectGroupings(rows("Angry Runs", "Angry Runs Autographs"));
    expect(flat(out.suggestions)).toEqual({ "Angry Runs": ["Angry Runs Autographs"] });
  });

  test("Angry Runs 20 / Angry Runs Autographs 10: no suggestion, both stay self-standing", () => {
    const out = detectGroupings(
      rows("Angry Runs", "Angry Runs Autographs"),
      new Set(),
      byCounts({ "Angry Runs": 20, "Angry Runs Autographs": 10 }, "strict"),
    );
    expect(out.suggestions.size).toBe(0);
    expect([...out.ungroupedSelfStanding].sort()).toEqual(["Angry Runs", "Angry Runs Autographs"]);
  });

  test("Stadium Credentials 30 / Autographs 18 / Autographs Black Foil 18: Black Foil goes under Autographs; Credentials stays apart", () => {
    for (const mode of ["strict", "mismatch"] as const) {
      const out = detectGroupings(
        rows("Stadium Credentials", "Stadium Credentials Autographs", "Stadium Credentials Autographs Black Foil"),
        new Set(),
        byCounts(
          {
            "Stadium Credentials": 30,
            "Stadium Credentials Autographs": 18,
            "Stadium Credentials Autographs Black Foil": 18,
          },
          mode,
        ),
      );
      expect(flat(out.suggestions)).toEqual({
        "Stadium Credentials Autographs": ["Stadium Credentials Autographs Black Foil"],
      });
      expect(out.ungroupedSelfStanding.has("Stadium Credentials")).toBe(true);
    }
  });

  test("equal counts on names that are not a prefix of one another suggest nothing", () => {
    const out = detectGroupings(
      rows("Angry Runs", "Slick Swings"),
      new Set(),
      byCounts({ "Angry Runs": 20, "Slick Swings": 20 }, "strict"),
    );
    expect(out.suggestions.size).toBe(0);
  });

  test("an ineligible parent is not claimed: it can still take a child of its own", () => {
    const out = detectGroupings(
      rows("Gold", "Gold Refractor", "Gold Refractor Wave"),
      new Set(),
      byCounts({ Gold: 50, "Gold Refractor": 10, "Gold Refractor Wave": 10 }, "strict"),
    );
    expect(flat(out.suggestions)).toEqual({ "Gold Refractor": ["Gold Refractor Wave"] });
  });

  test("a missing count: strict suggests nothing, the popup's mode suggests by name", () => {
    const input = rows("Angry Runs", "Angry Runs Autographs");
    expect(
      detectGroupings(input, new Set(), byCounts({ "Angry Runs": 20 }, "strict")).suggestions.size,
    ).toBe(0);
    expect(
      flat(detectGroupings(input, new Set(), byCounts({ "Angry Runs": 20 }, "mismatch")).suggestions),
    ).toEqual({ "Angry Runs": ["Angry Runs Autographs"] });
  });
});
