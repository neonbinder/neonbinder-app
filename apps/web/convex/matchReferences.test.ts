/**
 * NEO-939 — reference scans (`matchReferences.ts`, `matchReferenceReads.ts`,
 * `matchReferenceActions.ts`): one row per copy showing its own scan, kept in
 * step with it through every write that can change it; the tier each saved pair
 * earns; what a reader refuses; the border queue and its hourly allowance; the
 * admin's list and stop; and the armed backfill.
 *
 * convex-test cannot mount the workpool, so `enqueueAction` is captured, and
 * `queued` runs the queueing mutation the hooks schedule.
 */

import { convexTest } from "convex-test";
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema, { MATCH_REFERENCE_TIER } from "./schema";
import { applyCopyChanges, changeOf, counted } from "./collection";
import { commitEditedPhoto, detachPhotos, reserveEditPhoto, undoEditedPhoto } from "./copyPhotos";
import { moveOntoCatalogCard } from "./collectionRequests";
import { moveCards } from "./setShapeMove";
import {
  BACKFILL_CONFIRM_TOKEN,
  BACKFILL_ENV_FLAG,
  BORDERS_PER_JOB,
  MAX_BORDER_MEASUREMENTS_PER_HOUR,
  MOVED_REFERENCES_INLINE,
  referenceEnded,
  referenceTier,
} from "./matchReferences";
import { intakeCheckPool } from "./intakeCheckPool";
import { readCheckReferences } from "./matchReferenceActions";
import { buildListingSku } from "./lib/listingSku";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { priceEveryVariant } from "../lib/testing/common-prices";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import type { Doc, Id } from "./_generated/dataModel";

const BORDER = [50, 0, 0, 50, 0, 0, 50, 0, 0, 50, 0, 0];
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

/** convex-test ids carry no Convex checksum (`listingSales.test.ts`). */
vi.mock("./lib/listingSku", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/listingSku")>();
  return {
    ...actual,
    buildListingSku: (p: { cardId: string; boxId: string }) => `NB1-${p.cardId}-NM-${p.boxId}`,
    parseListingSku: (sku: string | null | undefined) => {
      const m = typeof sku === "string" ? /^NB1-([0-9A-Za-z]+)-NM-([0-9A-Za-z]+)$/.exec(sku) : null;
      return m ? { cardId: m[1], bscCondition: "near_mint" as const, boxId: m[2] } : null;
    },
  };
});

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "user_refownerme0001", email: "me@example.test", name: "Ref Owner" };
const ADMIN = { subject: "user_refadmin00001", role: "admin" };
const T = MATCH_REFERENCE_TIER;

/** The copies of each border job put on the pool, and the schedules already run. */
let jobs: Id<"collectionCopies">[][] = [];
const ran = new Set<string>();

