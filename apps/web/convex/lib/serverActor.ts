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
 * token, bounded by the 10-minute action limit. A refusal also ends the actor's session.
 *
 * ## One session per actor (S1)
 *
 * Clerk's Create SignIn limit is per IP and shared by every Convex action, so a session per phase per
 * run starved it (hundreds of 429s on a busy CI). The actor (an admin) has ONE session
 * (`executorActorSessions`, `executorSessions.ts`), reused across runs, fetches, laps and retries,
 * rotated after 24 hours. It is reused only after `readOwnedSession` (strict read; owner = actor,
 * active) and created through a get-or-create mutation that lets ONE worker create while the rest wait,
 * then a store-if-absent, so racing workers end with one stored and the loser revoking its own. Creating
 * takes a token of the deployment-wide `clerkSignIn` bucket and is never done while the kill switch
 * (`SET_UP_EXECUTOR_PAUSED`) is on. A session this worker ends and Clerk cannot revoke (a rotated-away
 * one, a race loser's own, a refused mint's, one created under a row detached meanwhile) is parked in
 * the actor's `retiring` list for the hourly sweep. The list is bounded (RETIRING_CAP): while it is full
 * `claim` answers a wait and no new session is made, and an entry pushed out anyway logs
 * `retiring_evicted`. Sign-in goes through the ticket path on every instance (never `POST /sessions`);
 * a development instance asks for its dev-browser token first so a create is one Create SignIn call.
 *
 * ## What it returns
 *
 * Typed kinds, never a thrown Clerk error: `actorRefused` (the account may not build, or the mint was
 * refused for the session that is still the stored one), `transient` (Clerk, the limiter or the kill
 * switch said wait), `gone` (the run is not there). A transient with `retryAfterMs` is a WAIT (a Clerk
 * 429, the sign-in bucket, another worker creating): the caller reschedules at that time or later and
 * does not count a stranded lap; one without is a lap that never reached the build. Logs carry a stage
 * tag, a status and a 429's error code and Retry-After, nothing else.
 */

