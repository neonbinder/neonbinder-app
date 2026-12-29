/**
 * NEO-677 — the owner of `mlbSyncSuggestions`: the one module that writes the
 * table (`mlbSyncSuggestions.pin.test.ts`; the set-builder reset's drain in
 * `selectorOptions.ts` is the one other reader).
 *
 * A suggestion is a question for an operator, never NB data (CLAUDE.md, "NB
 * owns the data"): the nightly sync raises one when MLB says something an NB
 * row does not, and approving or dismissing it deletes it (D9). Nothing here
 * remembers an answer. A dismissed rename or player name leaves an ALIAS on the
 * row, which is NB data, so the next night finds nothing to ask.
 *
 * NEO-989: no source's birth date is asked about for a player who has a full
 * one and is linked to two or more sources (`lib/settledBirthDate.ts`):
 * `upsertSuggestion` raises none and `holdsLive` holds none.
 *
 * Three groups of exports:
 *  - helpers the nightly sync calls (`upsertSuggestion`, `clearSuggestion`,
 *    `sweepResolved`, `raiseBirthYearEdit`);
 *  - admin queries the Team and Player Management screens read
 *    (`countPending`, `pendingTargets`, `listPending`, `forTarget`);
 *  - admin `approve` and `dismiss`.
 *
 * `mlbamId` on a `playerIdentity` row is SERVER-ONLY. Every public return here
 * is projected field by field and none carries it, nor any `externalIds`.
 */
import { ConvexError, v, type Infer } from "convex/values";
import {
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
} from "./_generated/server";
import { internal } from "./_generated/api";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requireAdmin } from "./auth";
import {
  capIdentityCandidates,
  isStorableSuggestion,
  MAX_IDENTITY_CANDIDATES,
  mlbIdentityId,
  overlappingPlayingStints,
  PLAYER_SUGGESTION_KINDS,
  roleOfSource,
  suggestionStillHolds,
  TEAM_SUGGESTION_KINDS,
  type MlbSyncSuggestion,
  type MlbSyncSuggestionKind,
} from "./lib/mlbSyncSuggestion";
import {
  isPlayerSourceValue,
  PLAYER_SOURCE_SLOTS,
  syncSourceValidator,
  SYNC_SOURCES,
  playerSlotHoldsMany,
  seasonSpanOfSource,
  type PlayerSourceIdMap,
  type PlayerSourceSlot,
  type SyncSource,
} from "./lib/sourceSlots";
import {
  linkPlayerSourceId,
  playerIdsBySourceId,
  sourceIdsOfPlayer,
  unlinkPlayerSourceId,
} from "./lib/playerSourceIds";
import { basketballSportId, findBasketballSportId } from "./lib/basketballSync/sportRow";
import { findFootballSportId, footballSportId } from "./lib/footballSync/sportRow";
import { findHockeySportId, hockeySportId } from "./lib/hockeySync/sportRow";
import { findSoccerSportId, soccerSportId } from "./lib/soccerSync/sportRow";
import type { SoccerSyncPass } from "./lib/soccerSync/state";
import { sourceWordsOf } from "../lib/mlb-sync/source-words";
import { assertBirthDate, isBirthDate } from "./lib/birthDate";
import { isBirthDateSettled } from "./lib/settledBirthDate";
import { isMlbamId } from "./lib/mlbamId";
import { planBirthDate } from "./lib/mlbSync/people";
import {
  applySeasonSpanBackOrBridge,
  classifySeasonSpan,
  type SeasonSpan,
} from "./lib/collegeSync/seasonSpan";
import { isLinkSeasonStint, planUndoLink, planUndoLinkBySeason } from "./lib/mlbSync/undoLink";
import { baseballSportId, findBaseballSportId } from "./lib/mlbSync/sportRow";
import { MIN_BIRTH_YEAR } from "../lib/players/career-years";
import { ruledOutAtSeason } from "../lib/players/stint-age";
import { MAX_PARENT_CLUBS } from "./lib/parentClubs";
import { teamFullName } from "../lib/teams/team-name";
import { sortTeamYears } from "../lib/players/team-tenure";
import { assertBulkLoadArmed, loadRosterPlayers, loadTeams, unionPlayerAliases } from "./bulkLoad";
import { namesAgree } from "./footballSyncWrites";
import { CFBD_SOURCE, COLLEGE_ROSTER_SLOT } from "./lib/collegeSync/identity";
import { refreshDescriptionsAfterRename } from "./cardDescriptionFanOut";
import {
  additionalSportIds,
  MAX_PLAYER_ALIAS_LENGTH,
  MAX_PLAYER_TEAM_YEARS,
  normalizePlayerAliasList,
  normalizePlayerName,
  allNamesakePlayers,
  playerBelongsToSport,
  sameNamePlayers,
  syncPlayerAliases,
  syncPlayerSports,
} from "./players";
import {
  assertAliasesNotPrimaryNames,
  normalizeTeamAliasList,
  syncTeamAliases,
} from "./teams";
import { stintRoleValidator } from "./lib/stintRole";
import { roleField } from "../lib/players/stint-role";

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

/** `Omit` that keeps a union's members apart (`Omit` on a union collapses it). */
export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never;

/** What a writer hands `upsertSuggestion`: the row without its stamp. */
export type MlbSyncSuggestionDraft = DistributiveOmit<MlbSyncSuggestion, "updatedAt">;

type Screen = "teams" | "players";

/**
 * The most rows a count or a badge read examines in all (N5). Both are
 * subscribed queries: each examined row is a target read (and an index read
 * for an identity row), so the bound keeps one run to a few hundred documents.
 * Past it the answer is a floor, shown as "N+".
 */
const PENDING_CAP = 100;
/**
 * NEO-695 — the badge read's own bounds. `pendingTargets` counts DISTINCT
 * targets, so it stops at `PENDING_CAP` live targets and examines at most
 * `TARGET_ROW_SCAN` rows in all (a target with several rows costs a row each
 * and one target read). Reaching either bound with more to see is a floor.
 */
const TARGET_ROW_SCAN = 250;
/** The most rows the "Needs review" list carries (each reads its target). */
const LIST_CAP = 200;
/** Rows one sweep page re-verifies (a target read, and for identity an index read, each). */
const SWEEP_PAGE_SIZE = 100;
/** The most identity rows one target is read with. */
const IDENTITY_ROWS_PER_TARGET = 50;
/** NEO-697: the most stints one candidate shows in a "Who is this?" question. */
const CANDIDATE_STINTS_MAX = 20;

const screenValidator = v.union(v.literal("teams"), v.literal("players"));

const kindsOf = (screen: Screen): ReadonlyArray<MlbSyncSuggestionKind> =>
  screen === "teams" ? TEAM_SUGGESTION_KINDS : PLAYER_SUGGESTION_KINDS;

const kindValidator = v.union(
  v.literal("teamName"),
  v.literal("teamParentClub"),
  v.literal("playerName"),
  v.literal("playerBirthDate"),
  v.literal("playerIdentity"),
  v.literal("managerPlayingOverlap"),
);

const reasonValidator = v.union(
  v.literal("nameTie"),
  v.literal("idHeldTwice"),
  v.literal("holdsOtherId"),
  v.literal("holderOutsideSport"),
);

const colorsValidator = v.object({
  primary: v.optional(v.string()),
  secondary: v.optional(v.string()),
});

const teamLabelValidator = v.object({
  _id: v.id("teams"),
  name: v.string(),
  location: v.optional(v.string()),
  colors: v.optional(colorsValidator),
});

/** NEO-697: one stint of a candidate, its team as a label. */
const stintViewValidator = v.object({
  team: teamLabelValidator,
  fromYear: v.optional(v.number()),
  toYear: v.optional(v.number()),
  role: v.optional(stintRoleValidator),
});

/** One suggestion as a screen reads it. No MLB id, no external ids. */
const suggestionViewValidator = v.object({
  _id: v.id("mlbSyncSuggestions"),
  kind: kindValidator,
  targetId: v.union(v.id("teams"), v.id("players")),
  /** The target's own name: a team's nickname ("Padres"), a player's full name. */
  targetName: v.string(),
  /** Team targets only: the place part, and the livery. */
  targetLocation: v.optional(v.string()),
  targetColors: v.optional(colorsValidator),
  season: v.number(),
  /**
   * NEO-835: the year `season` starts in, for a source whose season runs over
   * two years (college basketball's 2026 is 2025 to 2026). Absent = one year.
   */
  seasonFromYear: v.optional(v.number()),
  /**
   * NEO-771: which sync raised the row ("nflverse"); absent = MLB. The panel
   * labels the row with it. Never the source's id (`sourceId` stays server-side).
   */
  syncSource: v.optional(syncSourceValidator),
  mlbLocation: v.optional(v.string()),
  mlbName: v.optional(v.string()),
  mlbBirthDate: v.optional(v.string()),
  /** `teamParentClub`: MLB's parent club for the season. Absent = MLB names none. */
  mlbParentTeam: v.optional(teamLabelValidator),
  reason: v.optional(reasonValidator),
  /** `playerIdentity`: the other NB players that could be this person. */
  otherPlayers: v.optional(
    v.array(
      v.object({
        _id: v.id("players"),
        name: v.string(),
        birthYear: v.optional(v.number()),
        /** NEO-697: the candidate's birth date, when it has one. */
        birthDate: v.optional(v.string()),
        /** NEO-697 (`forTarget` only): the candidate's career, in career order, at most 20. */
        stints: v.optional(v.array(stintViewValidator)),
        /** NEO-697: how many more stints the candidate has past `stints`. */
        moreStints: v.optional(v.number()),
      }),
    ),
  ),
  /** `playerIdentity`: the team the roster entry is on (the stint approving adds). */
  rosterTeam: v.optional(teamLabelValidator),
  /**
   * NEO-678, `playerIdentity`: where the person came from. `manager` = a coach
   * roster's manager (the team above is the one he manages); `draft` = a draft
   * pick (no team). Absent = a roster entry.
   */
  source: v.optional(v.union(v.literal("manager"), v.literal("coach"), v.literal("draft"))),
  /**
   * NEO-771 (D18), a coach's `playerIdentity`: his first and last played week
   * on `rosterTeam` in `season`. Shown, never stored as a stint.
   */
  weeks: v.optional(v.object({ first: v.number(), last: v.number() })),
  /**
   * NEO-678, `managerPlayingOverlap`: the team the player manages in `season`,
   * and his PLAYING stints on it that overlap that season, read live.
   */
  overlapTeam: v.optional(teamLabelValidator),
  playingStints: v.optional(
    v.array(v.object({ fromYear: v.optional(v.number()), toYear: v.optional(v.number()) })),
  ),
  /**
   * NEO-858, `managerPlayingOverlap`: "coach" when the staff stint beside the
   * playing one is a coach's. Absent = a manager's (project() and this
   * validator carry it together).
   */
  overlapRole: v.optional(v.literal("coach")),
  /** NEO-697 (`forTarget` only, `playerIdentity`): the target's own career, at most 20 stints. */
  targetStints: v.optional(v.array(stintViewValidator)),
  /** NEO-697: how many more stints the target has past `targetStints`. */
  targetMoreStints: v.optional(v.number()),
  /**
   * NEO-700: what the Needs review search and filters read, so the screens
   * filter the review list without a read per row. The target's normalized
   * name (every kind), a player's sport ids (home sport first, then the
   * additional sports), a team's league and its aliases.
   */
  targetNameNormalized: v.string(),
  targetSportIds: v.optional(v.array(v.id("selectorOptions"))),
  targetLeagueId: v.optional(v.id("leagues")),
  targetAliases: v.optional(v.array(v.string())),
});

type SuggestionView = typeof suggestionViewValidator.type;

type SuggestionRow = Doc<"mlbSyncSuggestions">;

// ---------------------------------------------------------------------------
// Live reads
// ---------------------------------------------------------------------------

/** The row's target, read live. A team kind reads a team, a player kind a player. */
async function readTarget(
  ctx: QueryCtx | MutationCtx,
  row: SuggestionRow,
): Promise<Doc<"teams"> | Doc<"players"> | null> {
  if (row.kind === "teamName" || row.kind === "teamParentClub") {
    return await ctx.db.get(row.targetId);
  }
  return await ctx.db.get(row.targetId);
}

/** Every player `by_mlbam_id` returns for an MLB id; two is as many as a verdict needs. */
async function mlbamHolders(
  ctx: QueryCtx | MutationCtx,
  mlbamId: number,
): Promise<Doc<"players">[]> {
  return await ctx.db
    .query("players")
    .withIndex("by_mlbam_id", (q) => q.eq("externalIds.mlbamId", mlbamId))
    .take(2);
}

/** Does the row still describe a real difference, against the live target? */
async function holdsLive(
  ctx: QueryCtx | MutationCtx,
  row: SuggestionRow,
  target: Doc<"teams"> | Doc<"players"> | null,
): Promise<boolean> {
  if (target === null) return false;
  if (row.kind === "playerIdentity") {
    // NEO-771 (S5): a row another source raised is judged against that
    // source's own key (`sourceId`), by the same predicate.
    if (row.syncSource !== undefined) return await sourceIdentityHolds(ctx, row, target as Doc<"players">);
    const mlbamId = mlbIdentityId(row);
    if (mlbamId === undefined) return false;
    const holders = await mlbamHolders(ctx, mlbamId);
    // The sport is read for this reason alone (one more read, only here).
    let holderInSport: boolean | undefined;
    if (row.reason === "holderOutsideSport") {
      const sportId = await findBaseballSportId(ctx);
      holderInSport =
        sportId === null
          ? undefined
          : await playerBelongsToSport(ctx, target as Doc<"players">, sportId);
    }
    return suggestionStillHolds(row, target as Doc<"players">, {
      mlbamHolderIds: holders.map((h) => h._id),
      ...(holderInSport !== undefined ? { holderInSport } : {}),
    });
  }
  if (!suggestionStillHolds(row, target as Doc<"teams"> | Doc<"players">)) return false;
  // NEO-989: a source's date on a settled player is no longer asked, so an open
  // one leaves the lists and the count, and the sweep deletes it. Read last:
  // only a row that would otherwise show costs the link read.
  if (row.kind === "playerBirthDate" && row.mlbBirthDate !== undefined) {
    return !(await isBirthDateSettled(ctx, target as Doc<"players">));
  }
  return true;
}

/** NEO-771 — the NB sport a non-MLB source's people belong to (`null` when the deployment has none). */
async function findSourceSportId(
  ctx: QueryCtx | MutationCtx,
  syncSource: SyncSource,
): Promise<Id<"selectorOptions"> | null> {
  switch (syncSource) {
    case "nflverse":
    case "cfbd":
    // NEO-1033: cfl.ca's people play football.
    case "cfl":
      return await findFootballSportId(ctx);
    // NEO-827: npb.jp's people play baseball.
    case "npb":
      return await findBaseballSportId(ctx);
    // NEO-834: the NBA and WNBA nights' people play basketball.
    case "hoopr":
    case "wehoop":
    case "espnBasketball":
    case "hooprCollege":
    case "wehoopCollege":
    case "espnCollegeBasketball":
      return await findBasketballSportId(ctx);
    case "nhl":
      return await findHockeySportId(ctx);
    case "espnSoccer":
      return await findSoccerSportId(ctx);
  }
}

/** `findSourceSportId` for a write that needs the row: the source's sport, or a refusal when the deployment has none. */
async function sourceSportId(
  ctx: QueryCtx | MutationCtx,
  syncSource: SyncSource,
): Promise<Id<"selectorOptions">> {
  switch (syncSource) {
    case "nflverse":
    case "cfbd":
    case "cfl":
      return await footballSportId(ctx);
    case "npb":
      return await baseballSportId(ctx);
    case "hoopr":
    case "wehoop":
    case "espnBasketball":
    case "hooprCollege":
    case "wehoopCollege":
    case "espnCollegeBasketball":
      return await basketballSportId(ctx);
    case "nhl":
      return await hockeySportId(ctx);
    case "espnSoccer":
      return await soccerSportId(ctx);
  }
}

/**
 * NEO-771 (S5) — `holdsLive` for a `playerIdentity` row another source raised.
 * Production's predicate (`suggestionStillHolds`) runs unchanged over the
 * row's own key: the source slot's holders (`playerIdsBySourceId`) stand in
 * for the `by_mlbam_id` holders, and the target's value in that slot stands in
 * for its `externalIds.mlbamId` (placeholder 1 = the row's value, 2 = any
 * other), so every reason reads exactly as it does for an MLB row.
 */
