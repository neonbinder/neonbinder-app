/**
 * Machine auth: trade a Clerk API key for a real Clerk session JWT (NEO-172).
 *
 * A headless client — the streaming scanner CLI, a cron box, a developer's
 * script — has no browser and cannot complete an interactive Clerk sign-in. It
 * needs to call the same Convex functions a signed-in user calls, as that user,
 * without anything in this codebase inventing a second notion of identity.
 *
 * ## The shape of the answer
 *
 * This endpoint mints NOTHING of its own. It presents the client's API key to
 * Clerk, and if Clerk vouches for it, asks Clerk for a session token from the
 * `convex` JWT template — the exact same template the browser SDK uses. What
 * comes back is an ordinary Clerk session JWT, so:
 *
 *   - `ctx.auth.getUserIdentity()` validates it through convex/auth.config.ts
 *     with no change whatsoever, because there is nothing special about it;
 *   - `identity.subject` is the real `user_…` id, so `getCurrentUserId` and
 *     every ownership check built on it work unmodified;
 *   - nothing downstream can tell — or needs to tell — a machine caller from a
 *     browser caller.
 *
 * That is the whole design goal. A bespoke token format, a shared bearer
 * secret, or a second identity table would each have required every
 * authorization check in the codebase to learn about a second kind of caller,
 * and the failure mode of getting that wrong is silent cross-user access.
 *
 * ## Trust model
 *
 *  - **The API key is the per-client credential.** It is created and stored by
 *    Clerk, scoped to one user, and revocable from the Clerk dashboard without
 *    a deploy. We never store it, never hash it, never see it again after the
 *    exchange — Clerk is the authority on whether it is still good.
 *  - **`CLERK_SECRET_KEY` lives only in Convex env**, never in a client, never
 *    in the repo, never in a browser bundle. It is what authorizes the three
 *    calls below. A client that could reach it would not need this endpoint.
 *  - **Revocation takes effect within one token lifetime.** Revoking a key
 *    stops the NEXT exchange immediately; a JWT already minted stays valid
 *    until it expires, exactly as a browser session token would. Anything
 *    stronger would mean checking the key on every request, which is precisely
 *    the per-request upstream dependency this exchange exists to avoid. If a
 *    key is ever believed compromised, revoke it AND revoke the user's sessions
 *    in the Clerk dashboard — the second step is what kills the outstanding
 *    tokens.
 *  - **No rate limiting in v1, beyond Clerk's own.** Deliberate, not an
 *    oversight. The exchange is ~3 upstream calls with no database writes, an
 *    attacker without a valid key cannot get past the first one, and Clerk
 *    rate-limits `/api_keys/verify` on its side — so a flood costs us upstream
 *    calls, not data. The structured log line below is the abuse signal: a
 *    burst of `machine_token_exchange_failed` at stage `verify` is what a
 *    guessing attack looks like, and it is what an alert should watch. Revisit
 *    if this endpoint ever grows a side effect.
 *
 * ## What is deliberately NOT touched
 *
 * `verifyClerkToken` and `getClerkUserIdFromToken` in convex/auth.ts are dead
 * code and STAY dead. They verify an inbound JWT with `@clerk/backend`, which is
 * a different job from this one: this endpoint never inspects a JWT, it asks
 * Clerk to issue one. Wiring them in here would create a second, hand-rolled
 * token-validation path alongside the one Convex already performs from
 * auth.config.ts — two places to keep correct, with the weaker one reachable
 * over HTTP. convex/auth.ts and convex/auth.config.ts are unmodified by NEO-172.
 *
 * ## Why creating a session takes three calls instead of one
 *
 * The obvious implementation is `POST /sessions` with the user id. It is one
 * call, it returns a session, and it does not work: Clerk documents that
 * endpoint as **"intended only for use in testing, and is not available for
 * production instances"** (bapi spec 2026-05-12, `createSession`). It succeeds
 * on a development instance and is refused on a production one — the worst
 * possible shape for a bug, because every test and every staging run passes and
 * the failure arrives on release day.
 *
 * Clerk's documented programmatic path is a **sign-in token redeemed as a
 * ticket**, which is what `createSessionViaSignInToken` below does:
 *
 *   1. `POST /sign_in_tokens` (Backend API, our secret key) mints a short-lived
 *      one-time ticket for the user. This is a backend-authorized statement that
 *      the bearer may sign in as `subject`, and nothing more — it is not a
 *      session and cannot be used as one.
 *   2. `POST {FAPI}/v1/client/sign_ins` (Frontend API, NO secret) redeems that
 *      ticket with `strategy=ticket`. This is the call a browser would make, and
 *      it is what actually creates the session; its response carries
 *      `created_session_id`.
 *   3. `POST /sessions/{sid}/tokens/convex` (Backend API again) mints the JWT.
 *      That endpoint carries no testing restriction — only session CREATION was
 *      ever restricted — so this step is unchanged from the original design.
 *
 * Step 2 is the only Frontend API call in this file, and it is the reason the
 * session cache matters beyond saving a round trip: a client that holds onto its
 * `sessionId` performs this dance ONCE and then reuses the session until it
 * expires. That keeps the FAPI hop — the one call that looks like a browser and
 * is therefore the one most exposed to bot protection — on the rare path rather
 * than on every exchange.
 *
 * ### The dev-browser branch
 *
 * Development instances (`*.accounts.dev`) can refuse a FAPI sign-in that
 * arrives without a dev-browser context. When the refusal says so, we fetch one
 * from `POST {FAPI}/v1/dev_browser` and retry once with `__clerk_db_jwt`. That
 * endpoint does not exist on production instances, so the branch is gated on
 * what the error actually SAYS rather than on the hostname — a hostname guess
 * would either call a 404 route in production or miss a custom dev domain.
 */


