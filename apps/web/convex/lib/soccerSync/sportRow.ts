/**
 * NEO-956 - the NB sport row every soccer sync row belongs to. The port of
 * `lib/hockeySync/sportRow.ts` over the shared `findSportRowByValue`: the
 * nightly and the identity approve both need it, and the sync never creates a
 * sport.
 */
import { ConvexError } from "convex/values";
import type { Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import { findSportRowByValue } from "../syncSportRow";

/** The NB sport every ESPN soccer row belongs to. Matched case-insensitively by the loaders. */
export const SOCCER_SYNC_SPORT = "soccer";

/** The sport row, or `null` when this deployment has none (a read that must not throw). */
export async function findSoccerSportId(
  ctx: QueryCtx | MutationCtx,
): Promise<Id<"selectorOptions"> | null> {
  return findSportRowByValue(ctx, SOCCER_SYNC_SPORT);
}

export async function soccerSportId(
  ctx: QueryCtx | MutationCtx,
): Promise<Id<"selectorOptions">> {
  const hit = await findSoccerSportId(ctx);
  if (!hit) {
    throw new ConvexError(
      `No "${SOCCER_SYNC_SPORT}" sport row on this deployment. The marketplace sync creates sports; the soccer sync never does.`,
    );
  }
  return hit;
}
