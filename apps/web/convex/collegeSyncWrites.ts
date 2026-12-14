/**
 * NEO-772 (C4b) — the nightly college football sync's database half: every
 * read and write the night makes, as internal mutations and queries the action
 * (`collegeSync.ts`) calls. The port of `footballSyncWrites.ts` for
 * CollegeFootballData.com (CFBD); the pure rules are `lib/collegeSync/`, the
 * blob it reads is staged by `collegeSyncFetch.ts`.
 *
 * ## One code path for the plan and the apply (BC1, as MLB and football)
 *
 * A plan chunk is the SAME function as an apply chunk (`planOrApply`): the
 * loader runs with its own `write: false` preview, everything else is behind
 * `if (write)`, and the one thing a plan writes, a suggestion upsert, is rolled
 * back by the plan's closing throw (`ConvexError({ collegeSyncPlan })`).
 *
 * ## The flag
 *
 * Every apply mutation asserts `COLLEGE_SYNC_ENABLED === "true"` itself. A plan
 * chunk needs no flag (a dry run runs on any deployment).
 *
 * ## What is never done here
 *
 * No row is ever deleted or renamed. CFBD never overwrites NB data: a
 * difference is a suggestion, source-labelled `syncSource: "cfbd"`. Every write
 * is id-keyed: a roster person by the `cfbdAthleteId` slot, a coach by the
 * `cfbdCoachId` slot, a team by `teams.externalIds.cfbdTeamId` routed to its
 * era row by season. A rerun is 0 creates, 0 adds, 0 extends, 0 fills. There is
 * no people pass (CFBD has no birth date), no stint close (a missing row
 * closes nothing) and no `teamName` question (P5: an unlinked school waits).
 */
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
} from "./_generated/server";
import { isCollegeWorldTeam, loadRosterPlayers, readStintTeamFacts, type StintFactCaches } from "./bulkLoad";
import {
  footballChunkResultValidator,
  sourceIdentityFacts,
  type FootballChunkResult,
} from "./footballSyncWrites";
import {
  COLLEGE_COACH_SLOT,
  decideCollegeCoachIdentity,
  planCollegeCoachStint,
} from "./lib/collegeSync/coaches";
import {
  CFBD_SOURCE,
  COLLEGE_ROSTER_SLOT,
  collegeIdentityDrafts,
  decideCollegeBridge,
  planCollegePlayerLinks,
  slotTwinKeys,
  type CollegeBridgeHolder,
  type CollegeIncomingPerson,
  type RosterLinkResult,
  type TwinAnchorPlayer,
} from "./lib/collegeSync/identity";
import { collegeLoaderRow, sameNameRunStart, type CollegeCoachEntry } from "./lib/collegeSync/rows";
import {
  applyBackOrBridge,
  applyUndatedFill,
  planCollegeStint,
  planUndatedFill,
  type StintClass,
  type UndatedFill,
} from "./lib/collegeSync/stints";
import { FOOTBALL_SYNC_SPORT, footballSportId } from "./lib/footballSync/sportRow";
import { detectNflTeam } from "./lib/footballSync/teams";
import {
  collegeHistoryValidator,
  footballSyncPassValidator,
  syncLastRunValidator,
  type FootballSyncPass,
} from "./lib/footballSync/state";
import { emptyCounts, lastRunCounts, type SyncCounts } from "./lib/mlbSync/runCounts";
import { truncateSyncError } from "./lib/mlbSyncSuggestion";
import type { PlayerSourceSlot } from "./lib/sourceSlots";
import { playerIdsBySourceId, sourceIdsOfPlayer } from "./lib/playerSourceIds";
import { openSourceIdentityKeys } from "./mlbSyncSuggestions";
import { bump, raise, raiseManagerOverlap, rosterNameIsUsable, type Counter } from "./mlbSyncWrites";
import { sortTeamYears } from "../lib/players/team-tenure";
import { normalizePlayerName, playerBelongsToSport, sameNamePlayers } from "./players";

/** How long a run holds the lease; each step renews it (= FOOTBALL_SYNC_LEASE_MS). */
export const COLLEGE_SYNC_LEASE_MS = 2 * 60 * 60 * 1000;
/** Team ids asked about per `detectTeams` query (= FOOTBALL_DETECT_CHUNK). */
export const COLLEGE_DETECT_CHUNK = 50;

const TEAM_ERA_READ_LIMIT = 32;

export const collegeFlagOn = (): boolean => process.env.COLLEGE_SYNC_ENABLED === "true";

