/**
 * NEO-940 — the Set Up wizard's marketplace fetch, driven by the server.
 *
 * `setUpFetch.start` (the wizard opening, the Fetch step, Retry all) records what was asked on the run
 * and, when no driver holds the run, schedules `drive`. The driver is an internal action that acts as
 * the run's actor (`withActorSession`, the same loopback the build workers use) and runs the rules the
 * browser hook ran (`lib/setUp/fetchDriverLoop.ts`): the lists once, then the checklist lines two or
 * three at a time. Jason (NEO-754): "the Fetch step fetches 2-3 lines at a time"; the fetch starts when
 * the wizard opens (NEO-691).
 *
 * ## The lease and the generation
 *
 * A driver holds the run through `fetchDriverLeaseUntil`, written by `start` and renewed on every tick
 * of the loop. `fetchDriverGen` names the driver: every mutation here that changes
 * the run on a driver's behalf (tick, lists settled, retry done, finish, reschedule, end) checks it, so
 * a driver that was replaced (its lease lapsed and a `start` scheduled another) can no longer renew,
 * settle or reschedule. Scheduler args are `{runId, gen, lap, stranded?, waitSince?, waits?}`: numbers and an id, never a
 * user, a session or a token.
 *
 * ## Laps
 *
 * One lap stops starting requests after 7 minutes, waits for what is out, and reschedules `lap + 1`
 * (a new action, so the actor's role is read again and a fresh token minted). A lap that never reached
 * the fetch (Clerk down) is tried again after 30 s, and the third such lap in a row gives up the way a
 * job's third does: the lists read as failed and the waiting lines as not answered, so the ledger offers
 * Retry all. A lap Clerk told to WAIT (a 429, the sign-in bucket, another worker making the actor's
 * session) is not one of those: it is tried again at Retry-After or the back-off, whichever is later,
 * and does not count toward the third, inside a 10-minute budget from the first (`lib/clerkWait.ts`). The kill switch (`SET_UP_EXECUTOR_PAUSED`) ends the driver and leaves the
 * lines as they are.
 */

import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalAction, internalMutation } from "./_generated/server";
import { MAX_STATUS_LINES } from "./marketplaceFetchCache";
import { isActorRefusalText } from "./setUpExecutor";
import { clerkWaitDelayMs, recordClerkWait } from "./lib/clerkWait";
import { actorRefusedByClerk, observeRunActor, withActorSession } from "./lib/serverActor";
import { runFetchLap, type DriverBookkeeping, type LapEnd } from "./lib/setUp/fetchDriverLoop";
import {
  FETCH_LEASE_MS,
  FETCH_STRANDED_LAPS,
  FETCH_STRANDED_RETRY_MS,
  nextAskNumber,
  resetUnansweredLines,
} from "./lib/setUpFetchRun";
import { clearActor, effectiveActorOf, executorPaused, fetchDriverStateOf } from "./lib/setUpRunState";

const tickValidator = v.union(
  v.object({
    ok: v.literal(false),
    reason: v.union(v.literal("superseded"), v.literal("paused"), v.literal("noActor"), v.literal("gone")),
  }),
  v.object({
    ok: v.literal(true),
    setId: v.id("selectorOptions"),
    listsState: v.union(v.literal("running"), v.literal("done"), v.literal("failed")),
    asks: v.number(),
    retrying: v.boolean(),
  }),
);

/** Renews the driver's lease and reads the run, or says why this driver must stop. */
export const tick = internalMutation({
  args: { runId: v.id("setUpRuns"), gen: v.number() },
  returns: tickValidator,
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run) return { ok: false as const, reason: "gone" as const };
    if (run.fetchDriverGen !== args.gen) return { ok: false as const, reason: "superseded" as const };
    if (executorPaused()) return { ok: false as const, reason: "paused" as const };
    if (effectiveActorOf(run) === null) return { ok: false as const, reason: "noActor" as const };
    await ctx.db.patch(run._id, { fetchDriverLeaseUntil: Date.now() + FETCH_LEASE_MS });
    const state = fetchDriverStateOf(run);
    return {
      ok: true as const,
      setId: run.setId,
      listsState: state.listsState,
      asks: state.asks,
      retrying: state.retrying,
    };
  },
});

