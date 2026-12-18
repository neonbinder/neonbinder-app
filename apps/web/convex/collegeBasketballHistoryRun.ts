"use node";
/**
 * NEO-835 (U7) - the chain of the one-time college basketball history. Node, so
 * the 54 MB season files and the 10 MB working blob are handled in Node's memory.
 *
 * Each `step` does one thing, then schedules itself:
 *
 *   collect  one season's `game_rosters` (streamed, collapsed to one pair per
 *            athlete and team) and `player_core`, both genders', added to the
 *            run's blob. The other gender's only tells who is in both files
 *   resolve  everybody at once: who each person is, against every NB pro. The
 *            blob becomes the plan: who to write, and the lists
 *   write    the plan, 25 people per mutation, for a few minutes a step
 *
 * A step takes nothing from the one before it. What to do next is read from the
 * blob (the seasons in it, or the plan) and from how many people the record says
 * are written, so a run that stopped anywhere goes on from there.
 */
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { getCollegeGameRosterPairs, getCollegePlayerCore } from "./adapters/sportsdataverse";
import { assertBulkLoadArmed } from "./bulkLoad";
import { HISTORY_PEOPLE_PER_CALL } from "./collegeBasketballHistoryWrites";
import { COLLEGE_IDS_PER_QUERY, collegeLeagueValidator } from "./collegeBasketballSyncWrites";
import { COLLEGE_LEAGUE_PASSES } from "./lib/basketballSync/college";
import {
  addOtherFile,
  addSeason,
  emptyHistoryRows,
  idsBesidePros,
  parseHistoryBlob,
  planHistory,
  type HistoryBlob,
  type HistoryPlan,
  type HistoryPro,
  type HistoryReport,
  type HistoryRows,
} from "./lib/basketballSync/collegeHistory";
import { otherCollegeLeague, type CollegeBasketballLeague } from "./lib/basketballSync/collegeRosterSource";
import type { NbPlayerName } from "./lib/basketballSync/samePerson";
import { HISTORY_STEP_BUDGET_MS } from "./mlbHistory";
import { chunk, messageOf } from "./mlbSync";

const runValidator = v.object({
  runId: v.string(),
  league: collegeLeagueValidator,
  startedAt: v.number(),
  dryRun: v.boolean(),
  fromSeason: v.number(),
  toSeason: v.number(),
  otherSeasons: v.object({ from: v.number(), to: v.number() }),
});
export type CollegeHistoryRun = {
  runId: string;
  league: CollegeBasketballLeague;
  startedAt: number;
  dryRun: boolean;
  fromSeason: number;
  toSeason: number;
  /** The labels the other gender's files cover. */
  otherSeasons: { from: number; to: number };
};

/** The lease went to another run: this one stops and says nothing on the record. */
class LeaseLost extends Error {}

/** The seams a test replaces. */
export const collegeHistoryIo = { stepBudgetMs: HISTORY_STEP_BUDGET_MS };

async function readBlob(ctx: ActionCtx, storageId: Id<"_storage">): Promise<HistoryBlob> {
  const file = await ctx.storage.get(storageId);
  const blob = file && parseHistoryBlob(await file.text());
  if (!blob) throw new Error("The run's stored file is gone or not readable.");
  return blob;
}

/**
 * Store the blob in place of the one before it. Rows and place move together: the
 * blob is the place. A file that could not be recorded is deleted, since nothing
 * else names it; the blob before it stays on the record for the resume.
 */
async function stage(ctx: ActionCtx, run: CollegeHistoryRun, blob: HistoryBlob): Promise<void> {
  const storageId = await ctx.storage.store(new Blob([JSON.stringify(blob)], { type: "application/json" }));
  let recorded: boolean;
  try {
    ({ recorded } = await ctx.runMutation(internal.collegeBasketballStagedBlob.recordStagedBlob, {
      runId: run.runId,
      storageId,
    }));
  } catch (e) {
    await ctx.storage.delete(storageId).catch(() => undefined);
    throw e;
  }
  // The mutation has already deleted the file.
  if (!recorded) throw new LeaseLost();
}

/** The record follows the blob, so a step that died between the two is put right by the next one. */
async function recordSeasons(ctx: ActionCtx, run: CollegeHistoryRun, { seasons }: HistoryBlob): Promise<void> {
  await ctx.runMutation(internal.collegeBasketballHistoryWrites.recordSeasons, {
    runId: run.runId,
    league: run.league,
    seasons,
  });
}

async function collect(ctx: ActionCtx, run: CollegeHistoryRun, blob: HistoryRows, label: number): Promise<void> {
  const schools = ctx.runQuery(internal.collegeBasketballSyncWrites.linkedSchools, { season: label });
  const seasonOf = async (league: CollegeBasketballLeague) => {
    const [pairs, core, linked] = await Promise.all([
      getCollegeGameRosterPairs(league, label),
      getCollegePlayerCore(league, label),
      schools,
    ]);
    // Half a season is no season: the birth dates and towns are what tell two people apart.
    if (!pairs.ok) throw new Error(`${label}: ${pairs.error}`);
    if (!core.ok) throw new Error(`${label}: ${core.error}`);
    return {
      label,
      pairs: pairs.data.rows,
      core: core.data.rows,
      linked: new Map(linked.map((s) => [s.code, s.teamId])),
      unreadable: pairs.data.skipped + core.data.skipped,
    };
  };
  const { from, to } = run.otherSeasons;
  const [mine, theirs] = await Promise.all([
    seasonOf(run.league),
    label >= from && label <= to ? seasonOf(otherCollegeLeague(run.league)) : undefined,
  ]);
  const added = addSeason(blob, mine);
  const next = theirs ? addOtherFile(added, theirs) : added;
  await stage(ctx, run, next);
  await recordSeasons(ctx, run, next);
}

