/**
 * NEO-976 — when a collector's photo is offered as a stock photo
 * (`convex/stockPhotoOffers.ts` and the hooks that call it): each offer case
 * and skip, once per pair, the daily cap, Change version, and that nothing a
 * collector does fails because an offer did.
 */

import { RateLimiter, DAY, HOUR } from "@convex-dev/rate-limiter";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { commitEditedPhoto, reserveEditPhoto, undoEditedPhoto } from "./copyPhotos";
import {
  MAX_STOCK_PHOTO_OFFERS_PER_DAY,
  SCAN_SIDES_PER_BATCH,
  nextOfferDay,
  scanGoesLive,
} from "./stockPhotoOffers";
import { stockPhotoPool } from "./stockPhotoPool";
import {
  ME,
  changeVersion,
  consent,
  copyOf,
  landPhoto,
  landScan,
  offered,
  offers,
  run,
  savedPair,
  sharingWorld,
  startRun,
  stockRow,
  stockRows,
  type Offer,
  type World,
} from "./stockPhotoSharing.test-helpers";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A consenting collector's world with a run. */
async function world() {
  const w = await sharingWorld();
  await consent(w, true);
  return { ...w, runId: await startRun(w) };
}

describe("scanGoesLive", () => {
  test.each([
    ["a single checklist's Matched", { band: "matched" as const }, true],
    ["a wide pick's Matched", { band: "matched" as const, versionBand: "matched" as const }, true],
    ["a Likely Base", { band: "matched" as const, versionBand: "likelyBase" as const }, false],
    ["a wide pick's Check this", { band: "check" as const, versionBand: "checkThis" as const }, false],
    ["a single checklist's Check this", { band: "check" as const }, false],
    ["the collector's own pick", { band: "matched" as const, byUser: true }, false],
  ])("%s", (_name, row, expected) => {
    expect(scanGoesLive(row)).toBe(expected);
  });
});

describe("a saved scan", () => {
  test("Matched: each side is offered once it lands, to go live", async () => {
    const w = await world();
    const pair = await savedPair(w, w.runId, w.fx.gooden1);
    const front = await landScan(w, pair.matchId, pair.copyId, "front");
    const back = await landScan(w, pair.matchId, pair.copyId, "back");
    await run(w);
    expect(offered()).toEqual([
      { copyPhotoId: front, cardId: w.fx.gooden1, source: "scan", goesLive: true },
      { copyPhotoId: back, cardId: w.fx.gooden1, source: "scan", goesLive: true },
    ]);
  });

  test.each([
    ["Likely Base", { versionBand: "likelyBase" as const }],
    ["Check this", { versionBand: "checkThis" as const }],
    ["the collector's pick", { byUser: true }],
  ])("%s: offered to wait", async (_name, verdict) => {
    const w = await world();
    const pair = await savedPair(w, w.runId, w.fx.gooden1, verdict);
    await landScan(w, pair.matchId, pair.copyId, "front");
    await run(w);
    expect(offers()).toMatchObject([{ source: "scan", goesLive: false }]);
  });

  test("a side recorded twice is offered once", async () => {
    const w = await world();
    const pair = await savedPair(w, w.runId, w.fx.gooden1);
    await landScan(w, pair.matchId, pair.copyId, "front");
    await w.t.mutation(internal.intakeRuns.recordIntakePhotoSide, { matchId: pair.matchId, side: "front" });
    await run(w);
    expect(offers()).toHaveLength(1);
  });

  test("a split save puts the scan on two copies: offered once per side", async () => {
    const w = await world();
    const pair = await savedPair(w, w.runId, w.fx.gooden1, { split: true });
    const front = await landScan(w, pair.matchId, pair.copyId, "front");
    await run(w);
    await landScan(w, pair.matchId, pair.restId!, "front");
    await run(w);
    expect(offered()).toEqual([{ copyPhotoId: front, cardId: w.fx.gooden1, source: "scan", goesLive: true }]);
  });

  test("a split save whose first line never got it offers the second's", async () => {
    const w = await world();
    const pair = await savedPair(w, w.runId, w.fx.gooden1, { split: true });
    const rest = await landScan(w, pair.matchId, pair.restId!, "front");
    await run(w);
    expect(offers()).toMatchObject([{ copyPhotoId: rest }]);
  });

  test("never asked or said no: nothing is offered", async () => {
    for (const answer of [undefined, false]) {
      const w = await sharingWorld();
      if (answer !== undefined) await consent(w, answer);
      const pair = await savedPair(w, await startRun(w), w.fx.gooden1);
      await landScan(w, pair.matchId, pair.copyId, "front");
      await run(w);
      expect(offers()).toEqual([]);
      vi.restoreAllMocks();
    }
  });

  test("a graded copy is not offered", async () => {
    const w = await world();
    const pair = await savedPair(w, w.runId, w.fx.gooden1, { grading: { grader: "PSA", grade: "9" } });
    await landScan(w, pair.matchId, pair.copyId, "front");
    await run(w);
    expect(offers()).toEqual([]);
  });

  test("a side with a live stock photo is skipped; the other side is offered", async () => {
    const w = await world();
    await stockRow(w, { status: "live", source: "upload", needsReview: undefined, addedBy: "admin" });
    const pair = await savedPair(w, w.runId, w.fx.gooden1);
    await landScan(w, pair.matchId, pair.copyId, "front");
    const back = await landScan(w, pair.matchId, pair.copyId, "back");
    await run(w);
    expect(offers()).toMatchObject([{ copyPhotoId: back }]);
  });

  test("a hand photo already on the side is not taken for the scan", async () => {
    const w = await sharingWorld();
    const runId = await startRun(w);
    const pair = await savedPair(w, runId, w.fx.gooden1);
    await landPhoto(w, pair.copyId, "front");
    await consent(w, true);
    // The scan is dropped (`commitUpload`: a scan never replaces), the side still recorded.
    await landScan(w, pair.matchId, pair.copyId, "front");
    await run(w);
    expect(offers()).toEqual([]);
  });

  test("a scan that lands after the collector moved the copy waits, on the new card", async () => {
    const w = await world();
    const pair = await savedPair(w, w.runId, w.fx.gooden1);
    await w.t.run((ctx) => ctx.db.patch(pair.copyId, { cardId: w.fx.gold1 }));
    await landScan(w, pair.matchId, pair.copyId, "front");
    await run(w);
    expect(offers()).toMatchObject([{ cardId: w.fx.gold1, goesLive: false }]);
  });

  test("a long list is worked a batch at a time", async () => {
    const w = await world();
    const pair = await savedPair(w, w.runId, w.fx.gooden1);
    await landScan(w, pair.matchId, pair.copyId, "front");
    await run(w);
    vi.mocked(stockPhotoPool.enqueueAction).mockClear();
    const items = [
      ...Array.from({ length: SCAN_SIDES_PER_BATCH }, () => ({ matchId: pair.matchId, side: "back" as const })),
      { matchId: pair.matchId, side: "front" as const },
    ];
    await w.t.mutation(internal.stockPhotoOffers.offerScanSides, { items, offeredAt: Date.now() });
    expect(offers()).toEqual([]);
    await run(w);
    expect(offers()).toHaveLength(1);
  });
});

