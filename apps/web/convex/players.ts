import { query, mutation, internalMutation, internalQuery } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { PaginationResult } from "convex/server";
import { internal } from "./_generated/api";
import { ConvexError, v } from "convex/values";
import { getCurrentUserId, requireAdmin, requireSignedIn } from "./auth";
import type { Doc, Id } from "./_generated/dataModel";
import {
  longestToken,
  nameTokens,
  // NEO-254: the key `teams` dedupes on, used by the card-year narrowing below
  // to match a team NAME printed on a card against a candidate's stints. This
  // IS `teams.normalizeTeamName` (same function, verbatim copy asserted in
  // entityNearMatch.test.ts); imported from here rather than from `./teams`,
  // which already imports `normalizePlayerName` from this file — a cycle
  // between two Convex modules is not worth a shorter import path.
  // NEO-253: `normalizeEntityName` itself now comes from lib/entities (below).
  rankPlayerCandidates,
} from "./lib/entityNearMatch";
import { sortTeamYears } from "../lib/players/team-tenure";
import { normalizeCaptionShort, shortNotShorterProblem } from "./lib/captionWords";
// NEO-574 — rule 6b's "has a stint on the card's team" is the shared coverage
// rule: a stint counts only when undated or begun by the card's year, and a
// team matches by id, franchise or the name keys.
import {
  careerCoversCardTeam,
  franchiseIdKey,
  stintCountsForYear,
  teamIdKey,
  teamNameKey,
} from "./lib/careerCoverage";
import { findTeamsByFullName } from "./lib/teamRow";
import { confirmLeaseValidator, requireConfirmLease } from "./lib/setUp/confirmLease";
import { schedulePlayerLeagueRecompute } from "./cardLeague";
import { teamFullName } from "../lib/teams/team-name";
// NEO-861 — text that makes no team claim is not a team (rule 5a).
import { isNoClaimTeamText, isNoTeamText } from "../lib/checklists/no-team";
// NEO-254 — the card-year narrowing. Pure and shared with the unit tests; see
// that module for why the span is min-from..max-to and why an unknown span is
// never a reason to exclude a candidate.
import {
  CARD_YEAR_TOLERANCE,
  playerCareerSpan,
  spanCoversCardYear,
  stintCoversYear,
} from "../lib/players/career-span";
// NEO-462 — the player description line ("b. 1990 · Dodgers 2014–19 ·
// Brewers 2020–21 +1 more"): one ranking and one format, shared with the
// "Possible matches" panel that renders the structured form client-side.
import {
  PLAYER_DESCRIPTION_MAX_TEAMS,
  careerLine,
  formatCareerLine,
  rankCareerTeams,
  type CareerLine,
} from "../lib/players/player-description";
// NEO-212 security review: `Q<digits>` is validated in exactly one place now.
// See lib/players/wikidata-id.ts for why the render sites needed a chokepoint
// they could share with the write path.
import { isWikidataQid } from "../lib/players/wikidata-id";
// NEO-251: one home for the bound — shared with the SportLots parser and the
// pairing modal's roster field. See the note on the re-export below.
import {
  MAX_PLAYER_NAME_LENGTH,
  PLAYER_AMBIGUITY_SCAN_LIMIT,
  PLAYER_AUTO_LINK_SCAN_LIMIT,
} from "../lib/players/name-limits";
// NEO-254 — this file used to carry its own 1850 while
// the review wizard refused anything under 1869. Both guard
// `players.teamYears`, so a stint was storable through one editor and refused
// by the other. One constant now; see lib/players/career-years.ts for why the
// answer is 1869.
import {
  MIN_BIRTH_YEAR,
  MIN_CAREER_YEAR,
  assertCareerStintYears,
  maxBirthYear,
  maxCareerYear,
} from "../lib/players/career-years";
// NEO-253: the one normalisation of an entity name, shared with teams,
// leagues, the commit prelude and the browser-side review wizard.
import {
  entityNameCompareReadings,
  entityNameQueryReadings,
  normalizeEntityName,
} from "../lib/entities/normalize-name";
import { storedNameMatchesTyped } from "../lib/entities/name-search";
// NEO-296: the bound on the batch id -> row read, with the op arithmetic.
import { readManyByIds } from "./lib/batchIdReads";
// NEO-592: bounded concurrency for independent reads inside one query.
import { mapBounded } from "./lib/boundedConcurrency";
import { clampSearchQuery } from "./lib/searchQueryClamp";
// NEO-535 — a rename reaches the descriptions of the player's cards.
import { refreshDescriptionsAfterRename } from "./cardDescriptionFanOut";
import { raiseBirthYearEdit } from "./mlbSyncSuggestions";
// NEO-528: the also-pictured index, for the sport-removal guard.
import { cardSecondaryPlayerLinkPage } from "./cardSecondaryPlayers";
// NEO-463: a one-word name that is a fuller-named player's first or last name.
import {
  fragmentMatches,
  isGenerationalSuffix,
  isSingleToken,
  nameFragmentTokens,
} from "../lib/players/name-fragment";
import { stintRoleValidator } from "./lib/stintRole";
import { roleField, type StintRole } from "../lib/players/stint-role";

/**
 * The dedup key on `players.nameNormalized`.
 *
 * NEO-253: this is now a thin alias for the ONE shared implementation in
 * `lib/entities/normalize-name.ts` — fold diacritics, lowercase, strip
 * punctuation, collapse whitespace, token-sort. It stays exported under this
 * name because ~20 modules and tests import it as the player-side key, and
 * because the name is what makes a call site readable; see that module for the
 * fold, for why there is no backfill, and for what a pre-NEO-253
 * `nameNormalized` is worth.
 */
export function normalizePlayerName(raw: string): string {
  return normalizeEntityName(raw);
}

/**
 * One career stint: a player on a team from `fromYear` until `toYear`
 * (open-ended while they are still there). Mirrors the `players.teamYears`
 * element shape in the schema; NEO-285 — `fromYear` absent is an undated stint.
 */
export type PlayerTeamYear = {
  teamId: Id<"teams">;
  fromYear?: number;
  toYear?: number;
  /** NEO-676: absent = a playing stint; "manager" = a managing stint; NEO-858: "coach". */
  role?: StintRole;
};

/**
 * Players are intentionally globally-shared rows: a single (name, sport)
 * key resolves to the same `players._id` regardless of which user added
 * it first. Mike Trout is Mike Trout. Do NOT add per-user fields to this
 * table — push user-specific data (notes, watchlist, etc.) onto separate
 * per-user join tables instead.
 *
 * `createdByUserId` is kept for audit only and MUST NOT appear in
 * client-facing query responses. Using `playerDocValidator` (with the
 * field) is reserved for `internalQuery`/`internalMutation`; the public
 * `query`s use `playerDocPublicValidator`. Leaking `createdByUserId`
 * into the client response would let any user enumerate which Clerk
 * subject first registered any given player — a small but real
 * cross-user identity correlation leak.
 */
const playerDocPublicValidator = v.object({
  _id: v.id("players"),
  _creationTime: v.number(),
  name: v.string(),
  nameNormalized: v.string(),
  // NEO-96: reference to the sport-level selectorOptions row.
  sportId: v.id("selectorOptions"),
  teamYears: v.optional(v.array(v.object({
    teamId: v.id("teams"),
    // NEO-285 — absent on an undated stint; see schema.ts.
    fromYear: v.optional(v.number()),
    toYear: v.optional(v.number()),
    // NEO-676 — absent on a playing stint; see schema.ts.
    role: v.optional(stintRoleValidator),
  }))),
  isHallOfFame: v.optional(v.boolean()),
  // NEO-254 — the other names this player's cards carry. Public because the
  // admin editor and the wizard's candidate list both render them; see
  // schema.ts for the storage contract.
  aliases: v.optional(v.array(v.string())),
  // NEO-254. `birthYear` is the field that tells two same-name players apart,
  // so it is public: the review wizard's candidate list and the Players page
  // both put it in front of an operator choosing between them. See schema.ts.
  birthYear: v.optional(v.number()),
  // NEO-676 — the ISO birth date beside `birthYear`; see schema.ts.
  birthDate: v.optional(v.string()),
  // NEO-792 — country, career years and the player's own league; see schema.ts.
  country: v.optional(v.string()),
  careerYears: v.optional(v.object({
    from: v.optional(v.number()),
    to: v.optional(v.number()),
  })),
  leagueId: v.optional(v.id("leagues")),
  externalIds: v.optional(v.object({
    wikidataId: v.optional(v.string()),
    // NEO-676 — MLB's own person id; linkage only.
    mlbamId: v.optional(v.number()),
  })),
  lastUpdated: v.number(),
});

/**
 * NEO-313 — a player row plus the sports it belongs to BESIDES its home sport
 * (`playerSports`), for the Players admin: the list's "Also: Football" chip and
 * the detail panel's Sports field. A separate validator so every other public
 * reader keeps the shape it has.
 */
const playerWithSportsPublicValidator = v.object({
  ...playerDocPublicValidator.fields,
  alsoSportIds: v.array(v.id("selectorOptions")),
  /**
   * NEO-856 — the short name a sticker caption says for the player. Only the
   * detail read (`getByIdParam`, any signed-in caller) carries it:
   * `toPublicPlayer` strips it from every other reader.
   */
  shortCaptionName: v.optional(v.string()),
});

/**
 * NEO-313 — a typeahead row, with what tells two same-named people apart at a
 * glance: the player's home sport by name, and up to three career stints
 * (most recent first) with the team's colour. The pickers render it; the
 * sport-switch override is useless if "Adrian Peterson" and "Adrian Peterson"
 * look identical.
 */
const playerSearchResultValidator = v.object({
  ...playerDocPublicValidator.fields,
  /**
   * The sports this player belongs to besides his home sport — the same field
   * `playerWithSportsPublicValidator` carries, so the Players admin's
   * "Also: Football" chip survives the switch from its list to a typed search.
   */
  alsoSportIds: v.array(v.id("selectorOptions")),
  sportValue: v.string(),
  stints: v.array(
    v.object({
      label: v.string(),
      primaryColor: v.optional(v.string()),
      // NEO-285 — absent on an undated stint.
      fromYear: v.optional(v.number()),
      toYear: v.optional(v.number()),
    }),
  ),
  /**
   * NEO-865 — set only on a `search` called with `allNamesakes`: this row
   * answers to the typed text exactly (primary name, alias or sport
   * membership: the key the auto-link reads). An alias row shows its own name,
   * so the client cannot tell it from the name alone.
   */
  exactName: v.optional(v.literal(true)),
});

/** NEO-313 — stints shown per search result. */
const SEARCH_RESULT_STINTS = 3;

const playerDocValidator = v.object({
  _id: v.id("players"),
  _creationTime: v.number(),
  name: v.string(),
  nameNormalized: v.string(),
  // NEO-96: reference to the sport-level selectorOptions row.
  sportId: v.id("selectorOptions"),
  teamYears: v.optional(v.array(v.object({
    teamId: v.id("teams"),
    // NEO-285 — absent on an undated stint; see schema.ts.
    fromYear: v.optional(v.number()),
    toYear: v.optional(v.number()),
    // NEO-676 — absent on a playing stint; see schema.ts.
    role: v.optional(stintRoleValidator),
  }))),
  isHallOfFame: v.optional(v.boolean()),
  aliases: v.optional(v.array(v.string())),
  birthYear: v.optional(v.number()),
  // NEO-676 — see `playerDocPublicValidator`.
  birthDate: v.optional(v.string()),
  // NEO-792 — see `playerDocPublicValidator`.
  country: v.optional(v.string()),
  // NEO-856 — the caption short name; public only on the detail read (`getByIdParam`).
  shortCaptionName: v.optional(v.string()),
  careerYears: v.optional(v.object({
    from: v.optional(v.number()),
    to: v.optional(v.number()),
  })),
  leagueId: v.optional(v.id("leagues")),
  // NEO-318: the raw doc reaches `getInternal`'s caller (wikidata enrichment)
  // unstripped, so the internal validator must admit the derived copy.
  alsoSportIds: v.optional(v.array(v.id("selectorOptions"))),
  externalIds: v.optional(v.object({
    wikidataId: v.optional(v.string()),
    mlbamId: v.optional(v.number()),
  })),
  createdByUserId: v.optional(v.string()),
  // NEO-591: the raw doc reaches `getInternal`'s caller unstripped.
  creationRef: v.optional(v.string()),
  lastUpdated: v.number(),
});

/**
 * Strip the fields no public query returns raw from a player document before
 * it leaves a public handler:
 *
 * - `createdByUserId`, audit-only — see the comment on
 *   `playerDocPublicValidator` for rationale.
 * - `shortCaptionName` (NEO-856), which only the detail read (`getByIdParam`,
 *   any signed-in caller) returns, by adding it back itself.
 * - `alsoSportIds` (NEO-318), the derived display copy of `playerSports`. A
 *   caller that shows a player's sports sets `alsoSportIds` itself — from the
 *   side table (the authority) or, on the admin list only, from this copy —
 *   so the public validators never have to admit a stale derived value.
 */
function toPublicPlayer<
  T extends {
    createdByUserId?: string;
    alsoSportIds?: ReadonlyArray<Id<"selectorOptions">>;
    creationRef?: string;
    shortCaptionName?: string;
  },
>(doc: T): Omit<T, "createdByUserId" | "alsoSportIds" | "creationRef" | "shortCaptionName"> {
  // Destructure to peel them off — `_` slots are discarded, explicitly marked
  // unused for the linter. NEO-591: `creationRef` is a commit-retry token,
  // never part of a public shape.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const {
    createdByUserId: _omit,
    alsoSportIds: _omitSports,
    creationRef: _omitRef,
    shortCaptionName: _omitShort,
    ...rest
  } = doc;
  return rest;
}

/**
 * Look up THE player with this sport + normalized name, or null.
 *
 * Public query — `createdByUserId` is omitted from the response.
 *
 * ## NEO-254 — null now means "not exactly one", not "not found"
 *
 * `(nameNormalized, sportId)` is a dedup key, not a unique one. This used to
 * `.collect()` the whole cross-sport `by_name_normalized` index and hand back
 * `.find(...)` — the first row of however many shared the name, presented to
 * every caller as though it were the only one. That is the same coin flip the
 * write paths in this file were carrying, and it is worse here, because the
 * shape of the answer (`player | null`) actively tells the caller there was
 * nothing to choose between.
 *
 * Two or more matches now return null. The question this query asks is "which
 * player is this name?", and when the answer is "one of these two" there is no
 * honest way to express it in this shape — so it says it does not know, which
 * is true, rather than picking. A caller that needs to tell the two cases
 * apart uses `resolveNameForReview`, whose `matchCount` was added for exactly
 * that and which is what the review gate now calls.
 *
 * Also narrowed to the compound index: a common surname matches in every sport
 * we track, and collecting all of them to throw most away was a read the
 * narrow index makes unnecessary.
 */
export const findByNameAndSport = query({
  args: {
    name: v.string(),
    sportId: v.id("selectorOptions"),
  },
  returns: v.union(playerDocPublicValidator, v.null()),
  handler: async (ctx, args) => {
    await requireSignedIn(ctx);
    const normalized = normalizePlayerName(args.name);
    if (!normalized) return null;
    const matches = await sameNamePlayers(ctx, normalized, args.sportId);
    return matches.length === 1 ? toPublicPlayer(matches[0]) : null;
  },
});

/**
 * NEO-254 — re-exported from `lib/players/name-limits.ts`, which is where it
 * has to live: the review wizard's candidate panel reads it too, and that is a
 * browser bundle. Same split, same reasoning as `MAX_PLAYER_NAME_LENGTH`
 * above.
 */
export {
  PLAYER_AMBIGUITY_SCAN_LIMIT,
  PLAYER_AUTO_LINK_SCAN_LIMIT,
} from "../lib/players/name-limits";

/**
 * NEO-254 — the rows already filed under this exact dedup key, capped.
 *
 * ## Why this is not `.first()`
 *
 * `(nameNormalized, sportId)` is a DEDUP key, not a UNIQUE key: nothing in the
 * schema stops a second "Bob Allen" from existing, and after the bulk preload
 * (plan decision 3) a great many of them do — same name, same sport, different
 * people. Every caller in this file used to take the first row the index
 * returned and treat it as *the* player, which silently attached one man's
 * cards to another man's row and gave the operator no clue it had happened.
 *
 * The rule this enables is the same one the card-number invariant states:
 * never key logic on a value that is not unique without an exactly-one guard.
 * Zero rows and one row keep behaving exactly as they always did; two or more
 * is a question for a human, and every caller here raises it as one.
 *
 * NEO-254: "same name" now means "ANSWERS TO this name" — an alias counts, on
 * exactly the same footing as the primary name (see the alias leg below).
 * EXPORTED for the commit prelude, which had its own copy of the index read:
 * a fourth derivation of "which players answer to this string" is a fourth
 * chance for one of them to miss the alias leg, which is the drift
 * `teams.dedupPin.test.ts` exists to prevent one table over.
 */
export async function sameNamePlayers(
  ctx: QueryCtx | MutationCtx,
  nameNormalized: string,
  sportId: Id<"selectorOptions">,
): Promise<Array<Doc<"players">>> {
  return (await readNamesakes(ctx, nameNormalized, sportId, PLAYER_AMBIGUITY_SCAN_LIMIT, false))
    .players;
}

/**
 * NEO-873 — what `namesakesForAutoLink` returns: the namesakes (at most
 * `PLAYER_AUTO_LINK_SCAN_LIMIT`, in `sameNamePlayers` order) and whether there
 * were MORE than that. An overflowing list is incomplete: it is never
 * "exactly one", "none" or "fewer than two", and a caller must check
 * `overflow` before any size test.
 */
export type NamesakeRead = {
  players: Array<Doc<"players">>;
  overflow: boolean;
};

/**
 * NEO-873 — the namesakes an auto-link decision reads: the same three legs,
 * merge order and de-duplication as `sameNamePlayers`, over a window of
 * `PLAYER_AUTO_LINK_SCAN_LIMIT` (Jason, 2026-12-17: "if we hit a case where
 * there are more than 32 then don't try to match and force the user to do
 * it"). `overflow` is true when a 33rd namesake exists, in which case the
 * caller does not match and the card goes to the operator.
 */
export async function namesakesForAutoLink(
  ctx: QueryCtx | MutationCtx,
  nameNormalized: string,
  sportId: Id<"selectorOptions">,
): Promise<NamesakeRead> {
  return readNamesakes(ctx, nameNormalized, sportId, PLAYER_AUTO_LINK_SCAN_LIMIT, true);
}

/**
 * The one read behind `sameNamePlayers` (limit 8) and `namesakesForAutoLink`
 * (limit 32).
 *
 * `probe` false (`sameNamePlayers`) is production's body exactly: each leg
 * `.take(limit)`, the merges stop at `>= limit`, and no overflow is computed
 * (`overflow` is always false there, and nothing reads it). `probe` true
 * (`namesakesForAutoLink`) reads each leg `limit + 1` so that "more than
 * `limit`" is observable; `players` is the first `limit` of the merge.
 */
async function readNamesakes(
  ctx: QueryCtx | MutationCtx,
  nameNormalized: string,
  sportId: Id<"selectorOptions">,
  limit: number,
  probe: boolean,
): Promise<NamesakeRead> {
  const legLimit = probe ? limit + 1 : limit;
  /*
   * NEO-592 — the three index reads are independent (none needs another's
   * answer), so they are issued together and Convex sends them to storage as
   * one batch instead of three round trips. The merge below is unchanged: the
   * primary-name rows first, then the sport-membership rows, then the alias
   * rows, each de-duplicated and capped exactly as before. Only the `db.get`
   * each membership/alias row needs stays inside the merge, because whether it
   * is needed at all depends on `seen` and the cap.
   */
  const [byName, memberRows, aliasRows] = await Promise.all([
    ctx.db
      .query("players")
      .withIndex("by_name_normalized_and_sport_id", (q) =>
        q.eq("nameNormalized", nameNormalized).eq("sportId", sportId),
      )
      .take(legLimit),
    ctx.db
      .query("playerSports")
      .withIndex("by_name_normalized_and_sport_id", (q) =>
        q.eq("nameNormalized", nameNormalized).eq("sportId", sportId),
      )
      .take(legLimit),
    ctx.db
      .query("playerAliases")
      .withIndex("by_alias_normalized_and_sport_id", (q) =>
        q.eq("aliasNormalized", nameNormalized).eq("sportId", sportId),
      )
      .take(legLimit),
  ]);

  const seen = new Set<string>(byName.map((p) => p._id as string));
  const merged = [...byName];

  /*
   * ── NEO-313: a player who ALSO belongs to this sport ─────────────────────
   *
   * Bo Jackson's home sport is football; an operator added baseball to his
   * sports in the Players admin. A baseball card that says "Bo Jackson" is
   * then an ALIGNED lookup, not a cross-sport one: he is a baseball player
   * too, and this leg is the one indexed read that says so. It reads only
   * rows for THIS sport — nothing here ever looks at another sport, which is
   * the rule every automated caller of this function depends on.
   *
   * Same footing as the other two legs: one more candidate in the set whose
   * SIZE is the decision, never a winner on its own.
   */
  for (const row of memberRows) {
    if (probe ? merged.length > limit : merged.length >= limit) break;
    const key = row.playerId as string;
    if (seen.has(key)) continue;
    seen.add(key);
    const player = await ctx.db.get(row.playerId);
    // Stale residue (a player deleted under the row) or a denormalised name
    // that has drifted — neither is a candidate.
    if (player && player.nameNormalized === nameNormalized) merged.push(player);
  }

  /*
   * ── NEO-254: a name a player USED TO have answers here too ───────────────
   *
   * Jason, 2026-09-08: "cards from different years read differently for one
   * person." The 2010 card says Ron Artest and the 2011 card says Metta World
   * Peace; both are the same man, and without this leg they resolve to two
   * rows and his inventory is split down the middle.
   *
   * An alias hit joins the candidate set on exactly the same footing as a
   * primary-name hit — it does not outrank one and it is not a fallback. That
   * matters because everything downstream is built on the SIZE of this set:
   * one candidate links silently, two or more is a question for a human, and
   * the card-year narrowing then runs over whatever is here. An alias that
   * quietly won would skip all of it.
   *
   * One indexed read, not a scan: see the `playerAliases` note in schema.ts
   * for why the aliases are stored flat as well as on the row.
   */
  // (`aliasRows` was read with the other two legs, above.)
  // Deduped by id: a row whose alias and primary name both normalise to the
  // query is one candidate, not two. (The writer drops an own-name alias, so
  // this is belt and braces against a legacy row rather than the normal path.)
  for (const row of aliasRows) {
    if (probe ? merged.length > limit : merged.length >= limit) break;
    const key = row.playerId as string;
    if (seen.has(key)) continue;
    seen.add(key);
    const player = await ctx.db.get(row.playerId);
    // A side row whose player is gone is stale index residue, not a candidate.
    // It cannot be cleaned up from a query context, and leaving it out is the
    // whole of the correction the reader needs.
    //
    // NEO-313: no `player.sportId === sportId` guard any more. The alias
    // writer now keeps one row PER SPORT the player belongs to (home plus
    // `playerSports`), so an alias row keyed on this sport whose player's home
    // is another sport is exactly the multi-sport case, not residue.
    if (player) merged.push(player);
  }
  if (!probe) return { players: merged, overflow: false };
  const overflow =
    merged.length > limit ||
    byName.length > limit ||
    memberRows.length > limit ||
    aliasRows.length > limit;
  return { players: merged.slice(0, limit), overflow };
}

/**
 * NEO-725 — every player answering to a name in a sport, for the one-off age
 * rule cleanup. NOT `sameNamePlayers`: that read stops at
 * `PLAYER_AMBIGUITY_SCAN_LIMIT` (8) because its callers only need to know "one
 * or several"; the cleanup needs the whole set, because a namesake it never
 * saw could be old enough to be the player (Jason, 2026-12-03: "Check every
 * namesake").
 *
 * The same three legs with the same rules as `sameNamePlayers`: primary-name
 * rows for the sport; `playerSports` membership rows whose player's
 * `nameNormalized` still matches; alias rows. Each leg is read up to `bound`
 * and the result is de-duplicated. `full` is true when ANY leg came back at the
 * bound: the set is then still unknown and the caller must not act on it. A
 * full leg skips the per-row `db.get`s, since the answer is already "unknown".
 *
 * Lives here, beside `sameNamePlayers`, because `playerSports` and
 * `playerAliases` are read only from this module (see the two index pins).
 */
export async function allNamesakePlayers(
  ctx: QueryCtx | MutationCtx,
  nameNormalized: string,
  sportId: Id<"selectorOptions">,
  bound: number,
): Promise<{ players: Array<Doc<"players">>; full: boolean }> {
  if (!Number.isInteger(bound) || bound < 1 || bound > 200) {
    throw new Error("allNamesakePlayers: bound must be an integer from 1 to 200.");
  }
  const [byName, memberRows, aliasRows] = await Promise.all([
    ctx.db
      .query("players")
      .withIndex("by_name_normalized_and_sport_id", (q) =>
        q.eq("nameNormalized", nameNormalized).eq("sportId", sportId),
      )
      .take(bound),
    ctx.db
      .query("playerSports")
      .withIndex("by_name_normalized_and_sport_id", (q) =>
        q.eq("nameNormalized", nameNormalized).eq("sportId", sportId),
      )
      .take(bound),
    ctx.db
      .query("playerAliases")
      .withIndex("by_alias_normalized_and_sport_id", (q) =>
        q.eq("aliasNormalized", nameNormalized).eq("sportId", sportId),
      )
      .take(bound),
  ]);
  if (byName.length >= bound || memberRows.length >= bound || aliasRows.length >= bound) {
    return { players: [], full: true };
  }

  const seen = new Set<string>(byName.map((p) => p._id as string));
  const players = [...byName];
  for (const row of memberRows) {
    const key = row.playerId as string;
    if (seen.has(key)) continue;
    seen.add(key);
    const player = await ctx.db.get(row.playerId);
    // Same as `sameNamePlayers`: stale residue or a drifted denormalised name
    // is not a candidate.
    if (player && player.nameNormalized === nameNormalized) players.push(player);
  }
  for (const row of aliasRows) {
    const key = row.playerId as string;
    if (seen.has(key)) continue;
    seen.add(key);
    const player = await ctx.db.get(row.playerId);
    if (player) players.push(player);
  }
  return { players, full: false };
}

/**
 * NEO-254 — how many alternate names one player row may carry, and how long
 * each may be.
 *
 * The same numbers `leagues` uses, and deliberately: an alias list is an alias
 * list, and two limits for one idea is one more thing to look up. A real
 * player has one or two former names; 32 is headroom for a row a bulk load
 * feeds from a dataset with spelling variants in it.
 */
/**
 * NEO-254 — the alias that answered a query, or undefined when the primary
 * name did.
 *
 * The wizard says "also known as Ron Artest" beside a candidate matched that
 * way, because otherwise the operator is shown a row whose name is nothing
 * like the one on the card and has to guess why it is on the list.
 */
export function matchedAliasFor(
  player: Doc<"players">,
  nameNormalized: string,
): string | undefined {
  if (!nameNormalized) return undefined;
  if (player.nameNormalized === nameNormalized) return undefined;
  return (player.aliases ?? []).find(
    (alias) => normalizePlayerName(alias) === nameNormalized,
  );
}

export const MAX_PLAYER_ALIASES = 32;
export const MAX_PLAYER_ALIAS_LENGTH = 64;

/**
 * NEO-254 — clean an alias list for storage. Mirrors `leagues.normalizeAliasList`.
 *
 * Refuses on a bound (the operator can shorten a name), drops silently on a
 * redundancy. The own-name case is a redundancy: the row already answers to
 * its primary name, so typing it into the alias box is a thing that needs no
 * correction. That is the league precedent, and copying it keeps one mental
 * model for both editors.
 *
 * Counts and lengths are named in the messages, never the values — an alias is
 * operator input and these strings reach Sentry and the browser console.
 */
