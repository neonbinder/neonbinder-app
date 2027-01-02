# Fake BSC: shared contract (NEO-552)

A standing fake of BuySportsCards (BSC) that previews, worktree deployments and
dev call instead of the real site. It never contacts BSC. Catalogue reads are
replayed from recordings that a local recorder loads; everything else is
synthesised. This file is the contract every builder works to: change it here
first, then in code.

## Service

- `services/fake-bsc/`: Node 22, TypeScript, Express, `node --test`. Small
  image, no Chromium. Deployed on its own (never per PR), Cloud Run in the dev
  project, min 0 / max 1 instance.
- Recordings live in a private versioned GCS bucket and load into memory at
  start-up. They never go into any repo.

## Who may call it

1. Cloud Run IAM: no `allUsers`. Invokers are the dev Convex SA, the dev browser
   runtime SA, the dev CI deployer SA and `fake-bsc-loader`. Because the BSC
   API uses `Authorization: Bearer <bsc token>`, callers send their Google ID
   token in `X-Serverless-Authorization` (for IAM), and the same signed
   token again, bare, in `x-nb-fake-id-token` (for rule 4).
2. The caller secret in the header `x-nb-fake-bsc-key` on every request
   (env `FAKE_BSC_CALLER_KEY` on the fake).
3. Admin endpoints (`/__fake/recordings`, `/__fake/drift-compare`,
   `/__fake/write-captures`, `/__fake/reset-all`, and `GET
   /__fake/misses?all=1`, every owner's misses at once) also need
   `x-nb-fake-bsc-admin-key` (env `FAKE_BSC_ADMIN_KEY`) AND a caller identity
   on `FAKE_BSC_ADMIN_CALLERS` (the loader SA and the dev deployer).
   Run-scoped endpoints (`/__fake/reset`, `/__fake/faults`, `/__fake/orders`,
   `/__fake/orders/ship`, `/__fake/sheet-prices`, `/__fake/ebay/fulfillments`,
   `/__fake/ebay/order-notice`, `/__fake/myslabs/tracking`) and `GET /__fake/misses?prefix=` (or `?ns=`) need only rules 1 and 2, so
   Convex can report its own preview's misses. Misses hold only catalogue
   request keys and bodies, which are public; a non-catalogue miss holds only
   its method and path template.
4. The fake verifies the signature of the token in `x-nb-fake-id-token`
   itself (google-auth-library, audience `FAKE_BSC_AUDIENCE`) and checks
   that verified email against `FAKE_BSC_ALLOWED_CALLERS`, so a loosened IAM
   binding (or an `allUsers` grant) still fails closed. It never reads
   `X-Serverless-Authorization`: Cloud Run strips its signature, so its
   claims are forgeable the moment IAM stops checking it.

## Paths

- BSC API, mirroring `api-prod` paths: `<FAKE>/api/<same path>`.
- BSC identity (Azure B2C), mirroring the real path shape:
  `<FAKE>/identity/<same path as the identity host>`.
- eBay (NEO-555): `<FAKE>/ebay/api|apiz|apim/<same path>`; see "Fake eBay".
- Test control: `<FAKE>/__fake/...`. Health: `<FAKE>/__fake/health` (never `/healthz`: Cloud Run reserves paths ending in `z` and answers 404 before the container sees them).

## Accounts and per-run isolation

- Sign-in username `nb+<convexSlug>-<userTag>@fake.invalid` is the namespace.
  `convexSlug` comes from the deployment's `CONVEX_CLOUD_URL`.
- Password `fake-bsc-password` signs in. `wrong-password` gets B2C's
  rejected-credentials answer, so that path stays testable.
- Tokens are opaque and map to their namespace. Seller id and store name are
  synthesised per namespace. All write state (listings, photos, orders,
  faults) is in memory per namespace.
- `POST /__fake/reset {ns}` or `{prefix}` clears state: listings, photos,
  orders, faults, sheet market prices and `needs-model` misses. It keeps catalogue misses: they are
  the recorder's to-do list, change no answer, and leave only when their
  recording is stored (`POST /__fake/recordings`), on `/__fake/reset-all`,
  past the list caps, or 30 days after they were first seen. Most survive a
  restart too (see "Durable misses"). It never drops the
  namespace's tokens or sessions. The E2E seed reuses a stored BSC session that is still renewable
  rather than signing in again, and both resets run just before that seed
  (Convex `testing.resetMyTestState` per user, `e2e-baseline.sh reset` per
  deployment), so a reset that dropped tokens would turn the next BSC call
  into a 401 and a re-auth prompt. Only `/__fake/reset-all` may drop them.
- **Saved sessions are per deployment too.** The browser service stores a
  BSC session in Secret Manager under the key Convex names (`credKey`,
  `apps/web/convex/credentials.ts`). In fake mode that key is
  `buysportscards-credentials-fake-<convexSlug>-<clerkUserId>`
  (`fakeBscCredentialKeyFor`, `apps/web/convex/testing.ts`), so deployments
  sharing a Clerk test user keep separate sessions. On the real BSC
  (production included) it stays the bare `buysportscards-credentials-<clerkUserId>`;
  SportLots, eBay and EasyPost keys never change. The browser service treats
  the key as opaque under its `KEY_PATTERN`, so this needs no contract bump.
- **TTL.** The browser service gives a `-credentials-fake-` secret an absolute
  `expireTime` of now + 72 h when it creates it and again on every write
  (`updateSecret` with the `expire_time` mask, not `ttl`), the backstop for a
  run that never cleans up (Secret Manager bills per active version, and
  previews and worktrees are many).
- **The browser service checks the key and the account.** Its
  `validateKeyFormat` refuses a `-credentials-fake-` key on a real-mode
  revision, or for any site but `buysportscards` (400, logged
  `credential_key_refused`). On a fake revision, a BSC sign-in or
  stored-session renewal whose username does not match
  `^nb\+[a-z0-9-]{1,100}@fake\.invalid$` is refused (422,
  `error_class: "invalid_credentials"`), so no real BSC account is ever sent
  to the fake.
- **Two guards.** (1) Convex, in fake mode, sends no BSC credential call
  (`/login/bsc`, or any `/credentials/*` call naming a BSC key) unless the
  browser service's cached `/health` reports `bscTarget: "fake"`; a revision
  without the field is refused too, and the refusal logs
  `fake_bsc_browser_not_fake`. (2) The namespace check: a stored session whose
  username is not this deployment's own fake account is refused
  (`fake_bsc_namespace_clash`); re-seeding the user repairs it.
- **Cleanup.** After both E2E passes, `e2e.yml` (the `e2e` job, `if: always()`)
  runs the internal action `credentials:deleteFakeSessionsFromCli` (NEO-555;
  it was `deleteFakeBscSessionsFromCli`) with the preview deploy key. It
  deletes, through `DELETE /credentials/:key`, the fake key of every user on
  the deployment, for each marketplace that is in fake mode, only keys with
  this deployment's own `buysportscards-credentials-fake-<convexSlug>-` or
  `ebay-credentials-fake-<convexSlug>-` prefix, clears their flag for that
  site, and reports counts per site: `{fake: true, bsc?: {users, deleted,
  failed, truncated}, ebay?: {...}}` (`{fake: false}` outside fake mode, where
  it deletes nothing). A site not in fake mode is skipped, never deleted
  under its bare key. A failure only warns; the TTL removes what is left.

## Recorded vs synthesised

| Endpoint | Treatment |
|---|---|
| POST `search/bulk-upload/filters`, POST `search/bulk-upload/results`, GET `marketplace/card/:id/card-listing` | Recorded (field allowlist) |
| GET `marketplace/user/profile` | Synthesised per namespace |
| POST `seller/bulk-upload/results` | Synthesised from the recorded catalogue results for the same filters, overlaid with the namespace's listings; answered as `{results: [...rows]}`, the form real BSC sends (see "The seller sheet") |
| PUT `seller/bulk-upload`, POST attachment | Synthesised from state; response shapes come from write captures |
| POST `seller/order/history`, GET `seller/order/:id` | Synthesised; empty plus orders injected with `/__fake/orders` |
| Identity endpoints | Synthesised (PKCE S256, lenient refresh rotation, SSO cookie; stateless tokens) |

- Request key: method + path + sorted query + canonical JSON body (keys sorted
  recursively), hashed. Headers ignored. One shared module,
  `src/requestKey.ts`, used by the server and the recorder.
- Field allowlist: `src/sanitise.ts`, shared by server and recorder, field
  names only. The server re-applies it on upload. Each recording carries the
  allowlist version; bumping it turns older recordings back into misses.
- An unrecorded request answers 501 with header `x-nb-fake: unrecorded` and is
  added to the namespace's miss list. Never forwarded anywhere. It stays
  listed until its recording is stored (see the reset above).

### The seller sheet (`POST seller/bulk-upload/results`)

Real BSC answers `{results: [...]}` (the daily drift probe, 2026-11). The fake
answers the same, so every spec exercises the branch production takes in
`readBscSellerSheet` (`apps/web/convex/adapters/bscSeller.ts`, which still
also reads a bare array).

- Every row: `productId`, `productType`, `cardId`, `price` (a dollar string),
  `condition`, `availableQuantity`, `active`, `sellerId`, `updatedTimestamp`,
  `card` (`id`, `cardNo`, and the recorded card fields).
- `lastSoldPrice` and `leastPriceForType`: JSON **numbers** in dollars, unlike
  `price`. Real BSC leaves a key off a row it has no value for (verified
  2026-12-29 on a single-condition `raw` read, where most rows carried each).
  A row carries each key only when a test set it ("Seller sheet market
  prices" below); with nothing set, no row has either.
- A blank row (no listing for that card and condition, and every row of a
  `""`/`"all"` read) has **no** `sellerSku`, `sellerImgFront` or
  `sellerImgBack` key at all: the probe of an account with no listings shows
  them absent, not null.
- A listed row carries all three: `sellerSku` as the PUT stored it, and the
  stored image paths or BSC's default-image strings (`/Images/DefaultFront.gif`,
  `/Images/DefaultBack.gif`) when the listing has no photo, as the PUT write
  capture shows.
- NB narrows absent, null and `Default…` the same (`bscSheetPlan.ts`
  `narrowBscSheetRow`, `rowNeedsSellerPhoto`; `listingDrain.ts`), so dropping
  the keys changes no NB behaviour.
- The probe's read-path list (`READ_PATHS` in `src/drift.ts`, `SHAPE_PATHS` in
  services/browser) names the three listed-only keys and the two market prices.
- A variant slug BSC no longer knows is answered 200 with an empty body, not
  `{results: []}`. The fake answers it only when a spec asks, through the
  `emptyBody` fault ("Faults", NEO-807).

#### Seller sheet market prices (NEO-1098)

`POST /__fake/sheet-prices` sets the two market values on the caller's sheet
rows. Run-scoped (rules 1 and 2), like `/__fake/faults`.

```ts
// POST /__fake/sheet-prices {ns, prices}
{
  ns: string;
  prices: Array<{            // 0-500 entries
    cardId: string;          // BSC's card id (the sheet row's `cardId`)
    condition?: string;      // 1-32 characters, not "all"; absent = every condition
    lastSoldPrice?: number;      // dollars, 0 to 100000, rounded to cents
    leastPriceForType?: number;  // dollars, 0 to 100000, rounded to cents
  }>;                        // at least one of the two prices per entry
}
// -> 200 {ok: true, prices: <entries kept>}
// -> 400 {error}  (ns, or "prices[<i>]: <why>"); nothing is changed
```

- The call **replaces** the namespace's whole set, so a retry is safe and
  `prices: []` clears it. `/__fake/reset` clears it too; nothing else does
  (in memory, so a restart is a reset).
- An entry with a `condition` replaces the card's every-condition entry for
  that condition, whole: a price it does not name is absent there.
- Two entries for one (`cardId`, `condition`) refuse the call.
- A card id no sheet holds is kept and simply matches no row.
- Only a single-condition read carries the values, on blank and listed rows
  alike. A `""`/`"all"` read carries none: what real BSC sends there is
  unverified.
- They change the sheet only, never the PUT answer or an order.

### Listing prices have no ceiling (NEO-809)

Real BSC accepted and kept listing prices of $1,500 and $100,000: `PUT
seller/bulk-upload` answered 200 and the sheet re-read returned the same price
(measured 2026-12-13 with `capture-write`). NB therefore sends no price cap, and
the fake's `PUT seller/bulk-upload` accepts any non-negative price whose cents are a
safe integer (`readDollars` in `src/synth/sheet.ts`), never a 400 for a merely
high one. A negative, non-numeric or overflowing price is still a bad row (400). Real BSC above $100,000 was not
probed; the fake does not invent a limit there.

### Durable misses

Catalogue misses are the recorder's to-do list, and the fake scales to zero,
so the ones the recorder could replay are also kept in the recordings bucket.

- **What is kept:** only a `catalogue` miss whose request passes the
  recorder's replay allowlist (`src/replayAllowlist.ts`, re-exported by
  `recorder/replay-allowlist.ts`: facet slugs or a hex card id, at most 4 KB).
  `needs-model` misses and refused requests stay in memory only.
- **Object:** one per (owner, request key):
  `misses/v<allowlistVersion>/ns/<ns>/<key>.json`,
  `misses/v<allowlistVersion>/prefix/<prefix>/<key>.json` or
  `misses/v<allowlistVersion>/anon/<key>.json`, holding `{schema: 1,
  allowlistVersion, owner: {ns}|{prefix}|null, key, endpoint, method, path,
  request: {method, path, query, body}, firstSeen}`. No count, no near miss,
  no header, nothing else from the request.
- **Write once:** the first miss of a key for an owner creates its object
  (create-only precondition); repeats change only the in-memory count. The
  write is awaited inside the 501 (Cloud Run throttles CPU outside a
  request), bounded at 2 s. The 501 waits for that miss's own write only,
  never for other persistence work (a reset-all, a TTL sweep). A failed or
  slow write is logged (`miss_persist_failed`, with the error class and
  timing only) and the answer is still the 501, never a 5xx.
- **Create rate:** any caller-key holder can miss a new allowlisted key, so
  creates are rate limited: a process-wide token bucket of 60 a minute
  (burst 60) and, inside it, 20 a minute per owner (namespace, prefix or
  anonymous). Over either limit the miss stays in memory only (a later miss
  of the key tries again) and the fake logs `miss_persist_skipped` with
  `reason: "rate"`, the scope that refused it and a count, at most once a
  minute. The 501 is unchanged. A repeat of a key that is not kept (refused
  by the rate, or its write failed) asks again, spending a token only if it
  is then written; a repeat of a kept key makes no store call.
- **Bounds:** 30 days from `firstSeen` (memory and bucket); 2,000 objects in
  all (past it, the oldest object is removed, and that miss stays listed in
  memory until a restart); the existing 500 per owner (an evicted miss's
  object is removed too).
