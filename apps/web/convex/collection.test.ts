/**
 * NEO-358 — a collector's copies (`convex/collection.ts`).
 *
 * Add (with the lazy Main binder), the server-side fold (identical in every
 * field folds; a cert or serial never does), edit, remove, restore, ownership
 * refusals, the batch cap, building sets, and both completion pairs
 * (regular cards by default, every card including variations).
 */

import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { isPlainLine } from "./collectionInventory";
import {
  MAX_BUILDING_CARDS_RECOUNT_LINES,
  MAX_LINES_PER_CARD,
  MAX_OWNED_PAGE_LINES,
  MAX_TALLY_RECOUNT_LINES,
  foldsInto,
  isIsoDate,
} from "./collection";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { priceEveryVariant } from "../lib/testing/common-prices";
import type { Id } from "./_generated/dataModel";
import { insertTestCard } from "../lib/testing/card-row";

import { scheduledUsageEvents, usageEventEnvOff, usageEventEnvOn } from "../lib/testing/usage-events";

// NEO-787: the scheduled capture is read from the queue; never sent.
vi.mock("posthog-node", () => ({
  PostHog: class {
    capture() {}
    async shutdown() {}
  },
}));

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "collector_me_001" };
const THEM = { subject: "collector_them_002" };

async function setup() {
  const t = convexTest(schema, modules);
  const fx = await seedCollectionCatalog(t);
  await priceEveryVariant(t, ME.subject); // NEO-844: a box takes a card only with its common price
  return { t, fx, me: t.withIdentity(ME), them: t.withIdentity(THEM) };
}

async function copiesOwnedBy(t: ReturnType<typeof convexTest>, ownerId: string) {
  return t.run(async (ctx) =>
    (await ctx.db.query("collectionCopies").collect()).filter((r) => r.ownerId === ownerId),
  );
}

describe("auth", () => {
  test("every collection function refuses a signed-out caller", async () => {
    const { t, fx } = await setup();
    const calls: Array<() => Promise<unknown>> = [
      () => t.query(api.collection.summary, {}),
      () => t.query(api.collection.copiesOf, { cardId: fx.gooden1 }),
      () => t.query(api.collection.copiesInVariant, { variantId: fx.baseId, side: "collection" }),
      () => t.query(api.collection.variantCompletion, { variantId: fx.baseId, side: "collection" }),
      () => t.query(api.collection.setCompletion, { setId: fx.setId, side: "collection" }),
      () => t.query(api.collection.buildingSets, {}),
      () => t.mutation(api.collection.addHave, { cardId: fx.gooden1 }),
      () => t.mutation(api.collection.addHaves, { cardIds: [fx.gooden1] }),
      () => t.mutation(api.collection.addLineItem, { cardId: fx.gooden1, details: { quantity: 1 } }),
      () => t.mutation(api.collection.setBuilding, { setId: fx.setId, building: true }),
      () => t.mutation(api.collection.restoreCopy, { cardId: fx.gooden1, details: { quantity: 1 } }),
    ];
    for (const call of calls) await expect(call()).rejects.toThrow(/Not authenticated/);
    expect(await t.run(async (ctx) => ctx.db.query("collectionCopies").collect())).toEqual([]);
  });
});

