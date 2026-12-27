/**
 * NEO-976 — the one-time load of one owner's existing card photos as stock
 * photos (Jason, 2026-12-25: "create stock photos as copies of every image
 * that has been uplodaded to date as they are all from me"). This module is the
 * reads and the plan; `stockPhotoLoadActions.ts` runs it.
 *
 * The plan is worked out again on every call from the owner's photos, copies,
 * sale lines and intake pairs, and nothing about it is stored.
 *
 * ## The rules
 *
 *   - Every live photo of the owner, whatever made it. A rejected one
 *     (`stockRejected`) is left out.
 *   - One copy per card: held before gone, then a copy that can go live before
 *     one that must wait, then the surest front (its tier,
 *     `stockPhotoEvidence.ts`), then a copy with both sides, then the oldest.
 *     Both sides come from that copy where it has both; where it has one, the
 *     next copy may fill the other.
 *   - A copy whose line is gone has its card from the sale line that took it
 *     (`items[].from[].copyId`), else from the intake pair that saved it. Two
 *     cards, or none, is reported and skipped.
 *   - Live at once, except a gone copy found only by its intake pair, or that
 *     nothing says was not graded (`waitsForReview`): those wait for an admin.
 *   - Left out: graded copies, private cards, the excluded copies, a side that
 *     already has a live stock photo, and a photo already waiting as one.
 *   - Oldest photo first, as the references were filled before (NEO-939): of
 *     two that are equally sure, the check tries the newest first.
 */

import { v, type Infer } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalQuery } from "./_generated/server";
import { offerableSharedPhoto, ownerSharesPhotos } from "./catalogPhotos";
import { CARD_ROWS_CAP, liveCatalogPhotosOf } from "./lib/catalogPhotoRows";
import { matchReferenceTierValidator, photoSideValidator } from "./schema";
import { stockPhotoEvidence, type MatchReferenceTier } from "./stockPhotoEvidence";

/** Rows of the owner's photos, or of stock photos, one query reads. */
const ROWS_PAGE = 1000;
/** Sales one query reads (a sale's lines can make it large). */
const SALES_PAGE = 25;
/** Ids one lookup query takes. */
export const LOOKUP_BATCH = 200;
/** Lines of one pair index read for one copy: more than one card among them is a tie. */
const PAIRS_PER_COPY = 5;
/** Ids of one kind a report carries: enough to pass them all back as exclusions. */
export const LOAD_SAMPLE_LIMIT = 200;

export type LoadSide = "front" | "back";
const SIDES: readonly LoadSide[] = ["front", "back"];

export const loadPhotoValidator = v.object({
  photoId: v.id("collectionCopyPhotos"),
  copyId: v.id("collectionCopies"),
  side: photoSideValidator,
  token: v.string(),
  contentType: v.union(v.literal("image/jpeg"), v.literal("image/webp")),
  imageBytes: v.number(),
  createdAt: v.number(),
  rejected: v.boolean(),
});
export type LoadPhoto = Infer<typeof loadPhotoValidator>;

const heldCopyValidator = v.object({
  copyId: v.id("collectionCopies"),
  /** Absent for a copy of a private card. */
  cardId: v.optional(v.id("cardChecklist")),
  graded: v.boolean(),
  numbered: v.boolean(),
  createdAt: v.number(),
});
export type HeldCopy = Infer<typeof heldCopyValidator>;

/** What a sale line or an intake pair says of a copy. */
const goneLineValidator = v.object({
  copyId: v.id("collectionCopies"),
  cardId: v.optional(v.id("cardChecklist")),
  graded: v.boolean(),
  numbered: v.boolean(),
});
export type GoneLine = Infer<typeof goneLineValidator>;

