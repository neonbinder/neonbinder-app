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
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { LISTING_COMES_DOWN, type ListingComesDownData } from "./lib/listingTakeDown";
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

async function setup(options: { transactionLimits?: boolean } = {}) {
  vi.stubEnv("CONVEX_SITE_URL", "https://example.convex.site");
  const t = convexTest({ schema, modules, ...(options.transactionLimits ? { transactionLimits: true } : {}) });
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
      "eBay and MySlabs listings need a photo, and this is the last one. The listings come down on the next sync.",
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
    expect(data.message).toBe("MySlabs listings need a photo, and this is the last one. The listing comes down on the next sync.");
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
      "NeonBinder can't list this graded card on BuySportsCards and eBay. The listings come down on the next sync.",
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
    expect(data.message).toBe("MySlabs listings need a price, and this leaves none. The listing comes down on the next sync.");
    expect(await world(s)).toEqual(before);
  });

  test("with no common price, clearing it takes eBay and BSC down too", async () => {
    const s = await setup();
    const copyId = await addShown(s);
    await s.t.run(async (ctx) => {
      for (const row of await ctx.db.query("variantCommonPrices").collect()) await ctx.db.delete(row._id);
    });
    await live(s, { ebay: ["NM"], bsc: true });
    const data = await refusal(update(s, copyId, { minPriceCents: undefined }));
    expect(why(data)).toEqual(["bsc:noPrice:1", "ebay:noPrice:1"]);
  });

  test("lowered under the MySlabs minimum: refused with the minimum", async () => {
    const s = await setup();
    const copyId = await addShown(s);
    await live(s, { myslabs: ["R-A"] });
    const data = await refusal(update(s, copyId, { minPriceCents: 500 }));
    expect(why(data)).toEqual(["myslabs:belowMinimum:1"]);
    expect(data.message).toBe("That price is under your MySlabs minimum of $10.00. The listing comes down on the next sync.");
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
    expect(data.message).toBe("This card isn't linked to BuySportsCards yet. The listing comes down on the next sync.");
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
  });

  test("the new card has no year", async () => {
    const s = await setup();
    const copyId = await addShown(s);
    await s.t.run(async (ctx) => ctx.db.patch(s.card2, { features: {} }));
    await live(s, { myslabs: ["R-A"] });
    const data = await refusal(change(s, copyId));
    expect(why(data)).toEqual(["myslabs:noYear:1"]);
  });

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

  test("BSC: a change already queued, or a set whose last run failed, is not listed: no question", async () => {
    const s = await setup();
    const copyId = await addShown(s);
    await live(s, { bsc: true });
    await s.t.run(async (ctx) => {
      for (const row of await ctx.db.query("marketplaceListingSyncs").collect()) {
        await ctx.db.patch(row._id, { status: "error" });
      }
    });
    await update(s, copyId, { grading: { grader: "PSA", grade: "10" }, condition: undefined });

    const other = await addShown(s);
    await s.t.run(async (ctx) => {
      for (const row of await ctx.db.query("marketplaceListingSyncs").collect()) {
        await ctx.db.patch(row._id, { status: "idle" });
      }
    });
    // The add above left its own change queued.
    expect((await world(s)).outbox.length).toBeGreaterThan(0);
    await update(s, other, { grading: { grader: "PSA", grade: "10" }, condition: undefined });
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
  test("200 lines of 200 live cards in 200 variants fit one transaction, asked and confirmed", async () => {
    const s = await setup({ transactionLimits: true });
    const template = (await s.t.run(async (ctx) => ctx.db.get(s.card)))!;
    const made: Array<{ cardId: CardId; copyId: CopyId }> = [];
    // Seeded in small transactions: the limits are on for every one.
    const variants: Array<Id<"selectorOptions">> = [];
    for (let start = 0; start < 200; start += 50) {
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
    for (let start = 0; start < 200; start += 50) {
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
            // Two boxed lines, one priced; the priced one is removed.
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
            const kept = await ctx.db.insert("collectionCopies", { ...line, hasPhotos: true });
            for (const owner of [copyId, kept]) {
              await ctx.db.insert("collectionCopyPhotos", {
                ownerId: OWNER,
                copyId: owner,
                side: "front",
                token: `batch-${i}-${owner}`,
                contentType: "image/jpeg",
                imageBytes: 1,
                thumbBytes: 1,
                status: "live",
                since: 0,
              });
            }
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
    expect(why(data)).toEqual(["myslabs:noPrice:200"]);

    await s.me.mutation(api.collection.removeCopies, { copyIds, takeDown: ["myslabs"] });
  }, 60_000);
});