export function normalizePlayerAliasList(
  raw: ReadonlyArray<string>,
  ownName: string,
): string[] {
  if (raw.length > MAX_PLAYER_ALIASES) {
    throw new ConvexError(
      `A player has ${raw.length} aliases; the limit is ${MAX_PLAYER_ALIASES}.`,
    );
  }
  const ownNormalized = normalizePlayerName(ownName);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    if (trimmed.length > MAX_PLAYER_ALIAS_LENGTH) {
      throw new ConvexError(
        `An alias is ${trimmed.length} characters; the limit is ${MAX_PLAYER_ALIAS_LENGTH}.`,
      );
    }
    const normalized = normalizePlayerName(trimmed);
    // Nothing left after normalising ("---") can never match anything.
    if (!normalized) continue;
    if (normalized === ownNormalized) continue;
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(trimmed);
  }
  return out;
}

/**
 * ── NEO-254: the ONE writer of the `playerAliases` index ─────────────────────
 *
 * `players.aliases` is what an operator edits; `playerAliases` is how a card
 * name finds the row. Two copies of one fact can disagree, and the whole
 * containment strategy is that exactly one function writes the second — the
 * same shape `teamRowFields` gives the team dedup key, guarded the same way by
 * `players.aliasIndexPin.test.ts`.
 *
 * Diffs rather than delete-all-and-reinsert: a player whose alias list is
 * saved unchanged (the common case — the alias box is on a form that also
 * edits a name and a birth year) should cost no writes at all, and rewriting
 * every row would churn the index on every save.
 *
 * `aliases` arrives ALREADY normalised by `normalizePlayerAliasList`, so this
 * only derives the key. Passing raw input here would put an unbounded string
 * in an index. Omitted, the list is read off the stored row — that is the
 * caller `syncPlayerSports` makes, whose job is the SPORT set, not the names.
 *
 * ## NEO-313 — one row per alias PER SPORT the player belongs to
 *
 * `playerAliases` is keyed `(aliasNormalized, sportId)`, so an alias answers
 * only in a sport that has a row for it. A multi-sport player (home sport plus
 * `playerSports`) gets a row per alias per sport, so "Vincent Jackson" finds
 * Bo in baseball exactly as it does in football and every lookup stays a
 * single-sport indexed read. The sport set is derived HERE, from the row and
 * `playerSports`, so no caller can hand it a partial one.
 */
export async function syncPlayerAliases(
  ctx: MutationCtx,
  args: {
    playerId: Id<"players">;
    aliases?: ReadonlyArray<string>;
  },
): Promise<void> {
  const player = await ctx.db.get(args.playerId);
  // Nothing to index for a row that is gone; its alias rows are residue the
  // reader already ignores.
  if (!player) return;
  const aliasKeys = new Set(
    (args.aliases ?? player.aliases ?? [])
      .map((a) => normalizePlayerName(a))
      .filter(Boolean),
  );
  const sportIds = [player.sportId, ...(await additionalSportIds(ctx, args.playerId))];
  const pairKey = (sportId: Id<"selectorOptions">, alias: string) =>
    `${sportId as string}|${alias}`;
  const wanted = new Map<string, { sportId: Id<"selectorOptions">; aliasNormalized: string }>();
  for (const sportId of sportIds) {
    for (const aliasNormalized of aliasKeys) {
      wanted.set(pairKey(sportId, aliasNormalized), { sportId, aliasNormalized });
    }
  }
  const existing = await ctx.db
    .query("playerAliases")
    .withIndex("by_player_id", (q) => q.eq("playerId", args.playerId))
    .collect();

  const held = new Set<string>();
  for (const row of existing) {
    // A row for a sport the player no longer belongs to is stale as well as
    // wrong, and must not keep answering lookups there. A duplicate pair is
    // removed too.
    const key = pairKey(row.sportId, row.aliasNormalized);
    if (wanted.has(key) && !held.has(key)) {
      held.add(key);
      continue;
    }
    await ctx.db.delete(row._id);
  }
  for (const [key, pair] of wanted) {
    if (held.has(key)) continue;
    await ctx.db.insert("playerAliases", {
      playerId: args.playerId,
      sportId: pair.sportId,
      aliasNormalized: pair.aliasNormalized,
    });
  }
}

/**
 * NEO-313 — how many sports one player may belong to BESIDES their home sport.
 *
 * A real multi-sport athlete has one extra (Bo Jackson, Deion Sanders). Four
 * is headroom, and it is what bounds the per-sport alias rows the writer
 * above keeps: aliases x (1 + this).
 */
export const MAX_PLAYER_EXTRA_SPORTS = 4;

/**
 * NEO-313 — the sports a player belongs to beyond their home sport, from
 * `playerSports`. Bounded by the writer's cap; the `.take` is a belt against a
 * row written around it.
 */
export async function additionalSportIds(
  ctx: QueryCtx | MutationCtx,
  playerId: Id<"players">,
): Promise<Array<Id<"selectorOptions">>> {
  const rows = await ctx.db
    .query("playerSports")
    .withIndex("by_player_id", (q) => q.eq("playerId", playerId))
    .take(MAX_PLAYER_EXTRA_SPORTS * 4);
  return rows.map((row) => row.sportId);
}

/**
 * NEO-322 — one page of `playerAliases` / `playerSports` in creation order,
 * READ-ONLY, for the re-key audit in `convex/rekeyEntityNames.ts`.
 *
 * They live here, not there, because this module owns both tables:
 * `players.aliasIndexPin` and `players.sportsIndexPin` flag any other module
 * that so much as queries them, and a reader outside the owner is how an
 * ad-hoc writer starts. Every write the re-key makes still goes through
 * `syncPlayerAliases` / `syncPlayerSports`. One `.paginate` each, so a caller
 * stays within Convex's one-paginate-per-function rule.
 */
export async function pagePlayerAliasRows(
  ctx: QueryCtx | MutationCtx,
  cursor: string | null,
  numItems: number,
): Promise<PaginationResult<Doc<"playerAliases">>> {
  return await ctx.db.query("playerAliases").paginate({ cursor, numItems });
}

/**
 * NEO-358 — `playerAliases` rows whose key STARTS WITH `keyPrefix` (exact
 * matches included), across every sport, READ-ONLY, for the collector's
 * player suggestions ("Doc Gooden" offers Dwight Gooden). Here rather than in
 * `convex/collectionCatalog.ts` for the same reason as `pagePlayerAliasRows`.
 * `keyPrefix` is a `normalizePlayerName` key; one indexed range, capped.
 */
export async function playerAliasRowsByPrefix(
  ctx: Pick<QueryCtx, "db">,
  keyPrefix: string,
  limit: number,
): Promise<Array<Doc<"playerAliases">>> {
  if (!keyPrefix) return [];
  return await ctx.db
    .query("playerAliases")
    .withIndex("by_alias_normalized_and_sport_id", (q) =>
      q.gte("aliasNormalized", keyPrefix).lt("aliasNormalized", `${keyPrefix}\uffff`),
    )
    .take(limit);
}

/** NEO-322 — see `pagePlayerAliasRows`. */
export async function pagePlayerSportRows(
  ctx: QueryCtx | MutationCtx,
  cursor: string | null,
  numItems: number,
): Promise<PaginationResult<Doc<"playerSports">>> {
  return await ctx.db.query("playerSports").paginate({ cursor, numItems });
}

/**
 * NEO-322 — the `playerSports` rows stored under `nameNormalized` in
 * `sportId`, READ-ONLY, for the re-key's collision report: "which players
 * ALSO belong to this sport under this key". One indexed read, capped at
 * `limit`. Here rather than in `convex/rekeyEntityNames.ts` for the same
 * reason as `pagePlayerSportRows`.
 */
export async function playerSportRowsByName(
  ctx: QueryCtx | MutationCtx,
  nameNormalized: string,
  sportId: Id<"selectorOptions">,
  limit: number,
): Promise<Array<Doc<"playerSports">>> {
  return await ctx.db
    .query("playerSports")
    .withIndex("by_name_normalized_and_sport_id", (q) =>
      q.eq("nameNormalized", nameNormalized).eq("sportId", sportId),
    )
    .take(limit);
}

/**
 * NEO-313 — does this player belong to this sport: home sport, or one an
 * operator added? One indexed read when it is not the home sport.
 */
export async function playerBelongsToSport(
  ctx: QueryCtx | MutationCtx,
  player: Doc<"players">,
  sportId: Id<"selectorOptions">,
): Promise<boolean> {
  if (player.sportId === sportId) return true;
  return (await additionalSportIds(ctx, player._id)).includes(sportId);
}

/**
 * ── NEO-313: the ONE writer of `playerSports` ───────────────────────────────
 *
 * Sets a player's ADDITIONAL sports to exactly `sportIds` — the home sport is
 * dropped from the list if present, never stored here, and a sport is never
 * stored twice. Diffs against `by_player_id`, so an unchanged list costs one
 * read.
 *
 * It is also the rename rewrite: `nameNormalized` is denormalised onto every
 * row for the lookup, so a rename calls this with the unchanged list and every
 * row whose copy is stale is patched. Only when the SET of sports changes does
 * it re-derive the alias index (`syncPlayerAliases` writes one row per alias
 * per sport).
 *
 * NEO-318 — it is also the only writer of `players.alsoSportIds`, the row's
 * derived copy of these sport ids in `by_player_id` order (kept rows as they
 * stood, then new ones in the order asked). Patched only when it differs,
 * cleared to absent rather than `[]`, and never bumps `lastUpdated`. The
 * Players admin list reads it; everything else reads this table.
 *
 * Membership is an operator decision and only ever one (schema.ts): the
 * Players admin, and the review wizard's `addSetSport` at commit. No lookup,
 * sync or enrichment calls this. `players.sportsIndexPin.test.ts` greps for
 * anything else writing the table.
 *
 * Validates nothing about whether each id is a SPORT row — the public caller
 * (`setAdditionalSports`) does, and the commit's caller passes the set's own
 * sport, which is one by construction.
 */
export async function syncPlayerSports(
  ctx: MutationCtx,
  playerId: Id<"players">,
  sportIds: ReadonlyArray<Id<"selectorOptions">>,
): Promise<void> {
  const player = await ctx.db.get(playerId);
  if (!player) throw new ConvexError("Player not found");
  const wanted: Array<Id<"selectorOptions">> = [];
  for (const sportId of sportIds) {
    if (sportId === player.sportId || wanted.includes(sportId)) continue;
    wanted.push(sportId);
  }
  if (wanted.length > MAX_PLAYER_EXTRA_SPORTS) {
    throw new ConvexError(
      `A player can belong to at most ${MAX_PLAYER_EXTRA_SPORTS} sports besides their own.`,
    );
  }
  const existing = await ctx.db
    .query("playerSports")
    .withIndex("by_player_id", (q) => q.eq("playerId", playerId))
    .collect();

  let setChanged = false;
  const held = new Set<string>();
  // What `by_player_id` holds once this call is done, in that index's order:
  // the kept rows as they already sit, then the new ones in `wanted` order.
  const stored: Array<Id<"selectorOptions">> = [];
  for (const row of existing) {
    const key = row.sportId as string;
    if (wanted.includes(row.sportId) && !held.has(key)) {
      held.add(key);
      stored.push(row.sportId);
      if (row.nameNormalized !== player.nameNormalized) {
        await ctx.db.patch(row._id, { nameNormalized: player.nameNormalized });
      }
      continue;
    }
    await ctx.db.delete(row._id);
    setChanged = true;
  }
  for (const sportId of wanted) {
    if (held.has(sportId as string)) continue;
    await ctx.db.insert("playerSports", {
      playerId,
      sportId,
      nameNormalized: player.nameNormalized,
    });
    stored.push(sportId);
    setChanged = true;
  }
  // NEO-318 — keep the row's derived copy in step. Compared against what the
  // row holds rather than `setChanged`, so a copy that drifted (or predates
  // the column) is repaired by any call, including a rename's. `lastUpdated`
  // is deliberately untouched: this is bookkeeping, not an edit.
  const copy = player.alsoSportIds ?? [];
  if (copy.length !== stored.length || copy.some((id, i) => id !== stored[i])) {
    await ctx.db.patch(playerId, { alsoSportIds: stored.length > 0 ? stored : undefined });
  }
  if (setChanged) await syncPlayerAliases(ctx, { playerId });
}

/**
 * NEO-313 — add ONE sport to a player's sports, through the one writer. A
 * no-op when it is their home sport or already listed. The commit's
 * `addSetSport` path. Returns whether a sport was added.
 */
export async function addPlayerSport(
  ctx: MutationCtx,
  player: Doc<"players">,
  sportId: Id<"selectorOptions">,
): Promise<boolean> {
  if (player.sportId === sportId) return false;
  const current = await additionalSportIds(ctx, player._id);
  if (current.includes(sportId)) return false;
  /*
   * Fail-soft at the cap. The caller is a commit with no operator in front of
   * it, and `syncPlayerSports` would throw — aborting a whole checklist commit
   * over one membership. The link or create itself still lands; the sport is
   * not added, and the line says which player (ids only).
   */
  if (current.length >= MAX_PLAYER_EXTRA_SPORTS) {
    console.warn(
      JSON.stringify({
        msg: "player_sport_not_added_at_cap",
        playerId: player._id,
        sportId,
        cap: MAX_PLAYER_EXTRA_SPORTS,
      }),
    );
    return false;
  }
  await syncPlayerSports(ctx, player._id, [...current, sportId]);
  return true;
}

/**
 * ── NEO-254: who else already answers to these aliases ───────────────────────
 *
 * ADVISORY, not a gate. Jason, 2026-09-08: an alias is allowed to collide.
 * He wants "Ken Griffey" on Griffey Jr. as well as on Griffey Sr., so a card
 * that says "Ken Griffey" considers BOTH men and the card-year narrowing
 * decides which — a 1985 card is the father, a 1997 card is the son.
 *
 * Refusing the collision would have made that impossible to express, and the
 * refusal was solving a problem the narrowing already solves better: two
 * candidates is not a failure, it is the question the wizard exists to ask.
 *
 * So this only reports. The admin form renders it as a note ("… also answers
 * to that name") so an operator knows the alias is shared rather than
 * discovering it later; nothing anywhere acts on it.
 *
 * NEO-296 — what one alias costs, now that it is bounded. Convex charges one
 * system op per CALL, so per alias this is:
 *
 *   1 index read on `players.by_name_normalized_and_sport_id` (`.first()`)
 * + 1 index read on `playerAliases.by_alias_normalized_and_sport_id`
 * + 1 `db.get` per alias row it resolves (<= PLAYER_AMBIGUITY_SCAN_LIMIT)
 * = 2 ops for a name nobody answers to, up to 10 for one a crowd answers to.
 *
 * The alias leg used to `.collect()`, which is one op but an unbounded number
 * of `db.get`s behind it: one shared key held by a thousand rows was a thousand
 * ops from a single alias. It now reads a bounded WINDOW, like the team side's
 * `findTeamsByAlias` and like `sameNamePlayers` one screen up in this file —
 * `PLAYER_AMBIGUITY_SCAN_LIMIT` rather than the team side's 16, because that is
 * the window every other `playerAliases` read in this module already uses and
 * two windows for one idea is one more number to look up.
 *
 * That is what makes the callers' own caps bind: `aliasesInUse` loops at most
 * `MAX_PLAYER_ALIASES` (32) entries, so 32 x 10 = 320 ops at worst, inside the
 * ~900-op comfortable band without a separate read budget. The team side needs
 * one (`TEAM_NAME_LOOKUP_READ_BUDGET`) because its list is twice as long and
 * its window twice as wide.
 *
 * A holder past the window is not reported, exactly as a holder whose row is
 * gone is not. Both are the same shape of answer this note has always given:
 * it names ONE other holder, and it was never a census.
 */
export async function findAliasCollision(
  ctx: QueryCtx | MutationCtx,
  args: {
    sportId: Id<"selectorOptions">;
    aliases: ReadonlyArray<string>;
    /** The name being loaded — a row that shares it is a same-name case, not
     *  an alias collision, and is reported by the caller's own candidate scan. */
    nameNormalized?: string;
    selfId?: Id<"players">;
  },
): Promise<Doc<"players"> | null> {
  for (const alias of args.aliases) {
    const key = normalizePlayerName(alias);
    if (!key || key === args.nameNormalized) continue;

    const byName = await ctx.db
      .query("players")
      .withIndex("by_name_normalized_and_sport_id", (q) =>
        q.eq("nameNormalized", key).eq("sportId", args.sportId),
      )
      .first();
    if (byName && byName._id !== args.selfId) return byName;

    const byAlias = await ctx.db
      .query("playerAliases")
      .withIndex("by_alias_normalized_and_sport_id", (q) =>
        q.eq("aliasNormalized", key).eq("sportId", args.sportId),
      )
      // NEO-296: a WINDOW, not a collect — the reads behind it are one
      // `db.get` each. See the header for the arithmetic.
      .take(PLAYER_AMBIGUITY_SCAN_LIMIT);
    for (const row of byAlias) {
      if (row.playerId === args.selfId) continue;
      const other = await ctx.db.get(row.playerId);
      if (other) return other;
    }
  }
  return null;
}

/**
 * NEO-254 — who else in this sport already answers to these names.
 *
 * Advisory only, for the note the player editor shows beside its alias box.
 * A shared alias is legal and often deliberate (both Griffeys answer to "Ken
 * Griffey"), but an operator typing one should know it is shared rather than
 * finding out from a review queue three sets later.
 *
 * Returns at most one other player per alias — the note says "X also answers
 * to that name", and a second name would not change what the operator does.
 */
export const aliasesInUse = query({
  args: {
    sportId: v.id("selectorOptions"),
    aliases: v.array(v.string()),
    /** The row being edited, which does not collide with itself. */
    selfId: v.optional(v.id("players")),
  },
  returns: v.array(v.object({ alias: v.string(), name: v.string() })),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    // Bounded like every other alias read: the caller is a form, and an
    // unbounded list would be one index read per entry.
    const aliases = args.aliases.slice(0, MAX_PLAYER_ALIASES);
    const out: Array<{ alias: string; name: string }> = [];
    for (const alias of aliases) {
      const other = await findAliasCollision(ctx, {
        sportId: args.sportId,
        aliases: [alias],
        ...(args.selfId ? { selfId: args.selfId } : {}),
      });
      if (other) out.push({ alias: alias.trim(), name: other.name });
    }
    return out;
  },
});

/**
 * NEO-254 — refuse a birth year that cannot be one.
 *
 * Shared by the three write paths that accept one (`findOrCreate`,
 * `createByAdmin`, `savePlayerFields`) so they cannot disagree about what
 * the column holds — the same drift the two career-year floors had before
 * `lib/players/career-years.ts` existed.
 *
 * The refusal carries the value, which is both safe and useful here: it is a
 * NUMBER the operator just typed, not a name, so there is nothing in it to
 * leak, and seeing it back is how they spot the transposed digits.
 */
function assertBirthYear(birthYear: number): void {
  const maxYear = maxBirthYear();
  if (
    !Number.isInteger(birthYear) ||
    birthYear < MIN_BIRTH_YEAR ||
    birthYear > maxYear
  ) {
    throw new ConvexError(
      `A birth year must be a whole year between ${MIN_BIRTH_YEAR} and ${maxYear}.`,
    );
  }
}

/** NEO-792 — the longest country a player may carry ("Bosnia and Herzegovina" fits with room). */
export const MAX_PLAYER_COUNTRY_LENGTH = 80;

/**
 * NEO-792 — a player's country as it is stored: trimmed, never empty, bounded.
 * Shared by `savePlayerFields` and the loader so the two cannot disagree.
 * `who` names the loader row in a refusal (` for "q42"`); the value itself is
 * never echoed.
 */
export function normalizePlayerCountry(raw: string, who = ""): string {
  const country = raw.trim();
  if (country.length === 0) {
    throw new ConvexError(`A player's country${who} is empty.`);
  }
  if (country.length > MAX_PLAYER_COUNTRY_LENGTH) {
    throw new ConvexError(
      `A player's country${who} is ${country.length} characters; the limit is ${MAX_PLAYER_COUNTRY_LENGTH}.`,
    );
  }
  return country;
}

/** NEO-792 — career years as text, for a conflict or disagreement line: "2004-2019", "2004-", "-2019". */
export function careerYearsText(c: { from?: number; to?: number }): string {
  return `${c.from ?? ""}-${c.to ?? ""}`;
}

/**
 * NEO-792 — a player's career years as they are stored: whole years inside the
 * career-year bounds every stint uses, `from` no later than `to`, at least one
 * of the two present. Returns only the keys that are present. Shared by
 * `savePlayerFields` and the loader.
 */
export function normalizePlayerCareerYears(
  raw: { from?: number; to?: number },
  who = "",
): { from?: number; to?: number } {
  const { from, to } = raw;
  if (from === undefined && to === undefined) {
    throw new ConvexError(`A player's career years${who} need a start year, an end year, or both.`);
  }
  const maxYear = maxCareerYear();
  for (const year of [from, to]) {
    if (year === undefined) continue;
    if (!Number.isInteger(year) || year < MIN_CAREER_YEAR || year > maxYear) {
      throw new ConvexError(
        `A player's career years${who} must be whole years between ${MIN_CAREER_YEAR} and ${maxYear}.`,
      );
    }
  }
  if (from !== undefined && to !== undefined && to < from) {
    throw new ConvexError(`A player's career years${who} cannot end before they start.`);
  }
  return {
    ...(from !== undefined ? { from } : {}),
    ...(to !== undefined ? { to } : {}),
  };
}

/**
 * NEO-254 — is this name a question rather than a lookup?
 *
 * True when two or more `players` rows already share it in this sport. The
 * LIVE answer, read from the index at the moment it is asked — deliberately
 * not the stored `enrichment.existingCandidates` marker, which is only as good
 * as the moment it was written.
 *
 * That distinction is the whole reason this exists. The marker is attached
 * when a review row is enqueued and refreshed when its lookup lands, and
 * between those two points a preload run, another operator's commit, or a
 * merge can turn an ordinary name into an ambiguous one. Anything that would
 * CREATE a row off the back of "this name is fine" has to ask the index, not
 * the marker — otherwise a bulk action mints a duplicate for a name that
 * became ambiguous five seconds ago, which is the failure this ticket is
 * about, arriving one deploy later.
 */
export async function isAmbiguousPlayerName(
  ctx: QueryCtx | MutationCtx,
  name: string,
  sportId: Id<"selectorOptions">,
): Promise<boolean> {
  const normalized = normalizePlayerName(name);
  if (!normalized) return false;
  return (await sameNamePlayers(ctx, normalized, sportId)).length > 1;
}

/** NEO-463 — rows a fragment check reads from `search_name`, per search term. */
export const NAME_FRAGMENT_SCAN_LIMIT = 32;

/** NEO-463 — the ConvexError `data.code` for a refused one-word name. */
export const PLAYER_NAME_FRAGMENT = "PLAYER_NAME_FRAGMENT";

/**
 * NEO-463 — the fuller-named players in this sport that a single-token `name`
 * is the first or last token of, and whether that list is complete. Empty and
 * untruncated for a name of two or more tokens.
 *
 * Reads the existing `search_name` index (filtered by sport, bounded) and
 * checks tokens in memory with `fragmentMatches`; the index finds rows that
 * CONTAIN the word, the helper keeps the ones where it is the first or last
 * name. Two search texts at most: the word as typed and, when folding changes
 * it ("José" → "jose"), the folded word, because the search index does not
 * fold accents the way `entityNameTokens` does. Terms that differ only in
 * case are one search ("Walker" / "walker"): the index is case-insensitive,
 * so the second read would return the same rows and double the cost.
 *
 * `truncated` is true when any search filled `NAME_FRAGMENT_SCAN_LIMIT`: the
 * index had more rows than were read, so a common surname ("Smith") may hide
 * the very player the operator means. The matches found are still a real
 * clash, so callers refuse on them; they just must not present the list as
 * the whole answer.
 *
 * Home sport only, like `search`'s index leg. A multi-sport member (NEO-313)
 * is not consulted; the clash this guards is the common one, a surname typed
 * for a player of the same sport.
 */
export async function nameFragmentScan(
  ctx: QueryCtx | MutationCtx,
  name: string,
  sportId: Id<"selectorOptions">,
): Promise<{
  matches: Array<{ _id: Id<"players">; name: string; birthYear?: number }>;
  truncated: boolean;
}> {
  const tokens = nameFragmentTokens(name);
  if (tokens.length !== 1) return { matches: [], truncated: false };

  // The typed word itself, minus a trailing suffix word ("Walker Jr." → "Walker").
  const words = name.trim().split(/\s+/);
  const kept =
    words.length > 1 && isGenerationalSuffix(words[words.length - 1]) ? words.slice(0, -1) : words;
  const typed = kept.join(" ").replace(/[.,]+$/, "");
  const terms: string[] = [];
  const termKeys = new Set<string>();
  for (const term of [typed, tokens[0]]) {
    const key = term.toLowerCase();
    if (term.length === 0 || termKeys.has(key)) continue;
    termKeys.add(key);
    terms.push(term);
  }

  const seen = new Set<string>();
  const rows: Array<Doc<"players">> = [];
  let truncated = false;
  for (const term of terms) {
    const hits = await ctx.db
      .query("players")
      .withSearchIndex("search_name", (q) => q.search("name", term).eq("sportId", sportId))
      .take(NAME_FRAGMENT_SCAN_LIMIT);
    if (hits.length >= NAME_FRAGMENT_SCAN_LIMIT) truncated = true;
    for (const hit of hits) {
      if (seen.has(hit._id)) continue;
      seen.add(hit._id);
      rows.push(hit);
    }
  }
  return {
    matches: fragmentMatches(name, rows).map((p) => ({
      _id: p._id,
      name: p.name,
      ...(p.birthYear !== undefined ? { birthYear: p.birthYear } : {}),
    })),
    truncated,
  };
}

/** NEO-463 — `nameFragmentScan`'s matches alone, for callers that only ask "any clash?". */
export async function nameFragmentMatches(
  ctx: QueryCtx | MutationCtx,
  name: string,
  sportId: Id<"selectorOptions">,
): Promise<Array<{ _id: Id<"players">; name: string }>> {
  return (await nameFragmentScan(ctx, name, sportId)).matches;
}

/**
 * NEO-463 — refuse a one-word name that clashes with a fuller-named player,
 * unless the operator said it is a one-name player. Call on an INSERT branch
 * only: an exact-name link never reaches here.
 *
 * The refusal is structured (`data.code`), so callers branch on the code and
 * never on message text. The matches are names and ids of rows the admin
 * caller can already search, so returning them leaks nothing. When the read
 * was truncated the list is withheld (`matches: []`, `truncated: true`) and
 * the caller falls back to asking for the whole name; the refusal stands.
 *
 * The message is fixed text, never the name: it reaches Sentry and the
 * browser console through Convex's error path, like the length refusals.
 */
export async function assertNotNameFragment(
  ctx: MutationCtx,
  name: string,
  sportId: Id<"selectorOptions">,
  oneNamePlayer: true | undefined,
): Promise<void> {
  if (oneNamePlayer === true) return;
  const { matches, truncated } = await nameFragmentScan(ctx, name, sportId);
  if (matches.length === 0) return;
  throw new ConvexError({
    code: PLAYER_NAME_FRAGMENT,
    message:
      "This name matches a fuller player on file. Pick that player, or confirm this is a one-name player.",
    matches: truncated ? [] : matches,
    truncated,
  });
}

/**
 * NEO-463 — the picker's and add form's pre-check for a one-word name.
 * `isFragment` is true only when the name is one token AND clashes; a
 * mononym with no clash reads `{ isFragment: false, matches: [], truncated: false }`.
 * A truncated read keeps `isFragment` but withholds the list (`matches: []`).
 */
export const nameFragmentCheck = query({
  args: {
    name: v.string(),
    sportId: v.id("selectorOptions"),
  },
  returns: v.object({
    isFragment: v.boolean(),
    matches: v.array(
      v.object({ _id: v.id("players"), name: v.string(), birthYear: v.optional(v.number()) }),
    ),
    /**
     * A search read filled its bound, so the list is not the whole answer and
     * is withheld (`matches: []`): the UI asks for the whole name instead.
     */
    truncated: v.boolean(),
  }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    // Same bounds the writes apply, so a pasted essay never reaches the index.
    const name = clampSearchQuery(args.name).trim();
    if (!name || !isSingleToken(name)) return { isFragment: false, matches: [], truncated: false };
    const { matches, truncated } = await nameFragmentScan(ctx, name, args.sportId);
    return { isFragment: matches.length > 0, matches: truncated ? [] : matches, truncated };
  },
});

