/**
 * NEO-831 — the seller's side of card-show price stickers.
 *
 * `mint` hands the signed-in owner the sticker token for each copy they want
 * to print, minting one the first time and returning the same one ever
 * after. A sticker means "this card from this seller", looked up live: the
 * `saleStickers` row holds only its key (owner, card, and for a slab its
 * grader and cert), never a price, a count or a copy id, and is never patched
 * after insert, so a printed sticker keeps working when the card moves, is
 * repriced or is partly sold (`lib/saleStickerResolve`). This module is the
 * only writer of `saleStickers`.
 *
 * Refusals are per copy: a card with no price cannot be printed (D3), a card
 * whose caption is still over 20 characters cannot either (`caption_too_long`),
 * a graded copy with no cert gets no sticker (D7), and a seller with no public
 * profile gets none at all (the link and the sale page both need the username).
 * The caption each sticker prints is the dealer's own override, else the
 * card's (`convex/stickerCaptions.ts`), with the copy's own serial number in it
 * when the copy has one (NEO-929), so two copies of one group can share a token
 * and print different captions.
 */

import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, type MutationCtx } from "./_generated/server";
import { requireSignedIn } from "./auth";
import { stickerGraderValidator } from "./schema";
import { newStickerToken } from "./shipmentTracking";
import { resolveStickerGroup, stickerByToken } from "./lib/saleStickerResolve";
import { captionLevel } from "./lib/stickerCaption";
import { copyStickerCaption, stickerCaptionOf, type CardStickerCaption } from "./stickerCaptions";
import { newStoredCardReadCache, type StoredCardReadCache } from "./storedCardTitle";
import { DEFAULT_MIN_STICKER_PRICE_CENTS } from "./lib/stickerMinimum";

/** The most copies one `mint` call takes. */
export const MAX_MINT_COPIES = 200;

const refusalValidator = v.union(
  v.literal("no_profile"),
  v.literal("own_card"),
  v.literal("no_cert"),
  v.literal("not_in_box"),
  v.literal("no_price"),
  v.literal("under_minimum"),
  v.literal("caption_too_long"),
  v.literal("not_found"),
);

const mintedValidator = v.object({
  copyId: v.id("collectionCopies"),
  token: v.string(),
  /** The sticker's whole-dollar price right now. */
  dollars: v.number(),
  /** The line under the code: the dealer's override, else the card's caption with this copy's serial number (never over 20 characters). */
  caption: v.string(),
  /** Copies held right now across the sticker's group. */
  quantity: v.number(),
  label: v.union(v.literal("raw"), v.object({ grader: stickerGraderValidator, cert: v.string() })),
});

const refusedValidator = v.object({
  copyId: v.id("collectionCopies"),
  refusal: refusalValidator,
});

type Refusal =
  | "no_profile"
  | "own_card"
  | "no_cert"
  | "not_in_box"
  | "no_price"
  | "under_minimum"
  | "caption_too_long"
  | "not_found";

type Minted = {
  copyId: Id<"collectionCopies">;
  token: string;
  dollars: number;
  caption: string;
  quantity: number;
  label: "raw" | { grader: NonNullable<Doc<"saleStickers">["grader"]>; cert: string };
};
/** What a sticker group's copies share. The caption is finished per copy (`copyStickerCaption`). */
type Decided = Omit<Minted, "copyId" | "caption"> & { card: Doc<"cardChecklist">; shown: CardStickerCaption };
type Refused = { copyId: Id<"collectionCopies">; refusal: Refusal };

