/**
 * NEO-946 — Change version: a collector's saved copy is filed under the wrong
 * version (parallel), and they move it to the right one in the SAME set. The
 * line is patched in place, so its id, photos, serial number, grade, price,
 * notes, home and pocket or row all stay.
 *
 * Three reads for the picker (the set's checklists, the card with the same
 * number on a chosen one, a search of that checklist) and the one move. All
 * signed-in and owner-scoped; a copy that isn't the caller's reads like one
 * that does not exist. NB fields only (`lib/catalogView.ts`); a checklist is
 * told apart by its ids and its place in the set's tree (`variantRole`, read
 * by `variantRefOf`), never by comparing names. Each card the picker offers
 * says whether it names someone other than the copy's card (`nameMismatch`).
 *
 * The move's rules are the ones every other copy move follows:
 *  - `repointCopyLine` (`collectionRequests`): move in place, or fold into an
 *    identical line of the target card. A cert, serial or photo never folds.
 *  - a line whose intake photos are still due stays itself
 *    (`lineAwaitingScans`, as `moveCopyCore`);
 *  - a line in a box needs the common price for the target's checklist
 *    (`requireCommonPriceForBoxed`, as `fileAs`);
 *  - both cards go through `applyCopyChanges`: tallies, box sections, smart
 *    binders and the listing queue;
 *  - a line's photos change cards with it, so both cards are also queued as any
 *    photo change is (`queueIfHomeLists`: a photo refresh for a line in a
 *    listed box, none for a line that only lends its photos);
 *  - NEO-939: the copy's reference scan leaves the old version for the new one,
 *    at the collector tier (`matchReferences.syncMatchReference`).
 */

import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { mutation, query } from "./_generated/server";
import { requireSignedIn } from "./auth";
import {
  applyCopyChanges,
  COLLECTION_ERRORS,
  lineAwaitingScans,
  MAX_LINES_PER_CARD,
  ownCopy,
  placeOf,
  pocketEmptied,
  refuse,
  TOO_MANY_LINES,
  type CountChange,
} from "./collection";
import { MAX_SET_VARIANTS, walkSetVariants } from "./collectionCatalog";
import {
  MAX_SAME_NUMBER,
  repointCopyLine,
  requireCommonPriceForBoxed,
} from "./collectionRequests";
import { queueIfHomeLists } from "./copyPhotos";
import { takeDownArg } from "./lib/takeDownArg";
import { refuseTakeDown, watchListings } from "./listingTakeDown";
import { syncMatchReference } from "./matchReferences";
import { MATCH_REFERENCE_TIER } from "./schema";
import { copyVersionChangedEvent } from "./usageEvents";
import { MAX_SEARCH_SCAN, searchChecklistCards } from "./intakeRuns";
import {
  CatalogReader,
  catalogCardFields,
  catalogCardValidator,
  nameMismatch,
  setRefValidator,
  variantRefOf,
  variantRefValidator,
  type CatalogCard,
} from "./lib/catalogView";
import { findSetForSelectorOption } from "./lib/selectorAncestry";

/** Cards one search of a checklist returns at most. */
export const MAX_VERSION_SEARCH_HITS = 50;

const CARD_BEARING = new Set<Doc<"selectorOptions">["level"]>(["variantType", "insert", "parallel"]);

/**
 * The caller's copy of a catalog card, with that card and its set. Null for a
 * bad id, another collector's copy, a copy of a private card, or a card that
 * has left the catalog.
 */
async function versionCopy(ctx: QueryCtx, ownerId: string, rawCopyId: string) {
  const copyId = ctx.db.normalizeId("collectionCopies", rawCopyId);
  const copy = copyId ? await ctx.db.get(copyId) : null;
  if (!copy || copy.ownerId !== ownerId) return null;
  const cardId = ctx.db.normalizeId("cardChecklist", copy.cardId);
  const card = cardId ? await ctx.db.get(cardId) : null;
  if (!card) return null;
  const setId = await findSetForSelectorOption(ctx, card.selectorOptionId);
  return setId ? { card, setId } : null;
}

/** A chosen checklist, when it is a card-bearing row of `setId`; else null. */
async function variantInSet(
  ctx: QueryCtx,
  setId: Id<"selectorOptions">,
  rawVariantId: string,
): Promise<Id<"selectorOptions"> | null> {
  const variantId = ctx.db.normalizeId("selectorOptions", rawVariantId);
  const row = variantId ? await ctx.db.get(variantId) : null;
  if (!row || !CARD_BEARING.has(row.level)) return null;
  return (await findSetForSelectorOption(ctx, row._id)) === setId ? row._id : null;
}