/**
 * NEO-254 — pick the one candidate a birth year identifies, if it identifies
 * exactly one.
 *
 * A birth year is the only thing on a player row that reliably separates two
 * people with one name, which is why the preload writes it. It disambiguates
 * only when it is DECISIVE: two rows sharing both the name and the year are
 * still a question, and a year that matches nothing is not evidence that the
 * caller means a new person — the existing rows may simply predate the column.
 * Both of those return null, and the caller refuses rather than guessing.
 */
function candidateForBirthYear(
  candidates: ReadonlyArray<Doc<"players">>,
  birthYear: number | undefined,
): Doc<"players"> | null {
  if (birthYear === undefined) return null;
  const hits = candidates.filter((p) => p.birthYear === birthYear);
  return hits.length === 1 ? hits[0] : null;
}

/**
 * NEO-254 — adopt one of these rows, fork a new one, or refuse: the decision
 * `createByAdmin` makes, and ONLY `createByAdmin`.
 *
 * Returns the row to adopt, `null` to insert a new one, or throws when the
 * question cannot be answered from what is on file.
 *
 * ## Why this differs from `findOrCreate`
 *
 * `findOrCreate` backs the pickers, whose job is to LINK a card to a player.
 * One match there is an answer and it adopts, full stop — a picker that forked
 * a second row because a birth year disagreed would mint duplicates from a
 * typo, in a control the operator uses hundreds of times a session.
 *
 * `createByAdmin` backs the Player Management add form, whose job is to CREATE.
 * That form has already shown the operator the row they are about to duplicate
 * — the near-match panel promotes "Open {name}" to the primary — and creation
 * only happens if they then press "Create anyway". So a birth year arriving
 * here is not a hint, it is the operator saying "I have seen that row, and this
 * is a different man born in {year}". Adopting anyway made that button unable
 * to do what it says, and left plan decision 3's identity rule (a distinct
 * birth year means a distinct person) unreachable from the UI: the "Same name,
 * different people" panel could only ever be produced by the preload.
 *
 * ## An ABSENT year on the candidate counts as different
 *
 * One candidate, no `birthYear` on it, and the operator explicitly asks to
 * create anyway with 1975. It would be possible to read that as "the row you
 * already have is probably this man, we just never recorded his year" — but
 * that reading discards an explicit human gesture in favour of a guess about a
 * missing field, on the one screen whose entire purpose is telling same-named
 * people apart. The operator can see the existing row; they pressed the button
 * that says "anyway". So it forks, and the undated row is left exactly as it
 * was.
 *
 * That leniency does NOT extend past one candidate. With several rivals the
 * form offers no way to rule on each, and an undated one could be the very man
 * being added — so any candidate missing a year, with no exact match, is a
 * refusal rather than a fork.
 */
function adoptOrForkOnCreate(
  candidates: ReadonlyArray<Doc<"players">>,
  birthYear: number | undefined,
  name: string,
): Doc<"players"> | null {
  if (candidates.length === 0) return null;

  // The name is what the CALLER typed, so echoing it leaks nothing they do not
  // already hold — unlike the other rows' `createdByUserId`, which is why this
  // counts them rather than listing them.
  const refuse = (): never => {
    throw new ConvexError(
      `${candidates.length} players are already filed under ${name}. Pick the right one instead of adding another.`,
    );
  };

  if (birthYear === undefined) {
    // No tiebreaker offered. One row is the row; several is a question.
    if (candidates.length === 1) return candidates[0];
    return refuse();
  }

  const hits = candidates.filter((p) => p.birthYear === birthYear);
  // Exactly one row IS this man — adopt it, however many rivals there were.
  if (hits.length === 1) return hits[0];
  // Two rows share the name AND the year. The tiebreaker does not tie-break,
  // and forking would add a third indistinguishable row.
  if (hits.length > 1) return refuse();

  // Nothing on file has this year.
  if (candidates.length === 1) return null; // fork — see the note above.
  // Every rival is dated and none of them is this year, so none of them is
  // this man. Anything undated could be, and is not ours to rule out.
  if (candidates.every((p) => p.birthYear !== undefined)) return null;
  return refuse();
}

/**
 * Bound on a player name — same value and same reasoning as
 * `teams.MAX_TEAM_NAME_LENGTH`. Over-length is refused rather than trimmed:
 * silently storing something other than what was typed is how a mangled name
 * becomes canonical for every listing title and spine label downstream.
 *
 * NEO-251 moved the NUMBER to `lib/players/name-limits.ts` and re-exports it
 * here. It is no longer only an operator-typed bound: the SportLots parser
 * refuses an over-length subject against it, and the pairing modal's custom
 * roster field refuses one too, so an adapter or an operator cannot produce a
 * name the mutations below would then reject at the end of a 900-card commit.
 * Three enforcement points that must not be able to disagree therefore need
 * one home, and it cannot be this file — the modal is a browser bundle and
 * this module pulls in `./_generated/server`.
 */
export { MAX_PLAYER_NAME_LENGTH } from "../lib/players/name-limits";

/**
 * Create-if-missing player by name + sport. Idempotent — calling twice
 * with the same inputs returns the same id.
 *
 * NEO-220 corrected a stale claim here: this is NOT what the checklist
 * commit path calls. `commitCardChecklistFinalize` inserts into `players`
 * directly (see the player loop in `selectorOptions.ts`), already enriched.
 * The ONLY caller of this mutation is `SetSelector/PlayerPicker`'s "+ Create"
 * row, reached from the card drawer, the attention walker's
 * `UnreviewedNameFixer`, and the checklist quick-add form — every one of them
 * under `/admin/set-builder`.
 *
 * Cross-user note: the row this returns may have been created by a
 * different user. That's intentional — see playerDocPublicValidator's
 * docstring. Do NOT add per-user state to the returned row.
 */
export const findOrCreate = mutation({
  args: {
    name: v.string(),
    sportId: v.id("selectorOptions"),
    /**
     * NEO-254 — which of several same-name players the caller means.
     *
     * Consulted ONLY when the name is ambiguous (two or more rows already
     * share it in this sport). With no match it is stored on the new row; with
     * exactly one match it is ignored, because one match was never a question
     * and letting a mistyped year fork a second row would defeat the dedupe
     * this mutation exists for.
     */
    birthYear: v.optional(v.number()),
    /**
     * NEO-463 — the operator confirmed a one-word name is a one-name player,
     * not a piece of a fuller-named player it clashes with. Consulted only on
     * the insert branch; without it a clashing one-word name is refused with
     * `data.code === "PLAYER_NAME_FRAGMENT"`.
     */
    oneNamePlayer: v.optional(v.literal(true)),
  },
  returns: v.id("players"),
  handler: async (ctx, args): Promise<Id<"players">> => {
    /**
     * NEO-208 left this at signed-in while raising its `teams.findOrCreate`
     * twin to admin, on the reasoning that this one scheduled no enrichment
     * and so gained no cost vector. NEO-220 gives it that enrichment (below),
     * which retires the reasoning along with the asymmetry.
     *
     * `requireAdmin`, for the two reasons the teams twin already carries:
     * sign-up is open, so "signed in" is not a meaningful bound on who may
     * create globally-shared rows; and the insert branch now enqueues pooled
     * Wikidata work whose CONCURRENCY — not total volume — `wikidataPool`
     * bounds. Nothing legitimate loses access: every caller is
     * `SetSelector/PlayerPicker`, mounted only under `/admin/set-builder`,
     * whose sibling mutations (`addCustomCard`, `updateCard`) are already
     * `requireAdmin` — a non-admin who reached this could create a player but
     * could not attach it to anything.
     */
    const userId = await requireAdmin(ctx);

    const name = args.name.trim();
    if (name.length === 0) {
      throw new ConvexError("A player name is required.");
    }
    if (name.length > MAX_PLAYER_NAME_LENGTH) {
      // The LENGTH, never the name: this string reaches Sentry and the browser
      // console through Convex's error path. Same bound and same reasoning as
      // `createByAdmin` below and `teams.findOrCreate`; over-length is refused
      // rather than trimmed, because silently storing something other than
      // what was typed is how a mangled name becomes canonical.
      throw new ConvexError(
        `A player name is ${name.length} characters; the limit is ${MAX_PLAYER_NAME_LENGTH}.`,
      );
    }

    // `sportId` is a bare `v.id("selectorOptions")` — the validator proves it
    // is an id in that table, not that it points at a SPORT. A player hung off
    // a variantType row is unreachable by `list`, `search` and
    // `findByNameAndSport`, all of which key on the sport row id, so it would
    // be an orphan. Same check `createByAdmin` and `teams.findOrCreate` make.
    const sportRow = await ctx.db.get(args.sportId);
    if (!sportRow || sportRow.level !== "sport") {
      throw new ConvexError("A player must be created under a sport.");
    }

    // NEO-254: refused before it is used to disambiguate OR stored. A bad year
    // that merely failed to match would silently become "no tiebreaker" and
    // the caller would get an ambiguity error naming the wrong problem.
    if (args.birthYear !== undefined) assertBirthYear(args.birthYear);

    const normalized = normalizePlayerName(name);
    /**
     * NEO-254 — the compound index, bounded, instead of `by_name_normalized`
     * collected across every sport and then filtered in memory. Two changes in
     * one: the read is narrow (a common surname matches in every sport we
     * track), and it can SEE that there is more than one match instead of
     * calling `.find` and taking whichever row came back first.
     */
    const candidates = await sameNamePlayers(ctx, normalized, args.sportId);
    // NOT enqueued — see the creation-only note on the insert below.
    if (candidates.length === 1) return candidates[0]._id;
    if (candidates.length > 1) {
      /**
       * NEO-254 — two or more people are already filed under this name, and
       * this mutation has no way to know which one a typeahead meant.
       *
       * Returning the first row is the failure this guard exists to stop: it
       * attaches a card to a player who did not appear on it, silently, and
       * the operator's only clue is a career history that grows a team the man
       * never played for. Refusing is the honest answer — the picker's search
       * already lists both rows, so the way forward is to pick one.
       *
       * A `birthYear` settles it when it is decisive; see
       * `candidateForBirthYear` for why "matches nothing" is not decisive.
       */
      const byBirthYear = candidateForBirthYear(candidates, args.birthYear);
      if (byBirthYear) return byBirthYear._id;
      // The name is what the CALLER typed, so echoing it leaks nothing they do
      // not already hold — unlike the other rows' `createdByUserId`, which is
      // why this counts rather than lists them.
      throw new ConvexError(
        `${candidates.length} players are already filed under ${name}. Pick the right one instead of adding another.`,
      );
    }

    // NEO-463 — insert branch only: an exact-name match returned above.
    await assertNotNameFragment(ctx, name, args.sportId, args.oneNamePlayer);

    const id = await ctx.db.insert("players", {
      name,
      nameNormalized: normalized,
      sportId: args.sportId,
      ...(args.birthYear !== undefined ? { birthYear: args.birthYear } : {}),
      createdByUserId: userId,
      lastUpdated: Date.now(),
    });

    // An audit trail for a shared-row creation an operator triggers from a
    // typeahead. Structured JSON, not concatenation — the name is operator
    // input and must not be able to shape a log line.
    console.log(
      JSON.stringify({ msg: "player_created", playerId: id, sportId: args.sportId, userId }),
    );

    /**
     * NEO-220 — enrich the player we just INSERTED, and only that.
     *
     * This was the last player-creation path in the product with no enrichment
     * at all, and the quick-add form is what made that matter: a player born
     * from this picker stayed BARE forever — no career teams, no Hall of Fame
     * flag, no Wikidata id — because enrichment fires only at creation and
     * nothing re-enriches a known player (the admin Re-enrich button was
     * removed 2026-12-09). Every other route
     * already covers itself: the review wizard enriches before its insert
     * (`processEntityReviewQueue` → `lookupPlayerEnrichment`), the commit
     * prelude inserts already-enriched rows, and `createByAdmin` enqueues.
     * Reusing that same enqueue verbatim rather than inventing another.
     *
     * The early `return existing._id` above is what makes this honour
     * `enqueueEnrichment`'s CREATION-ONLY contract (see the contract note in
     * `wikidataPool.ts`): a player this mutation FOUND leaves without being
     * enqueued. Jason, 2026-09-02: "if the player is already known we should
     * not try to look up the data again."
     *
     * There is no `force` arg: the Re-enrich buttons that set it were removed
     * (Jason, 2026-12-09), so nothing can re-enrich a known player.
     * Scheduled rather than awaited inline because enrichment is a network
     * round-trip and this is a mutation.
     */
    await ctx.scheduler.runAfter(0, internal.wikidataPool.enqueueEnrichment, {
      playerIds: [id],
    });

    return id;
  },
});

/**
 * NEO-873 — how many team documents ONE NAME may consult across ALL the
 * card-year team rules that run on it (4, 5a, 6, 6b, or Tidy's rule-4 read
 * `playersOnCardTeamInYear`) before it answers. One number, one allowance per
 * name (`NameTeamAllowance`): the distinct teams (and franchise lookup rows)
 * the name's rules consult ADD UP across the rules, they are not allowed
 * afresh to each. It replaces the old 8 (rules 4 and 6) and 24 (rules 5a and
 * 6b), which were EVIDENCE caps.
 *
 * ## What the number buys
 *
 * Jason, 2026-12-17, asked what should happen when the team checks run out of
 * reads: "how do we fix it so we don't run out of read? we need accuracy". The
 * answer is that a rule reads EVERY namesake's whole career before it speaks,
 * and the number is large enough that no real name reaches it: a name costs
 * one `db.get` per DISTINCT team across its namesakes' stints (the stints
 * ride on the player documents, already loaded), and on production reference
 * data the most any (name, sport) group needs is 35. Three quarters of a
 * thousand is more than twenty times that.
 *
 * ## Whole or never
 *
 * A rule never answers from a partial read. Three outcomes, decided BEFORE it
 * reads anything (`admitTeamRule`, from `ruleTeamBound`, which reads nothing):
 *
 *  - the name needs more than this many reads, counting what its earlier rules
 *    already consulted → the rule CANNOT finish, on any transaction.
 *    Fail-safe: no link, the card stays pink for a person.
 *  - the name fits, but this transaction has already spent enough that the
 *    name does not fit in what is left → DEFER. The caller that can resume
 *    (the commit prelude's page, the parallel build's page, the gate's next
 *    slice, Tidy's next open) re-asks the name on a fresh transaction, where
 *    it is the first name and always fits.
 *  - otherwise the rule runs on its full evidence.
 *
 * Charged on CONSULTATION, not on the read, as the old 8-team allowance
 * was (NEO-296): a team already in the memo still counts toward the name, so
 * a name's answer never depends on what earlier names warmed.
 */
export const NAMESAKE_TEAM_READS_PER_NAME = 768;

/**
 * NEO-296 (audit condition 2) — how many team documents the card-year rules
 * may actually READ in ONE TRANSACTION, across every name they narrow.
 *
 * ## Reaching it ENDS THE PAGE. It never degrades an answer.
 *
 * A spent shared counter that changes ANSWERS is position-dependence: a name
 * that resolved at position 5 would stop resolving at position 280, and the
 * boundary would move with the page size. So a name that does not fit in what
 * is left of the transaction is DEFERRED whole (`transactionBudgetExhausted`)
 * and the caller walks it again from a fresh cache, where it gets exactly the
 * answer it would have got at position 0. Every name a page did reach was
 * fully evaluated.
 *
 * ## The number (NEO-873)
 *
 * It equals `NAMESAKE_TEAM_READS_PER_NAME`, so a name that starts on a fresh
 * cache always fits and a page always makes progress: the first name of every
 * transaction is never deferred. (The test hooks can only LOWER either number.)
 *
 * The check is made BEFORE each rule, against the rule's own bound
 * (`ruleTeamBound`: the distinct teams it will consult that are not yet in the
 * memo, plus the franchise lookups it has not made), so a name that starts a
 * rule never pushes the transaction past this ceiling. A name's rules share ONE
 * allowance (`NameTeamAllowance`), so even the first name of a page, which is
 * never deferred, reads at most this many team documents (plus the lookup
 * rows) across all of its rules, never this many per rule.
 *
 * ## What a transaction spends (4,096 calls at most)
 *
 * The team reads above are only one part. The namesake window
 * (`namesakesForAutoLink`, 32) costs each printed name up to 3 index reads
 * plus a `db.get` per membership holder (up to 33) and per alias holder (up to
 * 33; a stale membership row adds a get and no namesake, so both lists can be
 * read in full): 69 calls at the very worst, 2-3 on ordinary data.
 *
 *  - Review gate slice (`NAME_REVIEW_SLICE`, 25 names a call): 25 x 69 = 1,725
 *    + 768 team reads + 136 (a franchise lookup is 2 index reads plus up to 16
 *    alias-row gets, metered as max(1, rows), so up to 17 calls the meter does
 *    not count; at most 8 lookups a card: 8 x 17) = about 2,630 at the worst,
 *    about 1,000 on ordinary data.
 *  - Commit prelude page (`PRELUDE_NAMES_PER_PAGE`, 300 names): 300 x 3 = 900
 *    namesake reads on ordinary data + 768 team reads + the preamble beside
 *    them = about 2,100. No meter bounds the namesake reads of a page of names
 *    that ALL sit at the 69 worst (the old 8-window had the same open end: 300
 *    x 19); real data does not.
 *  - Parallel-build born page: see `bornCardQueryReserve`
 *    (parallelChecklistBuild.ts), which admits each card against its own worst
 *    case: 1,114 other reads + 136 lookups + the 768 not yet spent + 69 per
 *    printed name (every one, uncapped; the marketplace splitters give at
 *    most 20): 2,087 for a one-name card, 3,398 for a 20-name one.
 *
 * Counted on the READ, not on the consultation: it is a transaction cost
 * bound, and a memo hit costs the transaction nothing.
 */
export const CARD_YEAR_TEAM_READS_PER_TRANSACTION = 768;

/**
 * NEO-254 — team lookups shared across one commit's worth of narrowing.
 *
 * `keysById` maps a team id to the normalized name keys a card might name it
 * by (the composed full name and the bare nickname).
 *
 * Deliberately mutable and passed by reference: the point is that the second
 * "Bob Allen" in a set pays no READ for a team the first one already resolved.
 *
 * NEO-296 — the `spent` counter that used to live here was a commit-wide
 * budget on EVIDENCE, and it is gone: a shared counter that decides how much
 * evidence a name gets is exactly what made one name's answer depend on how
 * many names came before it. What the cache carries now is a memo plus a
 * transaction READ COUNT, and neither can move an answer:
 *
 *  - `keysById` returns the same keys the read would have, so it changes what
 *    a lookup COSTS, never what it CONCLUDES.
 *  - `reads` is a cost meter. A name that does not fit in what is left of
 *    `budget` does not get a worse answer — it ends the PAGE, and the name is
 *    re-walked in the next transaction. See `CARD_YEAR_TEAM_READS_PER_TRANSACTION`.
 */
export type CardYearTeamCache = {
  /**
   * NEO-574 — the memo entry is the name keys PLUS the team's franchise (rule
   * 6b matches a card's team to a stint's team by franchise as well as by
   * name). `nameKeys` is what the entry used to be on its own.
   */
  keysById: Map<string, { nameKeys: string[]; franchiseId?: string; sportId?: string }>;
  /**
   * NEO-574 — rule 6b's franchise leg: a printed team name -> the ids of the
   * rows it resolves to and their franchises, read once per name per
   * transaction. Keyed by the normalized printed name.
   */
  cardTeamRows: Map<string, { teamIds: string[]; franchiseIds: string[]; fullNameKeys: string[] }>;
  /** Team documents actually read through this cache in this transaction. */
  reads: number;
  /** The ceiling `reads` is measured against; see the constant. */
  budget: number;
  /**
   * NEO-873 — how many team reads ONE NAME may need; `NAMESAKE_TEAM_READS_PER_NAME`
   * unless a test lowered it.
   */
  perName: number;
};

/**
 * `budget` and `perName` can only be made SMALLER than
 * `CARD_YEAR_TEAM_READS_PER_TRANSACTION` / `NAMESAKE_TEAM_READS_PER_NAME`,
 * exactly as `commitCardChecklistPrelude`'s `namesPerPage` can only shrink a
 * page: the ceilings are the transaction's and nothing, test or caller, gets
 * to raise them. `Infinity` for `budget` is the one exception and is
 * deliberate — an UNPAGED caller (the whole-prelude call, and every one-shot
 * caller that shares no cache) has nowhere to resume to, so giving it a
 * ceiling could only degrade an answer. It keeps the unbounded walk it always
 * had, and its `walkBudget` is `Infinity` for the same reason.
 *
 * Neither is ever below 1: a page whose first name cannot read a single team
 * would make no progress, and a page that makes no progress is a livelock.
 */
export function createCardYearTeamCache(opts?: {
  budget?: number;
  perName?: number;
}): CardYearTeamCache {
  const requested = opts?.budget ?? CARD_YEAR_TEAM_READS_PER_TRANSACTION;
  return {
    keysById: new Map(),
    cardTeamRows: new Map(),
    reads: 0,
    budget:
      requested === Number.POSITIVE_INFINITY
        ? requested
        : Math.max(1, Math.min(CARD_YEAR_TEAM_READS_PER_TRANSACTION, Math.floor(requested))),
    perName: Math.max(
      1,
      Math.min(NAMESAKE_TEAM_READS_PER_NAME, Math.floor(opts?.perName ?? NAMESAKE_TEAM_READS_PER_NAME)),
    ),
  };
}

/** What the card-year narrowing concluded about a set of same-name rows. */
export type CardYearNarrowing = {
  /**
   * The one row the card's year (and, where it broke a tie, the team printed
   * on it) identifies — or null, meaning "a human decides".
   */
  playerId: Id<"players"> | null;
  /**
   * The candidates KNOWN to have been on a roster in the card's year.
   *
   * A candidate with no stints on file is absent from this list and still
   * present in the review: unknown is not the same as absent, and the wizard
   * labels only what it can stand behind.
   */
  activePlayerIds: Array<Id<"players">>;
  /**
   * NEO-296 (audit condition 2) — the SHARED cache's transaction read ceiling
   * has too little left for this name's tie-break (NEO-873: the rule's own
   * bound, `ruleTeamBound`, does not fit in what remains), so the tie-break
   * did not run and this answer is NOT this name's final answer.
   *
   * A caller that shares a cache across names MUST treat this as "end the page
   * and walk this name again in the next transaction", never as a result.
   * Reading it as a result is the position-dependence
   * `CARD_YEAR_TEAM_READS_PER_TRANSACTION` exists to prevent — the same name
   * would resolve at the top of a page and go to review at the bottom of one.
   *
   * Absent for every one-shot caller, and for any name that starts on a cache
   * with no reads yet: the first name of a transaction always fits
   * (`NAMESAKE_TEAM_READS_PER_NAME` is no more than the transaction's budget),
   * so it is never deferred.
   *
   * `playerId` is always null with it (NEO-873, rule 5a included, which used
   * to carry the lone survivor): a caller that cannot defer leaves the card
   * unlinked, never answered from a partial read.
   */
  transactionBudgetExhausted?: boolean;
  /**
   * NEO-424 — `playerId` came from the Hall of Fame tie-break (rule 6 below),
   * not from the year or the team. Set only alongside a `playerId`.
   *
   * The review gate turns this into a VISIBLE link (a decided review row the
   * operator can Change) rather than a silent one, because "the famous one"
   * is a weaker kind of evidence than a year or a printed team: it is right
   * for a Frank Thomas insert in a modern set and wrong the day a set prints
   * the other one.
   */
  viaHallOfFame?: boolean;
  /**
   * NEO-490 — `playerId` came from the career-team tie-break (rule 6b): the
   * one namesake with a stint, in any year, on a team the card names. Set
   * only alongside a `playerId`. Like `viaHallOfFame` the gate shows it as a
   * decided row the operator can Change ("played for the Houston Astros"),
   * because a career is weaker evidence than the card's own year.
   *
   * NEO-861 — also set by rule 5a: the lone active namesake never played for
   * the card's team and exactly one other namesake did, so the link goes to
   * that one, shown the same way.
   */
  viaCareerTeam?: boolean;
};

/**
 * One memoised team read for the card-year rules. A memo hit costs the
 * transaction nothing; an actual document read moves `cache.reads`, the meter
 * every rule shares. A vanished team is remembered as having no keys.
 */
async function memoTeam(
  ctx: QueryCtx | MutationCtx,
  cache: CardYearTeamCache,
  teamId: Id<"teams">,
): Promise<{ nameKeys: string[]; franchiseId?: string; sportId?: string }> {
  const key = teamId as string;
  const hit = cache.keysById.get(key);
  if (hit) return hit;
  cache.reads++;
  const team = await ctx.db.get(teamId);
  // NEO-861 — `sportId` is the team's sport; a vanished row has none.
  const entry: { nameKeys: string[]; franchiseId?: string; sportId?: string } = team
    ? {
        nameKeys: [normalizeEntityName(teamFullName(team)), normalizeEntityName(team.name)],
        ...(team.franchiseId ? { franchiseId: team.franchiseId as string } : {}),
        sportId: team.sportId as string,
      }
    : { nameKeys: [] };
  cache.keysById.set(key, entry);
  return entry;
}

/**
 * NEO-574 — the most distinct printed team names whose rows rule 6b looks up
 * for its franchise leg, per name. More than this and the extra names are
 * matched on the name keys alone, which can only make 6b link FEWER cards.
 * Rule 5a (NEO-861) moves a link on that evidence, so it stands down instead.
 */
export const CARD_TEAM_ROW_LOOKUPS_PER_NAME = 8;

/** NEO-861 — the rows one printed name's lookup reads; a full answer may have been cut. */
const CARD_TEAM_ROWS_PER_LOOKUP = 4;

/**
 * NEO-254 — the most team names one player's cards pool (the gate and the
 * commit prelude). A pool AT this size may have dropped names, so rule 5a
 * (NEO-861), which needs every printed team, stands down.
 */
export const MAX_CARD_TEAM_NAMES_PER_PLAYER = 8;

/** What a card-year team rule will cost, worked out BEFORE it reads anything. */
export type RuleTeamBound = {
  /**
   * The distinct teams the rule consults, plus the lookup rows its franchise
   * leg may read, whatever the memo holds. Charged on consultation, like the
   * per-name allowance: the same name gets the same verdict wherever it sits.
   */
  consulted: number;
  /**
   * The team and lookup-row reads the rule can still cause: the consulted teams
   * the memo does not hold yet, and the franchise lookups not yet made. What
   * the transaction's meter will move by, at most.
   */
  reads: number;
  /**
   * The distinct team ids the rule consults, and the (normalized) printed team
   * names its franchise leg looks up. `admitTeamRule` measures them against the
   * NAME's allowance, which every rule on the name shares.
   */
  teamIds: ReadonlySet<string>;
  lookupNames: ReadonlyArray<string>;
};

/**
 * NEO-873 — the team documents ONE NAME has consulted so far, across every
 * card-year rule that runs on it (4, 5a, 6, 6b, Tidy's `playersOnCardTeamInYear`),
 * against `cache.perName` (`NAMESAKE_TEAM_READS_PER_NAME`).
 *
 * One of these per NAME, created by the function that answers the name and
 * threaded through its rules: the allowance is for the name, not for each rule,
 * so a name cannot spend it once in rule 4 and again in rule 6b. `teams` holds
 * the distinct team ids consulted; `lookups` the printed team names whose
 * franchise rows were looked up (each costs `CARD_TEAM_ROWS_PER_LOOKUP`, the
 * most rows a lookup reads). Both are charged on CONSULTATION, memo hit or not
 * (NEO-296): a name's answer never depends on what earlier names warmed.
 */
export type NameTeamAllowance = {
  teams: Set<string>;
  lookups: Set<string>;
};

export function createNameTeamAllowance(): NameTeamAllowance {
  return { teams: new Set(), lookups: new Set() };
}

/** Team documents and lookup rows this name has consulted so far. */
function allowanceUsed(allowance: NameTeamAllowance): number {
  return allowance.teams.size + allowance.lookups.size * CARD_TEAM_ROWS_PER_LOOKUP;
}

/**
 * One consultation of a team by a rule's loop. False means the name's allowance
 * is spent and this team would be one more than it: the rule is blown.
 */
