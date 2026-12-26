/**
 * NEO-976 — when a collector's photo is offered as a stock photo
 * (`convex/stockPhotoOffers.ts` and the hooks that call it): each offer case
 * and skip, once per pair, the daily cap, Change version, and that nothing a
 * collector does fails because an offer did.
 */

import { RateLimiter, DAY } from "@convex-dev/rate-limiter";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  MAX_STOCK_PHOTO_OFFERS_PER_DAY,
  SCAN_SIDES_PER_BATCH,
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
  offers,
  run,
  savedPair,
  sharingWorld,
  startRun,
  stockRow,
  stockRows,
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
    expect(offers()).toEqual([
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
    expect(offers()).toEqual([{ copyPhotoId: front, cardId: w.fx.gooden1, source: "scan", goesLive: true }]);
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
    await w.t.mutation(internal.stockPhotoOffers.offerScanSides, { items });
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
    expect(offers()).toEqual([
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

describe("the daily cap", () => {
  const spend = (w: World, count: number) =>
    w.t.run((ctx) =>
      new RateLimiter(components.rateLimiter).limit(ctx, "stockPhotoOffersOwner", {
        key: ME.subject,
        config: { kind: "fixed window", period: DAY, start: 0, rate: MAX_STOCK_PHOTO_OFFERS_PER_DAY },
        count,
      }),
    );

  test("offers up to the cap, then skips and logs how many", async () => {
    const w = await sharingWorld();
    const copyId = await copyOf(w, w.fx.gooden1);
    const front = await landPhoto(w, copyId, "front");
    const back = await landPhoto(w, copyId, "back");
    await consent(w, true);
    await spend(w, MAX_STOCK_PHOTO_OFFERS_PER_DAY - 1);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await w.t.mutation(internal.stockPhotoOffers.offerPhotos, {
      photos: [front, back].map((photoId) => ({ photoId, source: "handPhoto" as const, goesLive: false })),
    });
    expect(offers()).toMatchObject([{ copyPhotoId: front }]);
    expect(log).toHaveBeenCalledWith(JSON.stringify({ event: "stockPhotoOffersCapped", skipped: 1 }));
  });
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
    expect(offers()).toEqual([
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
    expect(offers()).toEqual([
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
