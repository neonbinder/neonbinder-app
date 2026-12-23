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
 * `requireAdmin`, then the row: it must be this set's, parked, owned by the caller, and at the `attempt` and
 * `batchId` the caller read (a row that moved on since is refused, never answered from a newer batch). A candidate batch is per user (`getReadyCandidates` reads the caller's own rows) and the
 * commit runs as the run's actor, so the caller must be that actor: another admin is told to fetch the row
 * again as themselves (production's "gone, fetch again" path). Nothing here ever stamps the actor.
 *
 * ## Nothing is stored (J4)
 *
 * Jason, NEO-940: "We should not be keeping answers to anything." The answers are replayed from the batch on
 * every call. `confirm` stores no answer: `claimConfirm` takes the row's confirm lease (a number: one tail per
 * row, see `setUpExecutor.confirmTail`) and schedules the tail with `{jobId, attempt, batchId, lease,
 * actions}` (capped; no user, session or token), and the tail replays the actions again, as the actor.
 *
 * Nothing in an input or an output is a marketplace id (B4): cards and checklist rows are named by opaque
 * handles that mean something only inside one batch.
 */

import { v, type Infer } from "convex/values";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { action, internalMutation, internalQuery, mutation, type ActionCtx, type MutationCtx } from "./_generated/server";
import { requireAdmin } from "./auth";
import { checklistPairAnswers, checklistPairsArgs } from "./lib/matchCards/checklistPairs";
import {
  BATCH_GONE,
  BUILDS_PAUSED,
  CONFIRMING,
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
import { effectiveActorOf, executorPaused } from "./lib/setUpRunState";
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
      /** The confirm lease on the row (a number), when one was ever stamped: live while it is in the future. */
      confirmingUntil: v.optional(v.number()),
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
      ...(job.confirmingUntil !== undefined ? { confirmingUntil: job.confirmingUntil } : {}),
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
    // The kill switch holds a commit back (a preview is a read and still answers).
    if (executorPaused()) return { ok: false as const, reason: BUILDS_PAUSED };
    // One confirm per row: the claim takes the row's lease and schedules the tail in the same transaction,
    // so two calls back to back give exactly one tail. The commit runs as the run's actor (the caller,
    // checked above), in the executor: the scheduler gets the row, its attempt, its batch, the lease
    // (a number) and the actions, and nothing that names a user or a session.
    const claim = await ctx.runMutation(internal.matchCards.claimConfirm, {
      jobId: args.jobId,
      attempt: args.attempt,
      batchId: args.batchId,
      actions: args.actions,
    });
    if (!claim.ok) return { ok: false as const, reason: claim.reason };
    return { ok: true as const, dryRun: false, scheduled: true, summary: replayed.summary };
  },
});

// ---------------------------------------------------------------------------
// The confirm lease
// ---------------------------------------------------------------------------

/**
 * How long a confirm owns the row: above an action's own limit (10 minutes), so a live tail never loses it
 * and a dead one frees the row on its own.
 */
export const CONFIRM_LEASE_MS = 15 * 60 * 1000;

/** Why a lease was not taken (`takeConfirmLease`). The MCP and the browser each say it in their own words. */
type LeaseRefusal = "notParked" | "staleAttempt" | "staleBatch" | "confirming";

/** Who holds a confirm lease: the server's scheduled tail (an agent's confirm) or the admin's own browser. A literal, never an identity. */
type LeaseHolder = "tail" | "browser";

/**
 * The compare-and-set at the heart of a confirm: the row must still be parked, at `attempt`, on `batchId`,
 * with no live lease; then it takes the lease (a number, never an identity) in the caller's transaction.
 * One function for both ways a confirm commits (the MCP's scheduled tail, the browser's own commit), so a
 * lease held by either refuses the other. `by` is stamped beside it (`confirmingBy`) so the browser's renew
 * and release act only on a browser's lease.
 */
