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
 * One `stack` call's shared reads, per (owner, card): the card, the owner's
 * lines of it, each home read once, each variant's common price, each line's
 * front photo. Several stickers of one card (a dealer's many slabs) read
 * them once instead of once a sticker. It lives for one read transaction and
 * only ever holds what the same reads would have returned, so an answer is
 * the same with or without it.
 */
export class StickerMemo {
  private readonly works = new Map<string, CardWork>();

  /** @internal */
  work(ownerId: string, cardId: Id<"cardChecklist">): CardWork {
    const key = `${ownerId}|${cardId}`;
    let work = this.works.get(key);
    if (work === undefined) {
      work = {
        card: undefined,
        lines: undefined,
        homes: new Map(),
        commons: new Map(),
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
  homes: Map<string, Doc<"collectionContainers"> | null>;
  commons: Map<string, number | null>;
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

  if (work.lines === undefined) {
    work.lines = await ctx.db
      .query("collectionCopies")
      .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ownerId).eq("cardId", sticker.cardId))
      .take(MAX_LINES_PER_CARD + 1);
  }

  // One read per home: the owner's box (listed or in person), never a binder.
  const boxOf = async (homeId: Id<"collectionContainers">): Promise<Doc<"collectionContainers"> | null> => {
    const known = work.homes.get(homeId);
    if (known !== undefined) return known;
    const home = await ctx.db.get(homeId);
    const box = home !== null && home.ownerId === ownerId && home.kind === "box" ? home : null;
    work.homes.set(homeId, box);
    return box;
  };

  // The sticker's own group first (raw, or one slab), so only its own lines cost a home read.
  const entries: { row: Doc<"collectionCopies">; inPersonBox: boolean }[] = [];
  for (const row of work.lines) {
    if (sticker.grader === undefined) {
      if (row.grading !== undefined) continue;
    } else if (row.grading?.grader !== sticker.grader || row.grading.cert?.trim() !== sticker.cert) {
      continue;
    }
    const home = await boxOf(row.homeId);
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

  // The owner's common price per variant, one read each.
  const commons = work.commons;
  let floor: number | null = null;
  for (const row of kept) {
    let common: number | null = null;
    if (row.variantId !== undefined) {
      const known = commons.get(row.variantId);
      if (known !== undefined) {
        common = known;
      } else {
        const variantId = row.variantId;
        const priced = await ctx.db
          .query("variantCommonPrices")
          .withIndex("by_owner_and_variant", (q) => q.eq("ownerId", ownerId).eq("variantId", variantId))
          .first();
        common = priced?.priceCents ?? null;
        commons.set(row.variantId, common);
      }
    }
    const f = listingFloorCents(row.minPriceCents, common);
    if (f !== null && (floor === null || f > floor)) floor = f;
  }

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
    priceCents: floor === null ? null : wholeDollarCents(floor),
    floorCents: floor,
    ...(frontPhoto !== undefined ? { frontPhoto } : {}),
  };
}
