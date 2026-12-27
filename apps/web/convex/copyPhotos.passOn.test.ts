/**
 * NEO-973, part 2 — when a photographed copy sells or is removed, its photos go
 * to a remaining boxed copy of the same card in the same condition, if no other
 * copy can supply one (`copyPhotos.passPhotosOn`, from
 * `collection.applyCopyChanges`). The departed line keeps its own rows (the
 * Pick List, the Undo), the new rows share their files, and the Undo of a
 * removal takes them back.
 *
 * R2 is not reached: uploads are driven by their database halves, and "the
 * file is deleted" is read off the scheduled `deleteObjects` calls.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { commitEditedPhoto, copyPhotoObjectKey, ownerPhotoUrlsByCopyId, PHOTO_HOLD_MS, reserveEditPhoto } from "./copyPhotos";
import { buildListingSku } from "./lib/listingSku";
import { foldEbayTargets } from "./lib/ebayListing";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { priceEveryVariant } from "../lib/testing/common-prices";
import { cancelScheduled } from "../lib/testing/drain-scheduled";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

/** See `listingDrain.test.ts`: convex-test ids carry no Convex checksum. */
vi.mock("./lib/listingSku", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/listingSku")>();
  const byCode = new Map(Object.entries(actual.BSC_CONDITION_SKU_CODE).map(([c, code]) => [code, c]));
  return {
    ...actual,
    buildListingSku: (p: { cardId: string; bscCondition: keyof typeof actual.BSC_CONDITION_SKU_CODE; boxId: string }) =>
      `NB1-${p.cardId}-${actual.BSC_CONDITION_SKU_CODE[p.bscCondition]}-${p.boxId}`,
    parseListingSku: (sku: string | null | undefined) => {
      const m = typeof sku === "string" ? /^NB1-([0-9A-Za-z]+)-([A-Z]{2,5})-([0-9A-Za-z]+)$/.exec(sku) : null;
      const bscCondition = m ? byCode.get(m[2]) : undefined;
      return m && bscCondition ? { cardId: m[1], bscCondition, boxId: m[3] } : null;
    },
  };
});

/** convex-test ids are not real Convex ids, which the eBay SKU checks. */
vi.mock("./lib/convexIdCodec", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lib/convexIdCodec")>()),
  tableNumberOf: () => 1,
}));

const OWNER = "collector_pass_on_001";
const ME = { subject: OWNER };

let instances: Array<ReturnType<typeof convexTest>> = [];
afterEach(async () => {
  vi.useRealTimers();
  const settle = instances;
  instances = [];
  for (const t of settle) await cancelScheduled(t);
});

async function setup() {
  vi.stubEnv("CONVEX_SITE_URL", "https://example.convex.site");
  const t = convexTest(schema, modules);
  instances.push(t);
  const fx = await seedCollectionCatalog(t);
  const me = t.withIdentity(ME);
  await me.mutation(api.collectionContainers.ensureSystem, {});
  const make = async (kind: "box" | "binder", name: string) =>
    (await me.mutation(api.collectionContainers.create, { kind, name })).containerId;
  const box = await make("box", "Box A");
  const box2 = await make("box", "Box B");
  const binder = await make("binder", "Binder");
  await priceEveryVariant(t, OWNER);
  await t.run(async (ctx) => {
    await ctx.db.patch(fx.gooden1, { platformData: { bsc: { ref: "bsc-1", src: "b0" } } } as never);
    await ctx.db.insert("marketplaceListingStates", {
      ownerId: OWNER,
      platform: "bsc",
      listingStartedAt: 1,
      lastUpdated: 0,
    });
    await ctx.db.insert("userProfiles", {
      userId: OWNER,
      siteCredentials: [{ site: "buysportscards", hasCredentials: true }],
    } as never);
  });
  return { t, me, fx, box, box2, binder, cardId: fx.gooden1 };
}
type S = Awaited<ReturnType<typeof setup>>;
type CopyId = Id<"collectionCopies">;