async function sourceIdentityHolds(
  ctx: QueryCtx | MutationCtx,
  row: Extract<SuggestionRow, { kind: "playerIdentity" }>,
  target: Doc<"players">,
): Promise<boolean> {
  const key = row.sourceId;
  if (row.syncSource === undefined || key === undefined) return false;
  const holders = await playerIdsBySourceId(ctx, key.slot, key.value);
  let holderInSport: boolean | undefined;
  if (row.reason === "holderOutsideSport") {
    const sportId = await findSourceSportId(ctx, row.syncSource);
    holderInSport = sportId === null ? undefined : await playerBelongsToSport(ctx, target, sportId);
  }
  const heldRaw = (await sourceIdsOfPlayer(ctx, target._id))[key.slot];
  // NEO-822: a many-value slot lists its values; holding the incoming one is
  // "same" (1), holding only others is "other" (2).
  const held: string[] =
    heldRaw === undefined ? [] : Array.isArray(heldRaw) ? heldRaw : [heldRaw];
  return suggestionStillHolds(
    { ...row, mlbamId: 1 },
    {
      nameNormalized: target.nameNormalized,
      ...(target.aliases !== undefined ? { aliases: target.aliases } : {}),
      ...(held.length > 0 ? { externalIds: { mlbamId: held.includes(key.value) ? 1 : 2 } } : {}),
    },
    { mlbamHolderIds: holders, ...(holderInSport !== undefined ? { holderInSport } : {}) },
  );
}

/** The rows of a screen's kinds that still hold, each with its target. */
async function livePending(
  ctx: QueryCtx,
  screen: Screen,
  cap: number,
  /** `total`: `cap` rows are examined across every kind (the subscribed reads); else `cap` per kind. */
  scope: "total" | "perKind" = "perKind",
  /** NEO-907: filled with the id of every row examined and found dead, for `livePendingInSport`. */
  dead?: Set<string>,
): Promise<{
  rows: Array<{ row: SuggestionRow; target: Doc<"teams"> | Doc<"players"> }>;
  capped: boolean;
}> {
  const rows: Array<{ row: SuggestionRow; target: Doc<"teams"> | Doc<"players"> }> = [];
  let capped = false;
  let budget = cap;
  for (const kind of kindsOf(screen)) {
    const limit = scope === "total" ? budget : cap;
    const found = await ctx.db
      .query("mlbSyncSuggestions")
      .withIndex("by_kind", (q) => q.eq("kind", kind))
      .take(limit + 1);
    if (found.length > limit) capped = true;
    const examined = found.slice(0, limit);
    budget -= examined.length;
    for (const row of examined) {
      const target = await readTarget(ctx, row);
      if (target !== null && (await holdsLive(ctx, row, target))) {
        rows.push({ row, target });
      } else {
        dead?.add(row._id);
      }
    }
  }
  if (rows.length > cap) capped = true;
  return { rows: rows.slice(0, cap), capped };
}

/** NEO-907 — the NB sport's sources: MLB (`undefined`, baseball's) and every other source that maps to it. */
async function sourcesOfSport(
  ctx: QueryCtx,
  sportId: Id<"selectorOptions">,
): Promise<Array<SyncSource | undefined>> {
  const out: Array<SyncSource | undefined> = [];
  if ((await findBaseballSportId(ctx)) === sportId) out.push(undefined);
  for (const source of SYNC_SOURCES) {
    if ((await findSourceSportId(ctx, source)) === sportId) out.push(source);
  }
  return out;
}

/**
 * NEO-907 — the player "Needs review" list for one sport.
 *
 * `livePending` reads the oldest `LIST_CAP` rows of each kind across every
 * sport, so a sport whose rows sit behind thousands of another sport's older
 * ones (hockey behind football) was never in the answer. The sport's own part
 * is therefore read from the sport's sources (`by_kind_and_source`), and added
 * to the rows today's unscoped read returns for that sport, so nothing shown
 * before disappears. A row is in the sport when its player's home or an
 * additional sport is it, the test the screen's own filter applies.
 *
 *  - Unscoped part: exactly `livePending(players, LIST_CAP)`, kept when the
 *    target is in the sport.
 *  - Own part: per kind, up to `LIST_CAP` rows across the sport's sources (a
 *    row the unscoped part judged dead, or already kept, is skipped, but still
 *    counts against the bound), at most `LIST_CAP` live rows in all.
 *  - Order: kind order, then creation order, the order the unscoped read has.
 *
 * Documents read, worst case: the unscoped read as today (4 kinds x 201 rows,
 * each with its target and the live check's reads), plus the own part (4 x 201
 * rows and the same per row), plus about a dozen sport lookups and one
 * additional-sports read per kept row. In practice the two overlap and the own
 * part adds the sport's own rows only.
 *
 * `capped` is true when the sport's own rows were cut off: more rows from its
 * sources than the bound examined, or more live ones than `LIST_CAP`. The
 * unscoped part does not set it: a row it left unread could belong to the sport
 * only through another source's row for a player who also plays it, which
 * cannot be told without reading every row, so the flag speaks for what can be
 * counted.
 */
async function livePendingInSport(
  ctx: QueryCtx,
  sportId: Id<"selectorOptions">,
): Promise<{
  rows: Array<{ row: SuggestionRow; target: Doc<"teams"> | Doc<"players"> }>;
  capped: boolean;
}> {
  const dead = new Set<string>();
  const unscoped = await livePending(ctx, "players", LIST_CAP, "perKind", dead);
  const rows: Array<{ row: SuggestionRow; target: Doc<"teams"> | Doc<"players"> }> = [];
  const kept = new Set<string>();
  for (const entry of unscoped.rows) {
    if (await playerBelongsToSport(ctx, entry.target as Doc<"players">, sportId)) {
      rows.push(entry);
      kept.add(entry.row._id);
    }
  }
  const own: typeof rows = [];
  let capped = false;
  const sources = await sourcesOfSport(ctx, sportId);
  for (const kind of PLAYER_SUGGESTION_KINDS) {
    let budget = LIST_CAP;
    for (const syncSource of sources) {
      const found = await ctx.db
        .query("mlbSyncSuggestions")
        .withIndex("by_kind_and_source", (q) => q.eq("kind", kind).eq("syncSource", syncSource))
        .take(budget + 1);
      if (found.length > budget) capped = true;
      const examined = found.slice(0, budget);
      budget -= examined.length;
      for (const row of examined) {
        if (dead.has(row._id) || kept.has(row._id)) continue;
        const target = await readTarget(ctx, row);
        if (
          target !== null &&
          (await holdsLive(ctx, row, target)) &&
          (await playerBelongsToSport(ctx, target as Doc<"players">, sportId))
        ) {
          own.push({ row, target });
        }
      }
    }
  }
  if (own.length > LIST_CAP) capped = true;
  rows.push(...own.slice(0, LIST_CAP));
  const kindOrder = new Map<string, number>(PLAYER_SUGGESTION_KINDS.map((k, i) => [k, i]));
  rows.sort(
    (a, b) =>
      (kindOrder.get(a.row.kind) ?? 0) - (kindOrder.get(b.row.kind) ?? 0) ||
      a.row._creationTime - b.row._creationTime,
  );
  return { rows, capped };
}

/**
 * One (target, source) pair with a live row: `syncSource` absent is MLB
 * (NEO-771), the same reading the row itself carries.
 */
type PendingTargetSource = {
  targetId: Id<"teams"> | Id<"players">;
  syncSource?: SyncSource;
};

/**
 * NEO-695 — the distinct targets with a row that still holds, for the badge
 * read. Walks each kind's rows in turn under one shared row budget
 * (`TARGET_ROW_SCAN`): a row whose target is already counted for the row's
 * source costs no read, any other reads its target once (a target is cached,
 * dead or alive) and counts when the row still holds. Stops at `PENDING_CAP`
 * live targets. `capped` means the count is a floor: that many targets, or rows
 * left unexamined.
 *
 * NEO-771 — `targetSources` names every source with a live row on a counted
 * target, one entry per (target, source), so the badge can say which source is
 * asking. A floor (`capped`) can leave a counted target's later source unseen.
 */
async function pendingTargetIds(
  ctx: QueryCtx,
  screen: Screen,
): Promise<{
  targetIds: Array<Id<"teams"> | Id<"players">>;
  targetSources: PendingTargetSource[];
  capped: boolean;
}> {
  const live: Array<Id<"teams"> | Id<"players">> = [];
  const targetSources: PendingTargetSource[] = [];
  const counted = new Set<string>();
  const sourcesCounted = new Set<string>();
  const targets = new Map<string, Doc<"teams"> | Doc<"players"> | null>();
  let budget = TARGET_ROW_SCAN;
  let capped = false;
  for (const kind of kindsOf(screen)) {
    const found = await ctx.db
      .query("mlbSyncSuggestions")
      .withIndex("by_kind", (q) => q.eq("kind", kind))
      .take(budget + 1);
    if (found.length > budget) capped = true;
    const examined = found.slice(0, budget);
    budget -= examined.length;
    for (const row of examined) {
      const pairKey = `${row.targetId}|${row.syncSource ?? ""}`;
      if (sourcesCounted.has(pairKey)) continue;
      let target = targets.get(row.targetId);
      if (target === undefined) {
        target = await readTarget(ctx, row);
        targets.set(row.targetId, target);
      }
      if (target !== null && (await holdsLive(ctx, row, target))) {
        sourcesCounted.add(pairKey);
        targetSources.push({
          targetId: row.targetId,
          ...(row.syncSource !== undefined ? { syncSource: row.syncSource } : {}),
        });
        if (counted.has(row.targetId)) continue;
        counted.add(row.targetId);
        live.push(row.targetId);
        if (live.length >= PENDING_CAP) return { targetIds: live, targetSources, capped: true };
      }
    }
  }
  return { targetIds: live, targetSources, capped };
}

// ---------------------------------------------------------------------------
// Projection
// ---------------------------------------------------------------------------

type TeamLabelCache = Map<string, typeof teamLabelValidator.type | null>;

async function teamLabel(
  ctx: QueryCtx,
  id: Id<"teams">,
  cache: TeamLabelCache,
): Promise<typeof teamLabelValidator.type | null> {
  if (cache.has(id)) return cache.get(id) ?? null;
  const team = await ctx.db.get(id);
  const label = team
    ? {
        _id: team._id,
        name: team.name,
        ...(team.location !== undefined ? { location: team.location } : {}),
        ...(team.colors !== undefined
          ? {
              colors: {
                ...(team.colors.primary !== undefined ? { primary: team.colors.primary } : {}),
                ...(team.colors.secondary !== undefined
                  ? { secondary: team.colors.secondary }
                  : {}),
              },
            }
          : {}),
      }
    : null;
  cache.set(id, label);
  return label;
}

/**
 * A candidate's career as a screen reads it (NEO-697): career order, at most
 * `CANDIDATE_STINTS_MAX`, each team a label, and how many stints are left out.
 * A stint whose team is gone is not shown.
 */
async function candidateStints(
  ctx: QueryCtx,
  player: Doc<"players">,
  cache: TeamLabelCache,
): Promise<{ stints: Array<typeof stintViewValidator.type>; moreStints?: number }> {
  const career = sortTeamYears(player.teamYears ?? []);
  const stints: Array<typeof stintViewValidator.type> = [];
  for (const stint of career.slice(0, CANDIDATE_STINTS_MAX)) {
    const team = await teamLabel(ctx, stint.teamId, cache);
    if (!team) continue;
    stints.push({
      team,
      ...(stint.fromYear !== undefined ? { fromYear: stint.fromYear } : {}),
      ...(stint.toYear !== undefined ? { toYear: stint.toYear } : {}),
      ...(stint.role !== undefined ? { role: stint.role } : {}),
    });
  }
  const more = career.length - CANDIDATE_STINTS_MAX;
  return { stints, ...(more > 0 ? { moreStints: more } : {}) };
}

/**
 * One row as a screen reads it, field by field. Never the MLB id.
 * `candidateStints` (NEO-697): a `playerIdentity` view also carries the
 * target's and every candidate's career. Only `forTarget` asks for it.
 */
async function project(
  ctx: QueryCtx,
  row: SuggestionRow,
  target: Doc<"teams"> | Doc<"players">,
  cache: TeamLabelCache,
  opts: { candidateStints: boolean },
): Promise<SuggestionView> {
  const span = seasonSpanOfSource(row.syncSource);
  const base = {
    _id: row._id,
    kind: row.kind,
    targetId: row.targetId,
    targetName: target.name,
    targetNameNormalized: target.nameNormalized,
    season: row.season,
    ...(span > 0 ? { seasonFromYear: row.season - span } : {}),
    ...(row.syncSource !== undefined ? { syncSource: row.syncSource } : {}),
  };
  const teamFilterFields = (team: Doc<"teams">) => ({
    ...(team.leagueId !== undefined ? { targetLeagueId: team.leagueId } : {}),
    ...(team.aliases !== undefined ? { targetAliases: team.aliases } : {}),
  });
  // The additional sports come from `playerSports` through its one reader
  // (`players.sportsIndexPin.test.ts` keeps the derived copy's readers few).
  const playerFilterFields = async (player: Doc<"players">) => ({
    targetSportIds: [player.sportId, ...(await additionalSportIds(ctx, player._id))],
  });
  switch (row.kind) {
    case "teamName": {
      const team = target as Doc<"teams">;
      return {
        ...base,
        ...(team.location !== undefined ? { targetLocation: team.location } : {}),
        ...(team.colors !== undefined ? { targetColors: team.colors } : {}),
        ...teamFilterFields(team),
        ...(row.mlbLocation !== undefined ? { mlbLocation: row.mlbLocation } : {}),
        mlbName: row.mlbName,
      };
    }
    case "teamParentClub": {
      const team = target as Doc<"teams">;
      const parent =
        row.mlbParentTeamId !== undefined
          ? await teamLabel(ctx, row.mlbParentTeamId, cache)
          : null;
      return {
        ...base,
        ...(team.location !== undefined ? { targetLocation: team.location } : {}),
        ...(team.colors !== undefined ? { targetColors: team.colors } : {}),
        ...teamFilterFields(team),
        ...(parent ? { mlbParentTeam: parent } : {}),
      };
    }
    case "playerName":
      return {
        ...base,
        ...(await playerFilterFields(target as Doc<"players">)),
        mlbName: row.mlbName,
      };
    case "playerBirthDate":
      return {
        ...base,
        ...(await playerFilterFields(target as Doc<"players">)),
        ...(row.mlbBirthDate !== undefined ? { mlbBirthDate: row.mlbBirthDate } : {}),
      };
    case "playerIdentity": {
      const others: NonNullable<SuggestionView["otherPlayers"]> = [];
      for (const id of row.otherPlayerIds) {
        const other = await ctx.db.get(id);
        if (!other) continue;
        const career = opts.candidateStints ? await candidateStints(ctx, other, cache) : null;
        others.push({
          _id: other._id,
          name: other.name,
          ...(other.birthYear !== undefined ? { birthYear: other.birthYear } : {}),
          ...(other.birthDate !== undefined ? { birthDate: other.birthDate } : {}),
          ...(career ? { stints: career.stints } : {}),
          ...(career?.moreStints !== undefined ? { moreStints: career.moreStints } : {}),
        });
      }
      const rosterTeam =
        row.rosterTeamId !== undefined ? await teamLabel(ctx, row.rosterTeamId, cache) : null;
      const own = opts.candidateStints
        ? await candidateStints(ctx, target as Doc<"players">, cache)
        : null;
      return {
        ...base,
        ...(await playerFilterFields(target as Doc<"players">)),
        mlbName: row.mlbName,
        ...(row.mlbBirthDate !== undefined ? { mlbBirthDate: row.mlbBirthDate } : {}),
        reason: row.reason,
        otherPlayers: others,
        ...(rosterTeam ? { rosterTeam } : {}),
        ...(row.source !== undefined ? { source: row.source } : {}),
        ...(row.weeks !== undefined ? { weeks: { first: row.weeks.first, last: row.weeks.last } } : {}),
        ...(own ? { targetStints: own.stints } : {}),
        ...(own?.moreStints !== undefined ? { targetMoreStints: own.moreStints } : {}),
      };
    }
    case "managerPlayingOverlap": {
      const player = target as Doc<"players">;
      const team = await teamLabel(ctx, row.teamId, cache);
      const playing = overlappingPlayingStints(player.teamYears ?? [], row.teamId, row.season);
      return {
        ...base,
        ...(await playerFilterFields(player)),
        ...(team ? { overlapTeam: team } : {}),
        ...(row.role !== undefined ? { overlapRole: row.role } : {}),
        playingStints: sortTeamYears(playing).map((s) => ({
          ...(s.fromYear !== undefined ? { fromYear: s.fromYear } : {}),
          ...(s.toYear !== undefined ? { toYear: s.toYear } : {}),
        })),
      };
    }
  }
}

