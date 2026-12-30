/**
 * NEO-956 - the nightly soccer sync's database half: every read and write the
 * night makes, as internal mutations and queries the action (`soccerSync.ts`)
 * calls. The port of `hockeySyncWrites.ts`: the action fetches and decides what
 * to ask; this file touches rows.
 *
 * ## One code path for the plan and the apply
 *
 * A plan chunk is the SAME function as an apply chunk (`planOrApply`), as
 * hockey's: the loader runs with its own `write: false` preview, everything
 * else is behind `if (write)`, and the one thing a plan writes, a suggestion
 * upsert, is rolled back by the plan's closing throw.
 *
 * ## The flag
 *
 * Every apply mutation asserts `SOCCER_SYNC_ENABLED === "true"` itself. A plan
 * chunk needs no flag (a dry run runs on any deployment).
 *
 * ## Ids
 *
 * A man is found by `espnSoccerAthleteId`, a woman by
 * `espnWomensSoccerAthleteId`, a club by `teams.externalIds.espnSoccerTeamId`
 * routed to its era row by the stint year. The keys a plan chunk carries to the
 * next one are scoped by their slot.
 *
 * ## What is never done here
 *
 * No row is ever deleted, no team is ever created, and nothing closes a stint:
 * a man listed at a new club gets that season there, and his old club keeps it
 * too. ESPN never overwrites NB data: a difference is a suggestion,
 * source-labelled. A rerun is 0 creates, 0 adds, 0 extends, 0 fills.
 */
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import {
  footballChunkResultValidator,
  FOOTBALL_DETECT_CHUNK,
  FOOTBALL_ROWS_PER_CALL,
  type FootballChunkResult,
} from "./footballSyncWrites";
import { scopedResult } from "./hockeySyncWrites";
import { keysInSlot } from "./lib/basketballSync/leagues";
import { planBasketballPlayerLinks } from "./lib/basketballSync/identity";
import { planBasketballPerson } from "./lib/basketballSync/people";
import { detectNflTeam, type NflTeamEra } from "./lib/footballSync/teams";
import { syncLastRunValidator } from "./lib/footballSync/state";
import { emptyCounts, lastRunCounts, type SyncCounts } from "./lib/mlbSync/runCounts";
import { classifyStint } from "./lib/mlbSync/stints";
import { truncateSyncError } from "./lib/mlbSyncSuggestion";
import { playersBySourceId } from "./lib/playerSourceIds";
import { soccerNameMatchMayLink } from "./lib/soccerSync/nameMatch";
import { SOCCER_PASS_FACTS, SOCCER_SYNC_SOURCE } from "./lib/soccerSync/passes";
import { SOCCER_SYNC_SPORT, soccerSportId } from "./lib/soccerSync/sportRow";
import {
  mergeLeagueSeasons,
  SOCCER_LEASE_PASS,
  SOCCER_NIGHT_PASSES,
  soccerHeldPersonValidator,
  soccerLeagueSeasonValidator,
  soccerSyncPassValidator,
  type SoccerSyncPass,
} from "./lib/soccerSync/state";
import { applyRosterRows, type RosterSource } from "./lib/sourceRosterWrites";
import { playerBelongsToSport } from "./players";

/** How long a run holds the lease; each step renews it (= HOCKEY_SYNC_LEASE_MS). */
export const SOCCER_SYNC_LEASE_MS = 2 * 60 * 60 * 1000;

/** Rows per `applyRoster` call (= football's). */
export const SOCCER_ROWS_PER_CALL = FOOTBALL_ROWS_PER_CALL;
/** Team ids asked about per `detectTeams` query (= football's). */
export const SOCCER_DETECT_CHUNK = FOOTBALL_DETECT_CHUNK;
/** People asked about per `peopleNeedingWork` query. */
export const SOCCER_LOOKUP_CHUNK = 200;

/** Era rows read per ESPN team id (a club has a handful). */
const TEAM_ERA_READ_LIMIT = 32;

export const soccerFlagOn = (): boolean => process.env.SOCCER_SYNC_ENABLED === "true";

