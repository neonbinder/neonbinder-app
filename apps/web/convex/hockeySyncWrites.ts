/**
 * NEO-907 (H6) - the nightly NHL sync's database half: every read and write the
 * night makes, as internal mutations and queries the action (`hockeySync.ts`)
 * calls. The port of `basketballSyncWrites.ts`: the action fetches and decides
 * what to ask; this file touches rows.
 *
 * ## One code path for the plan and the apply (BC1, as basketball)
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
 * Every apply mutation asserts `HOCKEY_SYNC_ENABLED === "true"` itself. A plan
 * chunk needs no flag (a dry run runs on any deployment).
 *
 * ## Ids
 *
 * A roster person and a draftee are found by `nhlPlayerId`, a head coach by
 * `nhlCoachId` (and, through the id bridge, by the `nhlPlayerId` his record
 * carries), a team by `teams.externalIds.nhlTeamId` routed to its era row by the
 * stint year. The keys a plan chunk carries to the next one (creates, questions,
 * link targets) are scoped by their slot, so a coach id 5 never reads as a
 * player's.
 *
 * ## What is never done here
 *
 * No row is ever deleted, no team is ever created, and nothing closes a stint
 * (a missing row is not a release; the file lists only games played). The NHL
 * never overwrites NB data: a difference is a suggestion, source-labelled. A
 * rerun is 0 creates, 0 adds, 0 extends, 0 fills.
 */
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
} from "./_generated/server";
import {
  footballChunkResultValidator,
  FOOTBALL_DETECT_CHUNK,
  FOOTBALL_ROWS_PER_CALL,
  type FootballChunkResult,
} from "./footballSyncWrites";
import { keysInSlot, scopeKey } from "./lib/basketballSync/leagues";
import { decideNhlCoachBridge, NHL_COACH_SLOT, NHL_PLAYER_SLOT, planHockeyPlayerLinks } from "./lib/hockeySync/identity";
import { planHockeyPerson } from "./lib/hockeySync/people";
import { HOCKEY_SYNC_SPORT, hockeySportId } from "./lib/hockeySync/sportRow";
import {
  HOCKEY_LEASE_PASS,
  hockeyLastRunValidator,
  hockeySyncPassValidator,
  type HockeySyncPass,
} from "./lib/hockeySync/state";
import { detectNhlTeams, type NhlTeamEra } from "./lib/hockeySync/world";
import { emptyCounts, lastRunCounts, type SyncCounts } from "./lib/mlbSync/runCounts";
import { truncateSyncError } from "./lib/mlbSyncSuggestion";
import { playerIdsBySourceId } from "./lib/playerSourceIds";
import {
  applyCoachRows,
  applyRosterRows,
  type CoachSource,
  type RosterSource,
} from "./lib/sourceRosterWrites";
import { syncLastRunValidator } from "./lib/footballSync/state";

/** How long a run holds the lease; each step renews it (= BASKETBALL_SYNC_LEASE_MS). */
export const HOCKEY_SYNC_LEASE_MS = 2 * 60 * 60 * 1000;

/** Rows per `applyRoster` call (= football's). */
export const HOCKEY_ROWS_PER_CALL = FOOTBALL_ROWS_PER_CALL;
/** Team ids asked about per `detectTeams` query (= football's). */
export const HOCKEY_DETECT_CHUNK = FOOTBALL_DETECT_CHUNK;
/** Player ids asked about per `needBirthDates` and `unheldPlayerIds` query. */
export const HOCKEY_LOOKUP_CHUNK = 200;

/** Era rows read per NHL team id (a franchise has a handful). */
const TEAM_ERA_READ_LIMIT = 32;

export const hockeyFlagOn = (): boolean => process.env.HOCKEY_SYNC_ENABLED === "true";

/** What an apply mutation throws when the flag is off (a mutation reads the env fresh; an action keeps the one it started with). */
export const HOCKEY_SYNC_OFF_MESSAGE = "The hockey sync is off (HOCKEY_SYNC_ENABLED is not true).";

