/**
 * NEO-835 (U6) - the nightly college basketball sync's database half: every
 * read and write the night makes, as internal mutations and queries the actions
 * (`collegeBasketballSync.ts`, `collegeBasketballSyncFetch.ts`) call. The port of
 * `collegeSyncWrites.ts` (college football) for rosters and of
 * `basketballSyncWrites.ts` for head coaches; the write paths themselves are
 * shared (`applyCollegeRows`, `applyCoachRows`).
 *
 * ## One code path for the plan and the apply (BC1, as football)
 *
 * A plan chunk is the SAME function as an apply chunk (`planOrApply`): the one
 * thing a plan writes, a suggestion upsert, is rolled back by its closing throw.
 *
 * ## The flag
 *
 * Every apply mutation asserts `COLLEGE_BASKETBALL_SYNC_ENABLED === "true"`
 * itself. A plan chunk needs no flag (a dry run runs on any deployment).
 *
 * ## Who a new id is
 *
 * The caller has decided (`decideNewIds`, staged with the row), because among
 * 80,000 players a name is too weak a match. `newAthleteIds`, `namesakeFacts`
 * and `sameIdPlayers` are the reads that decision is made from.
 *
 * ## What is never done here
 *
 * No row is ever deleted or renamed, no team is created and nothing closes a
 * stint. Every write is keyed on an id: a person by his league's athlete or
 * coach slot, a school by `teams.externalIds.espnCollegeBasketballTeamId`. Every
 * season is the file's label L, its stint `{L-1, L}`. A rerun writes nothing.
 */
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { StintFactCaches } from "./bulkLoad";
import { BASKETBALL_ROWS_PER_CALL, BASKETBALL_SYNC_LEASE_MS, basketballPassRow, scopedResult } from "./basketballSyncWrites";
import { footballChunkResultValidator, type FootballChunkResult } from "./footballSyncWrites";
import {
  COLLEGE_BASKETBALL_NIGHT_PASSES,
  namesakeFactsValidator,
  type NamesakeFacts,
} from "./lib/basketballSync/college";
import {
  COLLEGE_LEAGUE_FACTS,
  collegeBasketballCoachSource,
  collegeBasketballRosterSource,
  otherCollegeLeague,
  type CollegeBasketballLeague,
} from "./lib/basketballSync/collegeRosterSource";
import { keysInSlot, LEAGUE_FACTS } from "./lib/basketballSync/leagues";
import { readBasketballCareer } from "./lib/basketballSync/nbCareer";
import { basketballSportId } from "./lib/basketballSync/sportRow";
import {
  basketballLastRunValidator,
  basketballSyncPassValidator,
  COLLEGE_BASKETBALL_LEASE_PASS,
} from "./lib/basketballSync/state";
import { syncLastRunValidator } from "./lib/footballSync/state";
import { detectNflTeam } from "./lib/footballSync/teams";
import { emptyCounts, lastRunCounts, type SyncCounts } from "./lib/mlbSync/runCounts";
import { truncateSyncError } from "./lib/mlbSyncSuggestion";
import { linkPlayerSourceId, playerIdsBySourceId, sourceIdsOfPlayer } from "./lib/playerSourceIds";
import { applyCollegeRows, collegeRowDecisionValidator } from "./lib/sourceCollegeWrites";
import { applyCoachRows, namesAgree } from "./lib/sourceRosterWrites";
import type { PlayerSourceIdMap } from "./lib/sourceSlots";
import { openSourceIdentityKeys } from "./mlbSyncSuggestions";
import { bump, type Counter } from "./mlbSyncWrites";
import { namesakesForAutoLink, normalizePlayerName, playerBelongsToSport } from "./players";
import { teamsActiveInYear } from "../lib/teams/team-era";

