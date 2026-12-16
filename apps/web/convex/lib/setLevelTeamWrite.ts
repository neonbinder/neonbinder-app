/**
 * NEO-277 / NEO-859 — the ONE write of a set-level team default, and the
 * cascade that carries it down.
 *
 * Extracted from `selectorOptions.setSelectorOptionTeams` so the operator's
 * mutation and the first Set Up of a set (`setUp.ensureRunState`, NEO-859)
 * patch, stamp and schedule the same way. A second copy of the stamp-and-
 * schedule pair is how one door would end up cascading differently from the
 * other.
 *
 * Validation is NOT here: the operator door validates the ids it was handed
 * (`resolveTeamOnCardIdsForWrite`); the NEO-859 fill reads its team out of the
 * sport's own rows, so it is already in the set's sport.
 */

import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { teamDefaultOf, teamDefaultPatch, type TeamDefault } from "./selectorTeams";

/**
 * How long a `teamCascadeStartedAt` stamp is believed. A cascade over even a
 * very large set finishes in seconds — each invocation is one `runAfter(0)`
 * behind the last — so a stamp this old marks a cascade that died (a failed
 * chunk, a deploy mid-run), and the next edit overwrites it rather than
 * leaving the set locked. See the field in schema.ts.
 */
export const TEAM_CASCADE_STALE_MS = 10 * 60 * 1000;

/** A team cascade from the row's last edit is still running (a fresh stamp). */
export function teamCascadeInFlight(
  row: Pick<Doc<"selectorOptions">, "teamCascadeStartedAt">,
  now: number,
): boolean {
  return (
    row.teamCascadeStartedAt !== undefined &&
    now - row.teamCascadeStartedAt < TEAM_CASCADE_STALE_MS
  );
}

/**
 * Leave `row` holding exactly `next`, and hand the subtree to
 * `cascadeSelectorOptionTeams` when `next` names something (a team or No
 * Team). The caller has already checked `teamCascadeInFlight`.
 */
export async function writeSetLevelTeamDefault(
  ctx: MutationCtx,
  row: Doc<"selectorOptions">,
  next: TeamDefault,
  now: number,
): Promise<void> {
  const previous = teamDefaultOf(row);
  const cascades = next.kind !== "unset";

  await ctx.db.patch(row._id, {
    // Exactly one state stored: the other field is removed in the same
    // patch (NEO-556), and an empty array is never stored — absent IS "no
    // set-level team".
    ...teamDefaultPatch(next),
    // Stamped only when a cascade is actually scheduled; a clear schedules
    // nothing, and also wipes a stale stamp it was allowed past.
    teamCascadeStartedAt: cascades ? now : undefined,
    lastUpdated: now,
  });

  if (cascades) {
    await ctx.scheduler.runAfter(
      0,
      internal.selectorOptions.cascadeSelectorOptionTeams,
      {
        rootId: row._id,
        previousTeamIds: previous.kind === "teams" ? previous.teamIds : [],
        ...(previous.kind === "noTeam" ? { previousNoTeam: true } : {}),
        teamIds: next.kind === "teams" ? next.teamIds : [],
        ...(next.kind === "noTeam" ? { noTeamDefault: next.noTeamDefault } : {}),
        startedAt: now,
      },
    );
  }
}
