/**
 * NEO-859 — a set's whole-set team and league, read once from the set's own
 * name.
 *
 * Jason, 2026-12-16: a set whose name is exactly one team ("2026 Choice
 * Stockton Ports") should start with that team as its set-level team, and
 * the team's league as its league, "and it would never replace one you picked
 * by hand". New sets get it when they are created; a set already on file with
 * no cards gets it once, when Set Up first starts on it
 * (`setUpTeamFill.fillSetTeamFromNameOnce`); a set with cards is never changed.
 *
 * ## The rule
 *
 * Take the set's NB name and drop its year and its brand. If what is left,
 * WHOLE, is exactly one NB team of the set's sport that played that season,
 * the set's team is that team, and (only then) its league is that team's
 * league, in place of the sport's default. Part of the name being a team
 * ("Reading Fightin Phils Promos"), two teams fitting, no usable year, or a
 * team that was not active that season: nothing is filled and nothing is
 * guessed.
 *
 * "Played that season" is STRICT: `resolveTeamForSetYear` without
 * `allowPastEra`, so a team that folded before the season is not the answer
 * (a retro card may show a team's past, a set named after a team means that
 * season's team). An undated team row is not excluded (house rule, see
 * `lib/teams/team-era.ts`).
 *
 * ## What it is not
 *
 * A starting value, read once. Nothing stores the name's reading, nothing
 * depends on it afterwards (product invariant 9), and it is keyed on no brand
 * or set name (invariant 10): the brand is stripped by the brand row's own
 * `setNamePrefix`, never by a literal. A team or No Team the parent already
 * hands down is kept and nothing is looked up.
 *
 * ## Cost (read this before adding a caller)
 *
 * One lookup is the name-index read plus the alias-index read (2 ops) plus one
 * `db.get` per team the alias leg resolves, plus one `db.get` for the team's
 * league when a team is filled. A brand's scope (sport, year: a few `get`s) is
 * read once per transaction and shared by every set minted under it. `ops` reports that
 * count (an upper bound, barring stale alias rows that resolve to no team: 2 +
 * the candidates found) so a caller that has a
 * budget charges it instead of pretending the lookup is free. A name that
 * leaves nothing behind (or a brand with no usable year) reads nothing.
 */

import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { findDefaultLeagueId, bornSetLeagueIds } from "../leagues";
import { matchesBrandPrefix, stripMatchedBrandPrefix } from "../selectorSyncMatch";
import { findSetYearForSelectorOption } from "./selectorAncestry";
import { sportOfSelectorOption } from "./selectorLeagues";
import { inheritedTeamDefault } from "./selectorTeams";
import { resolveTeamForSetYear } from "./teamRow";

/** What every set under one brand shares: where to look, and what to strip. */
export type BrandScope = {
  sportId: Id<"selectorOptions"> | undefined;
  /** The set's own year; undefined when none can be read. */
  year: number | undefined;
  /** Spellings of that year a name may lead with ("2026", "2023-24"). */
  yearTokens: string[];
  /** The brand's own set-name prefix; undefined for a row with no brand to strip. */
  prefix: string | undefined;
};

/**
 * The brand a name is read against: the row's `setNamePrefix`, and nothing
 * else. An absent or blank prefix means no brand to strip (schema.ts
 * `setNamePrefix`: absent buckets nothing and nothing falls back to `value`;
 * `selectorSyncMatch.matchesBrandPrefix` matches nothing for an empty one). A
 * row flagged `isBrandUnknown` is the marketplace's all-brands option carried
 * as a row, not a brand: it has none either.
 */
export function brandPrefixOf(brand: Doc<"selectorOptions">): string | undefined {
  if (brand.metadata?.isBrandUnknown) return undefined;
  const prefix = brand.metadata?.setNamePrefix?.trim();
  return prefix ? prefix : undefined;
}

/**
 * The set's name with its year and its brand taken off, trimmed. Pure.
 *
 * The year comes off only as the LEADING whole token and only when it is the
 * set's own year (`yearTokens`); the brand comes off as `stripMatchedBrandPrefix`
 * does everywhere else (whole word, case-insensitive). A name stored
 * without a year or a brand is returned as it is. A name that is only its
 * brand (with or without the year), or only the year, has nothing left: "".
 * (`stripMatchedBrandPrefix` itself never strips to nothing and hands the brand
 * back, which could match a team of that name by alias, so it is caught here.)
 */
export function teamTextOfSetName(
  name: string,
  yearTokens: ReadonlyArray<string>,
  prefix: string | undefined,
): string {
  let rest = name.trim();
  const lead = /^(\S+)\s+([\s\S]*)$/.exec(rest);
  if (lead && yearTokens.some((token) => token.toLowerCase() === lead[1].toLowerCase())) {
    rest = lead[2].trim();
  }
  if (rest.length === 0) return "";
  if (yearTokens.some((token) => token.toLowerCase() === rest.toLowerCase())) return "";
  if (prefix && matchesBrandPrefix(rest, prefix)) {
    const stripped = stripMatchedBrandPrefix(rest, prefix);
    // Unchanged means the prefix was the whole name (or only separators followed it).
    if (stripped === rest) return "";
    rest = stripped;
  }
  return rest.trim();
}

type ScopeMemo = Map<string, Promise<{ scope: BrandScope; reads: number }>>;
const scopeMemo = new WeakMap<object, ScopeMemo>();

/**
 * One brand's scope, memoised per brand for the whole transaction (keyed on
 * `ctx.db`) so a sync minting hundreds of sets under it walks to the year and
 * sport once. `reads` is what THIS call spent, counted as the walks run (a
 * `get` per row up the tree: a few), 0 on a memo hit.
 */
