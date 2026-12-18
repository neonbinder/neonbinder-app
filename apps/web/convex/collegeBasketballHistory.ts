/**
 * NEO-835 (U7) - the one-time college basketball history: every Division I
 * roster player of every season the files cover, men from the 2003 label and
 * women from 2004. Men and women are two runs. The entry and the read; the chain
 * is `collegeBasketballHistoryRun.ts`, the database half
 * `collegeBasketballHistoryWrites.ts`, the pure rules `lib/basketballSync/`.
 *
 * It works per person and not per season, because the rule that says two ids are
 * one player, or that a college player is an NBA or WNBA player NB holds, needs
 * whole careers. So it asks no question: what can't be proven becomes a separate
 * player, and the run's record lists it.
 *
 * Each run reads both genders' files, though it writes only its own: a player
 * who is in both under one ESPN id and name is one person, and a row that can't
 * be hers is left out and listed (`lib/basketballSync/bothFiles.ts`).
 *
 * The files are an input and a link, never NB's truth: the run adds seasons to
 * players NB holds, creates the ones it lacks and attaches ESPN ids as links. It
 * deletes nothing, renames nobody and creates no team. Only schools linked in NB
 * count, a former Division I school only up to its last season in it; the rest
 * is skipped and counted.
 *
 * A rerun writes nothing. A run that stopped is started again with the same
 * arguments: it goes on where it stopped if its stored file is still there, and
 * otherwise from the start, which is as safe (`collegeBasketballHistoryWrites.ts`
 * says why).
 */
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalQuery } from "./_generated/server";
import { getLatestCollegeRosterLabel } from "./adapters/sportsdataverse";
import { basketballSyncIo } from "./basketballSync";
import { assertBulkLoadArmed } from "./bulkLoad";
import { HISTORY_PASS_OF } from "./collegeBasketballHistoryWrites";
import { collegeLeagueValidator, deadStep } from "./collegeBasketballSyncWrites";
import { otherCollegeLeague, type CollegeBasketballLeague } from "./lib/basketballSync/collegeRosterSource";
import {
  basketballLastRunValidator,
  COLLEGE_BASKETBALL_LEASE_PASS,
  collegeRosterHistoryValidator,
  type BasketballSyncPass,
  type CollegeRosterHistory,
} from "./lib/basketballSync/state";
import { isProductionDeployment } from "./mlbHistory";

/** The first label each gender's game rosters cover. */
export const COLLEGE_HISTORY_FIRST_SEASON: Record<CollegeBasketballLeague, number> = { mcbb: 2003, wcbb: 2004 };
/** The confirm phrase a production deployment also needs (see `isProductionDeployment`). */
export const COLLEGE_BASKETBALL_HISTORY_PROD_PHRASE = "COLLEGE_BASKETBALL_HISTORY_PROD";

/**
 * Ops entry (an armed internal action; there is no screen and no cron).
 *
 *  - `confirm: "BULK_LOAD"` always. A real run also needs `ALLOW_BULK_LOAD=true`,
 *    read again at every step and every write, so taking it away stops the run.
 *    On a production deployment a real run also needs
 *    `confirmProd: "COLLEGE_BASKETBALL_HISTORY_PROD"`. `COLLEGE_BASKETBALL_SYNC_ENABLED`
 *    is the nightly's and is not read: it stays off until the history is in.
 *  - `fromSeason`, `toSeason`: labels, the season's ending year (2002-03 is 2003),
 *    from the league's first to its newest roster file's. One run has to cover
 *    them all: the same-player rule compares the seasons it is given.
 *  - A dry run reads the same, leaves the same record and writes nothing else.
 *
 * It shares the nightly's lease, so neither runs during the other, nor the men's
 * history during the women's. Returns once the run is scheduled; read it with
 * `collegeBasketballHistory:readHistory`.
 */
