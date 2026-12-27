/**
 * NEO-973 — a change that would take a live listing down is refused until the
 * collector confirms it (`takeDown`), and the refusal saves nothing. One test
 * per cause and platform, then the cases that must not ask.
 *
 * A live listing is seeded as the drains leave it (a `live` link row; for BSC a
 * clean sync record and no queued change). R2 is not reached: uploads are
 * driven by their database halves.
 */

import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import schema from "./schema";
import {
  LISTING_COMES_DOWN,
  takeDownMessage,
  type ListingComesDownData,
  type TakeDownEntry,
} from "./lib/listingTakeDown";
import { copyPhotoObjectKey } from "./copyPhotos";
import {
  MINIMUM_CHECK_LINES,
  MINIMUM_WALK_LINKS,
  READ_BYTES_RESERVE,
  refuseTakeDown,
  watchListings,
} from "./listingTakeDown";
import { MAX_LINES_PER_CARD, MAX_REMOVE_BATCH } from "./collection";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { priceEveryVariant } from "../lib/testing/common-prices";
import { cancelScheduled } from "../lib/testing/drain-scheduled";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

/** convex-test ids are not real Convex ids, which the MySlabs SKU checks. */
vi.mock("./lib/convexIdCodec", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lib/convexIdCodec")>()),
  tableNumberOf: () => 1,
}));

const OWNER = "collector_take_down_001";
const OTHER = "collector_take_down_002";

let instances: Array<ReturnType<typeof convexTest>> = [];
afterEach(async () => {
  vi.useRealTimers();
  const settle = instances;
  instances = [];
  for (const t of settle) await cancelScheduled(t);
});

async function setup(options: { transactionLimits?: boolean | { bytesRead: number } | { databaseQueries: number } } = {}) {
  vi.stubEnv("CONVEX_SITE_URL", "https://example.convex.site");
  const t = convexTest({ schema, modules, ...(options.transactionLimits ? { transactionLimits: options.transactionLimits } : {}) });
  instances.push(t);
  const fx = await seedCollectionCatalog(t);
  const me = t.withIdentity({ subject: OWNER });
  await me.mutation(api.collectionContainers.ensureSystem, {});
  const make = async (kind: "box" | "binder", name: string) =>
    (await me.mutation(api.collectionContainers.create, { kind, name })).containerId;
  const box = await make("box", "Box A");
  const binder = await make("binder", "Binder");
  await priceEveryVariant(t, OWNER);
  await t.run(async (ctx) => {
    for (const [cardId, ref] of [
      [fx.gooden1, "bsc-1"],
      [fx.strawberry2, "bsc-2"],
    ] as const) {
      await ctx.db.patch(cardId, {
        platformData: { bsc: { ref, src: "b0" } },
        features: { season: "2024" },
      } as never);
    }
    for (const platform of ["bsc", "ebay", "myslabs"] as const) {
      await ctx.db.insert("marketplaceListingStates", {
        ownerId: OWNER,
        platform,
        listingStartedAt: 1,
        lastUpdated: 0,
      });
    }
  });
  return { t, me, fx, box, binder, card: fx.gooden1, card2: fx.strawberry2 };
}
type S = Awaited<ReturnType<typeof setup>>;
type CopyId = Id<"collectionCopies">;
type CardId = Id<"cardChecklist">;

/** A line of its own in the box (NM, $25) unless told otherwise. */
async function add(s: S, details: Record<string, unknown> = {}, cardId: CardId = s.card): Promise<CopyId> {
  const { copyId } = await s.me.mutation(api.collection.addLineItem, {
    cardId,
    details: { quantity: 1, condition: "Near Mint", homeId: s.box, minPriceCents: 2500, ...details } as never,
    keepsOwnLine: true,
  });
  return copyId;
}

async function photograph(s: S, copyId: CopyId, side: "front" | "back" = "front") {
  const { photoId, token } = await s.t.mutation(internal.copyPhotos.reserveUpload, {
    ownerId: OWNER,
    copyId,
    side,
    contentType: "image/jpeg",
    imageBytes: 300_000,
    thumbBytes: 20_000,
  });
  await s.t.mutation(internal.copyPhotos.commitUpload, { ownerId: OWNER, photoId });
  return { photoId, token };
}

/** A photographed line: what every listing needs. */
async function addShown(s: S, details: Record<string, unknown> = {}, cardId: CardId = s.card): Promise<CopyId> {
  const copyId = await add(s, details, cardId);
  await photograph(s, copyId);
  return copyId;
}

/** The card is up, as the drains leave it. Nothing is left queued. */
async function live(
  s: S,
  on: { ebay?: string[]; myslabs?: string[]; bsc?: boolean },
  cardId: CardId = s.card,
  ownerId = OWNER,
) {
  await s.t.run(async (ctx) => {
    for (const conditionCode of on.ebay ?? []) {
      await ctx.db.insert("marketplaceListingLinks", {
        ownerId,
        platform: "ebay",
        cardId,
        conditionCode: conditionCode as "NM",
        sku: `NB2-${cardId}-${conditionCode}`,
        status: "live",
        lastUpdated: 0,
      });
    }
    for (const listingKey of on.myslabs ?? []) {
      await ctx.db.insert("myslabsListingLinks", {
        ownerId,
        cardId,
        listingKey,
        target: { kind: "raw", condition: listingKey.slice(2) } as never,
        sku: `NB3-${cardId}-${listingKey}`,
        status: "live",
        lastUpdated: 0,
      });
    }
    if (on.bsc) {
      const card = (await ctx.db.get(cardId))!;
      await ctx.db.insert("marketplaceListingSyncs", {
        ownerId,
        variantId: card.selectorOptionId,
        platform: "bsc",
        status: "idle",
        lastSuccessAt: 1,
        problems: [],
        conditionsPushed: [],
        lastUpdated: 0,
      });
    }
    for (const row of await ctx.db.query("listingOutbox").collect()) await ctx.db.delete(row._id);
  });
}

/** The refusal a write threw, or a failed test when it saved. */
async function refusal(write: Promise<unknown>): Promise<ListingComesDownData> {
  try {
    await write;
  } catch (error) {
    expect(error).toBeInstanceOf(ConvexError);
    const data = (error as ConvexError<string | object>).data;
    const parsed = (typeof data === "string" ? JSON.parse(data) : data) as ListingComesDownData;
    expect(parsed.code).toBe(LISTING_COMES_DOWN);
    return parsed;
  }
  throw new Error("the write saved; a refusal was expected");
}

const why = (data: ListingComesDownData) => data.reasons.map((r) => `${r.platform}:${r.reason}:${r.count}`);

/** Everything a gated write could have touched. */
const world = (s: S) =>
  s.t.run(async (ctx) => ({
    copies: await ctx.db.query("collectionCopies").collect(),
    photos: await ctx.db.query("collectionCopyPhotos").collect(),
    outbox: await ctx.db.query("listingOutbox").collect(),
    containers: await ctx.db.query("collectionContainers").collect(),
    cards: await ctx.db.query("cardChecklist").collect(),
    settings: await ctx.db.query("myslabsSellerSettings").collect(),
    scheduled: (await ctx.db.system.query("_scheduled_functions").collect()).length,
  }));

const copyRow = (s: S, id: CopyId) => s.t.run(async (ctx) => await ctx.db.get(id));

const details = (s: S, extra: Record<string, unknown> = {}) =>
  ({ quantity: 1, condition: "Near Mint", homeId: s.box, minPriceCents: 2500, ...extra }) as never;

const update = (s: S, copyId: CopyId, extra: Record<string, unknown>, takeDown?: Array<"bsc" | "ebay" | "myslabs">) =>
  s.me.mutation(api.collection.updateCopy, { copyId, details: details(s, extra), ...(takeDown ? { takeDown } : {}) });

describe("the last photo is removed", () => {
  test("eBay and MySlabs need it, BSC does not; nothing is saved; confirming saves", async () => {
    const s = await setup();
    const copyId = await addShown(s);
    await live(s, { ebay: ["NM"], myslabs: ["R-A"], bsc: true });
    const before = await world(s);

    const data = await refusal(s.me.mutation(api.copyPhotos.remove, { copyId, side: "front" }));

    expect(data.platforms).toEqual(["ebay", "myslabs"]);
    expect(why(data)).toEqual(["ebay:noPhoto:1", "myslabs:noPhoto:1"]);
    expect(data.message).toBe(
      "eBay and MySlabs listings need a photo, and this leaves none. 2 listings come down on the next sync. " +
        "If they go back up, eBay gives them new item numbers and no watchers.",
    );
    expect(await world(s)).toEqual(before);

    await s.me.mutation(api.copyPhotos.remove, { copyId, side: "front", takeDown: ["ebay", "myslabs"] });
    expect((await copyRow(s, copyId))?.hasPhotos).toBeUndefined();
  });

  test("confirming one platform of two still refuses, naming the other", async () => {
    const s = await setup();
    const copyId = await addShown(s);
    await live(s, { ebay: ["NM"], myslabs: ["R-A"] });
    const before = await world(s);

    const data = await refusal(s.me.mutation(api.copyPhotos.remove, { copyId, side: "front", takeDown: ["ebay"] }));

    expect(data.platforms).toEqual(["myslabs"]);
    expect(data.message).toBe("MySlabs listings need a photo, and this leaves none. The listing comes down on the next sync.");
    expect(await world(s)).toEqual(before);
  });

  test("another side left, or another copy with a photo: no question", async () => {
    const s = await setup();
    const copyId = await addShown(s);
    await photograph(s, copyId, "back");
    await live(s, { ebay: ["NM"], myslabs: ["R-A"] });
    await s.me.mutation(api.copyPhotos.remove, { copyId, side: "front" });

    const other = await addShown(s);
    await s.me.mutation(api.copyPhotos.remove, { copyId, side: "back" });
    expect((await copyRow(s, other))?.hasPhotos).toBe(true);
  });

  test("a binder copy still lends one: no question", async () => {
    const s = await setup();
    const copyId = await addShown(s);
    await addShown(s, { homeId: s.binder });
    await live(s, { ebay: ["NM"], myslabs: ["R-A"] });
    await s.me.mutation(api.copyPhotos.remove, { copyId, side: "front" });
    expect((await copyRow(s, copyId))?.hasPhotos).toBeUndefined();
  });

  test("swapping sides never asks", async () => {
    const s = await setup();
    const copyId = await addShown(s);
    await live(s, { ebay: ["NM"], myslabs: ["R-A"] });
    await s.me.mutation(api.copyPhotos.swap, { copyId });
  });
});

