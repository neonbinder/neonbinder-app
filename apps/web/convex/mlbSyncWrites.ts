/**
 * NEO-677 — the nightly MLB sync's database half: every read and write the
 * night makes, as internal mutations and queries the action (`mlbSync.ts`)
 * calls. The action fetches and decides what to ask; this file touches rows.
 *
 * ## One code path for the plan and the apply (BC1)
 *
 * A night is two phases. The PLAN phase runs every pass and counts what it
 * would do; the safety stop reads those counts; only then does the APPLY phase
 * write. To keep the two from drifting, a plan chunk is the SAME function as an
 * apply chunk:
 *  - the loaders (`loadLeagues`, `loadTeams`, `loadRosterPlayers`) run with
 *    their own `write: false` preview, which is how they were built to be
 *    predicted;
 *  - everything else this file writes is behind `if (write)`;
 *  - the one thing a plan DOES write is a suggestion upsert, so the count of
 *    "raised" is the real one (inserted, not merely drafted). A plan mutation
 *    therefore ends by throwing a `ConvexError({ mlbSyncPlan })`, which rolls the
 *    whole transaction back and carries the result to the action. Nothing a
 *    plan chunk did survives.
 *
 * ## The flag
 *
 * Every apply mutation asserts `MLB_SYNC_ENABLED === "true"` itself, so a
 * caller that skipped the action's check still cannot write while the flag is
 * off. A plan chunk needs no flag (a dry run runs on any deployment).
 *
 * ## What is never done here
 *
 * No row is ever deleted. No enrichment is scheduled from a create (the
 * loaders are called as the one-time pass called them). A marketplace value
 * never overwrites an NB one: a difference is a suggestion (D6, D7, D5).
 * Every write is idempotent and keyed by the MLB id (`players.by_mlbam_id`,
 * `teams.by_mlbam_id`, routed to the era row by season), so a rerun is
 * 0 creates, 0 adds, 0 extends, 0 fills.
 */
