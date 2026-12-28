/**
 * NEO-236 — the ONE place a team row's identity fields are derived.
 *
 * Every insert into `teams`, and every write that changes `name` or
 * `location`, goes through `teamRowFields` so the invariant
 *
 *     nameNormalized === normalizeTeamName(teamFullName(row))
 *
 * holds by construction rather than by discipline. A writer that computes
 * `nameNormalized` from `name` alone would silently split "San Diego Padres"
 * into a second row the moment the first one carries a location; the dedup
 * pin test (`convex/teams.dedupPin.test.ts`) greps for exactly that.
 *
 * Team creation takes Location + Name as separate inputs (Jason, 2026-09-05:
 * "We simply shouldn't allow for full string creation"). Automated paths —
 * checklist commit, the BSC team queue, Wikidata career teams — only LOOK UP
 * by the composed full name; they never insert.
 *
 * ## NEO-254 — the name alone is no longer an identity
 *
 * A sport may now hold SEVERAL rows under one name, told apart by their era:
 * identity is `(nameNormalized, sportId, yearsActive.from)`. There are two
 * Winnipeg Jets — 1972-1996, which became the Coyotes and then Utah, and 2011-,
 * the revived name on the old Atlanta Thrashers — and under the old key they
 * folded into one row, so a 1985 card and a 2015 card pointed at the same team.
 *
 * The consequence for this module is that a lookup by name returns a LIST.
 * `findTeamsByFullName` is that lookup; `resolveTeamForSetYear` is the place a
 * list becomes a single row for a stint or a bare year, and it does so only
 * when the year leaves exactly one candidate. NEO-602: for a name printed on a
 * CARD the place is `resolveCardTeamName`, which also lets the card's players
 * decide between eras (`pickCardTeam`). There is deliberately no helper here that
 * takes a name and hands back "the" team — that shape is what bound 1985 cards
 * to a 2011 franchise, and `convex/teams.dedupPin.test.ts` greps to keep it
 * from coming back.
 *
 * A "does this sport hold the name at all" helper was written alongside these
 * and then deleted unused: every caller that looked like it wanted one turned
 * out to need the YEAR too (the career-team staging loop narrows by the stint's
 * own start). Left out on purpose — an existence check that ignores the era is
 * the shape this ticket removed, and having one available invites its return.
 *
 * ## NEO-284 — a name is answered by the row's name OR one of its aliases
 *
 * `findTeamsByFullName` now UNIONS two legs: the primary-name index on
 * `teams` and the flat `teamAliases` index (see the schema note on that
 * table). An alias hit joins the candidate set on equal footing — it is not a
 * fallback and it does not outrank a primary hit — because everything
 * downstream branches on the SIZE of the set: one row links silently, several
 * is a question for a human, and the era narrowing runs over whatever is
 * here. A string that is row A's name and row B's alias is therefore two
 * candidates, and the wizard asks; the same rule `players.sameNamePlayers`
 * applies. The two legs are exported separately only for the loader
 * (`convex/bulkLoad.ts`), which has to report HOW a row matched.
 *
 * Pure apart from the `ctx.db` reads. Imports the
 * verbatim normaliser copy from `entityNearMatch` (parity with
 * `teams.normalizeTeamName` is asserted in `entityNearMatch.test.ts`) so this
 * module stays importable without dragging `teams.ts` and its `_generated`
 * graph into callers.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { teamFullName } from "../../lib/teams/team-name";
import { nameTokens, normalizeEntityName } from "./entityNearMatch";
import { placeTextOrNull, teamLocationIs } from "./placeTeam";
import { stintCountsForYear } from "./careerCoverage";
import {
  erasOverlap,
  inDifferentLeagues,
  pickCardTeam,
  pickTeamForYear,
  pickTeamInLeague,
  stintOverlapsEra,
  teamOptionLabel,
  teamOptionLabels,
  teamsActiveInYear,
  type CardTeamPick,
  type Stint,
  type TeamEra,
  type TeamEraPickOptions,
} from "../../lib/teams/team-era";

export type TeamIdentityInput = { name: string; location?: string | null };

export type TeamIdentityFields = {
  name: string;
  location?: string;
  nameNormalized: string;
};

/**
 * Trim both parts, drop an empty location, and derive the dedup key from the
 * COMPOSED full name. Throws on an empty name; callers surface their own
 * user-facing message before reaching here.
 */
export function teamRowFields(input: TeamIdentityInput): TeamIdentityFields {
  const name = input.name.trim().replace(/\s+/g, " ");
  if (name.length === 0) throw new Error("Team name cannot be empty");
  const location = input.location?.trim().replace(/\s+/g, " ") || undefined;
  const fields: TeamIdentityFields = {
    name,
    nameNormalized: normalizeEntityName(teamFullName({ name, location })),
  };
  if (location) fields.location = location;
  return fields;
}

