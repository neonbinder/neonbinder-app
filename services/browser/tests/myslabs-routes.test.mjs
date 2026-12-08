/**
 * NEO-749: POST /myslabs/connect and /myslabs/refresh.
 *
 * Covered (files: src/routes/myslabs.ts, src/services/myslabs-token.ts,
 * src/services/secrets-manager.ts, src/routes/health.ts, src/rate-limit.ts):
 *   1. The pasted key: only a base64 `id:secret` with both halves non-empty
 *      printable ASCII is read; every other shape is refused, with no MySlabs
 *      call, no store write, and nothing echoed.
 *   2. connect: the exact token call, what is stored, what is answered.
 *   3. 401 / 403 / 429 / 5xx / network / malformed map to the closed classes,
 *      and no secret reaches a response or a log line.
 *   4. refresh: reuses the stored key, preserves the account, never undoes a
 *      disconnect, and reports a store fault as internal (not re-auth).
 *   5. Fake vs production selection by credential key; a fake key only ever
 *      carries the fake's own public pair.
 *   6. The store: myslabs fake keys get the 72 h expiry and the key survives a
 *      read; /health says myslabsFake; the rate limiter buckets per key.
 *
 * Nothing here touches the network or Secret Manager. Every credential-shaped
 * value carries a SENTINEL so the leak checks search raw text.
 */
import { describe, it, before, after, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { createHash } from "node:crypto";

const require = createRequire(import.meta.url);

let activeClient = null;
class FakeSecretManagerServiceClient {
  constructor() {
    return activeClient;
  }
}
const sdkPath = require.resolve("@google-cloud/secret-manager");
require.cache[sdkPath] = {
  id: sdkPath,
  filename: sdkPath,
  loaded: true,
  exports: { SecretManagerServiceClient: FakeSecretManagerServiceClient },
};
process.env.GOOGLE_CLOUD_PROJECT = "neonbinder-test";

const express = require("express");
const { createMyslabsRouter } = require("../dist/routes/myslabs");
const { createHealthRouter } = require("../dist/routes/health");
const { CONTRACT_VERSION } = require("../dist/contract-version");
const { credentialRateLimitKey } = require("../dist/rate-limit");
const { SecretsManagerService, FAKE_CREDENTIAL_TTL_MS } = require("../dist/services/secrets-manager");
const {
  parseMyslabsKey,
  myslabsAccountKey,
  resolveFakeMyslabsTarget,
  FAKE_MYSLABS_CLIENT_SECRET,
} = require("../dist/services/myslabs-token");

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const FAKE_ORIGIN = "http://127.0.0.1:9";
const CALLER_KEY = "FAKE-CALLER-KEY-SENTINEL-0001";
const FAKE_KEY = "myslabs-credentials-fake-happy-otter-123-user_2AbCdEf";
const BARE_KEY = "myslabs-credentials-user_2AbCdEf";
const FAKE_ENV = { NEONBINDER_FAKE_BSC_URL: FAKE_ORIGIN, NEONBINDER_FAKE_BSC_KEY: CALLER_KEY };

const CLIENT_ID = "CLIENTID-SENTINEL-0002";
const CLIENT_SECRET = "CLIENTSECRET-SENTINEL-0003:with-colon";
const b64 = (s) => Buffer.from(s, "latin1").toString("base64");
const KEY_B64 = b64(`${CLIENT_ID}:${CLIENT_SECRET}`);
const ACCOUNT_KEY = createHash("sha256").update(CLIENT_ID).digest("hex");

const FAKE_CLIENT_ID = "fake-myslabs-s-happy-otter";
const FAKE_KEY_B64 = b64(`${FAKE_CLIENT_ID}:${FAKE_MYSLABS_CLIENT_SECRET}`);

const BEARER = "BEARER-SENTINEL-0004";
const OLD_BEARER = "OLD-BEARER-SENTINEL-0005";
const SENTINELS = [CALLER_KEY, CLIENT_ID, CLIENT_SECRET, KEY_B64, BEARER, OLD_BEARER];

const NOW = Date.parse("2026-12-07T12:00:00Z");
const DAY_MS = 86_400_000;

const KEY_PATTERN = /^[a-z0-9]+-credentials-[a-zA-Z0-9_-]+$/;
class InMemoryStore {
  constructor() {
    this.map = new Map();
    this.writes = 0;
    this.failWrite = false;
    this.failRead = false;
    this.onExistsCheck = null;
  }
  _check(key) {
    if (!KEY_PATTERN.test(key)) throw new Error("Invalid credential key format");
  }
  async getCredentials(key) {
    this._check(key);
    if (this.failRead) throw new Error("Failed to retrieve credentials");
    const value = this.map.get(key);
    if (!value) throw new Error("Credentials not found");
    return { ...value };
  }
  async updateCredentials(key, credentials) {
    this._check(key);
    if (this.failWrite) throw new Error("Failed to update credentials");
    this.writes++;
    this.map.set(key, { ...credentials });
  }
  async credentialsExist(key) {
    this._check(key);
    if (this.onExistsCheck) this.onExistsCheck(key);
    return this.map.has(key);
  }
}

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const calls = [];
let answer;
const okToken = () => json(200, { access_token: BEARER, expires_in: 86400, scope: "read write", token_type: "Bearer" });
async function stubFetch(url, init = {}) {
  const headers = new Headers(init.headers);
  calls.push({
    url: String(url),
    method: init.method,
    authorization: headers.get("authorization"),
    contentType: headers.get("content-type"),
    callerKey: headers.get("x-nb-fake-bsc-key"),
    form: typeof init.body === "string" ? new URLSearchParams(init.body) : null,
    redirect: init.redirect,
    hasSignal: init.signal instanceof AbortSignal,
  });
  return answer(String(url));
}

const logs = [];
const realConsole = { log: console.log, warn: console.warn, error: console.error };
function captureConsole() {
  for (const level of ["log", "warn", "error"]) {
    console[level] = (...args) => logs.push(args.map(String).join(" "));
  }
}
function lines(msg) {
  return logs
    .filter((l) => l.startsWith("{"))
    .map((l) => JSON.parse(l))
    .filter((l) => l.msg === msg);
}

let server;
let baseUrl;
let store;
let env;

before(async () => {
  const app = express();
  app.use(express.json({ limit: "10kb" }));
  app.use(
    createMyslabsRouter({
      createStore: () => store,
      fetchImpl: stubFetch,
      env: () => env,
      now: () => NOW,
      mintIdToken: async () => {
        throw new Error("no ID token expected over http");
      },
    }),
  );
  server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  Object.assign(console, realConsole);
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  store = new InMemoryStore();
  env = { ENVIRONMENT: "dev", ...FAKE_ENV };
  answer = okToken;
  calls.length = 0;
  logs.length = 0;
  activeClient = null;
  captureConsole();
});

afterEach(() => {
  Object.assign(console, realConsole);
  mock.timers.reset();
  // Every test's log output is checked, not only the ones about logging.
  const text = logs.join("\n");
  for (const s of SENTINELS) assert.ok(!text.includes(s), "log output must not contain credential material");
  for (const k of [FAKE_KEY, BARE_KEY, ACCOUNT_KEY]) assert.ok(!text.includes(k), "log output must not name the user");
});

async function post(path, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, body: text ? JSON.parse(text) : null, headers: res.headers };
}