import { ConvexError, v, type Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import {
  BULK_LOAD_PLAYER_OP_BUDGET,
  loadLeagues,
  loadRosterPlayers,
  loadTeams,
  readStintTeamFacts,
  rowPlayerName,
  type StintFactCaches,
} from "./bulkLoad";
import { isMlbWorldTeam } from "./lib/mlbSync/adoptTeams";
import { findTeamsByExactName } from "./lib/teamRow";
import { erasOverlap } from "../lib/teams/team-era";
import { isBirthDate } from "./lib/birthDate";
import { minorLeagueClassesValidator } from "./lib/leagueClass";
import {
  mlbSyncLastRunValidator,
  mlbSyncHistoryValidator,
  mlbIdentityId,
  mlbSyncPassValidator,
  overlappingPlayingStints,
  truncateSyncError,
  type MlbSyncPass,
  type MlbSyncStatePass,
} from "./lib/mlbSyncSuggestion";
import {
  identityDrafts,
  planPlayerLinks,
  type IdentityFacts,
  type IncomingPerson,
  type LinkPlan,
} from "./lib/mlbSync/identity";
import { planPerson } from "./lib/mlbSync/people";
import { resolveParents, type ParentEra } from "./lib/mlbSync/parents";
import { lastRunCounts, type SyncCounts } from "./lib/mlbSync/runCounts";
import {
  applyBackOrBridge,
  classifyStint,
  planRelease,
  type StintClass,
} from "./lib/mlbSync/stints";
import {
  detectTeam,
  eraInLeague,
  newLeagueInputs,
  type MlbTeamInput,
  type NbTeamEra,
  type SplitHow,
} from "./lib/mlbSync/teams";
import {
  clearSuggestion,
  openIdentityIds,
  upsertSuggestion,
} from "./mlbSyncSuggestions";
import { MAX_PLAYER_NAME_LENGTH } from "../lib/players/name-limits";
import { MIN_BIRTH_YEAR } from "../lib/players/career-years";
import { sortTeamYears } from "../lib/players/team-tenure";
import { teamFullName } from "../lib/teams/team-name";
import { playerBelongsToSport, sameNamePlayers } from "./players";
import { baseballSportId, MLB_SYNC_SPORT } from "./lib/mlbSync/sportRow";
import type { SyncSource } from "./lib/sourceSlots";
import { stintRoleValidator } from "./lib/stintRole";
import type { StintRole } from "../lib/players/stint-role";

/** How long a run holds the lease; each step renews it. */
export const MLB_SYNC_LEASE_MS = 2 * 60 * 60 * 1000;

/** Rows per `applyRoster` call: the loader's op budget is the real bound, this keeps a call well inside it. */
export const ROSTER_ROWS_PER_CALL = 25;
export const TEAMS_PER_CALL = 10;
export const PEOPLE_PER_CALL = 100;
export const LEAGUES_PER_CALL = 50;

const TEAM_ERA_READ_LIMIT = 32;

// ---------------------------------------------------------------------------
// Shared
// ---------------------------------------------------------------------------

/** A chunk's answer: counters by `COUNT_KEYS` name, and how many input rows it consumed. */
export const chunkResultValidator = v.object({
  counts: v.record(v.string(), v.number()),
  consumed: v.number(),
  /** A roster plan only: the people it would create, so a later plan chunk does not count them twice. */
  createdIds: v.optional(v.array(v.number())),
  /**
   * A roster plan only: the people it would ask an operator about, so a later
   * plan chunk leaves them alone as the apply does (their question is stored).
   */
  askedIds: v.optional(v.array(v.number())),
  /**
   * A roster plan only: the NB players its people would be newly linked to, so
   * the night can see one player two clubs' people both aim at (A2).
   */
  targets: v.optional(
    v.array(v.object({ playerId: v.id("players"), personId: v.number() })),
  ),
});
type ChunkResult = Infer<typeof chunkResultValidator>;

export type Counter = Record<string, number>;
export const bump = (counts: Counter, key: string, by = 1): void => {
  if (by !== 0) counts[key] = (counts[key] ?? 0) + by;
};

/**
 * Run a chunk as a plan (everything rolled back, the result carried in the
 * thrown error) or as an apply (flag asserted, result returned).
 */
async function planOrApply(
  plan: boolean,
  run: (write: boolean) => Promise<ChunkResult>,
): Promise<ChunkResult> {
  if (!plan && process.env.MLB_SYNC_ENABLED !== "true") {
    throw new ConvexError(
      "The MLB sync is off (MLB_SYNC_ENABLED is not true).",
    );
  }
  const out = await run(!plan);
  if (plan) throw new ConvexError({ mlbSyncPlan: out });
  return out;
}

/** The raise path: `inserted` is the only outcome that is a NEW suggestion. */
export async function raise(
  ctx: MutationCtx,
  counts: Counter,
  draft: Parameters<typeof upsertSuggestion>[1],
): Promise<Awaited<ReturnType<typeof upsertSuggestion>>> {
  const outcome = await upsertSuggestion(ctx, draft);
  if (outcome === "inserted") bump(counts, "suggestionsRaised");
  else if (outcome === "invalid") bump(counts, "held");
  return outcome;
}

/**
 * NEO-678 — the night has just written (in a plan: would write) a manager
 * stint for `season` on `teamId`. A PLAYING stint the player holds on that team
 * overlapping the season is raised for an admin (Jason, 2026-12-01: "overlapping
 * is probably indicitive of trying to get around not having managers prior to
 * now"). Called only on that write (a new stint or an extend), never when the
 * manager stint is already present, so "Keep both" is not re-asked each night.
 * `player` is read before or after the manager write: playing stints are the
 * same either way.
 *
 * NEO-771: `syncSource` is the sync that wrote the manager stint (absent =
 * MLB), so a football head-coach stint raises its question as nflverse's.
 *
 * NEO-858: `role` is the staff stint written, a manager's (absent, the default
 * every other sync passes) or an MLB coach's. It is stored on the question only
 * for a coach ("coach"; absent = manager), so a manager's row is byte-for-byte
 * what it was.
 */
export async function raiseManagerOverlap(
  ctx: MutationCtx,
  counts: Counter,
  player: Doc<"players">,
  teamId: Id<"teams">,
  season: number,
  syncSource?: SyncSource,
  role?: StintRole,
): Promise<void> {
  const playing = overlappingPlayingStints(player.teamYears ?? [], teamId, season);
  if (playing.length === 0) return;
  await raise(ctx, counts, {
    kind: "managerPlayingOverlap",
    targetId: player._id,
    season,
    ...(syncSource !== undefined ? { syncSource } : {}),
    teamId,
    ...(role === "coach" ? { role } : {}),
    playingStints: playing.map((s) => (s.fromYear !== undefined ? { fromYear: s.fromYear } : {})),
  });
}

async function clear(
  ctx: MutationCtx,
  counts: Counter,
  targetId: Id<"teams"> | Id<"players">,
  kind: Parameters<typeof clearSuggestion>[2],
): Promise<void> {
  bump(
    counts,
    "suggestionsCleared",
    await clearSuggestion(ctx, targetId, kind),
  );
}

// ---------------------------------------------------------------------------
// Team eras (read by MLB id, routed by season)
// ---------------------------------------------------------------------------

function asEra(
  t: Doc<"teams">,
  league?: { name: string; mlbamId?: number },
): NbTeamEra {
  return {
    id: t._id,
    name: t.name,
    ...(t.location !== undefined ? { location: t.location } : {}),
    nameNormalized: t.nameNormalized,
    ...(t.aliases !== undefined ? { aliases: t.aliases } : {}),
    ...(t.yearsActive !== undefined ? { yearsActive: t.yearsActive } : {}),
    ...(t.parentClubs !== undefined ? { parentClubs: t.parentClubs } : {}),
    ...(league ? { league } : {}),
  };
}

/** The eras as detection reads them: each with its league's name and MLB id. */
async function erasOf(
  ctx: QueryCtx | MutationCtx,
  rows: ReadonlyArray<Doc<"teams">>,
): Promise<NbTeamEra[]> {
  const leagues = new Map<Id<"leagues">, { name: string; mlbamId?: number } | null>();
  const out: NbTeamEra[] = [];
  for (const t of rows) {
    let league: { name: string; mlbamId?: number } | undefined;
    if (t.leagueId !== undefined) {
      if (!leagues.has(t.leagueId)) {
        const row = await ctx.db.get(t.leagueId);
        leagues.set(
          t.leagueId,
          row
            ? {
                name: row.name,
                ...(row.externalIds?.mlbamId !== undefined
                  ? { mlbamId: row.externalIds.mlbamId }
                  : {}),
              }
            : null,
        );
      }
      league = leagues.get(t.leagueId) ?? undefined;
    }
    out.push(asEra(t, league));
  }
  return out;
}

/** Every NB era row of this sport that holds this MLB club id. */
async function teamRowsByMlbId(
  ctx: QueryCtx | MutationCtx,
  sportId: Id<"selectorOptions">,
  mlbamId: number,
): Promise<Doc<"teams">[]> {
  const rows = await ctx.db
    .query("teams")
    .withIndex("by_mlbam_id", (q) => q.eq("externalIds.mlbamId", mlbamId))
    .take(TEAM_ERA_READ_LIMIT);
  return rows.filter((r) => r.sportId === sportId);
}

/** The MLB clubs' NB era rows by MLB id, as `resolveParents` reads them. */
async function parentErasFor(
  ctx: QueryCtx | MutationCtx,
  sportId: Id<"selectorOptions">,
  parentMlbIds: ReadonlyArray<number>,
): Promise<Map<number, ParentEra[]>> {
  const out = new Map<number, ParentEra[]>();
  for (const id of new Set(parentMlbIds)) {
    const rows = await teamRowsByMlbId(ctx, sportId, id);
    out.set(
      id,
      rows.map((t) => ({
        key: String(t._id),
        name: teamFullName(t),
        from: t.yearsActive?.from ?? 0,
        ...(t.yearsActive?.to !== undefined ? { to: t.yearsActive.to } : {}),
        id: t._id,
      })),
    );
  }
  return out;
}

const teamInputValidator = v.object({
  mlbamId: v.number(),
  sportId: v.number(),
  season: v.number(),
  active: v.boolean(),
  apiName: v.string(),
  location: v.optional(v.string()),
  name: v.string(),
  splitHow: v.string(),
  aliases: v.optional(v.array(v.string())),
  leagueName: v.optional(v.string()),
  leagueMlbamId: v.optional(v.number()),
  parentMlbId: v.optional(v.number()),
  parentName: v.optional(v.string()),
  parentUnknown: v.optional(v.literal(true)),
  yearsActive: v.object({ from: v.number() }),
});

const asTeamInput = (t: Infer<typeof teamInputValidator>): MlbTeamInput => ({
  ...t,
  splitHow: t.splitHow as SplitHow,
});

/**
 * What the night would do with each team, read only: the roster pass asks which
 * teams' rosters may run (`present`, or in a plan `new`) and which wait
 * (`renamed`, `ambiguous`, BC3).
 */
export const detectTeams = internalQuery({
  args: { teams: v.array(teamInputValidator) },
  returns: v.array(
    v.object({
      mlbamId: v.number(),
      state: v.union(
        v.literal("new"),
        v.literal("present"),
        v.literal("renamed"),
        v.literal("ambiguous"),
      ),
      eraId: v.optional(v.id("teams")),
      /** A present club whose years the apply phase opens first (R1b); a plan may run its roster, an apply waits for the write. */
      extending: v.optional(v.literal(true)),
    }),
  ),
  handler: async (ctx, args) => {
    const sportId = await baseballSportId(ctx);
    const out: Array<{
      mlbamId: number;
      state: "new" | "present" | "renamed" | "ambiguous";
      eraId?: Id<"teams">;
      extending?: true;
    }> = [];
    for (const raw of args.teams) {
      const input = asTeamInput(raw);
      const eras = await erasOf(
        ctx,
        await teamRowsByMlbId(ctx, sportId, input.mlbamId),
      );
      const det = detectTeam(input, eras, new Map());
      out.push({
        mlbamId: input.mlbamId,
        state: det.state,
        ...(det.state === "present" ? { eraId: det.eraId } : {}),
        ...(det.state === "present" && det.extend
          ? { extending: true as const }
          : {}),
      });
    }
    return out;
  },
});

/**
 * The people on a roster who do NOT already have this team's stint for the
 * season: the only ones the rehab check (D3') has to read transactions for.
 */
export const rosterNewCandidates = internalQuery({
  args: {
    teamId: v.id("teams"),
    season: v.number(),
    personIds: v.array(v.number()),
  },
  returns: v.array(v.number()),
  handler: async (ctx, args) => {
    const out: number[] = [];
    for (const personId of args.personIds) {
      const holders = await ctx.db
        .query("players")
        .withIndex("by_mlbam_id", (q) => q.eq("externalIds.mlbamId", personId))
        .take(2);
      if (holders.length === 1) {
        const cls = classifyStint(holders[0].teamYears ?? [], {
          teamId: args.teamId,
          season: args.season,
        });
        if (cls.kind === "present") continue;
      }
      out.push(personId);
    }
    return out;
  },
});

/**
 * NEO-701 — the people on a roster whose career MLB must be read before the
 * roster loader can decide who they are. Read only, and a gate on a network
 * call: a person is listed only when ALL of these hold,
 *  - no NB player holds his MLB id (an id match never reads teams);
 *  - no identity question about him is open (he is left alone);
 *  - a candidate the loader could adopt (it answers to his name or an alias, holds no
 *    other MLB id, and its birth year does not contradict his) has a stint on a
 *    team in MLB's world. With none, every candidate fits whatever his career
 *    is, so the read would change nothing.
 *
 * The gate reads a few documents per person, so it keeps its own op count and,
 * once it reaches the loader's budget (`BULK_LOAD_PLAYER_OP_BUDGET`, checked
 * between rows), stops reading and lists every remaining row's person: the
 * answer stays a superset of who needs a read.
 */
export const careerReadsNeeded = internalQuery({
  args: {
    rows: v.array(
      v.object({
        personId: v.number(),
        fullName: v.string(),
        birthDate: v.optional(v.string()),
      }),
    ),
  },
  returns: v.array(v.number()),
  handler: async (ctx, args) => {
    const sportId = await baseballSportId(ctx);
    const askedOpen = await openIdentityIds(
      ctx,
      args.rows.map((r) => r.personId),
    );
    const caches: StintFactCaches = { teams: new Map(), leagueLevels: new Map() };
    const out: number[] = [];
    // The open-question lookup cost one read per row; the loop adds the rest.
    let ops = args.rows.length;
    for (let rowIndex = 0; rowIndex < args.rows.length; rowIndex++) {
      if (rowIndex > 0 && ops >= BULK_LOAD_PLAYER_OP_BUDGET) {
        // Out of budget: whoever is left might need a read, so all of them do.
        for (const rest of args.rows.slice(rowIndex)) out.push(rest.personId);
        break;
      }
      const row = args.rows[rowIndex];
      if (askedOpen.has(row.personId)) continue;
      ops += 1;
      const holder = await ctx.db
        .query("players")
        .withIndex("by_mlbam_id", (q) =>
          q.eq("externalIds.mlbamId", row.personId),
        )
        .take(1);
      if (holder.length > 0) continue;
      let nameNormalized: string;
      try {
        nameNormalized = rowPlayerName(row.fullName, String(row.personId)).nameNormalized;
      } catch {
        // The loader would refuse this name; there is nothing to read for it.
        continue;
      }
      const year = datableBirthYear(row.birthDate);
      const candidates = await sameNamePlayers(ctx, nameNormalized, sportId);
      ops += 3 + candidates.length;
      let needed = false;
      for (const c of candidates) {
        const other = c.externalIds?.mlbamId;
        if (other !== undefined && other !== row.personId) continue;
        if (c.birthYear !== undefined && year !== undefined && c.birthYear !== year)
          continue;
        const facts = await readStintTeamFacts(ctx, c, sportId, caches, () => {
          ops += 1;
        });
        if (facts.some((f) => isMlbWorldTeam(f))) {
          needed = true;
          break;
        }
      }
      if (needed) out.push(row.personId);
    }
    return out;
  },
});

// ---------------------------------------------------------------------------
// Leagues
// ---------------------------------------------------------------------------

const leagueInputValidator = v.object({
  mlbamId: v.number(),
  name: v.string(),
  level: v.union(
    v.literal("major"),
    v.literal("minor"),
    v.literal("independent"),
  ),
  yearsActive: v.object({ from: v.number() }),
  minorLeagueClasses: v.optional(minorLeagueClassesValidator),
});

export const applyLeagues = internalMutation({
  args: { plan: v.boolean(), leagues: v.array(leagueInputValidator) },
  returns: chunkResultValidator,
  handler: async (ctx, args) =>
    planOrApply(args.plan, async (write) => {
      const counts: Counter = {};
      const sportId = await baseballSportId(ctx);
      const held = await ctx.db
        .query("leagues")
        .withIndex("by_sport_id", (q) => q.eq("sportId", sportId))
        .collect();
      const known = new Set<number>();
      for (const l of held) {
        const id = l.externalIds?.mlbamId;
        if (id !== undefined) known.add(id);
      }
      const fresh = newLeagueInputs(args.leagues, known);
      if (fresh.length > 0) {
        const res = await loadLeagues(
          ctx,
          { sport: MLB_SYNC_SPORT, leagues: fresh },
          write,
        );
        for (const r of res.results) {
          if (r.id === null && r.created) bump(counts, "leaguesCreated");
          else if (r.created && write) bump(counts, "leaguesCreated");
          else if (r.id === null) bump(counts, "held");
        }
      }
      return { counts, consumed: args.leagues.length };
    }),
});

// ---------------------------------------------------------------------------
// Teams
// ---------------------------------------------------------------------------

/**
 * R1a: when the NB rows that answer to this club's name in this season are
 * several (the same name in two leagues), the one in the league MLB lists the
 * club under; undefined when the name does not tie, or the league does not
 * pick exactly one.
 */
async function sameNameInLeague(
  ctx: QueryCtx | MutationCtx,
  sportId: Id<"selectorOptions">,
  input: MlbTeamInput,
): Promise<Id<"teams"> | undefined> {
  const named = await findTeamsByExactName(
    ctx,
    sportId,
    teamFullName({ name: input.name, location: input.location }),
  );
  const answering = named.filter((t) =>
    erasOverlap(t.yearsActive, input.yearsActive),
  );
  if (answering.length < 2) return undefined;
  const inLeague = (await erasOf(ctx, answering)).filter((e) =>
    eraInLeague(e, input),
  );
  return inLeague.length === 1 ? inLeague[0].id : undefined;
}

export const applyTeams = internalMutation({
  args: { plan: v.boolean(), teams: v.array(teamInputValidator) },
  returns: chunkResultValidator,
  handler: async (ctx, args) =>
    planOrApply(args.plan, async (write) => {
      const counts: Counter = {};
      // A plan only: the clubs it would create or link, so the roster pass can
      // count a new club's roster only when the apply phase will have one.
      const madeIds: number[] = [];
      const sportId = await baseballSportId(ctx);
      const parentErasByMlbId = await parentErasFor(
        ctx,
        sportId,
        args.teams.flatMap((t) =>
          t.parentMlbId !== undefined ? [t.parentMlbId] : [],
        ),
      );
      for (const raw of args.teams) {
        const input = asTeamInput(raw);
        const eras = await erasOf(
          ctx,
          await teamRowsByMlbId(ctx, sportId, input.mlbamId),
        );
        const det = detectTeam(input, eras, parentErasByMlbId);
        if (det.state === "new") {
          // The creation goes through the loader exactly as the one-time pass
          // sent it: by MLB id, then by name, adopt-by-gap-fill or create.
          const parentClubs =
            input.parentMlbId === undefined
              ? []
              : resolveParents(
                  [
                    {
                      parentMlbId: input.parentMlbId,
                      ...(input.parentName
                        ? { parentName: input.parentName }
                        : {}),
                      fromYear: input.season,
                    },
                  ],
                  parentErasByMlbId,
                  input.season,
                ).entries;
          // R1a: the same name in two leagues is told apart by the league MLB
          // lists the team in. Exactly one of them is the row; the loader
          // adopts it as it does any row it is told is the one.
          const sameName = await sameNameInLeague(ctx, sportId, input);
          const res = await loadTeams(
            ctx,
            {
              sport: MLB_SYNC_SPORT,
              teams: [
                {
                  key: String(input.mlbamId),
                  name: input.name,
                  ...(input.location ? { location: input.location } : {}),
                  ...(input.aliases ? { aliases: input.aliases } : {}),
                  ...(input.leagueName ? { league: input.leagueName } : {}),
                  yearsActive: { from: input.season },
                  mlbamId: input.mlbamId,
                  ...(parentClubs.length > 0 ? { parentClubs } : {}),
                  ...(sameName ? { decision: { adopt: sameName } } : {}),
                },
              ],
            },
            write,
          );
          const r = res.results[0];
          if (r?.status === "created" || r?.status === "would-create") {
            bump(counts, "teamsCreated");
            madeIds.push(input.mlbamId);
          } else if (r?.status === "adopted" || r?.status === "would-adopt") {
            bump(counts, "teamsLinked");
            madeIds.push(input.mlbamId);
          } else {
            bump(counts, "held");
          }
        } else if (det.state === "present") {
          for (const draft of det.suggestions) await raise(ctx, counts, draft);
          // The whole scope was re-read: what no longer differs is cleared. A
          // parent MLB did not name (`parentUnknown`) is no opinion, so it
          // clears nothing.
          if (
            !input.parentUnknown &&
            !det.suggestions.some((s) => s.kind === "teamParentClub")
          ) {
            await clear(ctx, counts, det.eraId, "teamParentClub");
          }
          for (const era of eras) await clear(ctx, counts, era.id, "teamName");
          // R1b: the same team, still playing: its years open before its roster.
          if (det.extend) {
            bump(counts, "teamsExtended");
            if (write) {
              await ctx.db.patch(det.extend.teamId, {
                yearsActive: det.extend.yearsActive,
                lastUpdated: Date.now(),
              });
            }
          }
          if (det.parentFill) {
            bump(counts, "parentClubsFilled");
            if (write) {
              await ctx.db.patch(det.parentFill.teamId, {
                parentClubs: det.parentFill.parentClubs,
                lastUpdated: Date.now(),
              });
            }
          }
        } else if (det.state === "renamed") {
          for (const draft of det.suggestions) await raise(ctx, counts, draft);
          bump(counts, "teamsWaiting");
        } else {
          bump(counts, "teamsWaiting");
        }
      }
      return {
        counts,
        consumed: args.teams.length,
        ...(args.plan ? { createdIds: madeIds } : {}),
      };
    }),
});

// ---------------------------------------------------------------------------
// Rosters
// ---------------------------------------------------------------------------

const rosterRowValidator = v.object({
  personId: v.number(),
  fullName: v.string(),
  birthDate: v.optional(v.string()),
  /** NEO-701 — the MLB clubs this person is known by: his career and the roster read. */
  mlbTeamIds: v.optional(v.array(v.number())),
  /** The action's verdict for D3': skip a NEW stint for this person. */
  rehab: v.boolean(),
});

const releaseValidator = v.object({
  personId: v.number(),
  onRoster: v.boolean(),
});

/** True when the roster loader would refuse to bound this name (the action drops such a row). */
export const rosterNameIsUsable = (name: string): boolean =>
  name.trim().length > 0 && name.length <= MAX_PLAYER_NAME_LENGTH;

/** The birth year a roster row's date gives the loader: a well-formed date in a believable year. */
export function datableBirthYear(birthDate: string | undefined): number | undefined {
  if (birthDate === undefined || !isBirthDate(birthDate)) return undefined;
  const year = Number(birthDate.slice(0, 4));
  return year >= MIN_BIRTH_YEAR ? year : undefined;
}

/**
 * What the live rows say about each held group's incoming MLB id, for
 * `identityDrafts`: who holds the id, and whether a lone candidate is linked to
 * a different MLB person. Read only.
 */
async function identityFacts(
  ctx: QueryCtx | MutationCtx,
  link: LinkPlan,
  incoming: ReadonlyMap<string, IncomingPerson>,
  sportId: Id<"selectorOptions">,
): Promise<IdentityFacts> {
  const holders = new Map<string, Id<"players">[]>();
  const holdsOtherId = new Map<string, Set<Id<"players">>>();
  const holderOutsideSport = new Set<string>();
  const holderBirthYearContradicts = new Set<string>();
  for (const g of link.ambiguous) {
    const person = incoming.get(g.key);
    if (!person) continue;
    const held = await ctx.db
      .query("players")
      .withIndex("by_mlbam_id", (q) =>
        q.eq("externalIds.mlbamId", person.mlbamId),
      )
      .take(2);
    holders.set(
      g.key,
      held.map((h) => h._id),
    );
    if (held.length === 1) {
      const holder = held[0];
      // Two facts, read independently: a holder can be outside baseball AND
      // have a birth year MLB contradicts, and both questions are then raised.
      if (!(await playerBelongsToSport(ctx, holder, sportId))) {
        holderOutsideSport.add(g.key);
      }
      if (
        holder.birthYear !== undefined &&
        person.mlbBirthDate !== undefined &&
        isBirthDate(person.mlbBirthDate)
      ) {
        // The loader's own test: a datable MLB year that differs from the holder's.
        const year = Number(person.mlbBirthDate.slice(0, 4));
        if (year >= MIN_BIRTH_YEAR && year !== holder.birthYear) {
          holderBirthYearContradicts.add(g.key);
        }
      }
    }
    if (held.length === 0 && g.candidates.length === 1) {
      const candidate = await ctx.db.get(g.candidates[0]);
      const other = candidate?.externalIds?.mlbamId;
      if (other !== undefined && other !== person.mlbamId) {
        holdsOtherId.set(g.key, new Set([g.candidates[0]]));
      }
    }
  }
  return { holders, holdsOtherId, holderOutsideSport, holderBirthYearContradicts };
}

/** Which feed a person came from: it decides what his stint is (and whether he gets one). */
type IdentifyKind = "roster" | "manager" | "coach" | "draft";

/** The role a feed's stint carries: a manager's or a coach's; a roster entry or a draft pick has none. */
function roleOfKind(kind: IdentifyKind): StintRole | undefined {
  return kind === "manager" || kind === "coach" ? kind : undefined;
}

type CoreRow = {
  personId: number;
  fullName: string;
  birthDate?: string;
  mlbTeamIds?: number[];
  /** A rehab visit (roster rows only; manager and draft rows have no rehab filter). */
  rehab: boolean;
};

/** One person after step 1: what he does to a career NB already holds. */
type CorePlan = {
  index: number;
  row: CoreRow;
  wire: {
    key: string;
    name: string;
    birthYear?: number;
    birthDate?: string;
    mlbamId: number;
    mlbTeamIds?: number[];
    stints: Array<{
      teamId: Id<"teams">;
      fromYear: number;
      toYear: number;
      role?: StintRole;
    }>;
  };
  holder: Doc<"players"> | null;
  extend?: { index: number; toYear: number };
  /**
   * NEO-679: the season joins a stint that starts the season after (`extend-back`)
   * or two stints of one team and role that it joins into one (`bridge`).
   * Applied by `applyBackOrBridge`, which re-checks the career.
   */
  join?: Extract<StintClass, { kind: "extend-back" | "bridge" }>;
  /** Plan only: counted as created by an earlier chunk, so not sent to the loader again. */
  planned?: boolean;
  /** A rehab appearance of a man NB holds no row for: not created (P23), never sent. */
  rehabNoHolder?: boolean;
  /**
   * An identity question about this person is open: nothing is done with him (R2).
   * NEO-817: a coach whose MLB id was swapped is decided before this check and is
   * marked `leftAlone` too, for the rest of that night.
   */
  leftAlone?: boolean;
};

/** The row as the loader takes it: the roster key, name, a datable birth date, the MLB id and career, the stints. */
function rosterWire(row: CoreRow, stints: CorePlan["wire"]["stints"]): CorePlan["wire"] {
  const year = datableBirthYear(row.birthDate);
  return {
    key: String(row.personId),
    name: row.fullName,
    ...(year !== undefined ? { birthYear: year, birthDate: row.birthDate } : {}),
    mlbamId: row.personId,
    ...(row.mlbTeamIds !== undefined ? { mlbTeamIds: row.mlbTeamIds } : {}),
    stints,
  };
}

/**
 * NEO-817 — the coach whose MLB person id changed. MLB sometimes gives a former
 * player a second person id when he becomes a coach; NB's row holds the old one,
 * so the name finds one candidate who holds ANOTHER id and `holdsOtherId` is
 * asked about, every night (a dismissal only deletes the question).
 *
 * Jason: "I'd rather have the newest id stored so that we correctly pick up
 * any updates, like changing teams." For a COACH row in the current season's
 * nightly (the caller passes `staffIds` only then), when
 *  - nobody holds the incoming id,
 *  - the loader's own preview finds exactly one candidate and he holds a
 *    different MLB id (`identityFacts`' `holdsOtherId`, the question that would
 *    be raised), and he is the ONLY same-name player in the sport,
 *  - he already has a coach stint for this team covering this season
 *    (`classifyStint`'s `present`, production's own test), and
 *  - his held id is not also on this club's coach roster tonight (`staffIds`,
 *    the club's coach roster as the adapter returns it, managers included),
 * his `externalIds.mlbamId` becomes the incoming id and nothing is asked. The
 * old id is kept nowhere; no other field is touched. A birth year that
 * contradicts is the loader's `create`, never `holdsOtherId`, so it never gets
 * here.
 *
 * Decided BEFORE the open-question skip: an open `holdsOtherId` question
 * leaves the person alone, so without this a person who already has one
 * would never reach the rule. A swapped person is marked `leftAlone` for the
 * rest of that night. Writes only when `write`; a plan decides the same
 * and writes nothing. Returns the people swapped (or, in a plan, who would be).
 */
async function coachIdSwaps(
  ctx: MutationCtx,
  input: {
    write: boolean;
    sportId: Id<"selectorOptions">;
    season: number;
    teamId: Id<"teams">;
    loadStartedAt: number;
    rows: ReadonlyArray<CoreRow>;
    staffIds: ReadonlySet<number>;
  },
): Promise<Set<number>> {
  const swapped = new Set<number>();
  const { teamId, season, sportId } = input;
  const pending: CoreRow[] = [];
  for (const row of input.rows) {
    const held = await ctx.db
      .query("players")
      .withIndex("by_mlbam_id", (q) => q.eq("externalIds.mlbamId", row.personId))
      .take(1);
    if (held.length > 0) continue;
    try {
      rowPlayerName(row.fullName, String(row.personId));
    } catch {
      // The loader would refuse this name; the normal path reports it.
      continue;
    }
    pending.push(row);
  }
  if (pending.length === 0) return swapped;

  const preview = await loadRosterPlayers(
    ctx,
    {
      sport: MLB_SYNC_SPORT,
      loadStartedAt: input.loadStartedAt,
      players: pending.map((row) =>
        rosterWire(row, [{ teamId, fromYear: season, toYear: season, role: "coach" }]),
      ),
    },
    false,
  );
  const link = planPlayerLinks(preview.results);
  const byKey = new Map(pending.map((row) => [String(row.personId), row] as const));
  const incoming = new Map(
    pending.map((row) => [
      String(row.personId),
      {
        mlbamId: row.personId,
        mlbName: row.fullName,
        source: "coach" as const,
      },
    ]),
  );
  const facts = await identityFacts(ctx, link, incoming, sportId);
  // What each swapped player holds now (a plan writes nothing, so it keeps its own account).
  const heldNow = new Map<Id<"players">, number>();
  for (const g of link.ambiguous) {
    const row = byKey.get(g.key);
    if (!row || g.candidates.length !== 1) continue;
    const candidateId = g.candidates[0];
    if (!facts.holdsOtherId?.get(g.key)?.has(candidateId)) continue;
    // The only same-name player in the sport (the loader's own name reading).
    const named = await sameNamePlayers(
      ctx,
      rowPlayerName(row.fullName, String(row.personId)).nameNormalized,
      sportId,
    );
    if (named.length !== 1 || named[0]._id !== candidateId) continue;
    // Fresh, and after any earlier swap of this call: two coaches of one name
    // never take one player's id in turn.
    const candidate = await ctx.db.get(candidateId);
    if (!candidate) continue;
    const heldId = heldNow.get(candidateId) ?? candidate.externalIds?.mlbamId;
    if (heldId === undefined || heldId === row.personId) continue;
    const holders = await ctx.db
      .query("players")
      .withIndex("by_mlbam_id", (q) => q.eq("externalIds.mlbamId", row.personId))
      .take(1);
    if (holders.length > 0) continue;
    if (input.staffIds.has(heldId)) continue;
    if (classifyStint(candidate.teamYears ?? [], { teamId, season, role: "coach" }).kind !== "present")
      continue;
    heldNow.set(candidateId, row.personId);
    swapped.add(row.personId);
    if (input.write) {
      await ctx.db.patch(candidateId, {
        externalIds: { ...(candidate.externalIds ?? {}), mlbamId: row.personId },
        lastUpdated: Date.now(),
      });
    }
  }
  return swapped;
}

/**
 * The one identify-and-load core the roster, manager and draft feeds share
 * (NEO-678; it was `applyRoster`'s steps 1 and 2).
 *
 * Step 1 reads what each person does to a career NB already holds. Step 2 asks
 * who he is: the loader's own preview, then the link rule (MLB id first, then
 * the exactly-one name + birth date match, the D8 held adopt, the NEO-701
 * career gate, a question on a tie, and R2's leave-alone), then the write.
 *
 * What differs by `kind` and nothing else:
 *  - `roster`: a playing stint `{teamId, S, S}`; the rehab verdict applies.
 *  - `manager`: the same stint with `role: "manager"`; no rehab filter.
 *  - `coach` (NEO-858): the same stint with `role: "coach"`; no rehab filter.
 *  - `draft`: no stint, and nothing to extend (`teamId` is null); no rehab filter.
 * The identity question carries `source` for the last two.
 */
async function identifyAndLoad(
  ctx: MutationCtx,
  input: {
    write: boolean;
    counts: Counter;
    sportId: Id<"selectorOptions">;
    kind: IdentifyKind;
    plan: boolean;
    season: number;
    /** Null only in a plan, for a team the apply phase would create first; always null for a draft. */
    teamId: Id<"teams"> | null;
    loadStartedAt: number;
    rows: ReadonlyArray<CoreRow>;
    plannedIds?: ReadonlyArray<number>;
    plannedAdoptedIds?: ReadonlyArray<number>;
    plannedAskedIds?: ReadonlyArray<number>;
    nightShared?: ReadonlyArray<Id<"players">>;
    standingShared?: ReadonlyArray<Id<"players">>;
    /**
     * NEO-817: every MLB person id on this club's coach roster tonight, managers
     * included, as fetched. Present only for the current season's nightly coach
     * group, and only then may a coach's changed MLB id be swapped in
     * (`coachIdSwaps`); absent = never.
     */
    staffIds?: ReadonlyArray<number>;
  },
): Promise<{
  plans: CorePlan[];
  consumed: number;
  createdIds: number[];
  askedIds: number[];
  targets: NonNullable<ChunkResult["targets"]>;
}> {
  const { write, counts, sportId, kind, season, teamId } = input;
  const role = roleOfKind(kind);
  const stintOf = (): CorePlan["wire"]["stints"] =>
    teamId === null || kind === "draft"
      ? []
      : [{ teamId, fromYear: season, toYear: season, ...(role ? { role } : {}) }];

  // 1. What each person does to a career we already hold (read only).
  const alreadyPlanned = new Set(input.plan ? (input.plannedIds ?? []) : []);
  const alreadyAdopted = new Set(input.plan ? (input.plannedAdoptedIds ?? []) : []);
  // R2: an MLB person an admin has not yet answered about is left alone on
  // every later night: not created, not adopted, no stint, no birth date.
  const askedOpen = await openIdentityIds(
    ctx,
    input.rows.map((r) => r.personId),
  );
  if (input.plan) for (const id of input.plannedAskedIds ?? []) askedOpen.add(id);
  // NEO-817: decided before the leave-alone below, which an open question on
  // exactly this person would otherwise make permanent.
  const idSwapped =
    kind === "coach" && input.staffIds !== undefined && teamId !== null
      ? await coachIdSwaps(ctx, {
          write,
          sportId,
          season,
          teamId,
          loadStartedAt: input.loadStartedAt,
          rows: input.rows,
          staffIds: new Set(input.staffIds),
        })
      : new Set<number>();
  // A count only (a plan counts what the apply will do); never an id or a name.
  bump(counts, "coachIdSwaps", idSwapped.size);
  const plans: CorePlan[] = [];
  for (const [index, row] of input.rows.entries()) {
    if (idSwapped.has(row.personId) || askedOpen.has(row.personId)) {
      plans.push({
        index,
        row,
        holder: null,
        leftAlone: true,
        wire: {
          key: String(row.personId),
          name: row.fullName,
          mlbamId: row.personId,
          stints: [],
        },
      });
      continue;
    }
    // Only a playing roster entry has a rehab verdict.
    const rehab = kind === "roster" && row.rehab;
    const holders = await ctx.db
      .query("players")
      .withIndex("by_mlbam_id", (q) =>
        q.eq("externalIds.mlbamId", row.personId),
      )
      .take(2);
    const holder = holders.length === 1 ? holders[0] : null;
    let stints = stintOf();
    let extend: CorePlan["extend"];
    let join: CorePlan["join"];
    const planned = holder === null && alreadyPlanned.has(row.personId);
    if (kind === "draft") {
      stints = [];
    } else if (teamId === null || planned) {
      // A plan for a team that does not exist yet: nothing can be classified.
      if (rehab) bump(counts, "rehabSkipped");
      else bump(counts, "stintsAdded");
      stints = [];
    } else if (holder) {
      const cls = classifyStint(holder.teamYears ?? [], {
        teamId,
        season,
        ...(role ? { role } : {}),
        rehabOnly: rehab,
      });
      if (cls.kind === "present") stints = [];
      else if (cls.kind === "skipped-rehab") {
        stints = [];
        bump(counts, "rehabSkipped");
      } else if (cls.kind === "extend") {
        stints = [];
        extend = { index: cls.index, toYear: cls.toYear };
      } else if (cls.kind === "extend-back" || cls.kind === "bridge") {
        stints = [];
        join = cls;
      }
    } else if (rehab) {
      stints = [];
      bump(counts, "rehabSkipped");
    }
    const rehabNoHolder = holder === null && rehab;
    plans.push({
      index,
      row,
      holder,
      ...(extend ? { extend } : {}),
      ...(join ? { join } : {}),
      ...(planned ? { planned } : {}),
      ...(rehabNoHolder ? { rehabNoHolder } : {}),
      wire: rosterWire(row, stints),
    });
  }

  // 2. Who is each person? The loader's own preview, then the link rule.
  let consumed = plans.length;
  const createdIds: number[] = [];
  const askedIds: number[] = [];
  const planTargets: NonNullable<ChunkResult["targets"]> = [];
  const toLoad = plans.filter(
    (p) => !p.planned && !p.rehabNoHolder && !p.leftAlone,
  );
  if (toLoad.length > 0) {
    const preview = await loadRosterPlayers(
      ctx,
      {
        sport: MLB_SYNC_SPORT,
        loadStartedAt: input.loadStartedAt,
        players: toLoad.map((p) => p.wire),
      },
      false,
    );
    if (preview.processed < toLoad.length)
      consumed = toLoad[preview.processed].index;
    const link = planPlayerLinks(
      preview.results,
      new Set((input.nightShared ?? []).map(String)),
      new Set((input.standingShared ?? []).map(String)),
    );
    planTargets.push(
      ...link.targets.map((t) => ({
        playerId: t.id,
        personId: Number(t.key),
      })),
    );
    const incoming = new Map(
      toLoad.map((p) => [
        p.wire.key,
        {
          mlbamId: p.row.personId,
          mlbName: p.row.fullName,
          ...(p.row.birthDate !== undefined && isBirthDate(p.row.birthDate)
            ? { mlbBirthDate: p.row.birthDate }
            : {}),
          // A rehab visit is no stint: approving adds none (P18). A draft
          // pick has no team: approving writes no stint.
          ...(teamId !== null && kind !== "draft" && !(kind === "roster" && p.row.rehab)
            ? { rosterTeamId: teamId }
            : {}),
          ...(kind !== "roster" ? { source: kind } : {}),
        },
      ]),
    );
    const facts = await identityFacts(ctx, link, incoming, sportId);
    for (const draft of identityDrafts(link, incoming, season, facts)) {
      const outcome = await raise(ctx, counts, draft);
      if (draft.kind === "playerIdentity" && outcome !== "invalid") {
        const asked = mlbIdentityId(draft);
        if (asked !== undefined) askedIds.push(asked);
      }
    }

    const adoptBy = new Map(link.send.map((s) => [s.key, s] as const));
    const creates = new Set(
      preview.results
        .filter((r) => r.status === "would-create")
        .map((r) => r.key),
    );
    const sendPlans = toLoad
      .slice(0, preview.processed)
      .filter((p) => creates.has(p.wire.key) || adoptBy.has(p.wire.key));
    bump(counts, "held", preview.processed - sendPlans.length);

    if (sendPlans.length > 0) {
      const written = await loadRosterPlayers(
        ctx,
        {
          sport: MLB_SYNC_SPORT,
          loadStartedAt: input.loadStartedAt,
          players: sendPlans.map((p) => {
            const s = adoptBy.get(p.wire.key);
            // A `held` single candidate is adopted by the operator's rule
            // (D8); an id or name match the loader adopts on its own.
            return s?.how === "held"
              ? { ...p.wire, decision: { adopt: s.id } }
              : p.wire;
          }),
        },
        write,
      );
      for (const r of written.results) {
        if (r.status === "created" || r.status === "would-create") {
          bump(counts, "playersCreated");
          createdIds.push(Number(r.key));
        } else if (r.status === "ambiguous" || r.status === "held") {
          bump(counts, "held");
        }
        // A man an earlier plan chunk adopted is found by his MLB id in the
        // apply after his first club: his birth date is filled once.
        if (
          r.filled?.includes("birthDate") &&
          !alreadyAdopted.has(Number(r.key))
        )
          bump(counts, "birthDatesFilled");
      }
      bump(counts, "stintsAdded", written.summary.stintsAdded);
      // NEO-678: a manager stint written onto a player NB already held, beside
      // a playing stint on that team in that season, is asked about; NEO-858: a
      // coach stint the same. A player this night creates has no playing stint
      // to overlap.
      if (role !== undefined) {
        for (const r of written.results) {
          if ((r.status !== "adopted" && r.status !== "would-adopt") || r.playerId === null)
            continue;
          for (const st of r.stints) {
            if ((st.outcome !== "added" && st.outcome !== "would-add") || st.teamId === undefined)
              continue;
            const player = await ctx.db.get(r.playerId);
            if (player)
              await raiseManagerOverlap(ctx, counts, player, st.teamId, season, undefined, role);
          }
        }
      }
      if (written.processed < sendPlans.length) {
        consumed = sendPlans[written.processed].index;
      }
    }
  }
  return { plans, consumed, createdIds, askedIds, targets: planTargets };
}

export const applyRoster = internalMutation({
  args: {
    plan: v.boolean(),
    season: v.number(),
    /** Null only in a plan, for a team the apply phase would create first. */
    teamId: v.union(v.id("teams"), v.null()),
    loadStartedAt: v.number(),
    rows: v.array(rosterRowValidator),
    releases: v.array(releaseValidator),
    /**
     * NEO-678: `manager` writes each row a manager stint on the team (a stint
     * with `role: "manager"`); NEO-858: `coach` writes a coach stint the same
     * way. There are no releases and no rehab filter for either.
     * Absent = the playing roster, exactly as before.
     */
    role: v.optional(stintRoleValidator),
    /**
     * A plan only: people an earlier plan chunk already counted as created.
     * Nothing persists between plan chunks, so without this a man on two
     * rosters would be counted twice; in the apply he is found by his MLB id.
     */
    plannedIds: v.optional(v.array(v.number())),
    /**
     * A plan only: people an earlier plan chunk would have linked to an
     * existing player (adopted). Nothing persists between plan chunks, so
     * without this a man on two rosters would fill his birth date twice; in
     * the apply he is found by his MLB id after the first club.
     */
    plannedAdoptedIds: v.optional(v.array(v.number())),
    /**
     * A plan only: people an earlier plan chunk raised an identity question
     * for. In the apply that question is stored and leaves the person alone.
     */
    plannedAskedIds: v.optional(v.array(v.number())),
    /**
     * An apply only: NB players the plan found targeted by two or more people
     * across the whole night. Each chunk sees one club's roster, so without
     * this the first club's person is adopted and the second finds the player
     * taken. None of them is adopted; each person is asked about.
     */
    nightShared: v.optional(v.array(v.id("players"))),
    /** NEO-679, history run only: the run's standing tie list (see `planPlayerLinks`). */
    standingShared: v.optional(v.array(v.id("players"))),
    /**
     * NEO-817: the club's coach roster tonight as the adapter returns it (every
     * MLB person id on it, managers included, before any name or career is
     * filtered here), sent only by the
     * current season's nightly with `role: "coach"`. Its presence is what lets a
     * coach's changed MLB id be swapped in; absent (the history run, a
     * roster or manager chunk) the rule never runs.
     */
    staffIds: v.optional(v.array(v.number())),
  },
  returns: chunkResultValidator,
  handler: async (ctx, args) =>
    planOrApply(args.plan, async (write) => {
      const counts: Counter = {};
      const { season, teamId } = args;
      const role = args.role;
      const sportId = await baseballSportId(ctx);

      // 1-2. Who is each person, and what does he do to his career.
      const core = await identifyAndLoad(ctx, {
        write,
        counts,
        sportId,
        kind: role ?? "roster",
        plan: args.plan,
        season,
        teamId,
        loadStartedAt: args.loadStartedAt,
        rows: args.rows,
        plannedIds: args.plannedIds,
        plannedAdoptedIds: args.plannedAdoptedIds,
        plannedAskedIds: args.plannedAskedIds,
        nightShared: args.nightShared,
        standingShared: args.standingShared,
        ...(args.staffIds !== undefined ? { staffIds: args.staffIds } : {}),
      });
      const { plans, consumed } = core;

      // 3. A season that continues a stint extends it, for the rows consumed.
      for (const p of plans.slice(0, consumed)) {
        if (p.join && p.holder) {
          // NEO-679: a season before a stint of this team joins it, or two
          // stints either side of it become one.
          const fresh = await ctx.db.get(p.holder._id);
          if (!fresh || !(await playerBelongsToSport(ctx, fresh, sportId)) || teamId === null)
            continue;
          const joined = applyBackOrBridge(fresh.teamYears ?? [], p.join, {
            teamId,
            season,
            ...(role ? { role } : {}),
          });
          if (!joined) continue;
          bump(counts, "stintsExtended");
          if (role !== undefined)
            await raiseManagerOverlap(ctx, counts, fresh, teamId, season, undefined, role);
          if (write) {
            await ctx.db.patch(fresh._id, {
              teamYears: sortTeamYears(joined),
              lastUpdated: Date.now(),
            });
          }
          continue;
        }
        if (!p.extend || !p.holder) continue;
        const fresh = await ctx.db.get(p.holder._id);
        if (!fresh || !(await playerBelongsToSport(ctx, fresh, sportId)))
          continue;
        const career = (fresh.teamYears ?? []).map((s) => ({ ...s }));
        const at = career[p.extend.index];
        // A staff stint extends only from a stint of its own role, a playing one only from a playing one.
        if (!at || at.teamId !== teamId || at.toYear !== season - 1 || at.role !== role)
          continue;
        career[p.extend.index] = { ...at, toYear: p.extend.toYear };
        bump(counts, "stintsExtended");
        // NEO-678: an extended manager stint is a manager write too (NEO-858: a coach one).
        if (role !== undefined && teamId !== null)
          await raiseManagerOverlap(ctx, counts, fresh, teamId, season, undefined, role);
        if (write) {
          await ctx.db.patch(fresh._id, {
            teamYears: sortTeamYears(career),
            lastUpdated: Date.now(),
          });
        }
      }

      // 4. A release ends an OPEN stint, at the last season he was on the roster (BC2).
      // A manager has none: a firing leaves his closed season stint as it is.
      if (teamId !== null && role === undefined) {
        for (const rel of args.releases) {
          const holders = await ctx.db
            .query("players")
            .withIndex("by_mlbam_id", (q) =>
              q.eq("externalIds.mlbamId", rel.personId),
            )
            .take(2);
          if (holders.length !== 1) continue;
          const player = holders[0];
          const ends = planRelease(player.teamYears ?? [], {
            teamId,
            season,
            onRosterThisSeason: rel.onRoster,
          });
          if (ends.length === 0) continue;
          bump(counts, "stintsEnded", ends.length);
          if (write) {
            const career = (player.teamYears ?? []).map((s) => ({ ...s }));
            for (const e of ends)
              career[e.index] = { ...career[e.index], toYear: e.toYear };
            await ctx.db.patch(player._id, {
              teamYears: sortTeamYears(career),
              lastUpdated: Date.now(),
            });
          }
        }
      }
      return {
        counts,
        consumed,
        ...(args.plan
          ? { createdIds: core.createdIds, askedIds: core.askedIds, targets: core.targets }
          : {}),
      };
    }),
});

const draftRowValidator = v.object({
  personId: v.number(),
  fullName: v.string(),
  birthDate: v.optional(v.string()),
  /** NEO-701 — a draft pick's MLB career is empty (`[]`), so the career gate runs. */
  mlbTeamIds: v.optional(v.array(v.number())),
});

/**
 * NEO-678 (L9) — a person MLB's draft lists and NB holds no row for becomes a
 * player on draft day, with NO stint: his first stint comes from a roster. The
 * same identify-and-load core as the roster, with nothing to extend and nothing
 * to release. Nothing from the draft is stored but the player (L1).
 */
export const applyDraft = internalMutation({
  args: {
    plan: v.boolean(),
    season: v.number(),
    loadStartedAt: v.number(),
    rows: v.array(draftRowValidator),
    plannedIds: v.optional(v.array(v.number())),
    plannedAdoptedIds: v.optional(v.array(v.number())),
    plannedAskedIds: v.optional(v.array(v.number())),
    nightShared: v.optional(v.array(v.id("players"))),
    /** NEO-679, history run only: the run's standing tie list (see `planPlayerLinks`). */
    standingShared: v.optional(v.array(v.id("players"))),
  },
  returns: chunkResultValidator,
  handler: async (ctx, args) =>
    planOrApply(args.plan, async (write) => {
      const counts: Counter = {};
      const core = await identifyAndLoad(ctx, {
        write,
        counts,
        sportId: await baseballSportId(ctx),
        kind: "draft",
        plan: args.plan,
        season: args.season,
        teamId: null,
        loadStartedAt: args.loadStartedAt,
        rows: args.rows.map((r) => ({ ...r, rehab: false })),
        plannedIds: args.plannedIds,
        plannedAdoptedIds: args.plannedAdoptedIds,
        plannedAskedIds: args.plannedAskedIds,
        nightShared: args.nightShared,
        standingShared: args.standingShared,
      });
      return {
        counts,
        consumed: core.consumed,
        ...(args.plan
          ? { createdIds: core.createdIds, askedIds: core.askedIds, targets: core.targets }
          : {}),
      };
    }),
});

/**
 * NEO-678 — of these MLB person ids, the ones no NB player holds. The draft step
 * sends only these to `applyDraft`, so a night after draft day costs one fetch
 * and these lookups.
 */
export const draftUnheldIds = internalQuery({
  args: { personIds: v.array(v.number()) },
  returns: v.array(v.number()),
  handler: async (ctx, args) => {
    const out: number[] = [];
    for (const personId of args.personIds) {
      const held = await ctx.db
        .query("players")
        .withIndex("by_mlbam_id", (q) => q.eq("externalIds.mlbamId", personId))
        .take(1);
      if (held.length === 0) out.push(personId);
    }
    return out;
  },
});

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------

export const applyPeople = internalMutation({
  args: {
    plan: v.boolean(),
    season: v.number(),
    people: v.array(
      v.object({
        id: v.number(),
        fullName: v.optional(v.string()),
        birthDate: v.optional(v.string()),
      }),
    ),
  },
  returns: chunkResultValidator,
  handler: async (ctx, args) =>
    planOrApply(args.plan, async (write) => {
      const counts: Counter = {};
      // R2: a person an admin has not yet answered about gets no birth date.
      const askedOpen = await openIdentityIds(
        ctx,
        args.people.map((p) => p.id),
      );
      for (const person of args.people) {
        const holders = await ctx.db
          .query("players")
          .withIndex("by_mlbam_id", (q) =>
            q.eq("externalIds.mlbamId", person.id),
          )
          .take(2);
        // The people pass creates no one (D7), and two holders is not a pick.
        if (holders.length !== 1) continue;
        const live = holders[0];
        const decided = planPerson(
          {
            id: live._id,
            nameNormalized: live.nameNormalized,
            ...(live.aliases ? { aliases: live.aliases } : {}),
            ...(live.birthDate !== undefined
              ? { birthDate: live.birthDate }
              : {}),
            ...(live.birthYear !== undefined
              ? { birthYear: live.birthYear }
              : {}),
            ...(live.externalIds ? { externalIds: live.externalIds } : {}),
          },
          person,
          args.season,
        );
        if (decided.birth.kind === "fill") {
          if (askedOpen.has(person.id)) continue;
          bump(counts, "birthDatesFilled");
          if (write) {
            await ctx.db.patch(live._id, {
              birthDate: decided.birth.birthDate,
              ...(decided.birth.birthYear !== undefined
                ? { birthYear: decided.birth.birthYear }
                : {}),
              lastUpdated: Date.now(),
            });
          }
        } else if (decided.birth.kind === "suggest") {
          await raise(ctx, counts, decided.birth.draft);
        }
        if (decided.name) await raise(ctx, counts, decided.name);
      }
      return { counts, consumed: args.people.length };
    }),
});

// ---------------------------------------------------------------------------
// Lease and state
// ---------------------------------------------------------------------------

const cursorsValidator = v.object({
  teams: v.optional(v.number()),
  rosters: v.optional(v.number()),
  people: v.optional(v.number()),
});

/** The pass row that carries the run lease (the first pass: any one row would do). */
const LEASE_PASS: MlbSyncPass = "teams";

async function passRow(
  ctx: MutationCtx,
  pass: MlbSyncStatePass,
): Promise<Doc<"mlbSyncState">> {
  const row = await ctx.db
    .query("mlbSyncState")
    .withIndex("by_pass", (q) => q.eq("pass", pass))
    .first();
  if (row) return row;
  const id = await ctx.db.insert("mlbSyncState", { pass });
  return (await ctx.db.get(id)) as Doc<"mlbSyncState">;
}

/** Take the run lease, or refuse when a live one is held. Returns each pass's cursor. */
export const takeLease = internalMutation({
  args: { runId: v.string(), now: v.number() },
  returns: v.union(
    v.object({ ok: v.literal(true), cursors: cursorsValidator }),
    v.object({ ok: v.literal(false) }),
  ),
  handler: async (ctx, args) => {
    const rows = {
      teams: await passRow(ctx, "teams"),
      rosters: await passRow(ctx, "rosters"),
      people: await passRow(ctx, "people"),
    };
    const anchor = rows[LEASE_PASS];
    if (anchor.lease && anchor.lease.expiresAt > args.now)
      return { ok: false as const };
    await ctx.db.patch(anchor._id, {
      lease: { runId: args.runId, expiresAt: args.now + MLB_SYNC_LEASE_MS },
    });
    return {
      ok: true as const,
      cursors: {
        ...(rows.teams.lastSuccessStartedAt !== undefined
          ? { teams: rows.teams.lastSuccessStartedAt }
          : {}),
        ...(rows.rosters.lastSuccessStartedAt !== undefined
          ? { rosters: rows.rosters.lastSuccessStartedAt }
          : {}),
        ...(rows.people.lastSuccessStartedAt !== undefined
          ? { people: rows.people.lastSuccessStartedAt }
          : {}),
      },
    };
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
      lease: { runId: args.runId, expiresAt: args.now + MLB_SYNC_LEASE_MS },
    });
    return true;
  },
});

