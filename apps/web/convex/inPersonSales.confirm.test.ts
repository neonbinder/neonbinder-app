/**
 * NEO-831 — the seller's confirm of an in-person sale: it lowers the copies
 * through the same apply the marketplace sales use (`applySaleLinesCore`),
 * in-person boxes first and then oldest first, exactly once, with the takedowns
 * queued on every listing platform. No marketplace poll is involved.
 */
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import {
  addCopy,
  cartId,
  confirmSale,
  NOW,
  SELLER,
  SELLER_USERNAME,
  seedInPersonWorld,
  stickerFor,
  type InPersonWorld,
} from "../lib/testing/in-person-world";

const modules = (
  import.meta as unknown as { glob: (pattern: string) => Record<string, () => Promise<unknown>> }
).glob("./**/*.*s");

const world = async () => await seedInPersonWorld(convexTest(schema, modules));

const sales = (w: InPersonWorld) => w.t.run((ctx) => ctx.db.query("marketplaceSales").collect());
const copiesOf = (w: InPersonWorld, cardId: Id<"cardChecklist">) =>
  w.t.run(async (ctx) =>
    (await ctx.db.query("collectionCopies").collect())
      .filter((c) => c.cardId === cardId)
      .map((c) => ({ id: c._id, homeId: c.homeId, quantity: c.quantity, condition: c.condition })),
  );

async function tap(w: InPersonWorld, token: string, quantity: number, priceCents: number, cart = 1) {
  const out = await w.t.mutation(api.inPersonSales.record, {
    username: SELLER_USERNAME,
    cartId: cartId(cart),
    lines: [{ token, quantity }],
    method: "cash",
    expectedListCents: priceCents * quantity,
  });
  expect(out).toMatchObject({ state: "pending" });
  return (await sales(w)).find((r) => r.orderId === cartId(cart))!._id;
}

