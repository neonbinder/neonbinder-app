/**
 * The Convex session an MCP call runs under (NEO-928).
 *
 * A tool does not get its own database access. It calls a PUBLIC Convex function
 * through a loopback client carrying the caller's own `convex`-template session
 * JWT, so `requireAdmin` and every ownership check run exactly as they do for the
 * web app (the role is never trusted to the MCP layer). This module produces that
 * JWT.
 *
 * ## One session per user (NEO-1185)
 *
 * The Clerk SESSION is the only thing that lasts between calls. A hosted MCP
 * client may reconnect around nearly every tool call, so the session NeonBinder
 * opened for a user is also kept (`mcpSessions.ts`, through `McpSessionStore`)
 * and used again. Each call
 *
 *   1. uses the session id the client echoed in `Mcp-Session-Id`, if Clerk says
 *      it is ACTIVE and owned by the verified `subject` (an id belonging to
 *      anyone else, or to no one, is ignored, and so is one Clerk refuses to mint
 *      for). An echoed id is never stored, forgotten or revoked on the client's
 *      word: it could be the user's own browser session,
 *   2. otherwise uses the user's stored session, after the same owner and active
 *      check. One Clerk says is gone, or refuses to mint for, is forgotten; a
 *      refused one is also revoked (owner-checked, best effort),
 *   3. otherwise creates one (sign-in ticket -> Frontend API) and stores it,
 *   4. and mints the `convex` template JWT for it, fresh on every request.
 *
 * Creating a session is the expensive path (three upstream calls). It takes a
 * per-user budget of new sessions and the deployment-wide Clerk sign-in bucket
 * every caller shares (limits.ts, NEO-940): past either the call is refused, with
 * the wait, before Clerk is asked. Only one request creates at a time; the others
 * wait for it. A Clerk 429 on the read, the create or the mint is a wait too,
 * never a reason to create another session. A create that is refused leaves its
 * claim held for that wait, so the others don't sign in again at once. A store
 * that cannot answer means no session is made.
 *
 * ## The JWT
 *
 * Held in memory for the duration of one request. Never logged, never put in a
 * response, never written anywhere. Failures are tagged with a stage and a status
 * only, like machineAuth.ts.
 */

import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import {
  createSessionViaSignInToken,
  isDevelopmentInstance,
  mintConvexJwt,
  readOwnedSession,
  revokeSession,
} from "../lib/clerkMachine";
import type { McpConfig } from "./auth";
import { CLERK_SIGN_IN_WINDOW_MS, type SessionBudget, type SessionTake } from "./limits";

/** How often a request looks again while another one creates the user's session. */
const CLAIM_POLL_MS = 250;

/** How long it looks before it is refused, and the wait it is then told. */
const CLAIM_WAIT_MS = 5_000;

/** Stored sessions tried before giving up: each pass forgets a dead one or loses a store race. */
const MAX_PASSES = 3;

/** The wait for a Clerk 429 that names none: Clerk's sign-in window. */
const CLERK_DEFAULT_WAIT_SECONDS = CLERK_SIGN_IN_WINDOW_MS / 1000;

/** Where the user's session is kept (`mcpSessions.ts`). */
export type McpSessionStore = {
  claim: (userId: string) => Promise<
    | { kind: "have"; sessionId: string }
    | { kind: "create"; token: number }
    /** `retryAfterMs`: what is left of a refused create's hold. Absent: a creator is at work. */
    | { kind: "wait"; retryAfterMs?: number }
  >;
  /** `false`: the claim is no longer the caller's, so nothing was stored. */
  store: (userId: string, sessionId: string, claim: number) => Promise<boolean>;
  /** `holdMs`: the create was refused, so the claim stays held that long instead. */
  release: (userId: string, claim: number, holdMs?: number) => Promise<void>;
  forget: (userId: string, sessionId: string) => Promise<void>;
};

/** The production store: the internal functions of `mcpSessions.ts`. */
export function sessionStoreOf(ctx: Pick<ActionCtx, "runMutation">): McpSessionStore {
  return {
    claim: (userId) => ctx.runMutation(internal.mcpSessions.claim, { userId }),
    store: (userId, sessionId, claim) =>
      ctx.runMutation(internal.mcpSessions.store, { userId, sessionId, claim }),
    release: async (userId, claim, holdMs) => {
      await ctx.runMutation(internal.mcpSessions.release, {
        userId,
        claim,
        ...(holdMs !== undefined ? { holdMs } : {}),
      });
    },
    forget: async (userId, sessionId) => {
      await ctx.runMutation(internal.mcpSessions.forget, { userId, sessionId });
    },
  };
}