async function takeConfirmLease(
  ctx: MutationCtx,
  args: { jobId: Id<"setUpJobs">; attempt: number; batchId: string },
  by: LeaseHolder,
): Promise<{ ok: true; lease: number } | { ok: false; refusal: LeaseRefusal }> {
  const job = await ctx.db.get(args.jobId);
  if (!job || job.status !== "parked" || job.candidateBatchId === undefined) {
    return { ok: false, refusal: "notParked" };
  }
  if (job.attempts !== args.attempt) return { ok: false, refusal: "staleAttempt" };
  if (job.candidateBatchId !== args.batchId) return { ok: false, refusal: "staleBatch" };
  const now = Date.now();
  if (job.confirmingUntil !== undefined && job.confirmingUntil > now) {
    return { ok: false, refusal: "confirming" };
  }
  const lease = now + CONFIRM_LEASE_MS;
  await ctx.db.patch(job._id, { confirmingUntil: lease, confirmingBy: by });
  return { ok: true, lease };
}

/**
 * Lets go of a lease, compare-and-clear: a newer lease (another confirm) is left alone. With `by`, only a
 * lease held that way is let go (the browser's release never frees a tail's lease).
 */
async function dropConfirmLease(
  ctx: MutationCtx,
  jobId: Id<"setUpJobs">,
  lease: number,
  by?: LeaseHolder,
): Promise<void> {
  const job = await ctx.db.get(jobId);
  if (!job || job.confirmingUntil !== lease) return;
  if (by !== undefined && job.confirmingBy !== by) return;
  await ctx.db.patch(job._id, { confirmingUntil: undefined, confirmingBy: undefined });
}

/**
 * Whether `userId` is the row's run actor: the admin whose session the commit runs as. The browser's lease
 * mutations answer only to that admin, as `gateFor` does for the MCP, so another admin cannot take, extend
 * or free a lease on a row fetched as someone else (a run whose actor was cleared answers `true` to any admin).
 * A row that is gone answers `true`, so the caller's own
 * compare-and-set says why it cannot proceed; an admin is never told anything about a row that is not theirs.
 */
async function isRunActor(ctx: MutationCtx, jobId: Id<"setUpJobs">, userId: string): Promise<boolean> {
  const job = await ctx.db.get(jobId);
  if (!job) return true;
  const run = await ctx.db.get(job.runId);
  if (run === null) return false;
  // A run with no actor (tombstoned after a refused actor) belongs to no one in particular: any admin may take, extend
  // or free its browser lease, as the browser's Confirm could before this check. The MCP's `gateFor` is unchanged.
  const actor = effectiveActorOf(run);
  return actor === null || actor === userId;
}

const MCP_REFUSALS: Record<LeaseRefusal, string> = {
  notParked: NOT_PARKED,
  staleAttempt: STALE_ATTEMPT,
  staleBatch: STALE_BATCH,
  confirming: CONFIRMING,
};

/**
 * Takes the row's confirm lease and schedules the commit tail, in one transaction (compare-and-set): the
 * row must still be parked, at `attempt`, on `batchId`, with no live lease. A second confirm finds the lease
 * and is refused, so one tail runs per row. The lease is a number; the tail is handed it and no one's
 * identity. Internal: only `confirm`, after its own gate, calls it.
 */
export const claimConfirm = internalMutation({
  args: {
    jobId: v.id("setUpJobs"),
    attempt: v.number(),
    batchId: v.string(),
    actions: v.array(serverActionValidator),
  },
  returns: v.union(v.object({ ok: v.literal(true) }), v.object({ ok: v.literal(false), reason: v.string() })),
  handler: async (ctx, args) => {
    const taken = await takeConfirmLease(ctx, args, "tail");
    if (!taken.ok) return { ok: false as const, reason: MCP_REFUSALS[taken.refusal] };
    await ctx.scheduler.runAfter(0, internal.setUpExecutor.confirmTail, {
      jobId: args.jobId,
      attempt: args.attempt,
      batchId: args.batchId,
      lease: taken.lease,
      actions: args.actions,
    });
    return { ok: true as const };
  },
});

/** Lets go of a confirm lease, compare-and-clear: a newer lease (another confirm) is left alone. */
export const releaseConfirm = internalMutation({
  args: { jobId: v.id("setUpJobs"), lease: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await dropConfirmLease(ctx, args.jobId, args.lease);
    return null;
  },
});

/** Why the browser's confirm did not take the row: said the way the Build step says it. */
const BROWSER_CONFIRM_REFUSALS = v.union(
  v.literal("notParked"),
  v.literal("staleAttempt"),
  v.literal("staleBatch"),
  v.literal("confirming"),
  /** `confirming`, and the lease is the admin's own browser's (another tab), not an agent's. */
  v.literal("confirmingBrowser"),
  /** The row was fetched as another admin: its lease is theirs to take. */
  v.literal("anotherAdmin"),
);