import { httpAction } from "./_generated/server";
import {
  MAX_PRESENTED_KEY_CHARS,
  createSessionViaSignInToken,
  frontendApiOrigin,
  lookupOwnedSession,
  mintConvexJwt,
  readJson,
  stringField,
  verifyApiKey,
} from "./lib/clerkMachine";

// The Clerk-facing helpers (verify, session reuse, sign-in ticket, mint) moved
// to convex/lib/clerkMachine.ts in NEO-928 so the MCP server (convex/mcp/) runs
// the same code. Behaviour here is unchanged; the comments above still describe
// why each step is the way it is.

// ---------------------------------------------------------------------------
// Responses — constant shapes, no exceptions
// ---------------------------------------------------------------------------
//
// Exactly three bodies leave this endpoint on failure, and each is a fixed
// string. That is the anti-oracle property, and it is worth stating why it has
// to be this absolute: a caller holding a candidate key learns something from
// ANY difference between "no such key", "revoked key", "expired key", "org-
// scoped key" and "valid key belonging to someone else". Distinct messages, or
// even distinct status codes, turn this endpoint into a way to enumerate and
// classify keys. So every rejection in the credential path returns the same
// bytes with the same status, and the diagnostic detail goes to the log, which
// only operators can read.
//
// The two non-401 statuses are NOT part of that concern and are deliberately
// different, because they say nothing about the key: 503 means this deployment
// is not configured for machine auth at all, and 502 means Clerk did not
// answer. Both are the same for every caller and every key.

const UNAUTHORIZED_BODY = '{"error":"invalid machine key"}';
const UPSTREAM_BODY = '{"error":"auth upstream unavailable"}';
const UNCONFIGURED_BODY = '{"error":"machine auth is not configured"}';

function constantResponse(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: {
      "content-type": "application/json",
      // A minted token must never be cached by anything between us and the
      // client; the error responses carry the same header so the whole endpoint
      // has one caching story rather than two.
      "cache-control": "no-store",
    },
  });
}

/** Every credential-path rejection, without exception. */
function unauthorized(): Response {
  return constantResponse(401, UNAUTHORIZED_BODY);
}

/** Clerk was unreachable, slow, or answered in a way we cannot act on. */
function upstreamUnavailable(): Response {
  return constantResponse(502, UPSTREAM_BODY);
}

/** CLERK_SECRET_KEY is not set on this deployment. */
function notConfigured(): Response {
  return constantResponse(503, UNCONFIGURED_BODY);
}