/**
 * How many rows one name may resolve to before the read is cut short.
 *
 * A real franchise name has one era, occasionally two, and three would be
 * remarkable. The cap is not a paging boundary — it is the guard that stops a
 * bad import turning a per-card lookup into an unbounded scan. Deliberately
 * generous, because every consumer branches on none / one / several and a
 * truncated read that still said "several" would reach the same answer.
 */
export const TEAM_ERA_SCAN_LIMIT = 16;

/**
 * The rows whose PRIMARY name is `fullName` — the name leg on its own.
 *
 * Normalises the incoming full string (a marketplace payload, a Wikidata
 * label, an operator's typed text, or a composed Location + Name) and hits the
 * compound index. Never inserts.
 *
 * NEO-284: this was the whole of `findTeamsByFullName` before aliases; it is
 * exported because the NCAA/ABL loader reports whether a row matched on its
 * name or on an alias and so reads the two legs separately. Every OTHER caller
 * wants the union below — a lookup that sees only the name leg silently
 * re-parks every alias the operator has already taught the row.
 *
 * NEO-296: `limit` narrows the window; see `findTeamsByFullName`. One indexed
 * read either way — this leg is 1 system op whatever it returns.
 */
export async function findTeamsByExactName(
  ctx: QueryCtx | MutationCtx,
  sportId: Id<"selectorOptions">,
  fullName: string,
  limit: number = TEAM_ERA_SCAN_LIMIT,
): Promise<Doc<"teams">[]> {
  const nameNormalized = normalizeEntityName(fullName);
  if (nameNormalized.length === 0) return [];
  return await ctx.db
    .query("teams")
    .withIndex("by_name_normalized_and_sport_id", (q) =>
      q.eq("nameNormalized", nameNormalized).eq("sportId", sportId),
    )
    .take(Math.min(limit, TEAM_ERA_SCAN_LIMIT));
}

/**
 * NEO-284 — the rows that hold `fullName` as an ALIAS. The alias leg on its own.
 *
 * One indexed read of the flat `teamAliases` table under the same
 * token-sorted key the name leg uses, then a `db.get` per hit. A side row whose
 * team is gone, or whose team's `sportId` no longer agrees, is stale index
 * residue rather than a candidate: it cannot be cleaned up from a query
 * context, and leaving it out is the whole of the correction a reader needs
 * (the same rule `players.sameNamePlayers` applies to `playerAliases`).
 *
 * Capped at `TEAM_ERA_SCAN_LIMIT` like the name leg, and for the same reason:
 * every consumer branches on none / one / several.
 *
 * NEO-296: this is the leg with the fan-out. The indexed read is one system op
 * whatever it returns; the `db.get` per holder is the cost, so `limit` bounds
 * the GETS. See `findTeamsByFullName` for when a caller narrows it.
 */
export async function findTeamsByAlias(
  ctx: QueryCtx | MutationCtx,
  sportId: Id<"selectorOptions">,
  fullName: string,
  limit: number = TEAM_ERA_SCAN_LIMIT,
): Promise<Doc<"teams">[]> {
  const aliasNormalized = normalizeEntityName(fullName);
  if (aliasNormalized.length === 0) return [];
  const aliasRows = await ctx.db
    .query("teamAliases")
    .withIndex("by_alias_normalized_and_sport_id", (q) =>
      q.eq("aliasNormalized", aliasNormalized).eq("sportId", sportId),
    )
    .take(TEAM_ERA_SCAN_LIMIT);
  const out: Doc<"teams">[] = [];
  const seen = new Set<string>();
  for (const row of aliasRows) {
    // NEO-296: `limit` bounds the `db.get`s, which is where this leg's cost
    // is — the indexed read above is ONE system op whatever it returns. The
    // dedup below happens BEFORE the get, so a duplicate side row can never
    // consume part of the budget and hide a second holder behind itself.
    if (out.length >= limit) break;
    // Two side rows for one team under one key cannot be written by
    // `syncTeamAliases`, but a reader that trusted that would double-count a
    // legacy row, and double-counting is exactly what turns "one" into "ask".
    if (seen.has(row.teamId)) continue;
    seen.add(row.teamId);
    const team = await ctx.db.get(row.teamId);
    if (team && team.sportId === sportId) out.push(team);
  }
  return out;
}

/**
 * NEO-358 — the teams whose alias key STARTS WITH the typed text's key (exact
 * matches included), across every sport, for the collector's team
 * suggestions. A read beside `findTeamsByAlias`, the one other module allowed
 * to query `teamAliases` (`teams.aliasIndexPin.test.ts`). `limit` bounds the
 * `db.get`s; side rows are deduped before the get.
 */
