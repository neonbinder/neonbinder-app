/**
 * NEO-859 — a set's whole-set team and league, read once from the set's own
 * name.
 *
 * Jason, 2026-12-16: a set whose name says a team ("2026 Choice Stockton
 * Ports") should start with that team as its set-level team, and the team's
 * league as its league, "and it would never replace one you picked by hand".
 * Jason, 2026-12-17: "Any one team in the name", and (about a brand that is
 * also a team's name) "No, brand words don't count", and "One-word alias
 * doesn't count."
 *
 * ## The rule
 *
 * Fill when EXACTLY ONE NB team of the set's sport that played the set's
 * season has its full name or an alias appearing anywhere in the set's name,
 * as whole words. A run of ONE word counts only as a team's own full name
 * ("Athletics", a team with no location): a one-word alias ("Pacific" for the
 * Pacific Tigers, "Northwest", "LSU") is not a candidate at all, so it neither
 * fills nor counts toward "two teams". Aliases of two or more words count. Two teams, or none, fill nothing. The set's name is never
 * changed and nothing is taken off it, with one exception: words lying wholly
 * inside the BRAND's own leading name (the brand row's `setNamePrefix`, after
 * the set's year when the name leads with it) never pick a team, so a brand
 * that is also a team's alias ("1998 Pacific Crown Royale", the Pacific
 * Tigers) does not. Every other word counts, the year included as an ordinary
 * word.
 *
 * How it reads: the name is split into words (`nameTokens`, a comma ends a
 * word, a hyphen does not) and every contiguous run of words is looked up with
 * the same exact name-and-alias lookup everything else uses
 * (`findTeamsByFullName`). Runs are read longest first, and a run lying inside
 * a longer run that named any NB team (any era) is not counted: the most
 * specific match wins (NEO-590, `lib/titleSport.ts`), so "Florida" and
 * "Seminoles" inside "Florida State Seminoles" are the one team. Runs that
 * overlap without nesting both count. The distinct team rows that played the
 * season (`teamsActiveInYear`, the strict rule `resolveTeamForSetYear` applies
 * without `allowPastEra`; an undated row is not excluded) are counted by id:
 * the same team by its name and by an alias is one. NEO-991: where one run
 * names several teams and the set's league holds exactly one of them
 * (`pickTeamInLeague`), only that one is counted; a set with no league counts
 * them all, so it fills nothing.
 *
 * ## Bounds (each means "no fill", never a guess)
 *
 * More than `SET_NAME_MAX_TOKENS` words: nothing is read. A run that returns
 * `TEAM_ERA_SCAN_LIMIT` rows (the window is full, so a team may be cut off):
 * stop. More than `SET_NAME_FILL_MAX_OPS` reads for one set: stop.
 *
 * ## What it is not
 *
 * A starting value, read once. Nothing stores the name's reading, nothing
 * depends on it afterwards (product invariant 9), and it is keyed on no brand
 * or set name (invariant 10): the brand is found by the brand row's own
 * `setNamePrefix`, never by a literal. A team or No Team the parent already
 * hands down is kept and nothing is read.
 *
 * ## When it runs, and what it costs (read this before adding a caller)
 *
 * NOT inside the creation transactions. A run is two indexed reads plus a
 * `db.get` per alias hit, and a name has up to 78 runs, so a read at the
 * insert would blow the store budgets of a year sync. A creation site calls
 * `bornSetTeamAndLeague`, which keeps only the inherited team and the default
 * league, and hands the ids of the sets that inherited nothing to
 * `setUpTeamFill.scheduleSetNameFill`; one scheduled job reads their names
 * (`fillNewSetsTeamFromName`), through the same `fillSetTeamFromNameOnce` the
 * first Set Up of a set on file uses. A per-transaction memo means a run read
 * for one set (the year, the brand's words) is free for the next. `ops`
 * reports the reads one call spent (an upper bound: 2 per run read plus the
 * rows it returned, plus one for a league), so the job charges its budget.
 */

import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { pickTeamInLeague, teamsActiveInYear } from "../../lib/teams/team-era";
import { findDefaultLeagueId, bornSetLeagueIds } from "../leagues";
import { matchesBrandPrefix } from "../selectorSyncMatch";
import { nameTokens, normalizeEntityName } from "./entityNearMatch";
import { findSetYearForSelectorOption } from "./selectorAncestry";
import { sportOfSelectorOption } from "./selectorLeagues";
import { inheritedTeamDefault } from "./selectorTeams";
import { TEAM_ERA_SCAN_LIMIT, findTeamsByExactName, findTeamsByFullName } from "./teamRow";

