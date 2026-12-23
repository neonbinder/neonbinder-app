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
 *           minute) and makes the session. `replacing` is the session it will rotate away, if any;
 *           `token` is the claim's own `creatingUntil` value, the caller's proof it holds THIS claim.
 *   wait    another worker holds a live claim, or the row's `retiring` list is full (RETIRING_CAP
 *           sessions Clerk could not revoke yet, so no new one is made until the sweep drains it):
 *           look again shortly. Neither wait counts as a failed lap.
 *
 * `store` is store-if-absent against the session the caller replaces, and only while the row still
 * carries the caller's claim token: a row that is gone, or re-claimed by another worker after a refusal
 * or the sweep detached it (the ABA a bare "a claim exists" check cannot see), stores nothing:
 * `detached`, and the caller revokes its own. `release` gives the claim back, under the same token,
 * when the create did not happen (Clerk said wait, failed, or the bucket refused); a stale token is a
 * no-op, so it can never end another worker's claim.
 *
 * ## Ending a session
 *
 * `detach` removes the row first, then the caller revokes the removed session by its exact id,
 * owner-checked (`revokeSession`); a revoke Clerk could not answer puts the row back (`restore`) so the
 * hourly sweep tries again. The sweep re-keys on the actor: past 24 h, or the user is no longer an admin.
 *
 * ## Sessions that could not be revoked: `retiring`
 *
 * A session a worker made and ended (a rotated-away one, a race loser's own, a refused mint's) is revoked
 * best effort; when Clerk could not answer, `retire` parks it in the actor row's `retiring` list (at
 * most RETIRING_CAP; a row may hold only these). The sweep revokes each by its exact, owner-checked id
 * and clears it (`retired`). A row is never deleted while it holds any.
 *
 * The cap is held by construction: while the list is full `claim` answers wait and no session is made,
 * so only a few in-flight workers could push past it. Any push past it drops the oldest and logs the
 * stage `retiring_evicted` (a stage only, no id), so a drop is never silent.
 *
 * Nothing stores an answer (invariant 9): the session is a handle to act as an admin, never data.
 */

import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import { logExecutorStage, readClerkConfig } from "./lib/serverActor";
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

/**
 * The sweep stops starting work after this long (an action lives 10 minutes; the slack covers the Clerk
 * call in flight, which can take its own seconds); the next hour takes the rest.
 */
export const SWEEP_BUDGET_MS = 7 * 60 * 1000;

/** Sessions that could not be revoked, kept per actor for the sweep: the newest this many. */
export const RETIRING_CAP = 5;

type Retiring = { sessionId: string; since: number }[];

/**
 * `sessionId` joined to a row's list (once). Past the cap the oldest entry is pushed out and the stage
 * `retiring_evicted` is logged (claim refuses to create at the cap, so this is only a few in-flight workers).
 */
function retiringWith(existing: Retiring | undefined, sessionId: string, now: number): Retiring {
  const kept = (existing ?? []).filter((entry) => entry.sessionId !== sessionId);
  kept.push({ sessionId, since: now });
  if (kept.length > RETIRING_CAP) logExecutorStage("retiring_evicted");
  return kept.slice(-RETIRING_CAP);
}

const sessionValidator = v.object({ sessionId: v.string(), createdAt: v.number() });

/** Get-or-create: see the module comment. The run's effective actor must still be `userId`. */
export const claim = internalMutation({
  args: { runId: v.id("setUpRuns"), userId: v.string() },
  returns: v.union(
    v.object({ kind: v.literal("have"), sessionId: v.string(), createdAt: v.number() }),
    v.object({ kind: v.literal("create"), replacing: v.union(v.string(), v.null()), token: v.number() }),
    v.object({ kind: v.literal("wait"), retryAfterMs: v.number(), retiringFull: v.optional(v.boolean()) }),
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
      const token = now + EXECUTOR_SESSION_CLAIM_MS;
      await ctx.db.insert("executorActorSessions", {
        userId: args.userId,
        createdAt: now,
        lastUsedAt: now,
        creatingUntil: token,
      });
      return { kind: "create" as const, replacing: null, token };
    }
    if (row.creatingUntil !== undefined && row.creatingUntil > now) {
      return { kind: "wait" as const, retryAfterMs: Math.min(CLAIM_POLL_MS, row.creatingUntil - now) };
    }
    if (row.sessionId && now - row.createdAt < EXECUTOR_SESSION_MAX_AGE_MS) {
      await ctx.db.patch(row._id, { lastUsedAt: now });
      return { kind: "have" as const, sessionId: row.sessionId, createdAt: row.createdAt };
    }
    // None yet (a creator that died) or past 24 h: this caller creates, and holds the claim while it does.
    // Not while the sessions Clerk could not revoke fill the list: that is how the count stays bounded.
    if ((row.retiring?.length ?? 0) >= RETIRING_CAP) {
      return { kind: "wait" as const, retryAfterMs: CLAIM_POLL_MS, retiringFull: true };
    }
    const token = now + EXECUTOR_SESSION_CLAIM_MS;
    await ctx.db.patch(row._id, { creatingUntil: token });
    return { kind: "create" as const, replacing: row.sessionId ?? null, token };
  },
});

