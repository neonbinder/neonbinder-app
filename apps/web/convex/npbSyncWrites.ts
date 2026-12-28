/**
 * NEO-827 — the nightly NPB roster sync's database half: every read and write
 * the night makes, as internal mutations and queries the action
 * (`npbSync.ts`) calls. The port of `footballSyncWrites.applyRoster` (NEO-771)
 * for npb.jp's active rosters; the pure rules are `lib/npbSync/`, the reads are
 * `adapters/npb.ts`.
 *
 * ## One code path for the plan and the apply (BC1, as MLB and football)
 *
 * A plan chunk is the SAME function as an apply chunk (`planOrApply`): the
 * loader runs with its own `write: false` preview, everything else is behind
 * `if (write)`, and the one thing a plan writes, a suggestion upsert, is rolled
 * back by the plan's closing throw (`ConvexError({ npbSyncPlan })`).
 *
 * ## The flag
 *
 * Every apply mutation asserts `NPB_SYNC_ENABLED === "true"` itself. A plan
 * chunk needs no flag (a dry run runs on any deployment).
 *
 * ## What is never done here
 *
 * No row is ever deleted or renamed. npb.jp never overwrites NB data: a
 * difference is a suggestion, source-labelled `syncSource: "npb"`. Every write
 * is id-keyed: a roster person by the `npbPlayerId` slot, a club by
 * `teams.externalIds.npbTeamCode` routed to its era row by the roster page's
 * season. A rerun is 0 creates, 0 adds, 0 extends, 0 fills. Nothing ends a
 * stint: a player missing from a roster closes nothing.
 */
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { loadRosterPlayers } from "./bulkLoad";
import { footballChunkResultValidator, sourceIdentityFacts, type FootballChunkResult } from "./footballSyncWrites";
import { isBirthDate } from "./lib/birthDate";
import { syncLastRunValidator } from "./lib/footballSync/state";
import { applyBackOrBridge, classifyStint, type StintClass } from "./lib/footballSync/stints";
import { detectNflTeam } from "./lib/footballSync/teams";
import { emptyCounts, lastRunCounts, type SyncCounts } from "./lib/mlbSync/runCounts";
import { MLB_SYNC_SPORT, baseballSportId, findBaseballSportId } from "./lib/mlbSync/sportRow";
import { truncateSyncError } from "./lib/mlbSyncSuggestion";
import { NPB_ROSTER_SLOT, npbIdentityDrafts, planNpbPlayerLinks, type NpbIncomingPerson } from "./lib/npbSync/identity";
import { planNpbPerson } from "./lib/npbSync/people";
import { npbLoaderRow, type NpbRosterRow } from "./lib/npbSync/rows";
import { npbSyncPassValidator } from "./lib/npbSync/state";
import { takeNewestIds, sourceIdAccess } from "./lib/newestId";
import { playerIdsBySourceId } from "./lib/playerSourceIds";
import { openSourceIdentityKeys } from "./mlbSyncSuggestions";
import { bump, datableBirthYear, raise, type Counter } from "./mlbSyncWrites";
import { sortTeamYears } from "../lib/players/team-tenure";
import { playerBelongsToSport } from "./players";

/** How long a run holds the lease; each step renews it (= FOOTBALL_SYNC_LEASE_MS). */
export const NPB_SYNC_LEASE_MS = 2 * 60 * 60 * 1000;
/** Rows per `applyNpbRoster` call (= FOOTBALL_ROWS_PER_CALL). */
export const NPB_ROWS_PER_CALL = 25;
/** Player ids asked about per `unlinkedIds` query. */
export const NPB_LINK_READ_CHUNK = 50;

/** Era rows read per club code (the schema's note: a code spans a franchise's rows). */
const TEAM_ERA_READ_LIMIT = 8;

export const npbFlagOn = (): boolean => process.env.NPB_SYNC_ENABLED === "true";