describe("add", () => {
  test("addHave makes the Main binder once and files the copy under its variant and set", async () => {
    const { t, fx, me } = await setup();
    const first = await me.mutation(api.collection.addHave, {
      cardId: fx.gooden1,
      acquiredOn: "2026-10-23",
    });
    expect(first.merged).toBe(false);
    const [copy] = await copiesOwnedBy(t, ME.subject);
    expect(copy).toMatchObject({
      cardId: fx.gooden1,
      variantId: fx.baseId,
      setId: fx.setId,
      quantity: 1,
      acquiredOn: "2026-10-23",
    });
    const containers = await t.run(async (ctx) => ctx.db.query("collectionContainers").collect());
    expect(containers).toEqual([
      expect.objectContaining({ ownerId: ME.subject, kind: "binder", system: "main", name: "Main" }),
    ]);
    expect(copy.homeId).toBe(containers[0]._id);

    // A second add of another card reuses Main.
    await me.mutation(api.collection.addHave, { cardId: fx.strawberry2 });
    expect(await t.run(async (ctx) => ctx.db.query("collectionContainers").collect())).toHaveLength(1);
  });

  test("addHaves adds a batch in order and refuses more than 200", async () => {
    const { fx, me } = await setup();
    const results = await me.mutation(api.collection.addHaves, {
      cardIds: [fx.gooden1, fx.strawberry2, fx.gooden1],
    });
    expect(results.map((r) => [r.cardId, r.merged])).toEqual([
      [fx.gooden1, false],
      [fx.strawberry2, false],
      [fx.gooden1, true],
    ]);
    await expect(
      me.mutation(api.collection.addHaves, { cardIds: Array(201).fill(fx.gooden1) }),
    ).rejects.toThrow(/more than 200/);
  });

  test("a card that left the catalog is refused", async () => {
    const { t, fx, me } = await setup();
    await t.run(async (ctx) => ctx.db.delete(fx.strawberry2));
    await expect(me.mutation(api.collection.addHave, { cardId: fx.strawberry2 })).rejects.toThrow(
      /isn't in the catalog anymore/,
    );
  });

  test("details are checked: quantity, dates, cost, a grade, one-of-a-kind quantity", async () => {
    const { fx, me } = await setup();
    const add = (details: Record<string, unknown>) =>
      me.mutation(api.collection.addLineItem, {
        cardId: fx.gooden1,
        details: { quantity: 1, ...details } as never,
      });
    await expect(add({ quantity: 0 })).rejects.toThrow(/Quantity/);
    await expect(add({ quantity: 1.5 })).rejects.toThrow(/Quantity/);
    await expect(add({ acquiredOn: "2026-02-30" })).rejects.toThrow(/real date/);
    await expect(add({ costCents: -1 })).rejects.toThrow(/Cost/);
    await expect(add({ costCents: 1.25 })).rejects.toThrow(/Cost/);
    await expect(add({ minPriceCents: -1 })).rejects.toThrow(/Minimum price/);
    await expect(add({ minPriceCents: 0.5 })).rejects.toThrow(/Minimum price/);
    await expect(add({ grading: { grader: "PSA", grade: "  " } })).rejects.toThrow(/grade/);
    await expect(add({ quantity: 2, serialNumber: "23/50" })).rejects.toThrow(/one of a kind/);
    await expect(
      add({ quantity: 2, grading: { grader: "PSA", grade: "10", cert: "123" } }),
    ).rejects.toThrow(/one of a kind/);
  });

  test("a want-list style system container is never a home, and another's binder is not found", async () => {
    const { t, fx, me } = await setup();
    const theirs = await t.run(async (ctx) =>
      ctx.db.insert("collectionContainers", {
        ownerId: THEM.subject,
        kind: "box",
        name: "Their box",
        lastUpdated: 0,
      }),
    );
    await expect(
      me.mutation(api.collection.addLineItem, {
        cardId: fx.gooden1,
        details: { quantity: 1, homeId: theirs },
      }),
    ).rejects.toThrow(/isn't in your collection/);
    expect(await copiesOwnedBy(t, ME.subject)).toEqual([]);
  });
});

describe("fold", () => {
  test("identical in every field folds; any difference makes a new line", async () => {
    const { t, fx, me } = await setup();
    const details = {
      quantity: 2,
      condition: "Near Mint" as const,
      costCents: 150,
      acquiredOn: "2026-10-01",
      location: "Box 3",
      notes: "  pack pulled  ",
    };
    const a = await me.mutation(api.collection.addLineItem, { cardId: fx.gooden1, details });
    const b = await me.mutation(api.collection.addLineItem, {
      cardId: fx.gooden1,
      details: { ...details, quantity: 3, notes: "pack pulled" },
    });
    expect(b).toEqual({
      copyId: a.copyId,
      merged: true,
      previous: expect.objectContaining({ quantity: 2, notes: "pack pulled" }),
    });
    expect((await copiesOwnedBy(t, ME.subject)).map((c) => c.quantity)).toEqual([5]);

    // Each single difference starts its own line.
    for (const change of [
      { condition: "Mint" as const },
      { costCents: 151 },
      { minPriceCents: 25 },
      { acquiredOn: "2026-10-02" },
      { location: "Box 4" },
      { notes: "different" },
      { grading: { grader: "PSA" as const, grade: "9" } },
    ]) {
      const r = await me.mutation(api.collection.addLineItem, {
        cardId: fx.gooden1,
        details: { ...details, ...change },
      });
      expect(r.merged).toBe(false);
    }
    expect(await copiesOwnedBy(t, ME.subject)).toHaveLength(8);
  });

  test("a different home never folds", async () => {
    const { t, fx, me } = await setup();
    await me.mutation(api.collection.addHave, { cardId: fx.gooden1 });
    const box = await t.run(async (ctx) =>
      ctx.db.insert("collectionContainers", {
        ownerId: ME.subject,
        kind: "box",
        name: "For sale",
        lastUpdated: 0,
      }),
    );
    const r = await me.mutation(api.collection.addLineItem, {
      cardId: fx.gooden1,
      details: { quantity: 1, homeId: box },
    });
    expect(r.merged).toBe(false);
    expect(await copiesOwnedBy(t, ME.subject)).toHaveLength(2);
  });

  test("a cert or a serial never folds, even into an identical row", async () => {
    const { t, fx, me } = await setup();
    const slab = { quantity: 1, grading: { grader: "PSA" as const, grade: "10", cert: "4400123" } };
    await me.mutation(api.collection.addLineItem, { cardId: fx.gold1, details: slab });
    const again = await me.mutation(api.collection.addLineItem, { cardId: fx.gold1, details: slab });
    expect(again.merged).toBe(false);
    const serial = { quantity: 1, serialNumber: "23/50" };
    await me.mutation(api.collection.addLineItem, { cardId: fx.gold1, details: serial });
    const twice = await me.mutation(api.collection.addLineItem, { cardId: fx.gold1, details: serial });
    expect(twice.merged).toBe(false);
    expect(await copiesOwnedBy(t, ME.subject)).toHaveLength(4);
  });

  test("foldsInto, directly", () => {
    const home = "h1" as Id<"collectionContainers">;
    const raw = { quantity: 1, homeId: home, condition: "Mint" as const };
    expect(foldsInto(raw, { ...raw, quantity: 4 })).toBe(true);
    expect(foldsInto(raw, { ...raw, serialNumber: "1/1" })).toBe(false);
    expect(foldsInto({ ...raw, grading: { grader: "BGS", grade: "9.5", cert: "x" } }, raw)).toBe(false);
    expect(foldsInto(raw, { ...raw, homeId: "h2" as Id<"collectionContainers"> })).toBe(false);
  });

  test("isIsoDate accepts real dates only", () => {
    expect(isIsoDate("2024-02-29")).toBe(true);
    expect(isIsoDate("2023-02-29")).toBe(false);
    expect(isIsoDate("2024-2-1")).toBe(false);
  });
});

describe("edit, remove, restore", () => {
  test("updateCopy replaces the details and returns the previous ones for undo", async () => {
    const { t, fx, me } = await setup();
    const { copyId } = await me.mutation(api.collection.addLineItem, {
      cardId: fx.gooden1,
      details: { quantity: 2, condition: "Good", notes: "first" },
    });
    const { previous } = await me.mutation(api.collection.updateCopy, {
      copyId,
      details: { quantity: 3, condition: "Mint", location: "Shelf" },
    });
    expect(previous).toMatchObject({ quantity: 2, condition: "Good", notes: "first" });
    const [row] = await copiesOwnedBy(t, ME.subject);
    expect(row).toMatchObject({ quantity: 3, condition: "Mint", location: "Shelf" });
    expect(row.notes).toBeUndefined();
    expect(row.homeId).toBe(previous.homeId);

    // Undo puts it back exactly.
    await me.mutation(api.collection.updateCopy, { copyId, details: previous });
    const [undone] = await copiesOwnedBy(t, ME.subject);
    expect(undone).toMatchObject({ quantity: 2, condition: "Good", notes: "first" });
    expect(undone.location).toBeUndefined();
  });

  test("removeCopy hard-deletes and restoreCopy re-inserts the same details", async () => {
    const { t, fx, me } = await setup();
    const { copyId } = await me.mutation(api.collection.addLineItem, {
      cardId: fx.gold1,
      details: { quantity: 1, serialNumber: "07/50", costCents: 2500, acquiredOn: "2026-01-05" },
    });
    const { removed } = await me.mutation(api.collection.removeCopy, { copyId });
    expect(await copiesOwnedBy(t, ME.subject)).toEqual([]);
    expect(removed.cardId).toBe(fx.gold1);

    const { copyId: restored } = await me.mutation(api.collection.restoreCopy, removed);
    const [row] = await copiesOwnedBy(t, ME.subject);
    expect(row._id).toBe(restored);
    expect(row).toMatchObject({
      cardId: fx.gold1,
      variantId: fx.goldId,
      setId: fx.setId,
      serialNumber: "07/50",
      costCents: 2500,
      acquiredOn: "2026-01-05",
      homeId: removed.details.homeId,
    });
  });

  test("removeCopies checks every row before removing any", async () => {
    const { t, fx, me, them } = await setup();
    const mine = await me.mutation(api.collection.addHave, { cardId: fx.gooden1 });
    const theirs = await them.mutation(api.collection.addHave, { cardId: fx.gooden1 });
    await expect(
      me.mutation(api.collection.removeCopies, { copyIds: [mine.copyId, theirs.copyId] }),
    ).rejects.toThrow(/isn't in your collection/);
    expect(await copiesOwnedBy(t, ME.subject)).toHaveLength(1);
    const { removed } = await me.mutation(api.collection.removeCopies, { copyIds: [mine.copyId] });
    expect(removed).toHaveLength(1);
    expect(await copiesOwnedBy(t, ME.subject)).toEqual([]);
  });

  test("another collector's copy cannot be read, edited or removed", async () => {
    const { t, fx, me, them } = await setup();
    const { copyId } = await them.mutation(api.collection.addLineItem, {
      cardId: fx.gooden1,
      details: { quantity: 1, notes: "theirs" },
    });
    await expect(
      me.mutation(api.collection.updateCopy, { copyId, details: { quantity: 9 } }),
    ).rejects.toThrow(/isn't in your collection/);
    await expect(me.mutation(api.collection.removeCopy, { copyId })).rejects.toThrow(
      /isn't in your collection/,
    );
    expect(await me.query(api.collection.copiesOf, { cardId: fx.gooden1 })).toEqual([]);
    const [row] = await copiesOwnedBy(t, THEM.subject);
    expect(row).toMatchObject({ quantity: 1, notes: "theirs" });
    // Their home is not mine to restore into either.
    await expect(
      me.mutation(api.collection.restoreCopy, {
        cardId: fx.gooden1,
        details: { quantity: 1, homeId: row.homeId },
      }),
    ).rejects.toThrow(/isn't in your collection/);
  });
});

describe("reads", () => {
  test("copiesOf, copiesInVariant and summary see only the caller's rows", async () => {
    const { fx, me, them } = await setup();
    await me.mutation(api.collection.addLineItem, { cardId: fx.gooden1, details: { quantity: 2 } });
    await me.mutation(api.collection.addHave, { cardId: fx.strawberry2 });
    await me.mutation(api.collection.addHave, { cardId: fx.gold1 });
    await them.mutation(api.collection.addHave, { cardId: fx.gooden1 });

    expect((await me.query(api.collection.copiesOf, { cardId: fx.gooden1 })).map((c) => c.quantity)).toEqual([2]);
    const inBase = await me.query(api.collection.copiesInVariant, { variantId: fx.baseId, side: "collection" });
    expect(inBase.map((c) => c.cardId).sort()).toEqual([fx.gooden1, fx.strawberry2].sort());
    expect(await me.query(api.collection.copiesInVariant, { variantId: "nope", side: "collection" })).toEqual([]);

    const summary = await me.query(api.collection.summary, {});
    expect(summary).toEqual({
      copies: 4,
      lines: 3,
      distinctCards: 3,
      buildingSets: 0,
      exact: true,
      offBuildCards: 3,
      offBuildExact: true,
    });
    const owned = await me.query(api.collection.ownedCards, { paginationOpts: { numItems: 10, cursor: null } });
    expect(owned.page.map((c) => c.cardId).sort()).toEqual([fx.gooden1, fx.strawberry2, fx.gold1].sort());
  });

  test("results carry NB data only", async () => {
    const { fx, me } = await setup();
    await me.mutation(api.collection.addHave, { cardId: fx.gooden1 });
    await me.mutation(api.collection.setBuilding, { setId: fx.setId, building: true });
    const text = JSON.stringify([
      await me.query(api.collection.copiesOf, { cardId: fx.gooden1 }),
      await me.query(api.collection.summary, {}),
      await me.query(api.collection.ownedCards, { paginationOpts: { numItems: 10, cursor: null } }),
      await me.query(api.collection.buildingSets, {}),
    ]);
    expect(text).not.toMatch(/platform|isCustom|"sku"|bsc|ownerId/i);
  });
});

describe("completion: regular cards by default, every card as the second pair", () => {
  test("variantCompletion counts distinct cards both ways", async () => {
    const { fx, me } = await setup();
    expect(await me.query(api.collection.variantCompletion, { variantId: fx.baseId, side: "collection" })).toEqual({
      owned: 0,
      total: 2,
      ownedAll: 0,
      totalAll: 3,
    });
    // Two copies of #1 count once.
    await me.mutation(api.collection.addLineItem, { cardId: fx.gooden1, details: { quantity: 2 } });
    await me.mutation(api.collection.addLineItem, {
      cardId: fx.gooden1,
      details: { quantity: 1, condition: "Mint" },
    });
    expect(await me.query(api.collection.variantCompletion, { variantId: fx.baseId, side: "collection" })).toEqual({
      owned: 1,
      total: 2,
      ownedAll: 1,
      totalAll: 3,
    });
    // The Sliding variation counts only in the "every card" pair.
    await me.mutation(api.collection.addHave, { cardId: fx.gooden1Sliding });
    expect(await me.query(api.collection.variantCompletion, { variantId: fx.baseId, side: "collection" })).toEqual({
      owned: 1,
      total: 2,
      ownedAll: 2,
      totalAll: 3,
    });
    await me.mutation(api.collection.addHave, { cardId: fx.strawberry2 });
    expect(await me.query(api.collection.variantCompletion, { variantId: fx.baseId, side: "collection" })).toEqual({
      owned: 2,
      total: 2,
      ownedAll: 3,
      totalAll: 3,
    });
  });

  test("an uncounted variant is counted by hand; a non-variant id is null", async () => {
    const { fx, me } = await setup();
    expect(await me.query(api.collection.variantCompletion, { variantId: fx.futureStarsId, side: "collection" })).toEqual({
      owned: 0,
      total: 1,
      ownedAll: 0,
      totalAll: 1,
    });
    expect(await me.query(api.collection.variantCompletion, { variantId: fx.setId, side: "collection" })).toBeNull();
    expect(await me.query(api.collection.variantCompletion, { variantId: "x", side: "collection" })).toBeNull();
  });

  test("setCompletion gives both owned counts per variant and for the set", async () => {
    const { fx, me } = await setup();
    await me.mutation(api.collection.addHave, { cardId: fx.gooden1 });
    await me.mutation(api.collection.addHave, { cardId: fx.gooden1Sliding });
    await me.mutation(api.collection.addHave, { cardId: fx.gold1 });
    const result = await me.query(api.collection.setCompletion, { setId: fx.setId, side: "collection" });
    expect(result.owned).toBe(2);
    expect(result.ownedAll).toBe(3);
    const byVariant = Object.fromEntries(result.variants.map((r) => [r.variantId, [r.owned, r.ownedAll]]));
    expect(byVariant).toEqual({ [fx.baseId]: [1, 2], [fx.goldId]: [1, 1] });
  });
});

describe("building sets", () => {
  test("setBuilding is explicit, idempotent and only takes a set row", async () => {
    const { fx, me, them } = await setup();
    expect(await me.mutation(api.collection.setBuilding, { setId: fx.setId, building: true })).toEqual({ changed: true });
    expect(await me.mutation(api.collection.setBuilding, { setId: fx.setId, building: true })).toEqual({ changed: false });
    await expect(
      me.mutation(api.collection.setBuilding, { setId: fx.baseId, building: true }),
    ).rejects.toThrow(/isn't in the catalog/);

    const mine = await me.query(api.collection.buildingSets, {});
    expect(mine.map((r) => [r.setId, r.set?.name])).toEqual([[fx.setId, "Topps Chrome"]]);
    expect(await them.query(api.collection.buildingSets, {})).toEqual([]);

    expect(await me.mutation(api.collection.setBuilding, { setId: fx.setId, building: false })).toEqual({ changed: true });
    expect(await me.mutation(api.collection.setBuilding, { setId: fx.setId, building: false })).toEqual({ changed: false });
    expect(await me.query(api.collection.buildingSets, {})).toEqual([]);
  });

  test("owning a card never marks its set as building", async () => {
    const { fx, me } = await setup();
    await me.mutation(api.collection.addHave, { cardId: fx.gooden1 });
    expect(await me.query(api.collection.buildingSets, {})).toEqual([]);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// No cap on a collection (Jason, 2026-10-23): a tally, and paged ownership
// ───────────────────────────────────────────────────────────────────────────

type T = ReturnType<typeof convexTest>;

/** The caller's collection counted by hand, the way the tally must read. */
async function truth(t: T, ownerId: string) {
  const rows = await copiesOwnedBy(t, ownerId);
  return {
    copies: rows.reduce((n, r) => n + r.quantity, 0),
    lines: rows.length,
    cards: new Set(rows.map((r) => r.cardId)).size,
  };
}

/** The tally stored on the caller's Main binder (null = not counted). */
async function storedTally(t: T, ownerId: string) {
  return t.run(async (ctx) => {
    const main = (await ctx.db.query("collectionContainers").collect()).find(
      (c) => c.ownerId === ownerId && c.system === "main",
    );
    return main?.tally ?? null;
  });
}

/** Every card `ownedCards` lists, walking the pages `numItems` lines at a time. */
async function walkOwned(me: ReturnType<T["withIdentity"]>, numItems: number) {
  const out: Array<{ cardId: string; quantity: number; lines: number; lastUpdated: number }> = [];
  let cursor: string | null = null;
  let pages = 0;
  for (;;) {
    const result: { page: typeof out; isDone: boolean; continueCursor: string } = await me.query(
      api.collection.ownedCards,
      { paginationOpts: { numItems, cursor } },
    );
    out.push(...result.page);
    pages += 1;
    if (result.isDone) return { cards: out, pages };
    cursor = result.continueCursor;
  }
}

describe("the tally: every write moves it in the same transaction", () => {
  test("adds, folds, edits, removes and restores all keep the tally equal to a hand count", async () => {
    const { t, fx, me, them } = await setup();
    const check = async () => {
      const want = await truth(t, ME.subject);
      expect(await storedTally(t, ME.subject)).toEqual(want);
      expect(await me.query(api.collection.summary, {})).toMatchObject({
        copies: want.copies,
        lines: want.lines,
        distinctCards: want.cards,
        exact: true,
      });
    };

    const first = await me.mutation(api.collection.addHave, { cardId: fx.gooden1 });
    await check();
    await me.mutation(api.collection.addHave, { cardId: fx.gooden1 }); // folds
    await check();
    const graded = await me.mutation(api.collection.addLineItem, {
      cardId: fx.gooden1,
      details: { quantity: 1, grading: { grader: "PSA", grade: "10", cert: "123" } },
    }); // a second line, same card
    await check();
    await me.mutation(api.collection.addHaves, { cardIds: [fx.strawberry2, fx.gold1, fx.strawberry2] });
    await check();
    await me.mutation(api.collection.updateCopy, { copyId: first.copyId, details: { quantity: 5 } });
    await check();
    const removed = await me.mutation(api.collection.removeCopy, { copyId: graded.copyId });
    await check(); // the card still has its raw stack
    await me.mutation(api.collection.restoreCopy, removed.removed);
    await check();
    const goldLine = (await copiesOwnedBy(t, ME.subject)).find((r) => r.cardId === fx.gold1)!;
    await me.mutation(api.collection.removeCopy, { copyId: goldLine._id });
    await check(); // the card is gone from the collection
    const left = await copiesOwnedBy(t, ME.subject);
    await me.mutation(api.collection.removeCopies, { copyIds: left.map((r) => r._id) });
    await check();
    expect(await storedTally(t, ME.subject)).toEqual({ copies: 0, lines: 0, cards: 0 });

    // Another collector's writes never touch mine.
    await them.mutation(api.collection.addHave, { cardId: fx.gooden1 });
    await check();
  });

  test("a refused write moves nothing", async () => {
    const { t, fx, me } = await setup();
    await me.mutation(api.collection.addHave, { cardId: fx.gooden1 });
    const before = await storedTally(t, ME.subject);
    await expect(
      me.mutation(api.collection.addHaves, { cardIds: [fx.strawberry2, "nope" as never] }),
    ).rejects.toThrow();
    expect(await storedTally(t, ME.subject)).toEqual(before);
  });

  test("a collector with no tally yet is counted by hand, and their next write keeps one", async () => {
    const { t, fx, me } = await setup();
    await me.mutation(api.collection.addHave, { cardId: fx.gooden1 });
    await me.mutation(api.collection.addHave, { cardId: fx.strawberry2 });
    await t.run(async (ctx) => {
      const main = (await ctx.db.query("collectionContainers").collect())[0];
      await ctx.db.patch(main._id, { tally: undefined });
    });
    expect(await me.query(api.collection.summary, {})).toMatchObject({ copies: 2, distinctCards: 2, exact: true });
    await me.mutation(api.collection.addHave, { cardId: fx.gold1 });
    expect(await storedTally(t, ME.subject)).toEqual({ copies: 3, lines: 3, cards: 3 });
  });

  test("a tally that drifted below zero is counted again by hand", async () => {
    const { t, fx, me } = await setup();
    const added = await me.mutation(api.collection.addHave, { cardId: fx.gooden1 });
    await me.mutation(api.collection.addHave, { cardId: fx.strawberry2 });
    await t.run(async (ctx) => {
      const main = (await ctx.db.query("collectionContainers").collect())[0];
      await ctx.db.patch(main._id, { tally: { copies: 0, lines: 0, cards: 0 } });
    });
    await me.mutation(api.collection.removeCopy, { copyId: added.copyId });
    expect(await storedTally(t, ME.subject)).toEqual({ copies: 1, lines: 1, cards: 1 });
  });
});

describe("everything else: distinct cards off every set build, exact", () => {
  /** A card in the fixture's second set (1986 Topps Traded). */
  async function tradedCard(t: T, fx: Awaited<ReturnType<typeof seedCollectionCatalog>>) {
    return t.run(async (ctx) => {
      const base = await ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Base",
        parentId: fx.set86Id,
        platformData: {},
        children: [],
        cardCount: 1,
        nonVariationCardCount: 1,
        lastUpdated: 1,
      });
      await ctx.db.patch(fx.set86Id, { children: [base] });
      return insertTestCard(ctx, {
        selectorOptionId: base,
        cardNumber: "7T",
        cardName: "Card 7T",
        platformData: {},
        sortOrder: 0,
        lastUpdated: 1,
      });
    });
  }

  /** The caller's building rows: what each keeps, and the hand count of its set. */
  async function buildingRows(t: T, ownerId: string) {
    return t.run(async (ctx) => {
      const rows = (await ctx.db.query("collectionBuildingSets").collect()).filter((r) => r.ownerId === ownerId);
      const copies = (await ctx.db.query("collectionCopies").collect()).filter((r) => r.ownerId === ownerId);
      return rows.map((r) => ({
        setId: r.setId,
        kept: r.cards,
        truth: new Set(copies.filter((c) => c.setId === r.setId).map((c) => c.cardId)).size,
      }));
    });
  }

  /** Distinct cards held whose set is not one the owner builds, by hand. */
  async function offBuildTruth(t: T, ownerId: string) {
    const building = new Set((await buildingRows(t, ownerId)).map((r) => r.setId as string));
    const rows = await copiesOwnedBy(t, ownerId);
    return new Set(rows.filter((r) => !building.has(r.setId)).map((r) => r.cardId)).size;
  }

  async function check(t: T, me: ReturnType<T["withIdentity"]>, offBuild: number) {
    expect(await offBuildTruth(t, ME.subject)).toBe(offBuild);
    expect(await me.query(api.collection.summary, {})).toMatchObject({
      offBuildCards: offBuild,
      offBuildExact: true,
    });
    for (const row of await buildingRows(t, ME.subject)) expect(row.kept).toBe(row.truth);
  }

  test("adds, folds, second lines, moves, removes, restores and set builds all keep it exact", async () => {
    const { t, fx, me, them } = await setup();
    const traded = await tradedCard(t, fx);
    await check(t, me, 0);

    await me.mutation(api.collection.setBuilding, { setId: fx.setId, building: true });
    await check(t, me, 0); // born counted: 0
    const first = await me.mutation(api.collection.addHave, { cardId: fx.gooden1 });
    await check(t, me, 0); // on the build
    await me.mutation(api.collection.addHave, { cardId: fx.gooden1 }); // folds
    await check(t, me, 0);
    const graded = await me.mutation(api.collection.addLineItem, {
      cardId: fx.gooden1,
      details: { quantity: 1, grading: { grader: "PSA", grade: "10", cert: "9" } },
    }); // a second line of a card already counted: still one card
    await check(t, me, 0);
    expect((await buildingRows(t, ME.subject))[0].kept).toBe(1);

    await me.mutation(api.collection.addHave, { cardId: traded });
    await check(t, me, 1); // off every build
    await me.mutation(api.collection.addHaves, { cardIds: [fx.strawberry2, fx.gold1, fx.strawberry2, traded] });
    await check(t, me, 1);
    expect((await buildingRows(t, ME.subject))[0].kept).toBe(3);

    // A move changes the home, never the card's set.
    const { containerId: box } = await me.mutation(api.collectionContainers.create, { kind: "box", name: "Show box" });
    const moved = await me.mutation(api.collection.moveCopy, { copyId: first.copyId, toHomeId: box, quantity: 1 });
    await check(t, me, 1);
    await me.mutation(api.collection.moveCopy, { copyId: moved.copyId, toHomeId: moved.from.homeId });
    await check(t, me, 1);

    // Removing a second line keeps the card; removing its last line loses it.
    const removedGraded = await me.mutation(api.collection.removeCopy, { copyId: graded.copyId });
    await check(t, me, 1);
    await me.mutation(api.collection.restoreCopy, removedGraded.removed);
    await check(t, me, 1);
    const goldLine = (await copiesOwnedBy(t, ME.subject)).find((r) => r.cardId === fx.gold1)!;
    const removedGold = await me.mutation(api.collection.removeCopy, { copyId: goldLine._id });
    await check(t, me, 1);
    expect((await buildingRows(t, ME.subject))[0].kept).toBe(2);
    await me.mutation(api.collection.restoreCopy, removedGold.removed); // the card comes back
    await check(t, me, 1);
    expect((await buildingRows(t, ME.subject))[0].kept).toBe(3);

    // Marking and dropping set builds.
    await me.mutation(api.collection.setBuilding, { setId: fx.set86Id, building: true });
    await check(t, me, 0);
    await me.mutation(api.collection.setBuilding, { setId: fx.setId, building: false });
    await check(t, me, 3);
    await me.mutation(api.collection.setBuilding, { setId: fx.set86Id, building: false });
    await check(t, me, 4);
    await me.mutation(api.collection.setBuilding, { setId: fx.setId, building: true }); // counted at birth
    await check(t, me, 1);
    expect((await buildingRows(t, ME.subject))[0].kept).toBe(3);

    // Another collector's writes never touch mine.
    await them.mutation(api.collection.setBuilding, { setId: fx.setId, building: true });
    await them.mutation(api.collection.addHaves, { cardIds: [fx.futureStar, traded] });
    await check(t, me, 1);
    expect((await buildingRows(t, THEM.subject))[0].kept).toBe(1);

    // removeCopies loses several cards at once, in two sets.
    const left = await copiesOwnedBy(t, ME.subject);
    await me.mutation(api.collection.removeCopies, { copyIds: left.map((r) => r._id) });
    await check(t, me, 0);
    expect((await buildingRows(t, ME.subject))[0].kept).toBe(0);
  });

  test("a set build without a kept count is counted by hand, and the next write that touches it keeps one", async () => {
    const { t, fx, me } = await setup();
    const traded = await tradedCard(t, fx);
    await me.mutation(api.collection.addHaves, { cardIds: [fx.gooden1, fx.strawberry2, traded] });
    await me.mutation(api.collection.setBuilding, { setId: fx.setId, building: true });
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("collectionBuildingSets").collect())[0];
      await ctx.db.patch(row._id, { cards: undefined }); // a NEO-358 row
    });
    expect(await me.query(api.collection.summary, {})).toMatchObject({ offBuildCards: 1, offBuildExact: true });
    await me.mutation(api.collection.addHave, { cardId: fx.gold1 });
    expect((await buildingRows(t, ME.subject))[0]).toMatchObject({ kept: 3, truth: 3 });
    expect(await me.query(api.collection.summary, {})).toMatchObject({ offBuildCards: 1, offBuildExact: true });
  });

  test("a count that drifted below zero is counted again by hand", async () => {
    const { t, fx, me } = await setup();
    await me.mutation(api.collection.setBuilding, { setId: fx.setId, building: true });
    const added = await me.mutation(api.collection.addHave, { cardId: fx.gooden1 });
    await me.mutation(api.collection.addHave, { cardId: fx.strawberry2 });
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("collectionBuildingSets").collect())[0];
      await ctx.db.patch(row._id, { cards: 0 });
    });
    await me.mutation(api.collection.removeCopy, { copyId: added.copyId });
    expect((await buildingRows(t, ME.subject))[0]).toMatchObject({ kept: 1, truth: 1 });
  });

  test("a collector whose tally is counted by hand gets the count off the same read", async () => {
    const { t, fx, me } = await setup();
    const traded = await tradedCard(t, fx);
    await me.mutation(api.collection.addHaves, { cardIds: [fx.gooden1, traded] });
    await me.mutation(api.collection.setBuilding, { setId: fx.setId, building: true });
    await t.run(async (ctx) => {
      const main = (await ctx.db.query("collectionContainers").collect()).find((c) => c.system === "main")!;
      await ctx.db.patch(main._id, { tally: undefined });
      const row = (await ctx.db.query("collectionBuildingSets").collect())[0];
      await ctx.db.patch(row._id, { cards: 99 }); // ignored: the lines themselves answer
    });
    expect(await me.query(api.collection.summary, {})).toMatchObject({
      distinctCards: 2,
      offBuildCards: 1,
      offBuildExact: true,
    });
  });

  test("a set build too big to count by hand reads as unknown, never a floor", async () => {
    const { t, fx, me } = await setup();
    // 26 cards x 200 lines in one set: past the hand count's read.
    expect(26 * MAX_LINES_PER_CARD).toBeGreaterThan(MAX_BUILDING_CARDS_RECOUNT_LINES);
    await insertManyOwned(t, fx, ME.subject, { cards: 26, linesPerCard: MAX_LINES_PER_CARD, keepTally: true });
    await me.mutation(api.collection.setBuilding, { setId: fx.setId, building: true });
    expect((await buildingRows(t, ME.subject))[0].kept).toBeUndefined();
    expect(await me.query(api.collection.summary, {})).toMatchObject({ distinctCards: 26, offBuildExact: false });
  }, 60_000);
});

describe("everything I own, paged", () => {
  test("newest first, each card once at its newest line, with the whole card's counts on any page", async () => {
    const { t, fx, me } = await setup();
    await me.mutation(api.collection.addLineItem, { cardId: fx.gooden1, details: { quantity: 2 } });
    await me.mutation(api.collection.addHave, { cardId: fx.strawberry2 });
    await me.mutation(api.collection.addLineItem, {
      cardId: fx.gooden1,
      details: { quantity: 1, serialNumber: "07/25" },
    });
    await me.mutation(api.collection.addHave, { cardId: fx.gold1 });
    // One line per page: Gooden's older line lands on a page of its own and
    // must not list him a second time.
    const { cards, pages } = await walkOwned(me, 1);
    expect(pages).toBeGreaterThanOrEqual(4);
    expect(cards.map((c) => c.cardId)).toEqual([fx.gold1, fx.gooden1, fx.strawberry2]);
    expect(cards.find((c) => c.cardId === fx.gooden1)).toMatchObject({ quantity: 3, lines: 2 });

    // A Have stamps the line, so that card moves to the top.
    await me.mutation(api.collection.addHave, { cardId: fx.strawberry2 });
    expect((await walkOwned(me, 2)).cards.map((c) => c.cardId)).toEqual([fx.strawberry2, fx.gold1, fx.gooden1]);
    void t;
  });

  test("a page reads at most MAX_OWNED_PAGE_LINES lines, whatever it is asked", async () => {
    const { t, fx, me } = await setup();
    await insertManyOwned(t, fx, ME.subject, { cards: MAX_OWNED_PAGE_LINES + 10, linesPerCard: 1, keepTally: true });
    const page = await me.query(api.collection.ownedCards, { paginationOpts: { numItems: 10_000, cursor: null } });
    expect(page.page).toHaveLength(MAX_OWNED_PAGE_LINES);
    expect(page.isDone).toBe(false);
  });

  // ownedCards has no line cap of its own: it pages MAX_OWNED_PAGE_LINES at a
  // time. Each card's lines here straddle page boundaries (100 lines against
  // 64-line pages), so the walk proves a card spread over several pages is
  // listed once, on the page holding its newest line, with every line
  // counted. A 5,000-line walk proved nothing more and cost ~80 full-table
  // scans in convex-test, over the 2 s unit limit (NEO-591).
  test("pages to the very last line: every card listed once, on the page holding its newest line, with all its lines counted", async () => {
    const { t, fx, me } = await setup();
    const cardsHeld = 3;
    const lines = 100;
    expect(lines % MAX_OWNED_PAGE_LINES).not.toBe(0);
    const ids = await insertManyOwned(t, fx, ME.subject, { cards: cardsHeld, linesPerCard: lines, keepTally: true });
    // Walk page by page, recording the page each card is listed on.
    const listed: Array<{ cardId: string; quantity: number; lines: number; page: number }> = [];
    let cursor: string | null = null;
    let pages = 0;
    for (;;) {
      const result: {
        page: Array<{ cardId: string; quantity: number; lines: number }>;
        isDone: boolean;
        continueCursor: string;
      } = await me.query(api.collection.ownedCards, {
        paginationOpts: { numItems: MAX_OWNED_PAGE_LINES, cursor },
      });
      for (const card of result.page) listed.push({ ...card, page: pages });
      pages += 1;
      if (result.isDone) break;
      cursor = result.continueCursor;
    }
    expect(pages).toBe(Math.ceil((cardsHeld * lines) / MAX_OWNED_PAGE_LINES));
    // Newest first: the last card inserted was touched last.
    const newestFirst = [...ids].reverse();
    expect(listed.map((c) => c.cardId)).toEqual(newestFirst);
    for (const card of listed) expect(card).toMatchObject({ quantity: lines, lines });
    // Lines run newest first, `lines` per card, so the k-th newest card's
    // newest line is line k*lines of the walk, on page floor(k*lines/64).
    expect(listed.map((c) => c.page)).toEqual(
      newestFirst.map((_, k) => Math.floor((k * lines) / MAX_OWNED_PAGE_LINES)),
    );
  });

  // 26 cards x 200 lines = 5,200 lines, past the 5,000 the hand count reads.
  // Seeded once (seeding is the cost, not the check) (NEO-591).
  describe("past the 5,000-line hand-count read", () => {
    const cardsHeld = 26;
    const lines = MAX_LINES_PER_CARD;
    let held: Awaited<ReturnType<typeof setup>>;
    beforeAll(async () => {
      expect(cardsHeld * lines).toBeGreaterThan(MAX_TALLY_RECOUNT_LINES);
      held = await setup();
      await insertManyOwned(held.t, held.fx, ME.subject, { cards: cardsHeld, linesPerCard: lines, keepTally: true });
    }, 60_000);

    test("the tally is exact", async () => {
      expect(await held.me.query(api.collection.summary, {})).toMatchObject({
        distinctCards: cardsHeld,
        lines: cardsHeld * lines,
        copies: cardsHeld * lines,
        exact: true,
      });
    });
  });

  test("an uncounted collection past the hand-count read says it is a floor, never the answer", async () => {
    const { t, fx, me } = await setup();
    const count = MAX_TALLY_RECOUNT_LINES + 50;
    await insertManyOwned(t, fx, ME.subject, { cards: count, linesPerCard: 1, keepTally: false });
    expect(await me.query(api.collection.summary, {})).toMatchObject({
      distinctCards: MAX_TALLY_RECOUNT_LINES,
      exact: false,
    });
    // A write cannot finish the count either, so it leaves the tally unset
    // rather than storing a floor as if it were the answer.
    await me.mutation(api.collection.addHave, { cardId: fx.gooden1 });
    expect(await storedTally(t, ME.subject)).toBeNull();
    expect((await me.query(api.collection.summary, {})).exact).toBe(false);
  }, 60_000);
});

/**
 * `cards` distinct cards on the fixture's Base, each with `linesPerCard` raw
 * one-copy lines, owned by `ownerId`; every line is touched one millisecond
 * after the one before, a card's lines together. `keepTally` stores the tally
 * a collector who added them one by one would have. Returns the card ids in
 * insertion order.
 */
async function insertManyOwned(
  t: T,
  fx: Awaited<ReturnType<typeof seedCollectionCatalog>>,
  ownerId: string,
  { cards, linesPerCard, keepTally }: { cards: number; linesPerCard: number; keepTally: boolean },
) {
  return t.run(async (ctx) => {
    const lines = cards * linesPerCard;
    const homeId = await ctx.db.insert("collectionContainers", {
      ownerId,
      kind: "binder",
      system: "main",
      name: "Main",
      ...(keepTally ? { tally: { copies: lines, lines, cards }, tallyScope: "collection" as const } : {}),
      lastUpdated: 1,
    });
    const ids: Array<Id<"cardChecklist">> = [];
    let stamp = 1_000_000;
    for (let i = 0; i < cards; i++) {
      const cardId = await insertTestCard(ctx, {
        selectorOptionId: fx.baseId,
        cardNumber: `M${i}`,
        cardName: "",
        platformData: {},
        sortOrder: 1000 + i,
        lastUpdated: 1,
      });
      ids.push(cardId);
      for (let j = 0; j < linesPerCard; j++) {
        await ctx.db.insert("collectionCopies", {
          ownerId,
          cardId,
          variantId: fx.baseId,
          setId: fx.setId,
          homeId,
          quantity: 1,
          notes: `line ${j}`,
          lastUpdated: stamp++,
        });
      }
    }
    return ids;
  });
}

describe("usage events (NEO-787)", () => {
  beforeEach(usageEventEnvOn);
  afterEach(usageEventEnvOff);

  test("addHave sends one card_added for the collection side", async () => {
    const { t, fx, me } = await setup();
    await me.mutation(api.collection.addHave, { cardId: fx.gooden1 });
    const sent = await scheduledUsageEvents(t, "card_added");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      distinctId: ME.subject,
      properties: { copies: 1, side: "collection", source: "have" },
      set: { is_admin: false },
    });
  });

  test("addHaves of 3 cards sends ONE event with copies 3", async () => {
    const { t, fx, me } = await setup();
    await me.mutation(api.collection.addHaves, { cardIds: [fx.gooden1, fx.strawberry2, fx.gooden1] });
    const sent = await scheduledUsageEvents(t, "card_added");
    expect(sent).toHaveLength(1);
    expect(sent[0].properties).toMatchObject({ copies: 3, side: "collection", source: "pasted_range" });
  });

  test("addLineItem sends source details with its quantity", async () => {
    const { t, fx, me } = await setup();
    await me.mutation(api.collection.addLineItem, { cardId: fx.gooden1, details: { quantity: 2 } });
    const sent = await scheduledUsageEvents(t, "card_added");
    expect(sent[0].properties).toMatchObject({ copies: 2, source: "details" });
  });

  test("sends nothing on a testing deployment", async () => {
    const { t, fx, me } = await setup();
    process.env.TESTING_RESET_SECRET = "x";
    await me.mutation(api.collection.addHave, { cardId: fx.gooden1 });
    expect(await scheduledUsageEvents(t)).toEqual([]);
  });
});