describe("a raw copy is graded", () => {
  test("eBay and BSC cannot list a slab; MySlabs can, so it is not named", async () => {
    const s = await setup();
    const copyId = await addShown(s);
    await live(s, { ebay: ["NM"], myslabs: ["R-A"], bsc: true });
    const before = await world(s);

    const data = await refusal(update(s, copyId, { grading: { grader: "PSA", grade: "10" }, condition: undefined }));

    expect(data.platforms).toEqual(["bsc", "ebay"]);
    expect(why(data)).toEqual(["bsc:graded:1", "ebay:graded:1"]);
    expect(data.message).toBe(
      "NeonBinder can't list this graded card on BuySportsCards and eBay. 2 listings come down on the next sync. " +
        "If they go back up, eBay gives them new item numbers and no watchers.",
    );
    expect(await world(s)).toEqual(before);

    await update(s, copyId, { grading: { grader: "PSA", grade: "10" }, condition: undefined }, ["bsc", "ebay"]);
    expect((await copyRow(s, copyId))?.grading).toEqual({ grader: "PSA", grade: "10" });
  });

  test("MySlabs: a slab under the minimum is named", async () => {
    const s = await setup();
    const copyId = await addShown(s);
    await live(s, { myslabs: ["R-A"] });
    const data = await refusal(
      update(s, copyId, { grading: { grader: "PSA", grade: "10" }, condition: undefined, minPriceCents: 500 }),
    );
    expect(why(data)).toEqual(["myslabs:belowMinimum:1"]);
    expect(data.reasons[0].minimumCents).toBe(1000);
  });

  test("one of two raw copies graded: the other keeps the listing", async () => {
    const s = await setup();
    const first = await addShown(s);
    await addShown(s);
    await live(s, { ebay: ["NM"], bsc: true });
    await update(s, first, { grading: { grader: "PSA", grade: "10" }, condition: undefined });
  });
});

describe("the condition changes", () => {
  test("it relists under the new condition: no question", async () => {
    const s = await setup();
    const copyId = await addShown(s);
    await live(s, { ebay: ["NM"], myslabs: ["R-A"], bsc: true });
    await update(s, copyId, { condition: "Excellent" });
    expect((await copyRow(s, copyId))?.condition).toBe("Excellent");
  });

  test("the new condition has no photo to borrow: refused", async () => {
    const s = await setup();
    const copyId = await add(s);
    await addShown(s, { homeId: s.binder });
    await live(s, { ebay: ["NM"], myslabs: ["R-A"], bsc: true });
    const before = await world(s);

    const data = await refusal(update(s, copyId, { condition: "Excellent" }));

    expect(why(data)).toEqual(["ebay:noPhoto:1", "myslabs:noPhoto:1"]);
    expect(await world(s)).toEqual(before);
  });

  test("the binder copy that was lending changes condition: refused", async () => {
    const s = await setup();
    await add(s);
    const lender = await addShown(s, { homeId: s.binder });
    await live(s, { ebay: ["NM"] });
    const data = await refusal(update(s, lender, { homeId: s.binder, condition: "Excellent" }));
    expect(why(data)).toEqual(["ebay:noPhoto:1"]);
  });
});

describe("the price", () => {
  test("own price cleared: MySlabs has none; eBay and BSC keep the common price", async () => {
    const s = await setup();
    const copyId = await addShown(s);
    await live(s, { ebay: ["NM"], myslabs: ["R-A"], bsc: true });
    const before = await world(s);

    const data = await refusal(update(s, copyId, { minPriceCents: undefined }));

    expect(why(data)).toEqual(["myslabs:noPrice:1"]);
    expect(data.message).toBe(
      "MySlabs needs the card's own price. The common price doesn't count there. The listing comes down on the next sync.",
    );
    expect(await world(s)).toEqual(before);
  });

  // NEO-975 refuses the plain edit first (no common price to fall back on); an Undo is not held by that rule.
  test("with no common price, an Undo that clears it takes eBay and BSC down too", async () => {
    const s = await setup();
    const copyId = await addShown(s);
    await s.t.run(async (ctx) => {
      for (const row of await ctx.db.query("variantCommonPrices").collect()) await ctx.db.delete(row._id);
    });
    await live(s, { ebay: ["NM"], bsc: true });
    await expect(update(s, copyId, { minPriceCents: undefined })).rejects.toThrow("COMMON_PRICE_NEEDED");
    const data = await refusal(
      s.me.mutation(api.collection.updateCopy, { copyId, details: details(s, { minPriceCents: undefined }), undo: true }),
    );
    expect(why(data)).toEqual(["bsc:noPrice:1", "ebay:noPrice:1"]);
  });

  test("lowered under the MySlabs minimum: refused with the minimum", async () => {
    const s = await setup();
    const copyId = await addShown(s);
    await live(s, { myslabs: ["R-A"] });
    const data = await refusal(update(s, copyId, { minPriceCents: 500 }));
    expect(why(data)).toEqual(["myslabs:belowMinimum:1"]);
    expect(data.message).toBe(
      "This leaves it priced under your MySlabs minimum of $10.00. The listing comes down on the next sync.",
    );
    await update(s, copyId, { minPriceCents: 500 }, ["myslabs"]);
    expect((await copyRow(s, copyId))?.minPriceCents).toBe(500);
  });

  test("removing the only priced copy leaves the rest with none: refused; undo puts it back", async () => {
    const s = await setup();
    const priced = await addShown(s);
    await add(s, { minPriceCents: undefined });
    await live(s, { myslabs: ["R-A"] });
    const before = await world(s);

    const data = await refusal(s.me.mutation(api.collection.removeCopy, { copyId: priced }));
    expect(why(data)).toEqual(["myslabs:noPrice:1"]);
    expect(await world(s)).toEqual(before);

    await s.me.mutation(api.collection.removeCopy, { copyId: priced, takeDown: ["myslabs"] });
    expect(await copyRow(s, priced)).toBeNull();
  });
});

describe("already stuck for the same reason", () => {
  test("a slab listing already under the minimum is not asked about again", async () => {
    const s = await setup();
    const copyId = await addShown(s, { minPriceCents: 500 });
    await live(s, { myslabs: ["R-A"] });
    await update(s, copyId, { minPriceCents: 400 });
  });

  test("an eBay listing already without a photo is not asked about again", async () => {
    const s = await setup();
    const copyId = await add(s);
    await live(s, { ebay: ["NM"] });
    await update(s, copyId, { minPriceCents: undefined, condition: "Excellent" });
  });
});

