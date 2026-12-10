/**
 * NEO-779 (D7) — tier 0 of the commit's matching: a card that claims an NB card
 * (`nbCardId`, Set Up link mode) updates exactly that row's linkage, or is
 * refused. Never inserted as a second copy, never renamed, never renumbered.
 *
 * Header (stubs, identities, seedTree, card, storedRows) copied from
 * `convex/commitCardChecklist.resync.test.ts`.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { Id } from "./_generated/dataModel";
import { cancelScheduled, drainScheduled } from "../lib/testing/drain-scheduled";
import { insertTestCard } from "../lib/testing/card-row";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN_IDENTITY = {
  subject: "admin_nbcard_779",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_nbcard_779",
  name: "Admin User",
  role: "admin",
};

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    (async (url: string | URL) => {
      throw new Error(`NEO-779: this test file must not reach the network: ${String(url)}`);
    }) as unknown as typeof fetch,
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

type T = ReturnType<typeof convexTest>;
type SO = Id<"selectorOptions">;

async function seedTree(t: T): Promise<{ sportId: SO; leafId: SO; otherLeafId: SO }> {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      sportConfig: { skuCode: "BB", league: "MLB" },
      platformData: {},
      children: [],
      lastUpdated: Date.now(),
    });
    const setNameId = await ctx.db.insert("selectorOptions", {
      level: "setName",
      value: "Test Set",
      platformData: {},
      features: { manufacturer: "Topps", season: "2024" },
      parentId: sportId,
      children: [],
      lastUpdated: Date.now(),
    });
    const leafId = await ctx.db.insert("selectorOptions", {
      level: "variantType",
      value: "Base",
      platformData: { bsc: { b0: "real-bsc-set" } },
      features: { manufacturer: "Topps", season: "2024" },
      parentId: setNameId,
      children: [],
      lastUpdated: Date.now(),
    });
    const otherLeafId = await ctx.db.insert("selectorOptions", {
      level: "variantType",
      value: "Other",
      platformData: {},
      parentId: setNameId,
      children: [],
      lastUpdated: Date.now(),
    });
    return { sportId, leafId, otherLeafId };
  });
}

function card(opts: {
  cardNumber: string;
  cardName: string;
  bscRef?: string;
  slRef?: string;
  nbCardId?: Id<"cardChecklist">;
}) {
  return {
    cardNumber: opts.cardNumber,
    cardName: opts.cardName,
    teams: [] as string[],
    players: [] as string[],
    attributes: [] as string[],
    platformData: {
      ...(opts.bscRef !== undefined ? { bsc: { ref: opts.bscRef, setId: "real-bsc-set" } } : {}),
      ...(opts.slRef !== undefined ? { sportlots: { ref: opts.slRef } } : {}),
    },
    ...(opts.nbCardId ? { nbCardId: opts.nbCardId } : {}),
  };
}

const storedRows = (t: T, selectorOptionId: SO) =>
  t.run((ctx) =>
    ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", selectorOptionId))
      .collect(),
  );

const nbRow = (t: T, selectorOptionId: SO, cardNumber: string, cardName: string, extra = {}) =>
  t.run((ctx) =>
    insertTestCard(ctx, {
      selectorOptionId,
      cardNumber,
      cardName,
      platformData: {},
      sortOrder: 0,
      lastUpdated: Date.now(),
      ...extra,
    }),
  );

const commit = (t: T, ids: { sportId: SO; leafId: SO }, cards: ReturnType<typeof card>[]) =>
  t.withIdentity(ADMIN_IDENTITY).action(api.selectorOptions.commitCardChecklist, {
    selectorOptionId: ids.leafId,
    sportId: ids.sportId,
    cards,
  });

async function settle(t: T) {
  await drainScheduled(t);
  await cancelScheduled(t);
}

describe("commitCardChecklist tier 0 — nbCardId (NEO-779)", () => {
  test("the claimed row gets the marketplace ref; name and number are untouched, nothing is inserted", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    const rowId = await nbRow(t, ids.leafId, "1", "Elly De La Cruz");

    await commit(t, ids, [
      // The marketplace calls the card by another number and name; the pair is the NB card's.
      card({ cardNumber: "1", cardName: "Elly De La Cruz", bscRef: "bsc-1", nbCardId: rowId }),
    ]);

    const rows = await storedRows(t, ids.leafId);
    expect(rows).toHaveLength(1);
    expect(rows[0]._id).toBe(rowId);
    expect(rows[0].cardNumber).toBe("1");
    expect(rows[0].cardName).toBe("Elly De La Cruz");
    expect(rows[0].platformData?.bsc).toMatchObject({ ref: "bsc-1", src: "b0" });
    await settle(t);
  });

  test("a card whose name and number differ still updates only the claimed row", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    const rowId = await nbRow(t, ids.leafId, "2", "Rhett Lowder");

    await commit(t, ids, [
      // The fetch carries the NB card's number; the marketplace's name never lands.
      card({ cardNumber: "2", cardName: "R. Lowder (marketplace spelling)", bscRef: "bsc-2", nbCardId: rowId }),
    ]);

    const rows = await storedRows(t, ids.leafId);
    expect(rows).toHaveLength(1);
    expect(rows[0].cardName).toBe("Rhett Lowder");
    expect(rows[0].cardNumber).toBe("2");
    await settle(t);
  });

  test("an id that is another leaf's row is refused, never inserted", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    const foreign = await nbRow(t, ids.otherLeafId, "1", "Elsewhere Card");

    await commit(t, ids, [
      card({ cardNumber: "1", cardName: "Elsewhere Card", bscRef: "bsc-1", nbCardId: foreign }),
    ]);

    expect(await storedRows(t, ids.leafId)).toHaveLength(0);
    const other = await storedRows(t, ids.otherLeafId);
    expect(other).toHaveLength(1);
    expect(other[0].platformData?.bsc).toBeUndefined();
    await settle(t);
  });

  test("an id that is gone is refused, never inserted", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    const rowId = await nbRow(t, ids.leafId, "1", "Gone Card");
    await t.run((ctx) => ctx.db.delete(rowId));

    await commit(t, ids, [
      card({ cardNumber: "1", cardName: "Gone Card", bscRef: "bsc-1", nbCardId: rowId }),
    ]);

    expect(await storedRows(t, ids.leafId)).toHaveLength(0);
    await settle(t);
  });

  test("two cards claiming one row are a tie: neither is written", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    const rowId = await nbRow(t, ids.leafId, "38", "Pete Alonso");

    await commit(t, ids, [
      card({ cardNumber: "38", cardName: "Pete Alonso", bscRef: "bsc-38a", nbCardId: rowId }),
      card({ cardNumber: "38", cardName: "Pete Alonso", bscRef: "bsc-38b", nbCardId: rowId }),
    ]);

    const rows = await storedRows(t, ids.leafId);
    expect(rows).toHaveLength(1);
    expect(rows[0].platformData?.bsc).toBeUndefined();
    await settle(t);
  });

  test("a marketplace ref that already sits on a different row is a conflict: the card is excluded", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    const claimed = await nbRow(t, ids.leafId, "5", "Claimed Card");
    const holder = await t.run((ctx) =>
      insertTestCard(ctx, {
        selectorOptionId: ids.leafId,
        cardNumber: "6",
        cardName: "Holder Card",
        platformData: { bsc: { ref: "bsc-held", src: "b0" } },
        sortOrder: 1,
        lastUpdated: Date.now(),
      }),
    );

    await commit(t, ids, [
      card({ cardNumber: "5", cardName: "Claimed Card", bscRef: "bsc-held", nbCardId: claimed }),
    ]);

    const rows = await storedRows(t, ids.leafId);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r._id === claimed)?.platformData?.bsc).toBeUndefined();
    expect(rows.find((r) => r._id === holder)?.platformData?.bsc?.ref).toBe("bsc-held");
    await settle(t);
  });

  test("a card carrying an NB id and no marketplace linkage is dropped", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    const rowId = await nbRow(t, ids.leafId, "9", "No Linkage");

    await commit(t, ids, [card({ cardNumber: "9", cardName: "No Linkage", nbCardId: rowId })]);

    const rows = await storedRows(t, ids.leafId);
    expect(rows).toHaveLength(1);
    expect(rows[0].platformData).toEqual({});
    await settle(t);
  });

  test("cards without an NB id commit exactly as before (ref tier, then insert)", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    await t.run((ctx) =>
      insertTestCard(ctx, {
        selectorOptionId: ids.leafId,
        cardNumber: "1",
        cardName: "Linked Already",
        platformData: { bsc: { ref: "bsc-1", src: "b0" } },
        sortOrder: 0,
        lastUpdated: Date.now(),
      }),
    );

    await commit(t, ids, [
      card({ cardNumber: "1", cardName: "Linked Already", bscRef: "bsc-1" }),
      card({ cardNumber: "2", cardName: "New One", bscRef: "bsc-2" }),
    ]);

    const rows = await storedRows(t, ids.leafId);
    expect(rows.map((r) => r.cardName).sort()).toEqual(["Linked Already", "New One"]);
    await settle(t);
  });
});