/** `footballSyncWrites.planOrApply`, under the NPB flag, with the plan carried in `npbSyncPlan`. */
async function planOrApply(
  plan: boolean,
  run: (write: boolean) => Promise<FootballChunkResult>,
): Promise<FootballChunkResult> {
  if (!plan && !npbFlagOn()) {
    throw new ConvexError("The NPB sync is off (NPB_SYNC_ENABLED is not true).");
  }
  const out = await run(!plan);
  if (plan) throw new ConvexError({ npbSyncPlan: out });
  return out;
}

// ---------------------------------------------------------------------------
// Teams and links (read only)
// ---------------------------------------------------------------------------

/**
 * Which NB team row a club's current code means in `season` (read only). The
 * code is `teams.externalIds.npbTeamCode`; it is not unique (a franchise's era
 * rows each hold their latest code), so the season picks among them, exactly
 * as the football night does. Unknown or ambiguous: the club waits, nothing is
 * created and nothing is guessed.
 */
export const detectClubTeam = internalQuery({
  args: { npbTeamCode: v.string(), season: v.number() },
  returns: v.object({
    state: v.union(v.literal("present"), v.literal("unknown"), v.literal("ambiguous")),
    eraId: v.optional(v.id("teams")),
  }),
  handler: async (ctx, args) => {
    const sportId = await findBaseballSportId(ctx);
    if (sportId === null) return { state: "unknown" as const };
    const held = await ctx.db
      .query("teams")
      .withIndex("by_npb_team_code", (q) => q.eq("externalIds.npbTeamCode", args.npbTeamCode))
      .take(TEAM_ERA_READ_LIMIT);
    const rows = held.filter((r) => r.sportId === sportId);
    const d = detectNflTeam(
      args.npbTeamCode,
      args.season,
      rows.map((t) => ({ id: t._id, ...(t.yearsActive ? { yearsActive: t.yearsActive } : {}) })),
    );
    return { state: d.state, ...(d.state === "present" ? { eraId: d.eraId } : {}) };
  },
});

/** The ids of `ids` no NB player holds in `npbPlayerId` (the night fetches a page only for these). */
export const unlinkedIds = internalQuery({
  args: { ids: v.array(v.string()) },
  returns: v.array(v.string()),
  handler: async (ctx, args) => {
    const out: string[] = [];
    for (const id of new Set(args.ids)) {
      if ((await playerIdsBySourceId(ctx, NPB_ROSTER_SLOT, id)).length === 0) out.push(id);
    }
    return out;
  },
});

// ---------------------------------------------------------------------------
// A club that renamed itself
// ---------------------------------------------------------------------------

/**
 * The club's roster page prints a different English name than the one the code
 * was read under: the club stops (no row of it is written) and the operator is
 * asked, as a `teamName` suggestion on the club's NB row for the season,
 * stamped `syncSource: "npb"`. A plan counts it and rolls back.
 */
export const raiseClubRename = internalMutation({
  args: {
    plan: v.boolean(),
    season: v.number(),
    teamId: v.id("teams"),
    printedName: v.string(),
  },
  returns: footballChunkResultValidator,
  handler: async (ctx, args) =>
    planOrApply(args.plan, async () => {
      const counts: Counter = {};
      await raise(ctx, counts, {
        kind: "teamName",
        targetId: args.teamId,
        season: args.season,
        syncSource: "npb",
        mlbName: args.printedName,
      });
      return { counts, consumed: 1 };
    }),
});

// ---------------------------------------------------------------------------
// Rosters
// ---------------------------------------------------------------------------

const rosterRowValidator = v.object({
  npbId: v.string(),
  name: v.string(),
  aliases: v.optional(v.array(v.string())),
  birthDate: v.optional(v.string()),
});

type CorePlan = {
  index: number;
  row: NpbRosterRow;
  wire: ReturnType<typeof npbLoaderRow> & { decision?: { adopt: Id<"players"> } };
  holder: Doc<"players"> | null;
  extend?: { index: number; toYear: number };
  join?: Extract<StintClass, { kind: "extend-back" | "bridge" }>;
  planned?: boolean;
  leftAlone?: boolean;
};

