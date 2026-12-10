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
import { api, internal } from "./_generated/api";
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

/*
 * NEO-779 adversarial pass — tier 0 against the shapes the happy path above
 * does not send: a row that is already linked, a client hint carrying content,
 * a second card reaching the same row by ref, and the chunk's own snapshot miss.
 */
describe("commitCardChecklist tier 0 — adversarial (NEO-779)", () => {
  const linkedRow = (t: T, leafId: SO, cardNumber: string, cardName: string, platformData: object) =>
    t.run((ctx) =>
      insertTestCard(ctx, {
        selectorOptionId: leafId,
        cardNumber,
        cardName,
        platformData,
        sortOrder: 0,
        lastUpdated: Date.now(),
      }),
    );

  test("a claimed row that already holds a BSC ref keeps it; a different fetched ref never replaces it", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    const rowId = await linkedRow(t, ids.leafId, "1", "Elly De La Cruz", {
      bsc: { ref: "bsc-original", src: "b0" },
    });

    await commit(t, ids, [
      card({ cardNumber: "1", cardName: "Elly De La Cruz", bscRef: "bsc-other", nbCardId: rowId }),
    ]);

    const rows = await storedRows(t, ids.leafId);
    expect(rows).toHaveLength(1);
    // Rule 5: an attached id stays attached unless the operator detaches it.
    expect(rows[0].platformData?.bsc?.ref).toBe("bsc-original");
    await settle(t);
  });

  test("a row linked on BSC only gains the SportLots ref; its BSC ref stays", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    const rowId = await linkedRow(t, ids.leafId, "4", "Noelvi Marte", {
      bsc: { ref: "bsc-4", src: "b0" },
    });

    await commit(t, ids, [card({ cardNumber: "4", cardName: "Noelvi Marte", slRef: "sl-4", nbCardId: rowId })]);

    const rows = await storedRows(t, ids.leafId);
    expect(rows).toHaveLength(1);
    expect(rows[0].platformData?.bsc?.ref).toBe("bsc-4");
    expect(rows[0].platformData?.sportlots?.ref).toBe("sl-4");
    await settle(t);
  });

  test("a claim sent under another number and name never renumbers or renames the row", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    const rowId = await nbRow(t, ids.leafId, "NNO", "Rhett Lowder");

    await commit(t, ids, [
      card({ cardNumber: "RL-12", cardName: "Lowder, Rhett", bscRef: "bsc-12", nbCardId: rowId }),
    ]);

    const rows = await storedRows(t, ids.leafId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ _id: rowId, cardNumber: "NNO", cardName: "Rhett Lowder" });
    expect(rows[0].platformData?.bsc?.ref).toBe("bsc-12");
    await settle(t);
  });

  test("a claim carrying applyFields and a fresh baseVersion still writes linkage only (D7: no applyFields)", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    const rowId = await nbRow(t, ids.leafId, "2", "Rhett Lowder");
    const before = await t.run(async (ctx) => (await ctx.db.get(rowId))!);

    await t.withIdentity(ADMIN_IDENTITY).action(api.selectorOptions.commitCardChecklist, {
      selectorOptionId: ids.leafId,
      sportId: ids.sportId,
      cards: [
        {
          ...card({ cardNumber: "2", cardName: "R. Lowder (marketplace)", bscRef: "bsc-2", nbCardId: rowId }),
          applyFields: ["cardName"],
          baseVersion: before.lastUpdated,
        },
      ],
    });

    const rows = await storedRows(t, ids.leafId);
    expect(rows).toHaveLength(1);
    expect(rows[0].cardName).toBe("Rhett Lowder");
    await settle(t);
  });

  test.each([
    ["the claim first", true],
    ["the ref card first", false],
  ])("a claim and a ref-matched card reaching one row (%s): one write, nothing inserted", async (_label, claimFirst) => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    const rowId = await linkedRow(t, ids.leafId, "7", "Matt McLain", { bsc: { ref: "bsc-7", src: "b0" } });
    const claim = card({ cardNumber: "7", cardName: "Matt McLain", slRef: "sl-7", nbCardId: rowId });
    const byRef = card({ cardNumber: "7", cardName: "Matt McLain", bscRef: "bsc-7" });

    await commit(t, ids, claimFirst ? [claim, byRef] : [byRef, claim]);

    const rows = await storedRows(t, ids.leafId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ _id: rowId, cardNumber: "7", cardName: "Matt McLain" });
    expect(rows[0].platformData?.bsc?.ref).toBe("bsc-7");
    await settle(t);
  });

  test("a claim whose ref the row already holds is a no-op re-link: one row, same ref", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    const rowId = await linkedRow(t, ids.leafId, "8", "Spencer Steer", { bsc: { ref: "bsc-8", src: "b0" } });

    await commit(t, ids, [card({ cardNumber: "8", cardName: "Spencer Steer", bscRef: "bsc-8", nbCardId: rowId })]);

    const rows = await storedRows(t, ids.leafId);
    expect(rows).toHaveLength(1);
    expect(rows[0].platformData?.bsc?.ref).toBe("bsc-8");
    await settle(t);
  });

  test("a refused claim creates no player either: excluded from everything after the match", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    const foreign = await nbRow(t, ids.otherLeafId, "1", "Elsewhere Card");

    await commit(t, ids, [
      {
        ...card({ cardNumber: "1", cardName: "Brandnew Playername", bscRef: "bsc-1", nbCardId: foreign }),
        players: ["Brandnew Playername"],
      },
    ]);

    expect(await storedRows(t, ids.leafId)).toHaveLength(0);
    const players = await t.run((ctx) => ctx.db.query("players").collect());
    expect(players.filter((p) => p.name === "Brandnew Playername")).toHaveLength(0);
    await settle(t);
  });

  test("the chunk refuses a claim whose incoming BSC ref differs from the stored one: nothing is written", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    const rowId = await linkedRow(t, ids.leafId, "6", "Jordan Walker", {
      bsc: { ref: "bsc-stored", src: "b0" },
    });
    const before = await t.run(async (ctx) => (await ctx.db.get(rowId))!);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = await t.mutation(internal.selectorOptions.commitCardChecklistChunk, {
      selectorOptionId: ids.leafId,
      sportValue: "Baseball",
      setNameValue: "Test Set",
      cards: [
        {
          cardNumber: "6",
          cardName: "Jordan Walker",
          platformData: {
            bsc: { ref: "bsc-incoming", setId: "real-bsc-set" },
            sportlots: { ref: "sl-6" },
          },
          sortOrder: 0,
          playerNames: [],
          teamNames: [],
          existingId: rowId,
          nbCardId: rowId,
        },
      ],
    });

    expect(result.storedIds).toEqual([]);
    const after = await t.run(async (ctx) => (await ctx.db.get(rowId))!);
    expect(after).toEqual(before);
    expect(await storedRows(t, ids.leafId)).toHaveLength(1);
    expect(warn.mock.calls.some(([line]) => String(line).includes("commit_chunk_nb_cards_refused"))).toBe(true);
    await settle(t);
  });

  test("the chunk refuses a claim whose row left its snapshot (no existingId), never inserting it", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    const rowId = await nbRow(t, ids.leafId, "3", "Gone Before Chunk");
    await t.run((ctx) => ctx.db.delete(rowId));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = await t.mutation(internal.selectorOptions.commitCardChecklistChunk, {
      selectorOptionId: ids.leafId,
      sportValue: "Baseball",
      setNameValue: "Test Set",
      cards: [
        {
          cardNumber: "3",
          cardName: "Gone Before Chunk",
          platformData: { bsc: { ref: "bsc-3", setId: "real-bsc-set" } },
          sortOrder: 0,
          playerNames: [],
          teamNames: [],
          nbCardId: rowId,
        },
      ],
    });

    expect(result.storedIds).toEqual([]);
    expect(await storedRows(t, ids.leafId)).toHaveLength(0);
    expect(warn.mock.calls.some(([line]) => String(line).includes("commit_chunk_nb_cards_refused"))).toBe(true);
    await settle(t);
  });
});