/** True when a caught error is that refusal, whether it arrives as the ConvexError itself or wrapped in an Error's message. */
export const isHockeySyncOffRefusal = (e: unknown): boolean => {
  const text =
    e instanceof ConvexError ? (typeof e.data === "string" ? e.data : "") : e instanceof Error ? e.message : String(e);
  return text.includes(HOCKEY_SYNC_OFF_MESSAGE);
};

// ---------------------------------------------------------------------------
// Shared
// ---------------------------------------------------------------------------

/** `basketballSyncWrites.planOrApply`, under the hockey flag. */
export async function planOrApply(
  plan: boolean,
  run: (write: boolean) => Promise<FootballChunkResult>,
): Promise<FootballChunkResult> {
  if (!plan && !hockeyFlagOn()) {
    throw new ConvexError(HOCKEY_SYNC_OFF_MESSAGE);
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

/** The NHL's description for the shared roster path (`applyRosterRows`), draftees included. */
export function hockeyRosterSource(): RosterSource {
  return {
    sport: HOCKEY_SYNC_SPORT,
    sportId: hockeySportId,
    syncSource: "nhl",
    rosterSlot: NHL_PLAYER_SLOT,
    teamSlot: "nhlTeamId",
    // The NHL has one id for a person: no second source to bridge by.
    bridgeSlots: [],
    planLinks: (results, nightShared) => planHockeyPlayerLinks(NHL_PLAYER_SLOT, results, nightShared),
    planPerson: planHockeyPerson("nhl"),
  };
}

/** The NHL's description for the shared coach path (`applyCoachRows`), with the D4 id bridge. */
export function hockeyCoachSource(): CoachSource {
  return {
    sport: HOCKEY_SYNC_SPORT,
    sportId: hockeySportId,
    syncSource: "nhl",
    coachSlot: NHL_COACH_SLOT,
    planLinks: (results, nightShared) => planHockeyPlayerLinks(NHL_COACH_SLOT, results, nightShared),
    idBridge: { holderSlot: NHL_PLAYER_SLOT, decide: decideNhlCoachBridge },
  };
}

// ---------------------------------------------------------------------------
// Teams (read by NHL team id, routed to the era row by the stint year)
// ---------------------------------------------------------------------------

const detectionValidator = v.object({
  /** The NHL team id. */
  code: v.string(),
  state: v.union(v.literal("present"), v.literal("unknown"), v.literal("ambiguous")),
  eraId: v.optional(v.id("teams")),
});

/**
 * Which NB era row each NHL team id means in the stint year `season` (read only;
 * football's D7 over the NHL's slot). An unknown or ambiguous id's rows wait and
 * the night lists it; nothing is created.
 */
export const detectTeams = internalQuery({
  args: { codes: v.array(v.string()), season: v.number() },
  returns: v.array(detectionValidator),
  handler: async (ctx, args) => {
    const sportId = await hockeySportId(ctx);
    const erasById = new Map<string, NhlTeamEra[]>();
    for (const id of new Set(args.codes)) {
      const rows = await ctx.db
        .query("teams")
        .withIndex("by_nhl_team_id", (q) => q.eq("externalIds.nhlTeamId", id))
        .take(TEAM_ERA_READ_LIMIT);
      erasById.set(
        id,
        rows
          .filter((r) => r.sportId === sportId)
          .map((t) => ({ id: t._id, ...(t.yearsActive ? { yearsActive: t.yearsActive } : {}) })),
      );
    }
    const { byId } = detectNhlTeams(args.codes, args.season, erasById);
    return [...byId.entries()].map(([code, d]) => ({
      code,
      state: d.state,
      ...(d.state === "present" ? { eraId: d.eraId } : {}),
    }));
  },
});

// ---------------------------------------------------------------------------
// Who is read before he is written (D3, D6)
// ---------------------------------------------------------------------------

/**
 * D3: the NHL player ids NB needs a birth date for before it writes the person:
 * an id no NB player holds (he may be created, and his date tells him from a
 * same-name player), and an id whose holder has no birth date (the date is
 * filled). An id whose holder has a date needs no read: a disagreement is
 * caught in the link pass, not nightly. Read only; at most `HOCKEY_LOOKUP_CHUNK`
 * ids a call.
 */
export const needBirthDates = internalQuery({
  args: { playerIds: v.array(v.string()) },
  returns: v.array(v.string()),
  handler: async (ctx, args) => {
    const out: string[] = [];
    for (const id of new Set(args.playerIds)) {
      const holders = await playerIdsBySourceId(ctx, NHL_PLAYER_SLOT, id);
      if (holders.length === 0) {
        out.push(id);
        continue;
      }
      for (const holderId of holders) {
        const holder = await ctx.db.get(holderId);
        if (holder && holder.birthDate === undefined) {
          out.push(id);
          break;
        }
      }
    }
    return out;
  },
});

/**
 * D6: the ids of `playerIds` no NB player holds in the NHL player slot. The
 * night sends only these to `applyDraft`, so a night after draft day costs one
 * fetch and these lookups (MLB's `draftUnheldIds`).
 */
export const unheldPlayerIds = internalQuery({
  args: { playerIds: v.array(v.string()) },
  returns: v.array(v.string()),
  handler: async (ctx, args) => {
    const out: string[] = [];
    for (const id of new Set(args.playerIds)) {
      if ((await playerIdsBySourceId(ctx, NHL_PLAYER_SLOT, id)).length === 0) out.push(id);
    }
    return out;
  },
});

// ---------------------------------------------------------------------------
// Rosters (D2, D3)
// ---------------------------------------------------------------------------

const rosterRowValidator = v.object({
  nhlPlayerId: v.string(),
  fullName: v.string(),
  birthDate: v.optional(v.string()),
});

/**
 * One team's roster rows for the stint year: `applyRosterRows` over the NHL's
 * description (football's steps 1-4; there is no step 5, nothing closes anything).
 *  1. what each person does to a career NB holds, found by his NHL player id;
 *  2. who he is: the loader's preview, the link rule, questions, the write;
 *  3. a season that continues a stint extends it;
 *  4. D6: a birth date that disagrees and a name NB does not know are questions
 *     for a person NB already held by id (NEO-989: no birth date question for a
 *     settled player, `lib/settledBirthDate.ts`).
 * `plannedKeys`, `plannedAdoptedKeys` and `plannedAskedKeys` are the night's
 * slot-scoped carry; only the player slot's keys are read from them.
 */
export const applyRoster = internalMutation({
  args: {
    plan: v.boolean(),
    /** The stint year, written as `{S, S}`. */
    season: v.number(),
    teamId: v.id("teams"),
    /** The NHL team id of `teamId` (the person's team in the NEO-701 test). */
    teamCode: v.string(),
    loadStartedAt: v.number(),
    rows: v.array(rosterRowValidator),
    plannedKeys: v.optional(v.array(v.string())),
    plannedAdoptedKeys: v.optional(v.array(v.string())),
    plannedAskedKeys: v.optional(v.array(v.string())),
    nightShared: v.optional(v.array(v.id("players"))),
    /**
     * NEO-817: every NHL player id the season file gave this team tonight, as
     * the adapter returned the rows (before the unnameable-row and unread-birth-date
     * filters here), sent by the nightly with each chunk. Absent (never the draft,
     * never a history run) a changed id is never swapped (`lib/newestId.ts`).
     */
    fetchedIds: v.optional(v.array(v.string())),
    /** NEO-817: the ids among `fetchedIds` that share a normalised name with another one of the team's (`tiedIdsOf`), sent with each chunk; none is swapped in. */
    tiedIds: v.optional(v.array(v.string())),
  },
  returns: footballChunkResultValidator,
  handler: async (ctx, args) =>
    planOrApply(args.plan, async () => {
      const out = await applyRosterRows(ctx, hockeyRosterSource(), {
        plan: args.plan,
        season: args.season,
        teamId: args.teamId,
        teamCode: args.teamCode,
        loadStartedAt: args.loadStartedAt,
        rows: args.rows.map((r) => ({ key: r.nhlPlayerId, fullName: r.fullName, birthDate: r.birthDate })),
        plannedKeys: keysInSlot(NHL_PLAYER_SLOT, args.plannedKeys),
        plannedAdoptedKeys: keysInSlot(NHL_PLAYER_SLOT, args.plannedAdoptedKeys),
        plannedAskedKeys: keysInSlot(NHL_PLAYER_SLOT, args.plannedAskedKeys),
        nightShared: args.nightShared,
        ...(args.fetchedIds !== undefined ? { fetchedIds: args.fetchedIds } : {}),
        ...(args.tiedIds !== undefined ? { tiedIds: args.tiedIds } : {}),
      });
      return scopedResult(NHL_PLAYER_SLOT, out);
    }),
});

// ---------------------------------------------------------------------------
// Draftees (D6)
// ---------------------------------------------------------------------------

/**
 * This calendar year's draftees (MLB's `applyDraft` over the shared roster path
 * with `draft: true`): each pick the loader does not hold becomes an NB player
 * with NO stint; a same-name player with a major-league stint is a question,
 * never an adopt; a person NB already holds by id gets no stint change. `season`
 * is the draft's calendar year, used only to name a question.
 */
export const applyDraft = internalMutation({
  args: {
    plan: v.boolean(),
    season: v.number(),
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
      const out = await applyRosterRows(ctx, hockeyRosterSource(), {
        plan: args.plan,
        season: args.season,
        draft: true,
        loadStartedAt: args.loadStartedAt,
        rows: args.rows.map((r) => ({ key: r.nhlPlayerId, fullName: r.fullName, birthDate: r.birthDate })),
        plannedKeys: keysInSlot(NHL_PLAYER_SLOT, args.plannedKeys),
        plannedAdoptedKeys: keysInSlot(NHL_PLAYER_SLOT, args.plannedAdoptedKeys),
        plannedAskedKeys: keysInSlot(NHL_PLAYER_SLOT, args.plannedAskedKeys),
        nightShared: args.nightShared,
      });
      return scopedResult(NHL_PLAYER_SLOT, out);
    }),
});

// ---------------------------------------------------------------------------
// Head coaches (D4)
// ---------------------------------------------------------------------------

const coachEntryValidator = v.object({
  coachId: v.string(),
  name: v.string(),
  /** His NHL player id, when he also played (the D4 bridge). */
  bridgeId: v.optional(v.union(v.string(), v.null())),
  /** Shown in a bridge question only; never written. */
  birthDate: v.optional(v.union(v.string(), v.null())),
});

/**
 * One team's head coaches for the stint year: `applyCoachRows` over the NHL's
 * description. A coach is found by his coach id; then (D4) by his player id when
 * NB holds it and the names agree; a name candidate is always a question, never
 * a link; a new stint goes through the loader; a season that continues a manager
 * stint extends it; nothing closes a coach stint.
 */
export const applyCoaches = internalMutation({
  args: {
    plan: v.boolean(),
    season: v.number(),
    teamId: v.id("teams"),
    /** The NHL team id of `teamId`. */
    teamCode: v.string(),
    loadStartedAt: v.number(),
    entries: v.array(coachEntryValidator),
    plannedKeys: v.optional(v.array(v.string())),
    plannedAskedKeys: v.optional(v.array(v.string())),
    /**
     * NEO-817: every NHL coach id the records gave this team tonight (coach ids
     * only, never player ids), sent by the nightly with each chunk. Absent (a
     * history run) a changed id is never swapped (`lib/newestId.ts`).
     */
    fetchedIds: v.optional(v.array(v.string())),
    /** NEO-817: the ids among `fetchedIds` that share a normalised name with another one of the team's (`tiedIdsOf`), sent with each chunk; none is swapped in. */
    tiedIds: v.optional(v.array(v.string())),
  },
  returns: footballChunkResultValidator,
  handler: async (ctx, args) =>
    planOrApply(args.plan, async () => {
      const out = await applyCoachRows(ctx, hockeyCoachSource(), {
        plan: args.plan,
        season: args.season,
        teamId: args.teamId,
        teamCode: args.teamCode,
        loadStartedAt: args.loadStartedAt,
        entries: args.entries.map((e) => ({
          key: e.coachId,
          name: e.name,
          ...(e.bridgeId !== undefined ? { bridgeId: e.bridgeId } : {}),
          ...(e.birthDate !== undefined ? { birthDate: e.birthDate } : {}),
        })),
        plannedKeys: keysInSlot(NHL_COACH_SLOT, args.plannedKeys),
        plannedAskedKeys: keysInSlot(NHL_COACH_SLOT, args.plannedAskedKeys),
        ...(args.fetchedIds !== undefined ? { fetchedIds: args.fetchedIds } : {}),
        ...(args.tiedIds !== undefined ? { tiedIds: args.tiedIds } : {}),
      });
      return scopedResult(NHL_COACH_SLOT, out);
    }),
});

// ---------------------------------------------------------------------------
// Lease and state (`hockeySyncState`)
// ---------------------------------------------------------------------------

/** The nightly's passes (each history has its own row). */
export const HOCKEY_NIGHT_PASSES = ["nhlRosters", "nhlDraft", "nhlCoaches"] as const;
export type HockeyNightPass = (typeof HOCKEY_NIGHT_PASSES)[number];

export async function hockeyPassRow(ctx: MutationCtx, pass: HockeySyncPass): Promise<Doc<"hockeySyncState">> {
  const row = await ctx.db
    .query("hockeySyncState")
    .withIndex("by_pass", (q) => q.eq("pass", pass))
    .first();
  if (row) return row;
  const id = await ctx.db.insert("hockeySyncState", { pass });
  return (await ctx.db.get(id)) as Doc<"hockeySyncState">;
}

/**
 * Take the run lease, or refuse when a live one is held. The nightly and both
 * histories take this one lease, so a night that meets a running history is
 * refused.
 */
export const takeLease = internalMutation({
  args: { runId: v.string(), now: v.number() },
  returns: v.object({ ok: v.boolean() }),
  handler: async (ctx, args) => {
    const anchor = await hockeyPassRow(ctx, HOCKEY_LEASE_PASS);
    if (anchor.lease && anchor.lease.expiresAt > args.now) return { ok: false };
    await ctx.db.patch(anchor._id, {
      lease: { runId: args.runId, expiresAt: args.now + HOCKEY_SYNC_LEASE_MS },
    });
    return { ok: true };
  },
});

/** Extend the lease; false when this run no longer holds it (the chain stops). */
export const renewLease = internalMutation({
  args: { runId: v.string(), now: v.number() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const anchor = await hockeyPassRow(ctx, HOCKEY_LEASE_PASS);
    if (anchor.lease?.runId !== args.runId) return false;
    await ctx.db.patch(anchor._id, {
      lease: { runId: args.runId, expiresAt: args.now + HOCKEY_SYNC_LEASE_MS },
    });
    return true;
  },
});

const passOutcomeValidator = v.object({
  outcome: v.union(v.literal("ok"), v.literal("partial"), v.literal("failed")),
  counts: v.record(v.string(), v.number()),
  error: v.optional(v.string()),
  detail: syncLastRunValidator.fields.detail,
  /**
   * NB's stint year this pass read (absent: its season read failed or never
   * ran). The `nhlDraft` pass is the one exception: its season is the draft's
   * calendar year, since no stint comes from it.
   */
  season: v.optional(v.number()),
  /** The release file's own label for that year (the season's ENDING year). */
  sourceSeason: v.optional(v.number()),
});

/**
 * Record each pass's `lastRun` and release the lease (`basketballSyncWrites.finishRun`).
 * `lastSuccessStartedAt` moves only on a fully successful real run of that pass,
 * so one source failing leaves the others' marks where they moved.
 */
export const finishRun = internalMutation({
  args: {
    runId: v.string(),
    startedAt: v.number(),
    finishedAt: v.number(),
    dryRun: v.boolean(),
    passes: v.object({
      nhlRosters: passOutcomeValidator,
      nhlDraft: passOutcomeValidator,
      nhlCoaches: passOutcomeValidator,
    }),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    for (const pass of HOCKEY_NIGHT_PASSES) {
      const row = await hockeyPassRow(ctx, pass);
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
        ...(pass === HOCKEY_LEASE_PASS && row.lease?.runId === args.runId ? { lease: undefined } : {}),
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
      pass: hockeySyncPassValidator,
      lastSuccessStartedAt: v.optional(v.number()),
      lastRun: v.optional(hockeyLastRunValidator),
      leaseHeldUntil: v.optional(v.number()),
    }),
  ),
  handler: async (ctx) => {
    const out = [];
    for (const pass of HOCKEY_NIGHT_PASSES) {
      const row = await ctx.db
        .query("hockeySyncState")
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