describe("copies leave the listed boxes", () => {
  test("all of the card's stock leaves (remove all, or to a binder): no question", async () => {
    const s = await setup();
    const a = await addShown(s);
    const b = await add(s);
    await live(s, { ebay: ["NM"], myslabs: ["R-A"], bsc: true });
    await s.me.mutation(api.collection.moveCopy, { copyId: a, toHomeId: s.binder });
    await live(s, {});
    await s.me.mutation(api.collection.removeCopies, { copyIds: [b] });
  });

  test("the hand-off supplies the photo to the copy left: no question", async () => {
    const s = await setup();
    const shown = await addShown(s);
    const left = await add(s);
    await live(s, { ebay: ["NM"], myslabs: ["R-A"] });
    await s.me.mutation(api.collection.removeCopies, { copyIds: [shown] });
    expect((await copyRow(s, left))?.hasPhotos).toBe(true);
  });

  test("moveCopy: the lending binder copy moves into nothing that lends: no question while it stays outside", async () => {
    const s = await setup();
    await add(s);
    const lender = await addShown(s, { homeId: s.binder });
    await live(s, { ebay: ["NM"] });
    const other = (await s.me.mutation(api.collectionContainers.create, { kind: "binder", name: "Two" })).containerId;
    await s.me.mutation(api.collection.moveCopy, { copyId: lender, toHomeId: other });
  });

  test("moveCopy: the only priced copy to a binder, an unpriced one left: refused", async () => {
    const s = await setup();
    const priced = await addShown(s);
    await add(s, { minPriceCents: undefined });
    await live(s, { myslabs: ["R-A"] });
    const before = await world(s);

    const data = await refusal(s.me.mutation(api.collection.moveCopy, { copyId: priced, toHomeId: s.binder }));

    expect(why(data)).toEqual(["myslabs:noPrice:1"]);
    expect(await world(s)).toEqual(before);
    await s.me.mutation(api.collection.moveCopy, { copyId: priced, toHomeId: s.binder, takeDown: ["myslabs"] });
    expect((await copyRow(s, priced))?.homeId).toBe(s.binder);
  });

  test("setBoxQuantity to 0 takes the photographed line and leaves one with no photo: refused", async () => {
    const s = await setup();
    // The quick count takes plain lines only: the default condition, no price of its own.
    await s.t.run(async (ctx) => {
      await ctx.db.insert("userProfiles", { userId: OWNER, preferences: { defaultCondition: "Near Mint" } } as never);
    });
    const shown = await addShown(s, { minPriceCents: undefined });
    await add(s, { condition: "Mint" });
    await live(s, { ebay: ["NM"] });
    const before = await world(s);
    const lower = { cardId: s.card, boxId: s.box, quantity: 0 };

    const data = await refusal(s.me.mutation(api.collectionInventory.setBoxQuantity, lower));

    expect(why(data)).toEqual(["ebay:noPhoto:1"]);
    expect(await world(s)).toEqual(before);
    await s.me.mutation(api.collectionInventory.setBoxQuantity, { ...lower, takeDown: ["ebay"] });
    expect(await copyRow(s, shown)).toBeNull();
  });

  // Jason: one serial numbered photo is never used for a different listing.
  test("a serial number added to the lending binder copy: queued, and asked first", async () => {
    const s = await setup();
    await add(s);
    const lender = await addShown(s, { homeId: s.binder });
    await live(s, { ebay: ["NM"], myslabs: ["R-A"] });
    const serial = { homeId: s.binder, serialNumber: "12/99" };

    const data = await refusal(update(s, lender, serial));
    expect(why(data)).toEqual(["ebay:noPhoto:1", "myslabs:noPhoto:1"]);

    await update(s, lender, serial, ["ebay", "myslabs"]);
    expect((await world(s)).outbox.map((row) => row.cardId)).toContain(s.card);

    // Cleared, it lends again: queued, with nothing to ask.
    await live(s, {});
    await update(s, lender, { homeId: s.binder });
    expect((await world(s)).outbox.map((row) => row.cardId)).toContain(s.card);
  });

  test("a serial number added to the boxed copy that was borrowing: asked first", async () => {
    const s = await setup();
    const boxed = await add(s);
    await addShown(s, { homeId: s.binder });
    await live(s, { ebay: ["NM"], myslabs: ["R-A"] });

    const data = await refusal(update(s, boxed, { serialNumber: "12/99" }));

    expect(why(data)).toEqual(["ebay:noPhoto:1", "myslabs:noPhoto:1"]);
    await update(s, boxed, { serialNumber: "12/99" }, ["ebay", "myslabs"]);
    expect((await world(s)).outbox.map((row) => row.cardId)).toContain(s.card);
  });

  test("with more than 20 cards and more than 200 queued rows, a queued card is still not asked about", async () => {
    const s = await setup();
    const template = (await s.t.run(async (ctx) => ctx.db.get(s.card)))!;
    const made = await s.t.run(async (ctx) => {
      // No common price: removing the priced line leaves the other with none.
      for (const row of await ctx.db.query("variantCommonPrices").collect()) await ctx.db.delete(row._id);
      const { _id, _creationTime, ...card } = template;
      const out: Array<{ cardId: CardId; copyId: CopyId }> = [];
      for (let i = 0; i < 21; i += 1) {
        const cardId = await ctx.db.insert("cardChecklist", {
          ...card,
          cardNumber: `Q-${i}`,
          platformData: { bsc: { ref: `bsc-q-${i}`, src: "b0" } },
        });
        const line = {
          ownerId: OWNER,
          cardId,
          variantId: card.selectorOptionId,
          setId: s.fx.setId,
          quantity: 1,
          condition: "Near Mint" as const,
          homeId: s.box,
          lastUpdated: 0,
        };
        const copyId = await ctx.db.insert("collectionCopies", { ...line, minPriceCents: 2500 });
        await ctx.db.insert("collectionCopies", line);
        out.push({ cardId, copyId });
      }
      return out;
    });
    await live(s, { bsc: true });
    await s.t.run(async (ctx) => {
      const queue = (cardId: CardId, seq: number) =>
        ctx.db.insert("listingOutbox", {
          ownerId: OWNER,
          platform: "bsc",
          cardId,
          variantId: template.selectorOptionId,
          seq,
          changedAt: 1,
        });
      for (let i = 0; i < 201; i += 1) await queue(s.card2, i);
      await queue(made[20].cardId, 1000);
    });

    const data = await refusal(
      s.me.mutation(api.collection.removeCopies, { copyIds: made.map((m) => m.copyId) }),
    );

    expect(why(data)).toEqual(["bsc:noPrice:20"]);
    expect(data.message).toBe(
      "BuySportsCards listings need a price, and this leaves none. 20 listings come down on the next sync.",
    );
  });

  test("setBoxQuantity lowers without asking while copies keep their price and photo", async () => {
    const s = await setup();
    await addShown(s);
    await s.me.mutation(api.collectionInventory.setBoxQuantity, { cardId: s.card, boxId: s.box, quantity: 2 });
    await live(s, { ebay: ["NM"], myslabs: ["R-A"] });
    await s.me.mutation(api.collectionInventory.setBoxQuantity, { cardId: s.card, boxId: s.box, quantity: 0 });
  });
});

/**
 * A and B are on the first card, A photographed. A is removed (B takes its
 * photos) and B becomes the second card. Undoing the removal takes the photos
 * back off B, so the second card's listing loses them.
 */
async function handedOnThenReVersioned(s: S) {
  const a = await addShown(s);
  const b = await add(s);
  return {
    a,
    b,
    async move() {
      await s.me.mutation(api.copyVersion.changeVersion, { copyId: b, cardId: s.card2 });
      await live(s, { ebay: ["NM"], myslabs: ["R-A"] }, s.card2);
    },
  };
}

describe("undo takes passed-on photos back", () => {
  test("restoreCopy is refused when another card's listing loses them", async () => {
    const s = await setup();
    const h = await handedOnThenReVersioned(s);
    const removed = await s.me.mutation(api.collection.removeCopy, { copyId: h.a });
    await h.move();
    const before = await world(s);
    const inverse = { cardId: s.card, details: removed.removed.details, photoIds: removed.removed.photoIds };

    const data = await refusal(s.me.mutation(api.collection.restoreCopy, inverse as never));

    expect(why(data)).toEqual(["ebay:noPhoto:1", "myslabs:noPhoto:1"]);
    expect(await world(s)).toEqual(before);
    await s.me.mutation(api.collection.restoreCopy, { ...inverse, takeDown: ["ebay", "myslabs"] } as never);
    expect((await copyRow(s, h.b))?.hasPhotos).toBeUndefined();
  });

  // `setBoxQuantity` only removes plain lines, which carry no photos, so its
  // own Undo never carries `photoIds`; the gate holds whatever the client sends.
  test("undoBoxQuantity carrying photo ids is refused the same way", async () => {
    const s = await setup();
    const h = await handedOnThenReVersioned(s);
    const removed = await s.me.mutation(api.collection.removeCopy, { copyId: h.a });
    await h.move();
    const before = await world(s);
    const inverse = {
      cardId: s.card,
      boxId: s.box,
      steps: [{ op: "restore" as const, quantity: 1, photoIds: removed.removed.photoIds }],
    };

    const data = await refusal(s.me.mutation(api.collectionInventory.undoBoxQuantity, { inverse } as never));

    expect(why(data)).toEqual(["ebay:noPhoto:1", "myslabs:noPhoto:1"]);
    expect(await world(s)).toEqual(before);
    await s.me.mutation(api.collectionInventory.undoBoxQuantity, { inverse, takeDown: ["ebay", "myslabs"] } as never);
    expect((await copyRow(s, h.b))?.hasPhotos).toBeUndefined();
  });

  test("undoing a raise or a lower asks nothing while the copies left keep their price and photo", async () => {
    const s = await setup();
    await addShown(s);
    const raised = await s.me.mutation(api.collectionInventory.setBoxQuantity, { cardId: s.card, boxId: s.box, quantity: 2 });
    await live(s, { ebay: ["NM"], myslabs: ["R-A"] });
    await s.me.mutation(api.collectionInventory.undoBoxQuantity, { inverse: raised.inverse as never });
  });
});

