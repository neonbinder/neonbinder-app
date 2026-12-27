/**
 * NEO-939 / NEO-976 — the version check's references (`stockReferences.ts`,
 * `matchReferences.ts`, `matchReferenceReads.ts`, `matchReferenceActions.ts`):
 * one row per card with a live front stock photo; what a reader refuses; the
 * border queue and its hourly allowance; the admin's list and stop; the legacy
 * switch back to the old private rows, which nothing writes any more; and the
 * operator's repair, drain and verify walks.
 *
 * convex-test cannot mount the workpool, so `enqueueAction` is captured, and
 * `queued` runs the queueing mutation the writer schedules.
 */

import { convexTest } from "convex-test";
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema, { MATCH_REFERENCE_TIER, STOCK_REFERENCE_RANK } from "./schema";
import { createCardCountLedger } from "./cardCounts";
import { removeCardRow } from "./cardRowDelete";
import { commitEditedPhoto, reserveEditPhoto, undoEditedPhoto } from "./copyPhotos";
import { intakeCheckPool } from "./intakeCheckPool";
import { readCheckReferences } from "./matchReferenceActions";
import {
  BACKFILL_CONFIRM_TOKEN,
  BACKFILL_ENV_FLAG,
  DRAIN_CONFIRM_TOKEN,
  DRAIN_ENV_FLAG,
  LEGACY_REFERENCES_ENV,
} from "./matchReferences";
import { moveCards } from "./setShapeMove";
import {
  BORDERS_PER_JOB,
  MAX_BORDER_MEASUREMENTS_PER_HOUR,
  MOVED_STOCK_PHOTOS_INLINE,
  followMovedStockPhotos,
  syncStockReference,
} from "./stockReferences";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { priceEveryVariant } from "../lib/testing/common-prices";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import type { Doc, Id } from "./_generated/dataModel";

const BORDER = [50, 0, 0, 50, 0, 0, 50, 0, 0, 50, 0, 0];
const OTHER_BORDER = [90, 0, 0, 90, 0, 0, 90, 0, 0, 90, 0, 0];
const measured = vi.hoisted(() => ({ calls: [] as number[] }));

vi.mock("./adapters/preprocess", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./adapters/preprocess")>()),
  callBorderValues: async (_ctx: unknown, args: { image: Uint8Array }) => {
    measured.calls.push(args.image.byteLength);
    return { ok: true as const, value: [50, 0, 0, 50, 0, 0, 50, 0, 0, 50, 0, 0] };
  },
}));

vi.mock("./lib/r2", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lib/r2")>()),
  getObjectBytes: async () => ({ kind: "ok" as const, bytes: new ArrayBuffer(3) }),
  deleteObject: async () => {},
}));

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "user_refownerme0001", email: "me@example.test", name: "Ref Owner" };
const ADMIN = { subject: "user_refadmin00001", role: "admin" };
const T = MATCH_REFERENCE_TIER;
const RANK = STOCK_REFERENCE_RANK;

/** The cards of each border job put on the pool, and the schedules already run. */
let jobs: Id<"cardChecklist">[][] = [];
const ran = new Set<string>();
let photos = 0;

beforeEach(() => {
  vi.useFakeTimers();
  measured.calls.length = 0;
  jobs = [];
  ran.clear();
  vi.spyOn(intakeCheckPool, "enqueueAction").mockImplementation((async (_ctx: unknown, _fn: unknown, args: unknown) => {
    jobs.push((args as { cardIds: Id<"cardChecklist">[] }).cardIds);
    return "work";
  }) as never);
  vi.stubEnv("CONVEX_SITE_URL", "https://example.convex.site");
  vi.stubEnv("R2_ENDPOINT", "https://acct.r2.cloudflarestorage.com");
  vi.stubEnv("R2_BUCKET", "photos");
  vi.stubEnv("R2_ACCESS_KEY_ID", "AKIDEXAMPLE");
  vi.stubEnv("R2_SECRET_ACCESS_KEY", "secret");
});