const passOutcomeValidator = v.object({
  outcome: v.union(v.literal("ok"), v.literal("partial"), v.literal("failed")),
  counts: v.record(v.string(), v.number()),
  error: v.optional(v.string()),
  detail: mlbSyncLastRunValidator.fields.detail,
});

/**
 * Record each pass's `lastRun` and release the lease. A pass's cursor
 * (`lastSuccessStartedAt`) moves ONLY when the pass was fully successful and
 * this was not a dry run: a failed night re-reads the same window.
 */
export const finishRun = internalMutation({
  args: {
    runId: v.string(),
    startedAt: v.number(),
    finishedAt: v.number(),
    dryRun: v.boolean(),
    passes: v.object({
      teams: passOutcomeValidator,
      rosters: passOutcomeValidator,
      people: passOutcomeValidator,
    }),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    for (const pass of ["teams", "rosters", "people"] as const) {
      const row = await passRow(ctx, pass);
      const result = args.passes[pass];
      const c = result.counts as Partial<SyncCounts>;
      await ctx.db.patch(row._id, {
        lastRun: {
          startedAt: args.startedAt,
          finishedAt: args.finishedAt,
          outcome: result.outcome,
          counts: lastRunCounts({
            fetched: 0,
            failedFetches: 0,
            playersCreated: 0,
            teamsCreated: 0,
            leaguesCreated: 0,
            teamsLinked: 0,
            teamsExtended: 0,
            stintsAdded: 0,
            stintsExtended: 0,
            stintsEnded: 0,
            birthDatesFilled: 0,
            parentClubsFilled: 0,
            rehabSkipped: 0,
            coachIdSwaps: 0,
            held: 0,
            teamsWaiting: 0,
            suggestionsRaised: 0,
            suggestionsCleared: 0,
            ...c,
          }),
          ...(result.error !== undefined
            ? { error: truncateSyncError(result.error) }
            : {}),
          ...(result.detail ? { detail: result.detail } : {}),
        },
        ...(result.outcome === "ok" && !args.dryRun
          ? { lastSuccessStartedAt: args.startedAt }
          : {}),
        ...(pass === LEASE_PASS && row.lease?.runId === args.runId
          ? { lease: undefined }
          : {}),
      });
    }
    return null;
  },
});