/** Roster ids asked about per `newAthleteIds` query: one index read and one player each. */
export const COLLEGE_IDS_PER_QUERY = 200;
/** Names asked about per `namesakeFacts` query: at most 33 namesakes each, with their ids and teams. */
export const COLLEGE_NAMES_PER_QUERY = BASKETBALL_ROWS_PER_CALL;
/** Linked school rows read in one query (about 370 schools, one row each for nearly all). */
const SCHOOL_READ_LIMIT = 1000;

export const collegeBasketballFlagOn = (): boolean => process.env.COLLEGE_BASKETBALL_SYNC_ENABLED === "true";

export const collegeLeagueValidator = v.union(v.literal("mcbb"), v.literal("wcbb"));

/** `collegeSyncWrites.planOrApply`, under this night's flag. */
async function planOrApply(
  plan: boolean,
  run: () => Promise<FootballChunkResult>,
): Promise<FootballChunkResult> {
  if (!plan && !collegeBasketballFlagOn()) {
    throw new ConvexError("The college basketball sync is off (COLLEGE_BASKETBALL_SYNC_ENABLED is not true).");
  }
  const out = await run();
  // The key `callChunk` unwraps, so `writeChunks` is shared as it is.
  if (plan) throw new ConvexError({ collegeSyncPlan: out });
  return out;
}

// ---------------------------------------------------------------------------
// Schools (read by ESPN team id, routed by the season's label)
// ---------------------------------------------------------------------------

/**
 * Every ESPN college basketball team id an NB team of this sport holds, with the
 * one row it means in `season` (`basketballSyncWrites.linkedTeams` over the
 * college slot). An id with no row active that season, or with several, is left
 * out: it names no single NB team, so its school is not linked.
 */
export const linkedSchools = internalQuery({
  args: { season: v.number() },
  returns: v.array(v.object({ code: v.string(), teamId: v.id("teams") })),
  handler: async (ctx, args) => {
    const sportId = await basketballSportId(ctx);
    const byId = new Map<string, Doc<"teams">[]>();
    const rows = await ctx.db
      .query("teams")
      .withIndex("by_espn_college_basketball_team_id", (q) => q.gt("externalIds.espnCollegeBasketballTeamId", ""))
      .take(SCHOOL_READ_LIMIT);
    for (const row of rows) {
      const id = row.externalIds?.espnCollegeBasketballTeamId;
      if (id === undefined || row.sportId !== sportId) continue;
      byId.set(id, [...(byId.get(id) ?? []), row]);
    }
    return [...byId].flatMap(([code, eras]) => {
      if (teamsActiveInYear(eras, args.season).length === 0) return [];
      const d = detectNflTeam(
        code,
        args.season,
        eras.map((t) => ({ id: t._id, ...(t.yearsActive ? { yearsActive: t.yearsActive } : {}) })),
      );
      return d.state === "present" ? [{ code, teamId: d.eraId }] : [];
    });
  },
});

// ---------------------------------------------------------------------------
// What the fetch decides new ids from
// ---------------------------------------------------------------------------

/** Of these athlete ids, the ones no NB player holds and no open question is about. */
export const newAthleteIds = internalQuery({
  args: { league: collegeLeagueValidator, athleteIds: v.array(v.string()) },
  returns: v.array(v.string()),
  handler: async (ctx, args) => {
    const slot = COLLEGE_LEAGUE_FACTS[args.league].rosterSlot;
    const unheld: string[] = [];
    for (const id of args.athleteIds) {
      if ((await playerIdsBySourceId(ctx, slot, id)).length === 0) unheld.push(id);
    }
    const asked = await openSourceIdentityKeys(ctx, slot, unheld);
    return unheld.filter((id) => !asked.has(id));
  },
});

