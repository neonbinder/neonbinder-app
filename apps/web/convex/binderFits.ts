/**
 * NEO-401 — the write-time hooks of the stored smart-binder fits
 * (`collectionBinderFits`, see `binderRules.recomputeFits`): the `held` and
 * (NEO-925) `owned` marks on each stored slot (`refreshHeld`), and the
 * arrivals that change which cards are stored (`noteArrivals`).
 *
 * A parallel the binder holds no card of is stored only for the cards the
 * collector owns (NEO-925, for "Could fit"), unless the binder's
 * `allParallels` setting stores it whole. So two arrivals change what is
 * stored: the first card of a parallel the binder did not hold (a recompute
 * stores the whole parallel), and a new copy of a parallel card anywhere
 * (`binderRules.fitOwnedCards` adds that card's row to each smart binder it
 * fits). Every other write changes nothing stored and costs one cached
 * container read per home.
 *
 * Kept out of `binderRules.ts` on purpose: `collection.ts` calls this from
 * `applyCopyChanges`, and `binderRules.ts` imports `collection.ts`, so the
 * rule module can never be imported back from there. Only the generated
 * `internal` reference is used to name the recompute.
 */

import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { variantTypeKind } from "./variantRole";

/** Lines one card may have for one collector (`collection.MAX_LINES_PER_CARD`; not imported: `collection.ts` imports this file). */
const MAX_LINES_PER_CARD = 200;
/** NEO-925 — parallel cards one write hands to `binderRules.fitOwnedCards`; the rest wait for the nightly pass. */
export const MAX_OWNED_FIT_CARDS = 100;

/** NEO-925 — where else the collector keeps a card, as a smart binder's slot marks it. */
export type HomeMarks = {
  /** A copy sits in a binder other than this one (Main included). */
  held: boolean;
  /** A copy sits in any home other than this one: a binder or a box. */
  owned: boolean;
};

/**
 * NEO-925 — the `held` and `owned` marks of `cardId` for the binder
 * `except`, from one read of the card's lines (cached per card for the
 * call) and one cached `get` per home. `writeFitsPage` stores both on the
 * fits row and `refreshHeld` keeps them current, so neither the slots read
 * nor "Could fit" asks per card.
 *
 * `owned` counts every line with a copy in it outside this binder, a copy
 * flagged Up for Trade included, as Find cards does. No home is left out:
 * the Want List and Up for Trade are shelf rows that never home a copy
 * (`collection.resolveHome` refuses them).
 */
export function homeMarks(ctx: Pick<QueryCtx, "db">, ownerId: string) {
  const kinds = new Map<string, Doc<"collectionContainers"> | null>();
  const linesOf = new Map<string, Array<Doc<"collectionCopies">>>();
  return async (cardId: Id<"cardChecklist">, except: Id<"collectionContainers">): Promise<HomeMarks> => {
    const cardKey = cardId as string;
    let lines = linesOf.get(cardKey);
    if (!lines) {
      lines = await ctx.db
        .query("collectionCopies")
        .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ownerId).eq("cardId", cardId))
        .take(MAX_LINES_PER_CARD);
      linesOf.set(cardKey, lines);
    }
    let owned = false;
    for (const line of lines) {
      if (line.homeId === except || line.quantity < 1) continue;
      owned = true;
      const key = line.homeId as string;
      if (!kinds.has(key)) kinds.set(key, await ctx.db.get(line.homeId));
      if (kinds.get(key)?.kind === "binder") return { held: true, owned: true };
    }
    return { held: false, owned };
  };
}

/**
 * Does the owner hold `cardId` in a binder other than `except`? The `held`
 * half of `homeMarks`: the live read for a plain binder's checklist gaps.
 */
export function heldReader(ctx: Pick<QueryCtx, "db">, ownerId: string) {
  const marks = homeMarks(ctx, ownerId);
  return async (cardId: Id<"cardChecklist">, except: Id<"collectionContainers">): Promise<boolean> =>
    (await marks(cardId, except)).held;
}

/**
 * Is a variant row a parallel: a sub-variant, or an insert under a Parallel
 * type (the kind is the type's own title, `variantRole`)? Cached per call,
 * the variant and (NEO-925) its parent type both, so a set's inserts share
 * one read of their type. Also the empty slots, the stored fits and the
 * dashboard's smart-binder checklist (`binderRules.parallelReader`).
 */
export function parallelReader(ctx: Pick<QueryCtx, "db">) {
  const seen = new Map<string, boolean>();
  const types = new Map<string, boolean>();
  return async (variantId: Id<"selectorOptions">): Promise<boolean> => {
    const key = variantId as string;
    const known = seen.get(key);
    if (known !== undefined) return known;
    const row = await ctx.db.get(variantId);
    let answer = false;
    if (row?.level === "parallel") answer = true;
    else if (row?.level === "insert" && row.parentId) {
      const typeKey = row.parentId as string;
      let isParallelType = types.get(typeKey);
      if (isParallelType === undefined) {
        isParallelType = variantTypeKind(await ctx.db.get(row.parentId)) === "parallel";
        types.set(typeKey, isParallelType);
      }
      answer = isParallelType;
    }
    seen.set(key, answer);
    return answer;
  };
}