/** `footballSyncWrites.planOrApply`, under the college flag, with the plan carried in `collegeSyncPlan`. */
async function planOrApply(
  plan: boolean,
  run: (write: boolean) => Promise<FootballChunkResult>,
): Promise<FootballChunkResult> {
  if (!plan && !collegeFlagOn()) {
    throw new ConvexError("The college football sync is off (COLLEGE_SYNC_ENABLED is not true).");
  }
  const out = await run(!plan);
  if (plan) throw new ConvexError({ collegeSyncPlan: out });
  return out;
}

// ---------------------------------------------------------------------------
// Teams (read by CFBD team id, routed by season)
// ---------------------------------------------------------------------------

const detectionValidator = v.object({
  cfbdTeamId: v.number(),
  state: v.union(v.literal("present"), v.literal("unknown"), v.literal("ambiguous")),
  eraId: v.optional(v.id("teams")),
});

/**
 * P5 — which NB team each CFBD team id means in `season` (read only). The id is
 * read from `teams.externalIds.cfbdTeamId` and the season picks among a
 * school's era rows exactly as the football night's code does
 * (`detectNflTeam`). An unknown or ambiguous id is not linked: an FBS or FCS
 * school's rows wait (listed by the night), any other classification is
 * counted only. Nothing is created.
 */
export const detectTeams = internalQuery({
  args: { cfbdTeamIds: v.array(v.number()), season: v.number() },
  returns: v.array(detectionValidator),
  handler: async (ctx, args) => {
    const sportId = await footballSportId(ctx);
    const out = [];
    for (const cfbdTeamId of new Set(args.cfbdTeamIds)) {
      const held = await ctx.db
        .query("teams")
        .withIndex("by_cfbd_team_id", (q) => q.eq("externalIds.cfbdTeamId", cfbdTeamId))
        .take(TEAM_ERA_READ_LIMIT);
      const rows = held.filter((r) => r.sportId === sportId);
      const d = detectNflTeam(
        String(cfbdTeamId),
        args.season,
        rows.map((t) => ({ id: t._id, ...(t.yearsActive ? { yearsActive: t.yearsActive } : {}) })),
      );
      out.push({ cfbdTeamId, state: d.state, ...(d.state === "present" ? { eraId: d.eraId } : {}) });
    }
    return out;
  },
});

// ---------------------------------------------------------------------------
// Rosters (D3, D8, D16)
// ---------------------------------------------------------------------------

const rosterRowValidator = v.object({
  cfbdId: v.string(),
  name: v.string(),
});

type RosterRow = { cfbdId: string; name: string };

/** One person after step 1: what he does to a career NB already holds (`footballSyncWrites.CorePlan`). */
type CorePlan = {
  index: number;
  row: RosterRow;
  wire: ReturnType<typeof collegeLoaderRow> & { decision?: { adopt: Id<"players"> } };
  holder: Doc<"players"> | null;
  extend?: { index: number; toYear: number };
  join?: Extract<StintClass, { kind: "extend-back" | "bridge" }>;
  /** D16 (P7a): the one undated stint of this team the season dates. */
  fill?: UndatedFill;
  planned?: boolean;
  leftAlone?: boolean;
};

/**
 * NEO-806: read what `slotTwinKeys` needs of the players this chunk's rows
 * reached by the bridge or the cfbd slot, and run it. Nothing is read when no
 * row would be created (there is no twin to find).
 */
async function collegeSlotTwinKeys(
  ctx: MutationCtx,
  results: ReadonlyArray<RosterLinkResult>,
  rows: ReadonlyArray<CorePlan>,
): Promise<Set<string>> {
  // A twin is a row the loader would create, or (NEO-822) one it found by name.
  const mayTwin = (r: RosterLinkResult) =>
    r.status === "would-create" ||
    r.status === "held" ||
    ((r.status === "would-adopt" || r.status === "adopted") &&
      r.matchedBy !== "decision" &&
      r.matchedBy !== COLLEGE_ROSTER_SLOT);
  if (!results.some(mayTwin)) return new Set();
  const players = new Map<Id<"players">, TwinAnchorPlayer>();
  for (const r of results) {
    if ((r.status !== "would-adopt" && r.status !== "adopted") || !r.playerId) continue;
    if (r.matchedBy !== "decision" && r.matchedBy !== COLLEGE_ROSTER_SLOT) continue;
    if (players.has(r.playerId)) continue;
    const player = await ctx.db.get(r.playerId);
    if (!player) continue;
    players.set(r.playerId, {
      nameNormalized: player.nameNormalized,
      ...(player.aliases ? { aliases: player.aliases } : {}),
      hasNflId: (await sourceIdsOfPlayer(ctx, r.playerId)).gsisId !== undefined,
    });
  }
  return slotTwinKeys(results, new Map(rows.map((p) => [p.wire.key, p.row.name] as const)), players);
}