export async function findTeamsByAliasPrefix(
  ctx: Pick<QueryCtx, "db">,
  text: string,
  limit: number,
): Promise<Doc<"teams">[]> {
  const keyPrefix = normalizeEntityName(text);
  if (keyPrefix.length === 0) return [];
  const aliasRows = await ctx.db
    .query("teamAliases")
    .withIndex("by_alias_normalized_and_sport_id", (q) =>
      q.gte("aliasNormalized", keyPrefix).lt("aliasNormalized", `${keyPrefix}\uffff`),
    )
    .take(limit * 2);
  const out: Doc<"teams">[] = [];
  const seen = new Set<string>();
  for (const row of aliasRows) {
    if (out.length >= limit) break;
    if (seen.has(row.teamId)) continue;
    seen.add(row.teamId);
    const team = await ctx.db.get(row.teamId);
    if (team) out.push(team);
  }
  return out;
}

/**
 * Every row this sport holds under `fullName` — the identity lookup all paths
 * share.
 *
 * Returns a LIST, and that is the NEO-254 change. Before it, this took the
 * `.first()` row and handed it back as "the team", which is exactly how a 1985
 * Winnipeg Jets card came to point at the franchise that started in 2011. A
 * caller that wants one row must say which year it is asking about — see
 * `resolveTeamForSetYear`.
 *
 * NEO-284: the UNION of the name leg and the alias leg, deduped by `_id` (a
 * row whose alias and primary name both normalise to the query is one
 * candidate, not two — the writer drops an own-name alias, so this is belt
 * and braces against a legacy row) and capped at `TEAM_ERA_SCAN_LIMIT`.
 * Alias hits are not ranked below name hits: the consumers of this list count
 * it, and an alias that quietly won would skip the exactly-one guard that
 * keeps a shared string from binding a card to the wrong row. See the module
 * header. Never inserts.
 *
 * ── NEO-296: `limit`, for a caller that only needs to COUNT to two ──────────
 *
 * Convex charges one system op per call, so one of these lookups is 1 op for
 * the name leg, 1 for the alias leg, and one `db.get` per holder the alias leg
 * resolves — up to 18 with the default window. A caller that loops this over a
 * list pays that per entry, which is how `teams.resolveNames` reached ~1,152
 * ops for one player's career teams.
 *
 * A consumer that only branches on none / one / several does not need 16
 * candidates to reach its answer; it needs two. `limit` is that window, and at
 * 2 the lookup is at most 4 ops with no change to what any such consumer
 * concludes — "several" is settled by the second row, exactly as
 * `TEAM_ERA_SCAN_LIMIT`'s own note says.
 *
 * It is NOT for a caller that shows the candidates: a review panel listing
 * eras, `resolveTeamForSetYear`, `nearMatches` and the loaders all take the
 * default and must keep taking it. Narrowing the window there would shrink the
 * list an operator is choosing from. The default is unchanged, so every
 * existing caller reads exactly what it read before.
 */
export async function findTeamsByFullName(
  ctx: QueryCtx | MutationCtx,
  sportId: Id<"selectorOptions">,
  fullName: string,
  limit: number = TEAM_ERA_SCAN_LIMIT,
): Promise<Doc<"teams">[]> {
  const window = Math.min(limit, TEAM_ERA_SCAN_LIMIT);
  const byName = await findTeamsByExactName(ctx, sportId, fullName, window);
  if (byName.length >= window) return byName;
  const byAlias = await findTeamsByAlias(ctx, sportId, fullName, window);
  if (byAlias.length === 0) return byName;
  const seen = new Set<string>(byName.map((row) => row._id));
  const merged = [...byName];
  for (const row of byAlias) {
    if (merged.length >= window) break;
    if (seen.has(row._id)) continue;
    seen.add(row._id);
    merged.push(row);
  }
  return merged;
}

/** What resolving a card's team name concluded. */
export type TeamNameResolution = {
  /**
   * The one row this card means, or null when a human has to decide. Null
   * covers both "we hold no such team" and "we hold several and the year did
   * not separate them"; `candidates` tells them apart.
   */
  teamId: Id<"teams"> | null;
  /**
   * Every row under the name, unnarrowed — what a review panel lists so the
   * operator can pick an era. Empty when the name is genuinely unknown.
   */
  candidates: Doc<"teams">[];
};

/** NEO-991 — how a choice list names a league: its short form, else its name. */
export function leagueLabel(league: { name: string; abbreviation?: string }): string {
  return league.abbreviation ?? league.name;
}

/** NEO-991 — each row's league label; a row with no league is left out. */
export async function leagueNamesOf(
  ctx: QueryCtx | MutationCtx,
  rows: readonly Doc<"teams">[],
): Promise<Map<Id<"teams">, string>> {
  const out = new Map<Id<"teams">, string>();
  for (const row of rows) {
    if (!row.leagueId) continue;
    const league = await ctx.db.get(row.leagueId);
    if (league) out.set(row._id, leagueLabel(league));
  }
  return out;
}