// ---------------------------------------------------------------------------
// Logging — status codes and public ids only
// ---------------------------------------------------------------------------
//
// NOTHING secret is ever passed to these. Not the presented key, not the minted
// JWT, not a Clerk response body. Clerk error bodies in particular are excluded
// on purpose: they are another service's text, they can carry request context we
// have no reason to retain, and a log line is the easiest place for a secret to
// end up somewhere it is not protected. What is logged is what an operator can
// act on — which stage failed, the HTTP status, and the key's PUBLIC id
// (`ak_…`, the identifier Clerk shows in its dashboard, not the secret).

/** The one success line. `keyId` is the public `ak_…` id, never the secret. */
function logExchange(keyId: string, subject: string, reusedSession: boolean): void {
  console.log(
    JSON.stringify({
      msg: "machine_token_exchange",
      keyId,
      subject,
      reusedSession,
    }),
  );
}

/**
 * The failure line. `stage` is the low-cardinality tag to group and alert on
 * (`verify`, `create_session`, `mint`, …) and `status` is the upstream HTTP
 * status when there was one — the same discipline `classifyAdapterError`
 * enforces for adapter telemetry: group on the tag, never on a message.
 *
 * `keyId` is present only once verification has succeeded, which is precisely
 * when we have a public id to name. A failure at `verify` has no key to
 * identify, and inventing one from the presented secret is the mistake this
 * whole file is arranged to avoid.
 */
function logFailure(stage: string, status?: number, keyId?: string): void {
  console.warn(
    JSON.stringify({
      msg: "machine_token_exchange_failed",
      stage,
      ...(status !== undefined ? { status } : {}),
      ...(keyId !== undefined ? { keyId } : {}),
    }),
  );
}

// ---------------------------------------------------------------------------
// Request parsing
// ---------------------------------------------------------------------------

/**
 * Pull the presented key and the optional session id out of the request.
 *
 * Two ways to present the key — a JSON body field and an `Authorization: Bearer`
 * header — because headless clients differ in which is natural: a `curl` script
 * reaches for the header, an SDK reaches for the body. **The body wins** when
 * both are present, which is an arbitrary but fixed rule; what matters is that
 * it IS fixed, so a client that accidentally sends two different keys gets a
 * deterministic answer rather than one that depends on our parsing order.
 *
 * A malformed body is treated as an absent one rather than a 400: a request
 * with no usable key is a request with a bad credential, and it gets the same
 * 401 as every other bad credential. A distinct "malformed JSON" status would
 * be one more bit of feedback for someone probing the endpoint.
 */
async function readCredentials(
  request: Request,
): Promise<{ key?: string; sessionId?: string }> {
  const header = request.headers.get("authorization") ?? "";
  const bearer = /^Bearer\s+(.+)$/i.exec(header.trim())?.[1]?.trim();

  // `readJson` swallows an absent, truncated or non-JSON body into null, so
  // there is nothing further to guard against here.
  const body = await readJson(request);

  const bodyKey = body ? stringField(body, "key") : undefined;
  const sessionId = body ? stringField(body, "sessionId") : undefined;

  return {
    key: bodyKey ?? (bearer && bearer.length > 0 ? bearer : undefined),
    sessionId,
  };
}


// ---------------------------------------------------------------------------
// The exchange
// ---------------------------------------------------------------------------

/**
 * `POST /machine/token` — see the module comment for the trust model.
 *
 * Request:  `{ "key": "ak_…", "sessionId": "sess_…" }` (sessionId optional;
 *           the key may instead be sent as `Authorization: Bearer ak_…`).
 * Response: `200 { "token": "<session JWT>", "sessionId": "sess_…" }`.
 *
 * Only the VERIFY step can produce a 401. Once Clerk has vouched for the key,
 * the caller's credential is known good, and a later failure to create a session
 * or mint a token is an upstream problem — reporting it as 401 would send a
 * client with a perfectly valid key off to regenerate it. Everything after
 * verify therefore fails as 502.
 *
 * A key that carries SCOPES is refused here with the same constant 401
 * (NEO-928): a scoped key is a narrowed credential for the MCP server, and this
 * endpoint hands back a full-user session JWT, which would widen it.
 */
