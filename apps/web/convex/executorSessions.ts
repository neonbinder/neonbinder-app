/**
 * NEO-940 — the server executor's Clerk session, ONE per actor (an admin).
 *
 * Clerk's Create SignIn limit is per IP (5 per 10 s) and every Convex action shares it, so a session per
 * phase per run starved it. The actor's session is made once and reused by every run, fetch, lap and
 * retry of that admin; `withActorSession` (`lib/serverActor.ts`) is the only caller of the mutations here
 * (all `internal*`; never public, never a scheduler or workpool target: a session id never reaches a
 * scheduled function's args, which outlive the run in `_scheduled_functions`).
 *
 * ## One row per user, single-flight creation
 *
 * `claim` is get-or-create in ONE mutation, so two workers starting together end with exactly one
 * Create SignIn:
 *
 *   have    a session younger than 24 h: use it.
 *   create  none (or one past 24 h): the caller now holds the row's creation claim (`creatingUntil`, one
 *           minute) and makes the session. `replacing` is the session it will rotate away, if any.
 *   wait    another worker holds a live claim: look again shortly.
 *
 * `store` is store-if-absent against the session the caller replaces; the loser of any race finds
 * another stored, revokes its own extra session and uses the stored one. `release` gives the claim back
 * when the create did not happen (Clerk said wait, failed, or the bucket refused).
 *
 * ## Ending a session
 *
 * `detach` removes the row first, then the caller revokes the removed session by its exact id,
 * owner-checked (`revokeSession`); a revoke Clerk could not answer puts the row back (`restore`) so the
 * hourly sweep tries again. The sweep re-keys on the actor: past 24 h, or the user is no longer an admin.
 *
 * Nothing stores an answer (invariant 9): the session is a handle to act as an admin, never data.
 */

import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import { readClerkConfig } from "./lib/serverActor";
import { readClerkUserRole, revokeSession } from "./lib/clerkMachine";
import {
  EXECUTOR_SESSION_CLAIM_MS,
  EXECUTOR_SESSION_MAX_AGE_MS,
  effectiveActorOf,
} from "./lib/setUpRunState";

/** How long a waiter is told to look again while another worker creates the session. */
const CLAIM_POLL_MS = 1_000;

/** Rows the sweep reads in one pass: one per admin who has built or fetched, far below this. */
const SWEEP_ROWS = 500;

const sessionValidator = v.object({ sessionId: v.string(), createdAt: v.number() });

/** Get-or-create: see the module comment. The run's effective actor must still be `userId`. */
export const claim = internalMutation({
  args: { runId: v.id("setUpRuns"), userId: v.string() },
  returns: v.union(
    v.object({ kind: v.literal("have"), sessionId: v.string(), createdAt: v.number() }),
    v.object({ kind: v.literal("create"), replacing: v.union(v.string(), v.null()) }),
    v.object({ kind: v.literal("wait"), retryAfterMs: v.number() }),
    v.object({ kind: v.literal("gone") }),
    v.object({ kind: v.literal("actor") }),
  ),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run) return { kind: "gone" as const };
    if (effectiveActorOf(run) !== args.userId) return { kind: "actor" as const };
    const now = Date.now();
    const row = await ctx.db
      .query("executorActorSessions")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .first();
    if (!row) {
      await ctx.db.insert("executorActorSessions", {
        userId: args.userId,
        createdAt: now,
        lastUsedAt: now,
        creatingUntil: now + EXECUTOR_SESSION_CLAIM_MS,
      });
      return { kind: "create" as const, replacing: null };
    }
    if (row.creatingUntil !== undefined && row.creatingUntil > now) {
      return { kind: "wait" as const, retryAfterMs: Math.min(CLAIM_POLL_MS, row.creatingUntil - now) };
    }
    if (row.sessionId && now - row.createdAt < EXECUTOR_SESSION_MAX_AGE_MS) {
      await ctx.db.patch(row._id, { lastUsedAt: now });
      return { kind: "have" as const, sessionId: row.sessionId, createdAt: row.createdAt };
    }
    // None yet (a creator that died) or past 24 h: this caller creates, and holds the claim while it does.
    await ctx.db.patch(row._id, { creatingUntil: now + EXECUTOR_SESSION_CLAIM_MS });
    return { kind: "create" as const, replacing: row.sessionId ?? null };
  },
});

/**
 * Store-if-absent: keeps `sessionId` as the actor's session only when the stored one is still the one this
 * caller replaces (`replacing`: null for none). Refuses when the run is gone, when its effective actor is
 * not `userId`, or when another session is stored (the caller revokes its own). `replaced` is the session
 * this one rotated away, for the caller to revoke.
 */
