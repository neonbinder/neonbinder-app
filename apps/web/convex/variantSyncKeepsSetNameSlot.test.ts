/**
 * NEO-779 R-B2 — a variant-type sync never rewrites or unlinks a `setName` slot.
 *
 * Map Base writes the set id to the Base's own `setName` slot and leaves the
 * `variant` slot alone (NEO-239). The variant-type sync refreshes a matched
 * row's PRIMARY BSC slot in place (tagging it `variant`) and detaches a primary
 * whose id the fetch did not return, so on a Base whose primary is the `setName`
 * slot it would have overwritten, or dropped, the set link (invariant 5). The
 * variant id goes to the row's own `variant` slot instead. Both stores carry it.
 */

import { convexTest } from "convex-test";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const ADMIN = {
  subject: "admin_neo779_setname_slot",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_neo779_setname_slot",
  name: "Admin User",
  role: "admin",
};

const SENTINEL = 1_000_000;

type T = ReturnType<typeof convexTest>;

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

/** A set with a Base (and an Insert) as Map Base left them: the set id in a `setName` primary slot. */
async function seed(t: T, baseFields: Record<string, unknown> = {}) {
  return t.run(async (ctx) => {
    const setId = await ctx.db.insert("selectorOptions", {
      level: "setName",
      value: "Chrome",
      platformData: { bsc: { b0: "topps-chrome" } },
      children: [],
      lastUpdated: SENTINEL,
    });
    const baseId = await ctx.db.insert("selectorOptions", {
      level: "variantType",
      value: "Base",
      platformData: { bsc: { b0: "2024-topps-chrome" } },
      platformFacets: { bsc: { b0: "setName" as const } },
      platformLabels: { bsc: { b0: "2024 Topps Chrome" } },
      platformSlotSeq: { bsc: 1 },
      parentId: setId,
      children: [],
      lastUpdated: SENTINEL,
      ...baseFields,
    } as never);
    const insertId = await ctx.db.insert("selectorOptions", {
      level: "variantType",
      value: "Insert",
      platformData: { bsc: { b0: "insert" } },
      platformFacets: { bsc: { b0: "variant" as const } },
      parentId: setId,
      children: [],
      lastUpdated: SENTINEL,
    });
    await ctx.db.patch(setId, { children: [baseId, insertId] });
    return { setId, baseId, insertId };
  });
}

const rowOf = (t: T, id: Id<"selectorOptions">) => t.run(async (ctx) => ctx.db.get(id));

const asAdmin = (t: T) => t.withIdentity(ADMIN);

const storeAggregated = (
  t: T,
  setId: Id<"selectorOptions">,
  options: Array<{ value: string; bsc: string }>,
  extra: { returnedIds?: { bsc: string[] } } = {},
) =>
  asAdmin(t).mutation(api.selectorOptions.storeSelectorOptions, {
    level: "variantType",
    parentId: setId,
    options: options.map((o) => ({ value: o.value, platformData: { bsc: o.bsc } })),
    coveredSides: ["bsc"],
    ...extra,
  });

const storeReconciled = (
  t: T,
  setId: Id<"selectorOptions">,
  items: Array<{ value: string; bsc: string }>,
  returned: string[],
) =>
  asAdmin(t).mutation(api.setReconciliation.storeReconciledOptions, {
    level: "variantType",
    parentId: setId,
    coveredSides: ["bsc"],
    returnedIds: { bsc: returned },
    reconciledItems: items.map((i) => ({
      value: i.value,
      platformData: { bsc: i.bsc },
      metadata: undefined,
    })),
  });