/** A line of its own; `day` makes it older or newer than the others. */
async function add(s: S, details: Record<string, unknown> & { day?: string }): Promise<CopyId> {
  const { day, ...rest } = details;
  const { copyId } = await s.me.mutation(api.collection.addLineItem, {
    cardId: s.cardId,
    details: {
      quantity: 1,
      condition: "Near Mint",
      homeId: s.box,
      ...(day ? { acquiredOn: day } : {}),
      ...rest,
    } as never,
    keepsOwnLine: true,
  });
  return copyId;
}

/** Steps 1 and 3 of an upload, without R2 in between. */
async function photograph(s: S, copyId: CopyId, side: "front" | "back" = "front", source?: "intake") {
  const { photoId, token } = await s.t.mutation(internal.copyPhotos.reserveUpload, {
    ownerId: OWNER,
    copyId,
    side,
    contentType: "image/jpeg",
    imageBytes: 300_000,
    thumbBytes: 20_000,
    ...(source ? { source } : {}),
  });
  await s.t.mutation(internal.copyPhotos.commitUpload, { ownerId: OWNER, photoId });
  return { photoId, token };
}

const rows = (s: S) => s.t.run(async (ctx) => await ctx.db.query("collectionCopyPhotos").collect());
const liveOf = async (s: S, copyId: CopyId) =>
  (await rows(s))
    .filter((r) => r.copyId === copyId && r.status === "live")
    .map((r) => ({ side: r.side, token: r.token, source: r.source }))
    .sort((a, b) => b.side.localeCompare(a.side));
const copy = (s: S, id: CopyId) => s.t.run(async (ctx) => await ctx.db.get(id));
const outbox = (s: S) => s.t.run(async (ctx) => await ctx.db.query("listingOutbox").collect());
const clearOutbox = (s: S) =>
  s.t.run(async (ctx) => {
    for (const row of await ctx.db.query("listingOutbox").collect()) await ctx.db.delete(row._id);
  });
/** Every object key a row delete asked R2 to remove. */
const deletedKeys = (s: S) =>
  s.t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect())
      .filter((f) => f.name.includes("deleteObjects"))
      .flatMap((f) => (f.args[0] as { keys: string[] }).keys),
  );
const served = async (s: S, token: string) =>
  (await s.t.query(internal.copyPhotos.liveByToken, { token })) !== null;

/** A BSC sale of one Near Mint copy, recorded and applied. */
async function sell(s: S, quantity = 1, orderId = "order-1") {
  const r = await s.t.mutation(internal.listingSales.recordOrder, {
    ownerId: OWNER,
    platform: "bsc",
    order: {
      orderId,
      orderNo: orderId,
      orderDate: Date.now() + 1000,
      status: "READY_TO_SHIP",
      totals: { subtotalCents: 25 },
      items: [
        {
          platformCardId: "bsc-1",
          condition: "near_mint",
          quantity,
          priceCents: 25,
          sellerSku: buildListingSku({ cardId: s.cardId, bscCondition: "near_mint", boxId: s.box }),
          graded: false,
        },
      ],
    },
  });
  await s.t.mutation(internal.listingSales.applySaleItems, { ownerId: OWNER, saleId: r.saleId!, indexes: r.toApply });
}

/** The copy whose photos the listing shows, by the drain's own read and fold. */
async function listingPhotoCopy(s: S): Promise<CopyId | null | undefined> {
  const { copies } = await s.t.query(internal.listingDrain.variantCopiesPage, {
    ownerId: OWNER,
    setId: s.fx.setId,
    variantId: s.fx.baseId,
    cursor: null,
  });
  return foldEbayTargets({ copies, commonPriceCents: 100 }).targets[0]?.photoCopyId;
}

