/**
 * NEO-976 — runs the one-time load of one owner's photos as stock photos
 * (`stockPhotoLoad.ts` has the rules), and checks it afterwards.
 *
 * Each photo is one `photoEdits.renderSharedPhoto` (source `ownerLoad`): live
 * at once, or waiting (`stockPhotoLoad.waitsForReview`), and on the admins'
 * review list either way. `RENDERS_AT_ONCE` run together.
 * A side that has a live stock photo is never touched, so a second run writes
 * nothing and a stopped one is run again. A `resume` goes on only the run that
 * returned it: the same owner and excluded copies, and armed or dry alike.
 *
 * A dry run unless armed. Refused unless the owner's consent is yes.
 *
 * ## Operator commands
 *
 *   # Dry run: what would be loaded (writes nothing)
 *   npx convex run stockPhotoLoadActions:loadOwnerStockPhotos '{"ownerId":"<id>","excludeCopyIds":["<copy id>"]}'
 *
 *   # Armed: set the flag, run, then remove it
 *   npx convex env set ALLOW_STOCK_PHOTO_LOAD 1
 *   npx convex run stockPhotoLoadActions:loadOwnerStockPhotos '{"ownerId":"<id>","excludeCopyIds":[...],"confirm":"LOAD"}'
 *   #    while `complete` is false, the same again with "resume": <the last answer's `resume`>
 *   npx convex env remove ALLOW_STOCK_PHOTO_LOAD
 *
 *   # Verify (reads only)
 *   npx convex run stockPhotoLoadActions:verifyOwnerStockLoad '{"ownerId":"<id>","excludeCopyIds":[...]}'
 *
 * Production: the same with --prod. A Base fills its border sample over the
 * following turns and hours (`stockReferences.topUpBaseSample`);
 * `matchReferenceActions:backfillStockReferences` fills it at once.
 */

import { v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { CATALOG_PHOTO_MIN_LONG_EDGE } from "./lib/catalogPhotoRows";
import { imageDimensions, longEdgeOf, type ImageDimensions } from "./lib/imageDimensions";
import { getObjectBytes, r2Config, signedGetUrl, type R2Config } from "./lib/r2";
import { copyPhotoObjectKey, MAX_COPY_PHOTO_BYTES } from "./copyPhotos";
import type { MatchReferenceTier } from "./stockPhotoEvidence";
import {
  addSample,
  byPhotoAge,
  contestedFronts,
  emptyPlanCounts,
  loadPlanCountsFields,
  loadSampleValidator,
  LOOKUP_BATCH,
  planOwnerLoad,
  resolveCopy,
  type GoneLine,
  type HeldCopy,
  type LoadCard,
  type LoadPhoto,
  type LoadPlanCounts,
  type LoadSample,
  type LoadStockRow,
  type PlannedCard,
  type PlannedSide,
  type ResolvedCopy,
} from "./stockPhotoLoad";

/** The env flag and the word that arm a run that writes. */
export const LOAD_ENV_FLAG = "ALLOW_STOCK_PHOTO_LOAD";
export const LOAD_CONFIRM_TOKEN = "LOAD";
/** Renders in flight together. */
export const RENDERS_AT_ONCE = 4;
/** Source headers read together when nothing is rendered. */
const HEADERS_AT_ONCE = 16;
/** Fronts one tier query takes: each can read its job's pairs. */
const TIERS_PER_QUERY = 25;
/** A call takes no new card past this; run again with `resume`. */
const TIME_BUDGET_MS = 150_000;
/** The first bytes of a photo, which hold a JPEG's size. */
const HEADER_BYTES = 64 * 1024;
const HEADER_TIMEOUT_MS = 5_000;
const SIGNED_READ_SECONDS = 60;

// ───────────────────────────────────────────────────────────────────────────
// Gathering
// ───────────────────────────────────────────────────────────────────────────

function chunks<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += LOOKUP_BATCH) out.push(items.slice(i, i + LOOKUP_BATCH));
  return out;
}