// ---------------------------------------------------------------------------
// Helpers the nightly sync calls
// ---------------------------------------------------------------------------

/** A row's fields without its identity and stamp, keys sorted, undefined dropped. */
function comparable(row: object): string {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(row).sort()) {
    if (key === "_id" || key === "_creationTime" || key === "updatedAt") continue;
    const value = (row as Record<string, unknown>)[key];
    if (value !== undefined) out[key] = value;
  }
  return JSON.stringify(out);
}

/**
 * The rows that ask about one MLB person (`playerIdentity` only), whatever
 * their target. One person is one open question.
 */
async function identityRowsOf(
  ctx: QueryCtx | MutationCtx,
  mlbamId: number,
): Promise<Array<Extract<SuggestionRow, { kind: "playerIdentity" }>>> {
  const found = await ctx.db
    .query("mlbSyncSuggestions")
    .withIndex("by_kind_and_mlbam_id", (q) =>
      q.eq("kind", "playerIdentity").eq("mlbamId", mlbamId),
    )
    .take(IDENTITY_ROWS_PER_TARGET);
  return found.filter(
    (r): r is Extract<SuggestionRow, { kind: "playerIdentity" }> =>
      r.kind === "playerIdentity",
  );
}

/**
 * NEO-771 — the rows that ask about one source person (a gsis id or a coach
 * key), whatever their target: the twin of `identityRowsOf`.
 */
async function identityRowsBySourceId(
  ctx: QueryCtx | MutationCtx,
  sourceId: { slot: PlayerSourceSlot; value: string },
): Promise<Array<Extract<SuggestionRow, { kind: "playerIdentity" }>>> {
  const found = await ctx.db
    .query("mlbSyncSuggestions")
    .withIndex("by_kind_and_source_id", (q) =>
      q
        .eq("kind", "playerIdentity")
        .eq("sourceId.slot", sourceId.slot)
        .eq("sourceId.value", sourceId.value),
    )
    .take(IDENTITY_ROWS_PER_TARGET);
  return found.filter(
    (r): r is Extract<SuggestionRow, { kind: "playerIdentity" }> =>
      r.kind === "playerIdentity",
  );
}

/**
 * Of these MLB person ids, the ones with an OPEN identity question: a stored
 * `playerIdentity` row that still holds against the live rows. The nightly
 * leaves such a person alone (no create, no adopt, no stint, no birth-date
 * fill) until an admin answers (NEO-677 R2). A row that no longer holds is not
 * open: the sweep deletes it, and the person is read as usual.
 */
export async function openIdentityIds(
  ctx: QueryCtx | MutationCtx,
  mlbamIds: ReadonlyArray<number>,
): Promise<Set<number>> {
  const open = new Set<number>();
  for (const mlbamId of new Set(mlbamIds)) {
    for (const row of await identityRowsOf(ctx, mlbamId)) {
      if (await holdsLive(ctx, row, await readTarget(ctx, row))) {
        open.add(mlbamId);
        break;
      }
    }
  }
  return open;
}

/**
 * NEO-771 (S5) — `openIdentityIds` for a source slot: of these source values
 * (gsis ids, coach keys), the ones with an OPEN identity question. The
 * football nightly leaves such a person alone until an admin answers (R2).
 */
export async function openSourceIdentityKeys(
  ctx: QueryCtx | MutationCtx,
  slot: PlayerSourceSlot,
  values: ReadonlyArray<string>,
): Promise<Set<string>> {
  const open = new Set<string>();
  for (const value of new Set(values)) {
    for (const row of await identityRowsBySourceId(ctx, { slot, value })) {
      if (await holdsLive(ctx, row, await readTarget(ctx, row))) {
        open.add(value);
        break;
      }
    }
  }
  return open;
}

/**
 * Raise or refresh one suggestion. One row per (targetId, kind, syncSource); a
 * `playerIdentity` row is one per MLB person (`mlbamId`), or per source person
 * (`sourceId`, NEO-771), wherever its target is: a new raise for a person replaces the row an earlier night raised (its
 * target or reason may have moved), so one person never has two open rows. A
 * replacement is `"updated"`, never a new raise. A draft that is not fit to
 * store (`isStorableSuggestion`) is refused as `"invalid"` and nothing is
 * written. A draft equal to the stored row writes nothing (`"unchanged"`), so
 * a rerun is a no-op. NEO-989: a dated `playerBirthDate` draft for a settled
 * player (`isBirthDateSettled`) is not asked: nothing is written and the answer
 * is `"unchanged"`, so no caller counts it as raised or as held.
 */
export async function upsertSuggestion(
  ctx: MutationCtx,
  draft: MlbSyncSuggestionDraft,
): Promise<"inserted" | "updated" | "unchanged" | "invalid"> {
  const full = { ...draft, updatedAt: Date.now() } as MlbSyncSuggestion;
  if (!isStorableSuggestion(full)) return "invalid";

  if (draft.kind === "playerBirthDate" && draft.mlbBirthDate !== undefined) {
    const player = await ctx.db.get(draft.targetId);
    if (player !== null && (await isBirthDateSettled(ctx, player))) return "unchanged";
  }

  const sameTarget = async () =>
    await ctx.db
      .query("mlbSyncSuggestions")
      .withIndex("by_target_kind_and_source", (q) =>
        q
          .eq("targetId", draft.targetId)
          .eq("kind", draft.kind)
          .eq("syncSource", draft.syncSource),
      )
      .take(IDENTITY_ROWS_PER_TARGET);
  // NEO-678: an overlap question is one row per player AND team; another
  // team's row on the same player is a different question and is left alone.
  const same: SuggestionRow[] =
    draft.kind === "playerIdentity"
      ? draft.sourceId !== undefined
        ? await identityRowsBySourceId(ctx, draft.sourceId)
        : draft.mlbamId !== undefined
          ? await identityRowsOf(ctx, draft.mlbamId)
          : []
      : draft.kind === "managerPlayingOverlap"
        ? (await sameTarget()).filter(
            (r) => r.kind === "managerPlayingOverlap" && r.teamId === draft.teamId,
          )
        : await sameTarget();
  // Prefer the row already on this target; any other is residue or an older
  // question about the same person: keep one, drop the rest.
  const at = Math.max(
    0,
    same.findIndex((r) => r.targetId === draft.targetId),
  );
  const keep = same[at];
  for (const [i, extra] of same.entries()) {
    if (i !== at) await ctx.db.delete(extra._id);
  }

  if (!keep) {
    await ctx.db.insert("mlbSyncSuggestions", full);
    return "inserted";
  }
  if (comparable(keep) === comparable(full)) return "unchanged";
  await ctx.db.replace(keep._id, full);
  return "updated";
}

/**
 * Delete a target's rows of one kind raised by one source (`syncSource`;
 * absent = MLB, so an MLB clear never deletes another source's row); for
 * `playerIdentity`, `mlbamId` narrows it to that roster person's rows. Returns
 * how many rows went.
 */
export async function clearSuggestion(
  ctx: MutationCtx,
  targetId: Id<"teams"> | Id<"players">,
  kind: MlbSyncSuggestionKind,
  mlbamId?: number,
  syncSource?: SyncSource,
): Promise<number> {
  const found = await ctx.db
    .query("mlbSyncSuggestions")
    .withIndex("by_target_kind_and_source", (q) =>
      q.eq("targetId", targetId).eq("kind", kind).eq("syncSource", syncSource),
    )
    .take(IDENTITY_ROWS_PER_TARGET);
  let deleted = 0;
  for (const row of found) {
    if (mlbamId !== undefined && !(row.kind === "playerIdentity" && row.mlbamId === mlbamId)) {
      continue;
    }
    await ctx.db.delete(row._id);
    deleted += 1;
  }
  return deleted;
}

/**
 * NEO-726 — a merged-away player's own open questions (all four player kinds,
 * every source's: NEO-771) deleted. Returns how many rows went.
 */
export async function clearSuggestionsForPlayer(
  ctx: MutationCtx,
  playerId: Id<"players">,
): Promise<number> {
  let deleted = 0;
  for (const kind of PLAYER_SUGGESTION_KINDS) {
    for (const syncSource of [undefined, ...SYNC_SOURCES]) {
      deleted += await clearSuggestion(ctx, playerId, kind, undefined, syncSource);
    }
  }
  return deleted;
}

/** NEO-726 — identity rows read per retarget page. */
const IDENTITY_RETARGET_PAGE = 100;

/**
 * NEO-726 — one page of the "Who is this?" questions, the merged-away player's
 * id swapped for the kept player's wherever another question lists them as a
 * candidate (`otherPlayerIds`). A swap that lands on the question's own player
 * is dropped, and a candidate listed twice keeps its first place. Page through
 * with the returned cursor until `isDone`.
 */
export async function retargetIdentityCandidatesPage(
  ctx: MutationCtx,
  from: Id<"players">,
  to: Id<"players">,
  cursor: string | null,
): Promise<{ changed: number; isDone: boolean; continueCursor: string }> {
  const page = await ctx.db
    .query("mlbSyncSuggestions")
    .withIndex("by_kind", (q) => q.eq("kind", "playerIdentity"))
    .paginate({ cursor, numItems: IDENTITY_RETARGET_PAGE });
  let changed = 0;
  for (const row of page.page) {
    if (row.kind !== "playerIdentity" || !row.otherPlayerIds.includes(from)) continue;
    const others = [...new Set(row.otherPlayerIds.map((id) => (id === from ? to : id)))].filter(
      (id) => id !== row.targetId,
    );
    await ctx.db.patch(row._id, { otherPlayerIds: others });
    changed += 1;
  }
  return { changed, isDone: page.isDone, continueCursor: page.continueCursor };
}

/**
 * NEO-835 — one page of every question, READ-ONLY, as the team ids each one
 * names (its own team, a parent club, a roster's team, an overlapping stint's
 * team), for `collegeBasketballTeamFold`, which refuses to delete a team a
 * question still names. Here because this module owns the table. One
 * `.paginate`; page with the returned cursor until `isDone`.
 */
export async function pageSuggestionTeamIds(
  ctx: Pick<QueryCtx, "db">,
  cursor: string | null,
  numItems: number,
): Promise<{
  rows: Array<{ id: Id<"mlbSyncSuggestions">; teamIds: Array<Id<"teams">> }>;
  isDone: boolean;
  continueCursor: string;
}> {
  const page = await ctx.db.query("mlbSyncSuggestions").paginate({ cursor, numItems });
  const teamIdsOf = (row: Doc<"mlbSyncSuggestions">): Array<Id<"teams"> | undefined> => {
    switch (row.kind) {
      case "teamName":
        return [row.targetId];
      case "teamParentClub":
        return [row.targetId, row.mlbParentTeamId];
      case "playerIdentity":
        return [row.rosterTeamId];
      case "managerPlayingOverlap":
        return [row.teamId];
      case "playerName":
      case "playerBirthDate":
        return [];
    }
  };
  return {
    rows: page.page.map((row) => ({
      id: row._id,
      teamIds: teamIdsOf(row).filter((id) => id !== undefined),
    })),
    isDone: page.isDone,
    continueCursor: page.continueCursor,
  };
}

/**
 * The nightly re-verify sweep, one page: delete every row
 * `suggestionStillHolds` says is resolved (a missing target never holds).
 * Page through with the returned cursor until `isDone`. NEO-989: a dated birth
 * date row deleted from a settled player may have been standing in for NB's own
 * birth year question, which is then raised (`raiseBirthYearEdit`). `cleared`
 * counts this source's deleted rows only.
 */
