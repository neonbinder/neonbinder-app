/**
 * NEO-939 / NEO-976 — the version check's references (`stockReferences.ts`,
 * `matchReferences.ts`, `matchReferenceReads.ts`, `matchReferenceActions.ts`):
 * one row per card with a live front stock photo; what a reader refuses; a
 * Base's border sample, its turns and hourly allowance; the admin's list and
 * stop; and the operator's repair and verify walks.
 *
 * convex-test cannot mount the workpool, so `enqueueAction` is captured, and
 * `turns` runs the top ups the writers schedule, at their times.
 */

import { convexTest } from "convex-test";
import { HOUR, RateLimiter } from "@convex-dev/rate-limiter";
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, components, internal } from "./_generated/api";
import schema, { MATCH_REFERENCE_TIER, STOCK_REFERENCE_RANK } from "./schema";
import { createCardCountLedger } from "./cardCounts";
import { removeCardRow } from "./cardRowDelete";
import { commitEditedPhoto, reserveEditPhoto, undoEditedPhoto } from "./copyPhotos";
import { intakeCheckPool } from "./intakeCheckPool";
import { readCheckReferences } from "./matchReferenceActions";
import { BACKFILL_CONFIRM_TOKEN, BACKFILL_ENV_FLAG } from "./matchReferences";
import { moveCards } from "./setShapeMove";
import {
  BORDER_IN_FLIGHT_MS,
  BORDER_TURN_MS,
  MAX_BASE_BORDER_SAMPLE,
  MAX_BORDER_MEASUREMENTS_PER_HOUR,
  MOVED_STOCK_PHOTOS_INLINE,
  followMovedStockPhotos,
  sampleChoiceOrder,
  syncStockReference,
} from "./stockReferences";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { priceEveryVariant } from "../lib/testing/common-prices";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import type { Doc, Id } from "./_generated/dataModel";

const BORDER = [50, 0, 0, 50, 0, 0, 50, 0, 0, 50, 0, 0];
const OTHER_BORDER = [90, 0, 0, 90, 0, 0, 90, 0, 0, 90, 0, 0];
const measured = vi.hoisted(() => ({ calls: [] as number[], fail: false }));