const loadCardValidator = v.object({
  cardId: v.id("cardChecklist"),
  /** The card has a print run. */
  numbered: v.boolean(),
  /** The sides with a live stock photo. */
  covered: v.array(photoSideValidator),
  /** The copy photos already made into a stock photo that is waiting for an admin. */
  waitingPhotoIds: v.array(v.id("collectionCopyPhotos")),
});
export type LoadCard = Infer<typeof loadCardValidator>;

// ───────────────────────────────────────────────────────────────────────────
// Reads
// ───────────────────────────────────────────────────────────────────────────

export const loadConsent = internalQuery({
  args: { ownerId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => await ownerSharesPhotos(ctx, args.ownerId),
});

export const loadPhotosPage = internalQuery({
  args: { ownerId: v.string(), cursor: v.union(v.string(), v.null()) },
  returns: v.object({ photos: v.array(loadPhotoValidator), isDone: v.boolean(), cursor: v.string() }),
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("collectionCopyPhotos")
      .withIndex("by_owner", (q) => q.eq("ownerId", args.ownerId))
      .paginate({ cursor: args.cursor, numItems: ROWS_PAGE });
    return {
      photos: page.page
        .filter((p) => p.status === "live")
        .map((p) => ({
          photoId: p._id,
          copyId: p.copyId,
          side: p.side,
          token: p.token,
          contentType: p.contentType,
          imageBytes: p.imageBytes,
          createdAt: p._creationTime,
          rejected: p.stockRejected === true,
        })),
      isDone: page.isDone,
      cursor: page.continueCursor,
    };
  },
});

/** The owner's copies among `copyIds` that are still held; a missing one is gone. */
export const loadHeldCopies = internalQuery({
  args: { ownerId: v.string(), copyIds: v.array(v.id("collectionCopies")) },
  returns: v.object({ held: v.array(heldCopyValidator), others: v.array(v.id("collectionCopies")) }),
  handler: async (ctx, args) => {
    const held: HeldCopy[] = [];
    const others: Array<Id<"collectionCopies">> = [];
    for (const copyId of args.copyIds) {
      const copy = await ctx.db.get(copyId);
      if (!copy) continue;
      if (copy.ownerId !== args.ownerId) {
        others.push(copyId);
        continue;
      }
      // A private card's id is not a catalog id.
      const cardId = ctx.db.normalizeId("cardChecklist", copy.cardId);
      held.push({
        copyId,
        ...(cardId ? { cardId } : {}),
        graded: copy.grading !== undefined,
        numbered: copy.serialNumber !== undefined,
        createdAt: copy._creationTime,
      });
    }
    return { held, others };
  },
});

/** One page of the owner's sales: the lines that took any of `copyIds`. */
export const loadSalesPage = internalQuery({
  args: {
    ownerId: v.string(),
    copyIds: v.array(v.id("collectionCopies")),
    cursor: v.union(v.string(), v.null()),
  },
  returns: v.object({ lines: v.array(goneLineValidator), isDone: v.boolean(), cursor: v.string() }),
  handler: async (ctx, args) => {
    const wanted = new Set<string>(args.copyIds);
    const page = await ctx.db
      .query("marketplaceSales")
      .withIndex("by_owner_date", (q) => q.eq("ownerId", args.ownerId))
      .paginate({ cursor: args.cursor, numItems: SALES_PAGE });
    const lines: GoneLine[] = [];
    for (const sale of page.page) {
      for (const item of sale.items) {
        for (const from of item.from ?? []) {
          if (!wanted.has(from.copyId)) continue;
          lines.push({
            copyId: from.copyId,
            ...(item.cardId ? { cardId: item.cardId } : {}),
            graded: from.grading !== undefined,
            numbered: from.serialNumber !== undefined,
          });
        }
      }
    }
    return { lines, isDone: page.isDone, cursor: page.continueCursor };
  },
});