/** No response may carry the key, its halves or the credential key (the bearer is allowed only on refresh 200). */
function assertNoSecrets(res, label, { bearerAllowed = false } = {}) {
  for (const s of [CALLER_KEY, CLIENT_ID, CLIENT_SECRET, KEY_B64, OLD_BEARER, ...(bearerAllowed ? [] : [BEARER])]) {
    assert.ok(!res.text.includes(s), `${label}: response must not contain ${s.slice(0, 12)}...`);
  }
  assert.ok(!res.text.includes(FAKE_KEY) && !res.text.includes(BARE_KEY), `${label}: response must not echo the credential key`);
}

function assertNothingHappened(res, label) {
  assert.deepEqual(calls, [], `${label}: no MySlabs call`);
  assert.equal(store.writes, 0, `${label}: nothing stored`);
  assertNoSecrets(res, label);
}

// ---------------------------------------------------------------------------
// 1. The pasted key
// ---------------------------------------------------------------------------

describe("parseMyslabsKey", () => {
  it("reads base64 of id:secret; only the first colon splits; the account key is sha256 hex of the id", () => {
    const parsed = parseMyslabsKey(KEY_B64);
    assert.equal(parsed.clientId, CLIENT_ID);
    assert.equal(parsed.clientSecret, CLIENT_SECRET);
    assert.equal(parsed.key, KEY_B64);
    assert.equal(parsed.accountKey, ACCOUNT_KEY);
    assert.equal(myslabsAccountKey(CLIENT_ID), ACCOUNT_KEY);
    assert.match(parsed.accountKey, /^[0-9a-f]{64}$/);
  });

  it("trims surrounding whitespace and tolerates missing padding; stores the canonical padded form", () => {
    const unpadded = KEY_B64.replace(/=+$/, "");
    assert.equal(parseMyslabsKey(`  ${unpadded}\n`).key, KEY_B64);
    assert.equal(parseMyslabsKey(`\t${KEY_B64} `).clientId, CLIENT_ID);
  });

  const refused = {
    "not a string": [undefined, null, 5, {}, [], true],
    empty: ["", "   "],
    "not base64": ["not base64!", "abc$def", `${KEY_B64}!`],
    "interior whitespace": [`${KEY_B64.slice(0, 8)} ${KEY_B64.slice(8)}`, `${KEY_B64.slice(0, 8)}\n${KEY_B64.slice(8)}`],
    "url-safe alphabet": [KEY_B64.replace(/\+/g, "-").replace(/\//g, "_") + "-_"],
    "padding in the middle": [`${KEY_B64.slice(0, 4)}=${KEY_B64.slice(4)}`],
    "non-canonical trailing bits": ["YR=="],
    "decodes without a colon": [b64("justoneword")],
    "empty client id": [b64(":secret")],
    "empty secret": [b64("clientid:")],
    "space in a half": [b64("client id:secret"), b64("clientid:sec ret")],
    "control character in a half": [b64("clientid:sec\u0001ret"), b64("client\tid:secret"), b64("clientid:secret\n")],
    "non-ASCII in a half": [Buffer.from("clïent:secret", "utf8").toString("base64")],
    "too long": [b64(`${"a".repeat(300)}:secret`), b64(`id:${"s".repeat(600)}`), "A".repeat(2000)],
  };
  for (const [name, inputs] of Object.entries(refused)) {
    it(`refuses ${name}`, () => {
      for (const input of inputs) assert.equal(parseMyslabsKey(input), null, String(input).slice(0, 20));
    });
  }
});

describe("connect refuses a pasted key it cannot read", () => {
  const badKeys = {
    missing: undefined,
    "wrong type": 12345,
    "plain text": "client_id:client_secret",
    "base64 of one word": b64("oneword"),
    "empty id": b64(":only-secret"),
    "empty secret": b64("only-id:"),
    "control character": b64("id:sec\u0000ret"),
  };
  for (const [name, myslabsKey] of Object.entries(badKeys)) {
    it(`${name}: 400 bad_request, nothing called, nothing stored, nothing echoed`, async () => {
      const res = await post("/myslabs/connect", { key: BARE_KEY, myslabsKey });
      assert.equal(res.status, 400);
      assert.deepEqual(res.body, { error_class: "bad_request" });
      assertNothingHappened(res, name);
      const [line] = lines("myslabs_call");
      assert.equal(line.success, false);
      assert.equal(line.status_code, 400);
    });
  }
});

describe("both routes are scoped to MySlabs secrets", () => {
  for (const key of [
    "ebay-credentials-user_2AbCdEf",
    "bsc-credentials-user_2AbCdEf",
    "buysportscards-credentials-fake-x-user_2AbCdEf",
    "myslabs-credentials-",
    "myslabs-credentials-has space",
    "myslabs-credentials-../x",
    `myslabs-credentials-${"a".repeat(300)}`,
    undefined,
    7,
  ]) {
    it(`refuses credential key ${JSON.stringify(key)?.slice(0, 40)} on connect and refresh`, async () => {
      store.map.set("ebay-credentials-user_2AbCdEf", { username: "u", refreshToken: "KEEP" });
      store.map.set("bsc-credentials-user_2AbCdEf", { username: "u", refreshToken: "KEEP" });
      store.writes = 0;
      for (const [path, body] of [
        ["/myslabs/connect", { key, myslabsKey: KEY_B64 }],
        ["/myslabs/refresh", { key }],
      ]) {
        const res = await post(path, body);
        assert.equal(res.status, 400, path);
        assert.deepEqual(res.body, { error_class: "bad_request" });
        assertNothingHappened(res, path);
      }
      assert.equal(store.map.get("bsc-credentials-user_2AbCdEf").refreshToken, "KEEP");
    });
  }
});

// ---------------------------------------------------------------------------
// 2. connect
// ---------------------------------------------------------------------------

describe("POST /myslabs/connect", () => {
  it("proves the key with one client_credentials call to the real MySlabs, stores it, answers {accountKey, expiresAt}", async () => {
    const res = await post("/myslabs/connect", { key: BARE_KEY, myslabsKey: ` ${KEY_B64.replace(/=+$/, "")} ` });

    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { accountKey: ACCOUNT_KEY, expiresAt: NOW + DAY_MS });
    assertNoSecrets(res, "connect");

    assert.equal(calls.length, 1);
    const [call] = calls;
    assert.equal(call.url, "https://myslabs.com/api/v2/oauth2/token");
    assert.equal(call.method, "POST");
    assert.equal(call.authorization, `Basic ${KEY_B64}`, "the pasted key, canonical, after Basic");
    assert.equal(call.contentType, "application/x-www-form-urlencoded");
    assert.equal(call.form.get("grant_type"), "client_credentials");
    assert.equal(call.form.get("scope"), "read write");
    assert.equal(call.callerKey, null, "the fake's caller key never reaches the real MySlabs");
    assert.equal(call.redirect, "error", "the key must not follow a redirect");
    assert.equal(call.hasSignal, true, "a deadline is set");

    assert.deepEqual(store.map.get(BARE_KEY), {
      username: ACCOUNT_KEY,
      myslabsKey: KEY_B64,
      token: BEARER,
      expiresAt: NOW + DAY_MS,
    });
    const [line] = lines("myslabs_call");
    assert.equal(line.success, true);
    assert.equal(line.operation, "connect");
    assert.equal(line.target, undefined);
  });

  it("replaces whatever was stored, so a previous seller's key does not survive", async () => {
    store.map.set(BARE_KEY, { username: "old", myslabsKey: b64("old:old"), token: OLD_BEARER, expiresAt: 1 });
    await post("/myslabs/connect", { key: BARE_KEY, myslabsKey: KEY_B64 });
    assert.equal(store.map.get(BARE_KEY).username, ACCOUNT_KEY);
    assert.equal(store.map.get(BARE_KEY).myslabsKey, KEY_B64);
  });

  it("a failed proof stores nothing: the old key stays", async () => {
    store.map.set(BARE_KEY, { username: "old", myslabsKey: b64("old:old"), token: OLD_BEARER, expiresAt: 1 });
    store.writes = 0;
    answer = () => json(401, { error: "invalid_client" });
    const res = await post("/myslabs/connect", { key: BARE_KEY, myslabsKey: KEY_B64 });
    assert.equal(res.status, 401);
    assert.equal(store.writes, 0);
    assert.equal(store.map.get(BARE_KEY).token, OLD_BEARER);
  });

  describe("expectAccountKey (replace key on the account NB lists on)", () => {
    const OTHER_ACCOUNT = "ab".repeat(32);

    it("a key for a DIFFERENT account is refused 409 account_switch after the proof, storing nothing and leaving the old session", async () => {
      store.map.set(BARE_KEY, { username: OTHER_ACCOUNT, myslabsKey: b64("old:old"), token: OLD_BEARER, expiresAt: 1 });
      store.writes = 0;
      const res = await post("/myslabs/connect", { key: BARE_KEY, myslabsKey: KEY_B64, expectAccountKey: OTHER_ACCOUNT });
      assert.equal(res.status, 409);
      assert.deepEqual(res.body, { error_class: "account_switch" });
      assertNoSecrets(res, "account_switch");
      assert.ok(!res.text.includes(ACCOUNT_KEY) && !res.text.includes(OTHER_ACCOUNT), "no account key in the answer");
      assert.equal(store.writes, 0);
      assert.deepEqual(store.map.get(BARE_KEY), {
        username: OTHER_ACCOUNT,
        myslabsKey: b64("old:old"),
        token: OLD_BEARER,
        expiresAt: 1,
      });
      assert.equal(calls.length, 1, "the key was proven first (a bad key is invalid_client, not a switch)");
      const [line] = lines("myslabs_call");
      assert.equal(line.success, false);
      assert.equal(line.error_class, "account_switch");
      assert.equal(line.status_code, 409);
    });

    it("the SAME account replaces the key as usual", async () => {
      store.map.set(BARE_KEY, { username: ACCOUNT_KEY, myslabsKey: b64("old:old"), token: OLD_BEARER, expiresAt: 1 });
      const res = await post("/myslabs/connect", { key: BARE_KEY, myslabsKey: KEY_B64, expectAccountKey: ACCOUNT_KEY });
      assert.equal(res.status, 200);
      assert.deepEqual(res.body, { accountKey: ACCOUNT_KEY, expiresAt: NOW + DAY_MS });
      assert.equal(store.map.get(BARE_KEY).myslabsKey, KEY_B64);
    });

    it("a key MySlabs refuses is still invalid_client when an account is expected", async () => {
      answer = () => json(401, { error: "invalid_client" });
      const res = await post("/myslabs/connect", { key: BARE_KEY, myslabsKey: KEY_B64, expectAccountKey: OTHER_ACCOUNT });
      assert.equal(res.status, 401);
      assert.deepEqual(res.body, { error_class: "invalid_client" });
    });

    for (const [name, value] of [
      ["a number", 7],
      ["not hex", "z".repeat(64)],
      ["upper-case", "AB".repeat(32)],
      ["short", "ab".repeat(31)],
      ["an object", { a: 1 }],
      ["null", null],
    ]) {
      it(`${name} is 400 bad_request, nothing called, nothing stored`, async () => {
        const res = await post("/myslabs/connect", { key: BARE_KEY, myslabsKey: KEY_B64, expectAccountKey: value });
        assert.equal(res.status, 400);
        assert.deepEqual(res.body, { error_class: "bad_request" });
        assertNothingHappened(res, name);
      });
    }
  });

  it("a store write failure is 500 internal, with the store's own text not echoed", async () => {
    store.failWrite = true;
    const res = await post("/myslabs/connect", { key: BARE_KEY, myslabsKey: KEY_B64 });
    assert.equal(res.status, 500);
    assert.deepEqual(res.body, { error_class: "internal" });
    assertNoSecrets(res, "store failure");
    assert.equal(lines("myslabs_call")[0].error_class, "store_write_failed");
  });
});

// ---------------------------------------------------------------------------
// 3. Upstream failures
// ---------------------------------------------------------------------------

describe("MySlabs failures map to the closed set", () => {
  const upstream = {
    "401 invalid_client": [() => json(401, { error: "invalid_client" }), 401, "invalid_client"],
    "401 with a body we do not know": [() => json(401, { detail: `bad ${CLIENT_SECRET}` }), 401, "invalid_client"],
    "400 invalid_client": [() => json(400, { error: "invalid_client" }), 401, "invalid_client"],
    "403 not an approved seller": [() => json(403, { detail: `nope ${KEY_B64}` }), 403, "not_seller"],
    "429 throttled": [() => json(429, { detail: "Request was throttled. Expected available in 30 seconds." }), 502, "unavailable"],
    "500": [() => json(500, { error: BEARER }), 502, "unavailable"],
    "503 not json": [() => new Response("<html>down</html>", { status: 503 }), 502, "unavailable"],
    "unexpected 400": [() => json(400, { error: "unsupported_grant_type" }), 502, "unavailable"],
    "200 without access_token": [() => json(200, { expires_in: 86400 }), 502, "unavailable"],
    "200 without expires_in": [() => json(200, { access_token: BEARER }), 502, "unavailable"],
    "200 with a zero lifetime": [() => json(200, { access_token: BEARER, expires_in: 0 }), 502, "unavailable"],
    "200 with a bearer holding a space": [() => json(200, { access_token: "a b", expires_in: 86400 }), 502, "unavailable"],
    "200 not json": [() => new Response("ok", { status: 200 }), 502, "unavailable"],
  };
  for (const [name, [make, status, errorClass]] of Object.entries(upstream)) {
    for (const [path, body] of [
      ["connect", { key: BARE_KEY, myslabsKey: KEY_B64 }],
      ["refresh", { key: BARE_KEY }],
    ]) {
      it(`${path}, ${name}: ${status} ${errorClass}, nothing stored, nothing leaked`, async () => {
        if (path === "refresh") store.map.set(BARE_KEY, { username: ACCOUNT_KEY, myslabsKey: KEY_B64, token: OLD_BEARER, expiresAt: 1 });
        store.writes = 0;
        answer = make;
        const res = await post(`/myslabs/${path}`, body);
        assert.equal(res.status, status);
        assert.deepEqual(res.body, { error_class: errorClass });
        assertNoSecrets(res, name);
        assert.equal(store.writes, 0);
        const [line] = lines("myslabs_call");
        assert.equal(line.success, false);
        assert.equal(line.status_code, status);
      });
    }
  }

  it("a 429 logs MySlabs' status and never its free text", async () => {
    answer = () => json(429, { detail: "Request was throttled. Expected available in 30 seconds." });
    await post("/myslabs/connect", { key: BARE_KEY, myslabsKey: KEY_B64 });
    const [line] = lines("myslabs_call");
    assert.equal(line.myslabs_status, 429);
    assert.ok(!JSON.stringify(line).includes("throttled"));
  });

  it("only a known OAuth error code reaches the log", async () => {
    answer = () => json(400, { error: `invalid_grant-${CLIENT_SECRET}` });
    await post("/myslabs/connect", { key: BARE_KEY, myslabsKey: KEY_B64 });
    assert.equal(lines("myslabs_call")[0].myslabs_error, undefined);
    answer = () => json(400, { error: "invalid_grant" });
    logs.length = 0;
    await post("/myslabs/connect", { key: BARE_KEY, myslabsKey: KEY_B64 });
    assert.equal(lines("myslabs_call")[0].myslabs_error, "invalid_grant");
  });

  it("a network failure whose error carries the request is 502 unavailable, with the cause dropped", async () => {
    const thrown = Object.assign(new Error(`connect ECONNREFUSED Basic ${KEY_B64}`), {
      cause: { headers: { authorization: `Basic ${KEY_B64}` } },
    });
    answer = () => {
      throw thrown;
    };
    const res = await post("/myslabs/connect", { key: BARE_KEY, myslabsKey: KEY_B64 });
    assert.equal(res.status, 502);
    assert.deepEqual(res.body, { error_class: "unavailable" });
    assertNoSecrets(res, "network");
    assert.equal(store.writes, 0);
  });

  it("a timeout is 502 unavailable", async () => {
    answer = () => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    };
    const res = await post("/myslabs/refresh", { key: BARE_KEY });
    // nothing stored yet: reauth, proving the store is read before any call
    assert.equal(res.status, 401);
    store.map.set(BARE_KEY, { username: ACCOUNT_KEY, myslabsKey: KEY_B64 });
    const second = await post("/myslabs/refresh", { key: BARE_KEY });
    assert.equal(second.status, 502);
    assert.deepEqual(second.body, { error_class: "unavailable" });
  });
});