function consultTeam(
  cache: CardYearTeamCache,
  allowance: NameTeamAllowance,
  teamId: string,
): boolean {
  if (allowance.teams.has(teamId)) return true;
  if (allowanceUsed(allowance) >= cache.perName) return false;
  allowance.teams.add(teamId);
  return true;
}

/**
 * NEO-873 (D1) — the cost of one rule, from the stints it iterates, with NO
 * reads. `teamIds` is every team the rule will consult (duplicates fine: it
 * counts distinct ones). `lookups` is the rule's franchise leg (rules 5a and
 * 6b): the printed team names it looks up as rows of `sportId`, at most
 * `CARD_TEAM_ROW_LOOKUPS_PER_NAME` names, `CARD_TEAM_ROWS_PER_LOOKUP` rows each;
 * with no sport there is no leg and no cost.
 *
 * An OVER-estimate by design (a candidate stops being read at its first
 * matching stint, which only makes the real cost smaller): it can end a page
 * early, never move an answer.
 */
export function ruleTeamBound(
  cache: CardYearTeamCache,
  teamIds: Iterable<Id<"teams">>,
  lookups?: { printedNames: ReadonlyArray<string>; sportId: Id<"selectorOptions"> | undefined },
): RuleTeamBound {
  const distinct = new Set<string>();
  for (const id of teamIds) distinct.add(id as string);
  let uncachedTeams = 0;
  for (const id of distinct) if (!cache.keysById.has(id)) uncachedTeams++;
  let lookupConsulted = 0;
  let lookupReads = 0;
  if (lookups?.sportId) {
    const names = new Set<string>();
    for (const raw of lookups.printedNames) {
      const norm = normalizeEntityName(raw);
      if (norm) names.add(norm);
    }
    let uncachedNames = 0;
    for (const norm of names) if (!cache.cardTeamRows.has(norm)) uncachedNames++;
    lookupConsulted = Math.min(names.size, CARD_TEAM_ROW_LOOKUPS_PER_NAME) * CARD_TEAM_ROWS_PER_LOOKUP;
    lookupReads = Math.min(uncachedNames, CARD_TEAM_ROW_LOOKUPS_PER_NAME) * CARD_TEAM_ROWS_PER_LOOKUP;
  }
  const lookupNames: string[] = [];
  if (lookups?.sportId) {
    for (const raw of lookups.printedNames) {
      const norm = normalizeEntityName(raw);
      if (norm && !lookupNames.includes(norm)) lookupNames.push(norm);
    }
  }
  return {
    consulted: distinct.size + lookupConsulted,
    reads: uncachedTeams + lookupReads,
    teamIds: distinct,
    lookupNames,
  };
}

/**
 * NEO-873 (D1) — the one admission test every card-year team rule makes before
 * it reads:
 *
 *  - `"blown"`: the rule needs more than `cache.perName` once what the NAME has
 *    already consulted in its earlier rules (`allowance`) is counted: teams the
 *    name has not consulted yet, plus the lookup rows of printed names it has
 *    not looked up yet. It cannot finish on ANY transaction, so it answers
 *    nobody (fail-safe: the card stays for a person).
 *  - `"defer"`: the name did not start on a fresh cache (`startedFresh` false:
 *    earlier names have read already) and the rule's remaining reads do not fit
 *    in `cache.budget`. The caller that can resume ends its page and re-asks
 *    the name on a fresh transaction.
 *  - `"run"` otherwise. A name that starts on a fresh cache is never deferred:
 *    the budget is at least the per-name ceiling, so the first name of every
 *    transaction finishes and a page always makes progress.
 */
type TeamRuleAdmission = "run" | "blown" | "defer";
function admitTeamRule(
  cache: CardYearTeamCache,
  startedFresh: boolean,
  bound: RuleTeamBound,
  allowance: NameTeamAllowance,
): TeamRuleAdmission {
  let newTeams = 0;
  for (const id of bound.teamIds) if (!allowance.teams.has(id)) newTeams++;
  let newLookups = 0;
  for (const norm of bound.lookupNames) if (!allowance.lookups.has(norm)) newLookups++;
  newLookups = Math.min(newLookups, CARD_TEAM_ROW_LOOKUPS_PER_NAME);
  if (allowanceUsed(allowance) + newTeams + newLookups * CARD_TEAM_ROWS_PER_LOOKUP > cache.perName) {
    return "blown";
  }
  if (!startedFresh && cache.reads + bound.reads > cache.budget) return "defer";
  return "run";
}

/**
 * NEO-574 — the card side of rule 6b: the printed team names as name keys,
 * plus (with a sport) the rows each name resolves to, their franchises and
 * their full-name keys. Cached per printed name in the shared cache, so a
 * team printed on many cards is looked up once per transaction; each lookup
 * charges the rows it read to `cache.reads`, at least one.
 */
async function cardTeamKeysForRule6b(
  ctx: QueryCtx | MutationCtx,
  printedNames: ReadonlyArray<string>,
  teamKeys: ReadonlySet<string>,
  sportId: Id<"selectorOptions"> | undefined,
  cache: CardYearTeamCache,
  allowance: NameTeamAllowance,
): Promise<Set<string>> {
  const keys = new Set<string>();
  for (const key of teamKeys) keys.add(`n:${key}`);
  if (!sportId) return keys;
  let looked = 0;
  for (const raw of printedNames) {
    const norm = normalizeEntityName(raw);
    if (!norm) continue;
    let entry = cache.cardTeamRows.get(norm);
    if (!entry) {
      if (looked >= CARD_TEAM_ROW_LOOKUPS_PER_NAME) continue;
      looked++;
      const rows = await findTeamsByFullName(ctx, sportId, raw, CARD_TEAM_ROWS_PER_LOOKUP);
      cache.reads += Math.max(1, rows.length);
      entry = {
        teamIds: rows.map((row) => row._id as string),
        franchiseIds: rows
          .map((row) => row.franchiseId as string | undefined)
          .filter((id): id is string => id !== undefined),
        fullNameKeys: rows
          .map((row) => teamNameKey(teamFullName(row)))
          .filter((k): k is string => k !== null),
      };
      cache.cardTeamRows.set(norm, entry);
    }
    // NEO-873 — consulted by this name, looked up now or found in the memo.
    allowance.lookups.add(norm);
    for (const id of entry.teamIds) keys.add(teamIdKey(id));
    for (const id of entry.franchiseIds) keys.add(franchiseIdKey(id));
    for (const k of entry.fullNameKeys) keys.add(k);
  }
  return keys;
}

/**
 * NEO-490 — rule 6b's read: which candidates have a stint on a team the card
 * names?
 *
 * NEO-574 — and "have a stint" is the shared coverage rule
 * (`careerCoversCardTeam`): the stint must be undated or begun by the card's
 * year (strict, no tolerance), and its team matches the card's by id,
 * franchise or the name keys. A stint that begins after the card was printed
 * proves nothing about the card, so a namesake whose only stint with the
 * team starts later is not "the one who played there". Without a `cardYear`
 * (6b is only reached with one, but the signature does not rely on it) every
 * stint counts.
 *
 * Reads through the same memo and transaction meter as rules 4 and 6, under
 * the per-name allowance (`NAMESAKE_TEAM_READS_PER_NAME`, `cache.perName`). A
 * candidate stops being read at its first matching stint. Returns `"blown"`
 * when the allowance runs out before every candidate's career was consulted;
 * the caller then links nobody. (NEO-873: the caller has already admitted the
 * whole rule with `ruleTeamBound`, so on real data this does not happen.)
 */
async function candidatesWithACardTeamStint(
  ctx: QueryCtx | MutationCtx,
  candidates: ReadonlyArray<Doc<"players">>,
  cardKeys: ReadonlySet<string>,
  cardYear: number | undefined,
  cache: CardYearTeamCache,
  allowance: NameTeamAllowance,
): Promise<Array<Doc<"players">> | "blown"> {
  const covered = await careerTeamCoverage(ctx, candidates, [cardKeys], cardYear, cache, allowance);
  return covered === "blown" ? covered : candidates.filter((_, i) => covered[i][0]);
}

/**
 * The read under `candidatesWithACardTeamStint`, for SEVERAL teams at once
 * (NEO-861, rule 5a): per candidate, which of `keySets` his career covers. Each
 * career is read once, against every set, under one per-call allowance, and a
 * candidate stops being read once every set is covered. `sportId` skips a
 * stint whose team is of another sport. `"blown"` as above.
 */
async function careerTeamCoverage(
  ctx: QueryCtx | MutationCtx,
  candidates: ReadonlyArray<Doc<"players">>,
  keySets: ReadonlyArray<ReadonlySet<string>>,
  cardYear: number | undefined,
  cache: CardYearTeamCache,
  allowance: NameTeamAllowance,
  sportId?: Id<"selectorOptions">,
): Promise<boolean[][] | "blown"> {
  const covered: boolean[][] = [];
  for (const player of candidates) {
    const mine = keySets.map(() => false);
    covered.push(mine);
    // NEO-738 — a managing stint counts like a playing one.
    for (const stint of player.teamYears ?? []) {
      // A stint that does not count for the card's year is not even read.
      if (cardYear !== undefined && !stintCountsForYear(stint, cardYear)) continue;
      const key = stint.teamId as string;
      if (!consultTeam(cache, allowance, key)) return "blown";
      const memo = await memoTeam(ctx, cache, stint.teamId);
      if (sportId && memo.sportId !== undefined && memo.sportId !== (sportId as string)) {
        continue;
      }
      // `nameKeys` are already normalized (full name, nickname).
      const stintKeys = [
        teamIdKey(key),
        ...(memo.franchiseId ? [franchiseIdKey(memo.franchiseId)] : []),
        ...memo.nameKeys.filter((k) => k.length > 0).map((k) => `n:${k}`),
      ];
      keySets.forEach((cardKeys, i) => {
        if (
          !mine[i] &&
          careerCoversCardTeam(
            [{ keys: stintKeys, fromYear: stint.fromYear }],
            cardKeys,
            cardYear ?? Number.MAX_SAFE_INTEGER,
          )
        ) {
          mine[i] = true;
        }
      });
      if (mine.every(Boolean)) break;
    }
  }
  return covered;
}

/**
 * NEO-424 — the Hall of Fame tie-break's guard: does any RIVAL of the Hall of
 * Famer have a stint, in ANY year, on a team the card names?
 *
 * Rule 8 of the product invariant: a team on the card is a data claim, and a
 * guess may never contradict one. If the card says "Pirates" and the other
 * Frank Thomas played for the Pirates, "the famous one" is not a safe answer
 * and the name goes to a human. The Hall of Famer's OWN stints are not read:
 * a card naming his team corroborates him, it cannot contradict him.
 *
 * Any year, not the card's year, deliberately: this branch only runs when
 * nobody is known to have been active in the card's year, so a year filter
 * would leave nothing to compare and the guard would never fire.
 *
 * Reads through the same memo and meters as the year tie-break above it, under
 * the same per-name allowance (`NAMESAKE_TEAM_READS_PER_NAME`). Returns
 * `"blown"` when that allowance runs out before every rival stint was
 * consulted; the caller treats that as "cannot rule it out" and links nobody,
 * for the reason the year tie-break never decides on a partial read.
 */
async function rivalsNameACardTeam(
  ctx: QueryCtx | MutationCtx,
  rivals: ReadonlyArray<Doc<"players">>,
  teamKeys: ReadonlySet<string>,
  cache: CardYearTeamCache,
  allowance: NameTeamAllowance,
): Promise<boolean | "blown"> {
  for (const player of rivals) {
    // NEO-738 — a managing stint counts like a playing one.
    for (const stint of player.teamYears ?? []) {
      const key = stint.teamId as string;
      if (!consultTeam(cache, allowance, key)) return "blown";
      if ((await memoTeam(ctx, cache, stint.teamId)).nameKeys.some((k) => k && teamKeys.has(k))) {
        return true;
      }
    }
  }
  return false;
}

/**
 * NEO-254 — narrow several same-name players down using the card's own year.
 *
 * ## The rule
 *
 * 1. No card year → NOTHING is narrowed. `playerId` is null and the name goes
 *    to review. This is the whole point: the year is evidence, and with no
 *    evidence the answer is a human, never the first row an index returned.
 * 2. Each candidate's career is one span, min `fromYear` .. max `toYear`, an
 *    open stint running to the current year. A candidate with no stints has NO
 *    span and is never filtered out.
 * 3. Survivors are the candidates whose span contains the card year within
 *    `CARD_YEAR_TOLERANCE`.
 * 4. If the card names a team and exactly one survivor has a stint on that
 *    team covering the card year, that survivor wins outright — this is the
 *    case two brothers or two contemporaries with one name produce, where the
 *    year alone cannot separate them.
 * 5. Otherwise exactly one survivor wins.
 * 5a. NEO-861 — the card's team beats a lone active namesake. Only when rule 5
 *    is about to link a lone survivor KNOWN to be active (he has a span), the
 *    card names a team, and EVERY candidate has at least one stint on file
 *    (rule 6b's guard: unknown is not absent). If the survivor never played
 *    for ANY printed team, in any year of his whole career (a first stint
 *    that begins after the card still counts as playing for it), and for
 *    EVERY printed team exactly one OTHER candidate did, over his whole
 *    career too (another sport's stints do not count), the same one each
 *    time, and that one also passes the strict coverage rule (as 6b) for every
 *    team, he wins, reported as `viaCareerTeam`. Anything
 *    else keeps rule 5's answer, the survivor: nobody played for a team,
 *    several did, different ones did, the survivor played there, or card-side
 *    evidence is missing (the pool is at
 *    `MAX_CARD_TEAM_NAMES_PER_PLAYER` so names may be dropped, a franchise
 *    lookup was cut short or names clubs that are not one franchise, a
 *    survivor stint's team row is gone). "No Team"
 *    and the other no-claim cells are not teams. Each career is read once
 *    for all printed teams. NEO-873 — the rule reads EVERY namesake's whole
 *    career before it answers, so it is admitted whole (`ruleTeamBound`,
 *    `admitTeamRule`) before it reads: a name that does not fit what is left
 *    of the transaction returns `transactionBudgetExhausted` (a caller that
 *    can defer ends its page, one that cannot leaves the card unlinked), and
 *    a name whose careers alone need more than `NAMESAKE_TEAM_READS_PER_NAME`
 *    teams answers nobody (`playerId` null, no link). Neither returns the
 *    survivor, which would be an answer from a partial read.
 * 6. NEO-424 — the Hall of Fame tie-break. Only when nobody is KNOWN to have
 *    been active in the card's year (`activePlayerIds` is empty) and rules
 *    1–5 left no winner. The pool is the survivors when two or more stand,
 *    and every candidate when none does (the legend-in-a-modern-set case:
 *    both Frank Thomases retired long before the card, so the year rules
 *    everybody out). Exactly one Hall of Famer in the pool wins, provided no
 *    rival has a stint on a team the card names (`rivalsNameACardTeam`). Two
 *    Hall of Famers, or none, is review. Reported as `viaHallOfFame`.
 * 6b. NEO-490 — the career-team tie-break. Only when rules 1–6 picked nobody
 *    and the card names a team. Exactly one candidate has a stint on a team
 *    the card names, and EVERY other candidate has at least one stint on
 *    file — a namesake with no career recorded might have played there too,
 *    and unknown is not absent. NEO-574 — "has a stint" is the shared
 *    coverage rule (`lib/careerCoverage.ts`): undated, or begun in or before
 *    the card's year (strict), on the card's team by id, franchise or name
 *    key. Read under its own per-name allowance
 *    (`NAMESAKE_TEAM_READS_PER_NAME`, admitted whole before it reads); a blown
 *    allowance — its own, or rule 4's — is review. Reported as `viaCareerTeam`.
 * 7. Anything else is review.
 *
 * ## Why this is a narrowing and never a decision
 *
 * The product invariant's rule for card numbers (#7) is the rule here: never
 * key logic on a value that is not unique without an exactly-one guard. The
 * year makes the guard reachable far more often — a 1990 common should not
 * cost an operator a decision because a different Bob Allen retired in 1937 —
 * but every path out of this function is either "exactly one" or "ask".
 *
 * Team names are matched on the key `teams` itself dedupes on, against BOTH
 * the composed full name and the bare nickname, because a checklist writes
 * either ("San Diego Padres" from BSC, "Padres" from a SportLots column) and
 * the token-sorting normaliser makes those two different keys.
 *
 * NEO-873 — precondition: a caller that ACTS on `playerId` passes a COMPLETE
 * list, the result of `namesakesForAutoLink` with no `overflow` (an overflowing
 * list is never narrowed; the card goes to the operator). A caller that only
 * displays reads `activePlayerIds` alone: `buildExistingPlayerCandidates` passes
 * the 32-row `namesakesForAutoLink` list (NEO-865, so every row on the pick
 * list carries its flag), `careerCoverage.ts` the 8-row `sameNamePlayers` one.
 */
export async function narrowSameNamePlayersByCardYear(
  ctx: QueryCtx | MutationCtx,
  candidates: ReadonlyArray<Doc<"players">>,
  opts: {
    cardYear?: number;
    cardTeamNames?: ReadonlyArray<string>;
    /**
     * Team lookups and read budget shared across a whole commit. Omit for a
     * one-shot caller (the review gate, the wizard's candidate list) and a
     * fresh cache is used for that call alone.
     */
    teamCache?: CardYearTeamCache;
    /** Injectable for tests; the clock otherwise. */
    currentYear?: number;
    /**
     * NEO-574 — the set's sport, for rule 6b's franchise leg: the card's
     * printed team names are looked up as rows of this sport so a stint on
     * the same franchise under another name (Oilers / Titans) or another
     * era's row counts as playing for the team. Without it 6b matches on the
     * name keys alone, as it always did.
     */
    sportId?: Id<"selectorOptions">;
  },
): Promise<CardYearNarrowing> {
  if (candidates.length === 0) return { playerId: null, activePlayerIds: [] };
  // One row is not a choice, with or without a year — the callers' pre-existing
  // behaviour, restated here so this function is safe to call unconditionally.
  if (candidates.length === 1) {
    return { playerId: candidates[0]._id, activePlayerIds: [] };
  }
  const { cardYear } = opts;
  if (cardYear === undefined || !Number.isInteger(cardYear)) {
    return { playerId: null, activePlayerIds: [] };
  }
  const currentYear = opts.currentYear ?? new Date().getFullYear();

  const spans = new Map<string, ReturnType<typeof playerCareerSpan>>();
  for (const player of candidates) {
    // NEO-738 — the span is the whole career: managing years count.
    // NEO-792 — and the player's own `careerYears`, for a sport with no teams.
    spans.set(player._id as string, playerCareerSpan(player, currentYear));
  }
  const survivors = candidates.filter((player) =>
    spanCoversCardYear(spans.get(player._id as string) ?? null, cardYear, CARD_YEAR_TOLERANCE),
  );
  // Only a KNOWN span counts as "active that year" — see the type's note.
  const activePlayerIds = survivors
    .filter((player) => spans.get(player._id as string) !== null)
    .map((player) => player._id);

  const teamKeys = new Set(
    (opts.cardTeamNames ?? [])
      .map((raw) => normalizeEntityName(raw))
      .filter((key) => key.length > 0),
  );

  /*
   * NEO-490 — one cache for this call's rules 4, 5a, 6 and 6b. A caller that
   * shares one across names passes it; a one-shot caller gets a fresh one
   * here, ONCE, so a team rule 4 read is a memo hit for rule 6 or 6b instead
   * of a second read. It cannot move an answer: the memo returns the keys the
   * read would have, and the per-name allowance is charged on consultation
   * whatever the memo holds.
   *
   * NEO-873 — `startedFresh`: no earlier name has read through this cache. Such
   * a name is never deferred (see `admitTeamRule`), so a one-shot call, and
   * the first name of every transaction, always finishes.
   */
  const cache = opts.teamCache ?? createCardYearTeamCache();
  const startedFresh = cache.reads === 0;
  /*
   * NEO-873 — ONE allowance for this name, shared by every rule below (4, 5a,
   * 6, 6b): the distinct teams and lookup rows it consults add up across them,
   * so a name cannot spend `cache.perName` in each rule.
   */
  const allowance = createNameTeamAllowance();
  const deferred = (): CardYearNarrowing => ({
    playerId: null,
    activePlayerIds,
    transactionBudgetExhausted: true,
  });

  /*
   * NEO-490 — rule 4 could not finish: its reads exceed one name's allowance.
   * Read in full or not at all: rule 6b would read the same careers to answer
   * the same question, so the name goes to a human.
   */
  let yearTeamReadBlown = false;
  if (teamKeys.size > 0 && survivors.length > 1) {
    // NEO-296 (audit condition 2), NEO-873 — admitted BEFORE any of this
    // name's consultations, against the rule's own bound, so a name is either
    // evaluated on every survivor's whole season or deferred whole. Half a
    // tie-break is the one thing that must not happen: it would answer this
    // name worse than the identical name at the top of the page. A caller
    // sharing a cache is required to end its page on `deferred`.
    const admission = admitTeamRule(
      cache,
      startedFresh,
      ruleTeamBound(
        cache,
        survivors.flatMap((player) =>
          (player.teamYears ?? [])
            .filter((stint) => stintCoversYear(stint, cardYear, currentYear))
            .map((stint) => stint.teamId),
        ),
      ),
      allowance,
    );
    if (admission === "defer") return deferred();
    let budgetBlown = admission === "blown";
    const onThatTeam: Array<Doc<"players">> = [];
    /*
     * NEO-296 — distinct teams THIS NAME has consulted (`allowance`, shared by
     * every rule), against `cache.perName` (`NAMESAKE_TEAM_READS_PER_NAME`).
     *
     * Charged on CONSULTATION, not on the read, and that distinction is the
     * whole point: a team already in `keysById` still costs this name a unit.
     * Otherwise the budget would be spent at different rates depending on what
     * earlier names happened to warm, and one name's answer would again depend
     * on its position — the exact property this replaced a commit-wide counter
     * to remove. The memo now saves OPERATIONS without touching the ANSWER.
     *
     * Local to the name, so a caller that shares a cache shares no allowance.
     */
    for (const player of survivors) {
      if (budgetBlown) break;
      let hit = false;
      // NEO-738 — the whole career: a managing stint counts like a playing one.
      for (const stint of player.teamYears ?? []) {
        if (!stintCoversYear(stint, cardYear, currentYear)) continue;
        const key = stint.teamId as string;
        if (!consultTeam(cache, allowance, key)) {
          budgetBlown = true;
          break;
        }
        // The one place the transaction meter moves: an actual document
        // read. A memo hit costs the transaction nothing and so is charged
        // nothing.
        if ((await memoTeam(ctx, cache, stint.teamId)).nameKeys.some((k) => k && teamKeys.has(k))) {
          hit = true;
          break;
        }
      }
      if (budgetBlown) break;
      if (hit) onThatTeam.push(player);
    }
    // A partial read must not pick a winner — see `NAMESAKE_TEAM_READS_PER_NAME`.
    if (budgetBlown) yearTeamReadBlown = true;
    if (!budgetBlown && onThatTeam.length === 1) {
      return { playerId: onThatTeam[0]._id, activePlayerIds };
    }
  }

  if (survivors.length === 1) {
    const survivor = survivors[0];
    /*
     * NEO-861 — rule 5a, the card's team beats a lone active namesake. The
     * lone survivor is KNOWN active (a survivor with no span only survived
     * because his years are unknown, and keeps rule 5's answer), the card
     * names a team, and every candidate has a career on file (rule 6b's own
     * guard: unknown is not absent). Only then is the survivor's own team
     * read, and only if he never played for ANY printed team, over his WHOLE
     * career with no year cutoff (a prospect whose first stint with the team
     * begins after the card is still "played for it"), does another namesake
     * take the link: for EVERY printed team exactly one other namesake has a
     * stint on it (the strict coverage rule, as 6b), the same one each time.
     * Missing evidence never moves the link (see the rule list).
     */
    // Text that makes no team claim ("No Team", "N/A") is not a team.
    const printed = Array.from(
      new Map(
        (opts.cardTeamNames ?? [])
          .filter((raw) => !isNoTeamText(raw) && !isNoClaimTeamText(raw))
          .map((raw) => [normalizeEntityName(raw), raw] as const)
          .filter(([norm]) => norm.length > 0),
      ),
    );
    if (
      printed.length > 0 &&
      (opts.cardTeamNames ?? []).length < MAX_CARD_TEAM_NAMES_PER_PLAYER &&
      activePlayerIds.includes(survivor._id) &&
      candidates.every((player) => (player.teamYears ?? []).length > 0)
    ) {
      // Same contract as rules 4, 6 and 6b: evaluated whole, or deferred
      // whole, or (NEO-873) answered by nobody. The careers of the survivor and
      // of EVERY other namesake are read before anything is decided, so the
      // rule is admitted against all of them at once, plus its franchise
      // lookups. Neither a deferral nor an allowance that cannot cover the
      // careers returns the survivor: that would be rule 5's answer standing
      // in for a rule that could not read its evidence.
      const others = candidates.filter((player) => player._id !== survivor._id);
      const admission = admitTeamRule(
        cache,
        startedFresh,
        ruleTeamBound(
          cache,
          [survivor, ...others].flatMap((player) =>
            (player.teamYears ?? []).map((stint) => stint.teamId),
          ),
          { printedNames: printed.map(([, raw]) => raw), sportId: opts.sportId },
        ),
        allowance,
      );
      if (admission === "defer") return deferred();
      if (admission === "blown") return { playerId: null, activePlayerIds };
      const keySets: Array<Set<string>> = [];
      let cut = false;
      for (const [norm, raw] of printed) {
        keySets.push(
          await cardTeamKeysForRule6b(ctx, [raw], new Set([norm]), opts.sportId, cache, allowance),
        );
        // A lookup that hit its row limit, or was never made, may be missing
        // rows; several rows that are not one franchise are different clubs
        // (the 1972-96 and 2011-on Jets), and a name may mean either.
        const rows = cache.cardTeamRows.get(norm);
        if (
          opts.sportId &&
          (!rows ||
            rows.teamIds.length >= CARD_TEAM_ROWS_PER_LOOKUP ||
            (rows.teamIds.length > 1 &&
              (rows.franchiseIds.length !== rows.teamIds.length ||
                new Set(rows.franchiseIds).size > 1)))
        ) {
          cut = true;
        }
      }
      // A card-side stand-down (a lookup that may be missing rows): rule 5's
      // own answer, the survivor, as always.
      if (cut) return { playerId: survivor._id, activePlayerIds };
      // The survivor against every printed team at once (one set: the union).
      const union = new Set(keySets.flatMap((keys) => [...keys]));
      const mine = await careerTeamCoverage(ctx, [survivor], [union], undefined, cache, allowance);
      if (mine === "blown") return { playerId: null, activePlayerIds };
      if (
        !mine[0][0] &&
        // A stint whose team row is gone is evidence we no longer have.
        !(survivor.teamYears ?? []).some(
          (stint) => cache.keysById.get(stint.teamId as string)?.sportId === undefined,
        )
      ) {
        // The survivor's read stays loose; only the others are held to the card's sport.
        // Counted over their WHOLE careers: a namesake who joins the team after
        // the card still makes "exactly one" two.
        const theirs = await careerTeamCoverage(
          ctx,
          others,
          keySets,
          undefined,
          cache,
          allowance,
          opts.sportId,
        );
        if (theirs === "blown") return { playerId: null, activePlayerIds };
        const winners = keySets.map((_, i) => others.filter((_o, j) => theirs[j][i]));
        if (winners.every((w) => w.length === 1 && w[0]._id === winners[0][0]._id)) {
          // The one winner must pass the strict year rule for every printed team.
          const strict = await careerTeamCoverage(
            ctx,
            [winners[0][0]],
            keySets,
            cardYear,
            cache,
            allowance,
            opts.sportId,
          );
          if (strict === "blown") return { playerId: null, activePlayerIds };
          if (strict[0].every(Boolean)) {
            return { playerId: winners[0][0]._id, activePlayerIds, viaCareerTeam: true };
          }
        }
      }
    }
    return { playerId: survivor._id, activePlayerIds };
  }

  /*
   * NEO-424 — rule 6, the Hall of Fame tie-break. After the team tie-break,
   * never before it: a team printed on the card is stronger evidence than
   * fame, and when it picked someone this line is never reached.
   */
  if (activePlayerIds.length === 0) {
    const pool = survivors.length >= 2 ? survivors : candidates;
    const famers = pool.filter((player) => player.isHallOfFame === true);
    if (famers.length === 1) {
      const famer = famers[0];
      if (teamKeys.size === 0) {
        return { playerId: famer._id, activePlayerIds, viaHallOfFame: true };
      }
      // Same contract as the year tie-break's check above: evaluated whole,
      // or deferred whole to the next transaction.
      const rivals = pool.filter((player) => player._id !== famer._id);
      const admission = admitTeamRule(
        cache,
        startedFresh,
        ruleTeamBound(
          cache,
          rivals.flatMap((player) => (player.teamYears ?? []).map((stint) => stint.teamId)),
        ),
        allowance,
      );
      if (admission === "defer") return deferred();
      // A rival set too big to read in full cannot rule a contradiction out:
      // nobody is linked by fame (rule 6b below still gets its turn).
      if (admission === "run") {
        const contradicted = await rivalsNameACardTeam(ctx, rivals, teamKeys, cache, allowance);
        if (contradicted === false) {
          return { playerId: famer._id, activePlayerIds, viaHallOfFame: true };
        }
      }
    }
  }

  /*
   * NEO-490 — rule 6b, the career-team tie-break. Last, after every rule that
   * reads the card's year or the Hall of Fame: it is the weakest evidence the
   * card offers, and only ever fills a silence.
   *
   * Every candidate must have a career on file before any team is read. The
   * winner needs one by definition, and a rival with none could have played
   * for the card's team without NB knowing, so one empty career already
   * makes the answer "ask" — and costs no reads to find out.
   */
  if (
    teamKeys.size > 0 &&
    !yearTeamReadBlown &&
    candidates.every((player) => (player.teamYears ?? []).length > 0)
  ) {
    // Same contract as rules 4 and 6: evaluated whole, or deferred whole to
    // the next transaction, or (NEO-873) answered by nobody when the careers
    // alone need more than a name's allowance. Every candidate's whole career
    // (the stints that count for the card's year) is read before it speaks.
    const admission = admitTeamRule(
      cache,
      startedFresh,
      ruleTeamBound(
        cache,
        candidates.flatMap((player) =>
          (player.teamYears ?? [])
            .filter((stint) => stintCountsForYear(stint, cardYear))
            .map((stint) => stint.teamId),
        ),
        { printedNames: opts.cardTeamNames ?? [], sportId: opts.sportId },
      ),
      allowance,
    );
    if (admission === "defer") return deferred();
    if (admission === "run") {
      const cardKeys = await cardTeamKeysForRule6b(
        ctx,
        opts.cardTeamNames ?? [],
        teamKeys,
        opts.sportId,
        cache,
        allowance,
      );
      const onTeam = await candidatesWithACardTeamStint(
        ctx,
        candidates,
        cardKeys,
        cardYear,
        cache,
        allowance,
      );
      if (onTeam !== "blown" && onTeam.length === 1) {
        return { playerId: onTeam[0]._id, activePlayerIds, viaCareerTeam: true };
      }
    }
  }

  return { playerId: null, activePlayerIds };
}

