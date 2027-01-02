/**
 * NEO-1185 — the MCP's Clerk session, ONE per user (`mcpSessions`).
 *
 * A hosted MCP client may reconnect around nearly every tool call without
 * echoing the `Mcp-Session-Id` of the connection before, and each new session
 * costs a Clerk sign-in, which is capped (`mcp/limits.ts`). So the session
 * NeonBinder opens for a user is kept here and used again by every request of theirs that brings
 * no usable session of its own. `mcp/session.ts` is the only caller of the
 * mutations here, through its `McpSessionStore`; it checks with Clerk that a
 * stored session is still the user's and active before minting against it.
 * Everything here is `internal*`: never public, never a scheduler or workpool
 * target.
 *
 * ## One row per user, single-flight creation
 *
 * `claim` is get-or-create in ONE mutation (the shape of
 * `executorSessions.claim`), so two requests arriving together make one session:
 *
 *   have    a session is stored: use it. It is not rotated; it is used until
 *           Clerk says it has ended.
 *   create  none: the caller now holds the row's creation claim
 *           (`creatingUntil`, one minute) and makes the session. `token` is the
 *           claim's own value, the caller's proof it holds THIS claim.
 *   wait    another request holds a live claim: look again shortly. Where that
 *           claim is a refused create's hold, `retryAfterMs` is what is left of it.
 *
 * `store` and `release` act only while the row still carries the caller's claim
 * token, so a creator that outlived its claim never overwrites or ends another's.
 * A creator that was refused with a wait (a Clerk 429 or one of our budgets)
 * passes `holdMs` to `release`: the claim stays held that long, a minute at
 * most (`heldAfterRefusal`), and a lapsed one is claimed or swept like any other.
 * `forget` removes a stored session only if it is still the one named.
 *
 * ## Ending a session
 *
 * The daily `sweep` (`crons.ts`) takes rows not claimed for 24 h, removes each
 * (the mutation re-checks) and then revokes that session by its exact id,
 * owner-checked (`revokeSession`). A request that echoes its session id never
 * claims, so a client that only echoes gets a new session about once a day. A
 * failed revoke is logged and ends the run (Clerk is limiting or down): that
 * session is left to expire on Clerk's side, and the rows not yet removed wait
 * for a later run. An account that was deleted is swept the same way.
 */

import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import { revokeSession } from "./lib/clerkMachine";

/** How long a creator holds the row before another request may create instead. */
export const MCP_SESSION_CLAIM_MS = 60_000;

/** `lastUsedAt` is written again only once it is this old, so parallel calls don't conflict on the row. */
export const MCP_SESSION_TOUCH_MS = 60 * 60 * 1000;

/** A row not claimed for this long is swept and its session revoked. */
export const MCP_SESSION_IDLE_MS = 24 * 60 * 60 * 1000;

/** Rows one sweep takes, longest unclaimed first. A swept row is gone, so the rest come up next. */
const SWEEP_ROWS = 500;

/** Get-or-create: see the module comment. */
export const claim = internalMutation({
  args: { userId: v.string() },
  returns: v.union(
    v.object({ kind: v.literal("have"), sessionId: v.string() }),
    v.object({ kind: v.literal("create"), token: v.number() }),
    v.object({ kind: v.literal("wait"), retryAfterMs: v.optional(v.number()) }),
  ),
  handler: async (ctx, args) => {
    const now = Date.now();
    const row = await ctx.db
      .query("mcpSessions")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .first();
    if (row?.sessionId !== undefined) {
      if (now - row.lastUsedAt > MCP_SESSION_TOUCH_MS) await ctx.db.patch(row._id, { lastUsedAt: now });
      return { kind: "have" as const, sessionId: row.sessionId };
    }
    if (row?.creatingUntil !== undefined && row.creatingUntil > now) {
      return row.heldAfterRefusal
        ? { kind: "wait" as const, retryAfterMs: row.creatingUntil - now }
        : { kind: "wait" as const };
    }
    // None yet, or a creator that died: this caller creates, and holds the claim while it does.
    const token = now + MCP_SESSION_CLAIM_MS;
    if (row) await ctx.db.patch(row._id, { creatingUntil: token, heldAfterRefusal: undefined, lastUsedAt: now });
    else await ctx.db.insert("mcpSessions", { userId: args.userId, lastUsedAt: now, creatingUntil: token });
    return { kind: "create" as const, token };
  },
});