- **Removal:** when a recording for the key is stored (every owner's object),
  on `/__fake/reset-all` (every object under `misses/`), at the TTL, on
  per-owner eviction, and at boot for any object under an older allowlist
  version or one that fails validation. An object under a NEWER allowlist
  version belongs to a newer revision (overlapping revisions, or a rollback):
  a restore neither restores nor deletes it; only `/__fake/reset-all` sweeps
  it. After a permanent rollback to an older version those objects stay
  until someone runs `/__fake/reset-all`. `/__fake/reset` keeps them, as it
  keeps the in-memory catalogue misses. Namespace eviction (past 2,000
  namespaces) drops only the in-memory list; the objects come back at the
  next boot.
- **Generation-specific deletes:** the bucket is versioned, and a plain delete
  would leave a noncurrent version the lifecycle rule never reaps, so every
  delete names the object's generation. No Terraform change, no new spend.
- **Boot:** after the recordings and write captures load, and before the
  server listens, misses are restored (expired and invalid objects are
  deleted as they are read), so on the normal path nothing is held for them.
  The boot waits at most 30 s for the restore; past that (a pathologically
  slow bucket, logged `misses_restore_deferred`) the server listens and the
  restore finishes in the background. Then `/api` is not held for it, and
  `GET /__fake/misses` is held until it is done (25 s cap, then 503
  `x-nb-fake: loading`). The two admin
  writes that remove misses in bulk, `POST /__fake/recordings` and `POST
  /__fake/reset-all`, are held the same way (after the admin check) until the
  restore is done: run during it, the restore would put back a miss they had
  just removed (one it read before the recording was stored, or before
  reset-all deleted its object). A failed
  restore is logged (`misses_restore_failed`) and the fake carries on with
  what it has. A restored miss has `count: 1` and `lastSeen = firstSeen`.
- **Every owner at once:** `GET /__fake/misses?all=1` (admin, 403 without the
  admin key and an admin caller) lists every namespace's, prefix's and
  anonymous miss, so a later session needs no slug of a preview that is gone.
  It lists only the misses the recorder would replay (catalogue misses its
  replay allowlist accepts, anonymous ones included); needs-model and refused
  misses are left out so they can never fill the page, and a later session
  always makes progress (`?ns=`/`?prefix=` reads still list everything). It
  answers at most 2,000 entries, the oldest first (selected without copying
  the whole list), and `truncated: true` when more matched (`truncated:
  false` otherwise; `?ns=`/`?prefix=` reads carry no such field). Any other
  `all` value is a 400.

## Faults

`POST /__fake/faults {ns, rules:[{match:{method, pathTemplate, cardId?},
kind: "429"|"503"|"delay"|"hang"|"reset"|"emptyBody", delayMs?, retryAfterS?, times?,
ttlS?}]}`. eBay templates and the eBay-only kinds `ebayError` and
`unauthorized`: "Fake eBay", "Faults on eBay paths"; MySlabs templates and the
MySlabs kinds `forbidden` and `myslabsRefusal`: "Faults on MySlabs paths". Default TTL 10 minutes. Replaces
`NEONBINDER_TEST_BSC_STALL_CARD_IDS`. A `hang` holds the request for at most
2 minutes, then answers 503 (`Service Unavailable`); `reset` answers that 503
at once. Neither drops the socket: on Cloud Run a container-side drop
mid-request makes the platform replace the only instance, which wipes every
namespace's state and answers 429 while the new one starts (NEO-582), and a
client behind Cloud Run never sees a real TCP reset anyway. `emptyBody`
(NEO-807) answers 200 with no body and no content type, which is how
BuySportsCards answers `POST seller/bulk-upload/results` for a variant slug it
no longer knows (it re-slugged the variant). It is a BuySportsCards answer
only: a rule with it on an `ebay/`, `myslabs/` or `identity/` template is
refused (400), and a wildcard that reaches another site's path answers that
path normally. It answers before the catalogue is consulted, so the variant
needs no recording, and it is not a failure to NB's call gate (a 200). Held sockets are capped per scope (namespace, prefix, or no
namespace): 4 in a `hang`, 24 in a `delay` (`bscFault.slow` delays
card-listing in waves of 10 per namespace, and a 503 there would count as a
BSC failure). Hangs and delays together are capped at 64 for the whole
process, since a caller picks its own scope. Past any cap the request answers
503 at once.

Request bodies are limited to what NB's BSC traffic needs: 2 MB for
`PUT seller/bulk-upload` (100 rows of at most 16 KB, `bscSheetPlan.ts`),
64 KB for every other JSON body, 4 MB for the photo upload (photos are at most
3 MB, `copyPhotos.ts`); 413 past them.

## Recorder (`services/fake-bsc/recorder/`)

- The account owner runs it. Credentials come from Bitwarden at run time and are never
  written anywhere. Tokens stay in process memory.
- Sign-in uses `bscPasswordSignIn()` from `services/browser`.
- To-do list: `GET /__fake/misses?prefix=` as the loader SA. Only the three
  catalogue endpoints are fetched; anything else is listed as "needs a fake
  model".
- The miss list is written by any caller-key holder, so before anything is
  sent each miss passes a request-side allowlist (`src/replayAllowlist.ts`):
  filters `{filters}` and results `{filters, condition?, page?, size?, sort?}`
  only, `filters` holding only `sport|year|setName|variant|variantName` as
  1-50 slugs (`^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$`), `condition` `"all"`,
  `sort` `"default"`, `page` 0-100, `size` 1-5000, at most 4 KB; no query
  string on any of them; card-listing ids hex only (8-64). A refused miss is
  never sent and is reported by reason, endpoint and key prefix, never value.
- Anonymous misses (no namespace and no prefix) are left alone unless
  `--include-anon`.
- `--all` in place of `--prefix` reads every owner's misses through the
  admin-only `GET /__fake/misses?all=1`, for a session whose preview is gone.
  The same allowlist, `--include-anon` rule and typed confirmation apply. With
  `--yes` (no one reads the plan) `--all` also needs `--max N`, or the
  recorder refuses to start. When the fake answers `truncated: true` the
  recorder says so once; a later session reaches the rest.
- Before any credential is read or BSC contacted, it prints every request it
  will send (endpoint and facet slugs, or the hex card id) and needs the word
  `yes` typed on the terminal, or `--yes`. Only those keys are confirmed: a
  miss that appears later (between the plan and the session, or under
  `--watch`) is shown and asked about again, batch by batch, before it goes.
- `--max N` takes a positive whole number only, clamped to 300; anything else
  is an error.
- At most 1 request a second, 300 per session, and it stops on the first 429,
  5xx, timeout or 401 with no retry.
- It never removes a miss: a miss leaves the list only when its upload is
  stored. A confirmed miss the session did not record (Ctrl-C, the cap, a BSC
  stop, a failed renewal) stays listed for the next session, which the
  recorder reports as a count.
- When the BSC access token has under 2 minutes left it renews the session
  with the sign-in's refresh token through `services/browser`'s
  `bscRefreshGrant` (the one B2C refresh grant, shared with the BSC adapter:
  `client_id`, `grant_type=refresh_token`, `refresh_token`, `scope`), forced
  to real BSC. One grant each time the token nears expiry,
  paced inside the 1 request/second limit but not counted in the 300, never
  retried; the rotated refresh token is kept in memory. A failed grant (or no
  refresh token) stops the session with a fixed reason (`refused`,
  `rate_limited`, `server_error`, `timeout`, `network`, `bad_body`,
  `no_refresh_token`, `refresh_expired`, `unexpected_status`), never a token
  or B2C text.
- It reaches the fake as the loader SA through impersonated ADC, minting its
  ID token with `includeEmail` so rule 4 sees the SA's email.
- Uploads with `POST /__fake/recordings`; auto-promoted. A full catalogue
  answers 409 `catalogue full` ("Storage layout", entry cap).
- `--watch --prefix` long-polls the miss list during a local E2E run.

### Write capture (decision of 2026-11-14)

Seller writes get no real test before prod. Instead, whenever a PR adds or
changes a BSC write (listing PUT, photo upload, any new write), the account owner performs
that write once locally against real BSC and the recorder captures it:
`recorder capture-write`. It sends exactly one write request (a listing PUT
is built as NB builds it, from one seller-profile read and two seller-sheet
reads in the same session, refused if the card is already listed or its row
changed between the reads; the request file's keys are a fixed list; one copy
at $500 or more under an `NBCAPTURE-` SKU NB never reads as its own), stores only the
response's status and shape (key paths and types, no values) through
`POST /__fake/write-captures`, and the fake's synthesis is checked against
that shape in its tests. This happens before the PR is pushed to CI.

Captured so far:

- **`PUT seller/bulk-upload`** (2026-11-14, status 200): an object,
  `{listings: [...], result: string}`, one listing per saved row with
  `active`, `sellerInventoryStatus`, `imageChanged` (booleans);
  `availableQuantity`, `cardYear`, `cartQty`, `orderQuantity` (numbers);
  `cardId`, `condition`, `currency`, `matchVal`, `price` (a dollar
  **string**, though the PUT sends a number), `productId`, `productType`,
  `sellerId`, `sellerImgFront`, `sellerImgBack`, `sellerSku`, `shippingCost`,
  `sportId`, `updatedTimestamp` (strings). 25 paths in all. Not a bare array
  of rows, which was the fake's first guess. `putAnswer` builds exactly these
  paths from the saved rows and the namespace, and `tests/server.test.mjs`
  pins them. NB never reads this answer (`putBscListings` discards it and the
  push reads the sheet back), so its shape cannot break a push.
- The photo upload: captured (status 200, verdict ok). The answer is an
  object with `name`, `objectKey` and `url` (strings), which the fake's
  `photoAnswer` already matched.

The write is real: a PUT makes or changes a listing on the account that
signed in, a photo upload stores a real image. `recorder undo-write --request
<the same file>` mirrors NB's delist: a fresh sheet read, then the card's row
at `availableQuantity: 0` (a second real write: dry run unless `--yes`), and
only when that row carries the capture's SKU, then one sheet read to report
whether the row is down. A photo upload has no API undo
(README, "Undoing a capture").

## App seams

- Convex: `apps/web/convex/lib/bscHttp.ts` exports `bscApiBase(env)` and
  `bscFetch()`. It returns the fake base only when
  `NEONBINDER_BSC_API_BASE` is set AND `TESTING_RESET_SECRET` is set AND the
  URL is the fake's root origin, https, on the fake's own Cloud Run service
  (host starts `neonbinder-fake-bsc-`, ends `.run.app`; a tagged revision or
  any other service is refused); otherwise the real host. A test deployment
  whose URL or key fails these checks is misconfigured and sends nothing.
  Fake mode adds `x-nb-fake-bsc-key` from `NEONBINDER_FAKE_BSC_KEY` and the
  Google ID token twice: `X-Serverless-Authorization: Bearer <token>` (for
  Cloud Run IAM) and the same signed token bare in `x-nb-fake-id-token`, whose
  signature the fake verifies itself. Both `bscFetch` and the `__fake/`
  control calls send them.
  No other file may name a BSC host.
- Browser service: `services/browser/src/bsc-endpoints.ts` resolves the API
  base and identity authority from `NEONBINDER_FAKE_BSC_URL`. If that is set
  while `ENVIRONMENT=prod`, the process refuses to boot. `/health` reports
  `bscTarget: "real" | "fake"`. As built: authority
  `<FAKE>/identity/identity.buysportscards.com/b2c_1a_signin`, API base
  `<FAKE>/api`; the B2C `redirect_uri` stays the real SPA's (never fetched;
  the fake echoes whatever the authorize carried). Every request to the fake
  (identity and API) goes through `src/bsc-fetch.ts`, which adds
  `x-nb-fake-bsc-key` from `NEONBINDER_FAKE_BSC_KEY` and, on https only, the
  runtime SA's Google ID token (ADC, audience = the fake's origin) twice:
  `X-Serverless-Authorization: Bearer <token>` and bare in
  `x-nb-fake-id-token`. The URL must be https on the fake's own Cloud Run
  host (`neonbinder-fake-bsc-*.run.app`, default port, no tag URL, no
  userinfo); http or https on loopback is allowed for local runs and tests.
  Anything else refuses to boot, and `bscFetch` adds the fake headers only to
  that pinned origin.
  `bscFetch` also holds a 429 breaker: process-wide against real BSC, per
  credential key against the fake.

## BSC call breaker (`bscFetch`)

Every BSC API call from Convex goes through `bscFetch`. It checks one
breaker before each call: the gate of the **key** the call lands in (NEO-628,
below). It opens the breaker on any 429 (honouring `Retry-After`) or on a run
of 5xx or timeouts on any endpoint, and enforces a token bucket against
BuySportsCards (none against the fake). A 429 is never retried.

As built (`apps/web/convex/bscCallGate.ts`, policy in
`convex/lib/bscCallGatePolicy.ts`, one `marketplaceCallGates` row per key):

- **Gate key = the rate-limit domain** (`convex/lib/bscGateKey.ts`). Against
  **real BuySportsCards** there is one key, `"deployment"`: its 429s come from
  BSC's load balancer on a public, token-less endpoint, so the limit is by
  egress IP and every user on a deployment shares it. Against **the fake**
  there is one key per fake namespace, `ns:<namespace>` (one per test user,
  `^ns:[a-z0-9][a-z0-9-]{0,99}$`), so a 429 or a run of failures injected into
  one user's namespace closes only that user's gate and the `@bsc-breaker`
  specs can run in the normal shard pool. A call with no namespace of its own
  (a deployment prefix `<convexSlug>-`, or a deployment that cannot form one)
  is `"deployment"` on the fake too. The key is checked by one helper
  (`gateScopeFor`) on every row read and insert, which fails closed: an `ns:`
  key is accepted only when the deployment is on the fake. Each key keeps the
  behaviour below unchanged. **One value feeds both the key and the
  `x-nb-fake-ns` header** (`bscCallDomainFor`): token-bearing calls use the
  token owner's namespace, so a call is never keyed on one namespace and sent
  as another.

- Bucket: 60 a minute, burst 10 against BuySportsCards. **None against the
  fake**: no wait and no `throttled` refusal, ever, and a healthy
  grant writes nothing; only the breaker below applies. A wave (the
  fetch-time team lookup) acquires once per wave of up to 10; every other
  call acquires one. Against BuySportsCards a wait over 15 s is refused
  (`throttled`) and writes nothing.
- 429 ladder unchanged from PR 451 (15 s doubling to 120 s, or Retry-After up
  to 10 min; streak resets after 15 min). Failure ladder: 5 failures in a run
  (a run resets after 5 min idle) open it for 30 s doubling to 300 s.
- Failures: 5xx, timeouts, network errors, and a 403 on the three catalogue
  reads (filters, results, card-listing). Not failures: other 4xx, the
  fake's 501 `x-nb-fake: unrecorded`, and its 503 `x-nb-fake: loading`.
- Half-open: after a window, one probe is granted, under a lease of 120 s
  (longer than the longest per-attempt timeout, the seller sheet's 90 s);
  everyone else is refused `probing`. The probe's success closes it; its
  failure re-opens it, escalated. A probe that waited for a token is checked
  after the wait only against a window opened meanwhile, never its own
  lease. A probe that ends with nothing to report (a neutral answer, or a
  throw before it was sent) hands its lease back at once; no token is
  refunded.
- Control calls (`__fake/...`, including `__fake/health`) are not gated: a 30 s timeout per
  attempt and one retry on a network error or a 503 (honouring Retry-After,
  at most 5 s), never on a timeout. `/api` calls are never retried there.
- A refusal sends nothing: `bscFetch` answers 429 with `Retry-After` and
  `x-nb-bsc-breaker: open|probing|throttled`, or 503 with
  `x-nb-bsc-breaker: gate_unavailable` when the gate itself cannot be read
  (fail closed).
- `bscCallGate:clearForTesting({key})` (internal, refused without
  `TESTING_RESET_SECRET`) deletes exactly the one `ns:` row it is given, for
  the breaker fault specs' teardown, and refuses `"deployment"`.
  `testing:clearBscCallGate` clears the caller's own `ns:` key (derived from
  the verified Clerk subject; there is no key argument), and
  `testing:resetMyTestState` clears it with the caller's namespace. The Set
  Builder reset still drains every row, whatever its scope, first.