vi.mock("./adapters/preprocess", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./adapters/preprocess")>()),
  callBorderValues: async (_ctx: unknown, args: { image: Uint8Array }) => {
    measured.calls.push(args.image.byteLength);
    if (measured.fail) return { ok: false as const, failure: { code: "bad_image", retryable: false } };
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

/** The cards of each border job put on the pool, and the top ups already run. */
let jobs: Id<"cardChecklist">[][] = [];
const ran = new Set<string>();
let photos = 0;

beforeEach(() => {
  vi.useFakeTimers();
  measured.calls.length = 0;
  measured.fail = false;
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
const tokenOf = async (s: S, photoId: Id<"catalogCardPhotos">) =>
  (await s.t.run((ctx) => ctx.db.get(photoId)))!.token;
const scheduled = async (s: S, name: string) =>
  (await s.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).filter((f) =>
    f.name.includes(name),
  );
const topUps = (s: S) => scheduled(s, "topUpBaseSample");
/**
 * Run the top ups due now, earliest first; `later` also lets the booked turns
 * come due. Returns the jobs put on the pool so far.
 */
async function turns(s: S, { later = false } = {}) {
  for (;;) {
    const waiting = (await topUps(s)).filter((f) => !ran.has(f._id) && (later || f.scheduledTime <= Date.now()));
    if (waiting.length === 0) return jobs;
    const at = Math.min(...waiting.map((f) => f.scheduledTime));
    if (at > Date.now()) vi.setSystemTime(at);
    for (const next of waiting.filter((f) => f.scheduledTime === at)) {
      ran.add(next._id);
      await s.t.mutation(internal.stockReferences.topUpBaseSample, next.args[0] as never);
    }
  }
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

/** One more card on a checklist. */
const moreCard = (s: S, cardNumber: string, checklistId?: Id<"selectorOptions">) =>
  s.t.run(async (ctx) => {
    const { _id, _creationTime, ...fields } = (await ctx.db.get(s.fx.gooden1))!;
    return await ctx.db.insert("cardChecklist", {
      ...fields,
      selectorOptionId: checklistId ?? s.fx.baseId,
      cardNumber,
    });
  });

/** A second set's Base. */
const otherBase = (s: S) =>
  s.t.run(async (ctx) => {
    const { _id, _creationTime, ...fields } = (await ctx.db.get(s.fx.baseId))!;
    return await ctx.db.insert("selectorOptions", { ...fields, parentId: s.fx.set86Id });
  });

/** `count` new cards on a checklist, each with a stock photo and the hook run. */
async function photographed(s: S, count: number, fields: StockFields = SCAN, checklistId?: Id<"selectorOptions">) {
  const cards: Id<"cardChecklist">[] = [];
  for (let i = 0; i < count; i++) {
    const cardId = await moreCard(s, `${100 + photos}`, checklistId);
    await stockPhoto(s, cardId, fields);
    cards.push(cardId);
  }
  return cards;
}

/** Rows as they were before the sample: numbers on every one. */
async function measuredRows(s: S, count: number, fields: StockFields = SCAN) {
  const cards: Id<"cardChecklist">[] = [];
  for (let i = 0; i < count; i++) {
    const cardId = await moreCard(s, `${100 + photos}`);
    const photoId = await stockRow(s, cardId, fields);
    await s.t.run((ctx) =>
      ctx.db.insert("stockReferences", {
        checklistId: s.fx.baseId,
        cardId,
        photoId,
        rank: fields.needsReview ? (fields.evidence ?? RANK.unsure) : RANK.reviewed,
        border: BORDER,
      }),
    );
    cards.push(cardId);
  }
  return cards;
}

/** A photo whose numbers cost nothing: its pair's check measured them. */
const FREE = { ...SCAN, scanBorder: BORDER };
/** The cards of a checklist that have numbers. */
const measuredOn = async (s: S, checklistId: Id<"selectorOptions"> = s.fx.baseId) =>
  (await refs(s)).filter((r) => r.checklistId === checklistId && r.border).map((r) => r.cardId);
/** The cards the choice order takes first among `cardIds`. */
const firstByChoice = async (s: S, cardIds: Id<"cardChecklist">[], n: number) =>
  (await refs(s))
    .filter((r) => cardIds.includes(r.cardId))
    .sort(sampleChoiceOrder)
    .slice(0, n)
    .map((r) => r.cardId);

/** Use up one person's hour. */
const spendAllowance = (s: S, addedBy: string = ADMIN.subject) =>
  s.t.run(async (ctx) => {
    await new RateLimiter(components.rateLimiter).limit(ctx, "stockReferenceBordersOwner", {
      key: addedBy,
      count: MAX_BORDER_MEASUREMENTS_PER_HOUR,
      config: { kind: "fixed window", period: HOUR, rate: MAX_BORDER_MEASUREMENTS_PER_HOUR },
    });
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
    expect(await turns(s)).toEqual([[s.fx.gooden1]]);
    await measure(s, s.fx.gooden1);
    expect(await refOf(s, s.fx.gooden1)).toMatchObject({ border: BORDER });
    // From the stock photo's own file.
    expect(measured.calls).toEqual([3]);

    await s.t.run((ctx) => ctx.db.patch(first, { needsReview: undefined }));
    await sync(s, s.fx.gooden1);
    expect(await refOf(s, s.fx.gooden1)).toMatchObject({ rank: RANK.reviewed, border: BORDER });
    expect(await turns(s, { later: true })).toHaveLength(1);

    await s.t.run((ctx) => ctx.db.patch(first, { status: "replaced" }));
    const second = await stockPhoto(s, s.fx.gooden1, SCAN);
    const row = await refOf(s, s.fx.gooden1);
    expect(row).toMatchObject({ photoId: second });
    expect(row?.border).toBeUndefined();
    expect(row?.borderQueuedAt).toBeUndefined();
    expect(await turns(s, { later: true })).toHaveLength(2);

    await s.t.run((ctx) => ctx.db.delete(second));
    await sync(s, s.fx.gooden1);
    expect(await refs(s)).toEqual([]);
  });

  test("only a Base checklist is measured", async () => {
    const s = await setup();
    await stockPhoto(s, s.fx.gold1, FREE);
    expect(await topUps(s)).toEqual([]);
    expect((await refOf(s, s.fx.gold1))?.border).toBeUndefined();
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
    expect(await turns(s)).toEqual([[s.fx.gold1]]);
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

describe("a Base's border sample", () => {
  test("keeps numbers for five rows, takes no more free ones and queues nothing", async () => {
    const s = await setup();
    await photographed(s, 8, FREE);
    expect(await turns(s, { later: true })).toEqual([]);
    expect(await measuredOn(s)).toHaveLength(MAX_BASE_BORDER_SAMPLE);
    expect(await borders(s)).toHaveLength(MAX_BASE_BORDER_SAMPLE);
    await photographed(s, 1, FREE);
    await turns(s, { later: true });
    expect(await measuredOn(s)).toHaveLength(MAX_BASE_BORDER_SAMPLE);
  });

  test("takes the highest rank, then a spread by card, not the newest", async () => {
    const s = await setup();
    const reviewed = { ...FREE, needsReview: undefined };
    const top = [await moreCard(s, "900"), await moreCard(s, "901")];
    const rest = [];
    for (let i = 0; i < 12; i++) rest.push(await moreCard(s, `${910 + i}`));
    for (const cardId of top) await stockPhoto(s, cardId, reviewed);
    for (const cardId of rest) await stockPhoto(s, cardId, FREE);
    await turns(s);
    const expected = [...top, ...(await firstByChoice(s, rest, MAX_BASE_BORDER_SAMPLE - top.length))];
    expect((await measuredOn(s)).sort()).toEqual(expected.sort());
    expect((await measuredOn(s)).sort()).not.toEqual([...top, ...rest.slice(-3)].sort());
  });

  test("compares against at most five, without the checked card, before any trim", async () => {
    const s = await setup();
    const cards = await measuredRows(s, 9);
    expect(await borders(s)).toHaveLength(MAX_BASE_BORDER_SAMPLE);
    expect(await borders(s, cards.slice(0, 2))).toHaveLength(MAX_BASE_BORDER_SAMPLE);
    expect(await borders(s, cards.slice(0, 7))).toHaveLength(2);
  });

  test("newer unmeasured rows never push the measured ones out of reach", async () => {
    const s = await setup();
    await measuredRows(s, 1);
    const photoId = await stockRow(s, s.fx.strawberry2);
    await s.t.run(async (ctx) => {
      for (let i = 0; i < 600; i++) {
        await ctx.db.insert("stockReferences", {
          checklistId: s.fx.baseId,
          cardId: s.fx.strawberry2,
          photoId,
          rank: RANK.reviewed,
        });
      }
    });
    expect(await borders(s)).toEqual([BORDER]);
  });

  test("free numbers go first; only what is still missing is measured", async () => {
    const s = await setup();
    for (let i = 0; i < 3; i++) await stockRow(s, await moreCard(s, `${200 + i}`), FREE);
    const plain = [];
    for (let i = 0; i < 4; i++) plain.push(await moreCard(s, `${210 + i}`));
    for (const cardId of plain) await stockRow(s, cardId, SCAN);
    // Rows first, then one top up sees them all.
    for (const card of await s.t.run((ctx) => ctx.db.query("catalogCardPhotos").collect())) await sync(s, card.cardId);
    const queued = (await turns(s, { later: true })).flat();
    expect(queued).toHaveLength(2);
    expect(queued.every((cardId) => plain.includes(cardId))).toBe(true);
    expect(await measuredOn(s)).toHaveLength(3);
    await measure(s, ...queued);
    expect(await measuredOn(s)).toHaveLength(MAX_BASE_BORDER_SAMPLE);
  });

  test("a burst of one set queues one now and five in all, each once", async () => {
    const s = await setup();
    const cards = await photographed(s, 12);
    // Every hook again, as a hundred approvals would.
    for (let i = 0; i < 3; i++) for (const cardId of cards) await sync(s, cardId);
    expect(await turns(s)).toHaveLength(1);
    const all = (await turns(s, { later: true })).flat();
    expect(all).toHaveLength(MAX_BASE_BORDER_SAMPLE);
    expect(new Set(all).size).toBe(MAX_BASE_BORDER_SAMPLE);
    // The hour holds what is left of it: five were spent, no more.
    const left = await s.t.run((ctx) =>
      new RateLimiter(components.rateLimiter).check(ctx, "stockReferenceBordersOwner", {
        key: ADMIN.subject,
        count: MAX_BORDER_MEASUREMENTS_PER_HOUR - MAX_BASE_BORDER_SAMPLE,
        config: { kind: "fixed window", period: HOUR, rate: MAX_BORDER_MEASUREMENTS_PER_HOUR },
      }),
    );
    expect(left.ok).toBe(true);
  });

  test("every set gets one before any gets a second", async () => {
    const s = await setup();
    const other = await otherBase(s);
    const first = await photographed(s, 6);
    const second = await photographed(s, 6, SCAN, other);
    const now = (await turns(s)).flat();
    expect(now).toHaveLength(2);
    expect(first).toContain(now[0]);
    expect(second).toContain(now[1]);
    vi.setSystemTime(Date.now() + BORDER_TURN_MS);
    expect((await turns(s)).flat()).toHaveLength(4);
  });

  test("over the hour nothing is dropped: one retry each, the Base with fewer first", async () => {
    const s = await setup();
    const other = await otherBase(s);
    await measuredRows(s, 2);
    await spendAllowance(s);
    const started = Date.now();
    const behind = await photographed(s, 8);
    const fresh = await photographed(s, 8, SCAN, other);
    expect(await turns(s)).toEqual([]);
    const booked = (await topUps(s)).filter((f) => !ran.has(f._id));
    expect(booked.map((f) => (f.args[0] as { checklistId: string }).checklistId).sort()).toEqual(
      [s.fx.baseId, other].sort(),
    );
    const at = (checklistId: string) =>
      booked.find((f) => (f.args[0] as { checklistId: string }).checklistId === checklistId)!.scheduledTime;
    expect(at(other)).toBeLessThan(at(s.fx.baseId));
    expect(at(other)).toBeGreaterThan(started);
    expect(at(other)).toBeLessThanOrEqual(started + HOUR);
    // More of the same burst books nothing more.
    for (const cardId of [...behind, ...fresh]) await sync(s, cardId);
    await turns(s);
    expect((await topUps(s)).filter((f) => !ran.has(f._id))).toHaveLength(2);

    const queued = (await turns(s, { later: true })).flat();
    expect(fresh).toContain(queued[0]);
    expect(queued.filter((c) => fresh.includes(c))).toHaveLength(MAX_BASE_BORDER_SAMPLE);
    expect(queued.filter((c) => behind.includes(c))).toHaveLength(MAX_BASE_BORDER_SAMPLE - 2);
  });

  test("one person's 60 Bases are all filled within the hour; a 61st waits for the next", async () => {
    const s = await setup();
    // The hour opens at the first measurement.
    vi.spyOn(Math, "random").mockReturnValue(0);
    const bases = [s.fx.baseId];
    while (bases.length < 61) bases.push(await otherBase(s));
    const sets = bases.slice(0, 60);
    expect(MAX_BORDER_MEASUREMENTS_PER_HOUR).toBe(sets.length * MAX_BASE_BORDER_SAMPLE);
    /** `count` photos on a Base, every hook run, in one write. */
    const load = (checklistId: Id<"selectorOptions">, count: number) =>
      s.t.run(async (ctx) => {
        const { _id, _creationTime, ...card } = (await ctx.db.get(s.fx.gooden1))!;
        for (let i = 0; i < count; i++) {
          const cardId = await ctx.db.insert("cardChecklist", {
            ...card,
            selectorOptionId: checklistId,
            cardNumber: `${i + 1}`,
          });
          await ctx.db.insert("catalogCardPhotos", {
            cardId,
            side: "front",
            token: `load-${cardId}`,
            contentType: "image/jpeg",
            imageBytes: 3,
            thumbBytes: 1,
            status: "live",
            since: Date.now(),
            source: "scan",
            addedBy: ADMIN.subject,
            fromScan: true,
            needsReview: true,
            evidence: T.singleChecklist,
          });
          await syncStockReference(ctx, cardId);
        }
      });
    for (const base of sets) await load(base, 8);

    const started = Date.now();
    await turns(s, { later: true });
    // Every queued measurement is its own job: a turn never holds the pool.
    expect(jobs).toHaveLength(MAX_BORDER_MEASUREMENTS_PER_HOUR);
    expect(jobs.every((cardIds) => cardIds.length === 1)).toBe(true);
    expect(new Set(jobs.flat()).size).toBe(MAX_BORDER_MEASUREMENTS_PER_HOUR);
    const queuedCards = new Set(jobs.flat());
    const perBase = (await refs(s)).filter((r) => queuedCards.has(r.cardId)).map((r) => r.checklistId);
    for (const base of sets) expect(perBase.filter((id) => id === base)).toHaveLength(MAX_BASE_BORDER_SAMPLE);
    // None waited on the allowance: the last turn is minutes in, not the next hour.
    expect(Date.now() - started).toBeLessThanOrEqual(10 * BORDER_TURN_MS);

    const last = bases[60];
    await load(last, 8);
    await turns(s);
    expect(jobs).toHaveLength(MAX_BORDER_MEASUREMENTS_PER_HOUR);
    const booked = (await topUps(s)).filter((f) => !ran.has(f._id));
    expect(booked.map((f) => [f.args[0], f.scheduledTime])).toEqual([
      [{ checklistId: last, booked: true }, started + HOUR],
    ]);
    await turns(s, { later: true });
    expect(jobs).toHaveLength(MAX_BORDER_MEASUREMENTS_PER_HOUR + MAX_BASE_BORDER_SAMPLE);
  }, 60_000);

  test("a set spends no more than its five, however many times its hooks run", async () => {
    const s = await setup();
    await measuredRows(s, 2);
    for (let i = 0; i < 2; i++) await stockRow(s, await moreCard(s, `${700 + i}`), FREE);
    for (const card of await s.t.run((ctx) => ctx.db.query("catalogCardPhotos").collect())) await sync(s, card.cardId);
    const cards = await photographed(s, 6);
    for (const cardId of cards) await sync(s, cardId);
    // Two measured and two free: one measurement is all that is missing.
    expect((await turns(s, { later: true })).flat()).toHaveLength(1);
  });

  test("a photo that can't be measured books no turn of its own, so nothing loops", async () => {
    const s = await setup();
    measured.fail = true;
    const cards = await photographed(s, 7);
    const queued = (await turns(s, { later: true })).flat();
    await measure(s, ...queued);
    expect(await measuredOn(s)).toEqual([]);
    const before = (await topUps(s)).length;
    expect(await turns(s, { later: true })).toHaveLength(MAX_BASE_BORDER_SAMPLE);
    expect(await topUps(s)).toHaveLength(before);

    // Much later, something else reaches the Base: the untried ones go first.
    vi.setSystemTime(Date.now() + BORDER_IN_FLIGHT_MS + 1);
    const nudge = () =>
      s.t.run(async (ctx) => {
        await ctx.scheduler.runAfter(0, internal.stockReferences.topUpBaseSample, { checklistId: s.fx.baseId });
      });
    await nudge();
    const untried = cards.filter((c) => !queued.includes(c));
    const again = (await turns(s, { later: true })).flat().slice(queued.length);
    expect(again.sort()).toEqual(untried.sort());
    // A booked turn never goes back to a failed one; the next thing to reach the Base does, once.
    await nudge();
    const retried = (await turns(s, { later: true })).flat().slice(queued.length + untried.length);
    expect(retried).toHaveLength(1);
    expect(queued).toContain(retried[0]);
  });

  test("no sixth sample is saved", async () => {
    const s = await setup();
    await measuredRows(s, MAX_BASE_BORDER_SAMPLE);
    const photoId = await stockPhoto(s, s.fx.gooden1, SCAN);
    expect(await s.t.query(internal.stockReferences.stockBorderTarget, { cardId: s.fx.gooden1 })).toBeNull();
    expect(
      await s.t.mutation(internal.stockReferences.saveStockBorder, { cardId: s.fx.gooden1, photoId, border: BORDER }),
    ).toBe(false);
  });

  /** A full sample with one more photo waiting. */
  async function full() {
    const s = await setup();
    const cards = await photographed(s, 6, FREE);
    await turns(s);
    const inSample = await measuredOn(s);
    const spare = cards.find((c) => !inSample.includes(c))!;
    const gone = inSample[0];
    const photo = (await refOf(s, gone))!.photoId;
    return { s, spare, gone, photo };
  }

  test.each([
    [
      "replaced",
      async (s: S, gone: Id<"cardChecklist">, photo: Id<"catalogCardPhotos">) => {
        await s.t.run((ctx) => ctx.db.patch(photo, { status: "replaced" }));
        await stockPhoto(s, gone, { needsReview: true, source: "upload" });
      },
    ],
    [
      "rejected",
      async (s: S, gone: Id<"cardChecklist">, photo: Id<"catalogCardPhotos">) => {
        await s.t.run((ctx) => ctx.db.delete(photo));
        await sync(s, gone);
      },
    ],
    [
      "removed",
      async (s: S, gone: Id<"cardChecklist">) => {
        await s.admin.mutation(api.catalogPhotos.remove, { cardId: gone, side: "front" });
      },
    ],
    [
      "on a card that was deleted",
      async (s: S, gone: Id<"cardChecklist">) => {
        await s.t.run(async (ctx) => {
          const ledger = createCardCountLedger();
          await removeCardRow(ctx, (await ctx.db.get(gone))!, ledger);
          await ledger.flush(ctx);
        });
      },
    ],
    [
      "on a card that moved",
      async (s: S, gone: Id<"cardChecklist">) => {
        await move(s, gone, s.fx.goldId);
      },
    ],
  ])("a sampled photo %s is replaced in the sample", async (_name, lose) => {
    const { s, spare, gone, photo } = await full();
    await lose(s, gone, photo);
    await turns(s, { later: true });
    const now = await measuredOn(s);
    expect(now).toContain(spare);
    expect(now).not.toContain(gone);
    expect(now).toHaveLength(MAX_BASE_BORDER_SAMPLE);
    expect(await measuredOn(s, s.fx.goldId)).toEqual([]);
  });

  test("a card moved into a full Base brings no sixth; into a short one, its numbers are chosen again", async () => {
    const s = await setup();
    const other = await otherBase(s);
    await photographed(s, MAX_BASE_BORDER_SAMPLE, FREE);
    const [mover] = await photographed(s, 1, FREE, other);
    await turns(s, { later: true });
    expect(await measuredOn(s, other)).toEqual([mover]);

    await move(s, mover, s.fx.baseId);
    expect((await refOf(s, mover))?.border).toBeUndefined();
    await turns(s, { later: true });
    expect(await measuredOn(s)).toHaveLength(MAX_BASE_BORDER_SAMPLE);
    expect(await measuredOn(s)).not.toContain(mover);

    await move(s, mover, other);
    await turns(s, { later: true });
    expect(await measuredOn(s, other)).toEqual([mover]);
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

  test("Base borders are the measured photos', reviewed ones first", async () => {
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

describe("a collector's photo writes make and keep no reference", () => {
  test("adding, editing, swapping, refiling, removing, restoring and moving leave the table alone", async () => {
    const s = await setup();
    const copyId = await add(s, s.fx.gooden1);
    await copyPhoto(s, copyId);
    await copyPhoto(s, copyId, "back");
    await s.me.mutation(api.copyPhotos.swap, { copyId });
    await s.me.mutation(api.copyPhotos.remove, { copyId, side: "back" });
    await s.me.mutation(api.copyVersion.changeVersion, { copyId, cardId: s.fx.gold1 });
    const { removed } = await s.me.mutation(api.collection.removeCopy, { copyId });
    await s.me.mutation(api.collection.restoreCopy, removed);
    await move(s, s.fx.gold1, s.fx.baseId);
    expect(await refs(s)).toEqual([]);
    expect(await topUps(s)).toEqual([]);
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
  const armed = { confirm: BACKFILL_CONFIRM_TOKEN };

  /** A front with no row, and a row whose photo has gone. */
  async function broken() {
    const s = await setup();
    await stockRow(s, s.fx.gooden1, SCAN);
    const gone = await stockPhoto(s, s.fx.gold1);
    await s.t.run((ctx) => ctx.db.delete(gone));
    await cancelScheduled(s.t as never);
    return s;
  }

  /** A Base with eight measured rows, and one with six photos and none measured. */
  async function overAndShort() {
    const s = await setup();
    await measuredRows(s, 8);
    const other = await otherBase(s);
    const free = await photographed(s, 2, FREE, other);
    const plain = await photographed(s, 4, SCAN, other);
    await cancelScheduled(s.t as never);
    return { s, other, free, plain };
  }

  test("is a dry run unless armed, and refuses the token without the flag", async () => {
    const s = await broken();
    expect(await run(s)).toMatchObject({ armed: false, complete: true, inserted: 1, removed: 1 });
    expect(await run(s, armed)).toMatchObject({ armed: false });
    expect((await refs(s)).map((r) => r.cardId)).toEqual([s.fx.gold1]);
    expect(measured.calls).toEqual([]);
  });

  test("armed, it writes the missing row, clears the dead one and measures the Base photo", async () => {
    const s = await broken();
    vi.stubEnv(BACKFILL_ENV_FLAG, "1");
    expect(await run(s, { ...armed, pageSize: 1 })).toMatchObject({
      armed: true,
      complete: true,
      inserted: 1,
      removed: 1,
      basesShort: 1,
      bordersNeeded: 1,
      bordersComputed: 1,
      bordersFailed: 0,
    });
    expect((await refs(s)).map((r) => [r.cardId, r.border])).toEqual([[s.fx.gooden1, BORDER]]);
    expect(await run(s, armed)).toMatchObject({ inserted: 0, removed: 0, basesShort: 0, bordersNeeded: 0 });
  });

  test("a dry run counts the Bases over and short, and writes nothing", async () => {
    const { s } = await overAndShort();
    const before = await refs(s);
    expect(await run(s)).toMatchObject({
      complete: true,
      basesOver: 1,
      bordersTrimmed: 3,
      basesShort: 1,
      bordersFree: 2,
      bordersNeeded: 3,
      bordersComputed: 0,
    });
    expect(await refs(s)).toEqual(before);
    expect(measured.calls).toEqual([]);
  });

  test("armed, it trims to the sample the check was using, fills the short Base, and is done", async () => {
    const { s, other, free } = await overAndShort();
    const sample = await firstByChoice(s, await measuredOn(s), MAX_BASE_BORDER_SAMPLE);
    vi.stubEnv(BACKFILL_ENV_FLAG, "1");
    expect(await run(s, armed)).toMatchObject({
      complete: true,
      basesOver: 1,
      bordersTrimmed: 3,
      bordersFree: 2,
      bordersComputed: 3,
    });
    expect((await measuredOn(s)).sort()).toEqual(sample.sort());
    const filled = await measuredOn(s, other);
    expect(filled).toHaveLength(MAX_BASE_BORDER_SAMPLE);
    expect(filled).toEqual(expect.arrayContaining(free));
    // No allowance is spent by the repair.
    expect(jobs).toEqual([]);
    expect(await run(s, armed)).toMatchObject({
      updated: 0,
      basesOver: 0,
      bordersTrimmed: 0,
      basesShort: 0,
      bordersFree: 0,
      bordersNeeded: 0,
    });
  });

  test("stops at its time budget and goes on from the phase and cursor it gives back", async () => {
    const { s } = await overAndShort();
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => (now += 200_000));
    let out = await run(s);
    const phases = [];
    const totals = { basesOver: out.basesOver, basesShort: out.basesShort };
    while (!out.complete) {
      phases.push(out.phase);
      out = await run(s, { phase: out.phase, ...(out.cursor === undefined ? {} : { cursor: out.cursor }) });
      totals.basesOver += out.basesOver;
      totals.basesShort += out.basesShort;
    }
    clock.mockRestore();
    expect(phases).toContain("samples");
    expect(totals).toEqual({ basesOver: 1, basesShort: 1 });
  });
});

describe("verify", () => {
  const verify = (s: S, args: Record<string, unknown> = {}) =>
    s.t.action(internal.matchReferences.verifyStockReferences, args as never);

  test("counts what is missing, stale, dead, short and over, and writes nothing", async () => {
    const s = await setup();
    // A Base over the sample.
    await measuredRows(s, MAX_BASE_BORDER_SAMPLE + 1);
    // Another short of one.
    const other = await otherBase(s);
    await photographed(s, 2, SCAN, other);
    // A front with no row.
    await stockRow(s, s.fx.gooden1, SCAN);
    // A row behind its photo's review.
    const stale = await stockPhoto(s, s.fx.futureStar, { needsReview: true });
    await s.t.run((ctx) => ctx.db.patch(stale, { needsReview: undefined }));
    // A row whose photo has gone.
    const gone = await stockPhoto(s, s.fx.gold1);
    await s.t.run((ctx) => ctx.db.delete(gone));
    const before = await refs(s);

    const { complete, state } = await verify(s, { pageSize: 1 });
    expect(complete).toBe(true);
    expect(state.counts).toEqual({
      missingReference: 1,
      staleReference: 1,
      deadReference: 1,
      missingBorder: 1,
      baseOverSample: 1,
    });
    expect(state.samples).toContainEqual({ kind: "missingBorder", id: other });
    expect(state.samples).toContainEqual({ kind: "baseOverSample", id: s.fx.baseId });
    expect(await refs(s)).toEqual(before);
  });
});
