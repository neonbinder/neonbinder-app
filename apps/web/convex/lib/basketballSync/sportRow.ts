/**
 * NEO-834 — the NB sport row every basketball sync row belongs to. The port of
 * `lib/footballSync/sportRow.ts` over the shared `findSportRowByValue`: the
 * nightly and the identity approve both need it, and the sync never creates a
 * sport.
 */
import { ConvexError } from "convex/values";
import type { Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import { findSportRowByValue } from "../syncSportRow";

/** The NB sport every NBA and WNBA row belongs to. Matched case-insensitively by the loaders. */
export const BASKETBALL_SYNC_SPORT = "basketball";

/** The sport row, or `null` when this deployment has none (a read that must not throw). */
export async function findBasketballSportId(
  ctx: QueryCtx | MutationCtx,
): Promise<Id<"selectorOptions"> | null> {
  return findSportRowByValue(ctx, BASKETBALL_SYNC_SPORT);
}

export async function basketballSportId(
  ctx: QueryCtx | MutationCtx,
): Promise<Id<"selectorOptions">> {
  const hit = await findBasketballSportId(ctx);
  if (!hit) {
    throw new ConvexError(
      `No "${BASKETBALL_SYNC_SPORT}" sport row on this deployment. The marketplace sync creates sports; the basketball sync never does.`,
    );
  }
  return hit;
}
