/**
 * NEO-729 — a BSC "parallel" that is really an insert is filed under the set's
 * Insert type, with its own BSC id tagged `variantName` and the Parallels
 * type's `variant` slots copied on, so BSC still reaches it through its
 * parallel filter.
 *
 * Covers `storeReconciledOptions({ bscAxisFrom })` (new row, join, withheld,
 * refusals, replay), that BOTH stores' level-wide BSC refreshes (stale-primary
 * unlink, primary refresh) leave such a row alone, that rows without an own
 * `variant` tag behave as before, and that `applyParallelGroupings` keeps both
 * tags. Fixture shape: `storeReconciledOptions.extraIds.test.ts`.
 */

import { convexTest } from "convex-test";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const ADMIN = { subject: "admin_neo729_store", role: "admin" };
const SENTINEL = 1_000_000;

type T = ReturnType<typeof convexTest>;
type RowId = Id<"selectorOptions">;
type Row = Doc<"selectorOptions">;

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

async function insertRow(
  t: T,
  fields: Partial<Row> & { level: Row["level"]; value: string },
): Promise<RowId> {
  return t.run(async (ctx) => {
    const id = await ctx.db.insert("selectorOptions", {
      platformData: {},
      children: [],
      lastUpdated: SENTINEL,
      ...fields,
    } as Omit<Row, "_id" | "_creationTime">);
    if (fields.parentId) {
      const parent = await ctx.db.get(fields.parentId);
      await ctx.db.patch(fields.parentId, {
        children: [...(parent?.children ?? []), id],
      });
    }
    return id;
  });
}

/** sport > year > set, then Base / Insert / Parallel types as the variant-type sync writes them. */
async function seed(t: T) {
  const sport = await insertRow(t, {
    level: "sport",
    value: "Baseball",
    platformData: { bsc: { b0: "baseball" } },
  });
  const year = await insertRow(t, {
    level: "year",
    value: "2024",
    parentId: sport,
    platformData: { bsc: { b0: "2024" } },
  });
  const set = await insertRow(t, {
    level: "setName",
    value: "Bowman",
    parentId: year,
    platformData: { bsc: { b0: "bowman" } },
    platformFacets: { bsc: { b0: "setName" } },
    platformSlotSeq: { bsc: 1 },
  });
  const variantType = (
    value: string,
    bscId: string,
    parentId: RowId = set,
    label?: string,
  ) =>
    insertRow(t, {
      level: "variantType",
      value,
      parentId,
      platformData: { bsc: { b0: bscId } },
      platformFacets: { bsc: { b0: "variant" } },
      platformSlotSeq: { bsc: 1 },
      ...(label ? { platformLabels: { bsc: { b0: label } } } : {}),
      features: { season: "2024" },
    });
  const insertType = await variantType("Insert", "insert");
  const parallelType = await variantType("Parallel", "parallel", set, "Parallels");
  // Another set under the same year, with its own Parallel type.
  const otherSet = await insertRow(t, {
    level: "setName",
    value: "Bowman Chrome",
    parentId: year,
    platformData: { bsc: { b0: "bowman-chrome" } },
    platformFacets: { bsc: { b0: "setName" } },
    platformSlotSeq: { bsc: 1 },
  });
  const otherParallelType = await variantType("Parallel", "parallel", otherSet);
  // A Parallel type that was never given a BSC `variant` slot.
  const bareSet = await insertRow(t, {
    level: "setName",
    value: "Bowman Draft",
    parentId: year,
    platformData: { bsc: { b0: "bowman-draft" } },
    platformFacets: { bsc: { b0: "setName" } },
  });
  const bareInsertType = await insertRow(t, {
    level: "variantType",
    value: "Insert",
    parentId: bareSet,
    platformData: { bsc: { b0: "insert" } },
    platformFacets: { bsc: { b0: "variant" } },
  });
  const bareParallelType = await insertRow(t, {
    level: "variantType",
    value: "Parallel",
    parentId: bareSet,
  });
  return {
    set,
    insertType,
    parallelType,
    otherParallelType,
    bareInsertType,
    bareParallelType,
    year,
  };
}

type Line = {
  value: string;
  bsc?: string;
  sportlots?: string;
  existingId?: RowId;
};

