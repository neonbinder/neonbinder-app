/**
 * NEO-942 (P3-B) — Match Cards for a parked Set Up row, answered over the MCP.
 *
 * A build row parks when its fetch left cards the sources could not line up on their own. In the Build step
 * an admin opens the Match Cards dialog on it. These two functions are that dialog for a client with no
 * screen (the MCP; the native apps later): `questions` lists what the dialog would ask, `confirm` takes the
 * answers as the dialog's own actions and either previews what Confirm would commit (`dryRun`) or commits it.
 *
 * Every rule lives in `lib/matchCards/` (the dialog's seed, reducer and Confirm builder, moved out of the
 * component by P3-A and run unchanged); this module adds the gate, the binding to a parked row and the
 * hand-off to the commit tail (`setUpExecutor.confirmTail`).
 *
 * ## The gate
 *
 * `requireAdmin`, then the row: it must be this set's, parked, at the `attempt` and `batchId` the caller read
 * (a row that moved on since is refused, never answered from a newer batch), and the caller must be the
 * batch's owner. A candidate batch is per user (`getReadyCandidates` reads the caller's own rows) and the
 * commit runs as the run's actor, so the caller must be that actor: another admin is told to fetch the row
 * again as themselves (production's "gone, fetch again" path). Nothing here ever stamps the actor.
 *
 * ## Nothing is stored (J4)
 *
 * Jason, NEO-940: "We should not be keeping answers to anything." The answers are replayed from the batch on
 * every call. `confirm` writes nothing itself: it schedules the tail with `{jobId, attempt, batchId,
 * actions}` (capped; no user, session or token) and the tail replays them again, as the actor.
 *
 * Nothing in an input or an output is a marketplace id (B4): cards and checklist rows are named by opaque
 * handles that mean something only inside one batch.
 */

import { v, type Infer } from "convex/values";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { action, internalQuery, type ActionCtx } from "./_generated/server";
import { requireAdmin } from "./auth";
import { checklistPairAnswers, checklistPairsArgs } from "./lib/matchCards/checklistPairs";
import {
  BATCH_GONE,
  FETCHED_BY_ANOTHER_ADMIN,
  NOT_PARKED,
  QUESTIONS_PAGE_DEFAULT,
  QUESTIONS_PAGE_MAX,
  STALE_ATTEMPT,
  STALE_BATCH,
  WRONG_SET,
  buildHandleBook,
  checkActionCaps,
  questionItems,
  replayToResult,
  seedFromBatch,
  serverActionValidator,
  type StagedBatch,
} from "./lib/matchCards/serverMatch";
import { effectiveActorOf } from "./lib/setUpRunState";
import type { FetchSource } from "./lib/setUp/matchCardsNeeded";

// ---------------------------------------------------------------------------
// The shapes
// ---------------------------------------------------------------------------

const sourcedValue = v.object({ source: v.string(), value: v.string() });

const questionItem = v.object({
  kind: v.union(v.literal("matched"), v.literal("unmatched"), v.literal("checklistRow")),
  handle: v.string(),
  number: v.string(),
  name: v.string(),
  column: v.optional(v.union(v.literal("bsc"), v.literal("sl"))),
  players: v.optional(v.array(v.string())),
  teams: v.optional(v.array(v.string())),
  confidence: v.optional(v.number()),
  pairedBy: v.optional(v.string()),
  pairOf: v.optional(v.union(v.literal("marketplaces"), v.literal("marketplaceAndChecklist"))),
  names: v.optional(v.object({ options: v.array(sourcedValue), chosen: v.string() })),
  numbers: v.optional(
    v.object({ options: v.array(sourcedValue), chosen: v.string(), differ: v.boolean() }),
  ),
  roster: v.optional(
    v.object({
      bsc: v.array(v.string()),
      sportlots: v.array(v.string()),
      chosen: v.union(v.literal("bsc"), v.literal("sportlots"), v.literal("custom")),
    }),
  ),
  checklist: v.optional(
    v.object({
      number: v.string(),
      players: v.array(v.string()),
      teams: v.array(v.string()),
      confidence: v.optional(v.number()),
    }),
  ),
  checklistDisagrees: v.optional(v.boolean()),
  inSet: v.optional(v.boolean()),
  actions: v.array(v.string()),
});