/**
 * The browser's Match Cards Confirm takes the same lease the MCP's confirm takes (`takeConfirmLease`: row
 * parked, same attempt and batch, no live lease) before it commits, so the two never commit one row twice.
 * It schedules no tail: the browser commits in the admin's own session and reports through `setUp.report`
 * (which clears the lease with the rest of the row's fields). The lease is a number; the args carry no
 * identity. Admin-gated, and only the admin whose run it is (the row's actor) may take it.
 */
export const claimBrowserConfirm = mutation({
  args: { jobId: v.id("setUpJobs"), attempt: v.number(), batchId: v.string() },
  returns: v.union(
    v.object({ ok: v.literal(true), lease: v.number() }),
    v.object({ ok: v.literal(false), reason: BROWSER_CONFIRM_REFUSALS }),
  ),
  handler: async (ctx, args) => {
    const userId = await requireAdmin(ctx);
    if (!(await isRunActor(ctx, args.jobId, userId))) return { ok: false as const, reason: "anotherAdmin" as const };
    const taken = await takeConfirmLease(ctx, args, "browser");
    if (!taken.ok) {
      if (taken.refusal === "confirming" && (await ctx.db.get(args.jobId))?.confirmingBy === "browser") {
        return { ok: false as const, reason: "confirmingBrowser" as const };
      }
      return { ok: false as const, reason: taken.refusal };
    }
    return { ok: true as const, lease: taken.lease };
  },
});

/**
 * Pushes the browser's lease out by the lease length (`CONFIRM_LEASE_MS`), compare-and-set: the row must be
 * parked and hold exactly this lease, held by a browser, and the lease must still be live. The browser calls
 * it before each write of its commit, so a commit slower than one lease never writes on a lapsed one; on a
 * refusal it stops and writes nothing more. Answers the new lease (the value to hold from now on). Admin-gated,
 * and only the row's actor may renew.
 */
export const renewBrowserConfirm = mutation({
  args: { jobId: v.id("setUpJobs"), lease: v.number() },
  returns: v.union(
    v.object({ ok: v.literal(true), lease: v.number() }),
    v.object({ ok: v.literal(false), reason: v.union(v.literal("anotherAdmin"), v.literal("lost")) }),
  ),
  handler: async (ctx, args) => {
    const userId = await requireAdmin(ctx);
    if (!(await isRunActor(ctx, args.jobId, userId))) return { ok: false as const, reason: "anotherAdmin" as const };
    const job = await ctx.db.get(args.jobId);
    const now = Date.now();
    if (
      !job ||
      job.status !== "parked" ||
      job.confirmingBy !== "browser" ||
      job.confirmingUntil !== args.lease ||
      args.lease <= now
    ) {
      return { ok: false as const, reason: "lost" as const };
    }
    const lease = now + CONFIRM_LEASE_MS;
    await ctx.db.patch(job._id, { confirmingUntil: lease });
    return { ok: true as const, lease };
  },
});

/**
 * Lets go of the lease `claimBrowserConfirm` took, compare-and-clear: a newer lease, and a lease a tail holds,
 * are left alone. Admin-gated; another admin's call frees nothing.
 */
export const releaseBrowserConfirm = mutation({
  args: { jobId: v.id("setUpJobs"), lease: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const userId = await requireAdmin(ctx);
    if (!(await isRunActor(ctx, args.jobId, userId))) return null;
    await dropConfirmLease(ctx, args.jobId, args.lease, "browser");
    return null;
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
  // B6: the batch is the caller's own and the commit runs as the run's actor, so they are one. Checked
  // before the attempt and the batch, so another admin is never told anything about the row's progress.
  if (job.actor !== userId) return { ok: false, reason: FETCHED_BY_ANOTHER_ADMIN };
  if (bound) {
    if (bound.attempt !== job.attempts) return { ok: false, reason: STALE_ATTEMPT };
    if (bound.batchId !== job.candidateBatchId) return { ok: false, reason: STALE_BATCH };
  }
  return {
    ok: true,
    leafId: job.leafId,
    attempt: job.attempts,
    batchId: job.candidateBatchId,
    sources: job.sources,
  };
}
