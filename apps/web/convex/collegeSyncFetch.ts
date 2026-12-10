"use node";
/**
 * NEO-772 (C2, P2, P14): the college sync's one fetch step. A Node action, so
 * the 6.7 MB all-teams roster is parsed in Node's memory and never in a 64 MB
 * default-runtime action. It makes the run's CFBD calls ONCE, joins the roster
 * to the season's teams, keeps only the slim fields the sync needs, stores the
 * result as one JSON blob in file storage, records it on the state row and
 * returns its id. Every later step (plan, apply, each resumed step) reads the
 * blob (`parseSeasonBlob` in `adapters/cfbd.ts`); the run's end deletes it
 * (`cfbdBudget.clearStagedBlob`).
 *
 * Needs no NB data. Internal only: nothing here is public, and the key never
 * leaves the action: a failed read says why without it, and the answer never
 * carries it. A missing `CFBD_API_KEY` is a failed pass, never a throw.
 *
 * Every attempt reserves a call first (`cfbdBudget.reserveCfbdCall`), and the
 * free `/info` preflight refuses a run the shared pool cannot cover.
 */
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, type ActionCtx } from "./_generated/server";
import {
  fetchCollegeSeason,
  fetchTeamsForLink,
  type CfbdLinkTeam,
  type CfbdOptions,
} from "./adapters/cfbd";

const failedValidator = v.object({ ok: v.literal(false), error: v.string() });

/** The run's own record of what it read; the blob holds the rows. */
const summaryValidator = v.object({
  teams: v.number(),
  roster: v.number(),
  /** null when the `/coaches` read failed. */
  coaches: v.union(v.number(), v.null()),
  coachesError: v.optional(v.string()),
  unmatchedTeams: v.number(),
  unmatchedRows: v.number(),
  skippedTeams: v.number(),
  skippedRoster: v.number(),
  skippedCoaches: v.number(),
});

/** The adapter's options for this action: the env key and the budget hook. */
function cfbdOptions(ctx: Pick<ActionCtx, "runMutation">): CfbdOptions {
  return {
    apiKey: process.env.CFBD_API_KEY,
    reserve: async () => (await ctx.runMutation(internal.cfbdBudget.reserveCfbdCall, { now: Date.now() })).ok,
  };
}

/**
 * Fetch, slim and stage one season. `season` absent = the nightly's rule (P4,
 * 3 calls in season, 4 off it); given = a history season (3 calls). `runId`
 * names the blob on the state row.
 */
export const fetchSeason = internalAction({
  args: { runId: v.string(), season: v.optional(v.number()) },
  returns: v.union(
    v.object({
      ok: v.literal(true),
      season: v.number(),
      storageId: v.id("_storage"),
      summary: summaryValidator,
    }),
    failedValidator,
  ),
  handler: async (ctx, args) => {
    const t0 = Date.now();
    const got = await fetchCollegeSeason({ ...cfbdOptions(ctx), season: args.season });
    if (!got.ok) {
      console.log(`cfbd fetchSeason failed in ${Date.now() - t0} ms`);
      return { ok: false as const, error: got.error };
    }
    const blob = got.data;
    let storageId;
    try {
      storageId = await ctx.storage.store(
        new Blob([JSON.stringify(blob)], { type: "application/json" }),
      );
    } catch {
      return { ok: false as const, error: "CFBD blob could not be stored" };
    }
    try {
      const staged = await ctx.runMutation(internal.cfbdBudget.recordStagedBlob, {
        runId: args.runId,
        storageId,
      });
      // Another run holds the lease: the mutation already deleted this run's file.
      if (!staged.recorded) {
        return { ok: false as const, error: "CFBD blob was not recorded: another run holds the lease" };
      }
    } catch {
      await ctx.storage.delete(storageId).catch(() => undefined);
      return { ok: false as const, error: "CFBD blob could not be recorded on the state row" };
    }
    console.log(
      `cfbd fetchSeason ok season=${blob.season} teams=${blob.teams.length} roster=${blob.roster.length} coaches=${blob.coaches?.length ?? "failed"} in ${Date.now() - t0} ms`,
    );
    return {
      ok: true as const,
      season: blob.season,
      storageId,
      summary: {
        teams: blob.teams.length,
        roster: blob.roster.length,
        coaches: blob.coaches ? blob.coaches.length : null,
        ...(blob.coachesError ? { coachesError: blob.coachesError } : {}),
        unmatchedTeams: blob.unmatchedTeams.length,
        unmatchedRows: blob.unmatchedRows,
        skippedTeams: blob.skipped.teams,
        skippedRoster: blob.skipped.roster,
        skippedCoaches: blob.skipped.coaches,
      },
    };
  },
});

/**
 * P14: the slim `/teams` list for the link script, through the deployment so
 * the key never reaches the laptop and the budget counts the call. `year`
 * absent = CFBD's no-year list (it reaches programmes a season's list lacks).
 */
export const teamsForLink = internalAction({
  args: { year: v.optional(v.number()) },
  returns: v.union(
    v.object({
      ok: v.literal(true),
      teams: v.array(
        v.object({
          cfbdTeamId: v.number(),
          school: v.string(),
          classification: v.string(),
          mascot: v.optional(v.string()),
          alternateNames: v.optional(v.array(v.string())),
        }),
      ),
    }),
    failedValidator,
  ),
  handler: async (ctx, args) => {
    const got = await fetchTeamsForLink(args.year, cfbdOptions(ctx));
    if (!got.ok) return { ok: false as const, error: got.error };
    const teams: CfbdLinkTeam[] = got.data;
    return { ok: true as const, teams };
  },
});