describe("a sale takes the photographed line (NEO-973)", () => {
  test("a photo an admin rejected as a stock photo stays rejected on the copy that takes it (NEO-976)", async () => {
    const s = await setup();
    const sold = await add(s, { day: "2026-01-01" });
    const left = await add(s, { day: "2026-02-01" });
    await photograph(s, sold, "front");
    await photograph(s, sold, "back");
    await s.t.run(async (ctx) => {
      const front = (await ctx.db.query("collectionCopyPhotos").collect()).find((r) => r.copyId === sold && r.side === "front");
      await ctx.db.patch(front!._id, { stockRejected: true });
    });

    await sell(s);

    const taken = await s.t.run(async (ctx) =>
      (await ctx.db.query("collectionCopyPhotos").collect()).filter((r) => r.copyId === left && r.status === "live"),
    );
    expect(taken.map((r) => [r.side, r.stockRejected]).sort()).toEqual([["back", undefined], ["front", true]]);
  });

  test("the boxed copy left shows the photos, the listing picks it, the Pick List keeps the sold copy's", async () => {
    const s = await setup();
    const sold = await add(s, { day: "2026-01-01" });
    const left = await add(s, { day: "2026-02-01" });
    const front = await photograph(s, sold, "front");
    const back = await photograph(s, sold, "back");
    await clearOutbox(s);

    await sell(s);

    expect(await copy(s, sold)).toBeNull();
    expect((await copy(s, left))?.hasPhotos).toBe(true);
    expect(await liveOf(s, left)).toEqual([
      { side: "front", token: front.token, source: "passedOn" },
      { side: "back", token: back.token, source: "passedOn" },
    ]);
    expect(await listingPhotoCopy(s)).toBe(left);
    const picked = await s.t.run(async (ctx) => await ownerPhotoUrlsByCopyId(ctx, OWNER, sold));
    expect(picked.front?.imageUrl).toContain(front.token);
    expect(picked.back?.imageUrl).toContain(back.token);
    const [shown] = await s.me.query(api.copyPhotos.photosOf, { copyIds: [left] });
    expect(shown.front?.imageUrl).toBe(picked.front?.imageUrl);
    // Queued, with no photo refresh: the picture is the same.
    const queued = await outbox(s);
    expect(queued.map((r) => r.platform)).toEqual(["bsc"]);
    expect(queued[0].refreshPhotos).toBeUndefined();
  });

  test.each([
    ["another condition", { condition: "Mint" }],
    ["a graded copy", { condition: undefined, grading: { grader: "PSA", grade: "10" } }],
    ["a binder copy (it lists nothing)", { home: "binder" }],
  ])("%s gets nothing", async (_name, other) => {
    const s = await setup();
    const sold = await add(s, { day: "2026-01-01" });
    const { home, ...details } = other as Record<string, unknown>;
    const left = await add(s, { day: "2026-02-01", ...details, ...(home ? { homeId: s.binder } : {}) });
    await photograph(s, sold);
    await sell(s);
    expect((await copy(s, left))?.hasPhotos).toBeUndefined();
    expect(await liveOf(s, left)).toEqual([]);
    expect((await rows(s)).map((r) => r.copyId)).toEqual([sold]);
  });

  test.each([
    ["a lender of that condition", "binder"],
    ["another boxed copy with photos", "box"],
  ] as const)("with %s left, nothing is passed on", async (_name, where) => {
    const s = await setup();
    const sold = await add(s, { day: "2026-01-01" });
    const plain = await add(s, { day: "2026-02-01" });
    const supplier = await add(s, { day: "2026-03-01", ...(where === "binder" ? { homeId: s.binder } : {}) });
    await photograph(s, sold);
    await photograph(s, supplier);
    await sell(s);
    expect((await copy(s, plain))?.hasPhotos).toBeUndefined();
    expect((await rows(s)).some((r) => r.source === "passedOn")).toBe(false);
  });

  test("no stock left in a box: nothing is passed on", async () => {
    const s = await setup();
    const sold = await add(s, {});
    await photograph(s, sold);
    await sell(s);
    expect((await rows(s)).map((r) => r.copyId)).toEqual([sold]);
  });

  test("the oldest copy left takes them, and they move on again when it sells", async () => {
    const s = await setup();
    const sold = await add(s, { day: "2026-01-01" });
    const newest = await add(s, { day: "2026-03-01" });
    const older = await add(s, { day: "2026-02-01" });
    const { token } = await photograph(s, sold);
    await sell(s);
    expect(await liveOf(s, older)).toHaveLength(1);
    expect(await liveOf(s, newest)).toHaveLength(0);
    await sell(s, 1, "order-2");
    expect(await liveOf(s, newest)).toEqual([{ side: "front", token, source: "passedOn" }]);
    expect(await served(s, token)).toBe(true);
  });

  test("one sale takes the photographed line and the next oldest: the third gets them", async () => {
    const s = await setup();
    const first = await add(s, { day: "2026-01-01" });
    const second = await add(s, { day: "2026-02-01" });
    const third = await add(s, { day: "2026-03-01" });
    await photograph(s, first);
    await sell(s, 2);
    expect(await copy(s, second)).toBeNull();
    expect(await liveOf(s, third)).toHaveLength(1);
    expect((await rows(s)).map((r) => r.copyId).sort()).toEqual([first, third].sort());
  });

  test("the photographed line itself, only part sold, keeps its photos to itself", async () => {
    const s = await setup();
    const stack = await add(s, { day: "2026-01-01" });
    const other = await add(s, { day: "2026-02-01" });
    await s.t.run(async (ctx) => await ctx.db.patch(stack, { quantity: 3 }));
    await photograph(s, stack);
    await sell(s);
    expect(await liveOf(s, other)).toEqual([]);
  });
});