/** What an apply mutation throws when the flag is off (a mutation reads the env fresh; an action keeps the one it started with). */
export const SOCCER_SYNC_OFF_MESSAGE = "The soccer sync is off (SOCCER_SYNC_ENABLED is not true).";

/** `hockeySyncWrites.planOrApply`, under the soccer flag. */
async function planOrApply(
  plan: boolean,
  run: (write: boolean) => Promise<FootballChunkResult>,
): Promise<FootballChunkResult> {
  if (!plan && !soccerFlagOn()) {
    throw new ConvexError(SOCCER_SYNC_OFF_MESSAGE);
  }
  const out = await run(!plan);
  // The key football's `callChunk` unwraps, so `writeChunks` is shared as it is.
  if (plan) throw new ConvexError({ footballSyncPlan: out });
  return out;
}

// ---------------------------------------------------------------------------
// The description the shared write path runs over
// ---------------------------------------------------------------------------

/**
 * One pass's description for the shared roster path (`applyRosterRows`), built
 * per call: the name-match rule needs the row's own team.
 *
 * `miscased` names are never renamed from: a person NB holds by his id raises
 * no name question for one (`peopleNeedingWork` keeps everyone else with such a
 * name out, so nobody is created from it either).
 */
export function soccerRosterSource(
  pass: SoccerSyncPass,
  teamId: Id<"teams">,
  opts: { miscased?: ReadonlySet<string>; womensClubs?: ReadonlySet<string> } = {},
): RosterSource {
  const facts = SOCCER_PASS_FACTS[pass];
  const planPerson = planBasketballPerson(SOCCER_SYNC_SOURCE);
  return {
    sport: SOCCER_SYNC_SPORT,
    sportId: soccerSportId,
    syncSource: SOCCER_SYNC_SOURCE,
    rosterSlot: facts.rosterSlot,
    teamSlot: "espnSoccerTeamId",
    // ESPN has one id for a person: no second source to bridge by.
    bridgeSlots: [],
    candidateDrop: facts.candidateDrop,
    nameMatchMayLink: soccerNameMatchMayLink(
      teamId,
      pass === "womensClubs" ? (opts.womensClubs ?? new Set()) : undefined,
    ),
    planLinks: (results, nightShared) => planBasketballPlayerLinks(facts.rosterSlot, results, nightShared),
    planPerson: (live, row, season) => {
      const plan = planPerson(live, row, season);
      return opts.miscased?.has(row.fullName) ? { ...plan, name: null } : plan;
    },
  };
}

// ---------------------------------------------------------------------------
// Teams (read by ESPN team id, routed to the era row by the stint year)
// ---------------------------------------------------------------------------

const detectionValidator = v.object({
  /** The ESPN team id. */
  code: v.string(),
  state: v.union(v.literal("present"), v.literal("unknown"), v.literal("ambiguous")),
  eraId: v.optional(v.id("teams")),
});

/**
 * Which NB era row each ESPN team id means in the stint year `season` (read
 * only; production's era pick over the soccer slot). `unknown`: no NB club
 * holds the id. `ambiguous`: its era rows do not pick one for the year. Both
 * wait; nothing is created.
 */
export const detectTeams = internalQuery({
  args: { codes: v.array(v.string()), season: v.number() },
  returns: v.array(detectionValidator),
  handler: async (ctx, args) => {
    const sportId = await soccerSportId(ctx);
    const out = [];
    for (const code of new Set(args.codes)) {
      const rows = await ctx.db
        .query("teams")
        .withIndex("by_espn_soccer_team_id", (q) => q.eq("externalIds.espnSoccerTeamId", code))
        .take(TEAM_ERA_READ_LIMIT);
      const eras: NflTeamEra[] = rows
        .filter((r) => r.sportId === sportId)
        .map((t) => ({ id: t._id, ...(t.yearsActive ? { yearsActive: t.yearsActive } : {}) }));
      const d = detectNflTeam(code, args.season, eras);
      out.push({ code, state: d.state, ...(d.state === "present" ? { eraId: d.eraId } : {}) });
    }
    return out;
  },
});