describe("the version changes", () => {
  const change = (s: S, copyId: CopyId, takeDown?: Array<"bsc" | "ebay" | "myslabs">) =>
    s.me.mutation(api.copyVersion.changeVersion, { copyId, cardId: s.card2, ...(takeDown ? { takeDown } : {}) });

  test("the new card lists everywhere the old one did: no question", async () => {
    const s = await setup();
    const copyId = await addShown(s);
    await live(s, { ebay: ["NM"], myslabs: ["R-A"], bsc: true });
    await change(s, copyId);
    expect((await copyRow(s, copyId))?.cardId).toBe(s.card2);
  });

  test("the new card has no BuySportsCards id", async () => {
    const s = await setup();
    const copyId = await addShown(s);
    await s.t.run(async (ctx) => ctx.db.patch(s.card2, { platformData: {} } as never));
    await live(s, { bsc: true });
    const before = await world(s);

    const data = await refusal(change(s, copyId));

    expect(why(data)).toEqual(["bsc:noLink:1"]);
    expect(data.message).toBe(
      "The version you picked isn't linked to BuySportsCards yet. The listing comes down on the next sync.",
    );
    expect(await world(s)).toEqual(before);
    await change(s, copyId, ["bsc"]);
  });

  test("the new card's title is too long for eBay", async () => {
    const s = await setup();
    const copyId = await addShown(s);
    await s.t.run(async (ctx) => ctx.db.patch(s.card2, { listingTitle: "T".repeat(81) }));
    await live(s, { ebay: ["NM"], myslabs: ["R-A"] });
    const data = await refusal(change(s, copyId));
    expect(why(data)).toEqual(["ebay:titleTooLong:1"]);
    expect(data.message).toBe(
      "The version you picked has a title too long for eBay. The listing comes down on the next sync. " +
        "If it goes back up, eBay gives it a new item number and no watchers.",
    );
  });

  test("the new card has no league", async () => {
    const s = await setup();
    const copyId = await addShown(s);
    await s.t.run(async (ctx) => {
      const leagueId = await ctx.db.insert("leagues", {
        name: "Major League Baseball",
        nameNormalized: "major league baseball",
        sportId: s.fx.sportId,
        level: "major",
        lastUpdated: 0,
      });
      await ctx.db.patch(s.card, { leagueId });
    });
    await live(s, { ebay: ["NM"] });
    const data = await refusal(change(s, copyId));
    expect(why(data)).toEqual(["ebay:noLeague:1"]);
    expect(data.message).toBe(
      "eBay listings need a league, and this card doesn't have one yet. Our crew sets it. " +
        "The listing comes down on the next sync. If it goes back up, eBay gives it a new item number and no watchers.",
    );
  });

  test("the new card has no year", async () => {
    const s = await setup();
    const copyId = await addShown(s);
    await s.t.run(async (ctx) => ctx.db.patch(s.card2, { features: {} }));
    await live(s, { myslabs: ["R-A"] });
    const data = await refusal(change(s, copyId));
    expect(why(data)).toEqual(["myslabs:noYear:1"]);
    expect(data.message).toBe(
      "MySlabs needs a year, and the version you picked has none it can use. The listing comes down on the next sync.",
    );
  });

  /** A third card of the second card's variant, holding its BuySportsCards id too. */
  const shareRef = (s: S, variant: "same" | "other") =>
    s.t.run(async (ctx) => {
      const { _id, _creationTime, ...twin } = (await ctx.db.get(s.card2))!;
      await ctx.db.insert("cardChecklist", {
        ...twin,
        cardNumber: "2b",
        ...(variant === "other" ? { selectorOptionId: s.fx.futureStarsId } : {}),
      });
    });

  test("the new card shares its BuySportsCards id with another card: asked, as not linked is", async () => {
    const s = await setup();
    const copyId = await addShown(s);
    await shareRef(s, "same");
    await live(s, { bsc: true });
    const before = await world(s);

    const data = await refusal(change(s, copyId));

    expect(why(data)).toEqual(["bsc:noLink:1"]);
    expect(data.message).toBe(
      "The version you picked isn't linked to BuySportsCards yet. The listing comes down on the next sync.",
    );
    expect(await world(s)).toEqual(before);
    await change(s, copyId, ["bsc"]);
    expect((await copyRow(s, copyId))?.cardId).toBe(s.card2);
  });

  test("the same id on a card of another variant is not shared: no question", async () => {
    const s = await setup();
    const copyId = await addShown(s);
    await shareRef(s, "other");
    await live(s, { bsc: true });
    await change(s, copyId);
  });

  test("a variant too big to read whole: the move is saved, not lost to the read limit", async () => {
    const MiB = 1024 * 1024;
    const s = await setup({ transactionLimits: { bytesRead: READ_BYTES_RESERVE + MiB } });
    const copyId = await addShown(s);
    // 8 MiB of cards, past the whole limit; the twin is at the far end.
    const fat = "x".repeat(20_000);
    for (let start = 0; start < 420; start += 60) {
      await s.t.run(async (ctx) => {
        const { _id, _creationTime, ...row } = (await ctx.db.get(s.card2))!;
        for (let i = start; i < start + 60; i += 1) {
          await ctx.db.insert("cardChecklist", { ...row, cardNumber: `F-${i}`, cardName: fat, platformData: {} } as never);
        }
      });
    }
    await shareRef(s, "same");
    await live(s, { bsc: true });

    await change(s, copyId);

    expect((await copyRow(s, copyId))?.cardId).toBe(s.card2);
  }, 60_000);

  test("the copy borrowed its photo from a binder copy of the old card", async () => {
    const s = await setup();
    const copyId = await add(s);
    await addShown(s, { homeId: s.binder });
    await live(s, { ebay: ["NM"], myslabs: ["R-A"] });
    const data = await refusal(change(s, copyId));
    expect(why(data)).toEqual(["ebay:noPhoto:1", "myslabs:noPhoto:1"]);
  });

  test("the lending binder copy is re-versioned: the boxed copy loses its photo", async () => {
    const s = await setup();
    await add(s);
    const lender = await addShown(s, { homeId: s.binder });
    await live(s, { ebay: ["NM"] });
    const data = await refusal(change(s, lender));
    expect(why(data)).toEqual(["ebay:noPhoto:1"]);
  });
});

describe("the MySlabs minimum is raised", () => {
  const raise = (s: S, cents: number, takeDown?: Array<"myslabs">) =>
    s.me.mutation(api.myslabsConnect.setMinimum, { cents, ...(takeDown ? { takeDown } : {}) });

  test("counts the live listings priced under it, saves nothing until confirmed", async () => {
    const s = await setup();
    await addShown(s, { minPriceCents: 1500 });
    await addShown(s, { minPriceCents: 9000 }, s.card2);
    await live(s, { myslabs: ["R-A"] });
    await live(s, { myslabs: ["R-A"] }, s.card2);
    const before = await world(s);

    const data = await refusal(raise(s, 2000));

    expect(data.reasons).toEqual([
      { platform: "myslabs", reason: "belowMinimum", count: 1, minimumCents: 2000, capped: false },
    ]);
    expect(data.message).toBe("1 MySlabs listing is priced under $20.00. It comes down on the next sync.");
    expect(await world(s)).toEqual(before);

    await raise(s, 2000, ["myslabs"]);
    expect(await s.t.run(async (ctx) => (await ctx.db.query("myslabsSellerSettings").unique())?.minimumCents)).toBe(2000);
  });

  test("lowering it, or raising it under every price, never asks", async () => {
    const s = await setup();
    await addShown(s, { minPriceCents: 1500 });
    await live(s, { myslabs: ["R-A"] });
    await raise(s, 1500);
    await raise(s, 100);
  });

  test("more than 200 live listings: says at least, and capped", async () => {
    const s = await setup();
    await addShown(s, { minPriceCents: 1500 });
    await live(s, { myslabs: Array.from({ length: 201 }, () => "R-A") });
    const data = await refusal(raise(s, 2000));
    expect(data.reasons[0]).toMatchObject({ count: 200, capped: true });
    expect(data.message).toBe("At least 200 MySlabs listings are priced under $20.00. They come down on the next sync.");
  });

  /** `n` more live links of a card, all for its one raw listing. */
  const liveSlabs = (s: S, n: number, cardId: CardId = s.card) =>
    live(s, { myslabs: Array.from({ length: n }, () => "R-A") }, cardId);

  test("the under-priced ones past the first 200 are still found, and counted", async () => {
    const s = await setup();
    await addShown(s, { minPriceCents: 9000 });
    await addShown(s, { minPriceCents: 1500 }, s.card2);
    await liveSlabs(s, 200);
    await liveSlabs(s, 1, s.card2);

    const data = await refusal(raise(s, 2000));

    expect(data.reasons).toEqual([
      { platform: "myslabs", reason: "belowMinimum", count: 1, minimumCents: 2000, capped: false },
    ]);
    expect(data.message).toBe("1 MySlabs listing is priced under $20.00. It comes down on the next sync.");
  });

  const SOME = "Some MySlabs listings may be priced under $20.00. Any priced under it come down on the next sync.";
  const SOME_REASON = [{ platform: "myslabs", reason: "belowMinimum", count: 0, minimumCents: 2000, capped: true }];

  test("a walk that runs out of links with none found still asks", async () => {
    const s = await setup();
    await addShown(s, { minPriceCents: 9000 });
    await addShown(s, { minPriceCents: 1500 }, s.card2);
    await liveSlabs(s, MINIMUM_WALK_LINKS);
    await liveSlabs(s, 1, s.card2);
    const before = await world(s);

    const data = await refusal(raise(s, 2000));

    expect(data.reasons).toEqual(SOME_REASON);
    expect(data.message).toBe(SOME);
    expect(await world(s)).toEqual(before);
    await raise(s, 2000, ["myslabs"]);
  }, 60_000);

  test("a walk that runs out of card lines with none found still asks", async () => {
    const s = await setup();
    await addShown(s, { minPriceCents: 1500 }, s.card2);
    const template = (await s.t.run(async (ctx) => ctx.db.get(s.card)))!;
    const cards = Math.ceil(MINIMUM_CHECK_LINES / MAX_LINES_PER_CARD);
    await s.t.run(async (ctx) => {
      const { _id, _creationTime, ...card } = template;
      for (let i = 0; i < cards; i += 1) {
        const cardId = await ctx.db.insert("cardChecklist", { ...card, cardNumber: `L-${i}` });
        for (let line = 0; line < MAX_LINES_PER_CARD; line += 1) {
          await ctx.db.insert("collectionCopies", {
            ownerId: OWNER,
            cardId,
            variantId: card.selectorOptionId,
            setId: s.fx.setId,
            quantity: 1,
            condition: "Near Mint",
            minPriceCents: 9000,
            homeId: s.box,
            lastUpdated: 0,
          });
        }
        await ctx.db.insert("myslabsListingLinks", {
          ownerId: OWNER,
          cardId,
          listingKey: "R-A",
          target: { kind: "raw", condition: "A" } as never,
          sku: `NB3-L-${i}`,
          status: "live",
          lastUpdated: 0,
        });
      }
    });
    await live(s, { myslabs: ["R-A"] }, s.card2);

    const data = await refusal(raise(s, 2000));

    expect(data.reasons).toEqual(SOME_REASON);
    expect(data.message).toBe(SOME);
  }, 60_000);

  test("a walk that nears the transaction's read limit with none found still asks", async () => {
    const s = await setup({ transactionLimits: { bytesRead: READ_BYTES_RESERVE + 256 * 1024 } });
    await addShown(s, { minPriceCents: 1500 }, s.card2);
    // 40 cards at a good price, 160 KB of lines each: past the whole limit together.
    for (let i = 0; i < 40; i += 1) {
      await s.t.run(async (ctx) => {
        const { _id, _creationTime, ...card } = (await ctx.db.get(s.card))!;
        const cardId = await ctx.db.insert("cardChecklist", { ...card, cardNumber: `B-${i}` });
        for (let line = 0; line < 8; line += 1) {
          await ctx.db.insert("collectionCopies", {
            ownerId: OWNER,
            cardId,
            variantId: card.selectorOptionId,
            setId: s.fx.setId,
            quantity: 1,
            condition: "Near Mint",
            minPriceCents: 9000,
            notes: "x".repeat(20_000),
            homeId: s.box,
            lastUpdated: 0,
          });
        }
        await ctx.db.insert("myslabsListingLinks", {
          ownerId: OWNER,
          cardId,
          listingKey: "R-A",
          target: { kind: "raw", condition: "A" } as never,
          sku: `NB3-B-${i}`,
          status: "live",
          lastUpdated: 0,
        });
      });
    }
    await live(s, { myslabs: ["R-A"] }, s.card2);

    const data = await refusal(raise(s, 2000));

    expect(data.reasons).toEqual(SOME_REASON);
    expect(data.message).toBe(SOME);
  }, 60_000);
});