// NEO-973 — a binder copy's photos stand in for a boxed copy of the same card
// and condition that has none, so a change to that binder copy queues the card.
describe("a copy that lends its photos queues the card when it changes (NEO-973)", () => {
  async function lending(over: { boxedPhotos?: boolean; boxedCondition?: "Near Mint" | "Poor" } = {}) {
    const { t, fx, me, them } = await setup();
    const box = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Box" })).containerId;
    const binder = (await me.mutation(api.collectionContainers.create, { kind: "binder", name: "PC" })).containerId;
    const other = (await me.mutation(api.collectionContainers.create, { kind: "binder", name: "Dupes" })).containerId;
    const add = async (homeId: Id<"collectionContainers">, condition: string) =>
      (await me.mutation(api.collection.addLineItem, {
        cardId: fx.gooden1,
        details: { quantity: 1, homeId, condition } as never,
      })).copyId;
    const lender = await add(binder, "Near Mint");
    const boxed = await add(box, over.boxedCondition ?? "Near Mint");
    /** A live front on the line, as `copyPhotos` leaves it. */
    const photograph = (copyId: Id<"collectionCopies">) =>
      t.run(async (ctx) => {
        await ctx.db.insert("collectionCopyPhotos", {
          ownerId: ME.subject,
          copyId,
          side: "front",
          token: `token-${copyId}`,
          contentType: "image/webp",
          imageBytes: 100,
          thumbBytes: 10,
          status: "live",
          since: Date.now(),
        });
        await ctx.db.patch(copyId, { hasPhotos: true });
      });
    await photograph(lender);
    if (over.boxedPhotos) await photograph(boxed);
    await t.run(async (ctx) => {
      await ctx.db.insert("marketplaceListingStates", {
        ownerId: ME.subject,
        platform: "ebay",
        listingStartedAt: 1,
        lastUpdated: 0,
      });
      for (const row of await ctx.db.query("listingOutbox").collect()) await ctx.db.delete(row._id);
    });
    /** The queued rows as [card, photo refresh], then emptied. */
    const takeQueued = () =>
      t.run(async (ctx) => {
        const rows = await ctx.db.query("listingOutbox").collect();
        for (const row of rows) await ctx.db.delete(row._id);
        return rows.map((r) => [r.cardId, r.refreshPhotos ?? false]);
      });
    return { t, fx, me, them, box, binder, other, lender, boxed, takeQueued, queuedOnce: [[fx.gooden1, false]] };
  }

  test("removing it queues the card, and putting it back queues it again", async () => {
    const w = await lending();
    const { removed } = await w.me.mutation(api.collection.removeCopy, { copyId: w.lender });
    expect(await w.takeQueued()).toEqual(w.queuedOnce);
    await w.me.mutation(api.collection.restoreCopy, removed);
    expect(await w.takeQueued()).toEqual(w.queuedOnce);
  });

  test("removing it with a batch queues the card", async () => {
    const w = await lending();
    await w.me.mutation(api.collection.removeCopies, { copyIds: [w.lender] });
    expect(await w.takeQueued()).toEqual(w.queuedOnce);
  });

  test("moving it between binders queues nothing", async () => {
    const w = await lending();
    await w.me.mutation(api.collection.moveCopy, { copyId: w.lender, toHomeId: w.other });
    expect(await w.takeQueued()).toEqual([]);
  });

  test("changing its condition away from the boxed copy's, or back to it, queues the card", async () => {
    const w = await lending();
    const edit = (details: Record<string, unknown>) =>
      w.me.mutation(api.collection.updateCopy, { copyId: w.lender, details: { quantity: 1, ...details } as never });
    await edit({ condition: "Poor" });
    expect(await w.takeQueued()).toEqual(w.queuedOnce);
    await edit({ condition: "Near Mint" });
    expect(await w.takeQueued()).toEqual(w.queuedOnce);
    await edit({ condition: "Near Mint", notes: "no change to what it lends" });
    expect(await w.takeQueued()).toEqual([]);
  });

  test("grading it, or taking the grade off, queues the card", async () => {
    const w = await lending();
    const edit = (details: Record<string, unknown>) =>
      w.me.mutation(api.collection.updateCopy, { copyId: w.lender, details: { quantity: 1, ...details } as never });
    await edit({ condition: "Near Mint", grading: { grader: "PSA", grade: "9" } });
    expect(await w.takeQueued()).toEqual(w.queuedOnce);
    await edit({ condition: "Near Mint" });
    expect(await w.takeQueued()).toEqual(w.queuedOnce);
  });

  test("nothing is queued when the boxed copy has its own photo", async () => {
    const w = await lending({ boxedPhotos: true });
    await w.me.mutation(api.collection.updateCopy, { copyId: w.lender, details: { quantity: 1, condition: "Poor" } });
    await w.me.mutation(api.collection.updateCopy, { copyId: w.lender, details: { quantity: 1, condition: "Near Mint" } });
    const { removed } = await w.me.mutation(api.collection.removeCopy, { copyId: w.lender });
    await w.me.mutation(api.collection.restoreCopy, removed);
    expect(await w.takeQueued()).toEqual([]);
  });

  test("nothing is queued when the boxed copy is another condition, or the line has no photos", async () => {
    const poor = await lending({ boxedCondition: "Poor" });
    await poor.me.mutation(api.collection.removeCopy, { copyId: poor.lender });
    expect(await poor.takeQueued()).toEqual([]);

    const w = await lending();
    const bare = await w.me.mutation(api.collection.addLineItem, {
      cardId: w.fx.gooden1,
      details: { quantity: 1, homeId: w.other, condition: "Near Mint", notes: "no photos" },
    });
    await w.takeQueued();
    await w.me.mutation(api.collection.removeCopy, { copyId: bare.copyId });
    expect(await w.takeQueued()).toEqual([]);
  });

  test("another collector's photographed copy never queues mine, and theirs never queues from my box", async () => {
    const w = await lending({ boxedPhotos: true });
    const theirs = await w.them.mutation(api.collection.addHave, { cardId: w.fx.gooden1 });
    await w.t.run((ctx) => ctx.db.patch(theirs.copyId, { hasPhotos: true, condition: "Near Mint" }));
    await w.takeQueued();
    await w.them.mutation(api.collection.removeCopy, { copyId: theirs.copyId });
    expect(await w.takeQueued()).toEqual([]);

    // Their binder copy, my photoless boxed copy: still nothing, on their change.
    const mine = await lending();
    await mine.t.run(async (ctx) => {
      await ctx.db.insert("marketplaceListingStates", {
        ownerId: THEM.subject,
        platform: "ebay",
        listingStartedAt: 1,
        lastUpdated: 0,
      });
    });
    const their = await mine.them.mutation(api.collection.addHave, { cardId: mine.fx.gooden1 });
    await mine.t.run((ctx) => ctx.db.patch(their.copyId, { hasPhotos: true, condition: "Near Mint" }));
    await mine.takeQueued();
    await mine.them.mutation(api.collection.removeCopy, { copyId: their.copyId });
    expect(await mine.takeQueued()).toEqual([]);
  });
});

