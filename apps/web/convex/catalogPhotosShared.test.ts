/**
 * NEO-976 — stock photos made from shared card photos
 * (`convex/catalogPhotos.ts`): the offer onto `stockPhotoPool`; the one render
 * and every reason it drops a photo; live against waiting, first live photo
 * wins; the sweep keeping a waiting one; the admins' review list (no
 * collector data in it), approve, reject and Undo, one, up to 50 or a whole
 * checklist; and `syncStockReference` called wherever a card's live front
 * changes.
 *
 * `./stockReferences` is mocked: what the reference row becomes is its own
 * tests' business, here only that it is asked. The pool cannot be mounted by
 * convex-test, so its enqueue is spied. R2 and preprocess are a stubbed
 * `fetch`; `setTimeout` is faked so scheduled jobs stay queued.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { commitEditedPhoto, reserveEditPhoto, undoEditedPhoto } from "./copyPhotos";
import schema from "./schema";
import {
  CATALOG_PHOTO_COPY,
  MAX_REVIEW_PHOTOS_PER_CALL,
  REVIEW_CHECKLISTS_PAGE,
  REVIEW_CHECKLIST_BATCH,
  offerSharedPhoto,
} from "./catalogPhotos";
import { CATALOG_PHOTO_HOLD_MS } from "./lib/catalogPhotoRows";
import { stockPhotoPool } from "./stockPhotoPool";
import { syncStockReference } from "./stockReferences";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { cancelScheduled } from "../lib/testing/drain-scheduled";

vi.mock("./stockReferences", () => ({ syncStockReference: vi.fn(async () => {}) }));

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "collector_me_001" };
const ADMIN = { subject: "admin_003", role: "admin" };

type Row = Doc<"catalogCardPhotos">;
type Side = "front" | "back";
type Source = "scan" | "handPhoto" | "ownerLoad";

let instances: Array<ReturnType<typeof convexTest>> = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  vi.mocked(syncStockReference).mockClear();
});

afterEach(async () => {
  for (const t of instances) await cancelScheduled(t as never);
  instances = [];
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function setup() {
  vi.stubEnv("CONVEX_SITE_URL", "https://example.convex.site");
  const t = convexTest(schema, modules);
  instances.push(t);
  const fx = await seedCollectionCatalog(t);
  return { t, fx, me: t.withIdentity(ME), admin: t.withIdentity(ADMIN) };
}
type S = Awaited<ReturnType<typeof setup>>;

const rows = (s: S) => s.t.run(async (ctx) => await ctx.db.query("catalogCardPhotos").collect());
const rowOf = (s: S, id: Id<"catalogCardPhotos">) => s.t.run(async (ctx) => await ctx.db.get(id));
const photoRow = (s: S, id: Id<"collectionCopyPhotos">) => s.t.run(async (ctx) => await ctx.db.get(id));
const scheduled = (s: S) => s.t.run(async (ctx) => await ctx.db.system.query("_scheduled_functions").collect());
const synced = () => vi.mocked(syncStockReference).mock.calls.map((call) => call[1]);
const resetSync = () => vi.mocked(syncStockReference).mockClear();

let tokenSeq = 0;
const newToken = () => (tokenSeq++).toString(16).padStart(32, "b");

function consent(s: S, allowed: boolean, userId = ME.subject) {
  return s.t.run(async (ctx) => {
    const profile = await ctx.db
      .query("userProfiles")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .unique();
    const stockPhotoConsent = { allowed, at: Date.now() };
    if (profile) await ctx.db.patch(profile._id, { stockPhotoConsent });
    else await ctx.db.insert("userProfiles", { userId, stockPhotoConsent });
  });
}

/** A copy of `cardId` with a live photo on each side, and the photo ids by side. */
async function photographedCopy(s: S, cardId: Id<"cardChecklist">) {
  const { copyId } = await s.me.mutation(api.collection.addLineItem, { cardId, details: { quantity: 1 } });
  const photos = {} as Record<Side, Id<"collectionCopyPhotos">>;
  for (const side of ["front", "back"] as const) {
    const { photoId } = await s.t.mutation(internal.copyPhotos.reserveUpload, {
      ownerId: ME.subject,
      copyId,
      side,
      contentType: "image/jpeg",
      imageBytes: 300_000,
      thumbBytes: 20_000,
    });
    await s.t.mutation(internal.copyPhotos.commitUpload, { ownerId: ME.subject, photoId });
    photos[side] = photoId;
  }
  return { copyId, photos };
}

const files = (photoId: Id<"catalogCardPhotos">) => ({
  photoId,
  contentType: "image/jpeg" as const,
  imageBytes: 120_000,
  thumbBytes: 18_000,
  width: 750,
  height: 1000,
});

const begin = (s: S, copyPhotoId: Id<"collectionCopyPhotos">, cardId: Id<"cardChecklist">, source: Source = "scan") =>
  s.t.mutation(internal.catalogPhotos.beginSharedRender, { copyPhotoId, cardId, source, offeredAt: Date.now() });

const commit = (s: S, photoId: Id<"catalogCardPhotos">, goesLive: boolean) =>
  s.t.mutation(internal.catalogPhotos.commitRender, { ...files(photoId), goesLive });

/** One shared photo all the way: begun and committed. */
async function shared(
  s: S,
  copyPhotoId: Id<"collectionCopyPhotos">,
  cardId: Id<"cardChecklist">,
  goesLive: boolean,
  source: Source = "scan",
) {
  const started = await begin(s, copyPhotoId, cardId, source);
  if (!started) throw new Error("the render did not start");
  expect(await commit(s, started.photoId, goesLive)).toBe(true);
  return started.photoId;
}

/** A consenting collector's copy of #1 with both sides live or waiting. */
async function sharedPair(s: S, goesLive: boolean, cardId = s.fx.gooden1) {
  await consent(s, true);
  const copy = await photographedCopy(s, cardId);
  const front = await shared(s, copy.photos.front, cardId, goesLive);
  const back = await shared(s, copy.photos.back, cardId, goesLive);
  return { ...copy, front, back };
}

/** A sold copy's live photo: its line is gone. */
async function soldPhoto(ctx: { db: MutationCtx["db"] }, copyId: Id<"collectionCopies">) {
  return await ctx.db.insert("collectionCopyPhotos", {
    copyId,
    ownerId: ME.subject,
    side: "front",
    token: newToken(),
    contentType: "image/jpeg",
    imageBytes: 1,
    thumbBytes: 1,
    status: "live",
    since: 1,
  });
}

/** The id of a copy that has been sold. */
async function soldCopy(s: S) {
  await consent(s, true);
  const { copyId } = await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gooden1, details: { quantity: 1 } });
  await s.t.run((ctx) => ctx.db.delete(copyId));
  return copyId;
}

/** A shared-photo row written straight in. */
function insertShared(s: S, over: Partial<Omit<Row, "_id" | "_creationTime">> = {}) {
  return s.t.run(async (ctx) => {
    const cardId = over.cardId ?? s.fx.gooden1;
    return await ctx.db.insert("catalogCardPhotos", {
      cardId,
      side: "front",
      token: newToken(),
      contentType: "image/jpeg",
      imageBytes: 120_000,
      thumbBytes: 18_000,
      width: 750,
      height: 1000,
      status: "submitted",
      since: Date.now(),
      source: "scan",
      addedBy: ME.subject,
      needsReview: true,
      checklistId: (await ctx.db.get(cardId))!.selectorOptionId,
      ...over,
    });
  });
}

async function upload(s: S, cardId: Id<"cardChecklist">, side: Side) {
  const { photoId } = await s.t.mutation(internal.catalogPhotos.reserveUpload, {
    adminId: ADMIN.subject,
    cardId,
    side,
    contentType: "image/jpeg",
    imageBytes: 150_000,
    thumbBytes: 20_000,
  });
  await s.t.mutation(internal.catalogPhotos.commitUpload, { adminId: ADMIN.subject, photoId, width: 700, height: 1000 });
  return photoId;
}

