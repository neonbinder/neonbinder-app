/**
 * NEO-831 (collector C2) — `pending` with `withGone`: each waiting sale's
 * copies the boxes no longer hold, read live, so the seller sees "5 of 6
 * already sold" before they confirm. The answer is the same count `confirm`
 * reports (`shortBy`), and the read stays small: a sticker is read once however
 * many waiting sales name it, and a card once across its stickers.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { MAX_OPEN_PENDING } from "./lib/inPersonSales";
import {
  addCopy,
  cartId,
  confirmSale,
  SELLER_USERNAME,
  seedInPersonWorld,
  stickerFor,
} from "../lib/testing/in-person-world";

const modules = (
  import.meta as unknown as { glob: (pattern: string) => Record<string, () => Promise<unknown>> }
).glob("./**/*.*s");

const SLABS = 25;

async function wait(
  w: Awaited<ReturnType<typeof seedInPersonWorld>>,
  cart: number,
  lines: { token: string; quantity: number }[],
  expected: number,
) {
  const out = await w.t.mutation(api.inPersonSales.record, {
    username: SELLER_USERNAME,
    cartId: cartId(cart),
    lines,
    method: "cash",
    expectedListCents: expected,
  });
  expect(out).toMatchObject({ state: "pending" });
}

describe("pending withGone", () => {
  test("counts the copies a waiting sale asks for that the boxes no longer hold, and matches what confirm reports", async () => {
    const t = convexTest(schema, modules);
    const w = await seedInPersonWorld(t);
    const a = await stickerFor(w, await addCopy(w, w.cardA, { homeId: w.box, quantity: 4, minPriceCents: 500 }));
    const b = await stickerFor(w, await addCopy(w, w.cardB, { homeId: w.box, quantity: 2, minPriceCents: 300 }));
    // Two waiting sales both ask for the cards: 4 of A and 2 of B, then 3 of A.
    await wait(w, 1, [{ token: a, quantity: 4 }, { token: b, quantity: 2 }], 4 * 500 + 2 * 300);
    await wait(w, 2, [{ token: a, quantity: 3 }], 1500);
    const sales = await t.run((ctx) => ctx.db.query("marketplaceSales").collect());
    const id = (n: number) => sales.find((s) => s.orderId === cartId(n))!._id;

    const before = await w.me.query(api.inPersonSales.pending, { withGone: true });
    expect(before.count).toBe(2);
    expect(before.sales).toEqual(
      expect.arrayContaining([
        { saleId: id(1), gone: 0, copies: 6 },
        { saleId: id(2), gone: 0, copies: 3 },
      ]),
    );

    // The boxes lose copies since: 3 of A (one left) and B altogether.
    const lines = await t.run((ctx) => ctx.db.query("collectionCopies").collect());
    const ofCard = (cardId: string) => lines.filter((l) => l.cardId === cardId);
    await t.run(async (ctx) => {
      const [aLine] = ofCard(w.cardA);
      await ctx.db.patch(aLine._id, { quantity: 1 });
      await ctx.db.delete(ofCard(w.cardB)[0]._id);
    });
    const after = await w.me.query(api.inPersonSales.pending, { withGone: true });
    expect(after.sales).toEqual(
      expect.arrayContaining([
        { saleId: id(1), gone: 3 + 2, copies: 6 },
        { saleId: id(2), gone: 2, copies: 3 },
      ]),
    );

    // The same numbers the confirm reports.
    expect(await confirmSale(w, id(1))).toMatchObject({ result: "confirmed", shortBy: 5, lowered: 1 });
  });

  test("without withGone the answer is the count alone; another seller sees nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedInPersonWorld(t);
    const a = await stickerFor(w, await addCopy(w, w.cardA, { homeId: w.box, quantity: 1, minPriceCents: 500 }));
    await wait(w, 1, [{ token: a, quantity: 1 }], 500);
    expect(await w.me.query(api.inPersonSales.pending, {})).toEqual({ count: 1, sales: [] });
    expect(await w.them.query(api.inPersonSales.pending, { withGone: true })).toEqual({ count: 0, sales: [] });
  });

  // Measured by bisecting the cap on this world: 20 waiting sales (the cap) of the same 25 slab
  // stickers of one card read 75 documents with `withGone` (passes at 75, fails at 74), against
  // 20 for the count alone. A sticker row is read once however many sales name it, the card's
  // lines once. Stickers of distinct cards cost about five reads each (sticker, card, lines, a
  // box, a variant price), so even 20 sales of 25 distinct stickers each stay a few thousand.
  describe("reads", () => {
    async function crowded() {
      const limits = { documentsRead: 1_000_000 };
      const t = convexTest({ schema, modules, transactionLimits: limits });
      const w = await seedInPersonWorld(t);
      const homes = [w.box, w.box2, w.table];
      const tokens: string[] = [];
      for (let i = 0; i < SLABS; i++) {
        const copyId = await addCopy(w, w.cardA, {
          homeId: homes[i % homes.length],
          grading: { grader: "PSA", grade: "10", cert: `cert${i}` },
          minPriceCents: 1000,
        });
        tokens.push(await stickerFor(w, copyId));
      }
      for (let n = 1; n <= MAX_OPEN_PENDING; n++) {
        await wait(w, n, tokens.map((token) => ({ token, quantity: 1 })), SLABS * 1000);
      }
      return { w, limits };
    }

    test("20 waiting sales of 25 shared stickers read 75 documents, not 500 sticker reads", async () => {
      const { w, limits } = await crowded();
      limits.documentsRead = 80;
      const out = await w.me.query(api.inPersonSales.pending, { withGone: true });
      expect(out.sales).toHaveLength(MAX_OPEN_PENDING);
      expect(out.sales.every((s) => s.gone === 0 && s.copies === SLABS)).toBe(true);
    });

    test("the cap is not slack: the same read fails at a lower cap", async () => {
      const { w, limits } = await crowded();
      limits.documentsRead = 70;
      await expect(w.me.query(api.inPersonSales.pending, { withGone: true })).rejects.toThrow();
    });

    test("the count alone reads only the waiting rows", async () => {
      const { w, limits } = await crowded();
      limits.documentsRead = MAX_OPEN_PENDING + 2;
      expect((await w.me.query(api.inPersonSales.pending, {})).count).toBe(MAX_OPEN_PENDING);
    });
  });
});