function store(
  t: T,
  parentId: RowId | undefined,
  items: Line[],
  opts: {
    bscAxisFrom?: RowId;
    level?: "insert" | "variantType";
    coveredSides?: Array<"bsc" | "sportlots">;
    returnedIds?: { bsc?: string[]; sportlots?: string[] };
  } = {},
) {
  const { level = "insert", ...rest } = opts;
  return t.withIdentity(ADMIN).mutation(api.setReconciliation.storeReconciledOptions, {
    level,
    ...(parentId ? { parentId } : {}),
    ...rest,
    reconciledItems: items.map((i) => ({
      value: i.value,
      platformData: {
        ...(i.bsc !== undefined ? { bsc: i.bsc } : {}),
        ...(i.sportlots !== undefined ? { sportlots: i.sportlots } : {}),
      },
      metadata: undefined,
      ...(i.existingId ? { existingId: i.existingId } : {}),
    })),
  });
}

const rowOf = (t: T, id: RowId) => t.run(async (ctx) => ctx.db.get(id));

async function byValue(t: T, parentId: RowId, value: string): Promise<Row> {
  const rows = await t.run(async (ctx) =>
    ctx.db
      .query("selectorOptions")
      .withIndex("by_level_and_parent", (q) =>
        q.eq("level", "insert").eq("parentId", parentId),
      )
      .collect(),
  );
  const row = rows.find((r) => r.value === value);
  if (!row) throw new Error(`row ${value} missing`);
  return row;
}

/** What a moved row looks like in storage. */
const MOVED = {
  platformData: { bsc: { b0: "anime-kanji", b1: "parallel" } },
  platformFacets: { bsc: { b0: "variantName", b1: "variant" } },
  platformLabels: { bsc: { b1: "Parallels" } },
  primaryPlatformId: { bsc: "b0" },
  platformSlotSeq: { bsc: 2 },
} as const;

describe("storeReconciledOptions({ bscAxisFrom }) — what is written (NEO-729)", () => {
  test("a new insert: its own id is the primary and tagged variantName; the Parallels type's variant slot follows as an extra", async () => {
    const t = convexTest(schema, modules);
    const { insertType, parallelType } = await seed(t);

    const res = await store(t, insertType, [{ value: "Anime Kanji", bsc: "anime-kanji" }], {
      bscAxisFrom: parallelType,
    });

    expect(res.optionsCount).toBe(1);
    const row = await byValue(t, insertType, "Anime Kanji");
    expect(row.platformData).toEqual(MOVED.platformData);
    expect(row.platformFacets).toEqual(MOVED.platformFacets);
    expect(row.platformLabels).toEqual(MOVED.platformLabels);
    expect(row.primaryPlatformId).toEqual(MOVED.primaryPlatformId);
    expect(row.platformSlotSeq).toEqual(MOVED.platformSlotSeq);
  });

  test("without bscAxisFrom the same line is an ordinary insert (no tags, no extra slot)", async () => {
    const t = convexTest(schema, modules);
    const { insertType } = await seed(t);

    await store(t, insertType, [{ value: "Anime Kanji", bsc: "anime-kanji" }]);

    const row = await byValue(t, insertType, "Anime Kanji");
    expect(row.platformData).toEqual({ bsc: { b0: "anime-kanji" } });
    expect(row.platformFacets).toBeUndefined();
  });

  test("a line with no BSC id is an ordinary insert even with bscAxisFrom", async () => {
    const t = convexTest(schema, modules);
    const { insertType, parallelType } = await seed(t);

    await store(t, insertType, [{ value: "Sportlots Only", sportlots: "sl1" }], {
      bscAxisFrom: parallelType,
    });

    const row = await byValue(t, insertType, "Sportlots Only");
    expect(row.platformData).toEqual({ sportlots: { s0: "sl1" } });
    expect(row.platformFacets).toBeUndefined();
  });

  test("joins an existing insert that has no BSC link: the id and both tags land on it", async () => {
    const t = convexTest(schema, modules);
    const { insertType, parallelType } = await seed(t);
    const existing = await insertRow(t, {
      level: "insert",
      value: "Anime Kanji",
      parentId: insertType,
      platformData: { sportlots: { s0: "sl1" } },
      platformSlotSeq: { sportlots: 1 },
    });

    const res = await store(
      t,
      insertType,
      [{ value: "Anime Kanji", bsc: "anime-kanji", existingId: existing }],
      { bscAxisFrom: parallelType },
    );

    expect(res.withheldElsewhere).toEqual([]);
    const row = await rowOf(t, existing);
    expect(row?.platformData).toEqual({
      bsc: MOVED.platformData.bsc,
      sportlots: { s0: "sl1" },
    });
    expect(row?.platformFacets).toEqual(MOVED.platformFacets);
    expect(row?.primaryPlatformId?.bsc).toBe("b0");
  });

  test("an item landing on a row that already holds a BSC id is withheld and the row is not touched", async () => {
    const t = convexTest(schema, modules);
    const { insertType, parallelType } = await seed(t);
    const holder = await insertRow(t, {
      level: "insert",
      value: "Anime Kanji",
      parentId: insertType,
      platformData: { bsc: { b0: "some-other-id" } },
      platformSlotSeq: { bsc: 1 },
    });

    const res = await store(
      t,
      insertType,
      [{ value: "Anime Kanji", bsc: "anime-kanji", existingId: holder }],
      { bscAxisFrom: parallelType },
    );

    expect(res.withheldElsewhere).toHaveLength(1);
    expect(res.withheldElsewhere[0]).toMatchObject({
      label: "Anime Kanji",
      reason: "linkHeldElsewhere",
    });
    expect(res.withheldElsewhere[0].holders.map((h) => String(h.id))).toEqual([
      String(holder),
    ]);
    const row = await rowOf(t, holder);
    expect(row?.platformData).toEqual({ bsc: { b0: "some-other-id" } });
    expect(row?.platformFacets).toBeUndefined();
    expect(row?.lastUpdated).toBe(SENTINEL);
  });

  test("a replay writes nothing and reports nothing", async () => {
    const t = convexTest(schema, modules);
    const { insertType, parallelType } = await seed(t);
    const lines = [{ value: "Anime Kanji", bsc: "anime-kanji" }];
    await store(t, insertType, lines, { bscAxisFrom: parallelType });
    const first = await byValue(t, insertType, "Anime Kanji");
    // Pin the stamp so a patch on replay would be visible.
    await t.run(async (ctx) => ctx.db.patch(first._id, { lastUpdated: SENTINEL }));

    const res = await store(t, insertType, lines, { bscAxisFrom: parallelType });

    expect(res.writeOps).toBe(0);
    expect(res.withheldElsewhere).toEqual([]);
    const row = await rowOf(t, first._id);
    expect(row?.lastUpdated).toBe(SENTINEL);
    expect(row?.platformData).toEqual(MOVED.platformData);
    expect(row?.platformFacets).toEqual(MOVED.platformFacets);
  });
});

