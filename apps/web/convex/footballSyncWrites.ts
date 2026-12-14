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
import { assertBulkLoadArmed, loadRosterPlayers } from "./bulkLoad";
import { isBirthDate } from "./lib/birthDate";
import {
  footballCoachHistoryValidator,
  footballSyncPassValidator,
  syncLastRunValidator,
  type FootballSyncPass,
} from "./lib/footballSync/state";
import { FOOTBALL_SYNC_SPORT, footballSportId } from "./lib/footballSync/sportRow";
import { detectNflTeam } from "./lib/footballSync/teams";
import { applyBackOrBridge, classifyStint, planCut, type StintClass } from "./lib/footballSync/stints";
import { planNflPerson, NFLVERSE_SOURCE } from "./lib/footballSync/people";
import {
  NFL_ROSTER_SLOT,
  nflIdentityDrafts,
  planNflPlayerLinks,
  type IdentityFacts,
  type LinkPlan,
  type NflIncomingPerson,
} from "./lib/footballSync/identity";
import { decideCoachIdentity, planCoachStint } from "./lib/footballSync/coaches";
import { lastRunCounts, emptyCounts, type SyncCounts } from "./lib/mlbSync/runCounts";
import { capIdentityCandidates, truncateSyncError } from "./lib/mlbSyncSuggestion";
import {
  isEspnAthleteId,
  isGsisId,
  playerSlotHoldsMany,
  type PlayerSourceSlot,
} from "./lib/sourceSlots";
import {
  linkPlayerSourceId,
  playerIdsBySourceId,
  sourceIdsOfPlayer,
} from "./lib/playerSourceIds";
import { openSourceIdentityKeys } from "./mlbSyncSuggestions";
import {
  bump,
  datableBirthYear,
  raise,
  raiseManagerOverlap,
  rosterNameIsUsable,
  type Counter,
} from "./mlbSyncWrites";
import { sortTeamYears } from "../lib/players/team-tenure";
import { normalizePlayerName, playerBelongsToSport, sameNamePlayers } from "./players";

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
 * Normalised-name agreement, as `suggestionStillHolds`' `nameDiffers` reads it:
 * the name or an alias. Exported for the college night's bridge (NEO-772),
 * which calls this one rather than keeping a copy.
 */
export function namesAgree(
  incoming: string,
  player: { nameNormalized: string; aliases?: ReadonlyArray<string> },
): boolean {
  let key: string;
  try {
    key = normalizePlayerName(incoming);
  } catch {
    return false;
  }
  if (key === player.nameNormalized) return true;
  return (player.aliases ?? []).some((a) => {
    try {
      return normalizePlayerName(a) === key;
    } catch {
      return false;
    }
  });
}

/**
 * What the live rows say about each held group's incoming source person, for
 * `nflIdentityDrafts`: `mlbSyncWrites.identityFacts` (727-778) with the
 * person's slot read through `playerSourceIds` in place of `by_mlbam_id`.
 */
export async function sourceIdentityFacts(
  ctx: QueryCtx | MutationCtx,
  link: LinkPlan,
  incoming: ReadonlyMap<string, NflIncomingPerson>,
  sportId: Id<"selectorOptions">,
): Promise<IdentityFacts> {
  const holders = new Map<string, Id<"players">[]>();
  const holdsOtherId = new Map<string, Set<Id<"players">>>();
  const holderOutsideSport = new Set<string>();
  const holderBirthYearContradicts = new Set<string>();
  for (const g of link.ambiguous) {
    const person = incoming.get(g.key);
    if (!person) continue;
    const { slot, value } = person.sourceId;
    const held = await playerIdsBySourceId(ctx, slot, value);
    holders.set(g.key, held);
    if (held.length === 1) {
      const holder = await ctx.db.get(held[0]);
      if (holder) {
        if (!(await playerBelongsToSport(ctx, holder, sportId))) holderOutsideSport.add(g.key);
        const year = datableBirthYear(person.mlbBirthDate);
        if (holder.birthYear !== undefined && year !== undefined && year !== holder.birthYear) {
          holderBirthYearContradicts.add(g.key);
        }
      }
    }
    if (held.length === 0 && g.candidates.length === 1) {
      const other = (await sourceIdsOfPlayer(ctx, g.candidates[0]))[slot];
      // NEO-822: a many-value slot (a CFBD athlete id) never conflicts; he takes the new id too.
      if (!playerSlotHoldsMany(slot) && other !== undefined && other !== value) {
        holdsOtherId.set(g.key, new Set([g.candidates[0]]));
      }
    }
  }
  return { holders, holdsOtherId, holderOutsideSport, holderBirthYearContradicts };
}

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

