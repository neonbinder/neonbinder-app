# Neonbinder Browser

A TypeScript-based web automation service for card delisting operations.

> **CI — per-PR preview (NEO-18):** every PR that changes `services/browser/**`
> deploys a `pr-<N>` tagged, no-traffic Cloud Run preview on the dev service and
> runs a real BSC + SportLots login probe against it (`browser.yml`). The
> top-level deployment pipeline (`pr-pipeline.yml`) then points the Convex
> preview's `NEONBINDER_BROWSER_URL` at that `pr-<N>` URL and only afterward runs
> the web Playwright E2E — so a PR is validated against its OWN browser code
> end-to-end. (Vercel never talks to the browser service; the wiring lives in the
> deployment pipeline, preserving the FE → Convex → browser boundary.)

## Features

- Express.js server with TypeScript
- Puppeteer for web automation
- Docker support
- Type-safe API endpoints

## Development

### Prerequisites

- Node.js 18+
- npm

### Installation

```bash
npm install
```

### Development Mode

```bash
npm run dev
```

This will start the server using `ts-node` for development with hot reloading.

### Building for Production

```bash
npm run build
```

This compiles TypeScript to JavaScript in the `dist/` folder.

### Running Production Build

```bash
npm start
```

## API Endpoints

### POST /delist

Delists a card using web automation.

**Request Body:**
```json
{
  "username": "string",
  "password": "string", 
  "cardId": "string"
}
```

**Response:**
```json
{
  "success": true
}
```

### POST /login/bsc and POST /login/sportlots

Signs in to the marketplace for one credential key. Only Convex calls these
(Cloud Run IAM); the NEO-43 canary jobs call them with `canary: true`.

**Request body:**

| Field | Type | Meaning |
|---|---|---|
| `key` | string | The credential key. Required. |
| `username`, `password` | string | Optional, together or not at all. Used for this one sign-in and never stored (NEO-141). |
| `canary` | boolean | Synthetic probe: skip the cached token and the write-back. Only `true` counts. |
| `tokenRefused` | boolean | **BSC only, contract version 2 (NEO-483).** Convex sets it after BSC answered 401 to the stored access token. The adapter then skips its cached-token branch and goes straight to the refresh grant, the silent re-authorize, or `reauth_required`. Only a strict boolean `true` counts; the string `"true"` is ignored. An older service ignores the field; an older Convex never sends it (see the release note under **Version history**). |

**Response (200):** `{ success, message, expiresAt, storeName?, sellerId? }`.
`storeName` and `sellerId` are optional and Convex must not depend on them:

- A password sign-in (Connect) reads BSC's seller profile and returns them
  when it answers.
- The cached-token branch returns them when the profile read validates the
  token. Since NEO-483, a read that gives no verdict (a timeout, a throw, a 5xx
  after its one retry, a 429 or any 4xx other than 401/403) still returns
  success with the cached token, without the seller fields. Only a 401 or 403
  discards the token and moves on to renewal.
- The refresh grant and the silent re-authorize never read the profile and
  never return them (NEO-483). Convex fetches the seller account on its own
  schedule.
- A cached token inside the 5-minute renewal leeway (Convex's
  `TOKEN_REFRESH_LEEWAY_MS`) with a live refresh token or SSO session is
  renewed instead of validated. If that renewal fails, the still-unexpired
  cached token is served rather than failing the login.

Failures: 422 when the marketplace refused the credentials
(`invalid_credentials`) or the stored session is gone (`reauth_required`), 502
for an integration or marketplace failure, 500 when our code threw. Every failure
body is `{ error, error_class, diagnostic? }`, with no credential material.

### POST /probe/bsc and the fake BSC (NEO-552)

`src/bsc-endpoints.ts` is the only file that names a BuySportsCards host
(`tests/bsc-endpoints.test.mjs` fails on a host literal anywhere else in
`src/`). Every BSC request goes through `bscFetch` (`src/bsc-fetch.ts`).

- **Fake mode.** `NEONBINDER_FAKE_BSC_URL` (the fake's origin) points the B2C
  sign-in and the API at the standing fake BSC (`services/fake-bsc`):
  `<FAKE>/identity/...` and `<FAKE>/api/...`. Every request to it carries
  `x-nb-fake-bsc-key` (`NEONBINDER_FAKE_BSC_KEY`) and, over https, this
  service's Google ID token in `X-Serverless-Authorization` and again, bare,
  in `x-nb-fake-id-token` (the fake verifies its signature itself). The URL
  must be the fake's own `neonbinder-fake-bsc-*.run.app` origin (or
  loopback); anything else refuses to boot. **A process with the fake URL set
  and `ENVIRONMENT=prod` refuses to boot.** `GET /health`
  reports `bscTarget: "real" | "fake"`.