// ---------------------------------------------------------------------------
// Who there is anything to do for
// ---------------------------------------------------------------------------

const rosterRowValidator = v.object({
  athleteId: v.string(),
  fullName: v.string(),
  birthDate: v.optional(v.string()),
  /** The name's capitals are wrong: never created or renamed from. */
  miscased: v.optional(v.literal(true)),
});

/**
 * The people of one club's roster there is anything to do for, so a quiet night
 * reads two documents a person and writes nobody.
 *
 * A person is left out only when `applyRosterRows` would write nothing for him
 * and ask nothing about him: exactly one live player holds his id, that player
 * is in the sport, his career already has this season at this club, the
 * source's person rule has neither a birth date nor a name to act on, and no
 * other id on the club shares his name.
 *
 * `heldBack`: a `miscased` name NB does not hold by the id (nobody, two
 * holders, or a holder outside the sport). Writing or asking would carry the
 * name, so he is not sent at all.
 */
export const peopleNeedingWork = internalQuery({
  args: {
    pass: soccerSyncPassValidator,
    season: v.number(),
    teamId: v.id("teams"),
    rows: v.array(rosterRowValidator),
    /** NEO-817: the club's ids that share a name with another of its ids. */
    tiedIds: v.optional(v.array(v.string())),
  },
  returns: v.object({ needed: v.array(v.string()), heldBack: v.array(v.string()) }),
  handler: async (ctx, args) => {
    const sportId = await soccerSportId(ctx);
    const miscased = new Set(args.rows.filter((r) => r.miscased).map((r) => r.fullName));
    const tied = new Set(args.tiedIds ?? []);
    const source = soccerRosterSource(args.pass, args.teamId, { miscased });
    const needed: string[] = [];
    const heldBack: string[] = [];
    for (const row of args.rows) {
      const holders = await playersBySourceId(ctx, source.rosterSlot, row.athleteId);
      const holder: Doc<"players"> | null = holders.length === 1 ? holders[0] : null;
      if (holder === null || !(await playerBelongsToSport(ctx, holder, sportId))) {
        (row.miscased ? heldBack : needed).push(row.athleteId);
        continue;
      }
      // Two ids of one name on a club are planned together: leaving the held one
      // out would let the other take his row without the question.
      if (tied.has(row.athleteId)) {
        needed.push(row.athleteId);
        continue;
      }
      if (classifyStint(holder.teamYears ?? [], { teamId: args.teamId, season: args.season }).kind !== "present") {
        needed.push(row.athleteId);
        continue;
      }
      const decided = source.planPerson(
        {
          id: holder._id,
          nameNormalized: holder.nameNormalized,
          ...(holder.aliases ? { aliases: holder.aliases } : {}),
          ...(holder.birthDate !== undefined ? { birthDate: holder.birthDate } : {}),
          ...(holder.birthYear !== undefined ? { birthYear: holder.birthYear } : {}),
        },
        { fullName: row.fullName, ...(row.birthDate !== undefined ? { birthDate: row.birthDate } : {}) },
        args.season,
      );
      if (decided.birth.kind !== "none" || decided.name) needed.push(row.athleteId);
    }
    return { needed, heldBack };
  },
});

// ---------------------------------------------------------------------------
// Rosters
// ---------------------------------------------------------------------------

async function passRowOf(ctx: QueryCtx | MutationCtx, pass: SoccerSyncPass): Promise<Doc<"soccerSyncState"> | null> {
  return await ctx.db
    .query("soccerSyncState")
    .withIndex("by_pass", (q) => q.eq("pass", pass))
    .first();
}

/**
 * One club's roster rows for the stint year: `applyRosterRows` over the pass's
 * description (football's steps 1-4; nothing closes anything).
 *  1. what each person does to a career NB holds, found by his ESPN athlete id;
 *  2. who he is: the loader's preview, the link rule, questions, the write. A
 *     person only the name finds, whose clubs differ, is asked about, and a
 *     woman must also have played at a women's club or at this one
 *     (`lib/soccerSync/nameMatch.ts`);
 *  3. a season that continues a stint extends it;
 *  4. a birth date that disagrees and a name NB does not know are questions for
 *     a person NB already held by id.
 */