/**
 * NEO-991 — one label per row of a list of choices, in order: the full name,
 * the years where the caller shows them, and the league where two rows would
 * otherwise read the same (`teamOptionLabels`). Leagues are read only then.
 */
export async function teamChoiceLabels(
  ctx: QueryCtx | MutationCtx,
  rows: readonly Doc<"teams">[],
  { years }: { years: boolean },
): Promise<string[]> {
  const choices = rows.map((row) => ({
    name: teamFullName(row),
    yearsActive: years ? row.yearsActive : undefined,
  }));
  const plain = choices.map((c) => teamOptionLabel(c.name, c.yearsActive));
  const leagues = await leagueNamesOf(
    ctx,
    rows.filter((_, i) => plain.indexOf(plain[i]) !== plain.lastIndexOf(plain[i])),
  );
  return teamOptionLabels(
    choices.map((c, i) => ({ ...c, league: leagues.get(rows[i]._id) })),
  );
}

/**
 * NEO-991 — the set's league ids, for a printed name that several rows answer
 * to. Lazy: read only when two or more of them survive the set year.
 */
export type SetLeagueLoader = () => Promise<ReadonlySet<string>>;

/**
 * NEO-991 — `pickTeamInLeague`, loading the set's leagues only when it can
 * matter. A full read may have cut a team off, so the league never decides it.
 */
async function pickBySetLeague(
  candidates: readonly Doc<"teams">[],
  setYear: number | undefined,
  loadLeagueIds: SetLeagueLoader | undefined,
): Promise<Doc<"teams"> | null> {
  if (!loadLeagueIds || candidates.length >= TEAM_ERA_SCAN_LIMIT) return null;
  if (teamsActiveInYear(candidates, setYear).length < 2) return null;
  return pickTeamInLeague(candidates, setYear, await loadLeagueIds());
}

/**
 * NEO-254 — the ONE place a team name off a card or a career stint becomes a
 * team id.
 *
 * The team counterpart of `players.narrowSameNamePlayersByCardYear`, and it
 * follows the same rules for the same reasons:
 *
 * 1. **One row is the row — a card can show a team's past, never its
 *    future.** Jason, 2026-09-25 (NEO-307): "a card can show a team's past,
 *    never its future." A single match used never to be a question, and for an
 *    UNDATED row it still is not: unknown years cannot contradict anything.
 *    A lone dated row answers for every year its era covers — and, for a CARD
 *    caller that passes `{ allowPastEra: true }`, every year after it ended:
 *    a 2026 Donruss Brooklyn Dodgers card is a retro card of the 1911–1957
 *    row, and refusing it raised a New Team step for a team we already hold.
 *    What a lone row never answers for is a year BEFORE its era began: a row
 *    dated 2011- is positive evidence that a 1985 card does NOT mean it, so
 *    that returns `null` with itself as the candidate — we hold a Winnipeg
 *    Jets, it is not this one, and a human decides whether the other era needs
 *    creating. The past-era link is logged as `team_linked_past_era`.
 *
 *    The allowance is opt-in because this function also answers for career
 *    STINTS, whose year is a season the player actually played. Nobody plays
 *    for a team after it folds, so a 2015 "Winnipeg Jets" stint with only the
 *    1972–1996 row held must stay a question, not link to the wrong
 *    franchise. A caller passing a stint's year leaves `allowPastEra` off.
 *    The rule lives in `pickTeamForYear` (`lib/teams/team-era.ts`); callers
 *    choose the mode and never restate it.
 * 2. **No set year → nothing is narrowed.** The year is the evidence; with
 *    none, several rows stay several and the name goes to a human. Never the
 *    first row an index returned.
 * 3. **Survivors are the rows whose era covers the year**, and a row with NO
 *    era is never excluded — see `lib/teams/team-era.ts`. Unknown is not
 *    absent.
 * 4. **Exactly one survivor wins; anything else is review.** The product
 *    invariant's card-number rule (#7) applied to team names: never key logic
 *    on a value that is not unique without an exactly-one guard. Rule 1's
 *    past-era allowance does NOT reach this case: two closed eras both before
 *    the set year are two franchises a retro card could equally mean, and
 *    picking one is a guess.
 *
 * There is no team-name tie-breaker equivalent to the player narrowing's
 * "which team is printed on the card", because the team name IS the thing being
 * resolved. When the year cannot separate two eras, nothing else on the card
 * can either.
 */
