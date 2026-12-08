import { Request, Response, Router } from "express";
import { Credentials, SecretsManagerService, isFakeCredentialKey } from "../services/secrets-manager";
import {
  MyslabsTarget,
  MyslabsToken,
  MyslabsTokenError,
  ParsedMyslabsKey,
  fakeMyslabsTarget,
  fetchMyslabsToken,
  isFakeMyslabsPair,
  parseMyslabsKey,
  realMyslabsTarget,
  resolveFakeMyslabsTarget,
} from "../services/myslabs-token";
import { MyslabsLine, logMyslabsOp } from "../observability";

/**
 * NEO-749 — MySlabs connect and refresh.
 *
 *   POST /myslabs/connect  { key, myslabsKey, expectAccountKey? }
 *     → 200 { accountKey, expiresAt }
 *     | 409 account_switch (expectAccountKey differs; nothing stored)
 *   POST /myslabs/refresh  { key }
 *     → 200 { token, expiresAt }
 *
 * `key` is the CREDENTIAL KEY, the Secret Manager id `myslabs-credentials-<userId>`
 * (or the fake form below). It is `key` because the global rate limiter
 * (src/rate-limit.ts) buckets on `body.key`, like every other route.
 * `myslabsKey` is what the seller pastes: the string MySlabs issues, a base64
 * of `client_id:client_secret`.
 *
 * Disconnect is the existing DELETE /credentials/:key, unchanged (it removes
 * the secret, versions and all). The bearer is also served by the existing
 * GET /credentials/:key/token, which returns `{token, expiresAt}` or 204.
 *
 * Both routes are reached the way every other route is: Cloud Run IAM in
 * front (only the Convex service account may invoke), the global
 * per-credential-key rate limiter, no app-layer auth.
 *
 * WHAT IS STORED
 *
 * One secret per seller, through the same SecretsManagerService every login
 * uses: `{ username, myslabsKey, token, expiresAt }`. `username` is the
 * account key (sha256 hex of the client id), which is not a secret, so the
 * generic metadata route reveals nothing. `myslabsKey` is the pasted key,
 * canonically re-encoded: MySlabs' client_credentials grant has no refresh
 * token, so renewing the 24 h bearer means presenting the key again.
 *
 * WHAT LEAVES THE SERVICE
 *
 * The key, its halves and MySlabs' response bodies never leave, in any
 * response, header, error or log line. The bearer leaves only in the /refresh
 * answer (and what GET /credentials/:key/token already returns). Error bodies
 * are `{ error_class }` from a closed set and nothing else.
 *
 * WHICH MYSLABS
 *
 * The credential key says, as for eBay. A bare key
 * (`myslabs-credentials-<userId>`) goes to https://myslabs.com/api/v2. A fake
 * key (`myslabs-credentials-fake-<slug>-<userId>`) goes to the fake under
 * `<NEONBINDER_FAKE_BSC_URL>/myslabs/api/v2` with the same caller headers the
 * fake BSC gets, and is honoured only when the process has a valid fake URL
 * and the caller key and is not prod; otherwise it is refused loudly (a
 * `myslabs_fake_key_refused` warning naming the reason, never the key) with
 * no call made to anything. A fake-key session may present only the fake's own
 * public pair, so a real seller's key can never be posted to the fake.
 *
 * Key scope: both routes refuse any key that is not a MySlabs secret. /connect
 * REPLACES the payload, and pointed at a BSC secret it would wipe that
 * seller's rotating refresh token (the NEO-141 hazard; see routes/credentials.ts).
 */

const MYSLABS_KEY_PATTERN = /^myslabs-credentials-[a-zA-Z0-9_-]+$/;
const MYSLABS_FAKE_KEY_PATTERN = /^myslabs-credentials-fake-[a-zA-Z0-9_-]+$/;
const MAX_KEY_LENGTH = 256;
/** An account key as this service makes it: sha256, lower-case hex. */
const ACCOUNT_KEY_PATTERN = /^[0-9a-f]{64}$/;