export const sweepResolved = internalMutation({
  args: {
    cursor: v.optional(v.union(v.string(), v.null())),
    /**
     * NEO-771 (S5): whose rows this sweep judges. Absent = MLB's (the MLB
     * nightly, as before); "nflverse" = the football nightly's; "cfbd" = the
     * college nightly's (NEO-772); "npb" = the npb.jp nightly's (NEO-827);
     * "hoopr", "wehoop" and "espnBasketball" = the basketball night's (NEO-834);
     * "hooprCollege", "wehoopCollege" and "espnCollegeBasketball" = the college
     * basketball night's (NEO-835); "nhl" = the NHL night's (NEO-907);
     * "espnSoccer" = the soccer night's (NEO-956); "cfl" = the cfl.ca night's (NEO-1033).
     * Each sync sweeps only its own rows, under its own flag.
     */
    syncSource: v.optional(syncSourceValidator),
  },
  returns: v.object({
    cleared: v.number(),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    // A write, so it asserts the flag like every other apply chunk (N3).
    if (args.syncSource === undefined && process.env.MLB_SYNC_ENABLED !== "true") {
      throw new ConvexError("The MLB sync is off (MLB_SYNC_ENABLED is not true).");
    }
    if (args.syncSource === "nflverse" && process.env.FOOTBALL_SYNC_ENABLED !== "true") {
      throw new ConvexError("The football sync is off (FOOTBALL_SYNC_ENABLED is not true).");
    }
    if (args.syncSource === "cfbd" && process.env.COLLEGE_SYNC_ENABLED !== "true") {
      throw new ConvexError("The college football sync is off (COLLEGE_SYNC_ENABLED is not true).");
    }
    if (args.syncSource === "npb" && process.env.NPB_SYNC_ENABLED !== "true") {
      throw new ConvexError("The NPB sync is off (NPB_SYNC_ENABLED is not true).");
    }
    if (
      (args.syncSource === "hoopr" ||
        args.syncSource === "wehoop" ||
        args.syncSource === "espnBasketball") &&
      process.env.BASKETBALL_SYNC_ENABLED !== "true"
    ) {
      throw new ConvexError("The basketball sync is off (BASKETBALL_SYNC_ENABLED is not true).");
    }
    if (
      (args.syncSource === "hooprCollege" ||
        args.syncSource === "wehoopCollege" ||
        args.syncSource === "espnCollegeBasketball") &&
      process.env.COLLEGE_BASKETBALL_SYNC_ENABLED !== "true"
    ) {
      throw new ConvexError(
        "The college basketball sync is off (COLLEGE_BASKETBALL_SYNC_ENABLED is not true).",
      );
    }
    if (args.syncSource === "nhl" && process.env.HOCKEY_SYNC_ENABLED !== "true") {
      throw new ConvexError("The hockey sync is off (HOCKEY_SYNC_ENABLED is not true).");
    }
    if (args.syncSource === "espnSoccer" && process.env.SOCCER_SYNC_ENABLED !== "true") {
      throw new ConvexError("The soccer sync is off (SOCCER_SYNC_ENABLED is not true).");
    }
    if (args.syncSource === "cfl" && process.env.CFL_SYNC_ENABLED !== "true") {
      throw new ConvexError("The CFL sync is off (CFL_SYNC_ENABLED is not true).");
    }
    const page = await ctx.db
      .query("mlbSyncSuggestions")
      .paginate({ cursor: args.cursor ?? null, numItems: SWEEP_PAGE_SIZE });
    let cleared = 0;
    const uncovered = new Set<Id<"players">>();
    for (const row of page.page) {
      // NEO-771: each source's sweep judges its own rows only.
      if (row.syncSource !== args.syncSource) continue;
      const target = await readTarget(ctx, row);
      if (!(await holdsLive(ctx, row, target))) {
        await ctx.db.delete(row._id);
        cleared += 1;
        if (
          row.kind === "playerBirthDate" &&
          row.mlbBirthDate !== undefined &&
          target !== null &&
          (await isBirthDateSettled(ctx, target as Doc<"players">))
        ) {
          uncovered.add(row.targetId);
        }
      }
    }
    // After the loop: this can delete rows the page still lists.
    for (const playerId of uncovered) await raiseBirthYearEdit(ctx, playerId);
    return { cleared, isDone: page.isDone, continueCursor: page.continueCursor };
  },
});

/**
 * D10 — an admin's birth-year edit that contradicts the stored birth date
 * raises the `playerBirthDate` row WITHOUT an MLB value (nothing to offer, only
 * the disagreement to settle); an edit that no longer contradicts clears it.
 * Read from the live player, so call it after the patch, in the same
 * transaction. A row that carries an MLB date is a different question and is
 * left as it is.
 */
export async function raiseBirthYearEdit(
  ctx: MutationCtx,
  playerId: Id<"players">,
): Promise<void> {
  const player = await ctx.db.get(playerId);
  const existing = await ctx.db
    .query("mlbSyncSuggestions")
    .withIndex("by_target_kind_and_source", (q) =>
      q.eq("targetId", playerId).eq("kind", "playerBirthDate"),
    )
    .take(IDENTITY_ROWS_PER_TARGET);
  const ownRows = existing.filter((r) => r.kind === "playerBirthDate" && r.mlbBirthDate === undefined);
  const mlbRows = existing.filter((r) => r.kind === "playerBirthDate" && r.mlbBirthDate !== undefined);

  const draft: MlbSyncSuggestionDraft = {
    kind: "playerBirthDate",
    targetId: playerId,
    season: new Date().getUTCFullYear(),
  };
  const holds =
    player !== null &&
    suggestionStillHolds({ ...draft, updatedAt: 0 } as MlbSyncSuggestion, player);

  if (!holds) {
    for (const row of ownRows) await ctx.db.delete(row._id);
    return;
  }
  // NEO-989: a settled player's dated rows no longer hold, so one the sweep has
  // not reached does not stand in for this question. It goes now: a leftover
  // MLB row has the same upsert key as the row written below.
  const datedDead = mlbRows.length > 0 && (await isBirthDateSettled(ctx, player));
  if (datedDead) {
    for (const row of mlbRows) await ctx.db.delete(row._id);
  }
  // Already raised, or an MLB-dated row already asks the larger question.
  if ((mlbRows.length > 0 && !datedDead) || ownRows.length > 0) return;
  await ctx.db.insert("mlbSyncSuggestions", { ...draft, updatedAt: Date.now() });
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/** How many suggestions a screen has pending: `capped` when the count is a floor. */
export const countPending = query({
  args: { screen: screenValidator },
  returns: v.object({ count: v.number(), capped: v.boolean() }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const { rows, capped } = await livePending(ctx, args.screen, PENDING_CAP, "total");
    return { count: rows.length, capped };
  },
});

/**
 * The targets with a pending row, for the list's row badges. `targetSources`
 * says which source asks about each (NEO-771; `syncSource` absent is MLB).
 */
export const pendingTargets = query({
  args: { screen: screenValidator },
  returns: v.object({
    targetIds: v.array(v.union(v.id("teams"), v.id("players"))),
    targetSources: v.array(
      v.object({
        targetId: v.union(v.id("teams"), v.id("players")),
        syncSource: v.optional(syncSourceValidator),
      }),
    ),
    capped: v.boolean(),
  }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    return await pendingTargetIds(ctx, args.screen);
  },
});

/**
 * The "Needs review" list: every pending row of a screen, regardless of its
 * sport, or (NEO-907, players) the rows of the `sportId` given.
 */
export const listPending = query({
  args: { screen: screenValidator, sportId: v.optional(v.id("selectorOptions")) },
  returns: v.object({ rows: v.array(suggestionViewValidator), capped: v.boolean() }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    // NEO-907: with a sport, the players screen reads that sport's own rows too.
    const { rows, capped } =
      args.screen === "players" && args.sportId !== undefined
        ? await livePendingInSport(ctx, args.sportId)
        : await livePending(ctx, args.screen, LIST_CAP);
    const cache: TeamLabelCache = new Map();
    const out: SuggestionView[] = [];
    for (const { row, target } of rows) {
      out.push(await project(ctx, row, target, cache, { candidateStints: false }));
    }
    return { rows: out, capped };
  },
});

/** The pending rows for one team or player: the detail panel's block. */
export const forTarget = query({
  args: { targetId: v.union(v.id("teams"), v.id("players")) },
  returns: v.array(suggestionViewValidator),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const out: SuggestionView[] = [];
    const cache: TeamLabelCache = new Map();
    for (const kind of [...TEAM_SUGGESTION_KINDS, ...PLAYER_SUGGESTION_KINDS]) {
      const rows = await ctx.db
        .query("mlbSyncSuggestions")
        .withIndex("by_target_kind_and_source", (q) =>
          q.eq("targetId", args.targetId).eq("kind", kind),
        )
        .take(IDENTITY_ROWS_PER_TARGET);
      for (const row of rows) {
        const target = await readTarget(ctx, row);
        if (target !== null && (await holdsLive(ctx, row, target))) {
          out.push(await project(ctx, row, target, cache, { candidateStints: true }));
        }
      }
    }
    return out;
  },
});

// ---------------------------------------------------------------------------
// Approve and dismiss
// ---------------------------------------------------------------------------

const sportNameOf = async (
  ctx: MutationCtx,
  sportId: Id<"selectorOptions">,
): Promise<string> => {
  const sport = await ctx.db.get(sportId);
  const name = sport?.value?.trim();
  if (!name) throw new ConvexError("That row's sport is missing.");
  return name;
};

/** Every identity row for this MLB person on the row's target and its candidates. */
async function deleteIdentityRows(
  ctx: MutationCtx,
  row: Extract<SuggestionRow, { kind: "playerIdentity" }>,
  extraTargets: ReadonlyArray<Id<"players">> = [],
): Promise<void> {
  const targets = new Set<Id<"players">>([row.targetId, ...row.otherPlayerIds, ...extraTargets]);
  // NEO-771: another source's row is keyed by `sourceId`, not `mlbamId`.
  if (row.syncSource !== undefined) {
    if (row.sourceId === undefined) return;
    for (const other of await identityRowsBySourceId(ctx, row.sourceId)) {
      if (other.syncSource === row.syncSource && targets.has(other.targetId)) {
        await ctx.db.delete(other._id);
      }
    }
    return;
  }
  for (const targetId of targets) {
    await clearSuggestion(ctx, targetId, "playerIdentity", row.mlbamId);
  }
}

const approveResultValidator = v.object({
  status: v.union(v.literal("approved"), v.literal("stale")),
  /** `playerIdentity` only: the player the MLB person now is. */
  playerId: v.optional(v.id("players")),
  /** `teamName` only: the new era's team row, for the "Open {name}" link. */
  teamId: v.optional(v.id("teams")),
});

/** What approving a team rename says when the old team has no Active from year. */
export const TEAM_NAME_NEEDS_YEARS = "Fill in this team's Active from year first.";

const dismissResultValidator = v.object({
  status: v.union(v.literal("dismissed"), v.literal("stale")),
});

/**
 * Apply a suggestion with the admin's answer, then delete it. Re-checks the
 * row against the live target first: one that no longer holds is a no-op
 * (`stale`), whoever got there first.
 *
 *  - `teamName`: the new era's row is created through the bulk loader's team
 *    protocol (`loadTeams`, a `create` decision) and the old era ends the year
 *    before. It carries no parent club: the nightly parent check fills it.
 *  - `teamParentClub`: the entry covering the season ends the year before, and
 *    MLB's parent (when it names one) starts that season.
 *  - `playerName`: the name becomes MLB's, the old name an alias.
 *  - `playerBirthDate` (with an MLB date): the date and its year.
 *  - `playerIdentity`: `choice` names the player the MLB person is, or `"new"`.
 *  - `managerPlayingOverlap`: the playing stints on that team overlapping the
 *    season are removed ("Remove playing stint").
 */
export const approve = mutation({
  args: {
    suggestionId: v.id("mlbSyncSuggestions"),
    choice: v.optional(v.union(v.id("players"), v.literal("new"))),
  },
  returns: approveResultValidator,
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const row = await ctx.db.get(args.suggestionId);
    if (!row) return { status: "stale" as const };
    const target = await readTarget(ctx, row);
    if (target === null || !(await holdsLive(ctx, row, target))) {
      return { status: "stale" as const };
    }
    switch (row.kind) {
      case "teamName": {
        const teamId = await approveTeamName(ctx, row, target as Doc<"teams">);
        await ctx.db.delete(row._id);
        return { status: "approved" as const, teamId };
      }
      case "teamParentClub": {
        await approveTeamParentClub(ctx, row, target as Doc<"teams">);
        await ctx.db.delete(row._id);
        return { status: "approved" as const };
      }
      case "playerName": {
        await approvePlayerName(ctx, row.mlbName, target as Doc<"players">);
        await ctx.db.delete(row._id);
        return { status: "approved" as const };
      }
      case "playerBirthDate": {
        if (row.mlbBirthDate === undefined) {
          throw new ConvexError(
            "MLB has no birth date for this one. Correct the birth year on the player instead.",
          );
        }
        assertBirthDate(row.mlbBirthDate);
        await ctx.db.patch((target as Doc<"players">)._id, {
          birthDate: row.mlbBirthDate,
          birthYear: Number(row.mlbBirthDate.slice(0, 4)),
          lastUpdated: Date.now(),
        });
        await ctx.db.delete(row._id);
        return { status: "approved" as const };
      }
      case "playerIdentity": {
        const playerId = await approvePlayerIdentity(
          ctx,
          row,
          target as Doc<"players">,
          args.choice,
        );
        return { status: "approved" as const, playerId };
      }
      case "managerPlayingOverlap": {
        await removeOverlappingPlayingStints(ctx, row, target as Doc<"players">);
        await ctx.db.delete(row._id);
        return { status: "approved" as const };
      }
    }
  },
});

/**
 * Settle a suggestion as "no": a renamed or moved team and a renamed player
 * keep MLB's name as an alias, so it is never asked again; the other kinds are
 * deleted (`managerPlayingOverlap`: "Keep both", nothing on the player changes). A row that no longer holds is a no-op (`stale`).
 */
export const dismiss = mutation({
  args: { suggestionId: v.id("mlbSyncSuggestions") },
  returns: dismissResultValidator,
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const row = await ctx.db.get(args.suggestionId);
    if (!row) return { status: "stale" as const };
    const target = await readTarget(ctx, row);
    if (target === null || !(await holdsLive(ctx, row, target))) {
      return { status: "stale" as const };
    }
    switch (row.kind) {
      case "teamName": {
        await addTeamAlias(
          ctx,
          target as Doc<"teams">,
          teamFullName({ name: row.mlbName, location: row.mlbLocation }),
        );
        await ctx.db.delete(row._id);
        break;
      }
      case "teamParentClub":
        await ctx.db.delete(row._id);
        break;
      case "playerName": {
        await addPlayerAlias(ctx, target as Doc<"players">, row.mlbName);
        await ctx.db.delete(row._id);
        break;
      }
      case "playerBirthDate": {
        if (row.mlbBirthDate === undefined) {
          throw new ConvexError(
            "This one clears when the player's birth year agrees with the birth date.",
          );
        }
        await ctx.db.delete(row._id);
        break;
      }
      case "playerIdentity":
        await deleteIdentityRows(ctx, row);
        break;
      // NEO-678 "Keep both": nothing on the player changes.
      case "managerPlayingOverlap":
        await ctx.db.delete(row._id);
        break;
    }
    return { status: "dismissed" as const };
  },
});

// -- NEO-725: identity questions the age rule answers ------------------------

/*
 * Jason, 2026-12-03, verbatim: "for each of these players in question if the
 * year of their birth is not at last 15 years before the stint then it cannot
 * be that player and if that leaves nobody in NB as a possible match then
 * automatically create a new player and take them out of the list of questions
 * to answer".
 *
 * The roster loader now applies the rule to new questions
 * (`bulkLoad.loadRosterPlayers`, `lib/players/stint-age`). This is the one-off
 * that clears the questions already open: a dry run lists them, an armed run
 * answers each with "A new player" through `approvePlayerIdentity`, the same
 * path an operator's click takes.
 */

/** Why a row is not answered by the age rule. */
const AGE_RULE_SKIP_REASONS = [
  "stale",
  "idHeldTwice",
  "holderOutsideSport",
  "noStint",
  "listFull",
  "idNowHeld",
  "candidateUndated",
  "candidatePossible",
] as const;

type AgeRuleSkip = (typeof AGE_RULE_SKIP_REASONS)[number];

const ageRuleSkipValidator = v.union(
  v.literal("stale"),
  v.literal("idHeldTwice"),
  v.literal("holderOutsideSport"),
  v.literal("noStint"),
  v.literal("listFull"),
  v.literal("idNowHeld"),
  v.literal("candidateUndated"),
  v.literal("candidatePossible"),
);

type IdentityRow = Extract<SuggestionRow, { kind: "playerIdentity" }>;

export type AgeRuleVerdict =
  | { kind: "eligible"; candidateBirthYears: number[] }
  | { kind: "skip"; why: AgeRuleSkip };

const skipped = (why: AgeRuleSkip): AgeRuleVerdict => ({ kind: "skip", why });

/**
 * The most rows one index leg of the namesake read may return before the set is
 * called unknown (`listFull`). Three legs, so a row reads at most 3 x 200
 * index rows; a full leg skips the per-row gets, so a row costs about 600
 * documents when full and at most about 1,000 (600 + 400 gets) otherwise.
 */
export const AGE_RULE_NAMESAKE_BOUND = 200;

/**
 * Does the age rule leave nobody in NB as a possible match for this row, read
 * live? Eligible only when every candidate (the row's target and other players
 * plus every player answering to MLB's name now) is dated and was born less
 * than `MIN_AGE_AT_STINT` years before the row's season. An undated candidate
 * is never ruled out (unknown is not a claim), so it keeps the row asked.
 * `sportId` is the row's sport (baseball for MLB's, the source's own for
 * another source's); a caller scanning many rows passes it to read it once.
 */
export async function ageRuleVerdict(
  ctx: QueryCtx | MutationCtx,
  row: IdentityRow,
  target: Doc<"teams"> | Doc<"players"> | null,
  sportId?: Id<"selectorOptions">,
): Promise<AgeRuleVerdict> {
  // NEO-771 (M3): another source's row is judged by its own key (`sourceId`)
  // and its own sport, by the same rule.
  const mlbamId = mlbIdentityId(row);
  const sourceKey = row.syncSource !== undefined ? row.sourceId : undefined;
  if (
    target === null ||
    (mlbamId === undefined && sourceKey === undefined) ||
    !(await holdsLive(ctx, row, target))
  ) {
    return skipped("stale");
  }
  if (row.reason !== "nameTie" && row.reason !== "holdsOtherId") return skipped(row.reason);
  // "A new player" writes a stint only for a roster row (`approvePlayerIdentity`).
  if (row.rosterTeamId === undefined || row.source === "draft") return skipped("noStint");
  if (row.otherPlayerIds.length >= MAX_IDENTITY_CANDIDATES) return skipped("listFull");
  const idHolders =
    sourceKey !== undefined
      ? (await playerIdsBySourceId(ctx, sourceKey.slot, sourceKey.value)).length
      : (await mlbamHolders(ctx, mlbamId as number)).length;
  if (idHolders > 0) return skipped("idNowHeld");

  // NEO-725 (Jason, 2026-12-03: "Check every namesake"): the whole set, not
  // `sameNamePlayers`' first 8. A leg at the bound means the set is unknown.
  const namesakeSportId = sportId ?? (await ageRuleSportId(ctx, row));
  // A source whose sport this deployment has no row for has nobody to check.
  if (namesakeSportId === null) return skipped("stale");
  const { players: namesake, full } = await allNamesakePlayers(
    ctx,
    normalizePlayerName(row.mlbName),
    namesakeSportId,
    AGE_RULE_NAMESAKE_BOUND,
  );
  if (full) return skipped("listFull");

  const candidates = new Map<Id<"players">, Doc<"players">>();
  candidates.set((target as Doc<"players">)._id, target as Doc<"players">);
  for (const id of row.otherPlayerIds) {
    if (candidates.has(id)) continue;
    const player = await ctx.db.get(id);
    if (player !== null) candidates.set(id, player);
  }
  for (const player of namesake) {
    if (!candidates.has(player._id)) candidates.set(player._id, player);
  }

  const candidateBirthYears: number[] = [];
  for (const player of candidates.values()) {
    if (player.birthYear === undefined) return skipped("candidateUndated");
    candidateBirthYears.push(player.birthYear);
  }
  if (candidateBirthYears.some((year) => !ruledOutAtSeason(year, row.season))) {
    return skipped("candidatePossible");
  }
  return { kind: "eligible", candidateBirthYears };
}