export async function resolveTeamForSetYear(
  ctx: QueryCtx | MutationCtx,
  sportId: Id<"selectorOptions">,
  fullName: string,
  setYear: number | undefined,
  /**
   * NEO-307 — `{ allowPastEra: true }` ONLY when `setYear` is a card's set
   * year. Omitted for a career stint's year. See rule 1 above.
   *
   * NEO-991 — `setLeagueIds`, also for a card only: among several rows, the one
   * that alone is in the set's league (`pickTeamInLeague`).
   */
  options: TeamEraPickOptions & { setLeagueIds?: SetLeagueLoader } = {},
): Promise<TeamNameResolution> {
  const candidates = await findTeamsByFullName(ctx, sportId, fullName);
  if (candidates.length === 0) return { teamId: null, candidates };
  const inLeague = await pickBySetLeague(candidates, setYear, options.setLeagueIds);
  if (inLeague) return { teamId: inLeague._id, candidates };
  // Rules 1-4 — all of them in `pickTeamForYear`, which reads the eras and
  // nothing else. Running it over a single candidate rather than
  // short-circuiting is what makes a lone dated row obey its era: covered
  // links, past links only for a card caller, future never does.
  const pick = pickTeamForYear(candidates, setYear, options);
  if (pick?.pastEra) {
    /*
     * NEO-307 — the one link this function makes OUTSIDE a row's era, so it
     * is the one worth being able to find afterwards. Ids and years only: the
     * string that found the row came off a checklist, and the id is what an
     * operator looks up.
     */
    console.log(
      JSON.stringify({
        msg: "team_linked_past_era",
        sportId,
        teamId: pick.row._id,
        setYear,
        eraFrom: pick.row.yearsActive?.from,
        eraTo: pick.row.yearsActive?.to,
      }),
    );
  }
  return { teamId: pick ? pick.row._id : null, candidates };
}

/** How many `search_name` hits one place text reads. */
export const PLACE_TEAM_SEARCH_HITS = 32;

/**
 * NEO-591 — the sport's teams whose LOCATION is `x` ("Seattle"), from one
 * bounded `search_name` read.
 *
 * `saturated` is the guard of rule 8: a window that came back FULL may have cut
 * a further candidate off, so a caller that decides on a count must leave the
 * text alone when it is set. Rows are not narrowed by league; that is the
 * caller's.
 */
export async function findTeamsByLocation(
  ctx: QueryCtx | MutationCtx,
  sportId: Id<"selectorOptions">,
  x: string,
): Promise<{ rows: Doc<"teams">[]; saturated: boolean }> {
  const term = nameTokens(x).join(" ");
  if (!term) return { rows: [], saturated: false };
  const hits = await ctx.db
    .query("teams")
    .withSearchIndex("search_name", (q) => q.search("nameNormalized", term).eq("sportId", sportId))
    .take(PLACE_TEAM_SEARCH_HITS);
  return {
    rows: hits.filter((row) => teamLocationIs(row, x)),
    saturated: hits.length >= PLACE_TEAM_SEARCH_HITS,
  };
}

/** A `players.teamYears[]` entry as the pure era rules read it. */
function toStint(stint: { teamId: Id<"teams">; fromYear?: number; toYear?: number }): Stint {
  return {
    teamId: stint.teamId as string,
    ...(stint.fromYear !== undefined ? { fromYear: stint.fromYear } : {}),
    ...(stint.toYear !== undefined ? { toYear: stint.toYear } : {}),
  };
}

/** What `resolveCardTeamName` concluded: the row, and how it was reached. */
export type CardTeamResolution = TeamNameResolution & {
  /**
   * `"year"` — the set year settled it. `"players"` — the cards' players'
   * stints did. `"league"` (NEO-991) — the set's league did, before any player
   * was read. `null` exactly when `teamId` is null.
   */
  via: CardTeamPick<Doc<"teams">>["via"] | "league" | null;
  /**
   * Whether the set year alone lands on the row the players chose. `false`
   * when `teamId` is null.
   *
   * What a caller does with `via: "players"` and `agreesWithYear: false`
   * depends on whether an operator is looking:
   * - The review gate and the commit prelude link silently only when
   *   `via === "year"` or `agreesWithYear`. A players' answer that contradicts
   *   the year is shown as a decided row the operator can Change (the gate), or
   *   left unreviewed (the prelude); never linked quietly.
   * - Unattended per-card fills (`applyBscTeamResolution`,
   *   `backfillTeamToOnCardIds`) have no review row to show, and link the
   *   players' answer. The player's years decide (Jason, 2026-11-18); a card
   *   whose year disagrees with them is not ambiguous, it is a retro or a
   *   reprint of the player's own team.
   */
  agreesWithYear: boolean;
  /**
   * NEO-591 — true when `candidates` are the in-league teams LOCATED at a
   * printed place rather than the rows that answer to the text by name or
   * alias. Absent otherwise. Display-only for the review step's wording.
   */
  fromPlace?: true;
};

