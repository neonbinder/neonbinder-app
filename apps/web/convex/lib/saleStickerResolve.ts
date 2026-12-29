/**
 * NEO-831 — how a sale sticker's token resolves, live, on every read. A
 * sticker means "this card from this seller": the `saleStickers` row holds
 * only the key, so the copies, the quantity and the price are read here each
 * time and nothing can go stale.
 *
 *   1. the token (shape-checked, then `by_token`) and its catalog card;
 *   2. the owner's copy lines of the card (`by_owner_and_card`);
 *   3. kept: lines whose home is one of the owner's BOXES (listed or not,
 *      Unsorted included; binders never), then the sticker's own group: raw
 *      (no grading, any condition) or one slab (its grader and trimmed cert);
 *   4. quantity = the kept lines' sum; none left is a miss;
 *   5. price = the highest `listingFloorCents` over the kept lines, rounded to
 *      whole dollars (`wholeDollarCents`); none set is a price of `null`.
 *
 * Every miss (unknown or malformed token, card gone, no copy in a box) is the
 * same `null`: a scan reads "No longer for sale" whichever it was.
 */

import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { MAX_LINES_PER_CARD } from "../collection";
import { photoUrlsOf } from "../copyPhotos";
import { compareInPersonCopies, STICKER_TOKEN_RE, wholeDollarCents } from "./inPersonSales";
import { listingFloorCents } from "./listingReadiness";
import { DEFAULT_MIN_STICKER_PRICE_CENTS, isUnderStickerMinimum } from "./stickerMinimum";

type Db = Pick<QueryCtx, "db">;

export interface ResolvedSticker {
  sticker: Doc<"saleStickers">;
  ownerId: string;
  cardId: Id<"cardChecklist">;
  card: Doc<"cardChecklist">;
  /** The sticker's copy lines, in lowering order (in-person boxes first, then oldest first). */
  kept: Doc<"collectionCopies">[];
  /** Copies held across the kept lines, at least 1. */
  quantity: number;
  /** Whole-dollar price in cents, or null when no kept line has a floor. */
  priceCents: number | null;
  /** The live floor price in cents before it is rounded to dollars, or null when no kept line has one. */
  floorCents: number | null;
  /** The first kept line's own front photo, when it has one. */
  frontPhoto?: { imageUrl: string; thumbUrl: string };
}

/** The token's row, or null for a malformed or unknown token (the shape is checked before any index read). */
export async function stickerByToken(ctx: Db, token: string): Promise<Doc<"saleStickers"> | null> {
  if (!STICKER_TOKEN_RE.test(token)) return null;
  return await ctx.db
    .query("saleStickers")
    .withIndex("by_token", (q) => q.eq("token", token))
    .first();
}

/**
 * One function call's shared reads. Per (owner, card): the card, the owner's
 * lines of it, each line's front photo. Across the whole memo: each of an
 * owner's homes and each variant's common price of theirs, read once. Several
 * stickers of one card (a dealer's many slabs) read them once instead of once
 * a sticker.
 *
 * It never refreshes. It holds what the same reads would have returned, so an
 * answer is the same with or without it, only while nothing it read has
 * changed. It is used in a mutation too (`saleStickers.mint`): make a new one
 * after writing copies, boxes or common prices, never reuse one.
 */
export class StickerMemo {
  private readonly works = new Map<string, CardWork>();
  /** By owner and home: the home when it is the owner's box, else null. */
  readonly homes = new Map<string, Doc<"collectionContainers"> | null>();
  /** By owner and variant: the owner's common price in cents, else null. */
  readonly commons = new Map<string, number | null>();

  /** @internal */
  work(ownerId: string, cardId: Id<"cardChecklist">): CardWork {
    const key = `${ownerId}|${cardId}`;
    let work = this.works.get(key);
    if (work === undefined) {
      work = {
        card: undefined,
        lines: undefined,
        fronts: new Map(),
      };
      this.works.set(key, work);
    }
    return work;
  }
}

interface CardWork {
  card: Doc<"cardChecklist"> | null | undefined;
  lines: Doc<"collectionCopies">[] | undefined;
  fronts: Map<string, { imageUrl: string; thumbUrl: string } | null>;
}