describe("storeReconciledOptions({ bscAxisFrom }) — refusals (NEO-729)", () => {
  const line = [{ value: "Anime Kanji", bsc: "anime-kanji" }];
  const nothingStored = async (t: T, parentId: RowId) => {
    const rows = await t.run(async (ctx) =>
      ctx.db
        .query("selectorOptions")
        .withIndex("by_level_and_parent", (q) =>
          q.eq("level", "insert").eq("parentId", parentId),
        )
        .collect(),
    );
    expect(rows).toEqual([]);
  };

  test("the parent is not the Insert type", async () => {
    const t = convexTest(schema, modules);
    const { parallelType } = await seed(t);
    await expect(
      store(t, parallelType, line, { bscAxisFrom: parallelType }),
    ).rejects.toThrow();
    await nothingStored(t, parallelType);
  });

  test("no parent at all", async () => {
    const t = convexTest(schema, modules);
    const { parallelType } = await seed(t);
    await expect(
      store(t, undefined, line, { bscAxisFrom: parallelType }),
    ).rejects.toThrow();
  });

  test("the axis is not a Parallel type (the Insert type itself)", async () => {
    const t = convexTest(schema, modules);
    const { insertType } = await seed(t);
    await expect(
      store(t, insertType, line, { bscAxisFrom: insertType }),
    ).rejects.toThrow();
    await nothingStored(t, insertType);
  });

  test("the axis is another set's Parallel type", async () => {
    const t = convexTest(schema, modules);
    const { insertType, otherParallelType } = await seed(t);
    await expect(
      store(t, insertType, line, { bscAxisFrom: otherParallelType }),
    ).rejects.toThrow();
    await nothingStored(t, insertType);
  });

  test("the axis is not a variant type at all", async () => {
    const t = convexTest(schema, modules);
    const { insertType, set } = await seed(t);
    await expect(store(t, insertType, line, { bscAxisFrom: set })).rejects.toThrow();
  });

  test("the Parallel type holds no variant-tagged BSC slot", async () => {
    const t = convexTest(schema, modules);
    const { bareInsertType, bareParallelType } = await seed(t);
    await expect(
      store(t, bareInsertType, line, { bscAxisFrom: bareParallelType }),
    ).rejects.toThrow();
    await nothingStored(t, bareInsertType);
  });

  test("S2: a Parallel type with no variant slot refuses only when a placed item carries a BSC id", async () => {
    const t = convexTest(schema, modules);
    const { bareInsertType, bareParallelType } = await seed(t);

    // A SportLots-only line is an ordinary insert: nothing to copy, so no refusal.
    await store(t, bareInsertType, [{ value: "Sportlots Only", sportlots: "sl1" }], {
      bscAxisFrom: bareParallelType,
    });
    const row = await byValue(t, bareInsertType, "Sportlots Only");
    expect(row.platformData).toEqual({ sportlots: { s0: "sl1" } });
    expect(row.platformFacets).toBeUndefined();

    // One BSC id among the lines and the whole call is refused again.
    await expect(
      store(
        t,
        bareInsertType,
        [
          { value: "Another Sportlots", sportlots: "sl2" },
          { value: "Anime Kanji", bsc: "anime-kanji" },
        ],
        { bscAxisFrom: bareParallelType },
      ),
    ).rejects.toThrow(/no BuySportsCards parallel link/);
    const rows = await t.run(async (ctx) =>
      ctx.db
        .query("selectorOptions")
        .withIndex("by_level_and_parent", (q) =>
          q.eq("level", "insert").eq("parentId", bareInsertType),
        )
        .collect(),
    );
    expect(rows.map((r) => r.value)).toEqual(["Sportlots Only"]);
  });

  test("S1: bscAxisFrom is refused at any level but insert, before the axis row is read", async () => {
    const t = convexTest(schema, modules);
    const { set, parallelType } = await seed(t);
    // The parent (the set) would fail the Insert-type check too, so the
    // message proves the level check came first.
    await expect(
      store(t, set, line, { bscAxisFrom: parallelType, level: "variantType" }),
    ).rejects.toThrow(/Only an insert can take a BSC parallel mapping/);
    // A bogus axis id (a set, not a variant type) still reports the level first.
    await expect(
      store(t, set, line, { bscAxisFrom: set, level: "variantType" }),
    ).rejects.toThrow(/Only an insert can take a BSC parallel mapping/);
    const types = await t.run(async (ctx) =>
      ctx.db
        .query("selectorOptions")
        .withIndex("by_level_and_parent", (q) =>
          q.eq("level", "variantType").eq("parentId", set),
        )
        .collect(),
    );
    expect(types.map((r) => r.value).sort()).toEqual(["Insert", "Parallel"]);
  });
});

