/**
 * NEO-1138 — does a set's Base row stand as its Base when the parallels choose what to copy from?
 *
 * A set can hold an empty "Base" variant type that nothing will ever fill (a checklist once named a
 * base section, say) while its parallels were built from one another. That row must not keep the
 * operator from picking which parallel the others copy from (NEO-673).
 *
 * Only an empty Base with nothing to build from, beside a Parallel type that already holds a list
 * with cards, is passed over. An empty Base that can still fill itself counts (the Base's checklist
 * fetch also walks the SET row's SportLots link, so that link counts for it while SportLots isn't
 * paused), and so does an empty
 * Base on a set where no parallel is built yet. Whether the Base ROW exists (Set Up eligibility, the
 * variant-type kinds a set has) is a different question and is not answered here.
 */

import { v } from "convex/values";
import { internalQuery, type QueryCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { pausedSides } from "./marketplacePause";
import { slotIds } from "./platformSlots";
import { variantTypeKind } from "./variantRole";
import {
  linksForRow,
  readyChecklistForSet,
  sectionByKey,
} from "./lib/publishedChecklistSections";

type Row = Doc<"selectorOptions">;
type ReadCtx = { db: QueryCtx["db"] };

/** Inserts read under a Parallel type whose own card count is unknown. */
const MAX_PARALLELS_PROBED = 500;
/** A set holds a handful of variant types. */
const MAX_VARIANT_TYPES_READ = 200;

/** The row has at least one card: its count says so, or one card read does. */
export async function rowHoldsCards(ctx: ReadCtx, row: Row): Promise<boolean> {
  if ((row.cardCount ?? 0) > 0) return true;
  const card = await ctx.db
    .query("cardChecklist")
    .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", row._id))
    .first();
  return card !== null;
}

/**
 * Does any Parallel type among a set's variant-type rows hold a list with cards? A type's
 * `subtreeCardCount` answers with no read; only an unknown count is walked.
 */
export async function parallelTypeHoldsCards(
  ctx: ReadCtx,
  variantTypes: readonly Row[],
): Promise<boolean> {
  for (const type of variantTypes) {
    if (variantTypeKind(type) !== "parallel") continue;
    if (type.subtreeCardCount !== undefined) {
      if (type.subtreeCardCount > 0) return true;
      continue;
    }
    const lists = await ctx.db
      .query("selectorOptions")
      .withIndex("by_level_and_parent", (q) => q.eq("level", "insert").eq("parentId", type._id))
      .take(MAX_PARALLELS_PROBED);
    for (const list of lists) {
      if (list.cardCount === 0) continue;
      if (await rowHoldsCards(ctx, list)) return true;
    }
  }
  return false;
}

/** A checklist section of the set's ready checklist is linked to this row. */
async function hasChecklistSection(ctx: ReadCtx, base: Row): Promise<boolean> {
  const setId = base.parentId;
  if (!setId) return false;
  const links = (await linksForRow(ctx.db, base._id)).filter((link) => link.setId === setId);
  if (links.length === 0) return false;
  const ready = await readyChecklistForSet(ctx.db, setId);
  if (!ready) return false;
  for (const link of links) {
    if (await sectionByKey(ctx.db, ready._id, link.sectionKey)) return true;
  }
  return false;
}

/**
 * The set row carries a SportLots id. A Base with none of its own is fetched with it
 * (`fetchSportLotsChecklist`'s precedence: the deepest of variantType, then setName). BSC has no
 * such fallback: it needs the Base's own `variant` id.
 */
async function setHasSportlotsLink(ctx: ReadCtx, base: Row): Promise<boolean> {
  const set = base.parentId ? await ctx.db.get(base.parentId) : null;
  return set !== null && slotIds(set, "sportlots").length > 0;
}

/**
 * A build job for this row that is queued or building. A failed or parked one is not: with no
 * marketplace link and no checklist section, the Base's own job has nothing to fetch and fails, and
 * counting it would keep the empty Base in the way for good.
 */
async function hasJobUnderWay(ctx: ReadCtx, base: Row): Promise<boolean> {
  const jobs = await ctx.db
    .query("setUpJobs")
    .withIndex("by_leaf", (q) => q.eq("leafId", base._id))
    .take(10);
  return jobs.some((job) => job.status === "queued" || job.status === "building");
}

/**
 * `base` is the set's one Base row, `variantTypes` every variant-type row of the same set. False
 * only when all three hold: it has no cards; it has nothing to build from (no marketplace link on
 * either side, no SportLots link on the set row, no linked checklist section, no job queued or
 * building; a SportLots link counts only while SportLots isn't paused); and a Parallel type of the
 * set holds a list with cards.
 *
 * The cheapest answers come first, so a set with a built Base, or with no built parallel, costs no
 * read.
 */
export async function baseCountsForParallels(
  ctx: ReadCtx,
  base: Row,
  variantTypes: readonly Row[],
): Promise<boolean> {
  if ((base.cardCount ?? 0) > 0) return true;
  if (!(await parallelTypeHoldsCards(ctx, variantTypes))) return true;
  // A paused SportLots is not asked, so its link can't fill the Base.
  const sportlots = !pausedSides().has("sportlots");
  if (slotIds(base, "bsc").length > 0) return true;
  if (sportlots && slotIds(base, "sportlots").length > 0) return true;
  if (await rowHoldsCards(ctx, base)) return true;
  if (sportlots && (await setHasSportlotsLink(ctx, base))) return true;
  if (await hasChecklistSection(ctx, base)) return true;
  return await hasJobUnderWay(ctx, base);
}

/** `parallelTypeHoldsCards` for a set, for the variant-type sync (an action). */
export const setParallelsHoldCards = internalQuery({
  args: { setId: v.id("selectorOptions") },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const types = await ctx.db
      .query("selectorOptions")
      .withIndex("by_level_and_parent", (q) => q.eq("level", "variantType").eq("parentId", args.setId))
      .take(MAX_VARIANT_TYPES_READ);
    return await parallelTypeHoldsCards(ctx, types);
  },
});