/**
 * A lists ask answered (`ok`) or did not. Done / failed is the tab's own `setListsState`; the highest
 * answered ask is kept. A remembered arrival (`fetchAskAgain`, NEO-718) runs now: it forgets which
 * lines threw and asks again, in this same write.
 */
export const listsSettled = internalMutation({
  args: { runId: v.id("setUpRuns"), gen: v.number(), ask: v.number(), ok: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run || run.fetchDriverGen !== args.gen) return null;
    const state = fetchDriverStateOf(run);
    const patch: Partial<Doc<"setUpRuns">> = {
      fetchListsState: args.ok ? "done" : "failed",
      ...(args.ok ? { fetchSettledAsk: Math.max(state.settledAsk, args.ask) } : {}),
    };
    if (state.askAgain) {
      await resetUnansweredLines(ctx, run.setId, Date.now());
      patch.fetchAskAgain = undefined;
      patch.fetchAsks = nextAskNumber(run);
      patch.fetchListsState = "running";
      // An ask of the lists like any other, so it is stamped like one (`applyFetchRequest`).
      patch.lastActivityAt = Date.now();
    }
    await ctx.db.patch(run._id, patch);
    return null;
  },
});

/** Retry all's lane has been through its lines. */
export const retryDone = internalMutation({
  args: { runId: v.id("setUpRuns"), gen: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run || run.fetchDriverGen !== args.gen) return null;
    await ctx.db.patch(run._id, { fetchRetrying: false });
    return null;
  },
});

/**
 * The loop found nothing to do. The lease is cleared only if no request came in since the last tick (a
 * remembered arrival, lists asked for, Retry all): both this and `start` write the run, so one of them
 * sees the other. `done: false` sends the driver round again.
 */
export const finish = internalMutation({
  args: { runId: v.id("setUpRuns"), gen: v.number() },
  returns: v.object({ done: v.boolean() }),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run || run.fetchDriverGen !== args.gen) return { done: true };
    const state = fetchDriverStateOf(run);
    if (state.listsState === "running" || state.askAgain || state.retrying) return { done: false };
    await ctx.db.patch(run._id, { fetchDriverLeaseUntil: undefined });
    return { done: true };
  },
});

/** The lap's time is up: the next one is scheduled under the same generation. */
export const reschedule = internalMutation({
  args: { runId: v.id("setUpRuns"), gen: v.number(), lap: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run || run.fetchDriverGen !== args.gen) return null;
    if (executorPaused()) {
      await ctx.db.patch(run._id, { fetchDriverLeaseUntil: undefined });
      return null;
    }
    await ctx.db.patch(run._id, { fetchDriverLeaseUntil: Date.now() + FETCH_LEASE_MS });
    await ctx.scheduler.runAfter(0, internal.setUpFetchDriver.drive, {
      runId: run._id,
      gen: args.gen,
      lap: args.lap + 1,
    });
    return null;
  },
});

/**
 * A lap that never reached the fetch: try again in 30 s, and on the third in a row give up (the lists
 * read as failed, the waiting lines as not answered) so the ledger offers Retry all instead of waiting.
 *
 * A lap Clerk said wait for (`retryAfterMs`: a 429's Retry-After, 0 when it gave none) is not counted:
 * the next try is at max(Retry-After, a full-jitter exponential back-off, base 5 s, cap 60 s), inside a
 * 10-minute budget from the first wait (`waitSince`); past it the lap counts as any other.
 */