describe("a row with its own BSC variant axis survives the Inserts re-sync (NEO-729)", () => {
  async function seedMoved(t: T) {
    const s = await seed(t);
    await store(t, s.insertType, [{ value: "Anime Kanji", bsc: "anime-kanji" }], {
      bscAxisFrom: s.parallelType,
    });
    const moved = await byValue(t, s.insertType, "Anime Kanji");
    await t.run(async (ctx) => ctx.db.patch(moved._id, { lastUpdated: SENTINEL }));
    return { ...s, movedId: moved._id };
  }

  test("storeReconciledOptions: the Insert fetch does not list it, and the row keeps its link and tags", async () => {
    const t = convexTest(schema, modules);
    const { insertType, movedId } = await seedMoved(t);

    const res = await store(t, insertType, [{ value: "Chrome", bsc: "chrome" }], {
      coveredSides: ["bsc"],
      returnedIds: { bsc: ["chrome"] },
    });

    expect(res.unlinked).toEqual([]);
    expect(res.unlinkedTotal).toBe(0);
    const row = await rowOf(t, movedId);
    expect(row?.platformData).toEqual(MOVED.platformData);
    expect(row?.platformFacets).toEqual(MOVED.platformFacets);
    expect(row?.lastUpdated).toBe(SENTINEL);
  });

  test("storeReconciledOptions: a modal line for it carrying another BSC id does not refresh it, and says so", async () => {
    const t = convexTest(schema, modules);
    const { insertType, movedId } = await seedMoved(t);

    const res = await store(
      t,
      insertType,
      [{ value: "Anime Kanji", bsc: "anime-kanji-v2", existingId: movedId }],
      { coveredSides: ["bsc"], returnedIds: { bsc: ["anime-kanji-v2"] } },
    );

    expect(res.unlinkedTotal).toBe(0);
    expect(res.withheldElsewhere).toHaveLength(1);
    expect(res.withheldElsewhere[0]).toMatchObject({
      label: "Anime Kanji",
      reason: "linkHeldElsewhere",
    });
    const row = await rowOf(t, movedId);
    expect(row?.platformData).toEqual(MOVED.platformData);
    expect(row?.platformFacets).toEqual(MOVED.platformFacets);
    expect(row?.lastUpdated).toBe(SENTINEL);
  });

  test("storeReconciledOptions: a modal line for it carrying its own id changes nothing and says nothing", async () => {
    const t = convexTest(schema, modules);
    const { insertType, movedId } = await seedMoved(t);

    const res = await store(
      t,
      insertType,
      [{ value: "Anime Kanji", bsc: "anime-kanji", existingId: movedId }],
      { coveredSides: ["bsc"], returnedIds: { bsc: ["anime-kanji"] } },
    );

    expect(res.withheldElsewhere).toEqual([]);
    expect(res.writeOps).toBe(0);
    expect((await rowOf(t, movedId))?.lastUpdated).toBe(SENTINEL);
  });

  test("storeSelectorOptions: the same, through the aggregator's store", async () => {
    const t = convexTest(schema, modules);
    const { insertType, movedId } = await seedMoved(t);

    const res = await t.withIdentity(ADMIN).mutation(api.selectorOptions.storeSelectorOptions, {
      level: "insert",
      parentId: insertType,
      options: [{ value: "Chrome", platformData: { bsc: "chrome" } }],
      coveredSides: ["bsc"],
      returnedIds: { bsc: ["chrome"] },
    });

    expect(res.unlinkedTotal).toBe(0);
    const row = await rowOf(t, movedId);
    expect(row?.platformData).toEqual(MOVED.platformData);
    expect(row?.platformFacets).toEqual(MOVED.platformFacets);
    expect(row?.lastUpdated).toBe(SENTINEL);
  });

  test("storeSelectorOptions: a refused refresh is reported, the row is untouched", async () => {
    const t = convexTest(schema, modules);
    const { insertType, movedId } = await seedMoved(t);

    const res = await t.withIdentity(ADMIN).mutation(api.selectorOptions.storeSelectorOptions, {
      level: "insert",
      parentId: insertType,
      options: [{ value: "Anime Kanji", platformData: { bsc: "anime-kanji-v2" } }],
      coveredSides: ["bsc"],
      returnedIds: { bsc: ["anime-kanji-v2"] },
    });

    expect(res.unlinkedTotal).toBe(0);
    expect(res.withheldElsewhere).toHaveLength(1);
    const row = await rowOf(t, movedId);
    expect(row?.platformData).toEqual(MOVED.platformData);
    expect(row?.lastUpdated).toBe(SENTINEL);
  });

  test("applyParallelGroupings keeps both tags when the moved insert is grouped under another insert", async () => {
    const t = convexTest(schema, modules);
    const { insertType, movedId } = await seedMoved(t);
    const anime = await insertRow(t, {
      level: "insert",
      value: "Anime",
      parentId: insertType,
      platformData: { bsc: { b0: "anime" } },
      platformFacets: { bsc: { b0: "variantName" } },
      platformSlotSeq: { bsc: 1 },
    });

    await t.withIdentity(ADMIN).mutation(api.selectorOptions.applyParallelGroupings, {
      variantTypeId: insertType,
      promotions: [{ insertId: movedId, targetInsertId: anime }],
      demotions: [],
    });

    const row = await rowOf(t, movedId);
    expect(row?.level).toBe("parallel");
    expect(row?.platformData).toEqual(MOVED.platformData);
    expect(row?.platformFacets).toEqual(MOVED.platformFacets);
  });

  test("S5: two BSC-only refractors filed as inserts (sharing the copied axis id) can both be grouped under one insert", async () => {
    const t = convexTest(schema, modules);
    const { insertType, parallelType } = await seed(t);
    await store(
      t,
      insertType,
      [
        { value: "Anime Kanji", bsc: "anime-kanji" },
        { value: "Anime Gold", bsc: "anime-gold" },
      ],
      { bscAxisFrom: parallelType },
    );
    const kanji = await byValue(t, insertType, "Anime Kanji");
    const gold = await byValue(t, insertType, "Anime Gold");
    const anime = await insertRow(t, {
      level: "insert",
      value: "Anime",
      parentId: insertType,
      platformData: { bsc: { b0: "anime" } },
      platformFacets: { bsc: { b0: "variantName" } },
      platformSlotSeq: { bsc: 1 },
    });

    await t.withIdentity(ADMIN).mutation(api.selectorOptions.applyParallelGroupings, {
      variantTypeId: insertType,
      promotions: [
        { insertId: kanji._id, targetInsertId: anime },
        { insertId: gold._id, targetInsertId: anime },
      ],
      demotions: [],
    });

    for (const id of [kanji._id, gold._id]) {
      const row = await rowOf(t, id);
      expect(row?.level).toBe("parallel");
      expect(row?.parentId).toBe(anime);
      expect(row?.platformFacets?.bsc).toMatchObject({ b1: "variant" });
    }
  });
});