/** A player as `league` reads him: his ids in its college slot, his college stints, his career in its pro league. */
function playerFacts(
  player: Doc<"players">,
  ids: PlayerSourceIdMap,
  career: Awaited<ReturnType<typeof readBasketballCareer>>,
  league: CollegeBasketballLeague,
): NamesakeFacts {
  const { rosterSlot, proLeague } = COLLEGE_LEAGUE_FACTS[league];
  const idsIn = (slot: typeof rosterSlot) => [ids[slot] ?? []].flat();
  const proIds = idsIn(LEAGUE_FACTS[proLeague].rosterSlot);
  const pro = career.pro[proLeague];
  return {
    playerId: player._id,
    name: player.name,
    nameNormalized: player.nameNormalized,
    ...(player.aliases ? { aliases: player.aliases } : {}),
    ...(player.birthDate !== undefined ? { birthDate: player.birthDate } : {}),
    ...(player.birthYear !== undefined ? { birthYear: player.birthYear } : {}),
    collegeIds: idsIn(rosterSlot),
    collegeStints: career.collegeStints,
    ...(pro || proIds.length > 0 ? { pro: { athleteIds: proIds, ...pro } } : {}),
  };
}

/** The players whose name agrees and who hold one of `athleteIds` in the slots of the gender `league` is not. */
async function playersOfSameId(
  ctx: QueryCtx | MutationCtx,
  league: CollegeBasketballLeague,
  sportId: Id<"selectorOptions">,
  athleteIds: ReadonlyArray<string>,
  name: string,
): Promise<Doc<"players">[]> {
  const other = COLLEGE_LEAGUE_FACTS[otherCollegeLeague(league)];
  const found = new Map<Id<"players">, Doc<"players">>();
  for (const id of athleteIds) {
    for (const slot of [other.rosterSlot, LEAGUE_FACTS[other.proLeague].rosterSlot]) {
      for (const playerId of await playerIdsBySourceId(ctx, slot, id)) {
        const player = found.has(playerId) ? null : await ctx.db.get(playerId);
        if (player && namesAgree(name, player) && (await playerBelongsToSport(ctx, player, sportId))) {
          found.set(playerId, player);
        }
      }
    }
  }
  return [...found.values()];
}

/**
 * Of these new ids, the ones NB holds in the other gender's college or pro slot
 * on a player of the same name, with what the rule reads of him as that gender's
 * league does. An id held under another name is not listed: the two files share
 * thousands of ids between strangers.
 */
export const sameIdPlayers = internalQuery({
  args: {
    league: collegeLeagueValidator,
    people: v.array(v.object({ athleteId: v.string(), name: v.string() })),
  },
  returns: v.array(v.object({ athleteId: v.string(), players: v.array(namesakeFactsValidator) })),
  handler: async (ctx, args) => {
    const sportId = await basketballSportId(ctx);
    const caches: StintFactCaches = { teams: new Map(), leagueLevels: new Map() };
    const out = [];
    for (const { athleteId, name } of args.people) {
      const players: NamesakeFacts[] = [];
      for (const player of await playersOfSameId(ctx, args.league, sportId, [athleteId], name)) {
        const career = await readBasketballCareer(ctx, player, sportId, caches);
        players.push(playerFacts(player, await sourceIdsOfPlayer(ctx, player._id), career, otherCollegeLeague(args.league)));
      }
      if (players.length > 0) out.push({ athleteId, players });
    }
    return out;
  },
});

/**
 * The NB players each name could be, with what the same-player rule reads of
 * them (D6). A player of the other gender is left out first (D7): he has played
 * in that pro league, or holds an athlete id in her college or pro slot and none
 * in his own. One holding ids of both is in both files (`bothFiles.ts`).
 */
