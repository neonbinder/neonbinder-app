/**
 * NEO-378 — a collector's common card price per exact variant
 * (`convex/commonPrices.ts`), and a copy's own minimum price.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { priceEveryVariant } from "../lib/testing/common-prices";
import { cancelScheduled, drainScheduled } from "../lib/testing/drain-scheduled";
import type { MutationCtx } from "./_generated/server";
import { getOrCreateUnsorted } from "./collectionContainers";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "collector_me_001" };
const THEM = { subject: "collector_them_002" };

async function setup() {
  const t = convexTest(schema, modules);
  const fx = await seedCollectionCatalog(t);
  return { t, fx, me: t.withIdentity(ME), them: t.withIdentity(THEM) };
}

describe("common prices", () => {
  test("refuse a signed-out caller and write nothing", async () => {
    const { t, fx } = await setup();
    await expect(t.query(api.commonPrices.forVariants, { variantIds: [fx.baseId] })).rejects.toThrow(
      /Not authenticated/,
    );
    await expect(
      t.mutation(api.commonPrices.set, { variantId: fx.baseId, priceCents: 25 }),
    ).rejects.toThrow(/Not authenticated/);
    expect(await t.run(async (ctx) => ctx.db.query("variantCommonPrices").collect())).toEqual([]);
  });

  test("set, read, change and clear one variant's price, each returning the one it replaced", async () => {
    const { fx, me } = await setup();
    expect(await me.query(api.commonPrices.forVariants, { variantIds: [fx.baseId, fx.goldId] })).toEqual([]);

    expect(await me.mutation(api.commonPrices.set, { variantId: fx.baseId, priceCents: 25 })).toEqual({
      previous: null,
    });
    expect(await me.mutation(api.commonPrices.set, { variantId: fx.goldId, priceCents: 150 })).toEqual({
      previous: null,
    });
    expect(await me.query(api.commonPrices.forVariants, { variantIds: [fx.baseId, fx.goldId] })).toEqual([
      { variantId: fx.baseId, priceCents: 25 },
      { variantId: fx.goldId, priceCents: 150 },
    ]);

    expect(await me.mutation(api.commonPrices.set, { variantId: fx.baseId, priceCents: 18 })).toEqual({
      previous: 25,
    });
    expect(await me.mutation(api.commonPrices.set, { variantId: fx.baseId, priceCents: null })).toEqual({
      previous: 18,
    });
    expect(await me.query(api.commonPrices.forVariants, { variantIds: [fx.baseId, fx.goldId] })).toEqual([
      { variantId: fx.goldId, priceCents: 150 },
    ]);
  });

  test("are the caller's own: another collector neither sees nor changes them", async () => {
    const { fx, me, them } = await setup();
    await me.mutation(api.commonPrices.set, { variantId: fx.baseId, priceCents: 25 });
    expect(await them.query(api.commonPrices.forVariants, { variantIds: [fx.baseId] })).toEqual([]);
    await them.mutation(api.commonPrices.set, { variantId: fx.baseId, priceCents: 99 });
    expect(await me.query(api.commonPrices.forVariants, { variantIds: [fx.baseId] })).toEqual([
      { variantId: fx.baseId, priceCents: 25 },
    ]);
  });

  test("refuse a price that is not whole cents, and a row that is not a variant", async () => {
    const { fx, me } = await setup();
    await expect(me.mutation(api.commonPrices.set, { variantId: fx.baseId, priceCents: -1 })).rejects.toThrow(
      /Common price/,
    );
    await expect(me.mutation(api.commonPrices.set, { variantId: fx.baseId, priceCents: 2.5 })).rejects.toThrow(
      /Common price/,
    );
    await expect(me.mutation(api.commonPrices.set, { variantId: fx.setId, priceCents: 25 })).rejects.toThrow(
      /isn't in the catalog/,
    );
    await expect(me.mutation(api.commonPrices.set, { variantId: "nope", priceCents: 25 })).rejects.toThrow(
      /isn't in the catalog/,
    );
  });

  test("a read skips what is not an id instead of failing", async () => {
    const { fx, me } = await setup();
    await me.mutation(api.commonPrices.set, { variantId: fx.baseId, priceCents: 25 });
    expect(await me.query(api.commonPrices.forVariants, { variantIds: ["nope", fx.baseId, fx.baseId] })).toEqual([
      { variantId: fx.baseId, priceCents: 25 },
    ]);
  });
});

/**
 * NEO-844 — a common price can be changed but not cleared while the owner has
 * any copy of that exact variant in a box (`COMMON_PRICE_IN_USE`).
 */