/** A set name with more words than this is not read (no fill). */
export const SET_NAME_MAX_TOKENS = 12;

/** More reads than this for one set's name and the read stops (no fill). */
export const SET_NAME_FILL_MAX_OPS = 256;

/** What every set under one brand shares: where to look, and the brand's own words. */
export type BrandScope = {
  sportId: Id<"selectorOptions"> | undefined;
  /** The set's own year; undefined when none can be read. */
  year: number | undefined;
  /**
   * Spellings of that year a name may lead with ("2026", "2023-24"). Used only
   * to find where the brand's words start; the year is still read as a word.
   */
  yearTokens: string[];
  /** The brand's own set-name prefix; undefined for a row with no brand words. */
  prefix: string | undefined;
};

/**
 * The brand's own leading name: the row's `setNamePrefix`, and nothing else. An
 * absent or blank prefix means no brand words (schema.ts `setNamePrefix`:
 * absent buckets nothing and nothing falls back to `value`;
 * `selectorSyncMatch.matchesBrandPrefix` matches nothing for an empty one). A
 * row flagged `isBrandUnknown` is the marketplace's all-brands option carried
 * as a row, not a brand: it has none either.
 */
export function brandPrefixOf(brand: Doc<"selectorOptions">): string | undefined {
  if (brand.metadata?.isBrandUnknown) return undefined;
  const prefix = brand.metadata?.setNamePrefix?.trim();
  return prefix ? prefix : undefined;
}

/** A name's words: a comma always ends a word (as `titleSport.wordsOfBounded`). */
function setNameTokens(name: string): string[] {
  return nameTokens(name.replace(/,/g, " "));
}

/** One contiguous run of a name's words: `[from, to)` indexes and the words joined. */
export type NameSpan = { from: number; to: number; text: string };

/**
 * Every contiguous run of the name's words, longest first (left to right among
 * equals). Pure. Null when the name has more than `SET_NAME_MAX_TOKENS` words.
 */
export function setNameSpans(name: string): NameSpan[] | null {
  const tokens = setNameTokens(name);
  if (tokens.length > SET_NAME_MAX_TOKENS) return null;
  const spans: NameSpan[] = [];
  for (let length = tokens.length; length >= 1; length -= 1) {
    for (let from = 0; from + length <= tokens.length; from += 1) {
      spans.push({ from, to: from + length, text: tokens.slice(from, from + length).join(" ") });
    }
  }
  return spans;
}

/**
 * Which of the name's words are the brand's own leading name, as `[from, to)`
 * word indexes, or null. The brand's words are the row's prefix, whole-word and
 * case-insensitive (`matchesBrandPrefix`, as everywhere else), at the start of
 * the name or right after the set's own year when the name leads with it (a
 * name is stored "2026 Choice Stockton Ports"). Pure.
 */
export function leadingBrandRange(
  name: string,
  yearTokens: ReadonlyArray<string>,
  prefix: string | undefined,
): { from: number; to: number } | null {
  if (!prefix) return null;
  let rest = name.trim();
  let from = 0;
  const lead = /^(\S+)\s+([\s\S]*)$/.exec(rest);
  if (lead && yearTokens.some((token) => token.toLowerCase() === lead[1].toLowerCase())) {
    rest = lead[2].trim();
    from = setNameTokens(lead[1]).length;
  }
  if (!matchesBrandPrefix(rest, prefix)) return null;
  return { from, to: from + setNameTokens(prefix).length };
}

type ScopeMemo = Map<string, Promise<{ scope: BrandScope; reads: number }>>;
const scopeMemo = new WeakMap<object, ScopeMemo>();

/**
 * One brand's scope, memoised per brand for the whole transaction (keyed on
 * `ctx.db`) so a job filling hundreds of sets under it walks to the year and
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

type SpanMemo = Map<string, Doc<"teams">[]>;
const spanMemo = new WeakMap<object, SpanMemo>();

/**
 * The rows one run of words names, memoised per sport and key for the whole
 * transaction (keyed on `ctx.db`). `ops` is what THIS call spent, 0 on a hit.
 *
 * `single` is a run of ONE word. Jason, 2026-12-17: "One-word alias doesn't
 * count." A one-word run names a team only by the team row's OWN full name
 * (the name leg, `findTeamsByExactName`), never by an alias, so the alias leg
 * is not read for it. A run of two or more words is read as always (name and
 * alias). `ops` stays the module note's upper bound (2 plus the rows) for both.
 */