type RosterRow = Infer<typeof rosterRowValidator>;

/** One person after step 1: what he does to a career NB already holds (`mlbSyncWrites.CorePlan`). */
type CorePlan = {
  index: number;
  row: RosterRow;
  wire: {
    key: string;
    name: string;
    birthYear?: number;
    birthDate?: string;
    sourceId: { slot: PlayerSourceSlot; value: string };
    sourceTeamIds: { slot: "nflverseTeam"; values: string[] };
    stints: Array<{ teamId: Id<"teams">; fromYear: number; toYear: number }>;
    decision?: { adopt: Id<"players"> };
  };
  holder: Doc<"players"> | null;
  extend?: { index: number; toYear: number };
  join?: Extract<StintClass, { kind: "extend-back" | "bridge" }>;
  planned?: boolean;
  leftAlone?: boolean;
};

/**
 * One team's roster rows for the season, plus its CUT rows. The port of
 * `mlbSyncWrites.applyRoster` (1090-1245) over `identifyAndLoad` (841-1088)
 * with kind `roster`:
 *  1. what each person does to a career NB holds, found by his `gsisId` slot;
 *     D5's id bridge: a person no NB player holds by gsis id whose nflverse
 *     `espn_id` one NB player holds in `espnAthleteId`, with the names agreeing,
 *     is that player (an adopt decision); the names disagreeing, a
 *     `playerIdentity` question;
 *  2. who he is: the loader's preview, then the link rule
 *     (`planNflPlayerLinks`), questions (`nflIdentityDrafts`), then the write;
 *     the nflverse `espn_id` is attached to the player as a link (D2);
 *  3. a season that continues a stint extends it;
 *  4. D6: for a person NB already held by gsis id, a birth date that disagrees
 *     and a name NB does not know are questions (the missing birth date is the
 *     loader's gap-fill in step 2, the same rule);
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
  },
  returns: footballChunkResultValidator,
  handler: async (ctx, args) =>
    planOrApply(args.plan, async (write) => {
      const counts: Counter = {};
      const { season, teamId } = args;
      const sportId = await footballSportId(ctx);

      // 1. What each person does to a career we already hold (read only).
      const alreadyPlanned = new Set(args.plan ? (args.plannedKeys ?? []) : []);
      const alreadyAdopted = new Set(args.plan ? (args.plannedAdoptedKeys ?? []) : []);
      const askedOpen = await openSourceIdentityKeys(
        ctx,
        NFL_ROSTER_SLOT,
        args.rows.map((r) => r.gsisId),
      );
      if (args.plan) for (const key of args.plannedAskedKeys ?? []) askedOpen.add(key);
      const askedIds: string[] = [];
      const plans: CorePlan[] = [];
      for (const [index, row] of args.rows.entries()) {
        const sourceId: { slot: PlayerSourceSlot; value: string } = { slot: NFL_ROSTER_SLOT, value: row.gsisId };
        const year = datableBirthYear(row.birthDate);
        const wire: CorePlan["wire"] = {
          key: row.gsisId,
          name: row.fullName,
          ...(year !== undefined ? { birthYear: year, birthDate: row.birthDate } : {}),
          sourceId,
          sourceTeamIds: { slot: "nflverseTeam", values: [args.teamCode] },
          stints: [{ teamId, fromYear: season, toYear: season }],
        };
        if (askedOpen.has(row.gsisId)) {
          plans.push({ index, row, holder: null, leftAlone: true, wire: { ...wire, stints: [] } });
          continue;
        }
        const holderIds = await playerIdsBySourceId(ctx, NFL_ROSTER_SLOT, row.gsisId);
        const holder = holderIds.length === 1 ? await ctx.db.get(holderIds[0]) : null;
        const planned = holder === null && alreadyPlanned.has(row.gsisId);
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
        } else if (holderIds.length === 0 && row.espnId !== undefined) {
          // D5 step 2, the id bridge (ESPN's id is a link; this is its one read).
          // NEO-772 (P10): CFBD's athlete id is ESPN's, so the id is also read
          // in the `cfbdAthleteId` slot, for a college player the college night
          // made. One distinct holder is today's rule; two are a question,
          // never the first.
          const espnHolders = await playerIdsBySourceId(ctx, "espnAthleteId", row.espnId);
          const cfbdHolders = await playerIdsBySourceId(ctx, "cfbdAthleteId", row.espnId);
          const bridged = [...new Set([...espnHolders, ...cfbdHolders])];
          if (bridged.length >= 2) {
            const sorted = [...bridged].sort((a, b) => String(a).localeCompare(String(b)));
            const outcome = await raise(ctx, counts, {
              kind: "playerIdentity",
              targetId: sorted[0],
              season,
              syncSource: NFLVERSE_SOURCE,
              reason: "nameTie",
              sourceId,
              mlbName: row.fullName,
              ...(row.birthDate !== undefined && isBirthDate(row.birthDate)
                ? { mlbBirthDate: row.birthDate }
                : {}),
              otherPlayerIds: capIdentityCandidates(sorted.slice(1)),
              rosterTeamId: teamId,
            });
            if (outcome !== "invalid") askedIds.push(row.gsisId);
            plans.push({ index, row, holder: null, leftAlone: true, wire: { ...wire, stints: [] } });
            continue;
          }
          const other = bridged.length === 1 ? await ctx.db.get(bridged[0]) : null;
          // F5 — as MLB's one holder outside the sport (`identityDrafts`): the
          // ESPN holder outside football is asked about, never adopted. The
          // question is keyed by the id he holds (the ESPN id), as MLB's is by
          // the MLB id its holder holds, so it stands while he holds it.
          const outside = other !== null && !(await playerBelongsToSport(ctx, other, sportId));
          if (other && !outside && namesAgree(row.fullName, other)) {
            wire.decision = { adopt: other._id };
          } else if (other) {
            const heldSlot: PlayerSourceSlot = espnHolders.length > 0 ? "espnAthleteId" : "cfbdAthleteId";
            const outcome = await raise(ctx, counts, {
              kind: "playerIdentity",
              targetId: other._id,
              season,
              syncSource: NFLVERSE_SOURCE,
              reason: outside ? "holderOutsideSport" : "nameTie",
              sourceId: outside ? { slot: heldSlot, value: row.espnId } : sourceId,
              mlbName: row.fullName,
              ...(row.birthDate !== undefined && isBirthDate(row.birthDate)
                ? { mlbBirthDate: row.birthDate }
                : {}),
              otherPlayerIds: [],
              rosterTeamId: teamId,
            });
            if (outcome !== "invalid") askedIds.push(row.gsisId);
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
          { sport: FOOTBALL_SYNC_SPORT, loadStartedAt: args.loadStartedAt, players: toLoad.map((p) => p.wire) },
          false,
        );
        if (preview.processed < toLoad.length) consumed = toLoad[preview.processed].index;
        const link = planNflPlayerLinks(preview.results, new Set((args.nightShared ?? []).map(String)));
        planTargets.push(...link.targets.map((t) => ({ playerId: t.id, key: t.key })));
        const incoming = new Map<string, NflIncomingPerson>(
          toLoad.map((p) => [
            p.wire.key,
            {
              sourceId: p.wire.sourceId,
              mlbName: p.row.fullName,
              ...(p.row.birthDate !== undefined && isBirthDate(p.row.birthDate)
                ? { mlbBirthDate: p.row.birthDate }
                : {}),
              rosterTeamId: teamId,
            },
          ]),
        );
        const facts = await sourceIdentityFacts(ctx, link, incoming, sportId);
        for (const draft of nflIdentityDrafts(link, incoming, season, facts)) {
          const outcome = await raise(ctx, counts, draft);
          if (draft.kind === "playerIdentity" && outcome !== "invalid" && draft.sourceId) {
            askedIds.push(draft.sourceId.value);
          }
        }

        const adoptBy = new Map(link.send.map((s) => [s.key, s] as const));
        const creates = new Set(
          preview.results.filter((r) => r.status === "would-create").map((r) => r.key),
        );
        const sendPlans = toLoad
          .slice(0, preview.processed)
          .filter((p) => creates.has(p.wire.key) || adoptBy.has(p.wire.key));
        bump(counts, "held", preview.processed - sendPlans.length);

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
          const espnOf = new Map(sendPlans.map((p) => [p.wire.key, p.row.espnId]));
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
            // D2: nflverse's `espn_id` is kept as a link on the player (never
            // overwritten, never stolen; ESPN itself is never called).
            const espnId = espnOf.get(r.key);
            if (
              write &&
              espnId !== undefined &&
              r.playerId !== null &&
              (r.status === "created" || r.status === "adopted")
            ) {
              await linkPlayerSourceId(ctx, r.playerId, "espnAthleteId", espnId);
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

      // 4. D6: the people half for a person NB already held by gsis id.
      for (const p of plans.slice(0, consumed)) {
        if (!p.holder) continue;
        const live = await ctx.db.get(p.holder._id);
        if (!live) continue;
        const decided = planNflPerson(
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

      // 5. D4: a CUT ends an OPEN playing stint on this team at S (BC2).
      for (const gsisId of args.cuts) {
        const holders = await playerIdsBySourceId(ctx, NFL_ROSTER_SLOT, gsisId);
        if (holders.length !== 1) continue;
        const player = await ctx.db.get(holders[0]);
        if (!player) continue;
        const ends = planCut(player.teamYears ?? [], { teamId, season });
        if (ends.length === 0) continue;
        bump(counts, "stintsEnded", ends.length);
        if (write) {
          const career = (player.teamYears ?? []).map((s) => ({ ...s }));
          for (const e of ends) career[e.index] = { ...career[e.index], toYear: e.toYear };
          await ctx.db.patch(player._id, { teamYears: sortTeamYears(career), lastUpdated: Date.now() });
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
// Head coaches (D17, D18)
// ---------------------------------------------------------------------------

const coachEntryValidator = v.object({
  coach: v.string(),
  firstWeek: v.number(),
  lastWeek: v.number(),
  games: v.number(),
});

/** What a coach question says of him: his key, the season's team and weeks (D18). */
function coachIncoming(e: Infer<typeof coachEntryValidator>, teamId: Id<"teams">): NflIncomingPerson {
  return {
    sourceId: { slot: "nflverseCoach", value: e.coach },
    mlbName: e.coach,
    source: "manager",
    weeks: { first: e.firstWeek, last: e.lastWeek },
    rosterTeamId: teamId,
  };
}