/**
 * NEO-591 — the in-league teams located at a printed place, or `[]` when the
 * text is not read as a place (`placeTextOrNull`), the location read came back
 * full (it may have cut a candidate off), or the set has no league. Teams of
 * other leagues never count, as at pairing. The league ids are loaded lazily.
 */
async function placeCandidates(
  ctx: QueryCtx | MutationCtx,
  sportId: Id<"selectorOptions">,
  raw: string,
  loadLeagueIds: () => Promise<ReadonlySet<string>>,
): Promise<Doc<"teams">[]> {
  const x = placeTextOrNull(raw);
  if (!x) return [];
  const { rows, saturated } = await findTeamsByLocation(ctx, sportId, x);
  if (saturated || rows.length === 0) return [];
  const leagues = await loadLeagueIds();
  return rows.filter((row) => row.leagueId !== undefined && leagues.has(row.leagueId));
}

/**
 * NEO-602 — the ONE place a team name printed on a CARD becomes a team id.
 *
 * `resolveTeamForSetYear` reads only the set's year, which cannot tell
 * "Oakland Athletics" the 1968–2024 franchise from the 2025– Athletics that
 * carries it as an alias. This reads the cards' PLAYERS too: `cardPlayerIds`
 * holds, per card printing the name, the NB players its names resolved to, and
 * a stint of theirs on one of the name's rows decides between them. The rule
 * itself is the pure `pickCardTeam` (`lib/teams/team-era.ts`); this wrapper
 * only loads what it needs — the name's rows, which of them the name reached
 * by alias alone, and the players' stints — and applies the same bounds as
 * `narrowTeamRowsByCardPlayers`.
 *
 * Stint callers (career teams) keep `resolveTeamForSetYear` without the card
 * allowance: nobody plays for a team after it folds, and a stint's own year is
 * not a card's.
 *
 * Reads no player unless the name has two or more rows and the caller handed
 * players. Past the bounds the players are not read at all and the year decides
 * (with the alias-vs-own-name guard): too common a name to sample is no reason
 * to ask about every set that prints it.
 */