/**
 * One club's roster rows for the season. The port of
 * `footballSyncWrites.applyRoster` (NEO-771) over npb.jp:
 *  1. what each person does to a career NB holds, found by his `npbPlayerId`
 *     slot (nothing is bridged: npb.jp's id has no other source);
 *  2. who he is: the loader's preview (the NEO-701 fit in the NPB world, keyed
 *     on the club's code), then the link rule (`planNpbPlayerLinks`),
 *     questions (`npbIdentityDrafts`), then the write. A person nobody holds is
 *     CREATED with his stint, linked by his npb.jp id;
 *  3. a season that continues a stint extends it;
 *  4. for a person NB already held by his npb.jp id, a birth date that
 *     disagrees and a name NB does not know are suggestions (the missing birth
 *     date is the loader's gap-fill in step 2, the same rule). NEO-989: no
 *     birth date question for a settled player (`lib/settledBirthDate.ts`).
 * There is no cut: a player missing from a roster closes nothing.
 */
export const applyNpbRoster = internalMutation({
  args: {
    plan: v.boolean(),
    season: v.number(),
    teamId: v.id("teams"),
    /** The club's npb.jp code (the person's team in the NEO-701 test). */
    npbTeamCode: v.string(),
    loadStartedAt: v.number(),
    rows: v.array(rosterRowValidator),
    plannedKeys: v.optional(v.array(v.string())),
    plannedAdoptedKeys: v.optional(v.array(v.string())),
    plannedAskedKeys: v.optional(v.array(v.string())),
    nightShared: v.optional(v.array(v.id("players"))),
    /**
     * NEO-817: every npb.jp player id the club's roster page printed tonight,
     * before the unnameable were dropped here. Present in the nightly (the only
     * run there is); absent, the newest-id rule never runs (`takeNewestIds`).
     */
    fetchedIds: v.optional(v.array(v.string())),
    /** NEO-817: the ids among `fetchedIds` that share a normalised name with another one of the club's; never swapped in. */
    tiedIds: v.optional(v.array(v.string())),
  },
  returns: footballChunkResultValidator,
  handler: async (ctx, args) =>
    planOrApply(args.plan, async (write) => {
      const counts: Counter = {};
      const { season, teamId } = args;
      const sportId = await baseballSportId(ctx);

      // 1. What each person does to a career we already hold (read only).
      const alreadyPlanned = new Set(args.plan ? (args.plannedKeys ?? []) : []);
      const alreadyAdopted = new Set(args.plan ? (args.plannedAdoptedKeys ?? []) : []);
      const askedOpen = await openSourceIdentityKeys(
        ctx,
        NPB_ROSTER_SLOT,
        args.rows.map((r) => r.npbId),
      );
      if (args.plan) for (const key of args.plannedAskedKeys ?? []) askedOpen.add(key);
      // NEO-817: decided before the leave-alone below, which an open question on
      // exactly this person would otherwise make permanent. A plan decides the
      // same and writes nothing; it counts what the apply will do (never an id).
      const swapped = await takeNewestIds(ctx, {
        write,
        sportId,
        fetchedIds: args.fetchedIds,
        ...(args.tiedIds !== undefined ? { tiedIds: args.tiedIds } : {}),
        access: sourceIdAccess(NPB_ROSTER_SLOT),
        people: args.rows.map((row) => {
          const birthYear = datableBirthYear(row.birthDate);
          return {
            key: row.npbId,
            name: row.name,
            ...(birthYear !== undefined ? { birthYear } : {}),
          };
        }),
        teamId,
        season,
        ageSeason: season,
      });
      bump(counts, "idsSwapped", swapped.size);
      const askedIds: string[] = [];
      const plans: CorePlan[] = [];
      for (const [index, row] of args.rows.entries()) {
        const wire: CorePlan["wire"] = npbLoaderRow(
          row,
          { teamId, npbTeamCode: args.npbTeamCode, season },
          datableBirthYear(row.birthDate),
        );
        if (swapped.has(row.npbId) || askedOpen.has(row.npbId)) {
          plans.push({ index, row, holder: null, leftAlone: true, wire: { ...wire, stints: [] } });
          continue;
        }
        const holderIds = await playerIdsBySourceId(ctx, NPB_ROSTER_SLOT, row.npbId);
        const holder = holderIds.length === 1 ? await ctx.db.get(holderIds[0]) : null;
        const planned = holder === null && alreadyPlanned.has(row.npbId);
        let extend: CorePlan["extend"];
        let join: CorePlan["join"];
        if (planned) {
          bump(counts, "stintsAdded");
          wire.stints = [];
        } else if (holder) {
          const cls = classifyStint(holder.teamYears ?? [], { teamId, season });
          if (cls.kind === "present") wire.stints = [];
          else if (cls.kind === "extend") {
            wire.stints = [];
            extend = { index: cls.index, toYear: cls.toYear };
          } else if (cls.kind === "extend-back" || cls.kind === "bridge") {
            wire.stints = [];
            join = cls;
          }
        }
        plans.push({
          index,
          row,
          holder,
          ...(extend ? { extend } : {}),
          ...(join ? { join } : {}),
          ...(planned ? { planned } : {}),
          wire,
        });
      }

      // 2. Who is each person? The loader's own preview, then the link rule.
      let consumed = plans.length;
      const createdIds: string[] = [];
      const planTargets: NonNullable<FootballChunkResult["targets"]> = [];
      const toLoad = plans.filter((p) => !p.planned && !p.leftAlone);
      if (toLoad.length > 0) {
        const preview = await loadRosterPlayers(
          ctx,
          { sport: MLB_SYNC_SPORT, loadStartedAt: args.loadStartedAt, players: toLoad.map((p) => p.wire) },
          false,
        );
        if (preview.processed < toLoad.length) consumed = toLoad[preview.processed].index;
        const link = planNpbPlayerLinks(preview.results, new Set((args.nightShared ?? []).map(String)));
        planTargets.push(...link.targets.map((t) => ({ playerId: t.id, key: t.key })));
        const incoming = new Map<string, NpbIncomingPerson>(
          toLoad.map((p) => [
            p.wire.key,
            {
              sourceId: p.wire.sourceId,
              mlbName: p.row.name,
              ...(p.row.birthDate !== undefined && isBirthDate(p.row.birthDate)
                ? { mlbBirthDate: p.row.birthDate }
                : {}),
              rosterTeamId: teamId,
            },
          ]),
        );
        const facts = await sourceIdentityFacts(ctx, link, incoming, sportId);
        for (const draft of npbIdentityDrafts(link, incoming, season, facts)) {
          const outcome = await raise(ctx, counts, draft);
          if (draft.kind === "playerIdentity" && outcome !== "invalid" && draft.sourceId) {
            askedIds.push(draft.sourceId.value);
          }
        }

        const adoptBy = new Map(link.send.map((s) => [s.key, s] as const));
        const creates = new Set(preview.results.filter((r) => r.status === "would-create").map((r) => r.key));
        const sendPlans = toLoad
          .slice(0, preview.processed)
          .filter((p) => creates.has(p.wire.key) || adoptBy.has(p.wire.key));
        bump(counts, "held", preview.processed - sendPlans.length);

        if (sendPlans.length > 0) {
          const written = await loadRosterPlayers(
            ctx,
            {
              sport: MLB_SYNC_SPORT,
              loadStartedAt: args.loadStartedAt,
              players: sendPlans.map((p) => {
                const s = adoptBy.get(p.wire.key);
                return s?.how === "held" ? { ...p.wire, decision: { adopt: s.id } } : p.wire;
              }),
            },
            write,
          );
          for (const r of written.results) {
            if (r.status === "created" || r.status === "would-create") {
              bump(counts, "playersCreated");
              createdIds.push(r.key);
            } else if (r.status === "ambiguous" || r.status === "held") {
              bump(counts, "held");
            }
            if (r.filled?.includes("birthDate") && !alreadyAdopted.has(r.key)) {
              bump(counts, "birthDatesFilled");
            }
          }
          bump(counts, "stintsAdded", written.summary.stintsAdded);
          if (written.processed < sendPlans.length) consumed = sendPlans[written.processed].index;
        }
      }

      // 3. A season that continues a stint extends it, for the rows consumed.
      for (const p of plans.slice(0, consumed)) {
        if (!p.holder || (!p.join && !p.extend)) continue;
        const fresh = await ctx.db.get(p.holder._id);
        if (!fresh || !(await playerBelongsToSport(ctx, fresh, sportId))) continue;
        if (p.join) {
          const joined = applyBackOrBridge(fresh.teamYears ?? [], p.join, { teamId, season });
          if (!joined) continue;
          bump(counts, "stintsExtended");
          if (write) {
            await ctx.db.patch(fresh._id, { teamYears: sortTeamYears(joined), lastUpdated: Date.now() });
          }
          continue;
        }
        const ext = p.extend as NonNullable<CorePlan["extend"]>;
        const career = (fresh.teamYears ?? []).map((s) => ({ ...s }));
        const at = career[ext.index];
        // A playing stint extends only from a playing one.
        if (!at || at.teamId !== teamId || at.toYear !== season - 1 || at.role !== undefined) continue;
        career[ext.index] = { ...at, toYear: ext.toYear };
        bump(counts, "stintsExtended");
        if (write) {
          await ctx.db.patch(fresh._id, { teamYears: sortTeamYears(career), lastUpdated: Date.now() });
        }
      }

      // 4. The people half for a person NB already held by his npb.jp id.
      for (const p of plans.slice(0, consumed)) {
        if (!p.holder) continue;
        const live = await ctx.db.get(p.holder._id);
        if (!live) continue;
        const decided = planNpbPerson(
          {
            id: live._id,
            nameNormalized: live.nameNormalized,
            ...(live.aliases ? { aliases: live.aliases } : {}),
            ...(live.birthDate !== undefined ? { birthDate: live.birthDate } : {}),
            ...(live.birthYear !== undefined ? { birthYear: live.birthYear } : {}),
          },
          p.row,
          season,
        );
        if (decided.birth.kind === "suggest") await raise(ctx, counts, decided.birth.draft);
        if (decided.name) await raise(ctx, counts, decided.name);
      }

      return {
        counts,
        consumed,
        ...(args.plan ? { createdKeys: createdIds, askedKeys: askedIds, targets: planTargets } : {}),
      };
    }),
});