/** The intake pairs that saved any of `copyIds`, a split save's second line included. */
export const loadPairs = internalQuery({
  args: { ownerId: v.string(), copyIds: v.array(v.id("collectionCopies")) },
  returns: v.array(goneLineValidator),
  handler: async (ctx, args) => {
    const lines: GoneLine[] = [];
    for (const copyId of args.copyIds) {
      const pairs = [
        ...(await ctx.db
          .query("intakeMatches")
          .withIndex("by_saved_copy", (q) => q.eq("savedCopyId", copyId))
          .take(PAIRS_PER_COPY)),
        ...(await ctx.db
          .query("intakeMatches")
          .withIndex("by_saved_rest_copy", (q) => q.eq("savedRestCopyId", copyId))
          .take(PAIRS_PER_COPY)),
      ];
      for (const pair of pairs) {
        if (pair.userId !== args.ownerId) continue;
        const run = await ctx.db.get(pair.runId);
        lines.push({
          copyId,
          ...(pair.cardId ? { cardId: pair.cardId } : {}),
          graded: run?.defaults?.grading !== undefined,
          numbered: Boolean(pair.serialNumber),
        });
      }
    }
    return lines;
  },
});

/** The cards among `cardIds` that still exist, and the sides each has a stock photo on. */
export const loadCards = internalQuery({
  args: { cardIds: v.array(v.id("cardChecklist")) },
  returns: v.array(loadCardValidator),
  handler: async (ctx, args) => {
    const cards: LoadCard[] = [];
    for (const cardId of args.cardIds) {
      const card = await ctx.db.get(cardId);
      if (!card) continue;
      const waiting = await ctx.db
        .query("catalogCardPhotos")
        .withIndex("by_card_and_status", (q) => q.eq("cardId", cardId).eq("status", "submitted"))
        .take(CARD_ROWS_CAP);
      cards.push({
        cardId,
        numbered: card.printRun !== undefined,
        covered: (await liveCatalogPhotosOf(ctx, cardId)).map((row) => row.side),
        waitingPhotoIds: waiting.flatMap((row) => (row.copyPhotoId ? [row.copyPhotoId] : [])),
      });
    }
    return cards;
  },
});

const contestedFrontValidator = v.object({
  photoId: v.id("collectionCopyPhotos"),
  cardId: v.id("cardChecklist"),
});
export type ContestedFront = Infer<typeof contestedFrontValidator>;

/** The tier each of these fronts would be kept with (`stockPhotoEvidence`). One with none is left out. */
export const loadFrontTiers = internalQuery({
  args: { fronts: v.array(contestedFrontValidator) },
  returns: v.array(v.object({ photoId: v.id("collectionCopyPhotos"), tier: matchReferenceTierValidator })),
  handler: async (ctx, args) => {
    const out: Array<{ photoId: Id<"collectionCopyPhotos">; tier: MatchReferenceTier }> = [];
    for (const { photoId, cardId } of args.fronts) {
      const photo = await ctx.db.get(photoId);
      if (!photo) continue;
      const { evidence } = await stockPhotoEvidence(ctx, photo, cardId);
      if (evidence !== undefined) out.push({ photoId, tier: evidence });
    }
    return out;
  },
});

const stockRowValidator = v.object({
  cardId: v.id("cardChecklist"),
  copyId: v.optional(v.id("collectionCopies")),
  addedBy: v.string(),
});
export type LoadStockRow = Infer<typeof stockRowValidator>;

/** One page of every stock photo in one status (the verify walk). */
export const loadStockRowsPage = internalQuery({
  args: {
    status: v.union(v.literal("live"), v.literal("submitted")),
    cursor: v.union(v.string(), v.null()),
  },
  returns: v.object({ rows: v.array(stockRowValidator), isDone: v.boolean(), cursor: v.string() }),
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("catalogCardPhotos")
      .withIndex("by_status_and_since", (q) => q.eq("status", args.status))
      .paginate({ cursor: args.cursor, numItems: ROWS_PAGE });
    return {
      rows: page.page.map((row) => ({
        cardId: row.cardId,
        ...(row.copyId ? { copyId: row.copyId } : {}),
        addedBy: row.addedBy,
      })),
      isDone: page.isDone,
      cursor: page.continueCursor,
    };
  },
});