export const namesakeFacts = internalQuery({
  args: { league: collegeLeagueValidator, names: v.array(v.string()) },
  returns: v.array(
    v.object({ name: v.string(), overflow: v.boolean(), namesakes: v.array(namesakeFactsValidator) }),
  ),
  handler: async (ctx, args) => {
    const sportId = await basketballSportId(ctx);
    const mine = COLLEGE_LEAGUE_FACTS[args.league];
    const other = COLLEGE_LEAGUE_FACTS[otherCollegeLeague(args.league)];
    const caches: StintFactCaches = { teams: new Map(), leagueLevels: new Map() };
    const out = [];
    for (const name of args.names) {
      const read = await namesakesForAutoLink(ctx, normalizePlayerName(name), sportId);
      const namesakes: NamesakeFacts[] = [];
      for (const player of read.players) {
        const ids = await sourceIdsOfPlayer(ctx, player._id);
        const career = await readBasketballCareer(ctx, player, sportId, caches);
        const holdsIdOf = (f: typeof mine) =>
          ids[f.rosterSlot] !== undefined || ids[LEAGUE_FACTS[f.proLeague].rosterSlot] !== undefined;
        if (career.pro[other.proLeague] !== undefined || (holdsIdOf(other) && !holdsIdOf(mine))) continue;
        namesakes.push(playerFacts(player, ids, career, args.league));
      }
      out.push({ name, overflow: read.overflow, namesakes });
    }
    return out;
  },
});

// ---------------------------------------------------------------------------
// Rosters
// ---------------------------------------------------------------------------

const rosterRowValidator = v.object({
  athleteId: v.string(),
  name: v.string(),
  birthDate: v.optional(v.string()),
  decision: v.optional(collegeRowDecisionValidator),
  /** More new ids of the same person (`decideNewIds`). */
  alsoIds: v.optional(v.array(v.string())),
});

/**
 * One school's roster rows for the season: `applyCollegeRows` over the league's
 * description. A row's `alsoIds` are then attached, in the same transaction, to
 * the player holding the row's own id. Where nobody does (the row became a
 * question, or a pro got the season only) they are not attached either.
 *
 * A row to be created is first looked up in the other gender's slots: a person
 * new in both files tonight was decided before either was written, and the first
 * of the two has made the player by now. The decision has already ruled out two
 * people who can't be one.
 */
export const applyRoster = internalMutation({
  args: {
    plan: v.boolean(),
    league: collegeLeagueValidator,
    /** The file's label, written as `{L-1, L}`. */
    season: v.number(),
    teamId: v.id("teams"),
    /** The ESPN team id of `teamId`. */
    teamCode: v.string(),
    /** True for a school on the league's D1 list: a person nobody holds is created. */
    creates: v.boolean(),
    loadStartedAt: v.number(),
    rows: v.array(rosterRowValidator),
    plannedKeys: v.optional(v.array(v.string())),
    plannedAdoptedKeys: v.optional(v.array(v.string())),
    plannedAskedKeys: v.optional(v.array(v.string())),
    nightShared: v.optional(v.array(v.id("players"))),
  },
  returns: footballChunkResultValidator,
  handler: async (ctx, args) =>
    planOrApply(args.plan, async () => {
      const slot = COLLEGE_LEAGUE_FACTS[args.league].rosterSlot;
      const sportId = await basketballSportId(ctx);
      const rows = [];
      for (const { athleteId, name, birthDate, decision, alsoIds = [] } of args.rows) {
        const [same, ...more] =
          decision?.kind === "create"
            ? await playersOfSameId(ctx, args.league, sportId, [athleteId, ...alsoIds], name)
            : [];
        rows.push({
          key: athleteId,
          name,
          birthDate,
          decision: same && more.length === 0 ? { kind: "linked" as const, playerId: same._id } : decision,
        });
      }
      const out = await applyCollegeRows(ctx, collegeBasketballRosterSource(args.league), {
        plan: args.plan,
        season: args.season,
        teamId: args.teamId,
        teamCode: args.teamCode,
        creates: args.creates,
        loadStartedAt: args.loadStartedAt,
        rows,
        plannedKeys: keysInSlot(slot, args.plannedKeys),
        plannedAskedKeys: keysInSlot(slot, args.plannedAskedKeys),
        nightShared: args.nightShared,
      });
      const counts: Counter = { ...out.counts };
      for (const row of args.plan ? [] : args.rows.slice(0, out.consumed)) {
        if (!row.alsoIds) continue;
        const [holder, ...more] = await playerIdsBySourceId(ctx, slot, row.athleteId);
        if (!holder || more.length > 0) continue;
        for (const id of row.alsoIds) {
          if ((await linkPlayerSourceId(ctx, holder, slot, id)) === "linked") bump(counts, "secondIdsLinked");
        }
      }
      return scopedResult(slot, { ...out, counts });
    }),
});