describe("the words", () => {
  const entry = (platform: TakeDownEntry["platform"], reason: TakeDownEntry["reason"], count = 1): TakeDownEntry => ({
    platform,
    reason,
    count,
    ...(reason === "belowMinimum" ? { minimumCents: 1000 } : {}),
  });
  const ONE = "The listing comes down on the next sync.";
  const EBAY_ONE = "If it goes back up, eBay gives it a new item number and no watchers.";

  test("MySlabs says its own thing for a price and a slab, beside the other marketplaces", () => {
    expect(takeDownMessage([entry("ebay", "noPrice"), entry("myslabs", "noPrice")], 2)).toBe(
      "eBay listings need a price, and this leaves none. MySlabs needs the card's own price. " +
        "The common price doesn't count there. 2 listings come down on the next sync. " +
        "If they go back up, eBay gives them new item numbers and no watchers.",
    );
    expect(takeDownMessage([entry("bsc", "graded"), entry("myslabs", "graded")], 2)).toBe(
      "NeonBinder can't list this graded card on BuySportsCards. " +
        "MySlabs can't take this slab's grade or cert number. 2 listings come down on the next sync.",
    );
  });

  test("several listings under the minimum, and the real count", () => {
    expect(takeDownMessage([entry("myslabs", "belowMinimum", 12)], 12)).toBe(
      "This leaves them priced under your MySlabs minimum of $10.00. 12 listings come down on the next sync.",
    );
  });

  test("the version you picked only for a version change", () => {
    const entries = [entry("myslabs", "titleTooLong")];
    expect(takeDownMessage(entries, 1)).toBe(`This card's title is too long for MySlabs. ${ONE}`);
    expect(takeDownMessage(entries, 1, true)).toBe(`The version you picked has a title too long for MySlabs. ${ONE}`);
  });

  test("the eBay line comes last, and only with eBay", () => {
    expect(takeDownMessage([entry("ebay", "noCondition")], 1)).toBe(
      `eBay listings need a condition, and this card would have none. ${ONE} ${EBAY_ONE}`,
    );
    expect(takeDownMessage([entry("bsc", "noCondition")], 1)).toBe(
      `BuySportsCards listings need a condition, and this card would have none. ${ONE}`,
    );
  });

  test("a slab grade MySlabs cannot take, from an edit", async () => {
    const s = await setup();
    const copyId = await addShown(s);
    await live(s, { myslabs: ["R-A"] });
    const data = await refusal(
      update(s, copyId, { grading: { grader: "PSA", grade: "Authentic" }, condition: undefined }),
    );
    expect(why(data)).toEqual(["myslabs:graded:1"]);
    expect(data.message).toBe(`MySlabs can't take this slab's grade or cert number. ${ONE}`);
  });
});

describe("whose listing", () => {
  test("another collector's live listing never stops mine", async () => {
    const s = await setup();
    const copyId = await addShown(s);
    await s.t.run(async (ctx) => {
      await ctx.db.insert("marketplaceListingStates", {
        ownerId: OTHER,
        platform: "ebay",
        listingStartedAt: 1,
        lastUpdated: 0,
      });
    });
    await live(s, { ebay: ["NM"], myslabs: ["R-A"] }, s.card, OTHER);
    await s.me.mutation(api.copyPhotos.remove, { copyId, side: "front" });
  });

  test("BSC: a change already queued is not listed: no question", async () => {
    const s = await setup();
    await live(s, { bsc: true });
    const copyId = await addShown(s);
    // The add left its own change queued.
    expect((await world(s)).outbox.length).toBeGreaterThan(0);
    await update(s, copyId, { grading: { grader: "PSA", grade: "10" }, condition: undefined });
  });

  /** The set's BSC sync record, patched after the listing was seeded. */
  const patchSync = (s: S, patch: Record<string, unknown>) =>
    s.t.run(async (ctx) => {
      for (const row of await ctx.db.query("marketplaceListingSyncs").collect()) {
        await ctx.db.patch(row._id, patch as never);
      }
    });
  const grade = { grading: { grader: "PSA", grade: "10" }, condition: undefined };

  test.each([
    ["the last run failed", { status: "error" }],
    ["there are more problems than are kept", { problems: [], problemsTotal: 250 }],
    ["the last run failed with another card's problem", {
      status: "error",
      problems: [{ platformCardId: "bsc-2", reason: "noPrice" }],
      problemsTotal: 1,
    }],
  ] as const)("BSC, a set that synced once, where %s: counted as up, so asked", async (_why, patch) => {
    const s = await setup();
    const copyId = await addShown(s);
    await live(s, { bsc: true });
    await patchSync(s, patch);
    const data = await refusal(update(s, copyId, grade));
    expect(why(data)).toEqual(["bsc:graded:1"]);
  });

  test.each([
    ["the set never synced", { status: "error", lastSuccessAt: undefined }],
    ["a stored problem names the card by its BuySportsCards id", {
      status: "error",
      problems: [{ platformCardId: "bsc-1", reason: "notOnSheet" }],
      problemsTotal: 1,
    }],
    ["the set is over the kept problems and one names the card", {
      problems: [{ platformCardId: "bsc-1", reason: "rejected" }],
      problemsTotal: 250,
    }],
  ] as const)("BSC, where %s: not up, so no question", async (_why, patch) => {
    const s = await setup();
    const copyId = await addShown(s);
    await live(s, { bsc: true });
    await patchSync(s, patch);
    await update(s, copyId, grade);
  });

  test("MySlabs: thirty ended slabs of a card don't hide its live one", async () => {
    const s = await setup();
    const copyId = await addShown(s);
    await s.t.run(async (ctx) => {
      for (let i = 0; i < 30; i += 1) {
        await ctx.db.insert("myslabsListingLinks", {
          ownerId: OWNER,
          cardId: s.card,
          listingKey: `G-PSA-10-${i}`,
          target: { kind: "graded", grader: "PSA", grade: "10", cert: String(i) },
          sku: `NB3-old-${i}`,
          status: "ended",
          lastUpdated: 0,
        });
      }
    });
    await live(s, { myslabs: ["R-A"] });
    const data = await refusal(s.me.mutation(api.copyPhotos.remove, { copyId, side: "front" }));
    expect(why(data)).toEqual(["myslabs:noPhoto:1"]);
  });

  test("a listing that is not live (draft, ended) is not asked about", async () => {
    const s = await setup();
    const copyId = await addShown(s);
    await live(s, { ebay: ["NM"] });
    await s.t.run(async (ctx) => {
      for (const link of await ctx.db.query("marketplaceListingLinks").collect()) {
        await ctx.db.patch(link._id, { status: "ended" });
      }
    });
    await s.me.mutation(api.copyPhotos.remove, { copyId, side: "front" });
  });
});