describe("rows without an own variant tag behave exactly as before (NEO-729 parity)", () => {
  test("an untagged insert the Insert fetch no longer lists is still unlinked", async () => {
    const t = convexTest(schema, modules);
    const { insertType } = await seed(t);
    const stale = await insertRow(t, {
      level: "insert",
      value: "Gone",
      parentId: insertType,
      platformData: { bsc: { b0: "gone" } },
      platformSlotSeq: { bsc: 1 },
    });

    const res = await store(t, insertType, [{ value: "Chrome", bsc: "chrome" }], {
      coveredSides: ["bsc"],
      returnedIds: { bsc: ["chrome"] },
    });

    expect(res.unlinkedTotal).toBe(1);
    expect((await rowOf(t, stale))?.platformData).toEqual({});
  });

  test("an insert tagged variantName (no variant tag of its own) is still unlinked", async () => {
    const t = convexTest(schema, modules);
    const { insertType } = await seed(t);
    const stale = await insertRow(t, {
      level: "insert",
      value: "Gone",
      parentId: insertType,
      platformData: { bsc: { b0: "gone" } },
      platformFacets: { bsc: { b0: "variantName" } },
      platformSlotSeq: { bsc: 1 },
    });

    const res = await store(t, insertType, [{ value: "Chrome", bsc: "chrome" }], {
      coveredSides: ["bsc"],
      returnedIds: { bsc: ["chrome"] },
    });

    expect(res.unlinkedTotal).toBe(1);
    expect((await rowOf(t, stale))?.platformData).toEqual({});
  });

  test("an untagged insert's primary is still refreshed to the new id", async () => {
    const t = convexTest(schema, modules);
    const { insertType } = await seed(t);
    const row = await insertRow(t, {
      level: "insert",
      value: "Anime",
      parentId: insertType,
      platformData: { bsc: { b0: "anime" } },
      platformSlotSeq: { bsc: 1 },
    });

    const res = await store(t, insertType, [
      { value: "Anime", bsc: "anime-reslugged", existingId: row },
    ]);

    expect(res.withheldElsewhere).toEqual([]);
    expect((await rowOf(t, row))?.platformData).toEqual({
      bsc: { b0: "anime-reslugged" },
    });
  });

  test("a variantType row (its own variant tag is how its sync writes it) is still unlinked and refreshed at the variantType level", async () => {
    const t = convexTest(schema, modules);
    const { set, insertType } = await seed(t);
    const promo = await insertRow(t, {
      level: "variantType",
      value: "Promo",
      parentId: set,
      platformData: { bsc: { b0: "promo" } },
      platformFacets: { bsc: { b0: "variant" } },
      platformSlotSeq: { bsc: 1 },
    });

    const res = await store(
      t,
      set,
      [{ value: "Insert", bsc: "insert-reslugged", existingId: insertType }],
      { level: "variantType", coveredSides: ["bsc"], returnedIds: { bsc: ["insert-reslugged", "parallel"] } },
    );

    expect(res.unlinkedTotal).toBe(1);
    expect((await rowOf(t, promo))?.platformData).toEqual({});
    expect((await rowOf(t, insertType))?.platformData).toEqual({
      bsc: { b0: "insert-reslugged" },
    });
  });
});