import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { takeClerkSignIn, type Take } from "../mcp/limits";
import {
  createSessionViaSignInToken,
  frontendApiOrigin,
  isDevelopmentInstance,
  mintConvexJwt,
  readOwnedSession,
  readClerkUserRole,
  revokeSession,
  type ClerkFailureDetail,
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
  /**
   * Clerk, the limiter or the kill switch said wait (paused: the job does not take a lap). With
   * `retryAfterMs` it is a WAIT: try again at that time or later, uncounted inside the wait budget
   * (`lib/clerkWait.ts`). Without, the lap never reached the build and counts.
   */
  | {
      kind: "transient";
      reason: "paused" | "unconfigured" | "limited" | "clerk" | "raced";
      stage: string;
      retryAfterMs?: number;
    };

/** What the executor needs of the Clerk instance: our secret key and the Frontend API origin. */
export type ClerkConfig = { secretKey: string; fapiOrigin: string };

/** Injected by tests; production reads the environment, the loopback client and the global bucket. */
export type ActorSessionDeps = {
  config?: ClerkConfig | null;
  makeClient?: (jwt: string) => ExecutorClient;
  takeSession?: () => Promise<Take>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

export function readClerkConfig(): ClerkConfig | null {
  const secretKey = process.env.CLERK_SECRET_KEY;
  const fapiRaw = process.env.CLERK_FRONTEND_API_URL;
  if (!secretKey || !fapiRaw) return null;
  const fapiOrigin = frontendApiOrigin(fapiRaw);
  return fapiOrigin ? { secretKey, fapiOrigin } : null;
}

/**
 * Stage tags and a status, nothing else: never a user id, a session id, a token or an error message.
 * A Clerk 429 adds its error code (a short tag) and its Retry-After.
 */
export function logExecutorStage(stage: string, status?: number, detail?: ClerkFailureDetail): void {
  console.warn(
    JSON.stringify({
      msg: "set_up_executor",
      stage,
      ...(status !== undefined ? { status } : {}),
      ...(detail?.errorCode !== undefined ? { errorCode: detail.errorCode } : {}),
      ...(detail?.retryAfterMs !== undefined ? { retryAfterMs: detail.retryAfterMs } : {}),
    }),
  );
}

/** A 4xx that says the credential is refused, not that Clerk is busy (408 and 429 are "ask later"). */
function isRefusalStatus(status: number | undefined): boolean {
  return status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429;
}

/** How long a worker waits for another worker that is creating the actor's session before it waits the long way. */
const CLAIM_WAIT_MS = 15_000;

/** The wait handed back when that creator is still going after `CLAIM_WAIT_MS`. */
const CREATING_RETRY_MS = 5_000;
/** A full retiring list drains only at the sweep, so wait longer between tries (fewer Clerk role reads). */
const RETIRING_FULL_RETRY_MS = 60_000;

/** The wait of a Clerk 429 that carried no `Retry-After`: none of its own, so the back-off alone decides. */
const NO_RETRY_AFTER_MS = 0;

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * A transient that is a wait. A Clerk upstream answer with status 429 is one; any other status is a
 * counted lap. `retryAfterMs` is Clerk's `Retry-After` (absent: the back-off alone decides).
 */
function clerkTransient<T>(
  stage: string,
  upstream: { status?: number; retryAfterMs?: number },
): ActorSessionResult<T> {
  return upstream.status === 429
    ? { kind: "transient", reason: "clerk", stage, retryAfterMs: upstream.retryAfterMs ?? NO_RETRY_AFTER_MS }
    : { kind: "transient", reason: "clerk", stage };
}

/**
 * Removes the actor's session row and revokes the removed session by its exact id, owner-checked. A
 * revoke Clerk could not answer puts the session back (a row of its own, or the `retiring` list of one
 * that appeared meanwhile), so the next sweep tries again. Never throws. `only`
 * names one session (compare-and-delete); without it whatever is stored goes.
 */
export async function endActorSession(
  ctx: Pick<ActionCtx, "runMutation">,
  config: ClerkConfig,
  userId: string,
  only?: string,
): Promise<"revoked" | "gone" | "restored" | "none"> {
  try {
    const removed = await ctx.runMutation(internal.executorSessions.detach, {
      userId,
      ...(only !== undefined ? { sessionId: only } : {}),
    });
    const session = removed.session;
    if (!session) return "none";
    let outcome: Awaited<ReturnType<typeof revokeSession>>;
    try {
      outcome = await revokeSession(config.secretKey, session.sessionId, userId);
    } catch {
      outcome = { kind: "upstream", stage: "revoke_unreachable" };
    }
    if (outcome.kind !== "upstream") return outcome.kind === "revoked" ? "revoked" : "gone";
    logExecutorStage(outcome.stage, outcome.status);
    // Put it back (or, when a row appeared meanwhile, into its `retiring` list), where the sweep finds it.
    await ctx.runMutation(internal.executorSessions.restore, {
      userId,
      sessionId: session.sessionId,
      createdAt: session.createdAt,
    });
    return "restored";
  } catch {
    return "none";
  }
}

/**
 * Revokes a session this worker made and ended (a race loser's own, a rotated-away one, a refused
 * mint's, one made under a row that was detached meanwhile). Clerk that cannot answer (5xx, 429,
 * unreachable) is not the end of it: the session is parked in the actor's `retiring` list, where the
 * hourly sweep finds it and revokes it by its exact owner-checked id. Never throws.
 */
async function revokeOwn(
  ctx: Pick<ActionCtx, "runMutation">,
  config: ClerkConfig,
  sessionId: string,
  userId: string,
): Promise<void> {
  let answered = false;
  try {
    const outcome = await revokeSession(config.secretKey, sessionId, userId);
    if (outcome.kind === "upstream") logExecutorStage(outcome.stage, outcome.status);
    else answered = true;
  } catch {
    // Treated as no answer, below.
  }
  if (answered) return;
  try {
    await ctx.runMutation(internal.executorSessions.retire, { userId, sessionId });
  } catch {
    // Clerk's own 7-day expiry ends it.
  }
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
  const takeSession = deps.takeSession ?? (() => takeClerkSignIn(ctx));
  const sleep = deps.sleep ?? defaultSleep;

  // A few passes: a racing worker that stored its session first is used on the next.
  let waited = 0;
  for (let pass = 0; pass < 3; pass++) {
    const begin = await ctx.runMutation(internal.setUpExecutor.sessionBegin, { runId });
    if (!begin) return { kind: "gone" };
    if (begin.actor === null) return { kind: "actorRefused", stage: "actor_cleared", actor: null };
    const actor = begin.actor;

    // The account, before anything is reused, created or minted.
    const role = await readClerkUserRole(secretKey, actor);
    if (role.kind === "refused") {
      logExecutorStage(role.stage, role.status);
      await endActorSession(ctx, config, actor);
      return { kind: "actorRefused", stage: role.stage, actor };
    }
    if (role.kind === "upstream") {
      logExecutorStage(role.stage, role.status, role);
      return clerkTransient(role.stage, role);
    }

    // The actor's session: use the stored one, or be the one worker that makes it.
    let sessionId: string | null = null;
    for (let step = 0; ; step++) {
      // Each step makes progress (a wait is at most 15 one-second looks); this only bounds a pathological interleaving.
      if (step >= 40) return { kind: "transient", reason: "raced", stage: "session_raced" };
      const claim = await ctx.runMutation(internal.executorSessions.claim, { runId, userId: actor });
      if (claim.kind === "gone") return { kind: "gone" };
      if (claim.kind === "actor") break; // the actor moved on under us: start again from the run's row
      if (claim.kind === "wait" && claim.retiringFull) {
        // Sessions Clerk could not revoke fill the list: none is made until the hourly sweep drains it, so
        // there is nothing to look at again in a second. An uncounted wait, like the claim wait below.
        logExecutorStage("retiring_full");
        return { kind: "transient", reason: "raced", stage: "session_retiring_full", retryAfterMs: RETIRING_FULL_RETRY_MS };
      }
      if (claim.kind === "wait") {
        // Another worker is making the session: look again shortly, not for ever.
        if (waited >= CLAIM_WAIT_MS) {
          return { kind: "transient", reason: "raced", stage: "session_creating", retryAfterMs: CREATING_RETRY_MS };
        }
        await sleep(claim.retryAfterMs);
        waited += claim.retryAfterMs;
        continue;
      }
      if (claim.kind === "have") {
        // The STRICT read: a busy or refusing Clerk (429, 408, 401, 403, unreachable) is "try again" and
        // keeps the stored session; only a plain "not there / not the actor's / ended" forgets it.
        const owned = await readOwnedSession(secretKey, claim.sessionId, actor, "session_lookup");
        if (owned.kind === "upstream") {
          logExecutorStage(owned.stage, owned.status, owned);
          return clerkTransient(owned.stage, owned);
        }
        if (owned.kind === "owned") {
          sessionId = claim.sessionId;
          break;
        }
        // Ended or not the actor's: forget it (never revoked: it is not ours to revoke), then make one.
        await ctx.runMutation(internal.executorSessions.detach, { userId: actor, sessionId: claim.sessionId });
        continue;
      }

      // claim.kind === "create": this worker holds the creation claim.
      let take: Take;
      try {
        take = await takeSession();
      } catch {
        // The limiter is the guard: if it cannot answer, no session is made.
        await ctx.runMutation(internal.executorSessions.release, { userId: actor, replacing: claim.replacing, claim: claim.token });
        logExecutorStage("session_limiter");
        return { kind: "transient", reason: "limited", stage: "session_limiter" };
      }
      if (!take.ok) {
        await ctx.runMutation(internal.executorSessions.release, { userId: actor, replacing: claim.replacing, claim: claim.token });
        return {
          kind: "transient",
          reason: "limited",
          stage: "session_limited",
          retryAfterMs: take.retryAfterMs ?? take.retryAfterSeconds * 1000,
        };
      }
      const created = await createSessionViaSignInToken(secretKey, fapiOrigin, actor, logExecutorStage, {
        devBrowserFirst: isDevelopmentInstance(secretKey),
      });
      if (!created.ok) {
        await ctx.runMutation(internal.executorSessions.release, { userId: actor, replacing: claim.replacing, claim: claim.token });
        return clerkTransient("session_create", {
          status: created.status,
          retryAfterMs: created.retryAfterMs,
        });
      }
      const kept = await ctx.runMutation(internal.executorSessions.store, {
        runId,
        userId: actor,
        sessionId: created.sessionId,
        createdAt: now(),
        replacing: claim.replacing,
        claim: claim.token,
      });
      if (!kept.stored) {
        // Someone else's session is stored (a racing worker), or the run, the actor or the claim row moved
        // on: ours is unused, so end it, then look again.
        await revokeOwn(ctx, config, created.sessionId, actor);
        if (kept.reason === "gone") return { kind: "gone" };
        if (kept.reason === "actor") {
          await ctx.runMutation(internal.executorSessions.release, { userId: actor, replacing: claim.replacing, claim: claim.token });
          break;
        }
        // The claim row was detached under us (a refusal or the sweep): nothing was stored, so look at the
        // account again from the top rather than look for a session.
        if (kept.reason === "detached") break;
        continue;
      }
      // A rotation: the 24-hour-old session it replaced is ended by its own owner.
      if (kept.replaced) await revokeOwn(ctx, config, kept.replaced, actor);
      sessionId = created.sessionId;
      break;
    }
    if (!sessionId) continue;

    const minted = await mintConvexJwt(secretKey, sessionId);
    if (!minted.ok) {
      logExecutorStage(minted.stage, minted.status, minted);
      if (!isRefusalStatus(minted.status)) return clerkTransient(minted.stage, minted);
      // A refusal means the actor is refused ONLY for the session that is still the stored one; a
      // session that was replaced under us is a stranded lap on a fresh one.
      const removed = await ctx.runMutation(internal.executorSessions.detach, { userId: actor, sessionId });
      if (removed.session) {
        await revokeOwn(ctx, config, sessionId, actor);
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
 * (the actor is cleared, missing, banned, locked or not an admin; its session is ended), so the caller
 * can clear exactly that actor; null for anything else: a Clerk that is unconfigured, busy or
 * unreachable (logged as a stage and a status), or a run that is gone, leaves the failure an ordinary
 * one. Never throws.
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
      await endActorSession(ctx, config, seen.actor);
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