- **Per-deployment sessions.** A Convex deployment on the fake stores its BSC
  session under `buysportscards-credentials-fake-<convexSlug>-<clerkUserId>`
  instead of the bare per-user key, so two deployments that sign in the same
  test user keep separate sessions. The key passes the ordinary key pattern
  (no contract change), with two extra refusals, both a 400
  (`Invalid credential key format`) before any Secret Manager call: the fake
  form on any site but `buysportscards`, and any fake key while this process
  talks to real BSC (so prod refuses them all). A fake key's secret is created
  with an expiry 72 hours out (`FAKE_CREDENTIAL_TTL_MS`), and every write to it
  moves the expiry to now + 72 h before adding the version, so a session in use
  never expires mid-run and one left behind by a deleted preview or worktree is
  deleted, versions and all, three days after its last write. The expiry is set
  as `expire_time` (update mask `expire_time`), not `ttl`. A failed extension is
  logged and never fails the write. Real keys never carry an expiry.
- **Fake accounts only.** On the fake, a BSC sign-in or session renewal whose
  username is not `nb+<namespace>@fake.invalid` (lowercase letters, digits and
  hyphens; `nb+probe-ci@fake.invalid` is the CI probe's) is refused before any
  network call: `/login/bsc` answers 422 `invalid_credentials` (transient or
  stored credentials alike, so a real user's or the canary's session is never
  sent to the fake), `bscPasswordSignIn` returns the same refusal, and
  `/probe/bsc` answers 400. The rule follows each call's own target, so the
  recorder's forced-real sign-in (`fetchOptions.env = {}`) is unaffected, and
  nothing changes against real BSC.
- **429 breaker.** A 429 from BSC stops every BSC call from this process for its
  `Retry-After` (default 60 s, 1 s to 15 min); callers see a synthetic 429 with
  `x-nb-bsc-breaker: open`. Against the fake it is scoped per credential key,
  so one test's injected 429 does not stall the others. Attempts stay fixed:
  one per B2C step (15 s each), one refresh grant, one silent re-authorize, at
  most two profile reads; a 429 is never retried.
- **`bscPasswordSignIn({username, password, authority?})`** (`src/bsc-signin.ts`)
  is the persistence-free B2C sign-in shared by `/login/bsc`, the probe and the
  fake's local recorder.
- **`POST /probe/bsc`** (`src/routes/bsc-probe.ts`): a fresh sign-in plus
  pinned catalogue and seller reads, returning statuses, parser verdicts and
  value-free shapes, never values. Each shape lists only the paths in
  `SHAPE_PATHS`: those NB's parsers read, plus the seller sheet's two market
  prices (`lastSoldPrice`, `leastPriceForType`, NEO-1098). Every other key is
  dropped, because the prod probe's shapes end up in a public drift artifact.
  In prod it ignores the body and signs in
  with the canary account; on a fake revision it uses the body's fake
  credentials. One call a minute; honours the BSC pause flag. Contract:
  `services/fake-bsc/CONTRACT.md`, "Probe, drift and ops wiring"; verdict:
  `.github/scripts/bsc-probe-verdict.sh`.

### POST /probe/ebay (NEO-555)

The prod deploy gate's eBay leg and the daily eBay drift source, built like
`/probe/bsc` (same Cloud Run IAM auth, same global limiter, its own one call a
minute). Code: `src/routes/ebay-probe.ts` and `src/routes/ebay-probe-allowlist.ts`.

- **Read-only by construction.** In prod it reads a real seller account (eBay
  has no separate prod test seller), so the raw transport is wrapped once per
  run by `createProbeTransport` and only that wrapper reaches the code that
  makes requests. The wrapper forwards a `GET` only when its URL is exactly
  one entry of the frozen `EBAY_PROBE_ALLOWLIST` on the target (fixed host,
  path and query: rows 1, 3, 5, 6, 7, 10 GET, 13 with `limit=1`, 15 of the
  NEO-555 eBay surface) and a `POST` only when it is a `client_credentials` or
  `refresh_token` grant to the target's token URL. Each may carry only the
  header names its own sender uses (plus the fake caller's on the fake
  target), so a method-override header such as `X-HTTP-Method-Override`
  cannot ride on an allowlisted `GET`. Any other method, however
  spelt (a lowercase `delete` included) and however the wrapper is called, is
  refused before anything leaves the process. Every eBay read goes through
  `probeGet`, which accepts only an allowlist entry and takes no path, query or
  body of its own; the token grants go through `tokenGrant` and the existing
  `fetchApplicationToken` / `refreshAccessToken`. `tests/ebay-probe.test.mjs`
  fails on egress anywhere else in either module, on an aliased call
  (`.call`, `.apply`, `.bind`, `Reflect.apply`), on a write-method literal in
  any case, on a new import, on any Secret Manager write or credential lock,
  and on any non-GET entry.
- **Two legs.** The app leg (a `client_credentials` token, then the card
  category's item aspects, row 7) is hard: its failure is `outcome:
  "app_failed"`. The account leg (the seller's refresh token, then the
  account reads) only warns: `outcome: "account_warning"` with
  `accountLeg.outcome` `skipped_not_connected`, `credential_read_failed`,
  `refresh_failed`, `ebay_unavailable` or `read_failed`.
- **Which account.** Real target (no `NEONBINDER_FAKE_BSC_URL`; prod only,
  elsewhere `409`): the body is ignored; the key is read from
  `NEONBINDER_EBAY_PROBE_CREDENTIAL_KEY` (an `ebay-credentials-<id>` key, set
  on the prod deploy only; unset means the account leg is skipped) and the
  app from `EBAY_ENVIRONMENT=production`, `EBAY_CLIENT_ID`,
  `EBAY_CLIENT_SECRET`, `EBAY_RU_NAME`. The refresh is in memory only: the
  minted token is never written back, no lock is taken, and a rotated refresh
  token would be dropped. The user token is asked for with the `.readonly`
  scopes first (`EBAY_READONLY_SCOPES`) and with the consented scopes only
  when eBay answers `invalid_scope` (`accountLeg.scopes`, and an
  `ebay_probe_scope_fallback` log line). Any other refusal, such as
  `invalid_grant`, is `refresh_failed` with no second grant. Fake target (`NEONBINDER_FAKE_BSC_URL`
  set): the fake eBay at `<FAKE>/ebay/api|apiz/...` with the fake's fixed
  public client and the fake BSC's caller key and ID token; the body may be
  `{refreshToken}` (a fake refresh token), else the account leg is skipped.
- **Pause.** On the real target the eBay pause flag
  (`NEONBINDER_PAUSED_PLATFORMS`, site key `ebay`, the canary's lookup)
  answers `outcome: "skipped_paused"` without calling eBay. This check is
  **best-effort**: the lookup fails open like the canary's, so when it cannot
  answer (Convex down, a token mint that fails, a malformed reply) the probe
  runs against eBay and the failure is only logged. Do not rely on it to keep
  the probe off a seller account. A real stop for the account leg is to
  delete the `NEONBINDER_EBAY_PROBE_CREDENTIAL_KEY` repository secret: the
  next prod deploy clears the env var and the leg answers
  `skipped_not_connected` without reading any credential. To stop every call,
  also disable `bsc-drift.yml` (`gh workflow disable`); CI is the only caller.
- **Answer.** `{ebayTarget, outcome, appLeg, accountLeg, shapes, statuses,
  hashes, steps, durationMs, detail?}`. `shapes` holds only each entry's
  `shapePaths` (the fields NB's parsers read; buyer and ship-to data never;
  for row 13 the paging keys `href`, `limit`, `offset` and `total` only, not
  even `orders`, which eBay may leave out of an empty page, so the public
  artifact never says whether the seller had orders),
  and `shapes`, `statuses` and `hashes` are keyed by the fake's endpoint names,
  so they post to `/__fake/drift-compare {marketplace: "ebay"}` unchanged
  (`services/fake-bsc/CONTRACT.md`, "Drift"). The two hashes (rows 5 and 7)
  are sha256 of the sorted, unique shipping-service codes and aspect names.
  Never a value: no token, key, user id or eBay message.

### EasyPost postage routes

Convex never holds a seller's EasyPost API key (NEO-20's credential boundary),
so it asks this service to make every EasyPost call. Every route below is
scoped by `EASYPOST_KEY_PATTERN` — none of them will touch a secret that is not
an `easypost-credentials-*` secret.

| Route | What it does |
|---|---|
| `PUT /easypost/:key` | Store (replace) the seller's EasyPost API key |
| `DELETE /easypost/:key` | Delete it. Idempotent (NEO-121 — moved off the unguarded `DELETE /credentials/:key`) |
| `POST /easypost/:key/rate` | Price a First-Class letter. Charges nothing |
| `POST /easypost/:key/buy` | Buy a quoted rate. **Spends the seller's money** |
| `GET /easypost/:key/label/:shipmentId` | Re-fetch a bought label for reprinting (NEO-213) |
| `GET /easypost/:key/tracker/:shipmentId` | Current USPS scans for a bought shipment (NEO-121) |
| `GET /easypost/:key/webhooks` | List the account's webhooks, for reconciliation (NEO-121) |
| `POST /easypost/:key/webhooks` | Register `{url, secret}`. The URL must be https on a `*.convex.site` host (NEO-121) |
| `DELETE /easypost/:key/webhooks/:webhookId` | Unregister a webhook (NEO-121) |

Two status contracts on this router are load-bearing and must not drift:

- **A JSON `404` means "no EasyPost key saved for this user" and nothing else.**
  Convex branches on it to prompt for a key. A shipment EasyPost itself cannot
  find is a `502`; a shipment with no tracker yet is a `409` (`no_tracker`); a
  request this service refuses to send upstream at all is a `400`
  (`invalid_input`). EasyPost's *own* 404 on a webhook delete is turned into
  success inside the client, never here.
- **No response body or log line carries a webhook URL token.** The registered
  URL contains a per-seller bearer token in its path and EasyPost quotes the URL
  it rejected in its error text, so `redactWebhookToken` scrubs
  `/webhooks/easypost/<token>` on the way out of both the client and the router.

### eBay OAuth routes (NEO-415)

eBay is a listing destination reached through its REST APIs with a per-seller
OAuth user token. The app's client secret and each seller's refresh token
(about 18 months) stay in this service; Convex sees only the two-hour access
token. Plain HTTP, no Chromium. Both routes refuse any key that is not an
`ebay-credentials-*` secret.

| Route | What it does |
|---|---|
| `POST /oauth/ebay/connect` `{key, code, expectEbayUserId?}` | Exchange the consent's authorization code (redirect_uri = the RuName), read the seller's identity (Commerce Identity `getUser`; `userId` must match `^[A-Za-z0-9._-]{1,64}$`), store `{username, ebayUserId, token, expiresAt, refreshToken, refreshExpiresAt}`. Returns `{username, ebayUserId, environment, expiresAt}`, `environment` being `"sandbox" | "production"`, or `"fake"` for an `ebay-credentials-fake-…` key. With `expectEbayUserId`, a different eBay account is `409 account_mismatch` and nothing is written |
| `POST /oauth/ebay/connect` `{key, refreshToken, expectEbayUserId?}` | The testing seed: the same, from a refresh token minted out of band. Refused (`400`) when `EBAY_ENVIRONMENT=production`, except for a fake key on a non-prod process |
| `POST /oauth/ebay/refresh` `{key}` | Mint a new access token from the stored refresh token, store it, return `{token, expiresAt}`. The grant sends no `scope`, so the token carries what that seller consented to; only on `invalid_scope` or `invalid_request` is it retried once with `EBAY_SCOPES` (an `ebay_refresh_scope_fallback` log line) |
| `POST /webhooks/ebay/verify` `{signatureHeader, body, fake?}` | Verify an eBay Notification API push (`X-EBAY-SIGNATURE`, ECDSA over SHA-1, key from `getPublicKey` with a cached application token). Returns `{valid}`; a malformed header or unknown key is `valid:false`, failing to reach eBay is `502`. Own rate-limit bucket. `fake: true` (test deployments) takes the token and key from the fake eBay instead, with caches of their own; in prod it is `400 bad_request`, and on a process without a usable fake `503 ebay_not_configured`, both with no call. Without it, real eBay only. A non-boolean `fake` is `400` |

Reads and disconnect use the existing `GET /credentials/:key/token`,
`/metadata` and `DELETE /credentials/:key`. Errors are `{error_class}` only:
`400 bad_request`, `401 consent_refused` (connect) / `401 reauth_required`
(refresh: eBay refused the refresh token, or nothing is stored), `502
ebay_unavailable`, `503 ebay_not_configured`, `500 internal` (a Secret Manager
fault, never reported as a re-auth). Configuration: `EBAY_ENVIRONMENT`
(`sandbox` or `production`, anything else is "not configured"),
`EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET`, `EBAY_RU_NAME`. Each call logs one
`ebay_oauth_call` line, kept apart from `browser_login_call` so the login
alert metrics are unaffected.

### MySlabs key routes (NEO-749)

MySlabs is a listing destination reached through its REST API with an OAuth
`client_credentials` token. The seller pastes ONE key exactly as MySlabs issues
it, a base64 of `client_id:client_secret`; that same string follows `Basic ` on
the token call (`POST https://myslabs.com/api/v2/oauth2/token`, form
`grant_type=client_credentials&scope=read write`, a 24 h bearer). There is no
refresh token, so the key stays in this service's Secret Manager secret and
renewing means presenting it again; Convex sees only the bearer. Plain HTTP, no
Chromium. Both routes refuse any key that is not a `myslabs-credentials-*`
secret. Code: `src/routes/myslabs.ts`, `src/services/myslabs-token.ts`.

| Route | What it does |
|---|---|
| `POST /myslabs/connect` `{key, myslabsKey, expectAccountKey?}` | `key` is the credential key (`myslabs-credentials-<userId>`, or `myslabs-credentials-fake-<slug>-<userId>`); `myslabsKey` is the pasted key, which must decode to `id:secret` with both halves non-empty printable ASCII (else `400 bad_request`, never echoed). One token call proves it, then `{username: <accountKey>, myslabsKey, token, expiresAt}` replaces the secret. Returns `{accountKey, expiresAt}`, `accountKey` being the sha256 hex of the client id. `expectAccountKey` (64 lower-case hex, else `400 bad_request`) is sent by Convex while NB has live, posting or pending slabs on the account it names: a key whose `accountKey` differs is refused `409 account_switch` AFTER MySlabs accepts it and BEFORE anything is stored |
| `POST /myslabs/refresh` `{key}` | Present the stored key for a new bearer, store it, return `{token, expiresAt}` (`Cache-Control: no-store`) |

Reads and disconnect use the existing `GET /credentials/:key/token`
(`{token, expiresAt}` or 204) and `DELETE /credentials/:key`. Errors are
`{error_class}` only: `400 bad_request`, `409 account_switch` (connect only: a different account than `expectAccountKey`; nothing stored), `401 invalid_client` (MySlabs refused
the key, or on refresh nothing usable is stored: paste the key again), `403
not_seller` (not an approved seller), `502 unavailable` (429, 5xx, no answer or
a body we cannot use), `503 unavailable` (a fake key on a process that cannot
serve it), `500 internal` (a Secret Manager fault, never reported as a
re-auth). Each call logs one `myslabs_call` line (status and class only; never
the key, an account key or a credential key), kept apart from
`browser_login_call`.

A fake key goes to `<NEONBINDER_FAKE_BSC_URL>/myslabs/api/v2` and may present
only the fake's own public client pair, so a real seller's key is never posted
to the fake. It is refused in prod. `GET /health` reports `myslabsFake` (the
same condition as `ebayFake`).

## Docker

Build and run with Docker:

```bash
docker build -t neonbinder-browser .
docker run -p 8080:8080 neonbinder-browser
```

## Project Structure

```
├── src/
│   └── index.ts          # Main application file
├── dist/                 # Compiled JavaScript (generated)
├── package.json          # Dependencies and scripts
├── tsconfig.json         # TypeScript configuration
├── Dockerfile           # Docker configuration
└── README.md            # This file
```

## TypeScript Configuration

The project uses strict TypeScript settings with:
- ES2020 target
- CommonJS modules
- Source maps enabled
- Declaration files generated
- Strict type checking

## Deployment

This service deploys to Cloud Run from the consolidated monorepo
(`neonbinder/neonbinder-app`). As of the NEO-18 cutover (2026-06-27), the monorepo
is the sole deploy source of truth for the browser service; the standalone
`neonbinder_browser` repo is retired.

Two workflows, deliberately split (NEO-143):

| Workflow | Trigger | What it does |
|---|---|---|
| `browser.yml` | `pull_request` | build + unit tests, per-PR no-traffic Cloud Run preview, login probe |
| `browser-deploy.yml` | `workflow_call` (from `release.yml`), `workflow_dispatch` | the prod lane: build once → dev at 0% → probe → promote → prod at 0% → probe → promote |

`browser-deploy.yml` has **no `push:` trigger on purpose**. `release.yml` is the
single driver of push-to-main deploys and must be able to order this service
ahead of the web/Convex release. Adding a push trigger back here re-creates the
outage described below.

**Pausing a marketplace's login probe (NEO-287).** The preview probe
(`browser.yml`'s `preview-login-probe`) and both prod-lane probes
(`browser-deploy.yml`'s `dev-login-probe` / `prod-login-probe`) all pass
`PAUSED_PLATFORMS: ${{ vars.NEONBINDER_PAUSED_PLATFORMS }}` — the same GitHub
Actions repository variable that mirrors Convex's `NEONBINDER_PAUSED_PLATFORMS`
env var — into the `test:prod-gate` step. `tests/integration/_helpers.mjs`'s
`isPaused(slug)` reads it (comma-separated, trimmed, case-insensitive) and
`sportlots-login.test.mjs` skips both of its cases with an `::error::`-free
`::notice::` line when SportLots is paused, so a known operator-chosen SL
outage doesn't turn every PR and every promotion red. There is no `if:`
gating on the jobs themselves — BSC's half of the suite always runs
unconditionally, and only the SportLots test cases branch on the variable.

## Pausing the prod login canary (NEO-355)

The prod login canary (Cloud Scheduler → `POST /login/<bsc|sportlots>` with
`{key, canary: true}`) can be paused for one marketplace from the Convex
env var `NEONBINDER_PAUSED_PLATFORMS`, the same flag that already stops
Convex calling a paused marketplace on a user's behalf. No deploy and no
Terraform apply: set the flag and the next canary run reads it.

How it works (`src/canary-pause.ts`):

- Only a canary request consults the flag. `canaryGate` returns "proceed"
  for every other request without making a lookup, so user traffic never
  waits on it.
- A canary request mints a Google OIDC id token for this service's runtime
  service account from the metadata server (audience = the Convex site
  origin) and calls `GET <NEONBINDER_CONVEX_SITE_URL>/internal/marketplace-pause`.
  Convex verifies the token and answers `200 {"paused": [<site keys>]}`.
  Site keys are `buysportscards` and `sportlots` (`PLATFORM_TO_SITE`).
- When this platform's site key is in `paused`, the route answers
  `200 {success: true, skipped: "paused", message}` without constructing an
  adapter, and logs the usual `browser_login_call` line with
  `success: true`, `canary: true` and `outcome: "skipped_paused"`. That line
  is a heartbeat: the duration metric still sees the canary, so the
  canary-absent alert stays quiet, and the failures metric (success=false)
  ignores it.
- **Fail-open.** Every failure means "not paused" and the canary signs in
  for real: no token, a timeout (`CANARY_PAUSE_LOOKUP_TIMEOUT_MS`, 5 s for
  mint and request together), a network error, a non-200, a body without a
  `paused` array, or a malformed site URL. Each writes one line
  `{"msg":"canary_pause_lookup_failed","platform","reason"}` with `reason` in
  `token_mint_failed | timeout | network_error | http_<status> | bad_body |
  bad_site_url` (`timeout` = deadline passed or request aborted;
  `network_error` = any other request failure),
  never the token or the response body. A broken lookup can make the canary
  page for a platform you meant to pause; it can never silence it.
- `NEONBINDER_CONVEX_SITE_URL` is set only on the prod deploy
  (`browser-deploy.yml`). Unset (dev, PR previews, local) means the gate is
  off: no token, no request, no log line.

This is the one call this service makes **to** Convex. It does not change
any shape Convex sends or reads (Convex never sets `canary`), so it needs no
`CONTRACT_VERSION` bump. In the release window, when this service is new
and Convex is not yet, the endpoint 404s, the lookup logs `http_404`, and
the canary signs in as before.

## SportLots automated access (NEO-288)

On 2026-09-17 SportLots put Cloudflare Turnstile in front of `signin.tpl`. A
direct form POST is now refused with a body such as "Security verification
failed" / "Invalid login request" (classified as a *challenge*, never as a
credential rejection — see `CHALLENGE_PATTERNS`). The SportLots owner issued
NeonBinder an **Automated Access** credential and a script path around the
challenge, which the adapter follows on every fresh sign-in:

1. `POST https://www.sportlots.com/u/node/automated-access` with the JSON body
   `{"keyId": "…", "secret": "…"}` → `{"success": true, "authId": "…"}`. The
   `authId` is short-lived and **single-use**, so the adapter mints one per
   signin attempt (the retry loop re-enters `attemptLogin`, so a 5xx retry
   mints a fresh one).
2. The ordinary `POST /cust/custbin/signin.tpl` (`email_val`, `psswd`)
   additionally carries `turnstile_auth_id=<authId>`.

The stored-cookie re-auth path (`validateCachedCookieWithRetry`) and the
`newinven.tpl` validation GET are unchanged — no handshake there.

**The secret.** `src/services/sportlots-automated-access.ts` reads Secret
Manager secret `sportlots-automated-access` in the service's project
(`GOOGLE_CLOUD_PROJECT`, default `neonbinder`). Its payload is a JSON object
with exactly two non-empty string fields:

```json
{ "keyId": "…", "secret": "…" }
```

Seed or rotate it from a `0600` file (never from the shell history — no
`--data-file=-` with an inline echo):

```bash
gcloud secrets versions add sportlots-automated-access \
  --data-file=<0600 file> --project=neonbinder-dev   # or --project=neonbinder
```

The read is cached in-process for ~10 minutes; a refused handshake drops the
cache so a rotated key is picked up on the next attempt without a restart.

**If the key leaks or is suspected compromised:** ask the marketplace owner to
reissue the credential (only they can revoke it on their side), add the new
value as a new version, then `gcloud secrets versions disable <old> …` — the
service re-reads within its cache TTL and every fresh sign-in moves to the new
key without a deploy. The contact and account details live in the private
operations notes, not here.
Keep-one pruning applies as for every other secret here (NEO-115).

**Failure semantics.** The handshake never skips silently. A missing,
unreadable or malformed secret, a `401`/`403`/other `4xx`, a `2xx` whose body is
not `{"success": true, "authId": "<non-empty>"}`, a `3xx` (the endpoint is
fetched with `redirect: "manual"` — a redirect is a refusal, fail closed; if
every login fails at attempt 1 check for a redirect as well as the key), or an
unparsable body fails the login with `error_class: automated_access` →
**502, pages** — this is our key and our outage, never the seller's password,
so `credentialRejected` is never set and Convex writes nothing about the
user's session. `429`, `5xx`, a network error or the 8 s timeout are retryable
within the normal `MAX_ATTEMPTS` budget and classify the same way; the bounded
worst case (5 × 8 s + jittered backoffs ≈ 50 s) is pinned under Convex's 60 s
abort by a unit test. The signin POST and the post-login validation GET remain
unbounded, as they were before this change. The `browser_login_call` log
line carries `automated_access: true|false` (omitted when the login never
reached the handshake, e.g. a cached-cookie re-auth).

**Same-IP requirement — one TCP connection per attempt.** SportLots binds the
`authId` to the client IP that minted it, so the handshake and the signin have
to leave through the same address. Measured 2026-09-20: the handshake succeeded
on every attempt from Cloud Run, and every signin was refused with "Security
verification failed" — while the identical code logged in first try from a
laptop. The cause is a race in Node's global `fetch`, not the network: after
`await response.text()` on the handshake, undici has **not yet returned that
socket to its pool**, so a signin dispatched straight away opens a **second**
TCP connection even though the first is still open and keep-alive
(`Keep-Alive: timeout=5`). Reproduced against a local keep-alive server: two
back-to-back global fetches land on two server-side sockets, every time. On a
laptop both sockets share one public IP and nobody notices; on Cloud Run's
shared egress pool the two sockets can carry different addresses. A sleep
between the calls also "fixes" it, which is how you know it is a race and not
a delay — do not add one.

The adapter therefore runs each attempt's handshake and signin through
`withSingleConnection` (`src/services/single-connection.ts`): a dedicated
`undici.Client` — one connection by construction — passed as `dispatcher` to
both `fetch` calls, closed in `finally` (bounded: a close blocked by an
unconsumed body falls back to `destroy()` rather than hanging the route).
Every retry gets a fresh client with its fresh single-use `authId`. The
post-login validation GET stays on the global fetch: the signin answers
`Connection: close`, and a session cookie is not IP-bound (stored-cookie
re-auth already worked from Cloud Run). `tests/single-connection.test.mjs`
proves the one-socket property against a real local server and keeps the
two-socket global-fetch behaviour as the regression control.

**No NAT or static egress is needed for this.** The requirement is that the
two requests share a socket, which the single-connection client guarantees on
any egress. If a VPC connector or proxy is ever added, that still holds as long
as one TCP connection maps to one upstream address.

**Security.** The `secret` is transmitted only in the HTTPS POST body to the
handshake endpoint — never a query string, header, log line, error message or
commit. Only the HTTP status and a boolean are logged; the request body, the
response body and the `authId` are never interpolated anywhere, and the
handshake response is never turned into a login diagnostic. The `authId`,
`keyId` and `secret` are passed to `buildLoginDiagnostic` as exact-value
redaction inputs in case SportLots reflects a submitted form field into a page
body. The JSON parse error is never logged or re-thrown (Node embeds the input
in `SyntaxError.message`).

**Tests never touch GCP.** `tests/sportlots-automated-access.test.mjs` stubs
`@google-cloud/secret-manager` in the require cache; the adapter tests
monkey-patch the reader module the way they patch `SecretsManagerService`, so
`npm test` needs no ADC and no real key.

## Release contract

**Read this before changing any request or response shape on the
Convex ↔ browser-service boundary.**

### Why it exists

Merging NEO-141 broke production for ~5.5 minutes. Vercel (web + Convex) and
Cloud Run deployed on independent schedules from the same commit, so new Convex
went live while the old browser service was still serving. NEO-141 had moved the
marketplace password from a stored secret onto a transient field of the login
request; the old service did not know that field, ignored it, read the secret
that had just been cleared, and failed. Nobody could connect SportLots.

The loud failure was the good case. The bad case: where a stored secret still
held a password, the old service logged in with **that** instead of what the
user had just typed — a credential change that reports success while quietly
using the old password. No error anywhere.

No test could have caught it. E2E, previews and unit tests all run both halves
at the same commit; new-client-against-old-server is the one state every deploy
passes through and nothing ever exercised.

### The deploy order, and why it is that way

`release.yml` runs:

```
browser-deploy.yml ─┐
(promoted to 100%)  ├──> web: npx convex deploy, then staged SPA, smoke, promote
preprocess-deploy ──┘
```

Servers lead their clients. Convex is a *client* of this service; the SPA is a
client of Convex. A service must be able to serve the new shape before anything
starts speaking it.

### What cannot be ordered: the Convex flip

Convex has no blue/green. A project has one shared production deployment and
that deployment **owns its database**, so there is no second backend to park a
version on and no traffic to switch. `npx convex deploy` pushes and the new
functions are live immediately. Preview deployments have their own separate,
empty data, so they are not a green copy of production either.

Concretely: the Convex push happens inside `vercel build`, so production Convex
flips *after* this service is at 100% but *before* the new SPA is promoted. The
old SPA therefore runs against new Convex for the smoke+promote window, and
longer for already-open browser tabs.

That window is irreducible. It is what expand/contract exists for.

### The rule

**Any change to this boundary ships so that both sides work in either
combination for one full release.** Concretely, for a shape change:

1. **Release N** — teach this service the new shape *while it still accepts the
   old one*, and bump `CONTRACT_VERSION` in `src/contract-version.ts`.
2. **Release N+1** — raise `REQUIRED_CONTRACT_VERSION` in
   `apps/web/convex/credentials.ts` and switch Convex to the new shape.

The deploy ordering means a single release usually survives, but it leaves no
margin if the ordering ever changes — so use two releases for anything where the
silent-fallback mode above is possible.

Do **not** make this service reject unknown request fields. An older service
400-ing on a newer client's additive field would make additive changes require a
lockstep deploy, which is the opposite of what the rule above needs.
(Contradictory fields *are* rejected — see `parseTransientCredentials`, where
half a credential pair is a 400 rather than a silent fallback.)

### Version history

| Version | Ticket | Change |
|---|---|---|
| 1 | NEO-143 | The version check itself; transient login credentials. |
| 2 | NEO-483 | `/login/bsc` accepts `tokenRefused`. Refresh and silent re-authorize stop returning `storeName`/`sellerId`; a cached token whose profile read gives no verdict is served without them. Convex's `REQUIRED_CONTRACT_VERSION` stays 1 in this release. Not safe in every release order; see below. |
| 3 | NEO-749 | `POST /myslabs/connect` (which also takes an optional `expectAccountKey` and may answer `409 account_switch`) and `POST /myslabs/refresh` are new; `/health` gains `myslabsFake`. Nothing existing changes shape. New Convex checks for 3 before calling them (an older service would 404). `REQUIRED_CONTRACT_VERSION` stays 1. |
| 4 | NEO-1118 | `POST /webhooks/ebay/verify` accepts `fake`; only `true` counts, and never in prod. Production Convex never sends it. An older service ignores it, asks real eBay and answers `{valid:false}` to a fake-signed notice, which only a test deployment can meet. `REQUIRED_CONTRACT_VERSION` stays 1. |

**Version 2 during a release.** Old service with new Convex is safe: the old
service ignores `tokenRefused` and keeps its old cached-branch behaviour.
New service with old Convex is not fully safe, and it is the window every
release passes through, because `release.yml` promotes this service before it
pushes Convex (a few minutes). Old Convex never sends `tokenRefused`. If BSC
answers 401 to the stored token while its profile endpoint is stalling, the new
cached branch gets no verdict from the profile read and serves the refused
token again instead of renewing it. BSC calls in that window keep failing with
401, and a collector can be told to sign in to BuySportsCards again for a few
minutes, until new Convex is live (its next renewal sends `tokenRefused`) or
the stall ends. Nothing is lost: the stored session is untouched, and waiting or
signing in again clears it.

**Additive fields that did not bump the version.** `bscTarget` on `/health`
(NEO-552) is informational: Convex never acts on it, and an older service
simply omits it (CI's probe verdict reads a missing value as the wrong target).
`POST /probe/bsc` is new and Convex never calls it. Neither does it call
`POST /probe/ebay` (NEO-555); CI is its only caller. `ebayFake` and
`ebayTarget` on `/health` (NEO-555) are informational too, and Convex does not
read them: `ebayFake` is true only when this process would honour a fake eBay
credential key (a valid fake URL and caller key, never in prod), and
`ebayTarget` is the environment a bare eBay key uses (`production`, `sandbox`,
or `null` when no eBay app is configured).

### The mechanical check

`GET /health` reports `contractVersion`. It deliberately does not report the
serving revision name — not for exposure reasons (the route is IAM-gated like
every other one), but because nothing needs it. Before any authenticated call,
Convex probes it (`assertBrowserContract` in `apps/web/convex/credentials.ts`) and
refuses to send a request the live service may misinterpret, surfacing a
"service is updating" message instead of guessing. A service predating NEO-143
reports no field at all and is read as version 0 — deliberately failing closed.

The probe is placed in `browserAuthHeaders()`, which every outbound call funnels
through *including* `loginWithRetry` (which calls `fetch` directly rather than
`browserFetch`). That placement is intentional: the login path is the one
NEO-141 broke, and the guard must not be bypassable by adding a call site.

Rollback asymmetry, worth knowing before you need it: the SPA rolls back with
`vercel rollback` and this service by re-pointing Cloud Run traffic, but a Convex
push is reverted only by pushing the previous commit — and schema or data
migrations may not be reversible at all. Expand/contract is what makes the
un-revertable half safe.