const baseChecklist = (s: S) => s.t.run(async (ctx) => (await ctx.db.get(s.fx.gooden1))!.selectorOptionId);

/**
 * Run a whole-checklist pass's scheduled continuations to the end, from the
 * `ran` already run. Returns how many have run in all.
 */
async function drainChecklistPass(s: S, ran = 0): Promise<number> {
  for (;;) {
    const queued = (await scheduled(s)).filter((f) => f.name.includes("continueChecklistReview"));
    if (ran >= queued.length) return ran;
    await s.t.mutation(internal.catalogPhotos.continueChecklistReview, queued[ran].args[0] as never);
    ran += 1;
  }
}

describe("offerSharedPhoto", () => {
  test("queues one render on the stock photo pool and writes nothing until it starts", async () => {
    const s = await setup();
    await consent(s, true);
    const { photos } = await photographedCopy(s, s.fx.gooden1);
    const enqueue = vi.spyOn(stockPhotoPool, "enqueueAction").mockResolvedValue("work" as never);
    const args = {
      copyPhotoId: photos.front,
      cardId: s.fx.gooden1,
      source: "scan" as const,
      goesLive: true,
      offeredAt: Date.now(),
    };
    await s.t.run(async (ctx) => await offerSharedPhoto(ctx, args));
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue.mock.calls[0][2]).toEqual(args);
    expect(await rows(s)).toEqual([]);
  });
});

describe("a shared render", () => {
  test("starting one writes a pending row naming the copy, the photo, the owner and the checklist", async () => {
    const s = await setup();
    await consent(s, true);
    const { copyId, photos } = await photographedCopy(s, s.fx.gooden1);
    const started = await begin(s, photos.back, s.fx.gooden1, "handPhoto");
    expect(started?.from.token).toBe((await photoRow(s, photos.back))?.token);
    expect(await rowOf(s, started!.photoId)).toMatchObject({
      status: "pending",
      side: "back",
      source: "handPhoto",
      addedBy: ME.subject,
      copyId,
      copyPhotoId: photos.back,
      needsReview: true,
      checklistId: await baseChecklist(s),
    });
    // No ticket and no hourly cap applies.
    expect(await s.t.run(async (ctx) => await ctx.db.query("photoEditTickets").collect())).toEqual([]);
  });

  test("goesLive: the photo is live at once, not reviewed, and the reference is synced", async () => {
    const s = await setup();
    const { front } = await sharedPair(s, true);
    expect(await rowOf(s, front)).toMatchObject({ status: "live", needsReview: true });
    const [entry] = await s.admin.query(api.catalogPhotos.forCards, { cardIds: [s.fx.gooden1] });
    expect(entry.front?.photoId).toBe(front);
    expect(synced()).toContain(s.fx.gooden1);
  });

  test("not goesLive: it waits, shown only to admins", async () => {
    const s = await setup();
    const { front } = await sharedPair(s, false);
    const row = await rowOf(s, front);
    expect(row).toMatchObject({ status: "submitted", needsReview: true });
    expect(row?.requestId).toBeUndefined();
    expect(await s.admin.query(api.catalogPhotos.forCards, { cardIds: [s.fx.gooden1] })).toEqual([]);
    expect(synced()).toEqual([]);
  });

  const drops: Array<[string, (s: S, c: Awaited<ReturnType<typeof photographedCopy>>) => Promise<unknown>]> = [
    ["consent was withdrawn", (s) => consent(s, false)],
    ["the copy photo is gone", (s, c) => s.t.run((ctx) => ctx.db.delete(c.photos.front))],
    ["the copy photo was replaced", (s, c) => s.t.run((ctx) => ctx.db.patch(c.photos.front, { status: "replaced" }))],
    ["the photo was rejected before", (s, c) => s.t.run((ctx) => ctx.db.patch(c.photos.front, { stockRejected: true }))],
    ["the copy is on another card", (s, c) => s.t.run((ctx) => ctx.db.patch(c.copyId, { cardId: s.fx.strawberry2 }))],
    ["the copy is graded", (s, c) => s.t.run((ctx) => ctx.db.patch(c.copyId, { grading: { grader: "PSA", grade: "9" } }))],
    ["the copy is gone", (s, c) => s.t.run((ctx) => ctx.db.delete(c.copyId))],
    ["the card is gone", (s) => s.t.run((ctx) => ctx.db.delete(s.fx.gooden1))],
    ["the side has a live photo", (s) => insertShared(s, { status: "live", needsReview: undefined, source: "upload" })],
  ];

  test.each(drops)("never starts when %s", async (_why, change) => {
    const s = await setup();
    await consent(s, true);
    const copy = await photographedCopy(s, s.fx.gooden1);
    await change(s, copy);
    const before = (await rows(s)).length;
    expect(await begin(s, copy.photos.front, s.fx.gooden1)).toBeNull();
    expect(await rows(s)).toHaveLength(before);
  });

  test.each(drops)("drops the files at commit when %s during the render", async (_why, change) => {
    const s = await setup();
    await consent(s, true);
    const copy = await photographedCopy(s, s.fx.gooden1);
    const started = await begin(s, copy.photos.front, s.fx.gooden1);
    await change(s, copy);
    resetSync();
    expect(await commit(s, started!.photoId, true)).toBe(false);
    expect(await rowOf(s, started!.photoId)).toBeNull();
    expect(synced()).toEqual([]);
  });

  test("never asked is not consent", async () => {
    const s = await setup();
    const { photos } = await photographedCopy(s, s.fx.gooden1);
    expect(await begin(s, photos.front, s.fx.gooden1)).toBeNull();
  });

  test("ownerLoad takes a sold copy's photo, and still needs consent", async () => {
    const s = await setup();
    await consent(s, true);
    const copy = await photographedCopy(s, s.fx.gooden1);
    await s.t.run((ctx) => ctx.db.delete(copy.copyId));
    await shared(s, copy.photos.front, s.fx.gooden1, true, "ownerLoad");
    await consent(s, false);
    expect(await begin(s, copy.photos.back, s.fx.gooden1, "ownerLoad")).toBeNull();
  });

  test("ownerLoad still leaves a graded or moved copy out", async () => {
    const s = await setup();
    await consent(s, true);
    const copy = await photographedCopy(s, s.fx.gooden1);
    await s.t.run((ctx) => ctx.db.patch(copy.copyId, { grading: { grader: "PSA", grade: "9" } }));
    expect(await begin(s, copy.photos.front, s.fx.gooden1, "ownerLoad")).toBeNull();
    await s.t.run((ctx) => ctx.db.patch(copy.copyId, { grading: undefined, cardId: s.fx.strawberry2 }));
    expect(await begin(s, copy.photos.front, s.fx.gooden1, "ownerLoad")).toBeNull();
  });

  test.each([true, false])("two renders race: the first live photo wins (goesLive %s second)", async (second) => {
    const s = await setup();
    await consent(s, true);
    const one = await photographedCopy(s, s.fx.gooden1);
    const two = await photographedCopy(s, s.fx.gooden1);
    const a = await begin(s, one.photos.front, s.fx.gooden1);
    const b = await begin(s, two.photos.front, s.fx.gooden1);
    expect(await commit(s, a!.photoId, true)).toBe(true);
    expect(await commit(s, b!.photoId, second)).toBe(false);
    expect((await rows(s)).map((r) => [r._id, r.status])).toEqual([[a!.photoId, "live"]]);
  });

  test("a front/back swap during the render files the photo under its new side", async () => {
    const s = await setup();
    await consent(s, true);
    const copy = await photographedCopy(s, s.fx.gooden1);
    const started = await begin(s, copy.photos.front, s.fx.gooden1);
    await s.t.run((ctx) => ctx.db.patch(copy.photos.front, { side: "back" }));
    await commit(s, started!.photoId, true);
    expect((await rowOf(s, started!.photoId))?.side).toBe("back");
  });

  test("a failed render leaves a failed row, as any render does", async () => {
    const s = await setup();
    await consent(s, true);
    const copy = await photographedCopy(s, s.fx.gooden1);
    const started = await begin(s, copy.photos.front, s.fx.gooden1);
    await s.t.mutation(internal.catalogPhotos.failRender, { photoId: started!.photoId });
    const row = await rowOf(s, started!.photoId);
    expect(row?.status).toBe("failed");
    // Not a rejection: an Undo never brings it up as one.
    expect(
      await s.admin.mutation(api.catalogPhotos.undoRejectPhotos, { photoIds: [started!.photoId] }),
    ).toEqual({ restored: 0, sideTaken: 0, expired: 1 });
  });
});

