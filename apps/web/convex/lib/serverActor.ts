/**
 * NEO-940 — act as a Set Up run's actor, on the server.
 *
 * The build chain reads `ctx.auth` ~110 times and the candidate batch is per user, so a worker does not
 * thread a userId through it. It does what the MCP does for a remote caller: mints a Clerk session for
 * the actor, a `convex`-template JWT for it, and calls the SAME public functions over a loopback client
 * (`executorClient.ts`), so `requireAdmin` and every ownership check run as they do for the web app.
 *
 * ## There is no userId parameter (B1)
 *
 * `withActorSession(ctx, runId, fn)` takes a RUN id and reads the actor from that run's row, through
 * `setUpExecutor.sessionBegin`. A `withActorSession(userId)` would be a mint-a-session-for-anyone
 * primitive for every internal caller. The actor field is written only by `setUp.go`, `setUp.retry` and
 * `setUpFetch.start` (from `requireAdmin`'s userId); nothing here, and no scheduler arg, ever names a
 * user, a session or a token.
 *
 * ## The role is checked with Clerk before every job (spike)
 *
 * A token already minted stays valid until it expires (an hour), whatever happens to its session or the
 * account, so "`requireAdmin` re-decides on every call" is true only within one token's life. What
 * stops a demoted, banned or deleted admin's NEXT job is the Clerk read made here, before a session is
 * reused or created and before a token is minted: `readClerkUserRole`. A running job finishes on its
 * token, bounded by the 10-minute action limit.
 *
 * ## One session per run (S1)
 *
 * The run keeps one Clerk session (`setUpRuns.executorSession`, with its owner and birth time). It is
 * reused only after `readOwnedSession` (strict read; owner = actor, active); replaced, the old one revoked by its
 * own owner, when the actor changed; and created through a store-if-absent mutation, so two racing
 * workers end with one stored and the loser revoking its own. Creating costs a token of the global
 * `executorSessions` bucket and is never done while the kill switch (`SET_UP_EXECUTOR_PAUSED`) is on.
 * Sign-in goes through the ticket path on every instance (never `POST /sessions`).
 *
 * ## What it returns
 *
 * Typed kinds, never a thrown Clerk error: `actorRefused` (the account may not build, or the mint was
 * refused for the session that is still the stored one), `transient` (Clerk, the limiter or the kill
 * switch said wait: the job takes a stranded lap), `gone` (the run is not there). Logs carry a stage tag
 * and a status, nothing else.
 */

import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { takeExecutorSession, type Take } from "../mcp/limits";
import {
  createSessionViaSignInToken,
  frontendApiOrigin,
  mintConvexJwt,
  readOwnedSession,
  readClerkUserRole,
  revokeSession,
} from "./clerkMachine";
import { makeExecutorClient, type ExecutorClient } from "./executorClient";
import { executorPaused } from "./setUpRunState";

export type ActorSessionResult<T> =
  | { kind: "ok"; value: T }
  /** The run is not there: nothing was created or minted. */
  | { kind: "gone" }
  /**
   * The account may not build (cleared, missing, banned, demoted) or its mint was refused: fail the job.
   * `actor` is the actor this refusal was observed for (null: the run had none), so the caller clears
   * only that actor and never a newer one a Retry stamped since.
   */
  | { kind: "actorRefused"; stage: string; actor: string | null }
  /** Clerk, the limiter or the kill switch said wait: the job takes a stranded lap (paused: it does not). */
  | { kind: "transient"; reason: "paused" | "unconfigured" | "limited" | "clerk" | "raced"; stage: string };

/** What the executor needs of the Clerk instance: our secret key and the Frontend API origin. */
export type ClerkConfig = { secretKey: string; fapiOrigin: string };

/** Injected by tests; production reads the environment, the loopback client and the global bucket. */
export type ActorSessionDeps = {
  config?: ClerkConfig | null;
  makeClient?: (jwt: string) => ExecutorClient;
  takeSession?: () => Promise<Take>;
  now?: () => number;
};

export function readClerkConfig(): ClerkConfig | null {
  const secretKey = process.env.CLERK_SECRET_KEY;
  const fapiRaw = process.env.CLERK_FRONTEND_API_URL;
  if (!secretKey || !fapiRaw) return null;
  const fapiOrigin = frontendApiOrigin(fapiRaw);
  return fapiOrigin ? { secretKey, fapiOrigin } : null;
}

/** Stage tags and a status, nothing else: never a user id, a session id, a token or an error message. */
export function logExecutorStage(stage: string, status?: number): void {
  console.warn(
    JSON.stringify({ msg: "set_up_executor", stage, ...(status !== undefined ? { status } : {}) }),
  );
}

