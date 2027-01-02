/**
 * The Clerk calls a headless caller needs (NEO-172, lifted out for NEO-928).
 *
 * `convex/machineAuth.ts` (`POST /machine/token`) and the MCP server
 * (`convex/mcp/`) both turn a credential Clerk has vouched for into a genuine
 * Clerk session JWT from the `convex` template. The Clerk-facing steps are the
 * same, so they live here once:
 *
 *   - verify an API key                      (`verifyApiKey`)
 *   - reuse a session the caller owns         (`lookupOwnedSession`)
 *   - create one: ticket -> Frontend API      (`createSessionViaSignInToken`)
 *   - mint the template JWT                   (`mintConvexJwt`)
 *
 * The WHY of each step (why three calls instead of `POST /sessions`, why the
 * ownership check is load-bearing, why 429 is not a credential failure, why an
 * over-length key never reaches Clerk) is written down in the module comment of
 * `convex/machineAuth.ts`, which is unchanged in behaviour by this move. Read it
 * before changing anything here.
 *
 * Two rules every function in this file keeps:
 *
 *  - NOTHING secret is logged or returned beyond what the caller needs. Failures
 *    come back as `{ stage, status? }` tags (low-cardinality, safe to log); the
 *    caller decides which log line and which response they become. The one
 *    place this file reports a failure itself is `createSessionViaSignInToken`,
 *    through an `onFailure` callback the caller supplies.
 *  - Failures are values, not throws. A caller maps them onto its own constant
 *    responses (machineAuth: 401/502/503; the MCP: a JSON-RPC-free 401/502/503).
 */

import { isAdminRole } from "../../lib/auth/roles";
import { parseRetryAfterMs } from "./clerkWait";

/** Clerk Backend API root. Every call below is `${CLERK_API_BASE}${path}`. */
export const CLERK_API_BASE = "https://api.clerk.com/v1";

/**
 * The JWT template to mint from — the SAME one the browser SDK uses, which is
 * what makes the resulting token indistinguishable from a browser session's.
 * Must match `applicationID` in convex/auth.config.ts (`aud: "convex"`).
 */
export const CONVEX_JWT_TEMPLATE = "convex";

/**
 * Subjects we will mint for. Clerk API keys can be scoped to a user, an
 * organization or a machine (`^(user|org|mch)_\w{27}$` in the spec's api_key
 * object); only a user subject has a Convex identity to act as. An org- or
 * machine-scoped key is a perfectly valid key that simply has no user behind it.
 *
 * Deliberately the same shape as `CLERK_USER_ID_RE` in
 * convex/lib/placeholderObjects.ts rather than the spec's stricter 27-character
 * form: this repo's existing rule is what every ownership check downstream
 * already assumes.
 */
export const MACHINE_SUBJECT_RE = /^user_[A-Za-z0-9]+$/;

/**
 * Session ids we will look up. `sessionId` is the one client-supplied value
 * that gets interpolated into an upstream URL PATH, so it is shape-checked and
 * length-bounded before it goes anywhere near one. A malformed id is not a
 * credential failure: it is ignored and the caller falls through to creating a
 * session, exactly as a missing one does.
 */
export const SESSION_ID_RE = /^sess_[A-Za-z0-9]{1,120}$/;

/**
 * Longest presented key we will forward to Clerk. An outbound amplification
 * bound: everything before the verify call is unauthenticated, and the bytes go
 * into a request that carries our secret key. See machineAuth.ts.
 */
export const MAX_PRESENTED_KEY_CHARS = 512;

/**
 * Verify-stage statuses that mean "ask again later", not "your key is bad"
 * (429 is contention an attacker can induce; 408 means Clerk never saw a whole
 * request). 5xx is handled alongside these.
 */
export const VERIFY_TRANSIENT_STATUSES = new Set([408, 429]);

/** Per-call upstream timeout. A stall becomes a prompt, retryable failure. */
export const CLERK_TIMEOUT_MS = 10_000;

