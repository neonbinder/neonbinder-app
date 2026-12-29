/**
 * NEO-831 — a dealer's own sticker caption.
 *
 * The line under the QR code on a price sticker is the catalog card's
 * `stickerCaption`. A dealer can override it for their own stickers ("ability
 * for a dealer to override the default value"): one `stickerCaptions` row per
 * (owner, card), read by `saleStickers.mint`, never longer than 20 characters
 * ("do not allow any saves over 20"). A blank save deletes the row, so the
 * card's own caption shows again. This module is the only writer of the table.
 */

import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { requireSignedIn } from "./auth";
import {
  captionLevel,
  copySerialText,
  isGeneratedStickerCaption,
  normalizeStickerCaption,
  stickerCaptionFor,
  stickerCaptionResult,
  type StickerCaptionLevel,
} from "./lib/stickerCaption";
import {
  captionWordsForStoredCard,
  listingInputsForStoredCard,
  newStoredCardReadCache,
  type StoredCardReadCache,
} from "./storedCardTitle";

/** A caption and whether it is the dealer's own. */
export type CardStickerCaption = { caption: string; override: boolean };

/**
 * The caption `owner`'s sticker of `card` prints: their override, else the
 * card's stored caption, else the one generated from the card today (which
 * only covers a card the backfill has not reached). This is what mint reads, so
 * it grades nothing: mint only needs the text. `cache` is the caller's one
 * reading for the transaction (a mint of many cards reads the caption word table
 * once); without one the card reads its own.
 */
export async function stickerCaptionOf(
  ctx: Pick<QueryCtx, "db">,
  ownerId: string,
  card: Doc<"cardChecklist">,
  cache: StoredCardReadCache = newStoredCardReadCache(),
): Promise<CardStickerCaption> {
  const own = await ctx.db
    .query("stickerCaptions")
    .withIndex("by_owner_card", (q) => q.eq("ownerId", ownerId).eq("cardId", card._id))
    .first();
  if (own !== null) return { caption: own.caption, override: true };
  if (card.stickerCaption !== undefined) return { caption: card.stickerCaption, override: false };
  const { inputs } = await listingInputsForStoredCard(ctx, card, cache);
  return { caption: stickerCaptionFor(inputs, await captionWordsForStoredCard(ctx, card, cache)), override: false };
}

/**
 * NEO-929 — the caption for one copy whose serial number is known: "146/200"
 * where the card's says "/200". `shown` is what `stickerCaptionOf` answered.
 * A caption the generator made is made again with the serial number, so it is
 * fitted the same way (`isGeneratedStickerCaption`: also one the rule before
 * NEO-1056 made, and one made before the card had its print run); a
 * hand-edited one only has its "/200" filled in. The
 * dealer's own caption is printed as typed. When the one made again is over 20
 * the shown caption's "/200" is filled in instead ("#NNO 4/10"). When that
 * does not fit 20, or a generated caption has no "/200" to fill (stored before
 * the print run was typed), a generated caption gives way to the card's as
 * today's rule makes it, with the serial number filled in, else as it is
 * ("Crow-Armstrong /200"). When none of these fits 20 the caption stays as it
 * was: a sticker is never refused for it.
 */
export async function copyStickerCaption(
  ctx: Pick<QueryCtx, "db">,
  card: Doc<"cardChecklist">,
  serialNumber: string | undefined,
  shown: CardStickerCaption,
  cache: StoredCardReadCache,
): Promise<string> {
  if (shown.override || !serialNumber) return shown.caption;
  const { inputs } = await listingInputsForStoredCard(ctx, card, cache);
  const serial = copySerialText(serialNumber, inputs.printRun);
  if (serial === undefined) return shown.caption;
  const words = await captionWordsForStoredCard(ctx, card, cache);
  const generated = isGeneratedStickerCaption(shown.caption, inputs, words);
  // A caption with its "/200" filled in.
  const fill = (caption: string) =>
    caption
      .split(" ")
      .map((word) => (inputs.printRun && word === `/${inputs.printRun}` ? serial : word))
      .join(" ");
  let candidates = [fill(shown.caption)];
  if (generated) {
    const current = stickerCaptionFor(inputs, words);
    candidates = [stickerCaptionResult(inputs, words, serial).caption, ...candidates, fill(current), current];
  }
  // The shown caption unchanged is what is left when no other one fits.
  const other = candidates.find((caption) => caption !== shown.caption && captionLevel(caption) !== "fix");
  return other ?? shown.caption;
}

/**
 * How a caption grades (`clean`, blue `check`, pink `fix`). A dealer's own is
 * graded by its length. A card's own caption that is still what the generator
 * makes from the card today takes the generator's level (a caption that
 * fell back to number + name is blue even at 15 or fewer); a hand-edited one
 * is graded by length. Read live, never stored.
 */
async function gradeOf(
  ctx: Pick<QueryCtx, "db">,
  card: Doc<"cardChecklist">,
  caption: string,
  override: boolean,
  cache: StoredCardReadCache,
): Promise<StickerCaptionLevel> {
  if (override) return captionLevel(caption);
  const { inputs } = await listingInputsForStoredCard(ctx, card, cache);
  const generated = stickerCaptionResult(inputs, await captionWordsForStoredCard(ctx, card, cache));
  return generated.caption === caption ? generated.level : captionLevel(caption);
}

const captionValidator = v.object({
  caption: v.string(),
  override: v.boolean(),
  level: v.union(v.literal("clean"), v.literal("check"), v.literal("fix")),
});

/** The caption the signed-in dealer's sticker of this card prints, and whether it is their own; null for an unknown card. */
export const forCard = query({
  args: { cardId: v.id("cardChecklist") },
  returns: v.union(captionValidator, v.null()),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const card = await ctx.db.get(args.cardId);
    if (card === null) return null;
    const cache = newStoredCardReadCache();
    const { caption, override } = await stickerCaptionOf(ctx, ownerId, card, cache);
    return { caption, override, level: await gradeOf(ctx, card, caption, override, cache) };
  },
});

/**
 * Saves the dealer's caption for a catalog card they hold a copy of. It is
 * squashed to one line and refused over 20 characters (or with a hidden
 * character); a blank one deletes the override.
 */
export const set = mutation({
  args: { cardId: v.id("cardChecklist"), caption: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const card = await ctx.db.get(args.cardId);
    if (card === null) throw new ConvexError("Couldn't find this card.");
    const held = await ctx.db
      .query("collectionCopies")
      .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ownerId).eq("cardId", args.cardId))
      .first();
    if (held === null) throw new ConvexError("Add this card to a box to set its sticker caption.");

    const existing = await ctx.db
      .query("stickerCaptions")
      .withIndex("by_owner_card", (q) => q.eq("ownerId", ownerId).eq("cardId", args.cardId))
      .first();

    if (args.caption.trim() === "") {
      if (existing !== null) await ctx.db.delete(existing._id);
      return null;
    }
    const checked = normalizeStickerCaption(args.caption);
    if (!checked.ok) throw new ConvexError(checked.reason);

    if (existing === null) {
      await ctx.db.insert("stickerCaptions", {
        ownerId,
        cardId: args.cardId as Id<"cardChecklist">,
        caption: checked.caption,
        lastUpdated: Date.now(),
      });
    } else if (existing.caption !== checked.caption) {
      await ctx.db.patch(existing._id, { caption: checked.caption, lastUpdated: Date.now() });
    }
    return null;
  },
});
