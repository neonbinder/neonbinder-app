/**
 * The Convex session an MCP call runs under (NEO-928).
 *
 * A tool does not get its own database access. It calls a PUBLIC Convex function
 * through a loopback client carrying the caller's own `convex`-template session
 * JWT, so `requireAdmin` and every ownership check run exactly as they do for the
 * web app (the role is never trusted to the MCP layer). This module produces that
 * JWT.
 *
 * ## Nothing is stored
 *
 * There is no token table and no cache. The Clerk SESSION is the only thing that
 * lasts between calls, and its id travels in the `Mcp-Session-Id` header: the
 * server hands it back on a response, the client echoes it on the next request,
 * and each call
 *
 *   1. checks the echoed id against Clerk — it must be an ACTIVE session whose
 *      owner is the verified `subject` (lookupOwnedSession; an id belonging to
 *      anyone else, or to no one, is ignored and a fresh session is created, the
 *      same rule `/machine/token` applies),
 *   2. otherwise creates one (sign-in ticket -> Frontend API),
 *   3. mints the `convex` template JWT for it.
 *
 * Creating a session is the expensive path (three upstream calls), which is why a
 * client that echoes the id matters; a client that never does still works, at
 * that cost per tool call, up to a per-user budget of new sessions and the
 * deployment-wide Clerk sign-in bucket every caller shares (limits.ts, NEO-940):
 * past either the call is refused, with the wait, before Clerk is asked. A Clerk
 * 429 on the sign-in comes back the same way, with Clerk's own Retry-After.
 *
 * ## The JWT
 *
 * Held in memory for the duration of one request. Never logged, never put in a
 * response, never written anywhere. Failures are tagged with a stage and a status
 * only, like machineAuth.ts.
 */

import {
  createSessionViaSignInToken,
  isDevelopmentInstance,
  lookupOwnedSession,
  mintConvexJwt,
} from "../lib/clerkMachine";
import type { McpConfig } from "./auth";
import type { Take } from "./limits";

export type McpSession =
  | { ok: true; jwt: string; sessionId: string }
  /** `retryAfterSeconds`: refused by the session budget, with no Clerk call made to create one. */
  | { ok: false; retryAfterSeconds?: number };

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

/**
 * A Convex JWT for `subject`, reusing `echoedSessionId` when `subject` owns it.
 * `ok: false` means Clerk did not answer (the caller reports a tool failure, not
 * an auth failure: the credential was already verified).
 */
export async function openSession(
  config: McpConfig,
  subject: string,
  echoedSessionId: string | undefined,
  /** Takes one token of the per-user new-session budget and the shared Clerk sign-in bucket. Absent = unlimited (tests). */
  takeSession?: () => Promise<Take>,
): Promise<McpSession> {
  const owned = await lookupOwnedSession(config.secretKey, echoedSessionId, subject);
  if (owned.kind === "upstream") {
    logFailure(owned.stage, owned.status);
    return { ok: false };
  }

  let sessionId: string | null =
    owned.kind === "reuse" && echoedSessionId ? echoedSessionId : null;
  if (!sessionId) {
    // Only a session that must be CREATED costs a token; a reused one never does.
    if (takeSession) {
      let take: Take;
      try {
        take = await takeSession();
      } catch {
        // The limiter is the guard: if it cannot answer, no session is made.
        logFailure("session_limiter");
        return { ok: false };
      }
      if (!take.ok) return { ok: false, retryAfterSeconds: take.retryAfterSeconds };
    }
    const created = await createSessionViaSignInToken(
      config.secretKey,
      config.fapiOrigin,
      subject,
      logFailure,
      { devBrowserFirst: isDevelopmentInstance(config.secretKey) },
    );
    if (!created.ok) {
      // Clerk said wait (429): the client is told when, as it is for the budgets above.
      return created.status === 429
        ? { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((created.retryAfterMs ?? 0) / 1000)) }
        : { ok: false };
    }
    sessionId = created.sessionId;
  }

  const minted = await mintConvexJwt(config.secretKey, sessionId);
  if (!minted.ok) {
    logFailure(minted.stage, minted.status);
    return { ok: false };
  }
  return { ok: true, jwt: minted.jwt, sessionId };
}