/**
 * One team's roster rows for the season. The port of
 * `footballSyncWrites.applyRoster` (279-541) over the college rules (D8):
 *  1. what each person does to a career NB holds, found by his `cfbdAthleteId`
 *     slot: the D16 fill first (one undated stint of this team gets {S,S}),
 *     else production's `classifyStint`; a person no NB player holds by that
 *     slot goes through the id bridge (CFBD's athlete id is ESPN's, so one NB
 *     player holding it in `espnAthleteId`, with the names agreeing, is that
 *     player; the names disagreeing or a holder outside football is a
 *     `playerIdentity` question);
 *  2. who he is: the loader's preview (the NEO-701 fit in the college world,
 *     keyed on `cfbdTeamId`, with candidates holding a CFBD id dropped), then
 *     the link rule (`planCollegePlayerLinks`), questions
 *     (`collegeIdentityDrafts`), then the write. A person nobody holds is
 *     CREATED only when `creates` (an FBS or FCS team); another
 *     classification only adopts and extends;
 *  3. a season that continues a stint extends it, and a player the loader
 *     adopted in this chunk (bridge or name) whose one undated stint of this
 *     team is still undated gets it dated (D16, P7b: the loader counts an
 *     undated stint as present, so it adds nothing for him).
 */
export const applyCollegeRoster = internalMutation({
  args: {
    plan: v.boolean(),
    season: v.number(),
    teamId: v.id("teams"),
    /** The CFBD team id of `teamId` (the person's team in the NEO-701 fit). */
    cfbdTeamId: v.number(),
    /** True for an FBS or FCS team: a person nobody holds is created. */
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
    planOrApply(args.plan, async (write) => {
      const counts: Counter = {};
      const { season, teamId } = args;
      const sportId = await footballSportId(ctx);

      // 1. What each person does to a career we already hold (read only).
      const alreadyPlanned = new Set(args.plan ? (args.plannedKeys ?? []) : []);
      const askedOpen = await openSourceIdentityKeys(
        ctx,
        COLLEGE_ROSTER_SLOT,
        args.rows.map((r) => r.cfbdId),
      );
      if (args.plan) for (const key of args.plannedAskedKeys ?? []) askedOpen.add(key);
      const askedIds: string[] = [];
      const plans: CorePlan[] = [];
      for (const [index, row] of args.rows.entries()) {
        const wire: CorePlan["wire"] = collegeLoaderRow({ ...row, cfbdTeamId: args.cfbdTeamId }, teamId, season);
        if (askedOpen.has(row.cfbdId)) {
          plans.push({ index, row, holder: null, leftAlone: true, wire: { ...wire, stints: [] } });
          continue;
        }
        const holderIds = await playerIdsBySourceId(ctx, COLLEGE_ROSTER_SLOT, row.cfbdId);
        const holder = holderIds.length === 1 ? await ctx.db.get(holderIds[0]) : null;
        const planned = holder === null && alreadyPlanned.has(row.cfbdId);
        let extend: CorePlan["extend"];
        let join: CorePlan["join"];
        let fill: CorePlan["fill"];
        if (planned) {
          bump(counts, "stintsAdded");
          wire.stints = [];
        } else if (holder) {
          const cls = planCollegeStint(holder.teamYears ?? [], teamId, season);
          if (cls.kind === "fill") {
            wire.stints = [];
            fill = cls;
          } else if (cls.kind === "present") wire.stints = [];
          else if (cls.kind === "extend") {
            wire.stints = [];
            extend = { index: cls.index, toYear: cls.toYear };
          } else if (cls.kind === "extend-back" || cls.kind === "bridge") {
            wire.stints = [];
            join = cls;
          }
        } else if (holderIds.length === 0) {
          // D8 step 2, the id bridge (ESPN's id is a link; this is its one read).
          const espnHolders = await playerIdsBySourceId(ctx, "espnAthleteId", row.cfbdId);
          const holders: CollegeBridgeHolder[] = [];
          for (const id of espnHolders) {
            const other = await ctx.db.get(id);
            if (!other) continue;
            holders.push({
              id: other._id,
              nameNormalized: other.nameNormalized,
              ...(other.aliases ? { aliases: other.aliases } : {}),
              outsideFootball: !(await playerBelongsToSport(ctx, other, sportId)),
            });
          }
          const bridge = decideCollegeBridge({ row, holders, season, teamId });
          if (bridge.kind === "adopt") {
            wire.decision = { adopt: bridge.playerId };
          } else if (bridge.kind === "ask") {
            const outcome = await raise(ctx, counts, bridge.draft);
            if (outcome !== "invalid") askedIds.push(row.cfbdId);
            plans.push({ index, row, holder: null, leftAlone: true, wire: { ...wire, stints: [] } });
            continue;
          }
        }
        plans.push({
          index,
          row,
          holder,
          ...(extend ? { extend } : {}),
          ...(join ? { join } : {}),
          ...(fill ? { fill } : {}),
          ...(planned ? { planned } : {}),
          wire,
        });
      }

      // 2. Who is each person? The loader's own preview, then the link rule.
      let consumed = plans.length;
      const createdIds: string[] = [];
      const planTargets: NonNullable<FootballChunkResult["targets"]> = [];
      /** NB players the loader adopted in this chunk (not found by the slot): D16 (b) dates their undated stint. */
      const adoptedNow: Id<"players">[] = [];
      const toLoad = plans.filter((p) => !p.planned && !p.leftAlone);
      if (toLoad.length > 0) {
        const preview = await loadRosterPlayers(
          ctx,
          { sport: FOOTBALL_SYNC_SPORT, loadStartedAt: args.loadStartedAt, players: toLoad.map((p) => p.wire) },
          false,
        );
        // NEO-806: the loader's own budget may stop inside a run of one name; the call
        // then stops before the run, so a twin is never planned apart from its anchor.
        const processed =
          preview.processed < toLoad.length
            ? sameNameRunStart(toLoad, (p) => p.row.name, preview.processed)
            : preview.processed;
        if (processed < toLoad.length) consumed = toLoad[processed].index;
        const loadedKeys = new Set(toLoad.slice(0, processed).map((p) => p.wire.key));
        const previewResults = preview.results.filter((r) => loadedKeys.has(r.key));
        // NEO-806: a row the loader would create that is the name twin of the one
        // NFL-id row of this run is left out entirely (see `slotTwinKeys`).
        const twinKeys = await collegeSlotTwinKeys(ctx, previewResults, toLoad);
        const results = previewResults.filter((r) => !twinKeys.has(r.key));
        const link = planCollegePlayerLinks(results, new Set((args.nightShared ?? []).map(String)));
        planTargets.push(...link.targets.map((t) => ({ playerId: t.id, key: t.key })));
        const incoming = new Map<string, CollegeIncomingPerson>(
          toLoad.map((p) => [
            p.wire.key,
            { sourceId: p.wire.sourceId, mlbName: p.row.name, rosterTeamId: teamId },
          ]),
        );
        const facts = await sourceIdentityFacts(ctx, link, incoming, sportId);
        for (const draft of collegeIdentityDrafts(link, incoming, season, facts)) {
          const outcome = await raise(ctx, counts, draft);
          if (draft.kind === "playerIdentity" && outcome !== "invalid" && draft.sourceId) {
            askedIds.push(draft.sourceId.value);
          }
        }

        const adoptBy = new Map(link.send.map((s) => [s.key, s] as const));
        const creates = new Set(
          results.filter((r) => r.status === "would-create").map((r) => r.key),
        );
        // Another classification creates no one (D8 step 4): only an adopt is sent.
        const sendPlans = toLoad
          .slice(0, processed)
          .filter((p) => (args.creates && creates.has(p.wire.key)) || adoptBy.has(p.wire.key));
        const notCreated = toLoad
          .slice(0, processed)
          .filter((p) => !args.creates && creates.has(p.wire.key)).length;
        bump(counts, "skippedNotFbsFcs", notCreated);
        bump(counts, "held", processed - sendPlans.length - notCreated);

        // Risk 1 (build plan §7): how many adopts were by name, and how many of
        // those onto a player with no college stint. Read before the write.
        const byNameIds = new Set<Id<"players">>();
        for (const r of results) {
          if (
            (r.status === "would-adopt" || r.status === "adopted") &&
            (r.matchedBy === "name" || r.matchedBy === "alias") &&
            r.playerId &&
            adoptBy.has(r.key)
          ) {
            byNameIds.add(r.playerId);
          }
        }
        for (const s of link.send) if (s.how === "held") byNameIds.add(s.id);
        if (byNameIds.size > 0) {
          const caches: StintFactCaches = { teams: new Map(), leagueLevels: new Map() };
          for (const id of byNameIds) {
            bump(counts, "adoptedByName");
            const player = await ctx.db.get(id);
            if (!player) continue;
            const teamFacts = await readStintTeamFacts(ctx, player, sportId, caches, () => undefined);
            if (!teamFacts.some((f) => isCollegeWorldTeam(f))) bump(counts, "adoptedByNameNoCollegeStint");
          }
        }

        if (sendPlans.length > 0) {
          const written = await loadRosterPlayers(
            ctx,
            {
              sport: FOOTBALL_SYNC_SPORT,
              loadStartedAt: args.loadStartedAt,
              players: sendPlans.map((p) => {
                const s = adoptBy.get(p.wire.key);
                return s?.how === "held" ? { ...p.wire, decision: { adopt: s.id } } : p.wire;
              }),
            },
            write,
          );
          const holderOf = new Map(sendPlans.map((p) => [p.wire.key, p.holder] as const));
          for (const r of written.results) {
            if (r.status === "created" || r.status === "would-create") {
              bump(counts, "playersCreated");
              createdIds.push(r.key);
            } else if (r.status === "ambiguous" || r.status === "held") {
              bump(counts, "held");
            } else if (
              (r.status === "adopted" || r.status === "would-adopt") &&
              r.playerId !== null &&
              holderOf.get(r.key) === null
            ) {
              adoptedNow.push(r.playerId);
            }
          }
          bump(counts, "stintsAdded", written.summary.stintsAdded);
          if (written.processed < sendPlans.length) consumed = sendPlans[written.processed].index;
        }
      }

      // 3. A season that continues a stint extends it (and D16's fill dates an
      // undated one), for the rows consumed.
      for (const p of plans.slice(0, consumed)) {
        if (!p.holder || (!p.join && !p.extend && !p.fill)) continue;
        const fresh = await ctx.db.get(p.holder._id);
        if (!fresh || !(await playerBelongsToSport(ctx, fresh, sportId))) continue;
        if (p.fill) {
          const filled = applyUndatedFill(fresh.teamYears ?? [], p.fill, { teamId });
          if (!filled) continue;
          bump(counts, "stintsExtended");
          bump(counts, "undatedStintsFilled");
          if (write) {
            await ctx.db.patch(fresh._id, { teamYears: sortTeamYears(filled), lastUpdated: Date.now() });
          }
          continue;
        }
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

      // D16 (b), P7b: a player adopted in this chunk by the bridge or a name.
      for (const id of adoptedNow) {
        const fresh = await ctx.db.get(id);
        if (!fresh || !(await playerBelongsToSport(ctx, fresh, sportId))) continue;
        const fill = planUndatedFill(fresh.teamYears ?? [], { teamId, season });
        if (!fill) continue;
        const filled = applyUndatedFill(fresh.teamYears ?? [], fill, { teamId });
        if (!filled) continue;
        bump(counts, "stintsExtended");
        bump(counts, "undatedStintsFilled");
        if (write) {
          await ctx.db.patch(fresh._id, { teamYears: sortTeamYears(filled), lastUpdated: Date.now() });
        }
      }

      return {
        counts,
        consumed,
        ...(args.plan ? { createdKeys: createdIds, askedKeys: askedIds, targets: planTargets } : {}),
      };
    }),
});

// ---------------------------------------------------------------------------
// Head coaches (D17, D19)
// ---------------------------------------------------------------------------

const coachEntryValidator = v.object({
  coachId: v.number(),
  /** The `cfbdCoachId` slot value: the id's decimal text. */
  coachKey: v.string(),
  name: v.string(),
  cfbdTeamId: v.number(),
  games: v.number(),
});

/**
 * The key a coach carries in the plan's `createdKeys` / `askedKeys`. Coach ids
 * and athlete ids are separate id spaces whose text can coincide, and both
 * passes share the night's carry, so a coach's key is prefixed.
 */
export const coachCarryKey = (coachKey: string): string => `c:${coachKey}`;
const coachKeysIn = (keys: ReadonlyArray<string> | undefined): string[] =>
  (keys ?? []).filter((k) => k.startsWith("c:")).map((k) => k.slice(2));

/** What a coach question says of him: his key and the season's team (no weeks). */
function coachIncoming(e: CollegeCoachEntry, teamId: Id<"teams">): CollegeIncomingPerson {
  return {
    sourceId: { slot: COLLEGE_COACH_SLOT, value: e.coachKey },
    mlbName: e.name,
    source: "manager",
    rosterTeamId: teamId,
  };
}

/**
 * One team's head coaches for the season (D17, D19). The port of
 * `footballSyncWrites.applyCoaches` (577-761): each coach is decided by
 * `decideCollegeCoachIdentity` (slot, then a question for any name candidate,
 * then a create), and his stint is production's manager stint:
 *  - a new stint goes through the loader by his `cfbdCoachId` slot;
 *  - a season that continues a manager stint extends it (a manager stint only
 *    from a manager stint);
 *  - every manager write raises `managerPlayingOverlap` when a playing stint
 *    on that team covers the season (NEO-678), as CFBD's question;
 *  - nothing closes a coach stint.
 * The coach pass runs after the roster pass, so the overlap check sees the
 * season's playing stints. Only FBS and FCS teams reach it with a create (the
 * night routes the team; CFBD lists FBS coaches only).
 */
export const applyCollegeCoaches = internalMutation({
  args: {
    plan: v.boolean(),
    season: v.number(),
    teamId: v.id("teams"),
    creates: v.boolean(),
    loadStartedAt: v.number(),
    entries: v.array(coachEntryValidator),
    plannedKeys: v.optional(v.array(v.string())),
    plannedAskedKeys: v.optional(v.array(v.string())),
  },
  returns: footballChunkResultValidator,
  handler: async (ctx, args) =>
    planOrApply(args.plan, async (write) => {
      const counts: Counter = {};
      const { season, teamId } = args;
      const sportId = await footballSportId(ctx);
      const role = "manager" as const;
      const alreadyPlanned = new Set(args.plan ? coachKeysIn(args.plannedKeys) : []);
      const askedOpen = await openSourceIdentityKeys(
        ctx,
        COLLEGE_COACH_SLOT,
        args.entries.map((e) => e.coachKey),
      );
      if (args.plan) for (const key of coachKeysIn(args.plannedAskedKeys)) askedOpen.add(key);
      const createdKeys: string[] = [];
      const askedKeys: string[] = [];
      const toLoad: Array<{
        key: string;
        name: string;
        sourceId: { slot: PlayerSourceSlot; value: string };
        stints: Array<{ teamId: Id<"teams">; fromYear: number; toYear: number; role: "manager" }>;
      }> = [];
      /** What a question about each loaded coach says (`collegeIdentityDrafts`). */
      const incoming = new Map<string, CollegeIncomingPerson>();

      for (const e of args.entries) {
        if (askedOpen.has(e.coachKey)) continue;
        const slotHolders = await playerIdsBySourceId(ctx, COLLEGE_COACH_SLOT, e.coachKey);
        let nameCandidates: Id<"players">[] = [];
        const holdsOtherCoachKey = new Set<Id<"players">>();
        if (slotHolders.length === 0) {
          let key: string | null = null;
          try {
            key = normalizePlayerName(e.name);
          } catch {
            key = null;
          }
          if (key) {
            nameCandidates = (await sameNamePlayers(ctx, key, sportId)).map((p) => p._id);
            for (const id of nameCandidates) {
              const held = (await sourceIdsOfPlayer(ctx, id)).cfbdCoachId;
              if (held !== undefined && held !== e.coachKey) holdsOtherCoachKey.add(id);
            }
          }
        }
        const decided = decideCollegeCoachIdentity(e, { slotHolders, nameCandidates, holdsOtherCoachKey }, season, teamId);
        const stint = { teamId, fromYear: season, toYear: season, role };
        const sourceId = { slot: COLLEGE_COACH_SLOT as PlayerSourceSlot, value: e.coachKey };

        if (decided.kind === "ask") {
          const outcome = await raise(ctx, counts, decided.draft);
          if (outcome !== "invalid") askedKeys.push(coachCarryKey(e.coachKey));
          continue;
        }
        if (decided.kind === "create") {
          if (!args.creates) {
            bump(counts, "skippedNotFbsFcs");
            continue;
          }
          if (alreadyPlanned.has(e.coachKey)) {
            bump(counts, "stintsAdded");
            continue;
          }
          if (!rosterNameIsUsable(e.name)) {
            bump(counts, "held");
            continue;
          }
          // No decision, as MLB's manager rows: the loader's own rule decides.
          toLoad.push({ key: e.coachKey, name: e.name, sourceId, stints: [stint] });
          incoming.set(e.coachKey, coachIncoming(e, teamId));
          continue;
        }

        // Linked by the slot: what the season does to his career.
        const player = await ctx.db.get(decided.playerId);
        if (!player) continue;
        const cls = planCollegeCoachStint(player.teamYears ?? [], teamId, season);
        if (cls.kind === "present") continue;
        if (cls.kind === "new") {
          toLoad.push({ key: e.coachKey, name: player.name, sourceId, stints: [stint] });
          incoming.set(e.coachKey, coachIncoming(e, teamId));
          continue;
        }
        let next: NonNullable<Doc<"players">["teamYears"]> | null = null;
        if (cls.kind === "extend") {
          const career = (player.teamYears ?? []).map((s) => ({ ...s }));
          const at = career[cls.index];
          // A manager stint extends only from a manager stint.
          if (at && at.teamId === teamId && at.toYear === season - 1 && at.role === role) {
            career[cls.index] = { ...at, toYear: cls.toYear };
            next = career;
          }
        } else if (cls.kind === "extend-back" || cls.kind === "bridge") {
          next = applyBackOrBridge(player.teamYears ?? [], cls, { teamId, season, role });
        }
        if (!next) continue;
        bump(counts, "stintsExtended");
        await raiseManagerOverlap(ctx, counts, player, teamId, season, CFBD_SOURCE);
        if (write) {
          await ctx.db.patch(player._id, { teamYears: sortTeamYears(next), lastUpdated: Date.now() });
        }
      }

      let consumed = args.entries.length;
      if (toLoad.length > 0) {
        // The loader's own preview, then the link rule; a person it holds goes
        // to the operator as a question and is not sent.
        const preview = await loadRosterPlayers(
          ctx,
          { sport: FOOTBALL_SYNC_SPORT, loadStartedAt: args.loadStartedAt, players: toLoad },
          false,
        );
        // A partial load leaves the rest for the next run (the stint is id-keyed).
        if (preview.processed < toLoad.length) consumed = preview.processed;
        const link = planCollegePlayerLinks(preview.results);
        const facts = await sourceIdentityFacts(ctx, link, incoming, sportId);
        for (const draft of collegeIdentityDrafts(link, incoming, season, facts)) {
          const outcome = await raise(ctx, counts, draft);
          if (draft.kind === "playerIdentity" && outcome !== "invalid" && draft.sourceId) {
            askedKeys.push(coachCarryKey(draft.sourceId.value));
          }
        }
        const adoptBy = new Map(link.send.map((s) => [s.key, s] as const));
        const creates = new Set(
          preview.results.filter((r) => r.status === "would-create").map((r) => r.key),
        );
        const sendPlans = toLoad
          .slice(0, preview.processed)
          .filter((p) => creates.has(p.key) || adoptBy.has(p.key));
        bump(counts, "held", preview.processed - sendPlans.length);
        if (sendPlans.length === 0) {
          return { counts, consumed, ...(args.plan ? { createdKeys, askedKeys } : {}) };
        }
        const written = await loadRosterPlayers(
          ctx,
          {
            sport: FOOTBALL_SYNC_SPORT,
            loadStartedAt: args.loadStartedAt,
            players: sendPlans.map((p) => {
              const s = adoptBy.get(p.key);
              return s?.how === "held" ? { ...p, decision: { adopt: s.id } } : p;
            }),
          },
          write,
        );
        if (written.processed < sendPlans.length) {
          consumed = Math.min(consumed, toLoad.indexOf(sendPlans[written.processed]));
        }
        for (const r of written.results) {
          if (r.status === "created" || r.status === "would-create") {
            bump(counts, "playersCreated");
            createdKeys.push(coachCarryKey(r.key));
          } else if (r.status === "ambiguous" || r.status === "held") {
            bump(counts, "held");
          }
          // NEO-678: a manager stint written onto a player NB already held.
          if ((r.status !== "adopted" && r.status !== "would-adopt") || r.playerId === null) continue;
          for (const st of r.stints) {
            if ((st.outcome !== "added" && st.outcome !== "would-add") || st.teamId === undefined) continue;
            const player = await ctx.db.get(r.playerId);
            if (player) await raiseManagerOverlap(ctx, counts, player, st.teamId, season, CFBD_SOURCE);
          }
        }
        bump(counts, "stintsAdded", written.summary.stintsAdded);
      }
      return {
        counts,
        consumed,
        ...(args.plan ? { createdKeys, askedKeys } : {}),
      };
    }),
});

// ---------------------------------------------------------------------------
// Lease and state (`footballSyncState`, the college rows)
// ---------------------------------------------------------------------------

/** The pass row that carries the college run lease (and the CFBD month counter and staged blob). */
const LEASE_PASS: FootballSyncPass = "collegeRosters";
/** The nightly's passes (the history has its own row). */
export const COLLEGE_NIGHT_PASSES = ["collegeRosters", "collegeCoaches"] as const;
export type CollegeNightPass = (typeof COLLEGE_NIGHT_PASSES)[number];

async function passRow(ctx: MutationCtx, pass: FootballSyncPass): Promise<Doc<"footballSyncState">> {
  const row = await ctx.db
    .query("footballSyncState")
    .withIndex("by_pass", (q) => q.eq("pass", pass))
    .first();
  if (row) return row;
  const id = await ctx.db.insert("footballSyncState", { pass });
  return (await ctx.db.get(id)) as Doc<"footballSyncState">;
}

/** Take the college run lease, or refuse when a live one is held. */
export const takeLease = internalMutation({
  args: { runId: v.string(), now: v.number() },
  returns: v.object({ ok: v.boolean() }),
  handler: async (ctx, args) => {
    const anchor = await passRow(ctx, LEASE_PASS);
    if (anchor.lease && anchor.lease.expiresAt > args.now) return { ok: false };
    await ctx.db.patch(anchor._id, {
      lease: { runId: args.runId, expiresAt: args.now + COLLEGE_SYNC_LEASE_MS },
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
      lease: { runId: args.runId, expiresAt: args.now + COLLEGE_SYNC_LEASE_MS },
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
 * Record each pass's `lastRun` and release the lease (`footballSyncWrites.finishRun`).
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
    passes: v.object({ collegeRosters: passOutcomeValidator, collegeCoaches: passOutcomeValidator }),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    for (const pass of COLLEGE_NIGHT_PASSES) {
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

/** Ops: the pass rows plus the CFBD month counter, for the runbook's "reading lastRun". Internal only. */
export const readState = internalQuery({
  args: {},
  returns: v.array(
    v.object({
      pass: footballSyncPassValidator,
      lastSuccessStartedAt: v.optional(v.number()),
      lastRun: v.optional(syncLastRunValidator),
      leaseHeldUntil: v.optional(v.number()),
      /** The lease row only: CFBD calls reserved this UTC month. */
      cfbdCalls: v.optional(v.object({ month: v.string(), calls: v.number() })),
      /** The lease row only: a staged blob is on file (a run in flight, or an orphan the next run clears). */
      blobStaged: v.optional(v.boolean()),
    }),
  ),
  handler: async (ctx) => {
    const out = [];
    for (const pass of COLLEGE_NIGHT_PASSES) {
      const row = await ctx.db
        .query("footballSyncState")
        .withIndex("by_pass", (q) => q.eq("pass", pass))
        .first();
      out.push({
        pass,
        ...(row?.lastSuccessStartedAt !== undefined ? { lastSuccessStartedAt: row.lastSuccessStartedAt } : {}),
        ...(row?.lastRun ? { lastRun: row.lastRun } : {}),
        ...(row?.lease ? { leaseHeldUntil: row.lease.expiresAt } : {}),
        ...(pass === LEASE_PASS && row?.cfbdCalls ? { cfbdCalls: row.cfbdCalls } : {}),
        ...(pass === LEASE_PASS ? { blobStaged: row?.cfbdStagedBlob !== undefined } : {}),
      });
    }
    return out;
  },
});

/**
 * P11 — the college history run's record (`footballSyncWrites.recordCoachHistory`).
 * Written on the `collegeHistory` row after every season and at the end; it
 * never touches the nightly's rows. `release` frees the run lease. Returns
 * false, writing nothing, when this run no longer holds the lease.
 */
export const recordHistory = internalMutation({
  args: {
    runId: v.string(),
    history: collegeHistoryValidator,
    lastRun: v.optional(syncLastRunValidator),
    release: v.boolean(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const anchor = await passRow(ctx, LEASE_PASS);
    if (anchor.lease?.runId !== args.runId) return false;
    const row = await passRow(ctx, "collegeHistory");
    await ctx.db.patch(row._id, {
      collegeHistory: args.history,
      ...(args.lastRun ? { lastRun: args.lastRun } : {}),
    });
    if (args.release) await ctx.db.patch(anchor._id, { lease: undefined });
    return true;
  },
});

/** Ops: the college history run's record, for the runbook. Internal only. */
export const readHistory = internalQuery({
  args: {},
  returns: v.union(
    v.null(),
    v.object({
      lastRun: v.optional(syncLastRunValidator),
      history: v.optional(collegeHistoryValidator),
      leaseHeldUntil: v.optional(v.number()),
    }),
  ),
  handler: async (ctx) => {
    const row = await ctx.db
      .query("footballSyncState")
      .withIndex("by_pass", (q) => q.eq("pass", "collegeHistory"))
      .first();
    const anchor = await ctx.db
      .query("footballSyncState")
      .withIndex("by_pass", (q) => q.eq("pass", LEASE_PASS))
      .first();
    if (!row) return null;
    return {
      ...(row.lastRun ? { lastRun: row.lastRun } : {}),
      ...(row.collegeHistory ? { history: row.collegeHistory } : {}),
      ...(anchor?.lease ? { leaseHeldUntil: anchor.lease.expiresAt } : {}),
    };
  },
});