async function ownerPhotos(ctx: ActionCtx, ownerId: string): Promise<LoadPhoto[]> {
  const photos: LoadPhoto[] = [];
  let cursor: string | null = null;
  for (;;) {
    const page: { photos: LoadPhoto[]; isDone: boolean; cursor: string } = await ctx.runQuery(
      internal.stockPhotoLoad.loadPhotosPage,
      { ownerId, cursor },
    );
    photos.push(...page.photos);
    if (page.isDone) return photos;
    cursor = page.cursor;
  }
}

/** The card each of `copyIds` is of: its own row, else its sale lines, else its intake pair. */
async function resolveCopies(
  ctx: ActionCtx,
  ownerId: string,
  copyIds: ReadonlyArray<Id<"collectionCopies">>,
  photos: readonly LoadPhoto[],
): Promise<Map<Id<"collectionCopies">, ResolvedCopy>> {
  const held = new Map<Id<"collectionCopies">, HeldCopy>();
  const others = new Set<Id<"collectionCopies">>();
  for (const batch of chunks(copyIds)) {
    const found: { held: HeldCopy[]; others: Id<"collectionCopies">[] } = await ctx.runQuery(
      internal.stockPhotoLoad.loadHeldCopies,
      { ownerId, copyIds: batch },
    );
    for (const copy of found.held) held.set(copy.copyId, copy);
    for (const copyId of found.others) others.add(copyId);
  }

  const gone = copyIds.filter((id) => !held.has(id) && !others.has(id));
  const sales = new Map<Id<"collectionCopies">, GoneLine[]>();
  const pairs = new Map<Id<"collectionCopies">, GoneLine[]>();
  const keep = (into: Map<Id<"collectionCopies">, GoneLine[]>, lines: readonly GoneLine[]) => {
    for (const line of lines) into.set(line.copyId, [...(into.get(line.copyId) ?? []), line]);
  };
  if (gone.length > 0) {
    let cursor: string | null = null;
    for (;;) {
      const page: { lines: GoneLine[]; isDone: boolean; cursor: string } = await ctx.runQuery(
        internal.stockPhotoLoad.loadSalesPage,
        { ownerId, copyIds: gone, cursor },
      );
      keep(sales, page.lines);
      if (page.isDone) break;
      cursor = page.cursor;
    }
    for (const batch of chunks(gone)) {
      keep(pairs, await ctx.runQuery(internal.stockPhotoLoad.loadPairs, { ownerId, copyIds: batch }));
    }
  }

  const photographedAt = new Map<Id<"collectionCopies">, number>();
  for (const photo of photos) {
    const at = photographedAt.get(photo.copyId);
    if (at === undefined || photo.createdAt < at) photographedAt.set(photo.copyId, photo.createdAt);
  }
  return new Map(
    copyIds
      .filter((id) => !others.has(id))
      .map((copyId) => [
        copyId,
        resolveCopy({
          copyId,
          held: held.get(copyId),
          sales: sales.get(copyId) ?? [],
          pairs: pairs.get(copyId) ?? [],
          photographedAt: photographedAt.get(copyId) ?? 0,
        }),
      ]),
  );
}

async function planFor(
  ctx: ActionCtx,
  ownerId: string,
  photos: readonly LoadPhoto[],
  copies: ReadonlyMap<Id<"collectionCopies">, ResolvedCopy>,
  excluded: ReadonlySet<Id<"collectionCopies">>,
): Promise<{ cards: PlannedCard[]; counts: LoadPlanCounts; samples: LoadSample[] }> {
  const cardIds = [...new Set([...copies.values()].flatMap((c) => (c.cardId ? [c.cardId] : [])))];
  const cards = new Map<Id<"cardChecklist">, LoadCard>();
  for (const batch of chunks(cardIds)) {
    const found: LoadCard[] = await ctx.runQuery(internal.stockPhotoLoad.loadCards, { cardIds: batch });
    for (const card of found) cards.set(card.cardId, card);
  }
  const input = { photos, copies, cards, excluded };
  const fronts = contestedFronts(input);
  const tiers = new Map<Id<"collectionCopyPhotos">, MatchReferenceTier>();
  for (let i = 0; i < fronts.length; i += TIERS_PER_QUERY) {
    const found: Array<{ photoId: Id<"collectionCopyPhotos">; tier: MatchReferenceTier }> = await ctx.runQuery(
      internal.stockPhotoLoad.loadFrontTiers,
      { fronts: fronts.slice(i, i + TIERS_PER_QUERY) },
    );
    for (const { photoId, tier } of found) tiers.set(photoId, tier);
  }
  return planOwnerLoad({ ...input, tiers });
}