describe("a full batch", () => {
  // Every card live everywhere, each in a variant of its own.
  test("100 lines of 100 live cards in 100 variants fit one transaction with every photo handed on", async () => {
    expect(MAX_REMOVE_BATCH).toBe(100);
    const s = await setup({ transactionLimits: true });
    const template = (await s.t.run(async (ctx) => ctx.db.get(s.card)))!;
    const made: Array<{ cardId: CardId; copyId: CopyId }> = [];
    // Seeded in small transactions: the limits are on for every one.
    const variants: Array<Id<"selectorOptions">> = [];
    for (let start = 0; start < MAX_REMOVE_BATCH; start += 50) {
      variants.push(
        ...(await s.t.run(async (ctx) => {
          const { _id, _creationTime, ...row } = (await ctx.db.get(s.fx.futureStarsId))!;
          const out: Array<Id<"selectorOptions">> = [];
          for (let i = start; i < start + 50; i += 1) {
            const variantId = await ctx.db.insert("selectorOptions", { ...row, value: `Insert ${i}`, children: [] });
            await ctx.db.insert("variantCommonPrices", { ownerId: OWNER, variantId, priceCents: 25, lastUpdated: 0 });
            await ctx.db.insert("marketplaceListingSyncs", {
              ownerId: OWNER,
              variantId,
              platform: "bsc",
              status: "idle",
              lastSuccessAt: 1,
              problems: [],
              conditionsPushed: [],
              lastUpdated: 0,
            });
            out.push(variantId);
          }
          return out;
        })),
      );
    }
    for (let start = 0; start < MAX_REMOVE_BATCH; start += 50) {
      made.push(
        ...(await s.t.run(async (ctx) => {
          const out: Array<{ cardId: CardId; copyId: CopyId }> = [];
          for (let i = start; i < start + 50; i += 1) {
            const { _id, _creationTime, ...card } = template;
            const cardId = await ctx.db.insert("cardChecklist", {
              ...card,
              selectorOptionId: variants[i],
              cardNumber: `B-${i}`,
              platformData: { bsc: { ref: `bsc-b-${i}`, src: "b0" } },
            });
            // Two boxed lines, one priced and photographed; it is removed, and its
            // photo is handed to the one left.
            const line = {
              ownerId: OWNER,
              cardId,
              variantId: variants[i],
              setId: s.fx.setId,
              quantity: 1,
              condition: "Near Mint" as const,
              homeId: s.box,
              lastUpdated: 0,
            };
            const copyId = await ctx.db.insert("collectionCopies", { ...line, minPriceCents: 2500, hasPhotos: true });
            await ctx.db.insert("collectionCopies", line);
            await ctx.db.insert("collectionCopyPhotos", {
              ownerId: OWNER,
              copyId,
              side: "front",
              token: `batch-${i}`,
              contentType: "image/jpeg",
              imageBytes: 1,
              thumbBytes: 1,
              status: "live",
              since: 0,
            });
            await ctx.db.insert("myslabsListingLinks", {
              ownerId: OWNER,
              cardId,
              listingKey: "R-A",
              target: { kind: "raw", condition: "A" } as never,
              sku: `NB3-${i}`,
              status: "live",
              lastUpdated: 0,
            });
            await ctx.db.insert("marketplaceListingLinks", {
              ownerId: OWNER,
              platform: "ebay",
              cardId,
              conditionCode: "NM",
              sku: `NB2-${i}`,
              status: "live",
              lastUpdated: 0,
            });
            out.push({ cardId, copyId });
          }
          return out;
        })),
      );
    }
    await live(s, { bsc: true });
    const copyIds = made.map((m) => m.copyId);

    const data = await refusal(s.me.mutation(api.collection.removeCopies, { copyIds }));
    expect(why(data)).toEqual(["myslabs:noPrice:100"]);

    await s.me.mutation(api.collection.removeCopies, { copyIds, takeDown: ["myslabs"] });
    const left = await s.t.run(async (ctx) => await ctx.db.query("collectionCopies").collect());
    expect(left.filter((row) => row.hasPhotos === true)).toHaveLength(MAX_REMOVE_BATCH);

    await expect(
      s.me.mutation(api.collection.removeCopies, { copyIds: [...copyIds, ...copyIds.slice(0, 1)] }),
    ).rejects.toThrow("more than 100 lines at once");
  }, 60_000);
});

// NEO-979: a raw 1/1 or numbered copy is its own listing, so the question is
// about that listing, whatever else of the card is up.
describe("a distinct copy's own listing", () => {
  const printRun = (s: S, run: number) =>
    s.t.run(async (ctx) => {
      await ctx.db.patch(s.card, { printRun: run } as never);
    });
  /** The copy's own eBay and MySlabs listings, as the drains leave them. */
  async function liveOwn(s: S, copyId: CopyId) {
    await s.t.run(async (ctx) => {
      await ctx.db.insert("marketplaceListingLinks", {
        ownerId: OWNER,
        platform: "ebay",
        cardId: s.card,
        conditionCode: "NM",
        sku: `NB3-${copyId}-NM`,
        copyId,
        status: "live",
        lastUpdated: 0,
      });
      await ctx.db.insert("myslabsListingLinks", {
        ownerId: OWNER,
        cardId: s.card,
        listingKey: `R-A-${copyId}`,
        target: { kind: "raw", condition: "A" } as never,
        sku: `NB3-${s.card}-R-A-${copyId}`,
        copyId,
        status: "live",
        lastUpdated: 0,
      });
      for (const row of await ctx.db.query("listingOutbox").collect()) await ctx.db.delete(row._id);
    });
  }

  test("its photo removed asks, though an ordinary copy still lists", async () => {
    const s = await setup();
    await printRun(s, 50);
    await addShown(s);
    const numbered = await addShown(s, { serialNumber: "12/50" });
    await live(s, { ebay: ["NM"], myslabs: ["R-A"] });
    await liveOwn(s, numbered);
    const before = await world(s);

    const data = await refusal(s.me.mutation(api.copyPhotos.remove, { copyId: numbered, side: "front" }));

    expect(why(data)).toEqual(["ebay:noPhoto:1", "myslabs:noPhoto:1"]);
    expect(await world(s)).toEqual(before);
  });

  test("an unnumbered 1/1 graded asks about eBay, though the other 1/1 still lists", async () => {
    const s = await setup();
    await printRun(s, 1);
    const first = await addShown(s);
    const second = await addShown(s);
    await liveOwn(s, first);
    await liveOwn(s, second);

    const data = await refusal(update(s, second, { grading: { grader: "PSA", grade: "10" }, condition: undefined }));

    expect(why(data)).toEqual(["ebay:graded:1"]);
  });

  test("a binder copy's photo is not one it can fall back on", async () => {
    const s = await setup();
    await printRun(s, 1);
    const boxed = await addShown(s);
    await addShown(s, { homeId: s.binder });
    await liveOwn(s, boxed);

    const data = await refusal(s.me.mutation(api.copyPhotos.remove, { copyId: boxed, side: "front" }));

    expect(why(data)).toEqual(["ebay:noPhoto:1", "myslabs:noPhoto:1"]);
  });

  test("a serial number typed on a listed plain copy that keeps its photo and price: no question", async () => {
    const s = await setup();
    await printRun(s, 50);
    const copyId = await addShown(s);
    await live(s, { ebay: ["NM"], myslabs: ["R-A"] });

    await update(s, copyId, { serialNumber: "12/50" });

    expect((await copyRow(s, copyId))?.serialNumber).toBe("12/50");
  });
});

const imageKey = (token: string) => copyPhotoObjectKey(token, "image", "image/jpeg");