const refusal = v.object({
  ok: v.literal(false),
  reason: v.string(),
  /** The place (from 0) of the action that was refused, when one was. */
  at: v.optional(v.number()),
});

const summary = v.object({
  matched: v.number(),
  kept: v.number(),
  saved: v.number(),
  dropped: v.number(),
  droppedCards: v.array(
    v.object({
      from: v.union(v.literal("column"), v.literal("checklistRow")),
      number: v.string(),
      name: v.string(),
    }),
  ),
  droppedOmitted: v.number(),
});

// ---------------------------------------------------------------------------
// The row
// ---------------------------------------------------------------------------

/**
 * The parked row, its leaf and its run's actor, for the two public actions and the commit tail. Internal:
 * the actor never leaves the server.
 */
export const parkedJob = internalQuery({
  args: { jobId: v.id("setUpJobs") },
  returns: v.union(
    v.null(),
    v.object({
      setId: v.id("selectorOptions"),
      runId: v.id("setUpRuns"),
      leafId: v.id("selectorOptions"),
      status: v.string(),
      attempts: v.number(),
      candidateBatchId: v.optional(v.string()),
      sources: v.array(v.union(v.literal("bsc"), v.literal("sportlots"), v.literal("checklist"))),
      actor: v.union(v.string(), v.null()),
    }),
  ),
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.jobId);
    if (!job) return null;
    const run = await ctx.db.get(job.runId);
    return {
      setId: job.setId,
      runId: job.runId,
      leafId: job.leafId,
      status: job.status,
      attempts: job.attempts,
      ...(job.candidateBatchId !== undefined ? { candidateBatchId: job.candidateBatchId } : {}),
      sources: job.sources ?? [],
      actor: run ? effectiveActorOf(run) : null,
    };
  },
});

type Gate =
  | { ok: false; reason: string }
  | {
      ok: true;
      leafId: Id<"selectorOptions">;
      attempt: number;
      batchId: string;
      sources: FetchSource[];
    };

// ---------------------------------------------------------------------------
// questions
// ---------------------------------------------------------------------------

const questionsReturns = v.union(
    refusal,
    v.object({
      ok: v.literal(true),
      /** The `attempt` and `batchId` `confirm` must send back. */
      attempt: v.number(),
      batchId: v.string(),
      /** The fetch's sources, as the row parked on them. */
      sources: v.array(v.string()),
      counts: v.object({
        matched: v.number(),
        matchedNeedYou: v.number(),
        unmatchedBsc: v.number(),
        unmatchedSl: v.number(),
        checklistRowsOpen: v.number(),
        kept: v.number(),
      }),
      total: v.number(),
      offset: v.number(),
      nextOffset: v.union(v.number(), v.null()),
      items: v.array(questionItem),
    }),
  );

export const questions = action({
  args: {
    setId: v.id("selectorOptions"),
    jobId: v.id("setUpJobs"),
    /** Where in the list to start (from 0). */
    offset: v.optional(v.number()),
    /** How many items to list: default 100, at most 300. */
    limit: v.optional(v.number()),
  },
  returns: questionsReturns,
  handler: async (ctx, args): Promise<Infer<typeof questionsReturns>> => {
    const userId = await requireAdmin(ctx);
    const gate = await gateFor(ctx, userId, args.setId, args.jobId, undefined);
    if (!gate.ok) return { ok: false as const, reason: gate.reason };
    const batch: StagedBatch = await ctx.runQuery(api.checklistCandidates.getReadyCandidates, {
      selectorOptionId: gate.leafId,
    });
    if (batch.batchId !== gate.batchId || batch.total === 0) {
      return { ok: false as const, reason: BATCH_GONE };
    }
    const state = seedFromBatch(batch, gate.sources);
    if (!state) return { ok: false as const, reason: BATCH_GONE };
    const book = await buildHandleBook(state, gate.leafId, gate.batchId);
    const { items, counts } = questionItems(state, gate.sources, book);
    const offset = Math.max(0, Math.floor(args.offset ?? 0));
    const limit = Math.min(QUESTIONS_PAGE_MAX, Math.max(1, Math.floor(args.limit ?? QUESTIONS_PAGE_DEFAULT)));
    const page = items.slice(offset, offset + limit);
    return {
      ok: true as const,
      attempt: gate.attempt,
      batchId: gate.batchId,
      sources: gate.sources,
      counts,
      total: items.length,
      offset,
      nextOffset: offset + page.length < items.length ? offset + page.length : null,
      items: page,
    };
  },
});