async function resolve(ctx: ActionCtx, run: CollegeHistoryRun, blob: HistoryRows): Promise<void> {
  await recordSeasons(ctx, run, blob);
  const pros = new Map<string, HistoryPro>();
  for (const leg of ["home", "member"] as const) {
    let cursor: string | null = null;
    for (let isDone = false; !isDone; ) {
      const page: { pros: HistoryPro[]; isDone: boolean; continueCursor: string } =
        await ctx.runQuery(internal.collegeBasketballHistoryWrites.prosPage, { leg, cursor });
      for (const pro of page.pros) pros.set(`${pro.league}:${pro.playerId}`, pro);
      isDone = page.isDone;
      cursor = page.continueCursor;
    }
  }
  const nbPros = [...pros.values()];
  const beside = idsBesidePros(run.league, blob, nbPros);
  const holders = new Map<string, NbPlayerName[]>();
  for (const league of ["mcbb", "wcbb"] as const) {
    for (const athleteIds of chunk(beside[league], COLLEGE_IDS_PER_QUERY)) {
      const found = await ctx.runQuery(internal.collegeBasketballHistoryWrites.collegeIdHolders, { league, athleteIds });
      for (const { athleteId, ...holder } of found) {
        const key = `${COLLEGE_LEAGUE_PASSES[league].gender}:${athleteId}`;
        holders.set(key, [...(holders.get(key) ?? []), holder]);
      }
    }
  }
  await stage(ctx, run, planHistory(run.league, blob, nbPros, holders));
}

/** Write from `at` until the plan or the step's time runs out; true when the plan is done. */
async function write(ctx: ActionCtx, run: CollegeHistoryRun, plan: HistoryPlan, at: number): Promise<boolean> {
  const t0 = Date.now();
  while (at < plan.people.length) {
    const done: number | null = await ctx.runMutation(internal.collegeBasketballHistoryWrites.applyPeople, {
      runId: run.runId,
      league: run.league,
      offset: at,
      total: plan.people.length,
      people: plan.people.slice(at, at + HISTORY_PEOPLE_PER_CALL),
    });
    if (done === null) throw new LeaseLost();
    at = done;
    if (at < plan.people.length && Date.now() - t0 >= collegeHistoryIo.stepBudgetMs) return false;
  }
  return true;
}

/**
 * End the run. Finished: the blob goes, then the record gets its lists and the
 * lease is released. Failed: the blob stays, so the same `start` goes on from
 * it; whichever college run is next clears it otherwise.
 */
async function finish(
  ctx: ActionCtx,
  run: CollegeHistoryRun,
  end: { report: HistoryReport } | { error: string },
): Promise<void> {
  if ("report" in end) {
    await ctx.runMutation(internal.collegeBasketballStagedBlob.clearStagedBlob, { runId: run.runId });
  }
  const now = Date.now();
  await ctx.runMutation(internal.collegeBasketballHistoryWrites.closeRun, {
    runId: run.runId,
    league: run.league,
    finishedAt: now,
    ...end,
  });
  // Counts only: the names are on the record.
  console.log(
    JSON.stringify({
      msg: "college_basketball_history_run",
      runId: run.runId,
      league: run.league,
      dryRun: run.dryRun,
      outcome: "report" in end ? "ok" : "failed",
      durationMs: now - run.startedAt,
      ...("report" in end ? { counts: end.report.counts } : {}),
    }),
  );
  if ("error" in end && !run.dryRun) throw new Error(end.error);
}

/** One link of the chain. Not for callers: `collegeBasketballHistory:start` schedules it. */
export const step = internalAction({
  args: { run: runValidator },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const run: CollegeHistoryRun = args.run;
    let failure: string;
    try {
      const mine = await ctx.runMutation(internal.collegeBasketballSyncWrites.renewLease, {
        runId: run.runId,
        now: Date.now(),
      });
      if (!mine) throw new LeaseLost();
      if (!run.dryRun) assertBulkLoadArmed("BULK_LOAD");

      const at = await ctx.runQuery(internal.collegeBasketballHistoryWrites.position, {
        runId: run.runId,
        league: run.league,
      });
      const blob = at.storageId ? await readBlob(ctx, at.storageId) : emptyHistoryRows();
      if (blob.phase === "plan") {
        if (await write(ctx, run, blob, at.peopleDone)) {
          await finish(ctx, run, { report: blob.report });
          return null;
        }
      } else {
        const next = (blob.seasons[blob.seasons.length - 1]?.season ?? run.fromSeason - 1) + 1;
        if (next <= run.toSeason) await collect(ctx, run, blob, next);
        else await resolve(ctx, run, blob);
      }
      await ctx.scheduler.runAfter(0, internal.collegeBasketballHistoryRun.step, { run });
      return null;
    } catch (e) {
      if (e instanceof LeaseLost) {
        console.warn(JSON.stringify({ msg: "college_basketball_history_lease_lost", runId: run.runId }));
        return null;
      }
      failure = messageOf(e);
    }
    await finish(ctx, run, { error: failure });
    return null;
  },
});