export const store = internalMutation({
  args: {
    runId: v.id("setUpRuns"),
    userId: v.string(),
    sessionId: v.string(),
    createdAt: v.number(),
    replacing: v.union(v.string(), v.null()),
  },
  returns: v.union(
    v.object({ stored: v.literal(true), replaced: v.union(v.string(), v.null()) }),
    v.object({
      stored: v.literal(false),
      reason: v.union(v.literal("gone"), v.literal("actor"), v.literal("present")),
    }),
  ),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run) return { stored: false as const, reason: "gone" as const };
    if (effectiveActorOf(run) !== args.userId) return { stored: false as const, reason: "actor" as const };
    const now = Date.now();
    const row = await ctx.db
      .query("executorActorSessions")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .first();
    if (!row) {
      await ctx.db.insert("executorActorSessions", {
        userId: args.userId,
        sessionId: args.sessionId,
        createdAt: args.createdAt,
        lastUsedAt: now,
      });
      return { stored: true as const, replaced: null };
    }
    if ((row.sessionId ?? null) !== args.replacing) return { stored: false as const, reason: "present" as const };
    await ctx.db.patch(row._id, {
      sessionId: args.sessionId,
      createdAt: args.createdAt,
      lastUsedAt: now,
      creatingUntil: undefined,
    });
    return { stored: true as const, replaced: args.replacing };
  },
});

/** The caller's create did not happen: give the claim back (a row with no session goes with it). */
export const release = internalMutation({
  args: { userId: v.string(), replacing: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("executorActorSessions")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .first();
    if (!row || (row.sessionId ?? null) !== args.replacing) return null;
    if (row.sessionId === undefined) await ctx.db.delete(row._id);
    else await ctx.db.patch(row._id, { creatingUntil: undefined });
    return null;
  },
});

/**
 * Removes the actor's session row and hands back the session for the caller to revoke. With `sessionId`
 * it removes only if that is still the stored one (compare-and-delete); without, whatever is stored.
 */
export const detach = internalMutation({
  args: { userId: v.string(), sessionId: v.optional(v.string()) },
  returns: v.object({ session: v.union(sessionValidator, v.null()) }),
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("executorActorSessions")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .first();
    if (!row) return { session: null };
    if (args.sessionId !== undefined && row.sessionId !== args.sessionId) return { session: null };
    await ctx.db.delete(row._id);
    return { session: row.sessionId ? { sessionId: row.sessionId, createdAt: row.createdAt } : null };
  },
});

/** A revoke Clerk could not answer: put the session back (only if the user has none stored) so the sweep tries again. */
export const restore = internalMutation({
  args: { userId: v.string(), sessionId: v.string(), createdAt: v.number() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("executorActorSessions")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .first();
    if (row) return false;
    await ctx.db.insert("executorActorSessions", {
      userId: args.userId,
      sessionId: args.sessionId,
      createdAt: args.createdAt,
      lastUsedAt: Date.now(),
    });
    return true;
  },
});

/** The sweep's input: every stored row, oldest first. */
export const listForSweep = internalQuery({
  args: {},
  returns: v.array(
    v.object({
      userId: v.string(),
      sessionId: v.union(v.string(), v.null()),
      createdAt: v.number(),
      claimLive: v.boolean(),
    }),
  ),
  handler: async (ctx) => {
    const now = Date.now();
    const rows = await ctx.db.query("executorActorSessions").withIndex("by_createdAt").take(SWEEP_ROWS);
    return rows.map((row) => ({
      userId: row.userId,
      sessionId: row.sessionId ?? null,
      createdAt: row.createdAt,
      claimLive: row.creatingUntil !== undefined && row.creatingUntil > now,
    }));
  },
});

/**
 * Hourly (`crons.ts`): sessions past 24 h, and sessions whose user is no longer an admin (the same
 * account read made before every job), are removed and revoked by exact owner-checked id. A row with no
 * session whose creator died (its claim ran out) is simply dropped. A Clerk that cannot answer leaves
 * the row for the next hour.
 */
export const sweepSessions = internalAction({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const config = readClerkConfig();
    const rows = await ctx.runQuery(internal.executorSessions.listForSweep, {});
    for (const row of rows) {
      try {
        if (row.claimLive) continue;
        if (row.sessionId === null) {
          await ctx.runMutation(internal.executorSessions.detach, { userId: row.userId });
          continue;
        }
        if (!config) continue;
        const aged = Date.now() - row.createdAt >= EXECUTOR_SESSION_MAX_AGE_MS;
        if (!aged) {
          const role = await readClerkUserRole(config.secretKey, row.userId);
          if (role.kind !== "refused") continue;
        }
        const removed = await ctx.runMutation(internal.executorSessions.detach, {
          userId: row.userId,
          sessionId: row.sessionId,
        });
        if (!removed.session) continue;
        const outcome = await revokeSession(config.secretKey, removed.session.sessionId, row.userId);
        if (outcome.kind === "upstream") {
          await ctx.runMutation(internal.executorSessions.restore, {
            userId: row.userId,
            sessionId: removed.session.sessionId,
            createdAt: removed.session.createdAt,
          });
        }
      } catch {
        // One row's failure never stops the rest; the next hour tries again.
      }
    }
    return null;
  },
});