describe("a stock photo rejected after its picture was passed on (NEO-976)", () => {
  /** The card's live stock photo, made from this copy photo. */
  const stockFrom = (s: S, photoId: Id<"collectionCopyPhotos">, copyId: CopyId) =>
    s.t.run(async (ctx) => {
      await ctx.db.insert("catalogCardPhotos", {
        cardId: s.cardId, side: "front", token: "c".repeat(32), contentType: "image/jpeg", imageBytes: 1, thumbBytes: 1,
        status: "live", since: Date.now(), source: "scan", addedBy: OWNER, sharedBy: OWNER, copyId, copyPhotoId: photoId, needsReview: true,
      });
    });
  const marks = async (s: S) => (await rows(s)).map((r) => [r.copyId, r.stockRejected]);
  const admin = (s: S) => s.t.withIdentity({ subject: "admin_pass_on_001", role: "admin" });

  test("the copy that took the picture is marked too, and the Undo clears both", async () => {
    const s = await setup();
    const donor = await add(s, {});
    const heir = await add(s, {});
    const { photoId } = await photograph(s, donor);
    await stockFrom(s, photoId, donor);
    await s.me.mutation(api.collection.removeCopy, { copyId: donor });

    const gone = await admin(s).mutation(api.catalogPhotos.remove, { cardId: s.cardId, side: "front" });
    expect(await marks(s)).toEqual([[donor, true], [heir, true]]);
    await admin(s).mutation(api.catalogPhotos.undoRemove, { photoId: gone!.photoId });
    expect(await marks(s)).toEqual([[donor, undefined], [heir, undefined]]);
  });

  test("rejected from the copy that took it, it stays rejected when the removal is undone", async () => {
    const s = await setup();
    const donor = await add(s, {});
    const heir = await add(s, {});
    await photograph(s, donor);
    const { removed } = await s.me.mutation(api.collection.removeCopy, { copyId: donor });
    const taken = (await rows(s)).find((r) => r.copyId === heir)!;
    await stockFrom(s, taken._id, heir);
    await admin(s).mutation(api.catalogPhotos.remove, { cardId: s.cardId, side: "front" });

    const { copyId } = await s.me.mutation(api.collection.restoreCopy, removed);
    expect(await marks(s)).toEqual([[copyId, true]]);
  });
});

