/**
 * NEO-834 (A4) - the nightly NBA and WNBA sync's database half: every read and
 * write the night makes, as internal mutations and queries the action
 * (`basketballSync.ts`) calls. The port of `footballSyncWrites.ts`: the action
 * fetches and decides what to ask; this file touches rows.
 *
 * ## One code path for the plan and the apply (BC1, as football)
 *
 * A plan chunk is the SAME function as an apply chunk (`planOrApply`): the
 * loader runs with its own `write: false` preview, everything else is behind
 * `if (write)`, and the one thing a plan writes, a suggestion upsert, is rolled
 * back by the plan's closing throw. The throw carries the chunk's answer under
 * the key football's `callChunk` reads (`footballSyncPlan`), so the night reuses
 * football's `writeChunks`.
 *
 * ## The flag
 *
 * Every apply mutation asserts `BASKETBALL_SYNC_ENABLED === "true"` itself. A
 * plan chunk needs no flag (a dry run runs on any deployment).
 *
 * ## Leagues
 *
 * Every ESPN basketball id is scoped to its league, so every mutation and query
 * here takes the league and reads that league's slots: a roster person by
 * `espnNbaAthleteId` / `espnWnbaAthleteId`, a head coach by `espnNbaCoachId` /
 * `espnWnbaCoachId`, a team by `teams.externalIds.espnNbaTeamId` /
 * `espnWnbaTeamId` routed to its era row by the stint year. The keys a plan
 * chunk carries to the next one (creates, questions, link targets) are scoped
 * by their slot, so a WNBA player 91 never reads as the NBA's.
 *
 * ## What is never done here
 *
 * No row is ever deleted, no team is ever created, and no status closes a stint
 * (a missing row closes nothing; hoopR and wehoop have no cut). ESPN never
 * overwrites NB data: a difference is a suggestion, source-labelled. A rerun is
 * 0 creates, 0 adds, 0 extends, 0 fills.
 */
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import {
  footballChunkResultValidator,
  FOOTBALL_DETECT_CHUNK,
  FOOTBALL_ROWS_PER_CALL,
  type FootballChunkResult,
} from "./footballSyncWrites";
import { BASKETBALL_SYNC_SPORT, basketballSportId } from "./lib/basketballSync/sportRow";
import {
  basketballLastRunValidator,
  basketballSyncPassValidator,
  type BasketballSyncPass,
} from "./lib/basketballSync/state";
import {
  BASKETBALL_COACH_SOURCE,
  keysInSlot,
  LEAGUE_FACTS,
  scopeKey,
  type BasketballLeague,
} from "./lib/basketballSync/leagues";
import { planBasketballPlayerLinks } from "./lib/basketballSync/identity";
import { planBasketballPerson } from "./lib/basketballSync/people";
import { COLLEGE_SLOT_OF, nameMatchMayLink } from "./lib/basketballSync/proCollegeMatch";
import { detectNflTeam } from "./lib/footballSync/teams";
import { teamsActiveInYear } from "../lib/teams/team-era";
import { lastRunCounts, emptyCounts, type SyncCounts } from "./lib/mlbSync/runCounts";
import { truncateSyncError } from "./lib/mlbSyncSuggestion";
import {
  applyCoachRows,
  applyRosterRows,
  type CoachSource,
  type RosterSource,
} from "./lib/sourceRosterWrites";
import { syncLastRunValidator } from "./lib/footballSync/state";

/** How long a run holds the lease; each step renews it (= FOOTBALL_SYNC_LEASE_MS). */
export const BASKETBALL_SYNC_LEASE_MS = 2 * 60 * 60 * 1000;

/** Rows per `applyRoster` call (= football's). */
export const BASKETBALL_ROWS_PER_CALL = FOOTBALL_ROWS_PER_CALL;
/** Team ids asked about per `detectTeams` query (= football's). */
export const BASKETBALL_DETECT_CHUNK = FOOTBALL_DETECT_CHUNK;

/** Era rows read per ESPN team id (a franchise has a handful). */
const TEAM_ERA_READ_LIMIT = 32;
/** Linked team rows read per league for the coach pass (30 clubs, a few era rows each). */
const LEAGUE_TEAM_READ_LIMIT = 1000;

export const basketballFlagOn = (): boolean => process.env.BASKETBALL_SYNC_ENABLED === "true";

/** What an apply mutation throws when the flag is off (a mutation reads the env fresh; an action keeps the one it started with). */
export const BASKETBALL_SYNC_OFF_MESSAGE = "The basketball sync is off (BASKETBALL_SYNC_ENABLED is not true).";