/**
 * NEO-254 — "is this name already resolved, and is it resolved to exactly one
 * person?" — the read that decides whether a checklist name opens the review
 * wizard.
 *
 * ## Why this exists instead of another `findByNameAndSport` call
 *
 * `resolveUnknownsAndStartBatch` (selectorOptions.ts) used to ask
 * `findByNameAndSport`, whose answer is a player or null — a shape that cannot
 * express the case this ticket is about. After the bulk preload a name can
 * match SEVERAL rows, and "here is one of them" reads to the caller as "this
 * name is known, no review needed", which is how an ambiguous name got
 * silently bound to an arbitrary row without ever reaching an operator.
 *
 * The public query keeps its old shape (it is signed-in-readable reference
 * data with other consumers); this one is internal, answers the question the
 * gate actually has, and returns a COUNT rather than the rows — the caller
 * only branches on none / one / more than one, and the rows themselves are
 * rebuilt for the wizard by `buildExistingPlayerCandidates` below when and
 * only when a batch is really being opened.
 *
 * `matchCount` is capped at `PLAYER_AUTO_LINK_SCAN_LIMIT` + 1 (NEO-873): 33
 * means "more than 32", and the gate does not try to match then (no
 * `playerId`); otherwise it is the count, and 2 or more is the same branch.
 *
 * ## `playerId`, not `matchCount`, is the answer
 *
 * A caller must branch on `playerId` being present, never on `matchCount ===
 * 1`. Several matches can still resolve to one person once the CARD'S YEAR is
 * taken into account (`narrowSameNamePlayersByCardYear`), and in that case the
 * count is two-or-more while the answer is a single row. `matchCount` stays in
 * the shape because it is what the logs and the tests read to tell "resolved
 * outright" from "narrowed".
 */
/** `resolveNameForReview`'s per-name arguments, shared with the batch. */
const resolveNameForReviewArgs = {
  name: v.string(),
  sportId: v.id("selectorOptions"),
  /**
   * NEO-254 — the year of the set this name was read off, and the team names
   * printed on the same card. Both optional: with neither, several matches
   * stay several matches and the name goes to a human, which is the
   * behaviour this query shipped with.
   */
  cardYear: v.optional(v.number()),
  cardTeamNames: v.optional(v.array(v.string())),
};

const resolveNameForReviewResult = v.object({
  matchCount: v.number(),
  playerId: v.optional(v.id("players")),
  /**
   * True when `playerId` came from the card-year narrowing rather than from
   * being the only row of that name. Reported so the caller can log it — an
   * automatic link made on the strength of a year is exactly the thing an
   * operator will one day want to audit.
   */
  narrowedByCardYear: v.optional(v.boolean()),
  /**
   * NEO-424 — WHICH narrowing produced `playerId`, present exactly when
   * `narrowedByCardYear` is. `"cardYear"` is the year (and team) tie-break,
   * an inference the gate makes silently and logs; `"hallOfFame"` is rule 6
   * of `narrowSameNamePlayersByCardYear`, which the gate turns into a
   * VISIBLE decided row the operator can Change. NEO-490 `"careerTeam"` is
   * rule 6b (the one namesake with a stint on the card's team, any year),
   * shown the same way. `narrowedByCardYear` stays true for all three so its
   * existing readers keep their meaning ("not the only row of that name").
   */
  narrowedBy: v.optional(
    v.union(v.literal("cardYear"), v.literal("hallOfFame"), v.literal("careerTeam")),
  ),
  /**
   * NEO-424 — the in-sport rows behind `matchCount`, when there are two or
   * more (capped like `matchCount`). The set-history gate offers them beside
   * a history link as the rivals the operator can Change to. Absent for 0
   * and 1, where `playerId` already says everything.
   */
  candidatePlayerIds: v.optional(v.array(v.id("players"))),
  /**
   * NEO-873 — set only by `resolveNamesForReview`: the batch's shared
   * transaction had too little read budget left for this name's team rules, so
   * NO answer was made. `matchCount` and `candidatePlayerIds` are the
   * namesakes read; `playerId` is never set with it. The caller asks again,
   * in a later call, where the name is evaluated whole.
   */
  deferred: v.optional(v.boolean()),
});

type ResolveNameForReviewResult = {
  matchCount: number;
  playerId?: Id<"players">;
  narrowedByCardYear?: boolean;
  narrowedBy?: "cardYear" | "hallOfFame" | "careerTeam";
  candidatePlayerIds?: Array<Id<"players">>;
  deferred?: boolean;
};

type ReviewNameArgs = {
  name: string;
  sportId: Id<"selectorOptions">;
  cardYear?: number;
  cardTeamNames?: string[];
};

/**
 * The first half of one name's answer: the namesakes (reads of the player
 * tables only, no team reads). `done` is the answer when it needs no narrowing;
 * otherwise `candidates` are two or more complete namesakes to narrow.
 */
async function namesakesForReviewName(
  ctx: QueryCtx,
  args: ReviewNameArgs,
): Promise<{ done: ResolveNameForReviewResult } | { candidates: Doc<"players">[] }> {
  const normalized = normalizePlayerName(args.name);
  // A name that normalizes to nothing (punctuation only) can never match a
  // stored key. Reported as no match, so it goes to review rather than being
  // silently treated as resolved.
  if (!normalized) return { done: { matchCount: 0 } };
  const { players: candidates, overflow } = await namesakesForAutoLink(
    ctx,
    normalized,
    args.sportId,
  );
  // NEO-873 — more than 32 namesakes: do not try to match, the operator does
  // (Jason, 2026-12-17). Checked before any size test: an overflowing list is
  // never "exactly one" or "fewer than two".
  if (overflow) {
    return {
      done: {
        matchCount: PLAYER_AUTO_LINK_SCAN_LIMIT + 1,
        candidatePlayerIds: candidates.map((player) => player._id),
      },
    };
  }
  // Only when it is unambiguous. Handing back one id out of several is the
  // exact thing this query was written to stop.
  if (candidates.length === 1) {
    return { done: { matchCount: 1, playerId: candidates[0]._id } };
  }
  if (candidates.length < 2) return { done: { matchCount: candidates.length } };
  return { candidates };
}

/**
 * The second half: the card-year narrowing of two or more namesakes. With a
 * shared `teamCache` (the batch) a name that does not fit in what is left of
 * the transaction comes back `deferred`, unanswered.
 */
async function narrowReviewName(
  ctx: QueryCtx,
  args: ReviewNameArgs,
  candidates: Doc<"players">[],
  teamCache?: CardYearTeamCache,
): Promise<ResolveNameForReviewResult> {
  const narrowed = await narrowSameNamePlayersByCardYear(ctx, candidates, {
    cardYear: args.cardYear,
    cardTeamNames: args.cardTeamNames,
    sportId: args.sportId,
    ...(teamCache ? { teamCache } : {}),
  });
  if (narrowed.transactionBudgetExhausted) {
    return {
      matchCount: candidates.length,
      candidatePlayerIds: candidates.map((player) => player._id),
      deferred: true,
    };
  }
  return {
    matchCount: candidates.length,
    candidatePlayerIds: candidates.map((player) => player._id),
    ...(narrowed.playerId
      ? {
          playerId: narrowed.playerId,
          narrowedByCardYear: true,
          narrowedBy: narrowed.viaHallOfFame
            ? ("hallOfFame" as const)
            : narrowed.viaCareerTeam
              ? ("careerTeam" as const)
              : ("cardYear" as const),
        }
      : {}),
  };
}

/**
 * One name's answer — the body of `resolveNameForReview`, and the same two
 * halves every element of `resolveNamesForReview` runs, so the batch can never
 * answer a name differently from the single call.
 */
async function resolveOneNameForReview(
  ctx: QueryCtx,
  args: ReviewNameArgs,
): Promise<ResolveNameForReviewResult> {
  const first = await namesakesForReviewName(ctx, args);
  if ("done" in first) return first.done;
  return await narrowReviewName(ctx, args, first.candidates);
}

export const resolveNameForReview = internalQuery({
  args: resolveNameForReviewArgs,
  returns: resolveNameForReviewResult,
  handler: async (ctx, args): Promise<ResolveNameForReviewResult> =>
    resolveOneNameForReview(ctx, args),
});

/** How many names one `resolveNamesForReview` call answers, at most. */
export const RESOLVE_NAMES_FOR_REVIEW_MAX = 25;

/**
 * NEO-487 — `resolveNameForReview` for up to 25 names in ONE query, so the
 * gate in `resolveUnknownsAndStartBatch` costs one round trip per slice
 * rather than one per name (a 900-card set's few hundred names were a few
 * hundred `runQuery` calls).
 *
 * The sport and the card year are the batch's (one set, one sport, one
 * year); each name carries the teams printed on its own card. The answer is
 * ALIGNED with `names`: element i is exactly what `resolveNameForReview`
 * returns for `{ name: names[i].name, sportId, cardYear, cardTeamNames:
 * names[i].cardTeamNames }`, through the same two halves — except that
 * (NEO-873) an element may come back `deferred: true`, UNANSWERED, when the
 * names before it have spent too much of this transaction's team reads for it
 * to be read whole. The caller asks those names again. More than 25 names
 * is refused, never truncated — a silently short answer would leave the
 * caller's tail of names looking unresolved.
 */
export const resolveNamesForReview = internalQuery({
  args: {
    sportId: v.id("selectorOptions"),
    cardYear: v.optional(v.number()),
    names: v.array(
      v.object({
        name: v.string(),
        cardTeamNames: v.optional(v.array(v.string())),
      }),
    ),
  },
  returns: v.array(resolveNameForReviewResult),
  handler: async (ctx, args): Promise<ResolveNameForReviewResult[]> => {
    if (args.names.length > RESOLVE_NAMES_FOR_REVIEW_MAX) {
      throw new ConvexError({
        code: "too_many_names",
        message: `resolveNamesForReview answers at most ${RESOLVE_NAMES_FOR_REVIEW_MAX} names per call; got ${args.names.length}.`,
      });
    }
    const perName = args.names.map(
      (entry): ReviewNameArgs => ({
        name: entry.name,
        sportId: args.sportId,
        ...(args.cardYear !== undefined ? { cardYear: args.cardYear } : {}),
        ...(entry.cardTeamNames !== undefined ? { cardTeamNames: entry.cardTeamNames } : {}),
      }),
    );
    // NEO-592 — finding each name's namesakes touches the player tables only
    // and the names are independent, so up to 16 names' storage reads go out
    // as one batch.
    const firsts = await mapBounded(perName, (entry) => namesakesForReviewName(ctx, entry));
    // NEO-873 — the team rules read every namesake's whole career, and 25 heavy
    // names could outrun one transaction. So the narrowing runs one name after
    // another against ONE shared team cache, which meters the reads. A name
    // that no longer fits in what is left comes back `deferred`, unanswered
    // (the gate asks again in the next slice, where it starts fresh and always
    // finishes); every other element is exactly the single call's answer, and
    // the first name that reads teams is never deferred, so a call always
    // answers at least one. The answer is still aligned with `names`.
    const teamCache = createCardYearTeamCache();
    const answers: ResolveNameForReviewResult[] = [];
    for (let i = 0; i < perName.length; i++) {
      const first = firsts[i];
      answers.push(
        "done" in first
          ? first.done
          : await narrowReviewName(ctx, perName[i], first.candidates, teamCache),
      );
    }
    return answers;
  },
});

/**
 * NEO-462 — a player's career line, ranked by tenure, with ONLY the shown
 * teams' documents read.
 *
 * Every team is ranked from the stints alone (no reads), then at most
 * `PLAYER_DESCRIPTION_MAX_TEAMS` team names are resolved through `nameCache`,
 * which the caller shares across every player it renders so a team two
 * candidates share is read once. The rest of the career is a count, never a
 * read. A dangling team id renders as "Unknown team" rather than throwing:
 * this is a disambiguation hint, and one unreadable stint must not cost the
 * operator the whole candidate. `undefined` for a player with no stints.
 */
async function careerLineFor(
  ctx: QueryCtx | MutationCtx,
  teamYears: Doc<"players">["teamYears"],
  currentYear: number,
  nameCache: Map<string, string>,
): Promise<CareerLine | undefined> {
  const ranked = rankCareerTeams(teamYears, currentYear);
  for (const team of ranked.slice(0, PLAYER_DESCRIPTION_MAX_TEAMS)) {
    const key = team.teamId as string;
    if (nameCache.has(key)) continue;
    const doc = await ctx.db.get(team.teamId);
    nameCache.set(key, doc?.name ?? "Unknown team");
  }
  return careerLine(
    ranked,
    (id) => nameCache.get(id as string) ?? "Unknown team",
    PLAYER_DESCRIPTION_MAX_TEAMS,
  );
}

/**
 * NEO-254 — the NB rows already filed under this name, shaped for the review
 * wizard's "which of these is it?" list.
 *
 * Returns [] unless there are TWO OR MORE. One match is not a choice: the
 * commit prelude adopts it exactly as it always has, and putting a lone
 * candidate in front of the operator would turn every ordinary name into a
 * decision. Used by the Tidy Up name lookup, which carries it to the tile.
 *
 * `careerSummary` is rendered HERE, on the server, from `teamYears` joined to
 * `teams`. The alternative — shipping ids and letting the wizard join — costs
 * one round trip per candidate on a panel whose whole value is being readable
 * at a glance, and it would put the same format in two places.
 *
 * Bounded twice over: at most `PLAYER_AUTO_LINK_SCAN_LIMIT` (32) candidates
 * (NEO-865: every namesake the auto-link window reads, so the list the operator
 * picks from is the list auto-linking saw; past 32 it is the first 32), and at
 * most `PLAYER_DESCRIPTION_MAX_TEAMS` team reads each (fewer when candidates
 * share a team), so the worst case is about 165 db calls.
 *
 * Exported as a plain function rather than registered as a query: its caller is
 * a mutation, and a mutation cannot `ctx.runQuery` itself.
 */
export async function buildExistingPlayerCandidates(
  ctx: QueryCtx | MutationCtx,
  name: string,
  sportId: Id<"selectorOptions">,
  /**
   * NEO-254 — the year of the set being reviewed, when the caller knows it.
   *
   * Used only to FLAG which candidates were on a roster that year. It never
   * removes one: this list is the operator's evidence, and hiding a candidate
   * because our stint data says he was retired would hide the very row a
   * missing stint makes look wrong.
   *
   * `currentYear` (NEO-462) is what an open stint counts through when the
   * career line ranks teams by tenure; defaults to this year.
   */
  opts?: {
    cardYear?: number;
    currentYear?: number;
    /** NEO-681 — the card's NB team names; see `playersOnCardTeamInYear`. */
    cardTeamNames?: ReadonlyArray<string>;
  },
): Promise<
  Array<{
    playerId: Id<"players">;
    name: string;
    birthYear?: number;
    careerSummary: string;
    activeInSetYear?: boolean;
    onCardTeamInSetYear?: boolean;
    matchedAlias?: string;
  }>
> {
  const normalized = normalizePlayerName(name);
  if (!normalized) return [];
  // NEO-865 — the whole auto-link window (up to `PLAYER_AUTO_LINK_SCAN_LIMIT`),
  // so the 13th "Chris Jones" is on the list. Past it the list is the first 32:
  // a display list, never a decision (`overflow` is not read).
  const candidates = (await namesakesForAutoLink(ctx, normalized, sportId)).players;
  if (candidates.length < 2) return [];

  // The narrowing is re-run purely for its `activePlayerIds`; its `playerId`
  // is deliberately ignored here. By the time this runs the name is already
  // headed for the wizard, and a panel that quietly resolved the choice would
  // contradict the row it is being drawn for.
  const activeInSetYear = new Set<string>(
    opts?.cardYear === undefined
      ? []
      : (
          await narrowSameNamePlayersByCardYear(ctx, candidates, {
            cardYear: opts.cardYear,
          })
        ).activePlayerIds.map((id) => id as string),
  );

  const currentYear = opts?.currentYear ?? new Date().getFullYear();
  return await renderExistingPlayerCandidates(
    ctx,
    candidates,
    normalized,
    activeInSetYear,
    currentYear,
    undefined,
    (
      await playersOnCardTeamInYear(ctx, candidates, {
        cardYear: opts?.cardYear,
        cardTeamNames: opts?.cardTeamNames,
        currentYear,
      })
    ).onTeam,
  );
}

/**
 * NEO-681 — which of these players have a stint on one of the card's teams
 * that covers the card's year.
 *
 * Rule 4 of `narrowSameNamePlayersByCardYear`, as a read of its own: "was he on
 * THAT team that season" (`stintCoversYear`, no tolerance; an undated stint
 * covers nothing), matched against the team's full-name or nickname key. The
 * narrowing's other rules are not run: this answers one question and picks
 * nobody. Jason, 2026-11-28: a Dodgers card with two Max Muncys should offer
 * the one on the Dodgers that year. The caller (the walk's pick step)
 * preselects only when exactly one candidate is in `onTeam`.
 *
 * NEO-873 — every candidate's whole season is read before it answers, so it is
 * admitted whole like the narrowing's rules (`ruleTeamBound`, `admitTeamRule`):
 *
 *  - `onTeam` is empty when there is no year, no team, or the seasons alone
 *    need more than `NAMESAKE_TEAM_READS_PER_NAME` team reads: a partial read
 *    must not name anyone (rule 4's own stance). No preselect, the operator picks.
 *  - `deferred: true` (also with an empty `onTeam`) when earlier names on the
 *    shared `teamCache` have left too little of the transaction for this one.
 *    The caller that can resume leaves the name pending and asks again on its
 *    next transaction. A call with no `teamCache` (the display callers) starts
 *    fresh, so it never defers.
 */
export async function playersOnCardTeamInYear(
  ctx: QueryCtx | MutationCtx,
  candidates: ReadonlyArray<Doc<"players">>,
  opts: {
    cardYear?: number;
    cardTeamNames?: ReadonlyArray<string>;
    currentYear?: number;
    teamCache?: CardYearTeamCache;
  },
): Promise<{ onTeam: Set<string>; deferred?: true }> {
  const found = new Set<string>();
  const { cardYear } = opts;
  if (cardYear === undefined || !Number.isInteger(cardYear)) return { onTeam: found };
  const teamKeys = new Set(
    (opts.cardTeamNames ?? [])
      .map((raw) => normalizeEntityName(raw))
      .filter((key) => key.length > 0),
  );
  if (teamKeys.size === 0) return { onTeam: found };
  const currentYear = opts.currentYear ?? new Date().getFullYear();
  const cache = opts.teamCache ?? createCardYearTeamCache();
  // NEO-873 — this name's allowance; the one rule here spends it.
  const allowance = createNameTeamAllowance();
  const admission = admitTeamRule(
    cache,
    cache.reads === 0,
    ruleTeamBound(
      cache,
      candidates.flatMap((player) =>
        (player.teamYears ?? [])
          .filter((stint) => stintCoversYear(stint, cardYear, currentYear))
          .map((stint) => stint.teamId),
      ),
    ),
    allowance,
  );
  if (admission === "defer") return { onTeam: found, deferred: true };
  if (admission === "blown") return { onTeam: found };
  for (const player of candidates) {
    // NEO-738 — the whole career: a managing stint counts like a playing one.
    for (const stint of player.teamYears ?? []) {
      if (!stintCoversYear(stint, cardYear, currentYear)) continue;
      if (!consultTeam(cache, allowance, stint.teamId as string)) {
        return { onTeam: new Set<string>() };
      }
      if ((await memoTeam(ctx, cache, stint.teamId)).nameKeys.some((k) => k && teamKeys.has(k))) {
        found.add(player._id as string);
        break;
      }
    }
  }
  return { onTeam: found };
}

/** One entry of the wizard's "which of these is it?" list. */
export type ExistingPlayerCandidate = {
  playerId: Id<"players">;
  name: string;
  birthYear?: number;
  careerSummary: string;
  activeInSetYear?: boolean;
  /**
   * NEO-681 — this row has a stint on one of the card's teams that covers the
   * SET'S year (rule 4's test). Omitted, never false, like `activeInSetYear`.
   * A fact about the row, not a pick: the wizard preselects only when exactly
   * one row carries it.
   */
  onCardTeamInSetYear?: boolean;
  matchedAlias?: string;
  /**
   * NEO-424 — the player's HOME sport label, set only by
   * `buildExistingPlayerCandidatesForIds`, whose candidates can come from any
   * sport. The wizard prints it beside a candidate whose sport is not the
   * set's ("Bo Jackson · Football").
   */
  sportValue?: string;
};

/**
 * The rendering half of `buildExistingPlayerCandidates`, shared since NEO-424
 * with `buildExistingPlayerCandidatesForIds` so the two lists cannot disagree
 * about what a candidate looks like. `nameNormalized` is only used to say which
 * alias matched; `sportValueById`, when given, labels each candidate with its
 * home sport.
 */
export async function renderExistingPlayerCandidates(
  ctx: QueryCtx | MutationCtx,
  candidates: ReadonlyArray<Doc<"players">>,
  normalized: string,
  activeInSetYear: ReadonlySet<string>,
  currentYear: number,
  sportValueById?: ReadonlyMap<string, string>,
  onCardTeamInSetYear?: ReadonlySet<string>,
): Promise<ExistingPlayerCandidate[]> {
  // One cache across every candidate: two same-named men often share a team.
  const teamNameById = new Map<string, string>();
  const results: ExistingPlayerCandidate[] = [];

  for (const player of candidates) {
    const careerSummary = formatCareerLine(
      await careerLineFor(ctx, player.teamYears, currentYear, teamNameById),
    );
    results.push({
      playerId: player._id,
      name: player.name,
      ...(player.birthYear !== undefined ? { birthYear: player.birthYear } : {}),
      careerSummary,
      // Omitted rather than false when it is not known, so the wizard can tell
      // "not that year" from "no year to compare against".
      ...(activeInSetYear.has(player._id as string) ? { activeInSetYear: true } : {}),
      ...(onCardTeamInSetYear?.has(player._id as string) ? { onCardTeamInSetYear: true } : {}),
      // NEO-254 — say WHY a row whose name looks nothing like the card's is on
      // this list. Absent when the primary name matched, which is the norm.
      ...(matchedAliasFor(player, normalized)
        ? { matchedAlias: matchedAliasFor(player, normalized)! }
        : {}),
      ...(sportValueById?.has(player.sportId as string)
        ? { sportValue: sportValueById.get(player.sportId as string)! }
        : {}),
    });
  }
  return results;
}

/**
 * NEO-424 — the most players `buildExistingPlayerCandidatesForIds` renders.
 *
 * Its callers hand it a set-history answer plus the in-sport rivals: one
 * history player and at most `PLAYER_AMBIGUITY_SCAN_LIMIT` rivals, or the two
 * or three players one set has linked under one name. 16 is headroom over
 * both, and with `PLAYER_DESCRIPTION_MAX_TEAMS` team reads per player keeps
 * the worst case a few dozen point reads inside the mutation that calls it.
 * Ids past it are dropped, in input order (the caller puts its strongest
 * candidate first).
 */
export const MAX_CANDIDATES_FOR_IDS = 16;

/**
 * NEO-424 — the wizard's candidate list built from player IDS, in any sport.
 *
 * `buildExistingPlayerCandidates` starts from a name and a sport, which cannot
 * express the set-history answer: the players this set has already linked a
 * name to are whoever they are, and one of them may be a football player
 * guest-linked onto a baseball card (Bo Jackson). This one starts from the ids
 * the gate found and renders them the same way, each labelled with its home
 * sport so the wizard can say which sport a candidate plays.
 *
 * Differences from the name-keyed builder, all deliberate:
 *
 *  - It returns ONE candidate too. A lone id here is not "the only row of that
 *    name" (which is no choice); it is the history player beside zero in-sport
 *    rivals, and the Change path needs it on the list.
 *  - Order is the caller's, deduped, so the history player stays first.
 *  - Dangling ids (a player deleted since the gate) are dropped silently.
 *  - `activeInSetYear` is computed per player from the same span helpers the
 *    narrowing uses, not by running the narrowing, because the narrowing says
 *    nothing about a pool of one.
 *
 * `name` is the checklist string the row is for, used only to say which alias
 * matched. Exported as a plain function, like its sibling, because it is also called from mutations.
 */
export async function buildExistingPlayerCandidatesForIds(
  ctx: QueryCtx | MutationCtx,
  playerIds: ReadonlyArray<Id<"players">>,
  opts?: {
    name?: string;
    cardYear?: number;
    currentYear?: number;
    /** NEO-681 — the card's NB team names; see `playersOnCardTeamInYear`. */
    cardTeamNames?: ReadonlyArray<string>;
  },
): Promise<ExistingPlayerCandidate[]> {
  const seen = new Set<string>();
  const ids: Array<Id<"players">> = [];
  for (const id of playerIds) {
    if (seen.has(id as string)) continue;
    seen.add(id as string);
    ids.push(id);
    if (ids.length >= MAX_CANDIDATES_FOR_IDS) break;
  }
  const players: Array<Doc<"players">> = [];
  for (const id of ids) {
    const player = await ctx.db.get(id);
    if (player) players.push(player);
  }
  if (players.length === 0) return [];

  const sportValueById = new Map<string, string>();
  for (const player of players) {
    const key = player.sportId as string;
    if (sportValueById.has(key)) continue;
    const sport = await ctx.db.get(player.sportId);
    if (sport?.value) sportValueById.set(key, sport.value);
  }

  const active = new Set<string>();
  const { cardYear } = opts ?? {};
  const currentYear = opts?.currentYear ?? new Date().getFullYear();
  if (cardYear !== undefined && Number.isInteger(cardYear)) {
    for (const player of players) {
      const span = playerCareerSpan(player, currentYear);
      if (span !== null && spanCoversCardYear(span, cardYear, CARD_YEAR_TOLERANCE)) {
        active.add(player._id as string);
      }
    }
  }

  return await renderExistingPlayerCandidates(
    ctx,
    players,
    opts?.name ? normalizePlayerName(opts.name) : "",
    active,
    currentYear,
    sportValueById,
    (
      await playersOnCardTeamInYear(ctx, players, {
        cardYear,
        cardTeamNames: opts?.cardTeamNames,
        currentYear,
      })
    ).onTeam,
  );
}