/** No store (tests of the server alone): nothing is reused, every open creates. */
const NO_STORE: McpSessionStore = {
  claim: async () => ({ kind: "create", token: 0 }),
  store: async () => true,
  release: async () => {},
  forget: async () => {},
};

/** How the session behind a request was come by. */
export type McpSessionFrom = "echoed" | "stored" | "created";

/**
 * What asked a refused request to wait: one of our budgets, Clerk, or another request's claim (still
 * creating, or held after it was refused).
 */
export type McpRefusalBudget = SessionBudget | "clerk" | "creating";

export type McpSession =
  | { ok: true; jwt: string; sessionId: string; from: McpSessionFrom }
  /** `refused`: the request is to wait. Absent: it failed. */
  | { ok: false; refused?: { budget: McpRefusalBudget; retryAfterSeconds: number } };

type McpSessionFailure = Extract<McpSession, { ok: false }>;

const FAILED: McpSessionFailure = { ok: false };

function refusal(budget: McpRefusalBudget, retryAfterSeconds: number): McpSessionFailure {
  return { ok: false, refused: { budget, retryAfterSeconds } };
}

/** The answer to a Clerk call that did not succeed: a 429 is a wait, anything else a failure. */
function clerkFailed(answer: { status?: number; retryAfterMs?: number }): McpSessionFailure {
  if (answer.status !== 429) return FAILED;
  return refusal(
    "clerk",
    answer.retryAfterMs === undefined
      ? CLERK_DEFAULT_WAIT_SECONDS
      : Math.max(1, Math.ceil(answer.retryAfterMs / 1000)),
  );
}

/** A mint Clerk refuses for this session (not "busy"): the session is no use. */
function isRefusalStatus(status: number | undefined): boolean {
  return status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429;
}