export const exchangeMachineToken = httpAction(async (_ctx, request) => {
  // Fail closed. A deployment without the secret cannot authenticate anything,
  // and 503 says "not here, not now" rather than "your key is bad".
  const secretKey = process.env.CLERK_SECRET_KEY;
  if (!secretKey) {
    logFailure("unconfigured");
    return notConfigured();
  }

  // Checked HERE rather than at the point of use: a deployment missing it would
  // otherwise serve every session-reuse request and fail only when a session
  // eventually expired. Already set on dev and prod (auth.config.ts reads it).
  const frontendApiUrl = process.env.CLERK_FRONTEND_API_URL;
  if (!frontendApiUrl) {
    logFailure("unconfigured_fapi");
    return notConfigured();
  }
  // Parsed and validated ONCE, up front. The stage is distinct from
  // `unconfigured_fapi` so an operator can tell "you did not set it" from "what
  // you set is not an https origin"; the value itself is never logged.
  const fapiOrigin = frontendApiOrigin(frontendApiUrl);
  if (!fapiOrigin) {
    logFailure("unconfigured_fapi_invalid");
    return notConfigured();
  }

  const { key, sessionId } = await readCredentials(request);
  // Length checked HERE, before the key is put in an outbound request body that
  // carries our secret key — see MAX_PRESENTED_KEY_CHARS.
  if (!key || key.length > MAX_PRESENTED_KEY_CHARS) {
    logFailure(key ? "key_too_long" : "missing_key");
    return unauthorized();
  }

  // ---- 1. Verify the presented key ---------------------------------------
  const verified = await verifyApiKey(secretKey, key);
  if (!verified.ok) {
    logFailure(verified.stage, verified.status, verified.keyId);
    return verified.upstream ? upstreamUnavailable() : unauthorized();
  }
  const { subject, keyId } = verified;

  // ---- 1b. A scoped key does not exchange --------------------------------
  if (verified.scopes.length > 0) {
    logFailure("verify_scoped", undefined, keyId);
    return unauthorized();
  }

  // ---- 2. Reuse the caller's session when they own it ---------------------
  //
  // The ownership check is load-bearing (see lookupOwnedSession): the mint
  // endpoint will issue a token for ANY session id, so an unchecked
  // client-supplied `sessionId` would make this endpoint a token oracle.
  const owned = await lookupOwnedSession(secretKey, sessionId, subject);
  if (owned.kind === "upstream") {
    logFailure(owned.stage, owned.status, keyId);
    return upstreamUnavailable();
  }
  let resolvedSessionId: string | undefined =
    owned.kind === "reuse" ? sessionId : undefined;
  const reusedSession = resolvedSessionId !== undefined;

  // ---- 3. Otherwise create one -------------------------------------------
  //
  // Sign-in ticket -> Frontend API redemption, NOT `POST /sessions`: that
  // endpoint is testing-only and is refused on production instances. Every
  // failure is logged with its stage and is always a 502 — the key was verified
  // above, so nothing in here can be the caller's credential.
  if (!resolvedSessionId) {
    const createdSessionId = await createSessionViaSignInToken(
      secretKey,
      fapiOrigin,
      subject,
      (stage, status) => logFailure(stage, status, keyId),
    );
    if (!createdSessionId) return upstreamUnavailable();
    resolvedSessionId = createdSessionId;
  }

  // ---- 4. Mint the session JWT from the convex template -------------------
  const minted = await mintConvexJwt(secretKey, resolvedSessionId);
  if (!minted.ok) {
    logFailure(minted.stage, minted.status, keyId);
    return upstreamUnavailable();
  }

  logExchange(keyId, subject, reusedSession);

  return new Response(
    JSON.stringify({ token: minted.jwt, sessionId: resolvedSessionId }),
    {
      status: 200,
      headers: {
        "content-type": "application/json",
        // A bearer token must not sit in any shared cache.
        "cache-control": "no-store",
      },
    },
  );
});