/** Lifetime of the sign-in ticket, in seconds. Redeemed by the very next call. */
export const SIGN_IN_TOKEN_TTL_SECONDS = 60;

// ---------------------------------------------------------------------------
// Parsing helpers
// ---------------------------------------------------------------------------

/**
 * One Clerk Backend API call. Returns the raw `Response` so each caller can
 * decide what its own statuses mean; throws only when there is no status at all
 * (connection failure, DNS, timeout) and then only with the error's NAME — the
 * message can carry the request URL, and a log line is not where we want to
 * discover a URL was one day built with a credential in it.
 */
export async function clerkFetch(
  secretKey: string,
  path: string,
  init: { method: "GET" | "POST"; body?: unknown },
): Promise<Response> {
  try {
    return await fetch(`${CLERK_API_BASE}${path}`, {
      method: init.method,
      headers: {
        authorization: `Bearer ${secretKey}`,
        "content-type": "application/json",
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: AbortSignal.timeout(CLERK_TIMEOUT_MS),
    });
  } catch (err) {
    throw new Error(err instanceof Error ? err.name : "fetch_failed");
  }
}

/**
 * Parse a JSON body into a plain object, or null. Never throws. Typed
 * structurally so the same parser handles the INBOUND request and an upstream
 * reply (absent, truncated and not-JSON all become `null`).
 */
export async function readJson(
  source: { json: () => Promise<unknown> },
): Promise<Record<string, unknown> | null> {
  try {
    const parsed = await source.json();
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** A string field, or undefined for anything else (including null). */
export function stringField(
  body: Record<string, unknown>,
  name: string,
): string | undefined {
  const value = body[name];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * A string field, looked for at the top level and then one level down under
 * `response`. The Frontend API sometimes wraps its payload in a
 * `{ client, response }` envelope and sometimes returns it flat.
 */
export function envelopeField(
  body: Record<string, unknown> | null,
  name: string,
): string | undefined {
  if (!body) return undefined;
  const direct = stringField(body, name);
  if (direct) return direct;
  const nested = body.response;
  return nested && typeof nested === "object"
    ? stringField(nested as Record<string, unknown>, name)
    : undefined;
}

/**
 * Normalise `CLERK_FRONTEND_API_URL` into a scheme-qualified origin with no
 * trailing slash, or null for anything unusable (empty, not a URL, explicit
 * `http://`, empty host). The sign-in ticket is a bearer credential that travels
 * in the request body; cleartext is never acceptable and is refused rather than
 * upgraded. `URL.origin` drops any path, query or fragment.
 */
export function frontendApiOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.hostname.length === 0) return null;
  return parsed.origin;
}

/**
 * One Frontend API call. Deliberately carries NO `Authorization` header: the
 * Frontend API is the public, browser-facing surface, authorized by the ticket
 * in the body, and our secret key has no business on it. Form-encoded because
 * that is what the sign-in endpoint expects.
 */
async function fapiPost(
  origin: string,
  path: string,
  opts: { form?: Record<string, string>; query?: Record<string, string> } = {},
): Promise<Response> {
  try {
    const url = new URL(`${origin}${path}`);
    for (const [name, value] of Object.entries(opts.query ?? {})) {
      url.searchParams.set(name, value);
    }
    return await fetch(url.toString(), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      ...(opts.form ? { body: new URLSearchParams(opts.form).toString() } : {}),
      signal: AbortSignal.timeout(CLERK_TIMEOUT_MS),
    });
  } catch (err) {
    // Name only: the dev-browser retry puts a token in the query string.
    throw new Error(err instanceof Error ? err.name : "fetch_failed");
  }
}

/**
 * Does this Frontend API error mean "you need a dev-browser context"? Matched on
 * what the error SAYS, not on whether the host ends in `.accounts.dev`.
 */
const DEV_BROWSER_HINT_RE = /dev[\s_-]?browser/i;

function indicatesDevBrowserRequired(
  body: Record<string, unknown> | null,
): boolean {
  if (!body || !Array.isArray(body.errors)) return false;
  return body.errors.some((entry) => {
    if (!entry || typeof entry !== "object") return false;
    const record = entry as Record<string, unknown>;
    const code = typeof record.code === "string" ? record.code : "";
    const message = typeof record.message === "string" ? record.message : "";
    return DEV_BROWSER_HINT_RE.test(code) || DEV_BROWSER_HINT_RE.test(message);
  });
}

// ---------------------------------------------------------------------------
// 1. Verify an API key
// ---------------------------------------------------------------------------

/** A verified API key. `scopes` is `[]` for an unscoped key. */
export type VerifiedApiKey = {
  keyId: string;
  subject: string;
  scopes: string[];
};

/**
 * Why a key was not accepted. `stage` is the log tag machineAuth has always
 * used (`verify_unreachable`, `verify`, `verify_unparseable`, `verify_revoked`,
 * `verify_subject`); `upstream` says whether the caller should see "Clerk is
 * unavailable" (retry) or "not authorised" (do not).
 */
export type ApiKeyFailure = {
  ok: false;
  upstream: boolean;
  stage: string;
  status?: number;
  keyId?: string;
};

/**
 * Present `key` to Clerk's `POST /api_keys/verify`.
 *
 * The caller has already length-checked `key` (MAX_PRESENTED_KEY_CHARS) before
 * calling, so an oversize key never becomes an outbound body here. A key that
 * Clerk calls good but that is revoked, expired, or belongs to an org or machine
 * is a failure, never a success: the checks test for the POSITIVE value so a
 * missing or wrongly-typed field cannot read as "still good".
 */
export async function verifyApiKey(
  secretKey: string,
  key: string,
): Promise<({ ok: true } & VerifiedApiKey) | ApiKeyFailure> {
  let response: Response;
  try {
    response = await clerkFetch(secretKey, "/api_keys/verify", {
      method: "POST",
      body: { secret: key },
    });
  } catch {
    return { ok: false, upstream: true, stage: "verify_unreachable" };
  }

  if (response.status >= 500 || VERIFY_TRANSIENT_STATUSES.has(response.status)) {
    // Clerk is broken or busy, not the key.
    return { ok: false, upstream: true, stage: "verify", status: response.status };
  }
  if (response.status !== 200) {
    // Every remaining 4xx collapses to one answer.
    return { ok: false, upstream: false, stage: "verify", status: response.status };
  }

  const apiKey = await readJson(response);
  if (!apiKey) {
    return {
      ok: false,
      upstream: true,
      stage: "verify_unparseable",
      status: response.status,
    };
  }

  if (apiKey.revoked === true || apiKey.expired === true) {
    return {
      ok: false,
      upstream: false,
      stage: "verify_revoked",
      status: response.status,
    };
  }

  const subject = stringField(apiKey, "subject");
  const keyId = stringField(apiKey, "id") ?? "unknown";
  if (!subject || !MACHINE_SUBJECT_RE.test(subject)) {
    // An org- or machine-scoped key: valid, but with no user to act as.
    return {
      ok: false,
      upstream: false,
      stage: "verify_subject",
      status: response.status,
      keyId,
    };
  }

  // Clerk's api_key object carries `scopes: string[]`. Anything else (absent,
  // wrongly typed) is read as "no scopes", i.e. an unscoped key; only string
  // entries survive so a malformed value cannot widen into a scope.
  const scopes = Array.isArray(apiKey.scopes)
    ? apiKey.scopes.filter((s): s is string => typeof s === "string")
    : [];

  return { ok: true, keyId, subject, scopes };
}

// ---------------------------------------------------------------------------
// 2. Reuse a session the caller owns
// ---------------------------------------------------------------------------

/**
 * Is `sessionId` an ACTIVE session owned by `subject`?
 *
 *  - `"reuse"` — yes: mint against it.
 *  - `"none"`  — no (malformed, 404, someone else's, inactive): the caller
 *    creates a session instead, without a distinct answer to its own caller.
 *  - `"upstream"` — Clerk did not answer; the caller fails as upstream rather
 *    than quietly creating a session while Clerk is misbehaving.
 *
 * The ownership check is load-bearing: the mint endpoint issues a token for ANY
 * session id it is handed, with no reference to the credential just verified, so
 * an unchecked client-supplied id would make this a token oracle. BOTH `owner ===
 * subject` and `status === "active"` are required.
 */
export async function lookupOwnedSession(
  secretKey: string,
  sessionId: string | undefined,
  subject: string,
): Promise<
  | { kind: "reuse" }
  | { kind: "none" }
  | { kind: "upstream"; stage: string; status?: number }
> {
  if (!sessionId || !SESSION_ID_RE.test(sessionId)) return { kind: "none" };

  let response: Response;
  try {
    response = await clerkFetch(secretKey, `/sessions/${sessionId}`, {
      method: "GET",
    });
  } catch {
    return { kind: "upstream", stage: "session_unreachable" };
  }
  if (response.status >= 500) {
    return { kind: "upstream", stage: "session_lookup", status: response.status };
  }
  if (response.status === 200) {
    const session = await readJson(response);
    const owner = session ? stringField(session, "user_id") : undefined;
    const status = session ? stringField(session, "status") : undefined;
    if (owner === subject && status === "active") return { kind: "reuse" };
  }
  return { kind: "none" };
}

// ---------------------------------------------------------------------------
// 3. Create a session (sign-in ticket -> Frontend API)
// ---------------------------------------------------------------------------

/** What a Clerk 429 said, safe to log: its error code (a short snake_case tag) and `Retry-After`. */
export type ClerkFailureDetail = { errorCode?: string; retryAfterMs?: number };

/** `Retry-After` of a response, as milliseconds. */
export function retryAfterOf(response: Response): number | undefined {
  return parseRetryAfterMs(response.headers?.get?.("retry-after"));
}

/** The first error's `code` from a Clerk error body, only when it is a short tag (never free text). */
function errorCodeOf(body: Record<string, unknown> | null): string | undefined {
  if (!body || !Array.isArray(body.errors)) return undefined;
  const first = body.errors[0];
  if (!first || typeof first !== "object") return undefined;
  const code = (first as Record<string, unknown>).code;
  return typeof code === "string" && /^[a-z0-9_]{1,64}$/.test(code) ? code : undefined;
}

/**
 * Is this a development instance? Clerk's own convention: a development secret key starts `sk_test_`,
 * a production one `sk_live_`. Used only to decide whether to ask for the dev-browser token first.
 */
export function isDevelopmentInstance(secretKey: string): boolean {
  return secretKey.startsWith("sk_test_");
}

export type CreateSessionResult =
  | { ok: true; sessionId: string }
  | {
      ok: false;
      stage: string;
      status?: number;
      /** Set on a Clerk 429: when Clerk said to try again (undefined: it did not say). */
      retryAfterMs?: number;
    };

/**
 * Create a session for `subject` and return its id, or the failing stage. Three calls, not
 * `POST /sessions` (testing-only on production instances). Each failure reports its own stage through
 * `onFailure` first; nothing secret crosses this function's boundary (the ticket is created, redeemed
 * and discarded inside it).
 *
 * `devBrowserFirst` (NEO-940, a development instance): the dev-browser token is obtained BEFORE the
 * sign-in, so one create is one Create SignIn call instead of two (the first one is refused with "dev
 * browser required", and Clerk counts it). If that call fails the sign-in is made without it and the
 * error-gated retry below still applies, so nothing that worked before stops working.
 *
 * A 429 from the Frontend API's sign-in comes back with `status: 429` and Clerk's `Retry-After` as
 * `retryAfterMs`: the caller waits, it does not fail.
 */
export async function createSessionViaSignInToken(
  secretKey: string,
  fapiOrigin: string,
  subject: string,
  onFailure: (stage: string, status?: number, detail?: ClerkFailureDetail) => void,
  options: { devBrowserFirst?: boolean } = {},
): Promise<CreateSessionResult> {
  const fail = (
    stage: string,
    status?: number,
    detail: ClerkFailureDetail = {},
  ): CreateSessionResult => {
    if (status === 429) onFailure(stage, status, detail);
    else onFailure(stage, status);
    return {
      ok: false,
      stage,
      ...(status !== undefined ? { status } : {}),
      ...(status === 429 && detail.retryAfterMs !== undefined ? { retryAfterMs: detail.retryAfterMs } : {}),
    };
  };

  // ---- 1. Mint a one-time sign-in ticket (Backend API) --------------------
  let ticketResponse: Response;
  try {
    ticketResponse = await clerkFetch(secretKey, "/sign_in_tokens", {
      method: "POST",
      body: { user_id: subject, expires_in_seconds: SIGN_IN_TOKEN_TTL_SECONDS },
    });
  } catch {
    return fail("sign_in_token_unreachable");
  }
  if (ticketResponse.status !== 200) {
    return fail("sign_in_token", ticketResponse.status, {
      retryAfterMs: retryAfterOf(ticketResponse),
      errorCode: errorCodeOf(await readJson(ticketResponse)),
    });
  }
  const ticketBody = await readJson(ticketResponse);
  const ticket = ticketBody ? stringField(ticketBody, "token") : undefined;
  if (!ticket) {
    return fail("sign_in_token_unparseable", ticketResponse.status);
  }

  // ---- 2. Redeem it as a ticket (Frontend API) ----------------------------
  const signInForm = { strategy: "ticket", ticket };

  // A development instance wants a dev-browser token on the sign-in. Asked for up front (one Create
  // SignIn call per session); a failed ask falls back to the sign-in without it.
  let devBrowserToken: string | undefined;
  if (options.devBrowserFirst) {
    try {
      const early = await fapiPost(fapiOrigin, "/v1/dev_browser");
      if (early.status >= 200 && early.status < 300) {
        devBrowserToken = envelopeField(await readJson(early), "token");
      }
    } catch {
      // Falls back to the sign-in without it.
    }
  }

  let signInResponse: Response;
  try {
    signInResponse = await fapiPost(fapiOrigin, "/v1/client/sign_ins", {
      query: { _is_native: "1", ...(devBrowserToken ? { __clerk_db_jwt: devBrowserToken } : {}) },
      form: signInForm,
    });
  } catch {
    return fail("fapi_sign_in_unreachable");
  }
  let signInBody = await readJson(signInResponse);

  // The dev-browser retry, gated on the error's own wording so a production
  // instance never reaches `/v1/dev_browser` (a route that does not exist there).
  if (
    !devBrowserToken &&
    signInResponse.status >= 400 &&
    indicatesDevBrowserRequired(signInBody)
  ) {
    let devBrowserResponse: Response;
    try {
      devBrowserResponse = await fapiPost(fapiOrigin, "/v1/dev_browser");
    } catch {
      return fail("dev_browser_unreachable");
    }
    if (devBrowserResponse.status < 200 || devBrowserResponse.status >= 300) {
      return fail("dev_browser", devBrowserResponse.status);
    }
    const lateToken = envelopeField(await readJson(devBrowserResponse), "token");
    if (!lateToken) {
      return fail("dev_browser_unparseable", devBrowserResponse.status);
    }

    try {
      signInResponse = await fapiPost(fapiOrigin, "/v1/client/sign_ins", {
        query: { _is_native: "1", __clerk_db_jwt: lateToken },
        form: signInForm,
      });
    } catch {
      return fail("fapi_sign_in_unreachable");
    }
    signInBody = await readJson(signInResponse);
  }

  if (signInResponse.status < 200 || signInResponse.status >= 300) {
    return fail("fapi_sign_in", signInResponse.status, {
      retryAfterMs: retryAfterOf(signInResponse),
      errorCode: errorCodeOf(signInBody),
    });
  }

  const createdSessionId = envelopeField(signInBody, "created_session_id");
  // Shape-checked before it is returned: the caller interpolates it into the
  // mint URL's PATH, and no unvalidated string becomes a path segment.
  if (!createdSessionId || !SESSION_ID_RE.test(createdSessionId)) {
    return fail("fapi_sign_in_unparseable", signInResponse.status);
  }
  return { ok: true, sessionId: createdSessionId };
}

// ---------------------------------------------------------------------------
// 4. Mint the session JWT from the convex template
// ---------------------------------------------------------------------------

/**
 * Mint the `convex` template JWT for `sessionId`. The response field is `jwt`,
 * not `token`. Returns the JWT, or the failing stage (`mint_unreachable`,
 * `mint`, `mint_unparseable`) for the caller to log.
 */
export async function mintConvexJwt(
  secretKey: string,
  sessionId: string,
): Promise<{ ok: true; jwt: string } | { ok: false; stage: string; status?: number; retryAfterMs?: number }> {
  let response: Response;
  try {
    response = await clerkFetch(
      secretKey,
      `/sessions/${sessionId}/tokens/${CONVEX_JWT_TEMPLATE}`,
      { method: "POST", body: {} },
    );
  } catch {
    return { ok: false, stage: "mint_unreachable" };
  }
  if (response.status !== 200) {
    return {
      ok: false,
      stage: "mint",
      status: response.status,
      ...(response.status === 429 ? { retryAfterMs: retryAfterOf(response) } : {}),
    };
  }
  const minted = await readJson(response);
  const jwt = minted ? stringField(minted, "jwt") : undefined;
  if (!jwt) {
    return { ok: false, stage: "mint_unparseable", status: response.status };
  }
  return { ok: true, jwt };
}

// ---------------------------------------------------------------------------
// 5. Read a user's standing and end a session (NEO-940, the server executor)
// ---------------------------------------------------------------------------

/**
 * What Clerk says about the account a build will run as, read BEFORE each job
 * (a minted token stays valid until it expires, up to an hour, whatever happens
 * to the session or the account afterwards, so this read is what stops a demoted
 * or banned admin's next job):
 *
 *  - `"admin"`    — exists, not banned, not locked, `public_metadata.role` is an admin role.
 *  - `"refused"`  — it exists (or Clerk says it does not) and may not build: missing, banned,
 *                   locked, or not an admin. The job fails; nothing retries it.
 *  - `"upstream"` — Clerk did not answer usefully (5xx, 429, 408, no response, a 401/403 on OUR
 *                   key, an unreadable body). Says nothing about the account: a stranded lap.
 *
 * `userId` is the only value interpolated into the URL path, so it is shape-checked first.
 */
export type ClerkRoleRead =
  | { kind: "admin" }
  | { kind: "refused"; stage: string; status?: number }
  | { kind: "upstream"; stage: string; status?: number; retryAfterMs?: number };

export async function readClerkUserRole(
  secretKey: string,
  userId: string,
): Promise<ClerkRoleRead> {
  if (!MACHINE_SUBJECT_RE.test(userId)) return { kind: "refused", stage: "role_subject" };
  let response: Response;
  try {
    response = await clerkFetch(secretKey, `/users/${userId}`, { method: "GET" });
  } catch {
    return { kind: "upstream", stage: "role_unreachable" };
  }
  if (response.status === 404) return { kind: "refused", stage: "role_missing", status: 404 };
  if (response.status !== 200) {
    return {
      kind: "upstream",
      stage: "role_lookup",
      status: response.status,
      ...(response.status === 429 ? { retryAfterMs: retryAfterOf(response) } : {}),
    };
  }
  const user = await readJson(response);
  if (!user) return { kind: "upstream", stage: "role_unparseable", status: response.status };
  // Tested for the POSITIVE value, as in `verifyApiKey`: a missing field is not "unbanned".
  if (user.banned === true || user.locked === true) {
    return { kind: "refused", stage: "role_banned" };
  }
  const meta =
    typeof user.public_metadata === "object" && user.public_metadata !== null
      ? (user.public_metadata as { role?: unknown })
      : {};
  return isAdminRole(meta.role)
    ? { kind: "admin" }
    : { kind: "refused", stage: "role_not_admin" };
}

/**
 * The strict owner read `revokeSession`, the Set Up executor's reuse check and the MCP's
 * `openSession` (NEO-1185) go through.
 * Unlike `lookupOwnedSession` (which folds every non-200 into "none" so a mint caller just creates a
 * session), a Clerk that did not give a plain answer is `"upstream"` here: a 429, 408, 401, 403, a
 * 5xx, an unreachable host or an unparseable body all read as "try again", never as "gone, forget it".
 *
 *  - `"owned"` — an ACTIVE session owned by `subject`.
 *  - `"gone"`  — malformed id, 404, someone else's, or not active: nothing of the subject's there.
 *  - `"upstream"` — Clerk did not answer plainly.
 */
export async function readOwnedSession(
  secretKey: string,
  sessionId: string,
  subject: string,
  /** The log stage's prefix: the caller's own (`session_lookup` for a reuse), `revoke_lookup` by default. */
  stagePrefix = "revoke_lookup",
): Promise<
  | { kind: "owned" }
  | { kind: "gone" }
  | { kind: "upstream"; stage: string; status?: number; retryAfterMs?: number }
> {
  if (!SESSION_ID_RE.test(sessionId)) return { kind: "gone" };
  let lookup: Response;
  try {
    lookup = await clerkFetch(secretKey, `/sessions/${sessionId}`, { method: "GET" });
  } catch {
    return { kind: "upstream", stage: `${stagePrefix}_unreachable` };
  }
  if (lookup.status === 404) return { kind: "gone" };
  if (lookup.status !== 200) {
    return {
      kind: "upstream",
      stage: stagePrefix,
      status: lookup.status,
      ...(lookup.status === 429 ? { retryAfterMs: retryAfterOf(lookup) } : {}),
    };
  }
  const found = await readJson(lookup);
  if (!found) return { kind: "upstream", stage: `${stagePrefix}_unparseable` };
  if (stringField(found, "user_id") !== subject || stringField(found, "status") !== "active") {
    return { kind: "gone" };
  }
  return { kind: "owned" };
}

/**
 * End `sessionId`, which must be an ACTIVE session owned by `subject`.
 *
 * Owner-checked first (`readOwnedSession`), then that one id is revoked: never
 * "revoke all of the user's sessions", which would sign the admin out of their
 * browser. Revoking stops NEW tokens; a token already minted stays valid to its
 * own expiry (the spike), so this is cleanup, not the safety, which is the role
 * read above.
 *
 *  - `"revoked"` — the session was ours and is now ended.
 *  - `"gone"`    — Clerk has no such active session for `subject` (404, already ended,
 *                  someone else's): nothing to revoke, and the caller may forget it.
 *  - `"upstream"` — Clerk did not answer: the caller may try again later.
 */
export async function revokeSession(
  secretKey: string,
  sessionId: string,
  subject: string,
): Promise<
  | { kind: "revoked" }
  | { kind: "gone" }
  | { kind: "upstream"; stage: string; status?: number; retryAfterMs?: number }
> {
  const owned = await readOwnedSession(secretKey, sessionId, subject);
  if (owned.kind !== "owned") return owned;
  let response: Response;
  try {
    response = await clerkFetch(secretKey, `/sessions/${sessionId}/revoke`, {
      method: "POST",
      body: {},
    });
  } catch {
    return { kind: "upstream", stage: "revoke_unreachable" };
  }
  if (response.status === 404) return { kind: "gone" };
  if (response.status !== 200) {
    return {
      kind: "upstream",
      stage: "revoke",
      status: response.status,
      ...(response.status === 429 ? { retryAfterMs: retryAfterOf(response) } : {}),
    };
  }
  return { kind: "revoked" };
}