describe("storeSelectorOptions at variantType (the variant-type sync)", () => {
  test("a Base with a setName slot gets the variant in a new slot; the setName slot is untouched", async () => {
    const t = convexTest(schema, modules);
    const { setId, baseId } = await seed(t);

    const res = await storeAggregated(t, setId, [
      { value: "Base", bsc: "base" },
      { value: "Insert", bsc: "insert" },
    ]);

    const base = await rowOf(t, baseId);
    expect(base?.platformData.bsc).toEqual({ b0: "2024-topps-chrome", b1: "base" });
    expect(base?.platformFacets?.bsc).toEqual({ b0: "setName", b1: "variant" });
    expect(base?.platformLabels?.bsc?.b0).toBe("2024 Topps Chrome");
    expect(base?.primaryPlatformId?.bsc).toBe("b1");
    expect(res.unlinked).toEqual([]);
  });

  test("the unlink pass never removes a setName slot, even when the fetch returned no Base", async () => {
    const t = convexTest(schema, modules);
    const { setId, baseId, insertId } = await seed(t);

    const res = await storeAggregated(t, setId, [{ value: "Insert", bsc: "insert" }]);

    const base = await rowOf(t, baseId);
    expect(base?.platformData.bsc).toEqual({ b0: "2024-topps-chrome" });
    expect(base?.platformFacets?.bsc).toEqual({ b0: "setName" });
    expect(res.unlinked).toEqual([]);
    expect((await rowOf(t, insertId))?.platformData.bsc).toEqual({ b0: "insert" });
  });

  test("a re-sync of a Base whose primary is its variant slot is unchanged (refresh in place, no new slot)", async () => {
    const t = convexTest(schema, modules);
    const { setId, baseId } = await seed(t);
    await storeAggregated(t, setId, [{ value: "Base", bsc: "base" }]);

    await storeAggregated(t, setId, [{ value: "Base", bsc: "base" }]);
    const again = await rowOf(t, baseId);
    expect(again?.platformData.bsc).toEqual({ b0: "2024-topps-chrome", b1: "base" });

    // And a re-slug of the variant refreshes b1 by key; b0 is still the set id.
    await storeAggregated(t, setId, [{ value: "Base", bsc: "base-2" }]);
    const reslugged = await rowOf(t, baseId);
    expect(reslugged?.platformData.bsc).toEqual({ b0: "2024-topps-chrome", b1: "base-2" });
    expect(reslugged?.platformFacets?.bsc).toEqual({ b0: "setName", b1: "variant" });
  });

  test("a Base whose only slot is its variant slot behaves as before (refresh in place)", async () => {
    const t = convexTest(schema, modules);
    const { setId, baseId } = await seed(t, {
      platformData: { bsc: { b0: "base" } },
      platformFacets: { bsc: { b0: "variant" } },
      platformLabels: undefined,
      platformSlotSeq: undefined,
    });

    await storeAggregated(t, setId, [{ value: "Base", bsc: "base-2" }]);

    const base = await rowOf(t, baseId);
    expect(base?.platformData.bsc).toEqual({ b0: "base-2" });
    expect(base?.platformFacets?.bsc).toEqual({ b0: "variant" });
  });

  test("a setName slot on another level's row is not special: only variantType is guarded", async () => {
    const t = convexTest(schema, modules);
    const { setId, insertId } = await seed(t);
    // A variantType row (an Insert type) whose only slot is a variant slot keeps being refreshed in place.
    await storeAggregated(t, setId, [{ value: "Insert", bsc: "insert-2" }]);
    expect((await rowOf(t, insertId))?.platformData.bsc).toEqual({ b0: "insert-2" });
  });
});

describe("storeReconciledOptions at variantType (the same refresh)", () => {
  test("a Base with a setName slot gets the variant in a new slot; the setName slot is untouched", async () => {
    const t = convexTest(schema, modules);
    const { setId, baseId } = await seed(t);

    await storeReconciled(t, setId, [{ value: "Base", bsc: "base" }], ["base", "insert"]);

    const base = await rowOf(t, baseId);
    expect(base?.platformData.bsc).toEqual({ b0: "2024-topps-chrome", b1: "base" });
    expect(base?.platformFacets?.bsc).toEqual({ b0: "setName", b1: "variant" });
    expect(base?.primaryPlatformId?.bsc).toBe("b1");
  });

  test("the unlink pass never removes a setName slot", async () => {
    const t = convexTest(schema, modules);
    const { setId, baseId } = await seed(t);

    await storeReconciled(t, setId, [{ value: "Insert", bsc: "insert" }], ["insert"]);

    const base = await rowOf(t, baseId);
    expect(base?.platformData.bsc).toEqual({ b0: "2024-topps-chrome" });
    expect(base?.platformFacets?.bsc).toEqual({ b0: "setName" });
  });
});