export const applyRoster = internalMutation({
  args: {
    plan: v.boolean(),
    pass: soccerSyncPassValidator,
    /** The stint year, written as `{S, S}`. */
    season: v.number(),
    teamId: v.id("teams"),
    /** The ESPN team id of `teamId` (the person's team in the NEO-701 test). */
    teamCode: v.string(),
    loadStartedAt: v.number(),
    rows: v.array(rosterRowValidator),
    plannedKeys: v.optional(v.array(v.string())),
    plannedAdoptedKeys: v.optional(v.array(v.string())),
    plannedAskedKeys: v.optional(v.array(v.string())),
    nightShared: v.optional(v.array(v.id("players"))),
    /** NEO-817: every athlete id the club's roster listed, before any row was screened out. */
    fetchedIds: v.optional(v.array(v.string())),
    /** NEO-817: the ids among `fetchedIds` that share a normalised name with another one (`tiedIdsOf`). */
    tiedIds: v.optional(v.array(v.string())),
    /** Women's pass only: the ESPN team ids the women's leagues listed tonight. */
    womensClubTeamIds: v.optional(v.array(v.string())),
  },
  returns: footballChunkResultValidator,
  handler: async (ctx, args) =>
    planOrApply(args.plan, async () => {
      const womensClubs = new Set(args.womensClubTeamIds ?? []);
      if (args.pass === "womensClubs") {
        // Also the clubs recorded on earlier nights, so a league whose list failed tonight still counts.
        const stored = await passRowOf(ctx, "womensClubs");
        for (const entry of stored?.leagueSeasons ?? []) for (const id of entry.clubs) womensClubs.add(id);
      }
      const source = soccerRosterSource(args.pass, args.teamId, {
        miscased: new Set(args.rows.filter((r) => r.miscased).map((r) => r.fullName)),
        womensClubs,
      });
      const out = await applyRosterRows(ctx, source, {
        plan: args.plan,
        season: args.season,
        teamId: args.teamId,
        teamCode: args.teamCode,
        loadStartedAt: args.loadStartedAt,
        rows: args.rows.map((r) => ({ key: r.athleteId, fullName: r.fullName, birthDate: r.birthDate })),
        plannedKeys: keysInSlot(source.rosterSlot, args.plannedKeys),
        plannedAdoptedKeys: keysInSlot(source.rosterSlot, args.plannedAdoptedKeys),
        plannedAskedKeys: keysInSlot(source.rosterSlot, args.plannedAskedKeys),
        nightShared: args.nightShared,
        ...(args.fetchedIds !== undefined ? { fetchedIds: args.fetchedIds } : {}),
        ...(args.tiedIds !== undefined ? { tiedIds: args.tiedIds } : {}),
      });
      return scopedResult(source.rosterSlot, out);
    }),
});

// ---------------------------------------------------------------------------
// Lease and state (`soccerSyncState`)
// ---------------------------------------------------------------------------

async function soccerPassRow(ctx: MutationCtx, pass: SoccerSyncPass): Promise<Doc<"soccerSyncState">> {
  const row = await passRowOf(ctx, pass);
  if (row) return row;
  const id = await ctx.db.insert("soccerSyncState", { pass });
  return (await ctx.db.get(id)) as Doc<"soccerSyncState">;
}

/** Take the run lease, or refuse when a live one is held. */
export const takeLease = internalMutation({
  args: { runId: v.string(), now: v.number() },
  returns: v.object({ ok: v.boolean() }),
  handler: async (ctx, args) => {
    const anchor = await soccerPassRow(ctx, SOCCER_LEASE_PASS);
    if (anchor.lease && anchor.lease.expiresAt > args.now) return { ok: false };
    await ctx.db.patch(anchor._id, {
      lease: { runId: args.runId, expiresAt: args.now + SOCCER_SYNC_LEASE_MS },
    });
    return { ok: true };
  },
});