beforeEach(() => {
  vi.useFakeTimers();
  measured.calls.length = 0;
  jobs = [];
  ran.clear();
  vi.spyOn(intakeCheckPool, "enqueueAction").mockImplementation((async (_ctx: unknown, _fn: unknown, args: unknown) => {
    jobs.push((args as { copyIds: Id<"collectionCopies">[] }).copyIds);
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

async function setup(limits?: { documentsRead: number }) {
  const t = convexTest({ schema, modules, ...(limits ? { transactionLimits: limits } : {}) });
  rateLimiterTest.register(t);
  open.push(t);
  const fx = await seedCollectionCatalog(t);
  await priceEveryVariant(t, ME.subject);
  const me = t.withIdentity(ME);
  const admin = t.withIdentity(ADMIN);
  const { mainId } = await me.mutation(api.collectionContainers.ensureSystem, {});
  const box = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Box" })).containerId;
  return { t, fx, me, admin, box, mainId: mainId as Id<"collectionContainers"> };
}
type S = Awaited<ReturnType<typeof setup>>;

const add = async (s: S, cardId: Id<"cardChecklist">, details: Record<string, unknown> = {}) =>
  (await s.me.mutation(api.collection.addLineItem, { cardId, details: { quantity: 1, ...details } as never }))
    .copyId;

type Scan = { jobId: string; entryIndex: number };

/** Put a photo on a side the way the app does: reserve, then commit. */
async function photo(s: S, copyId: Id<"collectionCopies">, side: "front" | "back" = "front", scan?: Scan) {
  const { photoId } = await s.t.mutation(internal.copyPhotos.reserveUpload, {
    ownerId: ME.subject,
    copyId,
    side,
    contentType: "image/jpeg",
    imageBytes: 100,
    thumbBytes: 10,
    ...(scan ? { source: "intake" as const, scan } : {}),
  });
  await s.t.mutation(internal.copyPhotos.commitUpload, { ownerId: ME.subject, photoId });
  return photoId;
}

type PairFields = Partial<
  Pick<Doc<"intakeMatches">, "byUser" | "versionBand" | "decidedBy" | "cardId">
> & { border?: number[] };

let pairs = 0;
/** A saved intake pair naming `copyId`, as the intake save leaves it. Returns the front's scan. */
async function savedPair(
  s: S,
  copyId: Id<"collectionCopies">,
  cardId: Id<"cardChecklist">,
  fields: PairFields = {},
): Promise<Scan> {
  const n = ++pairs;
  const jobId = `job-${n}`;
  await s.t.run(async (ctx) => {
    const runId = await ctx.db.insert("intakeRuns", {
      userId: ME.subject,
      jobId,
      homeId: s.mainId,
      createdAt: 0,
      lastActivityAt: 0,
    });
    const pairId = await ctx.db.insert("placeholderPairs", {
      jobId,
      userId: ME.subject,
      frontIndex: 0,
      backIndex: 1,
      confidence: "exact",
      mechanism: "adjacency",
      score: 1,
    });
    const { border, ...rest } = fields;
    const matchId = await ctx.db.insert("intakeMatches", {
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
      savedCopyId: copyId,
      savedAt: 1,
      savedQuantity: 1,
      ...rest,
    });
    if (border) await ctx.db.insert("intakePairChecks", { matchId, border });
  });
  return { jobId, entryIndex: 0 };
}

/** A saved card with its own front scan on it. */
async function scannedCopy(s: S, cardId: Id<"cardChecklist">, fields: PairFields = {}) {
  const copyId = await add(s, cardId);
  const scan = await savedPair(s, copyId, cardId, fields);
  const photoId = await photo(s, copyId, "front", scan);
  return { copyId, scan, photoId };
}

const refs = (s: S) => s.t.run((ctx) => ctx.db.query("matchReferences").collect());
const refOf = async (s: S, copyId: Id<"collectionCopies">) =>
  (await refs(s)).find((r) => r.copyId === copyId) ?? null;
const scheduled = async (s: S, name: string) =>
  (await s.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).filter((f) =>
    f.name.includes(name),
  );
/** Run what the hooks scheduled for the border queue; the jobs on the pool so far. */
async function queued(s: S) {
  for (const f of await scheduled(s, "queueMatchReferenceBorders")) {
    if (ran.has(f._id)) continue;
    ran.add(f._id);
    await s.t.mutation(internal.matchReferences.queueMatchReferenceBorders, f.args[0] as never);
  }
  return jobs;
}
const forCheck = (s: S, checklistIds: Id<"selectorOptions">[], excludeCardIds: Id<"cardChecklist">[] = []) =>
  s.t.query(internal.matchReferenceReads.referencesForCheck, { checklistIds, excludeCardIds });

describe("the tier a stored pair earns", () => {
  const card = "card-a" as Id<"cardChecklist">;
  const other = "card-b" as Id<"cardChecklist">;
  const ownScan = { scan: { jobId: "j", entryIndex: 0 } };
  const backScan = { scan: { jobId: "j", entryIndex: 1 } };
  const one = { cardId: card, frontIndex: 0 };
  const wide = (versionBand: "matched" | "likelyBase" | "checkThis", decidedBy?: Doc<"intakeMatches">["decidedBy"]) => ({
    ...one,
    versionBand,
    decidedBy,
  });

  test.each([
    ["no pair, a hand upload", null, {}, null],
    ["no pair, a scan", null, ownScan, null],
    ["a hand upload on a serial-proven pair", wide("matched", "serial"), {}, null],
    ["a hand upload the collector picked the version of", { ...one, byUser: true }, {}, null],
    ["the pair's back scan on the front", wide("matched", "serial"), backScan, null],
    ["another card than the pair's", { ...one, cardId: other, versionBand: "likelyBase" as const }, ownScan, T.collector],
    ["picked by the collector", { ...wide("likelyBase"), byUser: true }, ownScan, T.collector],
    ["a run on one checklist", one, ownScan, T.singleChecklist],
    ["a wide answer kept into one checklist", one, ownScan, T.keptMatched, true],
    ["Likely Base, kept", wide("likelyBase", "haiku"), ownScan, null],
    ["Check this, not picked", wide("checkThis", "sonnet"), ownScan, null],
    ["Matched by the serial", wide("matched", "serial"), ownScan, T.printed],
    ["Matched by the printed name", wide("matched", "printedName"), ownScan, T.printed],
    ["Matched, one version", wide("matched", "single"), ownScan, T.keptMatched],
    ["Matched by Haiku", wide("matched", "haiku"), ownScan, T.keptMatched],
    ["Matched by Sonnet", wide("matched", "sonnet"), ownScan, T.keptMatched],
  ])("%s", (_name, pair, front, tier, wideDecided?: boolean) => {
    expect(referenceTier(pair, card, front as never, wideDecided)).toBe(tier);
  });
});

describe("a copy's front photo", () => {
  test("its own scan makes one reference; the back and a hand upload make none", async () => {
    const s = await setup();
    const copyId = await add(s, s.fx.gooden1);
    const scan = await savedPair(s, copyId, s.fx.gooden1);
    await photo(s, copyId, "back", { ...scan, entryIndex: 1 });
    expect(await refs(s)).toEqual([]);
    const photoId = await photo(s, copyId, "front", scan);
    expect(await refs(s)).toEqual([
      expect.objectContaining({
        checklistId: s.fx.baseId,
        cardId: s.fx.gooden1,
        copyId,
        photoId,
        ownerId: ME.subject,
        tier: T.singleChecklist,
      }),
    ]);
    // A Base checklist with no numbers: one measurement queued, on the pool.
    expect(await queued(s)).toEqual([[copyId]]);
    expect(await scheduled(s, "computeMatchReferenceBorders")).toEqual([]);

    const hand = await add(s, s.fx.strawberry2);
    await photo(s, hand);
    expect(await refOf(s, hand)).toBeNull();
    expect(await queued(s)).toHaveLength(1);
  });

  test("a scan saved from one checklist takes that tier and the check's border numbers", async () => {
    const s = await setup();
    const { copyId } = await scannedCopy(s, s.fx.gooden1, { border: BORDER });
    expect(await refOf(s, copyId)).toMatchObject({ tier: T.singleChecklist, border: BORDER });
    expect(await queued(s)).toEqual([]);
  });

  test("a kept Likely Base card never becomes a reference", async () => {
    const s = await setup();
    await scannedCopy(s, s.fx.gooden1, { versionBand: "likelyBase", decidedBy: "haiku" });
    expect(await refs(s)).toEqual([]);
  });

  test("a hand upload over a serial-proven scan keeps nothing that scan earned", async () => {
    const s = await setup();
    const { copyId } = await scannedCopy(s, s.fx.gooden1, {
      versionBand: "matched",
      decidedBy: "serial",
      border: BORDER,
    });
    expect(await refOf(s, copyId)).toMatchObject({ tier: T.printed, border: BORDER });
    await photo(s, copyId);
    expect(await refs(s)).toEqual([]);
    expect(await queued(s)).toEqual([]);
  });

  test("a swap over a serial-proven scan drops it, and swapping back reads it again", async () => {
    const s = await setup();
    const { copyId, scan, photoId } = await scannedCopy(s, s.fx.gooden1, {
      versionBand: "matched",
      decidedBy: "serial",
      border: BORDER,
    });
    await photo(s, copyId, "back", { ...scan, entryIndex: 1 });
    await s.me.mutation(api.copyPhotos.swap, { copyId });
    expect(await refs(s)).toEqual([]);
    await s.me.mutation(api.copyPhotos.swap, { copyId });
    expect(await refOf(s, copyId)).toMatchObject({ photoId, tier: T.printed, border: BORDER });
    await s.me.mutation(api.copyPhotos.remove, { copyId, side: "front" });
    expect(await refs(s)).toEqual([]);
  });

  test("a hand edit of the scan and its Undo move the row between the two photos", async () => {
    const s = await setup();
    const { copyId, photoId: original } = await scannedCopy(s, s.fx.gooden1, {
      versionBand: "matched",
      decidedBy: "serial",
    });
    const edited = await s.t.run(async (ctx) => {
      const live = (await ctx.db.get(original))!;
      const reserved = await reserveEditPhoto(ctx, {
        ownerId: ME.subject,
        copyId,
        side: "front",
        expectToken: live.token,
        pendingEdit: { turns: 1, crop: null, version: 1, status: "rendering", requestedAt: Date.now() },
      });
      await commitEditedPhoto(ctx, {
        ownerId: ME.subject,
        photoId: reserved.photoId,
        expectToken: live.token,
        contentType: "image/jpeg",
        imageBytes: 100,
        thumbBytes: 10,
      });
      return reserved.photoId;
    });
    expect(await refOf(s, copyId)).toMatchObject({ photoId: edited, tier: T.printed });
    await s.t.run((ctx) => undoEditedPhoto(ctx, { ownerId: ME.subject, copyId, photoId: edited }));
    expect(await refOf(s, copyId)).toMatchObject({ photoId: original, tier: T.printed });
  });
});

describe("a planted photo", () => {
  test("a hand upload on another copy of the checklist never outranks a kept scan or enters the borders", async () => {
    const s = await setup();
    const kept = await scannedCopy(s, s.fx.gooden1, { versionBand: "matched", decidedBy: "haiku", border: BORDER });
    const keptKey = `copy-photos/${(await s.t.run((ctx) => ctx.db.get(kept.photoId)))!.token}/image.jpg`;
    // Newer, on the same checklist: once on a copy with no pair, once over a pair's own copy.
    const loose = await add(s, s.fx.strawberry2);
    await photo(s, loose);
    const paired = await scannedCopy(s, s.fx.strawberry2, { byUser: true, border: BORDER });
    await photo(s, paired.copyId);

    expect((await refs(s)).map((r) => r.copyId)).toEqual([kept.copyId]);
    expect(await forCheck(s, [s.fx.baseId])).toEqual([
      { checklistId: s.fx.baseId, key: keptKey, contentType: "image/jpeg" },
    ]);
    expect(await queued(s)).toEqual([]);
    await s.t.action(internal.matchReferenceActions.computeMatchReferenceBorders, {
      copyIds: [loose, paired.copyId],
    });
    expect(measured.calls).toEqual([]);
    expect(
      await s.t.query(internal.matchReferenceReads.baseBorders, { setId: s.fx.setId, excludeCardIds: [] }),
    ).toEqual([BORDER]);
  });
});

describe("the hourly border allowance", () => {
  test("repeated swaps stop queueing at the limit, and the backfill fills the rest", async () => {
    const s = await setup();
    const { copyId } = await scannedCopy(s, s.fx.gooden1);
    await queued(s);
    for (let i = 0; i < MAX_BORDER_MEASUREMENTS_PER_HOUR + 5; i++) {
      // To the back and to the front again: a new row, with no numbers.
      await s.me.mutation(api.copyPhotos.swap, { copyId });
      await s.me.mutation(api.copyPhotos.swap, { copyId });
      await queued(s);
    }
    expect(jobs).toHaveLength(MAX_BORDER_MEASUREMENTS_PER_HOUR);
    expect(await refOf(s, copyId)).toMatchObject({ tier: T.singleChecklist });

    vi.stubEnv(BACKFILL_ENV_FLAG, "1");
    expect(
      await s.t.action(internal.matchReferenceActions.backfillMatchReferences, { confirm: BACKFILL_CONFIRM_TOKEN }),
    ).toMatchObject({ bordersNeeded: 1, bordersComputed: 1 });
    expect((await refOf(s, copyId))?.border).toEqual(BORDER);
  });

  test("is each collector's own, and a job takes a bounded number of copies", async () => {
    const s = await setup();
    const copyId = await add(s, s.fx.gooden1);
    const mine = Array.from({ length: MAX_BORDER_MEASUREMENTS_PER_HOUR + 3 }, () => ({ copyId, ownerId: ME.subject }));
    await s.t.mutation(internal.matchReferences.queueMatchReferenceBorders, {
      wanted: [...mine, { copyId, ownerId: "user_refother000001" }],
    });
    expect(jobs.flat()).toHaveLength(MAX_BORDER_MEASUREMENTS_PER_HOUR + 1);
    expect(Math.max(...jobs.map((j) => j.length))).toBe(BORDERS_PER_JOB);
    jobs = [];
    await s.t.mutation(internal.matchReferences.queueMatchReferenceBorders, { wanted: mine });
    expect(jobs).toEqual([]);
  });
});

describe("finding a restored copy's pair", () => {
  /** Restored copies (`scans`) whose pairs sit after `filler` others of one job. */
  async function restored(limit: number, scans: number[]) {
    const s = await setup({ documentsRead: limit });
    const gone = await add(s, s.fx.gooden1);
    await s.t.run((ctx) => ctx.db.delete(gone));
    const jobId = "job-long";
    const runId = await s.t.run((ctx) =>
      ctx.db.insert("intakeRuns", { userId: ME.subject, jobId, homeId: s.mainId, createdAt: 0, lastActivityAt: 0 }),
    );
    const pair = async (frontIndex: number, saved: boolean) =>
      s.t.run(async (ctx) => {
        const pairId = await ctx.db.insert("placeholderPairs", {
          jobId,
          userId: ME.subject,
          frontIndex,
          backIndex: frontIndex + 1,
          confidence: "exact",
          mechanism: "adjacency",
          score: 1,
        });
        await ctx.db.insert("intakeMatches", {
          runId,
          userId: ME.subject,
          pairId,
          frontIndex,
          backIndex: frontIndex + 1,
          readKey: "k",
          cardId: s.fx.gooden1,
          confidence: 100,
          band: "matched",
          reason: "numberAndPlayer",
          candidates: [],
          variations: [],
          ...(saved ? { savedCopyId: gone, savedAt: 1, savedQuantity: 1 } : {}),
        });
      });
    for (let i = 0; i < 100; i++) await pair(1000 + i * 2, false);
    for (const entry of scans) await pair(entry, true);
    for (let i = 0; i < 100; i++) await pair(2000 + i * 2, false);
    // Each copy's line is new, so only its photo leads back to a pair.
    for (const entry of scans) {
      const copyId = await add(s, s.fx.gooden1, { serialNumber: `${entry}` });
      const photoId = await s.t.run(async (ctx) => {
        await ctx.db.patch(copyId, { hasPhotos: true });
        return await ctx.db.insert("collectionCopyPhotos", {
          ownerId: ME.subject,
          copyId,
          side: "front",
          token: `${entry}`.padStart(32, "0"),
          contentType: "image/jpeg",
          imageBytes: 1,
          thumbBytes: 1,
          status: "live",
          since: 1,
          source: "intake",
          scan: { jobId, entryIndex: entry },
        });
      });
      expect(photoId).toBeTruthy();
    }
    return s;
  }
  const dry = (s: S) =>
    s.t.mutation(internal.matchReferences.backfillMatchReferencesPage, {
      cursor: null,
      apply: false,
      excludeCopyIds: [],
    });

  test("reads no further than the pair it wants", async () => {
    // 101 of the job's 201 pairs, not all of them.
    const s = await restored(150, [0]);
    expect(await dry(s)).toMatchObject({ inserted: 1, noPairScanPhoto: 0 });
  });

  test("reads a job's pairs once in a call, however many copies came from it", async () => {
    // Read afresh for each, five copies would pass 500.
    const s = await restored(250, [0, 2, 4, 6, 8]);
    expect(await dry(s)).toMatchObject({ inserted: 5, noPairScanPhoto: 0 });
  });
});

describe("NEO-974: a split save's two lines carry one scan", () => {
  /** A saved pair on two lines, both with its front scan, attached rest line first. */
  async function splitCopies(s: S) {
    const binder = await add(s, s.fx.gooden1);
    const rest = await add(s, s.fx.gooden1, { quantity: 2, homeId: s.box });
    const scan = await savedPair(s, binder, s.fx.gooden1);
    await s.t.run(async (ctx) => {
      const match = (await ctx.db.query("intakeMatches").collect()).find((m) => m.savedCopyId === binder)!;
      await ctx.db.patch(match._id, { savedRestCopyId: rest, savedRestQuantity: 2 });
    });
    await photo(s, rest, "front", scan);
    await photo(s, binder, "front", scan);
    return { binder, rest, scan };
  }

  test("only the binder's line is a reference", async () => {
    const s = await setup();
    const { binder } = await splitCopies(s);
    expect((await refs(s)).map((r) => r.copyId)).toEqual([binder]);
  });

  test("the run home's line put back by Undo is still not a second one", async () => {
    const s = await setup();
    const { binder, rest } = await splitCopies(s);
    const { removed } = await s.me.mutation(api.collection.removeCopy, { copyId: rest });
    await s.me.mutation(api.collection.restoreCopy, removed);
    expect((await refs(s)).map((r) => r.copyId)).toEqual([binder]);
  });

  test("with the binder's line gone and put back, it is the reference again", async () => {
    const s = await setup();
    const { binder } = await splitCopies(s);
    const { removed } = await s.me.mutation(api.collection.removeCopy, { copyId: binder });
    expect(await refs(s)).toEqual([]);
    const restored = await s.me.mutation(api.collection.restoreCopy, removed);
    expect((await refs(s)).map((r) => r.copyId)).toEqual([restored.copyId]);
  });
});

describe("a copy removed, restored or sold away", () => {
  test("removing ends the reference; Undo brings it back at the tier its pair earned", async () => {
    const s = await setup();
    const { copyId } = await scannedCopy(s, s.fx.gooden1);
    const { removed } = await s.me.mutation(api.collection.removeCopy, { copyId });
    expect(await refs(s)).toEqual([]);
    const restored = await s.me.mutation(api.collection.restoreCopy, removed);
    expect(await refOf(s, restored.copyId)).toMatchObject({ tier: T.singleChecklist });
  });

  test("Undo never turns a kept Likely Base card into a reference", async () => {
    const s = await setup();
    const { copyId } = await scannedCopy(s, s.fx.gooden1, { versionBand: "likelyBase" });
    const { removed } = await s.me.mutation(api.collection.removeCopy, { copyId });
    await s.me.mutation(api.collection.restoreCopy, removed);
    expect(await refs(s)).toEqual([]);
  });

  test("a sale that takes the line ends the reference", async () => {
    const s = await setup();
    await s.t.run((ctx) =>
      ctx.db.insert("marketplaceListingStates", {
        ownerId: ME.subject,
        platform: "bsc",
        listingStartedAt: 1,
        lastUpdated: 1,
      }),
    );
    const copyId = await add(s, s.fx.gooden1, { homeId: s.box, condition: "Near Mint" });
    const scan = await savedPair(s, copyId, s.fx.gooden1);
    await photo(s, copyId, "front", scan);
    expect(await refs(s)).toHaveLength(1);
    const r = await s.t.mutation(internal.listingSales.recordOrder, {
      ownerId: ME.subject,
      platform: "bsc",
      order: {
        orderId: "order-1",
        orderNo: "NO-1",
        orderDate: Date.now() + 1000,
        status: "READY_TO_SHIP",
        totals: { subtotalCents: 50 },
        items: [
          {
            platformCardId: "bsc-ref-1",
            condition: "near_mint",
            quantity: 1,
            priceCents: 25,
            sellerSku: buildListingSku({ cardId: s.fx.gooden1, bscCondition: "near_mint", boxId: s.box }),
            graded: false,
          },
        ],
      },
    });
    await s.t.mutation(internal.listingSales.applySaleItems, {
      ownerId: ME.subject,
      saleId: r.saleId!,
      indexes: r.toApply,
    });
    expect(await s.t.run((ctx) => ctx.db.get(copyId))).toBeNull();
    expect(await refs(s)).toEqual([]);
  });

  test("a private card filed onto a catalog card starts a reference from its own scan", async () => {
    const s = await setup();
    const { privateCardId } = await s.me.mutation(api.collectionRequests.requestCard, {
      setId: s.fx.setId,
      variantId: s.fx.baseId,
      cardNumber: "77",
      player: "Dwight Gooden",
    });
    const copyId = await add(s, privateCardId as never);
    const scan = await savedPair(s, copyId, s.fx.gold1);
    await photo(s, copyId, "front", scan);
    expect(await refs(s)).toEqual([]);
    await s.t.run((ctx) => moveOntoCatalogCard(ctx, ME.subject, privateCardId, s.fx.gooden1));
    expect(await refOf(s, copyId)).toMatchObject({ cardId: s.fx.gooden1, tier: T.collector });
  });

  test("a line that leaves through applyCopyChanges is followed; one without photos costs nothing", async () => {
    const s = await setup();
    const { copyId } = await scannedCopy(s, s.fx.gooden1);
    await s.t.run(async (ctx) => {
      const row = (await ctx.db.get(copyId))!;
      expect(changeOf(row, counted(row), null).photographedCopyId).toBe(copyId);
      expect("photographedCopyId" in changeOf({ ...row, hasPhotos: undefined }, counted(row), null)).toBe(false);
      await ctx.db.delete(copyId);
      await applyCopyChanges(ctx, ME.subject, [changeOf(row, counted(row), null)]);
    });
    expect(await refs(s)).toEqual([]);
  });

  test("a removal that ended its reference is not read again by applyCopyChanges", async () => {
    const s = await setup();
    const { copyId } = await scannedCopy(s, s.fx.gooden1);
    await s.t.run(async (ctx) => {
      const row = (await ctx.db.get(copyId))!;
      expect(referenceEnded(ctx, copyId)).toBe(false);
      await detachPhotos(ctx, row);
      expect(referenceEnded(ctx, copyId)).toBe(true);
    });
    expect(await refs(s)).toEqual([]);
  });
});

describe("Change version", () => {
  test("the copy's own scan moves to the new version at the collector tier", async () => {
    const s = await setup();
    const { copyId } = await scannedCopy(s, s.fx.gold1);
    const before = (await refOf(s, copyId))!;
    expect(await queued(s)).toEqual([]);
    await s.me.mutation(api.copyVersion.changeVersion, { copyId, cardId: s.fx.gooden1 });
    const after = (await refOf(s, copyId))!;
    expect(after).toMatchObject({ checklistId: s.fx.baseId, cardId: s.fx.gooden1, tier: T.collector });
    expect(after._id).not.toBe(before._id);
    expect(await refs(s)).toHaveLength(1);
    // Now on the Base, its numbers are measured.
    expect(await queued(s)).toEqual([[copyId]]);
    await s.t.action(internal.matchReferenceActions.computeMatchReferenceBorders, { copyIds: jobs[0] });
    expect((await refOf(s, copyId))?.border).toEqual(BORDER);
    expect(measured.calls).toEqual([3]);
  });

  test("gives a hand upload no collector tier", async () => {
    const s = await setup();
    const { copyId } = await scannedCopy(s, s.fx.gold1);
    await photo(s, copyId);
    await s.me.mutation(api.copyVersion.changeVersion, { copyId, cardId: s.fx.gooden1 });
    expect(await refs(s)).toEqual([]);
    expect(await queued(s)).toEqual([]);
  });

  test("a kept Likely Base card becomes a reference for the version the collector picked, and stays one", async () => {
    const s = await setup();
    const { copyId } = await scannedCopy(s, s.fx.gooden1, { versionBand: "likelyBase" });
    await s.me.mutation(api.copyVersion.changeVersion, { copyId, cardId: s.fx.gold1 });
    expect(await refOf(s, copyId)).toMatchObject({ checklistId: s.fx.goldId, tier: T.collector });
    // Back again: the collector's word, not the pair's old band.
    await s.me.mutation(api.copyVersion.changeVersion, { copyId, cardId: s.fx.gooden1 });
    expect(await refOf(s, copyId)).toMatchObject({ checklistId: s.fx.baseId, tier: T.collector });
  });

  test("records the version-changed event", async () => {
    const s = await setup();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const copyId = await add(s, s.fx.gold1);
    await s.me.mutation(api.copyVersion.changeVersion, { copyId, cardId: s.fx.gooden1 });
    expect(log.mock.calls.some(([line]) => String(line).includes("copy_version_changed"))).toBe(true);
    log.mockRestore();
  });
});

describe("a card moved to another row", () => {
  test("the reference follows its copy, and a Base destination asks for numbers", async () => {
    const s = await setup();
    const { copyId } = await scannedCopy(s, s.fx.gold1);
    await s.t.run(async (ctx) => {
      const card = (await ctx.db.get(s.fx.gold1))!;
      await moveCards(ctx, s.fx.baseId, [{ card, slotMap: {} }], Date.now());
    });
    expect(await refOf(s, copyId)).toMatchObject({ checklistId: s.fx.baseId, tier: T.singleChecklist });
    expect(await queued(s)).toEqual([[copyId]]);
  });

  test("copies left for the deferred chain are followed by it", async () => {
    const s = await setup();
    const { copyId } = await scannedCopy(s, s.fx.gold1);
    // As the move leaves it: the card moved, the copy not yet re-pointed.
    await s.t.run((ctx) => ctx.db.patch(s.fx.gold1, { selectorOptionId: s.fx.baseId }));
    expect(await forCheck(s, [s.fx.goldId])).toEqual([]);
    await s.t.mutation(internal.setShapeMove.repointMovedCardCopies, {
      cardIds: [s.fx.gold1],
      index: 0,
      cursor: null,
    });
    expect(await refOf(s, copyId)).toMatchObject({ checklistId: s.fx.baseId });
  });

  test("a big move hands the references to a scheduled page", async () => {
    const s = await setup();
    const { copyId } = await scannedCopy(s, s.fx.gold1);
    await s.t.run((ctx) => ctx.db.patch(copyId, { variantId: s.fx.baseId }));
    await s.t.mutation(internal.matchReferences.followMatchReferenceMoves, {
      copyIds: Array.from({ length: MOVED_REFERENCES_INLINE + 1 }, () => copyId),
      index: 0,
    });
    expect(await refOf(s, copyId)).toMatchObject({ checklistId: s.fx.baseId });
  });
});

describe("what a reader refuses", () => {
  /** Two Base cards with a reference each; `gooden1` is the collector's tier, `strawberry2` a single-checklist scan. */
  async function twoRefs() {
    const s = await setup();
    const { copyId: first } = await scannedCopy(s, s.fx.gooden1, { byUser: true });
    const { copyId: second } = await scannedCopy(s, s.fx.strawberry2);
    const keyOf = async (copyId: Id<"collectionCopies">) => {
      const row = (await refOf(s, copyId))!;
      const front = (await s.t.run((ctx) => ctx.db.get(row.photoId)))!;
      return `copy-photos/${front.token}/image.jpg`;
    };
    return { s, first, second, keys: [await keyOf(first), await keyOf(second)] };
  }

  test("the highest tier wins, and the card being checked is skipped", async () => {
    const { s, keys } = await twoRefs();
    expect(await forCheck(s, [s.fx.baseId, s.fx.goldId])).toEqual([
      { checklistId: s.fx.baseId, key: keys[0], contentType: "image/jpeg" },
    ]);
    expect(await forCheck(s, [s.fx.baseId], [s.fx.gooden1])).toEqual([
      { checklistId: s.fx.baseId, key: keys[1], contentType: "image/jpeg" },
    ]);
    expect(await forCheck(s, [s.fx.baseId], [s.fx.gooden1, s.fx.strawberry2])).toEqual([]);
  });

  test.each([
    ["the copy gone", async (s: S, id: Id<"collectionCopies">) => s.t.run((ctx) => ctx.db.delete(id))],
    [
      "the copy on another card",
      async (s: S, id: Id<"collectionCopies">) => s.t.run((ctx) => ctx.db.patch(id, { cardId: s.fx.gold1 })),
    ],
    [
      "the copy on another version",
      async (s: S, id: Id<"collectionCopies">) => s.t.run((ctx) => ctx.db.patch(id, { variantId: s.fx.goldId })),
    ],
    [
      "the card moved",
      async (s: S) => s.t.run((ctx) => ctx.db.patch(s.fx.gooden1, { selectorOptionId: s.fx.goldId })),
    ],
    [
      "the photo replaced",
      async (s: S, id: Id<"collectionCopies">) =>
        s.t.run(async (ctx) => {
          const row = (await ctx.db.query("matchReferences").collect()).find((r) => r.copyId === id)!;
          await ctx.db.patch(row.photoId, { status: "replaced" });
        }),
    ],
    [
      "the photo now the back",
      async (s: S, id: Id<"collectionCopies">) =>
        s.t.run(async (ctx) => {
          const row = (await ctx.db.query("matchReferences").collect()).find((r) => r.copyId === id)!;
          await ctx.db.patch(row.photoId, { side: "back" });
        }),
    ],
  ])("a row with %s, even before it is cleaned up", async (_name, breakIt) => {
    const { s, first, keys } = await twoRefs();
    await breakIt(s, first);
    expect((await forCheck(s, [s.fx.baseId])).map((r) => r.key)).toEqual([keys[1]]);
  });

  test("the checks get bytes, never a key or an owner", async () => {
    const { s } = await twoRefs();
    const ctx = { runQuery: (ref: never, args: never) => s.t.query(ref, args) };
    const got = await readCheckReferences(ctx as never, { checklistIds: [s.fx.baseId], excludeCardIds: [] });
    expect(got).toEqual([{ checklistId: s.fx.baseId, image: new Uint8Array(3), contentType: "image/jpeg" }]);
  });

  test("Base border numbers: measured scans of other cards only", async () => {
    const { s, first } = await twoRefs();
    await s.t.action(internal.matchReferenceActions.computeMatchReferenceBorders, { copyIds: [first] });
    const borders = (excludeCardIds: Id<"cardChecklist">[]) =>
      s.t.query(internal.matchReferenceReads.baseBorders, { setId: s.fx.setId, excludeCardIds });
    expect(await borders([])).toEqual([BORDER]);
    expect(await borders([s.fx.gooden1])).toEqual([]);
  });

  test("a border measured for a photo since replaced is not kept", async () => {
    const s = await setup();
    const { copyId, scan, photoId: old } = await scannedCopy(s, s.fx.gooden1);
    await s.me.mutation(api.copyPhotos.remove, { copyId, side: "front" });
    await photo(s, copyId, "front", scan);
    expect(
      await s.t.mutation(internal.matchReferences.saveBorder, { copyId, photoId: old, border: BORDER }),
    ).toBe(false);
    expect((await refOf(s, copyId))?.border).toBeUndefined();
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
    const { s, first } = await twoRefs();
    await s.t.action(internal.matchReferenceActions.computeMatchReferenceBorders, { copyIds: [first] });
    const borders = () =>
      s.t.query(internal.matchReferenceReads.baseBorders, { setId: s.fx.setId, excludeCardIds: [] });
    await s.admin.mutation(api.matchReferences.stopChecklistReferences, { checklistId: s.fx.baseId });
    await s.admin.mutation(api.matchReferences.stopChecklistReferences, { checklistId: s.fx.baseId });
    expect(await s.t.run((ctx) => ctx.db.query("matchReferenceStops").collect())).toHaveLength(1);
    expect(await forCheck(s, [s.fx.baseId])).toEqual([]);
    expect(await borders()).toEqual([]);
    expect(
      await s.admin.query(api.matchReferences.checklistReferenceSummary, { checklistId: s.fx.baseId }),
    ).toMatchObject({ total: 2, stoppedAt: expect.any(Number) });
    await s.admin.mutation(api.matchReferences.resumeChecklistReferences, { checklistId: s.fx.baseId });
    expect(await forCheck(s, [s.fx.baseId])).toHaveLength(1);
    expect(await borders()).toHaveLength(1);
  });
});

describe("the admin's view", () => {
  const firstPage = { numItems: 10, cursor: null };

  test("lists live references best first, with the card and no owner", async () => {
    const s = await setup();
    await scannedCopy(s, s.fx.strawberry2);
    await scannedCopy(s, s.fx.gooden1, { byUser: true });

    const list = await s.admin.query(api.matchReferences.listChecklistReferences, {
      checklistId: s.fx.baseId,
      paginationOpts: firstPage,
    });
    expect(list.page.map((r) => [r.card.cardNumber, r.tier])).toEqual([
      ["1", T.collector],
      ["2", T.singleChecklist],
    ]);
    expect(list.page[0].thumbUrl).toContain("/copy-photo/");
    const summary = await s.admin.query(api.matchReferences.checklistReferenceSummary, {
      checklistId: s.fx.baseId,
    });
    expect(summary).toMatchObject({
      total: 2,
      truncated: false,
      byTier: { printed: 0, collector: 1, singleChecklist: 1, keptMatched: 0 },
      stoppedAt: null,
    });
    const sent = JSON.stringify([list, summary]);
    for (const secret of [ME.subject, ME.email, ME.name, "ownerId", "copyId"]) expect(sent).not.toContain(secret);
  });

  test("a bad id is an empty page and a null summary", async () => {
    const s = await setup();
    expect(
      await s.admin.query(api.matchReferences.listChecklistReferences, {
        checklistId: "nope",
        paginationOpts: firstPage,
      }),
    ).toMatchObject({ page: [], isDone: true });
    expect(await s.admin.query(api.matchReferences.checklistReferenceSummary, { checklistId: "nope" })).toBeNull();
  });
});

describe("the backfill", () => {
  /**
   * Five photographed copies from before the table existed, and one photo-less:
   * a hand upload and a scan with no pair, two scans with one (the second with
   * the check's numbers), and a held one.
   */
  async function before() {
    const s = await setup();
    const hand = await add(s, s.fx.gooden1);
    await photo(s, hand, "back");
    await photo(s, hand);
    const unpaired = await add(s, s.fx.gooden1);
    await photo(s, unpaired, "front", { jobId: "job-none", entryIndex: 0 });
    const { copyId: unmeasured } = await scannedCopy(s, s.fx.gooden1);
    const { copyId: scanned } = await scannedCopy(s, s.fx.strawberry2, { border: BORDER });
    const { copyId: held } = await scannedCopy(s, s.fx.gold1);
    await add(s, s.fx.futureStar);
    await s.t.run(async (ctx) => {
      for (const row of await ctx.db.query("matchReferences").collect()) await ctx.db.delete(row._id);
    });
    await cancelScheduled(s.t as never);
    return { s, hand, unmeasured, scanned, held };
  }
  const run = (s: S, args: Record<string, unknown>) =>
    s.t.action(internal.matchReferenceActions.backfillMatchReferences, args as never);

  test("is a dry run unless armed, and refuses the token without the flag", async () => {
    const { s, held } = await before();
    const dry = await run(s, { excludeCopyIds: [held] });
    expect(dry).toMatchObject({
      armed: false,
      complete: true,
      fronts: 5,
      excluded: 1,
      inserted: 2,
      notEligible: 2,
      noPairScanPhoto: 1,
      noPairHandUpload: 1,
      bordersNeeded: 1,
    });
    expect(await run(s, { confirm: BACKFILL_CONFIRM_TOKEN })).toMatchObject({ armed: false });
    expect(await refs(s)).toEqual([]);
    expect(measured.calls).toEqual([]);
  });

  test("armed, it resumes page by page, leaves the excluded copy alone and measures Base scans", async () => {
    const { s, unmeasured, scanned, held } = await before();
    vi.stubEnv(BACKFILL_ENV_FLAG, "1");
    const done = await run(s, { confirm: BACKFILL_CONFIRM_TOKEN, pageSize: 1, excludeCopyIds: [held] });
    expect(done).toMatchObject({
      armed: true,
      complete: true,
      excluded: 1,
      inserted: 2,
      notEligible: 2,
      noPairScanPhoto: 1,
      noPairHandUpload: 1,
      bordersComputed: 1,
      bordersFailed: 0,
    });
    // Oldest photo first.
    expect((await refs(s)).map((r) => [r.copyId, r.tier])).toEqual([
      [unmeasured, T.singleChecklist],
      [scanned, T.singleChecklist],
    ]);
    expect((await refOf(s, unmeasured))?.border).toEqual(BORDER);
    expect(await run(s, { confirm: BACKFILL_CONFIRM_TOKEN, excludeCopyIds: [held] })).toMatchObject({
      inserted: 0,
      unchanged: 2,
      bordersNeeded: 0,
    });
  });

  test("a resume cursor picks up where a call stopped", async () => {
    const { s } = await before();
    const first = await s.t.mutation(internal.matchReferences.backfillMatchReferencesPage, {
      cursor: null,
      apply: false,
      pageSize: 2,
      excludeCopyIds: [],
    });
    expect(first.isDone).toBe(false);
    const rest = await run(s, { cursor: first.continueCursor });
    expect(first.fronts + rest.fronts).toBe(5);
  });

  test("verify counts what is missing and what is dead, and writes nothing", async () => {
    const { s, unmeasured, held } = await before();
    const verify = () => s.t.action(internal.matchReferences.verifyMatchReferences, { excludeCopyIds: [held] });
    expect((await verify()).state.counts).toMatchObject({ missing: 2, dead: 0 });
    expect(await refs(s)).toEqual([]);
    vi.stubEnv(BACKFILL_ENV_FLAG, "1");
    await run(s, { confirm: BACKFILL_CONFIRM_TOKEN, excludeCopyIds: [held] });
    expect((await verify()).state.counts).toEqual({
      missing: 0,
      stale: 0,
      ineligible: 0,
      dead: 0,
      missingBorder: 0,
      excludedWithReference: 0,
    });
    await s.t.run((ctx) => ctx.db.delete(unmeasured));
    expect((await verify()).state).toMatchObject({
      counts: { dead: 1 },
      samples: [{ kind: "dead", copyId: unmeasured }],
    });
  });
});

describe("who may ask", () => {
  test.each([
    ["anonymous", null, /Not authenticated/],
    ["a signed-in collector", ME, /Admin access required/],
  ])("%s is refused by all four admin functions", async (_name, identity, message) => {
    const s = await setup();
    const caller = identity ? s.t.withIdentity(identity) : s.t;
    const checklistId = s.fx.baseId;
    await expect(
      caller.query(api.matchReferences.listChecklistReferences, {
        checklistId,
        paginationOpts: { numItems: 1, cursor: null },
      }),
    ).rejects.toThrow(message);
    await expect(caller.query(api.matchReferences.checklistReferenceSummary, { checklistId })).rejects.toThrow(message);
    await expect(caller.mutation(api.matchReferences.stopChecklistReferences, { checklistId })).rejects.toThrow(message);
    await expect(caller.mutation(api.matchReferences.resumeChecklistReferences, { checklistId })).rejects.toThrow(message);
    expect(await s.t.run((ctx) => ctx.db.query("matchReferenceStops").collect())).toEqual([]);
  });
});
