/**
 * NEO-816 — what the drill calls a checklist and a column once an insert or a
 * parallel carries a Display Name, or the parallel already opens with its
 * insert's whole name. Stub store, no Convex (the shape `cascadePanel.test`
 * uses).
 */

import { describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { CollectionStoreContext } from "../data/store";
import type { DrillItem, DrillLevel, DrillParents, SetPath } from "../data/types";
import { EMPTY_DRILL, type Drill } from "./drill";
import { useDrillState } from "./useDrillState";

const item = (id: string, level: DrillLevel, name: string, extra: Partial<DrillItem> = {}): DrillItem => ({
  id,
  level,
  name,
  hasChildren: true,
  ...extra,
});

const PARENT_OF: Partial<Record<DrillLevel, DrillLevel>> = {
  year: "sport",
  brand: "year",
  set: "brand",
  variantType: "set",
  variant: "variantType",
  subVariant: "variant",
};

const PATH: SetPath = {
  sport: { id: "s1", name: "Baseball" },
  year: { id: "y1", name: "2024" },
  brand: { id: "b1", name: "Topps" },
  set: { id: "st1", name: "Topps Series 1" },
};

function storeWith(columns: Record<string, DrillItem[]>) {
  return {
    kind: "convex",
    data: {
      useDrill(level: DrillLevel | null, parents: DrillParents) {
        if (!level) return undefined;
        const parent = PARENT_OF[level];
        return columns[`${level}|${parent ? (parents[parent] ?? "") : ""}`] ?? [];
      },
      useSetPath: (setId: string | null) => (setId ? PATH : null),
    },
  } as never;
}

function stateFor(columns: Record<string, DrillItem[]>, drill: Drill) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <CollectionStoreContext.Provider value={storeWith(columns)}>{children}</CollectionStoreContext.Provider>
  );
  return renderHook(() => useDrillState(drill), { wrapper }).result.current;
}

const AT_SUB: Drill = { ...EMPTY_DRILL, sport: "s1", year: "y1", brand: "b1", set: "st1", type: "vt1", variant: "v1", sub: "sub1" };

function columns(insert: Partial<DrillItem>, sub: Partial<DrillItem>, insertName = "Anime", subName = "Kanji"): Record<string, DrillItem[]> {
  return {
    "sport|": [item("s1", "sport", "Baseball")],
    "year|s1": [item("y1", "year", "2024")],
    "brand|y1": [item("b1", "brand", "Topps")],
    "set|b1": [item("st1", "set", "Topps Series 1")],
    "variantType|st1": [item("vt1", "variantType", "Inserts", { kind: "insert" })],
    "variant|vt1": [item("v1", "variant", insertName, { variantId: "v1", ...insert })],
    "subVariant|v1": [item("sub1", "subVariant", subName, { variantId: "sub1", hasChildren: false, ...sub })],
  };
}

describe("useDrillState: Display Names (NEO-816)", () => {
  it("names a checklist and the sub column by full names when no Display Name was typed", () => {
    const state = stateFor(columns({}, {}, "Gold Prospects", "Gold Refractor"), AT_SUB);
    expect(state.checklistTitle).toBe("2024 Topps Series 1 Gold Prospects Gold Refractor");
    expect(state.columns.find((c) => c.step === "sub")?.title).toBe("Gold Prospects parallels");
  });

  it("shows the Display Names in the title and the column name", () => {
    const state = stateFor(columns({ displayName: "Prospects" }, { displayName: "Refractor" }, "Gold Prospects", "Gold Refractor"), AT_SUB);
    expect(state.checklistTitle).toBe("2024 Topps Series 1 Prospects Refractor");
    expect(state.columns.find((c) => c.step === "sub")?.title).toBe("Prospects parallels");
  });

  it("does not say the insert twice when the parallel's name opens with its whole name", () => {
    const state = stateFor(columns({}, {}, "Anime", "Anime Kanji"), AT_SUB);
    expect(state.checklistTitle).toBe("2024 Topps Series 1 Anime Kanji");
  });

  it("keeps the real prod pair doubled", () => {
    const insert = "1991 Topps Baseball 35th Anniversary (Series One)";
    const sub = '1991 Topps Baseball 35th Anniversary"The Real One" (Series One)';
    const state = stateFor(columns({}, {}, insert, sub), AT_SUB);
    expect(state.checklistTitle).toBe(`2024 Topps Series 1 ${insert} ${sub}`);
  });

  it("names an insert checklist by its Display Name", () => {
    const state = stateFor(columns({ displayName: "Anime", hasChildren: false }, {}, "Anime Autographs"), { ...AT_SUB, sub: null });
    expect(state.checklistTitle).toBe("2024 Topps Series 1 Anime");
  });
});