describe("a removal, and its Undo (NEO-973)", () => {
  test("removeCopy passes them on; the Undo puts them back and takes them off", async () => {
    const s = await setup();
    const donor = await add(s, {});
    const heir = await add(s, {});
    const { token } = await photograph(s, donor);
    await clearOutbox(s);

    const { removed } = await s.me.mutation(api.collection.removeCopy, { copyId: donor });
    expect(await liveOf(s, heir)).toEqual([{ side: "front", token, source: "passedOn" }]);
    expect((await outbox(s))[0]?.refreshPhotos).toBeUndefined();
    await clearOutbox(s);

    const { copyId } = await s.me.mutation(api.collection.restoreCopy, removed);
    expect(await liveOf(s, copyId)).toEqual([{ side: "front", token, source: undefined }]);
    expect(await liveOf(s, heir)).toEqual([]);
    expect((await copy(s, heir))?.hasPhotos).toBeUndefined();
    expect(await rows(s)).toHaveLength(1);
    expect((await outbox(s)).length).toBeGreaterThan(0);
    expect(await deletedKeys(s)).toEqual([]);
    // A replay is still refused, and takes nothing with it.
    await expect(s.me.mutation(api.collection.restoreCopy, removed)).rejects.toThrow(/already back/);
  });

  test("a binder lender removed passes its photos to the boxed copy, and the Undo takes them back", async () => {
    const s = await setup();
    const lender = await add(s, { homeId: s.binder });
    const boxed = await add(s, {});
    const { token } = await photograph(s, lender);
    await clearOutbox(s);
    const { removed } = await s.me.mutation(api.collection.removeCopy, { copyId: lender });
    expect(await liveOf(s, boxed)).toEqual([{ side: "front", token, source: "passedOn" }]);
    expect(await outbox(s)).toHaveLength(1);
    await clearOutbox(s);
    await s.me.mutation(api.collection.restoreCopy, removed);
    expect(await liveOf(s, boxed)).toEqual([]);
    // The listing picks the lender again, so the card is queued.
    expect(await outbox(s)).toHaveLength(1);
  });

  test("removeCopies never hands them to a line also being removed", async () => {
    const s = await setup();
    const donor = await add(s, { day: "2026-01-01" });
    const alsoGone = await add(s, { day: "2026-02-01" });
    const heir = await add(s, { day: "2026-03-01" });
    const { token } = await photograph(s, donor);
    const { removed } = await s.me.mutation(api.collection.removeCopies, { copyIds: [donor, alsoGone] });
    expect(await liveOf(s, heir)).toEqual([{ side: "front", token, source: "passedOn" }]);
    expect((await rows(s)).some((r) => r.copyId === alsoGone)).toBe(false);
    for (const line of removed) await s.me.mutation(api.collection.restoreCopy, line);
    expect(await liveOf(s, heir)).toEqual([]);
    expect((await rows(s)).filter((r) => r.status === "live")).toHaveLength(1);
  });

  test("of two photographed lines gone at once, the one the listing showed gives its photos", async () => {
    const s = await setup();
    const lender = await add(s, { day: "2026-01-01", homeId: s.binder });
    const boxed = await add(s, { day: "2026-02-01" });
    const heir = await add(s, { day: "2026-03-01" });
    await photograph(s, lender);
    const shown = await photograph(s, boxed);
    await s.me.mutation(api.collection.removeCopies, { copyIds: [lender, boxed] });
    expect(await liveOf(s, heir)).toEqual([{ side: "front", token: shown.token, source: "passedOn" }]);
  });

  test("a box quick count taking the photographed line passes it on; Undo and redo follow", async () => {
    const s = await setup();
    // A quick count counts plain lines: the collector's default condition.
    const donor = await add(s, { condition: "Excellent" });
    const elsewhere = await add(s, { condition: "Excellent", homeId: s.box2 });
    const { token } = await photograph(s, donor);
    const count = await s.me.mutation(api.collectionInventory.setBoxQuantity, {
      cardId: s.cardId,
      boxId: s.box,
      quantity: 0,
    });
    expect(await liveOf(s, elsewhere)).toEqual([{ side: "front", token, source: "passedOn" }]);

    const undone = await s.me.mutation(api.collectionInventory.undoBoxQuantity, { inverse: count.inverse });
    expect(undone.after).toBe(1);
    expect(await liveOf(s, elsewhere)).toEqual([]);
    expect((await copy(s, elsewhere))?.hasPhotos).toBeUndefined();
    expect((await rows(s)).filter((r) => r.status === "live")).toHaveLength(1);

    await s.me.mutation(api.collectionInventory.undoBoxQuantity, { inverse: undone.inverse });
    expect(await liveOf(s, elsewhere)).toEqual([{ side: "front", token, source: "passedOn" }]);
  });

  test("Undo keeps what the collector has since added to the copy that took them", async () => {
    const s = await setup();
    const donor = await add(s, {});
    const heir = await add(s, {});
    await photograph(s, donor, "front");
    const { removed } = await s.me.mutation(api.collection.removeCopy, { copyId: donor });
    const own = await photograph(s, heir, "back");
    await s.me.mutation(api.collection.restoreCopy, removed);
    expect(await liveOf(s, heir)).toEqual([{ side: "back", token: own.token, source: undefined }]);
    expect((await copy(s, heir))?.hasPhotos).toBe(true);
  });

  test("Undo keeps a photo the collector put in the borrowed one's place", async () => {
    const s = await setup();
    const donor = await add(s, {});
    const heir = await add(s, {});
    await photograph(s, donor, "front");
    const { removed } = await s.me.mutation(api.collection.removeCopy, { copyId: donor });
    const own = await photograph(s, heir, "front");
    await s.me.mutation(api.collection.restoreCopy, removed);
    expect(await liveOf(s, heir)).toEqual([{ side: "front", token: own.token, source: undefined }]);
  });

  test("after the collector removes the borrowed photo, the Undo still brings the line back whole", async () => {
    const s = await setup();
    const donor = await add(s, {});
    const heir = await add(s, {});
    const { token } = await photograph(s, donor);
    const { removed } = await s.me.mutation(api.collection.removeCopy, { copyId: donor });
    await s.me.mutation(api.copyPhotos.remove, { copyId: heir, side: "front" });
    // The removed line's row still names the file.
    expect(await deletedKeys(s)).toEqual([]);
    const { copyId } = await s.me.mutation(api.collection.restoreCopy, removed);
    expect(await liveOf(s, copyId)).toHaveLength(1);
    expect(await liveOf(s, heir)).toEqual([]);
    expect(await served(s, token)).toBe(true);
  });

  test("two removals in a row, undone newest first, end where they began", async () => {
    const s = await setup();
    const first = await add(s, { day: "2026-01-01" });
    const second = await add(s, { day: "2026-02-01" });
    const third = await add(s, { day: "2026-03-01" });
    const { token } = await photograph(s, first);
    const a = await s.me.mutation(api.collection.removeCopy, { copyId: first });
    const b = await s.me.mutation(api.collection.removeCopy, { copyId: second });
    expect(await liveOf(s, third)).toHaveLength(1);
    const { copyId: secondBack } = await s.me.mutation(api.collection.restoreCopy, b.removed);
    expect(await liveOf(s, third)).toEqual([]);
    expect(await liveOf(s, secondBack)).toEqual([{ side: "front", token, source: "passedOn" }]);
    const { copyId: firstBack } = await s.me.mutation(api.collection.restoreCopy, a.removed);
    expect(await liveOf(s, secondBack)).toEqual([]);
    expect(await liveOf(s, firstBack)).toEqual([{ side: "front", token, source: undefined }]);
  });

  test("undone out of order, the line's own photo is never taken back", async () => {
    const s = await setup();
    const first = await add(s, { day: "2026-01-01" });
    const second = await add(s, { day: "2026-02-01" });
    const { token } = await photograph(s, first);
    const a = await s.me.mutation(api.collection.removeCopy, { copyId: first });
    const b = await s.me.mutation(api.collection.removeCopy, { copyId: second });
    const { copyId: firstBack } = await s.me.mutation(api.collection.restoreCopy, a.removed);
    await s.me.mutation(api.collection.restoreCopy, b.removed);
    expect(await liveOf(s, firstBack)).toEqual([{ side: "front", token, source: undefined }]);
    expect((await copy(s, firstBack))?.hasPhotos).toBe(true);
  });

  test("a copy that took them and then sold keeps them for the Pick List after the Undo", async () => {
    const s = await setup();
    const lender = await add(s, { homeId: s.binder });
    const boxed = await add(s, {});
    const { token } = await photograph(s, lender);
    const { removed } = await s.me.mutation(api.collection.removeCopy, { copyId: lender });
    await sell(s);
    expect(await copy(s, boxed)).toBeNull();
    await s.me.mutation(api.collection.restoreCopy, removed);
    const picked = await s.t.run(async (ctx) => await ownerPhotoUrlsByCopyId(ctx, OWNER, boxed));
    expect(picked.front?.imageUrl).toContain(token);
  });

  test("after the hour the copy keeps them: the sweep takes the old rows, never the files", async () => {
    const s = await setup();
    vi.useFakeTimers();
    const donor = await add(s, {});
    const heir = await add(s, {});
    const { token } = await photograph(s, donor);
    const { removed } = await s.me.mutation(api.collection.removeCopy, { copyId: donor });
    vi.advanceTimersByTime(PHOTO_HOLD_MS + 1);
    await s.t.mutation(internal.copyPhotos.sweepCopyPhotos, {});
    expect((await rows(s)).map((r) => r.copyId)).toEqual([heir]);
    expect(await deletedKeys(s)).toEqual([]);
    expect(await served(s, token)).toBe(true);
    // A late Undo brings the line back bare, and takes nothing back.
    const { copyId } = await s.me.mutation(api.collection.restoreCopy, removed);
    expect(await liveOf(s, copyId)).toEqual([]);
    expect(await liveOf(s, heir)).toHaveLength(1);
    // The last row of the picture takes its files with it.
    await s.me.mutation(api.copyPhotos.remove, { copyId: heir, side: "front" });
    expect(await deletedKeys(s)).toEqual([
      copyPhotoObjectKey(token, "image", "image/jpeg"),
      copyPhotoObjectKey(token, "thumb", "image/jpeg"),
    ]);
  });
});