// NEO-973 + NEO-979: the question is about the listings the drains would really
// hand out, a borrowed photo and a legacy card listing included.
describe("a card listing beside distinct copies", () => {
  const printRun = (s: S, run: number) =>
    s.t.run(async (ctx) => {
      await ctx.db.patch(s.card, { printRun: run } as never);
    });
  /** A live eBay listing and MySlabs slab of the card made before any copy owned one. */
  async function legacy(
    s: S,
    over: { pictured?: string; quantity?: number; photoCopyId?: CopyId; slabPhotoCopyId?: CopyId } = {},
  ) {
    await s.t.run(async (ctx) => {
      await ctx.db.insert("marketplaceListingLinks", {
        ownerId: OWNER,
        platform: "ebay",
        cardId: s.card,
        conditionCode: "NM",
        sku: `NB2-${s.card}-NM`,
        status: "live",
        ...(over.photoCopyId ? { photoCopyId: over.photoCopyId } : {}),
        ...(over.pictured ? { images: [{ url: "https://i.ebayimg.com/x.jpg", photoToken: imageKey(over.pictured) }] } : {}),
        ...(over.quantity !== undefined
          ? {
              pushed: {
                quantity: over.quantity,
                priceCents: 2500,
                fulfillmentPolicyId: "F",
                paymentPolicyId: "P",
                returnPolicyId: "R",
                bestOffer: false,
                contentHash: "h",
              },
            }
          : {}),
        lastUpdated: 0,
      });
      await ctx.db.insert("myslabsListingLinks", {
        ownerId: OWNER,
        cardId: s.card,
        listingKey: "R-A",
        target: { kind: "raw", condition: "A" } as never,
        sku: `NB3-${s.card}-R-A`,
        status: "live",
        ...(over.slabPhotoCopyId ? { photoCopyId: over.slabPhotoCopyId } : {}),
        lastUpdated: 0,
      });
      for (const row of await ctx.db.query("listingOutbox").collect()) await ctx.db.delete(row._id);
    });
  }

  test("a distinct copy moved in beside a listing showing a borrowed photo asks nothing", async () => {
    const s = await setup();
    await printRun(s, 50);
    const lender = await addShown(s, { homeId: s.binder });
    await add(s);
    const serial = await addShown(s, { homeId: s.binder, serialNumber: "12/50", minPriceCents: undefined });
    await legacy(s, { photoCopyId: lender, slabPhotoCopyId: lender });

    await s.me.mutation(api.collection.moveCopy, { copyId: serial, toHomeId: s.box, quantity: 1 });

    expect((await copyRow(s, serial))?.homeId).toBe(s.box);
  });

  test("removing the last ordinary copy beside an unpriced serial copy asks nothing", async () => {
    const s = await setup();
    await printRun(s, 50);
    const plain = await addShown(s);
    await addShown(s, { serialNumber: "12/50", minPriceCents: undefined });
    await legacy(s);

    await s.me.mutation(api.collection.removeCopy, { copyId: plain });

    expect(await copyRow(s, plain)).toBeNull();
  });

  test("unclaimed, no recorded photo copy, two 1/1s: removing the pictured copy's photo asks", async () => {
    const s = await setup();
    await printRun(s, 1);
    await addShown(s);
    const b = await add(s);
    const { token } = await photograph(s, b);
    await legacy(s, { pictured: token, quantity: 2 });
    const before = await world(s);

    const data = await refusal(s.me.mutation(api.copyPhotos.remove, { copyId: b, side: "front" }));

    expect(why(data)).toContain("ebay:noPhoto:1");
    expect(await world(s)).toEqual(before);
  });

  test("removing the one side an unclaimed listing pictures asks, though the copy keeps its other side", async () => {
    const s = await setup();
    await printRun(s, 50);
    const serial = await addShown(s, { serialNumber: "12/50" });
    const { token } = await photograph(s, serial, "back");
    await add(s);
    // Up at two, so the back picture alone says it is the serial copy's.
    await legacy(s, { pictured: token, quantity: 2 });
    const before = await world(s);

    const data = await refusal(s.me.mutation(api.copyPhotos.remove, { copyId: serial, side: "back" }));

    expect(why(data)).toEqual(["ebay:noPhoto:1"]);
    expect(await world(s)).toEqual(before);
  });

  test("after the writes a side a write replaced no longer pictures the copy", async () => {
    const s = await setup();
    await printRun(s, 50);
    const serial = await addShown(s, { serialNumber: "12/50" });
    const { token, photoId } = await photograph(s, serial, "back");
    await add(s);
    await legacy(s, { pictured: token, quantity: 2 });

    const write = s.t.run(async (ctx) => {
      const watch = await watchListings(ctx, OWNER, [s.card], undefined);
      await ctx.db.patch(photoId, { status: "replaced" });
      await refuseTakeDown(watch);
    });

    expect(why(await refusal(write))).toEqual(["ebay:noPhoto:1"]);
  });

  /** Two copies of a 1/1: the slab goes to the older (`a`), the eBay listing pictures the newer (`b`). */
  async function twoOneOfOnes() {
    const s = await setup();
    await printRun(s, 1);
    const a = await addShown(s, { acquiredOn: "2025-01-01" });
    const b = await add(s, { acquiredOn: "2026-01-01" });
    const { token } = await photograph(s, b);
    await legacy(s, { pictured: token, quantity: 1 });
    return { s, a, b };
  }

  test("two 1/1s under one legacy listing: removing the pictured copy's photo refuses for eBay, nothing saved", async () => {
    const { s, b } = await twoOneOfOnes();
    const before = await world(s);

    const data = await refusal(s.me.mutation(api.copyPhotos.remove, { copyId: b, side: "front" }));

    expect(why(data)).toEqual(["ebay:noPhoto:1"]);
    expect(await world(s)).toEqual(before);
  });

  test("removing the slab's copy's photo refuses for MySlabs only", async () => {
    const { s, a } = await twoOneOfOnes();
    const before = await world(s);

    const data = await refusal(s.me.mutation(api.copyPhotos.remove, { copyId: a, side: "front" }));

    expect(why(data)).toEqual(["myslabs:noPhoto:1"]);
    expect(await world(s)).toEqual(before);
  });

  test("removing the slab's copy's price doesn't ask about the other copy's eBay listing", async () => {
    const { s, a } = await twoOneOfOnes();

    const data = await refusal(update(s, a, { minPriceCents: undefined, acquiredOn: "2025-01-01" }));

    expect(why(data)).toEqual(["myslabs:noPrice:1"]);
  });

  /** A 12/50 listed on eBay by itself (`NB3-`). */
  async function liveOwnEbay(s: S, copyId: CopyId) {
    await s.t.run(async (ctx) => {
      await ctx.db.insert("marketplaceListingLinks", {
        ownerId: OWNER,
        platform: "ebay",
        cardId: s.card,
        conditionCode: "NM",
        sku: `NB3-${copyId}-NM`,
        copyId,
        status: "live",
        lastUpdated: 0,
      });
      for (const row of await ctx.db.query("listingOutbox").collect()) await ctx.db.delete(row._id);
    });
  }
  const change = (s: S, copyId: CopyId) => s.me.mutation(api.copyVersion.changeVersion, { copyId, cardId: s.card2 });

  test("a version change of a listed serial copy: its listing follows it, so a card with no league asks nothing", async () => {
    const s = await setup();
    await printRun(s, 50);
    const copyId = await addShown(s, { serialNumber: "12/50" });
    await s.t.run(async (ctx) => {
      const leagueId = await ctx.db.insert("leagues", {
        name: "Major League Baseball",
        nameNormalized: "major league baseball",
        sportId: s.fx.sportId,
        level: "major",
        lastUpdated: 0,
      });
      await ctx.db.patch(s.card, { leagueId });
    });
    await liveOwnEbay(s, copyId);

    await change(s, copyId);

    expect((await copyRow(s, copyId))?.cardId).toBe(s.card2);
  });

  test("a version change of a listed serial copy to a card whose title is too long asks", async () => {
    const s = await setup();
    await printRun(s, 50);
    const copyId = await addShown(s, { serialNumber: "12/50" });
    await s.t.run(async (ctx) => ctx.db.patch(s.card2, { listingTitle: "T".repeat(81) }));
    await liveOwnEbay(s, copyId);

    const data = await refusal(change(s, copyId));

    expect(why(data)).toEqual(["ebay:titleTooLong:1"]);
  });

  test("a serial typed on a listed copy whose title only fits without it asks titleTooLong", async () => {
    const s = await setup();
    await printRun(s, 50);
    const first = await addShown(s, { serialNumber: "1/50" });
    // With its label the title fits (75); with the serial too it does not (81).
    const plain = await addShown(s, { listingLabel: "gold" });
    await s.t.run(async (ctx) => ctx.db.patch(s.card, { listingTitle: "T".repeat(70) }));
    await liveOwnEbay(s, first);
    // The card's own listing belongs to the first serial copy, so the plain one is up under NB4.
    await s.t.run(async (ctx) => {
      for (const [sku, copyId] of [
        [`NB2-${s.card}-NM`, first],
        [`NB4-${s.card}-NM`, undefined],
      ] as const) {
        await ctx.db.insert("marketplaceListingLinks", {
          ownerId: OWNER,
          platform: "ebay",
          cardId: s.card,
          conditionCode: "NM",
          sku,
          ...(copyId ? { copyId } : {}),
          status: "live",
          lastUpdated: 0,
        });
      }
    });
    const before = await world(s);

    const data = await refusal(update(s, plain, { serialNumber: "12/50", listingLabel: "gold" }));

    expect(why(data)).toEqual(["ebay:titleTooLong:1"]);
    expect(await world(s)).toEqual(before);
  });

  test("a minimum raised over a serial copy's slab, the ordinary one above it: one listing", async () => {
    const s = await setup();
    await printRun(s, 50);
    await addShown(s, { minPriceCents: 9000 });
    const serial = await addShown(s, { serialNumber: "12/50", minPriceCents: 1500 });
    await live(s, { myslabs: ["R-A"] });
    await s.t.run(async (ctx) => {
      await ctx.db.insert("myslabsListingLinks", {
        ownerId: OWNER,
        cardId: s.card,
        listingKey: `R-A-${serial}`,
        target: { kind: "raw", condition: "A" } as never,
        sku: `NB3-${s.card}-R-A-${serial}`,
        copyId: serial,
        status: "live",
        lastUpdated: 0,
      });
    });

    const data = await refusal(s.me.mutation(api.myslabsConnect.setMinimum, { cents: 2000 }));

    expect(data.reasons).toEqual([
      { platform: "myslabs", reason: "belowMinimum", count: 1, minimumCents: 2000, capped: false },
    ]);
  });
});