describe("confirm", () => {
  test("lowers an in-person box before an older listed box, then oldest first; never a binder copy", async () => {
    const w = await world();
    const older = await addCopy(w, w.cardA, { homeId: w.box, quantity: 2, acquiredOn: "2025-01-01", minPriceCents: 500 });
    const newer = await addCopy(w, w.cardA, { homeId: w.box2, quantity: 2, acquiredOn: "2026-06-01", minPriceCents: 500 });
    const table = await addCopy(w, w.cardA, { homeId: w.table, quantity: 1, acquiredOn: "2026-12-01", minPriceCents: 500 });
    const binder = await addCopy(w, w.cardA, { homeId: w.binder, quantity: 5, acquiredOn: "2020-01-01" });
    const token = await stickerFor(w, older);

    const saleId = await tap(w, token, 3, 500);
    const out = await confirmSale(w, saleId);
    expect(out).toEqual({ result: "confirmed", lowered: 3, shortBy: 0, unmatched: 0 });

    const left = Object.fromEntries((await copiesOf(w, w.cardA)).map((c) => [c.id, c.quantity]));
    // The table copy (in person) went first, then the oldest listed box; the newer box and the binder are whole.
    expect(left[table]).toBeUndefined();
    expect(left[older]).toBeUndefined();
    expect(left[newer]).toBe(2);
    expect(left[binder]).toBe(5);
    const [row] = await sales(w);
    expect(row.status).toBe("PAID");
    expect(row.inPerson?.expiresAt).toBeUndefined();
    expect(row.items[0]).toMatchObject({ applied: true, cardId: w.cardA, condition: "Near Mint" });
    expect(row.items[0].from?.map((f) => f.quantity)).toEqual([1, 2]);
    expect(row.pullOpen).toBeUndefined();
  });

  test("is exactly-once: a double confirm lowers once and reports the same counts", async () => {
    const w = await world();
    const copy = await addCopy(w, w.cardA, { homeId: w.box, quantity: 3, minPriceCents: 500 });
    const token = await stickerFor(w, copy);
    const saleId = await tap(w, token, 1, 500);
    const first = await confirmSale(w, saleId);
    const second = await confirmSale(w, saleId);
    expect(first).toEqual({ result: "confirmed", lowered: 1, shortBy: 0, unmatched: 0 });
    expect(second).toEqual({ result: "already_paid", lowered: 1, shortBy: 0, unmatched: 0 });
    expect((await copiesOf(w, w.cardA))[0].quantity).toBe(2);
    // A stray apply for the same line is a no-op too.
    await w.t.mutation(internal.listingSales.applySaleItems, { ownerId: SELLER, saleId, indexes: [0] });
    expect((await copiesOf(w, w.cardA))[0].quantity).toBe(2);
  });

  test("reports oversold when the last copy went between the tap and the confirm (no hold, D6)", async () => {
    const w = await world();
    const copy = await addCopy(w, w.cardA, { homeId: w.box, quantity: 1, minPriceCents: 500 });
    const token = await stickerFor(w, copy);
    // Two buyers pay for the last copy.
    const first = await tap(w, token, 1, 500, 1);
    const second = await tap(w, token, 1, 500, 2);
    expect(await confirmSale(w, first)).toMatchObject({ result: "confirmed", lowered: 1, shortBy: 0 });
    expect(await confirmSale(w, second)).toEqual({
      result: "confirmed",
      lowered: 0,
      shortBy: 1,
      unmatched: 0,
    });
    const row = (await sales(w)).find((r) => r._id === second)!;
    expect(row.status).toBe("PAID");
    expect(row.items[0]).toMatchObject({ applied: true, problem: "oversold", shortBy: 1, cardId: w.cardA });
    expect(await copiesOf(w, w.cardA)).toEqual([]);
  });

  test("partly oversold: takes what is held and reports the rest", async () => {
    const w = await world();
    const copy = await addCopy(w, w.cardA, { homeId: w.box, quantity: 3, minPriceCents: 500 });
    const token = await stickerFor(w, copy);
    const saleId = await tap(w, token, 3, 500);
    await w.t.run((ctx) => ctx.db.patch(copy, { quantity: 1 }));
    expect(await confirmSale(w, saleId)).toMatchObject({ lowered: 1, shortBy: 2 });
  });

  test("queues the card for a takedown on every listing platform and kicks the drains", async () => {
    const w = await world();
    const copy = await addCopy(w, w.cardA, { homeId: w.box, quantity: 2, minPriceCents: 500 });
    const token = await stickerFor(w, copy);
    await w.t.run(async (ctx) => {
      for (const row of await ctx.db.query("listingOutbox").collect()) await ctx.db.delete(row._id);
      // The adds above already kicked a drain: clear it so the confirm's own kick shows.
      for (const row of await ctx.db.query("marketplaceListingStates").collect()) {
        await ctx.db.patch(row._id, { drainScheduledAt: undefined, drainKickToken: undefined, drainKickFnId: undefined });
      }
    });
    const saleId = await tap(w, token, 1, 500);
    // The tap lowers nothing and queues nothing.
    expect(await w.t.run((ctx) => ctx.db.query("listingOutbox").collect())).toEqual([]);
    await confirmSale(w, saleId);
    const queued = await w.t.run((ctx) => ctx.db.query("listingOutbox").collect());
    expect(queued.map((r) => `${r.platform}:${r.cardId}`).sort()).toEqual([`bsc:${w.cardA}`, `ebay:${w.cardA}`]);
    // The drain of each platform was kicked now, not left to the cron.
    const bsc = await w.t.run((ctx) =>
      ctx.db
        .query("marketplaceListingStates")
        .withIndex("by_owner_platform", (q) => q.eq("ownerId", SELLER).eq("platform", "bsc"))
        .unique(),
    );
    expect(bsc?.drainKickToken).toBeDefined();
    const jobs = await w.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(jobs.some((j) => j.name.includes("listingDrain:drainOwner"))).toBe(true);
  });

  test("refuses 'unmatched' for a deleted sticker or a deleted card: nothing is lowered", async () => {
    const w = await world();
    const a = await addCopy(w, w.cardA, { homeId: w.box, quantity: 2, minPriceCents: 500 });
    const b = await addCopy(w, w.cardB, { homeId: w.box, quantity: 2, minPriceCents: 500 });
    const ta = await stickerFor(w, a);
    const tb = await stickerFor(w, b);
    const sa = await tap(w, ta, 1, 500, 1);
    const sb = await tap(w, tb, 1, 500, 2);
    await w.t.run(async (ctx) => {
      const sticker = await ctx.db
        .query("saleStickers")
        .withIndex("by_token", (q) => q.eq("token", ta))
        .first();
      await ctx.db.delete(sticker!._id);
      await ctx.db.delete(w.cardB);
    });
    expect(await confirmSale(w, sa)).toEqual({ result: "confirmed", lowered: 0, shortBy: 0, unmatched: 1 });
    expect(await confirmSale(w, sb)).toEqual({ result: "confirmed", lowered: 0, shortBy: 0, unmatched: 1 });
    const rows = await sales(w);
    for (const row of rows) expect(row.items[0]).toMatchObject({ applied: false, problem: "unmatched" });
    expect((await copiesOf(w, w.cardA))[0].quantity).toBe(2);
  });

  test("a slab sticker lowers only its own cert and keeps its 'PSA 10' words", async () => {
    const w = await world();
    const slab = await addCopy(w, w.cardA, {
      homeId: w.box,
      condition: undefined,
      grading: { grader: "PSA", grade: "10", cert: "11112222" },
      minPriceCents: 4000,
    });
    const other = await addCopy(w, w.cardA, {
      homeId: w.box,
      condition: undefined,
      grading: { grader: "PSA", grade: "10", cert: "33334444" },
      minPriceCents: 4000,
    });
    const token = await stickerFor(w, slab);
    const saleId = await tap(w, token, 1, 4000);
    expect((await sales(w))[0].items[0].condition).toBe("PSA 10");
    await confirmSale(w, saleId);
    const left = await copiesOf(w, w.cardA);
    expect(left.map((c) => c.id)).toEqual([other]);
    expect((await sales(w))[0].items[0]).toMatchObject({ applied: true, condition: "PSA 10" });
  });

  test("a 40-line sale is applied in chunks of 25 inside one confirm", async () => {
    const w = await world();
    const tokens: string[] = [];
    for (let i = 0; i < 25; i++) {
      const card = await w.t.run((ctx) =>
        ctx.db.insert("cardChecklist", {
          selectorOptionId: w.variant,
          cardNumber: `C${i}`,
          cardName: `Player C${i}`,
          listingTitle: `Card C${i}`,
          sportId: w.sport,
          platformData: {},
          sortOrder: 0,
          lastUpdated: NOW,
        } as never),
      );
      const copy = await addCopy(w, card, { homeId: w.box, quantity: 4, minPriceCents: 300 });
      tokens.push(await stickerFor(w, copy));
    }
    // 25 stickers x 4 copies, an offer so every sticker folds into two lines: up to 50 lines.
    const lines = tokens.map((token) => ({ token, quantity: 4 }));
    await w.t.mutation(api.inPersonSales.record, {
      username: SELLER_USERNAME,
      cartId: cartId(1),
      lines,
      method: "cash",
      expectedListCents: 25 * 4 * 300,
      agreedCents: 25 * 4 * 300 - 7,
    });
    const [row] = await sales(w);
    expect(row.items.length).toBeGreaterThan(25);
    const out = await confirmSale(w, row._id);
    expect(out).toEqual({ result: "confirmed", lowered: 100, shortBy: 0, unmatched: 0 });
    const after = (await sales(w))[0];
    expect(after.items.every((i) => i.applied && i.problem === undefined)).toBe(true);
    expect(await w.t.run((ctx) => ctx.db.query("collectionCopies").collect())).toEqual([]);
  });

  test("applies with no listing state at all: an in-person sale has no marketplace poll to gate on", async () => {
    const w = await world();
    const copy = await addCopy(w, w.cardA, { homeId: w.box, quantity: 2, minPriceCents: 500 });
    const token = await stickerFor(w, copy);
    const saleId = await tap(w, token, 1, 500);
    await w.t.run(async (ctx) => {
      for (const row of await ctx.db.query("marketplaceListingStates").collect()) await ctx.db.delete(row._id);
    });
    expect(await confirmSale(w, saleId)).toMatchObject({ lowered: 1 });
  });

  test("a waiting sale lowers nothing, even through the apply entry the poll uses", async () => {
    const w = await world();
    const copy = await addCopy(w, w.cardA, { homeId: w.box, quantity: 2, minPriceCents: 500 });
    const token = await stickerFor(w, copy);
    const saleId = await tap(w, token, 1, 500);
    await w.t.mutation(internal.listingSales.applySaleItems, { ownerId: SELLER, saleId, indexes: [0] });
    expect((await copiesOf(w, w.cardA))[0].quantity).toBe(2);
    expect((await sales(w))[0].items[0].applied).toBe(false);
  });

  test("binds to what the seller saw: a stack re-sent since is 'changed' and nothing is lowered or changed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const w = await world();
    const copy = await addCopy(w, w.cardA, { homeId: w.box, quantity: 3, minPriceCents: 500 });
    const token = await stickerFor(w, copy);
    const saleId = await tap(w, token, 1, 500);
    const seen = (await sales(w))[0].lastUpdated;

    // The buyer re-sends the stack with more copies, a moment later.
    vi.setSystemTime(NOW + 5_000);
    const again = await w.t.mutation(api.inPersonSales.record, {
      username: SELLER_USERNAME,
      cartId: cartId(1),
      lines: [{ token, quantity: 3 }],
      method: "cash",
      expectedListCents: 1500,
    });
    expect(again).toMatchObject({ state: "pending" });
    const before = (await sales(w))[0];
    expect(before.lastUpdated).not.toBe(seen);

    const out = await w.me.mutation(api.inPersonSales.confirm, { saleId, expectedLastUpdated: seen });
    expect(out).toEqual({ result: "changed", lowered: 0, shortBy: 0, unmatched: 0 });
    expect((await sales(w))[0]).toEqual(before);
    expect((await copiesOf(w, w.cardA))[0].quantity).toBe(3);

    // With the value the seller now sees, it confirms.
    expect(await confirmSale(w, saleId)).toMatchObject({ result: "confirmed", lowered: 3 });
  });
});

afterEach(() => {
  vi.useRealTimers();
});