export const strand = internalMutation({
  args: {
    runId: v.id("setUpRuns"),
    gen: v.number(),
    lap: v.number(),
    stranded: v.number(),
    retryAfterMs: v.optional(v.number()),
    waitSince: v.optional(v.number()),
    waits: v.optional(v.number()),
  },
  returns: v.object({ gaveUp: v.boolean() }),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run || run.fetchDriverGen !== args.gen) return { gaveUp: false };
    const now = Date.now();
    let wait: { waitSince: number; waits: number } | undefined;
    if (args.retryAfterMs !== undefined) {
      const prev = args.waitSince !== undefined ? { since: args.waitSince, count: args.waits ?? 0 } : undefined;
      const { state, within, delayCount } = recordClerkWait(prev, now);
      wait = { waitSince: state.since, waits: state.count };
      if (within) {
        const delay = clerkWaitDelayMs(args.retryAfterMs, delayCount);
        await ctx.db.patch(run._id, { fetchDriverLeaseUntil: now + FETCH_LEASE_MS + delay });
        await ctx.scheduler.runAfter(delay, internal.setUpFetchDriver.drive, {
          runId: run._id,
          gen: args.gen,
          lap: args.lap,
          ...(args.stranded > 0 ? { stranded: args.stranded } : {}),
          ...wait,
        });
        return { gaveUp: false };
      }
    }
    const laps = args.stranded + 1;
    if (laps < FETCH_STRANDED_LAPS) {
      await ctx.db.patch(run._id, { fetchDriverLeaseUntil: now + FETCH_LEASE_MS + FETCH_STRANDED_RETRY_MS });
      await ctx.scheduler.runAfter(FETCH_STRANDED_RETRY_MS, internal.setUpFetchDriver.drive, {
        runId: run._id,
        gen: args.gen,
        lap: args.lap,
        stranded: laps,
        ...(wait ?? (args.waitSince !== undefined ? { waitSince: args.waitSince, waits: args.waits ?? 0 } : {})),
      });
      return { gaveUp: false };
    }
    const headers = await ctx.db
      .query("marketplaceFetchCache")
      .withIndex("by_set_side_key", (q) => q.eq("setId", run.setId))
      .take(MAX_STATUS_LINES);
    for (const header of headers) {
      if (header.kind === "checklist" && header.status === "waiting") {
        await ctx.db.patch(header._id, { status: "failed", failureKind: "unanswered" });
      }
    }
    await ctx.db.patch(run._id, {
      fetchListsState: fetchDriverStateOf(run).listsState === "running" ? "failed" : run.fetchListsState,
      fetchRetrying: false,
      fetchDriverLeaseUntil: undefined,
    });
    return { gaveUp: true };
  },
});

/** The driver is finished with the run without a lap to follow: its lease is let go (and the actor, if refused). */
export const end = internalMutation({
  args: {
    runId: v.id("setUpRuns"),
    gen: v.number(),
    /**
     * Set when the account check refused the actor: the actor it was observed for (null: the run had
     * none). Cleared only if it is still the effective actor, so a Retry that stamped a new one since
     * keeps it. Sent by `ctx.runMutation` only, never to the scheduler.
     */
    refusedActor: v.optional(v.union(v.string(), v.null())),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run || run.fetchDriverGen !== args.gen) return null;
    await ctx.db.patch(run._id, { fetchDriverLeaseUntil: undefined });
    // B2: an actor the account check refused is cleared (tombstoned); the next `start` stamps whoever opens the wizard.
    if (args.refusedActor !== undefined && effectiveActorOf(run) === args.refusedActor) await clearActor(ctx, run);
    return null;
  },
});