type StoredSession = { sessionId: string; userId: string; createdAt: number };

/** A 4xx that says the credential is refused, not that Clerk is busy (408 and 429 are "ask later"). */
function isRefusalStatus(status: number | undefined): boolean {
  return status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429;
}

/**
 * Runs `fn` with a loopback client acting as the run's actor. See the module comment for the contract.
 * `fn`'s own throws propagate (the caller maps them to a job outcome).
 */
export async function withActorSession<T>(
  ctx: ActionCtx,
  runId: Id<"setUpRuns">,
  fn: (client: ExecutorClient) => Promise<T>,
  deps: ActorSessionDeps = {},
): Promise<ActorSessionResult<T>> {
  if (executorPaused()) return { kind: "transient", reason: "paused", stage: "paused" };
  const config = deps.config !== undefined ? deps.config : readClerkConfig();
  if (!config) {
    logExecutorStage("unconfigured");
    return { kind: "transient", reason: "unconfigured", stage: "unconfigured" };
  }
  const { secretKey, fapiOrigin } = config;
  const now = deps.now ?? Date.now;
  const makeClient = deps.makeClient ?? makeExecutorClient;
  const takeSession = deps.takeSession ?? (() => takeExecutorSession(ctx));

  // Two passes: a racing worker that stored its session first is used on the second.
  for (let pass = 0; pass < 2; pass++) {
    const begin = await ctx.runMutation(internal.setUpExecutor.sessionBegin, { runId });
    if (!begin) return { kind: "gone" };
    if (begin.actor === null) return { kind: "actorRefused", stage: "actor_cleared", actor: null };
    const actor = begin.actor;

    // The account, before anything is reused, created or minted.
    const role = await readClerkUserRole(secretKey, actor);
    if (role.kind === "refused") {
      logExecutorStage(role.stage, role.status);
      return { kind: "actorRefused", stage: role.stage, actor };
    }
    if (role.kind === "upstream") {
      logExecutorStage(role.stage, role.status);
      return { kind: "transient", reason: "clerk", stage: role.stage };
    }

    // The run's session: reuse it, replace it, or make one.
    let sessionId: string | null = null;
    const stored: StoredSession | null = begin.session;
    if (stored) {
      if (stored.userId === actor) {
        // The STRICT read: a busy or refusing Clerk (429, 408, 401, 403, unreachable) is "try again" and
        // keeps the stored session; only a plain "not there / not the actor's / ended" forgets it.
        const owned = await readOwnedSession(secretKey, stored.sessionId, actor, "session_lookup");
        if (owned.kind === "upstream") {
          logExecutorStage(owned.stage, owned.status);
          return { kind: "transient", reason: "clerk", stage: owned.stage };
        }
        if (owned.kind === "owned") sessionId = stored.sessionId;
        // Ended or not the actor's: forget it. Never revoked (it is not ours to revoke).
        else await ctx.runMutation(internal.setUpExecutor.sessionClear, { runId, sessionId: stored.sessionId });
      } else {
        // The actor changed: end the old actor's session by its OWN owner, owner-checked.
        const ended = await revokeSession(secretKey, stored.sessionId, stored.userId);
        if (ended.kind === "upstream") {
          logExecutorStage(ended.stage, ended.status);
          return { kind: "transient", reason: "clerk", stage: ended.stage };
        }
        await ctx.runMutation(internal.setUpExecutor.sessionClear, { runId, sessionId: stored.sessionId });
      }
    }
    if (!sessionId) {
      let take: Take;
      try {
        take = await takeSession();
      } catch {
        // The limiter is the guard: if it cannot answer, no session is made.
        logExecutorStage("session_limiter");
        return { kind: "transient", reason: "limited", stage: "session_limiter" };
      }
      if (!take.ok) return { kind: "transient", reason: "limited", stage: "session_limited" };
      const created = await createSessionViaSignInToken(secretKey, fapiOrigin, actor, logExecutorStage);
      if (!created) return { kind: "transient", reason: "clerk", stage: "session_create" };
      const kept = await ctx.runMutation(internal.setUpExecutor.sessionStore, {
        runId,
        sessionId: created,
        userId: actor,
        createdAt: now(),
      });
      if (!kept.stored) {
        // Someone else's session is stored (a racing worker), or the run or the actor moved on: ours
        // is unused, so end it, then look again.
        const ended = await revokeSession(secretKey, created, actor);
        if (ended.kind === "upstream") logExecutorStage(ended.stage, ended.status);
        if (kept.reason === "gone") return { kind: "gone" };
        continue;
      }
      sessionId = created;
    }

    const minted = await mintConvexJwt(secretKey, sessionId);
    if (!minted.ok) {
      logExecutorStage(minted.stage, minted.status);
      if (!isRefusalStatus(minted.status)) {
        return { kind: "transient", reason: "clerk", stage: minted.stage };
      }
      // A refusal means the actor is refused ONLY for the session that is still the stored one; a
      // session that was replaced under us is a stranded lap on a fresh one.
      const after = await ctx.runMutation(internal.setUpExecutor.sessionBegin, { runId });
      if (after?.session?.sessionId === sessionId) {
        await ctx.runMutation(internal.setUpExecutor.sessionClear, { runId, sessionId });
        return { kind: "actorRefused", stage: minted.stage, actor };
      }
      return { kind: "transient", reason: "raced", stage: "mint_stale_session" };
    }
    return { kind: "ok", value: await fn(makeClient(minted.jwt)) };
  }
  return { kind: "transient", reason: "raced", stage: "session_raced" };
}