// The hand-out reads each distinct copy's photos; it must never run the
// transaction out of reads, and never skip them either.
describe("the cost of the hand-out", () => {
  const TOO_MANY = "That's too many cards to check at once. Try fewer at a time.";

  test("with no room left to read a copy's photos the write is refused in NB's words, and nothing is saved", async () => {
    const s = await setup({ transactionLimits: { databaseQueries: 500 } });
    await s.t.run(async (ctx) => ctx.db.patch(s.card, { printRun: 1 } as never));
    const a = await addShown(s);
    await addShown(s);
    await live(s, { ebay: ["NM"] });
    const before = await world(s);

    const error = await s.me.mutation(api.copyPhotos.remove, { copyId: a, side: "front" }).then(
      () => null,
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(ConvexError);
    const data = (error as ConvexError<string | object>).data;
    expect(typeof data === "string" ? JSON.parse(data) : data).toEqual({ code: "COLLECTION_LIMIT", message: TOO_MANY });
    expect(await world(s)).toEqual(before);
  });

  test("before the writes a per-copy read leaves 1,500 database calls for them and the reads after", async () => {
    // Too few to start: the same batch would pass with only the 500 the walks leave.
    const s = await setup({ transactionLimits: { databaseQueries: 1500 } });
    await s.t.run(async (ctx) => ctx.db.patch(s.card, { printRun: 1 } as never));
    const a = await addShown(s);
    await addShown(s);
    await live(s, { ebay: ["NM"] });
    const before = await world(s);

    const error = await s.me.mutation(api.copyPhotos.remove, { copyId: a, side: "front" }).then(
      () => null,
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(ConvexError);
    const data = (error as ConvexError<string | object>).data;
    expect(typeof data === "string" ? JSON.parse(data) : data).toEqual({ code: "COLLECTION_LIMIT", message: TOO_MANY });
    expect(await world(s)).toEqual(before);
  });

  /** `count` cards, each with `lines` added to it: the fixture's two, then copies of the first. */
  async function cards(s: S, count: number): Promise<CardId[]> {
    const more = await s.t.run(async (ctx) => {
      const { _id, _creationTime, ...card } = (await ctx.db.get(s.card))!;
      const out: CardId[] = [];
      for (let i = 2; i < count; i += 1) {
        out.push(await ctx.db.insert("cardChecklist", { ...card, cardNumber: `X-${i}` }));
      }
      return out;
    });
    await priceEveryVariant(s.t, OWNER);
    return [s.card, s.card2, ...more];
  }

  /** Every index read `run` makes, as `table.index`. */
  const indexReads = (s: S, run: (ctx: MutationCtx) => Promise<unknown>) =>
    s.t.run(async (ctx) => {
      const seen: string[] = [];
      const query = ctx.db.query.bind(ctx.db);
      (ctx.db as { query: unknown }).query = (table: never) => {
        const builder = query(table) as unknown as { withIndex: (...args: unknown[]) => unknown };
        const withIndex = builder.withIndex.bind(builder);
        builder.withIndex = (...args: unknown[]) => {
          seen.push(`${table}.${args[0]}`);
          return withIndex(...args);
        };
        return builder;
      };
      await run(ctx as unknown as MutationCtx);
      return seen;
    });

  test("after the writes a line with no photo has none read", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => ctx.db.patch(s.card, { printRun: 1 } as never));
    await addShown(s);
    await add(s);
    await live(s, { ebay: ["NM"] });

    // Judged twice: both copies as the card was, then only the photographed one.
    const reads = await indexReads(s, async (ctx) => refuseTakeDown(await watchListings(ctx, OWNER, [s.card], undefined)));

    expect(reads.filter((read) => read === "collectionCopyPhotos.by_copy_and_status")).toHaveLength(3);
  });

  test("a listing's pictured copy is looked up once, however often the listing is judged", async () => {
    const s = await setup();
    const ids = await cards(s, 4);
    for (const id of ids) {
      await s.t.run(async (ctx) => ctx.db.patch(id, { printRun: 1 } as never));
      const copyId = await addShown(s, {}, id);
      await s.t.run(async (ctx) => {
        const [shown] = await ctx.db
          .query("collectionCopyPhotos")
          .withIndex("by_copy_and_status", (q) => q.eq("copyId", copyId))
          .collect();
        await ctx.db.insert("marketplaceListingLinks", {
          ownerId: OWNER,
          platform: "ebay",
          cardId: id,
          conditionCode: "NM",
          sku: `NB2-${id}-NM`,
          status: "live",
          images: [{ url: "https://i.ebayimg.com/x.jpg", photoToken: imageKey(shown.token) }],
          pushed: {
            quantity: 1,
            priceCents: 2500,
            fulfillmentPolicyId: "F",
            paymentPolicyId: "P",
            returnPolicyId: "R",
            bestOffer: false,
            contentHash: "h",
          },
          lastUpdated: 0,
        });
      });
    }

    // Judged twice: as the cards were, and after a write that changed nothing.
    const reads = await indexReads(s, async (ctx) => refuseTakeDown(await watchListings(ctx, OWNER, ids, undefined)));

    expect(reads.filter((read) => read === "collectionCopyPhotos.by_token")).toHaveLength(ids.length);
  });

  test("100 lines of 100 cards with six numbered copies each, every listing unclaimed: saved, never a read error", async () => {
    // A full batch with several copies to hand out per card still fits one transaction.
    const NUMBERED = 6;
    const s = await setup({ transactionLimits: true });
    const [template, variant] = await s.t.run(async (ctx) => {
      const card = (await ctx.db.get(s.card))!;
      return [card, (await ctx.db.get(card.selectorOptionId))!] as const;
    });
    const removed: CopyId[] = [];
    for (let start = 0; start < MAX_REMOVE_BATCH; start += 25) {
      removed.push(
        ...(await s.t.run(async (ctx) => {
          const out: CopyId[] = [];
          for (let i = start; i < start + 25; i += 1) {
            const { _id: _variantId, _creationTime: _variantAt, ...row } = variant;
            const variantId = await ctx.db.insert("selectorOptions", row);
            const { _id, _creationTime, ...card } = template;
            const cardId = await ctx.db.insert("cardChecklist", {
              ...card,
              selectorOptionId: variantId,
              cardNumber: `N-${i}`,
              printRun: 50,
              platformData: { bsc: { ref: `bsc-n-${i}`, src: "b0" } },
            });
            const copies: CopyId[] = [];
            for (let n = 0; n < NUMBERED; n += 1) {
              const copyId = await ctx.db.insert("collectionCopies", {
                ownerId: OWNER,
                cardId,
                variantId,
                setId: s.fx.setId,
                quantity: 1,
                condition: "Near Mint",
                homeId: s.box,
                serialNumber: `${n + 1}/50`,
                minPriceCents: 2500,
                hasPhotos: true,
                lastUpdated: 0,
              });
              copies.push(copyId);
              await ctx.db.insert("collectionCopyPhotos", {
                ownerId: OWNER,
                copyId,
                side: "front",
                token: `cost${i}n${n}`,
                contentType: "image/jpeg",
                imageBytes: 1,
                thumbBytes: 1,
                status: "live",
                since: 0,
              });
            }
            await ctx.db.insert("marketplaceListingLinks", {
              ownerId: OWNER,
              platform: "ebay",
              cardId,
              conditionCode: "NM",
              sku: `NB2-${cardId}-NM`,
              status: "live",
              images: [{ url: "https://i.ebayimg.com/x.jpg", photoToken: imageKey(`cost${i}n0`) }],
              pushed: {
                quantity: 1,
                priceCents: 2500,
                fulfillmentPolicyId: "F",
                paymentPolicyId: "P",
                returnPolicyId: "R",
                bestOffer: false,
                contentHash: "h",
              },
              lastUpdated: 0,
            });
            await ctx.db.insert("myslabsListingLinks", {
              ownerId: OWNER,
              cardId,
              listingKey: "R-A",
              target: { kind: "raw", condition: "A" } as never,
              sku: `NB3-${cardId}-R-A`,
              status: "live",
              lastUpdated: 0,
            });
            out.push(copies[0]);
          }
          return out;
        })),
      );
    }

    const error = await s.me.mutation(api.collection.removeCopies, { copyIds: removed }).then(
      () => null,
      (e: unknown) => e,
    );

    expect(error).toBeNull();
  }, 60_000);
});

// `UNCHECKED_EBAY_SKUS` skips the id check a real SKU gets: only the take-down
// check, which never sends one, may use it.
describe("who may build an unchecked eBay SKU", () => {
  test("only the take-down check imports UNCHECKED_EBAY_SKUS", () => {
    const root = join(__dirname, "..");
    const sources = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        if (entry.name === "node_modules" || entry.name === "_generated") return [];
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return sources(path);
        return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
      });
    const users = ["app", "components", "convex", "lib", "src"]
      .flatMap((dir) => sources(join(root, dir)))
      .filter((path) => /\bUNCHECKED_EBAY_SKUS\b/.test(readFileSync(path, "utf8")))
      .map((path) => relative(root, path))
      .sort();

    // The definition, then the two halves of the take-down check.
    expect(users).toEqual(["convex/lib/ebayListing.ts", "convex/lib/listingTakeDown.ts", "convex/listingTakeDown.ts"]);
  });
});