export async function resolveCardTeamName(
  ctx: QueryCtx | MutationCtx,
  sportId: Id<"selectorOptions">,
  fullName: string,
  setYear: number | undefined,
  options: {
    cardPlayerIds?: ReadonlyArray<ReadonlyArray<Id<"players">>>;
    /**
     * The same evidence, loaded only when it can matter: called once, and only
     * when the name reaches two or more rows (one row is nobody's to choose
     * between). For a caller whose player ids cost reads to find. Undefined
     * means the caller has no player evidence; `cardPlayerIds` wins when both
     * are given.
     */
    loadCardPlayerIds?: () => Promise<
      ReadonlyArray<ReadonlyArray<Id<"players">>> | undefined
    >;
    /**
     * NEO-591 — the set's league ids, loaded only when needed (called once, and
     * only when no team answers to `fullName` by name or alias). Present, the
     * text may be a PLACE ("Seattle"): when TWO OR MORE in-league teams, of any
     * era, are located there, they are the candidates and the cards' players
     * decide (`pickCardTeam` with `playersMustDecide`: the year never chooses
     * between a place's eras). The rows come back as `candidates` either way,
     * so a caller that asks the operator can offer them. Fewer than two leave
     * the answer as it always was (a lone place is settled at pairing, by
     * `resolveChecklistPlaceTeams`). Absent, the name is read as a name only.
     */
    placeLeagueIds?: () => Promise<ReadonlySet<string>>;
    /**
     * NEO-591 — the place search's answer per normalised name, owned by the
     * caller. A caller that resolves the same name more than once in one
     * transaction (the commit prelude's create decision, then its resolve
     * phase) hands the SAME map each time, so a name searches at most once.
     * One map belongs to one league set (`placeLeagueIds` is fixed for the
     * call) and one sport, and the caller empties it when it writes a team,
     * since a new row can change who is located at a place.
     */
    placeCache?: Map<string, Promise<Doc<"teams">[]>>;
    /**
     * NEO-991 — when two or more rows answer to the name and exactly one of
     * them is in the set's league, that one is the answer, before any player is
     * read (`pickTeamInLeague`). Separate from `placeLeagueIds`, which also
     * switches the place reading on.
     */
    setLeagueIds?: SetLeagueLoader;
  } = {},
): Promise<CardTeamResolution> {
  let candidates = await findTeamsByFullName(ctx, sportId, fullName);
  let isPlace = false;
  if (candidates.length === 0 && options.placeLeagueIds) {
    const cache = options.placeCache;
    const cacheKey = normalizeEntityName(fullName);
    let search = cache?.get(cacheKey);
    if (!search) {
      search = placeCandidates(ctx, sportId, fullName, options.placeLeagueIds);
      cache?.set(cacheKey, search);
    }
    const atPlace = await search;
    if (atPlace.length >= 2) {
      candidates = atPlace;
      isPlace = true;
    }
  }
  if (candidates.length === 0) {
    return { teamId: null, candidates, via: null, agreesWithYear: false };
  }
  const inLeague = await pickBySetLeague(candidates, setYear, options.setLeagueIds);
  if (inLeague) {
    return { teamId: inLeague._id, candidates, via: "league", agreesWithYear: true };
  }
  const key = normalizeEntityName(fullName);
  // The name leg is `nameNormalized === key`; a row in the union that does not
  // satisfy it got in through an alias. A place's rows are no name's, alias or
  // not, so the alias-vs-own-name guard has nothing to say about them.
  const aliasOnlyIds = new Set<string>(
    isPlace
      ? []
      : candidates.filter((row) => row.nameNormalized !== key).map((row) => row._id as string),
  );

  let cards: Stint[][][] | undefined;
  const cardPlayerIds =
    options.cardPlayerIds ??
    (candidates.length >= 2 ? await options.loadCardPlayerIds?.() : undefined);
  if (
    candidates.length >= 2 &&
    cardPlayerIds &&
    cardPlayerIds.length > 0 &&
    cardPlayerIds.length <= CARD_PLAYER_TEAM_MAX_CARDS &&
    !cardPlayerIds.some((ids) => ids.length > CARD_PLAYER_TEAM_MAX_PLAYERS_PER_CARD)
  ) {
    const candidateIds = new Set<string>(candidates.map((row) => row._id as string));
    const stintsByPlayer = new Map<string, Stint[]>();
    cards = [];
    for (const ids of cardPlayerIds) {
      const players: Stint[][] = [];
      for (const playerId of ids) {
        const k = playerId as string;
        let stints = stintsByPlayer.get(k);
        if (!stints) {
          const player = await ctx.db.get(playerId);
          // NEO-574 — same rule as `narrowTeamRowsByCardPlayers`: a stint
          // that begins after the set's year cannot say which era a card shows.
          // NEO-738 — a managing stint counts like a playing one.
          stints = (player?.teamYears ?? [])
            .filter(
              (stint) =>
                candidateIds.has(stint.teamId as string) &&
                (setYear === undefined || stintCountsForYear(stint, setYear)),
            )
            .map(toStint);
          stintsByPlayer.set(k, stints);
        }
        players.push(stints);
      }
      cards.push(players);
    }
  }

  const pick = pickCardTeam(candidates, {
    setYear,
    aliasOnlyIds,
    ...(isPlace ? { playersMustDecide: true } : {}),
    ...(cards ? { cards } : {}),
  });
  const place = isPlace ? { fromPlace: true as const } : {};
  if (!pick) return { teamId: null, candidates, via: null, agreesWithYear: false, ...place };
  if (pick.via === "year" && candidates.length === 1) {
    const only = pickTeamForYear(candidates, setYear, { allowPastEra: true });
    if (only?.pastEra) {
      // Same breadcrumb as `resolveTeamForSetYear`: the one link made OUTSIDE
      // a row's era is the one worth finding afterwards.
      console.log(
        JSON.stringify({
          msg: "team_linked_past_era",
          sportId,
          teamId: pick.row._id,
          setYear,
          eraFrom: pick.row.yearsActive?.from,
          eraTo: pick.row.yearsActive?.to,
        }),
      );
    }
  }
  return {
    teamId: pick.row._id,
    candidates,
    via: pick.via,
    agreesWithYear: pick.agreesWithYear,
    ...place,
  };
}

/**
 * NEO-490 (2b) — the bounds on `narrowTeamRowsByCardPlayers`. A team name
 * printed on more than 16 cards, or a card carrying more than 4 players, is
 * not narrowed at all: past either the read stops being small, and a name that
 * common is better asked once than guessed from a sample. At the bounds the
 * helper reads at most 64 player documents.
 */
export const CARD_PLAYER_TEAM_MAX_CARDS = 16;
export const CARD_PLAYER_TEAM_MAX_PLAYERS_PER_CARD = 4;