/**
 * Store-if-absent: keeps `sessionId` as the actor's session only when the stored one is still the one this
 * caller replaces (`replacing`: null for none) and the row still carries this caller's claim `claim` (the
 * token `claim` handed out). Refuses when the run is gone, when its effective actor is not `userId`, when
 * another session is stored (the caller revokes its own), or when the claim this create was made under is
 * gone (`detached`: a refusal or the sweep removed the row meanwhile, possibly for another worker to
 * re-claim; storing then would hand a refused or aged-out actor a fresh session). `replaced` is the session this one rotated
 * away, for the caller to revoke.
 */
export const store = internalMutation({
  args: {
    runId: v.id("setUpRuns"),
    userId: v.string(),
    sessionId: v.string(),
    createdAt: v.number(),
    replacing: v.union(v.string(), v.null()),
    claim: v.number(),
  },
  returns: v.union(
    v.object({ stored: v.literal(true), replaced: v.union(v.string(), v.null()) }),
    v.object({
      stored: v.literal(false),
      reason: v.union(v.literal("gone"), v.literal("actor"), v.literal("present"), v.literal("detached")),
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
    // The caller holds the row's claim while it creates. No row, or a row whose claim is not this
    // caller's token (given up, stored over, or taken by another worker after a detach), means the row
    // was detached under it: a bare "some claim exists" would store into a stranger's claim.
    if (!row || row.creatingUntil !== args.claim) {
      return { stored: false as const, reason: "detached" as const };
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

/** The caller's create did not happen: give ITS claim back (a row with no session goes with it). */
export const release = internalMutation({
  args: { userId: v.string(), replacing: v.union(v.string(), v.null()), claim: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("executorActorSessions")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .first();
    // Only the caller's own claim: a stale token (the row was detached and re-claimed) ends nobody else's.
    if (!row || row.creatingUntil !== args.claim || (row.sessionId ?? null) !== args.replacing) return null;
    if (row.sessionId === undefined && !row.retiring?.length) await ctx.db.delete(row._id);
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
    // Sessions waiting to be revoked stay with the row; it only loses its session and its claim.
    if (row.retiring?.length) await ctx.db.patch(row._id, { sessionId: undefined, creatingUntil: undefined });
    else await ctx.db.delete(row._id);
    return { session: row.sessionId ? { sessionId: row.sessionId, createdAt: row.createdAt } : null };
  },
});

/**
 * A revoke Clerk could not answer: put the session back so the sweep tries again. With no row it is the
 * actor's stored session again (true); when a row appeared meanwhile it joins that row's `retiring` list
 * instead (false), which logs `retiring_evicted` if that pushes the list past its cap.
 */
export const restore = internalMutation({
  args: { userId: v.string(), sessionId: v.string(), createdAt: v.number() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const now = Date.now();
    const row = await ctx.db
      .query("executorActorSessions")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .first();
    if (row) {
      await ctx.db.patch(row._id, { retiring: retiringWith(row.retiring, args.sessionId, now) });
      return false;
    }
    await ctx.db.insert("executorActorSessions", {
      userId: args.userId,
      sessionId: args.sessionId,
      createdAt: args.createdAt,
      lastUsedAt: now,
    });
    return true;
  },
});

/** A session a worker ended and Clerk could not revoke: keep it where the sweep finds it (see the module comment). */
export const retire = internalMutation({
  args: { userId: v.string(), sessionId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    const row = await ctx.db
      .query("executorActorSessions")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .first();
    if (row) {
      await ctx.db.patch(row._id, { retiring: retiringWith(row.retiring, args.sessionId, now) });
      return null;
    }
    await ctx.db.insert("executorActorSessions", {
      userId: args.userId,
      createdAt: now,
      lastUsedAt: now,
      retiring: retiringWith(undefined, args.sessionId, now),
    });
    return null;
  },
});

/** The sweep revoked (or Clerk no longer has) a retiring session: forget it, and the row if that was all it held. */
export const retired = internalMutation({
  args: { userId: v.string(), sessionId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("executorActorSessions")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .first();
    if (!row) return null;
    const left = (row.retiring ?? []).filter((entry) => entry.sessionId !== args.sessionId);
    const holdsNothing =
      left.length === 0 &&
      row.sessionId === undefined &&
      (row.creatingUntil === undefined || row.creatingUntil <= Date.now());
    if (holdsNothing) await ctx.db.delete(row._id);
    else await ctx.db.patch(row._id, { retiring: left.length ? left : undefined });
    return null;
  },
});

/**
 * Drops a row that holds nothing: no session, no live claim, nothing retiring. Guarded on the row as it
 * is NOW (the sweep read it earlier), so a creator that took the claim since, or a session stored since,
 * is never removed under it.
 */
export const dropIfEmpty = internalMutation({
  args: { userId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("executorActorSessions")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .first();
    if (!row) return null;
    const claimLive = row.creatingUntil !== undefined && row.creatingUntil > Date.now();
    if (row.sessionId === undefined && !claimLive && !row.retiring?.length) await ctx.db.delete(row._id);
    return null;
  },
});

/** The sweep looked at this row and left it: it goes to the back of the next sweep's line. */
export const markSwept = internalMutation({
  args: { userId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("executorActorSessions")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .first();
    if (row) await ctx.db.patch(row._id, { sweptAt: Date.now() });
    return null;
  },
});

/**
 * The sweep's input, in the order it works: rows with definite work first (a session past 24 h, or
 * sessions waiting to be revoked, oldest first), then the rest by when the sweep last looked at them, so
 * a sweep that runs out of time never starts on the same rows again.
 */
export const listForSweep = internalQuery({
  args: {},
  returns: v.array(
    v.object({
      userId: v.string(),
      sessionId: v.union(v.string(), v.null()),
      createdAt: v.number(),
      claimLive: v.boolean(),
      retiring: v.array(v.string()),
    }),
  ),
  handler: async (ctx) => {
    const now = Date.now();
    const rows = await ctx.db.query("executorActorSessions").withIndex("by_createdAt").take(SWEEP_ROWS);
    const rank = (row: (typeof rows)[number]) =>
      now - row.createdAt >= EXECUTOR_SESSION_MAX_AGE_MS || row.retiring?.length ? -1 : (row.sweptAt ?? 0);
    return rows
      .map((row, index) => ({ row, index }))
      .sort((a, b) => rank(a.row) - rank(b.row) || a.index - b.index)
      .map(({ row }) => ({
        userId: row.userId,
        sessionId: row.sessionId ?? null,
        createdAt: row.createdAt,
        claimLive: row.creatingUntil !== undefined && row.creatingUntil > now,
        retiring: (row.retiring ?? []).map((entry) => entry.sessionId),
      }));
  },
});

/**
 * Hourly (`crons.ts`): sessions that could not be revoked earlier (`retiring`), sessions past 24 h, and
 * sessions whose user is no longer an admin (the same account read made before every job), are removed
 * and revoked by exact owner-checked id. A row holding nothing whose creator died (its claim ran out) is
 * dropped, guarded on the row as it is by then. A Clerk that cannot answer leaves the row for the next
 * hour. Stops after SWEEP_BUDGET_MS, checked before each row, before each retiring revoke and before each
 * detach (never between a detach and its revoke or restore); the rest wait for the next run, which starts
 * with the rows this one never looked at.
 */
export const sweepSessions = internalAction({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const startedAt = Date.now();
    const config = readClerkConfig();
    const rows = await ctx.runQuery(internal.executorSessions.listForSweep, {});
    const outOfTime = () => Date.now() - startedAt >= SWEEP_BUDGET_MS;
    for (const row of rows) {
      if (outOfTime()) return null;
      try {
        if (config) {
          for (const sessionId of row.retiring) {
            // Between two revokes, never inside one: each is its own call, so stopping here leaves the rest listed.
            if (outOfTime()) return null;
            const outcome = await revokeSession(config.secretKey, sessionId, row.userId);
            if (outcome.kind !== "upstream") {
              await ctx.runMutation(internal.executorSessions.retired, { userId: row.userId, sessionId });
            }
          }
        }
        if (row.claimLive) continue;
        if (row.sessionId === null) {
          await ctx.runMutation(internal.executorSessions.dropIfEmpty, { userId: row.userId });
          continue;
        }
        if (!config) continue;
        const aged = Date.now() - row.createdAt >= EXECUTOR_SESSION_MAX_AGE_MS;
        if (!aged) {
          const role = await readClerkUserRole(config.secretKey, row.userId);
          if (role.kind !== "refused") {
            if (role.kind === "admin") await ctx.runMutation(internal.executorSessions.markSwept, { userId: row.userId });
            continue;
          }
        }
        // The last place to stop: past this the row is detached and its session revoked or restored as one step.
        if (outOfTime()) return null;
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
