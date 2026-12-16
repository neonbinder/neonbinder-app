/**
 * NEO-370 — give an owner a common price on every variant row in a test
 * deployment, so a collector set up for syncing can add to a listed box
 * (`convex/listingGate.ts` refuses an add with no price). For the tests
 * whose subject is something else (the outbox, the sales poll, the intake
 * settle); the gate itself is `convex/listingGate.test.ts`.
 *
 * Lives under lib/ rather than convex/ so it is never deployed as a module.
 */

import type { convexTest } from "convex-test";
import type { Id } from "../../convex/_generated/dataModel";

type T = ReturnType<typeof convexTest>;

const VARIANT_LEVELS = new Set(["variantType", "insert", "parallel"]);

/** One `variantCommonPrices` row per variant row that has none (at `priceCents`). Idempotent. Returns how many it wrote. */
export async function priceEveryVariant(t: T, ownerId: string, priceCents = 25): Promise<number> {
  return await t.run(async (ctx) => {
    const rows = await ctx.db.query("selectorOptions").collect();
    let n = 0;
    for (const row of rows) {
      if (!VARIANT_LEVELS.has(row.level)) continue;
      const held = await ctx.db
        .query("variantCommonPrices")
        .withIndex("by_owner_and_variant", (q) => q.eq("ownerId", ownerId).eq("variantId", row._id))
        .unique();
      if (held) continue;
      await ctx.db.insert("variantCommonPrices", { ownerId, variantId: row._id, priceCents, lastUpdated: 0 });
      n += 1;
    }
    return n;
  });
}

/**
 * NEO-844 — a card goes into ANY box only with the owner's common price for
 * its variant (`convex/listingGate.ts`), whether or not they sync. For the
 * tests whose subject is what happens to a copy AFTER it is in (the listing
 * drain, a sale), where the price must not be left in place: this puts the
 * price in for each card's variant while `write` runs, then takes back
 * exactly the rows it put in, so the world the test goes on to read is the
 * one it built (a copy with its own price, or none, and no common price).
 */
export async function addedWithPrice<R>(
  t: T,
  ownerId: string,
  cardIds: ReadonlyArray<string>,
  write: () => Promise<R>,
  priceCents = 25,
): Promise<R> {
  const put: Array<Id<"variantCommonPrices">> = await t.run(async (ctx) => {
    const wrote: Array<Id<"variantCommonPrices">> = [];
    for (const raw of cardIds) {
      const cardId = ctx.db.normalizeId("cardChecklist", raw);
      const card = cardId ? await ctx.db.get(cardId) : null;
      if (!card) continue;
      const held = await ctx.db
        .query("variantCommonPrices")
        .withIndex("by_owner_and_variant", (q) => q.eq("ownerId", ownerId).eq("variantId", card.selectorOptionId))
        .unique();
      if (held) continue;
      wrote.push(await ctx.db.insert("variantCommonPrices", { ownerId, variantId: card.selectorOptionId, priceCents, lastUpdated: 0 }));
    }
    return wrote;
  });
  try {
    return await write();
  } finally {
    await t.run(async (ctx) => {
      for (const id of put) {
        if (await ctx.db.get(id)) await ctx.db.delete(id);
      }
    });
  }
}