const CAP = 120;
describe("clearing a common price while cards of the checklist are in a box", () => {
  const IN_USE = /Cards from this checklist are still in your boxes, so it needs a price\. Change it instead\./;

  async function boxed() {
    const s = await setup();
    await s.me.mutation(api.commonPrices.set, { variantId: s.fx.baseId, priceCents: 25 });
    const box = (await s.me.mutation(api.collectionContainers.create, { kind: "box", name: "Show box" })).containerId;
    const binder = (await s.me.mutation(api.collectionContainers.create, { kind: "binder", name: "Keepers" })).containerId;
    const clear = (variantId = s.fx.baseId, who = s.me) =>
      who.mutation(api.commonPrices.set, { variantId, priceCents: null });
    const priceOf = async (variantId = s.fx.baseId, who = s.me) =>
      (await who.query(api.commonPrices.forVariants, { variantIds: [variantId] }))[0]?.priceCents ?? null;
    return { ...s, box, binder, clear, priceOf };
  }

  test("is refused with its own code and message, and the price stays", async () => {
    const w = await boxed();
    await w.me.mutation(api.collection.addLineItem, { cardId: w.fx.gooden1, details: { quantity: 1, homeId: w.box } });
    const refusal = await w.clear().then(
      () => null,
      (e: unknown) => e,
    );
    expect(refusal).not.toBeNull();
    expect((refusal as { data: unknown }).data).toEqual({
      code: "COMMON_PRICE_IN_USE",
      message: "Cards from this checklist are still in your boxes, so it needs a price. Change it instead.",
    });
    await expect(w.clear()).rejects.toThrow(IN_USE);
    expect(await w.priceOf()).toBe(25);
  });

  test("changing it, to any amount (zero included), is never refused", async () => {
    const w = await boxed();
    await w.me.mutation(api.collection.addLineItem, { cardId: w.fx.gooden1, details: { quantity: 1, homeId: w.box } });
    expect(await w.me.mutation(api.commonPrices.set, { variantId: w.fx.baseId, priceCents: 0 })).toEqual({ previous: 25 });
    expect(await w.priceOf()).toBe(0);
    expect(await w.me.mutation(api.commonPrices.set, { variantId: w.fx.baseId, priceCents: 99 })).toEqual({ previous: 0 });
  });

  test("with no card in a box it clears, as it always did", async () => {
    const w = await boxed();
    expect(await w.clear()).toEqual({ previous: 25 });
    expect(await w.priceOf()).toBeNull();
  });

  test("clears once the last box copy is removed, and is refused again when a card goes back", async () => {
    const w = await boxed();
    const { copyId } = await w.me.mutation(api.collection.addLineItem, {
      cardId: w.fx.gooden1,
      details: { quantity: 2, homeId: w.box },
    });
    await expect(w.clear()).rejects.toThrow(IN_USE);
    await w.me.mutation(api.collection.removeCopy, { copyId });
    expect(await w.clear()).toEqual({ previous: 25 });
    expect(await w.priceOf()).toBeNull();
  });

  test("binder-only copies do not count: it clears", async () => {
    const w = await boxed();
    for (let i = 0; i < 3; i++) {
      await w.me.mutation(api.collection.addLineItem, {
        cardId: w.fx.gooden1,
        details: { quantity: 1, homeId: w.binder, ...(i ? { notes: `line ${i}` } : {}) },
      });
    }
    expect(await w.clear()).toEqual({ previous: 25 });
  });

  test("a box copy beyond a pile of binder lines still counts", async () => {
    const w = await boxed();
    for (let i = 0; i < 12; i++) {
      await w.me.mutation(api.collection.addLineItem, {
        cardId: w.fx.gooden1,
        details: { quantity: 1, homeId: w.binder, notes: `binder line ${i}` },
      });
    }
    await w.me.mutation(api.collection.addLineItem, { cardId: w.fx.strawberry2, details: { quantity: 1, homeId: w.box } });
    await expect(w.clear()).rejects.toThrow(IN_USE);
  });

  test("a box that is not listed on marketplaces counts", async () => {
    const w = await boxed();
    await w.me.mutation(api.collectionContainers.setContainerListed, { containerId: w.box, listed: false });
    await w.me.mutation(api.collection.addLineItem, { cardId: w.fx.gooden1, details: { quantity: 1, homeId: w.box } });
    await expect(w.clear()).rejects.toThrow(IN_USE);
  });

  test("Unsorted counts", async () => {
    const w = await boxed();
    const unsorted = await w.t.run((ctx) => getOrCreateUnsorted(ctx as unknown as MutationCtx, ME.subject));
    await w.me.mutation(api.collection.addLineItem, { cardId: w.fx.gooden1, details: { quantity: 1, homeId: unsorted } });
    await expect(w.clear()).rejects.toThrow(IN_USE);
  });

  test("a box whose section rows are not built (mid-backfill) counts: the lines are read, not the sections", async () => {
    const w = await boxed();
    await w.me.mutation(api.collection.addLineItem, { cardId: w.fx.gooden1, details: { quantity: 1, homeId: w.box } });
    await w.t.run(async (ctx) => {
      for (const row of await ctx.db.query("collectionBoxSections").collect()) await ctx.db.delete(row._id);
      await ctx.db.patch(w.box, { sections: undefined, count: undefined });
    });
    await expect(w.clear()).rejects.toThrow(IN_USE);
  });

  test("it is per checklist: a box card of another variant does not hold this one, and its own price does not release it", async () => {
    const w = await boxed();
    await w.me.mutation(api.commonPrices.set, { variantId: w.fx.goldId, priceCents: 150 });
    await w.me.mutation(api.collection.addLineItem, { cardId: w.fx.gold1, details: { quantity: 1, homeId: w.box } });
    // Gold has a card in a box; Base has none.
    expect(await w.clear(w.fx.baseId)).toEqual({ previous: 25 });
    // A card with a price of its own still keeps its checklist's price.
    await expect(w.clear(w.fx.goldId)).rejects.toThrow(IN_USE);
    await w.me.mutation(api.commonPrices.set, { variantId: w.fx.baseId, priceCents: 25 });
    await w.me.mutation(api.collection.addLineItem, {
      cardId: w.fx.gooden1,
      details: { quantity: 1, homeId: w.box, minPriceCents: 40 },
    });
    await expect(w.clear(w.fx.baseId)).rejects.toThrow(IN_USE);
  });

  test("another owner's box copies do not count, and clearing one's own does not touch theirs", async () => {
    const w = await boxed();
    await w.them.mutation(api.commonPrices.set, { variantId: w.fx.baseId, priceCents: 30 });
    const theirBox = (await w.them.mutation(api.collectionContainers.create, { kind: "box", name: "Theirs" })).containerId;
    await w.them.mutation(api.collection.addLineItem, { cardId: w.fx.gooden1, details: { quantity: 1, homeId: theirBox } });
    // They hold cards; I hold none: mine clears, theirs stays.
    expect(await w.clear()).toEqual({ previous: 25 });
    expect(await w.priceOf(w.fx.baseId, w.them)).toBe(30);
    // And theirs is refused for their own card, not mine.
    await expect(w.clear(w.fx.baseId, w.them)).rejects.toThrow(IN_USE);
  });

  test("clearing a price that was never set stays a no-op, even with cards in a box", async () => {
    const w = await boxed();
    await w.me.mutation(api.collection.addLineItem, { cardId: w.fx.gooden1, details: { quantity: 1, homeId: w.box } });
    await w.t.run(async (ctx) => {
      for (const row of await ctx.db.query("variantCommonPrices").collect()) await ctx.db.delete(row._id);
    });
    expect(await w.clear()).toEqual({ previous: null });
  });

  test("the undo of a first-ever price is a clear: refused once cards were boxed in between, and the price stays", async () => {
    const w = await setup();
    const box = (await w.me.mutation(api.collectionContainers.create, { kind: "box", name: "Show box" })).containerId;
    const { previous } = await w.me.mutation(api.commonPrices.set, { variantId: w.fx.baseId, priceCents: 25 });
    expect(previous).toBeNull();
    await w.me.mutation(api.collection.addLineItem, { cardId: w.fx.gooden1, details: { quantity: 1, homeId: box } });
    await expect(
      w.me.mutation(api.commonPrices.set, { variantId: w.fx.baseId, priceCents: previous }),
    ).rejects.toThrow(IN_USE);
    expect(await w.me.query(api.commonPrices.forVariants, { variantIds: [w.fx.baseId] })).toEqual([
      { variantId: w.fx.baseId, priceCents: 25 },
    ]);
  });

  test("the read is bounded by the owner's boxes, never by their binder lines of the variant", async () => {
    // 300 binder lines of the variant and one box line. The check goes through
    // the box's own index prefix, so it never reads the binder's lines: it
    // passes under a per-transaction read cap far below 300 (a walk of the
    // variant's lines by `by_owner_set_variant` throws at the cap).
    const t = convexTest({ schema, modules, transactionLimits: { documentsRead: CAP } });
    const fx = await seedCollectionCatalog(t);
    const found = await t.run(async (ctx) => {
      const mk = (kind: "binder" | "box", name: string) =>
        ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind, name, lastUpdated: 0 });
      const binder = await mk("binder", "Keepers");
      const box = await mk("box", "Box");
      const line = (homeId: typeof box, n: number) =>
        ctx.db.insert("collectionCopies", {
          ownerId: ME.subject,
          cardId: fx.gooden1,
          variantId: fx.baseId,
          setId: fx.setId,
          homeId,
          quantity: 1,
          notes: `n${n}`,
          lastUpdated: 0,
        });
      for (let i = 0; i < 300; i++) await line(binder, i);
      await line(box, 0);
      return true;
    });
    expect(found).toBe(true);
    const me = t.withIdentity(ME);
    await me.mutation(api.commonPrices.set, { variantId: fx.baseId, priceCents: 25 });
    await expect(me.mutation(api.commonPrices.set, { variantId: fx.baseId, priceCents: null })).rejects.toThrow(
      /still in your boxes/,
    );
  });
});