/** Ops: the three pass rows, for the runbook's "reading lastRun". Internal only. */
export const readState = internalQuery({
  args: {},
  returns: v.array(
    v.object({
      pass: mlbSyncPassValidator,
      lastSuccessStartedAt: v.optional(v.number()),
      lastRun: v.optional(mlbSyncLastRunValidator),
      leaseHeldUntil: v.optional(v.number()),
    }),
  ),
  handler: async (ctx) => {
    const out = [];
    for (const pass of ["teams", "rosters", "people"] as const) {
      const row = await ctx.db
        .query("mlbSyncState")
        .withIndex("by_pass", (q) => q.eq("pass", pass))
        .first();
      out.push({
        pass,
        ...(row?.lastSuccessStartedAt !== undefined
          ? { lastSuccessStartedAt: row.lastSuccessStartedAt }
          : {}),
        ...(row?.lastRun ? { lastRun: row.lastRun } : {}),
        ...(row?.lease ? { leaseHeldUntil: row.lease.expiresAt } : {}),
      });
    }
    return out;
  },
});

/**
 * NEO-679 — the history run's record. Written on the `history` row after every
 * season and when the run ends; it never touches the nightly's rows, cursors or
 * `lastRun`. `release` also frees the run lease (the nightly's `finishRun` is
 * not used: it would stamp the nightly's own passes). Returns false, writing
 * nothing, when this run no longer holds the lease.
 */
