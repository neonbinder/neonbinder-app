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

describe("detectGroupings — a fixed parent that fails the count check (NEO-854)", () => {
  const SC = "Stadium Credentials";
  const AU = "Stadium Credentials Autographs";
  const GOLD = "Stadium Credentials Autographs Gold";

  test("the longest name match is a fixed parent that fails: the child stays ungrouped, popup rule (parent 18, child 10)", () => {
    const out = detectGroupings(
      rows(SC, AU, GOLD),
      new Set([AU]),
      // Stadium Credentials is unknown in the popup: it would suggest by name.
      byCounts({ [AU]: 18, [GOLD]: 10 }, "mismatch"),
      new Set([AU]),
    );
    expect(out.suggestions.size).toBe(0);
    expect(out.ungroupedSelfStanding.has(GOLD)).toBe(true);
  });

  test("same under the wizard's rule: Stadium Credentials 30 and Gold 30 do not pull Gold up", () => {
    const out = detectGroupings(
      rows(SC, AU, GOLD),
      new Set([AU]),
      byCounts({ [SC]: 30, [AU]: 18, [GOLD]: 30 }, "strict"),
      new Set([AU]),
    );
    expect(out.suggestions.size).toBe(0);
  });

  test("a fixed parent that agrees still takes the child", () => {
    const out = detectGroupings(
      rows(SC, AU, GOLD),
      new Set([AU]),
      byCounts({ [SC]: 30, [AU]: 18, [GOLD]: 18 }, "strict"),
      new Set([AU]),
    );
    expect(flat(out.suggestions)).toEqual({ [AU]: [GOLD] });
  });

  test("the fallback past a parent that is NOT fixed is kept: CP 150, CP Gold 149, CP Gold Shimmer 150 pairs Shimmer with CP", () => {
    const out = detectGroupings(
      rows("CP", "CP Gold", "CP Gold Shimmer"),
      new Set(),
      byCounts({ CP: 150, "CP Gold": 149, "CP Gold Shimmer": 150 }, "strict"),
      new Set(),
    );
    expect(flat(out.suggestions)).toEqual({ CP: ["CP Gold Shimmer"] });
  });

  test("the same trio with CP Gold fixed (it had parallels): Shimmer stays ungrouped", () => {
    const out = detectGroupings(
      rows("CP", "CP Gold", "CP Gold Shimmer"),
      new Set(["CP Gold"]),
      byCounts({ CP: 150, "CP Gold": 149, "CP Gold Shimmer": 150 }, "strict"),
      new Set(["CP Gold"]),
    );
    expect(out.suggestions.size).toBe(0);
  });

  test("a fixed parent that is only a SHORTER match does not block a longer eligible one", () => {
    const out = detectGroupings(
      rows("A", "A B", "A B C"),
      new Set(["A"]),
      byCounts({ A: 1, "A B": 5, "A B C": 5 }, "strict"),
      new Set(["A"]),
    );
    expect(flat(out.suggestions)).toEqual({ "A B": ["A B C"] });
  });
});
