/**
 * NEO-1033 - the nightly CFL sync's database half: every read and write the
 * night makes, as internal mutations and queries the action (`cflSync.ts`)
 * calls. The port of `npbSyncWrites.ts`, writing through the shared roster path
 * (`applyRosterRows`, `lib/sourceRosterWrites.ts`) as `hockeySyncWrites.ts`
 * does.
 *
 * ## One code path for the plan and the apply (BC1, as hockey)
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
 * Every apply mutation asserts `CFL_SYNC_ENABLED === "true"` itself. A plan
 * chunk needs no flag (a dry run runs on any deployment).
 *
 * ## Ids
 *
 * A roster person is found by `cflPlayerId`, a club by
 * `teams.externalIds.cflTeamId` routed to its era row by the season.
 *
 * ## What is never done here
 *
 * No row is ever deleted or renamed, no team is ever created, and nothing ends
 * a stint (a player missing from the feed closes nothing). cfl.ca never
 * overwrites NB data: a difference is a suggestion, source-labelled. A rerun is
 * 0 creates, 0 adds, 0 extends, 0 fills.
 */
import { ConvexError, v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import {
  footballChunkResultValidator,
  FOOTBALL_ROWS_PER_CALL,
  type FootballChunkResult,
} from "./footballSyncWrites";
import { CFL_ROSTER_SLOT, planCflPlayerLinks } from "./lib/cflSync/identity";
import { planCflPerson } from "./lib/cflSync/people";
import { cflSyncPassValidator, type CflSyncPass } from "./lib/cflSync/state";
import { FOOTBALL_SYNC_SPORT, findFootballSportId, footballSportId } from "./lib/footballSync/sportRow";
import { syncLastRunValidator } from "./lib/footballSync/state";
import { detectNflTeam } from "./lib/footballSync/teams";
import { emptyCounts, lastRunCounts, type SyncCounts } from "./lib/mlbSync/runCounts";
import { truncateSyncError } from "./lib/mlbSyncSuggestion";
import { applyRosterRows, type RosterSource } from "./lib/sourceRosterWrites";

/** How long a run holds the lease; each step renews it (= NPB_SYNC_LEASE_MS). */
export const CFL_SYNC_LEASE_MS = 2 * 60 * 60 * 1000;
/** Rows per `applyRoster` call (= football's). */
export const CFL_ROWS_PER_CALL = FOOTBALL_ROWS_PER_CALL;

/** Era rows read per cfl.ca team id (a club spans NB's rows). */
const TEAM_ERA_READ_LIMIT = 8;

export const cflFlagOn = (): boolean => process.env.CFL_SYNC_ENABLED === "true";

/** `footballSyncWrites.planOrApply`, under the CFL flag. */
async function planOrApply(
  plan: boolean,
  run: (write: boolean) => Promise<FootballChunkResult>,
): Promise<FootballChunkResult> {
  if (!plan && !cflFlagOn()) {
    throw new ConvexError("The CFL sync is off (CFL_SYNC_ENABLED is not true).");
  }
  const out = await run(!plan);
  // The key football's `callChunk` unwraps, so `writeChunks` is shared as it is.
  if (plan) throw new ConvexError({ footballSyncPlan: out });
  return out;
}

/** cfl.ca's description for the shared roster path (`applyRosterRows`). */
export function cflRosterSource(): RosterSource {
  return {
    sport: FOOTBALL_SYNC_SPORT,
    sportId: footballSportId,
    syncSource: "cfl",
    rosterSlot: CFL_ROSTER_SLOT,
    teamSlot: "cflTeamId",
    // cfl.ca has one id for a person: no second source to bridge by.
    bridgeSlots: [],
    planLinks: planCflPlayerLinks,
    planPerson: planCflPerson,
  };
}

// ---------------------------------------------------------------------------
// Teams (read only)
// ---------------------------------------------------------------------------

/**
 * Which NB team row a cfl.ca team id means in `season` (read only). The id is
 * `teams.externalIds.cflTeamId`; it is not unique (a club's era rows each hold
 * it), so the season picks among them, exactly as the football night does.
 * Unknown or ambiguous: the club waits, nothing is created and nothing is
 * guessed. `cflTeamId` is a required string: every unlinked row sits under
 * `undefined` in the index.
 */
export const detectClubTeam = internalQuery({
  args: { cflTeamId: v.string(), season: v.number() },
  returns: v.object({
    state: v.union(v.literal("present"), v.literal("unknown"), v.literal("ambiguous")),
    eraId: v.optional(v.id("teams")),
  }),
  handler: async (ctx, args) => {
    const sportId = await findFootballSportId(ctx);
    if (sportId === null) return { state: "unknown" as const };
    const held = await ctx.db
      .query("teams")
      .withIndex("by_cfl_team_id", (q) => q.eq("externalIds.cflTeamId", args.cflTeamId))
      .take(TEAM_ERA_READ_LIMIT);
    const rows = held.filter((r) => r.sportId === sportId);
    const d = detectNflTeam(
      args.cflTeamId,
      args.season,
      rows.map((t) => ({ id: t._id, ...(t.yearsActive ? { yearsActive: t.yearsActive } : {}) })),
    );
    return { state: d.state, ...(d.state === "present" ? { eraId: d.eraId } : {}) };
  },
});

// ---------------------------------------------------------------------------
// Rosters
// ---------------------------------------------------------------------------

const rosterRowValidator = v.object({
  cflPlayerId: v.string(),
  fullName: v.string(),
  birthDate: v.optional(v.string()),
});

/**
 * One club's roster rows for the season: `applyRosterRows` over cfl.ca's
 * description.
 *  1. what each person does to a career NB holds, found by his cfl.ca id;
 *  2. who he is: the loader's preview (the NEO-701 fit in the CFL world, keyed
 *     on the club's id), the link rule, questions, then the write. A person
 *     nobody holds is CREATED with his stint, linked by his cfl.ca id;
 *  3. a season that continues a stint extends it;
 *  4. for a person NB already held by id, a birth date that disagrees and a
 *     name NB does not know are suggestions (NEO-989: no birth date question
 *     for a settled player, `lib/settledBirthDate.ts`).
 * There is no cut: a player missing from the feed closes nothing.
 */
export const applyRoster = internalMutation({
  args: {
    plan: v.boolean(),
    /** The stint year, written as `{S, S}`. */
    season: v.number(),
    teamId: v.id("teams"),
    /** The cfl.ca team id of `teamId` (the person's team in the NEO-701 test). */
    cflTeamId: v.string(),
    loadStartedAt: v.number(),
    rows: v.array(rosterRowValidator),
    plannedKeys: v.optional(v.array(v.string())),
    plannedAdoptedKeys: v.optional(v.array(v.string())),
    plannedAskedKeys: v.optional(v.array(v.string())),
    nightShared: v.optional(v.array(v.id("players"))),
    /**
     * NEO-817: every cfl.ca player id the club's answer held tonight, the rows
     * with over-long names included, sent with each chunk. Absent, the
     * newest-id rule never runs (`lib/newestId.ts`).
     */
    fetchedIds: v.optional(v.array(v.string())),
    /** NEO-817: the ids among `fetchedIds` that share a normalised name with another one of the club's; never swapped in. */
    tiedIds: v.optional(v.array(v.string())),
  },
  returns: footballChunkResultValidator,
  handler: async (ctx, args) =>
    planOrApply(args.plan, async () =>
      applyRosterRows(ctx, cflRosterSource(), {
        plan: args.plan,
        season: args.season,
        teamId: args.teamId,
        teamCode: args.cflTeamId,
        loadStartedAt: args.loadStartedAt,
        rows: args.rows.map((r) => ({ key: r.cflPlayerId, fullName: r.fullName, birthDate: r.birthDate })),
        plannedKeys: args.plannedKeys,
        plannedAdoptedKeys: args.plannedAdoptedKeys,
        plannedAskedKeys: args.plannedAskedKeys,
        nightShared: args.nightShared,
        ...(args.fetchedIds !== undefined ? { fetchedIds: args.fetchedIds } : {}),
        ...(args.tiedIds !== undefined ? { tiedIds: args.tiedIds } : {}),
      }),
    ),
});

// ---------------------------------------------------------------------------
// Lease and state (`cflSyncState`)
// ---------------------------------------------------------------------------

/** The one pass row; it carries the run lease. */
const LEASE_PASS: CflSyncPass = "cflRosters";

async function passRow(ctx: MutationCtx): Promise<Doc<"cflSyncState">> {
  const row = await ctx.db
    .query("cflSyncState")
    .withIndex("by_pass", (q) => q.eq("pass", LEASE_PASS))
    .first();
  if (row) return row;
  const id = await ctx.db.insert("cflSyncState", { pass: LEASE_PASS });
  return (await ctx.db.get(id)) as Doc<"cflSyncState">;
}

/** Take the run lease, or refuse when a live one is held. */
export const takeLease = internalMutation({
  args: { runId: v.string(), now: v.number() },
  returns: v.object({ ok: v.boolean() }),
  handler: async (ctx, args) => {
    const anchor = await passRow(ctx);
    if (anchor.lease && anchor.lease.expiresAt > args.now) return { ok: false };
    await ctx.db.patch(anchor._id, {
      lease: { runId: args.runId, expiresAt: args.now + CFL_SYNC_LEASE_MS },
    });
    return { ok: true };
  },
});

/** Extend the lease; false when this run no longer holds it (the chain stops). */
export const renewLease = internalMutation({
  args: { runId: v.string(), now: v.number() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const anchor = await passRow(ctx);
    if (anchor.lease?.runId !== args.runId) return false;
    await ctx.db.patch(anchor._id, {
      lease: { runId: args.runId, expiresAt: args.now + CFL_SYNC_LEASE_MS },
    });
    return true;
  },
});

/**
 * Record the run's `lastRun` and release the lease (`npbSyncWrites.finishRun`).
 * `lastSuccessStartedAt` moves only on a fully successful real run.
 */
export const finishRun = internalMutation({
  args: {
    runId: v.string(),
    startedAt: v.number(),
    finishedAt: v.number(),
    dryRun: v.boolean(),
    /** The calendar year the night read (absent: no club was read). Remove Sync Links undoes it. */
    season: v.optional(v.number()),
    outcome: v.union(v.literal("ok"), v.literal("partial"), v.literal("failed")),
    counts: v.record(v.string(), v.number()),
    error: v.optional(v.string()),
    detail: syncLastRunValidator.fields.detail,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await passRow(ctx);
    const c = args.counts as Partial<SyncCounts>;
    await ctx.db.patch(row._id, {
      lastRun: {
        startedAt: args.startedAt,
        finishedAt: args.finishedAt,
        outcome: args.outcome,
        counts: lastRunCounts({ ...emptyCounts(), ...c }),
        ...(args.error !== undefined ? { error: truncateSyncError(args.error) } : {}),
        ...(args.detail ? { detail: args.detail } : {}),
        ...(args.season !== undefined ? { season: args.season } : {}),
      },
      ...(args.outcome === "ok" && !args.dryRun ? { lastSuccessStartedAt: args.startedAt } : {}),
      ...(row.lease?.runId === args.runId ? { lease: undefined } : {}),
    });
    return null;
  },
});

/** Ops: the pass row, for the runbook's "reading lastRun". Internal only. */
export const readState = internalQuery({
  args: {},
  returns: v.object({
    pass: cflSyncPassValidator,
    lastSuccessStartedAt: v.optional(v.number()),
    lastRun: v.optional(syncLastRunValidator),
    leaseHeldUntil: v.optional(v.number()),
  }),
  handler: async (ctx) => {
    const row = await ctx.db
      .query("cflSyncState")
      .withIndex("by_pass", (q) => q.eq("pass", LEASE_PASS))
      .first();
    return {
      pass: LEASE_PASS,
      ...(row?.lastSuccessStartedAt !== undefined ? { lastSuccessStartedAt: row.lastSuccessStartedAt } : {}),
      ...(row?.lastRun ? { lastRun: row.lastRun } : {}),
      ...(row?.lease ? { leaseHeldUntil: row.lease.expiresAt } : {}),
    };
  },
});