/** Why a load render was dropped, as things stand now. */
export const loadDropReason = internalQuery({
  args: { copyPhotoId: v.id("collectionCopyPhotos"), cardId: v.id("cardChecklist") },
  returns: v.string(),
  handler: async (ctx, args) =>
    (await offerableSharedPhoto(ctx, { ...args, source: "ownerLoad" })).refused ?? "unknown",
});

// ───────────────────────────────────────────────────────────────────────────
// The plan (pure)
// ───────────────────────────────────────────────────────────────────────────

/** The card a copy is of, and how that is known. */
export type ResolvedCopy = {
  copyId: Id<"collectionCopies">;
  held: boolean;
  outcome: "card" | "graded" | "private" | "tied" | "notFound";
  /** Set for "card", and for a held graded copy. */
  cardId?: Id<"cardChecklist">;
  /** Gone copies found: by which record. */
  foundBy?: "sale" | "pair";
  /** A gone copy no sale line describes, so nothing says whether it was graded. */
  gradeUnknown: boolean;
  numbered: boolean;
  createdAt: number;
};

/** Whether an admin looks first: only a pair says which card it is, or nothing says it was not graded. */
export const waitsForReview = (copy: Pick<ResolvedCopy, "foundBy" | "gradeUnknown">): boolean =>
  copy.foundBy === "pair" || copy.gradeUnknown;

const cardsNamed = (lines: readonly GoneLine[]): Array<Id<"cardChecklist">> => [
  ...new Set(lines.flatMap((line) => (line.cardId ? [line.cardId] : []))),
];

export function resolveCopy(args: {
  copyId: Id<"collectionCopies">;
  held: HeldCopy | undefined;
  sales: readonly GoneLine[];
  pairs: readonly GoneLine[];
  /** When its first photo was made: a gone copy's age. */
  photographedAt: number;
}): ResolvedCopy {
  const { copyId, held, sales, pairs } = args;
  if (held) {
    const base = { copyId, held: true, gradeUnknown: false, numbered: held.numbered, createdAt: held.createdAt };
    if (!held.cardId) return { ...base, outcome: "private" };
    return { ...base, outcome: held.graded ? "graded" : "card", cardId: held.cardId };
  }
  const base = {
    copyId,
    held: false,
    gradeUnknown: false,
    numbered: [...sales, ...pairs].some((line) => line.numbered),
    createdAt: args.photographedAt,
  };
  if (sales.some((line) => line.graded)) return { ...base, outcome: "graded" };
  const sold = cardsNamed(sales);
  if (sold.length > 1) return { ...base, outcome: "tied" };
  if (sold.length === 1) return { ...base, outcome: "card", cardId: sold[0], foundBy: "sale" };
  if (pairs.some((line) => line.graded)) return { ...base, outcome: "graded" };
  const paired = cardsNamed(pairs);
  if (paired.length > 1) return { ...base, outcome: "tied" };
  if (paired.length === 0) return { ...base, outcome: "notFound" };
  return { ...base, outcome: "card", cardId: paired[0], foundBy: "pair", gradeUnknown: sales.length === 0 };
}