/** True when a caught error is that refusal, whether it arrives as the ConvexError itself or wrapped in an Error's message. */
export const isBasketballSyncOffRefusal = (e: unknown): boolean => {
  const text = e instanceof ConvexError ? (typeof e.data === "string" ? e.data : "") : e instanceof Error ? e.message : String(e);
  return text.includes(BASKETBALL_SYNC_OFF_MESSAGE);
};

const leagueValidator = v.union(v.literal("nba"), v.literal("wnba"));

// ---------------------------------------------------------------------------
// Shared
// ---------------------------------------------------------------------------

/** `footballSyncWrites.planOrApply`, under the basketball flag. */
async function planOrApply(
  plan: boolean,
  run: (write: boolean) => Promise<FootballChunkResult>,
): Promise<FootballChunkResult> {
  if (!plan && !basketballFlagOn()) {
    throw new ConvexError(BASKETBALL_SYNC_OFF_MESSAGE);
  }
  const out = await run(!plan);
  // The key football's `callChunk` unwraps, so `writeChunks` is shared as it is.
  if (plan) throw new ConvexError({ footballSyncPlan: out });
  return out;
}

/** A chunk's answer with the keys it names scoped by `slot` (see the file header). */
export function scopedResult(
  slot: Parameters<typeof scopeKey>[0],
  out: {
    counts: Record<string, number>;
    consumed: number;
    createdKeys?: string[];
    askedKeys?: string[];
    targets?: Array<{ playerId: Id<"players">; key: string }>;
  },
): FootballChunkResult {
  return {
    counts: out.counts,
    consumed: out.consumed,
    ...(out.createdKeys ? { createdKeys: out.createdKeys.map((k) => scopeKey(slot, k)) } : {}),
    ...(out.askedKeys ? { askedKeys: out.askedKeys.map((k) => scopeKey(slot, k)) } : {}),
    ...(out.targets ? { targets: out.targets.map((t) => ({ ...t, key: scopeKey(slot, t.key) })) } : {}),
  };
}

// ---------------------------------------------------------------------------
// The two descriptions the shared write paths run over (exported for the
// history runs, which write through the same paths)
// ---------------------------------------------------------------------------

/** A league's description for the shared roster path (`applyRosterRows`). */
export function basketballRosterSource(league: BasketballLeague): RosterSource {
  const f = LEAGUE_FACTS[league];
  return {
    sport: BASKETBALL_SYNC_SPORT,
    sportId: basketballSportId,
    syncSource: f.rosterSource,
    rosterSlot: f.rosterSlot,
    teamSlot: f.teamSlot,
    // NEO-835: a player keeps his ESPN id from college to the pros, so the row's
    // own id is also read in his gender's college slot. It is never written there:
    // a player who skipped college has no college id.
    bridgeSlots: [COLLEGE_SLOT_OF[league]],
    attachBridgeId: false,
    // NEO-835 (D7): a same-name player known to be of the other gender is nobody's match here.
    candidateDrop: league === "nba" ? "womensBasketball" : "mensBasketball",
    nameMatchMayLink: (ctx, sportId, row, playerId, season) =>
      nameMatchMayLink(ctx, league, sportId, row, playerId, season),
    planLinks: (results, nightShared) => planBasketballPlayerLinks(f.rosterSlot, results, nightShared),
    planPerson: planBasketballPerson(f.rosterSource),
  };
}

/** A league's description for the shared coach path (`applyCoachRows`). */
export function basketballCoachSource(league: BasketballLeague): CoachSource {
  const f = LEAGUE_FACTS[league];
  return {
    sport: BASKETBALL_SYNC_SPORT,
    sportId: basketballSportId,
    syncSource: BASKETBALL_COACH_SOURCE,
    coachSlot: f.coachSlot,
    planLinks: (results, nightShared) => planBasketballPlayerLinks(f.coachSlot, results, nightShared),
  };
}

// ---------------------------------------------------------------------------
// Teams (read by ESPN team id in the league's slot, routed by stint year)
// ---------------------------------------------------------------------------

const detectionValidator = v.object({
  /** The ESPN team id, in the league's slot. */
  code: v.string(),
  state: v.union(v.literal("present"), v.literal("unknown"), v.literal("ambiguous")),
  eraId: v.optional(v.id("teams")),
});

