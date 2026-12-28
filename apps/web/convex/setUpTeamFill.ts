/**
 * NEO-859 — fill the whole-set team and league from the set's own name
 * (`lib/setTeamFromName`, the rule and its bounds are there), at the two
 * moments it happens:
 *
 *  - a set already on file with no cards gets it once per Set Up run, when a
 *    run starts on it (`setUp.ensureRunState`, the branch that makes a new
 *    run), before the Attributes step: `fillSetTeamFromNameOnce`;
 *  - a NEW set gets it milliseconds after it is created: every creation site
 *    hands the ids of the sets it made (that inherited no team) to
 *    `scheduleSetNameFill`, and `fillNewSetsTeamFromName` runs the same
 *    `fillSetTeamFromNameOnce` for each. The read is not in the creation
 *    transaction because a name is up to 78 lookups and a year sync creates
 *    hundreds of sets in one (see the module note there).
 *
 * Child rows (the Base, existing inserts) may already exist by now, so the
 * team reaches them the way an operator's edit does: the same patch, stamp and
 * `cascadeSelectorOptionTeams` schedule (`lib/setLevelTeamWrite`). The league
 * goes through `cardLeague.writeSelectorOptionLeagues`, the operator's door.
 *
 * Never replaces what a person picked: the set's team default must be unset
 * (a team or No Team stays), and a league list that is not the sport's
 * default (`leaguesAreDefault`) stays (the team is still filled). A set with
 * cards is never changed by the job (`subtreeCardCount`). A fill is skipped,
 * never thrown, when a team or league cascade is already running, so it can
 * never make starting Set Up fail.
 *
 * The season is judged on the SET (its own year and `features.season`), not
 * the brand's: a set on file has its own.
 *
 * The caller of `fillSetTeamFromNameOnce` is the one that knows the set has no
 * cards (a `linking` run means cards) and that the run is new.
 */

import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { leagueCascadeInFlight, writeSelectorOptionLeagues } from "./cardLeague";
import { teamDefaultOf } from "./lib/selectorTeams";
import { teamCascadeInFlight, writeSetLevelTeamDefault } from "./lib/setLevelTeamWrite";
import { findSetYearForSelectorOption } from "./lib/selectorAncestry";
import {
  SET_NAME_FILL_MAX_OPS,
  leaguesAreDefault,
  scopeOfBrand,
  teamFillForSetName,
  type BrandScope,
} from "./lib/setTeamFromName";

/**
 * Reads and writes charged for one fill's fixed work: the set's year walk is
 * counted as it runs, and the team patch, its cascade schedule and the league
 * write are charged at this flat rate when a team is written.
 */
const FILL_WRITE_OPS = 10;

/**
 * What `fillNewSetsTeamFromName` may spend in one run before it reschedules the
 * rest: under the ~900 line, with room for the job's own fixed work.
 */
export const SET_NAME_FILL_JOB_BUDGET = 800;

export async function fillSetTeamFromNameOnce(
  ctx: MutationCtx,
  set: Doc<"selectorOptions">,
  now: number,
): Promise<{ ops: number }> {
  if (teamDefaultOf(set).kind !== "unset") return { ops: 0 };
  if (teamCascadeInFlight(set, now)) return { ops: 0 };
  const brand = set.parentId ? await ctx.db.get(set.parentId) : null;
  if (!brand) return { ops: 1 };
  let ops = 1;
  const { scope: brandScope, reads } = await scopeOfBrand(ctx, brand);
  ops += reads;
  // The sport and the brand prefix are the brand's; the season is the set's.
  const counted = {
    db: {
      get: (id: Id<"selectorOptions">) => {
        ops += 1;
        return ctx.db.get(id);
      },
    },
  };
  const year = await findSetYearForSelectorOption(counted, set._id);
  const tokens = new Set<string>();
  if (year !== undefined) tokens.add(String(year));
  const season = set.features?.season?.trim();
  if (season) tokens.add(season);
  const scope: BrandScope = { ...brandScope, year, yearTokens: [...tokens] };
  // A setName row's leagues are its own: the walk stops there.
  const { fill, ops: nameOps } = await teamFillForSetName(ctx, scope, set.value, set.leagueIds);
  ops += nameOps;
  if (!fill || scope.sportId === undefined) return { ops };

  const writeLeague =
    fill.leagueId !== undefined &&
    !(set.leagueIds?.length === 1 && set.leagueIds[0] === fill.leagueId) &&
    (await leaguesAreDefault(ctx, scope.sportId, set.leagueIds));
  if (writeLeague && (await leagueCascadeInFlight(ctx, set, now))) return { ops };

  await writeSetLevelTeamDefault(ctx, set, { kind: "teams", teamIds: [fill.team._id] }, now);
  if (writeLeague && fill.leagueId) {
    await writeSelectorOptionLeagues(ctx, set._id, [fill.leagueId]);
  }
  return { ops: ops + FILL_WRITE_OPS };
}

/**
 * Hand the sets a creation site just made, that inherited no team, to the
 * fill job: ONE `runAfter(0)` per transaction, whatever the count. Call it once,
 * after the last insert. Nothing is scheduled for an empty list.
 */
export async function scheduleSetNameFill(
  ctx: MutationCtx,
  setIds: ReadonlyArray<Id<"selectorOptions">>,
): Promise<void> {
  if (setIds.length === 0) return;
  await ctx.scheduler.runAfter(0, internal.setUpTeamFill.fillNewSetsTeamFromName, {
    setIds: [...setIds],
  });
}

/**
 * NEO-859 — read each new set's name for a team (`fillSetTeamFromNameOnce`).
 * Works under `SET_NAME_FILL_JOB_BUDGET`; what it does not reach is rescheduled
 * as the next job, so nothing is dropped and a year sync's hundreds of sets
 * are a short chain. A row that is gone, is not a set, or has cards is skipped
 * (a set with cards is never changed); one that already has a team, No Team or
 * a running cascade is left by `fillSetTeamFromNameOnce` itself.
 */
export const fillNewSetsTeamFromName = internalMutation({
  args: { setIds: v.array(v.id("selectorOptions")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    let spent = 0;
    let reached = 0;
    for (const setId of args.setIds) {
      // Stop before a set that could pass the budget; one set always runs, so
      // the rescheduled job makes progress.
      if (
        reached > 0 &&
        spent + SET_NAME_FILL_MAX_OPS + FILL_WRITE_OPS + 20 > SET_NAME_FILL_JOB_BUDGET
      ) {
        break;
      }
      reached += 1;
      spent += 1;
      const set: Doc<"selectorOptions"> | null = await ctx.db.get(setId);
      if (!set || set.level !== "setName") continue;
      if ((set.subtreeCardCount ?? 0) > 0) continue;
      const { ops } = await fillSetTeamFromNameOnce(ctx, set, now);
      spent += ops;
    }
    const rest = args.setIds.slice(reached);
    if (rest.length > 0) await scheduleSetNameFill(ctx, rest);
    return null;
  },
});