export const loadPlanCountsFields = {
  /** The owner's live photos. */
  photos: v.number(),
  rejectedPhotos: v.number(),
  /** Copies with a live photo. */
  copies: v.number(),
  /** Cards at least one eligible copy is of. */
  cards: v.number(),
  sidesToLoad: v.number(),
  /** Of those, the ones that will wait for an admin (`goneByPair`, `gradeUnknown`). */
  sidesToWait: v.number(),
  /** Sides left alone: their photo is waiting for an admin already. */
  alreadyWaiting: v.number(),
  /** Sides left alone: they have a live stock photo. */
  covered: v.number(),
  excludedCopies: v.number(),
  privateCopies: v.number(),
  gradedCopies: v.number(),
  goneBySale: v.number(),
  /** Loaded to wait: only an intake pair says which card they are of. */
  goneByPair: v.number(),
  goneNotFound: v.number(),
  goneTied: v.number(),
  /** Loaded to wait: nothing says whether they were graded. */
  gradeUnknown: v.number(),
  cardGoneCopies: v.number(),
  /** Eligible copies no side is taken from. */
  extraCopies: v.number(),
  /** Sides to load off a serial-numbered copy or card. */
  numberedSides: v.number(),
  sourceBytes: v.number(),
};
const loadPlanCountsValidator = v.object(loadPlanCountsFields);
export type LoadPlanCounts = Infer<typeof loadPlanCountsValidator>;

export const emptyPlanCounts = (): LoadPlanCounts =>
  Object.fromEntries(Object.keys(loadPlanCountsFields).map((key) => [key, 0])) as LoadPlanCounts;

export const loadSampleValidator = v.object({
  kind: v.string(),
  /** A copy id, or a card id for a card's own fault. */
  id: v.string(),
  side: v.optional(photoSideValidator),
});
export type LoadSample = Infer<typeof loadSampleValidator>;

export function addSample(samples: LoadSample[], sample: LoadSample): void {
  if (samples.filter((s) => s.kind === sample.kind).length < LOAD_SAMPLE_LIMIT) samples.push(sample);
}

export type PlannedSide = { side: LoadSide; cardId: Id<"cardChecklist">; photo: LoadPhoto; goesLive: boolean };
export type PlannedCard = {
  cardId: Id<"cardChecklist">;
  /** When the photo of its front was made (its back's, with no front): the load's order. */
  at: number;
  sides: PlannedSide[];
};

/** The load's order: oldest photo first, then card id. */
export function byPhotoAge(a: Pick<PlannedCard, "at" | "cardId">, b: Pick<PlannedCard, "at" | "cardId">): number {
  return a.at - b.at || (a.cardId === b.cardId ? 0 : a.cardId < b.cardId ? -1 : 1);
}

type Candidate = ResolvedCopy & { photos: Partial<Record<LoadSide, LoadPhoto>> };

type FrontTiers = ReadonlyMap<Id<"collectionCopyPhotos">, MatchReferenceTier>;

/** The order the header's "one copy per card" rule tries a card's copies in. */
function inLoadOrder(tiers: FrontTiers) {
  const tierOf = (c: Candidate) => (c.photos.front ? (tiers.get(c.photos.front.photoId) ?? 0) : 0);
  const both = (c: Candidate) => (c.photos.front && c.photos.back ? 0 : 1);
  return (a: Candidate, b: Candidate): number =>
    Number(b.held) - Number(a.held) ||
    Number(waitsForReview(a)) - Number(waitsForReview(b)) ||
    tierOf(b) - tierOf(a) ||
    both(a) - both(b) ||
    a.createdAt - b.createdAt ||
    (a.copyId < b.copyId ? -1 : 1);
}

type LoadInput = {
  photos: readonly LoadPhoto[];
  copies: ReadonlyMap<Id<"collectionCopies">, ResolvedCopy>;
  cards: ReadonlyMap<Id<"cardChecklist">, LoadCard>;
  excluded: ReadonlySet<Id<"collectionCopies">>;
};

/** The fronts `planOwnerLoad` needs tiers for: those of cards with more than one copy to choose from. */
export function contestedFronts(args: LoadInput): ContestedFront[] {
  return [...groupByCard(args).byCard].flatMap(([cardId, candidates]) =>
    candidates.length < 2
      ? []
      : candidates.flatMap((c) => (c.photos.front ? [{ photoId: c.photos.front.photoId, cardId }] : [])),
  );
}