// ───────────────────────────────────────────────────────────────────────────
// Source size
// ───────────────────────────────────────────────────────────────────────────

/** The size in the first bytes of a stored photo, or null. */
async function headerSize(config: R2Config, key: string): Promise<ImageDimensions | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEADER_TIMEOUT_MS);
  try {
    const url = await signedGetUrl(config, key, SIGNED_READ_SECONDS);
    const res = await fetch(url, {
      headers: { Range: `bytes=0-${HEADER_BYTES - 1}` },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return imageDimensions(new Uint8Array(await res.arrayBuffer()));
  } catch {
    // Never the error's words: it can carry the object's URL.
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Whether a source is big enough to make a stock photo from. Checked before the
 * render, so one that never could be leaves no failed row behind.
 */
async function sourceSize(config: R2Config, photo: LoadPhoto): Promise<"fine" | "tooSmall" | "unreadable"> {
  const key = copyPhotoObjectKey(photo.token, "image", photo.contentType);
  let size = await headerSize(config, key);
  if (!size) {
    // A WebP's size can't be read from a cut-off file: take the whole one.
    const read = await getObjectBytes(config, key, { maxBytes: MAX_COPY_PHOTO_BYTES });
    size = read.kind === "ok" ? imageDimensions(new Uint8Array(read.bytes)) : null;
  }
  if (!size) return "unreadable";
  return longEdgeOf(size) < CATALOG_PHOTO_MIN_LONG_EDGE ? "tooSmall" : "fine";
}

// ───────────────────────────────────────────────────────────────────────────
// Walking the plan
// ───────────────────────────────────────────────────────────────────────────

/** The last card walked, in the load's order. */
const walkedToValidator = v.object({ at: v.number(), cardId: v.id("cardChecklist") });
type WalkedTo = Infer<typeof walkedToValidator>;

/**
 * The cards after `after`, `atOnce` at a time, their sides one after another,
 * until the page or the time is used up. Every card taken is finished.
 */
async function walkCards(
  cards: readonly PlannedCard[],
  opts: { after: WalkedTo | null; pageSize: number; atOnce: number; startedAt: number },
  each: (side: PlannedSide) => Promise<void>,
): Promise<{ after: WalkedTo | null; walked: number; complete: boolean }> {
  const { after } = opts;
  const rest = after === null ? cards : cards.filter((card) => byPhotoAge(card, after) > 0);
  let next = 0;
  const lane = async () => {
    while (next < rest.length && next < opts.pageSize) {
      if (next > 0 && Date.now() - opts.startedAt >= TIME_BUDGET_MS) return;
      const card = rest[next++];
      for (const side of card.sides) await each(side);
    }
  };
  await Promise.all(Array.from({ length: opts.atOnce }, lane));
  const last = next > 0 ? { at: rest[next - 1].at, cardId: rest[next - 1].cardId } : after;
  return { after: last, walked: next, complete: next >= rest.length };
}

const pageOf = (pageSize: number | undefined) =>
  pageSize === undefined ? Number.MAX_SAFE_INTEGER : Math.max(1, Math.floor(pageSize));

/** The arguments a `resume` carries, so it goes on only the run that returned it. */
const resumeOfFields = { ownerId: v.string(), excludeCopyIds: v.array(v.id("collectionCopies")) };
type ResumeOf = { ownerId: string; excludeCopyIds: Array<Id<"collectionCopies">>; armed?: boolean };

/** Excluded copies as a set: their order and repeats say nothing. */
const excludedList = (ids: ReadonlyArray<Id<"collectionCopies">> | undefined) => [...new Set(ids ?? [])].sort();

/** Why `resume` may not go on this call, or null when it is the same run's. */
function otherRunResume(resume: ResumeOf, call: ResumeOf): string | null {
  const differs = [
    ...(resume.ownerId === call.ownerId ? [] : ["ownerId"]),
    ...(excludedList(resume.excludeCopyIds).join() === excludedList(call.excludeCopyIds).join()
      ? []
      : ["excludeCopyIds"]),
    ...(resume.armed === call.armed ? [] : ["confirm (armed or dry run)"]),
  ];
  if (differs.length === 0) return null;
  return `resume is from a different run: ${differs.join(", ")} changed. Pass what the call that returned it passed, or leave resume out to start again.`;
}

// ───────────────────────────────────────────────────────────────────────────
// The load
// ───────────────────────────────────────────────────────────────────────────

const loadRunValidator = v.object({
  /** Cards walked, over every call. */
  cards: v.number(),
  /** Live at once. */
  loaded: v.number(),
  /** Loaded to wait for an admin. */
  waiting: v.number(),
  tooSmall: v.number(),
  unreadable: v.number(),
  failed: v.number(),
  dropped: v.record(v.string(), v.number()),
  samples: v.array(loadSampleValidator),
});
type LoadRun = Infer<typeof loadRunValidator>;

const loadResumeValidator = v.object({
  ...resumeOfFields,
  armed: v.boolean(),
  after: v.union(walkedToValidator, v.null()),
  run: loadRunValidator,
});
type LoadResume = Infer<typeof loadResumeValidator>;

const loadResultValidator = v.object({
  armed: v.boolean(),
  message: v.string(),
  complete: v.boolean(),
  resume: v.optional(loadResumeValidator),
  /** The whole load as it stands at this call. */
  plan: v.object(loadPlanCountsFields),
  planSamples: v.array(loadSampleValidator),
  run: loadRunValidator,
});
type LoadResult = Infer<typeof loadResultValidator>;

const emptyRun = (): LoadRun => ({
  cards: 0,
  loaded: 0,
  waiting: 0,
  tooSmall: 0,
  unreadable: 0,
  failed: 0,
  dropped: {},
  samples: [],
});

/**
 * Load one owner's photos as stock photos. A DRY RUN unless armed: set
 * `ALLOW_STOCK_PHOTO_LOAD=1` on the deployment and pass `{"confirm":"LOAD"}`;
 * remove the flag after. Refused unless the owner's consent is yes. While
 * `complete` is false, run again with `resume`.
 */
export const loadOwnerStockPhotos = internalAction({
  args: {
    ownerId: v.string(),
    /** Copies never loaded from. */
    excludeCopyIds: v.optional(v.array(v.id("collectionCopies"))),
    confirm: v.optional(v.string()),
    resume: v.optional(loadResumeValidator),
    /** Cards one call walks at most. */
    pageSize: v.optional(v.number()),
  },
  returns: loadResultValidator,
  handler: async (ctx, args): Promise<LoadResult> => {
    const startedAt = Date.now();
    const intendsToWrite = args.confirm === LOAD_CONFIRM_TOKEN;
    const flag = process.env[LOAD_ENV_FLAG] === "1";
    const armed = intendsToWrite && flag;
    const run: LoadRun = structuredClone(args.resume?.run ?? emptyRun());
    const refuse = (message: string): LoadResult => ({
      armed: false,
      message: `Refused: ${message} Nothing was written.`,
      complete: false,
      ...(args.resume ? { resume: args.resume } : {}),
      plan: emptyPlanCounts(),
      planSamples: [],
      run,
    });
    if (intendsToWrite && !flag) {
      return refuse(`set ${LOAD_ENV_FLAG}=1 on this deployment, re-run, and remove it afterwards.`);
    }
    const runOf = { ownerId: args.ownerId, excludeCopyIds: excludedList(args.excludeCopyIds), armed };
    const otherRun = args.resume ? otherRunResume(args.resume, runOf) : null;
    if (otherRun) return refuse(otherRun);
    const consented: boolean = await ctx.runQuery(internal.stockPhotoLoad.loadConsent, { ownerId: args.ownerId });
    if (!consented) return refuse("this owner has not said yes to sharing their photos.");
    const config = r2Config();
    if (!config) return refuse("photo storage is not set up on this deployment.");

    const photos = await ownerPhotos(ctx, args.ownerId);
    const copyIds = [...new Set(photos.map((p) => p.copyId))];
    const copies = await resolveCopies(ctx, args.ownerId, copyIds, photos);
    const plan = await planFor(ctx, args.ownerId, photos, copies, new Set(args.excludeCopyIds ?? []));

    const walked = await walkCards(
      plan.cards,
      {
        after: args.resume?.after ?? null,
        pageSize: pageOf(args.pageSize),
        atOnce: armed ? RENDERS_AT_ONCE : HEADERS_AT_ONCE,
        startedAt,
      },
      async ({ side, cardId, photo, goesLive }) => {
        const sample = (kind: string) => addSample(run.samples, { kind, id: photo.copyId, side });
        const size = await sourceSize(config, photo);
        if (size !== "fine") {
          run[size]++;
          sample(size);
          return;
        }
        if (!armed) return;
        try {
          const outcome: "live" | "waiting" | "dropped" | "failed" = await ctx.runAction(
            internal.photoEdits.renderSharedPhoto,
            // Offered by the operator now: the owner's yes was checked above.
            { copyPhotoId: photo.photoId, cardId, source: "ownerLoad", goesLive, offeredAt: Date.now() },
          );
          if (outcome === "live") run.loaded++;
          else if (outcome === "waiting") run.waiting++;
          else if (outcome === "dropped") {
            const reason: string = await ctx.runQuery(internal.stockPhotoLoad.loadDropReason, {
              copyPhotoId: photo.photoId,
              cardId,
            });
            run.dropped[reason] = (run.dropped[reason] ?? 0) + 1;
            sample(`dropped:${reason}`);
          } else {
            run.failed++;
            sample("failed");
          }
        } catch {
          run.failed++;
          sample("failed");
        }
      },
    );
    run.cards += walked.walked;
    const resume: LoadResume = { ...runOf, after: walked.after, run };
    // One audit line: counts and flags only.
    console.log(
      JSON.stringify({
        msg: "load_owner_stock_photos",
        armed,
        complete: walked.complete,
        sidesToLoad: plan.counts.sidesToLoad,
        sidesToWait: plan.counts.sidesToWait,
        cards: run.cards,
        loaded: run.loaded,
        waiting: run.waiting,
        tooSmall: run.tooSmall,
        unreadable: run.unreadable,
        failed: run.failed,
        dropped: run.dropped,
      }),
    );
    return {
      armed,
      message: armed
        ? walked.complete
          ? "Applied. Run the verify walk to confirm."
          : "Applied so far. Run again with resume."
        : `Dry run: nothing written. Arm with ${LOAD_ENV_FLAG}=1 and re-run with {"confirm":"${LOAD_CONFIRM_TOKEN}"}.`,
      complete: walked.complete,
      ...(walked.complete ? {} : { resume }),
      plan: plan.counts,
      planSamples: plan.samples,
      run,
    };
  },
});

// ───────────────────────────────────────────────────────────────────────────
// Verify
// ───────────────────────────────────────────────────────────────────────────

const verifyResumeValidator = v.object({
  ...resumeOfFields,
  after: v.union(walkedToValidator, v.null()),
  missingSides: v.number(),
  tooSmall: v.number(),
  unreadable: v.number(),
  samples: v.array(loadSampleValidator),
});

const verifyLoadResultValidator = v.object({
  complete: v.boolean(),
  resume: v.optional(verifyResumeValidator),
  counts: v.object({
    /** Eligible sides whose photo is neither live nor waiting as a stock photo, and could be. */
    missingSides: v.number(),
    /** Eligible sides whose source is too small to make one from. */
    tooSmall: v.number(),
    unreadable: v.number(),
    /** Stock photos made from an excluded copy. */
    excludedWithStock: v.number(),
    /** Stock photos on a card other than their copy's. */
    wrongCard: v.number(),
    /** Stock photos whose copy's card can no longer be told. */
    onUnplacedCopy: v.number(),
  }),
  samples: v.array(loadSampleValidator),
});
type VerifyLoadResult = Infer<typeof verifyLoadResultValidator>;

async function allStockRows(ctx: ActionCtx): Promise<LoadStockRow[]> {
  const rows: LoadStockRow[] = [];
  for (const status of ["live", "submitted"] as const) {
    let cursor: string | null = null;
    for (;;) {
      const page: { rows: LoadStockRow[]; isDone: boolean; cursor: string } = await ctx.runQuery(
        internal.stockPhotoLoad.loadStockRowsPage,
        { status, cursor },
      );
      rows.push(...page.rows);
      if (page.isDone) break;
      cursor = page.cursor;
    }
  }
  return rows;
}

/**
 * Read-only: eligible sides with no stock photo, stock photos of an excluded
 * copy, and stock photos on the wrong card. While `complete` is false, run
 * again with `resume` (only the missing sides are paged; the rest is counted
 * afresh). The references are `matchReferences:verifyStockReferences`'.
 */
export const verifyOwnerStockLoad = internalAction({
  args: {
    ownerId: v.string(),
    excludeCopyIds: v.optional(v.array(v.id("collectionCopies"))),
    resume: v.optional(verifyResumeValidator),
    pageSize: v.optional(v.number()),
  },
  returns: verifyLoadResultValidator,
  handler: async (ctx, args): Promise<VerifyLoadResult> => {
    const startedAt = Date.now();
    const runOf = { ownerId: args.ownerId, excludeCopyIds: excludedList(args.excludeCopyIds) };
    const otherRun = args.resume ? otherRunResume(args.resume, runOf) : null;
    if (otherRun) throw new Error(`Refused: ${otherRun}`);
    const config = r2Config();
    if (!config) throw new Error("Photo storage is not set up on this deployment.");
    const excluded = new Set(args.excludeCopyIds ?? []);
    const photos = await ownerPhotos(ctx, args.ownerId);
    const photographed = new Set(photos.map((p) => p.copyId));
    const stock = (await allStockRows(ctx)).flatMap((row) =>
      row.copyId && (row.addedBy === args.ownerId || photographed.has(row.copyId))
        ? [{ cardId: row.cardId, copyId: row.copyId }]
        : [],
    );
    const copies = await resolveCopies(
      ctx,
      args.ownerId,
      [...new Set([...photographed, ...stock.map((row) => row.copyId)])],
      photos,
    );
    const plan = await planFor(ctx, args.ownerId, photos, copies, excluded);

    const state = structuredClone(
      args.resume ?? { ...runOf, after: null, missingSides: 0, tooSmall: 0, unreadable: 0, samples: [] as LoadSample[] },
    );
    const samples: LoadSample[] = [];
    let excludedWithStock = 0;
    let wrongCard = 0;
    let onUnplacedCopy = 0;
    for (const row of stock) {
      if (excluded.has(row.copyId)) {
        excludedWithStock++;
        addSample(samples, { kind: "excludedWithStock", id: row.copyId });
      }
      const copy = copies.get(row.copyId);
      if (!copy) continue;
      // A private card's copy has no catalog card, so any stock photo of it is misplaced.
      if (copy.outcome === "private" || (copy.cardId && copy.cardId !== row.cardId)) {
        wrongCard++;
        addSample(samples, { kind: "wrongCard", id: row.cardId });
      } else if (!copy.cardId) {
        onUnplacedCopy++;
        addSample(samples, { kind: "onUnplacedCopy", id: row.copyId });
      }
    }

    const walked = await walkCards(
      plan.cards,
      { after: state.after, pageSize: pageOf(args.pageSize), atOnce: HEADERS_AT_ONCE, startedAt },
      async ({ side, cardId, photo }) => {
        const size = await sourceSize(config, photo);
        const kind = size === "fine" ? "missingSide" : size;
        state[size === "fine" ? "missingSides" : size]++;
        addSample(state.samples, { kind, id: cardId, side });
      },
    );
    state.after = walked.after;
    const counts = {
      missingSides: state.missingSides,
      tooSmall: state.tooSmall,
      unreadable: state.unreadable,
      excludedWithStock,
      wrongCard,
      onUnplacedCopy,
    };
    console.log(JSON.stringify({ msg: "verify_owner_stock_load", complete: walked.complete, ...counts }));
    return {
      complete: walked.complete,
      ...(walked.complete ? {} : { resume: state }),
      counts,
      samples: [...state.samples, ...samples],
    };
  },
});