describe("a photo added by hand", () => {
  test("is offered once it lands, to wait", async () => {
    const w = await world();
    const copyId = await copyOf(w, w.fx.gooden1);
    const photoId = await landPhoto(w, copyId, "front");
    await run(w);
    expect(offered()).toEqual([
      { copyPhotoId: photoId, cardId: w.fx.gooden1, source: "handPhoto", goesLive: false },
    ]);
  });

  test("on a private card, a graded copy, or without consent is not", async () => {
    const w = await world();
    // A private card's id in place of a catalog card's: no `normalizeId`, so no stock photo.
    const privateId = await w.t.run(async (ctx) => {
      const requestId = await ctx.db.insert("requests", {
        ownerId: ME.subject,
        kind: "card",
        state: "open",
        label: "Unlisted #1",
        openedAt: 0,
        activityAt: 0,
        messageCount: 0,
        collectorUnread: false,
        crewUnread: false,
        subject: {},
        detail: {},
        lastUpdated: 0,
      });
      return await ctx.db.insert("privateCards", {
        ownerId: ME.subject,
        requestId,
        cardNumber: "1",
        player: "Someone",
        lastUpdated: 0,
      });
    });
    await landPhoto(w, await copyOf(w, privateId), "front");
    await landPhoto(w, await copyOf(w, w.fx.gooden1, { grading: { grader: "PSA", grade: "10" } }), "front");
    await consent(w, false);
    await landPhoto(w, await copyOf(w, w.fx.gooden1), "front");
    await run(w);
    expect(offers()).toEqual([]);
  });

  test("a photo rejected before, or already waiting, is not offered again", async () => {
    const w = await sharingWorld();
    const copyId = await copyOf(w, w.fx.gooden1);
    const front = await landPhoto(w, copyId, "front");
    const back = await landPhoto(w, copyId, "back");
    await consent(w, true);
    await w.t.run((ctx) => ctx.db.patch(front, { stockRejected: true }));
    await stockRow(w, { side: "back", copyId, copyPhotoId: back, source: "handPhoto" });
    await w.t.mutation(internal.stockPhotoOffers.offerPhotos, {
      photos: [front, back].map((photoId) => ({ photoId, source: "handPhoto" as const, goesLive: false })),
      offeredAt: Date.now(),
    });
    expect(offers()).toEqual([]);
  });

  test("the upload succeeds when the offer throws", async () => {
    const w = await world();
    vi.mocked(stockPhotoPool.enqueueAction).mockRejectedValue(new Error("pool down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const copyId = await copyOf(w, w.fx.gooden1);
    const photoId = await landPhoto(w, copyId, "front");
    await run(w);
    expect(vi.mocked(stockPhotoPool.enqueueAction)).toHaveBeenCalled();
    expect((await w.t.run((ctx) => ctx.db.get(photoId)))?.status).toBe("live");
  });

  test("a saved card's scan is recorded when the offer throws", async () => {
    const w = await world();
    vi.mocked(stockPhotoPool.enqueueAction).mockRejectedValue(new Error("pool down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const pair = await savedPair(w, w.runId, w.fx.gooden1);
    await landScan(w, pair.matchId, pair.copyId, "front");
    await run(w);
    expect(vi.mocked(stockPhotoPool.enqueueAction)).toHaveBeenCalled();
    expect((await w.t.run((ctx) => ctx.db.get(pair.matchId)))?.photoSidesAttached).toEqual(["front"]);
  });
});

/** Spend some of a collector's daily allowance. */
const spendAllowance = (w: World, count: number) =>
  w.t.run((ctx) =>
    new RateLimiter(components.rateLimiter).limit(ctx, "stockPhotoOffersOwner", {
      key: ME.subject,
      config: { kind: "fixed window", period: DAY, start: 0, rate: MAX_STOCK_PHOTO_OFFERS_PER_DAY },
      count,
    }),
  );

describe("the daily cap", () => {
  const spend = spendAllowance;

  test("offers up to the cap, then puts the rest off to the next day and logs how many", async () => {
    const w = await sharingWorld();
    const copyId = await copyOf(w, w.fx.gooden1);
    const front = await landPhoto(w, copyId, "front");
    const back = await landPhoto(w, copyId, "back");
    await consent(w, true);
    await spend(w, MAX_STOCK_PHOTO_OFFERS_PER_DAY - 1);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await w.t.mutation(internal.stockPhotoOffers.offerPhotos, {
      photos: [front, back].map((photoId) => ({ photoId, source: "handPhoto" as const, goesLive: false })),
      offeredAt: Date.now(),
    });
    expect(offers()).toMatchObject([{ copyPhotoId: front }]);
    expect(log).toHaveBeenCalledWith(JSON.stringify({ event: "stockPhotoOffersPutOff", count: 1 }));
    expect(await putOff(w)).toEqual([
      {
        photos: [
          { photoId: back, source: "handPhoto", goesLive: false, was: { copyId, side: "back", editedFrom: [] } },
        ],
        offeredAt: expect.any(Number),
      },
    ]);
  });

  test("the next day is the next UTC day's first hour", () => {
    const noon = Date.UTC(2026, 11, 26, 12);
    const midnight = Date.UTC(2026, 11, 27);
    for (const now of [noon, midnight - 1]) {
      expect(nextOfferDay(now)).toBeGreaterThanOrEqual(midnight);
      expect(nextOfferDay(now)).toBeLessThan(midnight + HOUR);
    }
    expect(nextOfferDay(midnight)).toBeGreaterThanOrEqual(midnight + DAY);
  });

  /** A run of `count` Matched cards, front and back landed before a yes. */
  async function longRun(count: number) {
    const w = await sharingWorld();
    const runId = await startRun(w);
    const items: Array<{ matchId: Id<"intakeMatches">; side: "front" | "back" }> = [];
    const photos: Id<"collectionCopyPhotos">[] = [];
    for (const cardId of [w.fx.gooden1, w.fx.strawberry2, w.fx.gold1].slice(0, count)) {
      const pair = await savedPair(w, runId, cardId);
      for (const side of ["front", "back"] as const) {
        photos.push(await landScan(w, pair.matchId, pair.copyId, side));
        items.push({ matchId: pair.matchId, side });
      }
    }
    await consent(w, true);
    vi.spyOn(console, "log").mockImplementation(() => {});
    return { ...w, items, photos };
  }

  test("an auto-cropped scan is still the scan: the crop is what's offered", async () => {
    const w = await world();
    const pair = await savedPair(w, w.runId, w.fx.gooden1);
    const scan = await landScan(w, pair.matchId, pair.copyId, "front");
    const cropped = await w.t.run(async (ctx) => {
      const { token } = (await ctx.db.get(scan))!;
      const { photoId } = await reserveEditPhoto(ctx, {
        ownerId: ME.subject,
        copyId: pair.copyId,
        side: "front",
        expectToken: token,
        pendingEdit: { auto: true, turns: 0, crop: null, version: 0, requestedAt: Date.now(), status: "rendering" },
      });
      await commitEditedPhoto(ctx, {
        ownerId: ME.subject,
        photoId,
        expectToken: token,
        contentType: "image/jpeg",
        imageBytes: 100,
        thumbBytes: 10,
      });
      return photoId;
    });
    vi.mocked(stockPhotoPool.enqueueAction).mockClear();
    await w.t.mutation(internal.stockPhotoOffers.offerScanSides, {
      items: [{ matchId: pair.matchId, side: "front" }],
      offeredAt: Date.now(),
    });
    expect(offered()).toEqual([{ copyPhotoId: cropped, cardId: w.fx.gooden1, source: "scan", goesLive: true }]);
  });

  test("a run past the cap goes up over the days, each side offered once and none lost", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: Date.UTC(2026, 11, 26, 23, 59) });
    const w = await longRun(3);
    await spend(w, MAX_STOCK_PHOTO_OFFERS_PER_DAY - 2);
    await w.t.mutation(internal.stockPhotoOffers.offerScanSides, { items: w.items, offeredAt: Date.now() });
    expect(offers().map((o) => o.copyPhotoId)).toEqual(w.photos.slice(0, 2));
    expect(await putOff(w)).toEqual([{ items: w.items.slice(2), offeredAt: expect.any(Number) }]);

    // The next day opens nearly full: one more goes, the rest wait again.
    const [first] = await putOffRows(w);
    vi.setSystemTime(first.scheduledTime);
    await spend(w, MAX_STOCK_PHOTO_OFFERS_PER_DAY - 1);
    await w.t.mutation(internal.stockPhotoOffers.offerScanSides, first.args[0] as never);
    expect(offers()).toHaveLength(3);
    const again = (await putOffRows(w)).at(-1)!;
    expect(again.scheduledTime - first.scheduledTime).toBeGreaterThan(DAY - HOUR);
    vi.setSystemTime(again.scheduledTime);
    await w.t.mutation(internal.stockPhotoOffers.offerScanSides, again.args[0] as never);
    expect(offers().map((o) => o.copyPhotoId)).toEqual(w.photos);
    // Nothing is put off again.
    expect(await putOffRows(w)).toEqual([]);
  });

  test("the skips are asked again on the day: rejected or no longer shared by then, it is not offered", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: Date.UTC(2026, 11, 26, 12) });
    const w = await longRun(1);
    await spend(w, MAX_STOCK_PHOTO_OFFERS_PER_DAY);
    await w.t.mutation(internal.stockPhotoOffers.offerScanSides, { items: w.items, offeredAt: Date.now() });
    const [row] = await putOffRows(w);
    vi.setSystemTime(row.scheduledTime);
    const onTheDay = () => w.t.mutation(internal.stockPhotoOffers.offerScanSides, row.args[0] as never);
    await w.t.run((ctx) => ctx.db.patch(w.photos[0], { stockRejected: true }));
    await onTheDay();
    expect(offers().map((o) => o.copyPhotoId)).toEqual([w.photos[1]]);
    vi.mocked(stockPhotoPool.enqueueAction).mockClear();
    await consent(w, false);
    await onTheDay();
    expect(offers()).toEqual([]);
  });

  test("a side put off and then offered another way makes one stock photo", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: Date.UTC(2026, 11, 26, 12) });
    const w = await longRun(1);
    await spend(w, MAX_STOCK_PHOTO_OFFERS_PER_DAY);
    await w.t.mutation(internal.stockPhotoOffers.offerScanSides, { items: [w.items[0]], offeredAt: Date.now() });
    await w.t.mutation(internal.stockPhotoOffers.offerPhotos, {
      photos: [{ photoId: w.photos[0], source: "scan", goesLive: false }],
      offeredAt: Date.now(),
    });
    const rows = await putOffRows(w);
    vi.setSystemTime(Math.max(...rows.map((r) => r.scheduledTime)));
    await w.t.mutation(internal.stockPhotoOffers.offerScanSides, rows[0].args[0] as never);
    await w.t.mutation(internal.stockPhotoOffers.offerPhotos, rows[1].args[0] as never);
    for (const { goesLive, ...offer } of offers()) {
      const started = await w.t.mutation(internal.catalogPhotos.beginSharedRender, offer);
      if (started) await finish(w, started, goesLive);
    }
    expect(await stockRows(w)).toMatchObject([{ copyPhotoId: w.photos[0], status: "live" }]);
  });

  test("a hand photo turned while it was put off is offered as it is now, once its old row is swept", async () => {
    const w = await sharingWorld();
    const copyId = await copyOf(w, w.fx.gooden1);
    const front = await landPhoto(w, copyId, "front");
    await consent(w, true);
    const was = { copyId, side: "front" as const, editedFrom: [] };
    const edited = await turnNow(w, copyId);
    await w.t.run((ctx) => ctx.db.delete(front));
    const photos = [{ photoId: front, source: "handPhoto" as const, goesLive: false, was }];
    await w.t.mutation(internal.stockPhotoOffers.offerPhotos, { photos, offeredAt: Date.now() });
    expect(offers()).toMatchObject([{ copyPhotoId: edited, goesLive: false }]);
  });

  const putOffRows = async (w: World) =>
    (await w.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).filter(
      (f) => f.name.includes("stockPhotoOffers") && f.scheduledTime - Date.now() > 0,
    );
  const putOff = async (w: World) => (await putOffRows(w)).map((f) => f.args[0]);
});

