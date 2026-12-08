/**
 * NEO-749 — MySlabs credentials: reading the key a seller pastes, and the one
 * OAuth call (client_credentials) that turns it into a 24 h bearer. Plain
 * HTTP; launches no browser.
 *
 * THE KEY
 *
 * MySlabs hands a seller ONE string, a base64 of `client_id:client_secret`,
 * and that string is also exactly what the token call wants after `Basic `.
 * It is long-lived credential material (there is no refresh token: renewing a
 * bearer means presenting the key again), so it is stored only in Secret
 * Manager, by routes/myslabs.ts, and never leaves this process.
 *
 * SECURITY: nothing in this module may put the key, its decoded halves, the
 * bearer or a MySlabs response body into an Error message or a log line.
 * Failures are the closed `MyslabsTokenError` kinds plus, at most, MySlabs'
 * HTTP status and an OAuth `error` code from a fixed set. `parseMyslabsKey`
 * says only "refused": a reason naming which half was wrong would help a
 * guesser and teaches nothing to a seller who pasted the wrong thing.
 */

import { createHash } from "node:crypto";
import { BscEndpoints, fakeBscCallerHeaders } from "../bsc-endpoints";
import { resolveFakeEbayTarget } from "./ebay-oauth";

/**
 * Fixed here, never read from the environment or a request: the key travels in
 * an Authorization header, so a configurable host would be a way to post it
 * anywhere. The fake's host comes only from `resolveFakeMyslabsTarget`.
 */
export const MYSLABS_API_BASE = "https://myslabs.com/api/v2";
export const MYSLABS_TOKEN_PATH = "/oauth2/token";
export const MYSLABS_SCOPE = "read write";

/** Per-call budget. A token call answers well inside a second. */
export const MYSLABS_REQUEST_TIMEOUT_MS = 10_000;

/** The fake MySlabs' public client pair (services/fake-bsc CONTRACT.md). */
export const FAKE_MYSLABS_CLIENT_ID_PREFIX = "fake-myslabs-";
export const FAKE_MYSLABS_CLIENT_SECRET = "fake-myslabs-client-secret";

/** Bounds on what we will forward upstream. Not format checks on MySlabs' values. */
const MAX_KEY_LENGTH = 1024;
const MAX_CLIENT_ID_LENGTH = 256;
const MAX_CLIENT_SECRET_LENGTH = 512;
const MAX_BEARER_LENGTH = 4096;

// ---------------------------------------------------------------------------
// The key
// ---------------------------------------------------------------------------

export interface ParsedMyslabsKey {
  clientId: string;
  /** SECURITY: never log, return or put in an error. */
  clientSecret: string;
  /**
   * The key re-encoded canonically (standard base64, padded). What is stored
   * and what `Authorization: Basic` carries, so a pasted key with stray
   * whitespace or missing padding stores and sends the same bytes.
   */
  key: string;
  /** sha256 hex of the client id: the non-secret account identity. */
  accountKey: string;
}

/** Printable ASCII, no space: 0x21-0x7e. Everything a client id or secret is made of. */
const PRINTABLE = /^[\x21-\x7e]+$/;
const BASE64_BODY = /^[A-Za-z0-9+/]+={0,2}$/;

/** sha256 hex of a client id. The one definition; Convex only ever stores the result. */
export function myslabsAccountKey(clientId: string): string {
  return createHash("sha256").update(clientId, "utf8").digest("hex");
}

/**
 * Read the pasted key. It must be base64 that decodes to `id:secret`, with
 * both halves non-empty printable ASCII. Anything else is refused.
 *
 * Only the first `:` splits: a client id never holds one, and a secret may.
 * Standard base64 only, with or without padding; surrounding whitespace is
 * trimmed, interior whitespace refused. Node's decoder is forgiving (it skips
 * junk), so the decode is checked by re-encoding and comparing.
 */