export const mint = mutation({
  args: {
    copyIds: v.array(v.id("collectionCopies")),
    /** A batch print (checklist, Add Cards): leave out cards priced under the seller's minimum. A single print from a card's own panel sends none. */
    applyMinimum: v.optional(v.boolean()),
  },
  returns: v.object({
    /** The seller's public username (the sale page is `/u/<username>/sale`), null with no public profile. */
    username: v.union(v.string(), v.null()),
    /** The minimum in cents that `applyMinimum` held cards to; absent when it was not applied. */
    minimumCents: v.optional(v.number()),
    stickers: v.array(v.union(mintedValidator, refusedValidator)),
  }),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    if (args.copyIds.length > MAX_MINT_COPIES) {
      throw new Error(`Print at most ${MAX_MINT_COPIES} stickers at a time.`);
    }

    const profile = await ctx.db
      .query("publicProfiles")
      .withIndex("by_user", (q) => q.eq("userId", ownerId))
      .first();
    if (profile === null) {
      // S5: the link and the sale page both need a username. Mint nothing.
      return {
        username: null,
        stickers: args.copyIds.map((copyId): Refused => ({ copyId, refusal: "no_profile" })),
      };
    }

    let minimumCents: number | undefined;
    if (args.applyMinimum === true) {
      const own = await ctx.db
        .query("userProfiles")
        .withIndex("by_user", (q) => q.eq("userId", ownerId))
        .unique();
      minimumCents = own?.minStickerPriceCents ?? DEFAULT_MIN_STICKER_PRICE_CENTS;
    }

    // One decision per sticker group (owner, card, grader, cert), so two copies of one group share a token.
    const groups = new Map<string, Decided | Refusal>();
    const homes = new Map<string, boolean>();
    const stickers: (Minted | Refused)[] = [];
    // One reading of the caption word table for the whole batch.
    const captionCache = newStoredCardReadCache();

    for (const copyId of args.copyIds) {
      const copy = await ctx.db.get(copyId);
      if (copy === null || copy.ownerId !== ownerId) {
        stickers.push({ copyId, refusal: "not_found" });
        continue;
      }
      // Catalog cards only (S8): a copy of the collector's own card is refused.
      const cardId = ctx.db.normalizeId("cardChecklist", copy.cardId);
      if (cardId === null) {
        stickers.push({ copyId, refusal: "own_card" });
        continue;
      }
      let inBox = homes.get(copy.homeId);
      if (inBox === undefined) {
        const home = await ctx.db.get(copy.homeId);
        inBox = home !== null && home.ownerId === ownerId && home.kind === "box";
        homes.set(copy.homeId, inBox);
      }
      if (!inBox) {
        stickers.push({ copyId, refusal: "not_in_box" });
        continue;
      }
      const grading = copy.grading;
      const cert = grading?.cert?.trim();
      if (grading !== undefined && !cert) {
        stickers.push({ copyId, refusal: "no_cert" });
        continue;
      }

      const grader = grading?.grader;
      const key = `${cardId}|${grader ?? ""}|${cert ?? ""}`;
      let decided = groups.get(key);
      if (decided === undefined) {
        decided = await decide(ctx, { ownerId, cardId, grader, cert }, minimumCents, captionCache);
        groups.set(key, decided);
      }
      if (typeof decided === "string") {
        stickers.push({ copyId, refusal: decided });
        continue;
      }
      const { card, shown, ...sticker } = decided;
      const caption = await copyStickerCaption(ctx, card, copy.serialNumber, shown, captionCache);
      stickers.push({ copyId, ...sticker, caption });
    }

    return { username: profile.username, ...(minimumCents !== undefined ? { minimumCents } : {}), stickers };
  },
});

/** The token and live price of one sticker group, minting the row when it has none; or why it cannot print. */
async function decide(
  ctx: MutationCtx,
  key: { ownerId: string; cardId: Id<"cardChecklist">; grader: Doc<"saleStickers">["grader"]; cert: string | undefined },
  minimumCents: number | undefined,
  captionCache: StoredCardReadCache,
): Promise<Decided | Refusal> {
  const group = await resolveStickerGroup(ctx, key);
  // The copy that asked is in a box, so a group is never empty here; the guard keeps a miss a refusal.
  if (group === null) return "not_found";
  if (group.priceCents === null) return "no_price";
  // The live floor before it is rounded to dollars, which never rounds below a dollar.
  if (minimumCents !== undefined && group.floorCents !== null && group.floorCents < minimumCents) return "under_minimum";
  // The dealer's override is never over 20; a card's own caption can still be (it is fixed in Tidy Up or overridden).
  const shown = await stickerCaptionOf(ctx, key.ownerId, group.card, captionCache);
  if (captionLevel(shown.caption) === "fix") return "caption_too_long";

  // Idempotent on all four fields (`undefined` for a raw sticker): the same sticker ever after.
  const existing = await ctx.db
    .query("saleStickers")
    .withIndex("by_owner_card_grader_cert", (q) =>
      q.eq("ownerId", key.ownerId).eq("cardId", key.cardId).eq("grader", key.grader).eq("cert", key.cert),
    )
    .first();
  let token = existing?.token;
  if (token === undefined) {
    // One redraw on a collision (72 bits: a collision is not expected).
    token = newStickerToken();
    if ((await stickerByToken(ctx, token)) !== null) {
      token = newStickerToken();
      if ((await stickerByToken(ctx, token)) !== null) throw new Error("Could not make a sticker, try again.");
    }
    await ctx.db.insert("saleStickers", {
      ownerId: key.ownerId,
      token,
      cardId: key.cardId,
      ...(key.grader !== undefined && key.cert !== undefined ? { grader: key.grader, cert: key.cert } : {}),
    });
  }
  return {
    token,
    dollars: group.priceCents / 100,
    card: group.card,
    shown,
    quantity: group.quantity,
    label: key.grader !== undefined && key.cert !== undefined ? { grader: key.grader, cert: key.cert } : "raw",
  };
}