- **The background team lane** (`bscTeamPool`, one slot, no caller identity)
  carries the Clerk subject of the operator who queued each card (`queuedBy`,
  set by the server's enqueue callers, kept across re-enqueue, and stored ONLY
  when the deployment is wired to the fake: on real BSC `enqueueBscTeamChecks`
  drops it, so no subject sits in the pool's args or completion context) and asks in
  that user's namespace behind that user's key. A blocked `ns:` key defers the
  card at once (the one slot is every shard's); only the `"deployment"` key is
  waited out in the slot (`BSC_TEAM_WAIT_IN_SLOT_MAX_MS`). An item with no
  `queuedBy` (queued before NEO-628, or on real BSC) keeps the prefix and `"deployment"`.
- `bsc_gate_opened` logs the key kind (`deployment` or `ns`), never the
  namespace.

## Module seams inside the fake (agreed between builders)

### Namespace (`src/namespace.ts`, owned by the server builder)

- `namespaceFromUsername(username: string): string | null`: the namespace is
  the part between `nb+` and `@fake.invalid`, lower-cased, matching
  `^[a-z0-9][a-z0-9-]{0,99}$` (so `<convexSlug>-<userTag>`). Anything else is
  null and the sign-in is refused.
- `matchesSelector(ns, {ns?, prefix?})`: exact namespace, or `startsWith`.
  Callers resetting a whole deployment pass `prefix: "<convexSlug>-"` (with
  the dash, so one slug never matches another that starts with it).

### Identity (`src/identity/index.ts`, owned by the identity builder)

The server imports exactly these and nothing else from `src/identity/`:

```ts
import type { Router } from "express";
/** Mounted at `/identity`, behind the same auth + faults middleware as `/api`. */
export const identityRouter: Router;
/** The namespace of a live (unexpired) access token this fake issued, else null. */
export function namespaceForToken(accessToken: string): string | null;
/** Optional: drop sessions/tokens for `/__fake/reset-all` only ({} = all); never on `/__fake/reset`. */
export function resetIdentity(sel: { ns?: string; prefix?: string }): void;
```

As built (identity builder):

- `namespaceForToken` also accepts a whole `Bearer <token>` value, and gives
  null for a refresh token, an id token, an expired or a revoked token.
- `resetIdentity(sel)` revokes every access token, refresh token, auth code
  and SSO cookie issued to the selected namespaces before the call, and drops
  their sign-in pages. Revocations live in memory (a restart forgets them; the
  tokens then run out on their own clocks).
- Extra exports, not needed by the server: `configureIdentity({tokenSecret?,
  now?, namespaceFromUsername?, log?})` replaces the singleton (tests), and `createFakeIdentity` (the pure core in
  `src/identity/b2c.ts`, which services/browser's contract test loads).
- The Router parses its own urlencoded bodies; no body parser is needed in
  front of it (a `{}` left by an upstream parser is fine).
- Behaviour: `fake-bsc-password` signs in; any other password (`wrong-password`
  included) or a username `namespaceFromUsername` rejects gets HTTP 200
  `{"status":"400","message":"Your password is incorrect."}`, never echoing the
  username. A bad SelfAsserted transaction or csrf is HTTP 400 plain text (an
  integration fault, not a rejection). Authorize needs `response_type=code`
  and S256 PKCE; `prompt=login|select_account` always serves the form; no
  prompt plus a live `x-ms-cpim-sso:fake-bsc_0` cookie answers 302
  `#state=&code=` and re-issues the cookie (Max-Age 62 days, sliding);
  `prompt=none` without one answers `#error=interaction_required`.
  `/confirmed?rememberMe=true` sets that cookie. Codes last 5 minutes and are
  bound to client_id, redirect_uri and the PKCE challenge; single use is best
  effort (per instance, until a restart). Token
  answers carry `expires_in: 3600` and `refresh_token_expires_in` counting
  down from 86400 from the sign-in (password or silent) that opened the window;
  the refresh grant always returns a new refresh token (same absolute window,
  rotation counter + 1) but is lenient: any unexpired, validly sealed refresh
  token for the client is accepted, including one already rotated. Replay
  protection is not a goal of a test fake.
- Stateless, because the fake runs min 0 / max 1 instances and restarts after
  every idle gap. Access tokens, refresh tokens, auth codes and SSO cookies
  are sealed payloads `{kind, ns, exp, iat, rot?, client, scope, ...}`:
  AES-256-GCM (its auth tag is the MAC that is verified) under an HKDF key
  derived from `FAKE_BSC_ADMIN_KEY`. `namespaceForToken` verifies and decodes;
  nothing is looked up, so a session the seed stored in Convex and the browser
  service survives any number of restarts. The admin key, not the caller key,
  because Convex and the browser service hold the caller key and must not be
  able to mint tokens. No new secret: rotating `FAKE_BSC_ADMIN_KEY` signs
  every fake session out (re-seed). Without the variable (local tests only;
  config refuses to boot without it) the key is random per process. Only the
  sign-in page's transaction (minutes long), the best-effort spent-code set
  and the reset revocations live in memory.

The server reads the BSC token from `Authorization: Bearer <token>` and
answers 401 on a seller or catalogue endpoint when `namespaceForToken` gives
null. `card-listing` is public on real BSC, so it needs no BSC token; a
request without one is namespaced by the optional header `x-nb-fake-ns` when
present (a fault or miss with no namespace otherwise matches every
namespace's rules that name its `cardId`).

Convex (`bscFetch`, fake mode only, never in real mode) sends `x-nb-fake-ns`
on a request with no BSC token: the caller's namespace
(`fakeBscNamespaceFor`) when the action runs as a signed-in user (a fetch-time
team lookup), else the deployment prefix `<convexSlug>-`
(`fakeBscPrefixFor`), for a call with no user. The background team lane
carries the queuing operator (`queuedBy`, NEO-628) and uses THEIR namespace;
only an item with none falls back to the prefix. The BSC call gate is keyed on
the same value (`bscCallDomainFor`). Both match `^[a-z0-9][a-z0-9-]{0,99}$`. **Server side (done):** a value ending in
`-` is a prefix, not a namespace: its faults are the card-scoped rules of
every namespace under that prefix (rules without a `cardId` never apply), and
its misses are recorded under the prefix. A miss read includes a prefix's list
when the selection overlaps it (`?ns=` under the prefix, or a `?prefix=`
inside it or containing it); such an entry carries `ns: null` and
`prefix: "<prefix>"`. `POST /__fake/reset {prefix}` clears the `needs-model`
entries of the prefix lists inside the selection (catalogue entries stay, as
above); `{ns}` leaves them. The value is read strictly
(`readHeaderScope` in `src/namespace.ts`): the whole value must match the
pattern above and a prefix must be at least 3 characters, like a `{prefix}`
selector; anything else is read as no header. A BSC token always wins over the
header.

### Test controls from Convex (`apps/web/convex/testing.ts` → `fakeBsc.ts`)

`testing.ts` derives every namespace itself (`<convexSlug>-<userTag>`, the
tag being 12 hex digits of a hash of the Clerk subject) and calls these
internal actions in `apps/web/convex/fakeBsc.ts`, which send them on to the
fake's run-scoped endpoints unchanged:

```ts
internal.fakeBsc.resetNamespace({ ns: string })                 // POST /__fake/reset {ns}
internal.fakeBsc.resetPrefix({ prefix: string })                // POST /__fake/reset {prefix}, "<convexSlug>-"
internal.fakeBsc.setFaults({ ns: string, rules: FaultRule[] })  // POST /__fake/faults {ns, rules}
internal.fakeBsc.addOrder({ ns: string, order: FakeOrder })     // POST /__fake/orders {ns, order}
```

`FaultRule` is the shape under "Faults"; `testing.ts` has already bounded it
(1-20 rules, `pathTemplate` a plain BSC path template, `delayMs` <= 120000,
`ttlS` <= 3600, `times` 1-1000). `FakeOrder` is NB-side vocabulary that the
fake renders into BSC's order wire shape (what `convex/lib/bscOrders.ts`
parses: `orderId` synthesised, `orderNo`, `orderStatus`, `orderDate`,
`orderItems[].{card.id, cardId, condition, orderQuantity, price (dollars),
sellerSku, productType: "raw"}`):

```ts
type FakeOrder = {
  orderNo?: string;        // default: synthesised
  status?: string;         // default "READY_TO_SHIP"
  orderDateMs?: number;    // default: the fake's clock
  items: Array<{ cardId: string; condition: string; quantity: number; priceCents?: number; sellerSku?: string }>; // 1-50
};
```

`POST /__fake/orders` takes `{ns, order}` (or `{ns, orders: [...]}`, 1-20) and
answers `{ok: true, orderId (when one order), orderIds: string[], orders:
[{orderId, orderNo, status, items: [{cardId, condition, quantity, priceCents,
sellerSku}]}]}`. A selling status (anything but `CANCELLED` and unknown
statuses) lowers the namespace's matching listing by the quantity, as BSC
does; the price defaults to the listing's price, else 25 cents.

**Shipments (NEO-810).** Every order detail carries `shipments: []` until it
ships, and one entry per package after. An entry has exactly the keys of
`apps/web/convex/lib/__fixtures__/bsc-order-redacted.json`'s shipment:
`shippedDate` (BSC's six-digit timestamp, `2026-12-14T15:30:05.123000`),
`bscShipped: true`, `trackingNumber`, `active: true`; there is **no carrier
field**, because the fixture has none. Beside them the entry carries a
`shippingLabel` object, which the real payload has (the fixture's note lists
it) but whose keys no fixture shows: the fake's is a **synthetic address**
(`{name, street1, city, state, zip, country}`, the keys are the fake's own) so
NB's parser can prove it drops it. UNVERIFIED: that a not-yet-shipped order
answers `shipments: []` (the fixture is a shipped order).

```ts
// POST /__fake/orders/ship {ns, orderId | orderNo, trackingNumber, shippedDateMs?}   (run-scoped, rules 1 and 2)
//   trackingNumber: 1-64 printable ASCII characters (the fake also takes ones NB must refuse)
//   shippedDateMs:  default the fake's clock
// -> 200 {ok: true, orderId, orderNo, status, shipments: <count>}
```

The order's `orderStatus` becomes `SHIPPED` (`PARTIALLY_REFUNDED_SHIPPED` for
a partially refunded one), which is the status change NB's poll watches
(`seller/order/history` lists it, `status: ["SHIPPED"]` filters on it). A
second call on a shipped order adds another package (at most 5, then 409).
`404` for an unknown order, `409` for an `orderNo` that matches more than one
order in the namespace (`"orderNo matches more than one order; use orderId"`;
`orderNo` is not unique, so the fake never picks the first), `409` for a status
that does not ship (`CANCELLED`, unknown ones), `400` for a malformed body. `FakeOrder` also takes `shipments?:
[{trackingNumber, shippedDateMs?}]` (1-5) for an order that arrives already
shipped; it needs `status: "SHIPPED"` or `"PARTIALLY_REFUNDED_SHIPPED"`.

### Recorder sign-in (`services/browser`, owned by the browser builder)

As built in `services/browser/src/bsc-signin.ts` (the recorder codes to this):

```ts
export async function bscPasswordSignIn(input: {
  username: string;
  password: string;
  authority?: string;              // default: resolveBscEndpoints(fetchOptions.env).authority
  onStep?: (step: BscSignInStep) => void;
  fetchOptions?: BscFetchOptions;  // { env?, scope?, endpoints?, mintIdToken?, now? }
  stepTimeoutMs?: number;
}): Promise<{ tokens: BscTokenSet } | { error: string; diagnostic?: LoginDiagnostic; credentialRejected?: boolean }>;
// BscTokenSet: { token, expiresAt /* epoch ms */, refreshToken?, refreshExpiresAt?, ssoCookies?, ssoExpiresAt? }

// One B2C refresh grant, shared with BscAdapter.refreshAccessToken. Sent once;
// a network failure or timeout throws. Logs status and B2C's error code only.
export async function bscRefreshGrant(input: {
  refreshToken: string;
  authority?: string;              // default: resolveBscEndpoints(fetchOptions.env).authority
  fetchOptions?: BscFetchOptions;
  stepTimeoutMs?: number;
}): Promise<
  | { ok: true; tokens: BscTokenSet }
  | { ok: false; status: number; reason: "refused" | "rate_limited" | "server_error" | "unexpected_status" | "no_access_token"; reauthRequired: boolean }
>;
```

The recorder loads the compiled modules at run time from
`services/browser/dist/` (`bsc-signin.js` for `bscPasswordSignIn` and
`bscRefreshGrant`; `bsc-endpoints.js` for `resolveBscEndpoints` and
`bscApiHeaders`), so `services/browser` must be
built first (`npm ci && npm run build` there). It passes
`fetchOptions: {env: {}}` and the real endpoints, so a fake URL in the
operator's shell can never redirect a recording, and it never names a BSC
host itself. It never bundles or copies the browser source.

## Auth details (server builder)

- Cloud Run verifies `X-Serverless-Authorization` and removes the token's
  signature before the container sees it ("This removes the signature before
  passing the token to the user container"), so the fake never reads that
  header. Its identity comes only from `x-nb-fake-id-token` (a bare JWT;
  `Bearer <jwt>` is accepted too), which Cloud Run passes through untouched:
  - the token must have a signature, and the fake verifies it with
    google-auth-library against `FAKE_BSC_AUDIENCE` (the fake's origin, e.g.
    `https://<service>.run.app`), on Cloud Run and off it;
  - then `iss`, `exp`, `aud`, `email_verified` and `email` are checked;
  - anything else (missing header, unsigned or forged token, wrong audience)
    is 401; a verified email not on `FAKE_BSC_ALLOWED_CALLERS` is 403.
- `FAKE_BSC_AUDIENCE` is required (boot refuses without it) unless
  `FAKE_BSC_LOCAL_DEV_BYPASS` is on, and must be an origin.
- The fake refuses to boot when `ENVIRONMENT=prod`.
- Not yet confirmed on a deployed revision: that `Authorization` (the BSC
  token) reaches the container untouched when `X-Serverless-Authorization`
  is also sent. The doc says only that `X-Serverless-Authorization` is the
  one checked. The first deploy must confirm it (a profile read through the
  fake proves it).
- Cold start: the server loads the recordings and write captures from the
  store, restores the durable misses ("Durable misses"), and only then
  listens. Cloud Run gives a container full CPU until its port opens and
  holds requests until then, while work done after `listen` runs only while
  a request is in flight; loading first keeps the boot inside the startup
  probe and means no request is answered from a half-loaded state. A
  recordings or captures load failure exits the process without listening.
  The app still supports a `loading` state (`/__fake/health` `loading: true`)
  for a server that listens before its load finishes (tests, any future async
  load); the boot never uses it today, so health answers `loading: false`
  from the first request. In that state `/api/*` and `GET /__fake/misses`
  are HELD, after auth, until the load finishes, and then answered normally
  (a 503 on `/api` would count against Convex's BSC call gate). Only a hold
  past 25 s answers 503 with `x-nb-fake: loading` and `Retry-After: 2`. The
  admin uploads that read the loaded state (`/__fake/recordings`,
  `/__fake/write-captures`, `/__fake/drift-compare`) answer that 503 at once;
  while the durable misses are still restoring (only after a deferred
  restore), `/__fake/recordings` and `/__fake/reset-all` are held until it is
  done ("Durable misses", the same 25 s cap).
  `/__fake/reset`, `/__fake/faults`, `/__fake/orders` and the identity
  endpoints never wait.
- `FAKE_BSC_LOCAL_DEV_BYPASS=1` skips the ID-token check only (keys are
  still required); the server refuses to boot with it when `K_SERVICE` is set.
- `/__fake/health` needs the ID token and caller key like the rest (Cloud Run's
  default TCP startup probe needs no route). It answers `{ok, loading,
  instanceId, revision, manifestVersion, allowlistVersion, recordings, writeCaptures:
  {missing: [<write endpoint>, ...]}}`. `missing` lists the required write
  endpoints that have no stored capture: BSC's two (`PUT seller/bulk-upload`,
  the photo-upload POST) and the eBay writes in `EBAY_REQUIRED_CAPTURES`
  ("Write and read captures (eBay)"), each by its capture name; the boot also
  logs `write_captures_missing`. The E2E seed fails on a non-empty list (see
  "Convex internal action for CI"). While `loading` is
  true the captures are not in yet, so health answers `writeCaptures:
  {loading: true}` with no `missing` field: a cold start never names an
  endpoint as missing, and a reader that ignores `loading` finds no list and
  fails closed rather than reading "none missing".

## Storage layout (bucket or local directory)

- `manifest.json`: `{schema:1, version, allowlistVersion, updatedAt,
  entries: {<key>: {object, pathTemplate, recordedAt}}}`. Each upload writes
  the recording objects, then `manifests/<version>.json` and a new
  `manifest.json` (GCS generation precondition), and swaps the in-memory
  catalogue: auto-promoted.
- **Entry cap:** a manifest holds at most 5,000 entries
  (`MAX_RECORDINGS_TOTAL`). The boot reads every recording before it listens
  ("Cold start"), so the cap keeps that read at roughly 10-20 s, well inside
  the startup probe. An upload that would add a key past it is refused whole
  with 409 `{error: "catalogue full", total, max}` and nothing is written;
  the log line (`recordings_refused`, `reason: "catalogue_full"`) carries
  counts only, never a key or body. A key the manifest already holds, or one
  repeated within the upload, counts once, so re-recording a held key is
  always taken (even on a manifest already over the cap). The check runs
  inside the in-process write chain and again after a manifest conflict
  re-read, so a second writer cannot push it past. The boot itself never
  refuses an oversize manifest (that would only crash-loop).
- `recordings/v<allowlistVersion>/<key>.json`: `{key, allowlistVersion,
  request:{method,path,query,body}, response:{status, body}, recordedAt}`.
- `write-captures/<endpoint slug>.json`: the latest capture per write endpoint.
- `misses/v<allowlistVersion>/{ns/<ns>|prefix/<prefix>|anon}/<key>.json`:
  durable catalogue misses (see "Durable misses"), deleted by generation.
- Recordings of another allowlist version, or whose key does not recompute,
  are skipped at boot and logged as a count.

## Probe, drift and ops wiring (devops, NEO-552)

Added by the devops builder; the workflows and Terraform are built to this.

### Browser service `POST /probe/bsc` (IAM-gated like every route)

Built in `services/browser/src/routes/bsc-probe.ts`.

- Body: `{username, password}` is read ONLY when `bscTarget` is `fake` (CI sends
  `nb+probe-ci@fake.invalid` / `fake-bsc-password`; an empty body uses that
  same pair). When `real`, the body is ignored and the service signs in with
  the stored canary account in Secret Manager (the one the 30-minute login
  canary uses); no BSC credential is ever sent from CI. A `real` probe outside
  `ENVIRONMENT=prod` answers 409 and calls nobody.
- It runs: a fresh B2C password sign-in (never the cached token), then the
  pinned reads in order: `search/bulk-upload/filters`, `search/bulk-upload/results`,
  `marketplace/card/:id/card-listing`, `marketplace/user/profile`,
  `seller/bulk-upload/results` (one facet), `seller/order/history` page 1.
  Each body is checked by the same acceptance the production parser needs.
  Request bodies are exactly what Convex sends for the same call. It stops at
  the first `bsc_unavailable` read. Always HTTP 200 when it ran.
- Not run: 409 (real target outside prod), 429 + `Retry-After` (at most one
  probe a minute per process), 400 (half a credential pair on the fake), 400
  "The fake BSC accepts only fake accounts" (a username on the fake that is not
  `nb+<ns>@fake.invalid`).
- Response: `{ bscTarget: "real"|"fake", outcome, signIn: {ok}, catalogue: {ok,
  status}, parser: {ok}, shapes, requests, steps, durationMs, detail? }`.
  - `outcome` is one of `ok`, `skipped_paused` (real target, BSC paused via
    `NEONBINDER_PAUSED_PLATFORMS`: no call was made; the verdict passes with a
    warning), `signin_failed`, `bsc_unavailable` (429, 5xx, timeout or network,
    in sign-in or any read), `catalogue_non_2xx`, `parser_rejected`. The
    `catalogue` leg covers every pinned read, seller reads included: the first
    failing read decides `outcome`, `catalogue.status` is its status (the
    filters status when all pass), and `detail` names the step.
  - `shapes` maps the endpoint's path template (the keys listed above) to
    `{<key.path>: <type>}`: paths without the `$.` root (`results[].orderId`;
    the root is `$`), arrays collapsed to `[]`, unions as `number|null`. Key
    paths and types only, never values. As built: each read reports ONLY an
    allowlist of the paths NB's parsers read, plus their ancestors
    (`SHAPE_PATHS` in `bsc-probe.ts`: the catalogue lists equal `sanitise.ts`
    SPECS, the seller lists equal `drift.ts` READ_PATHS, the sheet also in its
    `{results: [...]}` form; a browser test checks the parity). Every other
    key, at any depth, is dropped unseen, so no `{*}` path is ever reported
    and a map keyed by a username, email or id cannot reach the public drift
    artifact. A change to either list must change the other. Sign-in shapes are NOT in `shapes` (the fake's identity is
    synthesised); they appear only as step verdicts.
  - `requests` maps each catalogue template to its canonical request
    `{method, path, query, body}` (keys sorted recursively), the input to
    `src/requestKey.ts`, so drift-compare can find the recording it compares.
    The drift workflow forwards `{shapes, requests}` (decided, NEO-552).
  - `steps`: `[{step, status, ms, parsed, failure?}]` for `sign_in.authorize`,
    `sign_in.self_asserted`, `sign_in.confirmed`, `sign_in.token` and each read.
  - `detail` carries no secret or response data.
- `GET /health` includes `bscTarget`. `.github/scripts/bsc-probe-verdict.sh`
  judges both and is the single definition of pass.
- Env the browser service reads on a fake revision: `NEONBINDER_FAKE_BSC_URL`
  (the fake's origin) and `NEONBINDER_FAKE_BSC_KEY` (the caller key, mounted
  from Secret Manager `fake-bsc-caller-key`). Never set on prod: a process
  with `NEONBINDER_FAKE_BSC_URL` set and `ENVIRONMENT=prod` refuses to boot.

### Fake `POST /__fake/drift-compare` (admin)

- Body `{shapes, requests}` as above (both from the prod probe; `requests`
  maps each catalogue template to its canonical request, so the fake finds the
  matching recording). Response `{outcome: "ok"|"shape_drift", paths: [...]}`
  (`paths` = key paths that differ). Caller: the dev CI deployer, daily.
- As built (server builder): the response is `{outcome, paths, endpoints:
  [{endpoint, verdict, paths}]}`. `outcome` may also be
  `"unrecorded pinned key"` (a pinned request has no recording, or an
  endpoint has no recordings at all): the fake cannot judge it, so the
  verdict script should treat it as a warning, not a pass. Top-level `paths`
  are `"<endpoint> <key.path>"`. Recorded endpoints compare allowlisted paths
  only; `marketplace/user/profile`, `seller/bulk-upload/results` and
  `seller/order/history` compare the paths NB's parsers read against the
  synthesis; any other key is `not_compared`. The probe dialect (`$` root,
  `[]`, `{*}`, `a|b` unions) is read as described above; a `{*}` path is
  ignored. A path missing from the probe is drift only when its parent is
  present, and never for an array's items.
- The seller sheet has two root forms, both read by NB (`bscSeller.ts`
  `fetchBscSellerSheet`: a bare array, or `{results: [...]}`). A probe of the
  wrapped form is unwrapped (`results` → root, `results[]…` → `[]…`) before
  it is compared, so either form is `ok` and drift paths are named in the
  bare form. An object root without a `results` array is drift.
- The sheet's served shape has two parts. Paths every row carries (a blank
  row's) are required: missing from the probe while their parent is present
  is drift. Paths only a listed row carries (`[].sellerSku`,
  `[].sellerImgFront`, `[].sellerImgBack`) are type-checked when the probe
  has them and never required, since the probe account lists nothing. The
  market prices (`[].lastSoldPrice`, `[].leastPriceForType`) are the same:
  BSC leaves them off a card with no sales, so absence is never drift, and the
  probe's parser check does not look at them.

### Fake service environment (set by Terraform)

`FAKE_BSC_CALLER_KEY`, `FAKE_BSC_ADMIN_KEY` (Secret Manager; the admin key
also keys the identity's sealed tokens, so it must be stable across
revisions),
`FAKE_BSC_ALLOWED_CALLERS`, `FAKE_BSC_ADMIN_CALLERS` (comma-separated SA
emails), `FAKE_BSC_BUCKET` (recordings bucket name), `FAKE_BSC_AUDIENCE`
(the service's own origin; required), `ENVIRONMENT`. Listens on
`PORT` (8080). `GET /__fake/health` needs the ID token and caller key like the rest.

### Convex internal action for CI

`fakeBsc:reportMisses` (internal action, no args) returns
`{ok: true, skipped, misses: [{method, path}]}` for this deployment's
namespace prefix, read from the fake (`skipped: true`, no misses, outside fake
mode), or `{ok: false, status?, error}` when the fake could not be read.
CI calls it with the preview deploy key so no admin key is on the runner.

`fakeBsc:writeCaptureStatus` (internal action, no args) reads the fake's
`/__fake/health` (caller auth only) and returns `{ok: true, skipped, missing:
[<required write endpoint>]}` (`skipped: true` outside fake mode), or `{ok: false,
status?, error}`, which includes a health answer with no `writeCaptures` field
(an older fake: never read as "none missing"). While the health answer
says `loading: true` (or `writeCaptures.loading: true`), the action asks
again with a bounded backoff (about 45 s of pauses in all); a fake still
loading after that is `{ok: false, error: "fake still loading"}`, never a
missing list and never "none missing". The E2E `seed` job runs it
before seeding and fails with an `::error::` naming `recorder capture-write`
when `missing` is not empty. The Convex control fetch (`fakeBscControlFetch`)
therefore needs no special case: the health route is under `__fake/...`.
Resolved (coordinator, 2026-11-14): `GET /__fake/misses?prefix=` needs only
rules 1 and 2 (see "Who may call it").

### First rollout order

See `README.md`, "First rollout". In short: Terraform apply (dev); seed the two
keys and set `NEONBINDER_FAKE_BSC_URL` and `FAKE_BSC_DEPLOY_ENABLED`; dispatch
the fake deploy; deploy a fake-aware browser revision (tagged, no traffic);
point a worktree Convex at it; run setup and the BSC specs and load the misses;
record the `probe-ci` pinned reads and the write captures; only then push the
PR. Until recordings exist every probe and E2E BSC call answers 501.

## Fake eBay (NEO-555)

The same service also fakes eBay. **It never contacts eBay.** It lives in
`src/ebay/`, shares the fake's auth, store, faults, misses, request key,
shapes, drift and write captures, and holds its seller state in memory per
namespace beside the BSC state. Every test deployment's Convex and the dev
browser service point at it (the cutover, PR B): see "PR B: how Convex and the
browser service use it" at the end of this section.

### Paths, one per real eBay host

| Real host | Fake path |
|---|---|
| `api.ebay.com` (REST APIs, the OAuth token endpoint, notification public key) | `<FAKE>/ebay/api/<same path>` |
| `apiz.ebay.com` (Commerce Identity) | `<FAKE>/ebay/apiz/<same path>` |
| `apim.ebay.com` (Commerce Media) | `<FAKE>/ebay/apim/<same path>` |

`auth.ebay.com/oauth2/authorize` (the consent page) has no fake path: the
consent is `POST /__fake/ebay/consent` (below). Every `/ebay` call needs
rules 1 and 2 of "Who may call it" (Cloud Run IAM, the caller key, the
verified ID token), exactly like `/api`. eBay's own `Authorization: Bearer`
carries the fake eBay token, as on BSC.

A path's **template** names its variable segments `:name`, prefixed with the
host part: `ebay/api/sell/inventory/v1/offer/:offerId/publish`. Templates are
what fault rules match, what misses and request logs show (never a SKU or an
id), and, with the method in front (`POST ebay/api/sell/inventory/v1/offer/:offerId/publish`),
the endpoint names that write captures and drift use.

### Recorded vs synthesised

| Row | Endpoint | Treatment |
|---|---|---|
| 5 | `GET ebay/api/sell/metadata/v1/shipping/marketplace/:marketplaceId/get_shipping_services` | Recorded (field allowlist `ebayShippingServices`) |
| 7 | `GET ebay/api/commerce/taxonomy/v1/category_tree/:categoryTreeId/get_item_aspects_for_category` | Recorded (field allowlist `ebayItemAspects`) |
| 14 | `POST ebay/api/identity/v1/oauth2/token` | Synthesised (sealed tokens, below) |
| 15 | `GET ebay/apiz/commerce/identity/v1/user/` | Synthesised per namespace and seller |
| 16 | `GET ebay/api/commerce/notification/v1/public_key/:publicKeyId` | Synthesised from a keypair derived from the admin key |
| 1-4, 6, 8-13 | Account, location, media, inventory, offers, orders | Synthesised from the namespace's seller state |

- Rows 5 and 7 are ordinary catalogue recordings: `src/sanitise.ts` holds
  their allowlists (public metadata only: row 5 keeps every field of eBay's
  `ShippingService` schema; row 7 keeps `localizedAspectName` and the
  `aspectConstraint` fields and drops `aspectValues` and
  `relevanceIndicator`, because a value list such as Player/Athlete runs to
  thousands of names and NB reads none of them), the request key is the usual one over the fake path
  (`ebay/api/...`, query included), and an unrecorded request answers 501
  `x-nb-fake: unrecorded` and is listed as a catalogue miss, owned by the
  user token's namespace, else the `x-nb-fake-ns` scope, else nobody. Adding
  these two allowlists changed no BSC spec, so `SANITISE_ALLOWLIST_VERSION`
  did not move. Both accept a user token or an app token.
- The recorder may replay exactly three eBay requests (`src/replayAllowlist.ts`),
  so only these are kept durably: `get_shipping_services` for `EBAY_US` with
  no query, and `get_item_aspects_for_category` on tree `0` with the query
  exactly `category_id=261328` (sports card singles) or exactly
  `category_id=261330` (sports card sets, NEO-1182). The two aspect reads are
  separate recordings, each with its own key: until one is recorded it answers
  501 and is listed as a miss, whatever the other holds. The BSC recorder
  refuses every eBay miss (`not_a_bsc_request`), and the eBay recorder every
  BSC one.
- Any other eBay request the fake has no model for answers 501
  `x-nb-fake: unrecorded` and is listed as `needs-model` with its method and
  template only. Never forwarded anywhere. The order list answers only the
  filter NB sends (below); any other filter is `needs-model`.

### Tokens (row 14)

`POST ebay/api/identity/v1/oauth2/token`, form-encoded, `Authorization: Basic
base64(client_id:client_secret)`. The fake's app is fixed and public
(`FAKE_EBAY_CLIENT_ID`, `FAKE_EBAY_CLIENT_SECRET` in `src/ebay/tokens.ts`);
a wrong pair answers 401 `{error: "invalid_client"}`.

| Grant | Body | Answer (200) |
|---|---|---|
| `authorization_code` | `code`, `redirect_uri` (any non-empty RuName) | `{access_token, expires_in: 7200, refresh_token, refresh_token_expires_in: 47304000, token_type: "User Access Token"}` |
| `refresh_token` | `refresh_token`, `scope?` | `{access_token, expires_in: 7200, token_type: "User Access Token"}` (the refresh token is not rotated, as on eBay) |
| `client_credentials` | `scope?` (only `https://api.ebay.com/oauth/api_scope`) | `{access_token, expires_in: 7200, token_type: "Application Access Token"}` |

- Refusals are RFC 6749 bodies `{error, error_description}`: a bad, spent or
  expired code or refresh token is 400 `invalid_grant`; a scope the session
  was not granted (below) is 400 `invalid_scope`; any other grant is 400
  `unsupported_grant_type`; a missing field is 400 `invalid_request`.
- **Scopes (NEO-1124).** A session holds what its consent named (`scope` on
  `/__fake/ebay/consent`, sealed into the code and both tokens), else NB's
  five (`EBAY_SCOPES`); `commerce.shipping` is never among the five. A refresh
  with no `scope` keeps the session's scopes. A refresh with `scope` may name
  any of them, or a `sell.*` one's `.readonly` form; its access token holds
  only what it named. The refresh token is unchanged either way.
- Stateless and sealed, like the BSC identity: AES-256-GCM under an HKDF key
  derived from `FAKE_BSC_ADMIN_KEY` (its own label), so a stored session
  survives every restart. Tokens are opaque strings starting `v^1.1#fake#`.
  A user token names `{ns, seller}`; `seller` is `main` or `alt` (a second
  eBay account for the same NB user, the account-switch case). Access 2 h,
  refresh about 18 months, codes 5 minutes and single use (per instance,
  until a restart), app tokens 2 h.
- `/__fake/reset` never drops tokens. `/__fake/reset-all` revokes every
  token issued before it.
- A seller call with no live user token answers 401 with eBay's OAuth body
  `{errors: [{errorId: 1001, domain: "OAuth", category: "REQUEST", message:
  "Invalid access token", ...}]}`. Rows 5, 7 and 16 also take an app token.

### Consent and seller seeding (test controls, rules 1 and 2)

- `POST /__fake/ebay/consent {ns, seller?: "main"|"alt", scope?}` answers
  `{code, expiresIn: 300}`: a single-use authorization code for that
  namespace's seller, which the normal code grant exchanges. `scope` is the
  consent URL's space-separated list (the five, their `.readonly` forms and
  `commerce.shipping`; anything else is 400 `{error: "scope"}`); without it
  the session holds the five. This replaces the eBay
  consent page in fake mode (PR B's testing route
  `/testing/fake-ebay/authorize` calls it and hands the code to the usual
  completeConnect path).
- `POST /__fake/ebay/seller {ns, seller?, optedIn?, fulfillmentPolicies?}`
  seeds the seller's shipping policies, which NB never creates (NEO-423):
  `fulfillmentPolicies` is 1-10 `{name, costType?: "FLAT_RATE"|"CALCULATED",
  services: [{code, costCents?, freeShipping?, carrier?}] (1-5)}`. Seeding
  policies opts the seller in unless `optedIn: false`. Answers `{ok,
  fulfillmentPolicyIds: [...]}` in the order given. A name already held is
  refused 409.
- `POST /__fake/ebay/orders {ns, seller?, order}` (or `orders`, 1-20). See
  "Orders".
- `POST /__fake/ebay/fulfillments {ns, seller?, orderId, trackingNumber,
  carrierCode, shippedDateMs?}`. See "Orders", "Shipping fulfilments".
- `/__fake/reset {ns}|{prefix}` clears the eBay seller state of the selected
  namespaces with the rest of their run state; tokens survive.

### Identity, public key (rows 15, 16)

- `GET ebay/apiz/commerce/identity/v1/user/`: `{userId, username,
  accountType: "INDIVIDUAL", registrationMarketplaceId: "EBAY_US", status:
  "CONFIRMED"}`. `userId` (`^[A-Za-z0-9._-]{1,64}$`) and `username` are
  derived from the namespace and seller, so every namespace and each of its
  two sellers is a distinct eBay account. No personal data is synthesised.
- `GET ebay/api/commerce/notification/v1/public_key/:publicKeyId` (app token):
  for the fake's one key id (`FAKE_EBAY_PUBLIC_KEY_ID`), `{algorithm:
  "ECDSA", digest: "SHA1", key: "<PEM, P-256>"}`; any other id is 404. The
  keypair is derived from `FAKE_BSC_ADMIN_KEY`, so it is stable across
  restarts; `src/ebay/notificationKey.ts` can sign a notification body the
  way eBay does (`X-EBAY-SIGNATURE`) for tests.

### Order notices (Notification API, NEO-1118)

Built from eBay's Notification OpenAPI contract v1.6.7. **UNVERIFIED: nothing
in this section has been captured from real eBay.** `recorder ebay-notice
check` is what will confirm it. One thing has been observed (not captured): the
shipped notice's `data.itemMarkedShipped` wrapper, below.

Base `ebay/api/commerce/notification/v1`. The subscription calls take the
seller's user token (an app token is the 401); the topic takes an app token.

| Call | Answer |
|---|---|
| `GET topic/ORDER_CONFIRMATION` or `topic/ITEM_MARKED_SHIPPED` | 200 `{topicId, description, status: "ENABLED", scope: "USER", filterable: false, supportedPayloads: [{deliveryProtocol: "HTTPS", format: ["JSON"], schemaVersion: "1.0", deprecated: false}]}`. `authorizationScopes` and `context` are left out until captured. Any other topic id is a `needs-model` 501 |
| `GET subscription` | 200 `{href, limit: 20, total, subscriptions: [{subscriptionId, topicId, destinationId, status, creationDate, payload: {deliveryProtocol, format, schemaVersion}}]}`. With none, `total: 0` and an empty list (UNVERIFIED: eBay may leave the list out, so a reader must take a missing list as empty). Query parameters are ignored |
| `POST subscription` `{topicId, destinationId, status: "ENABLED"\|"DISABLED", payload: {deliveryProtocol: "HTTPS", format: "JSON", schemaVersion: "1.0"}}` | 201, no body, `Location` ending in the new subscription id |
| `POST subscription/{id}/enable` | 204 (also when already enabled, UNVERIFIED) |
| `DELETE subscription/{id}` | 204 |

The one accepted destination id is `FAKE_EBAY_NOTIFICATION_DESTINATION_ID`
(`src/ebay/notifications.ts`): `fa4e0000-0000-4000-8000-00000000de57`. The
fake models no destination or config calls (only the recorder's `setup` makes
them, on real eBay), and it never delivers a notice by itself.

Refusals, all UNVERIFIED (the ids are the contract's, the message text is the
fake's, and the order of the checks is the fake's):

| Status | errorId | When |
|---|---|---|
| 400 | 195027 | topic id missing, or neither `ORDER_CONFIRMATION` nor `ITEM_MARKED_SHIPPED` |
| 403 | 195011 | creating `ITEM_MARKED_SHIPPED` with a user token without `commerce.shipping` |
| 400 | 195007 | destination id missing or not the fake's |
| 400 | 195006 | status missing or not `ENABLED`/`DISABLED` |
| 400 | 195010 | delivery protocol not `HTTPS` |
| 400 | 195009 | format not `JSON` |
| 400 | 195008 | schema version not `1.0` |
| 409 | 195012 | the seller already has a subscription to the topic |
| 404 | 195013 | enable or delete of an unknown subscription |

409 195015 (destination not enabled) and 500 195000 are never raised by the
fake's own state, and 403 195011 only as above: script them with an
`ebayError` fault (the 195000 text stays the public key route's).

Subscriptions belong to the seller's state: `/__fake/reset` drops them.

#### `POST /__fake/ebay/order-notice` (rules 1 and 2)

`{ns, seller?: "main"|"alt", orderId, topic?}` answers `{body, signature}` for
an order the seller holds. `topic` is `ORDER_CONFIRMATION` (the default) or
`ITEM_MARKED_SHIPPED`; anything else is 400. `body` is the exact JSON string to post to the app;
`signature` is its `X-EBAY-SIGNATURE` header value, signed with the key the
public key route serves. 409 unless the seller has an `ENABLED`
subscription to the topic, 404 for an unknown order, 400 for a malformed body.
The order body (UNVERIFIED shape):

```ts
{ metadata: { topic: "ORDER_CONFIRMATION", schemaVersion: "1.0", deprecated: false },
  notification: { notificationId, eventDate /* the order's creationDate */, publishDate, publishAttemptCount: 1,
    data: { user: { userId, username },
            order: { orderId, orderLineItems: [{ orderLineItemId, listingId, quantity }] } } } }
```

`ITEM_MARKED_SHIPPED` (NEO-1124) is also 409 unless the order is `FULFILLED`.
Its body has no `data.user`. The `data.itemMarkedShipped` wrapper is observed
on production 2026-12-31 (only that it is an object). The field names inside it
come from eBay's published event spec, which shows them directly in `data`, and
are **UNVERIFIED**. The app's handler reads both.

```ts
{ metadata: { topic: "ITEM_MARKED_SHIPPED", schemaVersion: "1.0", deprecated: false },
  notification: { notificationId, eventDate /* shippedDate */, publishDate, publishAttemptCount: 1,
    data: { itemMarkedShipped: {
              publicUserId /* the order notice's data.user.userId */, username, orderId,
              lineItemId, itemId, transactionId /* = lineItemId */, trackingNumber, carrier, shippedDate } } } }
```

It names the order's first line and its latest shipping fulfilment. An order
injected as `FULFILLED` with no fulfilment has `trackingNumber` and `carrier`
`""`, and `shippedDate` is its `lastModifiedDate`.

### Seller state and the synthesised answers

Shapes follow what NB reads (`apps/web/convex/adapters/ebaySeller.ts`,
`lib/ebayListing.ts`, `listingDrainEbay.ts`, `listingSales.ts`, the browser
service's `ebay-oauth.ts` and `ebay-notification.ts`) and never invent a key
outside eBay's published response schemas (checked in
`tests/ebay-oas.test.mjs` against `tests/fixtures/ebay-oas-response-paths.json`,
extracted from eBay's OpenAPI contracts). Every error answer is eBay's
`{errors: [{errorId, domain, category, message, longMessage?, parameters?}]}`.

- **Programs.** A new seller is opted in to nothing. `POST
  program/opt_in {programType: "SELLING_POLICY_MANAGEMENT"}` answers 200
  `{}`, or 409 when already in (NB reads 409 as success).
- **Policies.** `GET {payment,return,fulfillment}_policy?marketplace_id=EBAY_US`
  answers `{total, limit, offset, <kind>Policies: [...]}` (empty when not
  opted in: UNVERIFIED against eBay). `POST payment_policy` /
  `return_policy` store the body's fields NB sends and answer 201 with the
  policy and its id; not opted in is 400 errorId 20403; a name the seller
  already holds is 400 errorId 20400 (UNVERIFIED: eBay's duplicate-name id is
  not in the contract). Fulfillment policies come only from
  `/__fake/ebay/seller`.
- **Location.** `GET location/:key` is 404 (errorId 25804) until created;
  `POST location/:key` creates (204) or, when the key exists, 400 errorId
  25803 (what the sandbox answers, not the contract's 409);
  `update_location_details` (204), `enable` (200 with NO body, as the sandbox
  answered it; the contract types an empty object).
- **Inventory items.** `bulk_create_or_replace_inventory_item` takes 1-25
  requests and answers `{responses: [{statusCode, sku, locale}]}` per entry:
  200 when every entry passed, 207 when some did, 400 (body still carrying
  `responses`) when none did. An entry with no `product.imageUrls` fails with
  errorId 25717; no `sku`, a SKU over 50 characters, a title over 80, a
  missing `condition` or a bad quantity fail with errorId 25709, as does a
  `conditionDescriptors` or `packageWeightAndSize` over 2 KB of JSON (each is
  stored as sent, so each is capped; NB sends well under 200 bytes). `GET
  inventory_item/:sku` (404 errorId 25710 when absent), `DELETE
  inventory_item/:sku` (204; also removes the SKU's offers and ends its
  listing; 404 when absent), `GET inventory_item?limit=&offset=` (offset is
  a PAGE number; `next` is a path carrying the next page's `offset`).
- **Offers.** `bulk_create_offer` (1-25) answers per entry 201 with `offerId`
  (status `UNPUBLISHED`), or errorId 25002 when the SKU already has an offer
  (NB then adopts it through `GET offer?sku=`), or 25702 when the SKU has no
  item. `PUT offer/:offerId` replaces the offer (204). `GET
  offer?sku=&marketplace_id=&format=&limit=` answers `{total, size, limit,
  offset, offers: [...]}`, 404 errorId 25713 when the SKU has none.
  `POST offer/:offerId/publish` answers 200 `{listingId, warnings: []}` (the
  same id when already live) once the item has a picture (else 25717), the
  offer's three policies exist on the seller (fulfillment missing: 25007;
  payment or return missing: 25002) and its location exists and is enabled
  (else 25002). Publish also refuses, 400 errorId 25101 "Invalid
  <ShippingPackage>.", an item whose `packageWeightAndSize.packageType` is
  `PADDED_BAGS` or `MAILING_BOX` when the offer's fulfillment policy is
  CALCULATED with a USPS service. eBay's sandbox gave exactly that for each:
  `PADDED_BAGS` (NEO-798, 2026-12-11; the same item published as
  `PACKAGE_THICK_ENVELOPE`) and `MAILING_BOX` (NEO-1182, 2027-01-01; the same
  item published with weight and dimensions and no `packageType`). A missing
  `packageType` is accepted. Nothing else about the package is checked (other
  types, FLAT_RATE policies: UNVERIFIED). Publish does not look at the offer's
  `categoryId` or the item's `condition`: a set offer (261330) with `NEW` or
  `USED_EXCELLENT` and no `conditionDescriptors` publishes, and an item keeps
  up to 24 `imageUrls`.
  `POST offer/:offerId/withdraw` ends the listing (200
  `{listingId}`, no `warnings`: production's answer); an offer that is not live answers 404 errorId
  25713, which NB reads as already ended (UNVERIFIED). `DELETE offer/:offerId`
  (NEO-801) answers 204 with no body and removes the offer, so the SKU is
  free for a new `bulk_create_offer` (201, not 25002) and `GET offer?sku=`
  gives 404 errorId 25713 until then; an unknown or malformed id, or one of
  another seller or namespace, is 404 errorId 25713. Deleting a PUBLISHED
  (live) offer just removes it here: UNVERIFIED against eBay, which may refuse
  it or end the listing first, and the sandbox capture only ever deletes an
  offer that is not live. NB deletes only a draft offer it cannot update.
  `bulk_update_price_quantity`
  (1-25) answers one response per offer (`{statusCode, sku, offerId}`) and
  updates the item's and offers' quantity and price.
- **Media (production only on real eBay).** `POST
  ebay/apim/commerce/media/v1_beta/image/create_image_from_file`, multipart
  with one `image` part (JPEG, PNG, WebP or GIF; 4 MB), answers 201 with
  `Location: /ebay/apim/commerce/media/v1_beta/image/<id>` (a path on the
  fake, never an eBay host) and `{imageUrl, expirationDate}`. `imageUrl` is on
  an NB-owned host, never eBay's:
  `https://www.neonbinder.io/placeholder-fixtures/01-vorkle-front.jpg?fake-ebay-image=<id>`.
  `GET image/:imageId` answers the same body, 404 for an unknown id. No image
  part is 400 errorId 190202.
- **Orders.** `GET ebay/api/sell/fulfillment/v1/order?filter=lastmodifieddate:[<ISO>..]&limit=&offset=`,
  the exact filter NB sends (`offset` is a record offset). Answers `{href,
  total, limit, offset, orders: [...], next?}` with the namespace seller's
  orders whose `lastModifiedDate` is at or after the filter's time, oldest
  first. Orders exist only once injected:

```ts
// POST /__fake/ebay/orders {ns, seller?, order} | {ns, seller?, orders: [...]} (1-20)
type FakeEbayOrder = {
  orderId?: string;          // default synthesised; posting an existing id replaces that order
  paymentStatus?: "PAID" | "PARTIALLY_REFUNDED" | "FULLY_REFUNDED" | "PENDING" | "FAILED"; // default PAID
  cancelled?: boolean;       // cancelStatus.cancelState "CANCELED"
  fulfillmentStatus?: "NOT_STARTED" | "IN_PROGRESS" | "FULFILLED"; // default NOT_STARTED
  creationDateMs?: number;   // default: the fake's clock
  lines: Array<{             // 1-50
    sku?: string;            // an NB SKU the seller has listed, an unknown one, or none
    title?: string;          // the line's title (an unknown or missing SKU is shown by title, NEO-520)
    quantity: number;        // 1-1000
    priceCents?: number;     // unit price; default the offer's price, else 99
    listingId?: string;      // default: the SKU's live listing, else the line's id from the previous post of this orderId, else synthesised
  }>;
  refunds?: Array<{          // 0-10 (NEO-903); an injection without `refunds` leaves the order with none
    amountCents: number;     // 1-10000000
    status?: "REFUNDED" | "PENDING" | "FAILED"; // default REFUNDED
    lineIndex?: number;      // 0-based position in `lines`; omitted = an order-level refund
  }>;
};
```

  The answer is `{ok, orderIds, orders: [{orderId, lines: [{sku, listingId,
  quantity, priceCents}]}]}`. Each line's `legacyItemId` is the SKU's
  published `listingId`, so NB matches it to its link. A new order that is
  PAID or PARTIALLY_REFUNDED and not cancelled lowers the SKU's offer and item
  quantity by the line's quantity, as eBay does; a replaced order changes no
  quantity again but moves `lastModifiedDate` to now (a later poll sees the
  cancel or refund). A re-post also keeps each line's item id (`legacyItemId`)
  and `lineItemId`, matched by line index, when the line gives no `listingId`
  and no live SKU listing: eBay never changes a line's item id, and NB keys
  sale lines by it, so a re-post must not look like new lines.

- **Refunds (NEO-903).** Every rendered order carries `paymentSummary.refunds`,
  an empty array when the order has none. A refund without `lineIndex` is one
  entry there: `{amount: {value, currency}, refundDate, refundId,
  refundReferenceId, refundStatus}` (`REFUNDED`, `PENDING` or `FAILED`). A
  refund with `lineIndex` is rendered on `lineItems[lineIndex].refunds[]`
  (`{amount, refundDate, refundId, refundReferenceId}`, no `refundStatus`) AND
  at order level under the same `refundId`, `refundReferenceId` and status.
  **UNVERIFIED against real eBay:** whether a line-level refund is also listed
  at order level (the fake duplicates it, so a reader that sums both levels
  double counts); a line without refunds carries no `refunds` key. Ids are
  deterministic per order and position (a re-render or a replace of the same
  order keeps them); `refundDate` is the injection's time. A refund never
  changes `pricingSummary.total` or `orderPaymentStatus`: eBay keeps the
  original total (verified on production), and a spec that wants the status to
  move injects `paymentStatus: "PARTIALLY_REFUNDED"` itself. Key names are
  checked against the published schema (`tests/ebay-oas.test.mjs`).
- **Tracking numbers are not unique across orders.** The fake accepts the same
  `trackingNumber` on fulfilments of any number of orders (and of any
  seller/namespace); eBay's own one-package-two-orders case is how a combined
  shipment shows up, so a spec for it adds the same number to both orders
  with `POST /__fake/ebay/fulfillments`. The fake does not model eBay refusing
  one number across two buyers.

- **Shipping fulfilments (NEO-810).** An order carries `orderFulfillmentStatus`
  and, per line, `lineItems[].lineItemFulfillmentStatus` (`NOT_STARTED`,
  `IN_PROGRESS`, `FULFILLED`: a line is `FULFILLED` once the order's
  fulfilments cover its quantity, or when the order was injected `FULFILLED`).
  Once an order has fulfilments it also carries `fulfillmentHrefs: string[]`,
  one per fulfilment (`/sell/fulfillment/v1/order/<orderId>/shipping_fulfillment/<fulfillmentId>`,
  a path on the fake like the page's `href`); an order without any has no
  `fulfillmentHrefs` key. `GET ebay/api/sell/fulfillment/v1/order/:orderId/shipping_fulfillment`
  answers, in the order they were added:

```ts
{ fulfillments: Array<{ fulfillmentId: string; shipmentTrackingNumber: string;
    shippingCarrierCode: string; shippedDate: string /* ISO UTC, ms */;
    lineItems: Array<{ lineItemId: string; quantity: number }> }>;
  total: number }
// an order the seller does not hold: 404, errorId 32100
// POST /__fake/ebay/fulfillments {ns, seller?, orderId, trackingNumber, carrierCode, shippedDateMs?}
//   trackingNumber: 1-64 printable ASCII; carrierCode: [A-Za-z0-9_]{1,32}, any string (eBay's is
//   an enum such as USPS, UPS, FEDEX, DHL; the fake does not check it); shippedDateMs: default now
// -> 200 {ok, orderId, fulfillmentId, lastModifiedDate, fulfillmentStatus: "FULFILLED"}
```

  The control adds one fulfilment covering every line in full (a partial one
  is not modelled), sets the order `FULFILLED` and moves its `lastModifiedDate`
  to now, so the next "modified since" poll returns the order with its
  `fulfillmentHrefs`. At most 10 per order (409), 404 for an unknown order. A
  replaced order (same `orderId` posted again) keeps its fulfilments and its
  `lineItemId`s. **The field names come from eBay's published documentation
  only (`orderFulfillmentStatus`, `fulfillmentHrefs`, the fulfilment fields
  above): no sandbox capture exists, so they are UNVERIFIED, as are the 32100
  text and the shape of a `fulfillmentHrefs` entry (eBay's are absolute URLs).**
  `orders[].fulfillmentHrefs` is in the OpenAPI response paths the conformance
  test checks; the `shipping_fulfillment` call is not a capture endpoint (no
  row, no recorder step, no drift probe) until a sandbox answer is recorded.

### Faults on eBay paths

The same `POST /__fake/faults {ns, rules}` (one rule list per namespace for
both marketplaces; a post replaces it) with eBay templates
(`ebay/api/sell/inventory/v1/offer/:offerId/publish`, or a `*` prefix such as
`ebay/api/sell/*`). The existing kinds work unchanged. Two kinds are eBay
only (their template must start `ebay/`):

- `{kind: "ebayError", status: 400-599, errorIds: [1-10 ids]}`: answers that
  status with eBay's error body carrying those ids (25002 publish, 25007
  shipping, 25717 image, ...). Ids the fake knows carry eBay's own text:
  25604 is "Seller Inventory Service can not publish the data. Availability
  not found.", the answer production gave to `PUT offer/:offerId` of an offer
  whose publish had been refused (NEO-801; eBay documents 25604 as a
  catch-all, so the fake never raises it by itself, only by this fault). An
  example, one refusal then the real answer:
  `{"ns": "<ns>", "rules": [{"match": {"method": "PUT", "pathTemplate":
  "ebay/api/sell/inventory/v1/offer/:offerId"}, "kind": "ebayError", "status":
  400, "errorIds": [25604], "times": 1}]}`. On a bulk path it answers instead `{responses:
  [...]}`, one entry per request entry carrying the ids and `statusCode:
  status`, as eBay reports a refused batch.
- `{kind: "unauthorized"}` (use `times`): answers 401 with eBay's OAuth body,
  so NB refreshes its token and retries.

A request is in a namespace's scope by its user token; with none (the token
endpoint, an app-token call) only `x-nb-fake-ns` scopes it. There is no call
gate on eBay paths. Request bodies: 2 MB for the bulk calls, 4 MB for the
media upload, 64 KB for the token form, 256 KB for any other JSON; 413 past
them.

### Write and read captures (eBay)

`POST /__fake/write-captures {endpoint, status, shape}` (admin) also takes
the eBay endpoint names in `src/ebay/captures.ts` (`EBAY_CAPTURE_ENDPOINTS`):
`"<METHOD> <template>"`, plus a variant after ` #` where one endpoint has two
answers worth keeping (`... /publish #refused`, the sandbox's refusal, which
was HTTP 400 errorId 25007 on the first run, not 25002, so the name carries no
id;
`.../opt_in #409`; `.../oauth2/token #refresh_token` and `#client_credentials`).
Reads are captured the same way (status and shape, never a value). The fake
checks each against its own synthesis like the BSC captures (every path the
fake sends must be in the capture with an overlapping type; the capture may
hold more). A few paths are exempt when the capture lacks them, because eBay
sends them only for some objects and a capture sees one: identity `status`,
return-policy `categoryTypes[].default`, an offer's `listing` (published offers
only), and on the first inventory item `conditionDescriptors`,
`packageWeightAndSize.packageType` and the `product.aspects` names
(`isOptionalCapturePath` in `src/ebay/captures.ts`). If the capture has one of
them its types are still compared. **The eBay
writes the recorder stores are on the required list** (NEO-555 PR B1):
`/__fake/health` `writeCaptures.missing` names each one that has no stored
capture, after BSC's two, and Convex's `writeCaptureStatus` and the E2E seed
read the list unchanged. `EBAY_REQUIRED_CAPTURES` in `src/ebay/captures.ts`:

```
Both runs:      POST .../bulk_create_or_replace_inventory_item
                POST .../bulk_create_offer
                DELETE .../inventory_item/:sku
Sandbox only:   POST .../location/:merchantLocationKey
                POST .../location/:merchantLocationKey/update_location_details
                POST .../location/:merchantLocationKey/enable
                PUT  .../offer/:offerId
                POST .../offer/:offerId/publish #refused      (the sandbox's refusal)
Production only (`ebay-capture --prod`, manual, the account owner only):
                POST .../commerce/media/v1_beta/image/create_image_from_file
                GET  .../commerce/media/v1_beta/image/:imageId
                POST .../offer/:offerId/publish               (the real listing)
                POST .../bulk_update_price_quantity
                POST .../offer/:offerId/withdraw
```

(The full names carry the `ebay/api` or `ebay/apim` prefix.) Thirteen names, so
the list is at most fifteen with BSC's two, under Convex's cap of twenty
(`MAX_MISSING_CAPTURES`). Not required: reads and the token endpoint, and the
writes the sandbox stores only when eBay accepts them
(`EBAY_CONDITIONAL_WRITE_CAPTURES`: the opt-in in either answer, 200 or 409
by account state, the payment and return policy creates, which the first
sandbox capture did not store, and `DELETE .../offer/:offerId`, stored only on a 2xx
after a refused publish; promote it once a sandbox run is seen to store it). A unit test runs both captures against stubs and fails when a
required name is not stored by either run, or when a stored write is neither
required nor conditional, so a renamed capture goes red. A name may carry a
` #variant` after the path; Convex's `narrowMissingCaptures` reads it.

### PR B: how Convex and the browser service use it (NEO-555)

PR B1 taught the browser service the fake key; PR B2 points Convex at the fake.
They deploy from one commit on separate schedules, so every cross-check below
fails closed.

- **Switch.** `EBAY_ENVIRONMENT=fake` on a Convex deployment (valid ONLY beside
  `TESTING_RESET_SECRET` and a fake BSC target, i.e. `NEONBINDER_BSC_API_BASE`
  naming the fake and `NEONBINDER_FAKE_BSC_KEY` set; the host pin is the one
  `lib/fakeMarketplace.ts` holds for BSC and eBay alike). Anything else is
  "not configured", logged (`ebay_fake_misconfigured`: platform and reason
  only), and **never falls back to the sandbox or production**: Connect is
  refused and the drain and the order poll skip eBay. `EBAY_CLIENT_ID` and
  `EBAY_RU_NAME` are ignored in fake mode; the fake's public constants are
  used. `apiBase` is `<fake origin>/ebay/api`, `mediaBase` is `<fake
  origin>/ebay/apim`, picture upload is on, links use the production hosts.
  `fakeBsc:ebayTarget` answers `{mode: "fake" | "sandbox" | "production" |
  "unconfigured"}` for CI.
- **Consent.** `ebayAuthorizeUrl` answers the relative
  `/testing/fake-ebay/authorize?<same params>` with the same bare-nonce state
  (no return origin is folded in). The testing page asks `fakeBsc.ebayConsent`
  for a code and hands it to the usual `completeConnect`.
- **Keys.** `credKey("ebay")` is `ebay-credentials-fake-<convexSlug>-<userId>`
  in fake mode (a request that asked for the fake never uses the bare key,
  even when the setup is unusable) and the bare key everywhere else.
- **Guard 1 (health).** In fake mode Convex sends no eBay credential call
  (`/oauth/ebay/*`, or any `/credentials/*` call naming an eBay key) unless
  the browser service's cached `/health` says `ebayFake: true`; a revision
  without the field is refused too, logged `fake_ebay_browser_not_fake`.
- **Guard 2 (the connect echo; B1 security audit, mandatory).** The connect
  answer's `environment` is compared strictly with this deployment's own
  (`credentials.expectedConnectEnvironment`): `"fake"` is expected in fake
  mode and ONLY there. A sandbox or production deployment (a bare key)
  discards a `"fake"` echo as `environmentMismatch`, and a fake deployment
  discards anything but `"fake"`; the stored session is deleted and nothing
  is recorded either way.
- **Calls.** The default-runtime seller client (`adapters/ebaySeller.ts`) sends
  every request in fake mode with the caller key, the ID token in
  `X-Serverless-Authorization` and the bare copy in `x-nb-fake-id-token`
  (`lib/fakeMarketplace.ts`, `signForFake`, token from `internal.fakeBsc.idToken`,
  cached per audience), `redirect: "error"`. A call that cannot be signed
  sends nothing and is a `network` failure. eBay paths have no call gate and
  no `x-nb-fake-ns` header (the user token names the namespace).
- **Test controls** (`apps/web/convex/fakeBsc.ts`, internal, every `ns` under
  this deployment's own prefix, all no-ops unless the deployment is on the
  fake eBay; `seller` is `"main"` (default) or `"alt"`):

  ```ts
  internal.fakeBsc.ebayConsent({ ns, seller? })   // POST /__fake/ebay/consent -> { code }; THROWS (fixed message) when it cannot give one
  internal.fakeBsc.ebaySeller({ ns, seller?, optedIn?, fulfillmentPolicies? })
                                                  // POST /__fake/ebay/seller -> { ok, skipped, fulfillmentPolicyIds, optedIn } | { ok: false, status?, error, detail? }
  internal.fakeBsc.ebayOrders({ ns, seller?, order })
                                                  // POST /__fake/ebay/orders -> { ok, skipped, orderIds } | { ok: false, ... }
  internal.fakeBsc.ebayTarget({})                 // -> { mode }
  ```

  The wrappers a spec calls (`testing.addMyEbayOrder` / `addMyBscOrder`) take a
  line/item `{listedCardNumber, quantity, priceCents?}` in place of ids: the
  server resolves the printed number against the CALLER'S OWN live listings on
  that platform (eBay: a `live` link with a listing id; BSC: what the push
  would list, per card and BSC condition), exactly one, and sends the real
  SKU/listing id or BSC card id. Zero or several matches are refused with a
  fixed message. Lines with ids or a title pass through unchanged.

  Policies and orders are bounded on the Convex side as the fake bounds them,
  so a bad seed never leaves. `detail` is the fake's own validation reason
  (never a key or token).
- **Faults.** `setFaults` takes the two eBay kinds (`ebayError {status,
  errorIds}`, `unauthorized`, templates starting `ebay/` only) and a template
  ending `/*` as a prefix (never a bare `*`, a mid-path star, `//` or `..`).
  One list per namespace for both marketplaces. eBay has no call gate, so the
  `@bsc-breaker` rule does not apply to `ebay/` templates.
- **Gone.** `testingSellerCleanup` (NEO-445/453), `deleteInventoryItem` and
  `getInventorySkusPage` are deleted: with every deployment on the fake there
  is no shared seller account to clear. The end-of-run session cleanup is
  `credentials:deleteFakeSessionsFromCli` (see "Cleanup", above).
- **Not changed.** The prod deploy gate and the daily drift still read
  production eBay, read-only (browser `/probe/ebay`).

### Drift: `POST /__fake/drift-compare {marketplace: "ebay", ...}` (admin)

The BSC body is unchanged (no `marketplace`, or `"bsc"`). The eBay body, which
the browser service's `POST /probe/ebay` answer supplies:

```ts
{
  marketplace: "ebay",
  // endpoint name -> probe shape (the BSC probe dialect: "$" root, "[]", "{*}", "a|b")
  shapes: { [endpoint: string]: { [keyPath: string]: string | string[] } },
  // endpoint name -> the HTTP status the probe got; a non-2xx endpoint is not compared
  statuses?: { [endpoint: string]: number },
  // rows 5 and 7 only: endpoint name -> lowercase hex SHA-256
  hashes?: { [endpoint: string]: string },
}
```

Endpoint names are exactly (rows 1, 3, 5, 6, 7, 10, 13, 15):

```
GET ebay/api/sell/account/v1/program/get_opted_in_programs
GET ebay/api/sell/account/v1/payment_policy
GET ebay/api/sell/account/v1/return_policy
GET ebay/api/sell/account/v1/fulfillment_policy
GET ebay/api/sell/metadata/v1/shipping/marketplace/EBAY_US/get_shipping_services
GET ebay/api/sell/inventory/v1/location/:merchantLocationKey
GET ebay/api/commerce/taxonomy/v1/category_tree/0/get_item_aspects_for_category
GET ebay/api/sell/inventory/v1/offer
GET ebay/api/sell/fulfillment/v1/order
GET ebay/apiz/commerce/identity/v1/user
```

Row 7 has a second name the compare accepts, for the sets category (NEO-1182):
`GET ebay/api/commerce/taxonomy/v1/category_tree/0/get_item_aspects_for_category #sets`,
compared against the `category_id=261330` recording. The prod probe does not
send it yet (it is not in the list above), so it is compared only when a
payload carries it.

- The two hashes: for row 5 the `shippingServices[].shippingService` codes,
  for row 7 the `aspects[].localizedAspectName` names; each list made unique
  (non-empty strings only), sorted with JavaScript's default sort (UTF-16
  code units), then `sha256_hex(utf8(JSON.stringify(list)))`.
  `ebayCatalogueHash` in `src/ebay/drift.ts` is the one definition.
- Rows 5 and 7 (both row 7 names) compare allowlisted paths against the
  recording of NB's own request (the pinned requests above); no recording is
  `unrecorded pinned key`, as on BSC. A hash that differs from the recording's is a **warning**,
  never drift (the recordings come from the sandbox, whose metadata differs
  from production's). The other rows compare the paths NB reads against the
  fake's synthesis; a path missing from the probe is drift only when its
  parent is present, never for an array's items. Row 13 (orders) reports the
  page's top-level keys only (an order carries buyer data), so no `orders[]`
  path is ever required there; one that is present is still type-checked.
  `orders` itself is optional: the probe may report only `href`, `limit`,
  `offset` and `total`, and that compares ok; a missing or retyped `total`
  is still drift.
- **Decision: row 13's blind spot is accepted, for privacy.** Because row 13
  is compared on top-level keys only, drift does **not** catch eBay renaming
  or retyping an order field NB's sales sync reads (`orderId`,
  `lineItems[].sku`, the fee amounts such as `totalMarketplaceFee`, and the
  rest of `orders[]`). Sending those paths would put shapes derived from
  real buyers' orders into a public artifact, so the probe does not, by
  design. The only guards for those fields are the order-sync unit tests
  (against the fake's synthesised orders) and the recorder's captures. Of
  those, only the sandbox capture (`ebay-capture` without `--prod`) reads
  orders: one page, `limit 1`, and it shows an order's fields only when the
  sandbox seller has an order in the last 30 days. The production capture
  (`ebay-capture --prod`) lists and ends one item and reads no orders. A
  change to how NB reads orders must be checked against eBay's documentation
  by hand; drift stays green either way.
- Statuses: a row compares only a 2xx body, with two exceptions. The probe
  reads the location (row 6) and the item (row 10) with keys that need not
  exist, so a 404 there compares eBay's error envelope (`errors[].errorId`,
  `domain`, `category`). Any other non-2xx is `not_compared` with a
  `not_2xx` warning, never drift.
- Answer: `{outcome: "ok"|"shape_drift"|"unrecorded pinned key", paths,
  endpoints: [{endpoint, verdict, paths}], warnings: [{endpoint, kind:
  "hash_mismatch"|"hash_unrecorded"|"not_2xx"}]}`. An unknown endpoint name is
  `not_compared`.

### Recorder: eBay (local only, never CI)

Three commands of `recorder/cli.js`; the eBay client is
`recorder/ebay-api.ts` (one client for both hosts, sandbox and production).
Uploads to the fake need `FAKE_BSC_CALLER_KEY` and `FAKE_BSC_ADMIN_KEY` in
the environment and an ID token for the loader SA from ADC, as for the BSC
commands; the production dry run needs neither. eBay credentials stay in process
memory; they are never logged, written or sent to the fake. Every eBay call
is paced at one a second, at most 300 a run, no retry, and the run stops on
the first 401, 429, 5xx, timeout or network error. It mints user tokens only
with the refresh grant (never the developer portal, never a consent), one
access token per run, plus one app token where row 16 needs it.

- **Sandbox credentials:** `--creds-file <path>`, JSON `{clientId, certId,
  refreshToken}`, a regular file owned by the user, mode 600 (no group or
  other bits), at most 16 KB, outside any git checkout. It is opened once
  with `O_NOFOLLOW` (a link is refused at the open) and every check is an
  `fstat` of that handle, which the bytes are then read from; else a prompt on
  the terminal (Cert ID and refresh token hidden). Credential values are
  never flags: `--cert-id`, `--refresh-token`, `--client-secret` and
  `--token` are refused.
- **`ebay-record --fake <url> [--creds-file <path>] [--misses <prefix>] [--yes]`**: reads rows 5
  and 7 from `api.sandbox.ebay.com`, sanitises them with the allowlists and
  uploads them as recordings (row 7 once per pinned category, so three reads).
  `--misses <prefix>` sends only those of the three that the fake lists as
  misses for that prefix (or anonymously).
- **`ebay-capture --fake <url> [--creds-file <path>] [--public-key-id <kid>] [--yes]`** (sandbox):
  the offer uses the seller's first fulfillment policy whose name does not
  start `NBCAPTURE-` (a probe's leftover policy cannot be deleted on the
  sandbox, so it is passed over; with no other policy the offer, publish and
  PUT steps are skipped). It stores
  read captures (rows 1, 3 ×3, 6, 10 GET, 13 with `limit=1`, 15, 16 when a
  key id is given, both token grants) and write captures (opt_in, payment and
  return policy create, location create, update and enable, one bulk item,
  one bulk offer, PUT offer, the publish refusal, DELETE offer (never a live
  one, after the publish step), DELETE inventory item, and withdraw if the
  sandbox does publish). SKU `NBCAPTURE-SBX-<yyyymmdd>`,
  policies `NBCAPTURE-SBX-<yyyymmdd>-pay|-ret`, location
  `nbcapture-sbx-<yyyymmdd>`; all removed at the end (those deletes are not
  captured). Dry run unless `--yes`.
- **`ebay-capture --prod --fake <url> --client-id <id> --cert-secret <name>
  --session-secret <name> --project <id> [--picture <file>] [--yes]`**
  (manual, the account owner only): see "Production capture".
- **`ebay-undo (--sandbox [--creds-file <path>] | --prod <the four
  credential flags>) --sku NBCAPTURE-... [--yes]`**: withdraws the SKU's
  live offer and deletes the item, then checks. Refuses any SKU outside its
  environment's `NBCAPTURE-SBX-`/`NBCAPTURE-PRD-` prefix.

#### Production capture (`ebay-capture --prod`)

One real listing on the account owner's production account, to capture the writes the
sandbox cannot (publish, price update, withdraw, media). Credentials: the owner's NB
production session's refresh token and the production Cert ID, read with the
owner's own gcloud (`gcloud secrets versions access` run by the recorder, stdout kept
in memory; secret names and project come from flags the private wrapper
passes), plus the production client id. Refresh grant only.

- SKU fixed to `NBCAPTURE-PRD-<yyyymmdd>` (UTC); any other value is refused.
- Pre-checks, before anything is written: `GET inventory_item/<sku>` is 404,
  `GET offer?sku=` has none, the owner's payment, return and fulfillment policies and
  the owner's `neonbinder-main` location exist (read only; nothing is created and
  there is no opt-in). Any other answer to the item or offer read (a 401, a
  5xx) is a refusal naming the status, with nothing written.