/**
 * Keeps `sessionId` as the user's session, only while the row still carries this
 * caller's claim. `false`: another request holds the row now (or stored its
 * own), so the caller revokes the session it just made.
 */
export const store = internalMutation({
  args: { userId: v.string(), sessionId: v.string(), claim: v.number() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("mcpSessions")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .first();
    if (!row || row.creatingUntil !== args.claim || row.sessionId !== undefined) return false;
    await ctx.db.patch(row._id, {
      sessionId: args.sessionId,
      lastUsedAt: Date.now(),
      creatingUntil: undefined,
    });
    return true;
  },
});

/**
 * The caller's create did not happen: give ITS claim back (the row holds nothing,
 * so it goes), or, with `holdMs`, keep it held for that long, a minute at most.
 */
export const release = internalMutation({
  args: { userId: v.string(), claim: v.number(), holdMs: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("mcpSessions")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .first();
    // Only the caller's own claim: a stale token ends nobody else's.
    if (!row || row.creatingUntil !== args.claim || row.sessionId !== undefined) return null;
    if (args.holdMs === undefined) await ctx.db.delete(row._id);
    else {
      await ctx.db.patch(row._id, {
        creatingUntil: Date.now() + Math.min(args.holdMs, MCP_SESSION_CLAIM_MS),
        heldAfterRefusal: true,
      });
    }
    return null;
  },
});

/** Clerk says the stored session is no use: drop it, only if it is still the stored one. */
export const forget = internalMutation({
  args: { userId: v.string(), sessionId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("mcpSessions")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .first();
    if (row && row.sessionId === args.sessionId) await ctx.db.delete(row._id);
    return null;
  },
});

/** The users whose row has not been claimed for MCP_SESSION_IDLE_MS, longest first. */
export const listIdle = internalQuery({
  args: {},
  returns: v.array(v.string()),
  handler: async (ctx) => {
    const cutoff = Date.now() - MCP_SESSION_IDLE_MS;
    const rows = await ctx.db
      .query("mcpSessions")
      .withIndex("by_lastUsedAt", (q) => q.lt("lastUsedAt", cutoff))
      .take(SWEEP_ROWS);
    return rows.map((row) => row.userId);
  },
});

/**
 * Removes the user's row if it is STILL idle (the sweep read it earlier, and a
 * request may have used it since) and hands back its session for the caller to
 * revoke; null when there is nothing to revoke or the row was kept.
 */
export const detachIdle = internalMutation({
  args: { userId: v.string() },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, args) => {
    const now = Date.now();
    const row = await ctx.db
      .query("mcpSessions")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .first();
    if (!row || row.lastUsedAt >= now - MCP_SESSION_IDLE_MS) return null;
    if (row.creatingUntil !== undefined && row.creatingUntil > now) return null;
    await ctx.db.delete(row._id);
    return row.sessionId ?? null;
  },
});

/** A stage and a status, never a user id, a session id or an error message. */
function logSweepFailure(stage: string, status?: number): void {
  console.warn(
    JSON.stringify({ msg: "mcp_session_failed", stage, ...(status !== undefined ? { status } : {}) }),
  );
}

/** Daily (`crons.ts`): ends the sessions of rows not claimed for 24 h. See the module comment. */
export const sweep = internalAction({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const secretKey = process.env.CLERK_SECRET_KEY;
    // Without the key nothing can be revoked: the rows are left for a run that can.
    if (!secretKey) return null;
    const userIds: string[] = await ctx.runQuery(internal.mcpSessions.listIdle, {});
    for (const userId of userIds) {
      try {
        const sessionId: string | null = await ctx.runMutation(internal.mcpSessions.detachIdle, { userId });
        if (sessionId === null) continue;
        const outcome = await revokeSession(secretKey, sessionId, userId);
        if (outcome.kind === "upstream") {
          logSweepFailure(outcome.stage, outcome.status);
          return null;
        }
      } catch {
        logSweepFailure("sweep_row");
      }
    }
    return null;
  },
});