// Jason: one serial numbered photo is never used for a different listing.
describe("a serial-numbered copy (NEO-973)", () => {
  test("sold or removed, it passes nothing on", async () => {
    const s = await setup();
    const donor = await add(s, { day: "2026-01-01", serialNumber: "1/99" });
    const left = await add(s, { day: "2026-02-01" });
    await photograph(s, donor);

    await s.me.mutation(api.collection.removeCopy, { copyId: donor });

    expect(await liveOf(s, left)).toEqual([]);
    expect((await copy(s, left))?.hasPhotos).toBeUndefined();
  });

  test("it is never the one that takes them", async () => {
    const s = await setup();
    const donor = await add(s, { day: "2026-01-01" });
    const serial = await add(s, { day: "2026-02-01", serialNumber: "2/99" });
    const plain = await add(s, { day: "2026-03-01" });
    const { token } = await photograph(s, donor);

    await s.me.mutation(api.collection.removeCopy, { copyId: donor });

    expect(await liveOf(s, serial)).toEqual([]);
    expect(await liveOf(s, plain)).toEqual([{ side: "front", token, source: "passedOn" }]);
  });

  test("NEO-979: a 1/1 with no serial number written passes nothing on and takes nothing", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      await ctx.db.patch(s.cardId, { printRun: 1 } as never);
    });
    const donor = await add(s, { day: "2026-01-01" });
    const left = await add(s, { day: "2026-02-01" });
    await photograph(s, donor);

    await s.me.mutation(api.collection.removeCopy, { copyId: donor });

    expect(await liveOf(s, left)).toEqual([]);
    expect((await copy(s, left))?.hasPhotos).toBeUndefined();
  });

  test("NEO-979: a 1/1 in a binder queues nothing for its new photo", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      await ctx.db.patch(s.cardId, { printRun: 1 } as never);
    });
    await add(s, {});
    const lender = await add(s, { homeId: s.binder });
    await clearOutbox(s);
    await photograph(s, lender);
    expect(await outbox(s)).toEqual([]);
  });

  test("in a binder its new photo queues nothing", async () => {
    const s = await setup();
    await add(s, {});
    const serial = await add(s, { homeId: s.binder, serialNumber: "3/99" });
    await clearOutbox(s);
    await photograph(s, serial);
    expect(await outbox(s)).toEqual([]);
  });

  test("an heir photo whose edit is still rendering at Undo is kept, and the donor gets its photo back", async () => {
    const s = await setup();
    const donor = await add(s, { day: "2026-01-01" });
    const heir = await add(s, { day: "2026-02-01" });
    const { token } = await photograph(s, donor);
    const { removed } = await s.me.mutation(api.collection.removeCopy, { copyId: donor });
    await s.t.run(async (ctx) => {
      await reserveEditPhoto(ctx, {
        ownerId: OWNER,
        copyId: heir,
        side: "front",
        expectToken: token,
        pendingEdit: { status: "rendering", turns: 1, crop: null, version: 1, requestedAt: Date.now() },
      });
    });

    const back = await s.me.mutation(api.collection.restoreCopy, {
      cardId: removed.cardId,
      details: removed.details,
      photoIds: removed.photoIds,
    });

    expect(await liveOf(s, back.copyId)).toEqual([{ side: "front", token, source: undefined }]);
    expect(await liveOf(s, heir)).toEqual([{ side: "front", token, source: "passedOn" }]);
    expect((await copy(s, heir))?.hasPhotos).toBe(true);
  });
});