/** One lap of the driver. The args name the run and the driver, never a user, a session or a token. */
export const drive = internalAction({
  args: {
    runId: v.id("setUpRuns"),
    gen: v.number(),
    lap: v.number(),
    stranded: v.optional(v.number()),
    // A Clerk wait in progress (first wait's time, waits so far): the 10-minute budget's state.
    waitSince: v.optional(v.number()),
    waits: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { runId, gen } = args;
    const bk: DriverBookkeeping = {
      tick: () => ctx.runMutation(internal.setUpFetchDriver.tick, { runId, gen }),
      listsSettled: async (ask, ok) => {
        await ctx.runMutation(internal.setUpFetchDriver.listsSettled, { runId, gen, ask, ok });
      },
      markUnanswered: async (cacheId) => {
        await ctx.runMutation(internal.setUpFetch.markLineFailed, { cacheId, failureKind: "unanswered" });
      },
      retryDone: async () => {
        await ctx.runMutation(internal.setUpFetchDriver.retryDone, { runId, gen });
      },
      finish: () => ctx.runMutation(internal.setUpFetchDriver.finish, { runId, gen }),
    };
    // Did the actor's account stop being allowed to build? The error's text, or (a production deployment
    // redacts it) Clerk, asked the way it is before each job; once per lap, however many calls failed.
    // The actor a refusal was observed for rides to `end`, which clears only that actor.
    let clerkSaysRefused: ReturnType<typeof actorRefusedByClerk> | null = null;
    let refusedActor: string | null = null;
    const isRefusal = async (error: unknown): Promise<boolean> => {
      if (isActorRefusalText(error instanceof Error ? error.message : String(error))) {
        refusedActor = await observeRunActor(ctx, runId);
        return true;
      }
      const seen = await (clerkSaysRefused ??= actorRefusedByClerk(ctx, runId));
      if (!seen) return false;
      refusedActor = seen.actor;
      return true;
    };

    // The lease is renewed (and the generation checked) before the session is read.
    const begin = await bk.tick();
    if (!begin.ok) {
      if (begin.reason === "paused" || begin.reason === "noActor") {
        await ctx.runMutation(internal.setUpFetchDriver.end, { runId, gen });
      }
      return null;
    }

    let lap: LapEnd | "stranded" | "refused-session";
    // Set when Clerk said wait: the lap is rescheduled at Retry-After or later and is not counted.
    let waitMs: number | undefined;
    try {
      const result = await withActorSession(ctx, runId, (client) =>
        runFetchLap({
          client,
          bk,
          now: Date.now,
          sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
          isRefusal,
        }),
      );
      switch (result.kind) {
        case "ok":
          lap = result.value;
          break;
        case "gone":
          return null;
        case "actorRefused":
          refusedActor = result.actor;
          lap = "refused-session";
          break;
        case "transient":
          if (result.reason === "paused") {
            await ctx.runMutation(internal.setUpFetchDriver.end, { runId, gen });
            return null;
          }
          waitMs = result.retryAfterMs;
          lap = "stranded";
          break;
      }
    } catch (error) {
      // The loop itself failed: the actor's refusal ends it as the build worker's does; any other
      // failure (a bookkeeping call) is a lap that did not reach the fetch.
      lap = (await isRefusal(error)) ? "refused-session" : "stranded";
    }

    switch (lap) {
      case "done":
        return null;
      case "lap":
        await ctx.runMutation(internal.setUpFetchDriver.reschedule, { runId, gen, lap: args.lap });
        return null;
      case "superseded":
        return null;
      case "stopped":
        await ctx.runMutation(internal.setUpFetchDriver.end, { runId, gen });
        return null;
      case "refused":
      case "refused-session":
        await ctx.runMutation(internal.setUpFetchDriver.end, { runId, gen, refusedActor });
        return null;
      case "stranded": {
        await ctx.runMutation(internal.setUpFetchDriver.strand, {
          runId,
          gen,
          lap: args.lap,
          stranded: args.stranded ?? 0,
          ...(waitMs !== undefined ? { retryAfterMs: waitMs } : {}),
          ...(args.waitSince !== undefined ? { waitSince: args.waitSince, waits: args.waits ?? 0 } : {}),
        });
        return null;
      }
    }
  },
});