export function parseMyslabsKey(input: unknown): ParsedMyslabsKey | null {
  if (typeof input !== "string") return null;
  const pasted = input.trim();
  if (pasted.length === 0 || pasted.length > MAX_KEY_LENGTH || !BASE64_BODY.test(pasted)) {
    return null;
  }
  const bytes = Buffer.from(pasted, "base64");
  const canonical = bytes.toString("base64");
  if (canonical.replace(/=+$/, "") !== pasted.replace(/=+$/, "")) return null;
  const decoded = bytes.toString("latin1");
  const split = decoded.indexOf(":");
  if (split <= 0) return null;
  const clientId = decoded.slice(0, split);
  const clientSecret = decoded.slice(split + 1);
  if (clientId.length > MAX_CLIENT_ID_LENGTH || clientSecret.length > MAX_CLIENT_SECRET_LENGTH) {
    return null;
  }
  if (!PRINTABLE.test(clientId) || !PRINTABLE.test(clientSecret)) return null;
  return { clientId, clientSecret, key: canonical, accountKey: myslabsAccountKey(clientId) };
}

// ---------------------------------------------------------------------------
// Which MySlabs
// ---------------------------------------------------------------------------

export interface MyslabsFakeTarget {
  origin: string;
  endpoints: BscEndpoints;
}

export type FakeMyslabsRefusal =
  | "fake_key_in_prod"
  | "fake_key_no_fake_url"
  | "fake_key_bad_fake_url"
  | "fake_key_no_caller_key";

/**
 * May this process talk to the fake MySlabs? The same condition, and the same
 * answer, as the fake eBay (one fake service, one URL, one caller key): not
 * prod, a fake URL bsc-endpoints accepts, and the caller key set. /health's
 * `myslabsFake` reads this too.
 */
export function resolveFakeMyslabsTarget(
  env: Record<string, string | undefined>,
): { ok: true; target: MyslabsFakeTarget } | { ok: false; reason: FakeMyslabsRefusal } {
  const resolved = resolveFakeEbayTarget(env);
  if (!resolved.ok) return { ok: false, reason: resolved.reason };
  return { ok: true, target: { origin: resolved.origin, endpoints: resolved.endpoints } };
}

/**
 * A fake-key session may only present the fake's own PUBLIC pair. Otherwise a
 * real seller's key, pasted against a deployment wired to the fake, would be
 * posted to the fake service. The real MySlabs needs no such check: a fake
 * pair sent there is just a 401.
 */
export function isFakeMyslabsPair(parsed: ParsedMyslabsKey): boolean {
  return (
    parsed.clientId.startsWith(FAKE_MYSLABS_CLIENT_ID_PREFIX) &&
    parsed.clientSecret === FAKE_MYSLABS_CLIENT_SECRET
  );
}

/** Where one session's token call goes. */
export interface MyslabsTarget {
  /** Full token URL. */
  tokenUrl: string;
  /** SECURITY: the result carries credentials. Never log it. */
  callerHeaders: () => Promise<Record<string, string>>;
}

export function realMyslabsTarget(): MyslabsTarget {
  return { tokenUrl: `${MYSLABS_API_BASE}${MYSLABS_TOKEN_PATH}`, callerHeaders: async () => ({}) };
}

export function fakeMyslabsTarget(
  fake: MyslabsFakeTarget,
  env: Record<string, string | undefined>,
  mintIdToken?: (audience: string) => Promise<string>,
): MyslabsTarget {
  return {
    tokenUrl: `${fake.origin}/myslabs/api/v2${MYSLABS_TOKEN_PATH}`,
    callerHeaders: () => fakeBscCallerHeaders(fake.endpoints, { env, mintIdToken }),
  };
}

// ---------------------------------------------------------------------------
// The token call
// ---------------------------------------------------------------------------

/**
 * Why a token call failed, as a closed set.
 *
 *   invalid_client — 401 (or an OAuth `invalid_client`): the key is wrong,
 *                    revoked or rotated. The seller has to paste a new one.
 *   not_seller     — 403: the account is not an approved seller.
 *   unavailable    — 429, 5xx, an unexpected status, no answer at all.
 *   malformed      — 200 with a body we cannot use.
 *   caller         — we could not build the fake's caller headers (our own
 *                    configuration fault; the cause is dropped).
 */
