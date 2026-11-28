import { describe, expect, test } from "vitest";
import type { Id } from "../../_generated/dataModel";
import { normName, resolveParents, type ParentEra } from "./parents";

const id = (s: string) => s as Id<"teams">;
const eras = (list: ParentEra[]) => new Map([[900001, list]]);

describe("resolveParents (port of link.mjs)", () => {
  test("a name-matched era row of the parent resolves; an open era leaves the entry's toYear off only for an open range", () => {
    const m = eras([{ key: "a", name: "Harbor City Lanterns", from: 1961, id: id("t1") }]);
    expect(
      resolveParents([{ parentMlbId: 900001, parentName: "harbor city  lanterns", fromYear: 2026, toYear: 2026 }], m, 2026),
    ).toEqual({ entries: [{ parentTeamId: "t1", fromYear: 2026, toYear: 2026 }], unresolved: [] });
    expect(
      resolveParents([{ parentMlbId: 900001, parentName: "Harbor City Lanterns", fromYear: 2020 }], m, 2026).entries,
    ).toEqual([{ parentTeamId: "t1", fromYear: 2020 }]);
  });

  test("overlapping eras of one id: the parent's NAME picks the row", () => {
    const m = eras([
      { key: "old", name: "Seaside Lanterns", from: 1961, id: id("t-old") },
      { key: "new", name: "Harbor City Lanterns", from: 1961, id: id("t-new") },
    ]);
    const r = resolveParents([{ parentMlbId: 900001, parentName: "Harbor City Lanterns", fromYear: 2026, toYear: 2026 }], m, 2026);
    expect(r.entries).toEqual([{ parentTeamId: "t-new", fromYear: 2026, toYear: 2026 }]);
  });

  test("no name and several eras cover: unresolved; no era covers: unresolved; unplaced era: unresolved", () => {
    const two = eras([
      { key: "a", name: "A", from: 1961, id: id("t1") },
      { key: "b", name: "B", from: 1961, id: id("t2") },
    ]);
    const range = [{ parentMlbId: 900001, fromYear: 2026, toYear: 2026 }];
    expect(resolveParents(range, two, 2026).unresolved[0]).toMatchObject({ reason: "several-eras-cover" });
    expect(resolveParents(range, eras([{ key: "a", name: "A", from: 2030, id: id("t1") }]), 2026).unresolved[0]).toMatchObject({ reason: "no-era-covers" });
    expect(resolveParents(range, eras([{ key: "a", name: "A", from: 1961 }]), 2026).unresolved[0]).toMatchObject({ reason: "era-not-placed", eraKey: "a" });
    expect(resolveParents(range, new Map(), 2026)).toMatchObject({ entries: [], unresolved: [{ reason: "no-era-covers" }] });
  });

  test("neighbouring pieces on one row merge", () => {
    const m = eras([{ key: "a", name: "A", from: 1990, to: 2005, id: id("t1") }]);
    const r = resolveParents([{ parentMlbId: 900001, fromYear: 2000, toYear: 2003 }, { parentMlbId: 900001, fromYear: 2004, toYear: 2005 }], m, 2026);
    expect(r.entries).toEqual([{ parentTeamId: "t1", fromYear: 2000, toYear: 2005 }]);
  });
});

test("normName folds accents and spacing with the shared fold", () => {
  expect(normName("  Águila   de Veracruz ")).toBe("aguila de veracruz");
});