// ---------------------------------------------------------------------------
// Head coaches
// ---------------------------------------------------------------------------

/** One school's head coach for the season: `applyCoachRows` over the league's description (as `basketballSyncWrites.applyCoaches`). */
export const applyCoaches = internalMutation({
  args: {
    plan: v.boolean(),
    league: collegeLeagueValidator,
    season: v.number(),
    teamId: v.id("teams"),
    teamCode: v.string(),
    loadStartedAt: v.number(),
    entries: v.array(v.object({ coachId: v.string(), name: v.string() })),
    plannedKeys: v.optional(v.array(v.string())),
    plannedAskedKeys: v.optional(v.array(v.string())),
    /**
     * NEO-817: every id the source gave for this team tonight, as the adapter
     * returned the rows (it drops unnamed or unreadable ones first), sent by
     * the current night with each chunk. Absent (a history run) a changed id is
     * never swapped (`lib/newestId.ts`).
     */
    fetchedIds: v.optional(v.array(v.string())),
  },
  returns: footballChunkResultValidator,
  handler: async (ctx, args) =>
    planOrApply(args.plan, async () => {
      const slot = COLLEGE_LEAGUE_FACTS[args.league].coachSlot;
      const out = await applyCoachRows(ctx, collegeBasketballCoachSource(args.league), {
        plan: args.plan,
        season: args.season,
        teamId: args.teamId,
        teamCode: args.teamCode,
        loadStartedAt: args.loadStartedAt,
        entries: args.entries.map((e) => ({ key: e.coachId, name: e.name })),
        plannedKeys: keysInSlot(slot, args.plannedKeys),
        plannedAskedKeys: keysInSlot(slot, args.plannedAskedKeys),
        ...(args.fetchedIds !== undefined ? { fetchedIds: args.fetchedIds } : {}),
      });
      return scopedResult(slot, out);
    }),
});

// ---------------------------------------------------------------------------
// Lease and state (`basketballSyncState`, the college rows)
// ---------------------------------------------------------------------------

/**
 * Why the history's step that the lease names is over, when it neither handed
 * over nor ended its run: the platform killed it (out of memory, out of time).
 * `null` while it may be going, and for a lease that names none (the night's).
 * As `listingDrain.watchDrainRun`, read from the platform's own record of the
 * function, where only `failed` and `success` mean it is over.
 */
export async function deadStep(
  ctx: QueryCtx,
  lease: Doc<"basketballSyncState">["lease"],
): Promise<{ error: string } | null> {
  const state = lease?.stepId && (await ctx.db.system.get(lease.stepId))?.state;
  if (state?.kind === "failed") return { error: `The last step was stopped: ${state.error}` };
  return state?.kind === "success" ? { error: "The last step ended without handing over to the next." } : null;
}

/**
 * Take the college basketball lease, or refuse when a live one is held. The
 * night and both histories take this one; the pro night has its own. The lease
 * of a run whose step died is free at once. Every write of a run checks that
 * it holds the lease, so nothing left of the dead one can write beside the next.
 */
export const takeLease = internalMutation({
  args: { runId: v.string(), now: v.number() },
  returns: v.object({ ok: v.boolean() }),
  handler: async (ctx, args) => {
    const anchor = await basketballPassRow(ctx, COLLEGE_BASKETBALL_LEASE_PASS);
    if (anchor.lease && anchor.lease.expiresAt > args.now && !(await deadStep(ctx, anchor.lease))) return { ok: false };
    await ctx.db.patch(anchor._id, {
      lease: { runId: args.runId, expiresAt: args.now + BASKETBALL_SYNC_LEASE_MS },
    });
    return { ok: true };
  },
});

