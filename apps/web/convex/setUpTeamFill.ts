/**
 * NEO-859 — the second half of "fill the whole-set team from the set's name":
 * a set already on file with no cards gets it once per Set Up run, when a run
 * starts on it (`setUp.ensureRunState`, the branch that makes a new run),
 * before the Attributes step. The creation half is `lib/setTeamFromName.bornSetTeamAndLeague`;
 * both read the name through the same `teamFillForSetName`.
 *
 * Child rows (the Base, existing inserts) may already exist by now, so the
 * team reaches them the way an operator's edit does: the same patch, stamp and
 * `cascadeSelectorOptionTeams` schedule (`lib/setLevelTeamWrite`). The league
 * goes through `cardLeague.writeSelectorOptionLeagues`, the operator's door.
 *
 * Never replaces what a person picked: the set's team default must be unset
 * (a team or No Team stays), and a league list that is not the sport's
 * default (`leaguesAreDefault`) stays (the team is still filled).
 *
 * The season is judged on the SET (its own year and `features.season`), not
 * the brand's: creation reads the brand's scope for a set that is not yet a row,
 * a set on file has its own. A fill is
 * skipped, never thrown, when a team or league cascade is already running, so
 * it can never make starting Set Up fail.
 *
 * The caller is the one that knows the set has no cards (a `linking` run
 * means cards) and that the run is new.
 */

import type { Doc } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { leagueCascadeInFlight, writeSelectorOptionLeagues } from "./cardLeague";
import { teamDefaultOf } from "./lib/selectorTeams";
import { teamCascadeInFlight, writeSetLevelTeamDefault } from "./lib/setLevelTeamWrite";
import { findSetYearForSelectorOption } from "./lib/selectorAncestry";
import {
  leaguesAreDefault,
  scopeOfBrand,
  teamFillForSetName,
  type BrandScope,
} from "./lib/setTeamFromName";

export async function fillSetTeamFromNameOnce(
  ctx: MutationCtx,
  set: Doc<"selectorOptions">,
  now: number,
): Promise<void> {
  if (teamDefaultOf(set).kind !== "unset") return;
  if (teamCascadeInFlight(set, now)) return;
  const brand = set.parentId ? await ctx.db.get(set.parentId) : null;
  if (!brand) return;
  const { scope: brandScope } = await scopeOfBrand(ctx, brand);
  // The sport and the brand prefix are the brand's; the season is the set's.
  const year = await findSetYearForSelectorOption(ctx, set._id);
  const tokens = new Set<string>();
  if (year !== undefined) tokens.add(String(year));
  const season = set.features?.season?.trim();
  if (season) tokens.add(season);
  const scope: BrandScope = { ...brandScope, year, yearTokens: [...tokens] };
  const { fill } = await teamFillForSetName(ctx, scope, set.value);
  if (!fill || scope.sportId === undefined) return;

  const writeLeague =
    fill.leagueId !== undefined &&
    !(set.leagueIds?.length === 1 && set.leagueIds[0] === fill.leagueId) &&
    (await leaguesAreDefault(ctx, scope.sportId, set.leagueIds));
  if (writeLeague && (await leagueCascadeInFlight(ctx, set, now))) return;

  await writeSetLevelTeamDefault(ctx, set, { kind: "teams", teamIds: [fill.team._id] }, now);
  if (writeLeague && fill.leagueId) {
    await writeSelectorOptionLeagues(ctx, set._id, [fill.leagueId]);
  }
}
