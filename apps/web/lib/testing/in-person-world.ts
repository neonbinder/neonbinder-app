/**
 * NEO-831 — a seeded world for the in-person sale tests: one catalog set with
 * three cards, a seller with a listed box, a second listed box, an in-person
 * box and a binder, a public profile with a few payment handles, a second
 * seller, and BSC + eBay listing on (so a sale's takedown has somewhere to
 * queue). Copies go in through the app's own `addLineItem`.
 *
 * Lives under lib/ rather than convex/ so it is never deployed as a module.
 */

import type { convexTest } from "convex-test";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";

type T = ReturnType<typeof convexTest>;

export const SELLER = "seller_inperson_001";
export const OTHER_SELLER = "seller_inperson_002";
export const SELLER_USERNAME = "slugger";
export const OTHER_USERNAME = "otherseller";
export const NOW = 1_700_000_000_000;

/** A buyer's cart id: 22 base64url characters. */
export const cartId = (n: number): string => `cart${String(n).padStart(18, "0")}`;

export async function seedInPersonWorld(t: T) {
  const me = t.withIdentity({ subject: SELLER });
  const them = t.withIdentity({ subject: OTHER_SELLER });
  await me.mutation(api.collectionContainers.ensureSystem, {});
  await them.mutation(api.collectionContainers.ensureSystem, {});
  const box = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Box A" })).containerId;
  const box2 = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Box B" })).containerId;
  const table = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Table" })).containerId;
  const binder = (await me.mutation(api.collectionContainers.create, { kind: "binder", name: "Binder" })).containerId;
  const theirBox = (await them.mutation(api.collectionContainers.create, { kind: "box", name: "Their box" })).containerId;
  // The table box is an in-person box: its copies are for sale in NB but count 0 on every platform.
  await t.run((ctx) => ctx.db.patch(table, { listedOnMarketplaces: false }));

  const ids = await t.run(async (ctx) => {
    const row = (level: string, value: string, parentId?: Id<"selectorOptions">) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        platformData: {},
        isCustom: false,
        children: [],
        ...(parentId ? { parentId } : {}),
        lastUpdated: NOW,
      } as never);
    const sport = await row("sport", "Baseball");
    const year = await row("year", "1989", sport);
    const set = await row("setName", "Upper Deck", year);
    const variant = await row("variantType", "Base", set);
    const card = (n: string) =>
      ctx.db.insert("cardChecklist", {
        selectorOptionId: variant,
        cardNumber: n,
        cardName: `Player ${n}`,
        listingTitle: `Card ${n}`,
        sportId: sport,
        platformData: { bsc: { ref: `bsc-${n}`, src: "b0" } },
        sortOrder: 0,
        lastUpdated: NOW,
      } as never);
    const cardA = await card("1");
    const cardB = await card("2");
    const cardC = await card("3");
    // BSC and eBay both push this seller's counts, so a sale's takedown queues on both.
    for (const platform of ["bsc", "ebay"] as const) {
      await ctx.db.insert("marketplaceListingStates", {
        ownerId: SELLER,
        platform,
        listingStartedAt: NOW,
        lastUpdated: NOW,
      });
    }
    await ctx.db.insert("userProfiles", {
      userId: SELLER,
      marketplaceAccountIds: { bscSellerId: "seller-1" },
      siteCredentials: [{ site: "buysportscards", hasCredentials: true }],
    } as never);
    await ctx.db.insert("publicProfiles", {
      userId: SELLER,
      username: SELLER_USERNAME,
      paypalUsername: "sluggerpay",
      venmoUsername: "slugger-v",
      createdAt: NOW,
      updatedAt: NOW,
    } as never);
    await ctx.db.insert("publicProfiles", {
      userId: OTHER_SELLER,
      username: OTHER_USERNAME,
      createdAt: NOW,
      updatedAt: NOW,
    } as never);
    return { sport, set, variant, cardA, cardB, cardC };
  });
  // A syncing seller's box adds need a price (`listingGate`): a common price on the variant.
  await t.run((ctx) =>
    ctx.db.insert("variantCommonPrices", { ownerId: SELLER, variantId: ids.variant, priceCents: 300, lastUpdated: 0 }),
  );
  await t.run((ctx) =>
    ctx.db.insert("variantCommonPrices", { ownerId: OTHER_SELLER, variantId: ids.variant, priceCents: 300, lastUpdated: 0 }),
  );
  return { t, me, them, box, box2, table, binder, theirBox, ...ids };
}

export type InPersonWorld = Awaited<ReturnType<typeof seedInPersonWorld>>;

/** One copy line through the app's write path; returns its id. */
export async function addCopy(
  w: InPersonWorld,
  cardId: Id<"cardChecklist">,
  details: Record<string, unknown>,
): Promise<Id<"collectionCopies">> {
  const r = await w.me.mutation(api.collection.addLineItem, {
    cardId,
    details: { quantity: 1, condition: "Near Mint", ...details } as never,
  });
  return r.copyId as Id<"collectionCopies">;
}

/** Prints (mints) the seller's sticker for a copy and returns its token. */
export async function stickerFor(w: InPersonWorld, copyId: Id<"collectionCopies">): Promise<string> {
  const out = await w.me.mutation(api.saleStickers.mint, { copyIds: [copyId] });
  const row = out.stickers[0] as { token?: string; refusal?: string };
  if (row.token === undefined) throw new Error(`sticker refused: ${row.refusal}`);
  return row.token;
}

/** The seller's confirm of a sale, handing back the `lastUpdated` they saw (what the Sales screen does). */
export async function confirmSale(w: InPersonWorld, saleId: Id<"marketplaceSales">) {
  const row = await w.t.run((ctx) => ctx.db.get(saleId));
  return await w.me.mutation(api.inPersonSales.confirm, { saleId, expectedLastUpdated: row?.lastUpdated ?? 0 });
}