/** Extend the lease; false when this run no longer holds it (the chain stops). */
export const renewLease = internalMutation({
  args: { runId: v.string(), now: v.number() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const anchor = await soccerPassRow(ctx, SOCCER_LEASE_PASS);
    if (anchor.lease?.runId !== args.runId) return false;
    await ctx.db.patch(anchor._id, {
      lease: { runId: args.runId, expiresAt: args.now + SOCCER_SYNC_LEASE_MS },
    });
    return true;
  },
});

const passOutcomeValidator = v.object({
  outcome: v.union(v.literal("ok"), v.literal("partial"), v.literal("failed")),
  counts: v.record(v.string(), v.number()),
  error: v.optional(v.string()),
  detail: syncLastRunValidator.fields.detail,
  /** The clubs read tonight under a season that has started. */
  leagueSeasons: v.array(soccerLeagueSeasonValidator),
});

/**
 * Record each pass's `lastRun` and its league seasons, and release the lease
 * (`hockeySyncWrites.finishRun`). `lastSuccessStartedAt` moves only on a fully
 * successful real run of that pass. The league seasons are recorded on a dry
 * run and on a stopped one too: they say which season ESPN calls each club's,
 * not what was written.
 */
export const finishRun = internalMutation({
  args: {
    runId: v.string(),
    startedAt: v.number(),
    finishedAt: v.number(),
    dryRun: v.boolean(),
    passes: v.object({ mensClubs: passOutcomeValidator, womensClubs: passOutcomeValidator }),
    /** Every club a league list named tonight (`mergeLeagueSeasons`). */
    listed: v.array(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const listed = new Set(args.listed);
    for (const pass of SOCCER_NIGHT_PASSES) {
      const row = await soccerPassRow(ctx, pass);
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
        },
        leagueSeasons: mergeLeagueSeasons(row.leagueSeasons ?? [], result.leagueSeasons, listed),
        ...(result.outcome === "ok" && !args.dryRun ? { lastSuccessStartedAt: args.startedAt } : {}),
        ...(pass === SOCCER_LEASE_PASS && row.lease?.runId === args.runId ? { lease: undefined } : {}),
      });
    }
    return null;
  },
});

/**
 * Keep who each pass holds for being on two clubs, for the next night. A real
 * run writes it once, when its plan has read every league.
 */
export const recordHeldPeople = internalMutation({
  args: {
    mensClubs: v.array(soccerHeldPersonValidator),
    womensClubs: v.array(soccerHeldPersonValidator),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    for (const pass of SOCCER_NIGHT_PASSES) {
      const row = await soccerPassRow(ctx, pass);
      await ctx.db.patch(row._id, { heldPeople: args[pass].length > 0 ? args[pass] : undefined });
    }
    return null;
  },
});

/** Ops: the pass rows, for reading `lastRun`. Internal only. */
export const readState = internalQuery({
  args: {},
  returns: v.array(
    v.object({
      pass: soccerSyncPassValidator,
      lastSuccessStartedAt: v.optional(v.number()),
      lastRun: v.optional(syncLastRunValidator),
      leagueSeasons: v.optional(v.array(soccerLeagueSeasonValidator)),
      heldPeople: v.optional(v.array(soccerHeldPersonValidator)),
      leaseHeldUntil: v.optional(v.number()),
    }),
  ),
  handler: async (ctx) => {
    const out = [];
    for (const pass of SOCCER_NIGHT_PASSES) {
      const row = await passRowOf(ctx, pass);
      out.push({
        pass,
        ...(row?.lastSuccessStartedAt !== undefined ? { lastSuccessStartedAt: row.lastSuccessStartedAt } : {}),
        ...(row?.lastRun ? { lastRun: row.lastRun } : {}),
        ...(row?.leagueSeasons ? { leagueSeasons: row.leagueSeasons } : {}),
        ...(row?.heldPeople ? { heldPeople: row.heldPeople } : {}),
        ...(row?.lease ? { leaseHeldUntil: row.lease.expiresAt } : {}),
      });
    }
    return out;
  },
});