// ---------------------------------------------------------------------------
// Lease and state (`npbSyncState`)
// ---------------------------------------------------------------------------

/** The one pass row; it carries the run lease. */
const LEASE_PASS = "npbRosters" as const;

async function passRow(ctx: MutationCtx): Promise<Doc<"npbSyncState">> {
  const row = await ctx.db
    .query("npbSyncState")
    .withIndex("by_pass", (q) => q.eq("pass", LEASE_PASS))
    .first();
  if (row) return row;
  const id = await ctx.db.insert("npbSyncState", { pass: LEASE_PASS });
  return (await ctx.db.get(id)) as Doc<"npbSyncState">;
}

/** Take the run lease, or refuse when a live one is held. */
export const takeLease = internalMutation({
  args: { runId: v.string(), now: v.number() },
  returns: v.object({ ok: v.boolean() }),
  handler: async (ctx, args) => {
    const anchor = await passRow(ctx);
    if (anchor.lease && anchor.lease.expiresAt > args.now) return { ok: false };
    await ctx.db.patch(anchor._id, {
      lease: { runId: args.runId, expiresAt: args.now + NPB_SYNC_LEASE_MS },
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
      lease: { runId: args.runId, expiresAt: args.now + NPB_SYNC_LEASE_MS },
    });
    return true;
  },
});

/**
 * Record the run's `lastRun` and release the lease (`footballSyncWrites.finishRun`).
 * `lastSuccessStartedAt` moves only on a fully successful real run.
 */
export const finishRun = internalMutation({
  args: {
    runId: v.string(),
    startedAt: v.number(),
    finishedAt: v.number(),
    dryRun: v.boolean(),
    /** The latest season a roster page printed (absent: no roster was read). */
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
    pass: npbSyncPassValidator,
    lastSuccessStartedAt: v.optional(v.number()),
    lastRun: v.optional(syncLastRunValidator),
    leaseHeldUntil: v.optional(v.number()),
  }),
  handler: async (ctx) => {
    const row = await ctx.db
      .query("npbSyncState")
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
