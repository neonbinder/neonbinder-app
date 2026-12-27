/**
 * The BSC condition era of a variant, from NB's year row above it
 * (`lib/bscConditions.bscEraForYear`). In its own module so the take-down check
 * (`listingTakeDown`, NEO-973) can read it without importing `listingSales`,
 * which imports `collection`.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { bscEraForYear, type BscEra } from "./bscConditions";

export async function eraOfVariant(
  ctx: Pick<QueryCtx, "db">,
  variantId: Id<"selectorOptions">,
  cache: Map<string, BscEra | null>,
): Promise<BscEra | null> {
  // Every row walked shares the answer, so sibling variants of one set cost one
  // read each (a full batch of collectors' cards spans many).
  const walked: string[] = [];
  let next: Id<"selectorOptions"> | undefined = variantId;
  let era: BscEra | null = null;
  for (let depth = 0; next && depth < 16; depth += 1) {
    const hit = cache.get(next);
    if (hit !== undefined) {
      era = hit;
      break;
    }
    walked.push(next);
    const cursor: Doc<"selectorOptions"> | null = await ctx.db.get(next);
    if (!cursor) break;
    if (cursor.level === "year") {
      era = bscEraForYear(cursor.value);
      break;
    }
    next = cursor.parentId;
  }
  for (const id of walked) cache.set(id, era);
  return era;
}