// ---------------------------------------------------------------------------
// 4. refresh
// ---------------------------------------------------------------------------

describe("POST /myslabs/refresh", () => {
  const stored = () => ({ username: ACCOUNT_KEY, myslabsKey: KEY_B64, token: OLD_BEARER, expiresAt: 1 });

  it("presents the stored key, stores the new bearer, answers {token, expiresAt} with no-store", async () => {
    store.map.set(BARE_KEY, stored());

    const res = await post("/myslabs/refresh", { key: BARE_KEY });

    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { token: BEARER, expiresAt: NOW + DAY_MS });
    assert.equal(res.headers.get("cache-control"), "no-store");
    assertNoSecrets(res, "refresh", { bearerAllowed: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://myslabs.com/api/v2/oauth2/token");
    assert.equal(calls[0].authorization, `Basic ${KEY_B64}`);
    assert.equal(calls[0].form.get("grant_type"), "client_credentials");
    assert.deepEqual(store.map.get(BARE_KEY), {
      username: ACCOUNT_KEY,
      myslabsKey: KEY_B64,
      token: BEARER,
      expiresAt: NOW + DAY_MS,
    });
  });

  it("nothing stored: 401 invalid_client (the seller must paste the key again), no call", async () => {
    const res = await post("/myslabs/refresh", { key: BARE_KEY });
    assert.equal(res.status, 401);
    assert.deepEqual(res.body, { error_class: "invalid_client" });
    assert.deepEqual(calls, []);
    assert.equal(lines("myslabs_call")[0].error_class, "no_credentials");
  });

  it("a secret with no usable key (old or damaged) is 401 invalid_client, no call", async () => {
    for (const secret of [
      { username: "someone", token: OLD_BEARER, expiresAt: 1 },
      { username: "someone", myslabsKey: "not base64!" },
      { username: "someone", myslabsKey: b64("noseparator") },
    ]) {
      store.map.set(BARE_KEY, secret);
      const res = await post("/myslabs/refresh", { key: BARE_KEY });
      assert.equal(res.status, 401);
      assert.deepEqual(res.body, { error_class: "invalid_client" });
    }
    assert.deepEqual(calls, []);
  });

  it("MySlabs refusing the key is 401 and leaves the stored secret exactly as it was", async () => {
    store.map.set(BARE_KEY, stored());
    store.writes = 0;
    answer = () => json(401, { error: "invalid_client" });
    const res = await post("/myslabs/refresh", { key: BARE_KEY });
    assert.equal(res.status, 401);
    assert.deepEqual(res.body, { error_class: "invalid_client" });
    assert.equal(store.writes, 0);
    assert.deepEqual(store.map.get(BARE_KEY), stored());
  });

  it("a Secret Manager read fault is 500 internal, never a re-auth", async () => {
    store.failRead = true;
    const res = await post("/myslabs/refresh", { key: BARE_KEY });
    assert.equal(res.status, 500);
    assert.deepEqual(res.body, { error_class: "internal" });
    assert.deepEqual(calls, []);
  });

  it("a disconnect that lands while MySlabs is answering is not undone", async () => {
    store.map.set(BARE_KEY, stored());
    store.writes = 0;
    store.onExistsCheck = (key) => store.map.delete(key);
    const res = await post("/myslabs/refresh", { key: BARE_KEY });
    assert.equal(res.status, 401);
    assert.deepEqual(res.body, { error_class: "invalid_client" });
    assert.equal(store.map.has(BARE_KEY), false, "the secret stays deleted");
    assert.equal(store.writes, 0);
    assert.equal(lines("myslabs_call")[0].error_class, "disconnected");
  });

  it("a store write failure after a good token is 500 internal, and the bearer is not returned", async () => {
    store.map.set(BARE_KEY, stored());
    store.failWrite = true;
    const res = await post("/myslabs/refresh", { key: BARE_KEY });
    assert.equal(res.status, 500);
    assert.deepEqual(res.body, { error_class: "internal" });
    assertNoSecrets(res, "write failure");
  });
});

// ---------------------------------------------------------------------------
// 5. Fake vs production
// ---------------------------------------------------------------------------

describe("a fake key routes to the fake MySlabs", () => {
  it("connect: the token call goes to <FAKE>/myslabs/api/v2/oauth2/token with the caller key; the fake's own pair is accepted", async () => {
    const res = await post("/myslabs/connect", { key: FAKE_KEY, myslabsKey: FAKE_KEY_B64 });

    assert.equal(res.status, 200);
    assert.equal(res.body.accountKey, myslabsAccountKey(FAKE_CLIENT_ID));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, `${FAKE_ORIGIN}/myslabs/api/v2/oauth2/token`);
    assert.equal(calls[0].authorization, `Basic ${FAKE_KEY_B64}`);
    assert.equal(calls[0].callerKey, CALLER_KEY);
    assert.ok(!calls[0].url.includes("myslabs.com"), "no real MySlabs host");
    assert.equal(store.map.get(FAKE_KEY).myslabsKey, FAKE_KEY_B64);
    assert.equal(store.map.has(BARE_KEY), false);
    const [line] = lines("myslabs_call");
    assert.equal(line.target, "fake");
    assert.equal(line.success, true);
  });

  it("refresh goes to the fake with the caller key", async () => {
    store.map.set(FAKE_KEY, { username: myslabsAccountKey(FAKE_CLIENT_ID), myslabsKey: FAKE_KEY_B64 });
    const res = await post("/myslabs/refresh", { key: FAKE_KEY });
    assert.equal(res.status, 200);
    assert.equal(calls[0].url, `${FAKE_ORIGIN}/myslabs/api/v2/oauth2/token`);
    assert.equal(calls[0].callerKey, CALLER_KEY);
    assert.equal(lines("myslabs_call")[0].target, "fake");
  });

  it("a real seller's key pasted against a fake key is refused before anything is sent to the fake", async () => {
    const res = await post("/myslabs/connect", { key: FAKE_KEY, myslabsKey: KEY_B64 });
    assert.equal(res.status, 400);
    assert.deepEqual(res.body, { error_class: "bad_request" });
    assertNothingHappened(res, "real pair, fake key");
    assert.equal(lines("myslabs_call")[0].error_class, "fake_key_real_pair");
  });

  it("a stored non-fake key under a fake credential key is never presented to the fake", async () => {
    store.map.set(FAKE_KEY, { username: "u", myslabsKey: KEY_B64 });
    const res = await post("/myslabs/refresh", { key: FAKE_KEY });
    assert.equal(res.status, 401);
    assert.deepEqual(calls, []);
  });

  it("the fake and the real MySlabs are served side by side by the same process", async () => {
    await post("/myslabs/connect", { key: FAKE_KEY, myslabsKey: FAKE_KEY_B64 });
    await post("/myslabs/connect", { key: BARE_KEY, myslabsKey: KEY_B64 });
    assert.deepEqual(
      calls.map((c) => c.url),
      [`${FAKE_ORIGIN}/myslabs/api/v2/oauth2/token`, "https://myslabs.com/api/v2/oauth2/token"],
    );
    assert.equal(calls[1].callerKey, null);
  });

  it("a bare key works with no fake configured at all", async () => {
    env = { ENVIRONMENT: "prod" };
    const res = await post("/myslabs/connect", { key: BARE_KEY, myslabsKey: KEY_B64 });
    assert.equal(res.status, 200);
  });

  it("over https the Cloud Run ID token headers are added (audience = the fake's origin)", async () => {
    const origin = "https://neonbinder-fake-bsc-abc123-uc.a.run.app";
    env = { ENVIRONMENT: "dev", NEONBINDER_FAKE_BSC_URL: origin, NEONBINDER_FAKE_BSC_KEY: CALLER_KEY };
    const app = express();
    app.use(express.json());
    const audiences = [];
    const seen = [];
    app.use(
      createMyslabsRouter({
        createStore: () => store,
        fetchImpl: async (url, init) => {
          seen.push({ url: String(url), headers: new Headers(init.headers) });
          return okToken();
        },
        env: () => env,
        now: () => NOW,
        mintIdToken: async (aud) => {
          audiences.push(aud);
          return "ID-TOKEN-SENTINEL";
        },
      }),
    );
    const srv = createServer(app);
    await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
    try {
      const res = await fetch(`http://127.0.0.1:${srv.address().port}/myslabs/connect`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: FAKE_KEY, myslabsKey: FAKE_KEY_B64 }),
      });
      assert.equal(res.status, 200);
    } finally {
      await new Promise((resolve) => srv.close(resolve));
    }
    assert.ok(audiences.length >= 1 && audiences.every((a) => a === origin));
    assert.equal(seen[0].url, `${origin}/myslabs/api/v2/oauth2/token`);
    assert.equal(seen[0].headers.get("x-serverless-authorization"), "Bearer ID-TOKEN-SENTINEL");
    assert.ok(!logs.join("\n").includes("ID-TOKEN-SENTINEL"));
  });

  it("a caller-header failure is 500 internal, with the cause dropped", async () => {
    env = { ENVIRONMENT: "dev", NEONBINDER_FAKE_BSC_URL: "https://neonbinder-fake-bsc-abc123-uc.a.run.app", NEONBINDER_FAKE_BSC_KEY: CALLER_KEY };
    const res = await post("/myslabs/connect", { key: FAKE_KEY, myslabsKey: FAKE_KEY_B64 });
    assert.equal(res.status, 500);
    assert.deepEqual(res.body, { error_class: "internal" });
    assert.deepEqual(calls, []);
    assert.equal(store.writes, 0);
  });
});