/**
 * NEO-771 (M3) — the sport whose namesakes the age rule reads for a row: the
 * source's own (football for nflverse), baseball for MLB's.
 */
async function ageRuleSportId(
  ctx: QueryCtx | MutationCtx,
  row: IdentityRow,
): Promise<Id<"selectorOptions"> | null> {
  if (row.syncSource === undefined) return await baseballSportId(ctx);
  return await findSourceSportId(ctx, row.syncSource);
}

/** The most rows one dry-run/apply page reads (each reads about 40 documents). */
const AGE_RULE_MAX_PAGE = 50;
/**
 * Rows per page the action asks for. NEO-725: 10, down from 25. A row may now
 * read up to about 1,000 documents (see `AGE_RULE_NAMESAKE_BOUND`) plus about
 * 40 of its own, so 10 rows stay near 10,400 documents, under the 16,384 a
 * query may read; 25 could reach about 26,000. Bytes read can bind first
 * (a player row carries up to 64 teamYears and 32 aliases); an over-limit
 * page throws and writes nothing, so lower the bound if a run ever hits it.
 */
const AGE_RULE_PAGE_SIZE = 10;
/** How long the action works before it hands back a cursor (Convex stops one at 10 minutes). */
const AGE_RULE_TIME_BUDGET_MS = 8 * 60 * 1000;
/** Eligible rows a dry run lists. */
const AGE_RULE_SAMPLE_SIZE = 25;
/** What the apply run must be told, word for word. */
const AGE_RULE_CONFIRM = "RESOLVE AGE-RULED IDENTITIES";

const ageRuleEligibleValidator = v.object({
  suggestionId: v.id("mlbSyncSuggestions"),
  mlbName: v.string(),
  season: v.number(),
  candidateBirthYears: v.array(v.number()),
});

type AgeRuleEligible = Infer<typeof ageRuleEligibleValidator>;

/**
 * One page of the age-rule dry run: which identity rows the rule answers and,
 * for the rest, why not. Reads only, and never returns the MLB id.
 */