/**
 * After a job failed: does Clerk now refuse the run's actor? The same account check `withActorSession`
 * makes before each job (`readClerkUserRole`), asked again because a failure's text cannot be trusted
 * to say so (a production deployment redacts a thrown `Error`'s message to `[Request ID: ...] Server
 * Error`). Returns the actor the refusal was observed for (null: the run had none) on a plain refusal
 * (the actor is cleared, missing, banned, locked or not an admin), so the caller can clear exactly that
 * actor; null for anything else: a Clerk that is unconfigured, busy or unreachable (logged as a stage
 * and a status), or a run that is gone, leaves the failure an ordinary one. Never throws.
 */
export async function actorRefusedByClerk(
  ctx: ActionCtx,
  runId: Id<"setUpRuns">,
  deps: Pick<ActorSessionDeps, "config"> = {},
): Promise<{ actor: string | null } | null> {
  try {
    const config = deps.config !== undefined ? deps.config : readClerkConfig();
    if (!config) return null;
    // A read-only query: this is a look at the run, not a worker starting (no activity touch).
    const seen = await ctx.runQuery(internal.setUpExecutor.runActor, { runId });
    if (!seen) return null;
    if (seen.actor === null) return { actor: null };
    const role = await readClerkUserRole(config.secretKey, seen.actor);
    if (role.kind === "refused") {
      logExecutorStage(role.stage, role.status);
      return { actor: seen.actor };
    }
    // Clerk could not answer (busy, unreachable): the refusal is unproven and the failure stays an
    // ordinary one, but the outage leaves a trace.
    if (role.kind === "upstream") logExecutorStage(role.stage, role.status);
    return null;
  } catch {
    return null;
  }
}

/** The run's effective actor right now, read without touching the run; null when the run is gone or has none. Never throws. */
export async function observeRunActor(ctx: ActionCtx, runId: Id<"setUpRuns">): Promise<string | null> {
  try {
    return (await ctx.runQuery(internal.setUpExecutor.runActor, { runId }))?.actor ?? null;
  } catch {
    return null;
  }
}

/**
 * Ends the run's executor session when the run has no open work (the worker's `finally`, and the
 * sweep): the DETACH comes first, in one mutation that evaluates the same "open work" predicate the
 * claim wrote against (`runHasOpenWork`) and clears the stored session if there is none; only then is
 * that session revoked. A worker that resumes in between finds none stored and makes its own. A
 * revoke Clerk could not answer puts the session back (store-if-absent) so the next sweep tries again;
 * if the run has moved on, it is left to Clerk's own 7-day expiry.
 */
export async function releaseSessionIfIdle(
  ctx: ActionCtx,
  runId: Id<"setUpRuns">,
  deps: Pick<ActorSessionDeps, "config"> = {},
): Promise<"kept" | "revoked" | "gone" | "restored" | "orphaned"> {
  const detached = await ctx.runMutation(internal.setUpExecutor.sessionDetachIfIdle, { runId });
  const session = detached.session;
  if (!session) return "kept";
  const config = deps.config !== undefined ? deps.config : readClerkConfig();
  let outcome: Awaited<ReturnType<typeof revokeSession>> = {
    kind: "upstream",
    stage: "unconfigured",
  };
  if (config) outcome = await revokeSession(config.secretKey, session.sessionId, session.userId);
  if (outcome.kind !== "upstream") return outcome.kind === "revoked" ? "revoked" : "gone";
  logExecutorStage(outcome.stage, outcome.status);
  const back = await ctx.runMutation(internal.setUpExecutor.sessionStore, {
    runId,
    sessionId: session.sessionId,
    userId: session.userId,
    createdAt: session.createdAt,
  });
  return back.stored ? "restored" : "orphaned";
}