describe("a fake key is refused unless the process may talk to the fake", () => {
  const warned = (reason, operation) =>
    lines("myslabs_fake_key_refused").some((l) => l.reason === reason && l.operation === operation);

  for (const [operation, path, body] of [
    ["connect", "/myslabs/connect", { key: FAKE_KEY, myslabsKey: FAKE_KEY_B64 }],
    ["refresh", "/myslabs/refresh", { key: FAKE_KEY }],
  ]) {
    it(`${operation} in prod (even with a stray fake URL): 400 bad_request, nothing called, no fall-back to the real MySlabs`, async () => {
      env = { ENVIRONMENT: "prod", ...FAKE_ENV };
      store.map.set(FAKE_KEY, { username: "u", myslabsKey: FAKE_KEY_B64 });
      store.writes = 0;
      const res = await post(path, body);
      assert.equal(res.status, 400);
      assert.deepEqual(res.body, { error_class: "bad_request" });
      assertNothingHappened(res, "prod");
      assert.ok(warned("fake_key_in_prod", operation));
      assert.equal(lines("myslabs_call")[0].error_class, "fake_key_in_prod");
    });

    for (const [name, patch, reason] of [
      ["no fake URL", { NEONBINDER_FAKE_BSC_URL: undefined }, "fake_key_no_fake_url"],
      ["a bad fake URL", { NEONBINDER_FAKE_BSC_URL: "https://evil.example.com" }, "fake_key_bad_fake_url"],
      ["no caller key", { NEONBINDER_FAKE_BSC_KEY: undefined }, "fake_key_no_caller_key"],
    ]) {
      it(`${operation} with ${name}: 503 unavailable, reason ${reason}, nothing called, no fall-back to the real MySlabs`, async () => {
        env = { ENVIRONMENT: "dev", ...FAKE_ENV, ...patch };
        store.map.set(FAKE_KEY, { username: "u", myslabsKey: FAKE_KEY_B64 });
        store.writes = 0;
        const res = await post(path, body);
        assert.equal(res.status, 503);
        assert.deepEqual(res.body, { error_class: "unavailable" });
        assertNothingHappened(res, name);
        assert.ok(warned(reason, operation));
      });
    }
  }

  it("a malformed fake key (the wrong site's fake form) is 400", async () => {
    for (const key of ["ebay-credentials-fake-x-user_1", "myslabs-credentials-fake-"]) {
      const res = await post("/myslabs/connect", { key, myslabsKey: FAKE_KEY_B64 });
      assert.equal(res.status, 400, key);
      assertNothingHappened(res, key);
    }
  });
});