// ---------------------------------------------------------------------------
// confirm
// ---------------------------------------------------------------------------

const confirmReturns = v.union(
    refusal,
    v.object({
      ok: v.literal(true),
      dryRun: v.boolean(),
      /** True when the commit was scheduled (never for a preview). Poll set_setup for the row. */
      scheduled: v.boolean(),
      summary,
    }),
  );

export const confirm = action({
  args: {
    setId: v.id("selectorOptions"),
    jobId: v.id("setUpJobs"),
    /** The `attempt` and `batchId` `questions` returned: the row must still be at them. */
    attempt: v.number(),
    batchId: v.string(),
    /** The dialog's own choices, in order (at most 500, 256 KB). One call carries every decision for the row. */
    actions: v.array(serverActionValidator),
    /** Preview: say what Confirm would save and drop; write and schedule nothing. */
    dryRun: v.optional(v.boolean()),
  },
  returns: confirmReturns,
  handler: async (ctx, args): Promise<Infer<typeof confirmReturns>> => {
    const userId = await requireAdmin(ctx);
    const tooBig = checkActionCaps(args.actions);
    if (tooBig) return { ok: false as const, reason: tooBig };
    const gate = await gateFor(ctx, userId, args.setId, args.jobId, {
      attempt: args.attempt,
      batchId: args.batchId,
    });
    if (!gate.ok) return { ok: false as const, reason: gate.reason };
    const batch: StagedBatch = await ctx.runQuery(api.checklistCandidates.getReadyCandidates, {
      selectorOptionId: gate.leafId,
    });
    if (batch.batchId !== gate.batchId || batch.total === 0) {
      return { ok: false as const, reason: BATCH_GONE };
    }
    const replayed = await replayToResult({
      leafId: gate.leafId,
      batchId: gate.batchId,
      batch,
      sources: gate.sources,
      actions: args.actions,
      // The caller's own session: the same action the dialog's Confirm asks.
      resolveChecklistPairs: async (pairs) =>
        checklistPairAnswers(
          pairs,
          await ctx.runAction(
            api.publishedChecklistPairs.applyPublishedChecklistPairs,
            checklistPairsArgs(gate.leafId, pairs),
          ),
        ),
    });
    if (!replayed.ok) {
      return {
        ok: false as const,
        reason: replayed.reason,
        ...(replayed.at !== undefined ? { at: replayed.at } : {}),
      };
    }
    if (args.dryRun === true) {
      return { ok: true as const, dryRun: true, scheduled: false, summary: replayed.summary };
    }
    // The commit runs as the run's actor (the caller, checked above), in the executor: the scheduler gets
    // the row, its attempt, its batch and the actions, and nothing that names a user or a session.
    await ctx.scheduler.runAfter(0, internal.setUpExecutor.confirmTail, {
      jobId: args.jobId,
      attempt: args.attempt,
      batchId: args.batchId,
      actions: args.actions,
    });
    return { ok: true as const, dryRun: false, scheduled: true, summary: replayed.summary };
  },
});

// ---------------------------------------------------------------------------
// The gate, shared by the two
// ---------------------------------------------------------------------------

async function gateFor(
  ctx: Pick<ActionCtx, "runQuery">,
  userId: string,
  setId: Id<"selectorOptions">,
  jobId: Id<"setUpJobs">,
  bound: { attempt: number; batchId: string } | undefined,
): Promise<Gate> {
  const job = await ctx.runQuery(internal.matchCards.parkedJob, { jobId });
  if (!job || job.setId !== setId) return { ok: false, reason: WRONG_SET };
  if (job.status !== "parked" || job.candidateBatchId === undefined) return { ok: false, reason: NOT_PARKED };
  if (bound) {
    if (bound.attempt !== job.attempts) return { ok: false, reason: STALE_ATTEMPT };
    if (bound.batchId !== job.candidateBatchId) return { ok: false, reason: STALE_BATCH };
  }
  // B6: the batch is the caller's own and the commit runs as the run's actor, so they are one.
  if (job.actor !== userId) return { ok: false, reason: FETCHED_BY_ANOTHER_ADMIN };
  return {
    ok: true,
    leafId: job.leafId,
    attempt: job.attempts,
    batchId: job.candidateBatchId,
    sources: job.sources,
  };
}
