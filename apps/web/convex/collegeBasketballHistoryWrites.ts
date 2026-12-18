/**
 * NEO-835 (U7) - the one-time college basketball history's database half: the
 * pros it reads, the one write (25 people) and the run's record. The entry is
 * `collegeBasketballHistory.ts`, the chain `collegeBasketballHistoryRun.ts`.
 *
 * ## What a write does, per person
 *
 *  1. Find him: the NB player holding any of his college ids; else the pro the
 *     rule proved him to be; else the player of his name holding one of his ids
 *     from the other gender's file, whom a college rule-out may still tell apart
 *     (then he is left out and listed); else he is nobody NB holds and is
 *     created, with an explicit `{ create: true }` so the loader never asks.
 *  2. Give him his seasons (`careerWithSeasons`) and his college ids. A player
 *     who holds an NBA or WNBA id gets the seasons and no college id.
 *
 * Nothing is deleted, renamed or overwritten, no birth date is written on a
 * player NB holds, and no suggestion is ever raised. A person one of whose teams
 * is gone since the plan was made (`collegeBasketballTeamFold` deletes rows) is
 * not written at all, and is listed.
 *
 * ## Why a crash can't double anybody
 *
 * A created player, his stints and all his ids are one transaction, and so is
 * the run's place in the plan (`peopleDone`): a chunk is written and counted, or
 * neither. Started again from anywhere, step 1 finds by id everyone already
 * created, and finds each pro by the same proofs.
 */