// ---------------------------------------------------------------------------
// 6. Store, /health, rate limit
// ---------------------------------------------------------------------------

describe("the secrets store with a MySlabs secret", () => {
  const TTL_S = FAKE_CREDENTIAL_TTL_MS / 1000;
  const grpcError = (code, message) => Object.assign(new Error(message), { code });
  function makeClient({ secretExists = true, stored } = {}) {
    const recorded = [];
    let exists = secretExists;
    return {
      recorded,
      ops: () => recorded.map((c) => c.op),
      async accessSecretVersion(req) {
        recorded.push({ op: "access", req });
        if (!stored) throw grpcError(5, "5 NOT_FOUND");
        return [{ name: req.name, payload: { data: Buffer.from(JSON.stringify(stored)) } }];
      },
      async updateSecret(req) {
        recorded.push({ op: "update", req });
        if (!exists) throw grpcError(5, "5 NOT_FOUND");
        return [{ name: req.secret.name }];
      },
      async addSecretVersion(req) {
        recorded.push({ op: "add", req });
        if (!exists) throw grpcError(5, "5 NOT_FOUND");
        return [{ name: `${req.parent}/versions/5` }];
      },
      async createSecret(req) {
        recorded.push({ op: "create", req });
        exists = true;
        return [{ name: `${req.parent}/secrets/${req.secretId}` }];
      },
      async destroySecretVersion(req) {
        recorded.push({ op: "destroy", req });
        return [{}];
      },
      async deleteSecret(req) {
        recorded.push({ op: "delete", req });
        return [{}];
      },
    };
  }

  let saved;
  beforeEach(() => {
    saved = { ...process.env };
    Object.assign(process.env, { ENVIRONMENT: "dev", ...FAKE_ENV });
  });
  afterEach(() => {
    for (const k of ["ENVIRONMENT", "NEONBINDER_FAKE_BSC_URL", "NEONBINDER_FAKE_BSC_KEY"]) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("a fake MySlabs secret gets the 72 h expiry on every write; a bare one gets none", async () => {
    const now = 1_800_000_000_000;
    mock.timers.enable({ apis: ["Date"], now });
    activeClient = makeClient();
    await new SecretsManagerService().updateCredentials(FAKE_KEY, { username: "u", myslabsKey: FAKE_KEY_B64 });
    assert.deepEqual(activeClient.recorded[0].req.secret.expireTime, { seconds: now / 1000 + TTL_S });

    activeClient = makeClient();
    await new SecretsManagerService().updateCredentials(BARE_KEY, { username: "u", myslabsKey: KEY_B64 });
    assert.equal(activeClient.ops().includes("update"), false);
  });

  it("refuses a MySlabs fake key in prod, with no client call", async () => {
    process.env.ENVIRONMENT = "prod";
    activeClient = makeClient();
    await assert.rejects(new SecretsManagerService().getCredentials(FAKE_KEY), /^Error: Invalid credential key format$/);
    assert.deepEqual(activeClient.recorded, []);
  });

  it("myslabsKey survives a read (a field missing from the read list would be erased by the next refresh)", async () => {
    activeClient = makeClient({ stored: { username: ACCOUNT_KEY, myslabsKey: KEY_B64, token: BEARER, expiresAt: 5 } });
    const got = await new SecretsManagerService().getCredentials(BARE_KEY);
    assert.equal(got.myslabsKey, KEY_B64);
    assert.equal(got.token, BEARER);
  });

  it("a stored myslabsKey that is not a clean string is dropped on read", async () => {
    for (const bad of [5, "", "abc\ndef", { a: 1 }]) {
      activeClient = makeClient({ stored: { username: "u", myslabsKey: bad } });
      assert.equal((await new SecretsManagerService().getCredentials(BARE_KEY)).myslabsKey, undefined);
    }
  });
});

describe("GET /health reports myslabsFake", () => {
  async function health(e) {
    const app = express();
    app.use(createHealthRouter(e));
    const srv = createServer(app);
    await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
    try {
      return await (await fetch(`http://127.0.0.1:${srv.address().port}/health`)).json();
    } finally {
      await new Promise((resolve) => srv.close(resolve));
    }
  }

  it("reports contract version 3 or later, so Convex can tell the service has the MySlabs routes", () => {
    assert.ok(CONTRACT_VERSION >= 3);
  });

  it("true in dev with a fake URL and the caller key; false in prod (even with them), and with either missing", async () => {
    const dev = await health({ ENVIRONMENT: "dev", ...FAKE_ENV });
    assert.equal(dev.myslabsFake, true);
    assert.equal(dev.contractVersion, CONTRACT_VERSION);
    assert.equal(dev.ebayFake, true, "the existing fields are unchanged");
    for (const e of [
      { ENVIRONMENT: "prod", ...FAKE_ENV },
      { ENVIRONMENT: " prod ", ...FAKE_ENV },
      { ENVIRONMENT: "dev" },
      { ENVIRONMENT: "dev", NEONBINDER_FAKE_BSC_URL: FAKE_ORIGIN },
      { ENVIRONMENT: "dev", NEONBINDER_FAKE_BSC_URL: "https://evil.example.com", NEONBINDER_FAKE_BSC_KEY: CALLER_KEY },
    ]) {
      assert.equal((await health(e)).myslabsFake, false, JSON.stringify(e).replace(CALLER_KEY, "<k>"));
    }
  });

  it("never carries a credential or a URL", async () => {
    const text = JSON.stringify(await health({ ENVIRONMENT: "dev", ...FAKE_ENV }));
    assert.ok(!text.includes(CALLER_KEY) && !text.includes("127.0.0.1"));
  });

  it("resolveFakeMyslabsTarget agrees with the health answer", () => {
    assert.equal(resolveFakeMyslabsTarget({ ENVIRONMENT: "dev", ...FAKE_ENV }).ok, true);
    assert.deepEqual(resolveFakeMyslabsTarget({ ENVIRONMENT: "prod", ...FAKE_ENV }), { ok: false, reason: "fake_key_in_prod" });
  });
});

describe("rate limiting buckets MySlabs calls per credential key", () => {
  it("connect and refresh share the seller's own bucket, never the IP bucket", () => {
    for (const path of ["/myslabs/connect", "/myslabs/refresh"]) {
      assert.equal(credentialRateLimitKey({ path, params: {}, body: { key: BARE_KEY }, ip: "10.0.0.1" }), `cred:${BARE_KEY}`);
    }
    assert.notEqual(
      credentialRateLimitKey({ path: "/myslabs/refresh", params: {}, body: { key: "myslabs-credentials-other" }, ip: "10.0.0.1" }),
      credentialRateLimitKey({ path: "/myslabs/refresh", params: {}, body: { key: BARE_KEY }, ip: "10.0.0.1" }),
    );
  });
});