export type MyslabsTokenErrorKind =
  | "invalid_client"
  | "not_seller"
  | "unavailable"
  | "malformed"
  | "caller";

export class MyslabsTokenError extends Error {
  readonly kind: MyslabsTokenErrorKind;
  /** MySlabs' HTTP status, when there was one. */
  readonly upstreamStatus?: number;
  /** MySlabs' OAuth `error` code, only when it is in KNOWN_OAUTH_ERRORS. */
  readonly oauthError?: string;

  constructor(kind: MyslabsTokenErrorKind, opts: { upstreamStatus?: number; oauthError?: string } = {}) {
    // Fixed text only: see the module header.
    super(`MySlabs token ${kind}`);
    this.name = "MyslabsTokenError";
    this.kind = kind;
    this.upstreamStatus = opts.upstreamStatus;
    this.oauthError = opts.oauthError;
  }
}

/** RFC 6749 token-endpoint codes. Anything else is reported as absent, never echoed. */
const KNOWN_OAUTH_ERRORS = new Set([
  "invalid_request",
  "invalid_client",
  "invalid_grant",
  "unauthorized_client",
  "unsupported_grant_type",
  "invalid_scope",
]);

export interface MyslabsToken {
  /** SECURITY: the bearer. Leaves the process only in the /myslabs/refresh answer. */
  accessToken: string;
  /** Epoch ms. */
  expiresAt: number;
}

export interface MyslabsTokenDeps {
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

async function readJson(res: Response): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await res.json();
    return typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * `POST <token url>` with `Authorization: Basic <key>` and a form body
 * `grant_type=client_credentials&scope=read write`.
 *
 * `redirect: "error"`: the key is in the Authorization header, and a redirect
 * would carry it to wherever the answer points. A network error or timeout is
 * `unavailable` with the cause dropped (undici attaches the request it failed
 * on, headers included, to `cause`).
 */
export async function fetchMyslabsToken(
  target: MyslabsTarget,
  key: string,
  deps: MyslabsTokenDeps = {},
): Promise<MyslabsToken> {
  const now = (deps.now ?? Date.now)();
  let caller: Record<string, string>;
  try {
    caller = await target.callerHeaders();
  } catch {
    throw new MyslabsTokenError("caller");
  }
  let res: Response;
  try {
    res = await (deps.fetchImpl ?? fetch)(target.tokenUrl, {
      method: "POST",
      headers: {
        ...caller,
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Basic ${key}`,
        Accept: "application/json",
      },
      body: new URLSearchParams({ grant_type: "client_credentials", scope: MYSLABS_SCOPE }).toString(),
      redirect: "error",
      signal: AbortSignal.timeout(deps.timeoutMs ?? MYSLABS_REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new MyslabsTokenError("unavailable");
  }

  const body = await readJson(res);
  if (!res.ok) {
    const raw = typeof body?.error === "string" ? body.error : undefined;
    const oauthError = raw && KNOWN_OAUTH_ERRORS.has(raw) ? raw : undefined;
    const opts = { upstreamStatus: res.status, oauthError };
    if (res.status === 401 || oauthError === "invalid_client") {
      throw new MyslabsTokenError("invalid_client", opts);
    }
    if (res.status === 403) throw new MyslabsTokenError("not_seller", opts);
    // 429 included: the seconds are in free text on a body we do not read here.
    throw new MyslabsTokenError("unavailable", opts);
  }

  const accessToken = body?.access_token;
  const expiresIn = body?.expires_in;
  if (
    typeof accessToken !== "string" ||
    accessToken.length === 0 ||
    accessToken.length > MAX_BEARER_LENGTH ||
    !/^[\x21-\x7e]+$/.test(accessToken) ||
    typeof expiresIn !== "number" ||
    !Number.isFinite(expiresIn) ||
    expiresIn <= 0
  ) {
    throw new MyslabsTokenError("malformed", { upstreamStatus: res.status });
  }
  return { accessToken, expiresAt: now + Math.floor(expiresIn * 1000) };
}