/** Each card's copies that may be loaded from, and the counts of everything left out. */
function groupByCard(args: LoadInput): {
  byCard: Map<Id<"cardChecklist">, Candidate[]>;
  counts: LoadPlanCounts;
  samples: LoadSample[];
} {
  const counts = emptyPlanCounts();
  const samples: LoadSample[] = [];
  const photosOf = new Map<Id<"collectionCopies">, Partial<Record<LoadSide, LoadPhoto>>>();
  for (const photo of args.photos) {
    counts.photos++;
    const sides = photosOf.get(photo.copyId) ?? {};
    photosOf.set(photo.copyId, sides);
    if (photo.rejected) counts.rejectedPhotos++;
    else sides[photo.side] = photo;
  }
  counts.copies = photosOf.size;

  const byCard = new Map<Id<"cardChecklist">, Candidate[]>();
  for (const [copyId, photos] of photosOf) {
    if (args.excluded.has(copyId)) {
      counts.excludedCopies++;
      continue;
    }
    const copy = args.copies.get(copyId);
    // Another owner's copy.
    if (!copy) continue;
    if (copy.outcome === "private") counts.privateCopies++;
    else if (copy.outcome === "graded") counts.gradedCopies++;
    else if (copy.outcome === "tied") {
      counts.goneTied++;
      addSample(samples, { kind: "goneTied", id: copyId });
    } else if (copy.outcome === "notFound") {
      counts.goneNotFound++;
      addSample(samples, { kind: "goneNotFound", id: copyId });
    }
    if (copy.outcome !== "card" || !copy.cardId) continue;
    if (copy.foundBy === "sale") counts.goneBySale++;
    if (copy.foundBy === "pair") counts.goneByPair++;
    if (copy.gradeUnknown) {
      counts.gradeUnknown++;
      addSample(samples, { kind: "gradeUnknown", id: copyId });
    }
    if (!args.cards.has(copy.cardId)) {
      counts.cardGoneCopies++;
      addSample(samples, { kind: "cardGone", id: copyId });
      continue;
    }
    // Every photo of it rejected: nothing to take.
    if (!photos.front && !photos.back) continue;
    byCard.set(copy.cardId, [...(byCard.get(copy.cardId) ?? []), { ...copy, photos }]);
  }
  counts.cards = byCard.size;
  return { byCard, counts, samples };
}

/** What to load, card by card (`byPhotoAge`), and the counts of everything left out. */
export function planOwnerLoad(
  args: LoadInput & { tiers: FrontTiers },
): { cards: PlannedCard[]; counts: LoadPlanCounts; samples: LoadSample[] } {
  const { byCard, counts, samples } = groupByCard(args);
  const order = inLoadOrder(args.tiers);
  const cards: PlannedCard[] = [];
  for (const cardId of byCard.keys()) {
    const card = args.cards.get(cardId)!;
    const ranked = byCard.get(cardId)!.sort(order);
    const used = new Set<Id<"collectionCopies">>();
    const sides: PlannedSide[] = [];
    let at: number | undefined;
    for (const side of SIDES) {
      const from = ranked.find((c) => c.photos[side]);
      if (!from) continue;
      used.add(from.copyId);
      // Before the skips, so a card keeps its place when a stopped load goes on.
      at ??= from.photos[side]!.createdAt;
      if (card.covered.includes(side)) {
        counts.covered++;
        continue;
      }
      const photo = from.photos[side]!;
      if (card.waitingPhotoIds.includes(photo.photoId)) {
        counts.alreadyWaiting++;
        continue;
      }
      const goesLive = !waitsForReview(from);
      sides.push({ side, cardId, photo, goesLive });
      counts.sidesToLoad++;
      if (!goesLive) counts.sidesToWait++;
      counts.sourceBytes += photo.imageBytes;
      if (from.numbered || card.numbered) counts.numberedSides++;
    }
    counts.extraCopies += ranked.length - used.size;
    cards.push({ cardId, at: at ?? 0, sides });
  }
  cards.sort(byPhotoAge);
  return { cards, counts, samples };
}
