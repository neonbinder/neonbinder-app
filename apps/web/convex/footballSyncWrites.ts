/**
 * NEO-771 (S5) — the nightly football sync's database half: every read and
 * write the night makes, as internal mutations and queries the action
 * (`footballSync.ts`) calls. The port of `mlbSyncWrites.ts`: the action fetches
 * and decides what to ask; this file touches rows.
 *
 * ## One code path for the plan and the apply (BC1, as MLB)
 *
 * A plan chunk is the SAME function as an apply chunk (`planOrApply`, ported
 * from `mlbSyncWrites.ts` 150-162): the loader runs with its own `write: false`
 * preview, everything else is behind `if (write)`, and the one thing a plan
 * writes, a suggestion upsert, is rolled back by the plan's closing throw
 * (`ConvexError({ footballSyncPlan })`).
 *
 * ## The flag
 *
 * Every apply mutation asserts `FOOTBALL_SYNC_ENABLED === "true"` itself. A plan
 * chunk needs no flag (a dry run runs on any deployment).
 *
 * ## What is never done here
 *
 * No row is ever deleted. nflverse never overwrites NB data: a difference is a
 * suggestion, source-labelled `syncSource: "nflverse"`. Every write is
 * id-keyed: a roster person by the `gsisId` slot, a coach by the
 * `nflverseCoach` slot, a team by `teams.externalIds.nflverseTeam` routed to
 * its era row by season. A rerun is 0 creates, 0 adds, 0 extends, 0 fills.
 */