export const recordHistory = internalMutation({
  args: {
    runId: v.string(),
    history: mlbSyncHistoryValidator,
    lastRun: v.optional(mlbSyncLastRunValidator),
    release: v.boolean(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const anchor = await passRow(ctx, LEASE_PASS);
    if (anchor.lease?.runId !== args.runId) return false;
    const row = await passRow(ctx, "history");
    await ctx.db.patch(row._id, {
      history: args.history,
      ...(args.lastRun ? { lastRun: args.lastRun } : {}),
    });
    if (args.release) await ctx.db.patch(anchor._id, { lease: undefined });
    return true;
  },
});

/** Ops: the history run's record, for the runbook. Internal only. */
export const readHistory = internalQuery({
  args: {},
  returns: v.union(
    v.null(),
    v.object({
      lastRun: v.optional(mlbSyncLastRunValidator),
      history: v.optional(mlbSyncHistoryValidator),
      leaseHeldUntil: v.optional(v.number()),
    }),
  ),
  handler: async (ctx) => {
    const row = await ctx.db
      .query("mlbSyncState")
      .withIndex("by_pass", (q) => q.eq("pass", "history"))
      .first();
    const anchor = await ctx.db
      .query("mlbSyncState")
      .withIndex("by_pass", (q) => q.eq("pass", LEASE_PASS))
      .first();
    if (!row) return null;
    return {
      ...(row.lastRun ? { lastRun: row.lastRun } : {}),
      ...(row.history ? { history: row.history } : {}),
      ...(anchor?.lease ? { leaseHeldUntil: anchor.lease.expiresAt } : {}),
    };
  },
});