/**
 * NEO-424 (rule E2) — every player who answers to this name in ANY sport,
 * distinct, capped at `limit`.
 *
 * The review gate's "only namesake" preselect: a name that matches nobody in
 * the set's sport but exactly one player elsewhere (a football player on a
 * baseball card) is offered as "Link to <name> (<sport>)" for the operator to
 * confirm. The gate only ever branches on "exactly one", so `limit` need only
 * be large enough to see a second distinct id; the caller passes a small
 * number.
 *
 * Returns `complete: false` when the alias range was cut by
 * `NAMESAKE_ALIAS_ROWS_CAP` before `limit` distinct players were seen: the
 * caller must then treat the answer as "not exactly one".
 *
 * Two index-prefix reads, never a scan: `players.by_name_normalized` (the
 * cross-sport index the primary name already has) and the `aliasNormalized`
 * prefix of `playerAliases.by_alias_normalized_and_sport_id`. `playerSports`
 * is not read: it adds sports to a player the first read already found, never
 * a new player. An alias row whose player is gone is skipped, as in
 * `sameNamePlayers`.
 *
 * Read-only and never a decision: a single namesake becomes a PRESELECT the
 * operator confirms, never a link.
 */
export async function namesakesAcrossSports(
  ctx: QueryCtx | MutationCtx,
  nameNormalized: string,
  limit: number,
  /** Test seam: can only SHRINK `NAMESAKE_ALIAS_ROWS_CAP`. */
  opts?: { aliasRowsCap?: number },
): Promise<{ players: Array<Doc<"players">>; complete: boolean }> {
  if (!nameNormalized || limit <= 0) return { players: [], complete: true };
  const aliasRowsCap = Math.max(
    1,
    Math.min(NAMESAKE_ALIAS_ROWS_CAP, Math.floor(opts?.aliasRowsCap ?? NAMESAKE_ALIAS_ROWS_CAP)),
  );
  const byName = await ctx.db
    .query("players")
    .withIndex("by_name_normalized", (q) => q.eq("nameNormalized", nameNormalized))
    .take(limit);
  const seen = new Set<string>(byName.map((player) => player._id as string));
  const merged = [...byName];
  // `limit` distinct players already answers "not exactly one" for good.
  if (merged.length >= limit) return { players: merged, complete: true };
  const aliasRows = await ctx.db
    .query("playerAliases")
    .withIndex("by_alias_normalized_and_sport_id", (q) =>
      q.eq("aliasNormalized", nameNormalized),
    )
    // One alias row per sport the player belongs to, so one player can fill
    // many rows of this range. Read one past the cap to tell "the range ended"
    // from "the cap ended it".
    .take(aliasRowsCap + 1);
  const overflowed = aliasRows.length > aliasRowsCap;
  for (const row of aliasRows.slice(0, aliasRowsCap)) {
    if (merged.length >= limit) break;
    const key = row.playerId as string;
    if (seen.has(key)) continue;
    seen.add(key);
    const player = await ctx.db.get(row.playerId);
    if (player) merged.push(player);
  }
  // NEO-424 (security audit) — the cap cut the range before `limit` distinct
  // players were seen, so a second namesake may sit past it. "Exactly one"
  // must not be decided on that: the answer is reported incomplete and the
  // caller makes no preselect.
  return { players: merged, complete: merged.length >= limit || !overflowed };
}

/**
 * NEO-424 — alias rows `namesakesAcrossSports` reads for one name. An alias
 * row exists per sport a player belongs to, so this covers several players
 * across every sport we track; reaching it makes the answer incomplete,
 * never "exactly one".
 */
export const NAMESAKE_ALIAS_ROWS_CAP = 64;

/**
 * List players for the picker UI. Filterable by sport for binder shells
 * that scope to a single league. Returns name + key flags only — full
 * documents are fetched on demand.
 */
export const list = query({
  args: {
    sportId: v.optional(v.id("selectorOptions")),
    limit: v.optional(v.number()),
  },
  returns: v.array(playerDocPublicValidator),
  handler: async (ctx, args) => {
    await requireSignedIn(ctx);
    // NEO-313 security review — floored and capped like `listForManagement`:
    // a caller passing 10_000 gets `PLAYER_LIST_MAX`, and 0 or a negative
    // number gets one row rather than an error from `.take`.
    const limit = clampLimit(args.limit, PLAYER_LIST_DEFAULT, PLAYER_LIST_MAX);
    const docs = args.sportId
      ? await playersInSport(ctx, args.sportId, limit)
      : await ctx.db.query("players").take(limit);
    return docs.map(toPublicPlayer);
  },
});

/** `players.list` — default and ceiling for `limit`. */
const PLAYER_LIST_DEFAULT = 100;
const PLAYER_LIST_MAX = 500;

/**
 * A client-supplied page size, floored at 1 and capped at `max`. A missing or
 * non-finite value takes `fallback`; a fraction rounds down. `.take` refuses
 * anything else, and a 0 would read as "nobody here".
 */
function clampLimit(value: number | undefined, fallback: number, max: number): number {
  const n = value !== undefined && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.max(1, Math.min(n, max));
}

/**
 * NEO-313 — how many multi-sport members of one sport `playersInSport` reads.
 * Members are rare (Bo Jackson, Deion Sanders), so this is headroom, not a
 * page: it is what keeps a runaway `playerSports` table from turning every
 * picker open into an unbounded read.
 */
const PLAYERS_IN_SPORT_MEMBER_CAP = 200;

/**
 * NEO-313 — the players who belong to a sport: the multi-sport members an
 * operator added through `playerSports` first, then home-sport players. A
 * guest appearance (a football player linked onto one baseball card) is NOT a
 * member and does not appear here.
 *
 * Members come FIRST and are read whatever the home count. They used to be
 * appended only while the home players left room, so in a sport with more
 * home players than the page (baseball, at 500) every member silently fell
 * off the set-sport picker and the Players list. Home players past the page
 * still do — that is what the typed search is for.
 *
 * Returns up to `take` rows; the caller probes `take = limit + 1` when it needs
 * to know whether there were more.
 */
async function playersInSport(
  ctx: QueryCtx,
  sportId: Id<"selectorOptions">,
  take: number,
): Promise<Array<Doc<"players">>> {
  const members = await ctx.db
    .query("playerSports")
    .withIndex("by_sport_id", (q) => q.eq("sportId", sportId))
    .take(Math.min(take, PLAYERS_IN_SPORT_MEMBER_CAP));
  const seen = new Set<string>();
  const memberIds: Array<Id<"players">> = [];
  for (const row of members) {
    if (seen.has(row.playerId as string)) continue;
    seen.add(row.playerId as string);
    memberIds.push(row.playerId);
  }
  // NEO-318 — the gets are independent, so issue them together rather than one
  // await per member; the order of `memberIds` (index order) is kept.
  const fetched = await Promise.all(memberIds.map((id) => ctx.db.get(id)));
  const out: Array<Doc<"players">> = [];
  for (const player of fetched) {
    if (player) out.push(player);
  }
  if (out.length >= take) return out;
  const home = await ctx.db
    .query("players")
    .withIndex("by_sport_id", (q) => q.eq("sportId", sportId))
    .take(take - out.length);
  for (const player of home) {
    // `syncPlayerSports` never stores a player's home sport, so this only
    // skips a row written around it.
    if (seen.has(player._id as string)) continue;
    seen.add(player._id as string);
    out.push(player);
  }
  return out;
}

/**
 * NEO-313 — attach `alsoSportIds` to a page of players for the admin list.
 *
 * NEO-318: read off the row's derived copy (`players.alsoSportIds`, kept by
 * `syncPlayerSports`), not one `playerSports` read per row — a 500-row page
 * was 500 index reads for a chip. Absent means none. Only the list uses this;
 * the detail panel and every membership check still read the side table.
 */
function withAlsoSports(players: ReadonlyArray<Doc<"players">>) {
  return players.map((player) => ({
    ...toPublicPlayer(player),
    alsoSportIds: player.alsoSportIds ?? [],
  }));
}

/**
 * Default and maximum result counts for `search`.
 *
 * A typeahead list is read, not scrolled — past roughly ten rows the user is
 * better served by typing another character than by scanning further. The cap
 * matters more than the default: it is what stops a caller quietly turning
 * this back into the 500-row fetch it replaces.
 */
const SEARCH_DEFAULT_LIMIT = 10;
const SEARCH_MAX_LIMIT = 25;

/**
 * NEO-147: server-side player typeahead, backing the `PlayerAutocomplete`
 * primitive.
 *
 * The four typeaheads that predate this (SetSelector's PlayerPicker,
 * TeamPicker, EntityLinkSearch, CareerTeamEntry) each fetch up to 500 rows and
 * filter in the browser with `.includes()`. That holds for an admin working
 * inside a single sport; it does not hold for a collector searching every
 * player we know from the spine-label designer. This queries the `search_name`
 * index instead — see the schema for why that indexes `name` and deliberately
 * not `nameNormalized`.
 *
 * `sportId` is an optional filter rather than a requirement: the spine-label
 * designer has no sport context (a collector simply types a name), while an
 * admin surface that does have one should pass it to keep results relevant.
 *
 * An empty query returns nothing rather than "the first N players" — a
 * typeahead that suggests before you type is noise, and it would also be an
 * unbounded browse of the table.
 *
 * Public, like `list` and `get` above: player rows are globally-shared
 * reference data and `toPublicPlayer` strips `createdByUserId`.
 *
 * Unlike `list`/`get`/`getManyByIds` above, this one DOES require a signed-in
 * caller. Not for confidentiality — the data is the same public reference data
 * — but for cost. A Convex deployment URL ships in the client bundle, so an
 * ungated public query is internet-reachable by anyone, and search is the most
 * expensive query class Convex offers; this is the codebase's first search
 * index. Every real caller (`/print/spine-label`, `/design/primitives`) already
 * sits behind `ProtectedLayout`, so the check costs nothing functionally.
 * Returns empty rather than throwing, so a signed-out render is a quiet no-op.
 */
export const search = query({
  args: {
    query: v.string(),
    sportId: v.optional(v.id("selectorOptions")),
    limit: v.optional(v.number()),
    /**
     * NEO-865 — "Link to existing…" only. When the typed text is exactly a
     * player's name in `sportId` (the key `namesakesForAutoLink` reads), every
     * such namesake, up to `PLAYER_AUTO_LINK_SCAN_LIMIT`, is returned and
     * marked `exactName`, after the usual rows. Ignored without `sportId`; no
     * other caller sends it, and their result is unchanged.
     *
     * Extra reads, worst case, on top of the usual ones: the three namesake
     * index reads (3 calls, at most 99 documents), at most 66 `db.get`s for
     * membership and alias rows, and for each of at most 32 extra rows one
     * `additionalSportIds` query, up to 3 team reads and one sport read. That
     * is 3 + 66 + 32 x 5 = 229 db calls and about 800 documents (`additionalSportIds` can read up to 16 rows
     * per player), against
     * Convex's 4,096 calls and 32,000 documents a query.
     */
    allNamesakes: v.optional(v.literal(true)),
  },
  returns: v.array(playerSearchResultValidator),
  handler: async (ctx, args) => {
    if (!(await getCurrentUserId(ctx))) return [];

    // NEO-330 — bounded before the search index sees it (`clampSearchQuery`).
    const term = clampSearchQuery(args.query).trim();
    if (!term) return [];

    const limit = clampLimit(args.limit, SEARCH_DEFAULT_LIMIT, SEARCH_MAX_LIMIT);

    const homeDocs = await ctx.db
      .query("players")
      .withSearchIndex("search_name", (q) => {
        const search = q.search("name", term);
        return args.sportId ? search.eq("sportId", args.sportId) : search;
      })
      .take(limit);
    // NEO-643 — a hyphen is a space in typed text: "smith jo" finds a stored
    // "smith-jones", whose key keeps the hyphen inside its token, so the key's
    // tokens are split on the hyphen here (the key itself is untouched). Main's
    // own reading of the typed text rides along (`storedNameMatchesTyped`), so
    // typing a stored "J-P Arencibia" in full still finds it.
    const readings = entityNameCompareReadings(term);
    const storedReadings = entityNameQueryReadings(term);
    /** Every typed token is the prefix of one of the name's tokens. */
    const matchesEveryToken = (nameNormalized: string) =>
      storedNameMatchesTyped(nameNormalized, readings, storedReadings);

    /*
     * NEO-313 — a multi-sport member of THIS sport is a player of this sport.
     *
     * The search index filters on the HOME sport only, so Bo Jackson (home:
     * football, also baseball) would be missing from a baseball picker. The
     * members of one sport are few — multi-sport athletes are rare — so they
     * are read from `playerSports.by_sport_id` (bounded) and matched in memory
     * against the denormalised `nameNormalized`: every typed token must be the
     * prefix of one of the name's tokens, the same prefix rule the search
     * index applies to the last term. Only rows for the requested sport are
     * read; nothing here looks at another sport.
     *
     * NEO-322 — under either reading of the typed text
     * (`entityNameCompareReadings`), so "J. T. R", one keystroke short of
     * "J. T. Re", still finds "jt realmuto" instead of looking for "jtr".
     */
    /*
     * NEO-414 — the member leg runs even when the home leg came back full.
     *
     * It used to run only while the home leg returned fewer than `limit`
     * rows. The search index matches ANY typed word, so a two-word name
     * whose surname is common in this sport ("Alejandro Alvarez" in
     * Baseball) fills the home leg with other Alvarezes and the member was
     * never looked for: a football player given Baseball vanished from every
     * baseball picker. Found when the E2E suite stopped minting
     * one-of-a-kind tokens and used real names.
     *
     * Then every row that matches EVERY typed word goes first, home or
     * member, in the order found; the home leg's partial matches fill what
     * is left. So the person typed in full is never pushed out by namesakes.
     */
    const memberDocs: Doc<"players">[] = [];
    if (args.sportId && (readings[0].length > 0 || storedReadings[0].length > 0)) {
      const members = await ctx.db
        .query("playerSports")
        .withIndex("by_sport_id", (q) => q.eq("sportId", args.sportId!))
        .take(SEARCH_MEMBER_SCAN);
      const seen = new Set<string>(homeDocs.map((d) => d._id as string));
      for (const row of members) {
        if (memberDocs.length >= limit) break;
        if (seen.has(row.playerId as string)) continue;
        if (!matchesEveryToken(row.nameNormalized)) continue;
        const player = await ctx.db.get(row.playerId);
        if (!player) continue;
        seen.add(row.playerId as string);
        memberDocs.push(player);
      }
    }
    const full = (doc: Doc<"players">) => matchesEveryToken(doc.nameNormalized);
    const usualDocs = [
      ...homeDocs.filter(full),
      ...memberDocs,
      ...homeDocs.filter((doc) => !full(doc)),
    ].slice(0, limit);

    // NEO-865 — every namesake of the typed text, not only the ones that fit
    // in `limit`; the usual rows keep their order and the rest follow them.
    const namesakeKey = args.allNamesakes && args.sportId ? normalizePlayerName(term) : "";
    const namesakeDocs =
      namesakeKey && args.sportId
        ? (await namesakesForAutoLink(ctx, namesakeKey, args.sportId)).players
        : [];
    const namesakeIds = new Set(namesakeDocs.map((d) => d._id as string));
    const usualIds = new Set(usualDocs.map((d) => d._id as string));
    const docs = [...usualDocs, ...namesakeDocs.filter((d) => !usualIds.has(d._id as string))];

    const sportValueById = new Map<string, string>();
    const teamById = new Map<string, Doc<"teams"> | null>();
    const out = [];
    for (const doc of docs) {
      const sportKey = doc.sportId as string;
      if (!sportValueById.has(sportKey)) {
        const sport = await ctx.db.get(doc.sportId);
        sportValueById.set(sportKey, sport?.value ?? "");
      }
      // Most recent first: an open stint (still there) outranks a closed one,
      // then by start year. What a picker shows is "who is this now".
      // NEO-285 — an undated stint (a college, years unknown) is the least
      // "now" thing a career holds, so it ranks after every dated one.
      // NEO-738 — display, not a career rule: the "who is this now" chips stay
      // the playing career (as NEO-678 had them). The filter makes the copy,
      // so the stored doc stays unsorted.
      const recent = (doc.teamYears ?? [])
        .filter((s) => s.role === undefined)
        .sort((a, b) => {
          if (a.fromYear === undefined || b.fromYear === undefined) {
            if (a.fromYear === b.fromYear) return 0;
            return a.fromYear === undefined ? 1 : -1;
          }
          return (
            (b.toYear ?? Number.POSITIVE_INFINITY) - (a.toYear ?? Number.POSITIVE_INFINITY) ||
            b.fromYear - a.fromYear
          );
        })
        .slice(0, SEARCH_RESULT_STINTS);
      const stints = [];
      for (const stint of recent) {
        const key = stint.teamId as string;
        if (!teamById.has(key)) teamById.set(key, await ctx.db.get(stint.teamId));
        const team = teamById.get(key);
        // A dangling team id is left out rather than shown as a blank chip.
        if (!team) continue;
        stints.push({
          label: teamFullName(team),
          ...(team.colors?.primary ? { primaryColor: team.colors.primary } : {}),
          ...(stint.fromYear !== undefined ? { fromYear: stint.fromYear } : {}),
          ...(stint.toYear !== undefined ? { toYear: stint.toYear } : {}),
        });
      }
      out.push({
        ...toPublicPlayer(doc),
        // One indexed read per row, bounded by `SEARCH_MAX_LIMIT` plus
        // `PLAYER_AUTO_LINK_SCAN_LIMIT` (the `allNamesakes` extras).
        alsoSportIds: await additionalSportIds(ctx, doc._id),
        sportValue: sportValueById.get(sportKey)!,
        stints,
        ...(namesakeIds.has(doc._id as string) ? { exactName: true as const } : {}),
      });
    }
    return out;
  },
});

/**
 * NEO-313 — how many multi-sport members of one sport `search` reads to match
 * a typed name against. Members are rare (Bo Jackson, Deion Sanders); this is
 * headroom, and past it a member is still found by exact name through the
 * review gate's `sameNamePlayers`.
 *
 * Kept small on purpose (security review): it runs on every keystroke of a
 * typeahead any signed-in user can drive, and the scan is paid before a
 * single row matches. 64 is far past the multi-sport athletes any one sport
 * has; `playersInSport` reads more because it runs once per picker open.
 */
const SEARCH_MEMBER_SCAN = 64;

/**
 * How many search-index rows feed the ranker, and how many rank out by default.
 *
 * NEO-212 security review: the `limit` argument is FLOORED as well as capped —
 * `Math.max(1, Math.min(...))`. `Math.min` alone left `limit: 0` (an empty
 * result that reads as "no near matches", i.e. "safe to create") and
 * `limit: -1` (`.slice(0, -1)` drops the LAST candidate, silently hiding one)
 * both reachable from the client. Neither is a data leak; both turn this
 * query's only job — warning before a duplicate write — into a warning that
 * quietly does not fire.
 */
const NEAR_MATCH_SEARCH_CANDIDATES = 10;
const NEAR_MATCH_DEFAULT_LIMIT = 5;
const NEAR_MATCH_MAX_LIMIT = 25;

/**
 * NEO-212: the "did you mean?" prompt in front of creating a player. The twin
 * of `teams.nearMatches` — see the section header above that function for what
 * Convex's search index actually does (OR-ish over terms, prefix matching on
 * the final term only, no typo tolerance) and why the fallback query below is
 * a second search rather than a bigger `.take()`.
 *
 * Three steps, widening:
 *
 *   1. The exact dedup key, via `by_name_normalized_and_sport_id`. This is the
 *      hit that must never be missed — a row `findOrCreate` would reuse.
 *   2. `search_name` on the whole name; if that returns nothing, a second
 *      search on the LAST token. Last, not longest: the ladder in
 *      `lib/pairing/names.ts` treats the final token as the surname and
 *      refuses to match anything whose surname disagrees, so the surname is
 *      the only term whose absence guarantees a miss. "Shohei" would happily
 *      out-rank the row we want; "Ohtani" cannot. `longestToken` is the
 *      fallback's fallback, for the degenerate name with no tokens left after
 *      normalisation.
 *   3. `rankPlayerCandidates` over the union, dropping everything it ranks
 *      neither exact nor close.
 *
 * Advisory only — `close` fires on a shared surname plus an initial, and two
 * brothers share both. The operator decides; this query only offers.
 *
 * Admin-gated, unlike `search` above: this one exists to guard a write to
 * globally-shared reference data, and its only caller is the review wizard.
 * Returns the public shape (never `createdByUserId` — see `toPublicPlayer`).
 */
export const nearMatches = query({
  args: {
    name: v.string(),
    sportId: v.id("selectorOptions"),
    limit: v.optional(v.number()),
    /**
     * NEO-865 — the Tidy Up Player row's fallback pick list: return EVERY
     * exact namesake (the auto-link window, at most
     * `PLAYER_AUTO_LINK_SCAN_LIMIT`) instead of only the exact rows that fit in
     * `limit`. `close` rows are limited exactly as without it. Only that row
     * sends it; the admin add form does not, and its result is unchanged.
     */
    allNamesakes: v.optional(v.literal(true)),
  },
  returns: v.array(
    v.object({
      _id: v.id("players"),
      name: v.string(),
      confidence: v.union(v.literal("exact"), v.literal("close")),
      // NEO-254: the one fact that separates two rows this query now returns
      // TOGETHER. Since the exact key stopped being read with `.first()`, a
      // forked name comes back as two `exact` rows, and a caller rendering a
      // control per row would give both the same accessible name. Optional
      // because a row created before the column, or by a picker, has none.
      birthYear: v.optional(v.number()),
      // NEO-254 — the alias that answered, when it was not the primary name.
      matchedAlias: v.optional(v.string()),
      // NEO-462 — the player's career, ranked by tenure, for the row's
      // description line. Structured so the client can style the parts;
      // `lib/players/player-description.ts` formats it. Omitted for a player
      // with no stints on file.
      career: v.optional(
        v.object({
          teams: v.array(
            v.object({
              name: v.string(),
              spans: v.array(
                v.object({
                  fromYear: v.number(),
                  toYear: v.optional(v.number()),
                }),
              ),
            }),
          ),
          moreTeams: v.number(),
        }),
      ),
    }),
  ),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);

    const name = args.name.trim();
    if (!name) return [];
    // NEO-212 security review: the same bound `createByAdmin` and
    // `savePlayerFields` put on a stored name, applied to the SEARCH TERM too.
    // An unbounded term is fed straight to a search index and to
    // `rankPlayerCandidates`'s per-token work; nothing that could ever match a
    // stored row is longer than a storable name, so refusing costs nothing
    // real. Refused rather than truncated, matching the write paths.
    if (name.length > MAX_PLAYER_NAME_LENGTH) {
      throw new ConvexError(
        `A player name is ${name.length} characters; the limit is ${MAX_PLAYER_NAME_LENGTH}.`,
      );
    }

    // Floored as well as capped — see NEAR_MATCH_DEFAULT_LIMIT above for what
    // `limit: 0` and `limit: -1` did without the `Math.max`.
    const limit = Math.max(
      1,
      Math.min(args.limit ?? NEAR_MATCH_DEFAULT_LIMIT, NEAR_MATCH_MAX_LIMIT),
    );

    // Keyed by id so the exact hit and a search hit for the same row collapse.
    const candidates = new Map<
      Id<"players">,
      {
        _id: Id<"players">;
        name: string;
        birthYear?: number;
        matchedAlias?: string;
        // NEO-462 — kept so the career line can be built for the rows that
        // survive the `limit`, without re-reading the player.
        teamYears?: Doc<"players">["teamYears"];
      }
    >();

    const normalized = normalizePlayerName(name);
    if (normalized) {
      /**
       * NEO-254 — every row on the exact key, not just the first.
       *
       * `.first()` was defensible while the key behaved as if it were unique.
       * It is not unique, and the bulk preload makes that ordinary: with two
       * "Bob Allen"s on file this panel showed ONE of them as an exact match,
       * and the wizard then promoted that single row to its primary "Link to
       * Bob Allen" button — a one-tap path to binding a card to the wrong man,
       * with the other row nowhere on screen. Listing them all is what turns
       * that into the choice it always was.
       */
      // NEO-865 — `allNamesakes` reads the auto-link window (32) so the Tidy Up
      // row's fallback list is complete; every other caller keeps the 8.
      const exact = args.allNamesakes
        ? (await namesakesForAutoLink(ctx, normalized, args.sportId)).players
        : await sameNamePlayers(ctx, normalized, args.sportId);
      for (const row of exact) {
        candidates.set(row._id, {
          _id: row._id,
          name: row.name,
          birthYear: row.birthYear,
          teamYears: row.teamYears,
          ...(matchedAliasFor(row, normalized)
            ? { matchedAlias: matchedAliasFor(row, normalized)! }
            : {}),
        });
      }
    }

    const searchPlayers = async (term: string) =>
      await ctx.db
        .query("players")
        .withSearchIndex("search_name", (q) =>
          q.search("name", term).eq("sportId", args.sportId),
        )
        .take(NEAR_MATCH_SEARCH_CANDIDATES);

    let hits = await searchPlayers(name);
    if (hits.length === 0) {
      const tokens = nameTokens(name);
      const fallbackTerm = tokens.length > 0 ? tokens[tokens.length - 1] : longestToken(name);
      if (fallbackTerm) hits = await searchPlayers(fallbackTerm);
    }
    for (const hit of hits) {
      // NEO-284 — do not let the search leg clobber an exact-leg entry for
      // the same row: it carries no `matchedAlias`, so overwriting here would
      // silently drop the `matchedAlias` the exact leg attached. Mirrors the
      // same fix in `teams.nearMatches`.
      if (candidates.has(hit._id)) continue;
      candidates.set(hit._id, {
        _id: hit._id,
        name: hit.name,
        birthYear: hit.birthYear,
        teamYears: hit.teamYears,
      });
    }

    const rows = [...candidates.values()];
    /*
     * NEO-254 — an alias-matched row is ranked on the name that MATCHED.
     *
     * `rankPlayerCandidates` scores each row's name against the query, and
     * "Metta World Peace" shares no token with "Ron Artest" — so a row the
     * exact leg had just found was then discarded by the ranker and never
     * reached the panel at all. Scoring the alias is what makes the two legs
     * agree about whether this row answers.
     *
     * The DISPLAY name is untouched: the operator picks between people, and a
     * row that rendered as its old name would be a second way to read one man
     * two ways, which is the whole defect being fixed.
     */
    const ranked = rows.map((row) => ({
      ...row,
      name: row.matchedAlias ?? row.name,
    }));
    const rankedAll = rankPlayerCandidates(name, ranked);
    // NEO-865 — `allNamesakes` keeps every exact row (at most the auto-link
    // window; the ranking puts them first) and applies `limit` to the rest by
    // rank position, which is where it cut `close` rows before: a `close` row
    // is shown only when it sits inside the first `limit`.
    let exactKept = 0;
    const shown = args.allNamesakes
      ? rankedAll.filter((entry, position) =>
          entry.confidence === "exact"
            ? ++exactKept <= PLAYER_AUTO_LINK_SCAN_LIMIT
            : position < limit,
        )
      : rankedAll.slice(0, limit);
    // NEO-462 — career lines only for the rows that survived the `limit`, and
    // only their shown teams are read; one cache so a shared team is read once.
    const currentYear = new Date().getFullYear();
    const teamNameById = new Map<string, string>();
    const results = [];
    for (const { index, confidence } of shown) {
      const row = rows[index];
      const career = await careerLineFor(
        ctx,
        row.teamYears,
        currentYear,
        teamNameById,
      );
      results.push({
        _id: row._id,
        name: row.name,
        confidence,
        // Omitted rather than sent as `undefined`, matching every other
        // optional field this file returns.
        ...(row.birthYear !== undefined ? { birthYear: row.birthYear } : {}),
        ...(row.matchedAlias ? { matchedAlias: row.matchedAlias } : {}),
        ...(career ? { career } : {}),
      });
    }
    return results;
  },
});