describe("listingLabel, what sets a copy apart (NEO-979)", () => {
  const addLabelled = async (s: Awaited<ReturnType<typeof setup>>, listingLabel: string | undefined) =>
    s.me.mutation(api.collection.addLineItem, {
      cardId: s.fx.gooden1,
      details: { quantity: 1, ...(listingLabel === undefined ? {} : { listingLabel }) },
    });

  test("is stored trimmed with runs of whitespace collapsed", async () => {
    const s = await setup();
    await addLabelled(s, "  FOX   silver\n\tdress ");
    const [row] = await copiesOwnedBy(s.t, ME.subject);
    expect(row.listingLabel).toBe("FOX silver dress");
  });

  test("blank is stored as absent", async () => {
    const s = await setup();
    await addLabelled(s, "   ");
    const [row] = await copiesOwnedBy(s.t, ME.subject);
    expect("listingLabel" in row).toBe(false);
  });

  test.each([
    ["a zero-width space", "FOX\u200bdress"],
    ["a bidi override", "FOX \u202e dress"],
    ["a control character", "FOX\u0000dress"],
    ["a lone surrogate", "FOX\ud800dress"],
  ])("%s is refused", async (_name, listingLabel) => {
    const s = await setup();
    await expect(addLabelled(s, listingLabel)).rejects.toThrow(/hidden character/);
    expect(await copiesOwnedBy(s.t, ME.subject)).toEqual([]);
  });

  test("a raw copy of a 1/1 never folds into a line; a graded one and an ordinary card still do", async () => {
    const s = await setup();
    const add = (details: Record<string, unknown> = {}) =>
      s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gooden1, details: { quantity: 1, ...details } as never });
    await add();
    expect((await add()).merged).toBe(true);
    await s.t.run(async (ctx) => {
      await ctx.db.patch(s.fx.gooden1, { printRun: 1 });
    });
    expect((await add()).merged).toBe(false);
    expect((await add()).merged).toBe(false);
    await add({ grading: { grader: "PSA", grade: "10" } });
    expect((await add({ grading: { grader: "PSA", grade: "10" } })).merged).toBe(true);
  });

  test("40 characters is accepted and 41 refused", async () => {
    const s = await setup();
    await addLabelled(s, "x".repeat(40));
    await expect(addLabelled(s, "y".repeat(41))).rejects.toThrow(/title add-on is too long/);
    expect(await copiesOwnedBy(s.t, ME.subject)).toHaveLength(1);
  });

  test("copies with different words never fold; with the same words they do", async () => {
    const s = await setup();
    await addLabelled(s, "silver");
    expect((await addLabelled(s, "gold")).merged).toBe(false);
    expect((await addLabelled(s, undefined)).merged).toBe(false);
    expect((await addLabelled(s, "silver")).merged).toBe(true);
    expect((await copiesOwnedBy(s.t, ME.subject)).map((r) => [r.listingLabel, r.quantity])).toEqual([
      ["silver", 2],
      ["gold", 1],
      [undefined, 1],
    ]);
  });

  test("an edit hands back the earlier words so Undo restores them", async () => {
    const s = await setup();
    const { copyId } = await addLabelled(s, "silver");
    const { previous } = await s.me.mutation(api.collection.updateCopy, {
      copyId,
      details: { quantity: 1, listingLabel: "gold" },
    });
    expect(previous.listingLabel).toBe("silver");
    await s.me.mutation(api.collection.updateCopy, { copyId, details: previous });
    const [row] = await copiesOwnedBy(s.t, ME.subject);
    expect(row.listingLabel).toBe("silver");
  });

  test("remove then restore keeps the words", async () => {
    const s = await setup();
    const { copyId } = await addLabelled(s, "silver");
    const { removed } = await s.me.mutation(api.collection.removeCopy, { copyId });
    await s.me.mutation(api.collection.restoreCopy, removed);
    const [row] = await copiesOwnedBy(s.t, ME.subject);
    expect(row.listingLabel).toBe("silver");
  });

  test("a line with words is not a plain line", () => {
    const plain = { condition: "Near Mint" as const };
    expect(isPlainLine(plain, "Near Mint")).toBe(true);
    expect(isPlainLine({ ...plain, listingLabel: "silver" }, "Near Mint")).toBe(false);
    expect(foldsInto({ quantity: 1, homeId: "h" as never, listingLabel: "a" }, { quantity: 1, homeId: "h" as never })).toBe(false);
  });
});