/**
 * One team's head coaches for the season (D17, D18). Each coach is decided by
 * `decideCoachIdentity` (slot, then a question for any name candidate, then a
 * create), and his stint is production's manager stint:
 *  - a new stint goes through the loader by his `nflverseCoach` slot, as MLB's
 *    manager rows go through it by MLB id (`identifyAndLoad` kind `manager`);
 *  - a season that continues a manager stint extends it (`applyRoster` step 3,
 *    a manager stint only from a manager stint);
 *  - every manager write raises `managerPlayingOverlap` when a playing stint
 *    on that team covers the season (NEO-678), as nflverse's question;
 *  - nothing closes a coach stint.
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
  },
  returns: footballChunkResultValidator,
  handler: async (ctx, args) =>
    planOrApply(args.plan, async (write) => {
      const counts: Counter = {};
      const { season, teamId } = args;
      const sportId = await footballSportId(ctx);
      const role = "manager" as const;
      const alreadyPlanned = new Set(args.plan ? (args.plannedKeys ?? []) : []);
      const askedOpen = await openSourceIdentityKeys(
        ctx,
        "nflverseCoach",
        args.entries.map((e) => e.coach),
      );
      if (args.plan) for (const key of args.plannedAskedKeys ?? []) askedOpen.add(key);
      const createdKeys: string[] = [];
      const askedKeys: string[] = [];
      const toLoad: Array<{
        key: string;
        name: string;
        sourceId: { slot: PlayerSourceSlot; value: string };
        stints: Array<{ teamId: Id<"teams">; fromYear: number; toYear: number; role: "manager" }>;
      }> = [];
      /** What a question about each loaded coach says (`nflIdentityDrafts`). */
      const incoming = new Map<string, NflIncomingPerson>();

      for (const e of args.entries) {
        if (askedOpen.has(e.coach)) continue;
        const slotHolders = await playerIdsBySourceId(ctx, "nflverseCoach", e.coach);
        let nameCandidates: Id<"players">[] = [];
        const holdsOtherCoachKey = new Set<Id<"players">>();
        if (slotHolders.length === 0) {
          let key: string | null = null;
          try {
            key = normalizePlayerName(e.coach);
          } catch {
            key = null;
          }
          if (key) {
            nameCandidates = (await sameNamePlayers(ctx, key, sportId)).map((p) => p._id);
            for (const id of nameCandidates) {
              const held = (await sourceIdsOfPlayer(ctx, id)).nflverseCoach;
              if (held !== undefined && held !== e.coach) holdsOtherCoachKey.add(id);
            }
          }
        }
        const decided = decideCoachIdentity(
          { coach: e.coach, team: args.teamCode, season, firstWeek: e.firstWeek, lastWeek: e.lastWeek, games: e.games },
          { slotHolders, nameCandidates, holdsOtherCoachKey },
          teamId,
        );
        const stint = { teamId, fromYear: season, toYear: season, role };
        const sourceId = { slot: "nflverseCoach" as const, value: e.coach };

        if (decided.kind === "ask") {
          const outcome = await raise(ctx, counts, decided.draft);
          if (outcome !== "invalid") askedKeys.push(e.coach);
          continue;
        }
        if (decided.kind === "create") {
          if (alreadyPlanned.has(e.coach)) {
            bump(counts, "stintsAdded");
            continue;
          }
          if (!rosterNameIsUsable(e.coach)) {
            bump(counts, "held");
            continue;
          }
          // F2: no decision, as MLB's manager rows: the loader's own rule decides.
          toLoad.push({ key: e.coach, name: e.coach, sourceId, stints: [stint] });
          incoming.set(e.coach, coachIncoming(e, teamId));
          continue;
        }

        // Linked by the slot: what the season does to his career.
        const player = await ctx.db.get(decided.playerId);
        if (!player) continue;
        const cls = planCoachStint(player.teamYears ?? [], teamId, season);
        if (cls.kind === "present") continue;
        if (cls.kind === "new") {
          toLoad.push({ key: e.coach, name: player.name, sourceId, stints: [stint] });
          incoming.set(e.coach, coachIncoming(e, teamId));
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
        await raiseManagerOverlap(ctx, counts, player, teamId, season, NFLVERSE_SOURCE);
        if (write) {
          await ctx.db.patch(player._id, { teamYears: sortTeamYears(next), lastUpdated: Date.now() });
        }
      }

      let consumed = args.entries.length;
      if (toLoad.length > 0) {
        // F2 — `mlbSyncWrites.identifyAndLoad` (1013-1030): the loader's own
        // preview, then the link rule; a person it holds goes to the operator
        // as a question (`nflIdentityDrafts`) and is not sent.
        const preview = await loadRosterPlayers(
          ctx,
          { sport: FOOTBALL_SYNC_SPORT, loadStartedAt: args.loadStartedAt, players: toLoad },
          false,
        );
        // A partial load leaves the rest for the next run (the stint is id-keyed).
        if (preview.processed < toLoad.length) consumed = preview.processed;
        const link = planNflPlayerLinks(preview.results);
        const facts = await sourceIdentityFacts(ctx, link, incoming, sportId);
        for (const draft of nflIdentityDrafts(link, incoming, season, facts)) {
          const outcome = await raise(ctx, counts, draft);
          if (draft.kind === "playerIdentity" && outcome !== "invalid" && draft.sourceId) {
            askedKeys.push(draft.sourceId.value);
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
            createdKeys.push(r.key);
          } else if (r.status === "ambiguous" || r.status === "held") {
            bump(counts, "held");
          }
          // NEO-678: a manager stint written onto a player NB already held.
          if ((r.status !== "adopted" && r.status !== "would-adopt") || r.playerId === null) continue;
          for (const st of r.stints) {
            if ((st.outcome !== "added" && st.outcome !== "would-add") || st.teamId === undefined) continue;
            const player = await ctx.db.get(r.playerId);
            if (player) await raiseManagerOverlap(ctx, counts, player, st.teamId, season, NFLVERSE_SOURCE);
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