/** Extend the lease; false when this run no longer holds it (the chain stops). */
export const renewLease = internalMutation({
  args: { runId: v.string(), now: v.number() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const anchor = await basketballPassRow(ctx, COLLEGE_BASKETBALL_LEASE_PASS);
    if (anchor.lease?.runId !== args.runId) return false;
    await ctx.db.patch(anchor._id, {
      lease: { ...anchor.lease, expiresAt: args.now + BASKETBALL_SYNC_LEASE_MS },
    });
    return true;
  },
});

const passOutcomeValidator = v.object({
  outcome: v.union(v.literal("ok"), v.literal("partial"), v.literal("failed")),
  counts: v.record(v.string(), v.number()),
  error: v.optional(v.string()),
  detail: syncLastRunValidator.fields.detail,
  /** The label this pass's league read (absent: its label read failed). Stored as both years (see `state.ts`). */
  season: v.optional(v.number()),
});

/**
 * Record each pass's `lastRun` and release the lease (`basketballSyncWrites.finishRun`).
 * `lastSuccessStartedAt` moves only on a fully successful real run of that pass.
 */
export const finishRun = internalMutation({
  args: {
    runId: v.string(),
    startedAt: v.number(),
    finishedAt: v.number(),
    dryRun: v.boolean(),
    passes: v.object({
      mcbbRosters: passOutcomeValidator,
      wcbbRosters: passOutcomeValidator,
      mcbbCoaches: passOutcomeValidator,
      wcbbCoaches: passOutcomeValidator,
    }),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    for (const pass of COLLEGE_BASKETBALL_NIGHT_PASSES) {
      const row = await basketballPassRow(ctx, pass);
      const result = args.passes[pass];
      const c = result.counts as Partial<SyncCounts>;
      await ctx.db.patch(row._id, {
        lastRun: {
          startedAt: args.startedAt,
          finishedAt: args.finishedAt,
          outcome: result.outcome,
          counts: lastRunCounts({ ...emptyCounts(), ...c }),
          ...(result.error !== undefined ? { error: truncateSyncError(result.error) } : {}),
          ...(result.detail ? { detail: result.detail } : {}),
          ...(result.season !== undefined ? { season: result.season, sourceSeason: result.season } : {}),
        },
        ...(result.outcome === "ok" && !args.dryRun ? { lastSuccessStartedAt: args.startedAt } : {}),
        ...(pass === COLLEGE_BASKETBALL_LEASE_PASS && row.lease?.runId === args.runId ? { lease: undefined } : {}),
      });
    }
    return null;
  },
});

/** Ops: the pass rows, for the runbook's "reading lastRun". Internal only. */
export const readState = internalQuery({
  args: {},
  returns: v.array(
    v.object({
      pass: basketballSyncPassValidator,
      lastSuccessStartedAt: v.optional(v.number()),
      lastRun: v.optional(basketballLastRunValidator),
      leaseHeldUntil: v.optional(v.number()),
      /** The lease row only: a staged blob is on file (a run in flight, or an orphan the next run clears). */
      blobStaged: v.optional(v.boolean()),
    }),
  ),
  handler: async (ctx) => {
    const out = [];
    for (const pass of COLLEGE_BASKETBALL_NIGHT_PASSES) {
      const row = await ctx.db
        .query("basketballSyncState")
        .withIndex("by_pass", (q) => q.eq("pass", pass))
        .first();
      out.push({
        pass,
        ...(row?.lastSuccessStartedAt !== undefined ? { lastSuccessStartedAt: row.lastSuccessStartedAt } : {}),
        ...(row?.lastRun ? { lastRun: row.lastRun } : {}),
        ...(row?.lease ? { leaseHeldUntil: row.lease.expiresAt } : {}),
        ...(pass === COLLEGE_BASKETBALL_LEASE_PASS ? { blobStaged: row?.stagedBlob !== undefined } : {}),
      });
    }
    return out;
  },
});