describe("Change version", () => {
  /** A stock photo made from `photoId`, on the copy's first card. */
  const madeFrom = (
    w: World,
    copyId: Id<"collectionCopies">,
    photoId: Id<"collectionCopyPhotos">,
    over: Parameters<typeof stockRow>[1] = {},
  ) => stockRow(w, { copyId, copyPhotoId: photoId, status: "live", ...over });

  /** A copy whose photos landed before the collector said yes, so nothing is queued yet. */
  async function photographed(scan: boolean) {
    const w = await sharingWorld();
    const copyId = await copyOf(w, w.fx.gooden1);
    const front = await landPhoto(w, copyId, "front", scan);
    const back = await landPhoto(w, copyId, "back", scan);
    await consent(w, true);
    return { ...w, copyId, front, back };
  }

  test("removes the copy's stock photos from the old card and offers both scans to wait on the new one", async () => {
    const w = await photographed(true);
    await madeFrom(w, w.copyId, w.front);
    await madeFrom(w, w.copyId, w.back, { side: "back", needsReview: undefined });
    // Someone else's stock photo on the card stays.
    const other = await stockRow(w, { status: "submitted", addedBy: "someone" });
    await changeVersion(w, w.copyId, w.fx.gold1);
    await run(w);
    expect((await stockRows(w)).map((r) => r._id)).toEqual([other]);
    expect(offered()).toEqual([
      { copyPhotoId: w.front, cardId: w.fx.gold1, source: "scan", goesLive: false },
      { copyPhotoId: w.back, cardId: w.fx.gold1, source: "scan", goesLive: false },
    ]);
  });

  test("the old card's matching reference follows", async () => {
    const w = await photographed(true);
    const live = await madeFrom(w, w.copyId, w.front);
    await w.t.run((ctx) =>
      ctx.db.insert("stockReferences", {
        checklistId: w.fx.baseId,
        cardId: w.fx.gooden1,
        photoId: live,
        rank: 1,
      }),
    );
    await changeVersion(w, w.copyId, w.fx.gold1);
    expect(await w.t.run((ctx) => ctx.db.query("stockReferences").collect())).toEqual([]);
  });

  test("lifts a rejection and offers the scan again", async () => {
    const w = await photographed(true);
    await w.t.run((ctx) => ctx.db.patch(w.front, { stockRejected: true }));
    await changeVersion(w, w.copyId, w.fx.gold1);
    await run(w);
    expect((await w.t.run((ctx) => ctx.db.get(w.front)))?.stockRejected).toBeUndefined();
    expect(offers().map((o) => o.copyPhotoId)).toEqual([w.front, w.back]);
  });

  test("a hand photo is offered only when it had been shared", async () => {
    const w = await photographed(false);
    await madeFrom(w, w.copyId, w.front, { source: "handPhoto" });
    await changeVersion(w, w.copyId, w.fx.gold1);
    await run(w);
    expect(offered()).toEqual([
      { copyPhotoId: w.front, cardId: w.fx.gold1, source: "handPhoto", goesLive: false },
    ]);
  });

  test("an admin's edit of the stock photo goes too", async () => {
    const w = await photographed(false);
    await madeFrom(w, w.copyId, w.front, { status: "replaced", source: "handPhoto" });
    await madeFrom(w, w.copyId, w.front, { source: "edit", addedBy: "admin", needsReview: undefined });
    await changeVersion(w, w.copyId, w.fx.gold1);
    await run(w);
    expect(await stockRows(w)).toEqual([]);
    expect(offers()).toMatchObject([{ copyPhotoId: w.front, source: "handPhoto" }]);
  });

  test("works after a removal was undone", async () => {
    const w = await photographed(true);
    await w.t.run((ctx) => ctx.db.patch(w.copyId, { hasPhotos: true }));
    await madeFrom(w, w.copyId, w.front);
    const { removed } = await w.me.mutation(api.collection.removeCopy, { copyId: w.copyId });
    await w.me.mutation(api.collection.restoreCopy, removed);
    const [restored] = await w.t.run((ctx) => ctx.db.query("collectionCopies").collect());
    expect(restored._id).not.toBe(w.copyId);
    await changeVersion(w, restored._id, w.fx.gold1);
    await run(w);
    expect(await stockRows(w)).toEqual([]);
    expect(offers().map((o) => o.cardId)).toEqual([w.fx.gold1, w.fx.gold1]);
  });

  test("without consent the stock photo still goes, and nothing is offered", async () => {
    const w = await photographed(true);
    await madeFrom(w, w.copyId, w.front);
    await consent(w, false);
    await changeVersion(w, w.copyId, w.fx.gold1);
    await run(w);
    expect(await stockRows(w)).toEqual([]);
    expect(offers()).toEqual([]);
  });

  test("the move succeeds when the offer throws", async () => {
    const w = await photographed(true);
    vi.mocked(stockPhotoPool.enqueueAction).mockRejectedValue(new Error("pool down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await changeVersion(w, w.copyId, w.fx.gold1);
    await run(w);
    expect(vi.mocked(stockPhotoPool.enqueueAction)).toHaveBeenCalled();
    expect((await w.t.run((ctx) => ctx.db.get(w.copyId)))?.cardId).toBe(w.fx.gold1);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// What happens to the photo, or the copy, while its offer is queued
// ───────────────────────────────────────────────────────────────────────────

/** A turn of one side's live photo, saved but not yet rendered. */
const startTurn = (w: World, copyId: Id<"collectionCopies">, side: "front" | "back" = "front") =>
  w.t.run(async (ctx) => {
    const live = await ctx.db
      .query("collectionCopyPhotos")
      .withIndex("by_copy_and_status", (q) => q.eq("copyId", copyId).eq("status", "live"))
      .collect();
    const { token } = live.find((p) => p.side === side)!;
    const { photoId } = await reserveEditPhoto(ctx, {
      ownerId: ME.subject,
      copyId,
      side,
      expectToken: token,
      pendingEdit: { turns: 1, crop: null, version: 0, requestedAt: Date.now(), status: "rendering" },
    });
    return { photoId, expectToken: token };
  });

/** Its render landing: the turned photo takes the old one's place. */
const landTurn = (w: World, turn: Awaited<ReturnType<typeof startTurn>>) =>
  w.t.run(async (ctx) => {
    const result = await commitEditedPhoto(ctx, {
      ownerId: ME.subject,
      ...turn,
      contentType: "image/jpeg",
      imageBytes: 300_000,
      thumbBytes: 20_000,
    });
    expect(result.ok).toBe(true);
    return turn.photoId;
  });

const turnNow = async (w: World, copyId: Id<"collectionCopies">, side: "front" | "back" = "front") =>
  landTurn(w, await startTurn(w, copyId, side));

/** The pool starting one queued render, and that render finishing. */
const begin = (w: World, { goesLive: _goesLive, ...offer }: Offer) =>
  w.t.mutation(internal.catalogPhotos.beginSharedRender, offer);
const finish = (w: World, started: { photoId: Id<"catalogCardPhotos"> }, goesLive: boolean, offeredAt?: number) =>
  w.t.mutation(internal.catalogPhotos.commitRender, {
    ...(offeredAt !== undefined ? { offeredAt } : {}),
    photoId: started.photoId,
    contentType: "image/jpeg",
    imageBytes: 120_000,
    thumbBytes: 18_000,
    width: 750,
    height: 1000,
    goesLive,
  });

const photoOf = (w: World, id: Id<"collectionCopyPhotos">) => w.t.run((ctx) => ctx.db.get(id));

/** A Matched pair's front scan, landed and queued. */
async function queuedScan() {
  const w = await world();
  const pair = await savedPair(w, w.runId, w.fx.gooden1);
  const front = await landScan(w, pair.matchId, pair.copyId, "front");
  await run(w);
  expect(offers()).toHaveLength(1);
  return { ...w, copyId: pair.copyId, front, offer: offers()[0] };
}

describe("a photo turned or cropped after it was offered", () => {
  test("while queued: the render takes the edited photo", async () => {
    const w = await queuedScan();
    await turnNow(w, w.copyId);
    // Twice over, and swapped to the other side in between: still that picture.
    await w.me.mutation(api.copyPhotos.swap, { copyId: w.copyId });
    const edited = await turnNow(w, w.copyId, "back");
    const started = (await begin(w, w.offer))!;
    expect(started.from.token).toBe((await photoOf(w, edited))?.token);
    expect(await finish(w, started, true)).toBe(true);
    expect(await stockRows(w)).toMatchObject([{ copyPhotoId: edited, side: "back", status: "live" }]);
  });

  test("while rendering: the old picture is thrown away and the edit queued in its place", async () => {
    const w = await queuedScan();
    const turn = await startTurn(w, w.copyId);
    const started = (await begin(w, w.offer))!;
    const edited = await landTurn(w, turn);
    expect(await finish(w, started, true, w.offer.offeredAt)).toBe(false);
    expect(await stockRows(w)).toEqual([]);
    expect(offers()[1]).toEqual({ ...w.offer, copyPhotoId: edited });
    expect(await finish(w, (await begin(w, offers()[1]))!, true)).toBe(true);
    expect(await stockRows(w)).toMatchObject([{ copyPhotoId: edited, status: "live" }]);
  });

  test("an edit still rendering when the offer commits: the photo as it stands is used", async () => {
    const w = await queuedScan();
    await startTurn(w, w.copyId);
    expect(await finish(w, (await begin(w, w.offer))!, true)).toBe(true);
    expect(await stockRows(w)).toMatchObject([{ copyPhotoId: w.front, status: "live" }]);
  });

  test("before the offer is made: the edit is offered", async () => {
    const w = await sharingWorld();
    const copyId = await copyOf(w, w.fx.gooden1);
    const front = await landPhoto(w, copyId, "front");
    await consent(w, true);
    const edited = await turnNow(w, copyId);
    await w.t.mutation(internal.stockPhotoOffers.offerPhotos, {
      photos: [{ photoId: front, source: "handPhoto", goesLive: false }],
      offeredAt: Date.now(),
    });
    expect(offers()).toMatchObject([{ copyPhotoId: edited }]);
  });

  test("offered twice over (old id and new) makes one row", async () => {
    const w = await queuedScan();
    const edited = await turnNow(w, w.copyId);
    expect(await begin(w, w.offer)).not.toBeNull();
    expect(await begin(w, { ...w.offer, copyPhotoId: edited })).toBeNull();
    expect(await stockRows(w)).toHaveLength(1);
  });

  test("replaced by another upload, turned or not: the old offer is dropped", async () => {
    const w = await queuedScan();
    await landPhoto(w, w.copyId, "front");
    expect(await begin(w, w.offer)).toBeNull();
    await turnNow(w, w.copyId);
    expect(await begin(w, w.offer)).toBeNull();
    expect(await stockRows(w)).toEqual([]);
  });
});

describe("Change version while an offer is queued", () => {
  /** A hand photo, uploaded and queued. */
  async function queuedHand() {
    const w = await world();
    const copyId = await copyOf(w, w.fx.gooden1);
    const front = await landPhoto(w, copyId, "front");
    await run(w);
    return { ...w, copyId, front, offer: offers()[0] };
  }

  test("a hand photo is offered on the new card, to wait", async () => {
    const w = await queuedHand();
    await changeVersion(w, w.copyId, w.fx.gold1);
    await run(w);
    const started = (await begin(w, w.offer))!;
    expect(await finish(w, started, w.offer.goesLive)).toBe(true);
    expect(await stockRows(w)).toMatchObject([
      { cardId: w.fx.gold1, copyPhotoId: w.front, status: "submitted", needsReview: true, source: "handPhoto" },
    ]);
  });

  test("offered by the move as well: still one row", async () => {
    const w = await queuedHand();
    // An earlier share of that side, so the move offers it too.
    await stockRow(w, { copyId: w.copyId, copyPhotoId: w.front, status: "replaced", source: "handPhoto" });
    await changeVersion(w, w.copyId, w.fx.gold1);
    await run(w);
    expect(offers()).toHaveLength(2);
    expect(await begin(w, offers()[0])).not.toBeNull();
    expect(await begin(w, offers()[1])).toBeNull();
    expect(await stockRows(w)).toHaveLength(1);
  });

  test("a scan's old offer is left to the move's own", async () => {
    const w = await queuedScan();
    await changeVersion(w, w.copyId, w.fx.gold1);
    await run(w);
    expect(await begin(w, w.offer)).toBeNull();
    expect(await begin(w, offers()[1])).not.toBeNull();
    expect(await stockRows(w)).toMatchObject([{ cardId: w.fx.gold1 }]);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// Sharing turned off and on again, and an edit undone, while an offer waits
// ───────────────────────────────────────────────────────────────────────────

/** A clock the test moves, so a later answer has a later `at`. */
const clock = () => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: Date.UTC(2026, 11, 26, 12) });
const later = () => vi.setSystemTime(Date.now() + 1000);
const answer = async (w: World, allowed: boolean) => {
  later();
  await w.me.mutation(api.stockPhotoConsent.set, { allowed });
};
const consentAt = (w: World) =>
  w.t.run(async (ctx) => (await ctx.db.query("userProfiles").first())?.stockPhotoConsent?.at);

describe("an offer made before sharing was turned off", () => {
  test("queued on the pool: it stays dead once sharing is on again; a new one goes", async () => {
    clock();
    const w = await queuedScan();
    await answer(w, false);
    expect(await begin(w, w.offer)).toBeNull();
    await answer(w, true);
    expect(await begin(w, w.offer)).toBeNull();
    expect(await stockRows(w)).toEqual([]);
    await landPhoto(w, w.copyId, "back");
    later();
    await run(w);
    expect(await begin(w, offers().at(-1)!)).not.toBeNull();
  });

  test("being rendered when the yes is newer: nothing is published", async () => {
    clock();
    const w = await queuedScan();
    const started = (await begin(w, w.offer))!;
    later();
    await consent(w, true);
    expect(await finish(w, started, true, w.offer.offeredAt)).toBe(false);
    expect(await stockRows(w)).toEqual([]);
  });

  test("the same answer again leaves its time, and the offer still goes", async () => {
    clock();
    const w = await queuedScan();
    const before = await consentAt(w);
    await answer(w, true);
    expect(await consentAt(w)).toBe(before);
    expect(await begin(w, w.offer)).not.toBeNull();
    await answer(w, false);
    const off = await consentAt(w);
    expect(off).toBeGreaterThan(before!);
    await answer(w, false);
    expect(await consentAt(w)).toBe(off);
  });

  test("put off by the cap: not offered after off and on again", async () => {
    clock();
    const w = await sharingWorld();
    const copyId = await copyOf(w, w.fx.gooden1);
    const front = await landPhoto(w, copyId, "front");
    await consent(w, true);
    await spendAllowance(w, MAX_STOCK_PHOTO_OFFERS_PER_DAY);
    vi.spyOn(console, "log").mockImplementation(() => {});
    await w.t.mutation(internal.stockPhotoOffers.offerPhotos, {
      photos: [{ photoId: front, source: "handPhoto", goesLive: false }],
      offeredAt: Date.now(),
    });
    const [row] = (await w.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).filter(
      (f) => f.name.includes("offerPhotos") && f.scheduledTime > Date.now(),
    );
    await answer(w, false);
    await answer(w, true);
    vi.setSystemTime(row.scheduledTime);
    await w.t.mutation(internal.stockPhotoOffers.offerPhotos, row.args[0] as never);
    expect(offers()).toEqual([]);
  });

  test("a first yes offers what the run saved, and those render", async () => {
    clock();
    const w = await sharingWorld();
    const runId = await startRun(w);
    const pair = await savedPair(w, runId, w.fx.gooden1);
    await landScan(w, pair.matchId, pair.copyId, "front");
    later();
    await w.me.mutation(api.stockPhotoConsent.set, { allowed: true, runId });
    later();
    await run(w);
    expect(offers()).toHaveLength(1);
    expect(await begin(w, offers()[0])).not.toBeNull();
  });
});

describe("an edit undone while an offer naming it waits", () => {
  const undo = (w: World, copyId: Id<"collectionCopies">, photoId: Id<"collectionCopyPhotos">) =>
    w.t.run((ctx) => undoEditedPhoto(ctx, { ownerId: ME.subject, copyId, photoId }));

  test("queued on the pool: the restored photo is used, however many turns were undone", async () => {
    const w = await queuedScan();
    const once = await turnNow(w, w.copyId);
    const twice = await turnNow(w, w.copyId);
    await undo(w, w.copyId, twice);
    await undo(w, w.copyId, once);
    const started = (await begin(w, { ...w.offer, copyPhotoId: twice }))!;
    expect(started.from.token).toBe((await photoOf(w, w.front))?.token);
    expect(await finish(w, started, true)).toBe(true);
    expect(await stockRows(w)).toMatchObject([{ copyPhotoId: w.front, status: "live" }]);
  });

  test("turned again after the Undo: the newest picture", async () => {
    const w = await queuedScan();
    const once = await turnNow(w, w.copyId);
    await undo(w, w.copyId, once);
    const again = await turnNow(w, w.copyId);
    const started = (await begin(w, { ...w.offer, copyPhotoId: once }))!;
    expect(started.from.token).toBe((await photoOf(w, again))?.token);
  });

  test("undone, then replaced by another upload: the offer is dropped", async () => {
    const w = await queuedScan();
    const once = await turnNow(w, w.copyId);
    await undo(w, w.copyId, once);
    await landPhoto(w, w.copyId, "front");
    expect(await begin(w, { ...w.offer, copyPhotoId: once })).toBeNull();
  });

  test("put off, undone and swept: the restored photo is offered, on whichever side it is", async () => {
    const w = await sharingWorld();
    const copyId = await copyOf(w, w.fx.gooden1);
    const front = await landPhoto(w, copyId, "front");
    await consent(w, true);
    const edited = await turnNow(w, copyId);
    await undo(w, copyId, edited);
    await w.t.run((ctx) => ctx.db.delete(edited));
    await w.me.mutation(api.copyPhotos.swap, { copyId });
    const was = { copyId, side: "front" as const, editedFrom: [front] };
    await w.t.mutation(internal.stockPhotoOffers.offerPhotos, {
      photos: [{ photoId: edited, source: "handPhoto", goesLive: false, was }],
      offeredAt: Date.now(),
    });
    expect(offers()).toMatchObject([{ copyPhotoId: front }]);
  });
});