- Default is a dry run that prints exactly the **7 requests that change the
  account**: (1) image upload, (2) bulk item (one, qty 1), (3) bulk offer
  (one, $999.99, the owner's first payment, return and fulfillment policies), (4)
  publish, (5) bulk price update (price only, to $999.98), (6) withdraw, (7)
  DELETE inventory item. Reads (the pre-checks, `GET image`, the final
  verification) are listed on one line, unnumbered. Writes only with `--yes`
  AND the SKU typed back on the terminal.
- Title `NB capture test listing - not for sale`, one synthetic NB
  placeholder picture (NB's public fictional test card, or `--picture
  <file>` passing the capture-write EXIF checks).
- Once the bulk item is sent, a `finally` block removes what the run
  made: withdraw (once publish was sent; an offer that is not live answers
  404, read as already ended) and DELETE inventory item (which on eBay also
  removes the item's offers and ends its listing), each at
  most 3 tries (one refresh grant allowed if a try answers 401), then
  verifies `GET offer?sku=` is empty and `GET inventory_item/<sku>` is 404.
  On any failure it exits non-zero and prints, to the terminal only, the
  listing id, the exact `ebay-undo --prod --sku ...` command and "end it in
  Seller Hub".
- Stop signals (SIGINT, SIGTERM, SIGHUP) are held for the whole run, from
  before the token grant to after the verification: the first is noted and
  the run, cleanup included, carries on. A second stops at once (exit
  128 + the signal number) after printing the same failure lines: the
  listing id when one is known, the `ebay-undo` command and Seller Hub, or
  "nothing written" when no write had been sent. `kill -9` cannot be held.
- Stores only `{endpoint, status, shape}` per write through
  `/__fake/write-captures` as the loader SA, after the cleanup. Re-run only
  when a PR changes publish, price-quantity, withdraw or media.

#### Recorder: eBay order notices (NEO-1118)

Same client, credentials and rules as above: paced, capped, no retry, stops on
the first 401, 429 or 5xx; `--prod` takes the four credential flags, without
it the sandbox's `--creds-file` or prompt.

- **`ebay-notice check [credentials] [--fake <url>] [--probe-subscribe]
  [--yes]`**. Dry run unless `--yes`. A refresh grant with **no** `scope`
  parameter (the token keeps what the seller consented to) and an app token;
  `GET topic/ORDER_CONFIRMATION`, `config` and `destination` (app token) and
  `subscription` (user token). Prints each status and error id, the topic's
  scopes, context and schema versions, the destinations' count, status and
  endpoint **path** (a segment of 20 characters or more shows as
  `<hidden>`), the subscriptions' topic, status and schema version, and
  what each answer means. Never a token, secret, email, verification token,
  user id or endpoint host.
  - `--probe-subscribe` adds one write meant to create nothing: `POST
    subscription`, `DISABLED`, to the destination id
    `nbprobe-no-such-destination`. If it answers anything but a clear refusal
    (2xx, 409, 5xx or no answer), every subscription to that id is deleted at
    once, checked by reading the list again; running the probe again removes
    a leftover. With `--prod` it also asks for `ORDER_CONFIRMATION` typed on
    the terminal.
  - The POST is not sent when the subscription list read just before it shows
    an `ORDER_CONFIRMATION` subscription to any other destination, or has
    more pages (`next`).
  - The id in a 2xx `Location` is deleted directly only when that list was
    read and did not already hold it. When the list could not be read,
    deletes go only by the list read afterwards, filtered to the probe's
    destination id; if that cannot be read either, it says NOT deleted. A
    list with more pages never counts as proof that nothing is left.
  - With `--fake`, stores the shapes of the topic and subscription reads and
    of the probe's answer (`EBAY_ORDER_NOTICE_CAPTURES`, none required).
- **`ebay-notice setup [credentials] --endpoint <https url> --alert-email
  <email> [--confirm] [--confirm-prod <phrase>]`**, the verification token in
  `EBAY_ORDER_NOTICE_VERIFICATION_TOKEN` (32 to 80 of `A-Za-z0-9_-`), never a
  flag. Refused (exit 1, nothing sent) without `--confirm`. With `--prod` it
  also needs `--confirm-prod "neonbinder-order-notices"`, given only with
  Jason's go; missing or different, it is refused (exit 1) before any
  credential is read. It asks nothing on the terminal. Creates the
  config only when `GET config` is 404, then the destination
  (`neonbinder-order-notices`, `ENABLED`) only when none has that endpoint,
  and prints its id. Endpoints are compared, and sent, as normalised URLs
  (`new URL(x).href`). If no listed destination has it and the list has more
  pages (`next`), nothing is created. It never updates or deletes a
  destination or an existing config, so it is safe to run again. eBay
  challenges the endpoint during the create, so the app must already answer it
  with the same token.

## Fake MySlabs (NEO-749, PR A)

The same service fakes MySlabs, built exactly like the fake eBay. **It never
contacts MySlabs**, and nothing in `apps/web` calls it yet (PR A is inert). It
lives in `src/myslabs/`, shares the fake's auth, faults, misses, request log,
shapes and write captures, and holds its seller state in memory per namespace
beside the BSC and eBay state (`NamespaceState.myslabs`, at most 5000 slabs).
It answers only from its own state: nothing is recorded, and an unmodelled
route is a `501` with `x-nb-fake: unrecorded` and a needs-model miss (method
and template only).

### Paths and tokens

The real base is `https://myslabs.com/api/v2`; the fake's is
`<FAKE>/myslabs/api/v2`. Every call needs rules 1 and 2 of "Who may call it".
Templates (what faults, misses and the log show, never an id) are
`myslabs/api/v2/oauth2/token`, `.../slabs`, `.../slabs/:slabId`,
`.../my/slabs`; with the method in front they are the capture endpoint names.

- **`POST oauth2/token`**: `Authorization: Basic` with a client pair,
  `grant_type=client_credentials` (the default when absent), optional
  `scope`. Answer `{access_token, expires_in: 86400, token_type: "Bearer",
  scope}`. Errors are token-style `{error: code}`: `invalid_client` (401),
  `unsupported_grant_type` (400), `invalid_scope` (400).
- **The fixed fake client pair.** The secret is the constant
  `fake-myslabs-client-secret`; the client id carries the namespace
  (`fake-myslabs-s-<ns>` for a seller, `fake-myslabs-n-<ns>` for a non-seller),
  as BSC's username does, so each test user has an account of its own.
  `POST /__fake/myslabs/client {ns, seller?}` returns the pair.
- **Bearer tokens** are sealed and stateless (`msl_` prefix), carry the
  namespace and role, last 24 h, and die with `reset-all`. An unknown or
  missing bearer is `401 {"detail":"Authentication credentials were not
  provided."}`.

### Slabs

`POST /slabs`, `GET /slabs/:id`, `PUT /slabs/:id`, `DELETE /slabs/:id`, and the
lists `GET /slabs` (everyone's for-sale, here the namespace's) and `GET
/my/slabs` (the seller's own), as in the published OpenAPI spec (but see
"Lists" below: the public search does not show a slab made through the API,
and the seller's own list shows only its live ones):

- A request's `price` and `shipping_cost` may be decimal strings or numbers
  (at most two places; integer cents inside). **Every API answer carries them
  as JSON numbers** (`POST`, `GET`, `PUT`, `my/slabs`, the sold list), as the
  one real capture shows; the webhook envelope's slab object keeps the spec's
  decimal strings. `external_id` is stored and returned.
- **`payment` is absent from an API answer until the buyer has paid** (the
  captured `POST` and `GET` have no such key); once paid it is the payment
  object (its `price` and `fee` stay the spec's strings: no capture has read
  one). The webhook's slab object always has the key, `null` until paid.
  **`minimum_offer`** is a number, present only when the slab allows offers and
  one is set.
- **Offers need a minimum (confirmed by the 2026-12-08 probe of the real API).**
  A `POST` or `PUT` whose resulting slab has `allow_offer: true` and no
  `minimum_offer` is `400` with exactly
  `{"allow_offer":["minimum_offer is required if allow_offer is set to True"]}`,
  Django REST framework's field-error shape (`{field: [messages]}`), unlike the
  fake's other `{"error": ...}` answers. With a `minimum_offer` (the probe sent
  the decimal string `"699.99"`) the create is `201` and the answer carries
  `minimum_offer` as a JSON number. `allow_offer: false` needs none. On a `PUT`
  the rule is checked on the slab as it will stand: an omitted `minimum_offer`
  keeps the stored one, `null` clears it (with offers off; with offers on a
  `null` is `{"minimum_offer": ["This field may not be null."]}`, below). A missing required field or an
  invalid value is answered first. Before this probe the fake accepted offers on
  with no minimum, and the only capture had been made with `allow_offer: false`,
  so nothing had exercised it; the recorder now captures an offers-on slab and
  one refused offers-on create (below).
- **A refused slab write is Django REST framework's field-error shape,
  `{"<field>": ["<message>"]}`, not the spec's `{"error": ...}`** (NEO-761: the
  fake had been built from the spec and got this wrong; the real
  `POST /slabs` was probed with deliberately bad bodies). Other errors are DRF
  `{detail}`. Each answer below is **probed against real MySlabs 2026-12-08
  (NEO-761)** unless it says **inferred**.
  - A required field omitted (`title`, `price`, `year` probed):
    `{"title": ["This field is required."]}`, one key per refusal.
    **Inferred from that pattern:** `category`, `publish_type`, and a PUT's
    `allow_offer` / `card_type` give the same message; an explicit `null` on a
    required field gives `This field may not be null.` (the probed `null`
    message of `minimum_offer`).
  - `category`: `Invalid category. Expected one of ['BASEBALL', 'BASKETBALL',
    'FOOTBALL', 'HOCKEY', 'SOCCER', 'POKEMON', 'FORMULA_ONE', 'OTHER',
    'OTHER_NONSPORT']` (no `TICKETS_MEMORABILIA`). `condition` (a raw card):
    `Invalid condition. Expected one of ['MYSLABS_A', 'MYSLABS_B', 'MYSLABS_C',
    'MYSLABS_D', 'MYSLABS_E']`. A raw card **without** a `condition` is `201`.
  - `publish_type` not in the list: one message, `Invalid publish type.
    Expected one of ['SLABBED_CARD', 'SLABBED_COMIC', 'RAW_CARD_SINGLE',
    'RAW_CARD_LOT', 'WAX', 'RAW_COMIC_SINGLE', 'RAW_COMIC_LOT']`, repeated as
    the single message under each of `condition`, `category`, `card_type` and
    `publish_type`. (The real output was truncated after those four keys; the
    fake models exactly those four.)
  - A graded card (`SLABBED_CARD`) whose `card_type` is omitted **or** not in
    the list: `{"card_type": ["Invalid card type. Expected one of ['PSA',
    'BECKETT', 'SGC', 'CGC', 'BVG', 'CSG', 'OTHER']"]}`. `OTHER` is valid;
    there is no `REDEMPTION` (the fake had one). `grade` 11:
    `{"grade": ["Ensure this value is less than or equal to 10.0."]}`.
  - A `title` over 150 characters is **HTTP 500** (the body is unknown; the
    fake answers `{"detail":"A server error occurred."}` and makes no slab).
    **Inferred:** it is a database-length failure, so the fake raises it only
    when nothing else refused the body, and on a PUT too.
  - `minimum_offer`: a value above the price (`"1500.00"`, stored and
    answered as `1500`) and `"0.00"` are accepted; with `allow_offer: false` a
    `minimum_offer` is accepted and the answer has **no** `minimum_offer`; with
    `allow_offer: true` an explicit `null` is
    `{"minimum_offer": ["This field may not be null."]}` (omitted keeps the
    earlier capture's `allow_offer` body, below). `price` and `minimum_offer`
    as JSON numbers are accepted. Whether a `minimum_offer` sent with offers
    off is stored is **unconfirmed** (the fake stores it and hides it).
  - **Inferred from the DRF pattern, not probed:** the lot type's choice
    message (`Invalid lot type. Expected one of [...]`); the comic lists and
    their messages (the spec's lists, in the same message form); `year`
    (`A valid integer is required.` / `Ensure this value is greater than or
    equal to 1900.` / `... less than or equal to 2100.`); `price`,
    `shipping_cost`, `minimum_offer` (`A valid number is required.`), `grade`
    below 1 and a non-number; `for_sale` / `allow_offer` (`Must be a valid
    boolean.`); images (`Enter a valid URL.`), `external_id` and `description`
    lengths; a non-string `title` (`Not a valid string.`). The fake still takes
    `card_type: null` on a graded card, and a string `year`, which it refuses
    (DRF would coerce it): neither is probed. When several fields are wrong
    the fake answers the first only (DRF would list them all; **unconfirmed**).
- **`PUT` needs the full body** (every required field), not a patch; an omitted
  optional field keeps its value. **`card_type` on a raw card's PUT is omitted
  (U9, answered by two real captures):** a raw single PUT with `card_type: null`
  was `400` (capture of 2026-12-07; the body text was not recorded) and the same
  PUT with the key omitted was `200` (capture of 2026-12-08). The fake therefore
  accepts a raw-card PUT without `card_type` (the stored card type stays null;
  `""` is also accepted and leaves it null) and refuses `card_type: null` on a
  raw card with `400 {"card_type": ["This field may not be null."]}`, **a body
  text inferred from the fake's DRF null message, not recorded**. A graded PUT
  is unchanged: omitting `card_type` is `400` under `card_type` with the
  card-type message (the same as a graded create); `null` is still accepted
  there (not probed). A `POST` is unchanged and never needs
  it. `DELETE` honours `reject_pending_offers`
  (pending offers block the delete with the spec's 403 text unless it is true);
  a sold or being-paid-for slab is `403 "Cannot delete a sold slab"` / `"Cannot
  delete a slab that is being paid for or has active offers"`. A deleted slab
  is `404 {"detail":"Not found"}` for every read and write.
- **Lists** take `status` (`for-sale` | `sold`), `query`, `sort`, `page`,
  `page_count`. Bad values are `400 {"detail":"Invalid <param> param"}`, an
  unknown `status` included (`Invalid status param`; **captured 2026-12-09**,
  NEO-774). What the real API does, which the fake mirrors:
  - `GET /my/slabs` with `status=for-sale`, or with **no status**, lists the
    seller's live slabs as a bare array (**read-only probe 2026-12-13**, NEO-819,
    vacation mode off: every live slab, in both `created_date_asc` and
    `created_date_desc`, `page_count` 50; every item `for_sale: true`, `status:
    "Buy It Now"`, each carrying its `external_id`). The fake lists the account's
    `ON_SALE` slabs with `for_sale: true`, filtered by `query`, sorted by `sort`
    (the six for-sale sorts; `price_desc` when none is given) and paged with
    `page` and `page_count` (default 1; a page past the end is `200 []`, probed).
    **`query` searches titles only**: every whitespace-separated term must appear
    in the title, any case. A slab's `external_id` as the query found nothing
    (0 items, probed), and a title word found every slab whose title holds it. So a
    lost create (below) is found by title, never by `external_id`. Whether a
    `for_sale: false` slab appears is **unanswered (U8)**; the fake leaves it off.
    `status=sold` is unchanged: it lists a sale from payment pending on.
  - **Vacation mode.** The `[]` the same list gave on **2026-12-09** (NEO-774: `[]`
    for `for-sale` and for no status whatever the account held, whatever the
    `query` or `sort`, 14 variants probed, while `status=sold` listed real sales)
    was the account being in vacation mode; MySlabs support named it afterwards.
    The fake does this only while its **vacation control** is on (below): the
    for-sale and no-status lists answer `[]`, the sold list, a read by id and the
    parameter checks are unchanged. A specification that must tolerate the
    seller's list being empty uses that control; nothing else makes the fake's list
    blind.
  - `GET /slabs` (the public search) **never returned a slab made through the
    API**, for any query (2026-12-09: by `external_id`, by title filtered, bare or
    quoted: 0; by surname or no query: other sellers' slabs, none of ours; list
    items carry no `external_id`). **Not re-probed since** (the 2026-12-13 probe
    was read-only on `my/slabs`), so the fake still answers `[]` and nothing may lean
    on it to find a slab. A slab is read by id (`GET /slabs/:id`).
  - **`external_id` is not unique.** A `POST` whose `external_id` another live
    slab holds is accepted, `201`, and is a new slab with a new id
    (**captured 2026-12-09**, `--dup`). The fake never looks one up.
  - The recorder's finding **U8** ("hiddenFromForSale") was void on 2026-12-09
    (the list was empty for every slab, vacation mode) and is still unanswered
    (see U8 below). The recorder's leftover sweep (`myslabs-undo`, a read of the
    for-sale list by title) sees a live `for_sale: true` slab; the capture slab is
    `for_sale: false`, so pass `--slab-id`.
- A non-seller client gets `403 {"detail":"..."}` on seller routes
  (**the text is unconfirmed**, U7).

### Sales controls (rules 1 and 2, on the control router)

Controls never POST a webhook; a spec that wants one asks for the envelope and
sends it itself.

| Control | Effect |
|---|---|
| `POST /__fake/myslabs/mark {ns, slabId, event}` | `SOLD_PAYMENT_PENDING` (slab sold, no payment), `PAYMENT_COMPLETE` (adds `sold_date` and a payment with a synthetic buyer), `NON_PAYMENT` (back for sale). `409`/`404` when the transition does not apply. |
| `POST /__fake/myslabs/webhook-envelope {ns, slabId, event}` | The exact envelope MySlabs posts, `{slab, event_type, event_timestamp}`, where `slab.publish_type` is the label ("Slabbed Card") and `payment` is null on `SOLD_PAYMENT_PENDING`. `409` if that event was never marked on the slab. |
| `POST /__fake/myslabs/tracking {ns, slabId, trackingNumber}` | NEO-810. Sets `payment.tracking_number` (1-64 printable ASCII) on a **paid** slab and moves its `updated_date`; the slab read (`GET /slabs/:id`, the sold list) shows it. `409` unless the slab is paid, `404` for an unknown slab. MySlabs' `payment` has **no carrier and no shipped date** (swagger `payment`: `id, completion_date, buyer, buyer_email, invoice_id, price, fee, buyer_shipping_address, tracking_number`), so the fake adds neither. The webhook envelope stored at marking is not changed. Whether the real `GET /slabs/{id}` returns `payment` to the seller is the swagger's reading, not a capture. |
| `POST /__fake/myslabs/offers {ns, slabId, count}` | Sets the number of pending offers (0-100). |
| `POST /__fake/myslabs/vacation {ns, on}` | NEO-819. `on` is a boolean (else `400`). While **on**, the namespace's `GET /my/slabs` for `status=for-sale` and with no status answer `200 []` whatever the account holds (what the real list did on 2026-12-09, a seller in vacation mode); the sold list, a read by id and a 400 for a bad parameter are unchanged. **Off by default**, per namespace, idempotent; a `/__fake/reset` of the namespace clears it with the rest of the account. Answers `{ok: true, vacation: on}`. |
| `GET /__fake/myslabs/slabs?ns=&limit=` | The namespace's slabs (ids, titles, status), for assertions. |
| `POST /__fake/myslabs/client {ns, seller?}` | The fixed client pair for the namespace. |

### Faults on MySlabs paths

The existing fault rules apply to a `myslabs/` template. `429` answers
`{"detail":"Request was throttled. Expected available in N seconds."}` (`N` =
`retryAfterS`, default 30). `unauthorized` (also valid on `ebay/`) answers the
401 body above. A new kind **`forbidden`** (MySlabs only) answers the 403
non-seller body. A rule on the wrong marketplace's prefix is refused when set.

**`myslabsRefusal`** (NEO-770, `myslabs/` templates only; refused on any other
prefix) answers `400` with a refusal about the card itself, **recorded** from the
real API (the 2026-12-08 probe of a graded card with `grade` 11, NEO-761; see
"Fake MySlabs", slab writes): `{"grade": ["Ensure this value is less than or
equal to 10.0."]}` (`GRADE_TOO_HIGH_BODY` in `src/myslabs/errors.ts`). It is
the same on a POST and a PUT. A body about a setting of NB's own (the
`minimum_offer` one) is deliberately not used. The fault makes no slab and
changes nothing, and a retry gets the same answer until the rule's `times` or
TTL runs out.

**`myslabsLostCreate`** (NEO-774, `myslabs/` templates, and only the slab create:
the rule's method must be `POST` and its template exactly
`myslabs/api/v2/slabs`; anything else is refused when set) makes the slab, then
answers **`503 {"message":"Service Unavailable"}`** in place of the 201, so the
caller never learns the id. It is the lost-answer window of a create, with the
2026-12-09 facts behind it: the public search never finds the slab, and a
second create with the same `external_id` is a second slab (both **captured
2026-12-09**; the seller's own for-sale list shows the slab, by title only, now
that vacation mode is understood, 2026-12-13; the 503 itself is the fake's own,
as a lost answer has no body to record). It spends one of its `times` on each matching `POST /slabs`, also one
the fake then refuses with its own 400 (no slab is made, and that 400 is
the answer). `match.cardId` targets one card as below. Example:

```json
{"ns": "<ns>", "rules": [{"match": {"method": "POST", "pathTemplate": "myslabs/api/v2/slabs", "cardId": "<cardId>"}, "kind": "myslabsLostCreate", "times": 1}]}
```

*Targeting one card.* A `myslabs/` request names a card by the body's
`external_id`, which NB mints as `NB3-<owner>-<cardId>-<listingKey>`: the rule's
`match.cardId` is that third part (a Convex card id, `[A-Za-z0-9_]`, no dash).
A POST and a PUT both carry the full body, so both match; a call with no body
or `external_id` (reads, deletes, the token call) or a SKU not in that shape
names no card and a card-scoped rule never matches it. Without `match.cardId`
the rule answers every matching write. Example:

```json
{"ns": "<ns>", "rules": [{"match": {"method": "*", "pathTemplate": "myslabs/api/v2/slabs*", "cardId": "<cardId>"}, "kind": "myslabsRefusal", "times": 1}]}
```

### Write and read captures

Capture names are `<METHOD> <template>` (plus ` #sold`, ` #duplicate` or
` #refused`): token, create, get, update, delete, `my/slabs` for-sale and sold,
the duplicate-create answer, a refused update (`PUT .../slabs/:slabId
#refused`, the first PUT the real API answered with a 4xx other than 401 or
429; the fake's own answer to compare is its `400 {"title": ["This field is
required."]}`), and a refused create (`POST .../slabs #refused`: offers on and no
`minimum_offer`; the fake's answer to compare is the `400` field-error body
above, so a real answer of another status or shape shows as `shape_drift`). The
fake synthesises the same ten and checks an
uploaded one against its own shape (`ok`, `shape_drift`, `unknown_endpoint`);
fields real MySlabs may omit (`grade`, `condition`, `minimum_offer` on list
items, and `payment` on the sold list) are optional. **MySlabs captures are not
on the required list**, so `missing()` is unchanged: no Convex side or E2E
seed sees a new missing list.

### Recorder: MySlabs (local only, never CI)

Two commands of `recorder/cli.js`; the client is `recorder/myslabs-api.ts`.

```
MYSLABS_CLIENT_ID="$(bw get username <vault item>)" MYSLABS_CLIENT_SECRET="$(bw get password <vault item>)" \
  node dist/recorder/cli.js myslabs-capture --image-url <https url> (--fake <url> | --out <dir>) [--yes]
MYSLABS_CLIENT_ID="$(bw get username <vault item>)" MYSLABS_CLIENT_SECRET="$(bw get password <vault item>)" \
  node dist/recorder/cli.js myslabs-undo [--slab-id <n,n>] [--yes]
```

Never type the value on the command line: it lands in shell history. The
process's initial environment is visible to the same OS user (`ps eww`) while it
runs; acceptable for a one-shot local run.

- **Credentials** come only from those two environment variables of that one
  process. They are read after a confirmed `--yes` (a dry run reads none and
  prints only whether each is set), removed from the environment as they are
  read, never written to disk, never in a flag (`--client-id`, `--client-secret`,
  `--secret`, `--token`, `--key`, `--api-key` are refused), never printed, and
  blanked in memory at the end. Errors name a variable, never a value.
- **One host**: `https://myslabs.com/api/v2` only (any other URL is refused
  before it is sent; redirects are errors). Calls are paced at one a second, at
  most 60 a run, never retried, and the run stops on the first 401, 429 (the
  seconds it names are printed), 5xx, timeout or network error.
- **`myslabs-capture`** is a dry run without `--yes`: the exact requests, with the
  secret shown as `<redacted>`. With `--yes` it creates ONE slab titled `NB
  CAPTURE ...`, `for_sale: false`, priced 999.99 with offers on
  (`allow_offer: true`, `minimum_offer: "699.99"`, so the captured answers carry
  `minimum_offer`), using `--image-url` (an https
  picture MySlabs can fetch, at most 200 characters), then reads it, sends one
  more create, offers on and **no** `minimum_offer` under its own `external_id`
  (a counted write; expected `400`, kept as the `POST .../slabs #refused`
  capture; if MySlabs accepts it, that slab is reported and deleted with the
  others), PUTs the
  full body with the price changed (tried with `card_type` omitted, then `""`,
  then `null`, each a counted write on the same not-for-sale slab, stopping at
  the first 2xx; the dry run lists all three), reads the for-sale list, the same list with
  `query=NB CAPTURE`, and the sold list (page size 1, so at most one real sale
  is read), deletes it (`reject_pending_offers=true`), checks 404, PUTs the
  deleted slab, creates again with the same `external_id`, and deletes anything
  that made. A `finally` removes whatever the run created (three tries each, one
  token re-grant on a 401) and verifies it is gone; stop signals are held while a
  slab may exist (a second one prints what may be left and the undo command).
  Nothing is uploaded unless the cleanup was verified.
- **Output** is shapes only (`{endpoint, status, shape}`: key paths and types,
  never a value), uploaded to `--fake` and/or written to `--out` (one JSON file
  per capture plus `myslabs-findings.json`). The sanitiser drops, at every depth
  and before any shape is taken, every key naming a buyer, a mail or phone, an
  address or a person (`buyer*`, `*mail*`, `*phone*`, `*address*`, names, street,
  zip, city, ...). A URL in the findings is cut to its origin and path.
- **Refusals** (a 4xx other than 401 and 429 on anything the run sent) are
  described in the findings (`refusals`) and in a `note:` line: the body's shape,
  its top-level keys, and its string or string-array values cut to 200
  printable-ASCII characters (nested objects are not read). Our own create,
  update and delete messages carry no buyer data; the sold list's refusal is
  never described. A 401, 429 or 5xx stops the run as before.
- **`myslabs-undo`** deletes every slab on the account whose title starts with `NB
  CAPTURE` (found in the for-sale list by `query`, which matches **titles**; it
  lists the live `for_sale: true` slabs, probed 2026-12-13, and answers `[]` for
  an account in vacation mode, as on 2026-12-09, when the sweep found nothing),
  and each `--slab-id` given whose title starts with it; any other title is left
  alone. It verifies each is gone. The capture slab is `for_sale: false` and
  whether the list shows such a slab is U8 (unanswered), so pass `--slab-id` (a
  failed run prints the id); with none given and nothing found it is not ok.

The run prints plain answers to the unknowns below.

### Unconfirmed assumptions (until the capture runs)

The fake is built from the OpenAPI spec alone. These are guesses, each settled
by one line of the capture's output, and each is documented here so no spec or
adapter leans on it:

| | Assumption | Capture answers |
|---|---|---|
| U1 | An external image URL is accepted in `slab_image_1`, and returned unchanged | whether it is accepted and what URL comes back |
| U2 | The fake sends no rate-limit headers | which rate-limit headers MySlabs sends |
| U3 | A reused `external_id` is accepted | whether a duplicate after a delete is refused, and its text. **Answered 2026-12-09 (NEO-774):** accepted, `201`, a new slab; also accepted while the first slab is live. |
| U4 | A `PUT` on a deleted slab is `404` | its status and text |
| U5 | The lists answer a bare array | the real top-level shape of `my/slabs`. **Answered:** a bare array, for the sold list and (2026-12-13, vacation mode off) the for-sale list; with vacation mode on the for-sale list is `[]` (2026-12-09). |
| U6 | `GET /slabs/:id` carries `sold_date` | whether it does |
| U7 | A non-seller's 403 text | the real text (only if the account is not a seller) |
| U8 | A `for_sale: false` slab is not in the for-sale list | **Unanswered.** 2026-12-09: the recorder printed "hidden", but the list was `[]` for every slab (the account was in vacation mode), so it said nothing. 2026-12-13: the read-only probe saw only `for_sale: true` slabs. The fake leaves a `for_sale: false` slab off the list. The recorder answers it only with vacation mode off. |
| U9 | The real PUT body for a raw card (`card_type` omitted, `""` or `null`) | **Answered (NEO-763):** `null` is `400` (capture of 2026-12-07, body text unread, so the fake's refusal text is inferred); omitted is `200` (capture of 2026-12-08). `""` was not tried by either capture; the fake accepts it. |