export const identityAgeRulePage = internalQuery({
  args: { cursor: v.union(v.string(), v.null()), numItems: v.number() },
  returns: v.object({
    eligible: v.array(ageRuleEligibleValidator),
    skipped: v.record(v.string(), v.number()),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    if (
      !Number.isInteger(args.numItems) ||
      args.numItems < 1 ||
      args.numItems > AGE_RULE_MAX_PAGE
    ) {
      throw new ConvexError(`numItems must be a whole number from 1 to ${AGE_RULE_MAX_PAGE}.`);
    }
    const page = await ctx.db
      .query("mlbSyncSuggestions")
      .withIndex("by_kind", (q) => q.eq("kind", "playerIdentity"))
      .paginate({ cursor: args.cursor, numItems: args.numItems });
    const eligible: AgeRuleEligible[] = [];
    const counts: Record<string, number> = {};
    // Each source's sport row is read once per page (MLB's is baseball).
    const sportIds = new Map<string, Id<"selectorOptions"> | null>();
    for (const row of page.page) {
      if (row.kind !== "playerIdentity") continue;
      const sportKey = row.syncSource ?? "";
      if (!sportIds.has(sportKey)) sportIds.set(sportKey, await ageRuleSportId(ctx, row));
      const sportId = sportIds.get(sportKey) ?? undefined;
      const verdict = await ageRuleVerdict(ctx, row, await readTarget(ctx, row), sportId);
      if (verdict.kind === "eligible") {
        eligible.push({
          suggestionId: row._id,
          mlbName: row.mlbName,
          season: row.season,
          candidateBirthYears: verdict.candidateBirthYears,
        });
      } else {
        counts[verdict.why] = (counts[verdict.why] ?? 0) + 1;
      }
    }
    return {
      eligible,
      skipped: counts,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});

const ageRuleOneResultValidator = v.union(
  v.object({ status: v.literal("created"), playerId: v.id("players") }),
  v.object({ status: v.literal("skipped"), why: ageRuleSkipValidator }),
);

type AgeRuleOneResult = Infer<typeof ageRuleOneResultValidator>;

/**
 * Answer one identity question with "A new player", after re-reading the row
 * and re-running the verdict in this transaction (a namesake or an id may have
 * landed since the dry run). Armed per deployment by ALLOW_IDENTITY_AGE_RESOLVE.
 */
export const applyIdentityAgeRuleOne = internalMutation({
  args: { suggestionId: v.id("mlbSyncSuggestions") },
  returns: ageRuleOneResultValidator,
  handler: async (ctx, args): Promise<AgeRuleOneResult> => {
    if (process.env.ALLOW_IDENTITY_AGE_RESOLVE !== "true") {
      throw new ConvexError(
        "Resolving identities by the age rule is off: set ALLOW_IDENTITY_AGE_RESOLVE=true on this deployment first. Nothing was changed.",
      );
    }
    const row = await ctx.db.get(args.suggestionId);
    if (row === null || row.kind !== "playerIdentity") {
      return { status: "skipped" as const, why: "stale" as const };
    }
    const target = await readTarget(ctx, row);
    const verdict = await ageRuleVerdict(ctx, row, target);
    if (verdict.kind === "skip") return { status: "skipped" as const, why: verdict.why };
    const playerId = await approvePlayerIdentity(ctx, row, target as Doc<"players">, "new");
    return { status: "created" as const, playerId };
  },
});

const ageRuleRunValidator = v.object({
  mode: v.union(v.literal("dryRun"), v.literal("apply")),
  /** Identity rows examined by this call. */
  scanned: v.number(),
  /** Rows the age rule answers (dry run: would; apply: found before the writes). */
  eligible: v.number(),
  /** Rows left asked, by why. */
  skipped: v.record(v.string(), v.number()),
  /** Dry run: the first rows the rule answers. */
  sample: v.optional(v.array(ageRuleEligibleValidator)),
  /** Apply: players created. */
  created: v.optional(v.number()),
  /** Apply: rows the mutation re-checked and left asked, by why. */
  skippedAtApply: v.optional(v.record(v.string(), v.number())),
  /** Apply: rows whose mutation threw (the rest of the run goes on). */
  failed: v.optional(
    v.array(v.object({ suggestionId: v.id("mlbSyncSuggestions"), message: v.string() })),
  ),
  isDone: v.boolean(),
  /** Present when the run stopped for time: pass it back as `cursor`. */
  cursor: v.optional(v.string()),
});

/**
 * NEO-725 — answer every open identity question the age rule settles.
 *
 * No `confirm` is a dry run: nothing is written. With `confirm` equal to
 * "RESOLVE AGE-RULED IDENTITIES" and ALLOW_IDENTITY_AGE_RESOLVE=true on the
 * deployment, each eligible row is answered with "A new player" in its own
 * transaction; a row that throws is listed and the run goes on. A second run
 * finds nothing left to do. About 8 minutes in, the call stops and returns a
 * `cursor` to resume from (totals cover this call only).
 */
export const resolveIdentitiesRuledOutByAge = internalAction({
  args: { confirm: v.optional(v.string()), cursor: v.optional(v.string()) },
  returns: ageRuleRunValidator,
  handler: async (ctx, args): Promise<Infer<typeof ageRuleRunValidator>> => {
    const apply = args.confirm !== undefined;
    if (apply) {
      if (args.confirm !== AGE_RULE_CONFIRM) {
        throw new ConvexError(
          `To apply, pass confirm "${AGE_RULE_CONFIRM}" exactly. Leave it out for a dry run. Nothing was changed.`,
        );
      }
      if (process.env.ALLOW_IDENTITY_AGE_RESOLVE !== "true") {
        throw new ConvexError(
          "Resolving identities by the age rule is off: set ALLOW_IDENTITY_AGE_RESOLVE=true on this deployment first. Nothing was changed.",
        );
      }
    }

    const startedAt = Date.now();
    const timeUp = () => Date.now() - startedAt >= AGE_RULE_TIME_BUDGET_MS;
    const skippedTotals: Record<string, number> = {};
    const skippedAtApply: Record<string, number> = {};
    const sample: AgeRuleEligible[] = [];
    const failed: Array<{ suggestionId: Id<"mlbSyncSuggestions">; message: string }> = [];
    let scanned = 0;
    let eligibleCount = 0;
    let created = 0;
    let cursor: string | null = args.cursor ?? null;
    let isDone = false;

    while (true) {
      const pageCursor: string | null = cursor;
      const page: {
        eligible: AgeRuleEligible[];
        skipped: Record<string, number>;
        isDone: boolean;
        continueCursor: string;
      } = await ctx.runQuery(internal.mlbSyncSuggestions.identityAgeRulePage, {
        cursor: pageCursor,
        numItems: AGE_RULE_PAGE_SIZE,
      });
      let stoppedMidPage = false;
      for (const row of page.eligible) {
        if (apply && timeUp()) {
          stoppedMidPage = true;
          break;
        }
        scanned += 1;
        eligibleCount += 1;
        if (!apply) {
          if (sample.length < AGE_RULE_SAMPLE_SIZE) sample.push(row);
          continue;
        }
        try {
          const result: AgeRuleOneResult = await ctx.runMutation(
            internal.mlbSyncSuggestions.applyIdentityAgeRuleOne,
            { suggestionId: row.suggestionId },
          );
          if (result.status === "created") created += 1;
          else skippedAtApply[result.why] = (skippedAtApply[result.why] ?? 0) + 1;
        } catch (error) {
          failed.push({
            suggestionId: row.suggestionId,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }
      if (stoppedMidPage) {
        // The page is read again on resume; the rows already answered are gone,
        // and the rows left asked are counted then, not now.
        cursor = pageCursor;
        break;
      }
      for (const [why, n] of Object.entries(page.skipped)) {
        skippedTotals[why] = (skippedTotals[why] ?? 0) + n;
        scanned += n;
      }
      cursor = page.continueCursor;
      if (page.isDone) {
        isDone = true;
        break;
      }
      if (timeUp()) break;
    }

    return {
      mode: apply ? ("apply" as const) : ("dryRun" as const),
      scanned,
      eligible: eligibleCount,
      skipped: skippedTotals,
      ...(apply
        ? { created, skippedAtApply, failed }
        : { sample }),
      isDone,
      ...(!isDone && cursor !== null ? { cursor } : {}),
    };
  },
});

// -- managerPlayingOverlap --------------------------------------------------

/**
 * NEO-678 "Remove playing stint": drop the player's PLAYING stints on the row's
 * team that overlap its season, read from the live career (approve has just
 * re-checked that the overlap holds). Manager stints, other teams and playing
 * stints that do not overlap are kept as they are.
 */
async function removeOverlappingPlayingStints(
  ctx: MutationCtx,
  row: Extract<SuggestionRow, { kind: "managerPlayingOverlap" }>,
  player: Doc<"players">,
): Promise<void> {
  const career = player.teamYears ?? [];
  const drop = new Set(overlappingPlayingStints(career, row.teamId, row.season));
  const kept = career.filter((s) => !drop.has(s));
  await ctx.db.patch(player._id, {
    teamYears: kept.length > 0 ? kept : undefined,
    lastUpdated: Date.now(),
  });
}

// -- teamName ---------------------------------------------------------------

async function approveTeamName(
  ctx: MutationCtx,
  row: Extract<SuggestionRow, { kind: "teamName" }>,
  team: Doc<"teams">,
): Promise<Id<"teams">> {
  // The old era can only end the year before when it says when it began; with
  // no Active from year the admin fills it in first (NEO-677 R3). Nothing is
  // written before this check.
  if (team.yearsActive === undefined) {
    throw new ConvexError(TEAM_NAME_NEEDS_YEARS);
  }
  const season = row.season;
  const sport = await sportNameOf(ctx, team.sportId);
  const league = team.leagueId ? await ctx.db.get(team.leagueId) : null;
  const mlbamId = team.externalIds?.mlbamId;

  const loaded = await loadTeams(
    ctx,
    {
      sport,
      teams: [
        {
          key: `mlb-${team._id}`,
          ...(row.mlbLocation !== undefined ? { location: row.mlbLocation } : {}),
          name: row.mlbName,
          ...(league ? { league: league.name } : {}),
          yearsActive: { from: season },
          ...(mlbamId !== undefined ? { mlbamId } : {}),
          decision: { create: true },
        },
      ],
    },
    true,
  );
  const result = loaded.results[0];
  if (!result || result.status !== "created" || result.id === null) {
    throw new ConvexError(
      "The new team couldn't be added. Check Team Management for a team that already answers to this name.",
    );
  }

  // End the old era the year before, when it is open and began earlier.
  const years = team.yearsActive;
  if (years.to === undefined && years.from <= season - 1) {
    await ctx.db.patch(team._id, {
      yearsActive: { from: years.from, to: season - 1 },
      lastUpdated: Date.now(),
    });
  }
  return result.id;
}

/** Add a name to a team's aliases through the team alias writer. */
async function addTeamAlias(ctx: MutationCtx, team: Doc<"teams">, alias: string): Promise<void> {
  const aliases = normalizeTeamAliasList([...(team.aliases ?? []), alias], teamFullName(team));
  await assertAliasesNotPrimaryNames(ctx, {
    sportId: team.sportId,
    aliases: [alias],
    selfId: team._id,
    ...(team.yearsActive ? { selfYears: team.yearsActive } : {}),
  });
  await syncTeamAliases(ctx, { teamId: team._id, sportId: team.sportId, aliases });
  await ctx.db.patch(team._id, {
    aliases: aliases.length > 0 ? aliases : undefined,
    lastUpdated: Date.now(),
  });
}

// -- teamParentClub ---------------------------------------------------------

async function approveTeamParentClub(
  ctx: MutationCtx,
  row: Extract<SuggestionRow, { kind: "teamParentClub" }>,
  team: Doc<"teams">,
): Promise<void> {
  const season = row.season;
  const next: Array<{ parentTeamId: Id<"teams">; fromYear: number; toYear?: number }> = [];
  for (const entry of team.parentClubs ?? []) {
    const covers =
      entry.fromYear <= season && (entry.toYear === undefined || entry.toYear >= season);
    if (!covers) {
      next.push(entry);
    } else if (entry.fromYear < season) {
      next.push({ ...entry, toYear: season - 1 });
    }
    // An entry that began at the season is dropped.
  }
  if (row.mlbParentTeamId !== undefined) {
    const parent = await ctx.db.get(row.mlbParentTeamId);
    if (!parent || parent.sportId !== team.sportId) {
      throw new ConvexError("MLB's parent club is not a team in this sport.");
    }
    next.push({ parentTeamId: row.mlbParentTeamId, fromYear: season });
  }
  if (next.length > MAX_PARENT_CLUBS) {
    throw new ConvexError(
      `A team can have at most ${MAX_PARENT_CLUBS} parent clubs; this one would have ${next.length}.`,
    );
  }
  next.sort((a, b) => a.fromYear - b.fromYear);
  await ctx.db.patch(team._id, {
    parentClubs: next.length > 0 ? next : undefined,
    lastUpdated: Date.now(),
  });
}

// -- playerName -------------------------------------------------------------

/** Add a name to a player's aliases through the player alias writer. */
async function addPlayerAlias(
  ctx: MutationCtx,
  player: Doc<"players">,
  alias: string,
): Promise<void> {
  const aliases = normalizePlayerAliasList([...(player.aliases ?? []), alias], player.name);
  await syncPlayerAliases(ctx, { playerId: player._id, aliases });
  await ctx.db.patch(player._id, {
    aliases: aliases.length > 0 ? aliases : undefined,
    lastUpdated: Date.now(),
  });
}

/**
 * Rename a player to MLB's name, keeping the old name as an alias. The same
 * rename `players.savePlayerFields` does, including `NAME_TAKEN:<id>` when
 * another player of the sport already holds the name. Cards are untouched
 * (their printed names stay); a card description the builder wrote follows the
 * new name, as it does on any rename.
 */
async function approvePlayerName(
  ctx: MutationCtx,
  mlbName: string,
  player: Doc<"players">,
): Promise<void> {
  const name = mlbName.trim();
  const nameNormalized = normalizePlayerName(name);
  const collision = await ctx.db
    .query("players")
    .withIndex("by_name_normalized_and_sport_id", (q) =>
      q.eq("nameNormalized", nameNormalized).eq("sportId", player.sportId),
    )
    .first();
  if (collision && collision._id !== player._id) {
    throw new ConvexError(`NAME_TAKEN:${collision._id}`);
  }
  const aliases = normalizePlayerAliasList([...(player.aliases ?? []), player.name], name);
  await syncPlayerAliases(ctx, { playerId: player._id, aliases });
  await ctx.db.patch(player._id, {
    name,
    nameNormalized,
    aliases: aliases.length > 0 ? aliases : undefined,
    lastUpdated: Date.now(),
  });
  await refreshDescriptionsAfterRename(
    ctx,
    { kind: "player", playerId: player._id, before: { name: player.name } },
    { inline: true },
  );
  await syncPlayerSports(ctx, player._id, await additionalSportIds(ctx, player._id));
}

// -- playerIdentity ---------------------------------------------------------

async function approvePlayerIdentity(
  ctx: MutationCtx,
  row: Extract<SuggestionRow, { kind: "playerIdentity" }>,
  target: Doc<"players">,
  choice: Id<"players"> | "new" | undefined,
): Promise<Id<"players">> {
  if (choice === undefined) {
    throw new ConvexError("Choose which player this is, or add a new one.");
  }
  // NEO-771 (S5): another source's row carries its person's key in `sourceId`
  // (a gsis id, a coach key); the same answer fills that slot instead of
  // `externalIds.mlbamId`. Every rule below is the MLB one.
  const sourceKey = row.syncSource !== undefined ? row.sourceId : undefined;
  const label = sourceWordsOf(row.syncSource).name;
  if (row.syncSource !== undefined) {
    if (sourceKey === undefined || !isPlayerSourceValue(sourceKey.slot, sourceKey.value)) {
      throw new ConvexError(`That ${label} person has no usable id.`);
    }
  } else if (!isMlbamId(row.mlbamId)) {
    throw new ConvexError("That MLB person has no usable id.");
  }

  if (choice === "new") {
    if (row.reason === "holderOutsideSport") {
      // He is already a player here, only outside baseball: no second row for his id.
      throw new ConvexError(`That ${label} person is already a player here. Link him, or dismiss it.`);
    }
    const sport = await sportNameOf(ctx, target.sportId);
    const loaded = await loadRosterPlayers(
      ctx,
      {
        sport,
        loadStartedAt: Date.now(),
        players: [
          {
            key: `mlb-${row._id}`,
            name: row.mlbName,
            ...(row.mlbBirthDate !== undefined ? { birthDate: row.mlbBirthDate } : {}),
            ...(sourceKey !== undefined ? { sourceId: sourceKey } : { mlbamId: row.mlbamId }),
            // NEO-678: a draft pick has no stint; a manager's is a manager stint.
            stints:
              row.rosterTeamId !== undefined && row.source !== "draft"
                ? [
                    {
                      teamId: row.rosterTeamId,
                      // NEO-835: a college basketball season starts the year before its label.
                      fromYear: row.season - seasonSpanOfSource(row.syncSource),
                      toYear: row.season,
                      ...roleField(roleOfSource(row.source)),
                    },
                  ]
                : [],
            decision: { create: true },
          },
        ],
      },
      true,
    );
    const result = loaded.results[0];
    if (!result || result.status !== "created" || result.playerId === null) {
      throw new ConvexError(
        `The new player couldn't be added. Another player may already hold this ${label} id.`,
      );
    }
    await deleteIdentityRows(ctx, row);
    return result.playerId;
  }

  if (choice !== row.targetId && !row.otherPlayerIds.includes(choice)) {
    throw new ConvexError(`That player isn't one of the choices for this ${label} person.`);
  }
  const chosen = await ctx.db.get(choice);
  if (!chosen) throw new ConvexError("That player no longer exists.");

  const holderIds =
    sourceKey !== undefined
      ? await playerIdsBySourceId(ctx, sourceKey.slot, sourceKey.value)
      : (await mlbamHolders(ctx, row.mlbamId as number)).map((h) => h._id);
  if (holderIds.some((id) => id !== chosen._id)) {
    throw new ConvexError(`Another player already holds this ${label} id.`);
  }
  // The holder is outside baseball: the operator's "same as this player" adds
  // the sport through the one additional-sports writer, then the normal body
  // below (the stint, the birth date, the alias) runs as for any adopt.
  if (row.reason === "holderOutsideSport") {
    const sportId =
      sourceKey !== undefined && row.syncSource !== undefined
        ? await sourceSportId(ctx, row.syncSource)
        : await baseballSportId(ctx);
    if (!(await playerBelongsToSport(ctx, chosen, sportId))) {
      await syncPlayerSports(ctx, chosen._id, [
        ...(await additionalSportIds(ctx, chosen._id)),
        sportId,
      ]);
    }
  }
  const heldRaw =
    sourceKey !== undefined
      ? (await sourceIdsOfPlayer(ctx, chosen._id))[sourceKey.slot]
      : chosen.externalIds?.mlbamId;
  // NEO-822: a many-value slot (CFBD athlete id) lists its values; every other
  // slot holds at most one.
  const held: unknown[] =
    heldRaw === undefined ? [] : Array.isArray(heldRaw) ? heldRaw : [heldRaw];
  const incoming = sourceKey !== undefined ? sourceKey.value : row.mlbamId;
  const holdsMany = sourceKey !== undefined && playerSlotHoldsMany(sourceKey.slot);
  if (!holdsMany && held.length > 0 && held[0] !== incoming) {
    throw new ConvexError(`That player is already linked to a different ${label} person.`);
  }
  // The loader's adopt rules (bulkLoad `loadRosterPlayers`): an answer cannot
  // override a birth year MLB contradicts, neither year is echoed. NEO-989:
  // except when the id holder outside the sport has a settled birth date, which
  // is not asked about: he is linked, and his date and year stay as they are.
  const mlbYear =
    row.mlbBirthDate !== undefined && isBirthDate(row.mlbBirthDate)
      ? Number(row.mlbBirthDate.slice(0, 4))
      : undefined;
  if (
    mlbYear !== undefined &&
    mlbYear >= MIN_BIRTH_YEAR &&
    chosen.birthYear !== undefined &&
    chosen.birthYear !== mlbYear &&
    !(row.reason === "holderOutsideSport" && (await isBirthDateSettled(ctx, chosen)))
  ) {
    throw new ConvexError(
      row.reason === "holderOutsideSport"
        ? `That player's birth year contradicts ${label}'s. Settle the birth date first.`
        : `That player's birth year contradicts ${label}'s. Correct the player, or choose another.`,
    );
  }

  const patch: {
    externalIds?: { wikidataId?: string; mlbamId?: number };
    birthDate?: string;
    birthYear?: number;
    aliases?: string[];
    teamYears?: NonNullable<Doc<"players">["teamYears"]>;
    lastUpdated: number;
  } = { lastUpdated: Date.now() };
  if (held.length === 0 && sourceKey === undefined) {
    patch.externalIds = { ...(chosen.externalIds ?? {}), mlbamId: row.mlbamId };
  }
  // The birth date is filled where the player has none (the people pass's rule).
  const birth = planBirthDate(
    {
      id: chosen._id,
      nameNormalized: chosen.nameNormalized,
      ...(chosen.birthDate !== undefined ? { birthDate: chosen.birthDate } : {}),
      ...(chosen.birthYear !== undefined ? { birthYear: chosen.birthYear } : {}),
    },
    mlbYear !== undefined && mlbYear >= MIN_BIRTH_YEAR ? row.mlbBirthDate : undefined,
    row.season,
  );
  if (birth.kind === "fill") {
    patch.birthDate = birth.birthDate;
    if (birth.birthYear !== undefined) patch.birthYear = birth.birthYear;
  }
  // MLB's name is an alias when it is not already the player's name. A name
  // over the alias limit is skipped (the link itself still holds), never a throw.
  const merged =
    row.mlbName.trim().length > MAX_PLAYER_ALIAS_LENGTH
      ? null
      : unionPlayerAliases(chosen, [row.mlbName]);
  if (merged !== null && merged.added > 0) patch.aliases = merged.next;
  if (row.rosterTeamId !== undefined && row.source !== "draft") {
    const team = await ctx.db.get(row.rosterTeamId);
    const sports = new Set<Id<"selectorOptions">>([
      chosen.sportId,
      ...(await additionalSportIds(ctx, chosen._id)),
    ]);
    if (team && sports.has(team.sportId)) {
      const career = (chosen.teamYears ?? []).map((s) => ({ ...s }));
      // NEO-835: span 0 is production's `classifyStint` / `applyBackOrBridge`, unchanged.
      const season = {
        teamId: row.rosterTeamId,
        label: row.season,
        span: seasonSpanOfSource(row.syncSource),
        ...roleField(roleOfSource(row.source)),
      };
      const cls = classifySeasonSpan(career, season);
      if (cls.kind === "extend") {
        career[cls.index] = { ...career[cls.index], toYear: cls.toYear };
        patch.teamYears = sortTeamYears(career);
      } else if (cls.kind === "extend-back" || cls.kind === "bridge") {
        const joined = applySeasonSpanBackOrBridge(career, cls, season);
        // `joined` is never null here: the class was read from this same `career` and `season` a few lines up, so its guards hold; the check only narrows the type.
        if (joined) patch.teamYears = sortTeamYears(joined);
      } else if (cls.kind === "new" && career.length < MAX_PLAYER_TEAM_YEARS) {
        career.push(cls.stint);
        patch.teamYears = sortTeamYears(career);
      }
    }
  }
  await ctx.db.patch(chosen._id, patch);
  if (patch.aliases) {
    await syncPlayerAliases(ctx, { playerId: chosen._id, aliases: patch.aliases });
  }
  // NEO-771: the answer fills the source's slot (a coach is asked once, D18).
  // NEO-835: also for a player who holds an NBA or WNBA id. The college sync
  // itself writes no college id on him, but without this one an answer the
  // season cannot prove (two players proven equally, no stint to write) would be
  // asked again every night.
  if (sourceKey !== undefined && !held.includes(incoming)) {
    const linked = await linkPlayerSourceId(ctx, chosen._id, sourceKey.slot, sourceKey.value);
    if (linked !== "linked" && linked !== "alreadyLinked") {
      throw new ConvexError(`Another player already holds this ${label} id.`);
    }
  }
  await deleteIdentityRows(ctx, row, [chosen._id]);
  return chosen._id;
}

// ---------------------------------------------------------------------------
// Remove Sync Links (NEO-699 undo link, NEO-771 football links, NEO-771 one button)
// ---------------------------------------------------------------------------

/**
 * Of a player's one-season stints in `season`, the teams that carry an MLB club
 * id (the planner's `mlbTeamIds`). A player holds at most `MAX_PLAYER_TEAM_YEARS`
 * stints, so this reads at most that many teams.
 */
async function mlbTeamIdsOf(
  ctx: QueryCtx | MutationCtx,
  player: Doc<"players">,
  season: number,
): Promise<Set<Id<"teams">>> {
  const candidates = new Set<Id<"teams">>();
  for (const stint of player.teamYears ?? []) {
    if (isLinkSeasonStint(stint, season)) candidates.add(stint.teamId);
  }
  const mlbTeamIds = new Set<Id<"teams">>();
  for (const teamId of candidates) {
    const team = await ctx.db.get(teamId);
    if (team?.externalIds?.mlbamId !== undefined) mlbTeamIds.add(teamId);
  }
  return mlbTeamIds;
}

/**
 * Of a player's one-season stints in `season`, the teams that carry a slot
 * (`carries`): `mlbTeamIdsOf` for another source's team slot. `span` is that
 * source's (NEO-835), 0 when absent.
 */
async function linkedTeamIdsOf(
  ctx: QueryCtx | MutationCtx,
  player: Doc<"players">,
  season: number,
  carries: (externalIds: NonNullable<Doc<"teams">["externalIds"]>) => boolean,
  span: SeasonSpan = 0,
): Promise<Set<Id<"teams">>> {
  const candidates = new Set<Id<"teams">>();
  for (const stint of player.teamYears ?? []) {
    if (isLinkSeasonStint(stint, season, span)) candidates.add(stint.teamId);
  }
  const out = new Set<Id<"teams">>();
  for (const teamId of candidates) {
    const team = await ctx.db.get(teamId);
    if (team?.externalIds !== undefined && carries(team.externalIds)) out.add(teamId);
  }
  return out;
}

/** The nflverse team slot's teams (`nflverseTeam`). */
const nflverseTeamIdsOf = (ctx: QueryCtx | MutationCtx, player: Doc<"players">, season: number) =>
  linkedTeamIdsOf(ctx, player, season, (ids) => ids.nflverseTeam !== undefined);

/** NEO-772 — the college team slot's teams (`cfbdTeamId`). */
const collegeTeamIdsOf = (ctx: QueryCtx | MutationCtx, player: Doc<"players">, season: number) =>
  linkedTeamIdsOf(ctx, player, season, (ids) => ids.cfbdTeamId !== undefined);

/** NEO-827 — the npb.jp team slot's teams (`npbTeamCode`). */
const npbTeamIdsOf = (ctx: QueryCtx | MutationCtx, player: Doc<"players">, season: number) =>
  linkedTeamIdsOf(ctx, player, season, (ids) => ids.npbTeamCode !== undefined);

/**
 * F3 — the season a football take-off undoes: the one the night last read
 * (`footballSyncState` nflRosters `lastRun.season`). Before any night has read
 * one, the adapter's latest-season rule's first choice, the calendar year
 * (`adapters/nflverse.getLatestRosterSeason`; its 404 check needs a fetch,
 * which a query cannot make).
 */
async function footballUndoSeason(ctx: QueryCtx | MutationCtx): Promise<number> {
  const row = await ctx.db
    .query("footballSyncState")
    .withIndex("by_pass", (q) => q.eq("pass", "nflRosters"))
    .first();
  return row?.lastRun?.season ?? new Date().getUTCFullYear();
}

/**
 * NEO-772 — the season a college take-off undoes: the one the college night
 * last read (`footballSyncState` collegeRosters `lastRun.season`), the calendar
 * year before any night has.
 */
async function collegeUndoSeason(ctx: QueryCtx | MutationCtx): Promise<number> {
  const row = await ctx.db
    .query("footballSyncState")
    .withIndex("by_pass", (q) => q.eq("pass", "collegeRosters"))
    .first();
  return row?.lastRun?.season ?? new Date().getUTCFullYear();
}

/**
 * NEO-827 — the season an npb.jp take-off undoes: the one the NPB night last
 * read (`npbSyncState` npbRosters `lastRun.season`), the calendar year before
 * any night has.
 */
async function npbUndoSeason(ctx: QueryCtx | MutationCtx): Promise<number> {
  const row = await ctx.db
    .query("npbSyncState")
    .withIndex("by_pass", (q) => q.eq("pass", "npbRosters"))
    .first();
  return row?.lastRun?.season ?? new Date().getUTCFullYear();
}

/** NEO-1033 — the cfl.ca team slot's teams (`cflTeamId`). */
const cflTeamIdsOf = (ctx: QueryCtx | MutationCtx, player: Doc<"players">, season: number) =>
  linkedTeamIdsOf(ctx, player, season, (ids) => ids.cflTeamId !== undefined);

/**
 * NEO-1033 — the season a cfl.ca take-off undoes: the one the CFL night last
 * read (`cflSyncState` cflRosters `lastRun.season`), the calendar year before
 * any night has.
 */
async function cflUndoSeason(ctx: QueryCtx | MutationCtx): Promise<number> {
  const row = await ctx.db
    .query("cflSyncState")
    .withIndex("by_pass", (q) => q.eq("pass", "cflRosters"))
    .first();
  return row?.lastRun?.season ?? new Date().getUTCFullYear();
}

/** NEO-834 — the NBA team slot's teams (`espnNbaTeamId`). */
const nbaTeamIdsOf = (ctx: QueryCtx | MutationCtx, player: Doc<"players">, season: number) =>
  linkedTeamIdsOf(ctx, player, season, (ids) => ids.espnNbaTeamId !== undefined);

/** NEO-834 — the WNBA team slot's teams (`espnWnbaTeamId`). */
const wnbaTeamIdsOf = (ctx: QueryCtx | MutationCtx, player: Doc<"players">, season: number) =>
  linkedTeamIdsOf(ctx, player, season, (ids) => ids.espnWnbaTeamId !== undefined);

/** NEO-835 — the college basketball team slot's teams (`espnCollegeBasketballTeamId`, men's and women's both). */
const collegeBasketballTeamIdsOf = (
  ctx: QueryCtx | MutationCtx,
  player: Doc<"players">,
  season: number,
  span: SeasonSpan,
) => linkedTeamIdsOf(ctx, player, season, (ids) => ids.espnCollegeBasketballTeamId !== undefined, span);

/** NEO-907 — the NHL team slot's teams (`nhlTeamId`). One id may sit on two era rows; each stint names its own row. */
const nhlTeamIdsOf = (ctx: QueryCtx | MutationCtx, player: Doc<"players">, season: number) =>
  linkedTeamIdsOf(ctx, player, season, (ids) => ids.nhlTeamId !== undefined);

/**
 * NEO-907 — the stint year an NHL take-off undoes: the one the NHL roster pass
 * last read (`hockeySyncState` `nhlRosters` `lastRun.season`, NB's stint year,
 * the season's start year), the calendar year before any night has. Never the
 * `nhlDraft` row, whose season is a calendar year and writes no stint.
 */
async function hockeyUndoSeason(ctx: QueryCtx | MutationCtx): Promise<number> {
  const row = await ctx.db
    .query("hockeySyncState")
    .withIndex("by_pass", (q) => q.eq("pass", "nhlRosters"))
    .first();
  return row?.lastRun?.season ?? new Date().getUTCFullYear();
}

/**
 * NEO-834 — the stint year a basketball take-off undoes: the one the league's
 * roster pass last read (`basketballSyncState` `nbaRosters` / `wnbaRosters`
 * `lastRun.season`, NB's stint year, not the file's label), the calendar year
 * before any night has. Harmless before a pro night has run: the link script
 * writes no stints, so there is nothing to take back until a night has recorded
 * one. NEO-835: the college passes (`mcbbRosters` / `wcbbRosters`) record the
 * season's label, its ending year, and their history load does write stints.
 */
async function basketballUndoSeason(
  ctx: QueryCtx | MutationCtx,
  pass: "nbaRosters" | "wnbaRosters" | "mcbbRosters" | "wcbbRosters",
): Promise<number> {
  const row = await ctx.db
    .query("basketballSyncState")
    .withIndex("by_pass", (q) => q.eq("pass", pass))
    .first();
  return row?.lastRun?.season ?? new Date().getUTCFullYear();
}

type UndoPlan = ReturnType<typeof planUndoLink>;

/**
 * Every sync link a player holds, and what taking each back would take from the
 * player's own data. `mlb` is the MLB side (`planUndoLink` read for MLB club
 * ids, the season the link wrote); `football` is the roster person's own id
 * (`gsisId`) side, the same rule read for the nflverse team slot, in the
 * season the night last read. `college` (NEO-772) is the college player id
 * (`cfbdAthleteId`) side, the same rule read for the college team slot in the
 * season the college night last read. `npb` (NEO-827) is the npb.jp player id
 * (`npbPlayerId`) side, the same rule read for the npb team slot in the season
 * the NPB night last read. `nba` and `wnba` (NEO-834) are the ESPN NBA and
 * WNBA athlete ids (`espnNbaAthleteId`, `espnWnbaAthleteId`), each the same rule
 * read for its own league's team slot in the stint year that league's night last
 * read, so taking one league's link back takes only that league's stints.
 * `mcbb` and `wcbb` (NEO-835) are ESPN's men's and women's college athlete ids
 * (`espnMcbbAthleteId`, `espnWcbbAthleteId`), the same rule read for the college
 * basketball team slot with the source's two-year season, `{L-1, L}`. `nhl`
 * (NEO-907) is the NHL player id (`nhlPlayerId`), the same rule read for the
 * NHL team slot in the stint year the NHL roster pass last read.
 * `mensSoccer` and `womensSoccer` (NEO-956) are ESPN's soccer athlete ids
 * (`espnSoccerAthleteId`, `espnWomensSoccerAthleteId`), the same rule read for
 * the soccer team slot with each club's own stint year (`soccerLink`). `cfl`
 * (NEO-1033) is the cfl.ca player id (`cflPlayerId`), the same rule read for the
 * cfl.ca team slot in the season the CFL night last read. The
 * ESPN id is a link only, and a coach key's stints (NFL, college, NBA, WNBA or
 * NHL) are manager stints, which that rule always keeps, so none of them
 * contributes a plan.
 */
type HeldLinks = {
  held: PlayerSourceIdMap;
  mlbamId?: number;
  hasWikidata: boolean;
  mlb?: { season: number; plan: UndoPlan };
  football?: { season: number; plan: UndoPlan };
  college?: { season: number; plan: UndoPlan };
  npb?: { season: number; plan: UndoPlan };
  nba?: { season: number; plan: UndoPlan };
  wnba?: { season: number; plan: UndoPlan };
  mcbb?: { season: number; plan: UndoPlan };
  wcbb?: { season: number; plan: UndoPlan };
  nhl?: { season: number; plan: UndoPlan };
  mensSoccer?: { season: number; plan: UndoPlan };
  womensSoccer?: { season: number; plan: UndoPlan };
  cfl?: { season: number; plan: UndoPlan };
};

/**
 * NEO-956 — one soccer side of `readHeldLinks`. ESPN's soccer leagues do not
 * share a season label, so each club's stint year is the one its pass last read
 * it under (`soccerSyncState.leagueSeasons`, by the team's `espnSoccerTeamId`).
 * The calendar year only while the pass has recorded no club at all; a club
 * missing from a filled list keeps its stint.
 *
 * `season` is what the "Who is this?" question carries: the removed stint's own
 * year when exactly one goes, else the latest of those that go, and with none
 * to go the latest year the pass recorded.
 */
async function soccerLink(
  ctx: QueryCtx | MutationCtx,
  player: Doc<"players">,
  pass: SoccerSyncPass,
): Promise<{ season: number; plan: UndoPlan }> {
  const row = await ctx.db
    .query("soccerSyncState")
    .withIndex("by_pass", (q) => q.eq("pass", pass))
    .first();
  const recorded = new Map<string, number>();
  for (const entry of row?.leagueSeasons ?? []) {
    for (const club of entry.clubs) recorded.set(club, entry.season);
  }
  const calendarYear = new Date().getUTCFullYear();
  const seasonOfTeam = new Map<Id<"teams">, number>();
  for (const teamId of new Set((player.teamYears ?? []).map((stint) => stint.teamId))) {
    const code = (await ctx.db.get(teamId))?.externalIds?.espnSoccerTeamId;
    if (code === undefined) continue;
    const season = recorded.size === 0 ? calendarYear : recorded.get(code);
    if (season !== undefined) seasonOfTeam.set(teamId, season);
  }
  const plan = planUndoLinkBySeason({ player, seasonOfTeam });
  // A removed stint is `{S, S}`, so its `toYear` is its season.
  const taken = plan.removedStints.map((stint) => stint.toYear!);
  const years = taken.length > 0 ? taken : [...recorded.values()];
  return { season: years.length > 0 ? Math.max(...years) : calendarYear, plan };
}

/** NEO-835 — one college basketball side of `readHeldLinks`: the source's span, its pass's season. */
async function collegeBasketballLink(
  ctx: QueryCtx | MutationCtx,
  player: Doc<"players">,
  source: "hooprCollege" | "wehoopCollege",
): Promise<{ season: number; plan: UndoPlan }> {
  const span = seasonSpanOfSource(source);
  const season = await basketballUndoSeason(
    ctx,
    source === "hooprCollege" ? "mcbbRosters" : "wcbbRosters",
  );
  const mlbTeamIds = await collegeBasketballTeamIdsOf(ctx, player, season, span);
  return { season, plan: planUndoLink({ player, season, mlbTeamIds, span }) };
}

/** `null` when the player holds no sync link of any kind. */
async function readHeldLinks(
  ctx: QueryCtx | MutationCtx,
  player: Doc<"players">,
): Promise<HeldLinks | null> {
  const held = await sourceIdsOfPlayer(ctx, player._id);
  const mlbamId = player.externalIds?.mlbamId;
  const hasWikidata = player.externalIds?.wikidataId !== undefined;
  const hasFootball = PLAYER_SOURCE_SLOTS.some((slot) => held[slot] !== undefined);
  if (mlbamId === undefined && !hasWikidata && !hasFootball) return null;

  const links: HeldLinks = { held, hasWikidata };
  if (mlbamId !== undefined) {
    const season = new Date().getUTCFullYear();
    links.mlbamId = mlbamId;
    links.mlb = {
      season,
      plan: planUndoLink({ player, season, mlbTeamIds: await mlbTeamIdsOf(ctx, player, season) }),
    };
  }
  if (held.gsisId !== undefined) {
    const season = await footballUndoSeason(ctx);
    links.football = {
      season,
      plan: planUndoLink({
        player,
        season,
        mlbTeamIds: await nflverseTeamIdsOf(ctx, player, season),
      }),
    };
  }
  if (held.cfbdAthleteId !== undefined) {
    const season = await collegeUndoSeason(ctx);
    links.college = {
      season,
      plan: planUndoLink({
        player,
        season,
        mlbTeamIds: await collegeTeamIdsOf(ctx, player, season),
      }),
    };
  }
  if (held.npbPlayerId !== undefined) {
    const season = await npbUndoSeason(ctx);
    links.npb = {
      season,
      plan: planUndoLink({
        player,
        season,
        mlbTeamIds: await npbTeamIdsOf(ctx, player, season),
      }),
    };
  }
  if (held.espnNbaAthleteId !== undefined) {
    const season = await basketballUndoSeason(ctx, "nbaRosters");
    links.nba = {
      season,
      plan: planUndoLink({
        player,
        season,
        mlbTeamIds: await nbaTeamIdsOf(ctx, player, season),
      }),
    };
  }
  if (held.espnWnbaAthleteId !== undefined) {
    const season = await basketballUndoSeason(ctx, "wnbaRosters");
    links.wnba = {
      season,
      plan: planUndoLink({
        player,
        season,
        mlbTeamIds: await wnbaTeamIdsOf(ctx, player, season),
      }),
    };
  }
  if (held.espnMcbbAthleteId !== undefined) {
    links.mcbb = await collegeBasketballLink(ctx, player, "hooprCollege");
  }
  if (held.espnWcbbAthleteId !== undefined) {
    links.wcbb = await collegeBasketballLink(ctx, player, "wehoopCollege");
  }
  if (held.nhlPlayerId !== undefined) {
    const season = await hockeyUndoSeason(ctx);
    links.nhl = {
      season,
      plan: planUndoLink({
        player,
        season,
        mlbTeamIds: await nhlTeamIdsOf(ctx, player, season),
      }),
    };
  }
  if (held.espnSoccerAthleteId !== undefined) {
    links.mensSoccer = await soccerLink(ctx, player, "mensClubs");
  }
  if (held.espnWomensSoccerAthleteId !== undefined) {
    links.womensSoccer = await soccerLink(ctx, player, "womensClubs");
  }
  if (held.cflPlayerId !== undefined) {
    const season = await cflUndoSeason(ctx);
    links.cfl = {
      season,
      plan: planUndoLink({
        player,
        season,
        mlbTeamIds: await cflTeamIdsOf(ctx, player, season),
      }),
    };
  }
  return links;
}

/**
 * What all the plans take together. Each plan reads the same player, so the
 * birth date and year go if any plan says so, and the stints are the union of
 * the plans' (by index into `player.teamYears`).
 */
function combinedTakeBack(links: HeldLinks): {
  clearBirthDate: boolean;
  clearBirthYear: boolean;
  removeStintIndexes: number[];
  removedStints: UndoPlan["removedStints"];
} {
  const plans = [
    links.mlb?.plan,
    links.football?.plan,
    links.college?.plan,
    links.npb?.plan,
    links.nba?.plan,
    links.wnba?.plan,
    links.mcbb?.plan,
    links.wcbb?.plan,
    links.nhl?.plan,
    links.mensSoccer?.plan,
    links.womensSoccer?.plan,
    links.cfl?.plan,
  ].filter(
    (plan): plan is UndoPlan => plan !== undefined,
  );
  const byIndex = new Map<number, UndoPlan["removedStints"][number]>();
  for (const plan of plans) {
    plan.removeStintIndexes.forEach((index, i) => byIndex.set(index, plan.removedStints[i]));
  }
  const removeStintIndexes = [...byIndex.keys()].sort((a, b) => a - b);
  return {
    clearBirthDate: plans.some((plan) => plan.clearBirthDate),
    clearBirthYear: plans.some((plan) => plan.clearBirthYear),
    removeStintIndexes,
    removedStints: removeStintIndexes.map((index) => byIndex.get(index)!),
  };
}

/**
 * What removing the links takes from this player, for the confirm dialog;
 * `null` when he holds no link at all. Nothing here carries an id or says
 * which link a thing came from.
 */
export const removeSyncLinksPreview = query({
  args: { playerId: v.id("players") },
  returns: v.union(
    v.null(),
    v.object({
      birthDate: v.optional(v.string()),
      birthYear: v.optional(v.number()),
      stints: v.array(
        v.object({
          team: teamLabelValidator,
          fromYear: v.number(),
          toYear: v.number(),
        }),
      ),
    }),
  ),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const player = await ctx.db.get(args.playerId);
    if (!player) return null;
    const links = await readHeldLinks(ctx, player);
    if (links === null) return null;
    const taken = combinedTakeBack(links);
    const cache: TeamLabelCache = new Map();
    const stints: Array<{
      team: typeof teamLabelValidator.type;
      fromYear: number;
      toYear: number;
    }> = [];
    for (const stint of taken.removedStints) {
      const team = await teamLabel(ctx, stint.teamId, cache);
      if (team && stint.fromYear !== undefined && stint.toYear !== undefined) {
        stints.push({ team, fromYear: stint.fromYear, toYear: stint.toYear });
      }
    }
    return {
      ...(taken.clearBirthDate && player.birthDate !== undefined
        ? { birthDate: player.birthDate }
        : {}),
      ...(taken.clearBirthYear && player.birthYear !== undefined
        ? { birthYear: player.birthYear }
        : {}),
      stints,
    };
  },
});

/**
 * The questions MLB's link data answered go, and "Who is this?" is raised for
 * the person who was linked, on this player, with the other same-name players
 * of his sport as choices. An open question marks him asked, so the nightly
 * leaves him alone until an operator answers it. `asked` says whether that
 * question now stands (false when it could not be stored, or another player
 * still holds the id). `player` is the row as it stood before the write.
 */
async function raiseMlbQuestion(
  ctx: MutationCtx,
  player: Doc<"players">,
  mlbamId: number,
  mlb: { season: number; plan: UndoPlan },
): Promise<boolean> {
  const { season, plan } = mlb;
  // The questions the link's data answered: MLB's name, MLB's birth date.
  for (const kind of ["playerName", "playerBirthDate"] as const) {
    const rows = await ctx.db
      .query("mlbSyncSuggestions")
      .withIndex("by_target_kind_and_source", (q) =>
        q.eq("targetId", player._id).eq("kind", kind).eq("syncSource", undefined),
      )
      .take(IDENTITY_ROWS_PER_TARGET);
    for (const row of rows) {
      if (row.kind === "playerBirthDate" && row.mlbBirthDate === undefined) continue;
      await ctx.db.delete(row._id);
    }
  }
  await raiseBirthYearEdit(ctx, player._id);

  // The candidates come from the baseball sport, as the nightly's do.
  const candidateSportId = (await findBaseballSportId(ctx)) ?? player.sportId;
  const others = (await sameNamePlayers(ctx, player.nameNormalized, candidateSportId))
    .filter((p) => p._id !== player._id)
    .map((p) => p._id);
  const clearedDate =
    plan.clearBirthDate && player.birthDate !== undefined && isBirthDate(player.birthDate)
      ? player.birthDate
      : undefined;
  const outcome = await upsertSuggestion(ctx, {
    kind: "playerIdentity",
    targetId: player._id,
    season,
    reason: "nameTie",
    mlbamId,
    mlbName: player.name,
    ...(clearedDate !== undefined ? { mlbBirthDate: clearedDate } : {}),
    otherPlayerIds: capIdentityCandidates(others),
    ...(plan.removedStints.length === 1 ? { rosterTeamId: plan.removedStints[0].teamId } : {}),
  });
  return outcome !== "invalid" && (await mlbamHolders(ctx, mlbamId)).length === 0;
}

/**
 * `raiseMlbQuestion` for another source's roster person and his own id (nflverse's
 * `gsisId`, CFBD's `cfbdAthleteId`, npb.jp's `npbPlayerId`, cfl.ca's `cflPlayerId`): that source's `playerName` and dated
 * `playerBirthDate` questions on him go, the birth-year question is re-read, and
 * a `nameTie` "Who is this?" is raised so the nightly leaves him alone until an
 * operator answers.
 */
async function raiseSourceQuestion(
  ctx: MutationCtx,
  player: Doc<"players">,
  source: SyncSource,
  key: { slot: PlayerSourceSlot; value: string },
  link: { season: number; plan: UndoPlan },
): Promise<boolean> {
  const { season, plan } = link;
  // The questions the link's data answered: the source's name and birth date.
  for (const kind of ["playerName", "playerBirthDate"] as const) {
    const rows = await ctx.db
      .query("mlbSyncSuggestions")
      .withIndex("by_target_kind_and_source", (q) =>
        q.eq("targetId", player._id).eq("kind", kind).eq("syncSource", source),
      )
      .take(IDENTITY_ROWS_PER_TARGET);
    for (const row of rows) {
      if (row.kind === "playerBirthDate" && row.mlbBirthDate === undefined) continue;
      await ctx.db.delete(row._id);
    }
  }
  await raiseBirthYearEdit(ctx, player._id);

  // The candidates come from the source's sport, as the nightly's do.
  const candidateSportId = (await findSourceSportId(ctx, source)) ?? player.sportId;
  const others = (await sameNamePlayers(ctx, player.nameNormalized, candidateSportId))
    .filter((p) => p._id !== player._id)
    .map((p) => p._id);
  const clearedDate =
    plan.clearBirthDate && player.birthDate !== undefined && isBirthDate(player.birthDate)
      ? player.birthDate
      : undefined;
  const outcome = await upsertSuggestion(ctx, {
    kind: "playerIdentity",
    targetId: player._id,
    season,
    syncSource: source,
    reason: "nameTie",
    sourceId: key,
    mlbName: player.name,
    ...(clearedDate !== undefined ? { mlbBirthDate: clearedDate } : {}),
    otherPlayerIds: capIdentityCandidates(others),
    ...(plan.removedStints.length === 1 ? { rosterTeamId: plan.removedStints[0].teamId } : {}),
  });
  return outcome !== "invalid" && (await playerIdsBySourceId(ctx, key.slot, key.value)).length === 0;
}

/**
 * Take every sync link off a player, in one transaction: what the MLB Undo
 * link did (NEO-699), what each football take-off did (NEO-771; the college
 * one, NEO-772; the npb.jp one, NEO-827; the NBA and WNBA ones, NEO-834; the
 * college basketball ones, NEO-835; the NHL one, NEO-907; the men's and women's
 * soccer ones, NEO-956; the cfl.ca one, NEO-1033) and the Wikidata id, as one operation. Nothing is stored about what a link added, so
 * this is the rule in `planUndoLink` (the same one the preview shows), once
 * per side that holds an id:
 *  - the MLB id and the Wikidata id come off `externalIds`; the football ids
 *    (the NFL player id with the ESPN id written beside it, then any NFL coach
 *    link, then the college player id and any college coach link) are unlinked;
 *  - the birth date, the birth year when it is the date's, and the link
 *    season's one-season playing stints on clubs with an MLB, nflverse or college id go;
 *    aliases are left as they are;
 *  - each source's `playerName` and dated `playerBirthDate` questions on the
 *    player go, the birth-year question is re-read, and a `playerIdentity`
 *    `nameTie` question is raised for the MLB id, the NFL player id and the
 *    college player id, the ones that were linked. An open question marks him asked, so the
 *    nightly leaves him alone until an operator answers it.
 * `asked` says whether any of those questions now stands.
 */
export const removeSyncLinks = mutation({
  args: {
    playerId: v.id("players"),
    /**
     * What the preview the operator confirmed showed: the birth date that goes
     * (absent when none does) and which stints go. A player who changed since
     * is refused with no write.
     */
    expect: v.object({
      birthDate: v.optional(v.string()),
      stints: v.array(
        v.object({ teamId: v.id("teams"), fromYear: v.number(), toYear: v.number() }),
      ),
    }),
  },
  returns: v.object({
    status: v.union(v.literal("removed"), v.literal("notLinked")),
    asked: v.boolean(),
  }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const player = await ctx.db.get(args.playerId);
    if (!player) return { status: "notLinked" as const, asked: false };
    const links = await readHeldLinks(ctx, player);
    if (links === null) return { status: "notLinked" as const, asked: false };

    const taken = combinedTakeBack(links);
    const plannedBirthDate = taken.clearBirthDate ? player.birthDate : undefined;
    // The stints compare as a set: the same team and years, in any order.
    const stintKey = (stint: { teamId: Id<"teams">; fromYear?: number; toYear?: number }) =>
      `${stint.teamId}:${stint.fromYear}:${stint.toYear}`;
    const plannedStints = taken.removedStints.map(stintKey).sort();
    const expectedStints = args.expect.stints.map(stintKey).sort();
    if (
      plannedBirthDate !== args.expect.birthDate ||
      plannedStints.length !== expectedStints.length ||
      plannedStints.some((key, index) => key !== expectedStints[index])
    ) {
      throw new ConvexError("The player changed since you opened this. Close and try again.");
    }

    const removed = new Set(taken.removeStintIndexes);
    const kept = (player.teamYears ?? []).filter((_, index) => !removed.has(index));
    const { mlbamId: _mlbamId, wikidataId: _wikidataId, ...restIds } = player.externalIds ?? {};
    const idsChanged = links.mlbamId !== undefined || links.hasWikidata;
    if (idsChanged || taken.clearBirthDate || taken.clearBirthYear || removed.size > 0) {
      await ctx.db.patch(player._id, {
        ...(idsChanged
          ? { externalIds: Object.keys(restIds).length > 0 ? restIds : undefined }
          : {}),
        ...(taken.clearBirthDate ? { birthDate: undefined } : {}),
        ...(taken.clearBirthYear ? { birthYear: undefined } : {}),
        ...(removed.size > 0 ? { teamYears: kept.length > 0 ? kept : undefined } : {}),
        lastUpdated: Date.now(),
      });
    }

    // The football ids, the NFL player id first (it is the first slot) and the
    // ESPN id written beside it with it, then the college ids (NEO-772).
    const footballValue = links.held.gsisId;
    // NEO-822: a player may hold several CFBD athlete ids; every one comes off.
    const collegeValues = links.held.cfbdAthleteId ?? [];
    // NEO-827: the npb.jp player id comes off with the rest, in the loop below.
    for (const slot of PLAYER_SOURCE_SLOTS) {
      if (links.held[slot] !== undefined) await unlinkPlayerSourceId(ctx, player._id, slot);
    }

    let asked = false;
    if (links.mlb && links.mlbamId !== undefined) {
      if (await raiseMlbQuestion(ctx, player, links.mlbamId, links.mlb)) asked = true;
    }
    if (links.football && footballValue !== undefined) {
      const key = { slot: "gsisId" as const, value: footballValue };
      if (await raiseSourceQuestion(ctx, player, "nflverse", key, links.football)) asked = true;
    }
    if (links.college) {
      // One question per CFBD id, so the nightly never re-links an id that has none.
      for (const collegeValue of collegeValues) {
        const key = { slot: "cfbdAthleteId" as const, value: collegeValue };
        if (await raiseSourceQuestion(ctx, player, "cfbd", key, links.college)) asked = true;
      }
    }
    // NEO-827: the npb.jp player id, one id per person.
    const npbValue = links.held.npbPlayerId;
    if (links.npb && npbValue !== undefined) {
      const key = { slot: "npbPlayerId" as const, value: npbValue };
      if (await raiseSourceQuestion(ctx, player, "npb", key, links.npb)) asked = true;
    }
    // NEO-834: the ESPN NBA and WNBA athlete ids, one id per person per league;
    // each league's coach key comes off in the loop above with no plan or question.
    const nbaValue = links.held.espnNbaAthleteId;
    if (links.nba && nbaValue !== undefined) {
      const key = { slot: "espnNbaAthleteId" as const, value: nbaValue };
      if (await raiseSourceQuestion(ctx, player, "hoopr", key, links.nba)) asked = true;
    }
    const wnbaValue = links.held.espnWnbaAthleteId;
    if (links.wnba && wnbaValue !== undefined) {
      const key = { slot: "espnWnbaAthleteId" as const, value: wnbaValue };
      if (await raiseSourceQuestion(ctx, player, "wehoop", key, links.wnba)) asked = true;
    }
    // NEO-835: the college basketball athlete ids. Each slot holds many, so one question per id, as CFBD's.
    if (links.mcbb) {
      for (const value of links.held.espnMcbbAthleteId ?? []) {
        const key = { slot: "espnMcbbAthleteId" as const, value };
        if (await raiseSourceQuestion(ctx, player, "hooprCollege", key, links.mcbb)) asked = true;
      }
    }
    if (links.wcbb) {
      for (const value of links.held.espnWcbbAthleteId ?? []) {
        const key = { slot: "espnWcbbAthleteId" as const, value };
        if (await raiseSourceQuestion(ctx, player, "wehoopCollege", key, links.wcbb)) asked = true;
      }
    }
    // NEO-907: the NHL player id, one id per person. The NHL coach link came off in the loop above with no plan or question.
    const nhlValue = links.held.nhlPlayerId;
    if (links.nhl && nhlValue !== undefined) {
      const key = { slot: "nhlPlayerId" as const, value: nhlValue };
      if (await raiseSourceQuestion(ctx, player, "nhl", key, links.nhl)) asked = true;
    }
    // NEO-956: ESPN's soccer athlete ids, men's and women's, one id per person each.
    const mensSoccerValue = links.held.espnSoccerAthleteId;
    if (links.mensSoccer && mensSoccerValue !== undefined) {
      const key = { slot: "espnSoccerAthleteId" as const, value: mensSoccerValue };
      if (await raiseSourceQuestion(ctx, player, "espnSoccer", key, links.mensSoccer)) asked = true;
    }
    const womensSoccerValue = links.held.espnWomensSoccerAthleteId;
    if (links.womensSoccer && womensSoccerValue !== undefined) {
      const key = { slot: "espnWomensSoccerAthleteId" as const, value: womensSoccerValue };
      if (await raiseSourceQuestion(ctx, player, "espnSoccer", key, links.womensSoccer)) asked = true;
    }
    // NEO-1033: the cfl.ca player id, one id per person.
    const cflValue = links.held.cflPlayerId;
    if (links.cfl && cflValue !== undefined) {
      const key = { slot: "cflPlayerId" as const, value: cflValue };
      if (await raiseSourceQuestion(ctx, player, "cfl", key, links.cfl)) asked = true;
    }
    return { status: "removed" as const, asked };
  },
});

// ---------------------------------------------------------------------------
// NEO-806: clear the open name-tie questions of the doubled people
// ---------------------------------------------------------------------------

/**
 * One-off. Before the twin rule (`slotTwinKeys`, `bridgeTwinKeys`) CFBD's doubled
 * people were raised as `nameTie` questions, one open row per CFBD id, both on
 * the player who holds the NFL id. An open question makes `askedOpen` leave a
 * person alone every night, so the rule never sees them. This deletes exactly
 * those rows, each through `deleteIdentityRows` (the delete `dismiss` does for
 * a `playerIdentity` row, which needs an admin session a script does not have).
 * Nothing on a player is touched.
 *
 * A group is the open `cfbd` `nameTie` questions for a `cfbdAthleteId` on one
 * target in one season and for one roster team, whose name agrees with the
 * target's. It goes, whole, when the target holds a `gsisId` (an NFL id), the
 * group has two or more CFBD ids, and exactly one member's CFBD id is the one
 * the target holds in `espnAthleteId` (the NFL-id bridge, `decideCollegeBridge`).
 * `apply: false` only lists. Armed like the bulk tools: `confirm: "BULK_LOAD"`
 * and `ALLOW_BULK_LOAD=true` on the deployment.
 *
 * After clearing, the nightly applies the rule to the CURRENT season only. A
 * question from a past season is not re-read by the nightly: rerun the history
 * run for those seasons once the rows are cleared.
 */
export const clearCollegeTwinQuestions = internalMutation({
  args: {
    confirm: v.literal("BULK_LOAD"),
    apply: v.boolean(),
    cursor: v.union(v.string(), v.null()),
    numItems: v.number(),
  },
  returns: v.object({
    rows: v.array(
      v.object({
        suggestionId: v.id("mlbSyncSuggestions"),
        cfbdId: v.string(),
        name: v.string(),
        targetId: v.id("players"),
        season: v.number(),
        rosterTeamId: v.optional(v.id("teams")),
        deleted: v.boolean(),
      }),
    ),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    assertBulkLoadArmed(args.confirm);
    if (!Number.isInteger(args.numItems) || args.numItems < 1 || args.numItems > 200) {
      throw new ConvexError("numItems must be a whole number from 1 to 200.");
    }
    const page = await ctx.db
      .query("mlbSyncSuggestions")
      .withIndex("by_kind", (q) => q.eq("kind", "playerIdentity"))
      .paginate({ cursor: args.cursor, numItems: args.numItems });
    const rows: Array<{
      suggestionId: Id<"mlbSyncSuggestions">;
      cfbdId: string;
      name: string;
      targetId: Id<"players">;
      season: number;
      rosterTeamId?: Id<"teams">;
      deleted: boolean;
    }> = [];
    for (const row of page.page) {
      // Cheap checks first: nothing is read for a row that cannot be a doubled person's question.
      if (
        row.kind !== "playerIdentity" ||
        row.syncSource !== CFBD_SOURCE ||
        row.reason !== "nameTie" ||
        row.sourceId?.slot !== COLLEGE_ROSTER_SLOT
      ) {
        continue;
      }
      const target = await ctx.db.get(row.targetId);
      if (!target) continue;
      const held = await sourceIdsOfPlayer(ctx, target._id);
      if (held.gsisId === undefined || held.espnAthleteId === undefined) continue;
      const onTarget = await ctx.db
        .query("mlbSyncSuggestions")
        .withIndex("by_target_kind_and_source", (q) =>
          q.eq("targetId", target._id).eq("kind", "playerIdentity").eq("syncSource", CFBD_SOURCE),
        )
        .take(IDENTITY_ROWS_PER_TARGET);
      const group = onTarget.flatMap((o) =>
        o.kind === "playerIdentity" &&
        o.reason === "nameTie" &&
        o.sourceId?.slot === COLLEGE_ROSTER_SLOT &&
        o.season === row.season &&
        o.rosterTeamId === row.rosterTeamId &&
        namesAgree(o.mlbName, target)
          ? [{ row: o, cfbdId: o.sourceId.value }]
          : [],
      );
      if (!group.some((g) => g.row._id === row._id)) continue;
      if (new Set(group.map((g) => g.cfbdId)).size < 2) continue;
      if (group.filter((g) => g.cfbdId === held.espnAthleteId).length !== 1) continue;
      // The group is handled once, from its lowest id, wherever the page boundary falls.
      if (group.some((g) => g.row._id < row._id)) continue;
      for (const g of group) {
        if (args.apply) await deleteIdentityRows(ctx, g.row);
        rows.push({
          suggestionId: g.row._id,
          cfbdId: g.cfbdId,
          name: g.row.mlbName,
          targetId: target._id,
          season: g.row.season,
          ...(g.row.rosterTeamId !== undefined ? { rosterTeamId: g.row.rosterTeamId } : {}),
          deleted: args.apply,
        });
      }
    }
    return { rows, isDone: page.isDone, continueCursor: page.continueCursor };
  },
});