export const get = query({
  args: { id: v.id("players") },
  returns: v.union(playerDocPublicValidator, v.null()),
  handler: async (ctx, args) => {
    await requireSignedIn(ctx);
    const doc = await ctx.db.get(args.id);
    return doc ? toPublicPlayer(doc) : null;
  },
});

/**
 * NEO-235 — `get`, for an id that came out of a URL rather than out of a query.
 *
 * `/admin/players?player=<id>` puts a player id in a place anybody can retype,
 * and `get` above takes `v.id("players")`. An id argument that does not parse
 * is an ARGUMENT VALIDATION failure, which Convex raises before the handler
 * runs and the client surfaces as a thrown query — on a `useQuery` that means
 * the render throws and the screen is replaced by the app-level error boundary.
 * A hand-mangled query string is not a broken application, so it must not look
 * like one.
 *
 * Fixed on the SERVER rather than by validating the string in the browser,
 * because the browser cannot actually tell: a Convex id's shape is not a
 * documented format to regex against, and `normalizeId` is the only honest
 * check — it is also the one that knows the id names THIS table. A client-side
 * guess would have to be either loose (and still throw) or tight (and reject
 * ids that are fine).
 *
 * Same gate and same public shape as `get`, so the two cannot drift: the only
 * difference is that an unparseable or wrong-table id is answered `null`, the
 * same answer a well-formed id for a deleted row already got. The screen has
 * one "no such player" branch and this keeps it that way.
 *
 * `get` stays rather than being replaced by this. The two are not
 * interchangeable and the difference is the type check: a caller that already
 * holds a real `Id<"players">` — one that came out of another query, in this
 * backend's other clients as much as this one — should be made to prove it at
 * the boundary, and be told loudly if it cannot. This looser door is for the
 * one caller that genuinely holds a string a human could have typed.
 */
export const getByIdParam = query({
  args: { id: v.string() },
  // NEO-313 — with `alsoSportIds`: this is the Players admin detail's read,
  // and its Sports field shows the sports beyond the home one.
  returns: v.union(playerWithSportsPublicValidator, v.null()),
  handler: async (ctx, args) => {
    await requireSignedIn(ctx);
    const id = ctx.db.normalizeId("players", args.id);
    if (id === null) return null;
    const doc = await ctx.db.get(id);
    if (!doc) return null;
    return {
      ...toPublicPlayer(doc),
      alsoSportIds: await additionalSportIds(ctx, doc._id),
      ...(doc.shortCaptionName !== undefined ? { shortCaptionName: doc.shortCaptionName } : {}),
    };
  },
});

/**
 * Batch lookup for resolving a list of playerIds back to display rows.
 * NEO-25: the card detail panel renders player-name chips from
 * `cardChecklist.playerIds[]` without N round-trips. Mirrors
 * `teams.getManyByIds`. Missing IDs are silently dropped (an orphaned
 * link is a soft data error, not fatal). `createdByUserId` is stripped
 * via `toPublicPlayer`.
 *
 * NEO-202: this was the only function in this file with no identity check,
 * and the mirror it names — `teams.getManyByIds` — calls `requireSignedIn`.
 * That asymmetry is the exact shape NEO-154 called out (`teams.findOrCreate`
 * had no guard while its `players.findOrCreate` twin did), recurring with the
 * sides swapped. `requireSignedIn`, not `requireAdmin`: `players` is
 * signed-in-readable reference data — `get`, `search` and `findByNameAndSport`
 * all settle for signed-in — and the only callers (PlayerPicker, the card
 * detail chips) sit behind `ProtectedLayout` anyway.
 *
 * NEO-296: bounded, and still mirroring its twin — `lib/batchIdReads.ts` holds
 * the arithmetic for both. One `db.get` per DISTINCT id, at most
 * `GET_MANY_BY_IDS_MAX` (768) of them, so one execution costs ~770 system ops
 * at worst whatever the caller sends. Before it the cost was the length of the
 * array the caller built: the entity-review wizard pushed one id per
 * link-decided row with no dedup, and the 754-row 2024 Topps Chrome batch
 * spent ~754 ops on every re-run of a live subscription — which is the batch
 * the bound is sized to clear.
 */
export const getManyByIds = query({
  args: { ids: v.array(v.id("players")) },
  returns: v.array(playerDocPublicValidator),
  handler: async (ctx, args) => {
    await requireSignedIn(ctx);
    const rows = await readManyByIds(ctx, "players.getManyByIds", args.ids);
    return rows.map(toPublicPlayer);
  },
});

/**
 * Internal counterpart of `get` — used by Wikidata enrichment actions that
 * run outside the user's auth context. Internal queries never enforce
 * Clerk identity so background enrichment can read freely.
 */
export const getInternal = internalQuery({
  args: { id: v.id("players") },
  returns: v.union(playerDocValidator, v.null()),
  handler: async (ctx, args) => await ctx.db.get(args.id),
});

/**
 * Apply Wikidata enrichment to an existing player row. Called from the
 * Wikidata adapter action so this runs in a mutation context with no
 * external IO. Updates teamYears, isHallOfFame, externalIds.
 *
 * NEO-203 — deliberately a full write, not a gap-fill. The only caller is
 * `enrichPlayer`, whose creation-only guard means it reaches a player nobody
 * has touched (nothing to clobber); `savePlayerFields` below explains why an
 * edited row never gets here.
 */
export const applyEnrichmentInternal = internalMutation({
  args: {
    id: v.id("players"),
    teamYears: v.optional(v.array(v.object({
      teamId: v.id("teams"),
      fromYear: v.number(),
      toYear: v.optional(v.number()),
    }))),
    isHallOfFame: v.optional(v.boolean()),
    wikidataId: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const existing = await ctx.db.get(args.id);
    if (!existing) return null;

    const patch: {
      teamYears?: PlayerTeamYear[];
      isHallOfFame?: boolean;
      externalIds?: { wikidataId?: string; mlbamId?: number };
      lastUpdated: number;
    } = { lastUpdated: Date.now() };

    if (args.teamYears !== undefined) {
      /*
       * NEO-285 — an UNDATED stint survives a full write. Wikidata never
       * produces one (`enrichPlayer` drops a membership with no start year),
       * so every undated stint on a row came from the college load or an
       * operator, and a forced re-enrich replacing "the answer that turned out
       * to be wrong" was never an answer about those. Kept unless the incoming
       * career already has a stint on that team.
       */
      const incomingTeams = new Set<string>(args.teamYears.map((s) => s.teamId));
      // NEO-676: a managing stint is never Wikidata's answer about a player's
      // career (`enrichPlayer` produces playing stints only), so a forced
      // re-enrich keeps every one. NEO-858: a coaching stint is no different.
      const keptUndated = (existing.teamYears ?? []).filter(
        (s) =>
          s.role !== undefined ||
          (s.fromYear === undefined && !incomingTeams.has(s.teamId)),
      );
      patch.teamYears = sortTeamYears([...args.teamYears, ...keptUndated]);
    }

    if (args.isHallOfFame !== undefined) patch.isHallOfFame = args.isHallOfFame;
    // NEO-212 security review: an id that is not `Q<digits>` is DROPPED, not
    // stored. The value here originates at query.wikidata.org, so it is
    // external input arriving on a path with no operator in it, and a stored
    // id is later interpolated into an outbound link. Dropping is the right
    // failure: `enrichPlayer` treats any stored `wikidataId` as "already
    // enriched" and skips the row forever, so persisting a malformed one would
    // permanently opt the player out of enrichment — worse than having none.
    if (args.wikidataId !== undefined && isWikidataQid(args.wikidataId)) {
      patch.externalIds = { ...(existing.externalIds ?? {}), wikidataId: args.wikidataId };
    }
    await ctx.db.patch(args.id, patch);
    return null;
  },
});

// ===========================================================================
// NEO-212 — Player Management (/admin/players)
//
// The three functions below back the admin Players page, a mirror of
// /admin/teams. They are the only human-driven writers of `players` rows, and
// they are the reason `applyEnrichmentInternal`'s docstring above now has a
// live answer to its own "if a player editor is ever added" caveat — see the
// note on `savePlayerFields`.
//
// User-facing failures throw `ConvexError`, not bare `Error`. Convex replaces a
// plain `Error`'s message with "Server Error" in a deployed backend, and the
// NAME_TAKEN message below is *load-bearing UI data* (the page turns it into a
// link to the colliding player), so it has to survive the trip. Same choice
// `teams.findOrCreate` made in NEO-208.
// ===========================================================================

/**
 * Hard ceiling on rows returned by `listForManagement`.
 *
 * Lower than `teams`' 2000 on purpose: there are one or two orders of
 * magnitude more players than teams, and unlike the team screen this page has
 * a real server-side search (`players.search`) to fall back on, so the full
 * list only ever has to be a starting point rather than the whole dataset.
 */
const PLAYER_MANAGEMENT_CAP = 500;



/**
 * NEO-212 security review: upper bound on how many career stints one
 * `savePlayerFields` call may write to a single player row.
 *
 * The same guard rail, for the same reason, as
 * `MAX_MANUAL_CAREER_TEAMS` / `MAX_EXCLUDED_CAREER_TEAM_NAMES` (retired with
 * the review wizard) — and it was the gap those two left. That path
 * capped the wizard's route into `players.teamYears`; this editor is the OTHER
 * route into the same field and had no bound at all, so an unbounded array
 * reached the row through a per-stint validation loop that does a `ctx.db.get`
 * PER ENTRY. Ten thousand stints is ten thousand reads inside one mutation.
 *
 * Not a confidentiality boundary — this path is admin-gated — but admin-gated
 * is not the same as "cannot be driven by a compromised session or a UI bug",
 * and an unbounded write into a globally-shared reference row is worth
 * refusing on its own. A real career spans a handful of stints; 64 is generous
 * headroom and matches the wizard's number so the two routes agree.
 *
 * The refusal carries the COUNT, never the names: the message reaches Sentry
 * and the browser console through Convex's error path, and the names are
 * operator input. Same rule as `teams.resolveNames`'s over-length refusal.
 */
export const MAX_PLAYER_TEAM_YEARS = 64;

/**
 * NEO-212: the whole player list, for the Player Management page.
 *
 * This is the "nothing typed yet" view, and only that. The page switches to
 * `players.search` — the `search_name` index — the moment the admin types a
 * character, so this query never has to be the thing that finds a specific
 * player among tens of thousands. That is what lets it stay a capped `.take()`
 * rather than becoming a paginated browse.
 *
 * `truncated` is reported rather than silently dropped, for the same reason
 * `teams.listForManagement` reports it: a list that quietly stops at the cap
 * reads as "that is all the players", which is the kind of wrong the operator
 * cannot see. Here it is not a distant scale worry — 500 is a number a real
 * deployment passes early — so the flag is load-bearing from day one, and the
 * page uses it to show "N+ matches" instead of implying completeness.
 *
 * `createdByUserId` is stripped by `toPublicPlayer`, exactly as in every other
 * public query in this file. Admin-gated, but that is not a licence to leak the
 * audit field: the validator is what enforces it and the validator is public.
 */
export const listForManagement = query({
  args: {
    sportId: v.optional(v.id("selectorOptions")),
    limit: v.optional(v.number()),
  },
  returns: v.object({
    // NEO-313 — each row carries `alsoSportIds` for the "Also: Football" chip.
    players: v.array(playerWithSportsPublicValidator),
    totalCount: v.number(),
    truncated: v.boolean(),
  }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    return listForManagementImpl(ctx, args);
  },
});

/**
 * NEO-318 — the body of `listForManagement`, behind the admin gate. Exported
 * so a test can drive it with a `ctx` it controls (e.g. one that counts reads)
 * without an admin identity; never call it from a public handler without
 * `requireAdmin` first.
 */
export async function listForManagementImpl(
  ctx: QueryCtx,
  args: { sportId?: Id<"selectorOptions">; limit?: number },
) {
  // The cap is a ceiling, not a suggestion: a caller passing 10_000 gets 500.
  const limit = Math.max(
    1,
    Math.min(args.limit ?? PLAYER_MANAGEMENT_CAP, PLAYER_MANAGEMENT_CAP),
  );

  // limit + 1 is the truncation probe — one row past the cap is how we learn
  // there is more without paying for a count of the whole table.
  //
  // NEO-313: a sport's list is its home players PLUS the multi-sport members
  // an operator added (`playerSports`) — Bo Jackson is listed under baseball
  // as well as football. A guest appearance is not a member and stays out.
  const rows = args.sportId
    ? await playersInSport(ctx, args.sportId, limit + 1)
    : await ctx.db.query("players").take(limit + 1);

  const truncated = rows.length > limit;
  const players = withAlsoSports(rows.slice(0, limit));
  players.sort((a, b) => a.name.localeCompare(b.name));

  return { players, totalCount: players.length, truncated };
}

/**
 * NEO-212: admin quick-add for a player, the counterpart of `teams.findOrCreate`.
 *
 * NEO-220 REDREW the line this used to sit on. The old reasoning was that
 * `findOrCreate` was the SIGNED-IN reconciler and scheduled no enrichment,
 * while this one was admin-only and did — so they could not be one function
 * with a flag. Both halves are gone: `findOrCreate` is `requireAdmin` now and
 * enqueues on its own insert branch, and it was never what the commit path
 * calls (that inserts directly, already enriched).
 *
 * They stay separate for what is left, which is the RETURN CONTRACT. This one
 * answers `{ id, created }`, because the Player Management form has to say
 * "already here" and jump to the existing row rather than claim a creation;
 * `findOrCreate` answers a bare id, because a typeahead chip does not care
 * which branch produced it. Merging them would make every picker call site
 * destructure an answer it has no use for.
 *
 * Idempotent, and that is a correctness requirement rather than a convenience:
 * players are globally-shared rows keyed on (normalized name, sport), so a
 * double-submitted form must resolve to the existing row instead of creating a
 * second Mike Trout. `created` tells the page which happened, so it can say
 * "already here" and jump to the row rather than claiming a creation.
 */
export const createByAdmin = mutation({
  args: {
    name: v.string(),
    sportId: v.id("selectorOptions"),
    /** NEO-254 — see the identical arg on `findOrCreate` above. */
    birthYear: v.optional(v.number()),
    /**
     * NEO-254 — other names this player's cards carry, comma-separated in the
     * form and an array here.
     *
     * An alias MAY collide with another player in the sport: "Ken Griffey" on
     * both Griffeys is the point, and the card-year narrowing decides which
     * man a given card means. See `findAliasCollision` for the advisory the
     * form shows.
     */
    aliases: v.optional(v.array(v.string())),
    /** NEO-463 — see the identical arg on `findOrCreate` above. */
    oneNamePlayer: v.optional(v.literal(true)),
  },
  returns: v.object({
    id: v.id("players"),
    created: v.boolean(),
  }),
  handler: async (ctx, args): Promise<{ id: Id<"players">; created: boolean }> => {
    const userId = await requireAdmin(ctx);

    const name = args.name.trim();
    if (name.length === 0) {
      throw new ConvexError("A player name is required.");
    }
    if (name.length > MAX_PLAYER_NAME_LENGTH) {
      // The LENGTH, never the name: this string reaches Sentry and the browser
      // console through Convex's error path.
      throw new ConvexError(
        `A player name is ${name.length} characters; the limit is ${MAX_PLAYER_NAME_LENGTH}.`,
      );
    }

    // `sportId` is a bare `v.id("selectorOptions")` — the validator proves it
    // is an id in that table, not that it points at a SPORT. A player hung off,
    // say, a variantType row is unreachable by every query that matters
    // (`list`, `search` and `findByNameAndSport` all key on the sport row id),
    // so it would be an orphan. Same check `teams.findOrCreate` makes.
    const sportRow = await ctx.db.get(args.sportId);
    if (!sportRow || sportRow.level !== "sport") {
      throw new ConvexError("A player must be created under a sport.");
    }

    // NEO-254 — see the identical check in `findOrCreate` above.
    if (args.birthYear !== undefined) assertBirthYear(args.birthYear);

    const nameNormalized = normalizePlayerName(name);
    // The compound index, not `by_name_normalized` + a client-side sport
    // filter: a common surname matches across every sport we track, and the
    // narrow read is the difference on a table this size.
    //
    // NEO-254: bounded `.take()` rather than `.first()`, for the reason spelled
    // out on `sameNamePlayers` — the key is a dedup key, not a unique one.
    const candidates = await sameNamePlayers(ctx, nameNormalized, args.sportId);
    /**
     * NEO-254 — adopt, fork, or refuse. See `adoptOrForkOnCreate` for the full
     * rule and for why this form's answer differs from `findOrCreate`'s.
     *
     * This used to `return { created: false }` on the single-candidate branch
     * BEFORE it ever looked at `birthYear`, which made the form's own
     * "Create anyway" button unable to create anything: an operator adding the
     * second Bob Allen was silently handed the first one back, and told the
     * player already existed. A refusal the operator can act on lands on the
     * page's status line, which sits directly above a search that lists the
     * rows in question.
     */
    const adopted = adoptOrForkOnCreate(candidates, args.birthYear, name);
    // NOT enqueued — see the creation-only note on the insert below.
    if (adopted) return { id: adopted._id, created: false };

    // NEO-463 — insert branch only: an adopted exact-name row returned above.
    await assertNotNameFragment(ctx, name, args.sportId, args.oneNamePlayer);

    // NEO-254 — bounded and de-duplicated. NOT checked for collisions: an
    // alias another player already answers to is allowed, and the card-year
    // narrowing is what tells the two apart.
    const aliases = args.aliases
      ? normalizePlayerAliasList(args.aliases, name)
      : [];

    const id = await ctx.db.insert("players", {
      name,
      nameNormalized,
      sportId: args.sportId,
      ...(aliases.length ? { aliases } : {}),
      ...(args.birthYear !== undefined ? { birthYear: args.birthYear } : {}),
      createdByUserId: userId,
      lastUpdated: Date.now(),
    });
    if (aliases.length) {
      await syncPlayerAliases(ctx, {
        playerId: id,
        aliases,
      });
    }

    // An audit trail for a shared-row creation an operator triggers from a
    // form. Structured JSON, not concatenation — the name is operator input and
    // must not be able to shape a log line.
    console.log(
      JSON.stringify({ msg: "player_created", playerId: id, sportId: args.sportId, userId }),
    );

    /**
     * Enrich the player we just INSERTED, and only that.
     *
     * The early `return { id: existing._id, created: false }` above is what
     * makes this honour `enqueueEnrichment`'s CREATION-ONLY contract (see the
     * contract note in `wikidataPool.ts`): a player this mutation FOUND leaves
     * without being enqueued. Jason, 2026-09-02: "if the player is already
     * known we should not try to look up the data again."
     *
     * There is no `force` arg: the Re-enrich buttons that set it were removed
     * (Jason, 2026-12-09), so nothing can re-enrich a known player.
     *
     * Scheduled rather than awaited inline because enrichment is a network
     * round-trip and this is a mutation — the same reason `teams.findOrCreate`
     * schedules its own.
     */
    await ctx.scheduler.runAfter(0, internal.wikidataPool.enqueueEnrichment, {
      playerIds: [id],
    });

    return { id, created: true };
  },
});

/**
 * NEO-856 — a refused short caption name. Structured, like SPORT_HAS_CARDS, so
 * the player panel can show the sentence at the field it is about.
 */
function shortCaptionNameRefused(message: string) {
  return new ConvexError({ code: "SHORT_CAPTION_NAME", message });
}

/**
 * NEO-212: manual field entry for the player editor — the counterpart of
 * `teams.saveTeamFields`.
 *
 * ## This is the editor `applyEnrichmentInternal` warned about
 *
 * That function's docstring justifies its blind full write by observing that
 * `players` has no hand-editor, so there is no human input for a gap-fill rule
 * to protect. This function is that editor, and the caveat it names ("if a
 * player editor is ever added, this needs the `teams` treatment") now applies.
 *
 * It is NOT resolved here, deliberately: `enrichPlayer`'s creation-only guard
 * (NEO-203, pinned by convex/enrichmentCreationOnly.test.ts) means an
 * automatic lookup never fires for a player carrying career teams, a
 * Hall-of-Fame answer, or a Wikidata id — which is every player this function
 * has touched. No path reaches `applyEnrichmentInternal` for an edited row
 * any more: the player panel's "Re-enrich from Wikidata" button was
 * removed (Jason, 2026-12-09), so a
 * player's stored answer is only ever replaced by the operator's own edit.
 *
 * ## Field semantics
 *
 * Omitting a field leaves it alone. The Wikidata id is not editable here: the
 * only ways to change `externalIds` on a player are the enrichment and the
 * "Remove Sync Links" action (NEO-771).
 *
 * `name` changes rewrite `nameNormalized` too, or the row becomes invisible to
 * every `by_name_normalized` lookup that resolves checklist names back onto it
 * — silently, and only discovered later as a duplicate player.
 *
 * `createdByUserId` is never touched. It is an audit field; an edit is not a
 * re-creation and rewriting it would erase who actually introduced the row.
 */
export const savePlayerFields = mutation({
  args: {
    id: v.id("players"),
    name: v.optional(v.string()),
    isHallOfFame: v.optional(v.boolean()),
    /**
     * The player's whole career history, replaced wholesale. An empty array is
     * a legitimate value and clears it — "this player has no recorded stints"
     * is a real answer, distinct from "nobody has said".
     */
    teamYears: v.optional(
      v.array(
        v.object({
          teamId: v.id("teams"),
          // NEO-285 — absent on an undated stint. The editor cannot create
          // one, but it round-trips the ones the college load wrote, so a
          // save that touches any stint must not refuse them.
          fromYear: v.optional(v.number()),
          toYear: v.optional(v.number()),
          // NEO-676 — absent on a playing stint. The editor round-trips it
          // unchanged; a save that touches any stint must not drop or refuse it.
          role: v.optional(stintRoleValidator),
        }),
      ),
    ),
    /**
     * NEO-254 — the player's birth year, or `null` to clear it.
     *
     * Editable because it is the field that tells two same-name players apart,
     * and therefore the field an operator most needs to be able to correct: a
     * wrong one makes the review wizard's candidate list actively misleading,
     * and `findOrCreate`'s tiebreaker resolve to the wrong man. Clearable for
     * the same reason `wikidataId` is — "" and "unset" are different states,
     * and a year nobody is sure of is better absent than wrong.
     */
    birthYear: v.optional(v.union(v.number(), v.null())),
    /** NEO-792 — the player's country as English text, or `null` to clear it. */
    country: v.optional(v.union(v.string(), v.null())),
    /**
     * NEO-856 — the short name a sticker caption says for this player (Jason,
     * 2026-12-18: "add PCA as a 'short caption name'"), or `null` to clear it.
     * Shorter than the name this save leaves on the row, at most
     * `CAPTION_WORD_SHORT_MAX` characters.
     */
    shortCaptionName: v.optional(v.union(v.string(), v.null())),
    /**
     * NEO-792 — the years the player's career ran (either end may be absent),
     * replaced wholesale, or `null` to clear it.
     */
    careerYears: v.optional(
      v.union(v.object({ from: v.optional(v.number()), to: v.optional(v.number()) }), v.null()),
    ),
    /**
     * NEO-792 — the player's own league (a tennis player's tour), or `null` to
     * clear it. Must be a league of the player's home sport.
     */
    leagueId: v.optional(v.union(v.id("leagues"), v.null())),
    /**
     * NEO-254 — the other names this player's cards carry, replaced wholesale.
     * An empty array clears them, which is how an operator says "these were
     * wrong". Omitted leaves them alone.
     */
    aliases: v.optional(v.array(v.string())),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);

    const existing = await ctx.db.get(args.id);
    if (!existing) throw new ConvexError("Player not found");

    const patch: {
      name?: string;
      nameNormalized?: string;
      isHallOfFame?: boolean;
      externalIds?: { wikidataId?: string; mlbamId?: number };
      teamYears?: PlayerTeamYear[];
      birthYear?: number;
      country?: string;
      shortCaptionName?: string;
      careerYears?: { from?: number; to?: number };
      leagueId?: Id<"leagues">;
      aliases?: string[];
      lastUpdated: number;
    } = { lastUpdated: Date.now() };

    if (args.birthYear !== undefined) {
      if (args.birthYear === null) {
        // Dropped entirely, so a cleared row is indistinguishable from one
        // that never carried a year — the rule `externalIds` follows below.
        patch.birthYear = undefined;
      } else {
        assertBirthYear(args.birthYear);
        patch.birthYear = args.birthYear;
      }
    }

    // NEO-792 — country, career years and league: `null` clears (the field is
    // dropped, as `birthYear` is), a value is bounded like the loader's.
    if (args.country !== undefined) {
      patch.country = args.country === null ? undefined : normalizePlayerCountry(args.country);
    }
    if (args.careerYears !== undefined) {
      patch.careerYears =
        args.careerYears === null ? undefined : normalizePlayerCareerYears(args.careerYears);
    }
    if (args.leagueId !== undefined) {
      if (args.leagueId === null) {
        patch.leagueId = undefined;
      } else {
        const league = await ctx.db.get(args.leagueId);
        if (!league) throw new ConvexError("That league no longer exists.");
        if (league.sportId !== existing.sportId) {
          throw new ConvexError("A player's league must be one of the player's own sport.");
        }
        patch.leagueId = args.leagueId;
      }
    }

    if (args.name !== undefined) {
      const trimmed = args.name.trim();
      if (trimmed.length === 0) {
        throw new ConvexError("A player name is required.");
      }
      if (trimmed.length > MAX_PLAYER_NAME_LENGTH) {
        throw new ConvexError(
          `A player name is ${trimmed.length} characters; the limit is ${MAX_PLAYER_NAME_LENGTH}.`,
        );
      }
      const nameNormalized = normalizePlayerName(trimmed);

      // A rename onto an existing (normalized name, sport) key would create the
      // exact duplicate the whole normalization scheme exists to prevent, and
      // the two rows could then never be told apart by any lookup. Refuse, and
      // hand the page the OTHER row's id so it can offer "go to that player"
      // instead of leaving the operator to search for it.
      //
      // The message carries an id and the name the operator just typed —
      // nothing else. No PII beyond what they supplied, and specifically not
      // the other row's `createdByUserId`.
      const collision = await ctx.db
        .query("players")
        .withIndex("by_name_normalized_and_sport_id", (q) =>
          q.eq("nameNormalized", nameNormalized).eq("sportId", existing.sportId),
        )
        .first();
      if (collision && collision._id !== args.id) {
        throw new ConvexError(`NAME_TAKEN:${collision._id}`);
      }

      patch.name = trimmed;
      patch.nameNormalized = nameNormalized;
    }

    if (args.isHallOfFame !== undefined) {
      patch.isHallOfFame = args.isHallOfFame;
    }

    if (args.teamYears !== undefined) {
      // Bounded BEFORE the loop below, which does one `ctx.db.get` per entry.
      // Checking inside it would still have performed the reads.
      if (args.teamYears.length > MAX_PLAYER_TEAM_YEARS) {
        throw new ConvexError(
          `A player has ${args.teamYears.length} career stints; the limit is ${MAX_PLAYER_TEAM_YEARS}.`,
        );
      }

      const maxYear = maxCareerYear();
      const seen = new Set<string>();
      // NEO-313 — a multi-sport player's career spans every sport they belong
      // to: Bo Jackson's Royals stint and his Raiders stint are both his.
      const playerSportIds = new Set<string>([
        existing.sportId,
        ...(await additionalSportIds(ctx, args.id)),
      ]);

      for (const stint of args.teamYears) {
        const team = await ctx.db.get(stint.teamId);
        if (!team) {
          throw new ConvexError("A career stint points at a team that no longer exists.");
        }
        // A cross-sport stint is not a harmless oddity: `teams.list` and every
        // picker scope by sport, so the stint would render as a dangling id the
        // operator cannot see, let alone fix. NEO-313: "cross-sport" means
        // outside EVERY sport the player belongs to.
        if (!playerSportIds.has(team.sportId)) {
          throw new ConvexError(
            `A career stint names a team from another sport: ${team.name}.`,
          );
        }

        if (stint.fromYear === undefined) {
          // NEO-285 — undated: a team and nothing else. An end year with no
          // start is not a stint anyone can read.
          if (stint.toYear !== undefined) {
            throw new ConvexError("A career stint with an end year needs a start year.");
          }
          // NEO-676: a managing stint is a different stint from a playing one.
          const key = `${stint.teamId}:undated${stint.role ? `:${stint.role}` : ""}`;
          if (seen.has(key)) {
            throw new ConvexError(`${team.name} is listed twice without years.`);
          }
          seen.add(key);
          continue;
        }
        if (!Number.isInteger(stint.fromYear) || stint.fromYear < MIN_CAREER_YEAR || stint.fromYear > maxYear) {
          throw new ConvexError(
            `A career start year must be a whole year between ${MIN_CAREER_YEAR} and ${maxYear}.`,
          );
        }
        if (stint.toYear !== undefined) {
          if (!Number.isInteger(stint.toYear) || stint.toYear < MIN_CAREER_YEAR || stint.toYear > maxYear) {
            throw new ConvexError(
              `A career end year must be a whole year between ${MIN_CAREER_YEAR} and ${maxYear}.`,
            );
          }
          if (stint.toYear < stint.fromYear) {
            throw new ConvexError("A career stint cannot end before it starts.");
          }
        }

        // Duplicate detection is on (teamId, fromYear), NOT on teamId: two
        // stints at one franchise are real history — traded away, re-signed
        // later — and collapsing them is data loss. Only a literal repeat of
        // the same stint is refused. See `sortTeamYears`.
        // NEO-676: the role is part of the identity, so a player-manager can
        // hold a playing stint and a managing stint in the same season.
        const key = `${stint.teamId}:${stint.fromYear}${stint.role ? `:${stint.role}` : ""}`;
        if (seen.has(key)) {
          throw new ConvexError(
            `${team.name} is listed twice starting in ${stint.fromYear}.`,
          );
        }
        seen.add(key);
      }

      patch.teamYears = sortTeamYears(args.teamYears);
    }

    /*
     * NEO-856 — the short caption name, checked against the NAME this save is
     * leaving on the row (`patch.name` when one was sent), only when it is sent.
     * `null` clears it (the field is dropped, as `birthYear` is).
     */
    if (args.shortCaptionName !== undefined) {
      if (args.shortCaptionName === null) {
        patch.shortCaptionName = undefined;
      } else {
        const short = normalizeCaptionShort(args.shortCaptionName);
        if (!short.ok) throw shortCaptionNameRefused(short.message);
        const tooLong = shortNotShorterProblem(short.short, patch.name ?? existing.name);
        if (tooLong) throw shortCaptionNameRefused(tooLong);
        patch.shortCaptionName = short.short;
      }
    }

    /*
     * NEO-254 — aliases last, because they are checked against the NAME this
     * save is leaving on the row.
     *
     * A rename and an alias edit in one save have to agree: renaming a player
     * to a string that is also in their own alias box should drop the alias,
     * not store both. `patch.name` is the new name when one was sent and
     * `existing.name` otherwise, which is exactly the row the aliases will sit
     * beside once this patch lands.
     */
    if (args.aliases !== undefined) {
      const aliases = normalizePlayerAliasList(
        args.aliases,
        patch.name ?? existing.name,
      );
      // Dropped entirely once empty, so a cleared row is indistinguishable
      // from one that never had an alias — the rule `externalIds` follows.
      patch.aliases = aliases.length > 0 ? aliases : undefined;
      await syncPlayerAliases(ctx, {
        playerId: args.id,
        aliases,
      });
    }

    await ctx.db.patch(args.id, patch);
    // NEO-792 — a card with no team takes the league its players share, so a
    // changed league re-settles the cards that carry this player.
    if (args.leagueId !== undefined && patch.leagueId !== existing.leagueId) {
      await schedulePlayerLeagueRecompute(ctx, args.id, existing.leagueId);
    }
    // NEO-677 (D10) — a birth year that contradicts the stored birth date is
    // raised for review (and one that now agrees clears it), in this
    // transaction, from the live row.
    if (args.birthYear !== undefined) {
      await raiseBirthYearEdit(ctx, args.id);
    }
    // NEO-535 — a card's description names its players, and collector search
    // reads it. The cards whose description is still the builder's follow the
    // new name (a description an operator wrote is left alone); the first page
    // here, any rest on a scheduled chain.
    if (patch.name !== undefined && patch.name !== existing.name) {
      await refreshDescriptionsAfterRename(
        ctx,
        { kind: "player", playerId: args.id, before: { name: existing.name } },
        { inline: true },
      );
    }
    // NEO-313 — `playerSports.nameNormalized` is a denormalised copy, so a
    // rename rewrites it through the table's one writer (same list, so the
    // sport set is unchanged and only the stale copies are patched).
    if (patch.nameNormalized !== undefined && patch.nameNormalized !== existing.nameNormalized) {
      await syncPlayerSports(ctx, args.id, await additionalSportIds(ctx, args.id));
    }
    return null;
  },
});