describe("renderSharedPhoto (preprocess and R2 stubbed)", () => {
  function jpegOf(width: number, height: number, bytes = 400): Uint8Array {
    const head = [0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0];
    const out = new Uint8Array(bytes);
    out.set(head);
    out.set([0xff, 0xd9], bytes - 2);
    return out;
  }

  async function world({ render = 200, onRender }: { render?: number; onRender?: (s: S) => Promise<unknown> } = {}) {
    const s = await setup();
    vi.stubEnv("R2_ENDPOINT", "https://acct.r2.example");
    vi.stubEnv("R2_BUCKET", "photos");
    vi.stubEnv("R2_ACCESS_KEY_ID", "AKIDEXAMPLE");
    vi.stubEnv("R2_SECRET_ACCESS_KEY", "secret");
    vi.stubEnv("GOOGLE_APPLICATION_CREDENTIALS_B64", Buffer.from("{}").toString("base64"));
    vi.stubEnv("NEONBINDER_PREPROCESS_URL", "http://localhost:8081");
    vi.stubEnv("NEONBINDER_PREPROCESS_FAST_URL", "");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const log = { gets: [] as string[], puts: [] as string[], deletes: [] as string[], renders: 0 };
    vi.stubGlobal("fetch", (async (input: string | URL | Request, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const url = new URL(request.url);
      if (url.pathname === "/render-edit") {
        log.renders += 1;
        await onRender?.(s);
        const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
        // 422: refused outright, so there is no retry wait.
        if (render !== 200) return new Response("{}", { status: render });
        return new Response(
          JSON.stringify({
            image: { width: 700, height: 1000, size_bytes: 400, data_b64: b64(jpegOf(700, 1000)) },
            thumb: { width: 252, height: 360, size_bytes: 60, data_b64: b64(jpegOf(252, 360, 60)) },
            content_type: "image/jpeg",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.host === "acct.r2.example") {
        const key = decodeURIComponent(url.pathname.replace(/^\/photos\//, ""));
        if (request.method === "PUT") log.puts.push(key);
        else if (request.method === "DELETE") log.deletes.push(key);
        else {
          log.gets.push(key);
          const body = Buffer.from(jpegOf(1600, 1200));
          return new Response(body, { status: 200, headers: { "content-length": String(body.byteLength) } });
        }
        return new Response(null, { status: request.method === "DELETE" ? 204 : 200 });
      }
      throw new Error(`unexpected fetch ${url.toString()}`);
    }) as unknown as typeof fetch);
    await consent(s, true);
    const copy = await photographedCopy(s, s.fx.gooden1);
    const run = (goesLive: boolean) =>
      s.t.action(internal.photoEdits.renderSharedPhoto, {
        copyPhotoId: copy.photos.front,
        cardId: s.fx.gooden1,
        source: "scan",
        goesLive,
        offeredAt: Date.now(),
      });
    return { s, copy, run, log };
  }

  test.each([
    [true, "live", "live"],
    [false, "waiting", "submitted"],
  ] as const)("goesLive %s reads the copy photo from R2 and answers %s", async (goesLive, answer, status) => {
    const w = await world();
    expect(await w.run(goesLive)).toBe(answer);
    const token = (await photoRow(w.s, w.copy.photos.front))!.token;
    expect(w.log.gets).toEqual([`copy-photos/${token}/image.jpg`]);
    const [row] = await rows(w.s);
    expect(row).toMatchObject({ status, width: 700, height: 1000 });
    expect(w.log.puts.sort()).toEqual([
      `catalog-photos/${row.token}/image.jpg`,
      `catalog-photos/${row.token}/thumb.jpg`,
    ]);
    expect(w.log.deletes).toEqual([]);
  });

  test("a photo that may not be used is never rendered", async () => {
    const w = await world();
    await consent(w.s, false);
    expect(await w.run(true)).toBe("dropped");
    expect(w.log.renders).toBe(0);
  });

  test("consent withdrawn mid-render: the files written are deleted and no row is left", async () => {
    const w = await world({ onRender: (s) => consent(s, false) });
    expect(await w.run(true)).toBe("dropped");
    expect(await rows(w.s)).toEqual([]);
    expect(w.log.deletes.sort()).toEqual(w.log.puts.sort());
    expect(w.log.puts).toHaveLength(2);
  });

  test("a refused render is failed, with the row left for the sweep", async () => {
    const w = await world({ render: 422 });
    expect(await w.run(true)).toBe("failed");
    expect((await rows(w.s)).map((r) => r.status)).toEqual(["failed"]);
    // The log says a render failed and its code, never the error or whose photo.
    const lines = vi.mocked(console.warn).mock.calls.map((call) => String(call[0]));
    expect(lines.filter((line) => line.startsWith("[renderCatalogPhoto]"))).toEqual([
      "[renderCatalogPhoto] render failed (no code)",
    ]);
  });
});

describe("the hourly sweep", () => {
  test("keeps a waiting shared photo however old, and takes one whose card is gone", async () => {
    const s = await setup();
    const old = Date.now() - 10 * CATALOG_PHOTO_HOLD_MS;
    const waiting = await insertShared(s, { since: old });
    const gone = await insertShared(s, { since: old + 1, cardId: s.fx.strawberry2 });
    const stuck = await insertShared(s, { since: old, status: "pending" });
    await s.t.run((ctx) => ctx.db.delete(s.fx.strawberry2));
    expect(await s.t.mutation(internal.catalogPhotos.sweepCatalogPhotos, {})).toEqual({
      pending: 1,
      replaced: 0,
      failed: 0,
      orphaned: 1,
    });
    expect(await rowOf(s, waiting)).not.toBeNull();
    expect(await rowOf(s, gone)).toBeNull();
    expect(await rowOf(s, stuck)).toBeNull();
  });
});

describe("the review list is admin-only", () => {
  test("every call refuses a collector and an anonymous caller, and changes nothing", async () => {
    const s = await setup();
    const { front } = await sharedPair(s, true);
    const checklistId = await baseChecklist(s);
    const before = await rows(s);
    const calls = (c: typeof s.me) => [
      () => c.query(api.catalogPhotos.reviewChecklists, {}),
      () => c.query(api.catalogPhotos.reviewChecklist, { checklistId }),
      () => c.query(api.catalogPhotos.reviewPhotos, { checklistId, paginationOpts: { numItems: 10, cursor: null } }),
      () => c.mutation(api.catalogPhotos.approvePhotos, { photoIds: [front] }),
      () => c.mutation(api.catalogPhotos.rejectPhotos, { photoIds: [front] }),
      () => c.mutation(api.catalogPhotos.undoRejectPhotos, { photoIds: [front] }),
      () => c.mutation(api.catalogPhotos.approveChecklist, { checklistId }),
      () => c.mutation(api.catalogPhotos.rejectChecklist, { checklistId }),
      () => c.mutation(api.catalogPhotos.undoRejectChecklist, { checklistId, rejectedAt: Date.now() }),
    ];
    for (const call of calls(s.me)) await expect(call()).rejects.toThrow(/admin access required/i);
    for (const call of calls(s.t as never)) await expect(call()).rejects.toThrow(/not authenticated/i);
    expect(await rows(s)).toEqual(before);
  });
});

describe("reviewCount (the counts on the admin tabs and the Shared photos chip)", () => {
  const count = (s: S) => s.admin.query(api.catalogPhotos.reviewCount, {});

  test("counts the photos the list shows: live but not reviewed, and waiting", async () => {
    const s = await setup();
    expect(await count(s)).toEqual({ count: 0, more: false });
    await insertShared(s, { status: "live" });
    await insertShared(s, { status: "submitted", side: "back" });
    // A second checklist's counts too.
    await insertShared(s, { cardId: s.fx.gold1, status: "submitted" });
    expect(await count(s)).toEqual({ count: 3, more: false });
  });

  test("leaves out rows with nothing to review", async () => {
    const s = await setup();
    // Each keeps `needsReview`, as a row that leaves `live` does.
    for (const status of ["pending", "replaced", "failed"] as const) await insertShared(s, { status });
    // Reviewed: live, and waiting on a request (a suggestion), neither carries `needsReview`.
    await insertShared(s, { status: "live", needsReview: undefined });
    await insertShared(s, { status: "submitted", needsReview: undefined, source: "suggestion" });
    expect(await count(s)).toEqual({ count: 0, more: false });
  });

  test("drops one as it is approved", async () => {
    const s = await setup();
    const id = await insertShared(s, { status: "live" });
    await insertShared(s, { status: "submitted", side: "back" });
    await s.admin.mutation(api.catalogPhotos.approvePhotos, { photoIds: [id] });
    expect(await count(s)).toEqual({ count: 1, more: false });
  });

  test.each([
    ["exactly the cap", 50, 49, { count: 99, more: false }],
    ["one past it, over the two statuses", 50, 50, { count: 99, more: true }],
    ["past it in live alone", 101, 1, { count: 99, more: true }],
    ["the cap in live, one waiting", 99, 1, { count: 99, more: true }],
  ])("is capped: %s", async (_name, live, waiting, want) => {
    const s = await setup();
    for (let i = 0; i < live; i++) await insertShared(s, { status: "live" });
    for (let i = 0; i < waiting; i++) await insertShared(s, { status: "submitted" });
    expect(await count(s)).toEqual(want);
  });

  test("refuses a collector and an anonymous caller", async () => {
    const s = await setup();
    await expect(s.me.query(api.catalogPhotos.reviewCount, {})).rejects.toThrow(/admin access required/i);
    await expect(s.t.query(api.catalogPhotos.reviewCount, {})).rejects.toThrow(/not authenticated/i);
  });
});

describe("reading the review list", () => {
  test("one checklist by id has its title, sport and counts, and 0 once nothing is left", async () => {
    const s = await setup();
    const checklistId = await baseChecklist(s);
    const id = await insertShared(s, { status: "live" });
    const one = () => s.admin.query(api.catalogPhotos.reviewChecklist, { checklistId });
    expect(await one()).toMatchObject({
      checklistId,
      liveCount: 1,
      waitingCount: 0,
      more: false,
      set: { name: "Topps Chrome", sport: { name: "Baseball" } },
      variant: { name: "Base" },
    });
    await s.admin.mutation(api.catalogPhotos.approvePhotos, { photoIds: [id] });
    expect(await one()).toMatchObject({ liveCount: 0, waitingCount: 0, set: { name: "Topps Chrome" } });
    expect(await s.admin.query(api.catalogPhotos.reviewChecklist, { checklistId: "nope" })).toBeNull();
  });

  test("counts live and waiting per checklist, leaving out rows with nothing to review", async () => {
    const s = await setup();
    await insertShared(s, { status: "live" });
    await insertShared(s, { status: "submitted", side: "back" });
    await insertShared(s, { status: "submitted", side: "back" });
    for (const status of ["pending", "replaced", "failed"] as const) await insertShared(s, { status });
    // A checklist holding only a replaced row is not listed.
    await insertShared(s, { cardId: s.fx.gold1, status: "replaced" });
    const list = await s.admin.query(api.catalogPhotos.reviewChecklists, {});
    expect(list.next).toBeNull();
    expect(list.checklists).toHaveLength(1);
    expect(list.checklists[0]).toMatchObject({
      checklistId: await baseChecklist(s),
      liveCount: 1,
      waitingCount: 2,
      more: false,
      variant: { name: "Base" },
      set: { name: "Topps Chrome" },
    });
  });

  test("puts checklists with waiting photos first", async () => {
    const s = await setup();
    const base = await baseChecklist(s);
    const parentId = await s.t.run(async (ctx) => (await ctx.db.get(base))!.parentId!);
    const [liveOnly, waiting] = await s.t.run(async (ctx) => {
      const ids = [];
      for (const value of ["Insert A", "Insert B"]) {
        ids.push(
          await ctx.db.insert("selectorOptions", {
            level: "variantType",
            value,
            platformData: {},
            children: [],
            parentId,
            lastUpdated: 1,
          }),
        );
      }
      return ids;
    });
    // Ids go in the order made, so today's order alone would put the live-only one first.
    await insertShared(s, { checklistId: liveOnly, status: "live" });
    await insertShared(s, { checklistId: waiting });
    const list = await s.admin.query(api.catalogPhotos.reviewChecklists, {});
    expect(list.checklists.map((c) => c.checklistId)).toEqual([waiting, liveOnly]);
  });

  test("says a waiting photo's side is taken, and that it was added by hand", async () => {
    const s = await setup();
    await insertShared(s, { status: "live" });
    await insertShared(s, { source: "handPhoto" });
    await insertShared(s, { side: "back" });
    const out = await s.admin.query(api.catalogPhotos.reviewPhotos, {
      checklistId: await baseChecklist(s),
      paginationOpts: { numItems: 10, cursor: null },
    });
    expect(out.page.map((p) => [p.state, p.side, p.sideTaken, p.byHand])).toEqual([
      ["live", "front", false, false],
      ["waiting", "front", true, true],
      ["waiting", "back", false, false],
    ]);
  });

  test("pages by checklist", async () => {
    const s = await setup();
    const total = REVIEW_CHECKLISTS_PAGE + 2;
    const base = await baseChecklist(s);
    const parentId = await s.t.run(async (ctx) => (await ctx.db.get(base))!.parentId!);
    for (let i = 0; i < total; i++) {
      const checklistId = await s.t.run((ctx) =>
        ctx.db.insert("selectorOptions", {
          level: "variantType",
          value: `Insert ${i}`,
          platformData: {},
          children: [],
          parentId,
          lastUpdated: 1,
        }),
      );
      await insertShared(s, { checklistId });
    }
    const first = await s.admin.query(api.catalogPhotos.reviewChecklists, {});
    expect(first.checklists).toHaveLength(REVIEW_CHECKLISTS_PAGE);
    const rest = await s.admin.query(api.catalogPhotos.reviewChecklists, { after: first.next! });
    expect(rest.next).toBeNull();
    const all = [...first.checklists, ...rest.checklists].map((c) => c.checklistId);
    expect(new Set(all).size).toBe(total);
  });

  test("lists one checklist's photos with the card, pairs together, and nothing about the collector", async () => {
    const s = await setup();
    const { front, back } = await sharedPair(s, true);
    await insertShared(s, { cardId: s.fx.strawberry2, status: "submitted" });
    await insertShared(s, { status: "replaced" });
    const out = await s.admin.query(api.catalogPhotos.reviewPhotos, {
      checklistId: await baseChecklist(s),
      paginationOpts: { numItems: 50, cursor: null },
    });
    expect(out.isDone).toBe(true);
    expect(out.page.map((p) => [p.photoId === front, p.photoId === back, p.side, p.state])).toEqual([
      [true, false, "front", "live"],
      [false, true, "back", "live"],
      [false, false, "front", "waiting"],
    ]);
    expect(out.page[0].pairKey).toBe(out.page[1].pairKey);
    expect(out.page[0].pairKey).not.toBe(out.page[2].pairKey);
    expect(out.page[0].card).toMatchObject({ cardNumber: "1", players: [{ name: "Dwight Gooden" }] });
    expect(out.page[0].imageUrl).toContain("/catalog-photo/");
    expect(JSON.stringify(out)).not.toContain(ME.subject);
    expect(JSON.stringify(out)).not.toContain("addedBy");
    expect(JSON.stringify(out)).not.toContain("sharedBy");
    const { copyId, copyPhotoId } = (await rowOf(s, front))!;
    expect(JSON.stringify(out)).not.toContain(copyId);
    expect(JSON.stringify(out)).not.toContain(copyPhotoId);
  });

  test("a page is capped", async () => {
    const s = await setup();
    for (let i = 0; i < MAX_REVIEW_PHOTOS_PER_CALL + 3; i++) await insertShared(s);
    const out = await s.admin.query(api.catalogPhotos.reviewPhotos, {
      checklistId: await baseChecklist(s),
      paginationOpts: { numItems: 500, cursor: null },
    });
    expect(out.page).toHaveLength(MAX_REVIEW_PHOTOS_PER_CALL);
    expect(out.isDone).toBe(false);
  });
});

describe("approve", () => {
  test("a live photo is marked reviewed and re-ranked", async () => {
    const s = await setup();
    const { front, back } = await sharedPair(s, true);
    resetSync();
    expect(await s.admin.mutation(api.catalogPhotos.approvePhotos, { photoIds: [front, back] })).toEqual({
      approved: 2,
      dropped: 0,
      skipped: 0,
    });
    const row = await rowOf(s, front);
    expect(row).toMatchObject({ status: "live" });
    expect(row?.needsReview).toBeUndefined();
    expect(row?.checklistId).toBeUndefined();
    expect(synced()).toContain(s.fx.gooden1);
  });

  test("a waiting photo goes live", async () => {
    const s = await setup();
    const { front } = await sharedPair(s, false);
    await s.admin.mutation(api.catalogPhotos.approvePhotos, { photoIds: [front] });
    const row = await rowOf(s, front);
    expect(row).toMatchObject({ status: "live" });
    expect(row?.needsReview).toBeUndefined();
    expect(synced()).toEqual([s.fx.gooden1]);
  });

  test("a waiting photo whose side has filled is dropped, its files with it", async () => {
    const s = await setup();
    const { front } = await sharedPair(s, false);
    await upload(s, s.fx.gooden1, "front");
    expect(await s.admin.mutation(api.catalogPhotos.approvePhotos, { photoIds: [front] })).toEqual({
      approved: 0,
      dropped: 1,
      skipped: 0,
    });
    expect(await rowOf(s, front)).toBeNull();
  });

  test("two waiting photos for one side in one call: the first goes live, the other is dropped", async () => {
    const s = await setup();
    await consent(s, true);
    const one = await photographedCopy(s, s.fx.gooden1);
    const two = await photographedCopy(s, s.fx.gooden1);
    const a = await shared(s, one.photos.front, s.fx.gooden1, false);
    const b = await shared(s, two.photos.front, s.fx.gooden1, false);
    expect(await s.admin.mutation(api.catalogPhotos.approvePhotos, { photoIds: [a, b, a] })).toEqual({
      approved: 1,
      dropped: 1,
      skipped: 0,
    });
    expect((await rows(s)).map((r) => [r._id, r.status])).toEqual([[a, "live"]]);
  });

  /** Turn a copy's live photo by hand, landed; and take that back. */
  async function turn(s: S, copyId: Id<"collectionCopies">, photoId: Id<"collectionCopyPhotos">) {
    const { token } = (await photoRow(s, photoId))!;
    return await s.t.run(async (ctx) => {
      const edit = await reserveEditPhoto(ctx, {
        ownerId: ME.subject,
        copyId,
        side: "front",
        expectToken: token,
        pendingEdit: { turns: 1, crop: null, version: 0, requestedAt: Date.now(), status: "rendering" },
      });
      const out = await commitEditedPhoto(ctx, {
        ownerId: ME.subject,
        photoId: edit.photoId,
        expectToken: token,
        contentType: "image/jpeg",
        imageBytes: 100,
        thumbBytes: 10,
      });
      expect(out.ok).toBe(true);
      return edit.photoId;
    });
  }

  type Waiting = Awaited<ReturnType<typeof sharedPair>>;
  const gone: Array<[string, (s: S, w: Waiting) => Promise<unknown>]> = [
    ["sharing was turned off", (s) => consent(s, false)],
    ["the photo was rejected", (s, w) => s.t.run((ctx) => ctx.db.patch(w.photos.front, { stockRejected: true }))],
    ["the copy is graded", (s, w) => s.t.run((ctx) => ctx.db.patch(w.copyId, { grading: { grader: "PSA", grade: "9" } }))],
    ["the copy is on another card", (s, w) => s.t.run((ctx) => ctx.db.patch(w.copyId, { cardId: s.fx.strawberry2 }))],
    ["the photo was taken off the copy", (s, w) => s.me.mutation(api.copyPhotos.remove, { copyId: w.copyId, side: "front" })],
    ["another upload took its place", async (s, w) => {
      const { photoId } = await s.t.mutation(internal.copyPhotos.reserveUpload, {
        ownerId: ME.subject,
        copyId: w.copyId,
        side: "front",
        contentType: "image/jpeg",
        imageBytes: 300_000,
        thumbBytes: 20_000,
      });
      await s.t.mutation(internal.copyPhotos.commitUpload, { ownerId: ME.subject, photoId });
    }],
  ];

  test.each(gone)("a waiting photo is dropped, never published, once %s", async (_why, change) => {
    const s = await setup();
    const w = await sharedPair(s, false);
    await change(s, w);
    expect(await s.admin.mutation(api.catalogPhotos.approvePhotos, { photoIds: [w.front] })).toEqual({
      approved: 0,
      dropped: 1,
      skipped: 0,
    });
    expect(await rowOf(s, w.front)).toBeNull();
    expect(synced()).toEqual([]);
  });

  test("a waiting photo from before sharing was turned off and on again is dropped", async () => {
    const s = await setup();
    const { front } = await sharedPair(s, false);
    // Off, then on: written straight in, as if the drop had not reached the row.
    await consent(s, false);
    await consent(s, true);
    const made = (await rowOf(s, front))!._creationTime;
    await s.t.run(async (ctx) => {
      const profile = await ctx.db
        .query("userProfiles")
        .withIndex("by_user", (q) => q.eq("userId", ME.subject))
        .first();
      await ctx.db.patch(profile!._id, { stockPhotoConsent: { allowed: true, at: Math.ceil(made) + 1 } });
    });
    expect(await s.admin.mutation(api.catalogPhotos.approvePhotos, { photoIds: [front] })).toEqual({
      approved: 0,
      dropped: 1,
      skipped: 0,
    });
    expect(await rowOf(s, front)).toBeNull();
    expect(synced()).toEqual([]);
  });

  test("a whole checklist's approval asks the same", async () => {
    const s = await setup();
    await sharedPair(s, false);
    await consent(s, false);
    const out = await s.admin.mutation(api.catalogPhotos.approveChecklist, { checklistId: await baseChecklist(s) });
    expect(out).toEqual({ approved: 0, dropped: 2, more: false });
    expect(await rows(s)).toEqual([]);
  });

  test("a waiting photo whose copy has sold may still be approved", async () => {
    const s = await setup();
    const { front, copyId } = await sharedPair(s, false);
    await s.t.run((ctx) => ctx.db.delete(copyId));
    expect(await s.admin.mutation(api.catalogPhotos.approvePhotos, { photoIds: [front] })).toMatchObject({ approved: 1 });
    expect(await rowOf(s, front)).toMatchObject({ status: "live" });
  });

  test("one whose sides the collector has swapped since goes live on the side it is on now", async () => {
    const s = await setup();
    const { front, back, copyId } = await sharedPair(s, false);
    await s.me.mutation(api.copyPhotos.swap, { copyId });
    expect(await s.admin.mutation(api.catalogPhotos.approvePhotos, { photoIds: [front, back] })).toMatchObject({
      approved: 2,
    });
    expect(await rowOf(s, front)).toMatchObject({ status: "live", side: "back" });
    expect(await rowOf(s, back)).toMatchObject({ status: "live", side: "front" });
  });

  test("one the collector has turned since still stands, after the old picture is swept and after an Undo", async () => {
    const s = await setup();
    const { front, copyId, photos } = await sharedPair(s, false);
    const edited = await turn(s, copyId, photos.front);
    expect((await rowOf(s, front))?.copyPhotoId).toBe(edited);
    await s.t.run((ctx) => undoEditedPhoto(ctx, { ownerId: ME.subject, copyId, photoId: edited }));
    expect((await rowOf(s, front))?.copyPhotoId).toBe(photos.front);
    const again = await turn(s, copyId, photos.front);
    await s.t.run((ctx) => ctx.db.delete(photos.front));
    expect(await s.admin.mutation(api.catalogPhotos.approvePhotos, { photoIds: [front] })).toMatchObject({ approved: 1 });
    expect(await rowOf(s, front)).toMatchObject({ status: "live", copyPhotoId: again });
  });

  test("a rejection undone while an edit renders does not stick to the edit", async () => {
    const s = await setup();
    const { front, copyId, photos } = await sharedPair(s, false);
    await s.admin.mutation(api.catalogPhotos.rejectPhotos, { photoIds: [front] });
    const pending = await s.t.run(async (ctx) => {
      const { token } = (await ctx.db.get(photos.front))!;
      const { photoId } = await reserveEditPhoto(ctx, {
        ownerId: ME.subject,
        copyId,
        side: "front",
        expectToken: token,
        pendingEdit: { turns: 1, crop: null, version: 0, requestedAt: Date.now(), status: "rendering" },
      });
      return { photoId, expectToken: token };
    });
    await s.admin.mutation(api.catalogPhotos.undoRejectPhotos, { photoIds: [front] });
    await s.t.run((ctx) =>
      commitEditedPhoto(ctx, {
        ownerId: ME.subject,
        ...pending,
        contentType: "image/jpeg",
        imageBytes: 100,
        thumbBytes: 10,
      }),
    );
    const edited = await photoRow(s, pending.photoId);
    expect(edited?.status).toBe("live");
    expect(edited?.stockRejected).toBeUndefined();
  });

  test("a rejection after a turn is not lost by undoing the turn, nor its Undo", async () => {
    const s = await setup();
    const { front, copyId, photos } = await sharedPair(s, false);
    const edited = await turn(s, copyId, photos.front);
    await s.admin.mutation(api.catalogPhotos.rejectPhotos, { photoIds: [front] });
    await s.t.run((ctx) => undoEditedPhoto(ctx, { ownerId: ME.subject, copyId, photoId: edited }));
    expect(await photoRow(s, photos.front)).toMatchObject({ status: "live", stockRejected: true });
    await s.admin.mutation(api.catalogPhotos.undoRejectPhotos, { photoIds: [front] });
    expect((await photoRow(s, photos.front))?.stockRejected).toBeUndefined();
  });

  test("an id with nothing to review is skipped", async () => {
    const s = await setup();
    const uploaded = await upload(s, s.fx.gooden1, "front");
    expect(await s.admin.mutation(api.catalogPhotos.approvePhotos, { photoIds: [uploaded] })).toEqual({
      approved: 0,
      dropped: 0,
      skipped: 1,
    });
  });

  test.each(["approvePhotos", "rejectPhotos", "undoRejectPhotos"] as const)(
    "%s refuses more than the limit and writes nothing",
    async (name) => {
      const s = await setup();
      const photoIds = [];
      for (let i = 0; i <= MAX_REVIEW_PHOTOS_PER_CALL; i++) photoIds.push(await insertShared(s));
      const before = await rows(s);
      await expect(s.admin.mutation(api.catalogPhotos[name], { photoIds })).rejects.toThrow(
        CATALOG_PHOTO_COPY.tooManyPicked,
      );
      expect(await rows(s)).toEqual(before);
    },
  );
});

describe("an ordinary remove of a shared photo", () => {
  test.each([true, false])("marks the scan so it is not offered again, and Undo lifts it (approved first: %s)", async (approved) => {
    const s = await setup();
    const { front, photos } = await sharedPair(s, true);
    if (approved) await s.admin.mutation(api.catalogPhotos.approvePhotos, { photoIds: [front] });
    await s.admin.mutation(api.catalogPhotos.remove, { cardId: s.fx.gooden1, side: "front" });
    expect((await photoRow(s, photos.front))?.stockRejected).toBe(true);
    expect((await photoRow(s, photos.back))?.stockRejected).toBeUndefined();
    expect(await begin(s, photos.front, s.fx.gooden1)).toBeNull();
    await s.admin.mutation(api.catalogPhotos.undoRemove, { photoId: front });
    expect((await photoRow(s, photos.front))?.stockRejected).toBeUndefined();
    expect((await rowOf(s, front))?.status).toBe("live");
  });

  test("of an admin's own upload marks nobody's photo", async () => {
    const s = await setup();
    const { photos } = await photographedCopy(s, s.fx.gooden1);
    await upload(s, s.fx.gooden1, "front");
    await s.admin.mutation(api.catalogPhotos.remove, { cardId: s.fx.gooden1, side: "front" });
    expect((await photoRow(s, photos.front))?.stockRejected).toBeUndefined();
  });
});

describe("reject and Undo", () => {
  test("a live photo comes down, the collector's photo is marked, and Undo puts both back", async () => {
    const s = await setup();
    const { front, photos } = await sharedPair(s, true);
    resetSync();
    expect(await s.admin.mutation(api.catalogPhotos.rejectPhotos, { photoIds: [front] })).toEqual({
      rejected: [front],
      skipped: 0,
    });
    expect((await rowOf(s, front))?.status).toBe("replaced");
    expect((await photoRow(s, photos.front))?.stockRejected).toBe(true);
    expect((await photoRow(s, photos.back))?.stockRejected).toBeUndefined();
    expect(synced()).toEqual([s.fx.gooden1]);
    // The same scan is not offered again.
    expect(await begin(s, photos.front, s.fx.gooden1)).toBeNull();

    resetSync();
    expect(await s.admin.mutation(api.catalogPhotos.undoRejectPhotos, { photoIds: [front] })).toEqual({
      restored: 1,
      sideTaken: 0,
      expired: 0,
    });
    expect(await rowOf(s, front)).toMatchObject({ status: "live", needsReview: true });
    expect((await photoRow(s, photos.front))?.stockRejected).toBeUndefined();
    expect(synced()).toEqual([s.fx.gooden1]);
  });

  test("a waiting photo is taken off the list, unserved, and only its rejection's Undo returns it", async () => {
    const s = await setup();
    const { front, photos } = await sharedPair(s, false);
    await s.admin.mutation(api.catalogPhotos.rejectPhotos, { photoIds: [front] });
    const row = (await rowOf(s, front))!;
    expect(row.status).toBe("failed");
    expect(await s.t.query(internal.catalogPhotos.servedByToken, { token: row.token })).toBeNull();
    expect((await photoRow(s, photos.front))?.stockRejected).toBe(true);
    await expect(s.admin.mutation(api.catalogPhotos.undoRemove, { photoId: front })).rejects.toThrow(
      CATALOG_PHOTO_COPY.cantUndo,
    );
    await s.admin.mutation(api.catalogPhotos.undoRejectPhotos, { photoIds: [front] });
    expect(await rowOf(s, front)).toMatchObject({ status: "submitted", needsReview: true });
    expect((await photoRow(s, photos.front))?.stockRejected).toBeUndefined();
  });

  test("the sweep deletes a rejected photo once Undo's hour is past, and the mark stays", async () => {
    const s = await setup();
    const { front, back, photos } = await sharedPair(s, true);
    await s.admin.mutation(api.catalogPhotos.rejectPhotos, { photoIds: [front, back] });
    const old = Date.now() - CATALOG_PHOTO_HOLD_MS - 1000;
    await s.t.run(async (ctx) => {
      await ctx.db.patch(front, { since: old });
      await ctx.db.patch(back, { since: old });
    });
    expect(await s.admin.mutation(api.catalogPhotos.undoRejectPhotos, { photoIds: [front] })).toEqual({
      restored: 0,
      sideTaken: 0,
      expired: 1,
    });
    await s.t.mutation(internal.catalogPhotos.sweepCatalogPhotos, {});
    expect(await rows(s)).toEqual([]);
    expect((await photoRow(s, photos.front))?.stockRejected).toBe(true);
  });

  test("Undo leaves a side that has a new photo alone", async () => {
    const s = await setup();
    const { front, photos } = await sharedPair(s, true);
    await s.admin.mutation(api.catalogPhotos.rejectPhotos, { photoIds: [front] });
    await upload(s, s.fx.gooden1, "front");
    expect(await s.admin.mutation(api.catalogPhotos.undoRejectPhotos, { photoIds: [front] })).toEqual({
      restored: 0,
      sideTaken: 1,
      expired: 0,
    });
    expect((await photoRow(s, photos.front))?.stockRejected).toBe(true);
  });

  test("the mark goes on the copy's current photo and the one it was made from", async () => {
    const s = await setup();
    const { front, copyId, photos } = await sharedPair(s, true);
    const { photoId: newer } = await s.t.mutation(internal.copyPhotos.reserveUpload, {
      ownerId: ME.subject,
      copyId,
      side: "front",
      contentType: "image/jpeg",
      imageBytes: 300_000,
      thumbBytes: 20_000,
    });
    await s.t.mutation(internal.copyPhotos.commitUpload, { ownerId: ME.subject, photoId: newer });
    await s.admin.mutation(api.catalogPhotos.rejectPhotos, { photoIds: [front] });
    expect((await photoRow(s, newer))?.stockRejected).toBe(true);
    expect((await photoRow(s, photos.front))?.stockRejected).toBe(true);
  });

  test("after an admin's swap the mark still goes on the side the photo came from", async () => {
    const s = await setup();
    const { front, photos } = await sharedPair(s, true);
    await s.admin.mutation(api.catalogPhotos.swap, { cardId: s.fx.gooden1 });
    await s.admin.mutation(api.catalogPhotos.rejectPhotos, { photoIds: [front] });
    expect((await photoRow(s, photos.front))?.stockRejected).toBe(true);
    expect((await photoRow(s, photos.back))?.stockRejected).toBeUndefined();
  });

  test.each(["savedCopyId", "savedRestCopyId"] as const)(
    "a split save: the other line's photo on that side is marked too (rejected line is %s)",
    async (mine) => {
      const s = await setup();
      const { front, copyId } = await sharedPair(s, true);
      const other = await photographedCopy(s, s.fx.gooden1);
      const lines =
        mine === "savedCopyId"
          ? { savedCopyId: copyId, savedRestCopyId: other.copyId }
          : { savedCopyId: other.copyId, savedRestCopyId: copyId };
      await s.t.run(async (ctx) => {
        const runId = await ctx.db.insert("intakeRuns", {
          userId: ME.subject,
          jobId: "job",
          homeId: (await ctx.db.get(copyId))!.homeId,
          createdAt: 1,
          lastActivityAt: 1,
        } as never);
        const pairId = await ctx.db.insert("placeholderPairs", {
          jobId: "job",
          userId: ME.subject,
          frontIndex: 0,
          backIndex: 1,
          confidence: "exact",
          mechanism: "adjacency",
          score: 1,
        } as never);
        await ctx.db.insert("intakeMatches", {
          runId,
          userId: ME.subject,
          pairId,
          frontIndex: 0,
          backIndex: 1,
          readKey: "k",
          confidence: 1,
          band: "matched",
          reason: "numberAndPlayer",
          candidates: [],
          variations: [],
          ...lines,
        } as never);
      });
      await s.admin.mutation(api.catalogPhotos.rejectPhotos, { photoIds: [front] });
      expect((await photoRow(s, other.photos.front))?.stockRejected).toBe(true);
      expect((await photoRow(s, other.photos.back))?.stockRejected).toBeUndefined();
      await s.admin.mutation(api.catalogPhotos.undoRejectPhotos, { photoIds: [front] });
      expect((await photoRow(s, other.photos.front))?.stockRejected).toBeUndefined();
    },
  );
});

describe("a whole checklist", () => {
  const total = REVIEW_CHECKLIST_BATCH * 2 + 7;

  async function many(s: S, status: "live" | "submitted") {
    const card = await s.t.run(async (ctx) => (await ctx.db.get(s.fx.gooden1))!);
    const copyId = await soldCopy(s);
    // One card per row, so each has its own side to fill.
    return await s.t.run(async (ctx) => {
      const { _id, _creationTime, ...fields } = card;
      const ids: Array<Id<"catalogCardPhotos">> = [];
      for (let i = 0; i < total; i++) {
        const cardId = await ctx.db.insert("cardChecklist", { ...fields, cardNumber: `${i}` });
        ids.push(
          await ctx.db.insert("catalogCardPhotos", {
            cardId,
            side: "front",
            token: newToken(),
            contentType: "image/jpeg",
            imageBytes: 1,
            thumbBytes: 1,
            width: 750,
            height: 1000,
            status,
            since: Date.now(),
            source: "scan",
            addedBy: ME.subject,
            needsReview: true,
            checklistId: card.selectorOptionId,
            copyPhotoId: await soldPhoto(ctx, copyId),
          }),
        );
      }
      return ids;
    });
  }

  test("approve goes on in the background past one batch, leaving what arrived after the click", async () => {
    const s = await setup();
    await many(s, "submitted");
    const late = await insertShared(s, { cardId: s.fx.strawberry2, since: Date.now() + 60_000 });
    const checklistId = await baseChecklist(s);
    const first = await s.admin.mutation(api.catalogPhotos.approveChecklist, { checklistId });
    expect(first).toEqual({ approved: REVIEW_CHECKLIST_BATCH, dropped: 0, more: true });
    expect(await drainChecklistPass(s)).toBe(2);
    const after = await rows(s);
    expect(after.filter((r) => r.status === "live" && !r.needsReview)).toHaveLength(total);
    expect(await rowOf(s, late)).toMatchObject({ status: "submitted", needsReview: true });
  });

  test("reject, then Undo, puts back exactly that pass's photos", async () => {
    const s = await setup();
    const ids = await many(s, "live");
    const checklistId = await baseChecklist(s);
    // Rejected on its own, before the checklist pass: the Undo leaves it.
    await s.admin.mutation(api.catalogPhotos.rejectPhotos, { photoIds: [ids[0]] });
    await s.t.run((ctx) => ctx.db.patch(ids[0], { since: Date.now() - 1000 }));
    const out = await s.admin.mutation(api.catalogPhotos.rejectChecklist, { checklistId });
    expect(out).toMatchObject({ rejected: REVIEW_CHECKLIST_BATCH - 1, more: true });
    const passes = await drainChecklistPass(s);
    expect((await rows(s)).filter((r) => r.status === "replaced")).toHaveLength(total);

    const undone = await s.admin.mutation(api.catalogPhotos.undoRejectChecklist, {
      checklistId,
      rejectedAt: out.rejectedAt,
    });
    expect(undone).toEqual({ restored: REVIEW_CHECKLIST_BATCH - 1, sideTaken: 0, more: true });
    expect(await drainChecklistPass(s, passes)).toBe(passes * 2);
    const after = await rows(s);
    expect(after.filter((r) => r.status === "live")).toHaveLength(total - 1);
    expect(after.filter((r) => r.status === "replaced").map((r) => r._id)).toEqual([ids[0]]);
  });

  /** The passes still queued, as their arguments. */
  const queued = async (s: S) =>
    (await scheduled(s))
      .filter((f) => f.name.includes("continueChecklistReview"))
      .map((f) => f.args[0] as { action: string; checklistId: Id<"selectorOptions">; at: number; cursor: string | null });
  const step = (s: S, args: Awaited<ReturnType<typeof queued>>[number]) =>
    s.t.mutation(internal.catalogPhotos.continueChecklistReview, args);
  const liveUnreviewed = async (s: S) => (await rows(s)).filter((r) => r.status === "live" && r.needsReview).length;

  async function rejectThenUndo(s: S) {
    const checklistId = await baseChecklist(s);
    const out = await s.admin.mutation(api.catalogPhotos.rejectChecklist, { checklistId });
    expect(out.more).toBe(true);
    const [rejecting] = await queued(s);
    await s.admin.mutation(api.catalogPhotos.undoRejectChecklist, { checklistId, rejectedAt: out.rejectedAt });
    const undoing = (await queued(s)).find((a) => a.action === "undoReject")!;
    return { checklistId, out, rejecting, undoing };
  }

  test.each([["the rejection runs first"], ["the Undo runs first"]])(
    "an Undo pressed while the rejection is still going puts every photo back, and it stops (%s)",
    async (order) => {
      const s = await setup();
      await many(s, "live");
      const { rejecting, undoing } = await rejectThenUndo(s);
      const [first, second] = order === "the rejection runs first" ? [rejecting, undoing] : [undoing, rejecting];
      await step(s, first);
      await step(s, second);
      await drainChecklistPass(s);
      expect(await liveUnreviewed(s)).toBe(total);
      // The rejection never queued another batch once undone.
      expect((await queued(s)).filter((a) => a.action === "reject")).toHaveLength(1);
    },
  );

  test("an Undo between two batches of a rejection puts back both", async () => {
    const s = await setup();
    await many(s, "live");
    const checklistId = await baseChecklist(s);
    const out = await s.admin.mutation(api.catalogPhotos.rejectChecklist, { checklistId });
    await step(s, (await queued(s))[0]);
    expect((await rows(s)).filter((r) => r.status === "replaced")).toHaveLength(REVIEW_CHECKLIST_BATCH * 2);
    await s.admin.mutation(api.catalogPhotos.undoRejectChecklist, { checklistId, rejectedAt: out.rejectedAt });
    await drainChecklistPass(s, 1);
    expect(await liveUnreviewed(s)).toBe(total);
    expect((await queued(s)).filter((a) => a.action === "reject")).toHaveLength(2);
  });

  test("with the first photo's side taken, the Undo still keeps the rejection off the rest", async () => {
    const s = await setup();
    const ids = await many(s, "live");
    const checklistId = await baseChecklist(s);
    const out = await s.admin.mutation(api.catalogPhotos.rejectChecklist, { checklistId });
    await upload(s, (await rowOf(s, ids[0]))!.cardId, "front");
    const undone = await s.admin.mutation(api.catalogPhotos.undoRejectChecklist, {
      checklistId,
      rejectedAt: out.rejectedAt,
    });
    expect(undone).toMatchObject({ restored: REVIEW_CHECKLIST_BATCH - 1, sideTaken: 1 });
    await drainChecklistPass(s);
    expect(await liveUnreviewed(s)).toBe(total - 1);
    expect((await rowOf(s, ids[0]))?.status).toBe("replaced");
  });

  test.each([
    ["past the hour", -CATALOG_PHOTO_HOLD_MS - 1],
    ["of a rejection that has not happened yet", 60_000],
  ])("an Undo %s is refused, and touches nothing", async (_when, offset) => {
    const s = await setup();
    await insertShared(s);
    const before = await rows(s);
    await expect(
      s.admin.mutation(api.catalogPhotos.undoRejectChecklist, {
        checklistId: await baseChecklist(s),
        rejectedAt: Date.now() + offset,
      }),
    ).rejects.toThrow(CATALOG_PHOTO_COPY.cantUndo);
    expect(await rows(s)).toEqual(before);
  });
});

describe("the stock reference follows every change to a card's live front", () => {
  test("upload, remove, undo, swap and undo of a replacement", async () => {
    const s = await setup();
    const card = s.fx.gooden1;
    const admin = s.admin;
    await upload(s, card, "front");
    expect(synced()).toEqual([card]);
    resetSync();
    const removed = await admin.mutation(api.catalogPhotos.remove, { cardId: card, side: "front" });
    expect(synced()).toEqual([card]);
    resetSync();
    await admin.mutation(api.catalogPhotos.undoRemove, { photoId: removed!.photoId });
    expect(synced()).toEqual([card]);
    resetSync();
    await admin.mutation(api.catalogPhotos.swap, { cardId: card });
    expect(synced()).toEqual([card]);
    await admin.mutation(api.catalogPhotos.swap, { cardId: card });
    const newer = await upload(s, card, "front");
    resetSync();
    await admin.mutation(api.catalogPhotos.undoReplace, { photoId: newer });
    expect(synced()).toEqual([card]);
  });

  test("a deleted card's photo sweep", async () => {
    const s = await setup();
    await s.t.mutation(internal.catalogPhotos.sweepPhotosOfDeletedCard, { cardId: s.fx.gooden1 });
    expect(synced()).toEqual([s.fx.gooden1]);
  });

  /** An admin's edit of #1's front: the pending row, then its commit. */
  async function editFront(s: S, expectToken: string) {
    const photoId = await s.t.run((ctx) =>
      ctx.db.insert("catalogCardPhotos", {
        cardId: s.fx.gooden1,
        side: "front",
        token: newToken(),
        contentType: "image/jpeg",
        imageBytes: 0,
        thumbBytes: 0,
        status: "pending",
        since: Date.now(),
        source: "edit",
        addedBy: ADMIN.subject,
        pendingEdit: { turns: 1, crop: null, version: 0, requestedAt: Date.now(), status: "rendering" },
      }),
    );
    await s.t.mutation(internal.photoEditRows.commitCatalogEdit, { ...files(photoId), expectToken });
    return photoId;
  }

  test("an admin's edit keeps the copy and photo and counts as reviewed; its Undo does not", async () => {
    const s = await setup();
    const { front, copyId, photos } = await sharedPair(s, true);
    resetSync();
    const edited = await editFront(s, (await rowOf(s, front))!.token);
    const row = await rowOf(s, edited);
    expect(row).toMatchObject({ status: "live", source: "edit", copyId, copyPhotoId: photos.front });
    expect(row?.needsReview).toBeUndefined();
    expect(synced()).toEqual([s.fx.gooden1]);
    await s.admin.mutation(api.catalogPhotos.undoReplace, { photoId: edited });
    expect(await rowOf(s, front)).toMatchObject({ status: "live", needsReview: true });
  });

  test("an unreviewed photo an upload replaced comes back unreviewed, by either Undo", async () => {
    const s = await setup();
    const { front } = await sharedPair(s, true);
    const uploaded = await upload(s, s.fx.gooden1, "front");
    await s.admin.mutation(api.catalogPhotos.undoReplace, { photoId: uploaded });
    expect(await rowOf(s, front)).toMatchObject({ status: "live", needsReview: true });
    await s.admin.mutation(api.catalogPhotos.remove, { cardId: s.fx.gooden1, side: "front" });
    await s.admin.mutation(api.catalogPhotos.undoRemove, { photoId: front });
    expect(await rowOf(s, front)).toMatchObject({ status: "live", needsReview: true });
  });
});