/** Every NB era row of this sport holding this ESPN team id in the league's slot. */
async function teamRowsById(
  ctx: QueryCtx | MutationCtx,
  sportId: Id<"selectorOptions">,
  league: BasketballLeague,
  id: string,
): Promise<Doc<"teams">[]> {
  const rows =
    league === "nba"
      ? await ctx.db
          .query("teams")
          .withIndex("by_espn_nba_team_id", (q) => q.eq("externalIds.espnNbaTeamId", id))
          .take(TEAM_ERA_READ_LIMIT)
      : await ctx.db
          .query("teams")
          .withIndex("by_espn_wnba_team_id", (q) => q.eq("externalIds.espnWnbaTeamId", id))
          .take(TEAM_ERA_READ_LIMIT);
  return rows.filter((r) => r.sportId === sportId);
}

function detect(id: string, season: number, rows: ReadonlyArray<Doc<"teams">>) {
  const d = detectNflTeam(
    id,
    season,
    rows.map((t) => ({ id: t._id, ...(t.yearsActive ? { yearsActive: t.yearsActive } : {}) })),
  );
  return { code: id, state: d.state, ...(d.state === "present" ? { eraId: d.eraId } : {}) };
}

/**
 * Which NB era row each ESPN team id means in the stint year `season` (read
 * only; football's D7 over the league's slot). An unknown or ambiguous id's
 * rows wait and the night lists it; nothing is created.
 */
export const detectTeams = internalQuery({
  args: { league: leagueValidator, codes: v.array(v.string()), season: v.number() },
  returns: v.array(detectionValidator),
  handler: async (ctx, args) => {
    const sportId = await basketballSportId(ctx);
    const out = [];
    for (const id of new Set(args.codes)) {
      out.push(detect(id, args.season, await teamRowsById(ctx, sportId, args.league, id)));
    }
    return out;
  },
});

/**
 * Every ESPN team id of the league that an NB team of this sport holds, each
 * detected in `season`: the teams the coach pass asks ESPN about. One id spans
 * a franchise's era rows, so the season picks the row. An id none of whose rows
 * is active in the season (a club that folded years ago, or began later) is left
 * out: it has nothing to wait for. An id with two or more covering rows still
 * comes back `ambiguous`.
 */