async function readSpan(
  ctx: QueryCtx | MutationCtx,
  sportId: Id<"selectorOptions">,
  text: string,
  single: boolean,
): Promise<{ rows: Doc<"teams">[]; ops: number }> {
  let memo = spanMemo.get(ctx.db);
  if (!memo) {
    memo = new Map();
    spanMemo.set(ctx.db, memo);
  }
  const key = `${sportId}|${single ? "name" : "any"}|${normalizeEntityName(text)}`;
  const held = memo.get(key);
  if (held) return { rows: held, ops: 0 };
  const rows = single
    ? await findTeamsByExactName(ctx, sportId, text)
    : await findTeamsByFullName(ctx, sportId, text);
  memo.set(key, rows);
  // The name read, the alias read, and a `get` per team the alias leg resolved.
  return { rows, ops: 2 + rows.length };
}

/** The team a set's name says, and that team's league when it is usable. */
export type SetTeamFill = {
  team: Doc<"teams">;
  /** The team's league, only when it exists and is in the set's sport. */
  leagueId: Id<"leagues"> | undefined;
};

/**
 * The team `setName` names under `scope`, or null. `ops` is the reads spent
 * (see the module note). Reads the runs longest first; one inside a longer run
 * that named a team is not read or counted; the distinct rows that played the
 * season are counted by id, and exactly one fills. `setLeagueIds` are the
 * leagues on the set itself (NEO-991, the module note).
 */
export async function teamFillForSetName(
  ctx: QueryCtx | MutationCtx,
  scope: BrandScope,
  setName: string,
  setLeagueIds?: ReadonlyArray<Id<"leagues">>,
): Promise<{ fill: SetTeamFill | null; ops: number }> {
  if (scope.sportId === undefined || scope.year === undefined) return { fill: null, ops: 0 };
  const spans = setNameSpans(setName);
  if (!spans) return { fill: null, ops: 0 };
  const brand = leadingBrandRange(setName, scope.yearTokens, scope.prefix);
  let ops = 0;
  const named: NameSpan[] = [];
  const counted = new Map<string, Doc<"teams">>();
  const leagues = new Set<string>(setLeagueIds ?? []);
  for (const span of spans) {
    // The brand's own words never pick a team.
    if (brand && span.from >= brand.from && span.to <= brand.to) continue;
    // The most specific match wins: inside a longer run that named a team.
    if (named.some((outer) => outer.from <= span.from && span.to <= outer.to)) continue;
    const read = await readSpan(ctx, scope.sportId, span.text, span.to - span.from === 1);
    ops += read.ops;
    if (ops > SET_NAME_FILL_MAX_OPS) return { fill: null, ops };
    // A full window may have cut a team off: never decide on it.
    if (read.rows.length >= TEAM_ERA_SCAN_LIMIT) return { fill: null, ops };
    if (read.rows.length === 0) continue;
    named.push(span);
    // NEO-991: the set's league may say which of one run's teams is meant.
    const inLeague = pickTeamInLeague(read.rows, scope.year, leagues);
    // STRICT: no `allowPastEra`. Only teams that played the season count.
    for (const row of inLeague ? [inLeague] : teamsActiveInYear(read.rows, scope.year)) {
      counted.set(row._id, row);
    }
    // Counted rows only grow, so two can never become one.
    if (counted.size > 1) return { fill: null, ops };
  }
  const [team] = [...counted.values()];
  if (counted.size !== 1 || !team) return { fill: null, ops };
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
  /**
   * True when the parent handed down no team or No Team, so the set's name is
   * still to be read: the creation site passes the new row's id to
   * `setUpTeamFill.scheduleSetNameFill`.
   */
  readName: boolean;
};

/**
 * NEO-859 — the team and league fields a NEW `setName` row under `parent` (its
 * brand) is born with. The ONE function every set-creation site calls
 * (`storeSelectorOptions`, `addCustomSelectorOption`, `storeReconciledOptions`,
 * `insertSetWithBaseFromSl`), so the four cannot drift.
 *
 *  - a team or No Team the parent already hands down is kept, and the name is
 *    never read (`readName: false`);
 *  - otherwise the set is born with the sport's default league and no team, and
 *    `readName: true` tells the site to schedule the name's reading
 *    (`setUpTeamFill.scheduleSetNameFill`; see the module note for why it is
 *    not read here).
 *
 * The league default is `leagues.bornSetLeagueIds` as it always was.
 */
export async function bornSetTeamAndLeague(
  ctx: MutationCtx,
  parent: Doc<"selectorOptions">,
): Promise<BornSet> {
  const inherited = inheritedTeamDefault(parent);
  const leagueIds = await bornSetLeagueIds(ctx, parent._id);
  return {
    teamDefault: inherited,
    leagueIds,
    readName: Object.keys(inherited).length === 0,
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
