/**
 * NEO-907 (H2) - the NB sport row every hockey sync row belongs to. The port of
 * `lib/basketballSync/sportRow.ts` over the shared `findSportRowByValue`: the
 * nightly and the identity approve both need it, and the sync never creates a
 * sport.
 */
import { ConvexError } from "convex/values";
import type { Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import { findSportRowByValue } from "../syncSportRow";

/** The NB sport every NHL row belongs to. Matched case-insensitively by the loaders. */
export const HOCKEY_SYNC_SPORT = "hockey";

/** The sport row, or `null` when this deployment has none (a read that must not throw). */
export async function findHockeySportId(
  ctx: QueryCtx | MutationCtx,
): Promise<Id<"selectorOptions"> | null> {
  return findSportRowByValue(ctx, HOCKEY_SYNC_SPORT);
}

export async function hockeySportId(
  ctx: QueryCtx | MutationCtx,
): Promise<Id<"selectorOptions">> {
  const hit = await findHockeySportId(ctx);
  if (!hit) {
    throw new ConvexError(
      `No "${HOCKEY_SYNC_SPORT}" sport row on this deployment. The marketplace sync creates sports; the hockey sync never does.`,
    );
  }
  return hit;
}