describe("a copy's own minimum price", () => {
  test("is stored, read back, edited and cleared with the copy's other details", async () => {
    const { t, fx, me } = await setup();
    await priceEveryVariant(t, ME.subject); // NEO-844: a box takes a card only with its common price
    const { containerId: box } = await me.mutation(api.collectionContainers.create, { kind: "box", name: "Show box" });
    const { copyId } = await me.mutation(api.collection.addLineItem, {
      cardId: fx.gooden1,
      details: { quantity: 3, homeId: box, minPriceCents: 50 },
    });
    expect(await me.query(api.collection.copiesOf, { cardId: fx.gooden1 })).toEqual([
      expect.objectContaining({ _id: copyId, quantity: 3, minPriceCents: 50 }),
    ]);
    const { previous } = await me.mutation(api.collection.updateCopy, {
      copyId,
      details: { quantity: 3, minPriceCents: 75 },
    });
    expect(previous.minPriceCents).toBe(50);
    await me.mutation(api.collection.updateCopy, { copyId, details: { quantity: 3 } });
    const [copy] = await me.query(api.collection.copiesOf, { cardId: fx.gooden1 });
    expect(copy).not.toHaveProperty("minPriceCents");
  });

  test("is part of the line: a quick count never touches a line with its own floor", async () => {
    const { t, fx, me } = await setup();
    await priceEveryVariant(t, ME.subject); // NEO-844: a box takes a card only with its common price
    const { containerId: box } = await me.mutation(api.collectionContainers.create, { kind: "box", name: "Show box" });
    await me.mutation(api.collection.addLineItem, {
      cardId: fx.gooden1,
      details: { quantity: 2, homeId: box, minPriceCents: 50 },
    });
    await me.mutation(api.collectionInventory.setBoxQuantity, { cardId: fx.gooden1, boxId: box, quantity: 1 });
    const rows = await t.run(async (ctx) => ctx.db.query("collectionCopies").collect());
    expect(rows.map((r) => [r.quantity, r.minPriceCents]).sort()).toEqual([
      [1, undefined],
      [2, 50],
    ]);
  });
});