/** The error classes a caller can see. Closed set. */
export type MyslabsErrorClass =
  | "invalid_client"
  | "not_seller"
  | "unavailable"
  | "bad_request"
  | "account_switch"
  | "internal";

/** The slice of SecretsManagerService these routes use; injectable for tests. */
export interface MyslabsCredentialsStore {
  getCredentials(key: string): Promise<Credentials>;
  updateCredentials(key: string, credentials: Credentials): Promise<void>;
  credentialsExist(key: string): Promise<boolean>;
}

export interface MyslabsRouterDeps {
  /** Built per request, like the other routers, so a bad client cannot poison the process. */
  createStore?: () => MyslabsCredentialsStore;
  fetchImpl?: typeof fetch;
  /** Read per request, so a test can flip configuration without a reload. */
  env?: () => NodeJS.ProcessEnv;
  now?: () => number;
  /** Test seam for the fake's ID token (https fake only). Default: ADC. */
  mintIdToken?: (audience: string) => Promise<string>;
}

type ConnectBody = { key?: unknown; myslabsKey?: unknown; expectAccountKey?: unknown };
type RefreshBody = { key?: unknown };

type LineBase = Omit<MyslabsLine, "msg" | "duration_ms" | "success" | "status_code">;

function validKey(key: unknown): key is string {
  return typeof key === "string" && key.length <= MAX_KEY_LENGTH && MYSLABS_KEY_PATTERN.test(key);
}

/** A store error message (always a fixed string) → the bucket it means. */
function storeErrorKind(err: unknown): "bad_key" | "absent" | "failed" {
  const message = err instanceof Error ? err.message : "";
  if (message.includes("Invalid credential key format")) return "bad_key";
  if (message.includes("not found") || message.includes("No active version")) return "absent";
  return "failed";
}

const STATUS: Record<MyslabsErrorClass, number> = {
  bad_request: 400,
  invalid_client: 401,
  not_seller: 403,
  account_switch: 409,
  unavailable: 502,
  internal: 500,
};