export const start = internalAction({
  args: {
    confirm: v.string(),
    confirmProd: v.optional(v.string()),
    league: collegeLeagueValidator,
    dryRun: v.optional(v.boolean()),
    fromSeason: v.number(),
    toSeason: v.number(),
  },
  returns: v.object({
    started: v.boolean(),
    runId: v.optional(v.string()),
    /** It took over the stored file of a run that stopped. */
    resumed: v.optional(v.boolean()),
    reason: v.optional(v.string()),
  }),
  handler: async (ctx, args): Promise<{ started: boolean; runId?: string; resumed?: boolean; reason?: string }> => {
    const { league, fromSeason, toSeason } = args;
    const dryRun = args.dryRun === true;
    if (dryRun) {
      if (args.confirm !== "BULK_LOAD") {
        throw new ConvexError('The college basketball history requires confirm: "BULK_LOAD".');
      }
    } else {
      assertBulkLoadArmed(args.confirm);
      if (isProductionDeployment() && args.confirmProd !== COLLEGE_BASKETBALL_HISTORY_PROD_PHRASE) {
        throw new ConvexError(
          `This is a production deployment: the college basketball history also needs confirmProd: "${COLLEGE_BASKETBALL_HISTORY_PROD_PHRASE}".`,
        );
      }
    }
    const first = COLLEGE_HISTORY_FIRST_SEASON[league];
    if (!Number.isInteger(fromSeason) || !Number.isInteger(toSeason) || fromSeason < first || fromSeason > toSeason) {
      throw new ConvexError(`fromSeason and toSeason must be whole years, in order, and at least ${first}.`);
    }
    const latest = await getLatestCollegeRosterLabel(league, { now: basketballSyncIo.now });
    if (!latest.ok) return { started: false, reason: latest.error };
    if (toSeason > latest.data) {
      throw new ConvexError(`toSeason must be at most ${latest.data}, the newest roster file.`);
    }

    // The other gender's files are read too, to find the people who are in both.
    const other = otherCollegeLeague(league);
    const otherLatest = await getLatestCollegeRosterLabel(other, { now: basketballSyncIo.now });
    if (!otherLatest.ok) return { started: false, reason: otherLatest.error };

    const now = Date.now();
    const runId = `cbh-${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const lease = await ctx.runMutation(internal.collegeBasketballSyncWrites.takeLease, { runId, now });
    if (!lease.ok) return { started: false, reason: "Another college basketball sync run holds the lease." };
    const run = { runId, league, startedAt: now, dryRun, fromSeason, toSeason };
    const { resumed }: { resumed: boolean } = await ctx.runMutation(internal.collegeBasketballHistoryWrites.openRun, run);
    // Any other run's blob is an orphan now that this one holds the lease.
    if (!resumed) await ctx.runMutation(internal.collegeBasketballStagedBlob.clearStagedBlob, {});
    await ctx.runMutation(internal.collegeBasketballHistoryWrites.scheduleStep, {
      run: { ...run, otherSeasons: { from: COLLEGE_HISTORY_FIRST_SEASON[other], to: otherLatest.data } },
    });
    return { started: true, runId, resumed };
  },
});

const resumeWith = (league: CollegeBasketballLeague, { fromSeason, toSeason, dryRun }: CollegeRosterHistory): string =>
  "Start it again with the same arguments: it goes on from its stored file, or from the start if that is gone. " +
  `collegeBasketballHistory:start league=${league} fromSeason=${fromSeason} toSeason=${toSeason} dryRun=${dryRun}.`;

/**
 * Ops: one league's history record, while it runs and after. Internal only.
 *  - `history.cursor`: the last season read; `lastRun.detail.counts.peopleDone`
 *    of `peopleToDo`: the write's place. `history.done`: it finished.
 *  - `lastRun.detail.failures`: the lists, one line per finding, once finished.
 *  - `history.waiting`: the unlinked schools, the most games first;
 *    `waitingTotal` counts them all.
 *  - `stopped`: the run is over and never finished: why, and how to go on.
 *  - `leaseHeldUntil`: a college run holds the lease. One that `stopped` is no
 *    bar to the next start.
 */
export const readHistory = internalQuery({
  args: { league: collegeLeagueValidator },
  returns: v.union(
    v.null(),
    v.object({
      lastRun: v.optional(basketballLastRunValidator),
      history: v.optional(collegeRosterHistoryValidator),
      stopped: v.optional(v.object({ error: v.string(), resume: v.string() })),
      leaseHeldUntil: v.optional(v.number()),
    }),
  ),
  handler: async (ctx, args) => {
    const read = (pass: BasketballSyncPass) =>
      ctx.db
        .query("basketballSyncState")
        .withIndex("by_pass", (q) => q.eq("pass", pass))
        .first();
    const row = await read(HISTORY_PASS_OF[args.league]);
    if (!row) return null;
    const lease = (await read(COLLEGE_BASKETBALL_LEASE_PASS))?.lease;
    const history = row.collegeRosterHistory;
    const inFlight = history !== undefined && row.lastRun?.outcome === undefined;
    const dead =
      inFlight &&
      (lease?.runId === history.runId ? await deadStep(ctx, lease) : { error: "It lost the lease, to another run or a reset." });
    return {
      ...(row.lastRun ? { lastRun: row.lastRun } : {}),
      ...(history ? { history } : {}),
      ...(dead ? { stopped: { ...dead, resume: resumeWith(args.league, history) } } : {}),
      ...(lease ? { leaseHeldUntil: lease.expiresAt } : {}),
    };
  },
});
