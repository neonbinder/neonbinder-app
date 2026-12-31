/**
 * NEO-940 — the Set Up wizard's "Build it fills each empty Total Cards with the offered count", on
 * the server (Jason, 2026-11-26: Total Cards "should be filled in for us"). It ran in the browser
 * (`AttributesGrid`'s `fillTotalsRef`, called by the Attributes step's Build it); the MCP's
 * `set_build` has no browser, and the native clients compute no rule, so the rule lives here and the
 * web calls this too.
 *
 * Ported, not re-derived (the rule is `AttributesGrid.tsx`'s fill, NEO-681):
 *   - the rows are the grid's rows, in the grid's order (`attributesRowsOf`): the whole set, the
 *     Base, the Base's parallels, then each insert A to Z with its parallels, then the lists under
 *     every other variant type (NEO-1104);
 *   - a row's offered count is its card count (`loadRowCardCounts`: the checklist sections it is
 *     linked to, else its marketplace fetch); the whole-set row offers the Base's count;
 *   - a row that already holds a Total Cards, or has no count, is left alone;
 *   - each write is `setSelectorOptionFeature` with `onlyIfEmpty` (a value typed since is never
 *     overwritten), through the same helper, so a fill follows the row's children exactly as an edit
 *     does (NEO-773); a row that does not save stays empty and the rest go on.
 *
 * Nothing is stored here but the Total Cards value itself (invariant 9). It takes no number from the
 * caller: the counts are read from stored data.
 */

import { v } from "convex/values";
import { mutation, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requireAdmin } from "./auth";
import { insertTreeOf, readSelectorOptionRows, setSelectorOptionFeatureOf } from "./selectorOptions";
import { attributesRowsOf, type AttributesRow } from "./lib/attributesRows";
import { loadRowCardCounts, type RowCardCountReader } from "./lib/rowCardCounts";
import { otherVariantTypesOf, variantTypeOfKind } from "./lib/setUpFacts";

// Reads only, so a query (the Attributes grid's `setUpAttributes.grid`, NEO-941) reads the same rows.
type Ctx = Pick<QueryCtx, "db">;

/**
 * The set's grid rows, read live from its own tree: its variant types by kind, the Base parallels
 * (the inserts under the Parallel type), the insert tree (the Insert type's inserts with their
 * parallels) and the lists under every other variant type. `null` when the id is not a set.
 */
export async function attributesRowsOfSet(
  ctx: Ctx,
  setId: Id<"selectorOptions">,
): Promise<{
  rows: AttributesRow[];
  base: Doc<"selectorOptions"> | undefined;
} | null> {
  const set = await ctx.db.get(setId);
  if (!set || set.level !== "setName") return null;
  const types = await readSelectorOptionRows(ctx, { level: "variantType", parentId: setId });
  const base = variantTypeOfKind(types, "base");
  const insertType = variantTypeOfKind(types, "insert");
  const parallelType = variantTypeOfKind(types, "parallel");
  const insertTree = insertType ? await insertTreeOf(ctx, insertType._id) : undefined;
  const baseParallels = parallelType
    ? await readSelectorOptionRows(ctx, { level: "insert", parentId: parallelType._id })
    : undefined;
  const otherTypes = await Promise.all(
    otherVariantTypesOf(types, set.children).map(async (type) => ({
      type,
      lists: await readSelectorOptionRows(ctx, { level: "insert", parentId: type._id }),
    })),
  );
  const rows = attributesRowsOf({
    set,
    // The chain only feeds the grid's title placeholders; the fill never reads it.
    setChain: [] as Doc<"selectorOptions">[],
    base,
    baseParallels,
    parallelType,
    insertType,
    insertTree,
    otherTypes,
  });
  return { rows, base };
}

/** A row's offered Total Cards: its card count; the whole-set row offers the Base's. */
export function offeredTotalOf(
  row: AttributesRow,
  base: Doc<"selectorOptions"> | undefined,
  counts: RowCardCountReader,
): number | undefined {
  if (row.isSet) return base ? counts(base) : undefined;
  return counts(row.option);
}

/** Writes every offered Total Cards still empty; returns how many rows were offered one. */
export async function fillOfferedTotalsOf(
  ctx: MutationCtx,
  setId: Id<"selectorOptions">,
): Promise<{ offered: number }> {
  const read = await attributesRowsOfSet(ctx, setId);
  if (!read) return { offered: 0 };
  const counts = await loadRowCardCounts(ctx, setId, Date.now());
  let offered = 0;
  for (const row of read.rows) {
    const count = offeredTotalOf(row, read.base, counts);
    if ((row.option.features?.totalCardCount ?? "") !== "" || count === undefined) continue;
    offered++;
    try {
      await setSelectorOptionFeatureOf(ctx, {
        selectorOptionId: row.option._id,
        key: "totalCardCount",
        value: String(count),
        onlyIfEmpty: true,
      });
    } catch {
      // A row that did not save stays empty; the rest are still filled.
    }
  }
  return { offered };
}

export const fillOfferedTotals = mutation({
  args: { setId: v.id("selectorOptions") },
  returns: v.object({ offered: v.number() }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    return await fillOfferedTotalsOf(ctx, args.setId);
  },
});