describe("one file, two rows (NEO-973)", () => {
  test("removing or replacing the copy's photo leaves the sold copy's picture", async () => {
    const s = await setup();
    vi.useFakeTimers();
    const sold = await add(s, { day: "2026-01-01" });
    const heir = await add(s, { day: "2026-02-01" });
    const { token } = await photograph(s, sold);
    await sell(s);
    await photograph(s, heir, "front");
    vi.advanceTimersByTime(PHOTO_HOLD_MS + 1);
    await s.t.mutation(internal.copyPhotos.sweepCopyPhotos, {});
    expect(await deletedKeys(s)).toEqual([]);
    expect(await served(s, token)).toBe(true);
    expect((await rows(s)).filter((r) => r.token === token).map((r) => r.copyId)).toEqual([sold]);
  });

  test("a passed-on photo can be edited: the edit lands on its own line", async () => {
    const s = await setup();
    const sold = await add(s, { day: "2026-01-01" });
    const heir = await add(s, { day: "2026-02-01" });
    const { token } = await photograph(s, sold);
    await sell(s);
    const edited = await s.t.run(async (ctx) => {
      const reserved = await reserveEditPhoto(ctx, {
        ownerId: OWNER,
        copyId: heir,
        side: "front",
        expectToken: token,
        pendingEdit: { status: "rendering", turns: 1, crop: null, version: 1, requestedAt: Date.now() },
      });
      const result = await commitEditedPhoto(ctx, {
        ownerId: OWNER,
        photoId: reserved.photoId,
        expectToken: token,
        contentType: "image/jpeg",
        imageBytes: 1000,
        thumbBytes: 100,
      });
      return { ok: result.ok, newToken: reserved.token };
    });
    expect(edited.ok).toBe(true);
    expect(await liveOf(s, heir)).toEqual([{ side: "front", token: edited.newToken, source: "edit" }]);
    expect(await liveOf(s, sold)).toEqual([{ side: "front", token, source: undefined }]);
  });

  test("the line's own scan takes the place of a passed-on photo", async () => {
    const s = await setup();
    const sold = await add(s, { day: "2026-01-01" });
    const heir = await add(s, { day: "2026-02-01" });
    await photograph(s, sold);
    await sell(s);
    const scan = await photograph(s, heir, "front", "intake");
    expect(await liveOf(s, heir)).toEqual([{ side: "front", token: scan.token, source: "intake" }]);
  });

  test("a passed-on photo is no match reference", async () => {
    const s = await setup();
    const sold = await add(s, { day: "2026-01-01" });
    const heir = await add(s, { day: "2026-02-01" });
    await photograph(s, sold);
    await sell(s);
    const references = await s.t.run(async (ctx) => await ctx.db.query("matchReferences").collect());
    expect(references.filter((r) => r.copyId === heir || r.copyId === sold)).toEqual([]);
  });
});
