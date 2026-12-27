/**
 * NEO-976 — the world the sharing tests run in (`stockPhotoOffers.test.ts`,
 * `stockPhotoConsent.test.ts`): a catalog, a collector with a box, their copies
 * and photos, and saved Add Cards pairs. The workpool cannot mount under
 * convex-test, so the test stands in for `stockPhotoPool.enqueueAction` and
 * reads what was offered from it; the daily allowance's component is real.
 * (Two dots in the name: Convex skips it.)
 */

import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { intakeCheckPool } from "./intakeCheckPool";
import schema from "./schema";
import { stockPhotoPool } from "./stockPhotoPool";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

export const ME = { subject: "user_stockMe000001" };
export const THEM = { subject: "user_stockThem0002" };

export type Side = "front" | "back";
export type Offer = {
  copyPhotoId: Id<"collectionCopyPhotos">;
  cardId: Id<"cardChecklist">;
  source: "scan" | "handPhoto" | "ownerLoad";
  goesLive: boolean;
  offeredAt: number;
};

export async function sharingWorld() {
  vi.spyOn(stockPhotoPool, "enqueueAction").mockResolvedValue("work" as never);
  vi.spyOn(intakeCheckPool, "enqueueAction").mockResolvedValue("work" as never);
  const t = convexTest(schema, modules);
  rateLimiterTest.register(t, "rateLimiter");
  const fx = await seedCollectionCatalog(t);
  const boxId = await t.run((ctx) =>
    ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "box", name: "Box", lastUpdated: 0 }),
  );
  const binderId = await t.run((ctx) =>
    ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "binder", name: "Binder", lastUpdated: 0 }),
  );
  return { t, fx, boxId, binderId, me: t.withIdentity(ME), them: t.withIdentity(THEM) };
}
export type World = Awaited<ReturnType<typeof sharingWorld>>;

/** Run everything scheduled, and what it schedules. Needs fake `setTimeout`. */
export const run = (w: World) => w.t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(1000));

/** Every render queued on `stockPhotoPool`, in order. */
export const offers = (): Offer[] =>
  vi.mocked(stockPhotoPool.enqueueAction).mock.calls.map((call) => (call as unknown[])[2] as Offer);

/** `offers`, without when each was offered: what was asked for. */
export const offered = () => offers().map(({ offeredAt: _offeredAt, ...offer }) => offer);

/** Write the answer straight in, running none of what saying it would. */
export const consent = (w: World, allowed: boolean, userId = ME.subject) =>
  w.t.run(async (ctx) => {
    const profile = await ctx.db
      .query("userProfiles")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first();
    const stockPhotoConsent = { allowed, at: Date.now() };
    if (profile) await ctx.db.patch(profile._id, { stockPhotoConsent });
    else await ctx.db.insert("userProfiles", { userId, stockPhotoConsent });
  });

export const copyOf = (
  w: World,
  cardId: string,
  over: Partial<Omit<Doc<"collectionCopies">, "_id" | "_creationTime">> = {},
) =>
  w.t.run((ctx) =>
    ctx.db.insert("collectionCopies", {
      ownerId: ME.subject,
      cardId: cardId as Id<"cardChecklist">,
      variantId: w.fx.baseId,
      setId: w.fx.setId,
      homeId: w.binderId,
      quantity: 1,
      lastUpdated: 0,
      ...over,
    }),
  );

/** Land one photo on a side of a copy the way the app does, by hand or from a scan. */
export async function landPhoto(w: World, copyId: Id<"collectionCopies">, side: Side, scan = false) {
  const { photoId } = await w.t.mutation(internal.copyPhotos.reserveUpload, {
    ownerId: ME.subject,
    copyId,
    side,
    contentType: "image/jpeg",
    imageBytes: 300_000,
    thumbBytes: 20_000,
    ...(scan ? { source: "intake" as const, scan: { jobId: "job-1", entryIndex: side === "front" ? 0 : 1 } } : {}),
  });
  await w.t.mutation(internal.copyPhotos.commitUpload, { ownerId: ME.subject, photoId });
  return photoId;
}

export const startRun = (w: World, userId = ME.subject) =>
  w.t.run((ctx) =>
    ctx.db.insert("intakeRuns", { userId, jobId: "job-1", homeId: w.boxId, createdAt: 0, lastActivityAt: 0 }),
  );

/** A saved pair: its copy (and, split, its second copy), no scan landed yet. */
export async function savedPair(
  w: World,
  runId: Id<"intakeRuns">,
  cardId: Id<"cardChecklist">,
  over: Partial<Pick<Doc<"intakeMatches">, "band" | "versionBand" | "byUser">> & {
    split?: boolean;
    grading?: Doc<"collectionCopies">["grading"];
  } = {},
) {
  const { split, grading, ...verdict } = over;
  const copyId = await copyOf(w, cardId, grading ? { grading } : {});
  const restId = split ? await copyOf(w, cardId, { homeId: w.boxId }) : undefined;
  const matchId = await w.t.run(async (ctx) => {
    const pairId = await ctx.db.insert("placeholderPairs", {
      jobId: "job-1",
      userId: ME.subject,
      frontIndex: 0,
      backIndex: 1,
      confidence: "side-only",
      mechanism: "manual",
      score: 0,
    });
    return await ctx.db.insert("intakeMatches", {
      runId,
      userId: ME.subject,
      pairId,
      frontIndex: 0,
      backIndex: 1,
      readKey: "k",
      cardId,
      confidence: 100,
      band: "matched",
      reason: "numberAndPlayer",
      candidates: [],
      variations: [],
      ...verdict,
      savedCopyId: copyId,
      savedQuantity: 1,
      savedAt: 1,
      ...(restId ? { savedRestCopyId: restId, savedRestQuantity: 1 } : {}),
    });
  });
  return { matchId, copyId, restId };
}

/** A pair's scan landing on one side of one of its copies, as `attachSide` does it. */
export async function landScan(
  w: World,
  matchId: Id<"intakeMatches">,
  copyId: Id<"collectionCopies">,
  side: Side,
) {
  const photoId = await landPhoto(w, copyId, side, true);
  await w.t.mutation(internal.intakeRuns.recordIntakePhotoSide, { matchId, side, copyId });
  return photoId;
}

let tokens = 0;
/** A stock photo row written straight in: by default a waiting shared one of ME's. */
export const stockRow = (w: World, over: Partial<Omit<Doc<"catalogCardPhotos">, "_id" | "_creationTime">> = {}) =>
  w.t.run((ctx) =>
    ctx.db.insert("catalogCardPhotos", {
      cardId: w.fx.gooden1,
      side: "front",
      token: (tokens++).toString(16).padStart(32, "c"),
      contentType: "image/jpeg",
      imageBytes: 100,
      thumbBytes: 10,
      width: 750,
      height: 1000,
      status: "submitted",
      since: 1,
      source: "scan",
      addedBy: ME.subject,
      needsReview: true,
      ...over,
    }),
  );

export const stockRows = (w: World) => w.t.run((ctx) => ctx.db.query("catalogCardPhotos").collect());

export const changeVersion = (w: World, copyId: Id<"collectionCopies">, cardId: Id<"cardChecklist">) =>
  w.me.mutation(api.copyVersion.changeVersion, { copyId, cardId });