/**
 * NEO-313 — how many of a player's cards a removal refusal counts before it
 * stops counting. The number is shown to the operator; past this it is a
 * floor, and the answer ("remove the cards first") is the same.
 */
const SPORT_REMOVAL_COUNT_CAP = 1000;

/**
 * NEO-313 — the Players admin's Sports field: set the sports this player
 * belongs to BESIDES their home sport (Bo Jackson: football, also baseball).
 *
 * `sportIds` is the whole list, replaced. The home sport is dropped if sent;
 * changing the home sport is not this mutation's job. At most
 * `MAX_PLAYER_EXTRA_SPORTS`.
 *
 * ## Removing a sport is refused while something depends on it
 *
 * - A card in that sport still carries the player (`cardPlayerLinks`, keyed by
 *   the CARD's sport): `ConvexError({ code: "SPORT_HAS_CARDS", sportId, count })`.
 *   Removing it would leave the card pointing at a player the sport no longer
 *   claims — and the next set built in that sport would mint a twin.
 * - A career stint is at a team in that sport:
 *   `ConvexError({ code: "SPORT_HAS_STINTS", sportId, count })`. The stint
 *   editor refuses a stint outside the player's sports, so leaving one behind
 *   would make every later save of this player's career fail.
 *
 * Structured errors so the page can say which sport and how many, and offer
 * the way out, without parsing a sentence.
 *
 * Writes through `syncPlayerSports`, the table's one writer, which also
 * re-derives the per-sport alias rows.
 */
export const setAdditionalSports = mutation({
  args: {
    playerId: v.id("players"),
    sportIds: v.array(v.id("selectorOptions")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const userId = await requireAdmin(ctx);
    // Bounded before anything is read per entry. Home sport plus the cap is
    // the most a well-formed call can carry, with room for a repeat.
    if (args.sportIds.length > (MAX_PLAYER_EXTRA_SPORTS + 1) * 2) {
      throw new ConvexError(
        `A player can belong to at most ${MAX_PLAYER_EXTRA_SPORTS} sports besides their own.`,
      );
    }
    const player = await ctx.db.get(args.playerId);
    if (!player) throw new ConvexError("Player not found");

    const wanted: Array<Id<"selectorOptions">> = [];
    for (const sportId of args.sportIds) {
      if (sportId === player.sportId || wanted.includes(sportId)) continue;
      wanted.push(sportId);
    }
    if (wanted.length > MAX_PLAYER_EXTRA_SPORTS) {
      throw new ConvexError(
        `A player can belong to at most ${MAX_PLAYER_EXTRA_SPORTS} sports besides their own.`,
      );
    }
    for (const sportId of wanted) {
      // The validator proves an id in `selectorOptions`, not a SPORT row — a
      // player "in" a variant type would be unreachable by every sport-keyed
      // lookup, the check `createByAdmin` makes for the home sport.
      const sport = await ctx.db.get(sportId);
      if (!sport || sport.level !== "sport") {
        throw new ConvexError("Only a sport can be added to a player's sports.");
      }
    }

    const current = await additionalSportIds(ctx, args.playerId);
    const removed = current.filter((sportId) => !wanted.includes(sportId));
    const teamSportById = new Map<string, Id<"selectorOptions"> | null>();
    for (const sportId of removed) {
      const cards = await ctx.db
        .query("cardPlayerLinks")
        .withIndex("by_player_and_sport", (q) =>
          q.eq("playerId", args.playerId).eq("sportId", sportId),
        )
        .take(SPORT_REMOVAL_COUNT_CAP);
      // NEO-528 — a card he is only pictured on ("Also pictured") holds the
      // sport too: removing it would leave that card naming a player outside
      // its sport.
      const cameos =
        cards.length < SPORT_REMOVAL_COUNT_CAP
          ? await cardSecondaryPlayerLinkPage(ctx, args.playerId, sportId, SPORT_REMOVAL_COUNT_CAP - cards.length)
          : [];
      if (cards.length + cameos.length > 0) {
        throw new ConvexError({ code: "SPORT_HAS_CARDS", sportId, count: cards.length + cameos.length });
      }
      let stints = 0;
      for (const stint of player.teamYears ?? []) {
        const key = stint.teamId as string;
        if (!teamSportById.has(key)) {
          teamSportById.set(key, (await ctx.db.get(stint.teamId))?.sportId ?? null);
        }
        if (teamSportById.get(key) === sportId) stints++;
      }
      if (stints > 0) {
        throw new ConvexError({ code: "SPORT_HAS_STINTS", sportId, count: stints });
      }
    }

    await syncPlayerSports(ctx, args.playerId, wanted);
    // Ids and counts only.
    console.log(
      JSON.stringify({
        msg: "player_sports_set",
        playerId: args.playerId,
        sportCount: wanted.length,
        removedCount: removed.length,
        userId,
      }),
    );
    return null;
  },
});

/** NEO-313 — how many of a player's cards the admin detail lists. */
export const CARDS_FOR_PLAYER_CAP = 200;

/**
 * NEO-313 — a card's place in the catalogue, for a list that spans sets:
 * "2026 Bowman Ultimate Autograph Book · Insert". Year, then the set name
 * (with the brand in front when the set name does not already carry it and
 * NB knows the brand), then every variant level below the set.
 *
 * Display only — nothing keys on it.
 */
async function setBreadcrumb(
  getNode: (id: Id<"selectorOptions">) => Promise<Doc<"selectorOptions"> | null>,
  selectorOptionId: Id<"selectorOptions">,
): Promise<string> {
  const chain: Array<Doc<"selectorOptions">> = [];
  let cursor: Id<"selectorOptions"> | undefined = selectorOptionId;
  for (let depth = 0; cursor && depth < 16; depth++) {
    const node = await getNode(cursor);
    if (!node) break;
    chain.push(node);
    if (node.level === "sport") break;
    cursor = node.parentId;
  }
  chain.reverse();
  const year = chain.find((n) => n.level === "year")?.value;
  const manufacturer = chain.find((n) => n.level === "manufacturer");
  const setName = chain.find((n) => n.level === "setName")?.value;
  let title = setName ?? "";
  if (
    manufacturer &&
    manufacturer.metadata?.isBrandUnknown !== true &&
    setName &&
    !setName.toLowerCase().includes(manufacturer.value.toLowerCase())
  ) {
    title = `${manufacturer.value} ${setName}`;
  }
  const head = [year, title].filter(Boolean).join(" ");
  const variants = chain
    .filter((n) => n.level === "variantType" || n.level === "insert" || n.level === "parallel")
    .map((n) => n.value);
  return [head, ...variants].filter(Boolean).join(" · ");
}

/**
 * NEO-313 — every card that carries this player, across every set and sport,
 * for the Players admin detail. Read through the derived `cardPlayerLinks`
 * index (Convex cannot index `cardChecklist.playerIds`). `sportId` is the
 * CARD's sport, so a football player's guest card in a baseball set comes back
 * marked baseball.
 *
 * Up to `CARDS_FOR_PLAYER_CAP`. Admin-gated: it is an operator screen, and the
 * breadcrumb walks are a few reads per distinct set.
 */
export const cardsForPlayer = query({
  args: { playerId: v.id("players") },
  returns: v.array(
    v.object({
      cardId: v.id("cardChecklist"),
      cardNumber: v.string(),
      cardName: v.string(),
      selectorOptionId: v.id("selectorOptions"),
      setLabel: v.string(),
      sportId: v.id("selectorOptions"),
      sportValue: v.string(),
    }),
  ),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const links = await ctx.db
      .query("cardPlayerLinks")
      .withIndex("by_player_and_sport", (q) => q.eq("playerId", args.playerId))
      .take(CARDS_FOR_PLAYER_CAP);

    const nodes = new Map<string, Doc<"selectorOptions"> | null>();
    const getNode = async (id: Id<"selectorOptions">) => {
      const key = id as string;
      if (!nodes.has(key)) nodes.set(key, await ctx.db.get(id));
      return nodes.get(key) ?? null;
    };
    const labels = new Map<string, string>();
    const out = [];
    for (const link of links) {
      const card = await ctx.db.get(link.cardChecklistId);
      // The index is derived; a row that outlived its card is residue.
      if (!card) continue;
      const key = card.selectorOptionId as string;
      if (!labels.has(key)) {
        labels.set(key, await setBreadcrumb(getNode, card.selectorOptionId));
      }
      out.push({
        cardId: card._id,
        cardNumber: card.cardNumber,
        cardName: card.cardName,
        selectorOptionId: card.selectorOptionId,
        setLabel: labels.get(key)!,
        sportId: link.sportId,
        sportValue: (await getNode(link.sportId))?.value ?? "",
      });
    }
    return out;
  },
});

// ===========================================================================
// NEO-574 — the career check's commit-side piece: appending the stints the
// operator added. (The re-linked players are validated by
// `selectorOptions.validateOperatorPlayerIds`, beside the team check.)
// ===========================================================================

/** Stints one `appendCareerStints` call appends, in total. */
export const MAX_CAREER_STINT_APPENDS = 200;

/**
 * NEO-574 — append the stints the operator added in the wizard's career check.
 * Its own commit phase, after the prelude's resolve walk, so a stint for a
 * team the batch just created already has a team id.
 *
 * Additive and idempotent: a stint whose `(teamId, fromYear, role)` the player
 * already has is left alone (a retried commit adds nothing twice), the
 * existing ones are never edited or removed, and the merged list is stored
 * in the one canonical order (`sortTeamYears`). Years are held to the same
 * bounds every other writer holds (`assertCareerStintYears`), and a career
 * stays within `MAX_PLAYER_TEAM_YEARS`.
 *
 * A stint whose player or team is gone, whose team is in a sport the player
 * does not belong to, or that would push the career past the cap is skipped
 * and counted, never written. Counts only; the caller logs ids.
 */
type CareerStintAppend = {
  playerId: Id<"players">;
  teamId: Id<"teams">;
  fromYear: number;
  toYear?: number;
  /** NEO-678: absent on a playing stint, "manager" on a managing one, NEO-858: "coach". */
  role?: StintRole;
};

/** `appendCareerStints`'s body, shared with the public `addStint`. */
export async function appendCareerStintsImpl(
  ctx: MutationCtx,
  stints: ReadonlyArray<CareerStintAppend>,
): Promise<{ added: number; existing: number; skipped: number }> {
  if (stints.length > MAX_CAREER_STINT_APPENDS) {
    throw new Error(
      `appendCareerStints: ${stints.length} stints exceeds the ${MAX_CAREER_STINT_APPENDS}-stint limit`,
    );
  }
  const maxYear = maxCareerYear();
  for (const stint of stints) {
    assertCareerStintYears(stint.fromYear, stint.toYear, maxYear);
  }
  const byPlayer = new Map<string, Array<CareerStintAppend>>();
  for (const stint of stints) {
    const key = stint.playerId as string;
    const list = byPlayer.get(key);
    if (list) list.push(stint);
    else byPlayer.set(key, [stint]);
  }
  let added = 0;
  let existing = 0;
  let skipped = 0;
  const teamSport = new Map<string, Id<"selectorOptions"> | null>();
  for (const stints of byPlayer.values()) {
    const player = await ctx.db.get(stints[0].playerId);
    if (!player) {
      skipped += stints.length;
      continue;
    }
    const sportIds = new Set<string>([
      player.sportId as string,
      ...(await additionalSportIds(ctx, player._id)),
    ]);
    const current = player.teamYears ?? [];
    // NEO-676/NEO-678: the role is part of the identity, so a managing stint
    // on a team-year is never a duplicate of a playing one, nor the reverse.
    const roleKey = (role: StintRole | undefined) => (role ? `|${role}` : "");
    const seen = new Set(
      current
        .filter((s) => s.fromYear !== undefined)
        .map((s) => `${s.teamId}|${s.fromYear}${roleKey(s.role)}`),
    );
    const next = [...current];
    for (const stint of stints) {
      const key = `${stint.teamId}|${stint.fromYear}${roleKey(stint.role)}`;
      if (seen.has(key)) {
        existing++;
        continue;
      }
      let sport = teamSport.get(stint.teamId as string);
      if (sport === undefined) {
        sport = (await ctx.db.get(stint.teamId))?.sportId ?? null;
        teamSport.set(stint.teamId as string, sport);
      }
      if (sport === null || !sportIds.has(sport as string) || next.length >= MAX_PLAYER_TEAM_YEARS) {
        skipped++;
        continue;
      }
      seen.add(key);
      next.push({
        teamId: stint.teamId,
        fromYear: stint.fromYear,
        ...(stint.toYear !== undefined ? { toYear: stint.toYear } : {}),
        ...roleField(stint.role),
      });
      added++;
    }
    if (next.length !== current.length) {
      await ctx.db.patch(player._id, {
        teamYears: sortTeamYears(next),
        lastUpdated: Date.now(),
      });
    }
  }
  return { added, existing, skipped };
}

export const appendCareerStints = internalMutation({
  args: {
    /** NEO-942 — the commit's leaf and the lease it holds on it: the write lands only if `requireConfirmLease` allows. */
    selectorOptionId: v.id("selectorOptions"),
    confirmLease: v.optional(confirmLeaseValidator),
    stints: v.array(
      v.object({
        playerId: v.id("players"),
        teamId: v.id("teams"),
        fromYear: v.number(),
        toYear: v.optional(v.number()),
      }),
    ),
  },
  returns: v.object({
    added: v.number(),
    existing: v.number(),
    skipped: v.number(),
  }),
  handler: async (ctx, args) => {
    await requireConfirmLease(ctx, args.selectorOptionId, args.confirmLease);
    return appendCareerStintsImpl(ctx, args.stints);
  },
});

/**
 * NEO-645 — Add to career: append ONE stint to a player from the career tile
 * (and the inline New team form, whose `findOrCreate` result is the `teamId`).
 *
 * The public, operator-facing wrapper over `appendCareerStints` (which stays
 * the internal writer of `players.teamYears`).
 *
 * ## Contract
 *
 * - `requireAdmin`. Years are held to the bounds every other writer holds
 *   (`assertCareerStintYears`).
 * - Additive and idempotent, exactly as `appendCareerStints`: a stint whose
 *   `(teamId, fromYear, role)` the player already has is left alone and reported as
 *   `existing`; nothing existing is edited or removed. The merged list is stored
 *   in the one canonical order (`sortTeamYears`) and stays within
 *   `MAX_PLAYER_TEAM_YEARS`. A team in a sport the player does not belong to, or
 *   a missing player or team, is `skipped`, never written.
 * - Nothing is re-checked (NEO-656): a card's career gap is read live from the
 *   player's stints (`careerCoverage.careerGaps`), so it leaves the card the
 *   moment this stint covers it, on every card of the player. The player row's
 *   `lastUpdated` does bump (a career changed).
 * - NEO-307: a team creation that would clash with another team's alias is the
 *   caller's job (`teams.findOrCreate` returns the holder to link); the
 *   `teamId` here is always an existing row.
 *
 * Returns the `appendCareerStints` counts.
 */
export const addStint = mutation({
  args: {
    playerId: v.id("players"),
    teamId: v.id("teams"),
    fromYear: v.number(),
    toYear: v.optional(v.number()),
    /**
     * NEO-678 — "manager" adds a managing stint (the form's Manager box);
     * NEO-858 — "coach" a coaching one (the Coach box); absent, a playing
     * stint. The role is part of the stint's identity: a managing or coaching
     * stint on a team-year the player played is added beside it.
     */
    role: v.optional(stintRoleValidator),
    /**
     * @deprecated NEO-656 — ignored. An SPA tab opened before the release still
     * sends it; removed with the next schema tightening.
     */
    cardId: v.optional(v.id("cardChecklist")),
  },
  returns: v.object({
    added: v.number(),
    existing: v.number(),
    skipped: v.number(),
  }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    // The one writer of `teamYears` appends, with every bound it holds.
    const result = await appendCareerStintsImpl(ctx, [
      {
        playerId: args.playerId,
        teamId: args.teamId,
        fromYear: args.fromYear,
        ...(args.toYear !== undefined ? { toYear: args.toYear } : {}),
        ...roleField(args.role),
      },
    ]);
    return result;
  },
});

// ===========================================================================
// NEO-591 — the career check's "New player named X": the commit-side piece
// that mints the player the operator said a card's printed name really means.
// ===========================================================================

/** New players one `commitCardChecklist` may mint through the career check. */
export const MAX_CAREER_NEW_PLAYERS = 50;

/**
 * Longest `creationRef` a "New player named X" answer may carry. The commit's
 * ref format is `^[A-Za-z0-9_-]{1,MAX_CREATION_REF_LENGTH}$`; the per-card
 * `newPlayerByName[].ref` is held to the same length at the boundary.
 */
export const MAX_CREATION_REF_LENGTH = 32;

/**
 * NEO-591 — mint the players the operator chose as "New player named X" in the
 * wizard's career check, each with the career the operator staged, and hand
 * back ref → id.
 *
 * Its own commit phase, AFTER the prelude's resolve walk and BEFORE the career
 * stints and the chunks. The order is load-bearing: minting earlier would put
 * a second same-name row in front of `sameNamePlayers`, which would drop every
 * OTHER card carrying that name to "unreviewed"; and a stint naming a team the
 * batch just created needs the id the prelude minted.
 *
 * ## Retry adoption by `creationRef`
 *
 * The client mints `ref` once per new-player answer, so a Confirm retried from
 * the same wizard state carries the same ref. Before inserting, the same-name
 * rows (the index `sameNamePlayers` reads) are scanned for one that carries
 * this ref AND was created by the same operator, and that row is ADOPTED: a
 * commit that died after this phase never leaves two rows for one answer. The
 * ref is never read anywhere else and never shown.
 *
 * ## What the row is
 *
 * name, nameNormalized (`normalizePlayerName`), the set's sport, the operator
 * as creator, the staged career in the one canonical order (`sortTeamYears`),
 * and the ref. No birth year, no Wikidata id and NO enrichment is scheduled:
 * the operator staged this career by hand, and `enqueueEnrichment` is
 * creation-only for a lookup nobody asked for (Jason, 2026-09-02).
 *
 * A stint whose team is gone or belongs to another sport is skipped and
 * counted, never written. Counts only in the log; ids, never names.
 *
 * The caller (`commitCardChecklist`) has already held every name, ref, year
 * and count to its rules and run the NEO-463 fragment check before any phase
 * wrote; this re-checks the shape it cannot do without (the sport row, the
 * team's sport, the career cap).
 */
export const createCareerNewPlayers = internalMutation({
  args: {
    /** NEO-942 — the commit's leaf and the lease it holds on it: the write lands only if `requireConfirmLease` allows. */
    selectorOptionId: v.id("selectorOptions"),
    confirmLease: v.optional(confirmLeaseValidator),
    sportId: v.id("selectorOptions"),
    userId: v.string(),
    players: v.array(
      v.object({
        ref: v.string(),
        name: v.string(),
        stints: v.array(
          v.object({
            teamId: v.id("teams"),
            fromYear: v.number(),
            toYear: v.optional(v.number()),
          }),
        ),
      }),
    ),
  },
  returns: v.object({
    players: v.array(
      v.object({
        ref: v.string(),
        id: v.id("players"),
        name: v.string(),
        created: v.boolean(),
      }),
    ),
    stintsAdded: v.number(),
    stintsSkipped: v.number(),
  }),
  handler: async (ctx, args) => {
    await requireConfirmLease(ctx, args.selectorOptionId, args.confirmLease);
    if (args.players.length > MAX_CAREER_NEW_PLAYERS) {
      throw new Error(
        `createCareerNewPlayers: ${args.players.length} players exceeds the ${MAX_CAREER_NEW_PLAYERS}-player limit`,
      );
    }
    const sportRow = await ctx.db.get(args.sportId);
    if (!sportRow || sportRow.level !== "sport") {
      throw new Error("createCareerNewPlayers: a player must be created under a sport.");
    }
    const maxYear = maxCareerYear();
    for (const player of args.players) {
      if (player.stints.length > MAX_PLAYER_TEAM_YEARS) {
        throw new Error(
          `createCareerNewPlayers: a player has ${player.stints.length} career stints; the limit is ${MAX_PLAYER_TEAM_YEARS}.`,
        );
      }
      for (const stint of player.stints) {
        assertCareerStintYears(stint.fromYear, stint.toYear, maxYear);
      }
    }
    const teamSport = new Map<string, Id<"selectorOptions"> | null>();
    const sportOfTeam = async (teamId: Id<"teams">) => {
      let sport = teamSport.get(teamId as string);
      if (sport === undefined) {
        sport = (await ctx.db.get(teamId))?.sportId ?? null;
        teamSport.set(teamId as string, sport);
      }
      return sport;
    };

    const out: Array<{ ref: string; id: Id<"players">; name: string; created: boolean }> = [];
    let stintsAdded = 0;
    let stintsSkipped = 0;
    for (const entry of args.players) {
      const name = entry.name.trim();
      const nameNormalized = normalizePlayerName(name);
      // Bounded, like `sameNamePlayers`: the key is a dedup key, not unique.
      const sameName = await ctx.db
        .query("players")
        .withIndex("by_name_normalized_and_sport_id", (q) =>
          q.eq("nameNormalized", nameNormalized).eq("sportId", args.sportId),
        )
        .take(PLAYER_AMBIGUITY_SCAN_LIMIT);
      const adopted = sameName.find(
        (p) => p.creationRef === entry.ref && p.createdByUserId === args.userId,
      );

      // The stints this call may write: team still there and in this sport,
      // one per (team, fromYear), within the career cap.
      const held = adopted?.teamYears ?? [];
      // NEO-676: a managing stint is not a duplicate of a playing one (nor,
      // NEO-858, a coaching one).
      const seen = new Set(
        held
          .filter((s) => s.fromYear !== undefined && s.role === undefined)
          .map((s) => `${s.teamId}|${s.fromYear}`),
      );
      const next = [...held];
      for (const stint of entry.stints) {
        const key = `${stint.teamId}|${stint.fromYear}`;
        if (seen.has(key)) continue;
        const sport = await sportOfTeam(stint.teamId);
        if (sport !== args.sportId || next.length >= MAX_PLAYER_TEAM_YEARS) {
          stintsSkipped++;
          continue;
        }
        seen.add(key);
        next.push({
          teamId: stint.teamId,
          fromYear: stint.fromYear,
          ...(stint.toYear !== undefined ? { toYear: stint.toYear } : {}),
        });
        stintsAdded++;
      }

      if (adopted) {
        if (next.length !== held.length) {
          await ctx.db.patch(adopted._id, {
            teamYears: sortTeamYears(next),
            lastUpdated: Date.now(),
          });
        }
        out.push({ ref: entry.ref, id: adopted._id, name: adopted.name, created: false });
        continue;
      }

      const id = await ctx.db.insert("players", {
        name,
        nameNormalized,
        sportId: args.sportId,
        ...(next.length > 0 ? { teamYears: sortTeamYears(next) } : {}),
        creationRef: entry.ref,
        createdByUserId: args.userId,
        lastUpdated: Date.now(),
      });
      // NOT enqueued for enrichment — see the note above.
      out.push({ ref: entry.ref, id, name, created: true });
    }
    return { players: out, stintsAdded, stintsSkipped };
  },
});