function logFailure(stage: string, status?: number, detail?: { errorCode?: string; retryAfterMs?: number }): void {
  console.warn(
    JSON.stringify({
      msg: "mcp_session_failed",
      stage,
      ...(status !== undefined ? { status } : {}),
      ...(detail?.errorCode !== undefined ? { errorCode: detail.errorCode } : {}),
      ...(detail?.retryAfterMs !== undefined ? { retryAfterMs: detail.retryAfterMs } : {}),
    }),
  );
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * A Convex JWT for `subject`: on `echoedSessionId` when `subject` owns it, else
 * on the user's stored session, else on a new one. `ok: false` with no `refused`
 * means Clerk or the store did not answer (the caller reports a tool failure, not
 * an auth failure: the credential was already verified).
 */
export async function openSession(
  config: McpConfig,
  subject: string,
  echoedSessionId: string | undefined,
  deps: {
    /** Absent = nothing is reused (tests). */
    store?: McpSessionStore;
    /** Takes one token of the new-session budgets (`takeMcpSession`). Absent = unlimited (tests). */
    takeSession?: () => Promise<SessionTake>;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<McpSession> {
  const store = deps.store ?? NO_STORE;
  const sleep = deps.sleep ?? defaultSleep;

  /** The STRICT read: only a plain "not there / not theirs / ended" is "gone". */
  const readOwned = (sessionId: string) =>
    readOwnedSession(config.secretKey, sessionId, subject, "session_lookup");

  const mint = async (sessionId: string, from: McpSessionFrom): Promise<McpSession> => {
    const minted = await mintConvexJwt(config.secretKey, sessionId);
    if (!minted.ok) {
      logFailure(minted.stage, minted.status, minted);
      return clerkFailed(minted);
    }
    return { ok: true, jwt: minted.jwt, sessionId, from };
  };

  /**
   * Opens and stores a new session under the claim `token`. `"lost"`: the store
   * was refused, and the session made here is ended again. The claim is given
   * back on every path that did not store, except a refusal with a wait, which
   * keeps it held for that wait (the mutation caps it).
   */
  const createUnderClaim = async (
    token: number,
  ): Promise<{ sessionId: string } | "lost" | McpSessionFailure> => {
    let stored = false;
    let holdMs: number | undefined;
    const holdFor = (failure: McpSessionFailure): McpSessionFailure => {
      if (failure.refused) holdMs = failure.refused.retryAfterSeconds * 1000;
      return failure;
    };
    try {
      // Only a session that must be CREATED costs a token; a reused one never does.
      if (deps.takeSession) {
        let take: SessionTake;
        try {
          take = await deps.takeSession();
        } catch {
          // The limiter is the guard: if it cannot answer, no session is made.
          logFailure("session_limiter");
          return FAILED;
        }
        if (!take.ok) return holdFor(refusal(take.budget, take.retryAfterSeconds));
      }
      const created = await createSessionViaSignInToken(
        config.secretKey,
        config.fapiOrigin,
        subject,
        logFailure,
        { devBrowserFirst: isDevelopmentInstance(config.secretKey) },
      );
      if (!created.ok) return holdFor(clerkFailed(created));
      console.log(JSON.stringify({ msg: "mcp_session_opened", subject }));

      const revokeOwn = async () => {
        const outcome = await revokeSession(config.secretKey, created.sessionId, subject);
        if (outcome.kind === "upstream") logFailure(outcome.stage, outcome.status);
      };
      try {
        stored = await store.store(subject, created.sessionId, token);
      } catch {
        logFailure("session_store");
        await revokeOwn();
        return FAILED;
      }
      if (!stored) {
        await revokeOwn();
        return "lost";
      }
      return { sessionId: created.sessionId };
    } finally {
      if (!stored) {
        try {
          await store.release(subject, token, holdMs);
        } catch {
          logFailure("session_release");
        }
      }
    }
  };

  if (echoedSessionId) {
    const owned = await readOwned(echoedSessionId);
    if (owned.kind === "upstream") {
      logFailure(owned.stage, owned.status, owned);
      return clerkFailed(owned);
    }
    if (owned.kind === "owned") {
      const minted = await mintConvexJwt(config.secretKey, echoedSessionId);
      if (minted.ok) return { ok: true, jwt: minted.jwt, sessionId: echoedSessionId, from: "echoed" };
      logFailure(minted.stage, minted.status, minted);
      // Refused: on to the user's own below. Nothing is done to the echoed id: it may be their browser
      // session. If it is also the stored one, the stored path forgets it.
      if (!isRefusalStatus(minted.status)) return clerkFailed(minted);
    }
  }

  let waited = 0;
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    let claim: Awaited<ReturnType<McpSessionStore["claim"]>>;
    try {
      claim = await store.claim(subject);
      while (claim.kind === "wait") {
        if (waited >= CLAIM_WAIT_MS || (claim.retryAfterMs ?? 0) > CLAIM_WAIT_MS - waited) {
          return refusal(
            "creating",
            claim.retryAfterMs === undefined
              ? CLAIM_WAIT_MS / 1000
              : Math.max(1, Math.ceil(claim.retryAfterMs / 1000)),
          );
        }
        await sleep(CLAIM_POLL_MS);
        waited += CLAIM_POLL_MS;
        claim = await store.claim(subject);
      }
    } catch {
      logFailure("session_store");
      return FAILED;
    }

    if (claim.kind === "have") {
      const owned = await readOwned(claim.sessionId);
      let mintRefused = false;
      if (owned.kind === "upstream") {
        logFailure(owned.stage, owned.status, owned);
        return clerkFailed(owned);
      }
      if (owned.kind === "owned") {
        const minted = await mintConvexJwt(config.secretKey, claim.sessionId);
        if (minted.ok) return { ok: true, jwt: minted.jwt, sessionId: claim.sessionId, from: "stored" };
        logFailure(minted.stage, minted.status, minted);
        if (!isRefusalStatus(minted.status)) return clerkFailed(minted);
        mintRefused = true;
      }
      // Ended, not theirs, or refused: forget it, then go round for another.
      try {
        await store.forget(subject, claim.sessionId);
      } catch {
        logFailure("session_store");
        return FAILED;
      }
      // Only a refused one may still be active: end it, as far as Clerk will let us.
      if (mintRefused) {
        const outcome = await revokeSession(config.secretKey, claim.sessionId, subject);
        if (outcome.kind === "upstream") logFailure(outcome.stage, outcome.status);
      }
      continue;
    }

    const made = await createUnderClaim(claim.token);
    if (made === "lost") continue;
    return "sessionId" in made ? mint(made.sessionId, "created") : made;
  }
  logFailure("session_raced");
  return FAILED;
}