/** Resolves a token, live. Null for every miss. */
export async function resolveStickerToken(ctx: Db, token: string): Promise<ResolvedSticker | null> {
  const sticker = await stickerByToken(ctx, token);
  return sticker === null ? null : await resolveSticker(ctx, sticker);
}

/** Resolves a sticker row, live. Null when the card is gone or no copy is left in a box. */
export async function resolveSticker(
  ctx: Db,
  sticker: Doc<"saleStickers">,
  memo?: StickerMemo,
): Promise<ResolvedSticker | null> {
  const group = await resolveStickerGroup(ctx, sticker, memo);
  return group === null ? null : { sticker, ...group };
}

/** The part of a sticker that decides what it resolves to: whose card, which card, and raw or one slab. */
export type StickerKey = Pick<Doc<"saleStickers">, "ownerId" | "cardId" | "grader" | "cert">;

/** The home when it is the owner's box (listed or in person), never a binder. One read per home. */
async function stickerBox(
  ctx: Db,
  ownerId: string,
  homeId: Id<"collectionContainers">,
  memo: StickerMemo,
): Promise<Doc<"collectionContainers"> | null> {
  const at = `${ownerId}|${homeId}`;
  const known = memo.homes.get(at);
  if (known !== undefined) return known;
  const home = await ctx.db.get(homeId);
  const box = home !== null && home.ownerId === ownerId && home.kind === "box" ? home : null;
  memo.homes.set(at, box);
  return box;
}

/** One line's live floor: its own price, else the owner's common price for its variant (one read a variant). */
async function lineFloorCents(
  ctx: Db,
  ownerId: string,
  row: Doc<"collectionCopies">,
  memo: StickerMemo,
): Promise<number | null> {
  let common: number | null = null;
  const variantId = row.variantId;
  if (variantId !== undefined) {
    const at = `${ownerId}|${variantId}`;
    const known = memo.commons.get(at);
    if (known !== undefined) {
      common = known;
    } else {
      const priced = await ctx.db
        .query("variantCommonPrices")
        .withIndex("by_owner_and_variant", (q) => q.eq("ownerId", ownerId).eq("variantId", variantId))
        .first();
      common = priced?.priceCents ?? null;
      memo.commons.set(at, common);
    }
  }
  return listingFloorCents(row.minPriceCents, common);
}

/**
 * A sticker group's box lines, the copies they hold and the floor they price
 * at (the highest line's). Null when no copy is left in a box. Reads no card
 * and no photo.
 */
export async function stickerGroupFloor(
  ctx: Db,
  sticker: StickerKey,
  memo: StickerMemo = new StickerMemo(),
): Promise<Pick<ResolvedSticker, "kept" | "quantity" | "floorCents"> | null> {
  const ownerId = sticker.ownerId;
  const work = memo.work(ownerId, sticker.cardId);

  if (work.lines === undefined) {
    work.lines = await ctx.db
      .query("collectionCopies")
      .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ownerId).eq("cardId", sticker.cardId))
      .take(MAX_LINES_PER_CARD + 1);
  }

  // The sticker's own group first (raw, or one slab), so only its own lines cost a home read.
  const entries: { row: Doc<"collectionCopies">; inPersonBox: boolean }[] = [];
  for (const row of work.lines) {
    if (sticker.grader === undefined) {
      if (row.grading !== undefined) continue;
    } else if (row.grading?.grader !== sticker.grader || row.grading.cert?.trim() !== sticker.cert) {
      continue;
    }
    const home = await stickerBox(ctx, ownerId, row.homeId, memo);
    if (home === null) continue;
    entries.push({ row, inPersonBox: home.listedOnMarketplaces === false });
  }
  entries.sort((a, b) =>
    compareInPersonCopies(
      {
        copyId: a.row._id,
        homeId: a.row.homeId,
        ...(a.row.acquiredOn !== undefined ? { acquiredOn: a.row.acquiredOn } : {}),
        creationTime: a.row._creationTime,
        quantity: a.row.quantity,
        inPersonBox: a.inPersonBox,
      },
      {
        copyId: b.row._id,
        homeId: b.row.homeId,
        ...(b.row.acquiredOn !== undefined ? { acquiredOn: b.row.acquiredOn } : {}),
        creationTime: b.row._creationTime,
        quantity: b.row.quantity,
        inPersonBox: b.inPersonBox,
      },
    ),
  );
  const kept = entries.map((e) => e.row);
  const quantity = kept.reduce((n, row) => n + row.quantity, 0);
  if (quantity < 1) return null;

  let floor: number | null = null;
  for (const row of kept) {
    const f = await lineFloorCents(ctx, ownerId, row, memo);
    if (f !== null && (floor === null || f > floor)) floor = f;
  }
  return { kept, quantity, floorCents: floor };
}