/*
 * NEO-779 (P-gap) — in a payload that carries an NB claim, a card with no claim
 * matches a stored row only by a marketplace ref it already holds; the number
 * tiers (a ref-less NB row sharing its number) never pair it.
 */
describe("commitCardChecklist — unclaimed cards in a link payload (NEO-779 P-gap)", () => {
  test("a card with no nbCardId does not number-match a ref-less NB row when the payload carries a claim", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    const claimed = await nbRow(t, ids.leafId, "1", "Claimed Card");
    const other = await nbRow(t, ids.leafId, "2", "Other NB Card");

    await commit(t, ids, [
      card({ cardNumber: "1", cardName: "Claimed Card", bscRef: "bsc-1", nbCardId: claimed }),
      card({ cardNumber: "2", cardName: "Marketplace Two", bscRef: "bsc-2" }),
    ]);

    const rows = await storedRows(t, ids.leafId);
    expect(rows).toHaveLength(3);
    expect(rows.find((r) => r._id === other)?.platformData?.bsc).toBeUndefined();
    expect(rows.find((r) => r._id === claimed)?.platformData?.bsc?.ref).toBe("bsc-1");
    await settle(t);
  });

  test("control: the same unclaimed card in a payload with no claim number-matches as it always has", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    const other = await nbRow(t, ids.leafId, "2", "Other NB Card");

    await commit(t, ids, [card({ cardNumber: "2", cardName: "Marketplace Two", bscRef: "bsc-2" })]);

    const rows = await storedRows(t, ids.leafId);
    expect(rows).toHaveLength(1);
    expect(rows.find((r) => r._id === other)?.platformData?.bsc?.ref).toBe("bsc-2");
    await settle(t);
  });
});