/** Whether cards sit on the row itself (not beneath it): its stored count, else one read. */
async function holdsCards(ctx: QueryCtx, row: Doc<"selectorOptions">): Promise<boolean> {
  if (typeof row.cardCount === "number") return row.cardCount > 0;
  const first = await ctx.db
    .query("cardChecklist")
    .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", row._id))
    .first();
  return first !== null;
}

/** One checklist the copy can move to (or is on). */
export const versionVariantValidator = v.object({
  ...variantRefValidator.fields,
  /** NEO-616 — the run most of its cards share ("/50"); absent when none does. */
  printRun: v.optional(v.number()),
  /** The checklist the copy's card is on now. */
  current: v.boolean(),
});

/**
 * The picker's list: every checklist of the copy's set that holds cards, in
 * the set's display order (`walkSetVariants`: Base, inserts, parallels), the
 * current one marked. At most `MAX_SET_VARIANTS`; `truncated` says more were
 * left out. Null when the copy has no version to change (not the caller's,
 * a private card, or its card has gone).
 */
export const versions = query({
  args: { copyId: v.string() },
  returns: v.union(
    v.object({
      set: setRefValidator,
      /** The card the copy is of now. */
      card: catalogCardValidator,
      variants: v.array(versionVariantValidator),
      truncated: v.boolean(),
    }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const found = await versionCopy(ctx, ownerId, args.copyId);
    if (!found) return null;
    const reader = new CatalogReader(ctx);
    const set = await reader.setRef(found.setId);
    if (!set) return null;

    const variants: Array<typeof versionVariantValidator.type> = [];
    let truncated = false;
    await walkSetVariants(ctx, found.setId, async (row, _parentId, variantType, insert) => {
      const current = row._id === found.card.selectorOptionId;
      if (!current && !(await holdsCards(ctx, row))) return true;
      if (variants.length >= MAX_SET_VARIANTS) {
        truncated = true;
        return false;
      }
      variants.push({
        ...variantRefOf(row, {
          variantType,
          insert: insert ?? undefined,
          parallel: row.level === "parallel" ? row : undefined,
        }),
        ...(typeof row.printRun === "number" ? { printRun: row.printRun } : {}),
        current,
      });
      return true;
    });
    return { set, card: await reader.card(found.card), variants, truncated };
  },
});

/** A card the copy could move to, and how its name differs from the copy's (null: it doesn't). */
const versionCardValidator = v.object({
  ...catalogCardFields,
  nameMismatch: v.union(v.object({ yours: v.string(), theirs: v.string() }), v.null()),
});

async function versionCard(reader: CatalogReader, mine: CatalogCard, row: Doc<"cardChecklist">) {
  const card = await reader.card(row);
  return { ...card, nameMismatch: nameMismatch(mine, card) };
}

/**
 * The card on a chosen checklist carrying the copy's card number. `match` is
 * set only when EXACTLY ONE card there has that number and it isn't the card
 * the copy is already on: a tie is never settled by taking the first.
 * `sameNumber` is every card with the number (at most `MAX_SAME_NUMBER`), for
 * the collector to pick from. Null when the copy or the checklist can't be
 * used (a checklist outside the copy's set included).
 */
export const targetCard = query({
  args: { copyId: v.string(), variantId: v.string() },
  returns: v.union(
    v.object({
      match: v.union(versionCardValidator, v.null()),
      sameNumber: v.array(versionCardValidator),
      /** More cards share the number than `sameNumber` lists. */
      moreSameNumber: v.boolean(),
    }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const found = await versionCopy(ctx, ownerId, args.copyId);
    if (!found) return null;
    const variantId = await variantInSet(ctx, found.setId, args.variantId);
    if (!variantId) return null;
    const hits = await ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option_and_number", (q) =>
        q.eq("selectorOptionId", variantId).eq("cardNumber", found.card.cardNumber),
      )
      .take(MAX_SAME_NUMBER + 1);
    const reader = new CatalogReader(ctx);
    const mine = await reader.card(found.card);
    const sameNumber = [];
    for (const hit of hits.slice(0, MAX_SAME_NUMBER)) sameNumber.push(await versionCard(reader, mine, hit));
    const only = hits.length === 1 && hits[0]._id !== found.card._id;
    return {
      match: only ? sameNumber[0] : null,
      sameNumber,
      moreSameNumber: hits.length > MAX_SAME_NUMBER,
    };
  },
});

/**
 * Search a chosen checklist's cards, for when no card or several share the
 * number: the card number, then the name (`searchChecklistCards`); blank `q`
 * lists the checklist from the start, in its order. At most
 * `MAX_VERSION_SEARCH_HITS`; `truncated` says to type more. Null as
 * `targetCard`.
 */
export const searchCards = query({
  args: { copyId: v.string(), variantId: v.string(), q: v.string() },
  returns: v.union(
    v.object({ cards: v.array(versionCardValidator), truncated: v.boolean() }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const found = await versionCopy(ctx, ownerId, args.copyId);
    if (!found) return null;
    const variantId = await variantInSet(ctx, found.setId, args.variantId);
    if (!variantId) return null;
    // A blank search is the checklist's first page: one card more than is
    // shown says there is more.
    const rows = await ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option_and_sort", (q) => q.eq("selectorOptionId", variantId))
      .take((args.q.trim() ? MAX_SEARCH_SCAN : MAX_VERSION_SEARCH_HITS) + 1);
    const hits = searchChecklistCards(rows.slice(0, MAX_SEARCH_SCAN), args.q);
    const reader = new CatalogReader(ctx);
    const mine = await reader.card(found.card);
    const cards = [];
    for (const hit of hits.slice(0, MAX_VERSION_SEARCH_HITS)) cards.push(await versionCard(reader, mine, hit));
    return { cards, truncated: hits.length > MAX_VERSION_SEARCH_HITS || rows.length > MAX_SEARCH_SCAN };
  },
});

/**
 * Move one of the caller's copies to `cardId`, a card of the same set. The
 * whole line moves. `copyId` in the reply is the line the cards are now: the
 * same one, or (`merged`) the identical line of the target card it folded
 * into, which only a plain copy does (no cert, serial or photo).
 *
 * Nothing here looks at sales, listings or the Pick List, as no copy move
 * does: a sold copy is already gone, and a box copy's two cards are queued
 * for listing by `applyCopyChanges`.
 */
export const changeVersion = mutation({
  args: { copyId: v.id("collectionCopies"), cardId: v.id("cardChecklist"), takeDown: takeDownArg },
  returns: v.object({ copyId: v.id("collectionCopies"), merged: v.boolean() }),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const row = await ownCopy(ctx, ownerId, args.copyId);
    const fromCardId = ctx.db.normalizeId("cardChecklist", row.cardId);
    if (!fromCardId) {
      refuse(COLLECTION_ERRORS.invalid, "That card isn't in the catalog yet. You can change its version once it is.");
    }
    if (args.cardId === fromCardId) {
      refuse(COLLECTION_ERRORS.invalid, "It's already filed there. Pick another version.");
    }
    const from = await placeOf(ctx, fromCardId);
    const place = await placeOf(ctx, args.cardId);
    if (place.setId !== from.setId) {
      refuse(COLLECTION_ERRORS.invalid, "Pick a card from that set.");
    }
    await requireCommonPriceForBoxed(ctx, ownerId, [row], place.variantId);
    const watch = await watchListings(ctx, ownerId, [fromCardId], args.takeDown);
    const target = await ctx.db
      .query("collectionCopies")
      .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ownerId).eq("cardId", args.cardId))
      .take(MAX_LINES_PER_CARD + 1);
    const changes: CountChange[] = [];
    const twinId = await repointCopyLine(ctx, row, { cardId: args.cardId, ...place }, target, changes, {
      now: Date.now(),
      fullMessage: TOO_MANY_LINES,
      keepsLine: await lineAwaitingScans(ctx, row._id),
    });
    // Folded away: its pocket is free again.
    if (twinId) await pocketEmptied(ctx, row.homeId, row.slot);
    // NEO-939: before `applyCopyChanges`, which keeps the tier this sets.
    if (row.hasPhotos) await syncMatchReference(ctx, row._id, { tier: MATCH_REFERENCE_TIER.collector });
    await applyCopyChanges(ctx, ownerId, changes);
    // Photos left one card and arrived on the other. A line with photos never
    // folds, so `row`'s home is the line's home.
    if (row.hasPhotos) {
      for (const cardId of [fromCardId, args.cardId]) {
        await queueIfHomeLists(ctx, ownerId, { ...row, cardId });
      }
    }
    await copyVersionChangedEvent(ctx, ownerId);
    await refuseTakeDown(watch, [
      { from: row._id, cardId: args.cardId, to: twinId ?? row._id },
    ]);
    return { copyId: twinId ?? row._id, merged: twinId !== null };
  },
});