export const linkedTeams = internalQuery({
  args: { league: leagueValidator, season: v.number() },
  returns: v.array(detectionValidator),
  handler: async (ctx, args) => {
    const sportId = await basketballSportId(ctx);
    // An unlinked row has no value in the slot and sorts below every string, so
    // this range reads only the linked ones (never `.eq(slot, undefined)`).
    const rows =
      args.league === "nba"
        ? await ctx.db
            .query("teams")
            .withIndex("by_espn_nba_team_id", (q) => q.gt("externalIds.espnNbaTeamId", ""))
            .take(LEAGUE_TEAM_READ_LIMIT)
        : await ctx.db
            .query("teams")
            .withIndex("by_espn_wnba_team_id", (q) => q.gt("externalIds.espnWnbaTeamId", ""))
            .take(LEAGUE_TEAM_READ_LIMIT);
    const byId = new Map<string, Doc<"teams">[]>();
    for (const row of rows) {
      if (row.sportId !== sportId) continue;
      const id = args.league === "nba" ? row.externalIds?.espnNbaTeamId : row.externalIds?.espnWnbaTeamId;
      if (id === undefined) continue;
      const list = byId.get(id) ?? [];
      list.push(row);
      byId.set(id, list);
    }
    return [...byId.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .filter(([, list]) => teamsActiveInYear(list, args.season).length > 0)
      .map(([id, list]) => detect(id, args.season, list));
  },
});

// ---------------------------------------------------------------------------
// Rosters (D3-D6)
// ---------------------------------------------------------------------------

const rosterRowValidator = v.object({
  athleteId: v.string(),
  fullName: v.string(),
  birthDate: v.optional(v.string()),
});

/**
 * One team's roster rows for the stint year: `applyRosterRows` over the
 * league's description (football's steps 1-4; there is no step 5, no status
 * closes anything).
 *  1. what each person does to a career NB holds, found by his league's
 *     athlete-id slot, then (NEO-835) by the same id in his gender's college slot
 *     with the names agreeing;
 *  2. who he is: the loader's preview, the link rule, questions, the write. A
 *     player found by name alone who holds another college id is linked only on
 *     proof (`nameMatchMayLink`), else asked about;
 *  3. a season that continues a stint extends it;
 *  4. D6: a birth date that disagrees and a name NB does not know are
 *     questions for a person NB already held by id (NEO-989: no birth date
 *     question for a settled player, `lib/settledBirthDate.ts`).
 * `plannedKeys`, `plannedAdoptedKeys` and `plannedAskedKeys` are the night's
 * slot-scoped carry; only this league's athlete keys are read from them.
 */
export const applyRoster = internalMutation({
  args: {
    plan: v.boolean(),
    league: leagueValidator,
    /** The stint year, written as `{S, S}`. */
    season: v.number(),
    teamId: v.id("teams"),
    /** The ESPN team id of `teamId` in the league's slot (the person's team in the NEO-701 test). */
    teamCode: v.string(),
    loadStartedAt: v.number(),
    rows: v.array(rosterRowValidator),
    plannedKeys: v.optional(v.array(v.string())),
    plannedAdoptedKeys: v.optional(v.array(v.string())),
    plannedAskedKeys: v.optional(v.array(v.string())),
    nightShared: v.optional(v.array(v.id("players"))),
    /**
     * NEO-817: every id the source gave for this team tonight, as the adapter
     * returned the rows (it drops unnamed or unreadable ones first), sent by
     * the current night with each chunk. Absent (a history run) a changed id is
     * never swapped (`lib/newestId.ts`).
     */
    fetchedIds: v.optional(v.array(v.string())),
    /**
     * NEO-817: the ids among `fetchedIds` that share a normalised name with
     * another one of the team's (`tiedIdsOf`), sent with each chunk; none is
     * swapped in. Absent (a history run) nothing swaps at all.
     */
    tiedIds: v.optional(v.array(v.string())),
  },
  returns: footballChunkResultValidator,
  handler: async (ctx, args) =>
    planOrApply(args.plan, async () => {
      const slot = LEAGUE_FACTS[args.league].rosterSlot;
      const out = await applyRosterRows(ctx, basketballRosterSource(args.league), {
        plan: args.plan,
        season: args.season,
        teamId: args.teamId,
        teamCode: args.teamCode,
        loadStartedAt: args.loadStartedAt,
        rows: args.rows.map((r) => ({
          key: r.athleteId,
          fullName: r.fullName,
          birthDate: r.birthDate,
          bridgeId: r.athleteId,
        })),
        plannedKeys: keysInSlot(slot, args.plannedKeys),
        plannedAdoptedKeys: keysInSlot(slot, args.plannedAdoptedKeys),
        plannedAskedKeys: keysInSlot(slot, args.plannedAskedKeys),
        nightShared: args.nightShared,
        ...(args.fetchedIds !== undefined ? { fetchedIds: args.fetchedIds } : {}),
        ...(args.tiedIds !== undefined ? { tiedIds: args.tiedIds } : {}),
      });
      return scopedResult(slot, out);
    }),
});

// ---------------------------------------------------------------------------
// Head coaches (D17, D18)
// ---------------------------------------------------------------------------

const coachEntryValidator = v.object({
  coachId: v.string(),
  name: v.string(),
});

/**
 * One team's head coaches for the stint year (D17, D18): `applyCoachRows` over
 * the league's description. A coach is found by his league's coach-id slot; a
 * name candidate is always a question, never a link; a new stint goes through
 * the loader; a season that continues a manager stint extends it; nothing
 * closes a coach stint. ESPN's site roster carries no birth date, so none is
 * written or asked.
 */
export const applyCoaches = internalMutation({
  args: {
    plan: v.boolean(),
    league: leagueValidator,
    season: v.number(),
    teamId: v.id("teams"),
    /** The ESPN team id of `teamId` in the league's slot. */
    teamCode: v.string(),
    loadStartedAt: v.number(),
    entries: v.array(coachEntryValidator),
    plannedKeys: v.optional(v.array(v.string())),
    plannedAskedKeys: v.optional(v.array(v.string())),
    /**
     * NEO-817: every id the source gave for this team tonight, as the adapter
     * returned the rows (it drops unnamed or unreadable ones first), sent by
     * the current night with each chunk. Absent (a history run) a changed id is
     * never swapped (`lib/newestId.ts`).
     */
    fetchedIds: v.optional(v.array(v.string())),
    /**
     * NEO-817: the ids among `fetchedIds` that share a normalised name with
     * another one of the team's (`tiedIdsOf`), sent with each chunk; none is
     * swapped in. Absent (a history run) nothing swaps at all.
     */
    tiedIds: v.optional(v.array(v.string())),
  },
  returns: footballChunkResultValidator,
  handler: async (ctx, args) =>
    planOrApply(args.plan, async () => {
      const slot = LEAGUE_FACTS[args.league].coachSlot;
      const out = await applyCoachRows(ctx, basketballCoachSource(args.league), {
        plan: args.plan,
        season: args.season,
        teamId: args.teamId,
        teamCode: args.teamCode,
        loadStartedAt: args.loadStartedAt,
        entries: args.entries.map((e) => ({ key: e.coachId, name: e.name })),
        plannedKeys: keysInSlot(slot, args.plannedKeys),
        plannedAskedKeys: keysInSlot(slot, args.plannedAskedKeys),
        ...(args.fetchedIds !== undefined ? { fetchedIds: args.fetchedIds } : {}),
        ...(args.tiedIds !== undefined ? { tiedIds: args.tiedIds } : {}),
      });
      return scopedResult(slot, out);
    }),
});

// ---------------------------------------------------------------------------
// Lease and state (`basketballSyncState`)
// ---------------------------------------------------------------------------

/** The pass row that carries the run lease. */
export const BASKETBALL_LEASE_PASS: BasketballSyncPass = "nbaRosters";
/** The nightly's passes (each history has its own row). */
export const BASKETBALL_NIGHT_PASSES = ["nbaRosters", "wnbaRosters", "nbaCoaches", "wnbaCoaches"] as const;
export type BasketballNightPass = (typeof BASKETBALL_NIGHT_PASSES)[number];

export async function basketballPassRow(
  ctx: MutationCtx,
  pass: BasketballSyncPass,
): Promise<Doc<"basketballSyncState">> {
  const row = await ctx.db
    .query("basketballSyncState")
    .withIndex("by_pass", (q) => q.eq("pass", pass))
    .first();
  if (row) return row;
  const id = await ctx.db.insert("basketballSyncState", { pass });
  return (await ctx.db.get(id)) as Doc<"basketballSyncState">;
}

/**
 * Take the run lease, or refuse when a live one is held. The nightly and every
 * history run take this one lease, so a night that meets a running history is
 * refused.
 */
export const takeLease = internalMutation({
  args: { runId: v.string(), now: v.number() },
  returns: v.object({ ok: v.boolean() }),
  handler: async (ctx, args) => {
    const anchor = await basketballPassRow(ctx, BASKETBALL_LEASE_PASS);
    if (anchor.lease && anchor.lease.expiresAt > args.now) return { ok: false };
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
    const anchor = await basketballPassRow(ctx, BASKETBALL_LEASE_PASS);
    if (anchor.lease?.runId !== args.runId) return false;
    await ctx.db.patch(anchor._id, {
      lease: { runId: args.runId, expiresAt: args.now + BASKETBALL_SYNC_LEASE_MS },
    });
    return true;
  },
});

const passOutcomeValidator = v.object({
  outcome: v.union(v.literal("ok"), v.literal("partial"), v.literal("failed")),
  counts: v.record(v.string(), v.number()),
  error: v.optional(v.string()),
  detail: syncLastRunValidator.fields.detail,
  /** NB's stint year this pass read (absent: its season read failed or never ran). */
  season: v.optional(v.number()),
  /** The release file's own label for that year (the NBA's is the ending year). */
  sourceSeason: v.optional(v.number()),
});

/**
 * Record each pass's `lastRun` and release the lease (`footballSyncWrites.finishRun`).
 * `lastSuccessStartedAt` moves only on a fully successful real run of that pass,
 * so one league failing leaves the other's mark where it moved.
 */
export const finishRun = internalMutation({
  args: {
    runId: v.string(),
    startedAt: v.number(),
    finishedAt: v.number(),
    dryRun: v.boolean(),
    passes: v.object({
      nbaRosters: passOutcomeValidator,
      wnbaRosters: passOutcomeValidator,
      nbaCoaches: passOutcomeValidator,
      wnbaCoaches: passOutcomeValidator,
    }),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    for (const pass of BASKETBALL_NIGHT_PASSES) {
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
          ...(result.season !== undefined ? { season: result.season } : {}),
          ...(result.sourceSeason !== undefined ? { sourceSeason: result.sourceSeason } : {}),
        },
        ...(result.outcome === "ok" && !args.dryRun ? { lastSuccessStartedAt: args.startedAt } : {}),
        ...(pass === BASKETBALL_LEASE_PASS && row.lease?.runId === args.runId ? { lease: undefined } : {}),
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
    }),
  ),
  handler: async (ctx) => {
    const out = [];
    for (const pass of BASKETBALL_NIGHT_PASSES) {
      const row = await ctx.db
        .query("basketballSyncState")
        .withIndex("by_pass", (q) => q.eq("pass", pass))
        .first();
      out.push({
        pass,
        ...(row?.lastSuccessStartedAt !== undefined ? { lastSuccessStartedAt: row.lastSuccessStartedAt } : {}),
        ...(row?.lastRun ? { lastRun: row.lastRun } : {}),
        ...(row?.lease ? { leaseHeldUntil: row.lease.expiresAt } : {}),
      });
    }
    return out;
  },
});