import { ConvexError, v, type Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { assertBulkLoadArmed } from "./bulkLoad";
import {
  footballCoachHistoryValidator,
  footballSyncPassValidator,
  syncLastRunValidator,
  type FootballSyncPass,
} from "./lib/footballSync/state";
import { FOOTBALL_SYNC_SPORT, footballSportId } from "./lib/footballSync/sportRow";
import { detectNflTeam } from "./lib/footballSync/teams";
import { planCut } from "./lib/footballSync/stints";
import { planNflPerson, NFLVERSE_SOURCE } from "./lib/footballSync/people";
import { NFL_ROSTER_SLOT, planNflPlayerLinks } from "./lib/footballSync/identity";
import { lastRunCounts, emptyCounts, type SyncCounts } from "./lib/mlbSync/runCounts";
import { truncateSyncError } from "./lib/mlbSyncSuggestion";
import { isEspnAthleteId, isGsisId } from "./lib/sourceSlots";
import {
  applyCoachRows,
  applyRosterRows,
  type CoachSource,
  type RosterSource,
} from "./lib/sourceRosterWrites";
import { linkPlayerSourceId, playerIdsBySourceId, sourceIdsOfPlayer } from "./lib/playerSourceIds";
import { bump, type Counter } from "./mlbSyncWrites";
import { sortTeamYears } from "../lib/players/team-tenure";

/** How long a run holds the lease; each step renews it (= MLB_SYNC_LEASE_MS). */
export const FOOTBALL_SYNC_LEASE_MS = 2 * 60 * 60 * 1000;

/** Rows per `applyRoster` / `applyCoaches` call (= MLB's ROSTER_ROWS_PER_CALL). */
export const FOOTBALL_ROWS_PER_CALL = 25;
/** Team codes asked about per `detectTeams` query. */
export const FOOTBALL_DETECT_CHUNK = 50;
/** Rows per `attachEspnAthleteIds` call (the link pass). */
export const ESPN_ATTACH_PER_CALL = 100;

const TEAM_ERA_READ_LIMIT = 32;

export const footballFlagOn = (): boolean => process.env.FOOTBALL_SYNC_ENABLED === "true";

// ---------------------------------------------------------------------------
// Shared
// ---------------------------------------------------------------------------

/** A chunk's answer: `mlbSyncWrites.chunkResultValidator` keyed by source text (gsis id, coach key). */
export const footballChunkResultValidator = v.object({
  counts: v.record(v.string(), v.number()),
  consumed: v.number(),
  /** A plan only: the people it would create, so a later plan chunk does not count them twice. */
  createdKeys: v.optional(v.array(v.string())),
  /** A plan only: the people it would ask an operator about (their question is stored in the apply). */
  askedKeys: v.optional(v.array(v.string())),
  /** A plan only: the NB players its people would be newly linked to (A2). */
  targets: v.optional(v.array(v.object({ playerId: v.id("players"), key: v.string() }))),
});
export type FootballChunkResult = Infer<typeof footballChunkResultValidator>;

/** `mlbSyncWrites.planOrApply`, under the football flag. */
async function planOrApply(
  plan: boolean,
  run: (write: boolean) => Promise<FootballChunkResult>,
): Promise<FootballChunkResult> {
  if (!plan && !footballFlagOn()) {
    throw new ConvexError("The football sync is off (FOOTBALL_SYNC_ENABLED is not true).");
  }
  const out = await run(!plan);
  if (plan) throw new ConvexError({ footballSyncPlan: out });
  return out;
}

/**
 * NEO-834 (A2): both moved to `lib/sourceRosterWrites.ts` with the roster and
 * coach paths that read them; re-exported here because the college and NPB
 * nights import them from this module.
 */
export { namesAgree, sourceIdentityFacts } from "./lib/sourceRosterWrites";

// ---------------------------------------------------------------------------
// Teams (read by nflverse code, routed by season)
// ---------------------------------------------------------------------------

const detectionValidator = v.object({
  code: v.string(),
  state: v.union(v.literal("present"), v.literal("unknown"), v.literal("ambiguous")),
  eraId: v.optional(v.id("teams")),
});

/** Every NB era row of this sport holding this nflverse code. */
async function teamRowsByCode(
  ctx: QueryCtx | MutationCtx,
  sportId: Id<"selectorOptions">,
  code: string,
): Promise<Doc<"teams">[]> {
  const rows = await ctx.db
    .query("teams")
    .withIndex("by_nflverse_team", (q) => q.eq("externalIds.nflverseTeam", code))
    .take(TEAM_ERA_READ_LIMIT);
  return rows.filter((r) => r.sportId === sportId);
}

/**
 * D7 — which NB era row each nflverse code means in `season` (read only). An
 * unknown or ambiguous code's rows wait; the night lists it (coordinator
 * ruling 1(b)), and nothing is created.
 */
export const detectTeams = internalQuery({
  args: { codes: v.array(v.string()), season: v.number() },
  returns: v.array(detectionValidator),
  handler: async (ctx, args) => {
    const sportId = await footballSportId(ctx);
    const out = [];
    for (const code of new Set(args.codes)) {
      const rows = await teamRowsByCode(ctx, sportId, code);
      const d = detectNflTeam(
        code,
        args.season,
        rows.map((t) => ({ id: t._id, ...(t.yearsActive ? { yearsActive: t.yearsActive } : {}) })),
      );
      out.push({ code, state: d.state, ...(d.state === "present" ? { eraId: d.eraId } : {}) });
    }
    return out;
  },
});

// ---------------------------------------------------------------------------
// Rosters (D3-D6)
// ---------------------------------------------------------------------------

const rosterRowValidator = v.object({
  gsisId: v.string(),
  fullName: v.string(),
  birthDate: v.optional(v.string()),
  espnId: v.optional(v.string()),
});

/** Football's description for the shared roster path (`applyRosterRows`). */
const FOOTBALL_ROSTER_SOURCE: RosterSource = {
  sport: FOOTBALL_SYNC_SPORT,
  sportId: footballSportId,
  syncSource: NFLVERSE_SOURCE,
  rosterSlot: NFL_ROSTER_SLOT,
  teamSlot: "nflverseTeam",
  // D5's id bridge: ESPN's id, then (NEO-772) CFBD's, which is ESPN's.
  bridgeSlots: ["espnAthleteId", "cfbdAthleteId"],
  planLinks: (results, nightShared) => planNflPlayerLinks(results, nightShared),
  planPerson: planNflPerson,
};

/**
 * One team's roster rows for the season, plus its CUT rows. Steps 1-4 are
 * `lib/sourceRosterWrites.applyRosterRows` (the port of
 * `mlbSyncWrites.applyRoster` 1090-1245 over `identifyAndLoad` 841-1088 with
 * kind `roster`), run over football's description:
 *  1. what each person does to a career NB holds, found by his `gsisId` slot;
 *     D5's id bridge from nflverse's `espn_id`;
 *  2. who he is: the loader's preview, the link rule, questions, the write;
 *     the nflverse `espn_id` is attached to the player as a link (D2);
 *  3. a season that continues a stint extends it;
 *  4. D6: a birth date that disagrees and a name NB does not know are
 *     questions for a person NB already held by gsis id (NEO-989: no birth date
 *     question for a settled player, `lib/settledBirthDate.ts`);
 * and step 5, football's own:
 *  5. D4: a CUT row ends an OPEN stint of that player on this team at S.
 */
export const applyRoster = internalMutation({
  args: {
    plan: v.boolean(),
    season: v.number(),
    teamId: v.id("teams"),
    /** The nflverse code of `teamId` (the person's team in the NEO-701 test). */
    teamCode: v.string(),
    loadStartedAt: v.number(),
    rows: v.array(rosterRowValidator),
    /** gsis ids of this team's CUT rows (sent with the first chunk only). */
    cuts: v.array(v.string()),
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
    planOrApply(args.plan, async (write) => {
      const { season, teamId } = args;
      // Steps 1-4.
      const out = await applyRosterRows(ctx, FOOTBALL_ROSTER_SOURCE, {
        plan: args.plan,
        season,
        teamId,
        teamCode: args.teamCode,
        loadStartedAt: args.loadStartedAt,
        rows: args.rows.map((r) => ({
          key: r.gsisId,
          fullName: r.fullName,
          birthDate: r.birthDate,
          bridgeId: r.espnId,
        })),
        plannedKeys: args.plannedKeys,
        plannedAdoptedKeys: args.plannedAdoptedKeys,
        plannedAskedKeys: args.plannedAskedKeys,
        nightShared: args.nightShared,
        ...(args.fetchedIds !== undefined ? { fetchedIds: args.fetchedIds } : {}),
        ...(args.tiedIds !== undefined ? { tiedIds: args.tiedIds } : {}),
      });

      // 5. D4: a CUT ends an OPEN playing stint on this team at S (BC2).
      for (const gsisId of args.cuts) {
        const holders = await playerIdsBySourceId(ctx, NFL_ROSTER_SLOT, gsisId);
        if (holders.length !== 1) continue;
        const player = await ctx.db.get(holders[0]);
        if (!player) continue;
        const ends = planCut(player.teamYears ?? [], { teamId, season });
        if (ends.length === 0) continue;
        bump(out.counts, "stintsEnded", ends.length);
        if (write) {
          const career = (player.teamYears ?? []).map((s) => ({ ...s }));
          for (const e of ends) career[e.index] = { ...career[e.index], toYear: e.toYear };
          await ctx.db.patch(player._id, { teamYears: sortTeamYears(career), lastUpdated: Date.now() });
        }
      }

      return out;
    }),
});

// ---------------------------------------------------------------------------
// Head coaches (D17, D18)
// ---------------------------------------------------------------------------

const coachEntryValidator = v.object({
  coach: v.string(),
  firstWeek: v.number(),
  lastWeek: v.number(),
  games: v.number(),
});

/** Football's description for the shared coach path (`applyCoachRows`). */
const FOOTBALL_COACH_SOURCE: CoachSource = {
  sport: FOOTBALL_SYNC_SPORT,
  sportId: footballSportId,
  syncSource: NFLVERSE_SOURCE,
  coachSlot: "nflverseCoach",
  planLinks: (results, nightShared) => planNflPlayerLinks(results, nightShared),
};

/**
 * One team's head coaches for the season (D17, D18): `applyCoachRows` over
 * football's description. A coach's nflverse key is also his name. Each coach
 * is decided by `decideCoachIdentity`, his stint is production's manager
 * stint, and nothing closes a coach stint.
 */
export const applyCoaches = internalMutation({
  args: {
    plan: v.boolean(),
    season: v.number(),
    teamId: v.id("teams"),
    /** The nflverse code of `teamId`. */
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
    planOrApply(args.plan, () =>
      applyCoachRows(ctx, FOOTBALL_COACH_SOURCE, {
        plan: args.plan,
        season: args.season,
        teamId: args.teamId,
        teamCode: args.teamCode,
        loadStartedAt: args.loadStartedAt,
        entries: args.entries.map((e) => ({
          key: e.coach,
          name: e.coach,
          firstWeek: e.firstWeek,
          lastWeek: e.lastWeek,
          games: e.games,
        })),
        plannedKeys: args.plannedKeys,
        plannedAskedKeys: args.plannedAskedKeys,
        ...(args.fetchedIds !== undefined ? { fetchedIds: args.fetchedIds } : {}),
        ...(args.tiedIds !== undefined ? { tiedIds: args.tiedIds } : {}),
      }),
    ),
});

// ---------------------------------------------------------------------------
// The link pass (D9): ESPN ids beside the gsis link
// ---------------------------------------------------------------------------

/**
 * D9 / S2 ruling — after the link pass has linked players by `gsisId` through
 * the armed loader (`bulkLoad.upsertPlayers` with `sourceId`), the same
 * nflverse row's `espn_id` is attached directly to the player holding that
 * gsis id. A link only: never a match key at night, never overwritten, never
 * stolen. A pair whose gsis id is not gsis-shaped (players.csv carries ESB ids
 * in that column for older players) or whose ESPN id fails its guard is
 * skipped and counted. Armed like the loader: `confirm: "BULK_LOAD"` plus
 * `ALLOW_BULK_LOAD=true`; `dryRun` counts and writes nothing.
 */
export const attachEspnAthleteIds = internalMutation({
  args: {
    confirm: v.string(),
    dryRun: v.optional(v.boolean()),
    pairs: v.array(v.object({ gsisId: v.string(), espnId: v.string() })),
  },
  returns: v.record(v.string(), v.number()),
  handler: async (ctx, args) => {
    if (args.dryRun === true) {
      if (args.confirm !== "BULK_LOAD") throw new ConvexError('The ESPN attach requires confirm: "BULK_LOAD".');
    } else {
      assertBulkLoadArmed(args.confirm);
    }
    if (args.pairs.length > ESPN_ATTACH_PER_CALL) {
      throw new ConvexError(`At most ${ESPN_ATTACH_PER_CALL} pairs per call.`);
    }
    const counts: Counter = {};
    for (const pair of args.pairs) {
      if (!isGsisId(pair.gsisId)) {
        bump(counts, "skippedNotGsis");
        continue;
      }
      if (!isEspnAthleteId(pair.espnId)) {
        bump(counts, "skippedBadEspn");
        continue;
      }
      const holders = await playerIdsBySourceId(ctx, "gsisId", pair.gsisId);
      if (holders.length !== 1) {
        bump(counts, holders.length === 0 ? "noGsisHolder" : "gsisHeldTwice");
        continue;
      }
      if (args.dryRun === true) {
        const held = (await sourceIdsOfPlayer(ctx, holders[0])).espnAthleteId;
        const others = await playerIdsBySourceId(ctx, "espnAthleteId", pair.espnId);
        bump(
          counts,
          held === pair.espnId
            ? "alreadyLinked"
            : held !== undefined
              ? "playerHoldsOther"
              : others.length > 0
                ? "heldByOther"
                : "linked",
        );
        continue;
      }
      bump(counts, await linkPlayerSourceId(ctx, holders[0], "espnAthleteId", pair.espnId));
    }
    return counts;
  },
});

// ---------------------------------------------------------------------------
// Lease and state (`footballSyncState`)
// ---------------------------------------------------------------------------

/** The pass row that carries the run lease. */
const LEASE_PASS: FootballSyncPass = "nflRosters";
/** The nightly's passes (the history has its own row). */
export const FOOTBALL_NIGHT_PASSES = ["nflRosters", "nflCoaches"] as const;
export type FootballNightPass = (typeof FOOTBALL_NIGHT_PASSES)[number];

async function passRow(
  ctx: MutationCtx,
  pass: FootballSyncPass,
): Promise<Doc<"footballSyncState">> {
  const row = await ctx.db
    .query("footballSyncState")
    .withIndex("by_pass", (q) => q.eq("pass", pass))
    .first();
  if (row) return row;
  const id = await ctx.db.insert("footballSyncState", { pass });
  return (await ctx.db.get(id)) as Doc<"footballSyncState">;
}

/** Take the run lease, or refuse when a live one is held. */
export const takeLease = internalMutation({
  args: { runId: v.string(), now: v.number() },
  returns: v.object({ ok: v.boolean() }),
  handler: async (ctx, args) => {
    const anchor = await passRow(ctx, LEASE_PASS);
    if (anchor.lease && anchor.lease.expiresAt > args.now) return { ok: false };
    await ctx.db.patch(anchor._id, {
      lease: { runId: args.runId, expiresAt: args.now + FOOTBALL_SYNC_LEASE_MS },
    });
    return { ok: true };
  },
});

/** Extend the lease; false when this run no longer holds it (the chain stops). */
export const renewLease = internalMutation({
  args: { runId: v.string(), now: v.number() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const anchor = await passRow(ctx, LEASE_PASS);
    if (anchor.lease?.runId !== args.runId) return false;
    await ctx.db.patch(anchor._id, {
      lease: { runId: args.runId, expiresAt: args.now + FOOTBALL_SYNC_LEASE_MS },
    });
    return true;
  },
});

const passOutcomeValidator = v.object({
  outcome: v.union(v.literal("ok"), v.literal("partial"), v.literal("failed")),
  counts: v.record(v.string(), v.number()),
  error: v.optional(v.string()),
  detail: syncLastRunValidator.fields.detail,
});

/**
 * Record each pass's `lastRun` and release the lease (`mlbSyncWrites.finishRun`).
 * `lastSuccessStartedAt` moves only on a fully successful real run.
 */
export const finishRun = internalMutation({
  args: {
    runId: v.string(),
    startedAt: v.number(),
    finishedAt: v.number(),
    dryRun: v.boolean(),
    /** The season the night read (absent: the read failed). */
    season: v.optional(v.number()),
    passes: v.object({ nflRosters: passOutcomeValidator, nflCoaches: passOutcomeValidator }),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    for (const pass of FOOTBALL_NIGHT_PASSES) {
      const row = await passRow(ctx, pass);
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
          ...(args.season !== undefined ? { season: args.season } : {}),
        },
        ...(result.outcome === "ok" && !args.dryRun ? { lastSuccessStartedAt: args.startedAt } : {}),
        ...(pass === LEASE_PASS && row.lease?.runId === args.runId ? { lease: undefined } : {}),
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
      pass: footballSyncPassValidator,
      lastSuccessStartedAt: v.optional(v.number()),
      lastRun: v.optional(syncLastRunValidator),
      leaseHeldUntil: v.optional(v.number()),
    }),
  ),
  handler: async (ctx) => {
    const out = [];
    for (const pass of FOOTBALL_NIGHT_PASSES) {
      const row = await ctx.db
        .query("footballSyncState")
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

/**
 * D18 — the coach history run's record (`mlbSyncWrites.recordHistory`).
 * Written on the `nflCoachHistory` row after every season and at the end; it
 * never touches the nightly's rows. `release` frees the run lease. Returns
 * false, writing nothing, when this run no longer holds the lease.
 */
export const recordCoachHistory = internalMutation({
  args: {
    runId: v.string(),
    history: footballCoachHistoryValidator,
    lastRun: v.optional(syncLastRunValidator),
    release: v.boolean(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const anchor = await passRow(ctx, LEASE_PASS);
    if (anchor.lease?.runId !== args.runId) return false;
    const row = await passRow(ctx, "nflCoachHistory");
    await ctx.db.patch(row._id, {
      coachHistory: args.history,
      ...(args.lastRun ? { lastRun: args.lastRun } : {}),
    });
    if (args.release) await ctx.db.patch(anchor._id, { lease: undefined });
    return true;
  },
});

/** Ops: the coach history run's record, for the runbook. Internal only. */
export const readCoachHistory = internalQuery({
  args: {},
  returns: v.union(
    v.null(),
    v.object({
      lastRun: v.optional(syncLastRunValidator),
      history: v.optional(footballCoachHistoryValidator),
      leaseHeldUntil: v.optional(v.number()),
    }),
  ),
  handler: async (ctx) => {
    const row = await ctx.db
      .query("footballSyncState")
      .withIndex("by_pass", (q) => q.eq("pass", "nflCoachHistory"))
      .first();
    const anchor = await ctx.db
      .query("footballSyncState")
      .withIndex("by_pass", (q) => q.eq("pass", LEASE_PASS))
      .first();
    if (!row) return null;
    return {
      ...(row.lastRun ? { lastRun: row.lastRun } : {}),
      ...(row.coachHistory ? { history: row.coachHistory } : {}),
      ...(anchor?.lease ? { leaseHeldUntil: anchor.lease.expiresAt } : {}),
    };
  },
});