/**
 * Resolves a sticker KEY, live, with or without a row behind it (mint reads
 * the price of a group before it inserts the row). Same result as
 * `resolveSticker`, minus the row.
 */
export async function resolveStickerGroup(
  ctx: Db,
  sticker: StickerKey,
  memo: StickerMemo = new StickerMemo(),
): Promise<Omit<ResolvedSticker, "sticker"> | null> {
  const ownerId = sticker.ownerId;
  const work = memo.work(ownerId, sticker.cardId);

  if (work.card === undefined) work.card = await ctx.db.get(sticker.cardId);
  const card = work.card;
  if (card === null) return null;

  const group = await stickerGroupFloor(ctx, sticker, memo);
  if (group === null) return null;
  const { kept, quantity, floorCents } = group;

  let frontPhoto: ResolvedSticker["frontPhoto"];
  for (const row of kept) {
    if (!row.hasPhotos) continue;
    let front = work.fronts.get(row._id);
    if (front === undefined) {
      front = (await photoUrlsOf(ctx, row)).front ?? null;
      work.fronts.set(row._id, front);
    }
    if (front !== null) {
      frontPhoto = front;
      break;
    }
  }

  return {
    ownerId,
    cardId: sticker.cardId,
    card,
    kept,
    quantity,
    priceCents: floorCents === null ? null : wholeDollarCents(floorCents),
    floorCents,
    ...(frontPhoto !== undefined ? { frontPhoto } : {}),
  };
}

/** The seller's minimum price to print a sticker, in cents. */
export async function stickerMinimumCents(ctx: Db, ownerId: string): Promise<number> {
  const own = await ctx.db
    .query("userProfiles")
    .withIndex("by_user", (q) => q.eq("userId", ownerId))
    .unique();
  return own?.minStickerPriceCents ?? DEFAULT_MIN_STICKER_PRICE_CENTS;
}

/** The sticker group one of the owner's copies belongs to, or why it can have no sticker at all, price aside. */
export async function stickerKeyOfCopy(
  ctx: Db,
  ownerId: string,
  copy: Doc<"collectionCopies">,
  memo: StickerMemo,
): Promise<StickerKey | "own_card" | "not_in_box" | "no_cert"> {
  // Catalog cards only (S8): a copy of the collector's own card is refused.
  const cardId = ctx.db.normalizeId("cardChecklist", copy.cardId);
  if (cardId === null) return "own_card";
  if ((await stickerBox(ctx, ownerId, copy.homeId, memo)) === null) return "not_in_box";
  const grading = copy.grading;
  const cert = grading?.cert?.trim();
  if (grading !== undefined && !cert) return "no_cert";
  return { ownerId, cardId, grader: grading?.grader, cert };
}

/**
 * NEO-1102 — whether a copy can still be a new sticker to print, live. False
 * when it no longer exists (or is not the owner's), when `stickerKeyOfCopy`
 * says it is not in one of their boxes, and when `saleStickers.mint` would hold
 * it back as under their minimum price. True for everything else, the other
 * refusals included (no price, no cert, own card, a long caption), which the
 * print says for itself.
 */
export async function canCopyBeNewSticker(
  ctx: Db,
  ownerId: string,
  copyId: Id<"collectionCopies">,
  minimumCents: number,
  memo: StickerMemo,
): Promise<boolean> {
  const copy = await ctx.db.get(copyId);
  if (copy === null || copy.ownerId !== ownerId) return false;
  const key = await stickerKeyOfCopy(ctx, ownerId, copy, memo);
  if (typeof key === "string") return key !== "not_in_box";
  // The group's floor is the highest of its lines', this one among them: at the
  // minimum here settles it without reading the card's other lines.
  const own = await lineFloorCents(ctx, ownerId, copy, memo);
  if (own !== null && !isUnderStickerMinimum(own, minimumCents)) return true;
  const group = await stickerGroupFloor(ctx, key, memo);
  return group === null || !isUnderStickerMinimum(group.floorCents, minimumCents);
}