import { v, type Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { assertBulkLoadArmed, loadRosterPlayers, type StintFactCaches } from "./bulkLoad";
import { basketballPassRow, BASKETBALL_ROWS_PER_CALL } from "./basketballSyncWrites";
import { collegeLeagueValidator } from "./collegeBasketballSyncWrites";
import { careerWithSeasons } from "./lib/basketballSync/collegeHistory";
import {
  COLLEGE_LEAGUE_FACTS,
  otherCollegeLeague,
  PRO_ATHLETE_SLOTS,
  type CollegeBasketballLeague,
} from "./lib/basketballSync/collegeRosterSource";
import { historyLastRun, type HistoryOutcome } from "./lib/basketballSync/historyRun";
import { BASKETBALL_LEAGUES, LEAGUE_FACTS } from "./lib/basketballSync/leagues";
import { readBasketballCareer } from "./lib/basketballSync/nbCareer";
import { collegeRuleOut } from "./lib/basketballSync/samePersonEvidence";
import { seasonsOf } from "./lib/basketballSync/samePersonRecords";
import { basketballSportId, BASKETBALL_SYNC_SPORT } from "./lib/basketballSync/sportRow";
import {
  COLLEGE_BASKETBALL_LEASE_PASS,
  collegeRosterHistoryValidator,
  type BasketballSyncPass,
  type CollegeRosterHistory,
} from "./lib/basketballSync/state";
import { linkPlayerSourceId, pagePlayerIdsInSlot, playerIdsBySourceId, sourceIdsOfPlayer } from "./lib/playerSourceIds";
import { holdsProId } from "./lib/sourceCollegeWrites";
import { namesAgree } from "./lib/sourceRosterWrites";
import { bump, datableBirthYear, type Counter } from "./mlbSyncWrites";
import { pagePlayerSportRows, playerBelongsToSport } from "./players";
import { sortTeamYears } from "../lib/players/team-tenure";

/** People per write: each is at most a handful of small reads and writes. */
export const HISTORY_PEOPLE_PER_CALL = BASKETBALL_ROWS_PER_CALL;
/** Players read per `prosPage` call. Only a pro costs more than his own row: his ids and his teams. */
export const PROS_PAGE = 500;
/** Pro team rows read per league (about 30 clubs, a few era rows each). */
const PRO_TEAM_READ_LIMIT = 1_000;
/** The most lines a run's record keeps, and how long one may be: together well under a row's 1 MB. */
export const HISTORY_LINES_MAX = 2_000;
const HISTORY_LINE_LENGTH = 300;

export const HISTORY_PASS_OF = {
  mcbb: "mcbbRosterHistory",
  wcbb: "wcbbRosterHistory",
} as const satisfies Record<CollegeBasketballLeague, BasketballSyncPass>;

// ---------------------------------------------------------------------------
// The pros
// ---------------------------------------------------------------------------

/**
 * The walks that together find every pro, each page by page. A pro can be on
 * more than one, with the same facts.
 *  - `home`, `member`: basketball's players, and those whose home sport is
 *    another one, who have a playing stint at an NBA or WNBA team;
 *  - `nba`, `wnba`: the players who hold one of the league's athlete ids.
 */
export const PROS_LEGS = ["home", "member", "nba", "wnba"] as const;

/** Every NB team linked to an NBA or WNBA team. */
async function proTeams(ctx: QueryCtx): Promise<Doc<"teams">[]> {
  const nba = await ctx.db
    .query("teams")
    .withIndex("by_espn_nba_team_id", (q) => q.gt("externalIds.espnNbaTeamId", ""))
    .take(PRO_TEAM_READ_LIMIT);
  const wnba = await ctx.db
    .query("teams")
    .withIndex("by_espn_wnba_team_id", (q) => q.gt("externalIds.espnWnbaTeamId", ""))
    .take(PRO_TEAM_READ_LIMIT);
  return [...nba, ...wnba];
}

/**
 * One page of the NB players who have played in, or hold an id of, the NBA or the
 * WNBA, with every college stint NB has on them. With both histories loaded NB
 * has 80,000 college players and 5,000 pros, so a player who is no pro is told
 * from his own row alone.
 */
export const prosPage = internalQuery({
  args: {
    leg: v.union(...PROS_LEGS.map((leg) => v.literal(leg))),
    cursor: v.union(v.string(), v.null()),
  },
  returns: v.object({
    pros: v.array(
      v.object({
        playerId: v.id("players"),
        league: v.union(v.literal("nba"), v.literal("wnba")),
        name: v.string(),
        nameNormalized: v.string(),
        aliases: v.optional(v.array(v.string())),
        birthDate: v.optional(v.string()),
        birthYear: v.optional(v.number()),
        athleteIds: v.array(v.string()),
        firstYear: v.optional(v.number()),
        collegeStints: v.array(
          v.object({ school: v.string(), fromYear: v.optional(v.number()), toYear: v.optional(v.number()) }),
        ),
      }),
    ),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const sportId = await basketballSportId(ctx);
    const teams = await proTeams(ctx);
    const isProTeam = new Set(teams.map((t) => t._id));
    const playedPro = (player: Doc<"players">) =>
      (player.teamYears ?? []).some((s) => s.role === undefined && isProTeam.has(s.teamId));
    let players: Doc<"players">[];
    let page: { isDone: boolean; continueCursor: string };
    if (args.leg === "nba" || args.leg === "wnba") {
      const read = await pagePlayerIdsInSlot(ctx, LEAGUE_FACTS[args.leg].rosterSlot, args.cursor, PROS_PAGE);
      players = [];
      for (const playerId of new Set(read.page)) {
        const player = await ctx.db.get(playerId);
        // One who played is on the first two walks.
        if (player && !playedPro(player) && (await playerBelongsToSport(ctx, player, sportId))) players.push(player);
      }
      page = read;
    } else if (args.leg === "home") {
      const read = await ctx.db
        .query("players")
        .withIndex("by_sport_id", (q) => q.eq("sportId", sportId))
        .paginate({ numItems: PROS_PAGE, cursor: args.cursor });
      players = read.page.filter(playedPro);
      page = read;
    } else {
      const read = await pagePlayerSportRows(ctx, args.cursor, PROS_PAGE);
      players = [];
      for (const row of read.page) {
        if (row.sportId !== sportId) continue;
        const player = await ctx.db.get(row.playerId);
        if (player && playedPro(player)) players.push(player);
      }
      page = read;
    }
    const caches: StintFactCaches = { teams: new Map(teams.map((t) => [t._id, t])), leagueLevels: new Map() };
    const pros = [];
    for (const player of players) {
      const career = await readBasketballCareer(ctx, player, sportId, caches);
      const ids = await sourceIdsOfPlayer(ctx, player._id);
      for (const league of BASKETBALL_LEAGUES) {
        const athleteIds = [ids[LEAGUE_FACTS[league].rosterSlot] ?? []].flat();
        const pro = career.pro[league];
        if (!pro && athleteIds.length === 0) continue;
        pros.push({
          playerId: player._id,
          league,
          name: player.name,
          nameNormalized: player.nameNormalized,
          ...(player.aliases ? { aliases: player.aliases } : {}),
          ...(player.birthDate !== undefined ? { birthDate: player.birthDate } : {}),
          ...(player.birthYear !== undefined ? { birthYear: player.birthYear } : {}),
          athleteIds,
          ...pro,
          collegeStints: career.collegeStints,
        });
      }
    }
    return { pros, isDone: page.isDone, continueCursor: page.continueCursor };
  },
});

/** The NB players who hold these college ids in the league's slot, as names to compare. */
export const collegeIdHolders = internalQuery({
  args: { league: collegeLeagueValidator, athleteIds: v.array(v.string()) },
  returns: v.array(
    v.object({
      athleteId: v.string(),
      playerId: v.id("players"),
      nameNormalized: v.string(),
      aliases: v.optional(v.array(v.string())),
    }),
  ),
  handler: async (ctx, args) => {
    const out = [];
    for (const athleteId of args.athleteIds) {
      for (const playerId of await playerIdsBySourceId(ctx, COLLEGE_LEAGUE_FACTS[args.league].rosterSlot, athleteId)) {
        const player = await ctx.db.get(playerId);
        if (!player) continue;
        const { nameNormalized, aliases } = player;
        out.push({ athleteId, playerId, nameNormalized, ...(aliases ? { aliases } : {}) });
      }
    }
    return out;
  },
});

// ---------------------------------------------------------------------------
// The run's record
// ---------------------------------------------------------------------------

const runArgs = {
  runId: v.string(),
  league: collegeLeagueValidator,
};

export const collegeHistoryRunValidator = v.object({
  ...runArgs,
  startedAt: v.number(),
  dryRun: v.boolean(),
  fromSeason: v.number(),
  toSeason: v.number(),
  /** The labels the other gender's files cover. */
  otherSeasons: v.object({ from: v.number(), to: v.number() }),
});
export type CollegeHistoryRun = Infer<typeof collegeHistoryRunValidator>;

/**
 * Schedule the run's next step and name it on the lease, in one write, so that a
 * step the platform killed can be told from one still going (`deadStep`). False,
 * with nothing scheduled, when the run no longer holds the lease.
 */
export const scheduleStep = internalMutation({
  args: { run: collegeHistoryRunValidator },
  returns: v.boolean(),
  handler: async (ctx, args): Promise<boolean> => {
    const anchor = await basketballPassRow(ctx, COLLEGE_BASKETBALL_LEASE_PASS);
    if (anchor.lease?.runId !== args.run.runId) return false;
    const stepId: Id<"_scheduled_functions"> = await ctx.scheduler.runAfter(
      0,
      internal.collegeBasketballHistoryRun.step,
      { run: args.run },
    );
    await ctx.db.patch(anchor._id, { lease: { ...anchor.lease, stepId } });
    return true;
  },
});

/** The history row, when `runId` still holds the college lease and the row is this run's. */
async function rowOfRun(
  ctx: MutationCtx,
  args: { runId: string; league: CollegeBasketballLeague },
): Promise<(Doc<"basketballSyncState"> & { collegeRosterHistory: CollegeRosterHistory }) | null> {
  const anchor = await basketballPassRow(ctx, COLLEGE_BASKETBALL_LEASE_PASS);
  if (anchor.lease?.runId !== args.runId) return null;
  const row = await basketballPassRow(ctx, HISTORY_PASS_OF[args.league]);
  const history = row.collegeRosterHistory;
  return history?.runId === args.runId ? { ...row, collegeRosterHistory: history } : null;
}

const boundedLines = (lines: ReadonlyArray<string>): string[] =>
  lines.slice(0, HISTORY_LINES_MAX).map((line) => line.slice(0, HISTORY_LINE_LENGTH));

/**
 * Open the run's record, once the lease is held. When the league's last run
 * asked for the same thing, did not finish and its blob is still on file, this
 * run takes over its blob and its place in it; anything else starts at zero.
 */
export const openRun = internalMutation({
  args: { ...runArgs, startedAt: v.number(), dryRun: v.boolean(), fromSeason: v.number(), toSeason: v.number() },
  returns: v.object({ resumed: v.boolean() }),
  handler: async (ctx, args) => {
    const anchor = await basketballPassRow(ctx, COLLEGE_BASKETBALL_LEASE_PASS);
    if (anchor.lease?.runId !== args.runId) throw new Error("This run does not hold the college basketball lease.");
    const row = await basketballPassRow(ctx, HISTORY_PASS_OF[args.league]);
    const was = row.collegeRosterHistory;
    const resumed =
      was !== undefined &&
      !was.done &&
      was.dryRun === args.dryRun &&
      was.fromSeason === args.fromSeason &&
      was.toSeason === args.toSeason &&
      anchor.stagedBlob?.runId === was.runId;
    if (resumed) {
      await ctx.db.patch(anchor._id, {
        stagedBlob: { runId: args.runId, storageId: (anchor.stagedBlob as { storageId: Id<"_storage"> }).storageId },
      });
    }
    const { counts = {}, failures = [] } = (resumed && row.lastRun?.detail) || {};
    const lastRun = historyLastRun(args, { totals: counts, failures: [] }, undefined, undefined);
    await ctx.db.patch(row._id, {
      collegeRosterHistory: {
        ...(resumed ? was : { seasons: [], waiting: [], waitingTotal: 0 }),
        runId: args.runId,
        fromSeason: args.fromSeason,
        toSeason: args.toSeason,
        dryRun: args.dryRun,
        loadStartedAt: args.startedAt,
        done: false,
      },
      lastRun: {
        ...lastRun,
        detail: { ...lastRun.detail, failures },
        season: args.toSeason,
        sourceSeason: args.toSeason,
      },
    });
    return { resumed };
  },
});

/** Where the run is: its blob, and how many people of the plan are written. */
export const position = internalQuery({
  args: runArgs,
  returns: v.object({ storageId: v.optional(v.id("_storage")), peopleDone: v.number() }),
  handler: async (ctx, args) => {
    const read = (pass: BasketballSyncPass) =>
      ctx.db
        .query("basketballSyncState")
        .withIndex("by_pass", (q) => q.eq("pass", pass))
        .first();
    const blob = (await read(COLLEGE_BASKETBALL_LEASE_PASS))?.stagedBlob;
    return {
      ...(blob?.runId === args.runId ? { storageId: blob.storageId } : {}),
      peopleDone: (await read(HISTORY_PASS_OF[args.league]))?.lastRun?.detail?.counts.peopleDone ?? 0,
    };
  },
});

/** Copy the blob's finished seasons onto the record, for whoever is watching. */
export const recordSeasons = internalMutation({
  args: { ...runArgs, seasons: collegeRosterHistoryValidator.fields.seasons },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await rowOfRun(ctx, args);
    if (!row) return null;
    await ctx.db.patch(row._id, {
      collegeRosterHistory: {
        ...row.collegeRosterHistory,
        seasons: args.seasons,
        cursor: args.seasons[args.seasons.length - 1]?.season,
      },
    });
    return null;
  },
});

/**
 * Close the record and release the lease, in one write. Only a finished run
 * (`report`) gets its lists and season totals; a failed one keeps the counts
 * its resume goes on from.
 */
export const closeRun = internalMutation({
  args: {
    ...runArgs,
    finishedAt: v.number(),
    error: v.optional(v.string()),
    report: v.optional(
      v.object({
        counts: v.record(v.string(), v.number()),
        lines: v.array(v.string()),
        waiting: collegeRosterHistoryValidator.fields.waiting,
        waitingTotal: v.number(),
      }),
    ),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const row = await rowOfRun(ctx, args);
    if (!row || !row.lastRun) return false;
    const { report } = args;
    const history = row.collegeRosterHistory;
    const totals: Record<string, number> = { ...row.lastRun.detail?.counts };
    if (report) {
      for (const counts of [report.counts, ...history.seasons.map((s) => s.counts)]) {
        for (const [key, n] of Object.entries(counts)) totals[key] = (totals[key] ?? 0) + n;
      }
      totals.linesListed = (row.lastRun.detail?.failures.length ?? 0) + report.lines.length;
    }
    const outcome: HistoryOutcome = report ? "ok" : "failed";
    const lastRun = historyLastRun(
      { startedAt: row.lastRun.startedAt, dryRun: history.dryRun },
      { totals, failures: [] },
      outcome,
      args.finishedAt,
      args.error,
    );
    await ctx.db.patch(row._id, {
      collegeRosterHistory: {
        ...history,
        done: report !== undefined,
        ...(report ? { waiting: report.waiting, waitingTotal: report.waitingTotal } : {}),
      },
      lastRun: {
        ...lastRun,
        detail: {
          ...lastRun.detail,
          failures: boundedLines([...(row.lastRun.detail?.failures ?? []), ...(report?.lines ?? [])]),
        },
        season: history.toSeason,
        sourceSeason: history.toSeason,
      },
    });
    const anchor = await basketballPassRow(ctx, COLLEGE_BASKETBALL_LEASE_PASS);
    await ctx.db.patch(anchor._id, { lease: undefined });
    return true;
  },
});

// ---------------------------------------------------------------------------
// The write
// ---------------------------------------------------------------------------

const personValidator = v.object({
  athleteIds: v.array(v.string()),
  name: v.string(),
  birthDate: v.optional(v.string()),
  playerId: v.optional(v.id("players")),
  seasons: v.array(v.object({ label: v.number(), teamId: v.id("teams") })),
});

/**
 * People `offset` onwards of the plan, and the run's place moved past them. A
 * dry run does the same reads and moves the same counters, and writes no NB row.
 *
 * Returns how many people of the plan are done: the next offset. When `offset`
 * is not the run's place (a chunk already written), nothing is done again.
 * `null`: the run no longer holds the lease, so nothing was written.
 */
export const applyPeople = internalMutation({
  args: { ...runArgs, offset: v.number(), total: v.number(), people: v.array(personValidator) },
  returns: v.union(v.null(), v.number()),
  handler: async (ctx, args): Promise<number | null> => {
    const row = await rowOfRun(ctx, args);
    if (!row || !row.lastRun) return null;
    const { dryRun, loadStartedAt } = row.collegeRosterHistory;
    if (!dryRun) assertBulkLoadArmed("BULK_LOAD");
    const before = row.lastRun.detail?.counts ?? {};
    const done = before.peopleDone ?? 0;
    if (done !== args.offset) return done;

    const slot = COLLEGE_LEAGUE_FACTS[args.league].rosterSlot;
    const otherSlot = COLLEGE_LEAGUE_FACTS[otherCollegeLeague(args.league)].rosterSlot;
    const sportId = await basketballSportId(ctx);
    const counts: Counter = {};
    const lines: string[] = [];
    const toCreate: typeof args.people = [];
    const holdBack = (person: (typeof args.people)[number], why: string) => {
      bump(counts, "held");
      lines.push(`Not written: ${person.name}, college ${person.athleteIds.join("+")}: ${why}`);
    };

    const teams = new Map<Id<"teams">, Doc<"teams"> | null>();
    for (const person of args.people) {
      let gone: Id<"teams"> | undefined;
      for (const { teamId } of person.seasons) {
        if (!teams.has(teamId)) teams.set(teamId, await ctx.db.get(teamId));
        if (!teams.get(teamId)) gone ??= teamId;
      }
      if (gone) {
        holdBack(person, `NB team ${gone} is gone`);
        continue;
      }
      const holders = new Set<Id<"players">>();
      for (const id of person.athleteIds) {
        for (const holder of await playerIdsBySourceId(ctx, slot, id)) holders.add(holder);
      }
      if (holders.size > 1) {
        holdBack(person, `his ids are on ${holders.size} NB players (${[...holders].join(", ")})`);
        continue;
      }
      const [holder] = holders;
      let playerId = holder ?? person.playerId;
      if (playerId === undefined) {
        // The same id and name in the other gender's file: one person, unless a college rule-out says not.
        const same = new Map<Id<"players">, Doc<"players">>();
        for (const id of person.athleteIds) {
          for (const other of await playerIdsBySourceId(ctx, otherSlot, id)) {
            const player = await ctx.db.get(other);
            if (player && namesAgree(person.name, player)) same.set(other, player);
          }
        }
        if (same.size > 1) {
          holdBack(person, `his ids are on ${same.size} NB players (${[...same.keys()].join(", ")})`);
          continue;
        }
        const [found] = same.values();
        if (found) {
          const career = await readBasketballCareer(ctx, found, sportId);
          const by = collegeRuleOut(
            {
              ...(person.birthDate ? { birthDate: person.birthDate } : {}),
              seasons: person.seasons.map(({ label, teamId }) => ({
                label,
                school: teams.get(teamId)?.externalIds?.espnCollegeBasketballTeamId ?? `unlinked:${teamId}`,
              })),
            },
            {
              ...(found.birthDate ? { birthDate: found.birthDate } : {}),
              seasons: career.collegeStints.flatMap(seasonsOf),
            },
          );
          if (by) {
            holdBack(person, `his id is on NB player ${found._id} from the other gender's file, and ${by}`);
            continue;
          }
          playerId = found._id;
        }
      }
      if (playerId === undefined) {
        toCreate.push(person);
        continue;
      }
      if (holder && person.playerId && holder !== person.playerId) {
        lines.push(`Already on another player: ${person.name} is proven to be ${person.playerId}, his college id is on ${holder}`);
      }
      const player = await ctx.db.get(playerId);
      if (
        !player ||
        !(await playerBelongsToSport(ctx, player, sportId)) ||
        (!holder && !namesAgree(person.name, player))
      ) {
        holdBack(person, `NB player ${playerId} is gone, renamed or not in basketball`);
        continue;
      }
      const career = player.teamYears ?? [];
      const next = careerWithSeasons(career, person.seasons);
      const held = new Set(career.map((s) => JSON.stringify(s)));
      const changed = next.filter((s) => !held.has(JSON.stringify(s))).length;
      if (changed > 0) {
        const added = Math.max(0, next.length - career.length);
        bump(counts, "stintsAdded", added);
        bump(counts, "stintsExtended", changed - added);
        if (!dryRun) {
          await ctx.db.patch(player._id, { teamYears: sortTeamYears(next), lastUpdated: Date.now() });
        }
      }
      const mine = [(await sourceIdsOfPlayer(ctx, player._id))[slot] ?? []].flat();
      const missing = (await holdsProId(ctx, player._id, PRO_ATHLETE_SLOTS))
        ? []
        : person.athleteIds.filter((id) => !mine.includes(id));
      bump(counts, "collegeIdsLinked", missing.length);
      if (!dryRun) for (const id of missing) await linkPlayerSourceId(ctx, player._id, slot, id);
      bump(counts, changed > 0 || missing.length > 0 ? "playersLinked" : "playersUnchanged");
    }

    // The loader stops at its own budget, so what it did not reach is sent again.
    for (let at = 0; at < toCreate.length; ) {
      const part = toCreate.slice(at);
      const loaded = await loadRosterPlayers(
        ctx,
        {
          sport: BASKETBALL_SYNC_SPORT,
          loadStartedAt,
          players: part.map((person) => {
            const birthYear = datableBirthYear(person.birthDate);
            return {
              key: person.athleteIds[0],
              name: person.name,
              ...(birthYear !== undefined ? { birthYear, birthDate: person.birthDate } : {}),
              sourceId: { slot, value: person.athleteIds[0] },
              stints: careerWithSeasons([], person.seasons),
              decision: { create: true as const },
            };
          }),
        },
        !dryRun,
      );
      for (const [i, result] of loaded.results.entries()) {
        const person = part[i];
        if (result.status !== "created" && result.status !== "would-create") {
          holdBack(person, `the loader answered "${result.status}"`);
          continue;
        }
        bump(counts, "playersCreated");
        bump(counts, "collegeIdsLinked", person.athleteIds.length);
        if (result.playerId) {
          for (const id of person.athleteIds.slice(1)) await linkPlayerSourceId(ctx, result.playerId, slot, id);
        }
      }
      bump(counts, "stintsAdded", loaded.summary.stintsAdded);
      at += loaded.processed;
    }

    const totals: Record<string, number> = { ...before };
    for (const [key, n] of Object.entries(counts)) if (n) totals[key] = (totals[key] ?? 0) + n;
    totals.peopleToDo = args.total;
    totals.peopleDone = done + args.people.length;
    await ctx.db.patch(row._id, {
      lastRun: {
        ...row.lastRun,
        detail: {
          counts: totals,
          failures: boundedLines([...(row.lastRun.detail?.failures ?? []), ...lines]),
          dryRun,
        },
      },
    });
    return totals.peopleDone;
  },
});