/**
 * NEO-490 (2b) — when a team name has several eras and the set year did not
 * separate them, let the CARD'S OWN PLAYERS say which one.
 *
 * `cardPlayerIds` holds, per card printing this team name, the NB players the
 * card's names resolved to. For each card, the candidate rows any of its
 * players has a stint on (`teamYears[].teamId`, with years that overlap the
 * row's era, NEO-602) are collected. The answer is
 * a row only when EVERY card gives exactly one and every card gives the SAME
 * one. A card with no resolved player, a card whose players point at two
 * eras, or two cards that disagree, all leave it to the operator: the
 * exactly-one guard of product invariant 7, applied per card and then across
 * cards.
 *
 * A row whose era begins after `setYear` is never an answer, whatever a stint
 * says: a card can show a team's past, never its future (`pickTeamForYear`).
 * With no `setYear` nothing is excluded.
 *
 * NEO-574 — and a player's stint counts only when it is undated or began in
 * or before `setYear` (`stintCountsForYear`, the same rule rule 6b of the
 * player narrowing uses): a stint that starts after the card was printed
 * cannot say which era the card shows.
 *
 * Reads only player documents, each once, and never a team: the candidate
 * rows are passed in. Returns null without reading when the bounds above are
 * passed or there are fewer than two candidates (one row is
 * `resolveTeamForSetYear`'s to answer).
 */
export async function narrowTeamRowsByCardPlayers(
  ctx: QueryCtx | MutationCtx,
  candidates: readonly Doc<"teams">[],
  cardPlayerIds: ReadonlyArray<ReadonlyArray<Id<"players">>>,
  setYear: number | undefined,
): Promise<Id<"teams"> | null> {
  if (candidates.length < 2) return null;
  if (cardPlayerIds.length === 0 || cardPlayerIds.length > CARD_PLAYER_TEAM_MAX_CARDS) {
    return null;
  }
  if (cardPlayerIds.some((ids) => ids.length > CARD_PLAYER_TEAM_MAX_PLAYERS_PER_CARD)) {
    return null;
  }
  const year = setYear !== undefined && Number.isInteger(setYear) ? setYear : undefined;
  const eligible = new Set<string>(
    candidates
      .filter((row) => {
        const from = row.yearsActive?.from;
        return year === undefined || from === undefined || from <= year;
      })
      .map((row) => row._id as string),
  );
  if (eligible.size === 0) return null;

  // NEO-602 — a stint only supports a row whose era it overlaps. Rickey
  // Henderson's 1979-84 and 1989-93 stints on Oakland say nothing for a row
  // that began in 2025; before this a stint on the right TEAM ID was enough,
  // whatever years it carried.
  const eraByTeam = new Map<string, TeamEra | undefined>(
    candidates.map((row) => [row._id as string, row.yearsActive]),
  );
  const stintsByPlayer = new Map<string, Stint[]>();
  let answer: string | null = null;
  for (const ids of cardPlayerIds) {
    const onCard = new Set<string>();
    for (const playerId of ids) {
      const key = playerId as string;
      let stints = stintsByPlayer.get(key);
      if (!stints) {
        const player = await ctx.db.get(playerId);
        // NEO-574 — a stint counts only when undated or begun by the set's
        // year (the shared coverage rule): a stint that starts after the
        // card was printed says nothing about which era the card shows.
        // With no set year there is nothing to compare, so all count.
        // NEO-738 — a managing stint counts like a playing one.
        stints = (player?.teamYears ?? [])
          .filter((stint) => year === undefined || stintCountsForYear(stint, year))
          .map(toStint);
        stintsByPlayer.set(key, stints);
      }
      for (const stint of stints) {
        if (eligible.has(stint.teamId) && stintOverlapsEra(stint, eraByTeam.get(stint.teamId))) {
          onCard.add(stint.teamId);
        }
      }
    }
    if (onCard.size !== 1) return null;
    const [only] = onCard;
    if (answer !== null && answer !== only) return null;
    answer = only;
  }
  return answer === null
    ? null
    : (candidates.find((row) => (row._id as string) === answer)?._id ?? null);
}

/**
 * The rows this one would collide with — same name, overlapping era, and not in
 * a different known league (NEO-991).
 *
 * The identity check for a WRITE, as opposed to `resolveTeamForSetYear`'s check
 * for a read. Two rows may share a name as long as their eras are disjoint;
 * `erasOverlap` treats an undated side as unknown and therefore as colliding,
 * which is the safe direction for a refusal (see `lib/teams/team-era.ts`).
 *
 * `excludeId` is the row being edited, which must not collide with itself.
 */
export async function findCollidingTeams(
  ctx: QueryCtx | MutationCtx,
  sportId: Id<"selectorOptions">,
  fullName: string,
  yearsActive: TeamEra | undefined,
  excludeId?: Id<"teams">,
  /** The league of the row being written; omitted, every league collides. */
  leagueId?: Id<"leagues">,
): Promise<Doc<"teams">[]> {
  const rows = await findTeamsByFullName(ctx, sportId, fullName);
  return rows.filter(
    (row) =>
      row._id !== excludeId &&
      erasOverlap(row.yearsActive, yearsActive) &&
      !inDifferentLeagues(row.leagueId, leagueId),
  );
}