const open: Array<ReturnType<typeof convexTest>> = [];
afterEach(async () => {
  for (const t of open.splice(0)) await cancelScheduled(t as never);
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function setup() {
  const t = convexTest({ schema, modules });
  rateLimiterTest.register(t);
  open.push(t);
  const fx = await seedCollectionCatalog(t);
  await priceEveryVariant(t, ME.subject);
  const me = t.withIdentity(ME);
  const admin = t.withIdentity(ADMIN);
  await me.mutation(api.collectionContainers.ensureSystem, {});
  return { t, fx, me, admin };
}
type S = Awaited<ReturnType<typeof setup>>;

type StockFields = Partial<Omit<Doc<"catalogCardPhotos">, "_id" | "_creationTime" | "cardId">>;

/** A stock photo made from an Add Cards scan on one checklist, not reviewed yet. */
const SCAN = { source: "scan", fromScan: true, needsReview: true, evidence: T.singleChecklist } as const;

/** A stock photo row as `catalogPhotos` leaves it, without the reference hook. */
async function stockRow(s: S, cardId: Id<"cardChecklist">, fields: StockFields = {}) {
  const token = `stock${++photos}`;
  return await s.t.run((ctx) =>
    ctx.db.insert("catalogCardPhotos", {
      cardId,
      side: "front",
      token,
      contentType: "image/jpeg",
      imageBytes: 3,
      thumbBytes: 1,
      status: "live",
      since: Date.now(),
      source: "upload",
      addedBy: ADMIN.subject,
      ...fields,
    }),
  );
}

const sync = (s: S, cardId: Id<"cardChecklist">) => s.t.run((ctx) => syncStockReference(ctx, cardId));

/** A stock photo and the reference hook every writer of one calls. */
async function stockPhoto(s: S, cardId: Id<"cardChecklist">, fields: StockFields = {}) {
  const photoId = await stockRow(s, cardId, fields);
  await sync(s, cardId);
  return photoId;
}

const refs = (s: S) => s.t.run((ctx) => ctx.db.query("stockReferences").collect());
const refOf = async (s: S, cardId: Id<"cardChecklist">) => (await refs(s)).find((r) => r.cardId === cardId) ?? null;
const oldRows = (s: S) => s.t.run((ctx) => ctx.db.query("matchReferences").collect());
const tokenOf = async (s: S, photoId: Id<"catalogCardPhotos">) =>
  (await s.t.run((ctx) => ctx.db.get(photoId)))!.token;
const scheduled = async (s: S, name: string) =>
  (await s.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).filter((f) =>
    f.name.includes(name),
  );
/** Run what the writer scheduled for the border queue; the jobs on the pool so far. */
async function queued(s: S) {
  for (const f of await scheduled(s, "queueStockReferenceBorders")) {
    if (ran.has(f._id)) continue;
    ran.add(f._id);
    await s.t.mutation(internal.stockReferences.queueStockReferenceBorders, f.args[0] as never);
  }
  return jobs;
}
const measure = (s: S, ...cardIds: Id<"cardChecklist">[]) =>
  s.t.action(internal.matchReferenceActions.computeStockReferenceBorders, { cardIds });
const setBorder = (s: S, cardId: Id<"cardChecklist">, border: number[]) =>
  s.t.run(async (ctx) => {
    const row = (await ctx.db.query("stockReferences").collect()).find((r) => r.cardId === cardId)!;
    await ctx.db.patch(row._id, { border });
  });
const forCheck = (s: S, checklistIds: Id<"selectorOptions">[], excludeCardIds: Id<"cardChecklist">[] = []) =>
  s.t.query(internal.matchReferenceReads.referencesForCheck, { checklistIds, excludeCardIds });
const keysFor = async (s: S, exclude: Id<"cardChecklist">[] = []) =>
  (await forCheck(s, [s.fx.baseId], exclude)).map((r) => r.key);
const borders = (s: S, excludeCardIds: Id<"cardChecklist">[] = []) =>
  s.t.query(internal.matchReferenceReads.baseBorders, { setId: s.fx.setId, excludeCardIds });
const stockKey = async (s: S, photoId: Id<"catalogCardPhotos">) => `catalog-photos/${await tokenOf(s, photoId)}/image.jpg`;
const move = (s: S, cardId: Id<"cardChecklist">, destId: Id<"selectorOptions">) =>
  s.t.run(async (ctx) => {
    const card = (await ctx.db.get(cardId))!;
    await moveCards(ctx, destId, [{ card, slotMap: {} }], Date.now());
  });

const add = async (s: S, cardId: Id<"cardChecklist">) =>
  (await s.me.mutation(api.collection.addLineItem, { cardId, details: { quantity: 1 } as never })).copyId;

/** Put a photo on a side of a copy the way the app does: reserve, then commit. */
async function copyPhoto(s: S, copyId: Id<"collectionCopies">, side: "front" | "back" = "front") {
  const { photoId } = await s.t.mutation(internal.copyPhotos.reserveUpload, {
    ownerId: ME.subject,
    copyId,
    side,
    contentType: "image/jpeg",
    imageBytes: 100,
    thumbBytes: 10,
  });
  await s.t.mutation(internal.copyPhotos.commitUpload, { ownerId: ME.subject, photoId });
  return photoId;
}

/** A row of the old table, as it was written before NEO-976. */
async function oldRef(s: S, cardId: Id<"cardChecklist">, tier: (typeof T)[keyof typeof T], border?: number[]) {
  const copyId = await add(s, cardId);
  const photoId = await copyPhoto(s, copyId);
  await s.t.run(async (ctx) => {
    const card = (await ctx.db.get(cardId))!;
    await ctx.db.insert("matchReferences", {
      checklistId: card.selectorOptionId,
      cardId,
      copyId,
      photoId,
      ownerId: ME.subject,
      tier,
      ...(border ? { border } : {}),
    });
  });
  const photo = (await s.t.run((ctx) => ctx.db.get(photoId)))!;
  return { copyId, photoId, key: `copy-photos/${photo.token}/image.jpg` };
}

/** The collector's answer about sharing, written straight in. */
const shares = (s: S, allowed: boolean) =>
  s.t.run(async (ctx) => {
    const profile = (await ctx.db.query("userProfiles").collect()).find((p) => p.userId === ME.subject);
    const stockPhotoConsent = { allowed, at: 1 };
    if (profile) await ctx.db.patch(profile._id, { stockPhotoConsent });
    else await ctx.db.insert("userProfiles", { userId: ME.subject, stockPhotoConsent });
  });

describe("a card's reference follows its live front stock photo", () => {
  test("written for a front, ranked by review; a back or a waiting photo makes none", async () => {
    const s = await setup();
    await stockPhoto(s, s.fx.gooden1, { side: "back" });
    await stockPhoto(s, s.fx.gooden1, { status: "submitted", needsReview: true });
    expect(await refs(s)).toEqual([]);

    const front = await stockPhoto(s, s.fx.gooden1, { needsReview: true });
    expect(await refs(s)).toEqual([
      expect.objectContaining({
        checklistId: s.fx.baseId,
        cardId: s.fx.gooden1,
        photoId: front,
        rank: RANK.unsure,
      }),
    ]);
    // Approval: the same photo, now reviewed.
    await s.t.run((ctx) => ctx.db.patch(front, { needsReview: undefined }));
    await sync(s, s.fx.gooden1);
    expect(await refOf(s, s.fx.gooden1)).toMatchObject({ photoId: front, rank: RANK.reviewed });
    expect(await refs(s)).toHaveLength(1);
  });

  test("the same photo keeps its numbers; a new one is measured again; none left ends the row", async () => {
    const s = await setup();
    const first = await stockPhoto(s, s.fx.gooden1, SCAN);
    expect(await queued(s)).toEqual([[s.fx.gooden1]]);
    await measure(s, s.fx.gooden1);
    expect(await refOf(s, s.fx.gooden1)).toMatchObject({ border: BORDER });
    // From the stock photo's own file.
    expect(measured.calls).toEqual([3]);

    await s.t.run((ctx) => ctx.db.patch(first, { needsReview: undefined }));
    await sync(s, s.fx.gooden1);
    expect(await refOf(s, s.fx.gooden1)).toMatchObject({ rank: RANK.reviewed, border: BORDER });
    expect(await queued(s)).toHaveLength(1);

    await s.t.run((ctx) => ctx.db.patch(first, { status: "replaced" }));
    const second = await stockPhoto(s, s.fx.gooden1, SCAN);
    const row = await refOf(s, s.fx.gooden1);
    expect(row).toMatchObject({ photoId: second });
    expect(row?.border).toBeUndefined();
    expect(await queued(s)).toHaveLength(2);

    await s.t.run((ctx) => ctx.db.delete(second));
    await sync(s, s.fx.gooden1);
    expect(await refs(s)).toEqual([]);
  });

  test("only a Base checklist is measured", async () => {
    const s = await setup();
    await stockPhoto(s, s.fx.gold1, SCAN);
    expect(await queued(s)).toEqual([]);
    await measure(s, s.fx.gold1);
    expect(measured.calls).toEqual([]);
  });

  test("numbers are kept only for the photo measured", async () => {
    const s = await setup();
    const first = await stockPhoto(s, s.fx.gooden1, SCAN);
    await s.t.run((ctx) => ctx.db.patch(first, { status: "replaced" }));
    await stockPhoto(s, s.fx.gooden1, SCAN);
    expect(
      await s.t.mutation(internal.stockReferences.saveStockBorder, {
        cardId: s.fx.gooden1,
        photoId: first,
        border: BORDER,
      }),
    ).toBe(false);
    expect((await refOf(s, s.fx.gooden1))?.border).toBeUndefined();
  });

  test("one adder's photos are measured up to the hourly allowance, in jobs", async () => {
    const s = await setup();
    const mine = Array.from({ length: MAX_BORDER_MEASUREMENTS_PER_HOUR + 3 }, () => ({
      cardId: s.fx.gooden1,
      addedBy: ADMIN.subject,
    }));
    await s.t.mutation(internal.stockReferences.queueStockReferenceBorders, {
      wanted: [...mine, { cardId: s.fx.strawberry2, addedBy: ME.subject }],
    });
    expect(jobs.flat()).toHaveLength(MAX_BORDER_MEASUREMENTS_PER_HOUR + 1);
    expect(Math.max(...jobs.map((j) => j.length))).toBe(BORDERS_PER_JOB);
    await s.t.mutation(internal.stockReferences.queueStockReferenceBorders, { wanted: mine });
    expect(jobs.flat()).toHaveLength(MAX_BORDER_MEASUREMENTS_PER_HOUR + 1);
  });

  test("an admin removing, restoring and swapping a stock photo moves the row with it", async () => {
    const s = await setup();
    const front = await stockPhoto(s, s.fx.gooden1);
    const back = await stockRow(s, s.fx.gooden1, { side: "back" });
    const removed = await s.admin.mutation(api.catalogPhotos.remove, { cardId: s.fx.gooden1, side: "front" });
    expect(await refs(s)).toEqual([]);
    await s.admin.mutation(api.catalogPhotos.undoRemove, { photoId: removed!.photoId });
    expect(await refOf(s, s.fx.gooden1)).toMatchObject({ photoId: front });
    await s.admin.mutation(api.catalogPhotos.swap, { cardId: s.fx.gooden1 });
    expect(await refOf(s, s.fx.gooden1)).toMatchObject({ photoId: back });
  });

  test("a deleted card takes its row with it", async () => {
    const s = await setup();
    await stockPhoto(s, s.fx.strawberry2);
    await stockPhoto(s, s.fx.gooden1);
    await s.t.run(async (ctx) => {
      const ledger = createCardCountLedger();
      await removeCardRow(ctx, (await ctx.db.get(s.fx.strawberry2))!, ledger);
      await ledger.flush(ctx);
    });
    expect((await refs(s)).map((r) => r.cardId)).toEqual([s.fx.gooden1]);
  });
});

describe("a card moved to another row", () => {
  test("the row and the review list's group follow it, and a Base destination asks for numbers", async () => {
    const s = await setup();
    const live = await stockPhoto(s, s.fx.gold1, { ...SCAN, checklistId: s.fx.goldId });
    const waiting = await stockRow(s, s.fx.gold1, {
      status: "submitted",
      needsReview: true,
      checklistId: s.fx.goldId,
    });
    const reviewed = await stockRow(s, s.fx.gold1, { side: "back" });
    await move(s, s.fx.gold1, s.fx.baseId);
    expect(await refOf(s, s.fx.gold1)).toMatchObject({ checklistId: s.fx.baseId, photoId: live });
    const rows = await s.t.run(async (ctx) => Promise.all([live, waiting, reviewed].map((id) => ctx.db.get(id))));
    expect(rows.map((r) => r?.checklistId)).toEqual([s.fx.baseId, s.fx.baseId, undefined]);
    expect(await queued(s)).toEqual([[s.fx.gold1]]);
  });

  test("a big move hands them to a scheduled page, and a reader refuses the row until then", async () => {
    const s = await setup();
    await stockPhoto(s, s.fx.gold1);
    await s.t.run((ctx) => ctx.db.patch(s.fx.gold1, { selectorOptionId: s.fx.baseId }));
    expect(await forCheck(s, [s.fx.goldId, s.fx.baseId])).toEqual([]);
    const cardIds = Array.from({ length: MOVED_STOCK_PHOTOS_INLINE + 1 }, () => s.fx.gold1);
    await s.t.run((ctx) => followMovedStockPhotos(ctx, cardIds));
    expect(await refOf(s, s.fx.gold1)).toMatchObject({ checklistId: s.fx.goldId });
    const [page] = await scheduled(s, "followStockPhotoMoves");
    await s.t.mutation(internal.stockReferences.followStockPhotoMoves, page.args[0] as never);
    expect(await refOf(s, s.fx.gold1)).toMatchObject({ checklistId: s.fx.baseId });
    expect(await scheduled(s, "followStockPhotoMoves")).toHaveLength(2);
  });
});

describe("what the check reads", () => {
  test("reviewed beats a newer unreviewed photo; newest wins within a rank; the checked card is skipped", async () => {
    const s = await setup();
    const reviewed = await stockPhoto(s, s.fx.gooden1);
    const unreviewed = await stockPhoto(s, s.fx.strawberry2, { needsReview: true });
    expect(await keysFor(s)).toEqual([await stockKey(s, reviewed)]);
    expect(await keysFor(s, [s.fx.gooden1])).toEqual([await stockKey(s, unreviewed)]);
    expect(await keysFor(s, [s.fx.gooden1, s.fx.strawberry2])).toEqual([]);
    const newest = await stockPhoto(s, s.fx.gooden1Sliding);
    expect(await keysFor(s)).toEqual([await stockKey(s, newest)]);
  });

  test.each([
    ["the photo replaced", (s: S, id: Id<"catalogCardPhotos">) => s.t.run((ctx) => ctx.db.patch(id, { status: "replaced" }))],
    ["the photo now the back", (s: S, id: Id<"catalogCardPhotos">) => s.t.run((ctx) => ctx.db.patch(id, { side: "back" }))],
    ["the photo gone", (s: S, id: Id<"catalogCardPhotos">) => s.t.run((ctx) => ctx.db.delete(id))],
    ["the card moved", (s: S) => s.t.run((ctx) => ctx.db.patch(s.fx.gooden1, { selectorOptionId: s.fx.goldId }))],
  ])("a row with %s is refused before it is cleaned up", async (_name, breakIt) => {
    const s = await setup();
    const other = await stockPhoto(s, s.fx.strawberry2);
    const broken = await stockPhoto(s, s.fx.gooden1, { ...SCAN, needsReview: undefined });
    await setBorder(s, s.fx.gooden1, BORDER);
    await breakIt(s, broken);
    expect(await keysFor(s)).toEqual([await stockKey(s, other)]);
    expect(await borders(s)).toEqual([]);
  });

  test("Base borders are every measured photo's, reviewed ones first", async () => {
    const s = await setup();
    await stockPhoto(s, s.fx.gooden1, { ...SCAN, needsReview: undefined });
    await stockPhoto(s, s.fx.strawberry2, SCAN);
    await setBorder(s, s.fx.strawberry2, OTHER_BORDER);
    // The reviewed photo has no numbers yet, so it is not usable.
    expect(await borders(s)).toEqual([OTHER_BORDER]);
    await setBorder(s, s.fx.gooden1, BORDER);
    expect(await borders(s)).toEqual([BORDER, OTHER_BORDER]);
    expect(await borders(s, [s.fx.gooden1])).toEqual([OTHER_BORDER]);
    expect(await borders(s, [s.fx.gooden1, s.fx.strawberry2])).toEqual([]);
  });

  test("resuming leaves one log line naming the action, the checklist and the admin", async () => {
    const s = await setup();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const resume = () =>
      s.admin.mutation(api.matchReferences.resumeChecklistReferences, { checklistId: s.fx.baseId });
    await resume();
    expect(log).not.toHaveBeenCalled();
    await s.admin.mutation(api.matchReferences.stopChecklistReferences, { checklistId: s.fx.baseId });
    await resume();
    expect(log.mock.calls).toEqual([
      [
        JSON.stringify({
          msg: "match_references",
          action: "resume",
          checklistId: s.fx.baseId,
          resumedBy: ADMIN.subject,
        }),
      ],
    ]);
  });

  test("a stopped checklist gives nothing until it is resumed", async () => {
    const s = await setup();
    await stockPhoto(s, s.fx.gooden1, SCAN);
    await setBorder(s, s.fx.gooden1, BORDER);
    await s.admin.mutation(api.matchReferences.stopChecklistReferences, { checklistId: s.fx.baseId });
    await s.admin.mutation(api.matchReferences.stopChecklistReferences, { checklistId: s.fx.baseId });
    expect(await forCheck(s, [s.fx.baseId])).toEqual([]);
    expect(await borders(s)).toEqual([]);
    vi.spyOn(console, "log").mockImplementation(() => {});
    await s.admin.mutation(api.matchReferences.resumeChecklistReferences, { checklistId: s.fx.baseId });
    expect(await forCheck(s, [s.fx.baseId])).toHaveLength(1);
    expect(await borders(s)).toEqual([BORDER]);
  });

  test("the check gets bytes, never a key or an owner", async () => {
    const s = await setup();
    await stockPhoto(s, s.fx.gooden1);
    const ctx = { runQuery: (ref: never, args: never) => s.t.query(ref, args) };
    const got = await readCheckReferences(ctx as never, { checklistIds: [s.fx.baseId], excludeCardIds: [] });
    expect(got).toEqual([{ checklistId: s.fx.baseId, image: new Uint8Array(3), contentType: "image/jpeg" }]);
  });
});

describe("the legacy switch", () => {
  async function both() {
    const s = await setup();
    const low = await oldRef(s, s.fx.gooden1, T.keptMatched, OTHER_BORDER);
    const high = await oldRef(s, s.fx.strawberry2, T.printed, BORDER);
    const stock = await stockPhoto(s, s.fx.gooden1);
    return { s, low, high, stock };
  }

  test.each([undefined, "false", "1"])("at %s, only stock photos are read", async (value) => {
    if (value !== undefined) vi.stubEnv(LEGACY_REFERENCES_ENV, value);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { s, stock } = await both();
    expect(await keysFor(s)).toEqual([await stockKey(s, stock)]);
    expect(await keysFor(s, [s.fx.gooden1])).toEqual([]);
    expect(await borders(s)).toEqual([]);
  });

  test("at true, an old row counts only while its owner shares their photos", async () => {
    vi.stubEnv(LEGACY_REFERENCES_ENV, "true");
    const { s, high } = await both();
    // Never asked, then a no.
    for (const allowed of [undefined, false]) {
      if (allowed !== undefined) await shares(s, allowed);
      expect(await keysFor(s)).toEqual([]);
      expect(await borders(s)).toEqual([]);
    }
    await shares(s, true);
    expect(await keysFor(s)).toEqual([high.key]);
    expect(await borders(s)).toHaveLength(2);
  });

  test("at true, the old rows are read as before: highest tier, never the checked card, dead rows refused", async () => {
    vi.stubEnv(LEGACY_REFERENCES_ENV, "true");
    const { s, low, high } = await both();
    await shares(s, true);
    expect(await keysFor(s)).toEqual([high.key]);
    expect(await keysFor(s, [s.fx.strawberry2])).toEqual([low.key]);
    expect((await borders(s)).sort()).toEqual([BORDER, OTHER_BORDER].sort());
    expect(await borders(s, [s.fx.strawberry2])).toEqual([OTHER_BORDER]);
    await s.t.run((ctx) => ctx.db.patch(high.copyId, { cardId: s.fx.gold1 }));
    expect(await keysFor(s)).toEqual([low.key]);
    await s.admin.mutation(api.matchReferences.stopChecklistReferences, { checklistId: s.fx.baseId });
    expect(await keysFor(s)).toEqual([]);
    expect(await borders(s)).toEqual([]);
  });
});

describe("a collector's photo writes make and keep no reference", () => {
  test("adding, editing, swapping, refiling, removing, restoring and moving leave both tables alone", async () => {
    const s = await setup();
    const old = await oldRef(s, s.fx.gooden1, T.collector);
    const before = await oldRows(s);
    const copyId = old.copyId;
    await copyPhoto(s, copyId);
    await copyPhoto(s, copyId, "back");
    await s.me.mutation(api.copyPhotos.swap, { copyId });
    await s.me.mutation(api.copyPhotos.remove, { copyId, side: "back" });
    await s.me.mutation(api.copyVersion.changeVersion, { copyId, cardId: s.fx.gold1 });
    const { removed } = await s.me.mutation(api.collection.removeCopy, { copyId });
    await s.me.mutation(api.collection.restoreCopy, removed);
    await move(s, s.fx.gold1, s.fx.baseId);
    expect(await oldRows(s)).toEqual(before);
    expect(await refs(s)).toEqual([]);
    expect(await scheduled(s, "Borders")).toEqual([]);
    expect(jobs).toEqual([]);
  });

  test("Change version records the version-changed event", async () => {
    const s = await setup();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const copyId = await add(s, s.fx.gold1);
    await s.me.mutation(api.copyVersion.changeVersion, { copyId, cardId: s.fx.gooden1 });
    expect(log.mock.calls.some(([line]) => String(line).includes("copy_version_changed"))).toBe(true);
  });

  test("an Undo gives the removed line's stock photos the new copy", async () => {
    const s = await setup();
    const copyId = await add(s, s.fx.gooden1);
    const source = await copyPhoto(s, copyId);
    const stock = await stockRow(s, s.fx.gooden1, { source: "scan", copyId, copyPhotoId: source });
    const { removed } = await s.me.mutation(api.collection.removeCopy, { copyId });
    const restored = await s.me.mutation(api.collection.restoreCopy, removed);
    expect(restored.copyId).not.toBe(copyId);
    expect((await s.t.run((ctx) => ctx.db.get(stock)))?.copyId).toBe(restored.copyId);
  });

  test.each(["before the edit", "while it renders"])(
    "a photo rejected %s keeps that mark on its edit",
    async (when) => {
      const s = await setup();
      const copyId = await add(s, s.fx.gooden1);
      const source = await copyPhoto(s, copyId);
      const reject = () => s.t.run((ctx) => ctx.db.patch(source, { stockRejected: true }));
      if (when === "before the edit") await reject();
      const edited = await s.t.run(async (ctx) => {
        const live = (await ctx.db.get(source))!;
        const reserved = await reserveEditPhoto(ctx, {
          ownerId: ME.subject,
          copyId,
          side: "front",
          expectToken: live.token,
          pendingEdit: { turns: 1, crop: null, version: 1, status: "rendering", requestedAt: Date.now() },
        });
        return { ...reserved, expectToken: live.token };
      });
      if (when !== "before the edit") await reject();
      await s.t.run((ctx) =>
        commitEditedPhoto(ctx, {
          ownerId: ME.subject,
          photoId: edited.photoId,
          expectToken: edited.expectToken,
          contentType: "image/jpeg",
          imageBytes: 100,
          thumbBytes: 10,
        }),
      );
      expect((await s.t.run((ctx) => ctx.db.get(edited.photoId)))?.stockRejected).toBe(true);
      await s.t.run((ctx) => undoEditedPhoto(ctx, { ownerId: ME.subject, copyId, photoId: edited.photoId }));
    },
  );
});

describe("the admin's list", () => {
  test("lists stock photos, reviewed first, each marked, with nothing about who added it", async () => {
    const s = await setup();
    await stockPhoto(s, s.fx.strawberry2, { needsReview: true, source: "scan", addedBy: ME.subject });
    const reviewed = await stockPhoto(s, s.fx.gooden1);
    await oldRef(s, s.fx.gooden1Sliding, T.printed);
    const list = await s.admin.query(api.matchReferences.listChecklistReferences, {
      checklistId: s.fx.baseId,
      paginationOpts: { numItems: 10, cursor: null },
    });
    expect(list.page.map((r) => [r.card.cardNumber, r.card.cardVariation, r.reviewed, r.hasBorder])).toEqual([
      ["1", undefined, true, false],
      ["2", undefined, false, false],
    ]);
    expect(list.page[0]).toMatchObject({
      photoId: reviewed,
      imageUrl: `https://example.convex.site/catalog-photo/${await tokenOf(s, reviewed)}/image`,
    });
    expect(JSON.stringify(list)).not.toContain(ME.subject);
    expect(JSON.stringify(list)).not.toContain(ADMIN.subject);
    expect(
      await s.admin.query(api.matchReferences.checklistReferenceSummary, { checklistId: s.fx.baseId }),
    ).toMatchObject({ total: 2, truncated: false, reviewed: 1, unreviewed: 1, stoppedAt: null });
  });

  test("a bad id is an empty page and no summary; neither is a collector's to see", async () => {
    const s = await setup();
    const paginationOpts = { numItems: 1, cursor: null };
    expect(
      await s.admin.query(api.matchReferences.listChecklistReferences, { checklistId: "nope", paginationOpts }),
    ).toEqual({ page: [], isDone: true, continueCursor: "" });
    expect(await s.admin.query(api.matchReferences.checklistReferenceSummary, { checklistId: "nope" })).toBeNull();
    await expect(
      s.me.query(api.matchReferences.listChecklistReferences, { checklistId: s.fx.baseId, paginationOpts }),
    ).rejects.toThrow(/Admin access required/);
  });
});

describe("the repair", () => {
  const run = (s: S, args: Record<string, unknown> = {}) =>
    s.t.action(internal.matchReferenceActions.backfillStockReferences, args as never);

  /** A front with no row, and a row whose photo has gone. */
  async function broken() {
    const s = await setup();
    await stockRow(s, s.fx.gooden1, SCAN);
    const gone = await stockPhoto(s, s.fx.gold1);
    await s.t.run((ctx) => ctx.db.delete(gone));
    await cancelScheduled(s.t as never);
    return s;
  }

  test("is a dry run unless armed, and refuses the token without the flag", async () => {
    const s = await broken();
    expect(await run(s)).toMatchObject({ armed: false, complete: true, inserted: 1, removed: 1, bordersNeeded: 1 });
    expect(await run(s, { confirm: BACKFILL_CONFIRM_TOKEN })).toMatchObject({ armed: false });
    expect((await refs(s)).map((r) => r.cardId)).toEqual([s.fx.gold1]);
    expect(measured.calls).toEqual([]);
  });

  test("armed, it writes the missing row, clears the dead one and measures the Base photo", async () => {
    const s = await broken();
    vi.stubEnv(BACKFILL_ENV_FLAG, "1");
    expect(await run(s, { confirm: BACKFILL_CONFIRM_TOKEN, pageSize: 1 })).toMatchObject({
      armed: true,
      complete: true,
      inserted: 1,
      removed: 1,
      bordersComputed: 1,
      bordersFailed: 0,
    });
    expect((await refs(s)).map((r) => [r.cardId, r.border])).toEqual([[s.fx.gooden1, BORDER]]);
    expect(await run(s, { confirm: BACKFILL_CONFIRM_TOKEN })).toMatchObject({ inserted: 0, removed: 0, bordersNeeded: 0 });
  });
});

describe("verify: a weaker stock photo than the old reference", () => {
  const verify = (s: S, args: Record<string, unknown> = {}) =>
    s.t.action(internal.matchReferences.verifyStockReferences, args as never);

  test("counts each checklist once, by the best usable of each", async () => {
    const s = await setup();
    await shares(s, true);
    // Base: a lesser old row beside a printed one; the best stock photo is below the printed one.
    await oldRef(s, s.fx.gooden1, T.keptMatched);
    const { copyId } = await oldRef(s, s.fx.strawberry2, T.printed);
    await stockPhoto(s, s.fx.gooden1, SCAN);
    // Gold: the stock photo is as sure as the old one.
    await oldRef(s, s.fx.gold1, T.singleChecklist);
    await stockPhoto(s, s.fx.gold1, SCAN);

    for (const pageSize of [1, 50]) {
      const { state } = await verify(s, { pageSize });
      expect(state.counts).toMatchObject({ checklistWeakerStock: 1, checklistWithoutStock: 0 });
      expect(state.samples).toContainEqual({ kind: "checklistWeakerStock", id: s.fx.baseId });
    }
    // Without the printed row, the best old one is below the stock photo.
    expect((await verify(s, { excludeCopyIds: [copyId] })).state.counts).toMatchObject({ checklistWeakerStock: 0 });
    // Reviewed outranks printed.
    await stockPhoto(s, s.fx.gooden1Sliding);
    expect((await verify(s)).state.counts).toMatchObject({ checklistWeakerStock: 0 });
  });
});

describe("the drain of the old rows", () => {
  const run = (s: S, args: Record<string, unknown> = {}) =>
    s.t.action(internal.matchReferenceActions.drainMatchReferences, args as never);

  async function three() {
    const s = await setup();
    await oldRef(s, s.fx.gooden1, T.printed);
    await oldRef(s, s.fx.strawberry2, T.printed);
    await oldRef(s, s.fx.gold1, T.printed);
    await stockPhoto(s, s.fx.gooden1);
    return s;
  }

  test("counts in a dry run, and deletes nothing without the flag", async () => {
    const s = await three();
    expect(await run(s, { pageSize: 2 })).toMatchObject({ armed: false, complete: true, found: 3, deleted: 0 });
    expect(await run(s, { confirm: DRAIN_CONFIRM_TOKEN })).toMatchObject({
      armed: false,
      complete: false,
      deleted: 0,
    });
    expect(await oldRows(s)).toHaveLength(3);
  });

  test("armed, it empties the old table only", async () => {
    const s = await three();
    vi.stubEnv(DRAIN_ENV_FLAG, "1");
    expect(await run(s, { confirm: DRAIN_CONFIRM_TOKEN, pageSize: 2 })).toMatchObject({
      armed: true,
      complete: true,
      deleted: 3,
    });
    expect(await oldRows(s)).toEqual([]);
    expect(await refs(s)).toHaveLength(1);
    expect(await run(s, { confirm: DRAIN_CONFIRM_TOKEN })).toMatchObject({ complete: true, deleted: 0 });
  });

  test("is refused while the check still reads them", async () => {
    const s = await three();
    vi.stubEnv(DRAIN_ENV_FLAG, "1");
    vi.stubEnv(LEGACY_REFERENCES_ENV, "true");
    const refused = await run(s, { confirm: DRAIN_CONFIRM_TOKEN });
    expect(refused).toMatchObject({ armed: false, deleted: 0 });
    expect(refused.message).toContain(LEGACY_REFERENCES_ENV);
    await expect(
      s.t.mutation(internal.matchReferences.drainMatchReferencesPage, { apply: true, cursor: null }),
    ).rejects.toThrow(/still reads/);
    expect(await oldRows(s)).toHaveLength(3);
  });
});

describe("verify", () => {
  const verify = (s: S, args: Record<string, unknown> = {}) =>
    s.t.action(internal.matchReferences.verifyStockReferences, args as never);

  test("counts what is missing, stale, dead, unmeasured and uncovered, and writes nothing", async () => {
    const s = await setup();
    // A front with no row.
    await stockRow(s, s.fx.gooden1, SCAN);
    // A row behind its photo's review.
    const stale = await stockPhoto(s, s.fx.futureStar, { needsReview: true });
    await s.t.run((ctx) => ctx.db.patch(stale, { needsReview: undefined }));
    // A row whose photo has gone; its checklist also has an old reference.
    const gone = await stockPhoto(s, s.fx.gold1);
    await s.t.run((ctx) => ctx.db.delete(gone));
    await shares(s, true);
    await oldRef(s, s.fx.gold1, T.printed);
    const before = await refs(s);

    const { complete, state } = await verify(s, { pageSize: 1 });
    expect(complete).toBe(true);
    expect(state.counts).toEqual({
      missingReference: 1,
      checklistWeakerStock: 0,
      staleReference: 1,
      deadReference: 1,
      missingBorder: 1,
      checklistWithoutStock: 1,
    });
    expect(state.samples).toContainEqual({ kind: "checklistWithoutStock", id: s.fx.goldId });
    expect(await refs(s)).toEqual(before);
  });

  test("a checklist is covered by any usable stock photo, and an excluded or stopped one needs none", async () => {
    const s = await setup();
    await shares(s, true);
    const { copyId } = await oldRef(s, s.fx.gold1, T.printed);
    await oldRef(s, s.fx.gooden1, T.printed);
    await oldRef(s, s.fx.strawberry2, T.printed);
    expect((await verify(s)).state.counts).toMatchObject({ checklistWithoutStock: 2 });
    expect((await verify(s, { excludeCopyIds: [copyId] })).state.counts).toMatchObject({ checklistWithoutStock: 1 });
    await stockPhoto(s, s.fx.strawberry2);
    await s.admin.mutation(api.matchReferences.stopChecklistReferences, { checklistId: s.fx.goldId });
    expect((await verify(s, { pageSize: 1 })).state.counts).toMatchObject({ checklistWithoutStock: 0 });
  });
});
