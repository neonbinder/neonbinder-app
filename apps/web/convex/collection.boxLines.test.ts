/**
 * NEO-815 — `collection.boxLines`, the owner's whole-box desk read, and
 * `testing.seedMyTestBoxLines`, the spec seed that fills a box for it.
 *
 * boxLines: the caller's own lines only; a foreign, bad or non-box id reads as
 * an empty page; a page is capped at `MAX_CONTAINER_PAGE`; and it never reads
 * the container document, so a count patch (every copy write makes one) is not
 * in its read set. The seed: fail closed outside testing deployments, the
 * caller's own box only, at most 1,000 lines a call, and the box's stored
 * count moves by exactly what was written.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { MAX_CONTAINER_PAGE } from "./collection";
import { SEED_BOX_LINES_PER_CALL } from "./testing";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { priceEveryVariant } from "../lib/testing/common-prices";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "user_boxlinesmeaaaa" };
const THEM = { subject: "user_boxlinesthembbbb" };
const FIRST_PAGE = { numItems: 10_000, cursor: null };

beforeEach(() => {
  process.env.TESTING_RESET_SECRET = "test-enabled";
});
afterEach(() => {
  delete process.env.TESTING_RESET_SECRET;
});

async function setup() {
  const t = convexTest(schema, modules);
  const fx = await seedCollectionCatalog(t);
  await priceEveryVariant(t, ME.subject); // NEO-844: a box takes a card only with its common price
  await priceEveryVariant(t, THEM.subject);
  const me = t.withIdentity(ME);
  const them = t.withIdentity(THEM);
  const { containerId: myBox } = await me.mutation(api.collectionContainers.create, { kind: "box", name: "My box" });
  const { containerId: theirBox } = await them.mutation(api.collectionContainers.create, { kind: "box", name: "Their box" });
  return { t, fx, me, them, myBox, theirBox };
}

describe("boxLines", () => {
  test("refuses a signed-out caller", async () => {
    const { t, myBox } = await setup();
    await expect(
      t.query(api.collection.boxLines, { containerId: myBox, paginationOpts: FIRST_PAGE }),
    ).rejects.toThrow(/Not authenticated/);
  });

  test("returns the caller's own lines of the box, and a foreign box id reads empty", async () => {
    const { fx, me, them, myBox, theirBox } = await setup();
    await me.mutation(api.collection.addLineItem, { cardId: fx.gooden1, details: { quantity: 2, homeId: myBox } });
    await me.mutation(api.collection.addLineItem, { cardId: fx.strawberry2, details: { quantity: 1, homeId: myBox } });
    await them.mutation(api.collection.addLineItem, { cardId: fx.gooden1, details: { quantity: 1, homeId: theirBox } });

    const mine = await me.query(api.collection.boxLines, { containerId: myBox, paginationOpts: FIRST_PAGE });
    expect(mine.page.map((l) => l.cardId).sort()).toEqual([fx.gooden1, fx.strawberry2].sort());
    expect(mine.page.map((l) => l.quantity).sort()).toEqual([1, 2]);
    expect(mine.isDone).toBe(true);
    // The same lines, in the same order, as the container read.
    const viaContainer = await me.query(api.collection.copiesInContainer, { containerId: myBox, paginationOpts: FIRST_PAGE });
    expect(mine.page).toEqual(viaContainer.page);

    // Someone else's box id: nothing, whoever asks.
    const foreign = await me.query(api.collection.boxLines, { containerId: theirBox, paginationOpts: FIRST_PAGE });
    expect(foreign.page).toEqual([]);
    expect(foreign.isDone).toBe(true);
    const theirs = await them.query(api.collection.boxLines, { containerId: theirBox, paginationOpts: FIRST_PAGE });
    expect(theirs.page).toHaveLength(1);
  });

  test("a bad id, the Want List and Up for Trade (nothing is homed there) read as empty pages", async () => {
    const { fx, me } = await setup();
    const system = await me.mutation(api.collectionContainers.ensureSystem, {});
    await me.mutation(api.collection.addLineItem, { cardId: fx.gooden1, details: { quantity: 1, upForTrade: true } });
    const ids: string[] = ["nope", "", system.wantId, system.tradeId];
    for (const containerId of ids) {
      const page = await me.query(api.collection.boxLines, { containerId, paginationOpts: FIRST_PAGE });
      expect(page.page).toEqual([]);
    }
  });

  test("a page holds at most MAX_CONTAINER_PAGE lines whatever the client asks, and pages to the end", async () => {
    const { fx, me, myBox } = await setup();
    await me.mutation(api.testing.seedMyTestBoxLines, {
      containerId: myBox,
      cardIds: Array.from({ length: MAX_CONTAINER_PAGE + 7 }, () => fx.gooden1),
    });
    const first = await me.query(api.collection.boxLines, { containerId: myBox, paginationOpts: FIRST_PAGE });
    expect(first.page).toHaveLength(MAX_CONTAINER_PAGE);
    expect(first.isDone).toBe(false);
    const rest = await me.query(api.collection.boxLines, {
      containerId: myBox,
      paginationOpts: { numItems: 10_000, cursor: first.continueCursor },
    });
    expect(rest.page).toHaveLength(7);
    expect(rest.isDone).toBe(true);
    const ids = new Set([...first.page, ...rest.page].map((l) => l._id));
    expect(ids.size).toBe(MAX_CONTAINER_PAGE + 7);
  });

  test("a box of exactly MAX_CONTAINER_PAGE lines reads whole, and the next page is empty and done", async () => {
    const { fx, me, myBox } = await setup();
    await me.mutation(api.testing.seedMyTestBoxLines, {
      containerId: myBox,
      cardIds: Array.from({ length: MAX_CONTAINER_PAGE }, () => fx.gooden1),
    });
    const first = await me.query(api.collection.boxLines, { containerId: myBox, paginationOpts: FIRST_PAGE });
    expect(first.page).toHaveLength(MAX_CONTAINER_PAGE);
    const next = first.isDone
      ? { page: [] }
      : await me.query(api.collection.boxLines, {
          containerId: myBox,
          paginationOpts: { numItems: 10_000, cursor: first.continueCursor },
        });
    expect(next.page).toHaveLength(0);
  });

  test("never reads the container document: a count patch is not in its read set", async () => {
    const { t, fx, me, myBox } = await setup();
    await me.mutation(api.collection.addLineItem, { cardId: fx.gooden1, details: { quantity: 1, homeId: myBox } });
    // The container read (copiesInContainer) goes empty without its document ...
    const saved = await t.run(async (ctx) => ctx.db.get(myBox));
    await t.run(async (ctx) => ctx.db.delete(myBox));
    const viaContainer = await me.query(api.collection.copiesInContainer, { containerId: myBox, paginationOpts: FIRST_PAGE });
    expect(viaContainer.page).toEqual([]);
    // ... so boxLines still answering proves it never looked at the document,
    // and a patch to that document (the count moving) cannot re-run it.
    const lines = await me.query(api.collection.boxLines, { containerId: myBox, paginationOpts: FIRST_PAGE });
    expect(lines.page).toHaveLength(1);
    expect(saved).not.toBeNull();
  });
});

describe("seedMyTestBoxLines", () => {
  test("fails closed without TESTING_RESET_SECRET and refuses an anonymous caller", async () => {
    const { t, fx, me, myBox } = await setup();
    const args = { containerId: myBox, cardIds: [fx.gooden1] };
    await expect(t.mutation(api.testing.seedMyTestBoxLines, args)).rejects.toThrow(/Not authenticated/);
    delete process.env.TESTING_RESET_SECRET;
    await expect(me.mutation(api.testing.seedMyTestBoxLines, args)).rejects.toThrow(/not enabled/i);
    expect(await t.run(async (ctx) => ctx.db.query("collectionCopies").collect())).toEqual([]);
  });

  test("writes the caller's lines into the caller's box and moves the stored count by exactly that", async () => {
    const { t, fx, me, myBox } = await setup();
    const before = await t.run(async (ctx) => (await ctx.db.get(myBox))?.count);
    expect(before).toEqual({ copies: 0, lines: 0 });
    const cardIds = [fx.gooden1, fx.gooden1, fx.strawberry2, fx.gold1, fx.gooden1, fx.gooden1, fx.gooden1];
    expect(await me.mutation(api.testing.seedMyTestBoxLines, { containerId: myBox, cardIds })).toEqual({ written: 7 });
    expect(await me.mutation(api.testing.seedMyTestBoxLines, { containerId: myBox, cardIds: [fx.gold1] })).toEqual({ written: 1 });

    const rows = await t.run(async (ctx) => ctx.db.query("collectionCopies").collect());
    expect(rows).toHaveLength(8);
    for (const row of rows) {
      expect(row.ownerId).toBe(ME.subject);
      expect(row.homeId).toBe(myBox);
      expect(row.quantity).toBe(1);
      expect(row.variantId).toBeDefined();
      expect(row.setId).toBeDefined();
    }
    expect(await t.run(async (ctx) => (await ctx.db.get(myBox))?.count)).toEqual({ copies: 8, lines: 8 });
    // What the desk reads agrees with the count.
    const page = await me.query(api.collection.boxLines, { containerId: myBox, paginationOpts: FIRST_PAGE });
    expect(page.page).toHaveLength(8);
  });

  test("refuses another collector's box, a binder, a bad id and a card that is not in the catalog, writing nothing", async () => {
    const { t, fx, me, theirBox } = await setup();
    const { containerId: binder } = await me.mutation(api.collectionContainers.create, { kind: "binder", name: "Binder" });
    await expect(
      me.mutation(api.testing.seedMyTestBoxLines, { containerId: theirBox, cardIds: [fx.gooden1] }),
    ).rejects.toThrow(/isn't in your collection/);
    await expect(
      me.mutation(api.testing.seedMyTestBoxLines, { containerId: binder, cardIds: [fx.gooden1] }),
    ).rejects.toThrow(/not a box/);
    await expect(
      me.mutation(api.testing.seedMyTestBoxLines, { containerId: "nope", cardIds: [fx.gooden1] }),
    ).rejects.toThrow(/isn't in your collection/);
    await expect(
      me.mutation(api.testing.seedMyTestBoxLines, { containerId: binder, cardIds: ["nope"] }),
    ).rejects.toThrow();
    expect(await t.run(async (ctx) => ctx.db.query("collectionCopies").collect())).toEqual([]);
    expect(await t.run(async (ctx) => (await ctx.db.get(theirBox))?.count)).toEqual({ copies: 0, lines: 0 });
  });

  test(`takes at most ${SEED_BOX_LINES_PER_CALL} lines a call`, async () => {
    const { t, fx, me, myBox } = await setup();
    await expect(
      me.mutation(api.testing.seedMyTestBoxLines, {
        containerId: myBox,
        cardIds: Array.from({ length: SEED_BOX_LINES_PER_CALL + 1 }, () => fx.gooden1),
      }),
    ).rejects.toThrow(/At most/);
    expect(await t.run(async (ctx) => ctx.db.query("collectionCopies").collect())).toEqual([]);
    expect(
      await me.mutation(api.testing.seedMyTestBoxLines, {
        containerId: myBox,
        cardIds: Array.from({ length: SEED_BOX_LINES_PER_CALL }, () => fx.gooden1),
      }),
    ).toEqual({ written: SEED_BOX_LINES_PER_CALL });
    expect(await t.run(async (ctx) => (await ctx.db.get(myBox))?.count)).toEqual({
      copies: SEED_BOX_LINES_PER_CALL,
      lines: SEED_BOX_LINES_PER_CALL,
    });
  });
});

describe("clearMyTestBoxLines", () => {
  test("fails closed without TESTING_RESET_SECRET and refuses an anonymous caller", async () => {
    const { t, fx, me, myBox } = await setup();
    await me.mutation(api.testing.seedMyTestBoxLines, { containerId: myBox, cardIds: [fx.gooden1] });
    await expect(t.mutation(api.testing.clearMyTestBoxLines, { containerId: myBox })).rejects.toThrow(/Not authenticated/);
    delete process.env.TESTING_RESET_SECRET;
    await expect(me.mutation(api.testing.clearMyTestBoxLines, { containerId: myBox })).rejects.toThrow(/not enabled/i);
    expect(await t.run(async (ctx) => ctx.db.query("collectionCopies").collect())).toHaveLength(1);
  });

  test(`takes at most ${SEED_BOX_LINES_PER_CALL} of the caller's lines a call, and the count moves down by exactly that`, async () => {
    const { t, fx, me, them, myBox, theirBox } = await setup();
    await them.mutation(api.collection.addLineItem, { cardId: fx.gooden1, details: { quantity: 1, homeId: theirBox } });
    await me.mutation(api.testing.seedMyTestBoxLines, {
      containerId: myBox,
      cardIds: Array.from({ length: SEED_BOX_LINES_PER_CALL }, () => fx.gooden1),
    });
    await me.mutation(api.testing.seedMyTestBoxLines, { containerId: myBox, cardIds: [fx.gold1, fx.strawberry2] });
    expect(await me.mutation(api.testing.clearMyTestBoxLines, { containerId: myBox })).toEqual({ cleared: SEED_BOX_LINES_PER_CALL });
    expect(await t.run(async (ctx) => (await ctx.db.get(myBox))?.count)).toEqual({ copies: 2, lines: 2 });
    expect(await me.mutation(api.testing.clearMyTestBoxLines, { containerId: myBox })).toEqual({ cleared: 2 });
    expect(await me.mutation(api.testing.clearMyTestBoxLines, { containerId: myBox })).toEqual({ cleared: 0 });
    expect(await t.run(async (ctx) => (await ctx.db.get(myBox))?.count)).toEqual({ copies: 0, lines: 0 });
    // Another collector's box: refused, and their line stays.
    await expect(me.mutation(api.testing.clearMyTestBoxLines, { containerId: theirBox })).rejects.toThrow(/isn't in your collection/);
    const left = await t.run(async (ctx) => ctx.db.query("collectionCopies").collect());
    expect(left.map((r) => r.ownerId)).toEqual([THEM.subject]);
  });

  test("refuses another collector's box, a binder and a bad id, leaving the owner's lines and stored count as they were", async () => {
    const { t, fx, me, them, myBox, theirBox } = await setup();
    // `me` owns a binder with a line in it (a binder is not a box).
    const { containerId: binder } = await me.mutation(api.collectionContainers.create, { kind: "binder", name: "Binder" });
    await me.mutation(api.collection.addLineItem, { cardId: fx.gooden1, details: { quantity: 1, homeId: binder } });
    // `them` owns a box with seeded lines and a stored count.
    await them.mutation(api.testing.seedMyTestBoxLines, { containerId: theirBox, cardIds: [fx.gooden1, fx.gold1, fx.strawberry2] });
    await me.mutation(api.testing.seedMyTestBoxLines, { containerId: myBox, cardIds: [fx.gooden1] });
    const snapshot = async () => ({
      lines: (await t.run(async (ctx) => ctx.db.query("collectionCopies").collect()))
        .map((r) => `${r.ownerId}:${r._id}`)
        .sort(),
      counts: await t.run(async (ctx) => [(await ctx.db.get(myBox))?.count, (await ctx.db.get(theirBox))?.count]),
    });
    const before = await snapshot();
    expect(before.lines).toHaveLength(5);
    expect(before.counts).toEqual([{ copies: 1, lines: 1 }, { copies: 3, lines: 3 }]);

    // A foreign box: user B clears user A's box id.
    await expect(me.mutation(api.testing.clearMyTestBoxLines, { containerId: theirBox })).rejects.toThrow(/isn't in your collection/);
    await expect(
      them.mutation(api.testing.clearMyTestBoxLines, { containerId: myBox }),
    ).rejects.toThrow(/isn't in your collection/);
    // A binder (even the caller's own) and a bad id.
    await expect(me.mutation(api.testing.clearMyTestBoxLines, { containerId: binder })).rejects.toThrow(/not a box/);
    await expect(them.mutation(api.testing.clearMyTestBoxLines, { containerId: binder })).rejects.toThrow(/isn't in your collection/);
    await expect(me.mutation(api.testing.clearMyTestBoxLines, { containerId: "nope" })).rejects.toThrow(/isn't in your collection/);

    expect(await snapshot()).toEqual(before);
  });
});