/**
 * A copy of `cardIds` was written: re-mark `held` and `owned` on every fits
 * row the owner stores for those cards (`by_owner_card`, a handful of rows
 * per card). Bounded by the write's own cards, so a save on the binder
 * screen costs a few indexed reads and at most one patch per smart binder.
 */
export async function refreshHeld(
  ctx: MutationCtx,
  ownerId: string,
  cardIds: Iterable<string>,
): Promise<void> {
  const marksOf = homeMarks(ctx, ownerId);
  for (const raw of new Set(cardIds)) {
    const cardId = ctx.db.normalizeId("cardChecklist", raw);
    if (!cardId) continue; // a private card (NEO-361) is in no smart binder's fits
    const rows = await ctx.db
      .query("collectionBinderFits")
      .withIndex("by_owner_card", (q) => q.eq("ownerId", ownerId).eq("cardId", cardId))
      .collect();
    for (const row of rows) {
      const now = await marksOf(cardId, row.binderId);
      if (row.held !== now.held || row.owned !== now.owned) {
        await ctx.db.patch(row._id, { held: now.held, owned: now.owned });
      }
    }
  }
}

/** One copy write as `applyCopyChanges` sees it: the card and where it landed. */
export type Arrival = {
  cardId: string;
  homeId: Id<"collectionContainers"> | null;
  /** Where the row was before (null for an insert). Same home means no arrival. */
  fromId: Id<"collectionContainers"> | null;
  /** NEO-925 — the line's set and variant as written; absent for a private card. */
  setId?: Id<"selectorOptions">;
  variantId?: Id<"selectorOptions">;
  /** NEO-925 — the write made this line (there was no row before). */
  inserted: boolean;
};

export async function noteArrivals(
  ctx: MutationCtx,
  ownerId: string,
  arrivals: ReadonlyArray<Arrival>,
): Promise<void> {
  // The marks of every stored slot for these cards, first: a copy that
  // moved, arrived, left or hit zero changes them whatever its home is.
  await refreshHeld(ctx, ownerId, arrivals.map((a) => a.cardId));
  // Every read here is cached for the call, so a hundred copies moving into
  // one smart binder cost a handful of reads, not a few hundred.
  const homes = new Map<string, boolean>(); // homeId -> a smart binder that stores only the parallels it holds
  const isParallel = parallelReader(ctx);
  // A parallel arriving in such a binder, counted per binder and variant.
  const groups = new Map<
    string,
    { homeId: Id<"collectionContainers">; setId: Id<"selectorOptions">; variantId: Id<"selectorOptions">; count: number }
  >();
  const ownedCards: Array<Id<"cardChecklist">> = [];
  const seenCards = new Set<string>();
  for (const a of arrivals) {
    // A delete, a private card (NEO-361: in no catalog set), and a write that
    // left the line where it was (an edit, or a fold into a line already
    // here) are no arrival.
    if (!a.homeId || !a.setId || !a.variantId || a.homeId === a.fromId) continue;
    const key = a.homeId as string;
    if (!homes.has(key)) {
      const home = await ctx.db.get(a.homeId);
      homes.set(key, Boolean(home?.rule) && home?.settings?.allParallels !== true);
    }
    const smart = homes.get(key) === true;
    if (!smart && !a.inserted) continue;
    if (!(await isParallel(a.variantId))) continue;
    if (a.inserted) {
      const cardId = ctx.db.normalizeId("cardChecklist", a.cardId);
      if (cardId && !seenCards.has(cardId as string)) {
        seenCards.add(cardId as string);
        ownedCards.push(cardId);
      }
    }
    if (!smart) continue;
    const pair = `${key}/${a.variantId as string}`;
    const group = groups.get(pair);
    if (group) group.count += 1;
    else groups.set(pair, { homeId: a.homeId, setId: a.setId, variantId: a.variantId, count: 1 });
  }
  // The first card of a parallel the binder did not hold: every line of
  // that parallel in the binder is one this write put there. Then the whole
  // parallel is stored by a recompute. (A binder with `allParallels` on
  // stores it already.)
  const scheduled = new Set<string>();
  for (const group of groups.values()) {
    const key = group.homeId as string;
    if (scheduled.has(key)) continue;
    const lines = await ctx.db
      .query("collectionCopies")
      .withIndex("by_owner_home_set_variant", (q) =>
        q.eq("ownerId", ownerId).eq("homeId", group.homeId).eq("setId", group.setId).eq("variantId", group.variantId),
      )
      .take(group.count + 1);
    if (lines.filter((line) => line.quantity >= 1).length > group.count) continue;
    scheduled.add(key);
    await ctx.scheduler.runAfter(0, internal.binderRules.recomputeFits, { binderId: group.homeId });
  }
  // A new copy of a parallel card: each smart binder whose rule takes it in
  // stores it now, so "Could fit" can offer it before the nightly pass.
  if (ownedCards.length > 0) {
    await ctx.scheduler.runAfter(0, internal.binderRules.fitOwnedCards, {
      ownerId,
      cardIds: ownedCards.slice(0, MAX_OWNED_FIT_CARDS),
    });
  }
}