/**
 * NEO-415 — a change to the common price wakes the owner's listings of the
 * variant (`listingOutbox.wakeVariantEverywhere`): one outbox row, for the
 * variant's first card that carries the platform's id, on each platform the
 * owner pushes counts to.
 */
describe("a common price change wakes the owner's listings of the variant", () => {
  let held: Awaited<ReturnType<typeof setup>> | null = null;
  afterEach(async () => {
    if (!held) {
      vi.useRealTimers();
      return;
    }
    // Cancel first: a held drain never fires, so draining would wait on it.
    await cancelScheduled(held.t as never);
    vi.useRealTimers();
    await drainScheduled(held.t);
    held = null;
  });

  async function wakeSetup() {
    // Hold the scheduler's timer so a kicked drain stays pending and never runs.
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const s = await setup();
    held = s;
    const box = (await s.me.mutation(api.collectionContainers.create, { kind: "box", name: "Show box" })).containerId;
    return { ...s, box };
  }
  type W = Awaited<ReturnType<typeof wakeSetup>>;

  const listOnBsc = (w: W, owner = ME.subject) =>
    w.t.run((ctx) =>
      ctx.db.insert("marketplaceListingStates", {
        ownerId: owner,
        platform: "bsc",
        listingStartedAt: 1,
        lastUpdated: 0,
      }),
    );
  const outboxCards = async (w: W) =>
    (await w.t.run((ctx) => ctx.db.query("listingOutbox").collect())).map((r) => r.cardId).sort();
  const setPrice = (w: W, variantId: string, priceCents: number | null) =>
    w.me.mutation(api.commonPrices.set, { variantId, priceCents });
  const count = (w: W, cardId: W["fx"]["gooden1"], boxId: W["box"]) =>
    w.me.mutation(api.collectionInventory.setBoxQuantity, { cardId, boxId, quantity: 1 });

  test("an owner who lists nowhere: setting a price writes no outbox row", async () => {
    const w = await wakeSetup();
    await setPrice(w, w.fx.baseId, 25);
    expect(await outboxCards(w)).toEqual([]);
  });

  test("an owner listing on BSC: setting a price writes one row, for the variant's first card that carries a BSC ref", async () => {
    const w = await wakeSetup();
    // The variant's first-created card has no BSC id; the next one does.
    await w.t.run((ctx) => ctx.db.patch(w.fx.gooden1, { platformData: {} }));
    await listOnBsc(w);
    await setPrice(w, w.fx.baseId, 25);
    const rows = await w.t.run((ctx) => ctx.db.query("listingOutbox").collect());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      ownerId: ME.subject,
      platform: "bsc",
      cardId: w.fx.strawberry2,
      variantId: w.fx.baseId,
    });
  });

  test("a variant none of whose cards carries a BSC ref: setting a price writes no row", async () => {
    const w = await wakeSetup();
    await w.t.run(async (ctx) => {
      for (const id of [w.fx.gooden1, w.fx.strawberry2, w.fx.gooden1Sliding]) {
        await ctx.db.patch(id, { platformData: {} });
      }
    });
    await listOnBsc(w);
    await setPrice(w, w.fx.baseId, 25);
    expect(await outboxCards(w)).toEqual([]);
  });

  test("another owner's listing is not woken by my price", async () => {
    const w = await wakeSetup();
    await listOnBsc(w, THEM.subject);
    await setPrice(w, w.fx.baseId, 25);
    expect(await outboxCards(w)).toEqual([]);
  });

  test("listing on, then the price, then two copy writes to other cards: the wake and both writes are three rows", async () => {
    const w = await wakeSetup();
    await listOnBsc(w);
    await setPrice(w, w.fx.baseId, 25);
    expect(await outboxCards(w)).toEqual([w.fx.gooden1]);
    await count(w, w.fx.strawberry2, w.box);
    await count(w, w.fx.gooden1Sliding, w.box);
    expect(await outboxCards(w)).toEqual([w.fx.gooden1, w.fx.strawberry2, w.fx.gooden1Sliding].sort());
  });

  test("price first, then listing starts (box empty at the walk), then the same two writes: two rows, no wake row", async () => {
    const w = await wakeSetup();
    await setPrice(w, w.fx.baseId, 25);
    expect(await outboxCards(w)).toEqual([]);
    // Listing starts the way a saved sign-in starts it: the state row, then the walk.
    await listOnBsc(w);
    await w.t.mutation(internal.listingSync.startListingWalk, { ownerId: ME.subject, platform: "bsc", startedAt: 1 });
    expect(await outboxCards(w)).toEqual([]);
    await count(w, w.fx.strawberry2, w.box);
    await count(w, w.fx.gooden1Sliding, w.box);
    expect(await outboxCards(w)).toEqual([w.fx.strawberry2, w.fx.gooden1Sliding].sort());
  });

  test("changing the price wakes once more (the same row, bumped), and clearing it wakes too", async () => {
    const w = await wakeSetup();
    await listOnBsc(w);
    await setPrice(w, w.fx.baseId, 25);
    const seqOf = async () => (await w.t.run((ctx) => ctx.db.query("listingOutbox").collect())).map((r) => r.seq);
    const [first] = await seqOf();
    await setPrice(w, w.fx.baseId, 30);
    expect(await outboxCards(w)).toEqual([w.fx.gooden1]);
    const [second] = await seqOf();
    expect(second).toBeGreaterThan(first);
    await setPrice(w, w.fx.baseId, null);
    expect(await outboxCards(w)).toEqual([w.fx.gooden1]);
    const [third] = await seqOf();
    expect(third).toBeGreaterThan(second);
  });

  test("setting the same price again, and clearing a price that was never set, wake nothing", async () => {
    const w = await wakeSetup();
    await setPrice(w, w.fx.baseId, 25);
    await listOnBsc(w);
    await setPrice(w, w.fx.baseId, 25);
    await setPrice(w, w.fx.goldId, null);
    expect(await outboxCards(w)).toEqual([]);
  });
});