export async function scopeOfBrand(
  ctx: QueryCtx,
  brand: Doc<"selectorOptions">,
): Promise<{ scope: BrandScope; reads: number }> {
  let memo = scopeMemo.get(ctx.db);
  if (!memo) {
    memo = new Map();
    scopeMemo.set(ctx.db, memo);
  }
  const held = memo.get(brand._id);
  if (held) return { scope: (await held).scope, reads: 0 };
  const pending = (async () => {
    let reads = 0;
    const counted = {
      db: {
        get: (id: Id<"selectorOptions">) => {
          reads += 1;
          return ctx.db.get(id);
        },
      },
    };
    const sportId = await sportOfSelectorOption(counted, brand._id);
    const year = await findSetYearForSelectorOption(counted, brand._id);
    const tokens = new Set<string>();
    if (year !== undefined) tokens.add(String(year));
    const season = brand.features?.season?.trim();
    if (season) tokens.add(season);
    const scope: BrandScope = {
      sportId,
      year,
      yearTokens: [...tokens],
      prefix: brandPrefixOf(brand),
    };
    return { scope, reads };
  })();
  memo.set(brand._id, pending);
  return await pending;
}

/** The team a set's name says, and that team's league when it is usable. */
export type SetTeamFill = {
  team: Doc<"teams">;
  /** The team's league, only when it exists and is in the set's sport. */
  leagueId: Id<"leagues"> | undefined;
};

/**
 * The team `setName` names under `scope`, or null. `ops` is the reads spent
 * (see the module note).
 */
export async function teamFillForSetName(
  ctx: QueryCtx | MutationCtx,
  scope: BrandScope,
  setName: string,
): Promise<{ fill: SetTeamFill | null; ops: number }> {
  if (scope.sportId === undefined || scope.year === undefined) return { fill: null, ops: 0 };
  const text = teamTextOfSetName(setName, scope.yearTokens, scope.prefix);
  if (text.length === 0) return { fill: null, ops: 0 };
  // STRICT: no `allowPastEra`. Exactly one team of the sport that played the
  // season, by its name or an alias, or nothing.
  const { teamId, candidates } = await resolveTeamForSetYear(
    ctx,
    scope.sportId,
    text,
    scope.year,
  );
  let ops = 2 + candidates.length;
  const team = teamId ? candidates.find((row) => row._id === teamId) : undefined;
  if (!team) return { fill: null, ops };
  let leagueId: Id<"leagues"> | undefined;
  if (team.leagueId) {
    // The league writers refuse a league of another sport; a fill must never
    // be the thing that makes a write fail, so a stray one is left out.
    const league = await ctx.db.get(team.leagueId);
    ops += 1;
    if (league && league.sportId === scope.sportId) leagueId = league._id;
  }
  return { fill: { team, leagueId }, ops };
}

/** What a new set is born with. */
export type BornSet = {
  /** Spread into the insert: `{ teamIds }`, `{ noTeamDefault }` or `{}`. */
  teamDefault: ReturnType<typeof inheritedTeamDefault>;
  leagueIds: Array<Id<"leagues">> | undefined;
  /** Reads spent beyond the default league's own (see the module note). */
  ops: number;
};

/**
 * NEO-859 — the team and league fields a NEW `setName` row under `parent` (its
 * brand) is born with. The ONE function every set-creation site calls
 * (`storeSelectorOptions`, `addCustomSelectorOption`, `storeReconciledOptions`,
 * `insertSetWithBaseFromSl`), so the four cannot drift.
 *
 *  - a team or No Team the parent already hands down is kept and nothing is
 *    looked up;
 *  - otherwise the set's name is read (`teamFillForSetName`): a team found is
 *    the set's team and its league, when it has one, replaces the sport's
 *    default; no team, no change to either.
 *
 * The league default is `leagues.bornSetLeagueIds` as it always was.
 */
export async function bornSetTeamAndLeague(
  ctx: MutationCtx,
  parent: Doc<"selectorOptions">,
  setName: string,
): Promise<BornSet> {
  const inherited = inheritedTeamDefault(parent);
  const defaultLeagueIds = await bornSetLeagueIds(ctx, parent._id);
  if (Object.keys(inherited).length > 0) {
    return { teamDefault: inherited, leagueIds: defaultLeagueIds, ops: 0 };
  }
  const { scope, reads } = await scopeOfBrand(ctx, parent);
  const { fill, ops } = await teamFillForSetName(ctx, scope, setName);
  if (!fill) return { teamDefault: inherited, leagueIds: defaultLeagueIds, ops: reads + ops };
  return {
    teamDefault: { teamIds: [fill.team._id] },
    leagueIds: fill.leagueId ? [fill.leagueId] : defaultLeagueIds,
    ops: reads + ops,
  };
}

/**
 * Does `stored` count as the sport's DEFAULT league list, which a team's
 * league may replace? Only when it is exactly the sport's default
 * (`findDefaultLeagueId`), or empty in a sport that has no default league;
 * anything else is a hand pick and stays.
 */
export async function leaguesAreDefault(
  ctx: QueryCtx,
  sportId: Id<"selectorOptions">,
  stored: ReadonlyArray<Id<"leagues">> | undefined,
): Promise<boolean> {
  if (!stored || stored.length === 0) {
    // An empty list is the default only when the sport has none to hold; where
    // it has one, empty is how the set stands and it is left alone.
    return (await findDefaultLeagueId(ctx, sportId)) === undefined;
  }
  if (stored.length !== 1) return false;
  return (await findDefaultLeagueId(ctx, sportId)) === stored[0];
}