export function createMyslabsRouter(deps: MyslabsRouterDeps = {}): Router {
  const router = Router();
  const createStore = deps.createStore ?? (() => new SecretsManagerService());
  const readEnv = deps.env ?? (() => process.env);
  const now = deps.now ?? Date.now;
  const tokenDeps = { fetchImpl: deps.fetchImpl, now };

  function respond(
    res: Response,
    line: LineBase,
    startMs: number,
    status: number,
    body: Record<string, unknown>,
  ): void {
    logMyslabsOp({
      msg: "myslabs_call",
      ...line,
      duration_ms: Date.now() - startMs,
      success: status === 200,
      status_code: status,
    });
    res.status(status).json(body);
  }

  function fail(
    res: Response,
    line: LineBase,
    startMs: number,
    errorClass: MyslabsErrorClass,
    status: number = STATUS[errorClass],
  ): void {
    // `error_class` on the line is the closed set unless the caller already
    // chose a finer tag in `line`.
    respond(res, { error_class: errorClass, ...line }, startMs, status, { error_class: errorClass });
  }

  /**
   * Resolve where a credential key's calls go. A refusal is answered here
   * (warning naming the reason only, then 400 or 502) and returns null.
   */
  function targetFor(
    key: unknown,
    operation: "connect" | "refresh",
    res: Response,
    startMs: number,
  ): { target: MyslabsTarget; fake: boolean } | null {
    if (typeof key !== "string" || key.length > MAX_KEY_LENGTH || !isFakeCredentialKey(key)) {
      if (!validKey(key)) {
        fail(res, { operation }, startMs, "bad_request");
        return null;
      }
      return { target: realMyslabsTarget(), fake: false };
    }
    if (!MYSLABS_FAKE_KEY_PATTERN.test(key)) {
      console.warn(JSON.stringify({ msg: "myslabs_fake_key_refused", operation, reason: "fake_key_malformed" }));
      fail(res, { operation, target: "fake", error_class: "fake_key_malformed" }, startMs, "bad_request");
      return null;
    }
    const env = readEnv();
    const resolved = resolveFakeMyslabsTarget(env);
    if (!resolved.ok) {
      // Loud: a refused fake key is a mis-wired deployment, not user error.
      console.warn(JSON.stringify({ msg: "myslabs_fake_key_refused", operation, reason: resolved.reason }));
      const inProd = resolved.reason === "fake_key_in_prod";
      fail(
        res,
        { operation, target: "fake", error_class: resolved.reason },
        startMs,
        inProd ? "bad_request" : "unavailable",
        inProd ? 400 : 503,
      );
      return null;
    }
    return { target: fakeMyslabsTarget(resolved.target, env, deps.mintIdToken), fake: true };
  }

  /** MySlabs error → log detail. Never the message (fixed anyway) or a body. */
  function upstream(err: MyslabsTokenError) {
    return { myslabs_status: err.upstreamStatus, myslabs_error: err.oauthError };
  }

  /** A token-call failure → the response. Returns after answering. */
  function failToken(err: unknown, res: Response, line: LineBase, startMs: number): void {
    if (err instanceof MyslabsTokenError) {
      const detail = upstream(err);
      if (err.kind === "invalid_client") {
        fail(res, { ...line, ...detail }, startMs, "invalid_client");
      } else if (err.kind === "not_seller") {
        fail(res, { ...line, ...detail }, startMs, "not_seller");
      } else if (err.kind === "caller") {
        // Ours, not MySlabs': the fake's caller headers could not be built.
        fail(res, { ...line, error_class: "caller_headers" }, startMs, "internal");
      } else {
        fail(res, { ...line, ...detail, error_class: `myslabs_${err.kind}` }, startMs, "unavailable");
      }
      return;
    }
    console.error("MySlabs token call failed:", err instanceof Error ? err.name : "unknown");
    fail(res, line, startMs, "internal");
  }

  router.post("/myslabs/connect", async (req: Request<{}, {}, ConnectBody>, res: Response) => {
    const startMs = Date.now();
    const body = (req.body ?? {}) as ConnectBody;
    const resolved = targetFor(body.key, "connect", res, startMs);
    if (!resolved) return;
    const key = body.key as string;
    const line: LineBase = { operation: "connect", ...(resolved.fake ? { target: "fake" as const } : {}) };

    // The pasted key is refused without a word about which part was wrong, and
    // is never echoed.
    const parsed: ParsedMyslabsKey | null = parseMyslabsKey(body.myslabsKey);
    if (!parsed) {
      fail(res, { ...line, error_class: "key_unreadable" }, startMs, "bad_request");
      return;
    }
    if (resolved.fake && !isFakeMyslabsPair(parsed)) {
      fail(res, { ...line, error_class: "fake_key_real_pair" }, startMs, "bad_request");
      return;
    }
    // The account the caller already has listings on (Convex sends it only
    // while NB has live, posting or pending slabs there): a malformed one is a
    // bad request, never a way past the check.
    const expectAccountKey = body.expectAccountKey;
    if (
      expectAccountKey !== undefined &&
      (typeof expectAccountKey !== "string" || !ACCOUNT_KEY_PATTERN.test(expectAccountKey))
    ) {
      fail(res, { ...line, error_class: "expect_account_key_unreadable" }, startMs, "bad_request");
      return;
    }

    // Prove the key before anything is stored.
    let token: MyslabsToken;
    try {
      token = await fetchMyslabsToken(resolved.target, parsed.key, tokenDeps);
    } catch (err) {
      failToken(err, res, line, startMs);
      return;
    }

    // Replacing the key must land on the same MySlabs account NB already lists
    // on. A different account is refused BEFORE anything is written, so the
    // stored session (and its linkage) stays as it was.
    if (expectAccountKey !== undefined && parsed.accountKey !== expectAccountKey) {
      fail(res, line, startMs, "account_switch");
      return;
    }

    // A new key replaces whatever was stored: a previous seller's key must not
    // survive into it.
    const credentials: Credentials = {
      username: parsed.accountKey,
      myslabsKey: parsed.key,
      token: token.accessToken,
      expiresAt: token.expiresAt,
    };
    try {
      await createStore().updateCredentials(key, credentials);
    } catch (err) {
      if (storeErrorKind(err) === "bad_key") {
        fail(res, line, startMs, "bad_request");
        return;
      }
      // The store already logged its own sanitised line (describeSecretError).
      fail(res, { ...line, error_class: "store_write_failed" }, startMs, "internal");
      return;
    }

    respond(res, line, startMs, 200, { accountKey: parsed.accountKey, expiresAt: token.expiresAt });
  });

  router.post("/myslabs/refresh", async (req: Request<{}, {}, RefreshBody>, res: Response) => {
    const startMs = Date.now();
    const key = (req.body ?? {}).key;
    const resolved = targetFor(key, "refresh", res, startMs);
    if (!resolved) return;
    const storeKey = key as string;
    const line: LineBase = { operation: "refresh", ...(resolved.fake ? { target: "fake" as const } : {}) };

    const store = createStore();
    let stored: Credentials;
    try {
      stored = await store.getCredentials(storeKey);
    } catch (err) {
      const kind = storeErrorKind(err);
      if (kind === "bad_key") {
        fail(res, line, startMs, "bad_request");
      } else if (kind === "absent") {
        // Nothing stored: not connected, so the only way forward is a new key.
        fail(res, { ...line, error_class: "no_credentials" }, startMs, "invalid_client");
      } else {
        // A Secret Manager fault is NOT "the seller must paste a key again":
        // answering 401 here would flag needsReauth on a healthy account.
        fail(res, { ...line, error_class: "store_read_failed" }, startMs, "internal");
      }
      return;
    }
    const parsed = parseMyslabsKey(stored.myslabsKey);
    if (!parsed || (resolved.fake && !isFakeMyslabsPair(parsed))) {
      // A secret with no usable key (an old or damaged one) is as good as
      // none: re-pasting the key is the repair.
      fail(res, { ...line, error_class: "stored_key_unusable" }, startMs, "invalid_client");
      return;
    }

    let token: MyslabsToken;
    try {
      token = await fetchMyslabsToken(resolved.target, parsed.key, tokenDeps);
    } catch (err) {
      // The stored secret is left exactly as it was. Convex records needsReauth
      // on invalid_client; a disconnect, not this route, removes the secret.
      failToken(err, res, line, startMs);
      return;
    }

    // updateCredentials CREATES a secret that is absent. A disconnect that
    // landed while MySlabs was answering must not be undone by this write, so
    // confirm the secret is still there first. This narrows the window, it
    // does not close it: Convex holds its per-(user, site) credential lock
    // around refresh and disconnect, which is what serialises the two.
    try {
      if (!(await store.credentialsExist(storeKey))) {
        fail(res, { ...line, error_class: "disconnected" }, startMs, "invalid_client");
        return;
      }
      await store.updateCredentials(storeKey, {
        username: stored.username,
        myslabsKey: parsed.key,
        token: token.accessToken,
        expiresAt: token.expiresAt,
      });
    } catch {
      // Persisting is the contract: Convex re-reads the cached token after a
      // refresh, so a token we could not store is reported as a failure.
      fail(res, { ...line, error_class: "store_write_failed" }, startMs, "internal");
      return;
    }

    res.set("Cache-Control", "no-store");
    respond(res, line, startMs, 200, { token: token.accessToken, expiresAt: token.expiresAt });
  });

  return router;
}
