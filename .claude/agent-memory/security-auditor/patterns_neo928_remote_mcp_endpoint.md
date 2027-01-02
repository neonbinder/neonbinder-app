---
name: patterns-neo928-remote-mcp-endpoint
description: Remote MCP over a Convex httpAction with Clerk key/OAuth sign-in; what holds (scope narrowing, owner-checked session reuse) and four traps (JWKS refetch, lazy session id, bearer in requestInfo, doc vs aud check)
metadata:
  type: project
---

# Remote MCP endpoint (NEO-928 spike, `convex/mcp/`)

Shape: verify Bearer (Clerk API key or OAuth access token) -> reuse/create a
Clerk session for the subject -> mint the `convex` template JWT in memory ->
call the PUBLIC Convex function through a loopback ConvexHttpClient, so
requireAdmin decides. Clerk helpers shared with `/machine/token` in
`convex/lib/clerkMachine.ts`.

## What holds (re-check on any edit)

- Scope narrowing holds only because (a) tools are REGISTERED per request from
  the credential's scopes (the pre-check on `tools/call` is the second layer),
  (b) the minted JWT never leaves the process, and (c) `/machine/token` refuses
  any key that carries scopes. Drop any one and a `sets:read` key becomes a
  full-user session. An unscoped key reads as every scope (same as
  /machine/token); an OAuth token with no scopes gets none (403).
- `Mcp-Session-Id` is a raw Clerk session id, never an authenticator: reuse is
  owner + active checked before any mint, so echoing someone else's id only
  costs a fresh session. Reusing a session opened by a broader credential of
  the same subject widens nothing (scopes come from the credential per call).
- Off switch: `${CONVEX_SITE_URL}/mcp` fallback applies only where
  `isProductionDeployment()` is false (TESTING_RESET_SECRET present); prod is
  dark (503, no Clerk call) until MCP_RESOURCE_URL is set, and unsetting it is
  the kill switch. Leaning on that presence signal is acceptable: that secret
  on prod would already arm every `testing.ts` reset/seed endpoint, a far worse
  failure, and the helper fails closed (unset = production).
- Body is read only after verify; unauthenticated callers cost Clerk calls only.

## Traps found

1. `verifyMachineAuthToken` (@clerk/backend/internal) on an `at+jwt` JWT whose
   `kid` is not cached REFETCHES the JWKS from the Backend API, wrapped in
   `retry` (5 attempts with backoff on failure). A pre-auth flood of random-kid
   tokens = one or more BAPI calls each, and a throttled JWKS fetch surfaces as
   a 401 (no status on the error), not 502. Fix: pass `jwtKey` (PEM) for
   networkless verification. Opaque `oat_` tokens go to BAPI verify each call:
   cap them like API keys (512), not the JWT cap.
2. The SDK's web transport copies EVERY request header (Authorization
   included) into `extra.requestInfo.headers` for each handler. Strip
   `authorization` from the Request forwarded to `transport.handleRequest`.
3. Spec clients only adopt a session id from the InitializeResult response;
   one first issued on a later tools/call may never be echoed, so every call
   creates a new live Clerk session (3 Clerk calls + FAPI sign-in from the
   shared Convex egress). Any signed-in user (key or OAuth) can drive it.
4. Module docstring said "aud must equal exactly" while code accepted "aud
   contains". Check doc against code for every auth comparison.

## Notes for later write tools

Tool-call log line should carry subject + public credential id (audit trail);
untrusted checklist/marketplace text in tool output is a prompt-injection path
into an agent holding write scope: refuse Cc/Cf (see
[[patterns-listing-text-trust-path]]), keep writes behind dryRun/preview, mark
destructive tools `destructiveHint`. See also [[patterns-neo172-machine-auth]].

## Fix round (all four traps closed) and what to re-check

- Networkless JWT: `verifyMachineAuthToken` with `jwtKey` loads the PEM for
  BOTH JWT branches (OAuth `at+jwt` and M2M `sub: mch_…`) and ignores `kid`;
  no `jwtKey` means it falls back to the remote JWKS, so the house code must
  refuse a JWT itself when the key is unset (it does: 503 before the SDK).
  A PEM stored with literal `\n` escapes fails closed as 401, not 503:
  misconfig looks like a bad token. Test pattern that proves it: real SDK,
  locally generated RSA key, `fetch` stubbed to throw.
- Cap ordering: JWT-shape regex (linear, anchored) -> key check -> length cap
  -> SDK. `oat_` reuses the 512 key cap.
- Session on `initialize`: moves the create earlier, does not add a door;
  any signed-in caller with one MCP scope could already open sessions via
  `tools/call` (session is minted before requireAdmin runs). Still no per-
  subject rate limit on session creation. Clerk failure at initialize = same
  200 without the header (helpers never throw), not an oracle.
- Header strip: copy `new Headers(request.headers)` then delete
  `authorization`; only the copy reaches `transport.handleRequest`. `cookie`
  is still forwarded (defence-in-depth gap only).
- `credentialId` is public: key -> BAPI `id` (ak_), OAuth JWT -> `jti`,
  opaque -> BAPI resource `id`, never the token.

## Write-tools round (PR 1): what to re-check

- Fixed after the PR 1 audit: `handleMcpPost` takes one `mcpCalls` token for
  EVERY verified request before the body, `openSession` and the whoami probe;
  only the extra `mcpWrites` token stays in the tool handler. Re-check that
  nothing calling `ctx.convex()` / `openSession` sits above the meter, and that
  a tools/call never takes `mcpCalls` twice.
- Keys `user:<subject>` + `credential:<id>`: rotating keys or sessions does
  not dodge the user bucket. OAuth credentialId is `jti`, so the credential
  bucket resets per token refresh; the user bucket is the real bound.
- Usage telemetry on a refused call schedules one function per refusal (the
  limiter does not bound its own refusals): a refused call logs a warn line
  and reports nothing.
- A "preview" tool on the read scope that calls a writing action with a
  literal `dryRun: true` is safe only if the dry run rolls back inside one
  mutation (ConvexError throw) and the action-level prelude writes nothing.
- The sanitizer's class list is one shared helper (`convex/lib/stripInvisible.ts`:
  Cc Cf Co Cs Zl Zp, variation selectors, Hangul fillers); the answer path
  strips both sides with it before comparing a name, so a new class goes in
  that one place. See [[patterns-listing-text-trust-path]].
- Signed-in-only public reads exposed as tools are not a widening (the web
  client can call them with the same session); hiding them in tools/list is
  cosmetic.

## Delta round (meter + stripped answer keys): what held, what to re-check

- Meter placement held: verify -> scope-any check -> `calls` token -> body ->
  initialize/openSession, tools/list whoami, tool run. Pre-verify Clerk calls
  (key / opaque-token verify) cannot be metered by subject; that stays the
  JWT-networkless + length-cap story above. Limiter throw = 503, fail closed.
- Clerk's sign-in rate limit is per INSTANCE, so a per-user request budget
  (600/min since NEO-1185, was 120) is far above what session creation can spend
  safely. Since NEO-1185 one session per user is stored and reused, so a client
  that never echoes `Mcp-Session-Id` gets the stored one; only a session that
  must be CREATED spends the much smaller per-user and MCP-wide budgets. Check
  that a new path reads the store before it creates.
- Stripping invisibles BEFORE `normalizeEntityName` changes tokenisation: the
  normaliser turns a non-key char into a separator, the strip joins the
  neighbours ("Ana<ZWSP>Test": key "ana test" unstripped, "anatest" stripped).
  So a stripped matcher is NOT the canonical key: the writer must be handed the
  card's stored spelling and the unstripped key of it (CAS then skips cards
  holding a different spelling, fail-closed). Check any new caller of a
  stripped matcher for the same split, and that the agent's echo is only a
  selector, never the written string.

## Session-budget round: what held, what to re-check

- Per-user new-session bucket is taken INSIDE `openSession`, after the
  owner/active lookup and before `createSessionViaSignInToken`; every path
  (initialize, tools/list whoami, tool `ctx.convex()`) goes through one `open()`
  closure, and a refused session is cached (`session ??=`) so later
  `convex()` calls in the request throw without retrying. Re-check any new
  caller of `openSession` passes the taker (absent = unlimited).
- Not metered by the session bucket: the owner lookup GET and the JWT mint on
  reuse (2 BAPI calls per request, bounded only by the 600/min calls bucket).
- A writing tool takes its `writes` token before `convex()`, so a session
  refusal also burns a write token (harmless, but order matters if caps shrink).
- Limiter throw inside openSession = `{ok:false}` with no retry-after: initialize
  answers 200 without a session header, tools fail; fails closed, no Clerk create.
- Answer-name keys: the cleansing boundary for an agent-typed name is
  `createPlayerImpl` (`cleanseExternalName` strips Cf, Cc->space, \s collapses
  Zl/Zp; then length cap; fragment guard). `applyAnswer` writes the CARD's stored
  spelling via `printedRefOf`, never the echo, and aliases use that ref too. So
  "printed when keys match" reaches only the new player's name. Key equality
  folds case/accents, so the agent picks the display casing/accents: data
  quality, not exposure.
- `normalizeEntityName` deletes Cf (ZWSP) but turns Cc into a separator;
  `stripInvisible` deletes both. Only Cc/Zl/Zp-bearing names split the keys.

## GET/DELETE challenge round

- GET/DELETE /mcp now run `verifyCaller`: invalid = same constant 401 as POST,
  verified = 405. 401-vs-405 is a key-validity oracle only to the same degree
  POST already is (401 vs anything else), so not new. Verified GET is not
  metered, but POST's meter also runs after the Clerk verify call, so the
  pre-verify Clerk spend per request is identical on all three methods.
- The challenge `scope="..."` is built from the constant MCP_SCOPES; any future
  caller-influenced value in WWW-Authenticate needs quote escaping.

## Clerk reporting round (`@clerk/mcp-tools` wrapper): what held, what to re-check

- Our `verifyCaller` stays the judge: the wrapper only pre-parses the header
  (`Bearer <one token>`, else 401 without calling us), so the accepted set is
  the intersection of both parsers, never wider. Re-check the handler throws
  unless OUR verdict is ok (a wrapper path that reaches the handler without
  calling verifyToken, e.g. `publicAccess`, must fail closed).
- Report bodies: identity fields go out only for auth info marked by
  `toClerkAuthInfo` (WeakSet) and only `user_\w{27}` ids, public token/client
  ids. `token` in the auth info must be the public credential id. Thrown errors
  report class name only. Tool args/results never enter events.
- Trap: the refusal reporter's `drainAuthFailures` gathers 1000 ms and is
  "one drain per reporter at a time", so on a runtime that serves requests
  serially per isolate EVERY refused request owns a drain and holds ~1 s,
  even after the 100/min event cap drops its event (the drain fn is returned
  regardless). A tokenless POST goes from ~0 ms to ~1 s: concurrency and
  duration amplification for an unauthenticated caller.
- Trap: refusal events carry `method` and `tool_name` parsed from the
  UNAUTHENTICATED body (pattern-checked only), so anyone can write arbitrary
  names into the vendor dashboard. `reporting.tools` allowlist filters
  tool_name; method cannot be filtered.
- A recording `reporting.fetch` that always answers 200 defeats the library's
  own 403/404 five-minute pause: an instance without analytics gets one
  scheduled send per request forever. Needs its own off switch.
- Module-level outbox mixing across requests is harmless when each event
  carries its own identity and the only sink is our own vendor instance.
- Vendor tool schemas built with a nested zod 4 copy ARE validated by MCP SDK
  1.32 (`_zod` duck-typing): bounds enforced, unknown keys stripped. Prove it
  with `normalizeObjectSchema` + `safeParseAsync`, not by reading.
- Registry regex allowlists like `internal\.(?!a\.b)` also admit `a.bXyz`;
  anchor with `\b`.

## Fix round for the wrapper: what held, what to re-check

- Convex rebuilds module state per HTTP request, so a module-level "one at a
  time" gate is a no-op there. Cross-request gates need a store; a global
  `@convex-dev/rate-limiter` token bucket (capacity 1) works. A refused
  `limit()` writes nothing (updates only on ok), so the cost is one read-only
  mutation per gated request and at most one write per interval; no OCC hot spot.
- A global wait token is attacker-holdable (one request per interval) so the
  vendor dashboard's refusal feed is suppressible; our own `logReject` lines
  stay the audit trail. Acceptable only while the console log is complete.
- Refusals that made no Clerk call (no header, non-Bearer, empty Bearer,
  over-length key/token) skip both the wait and the limiter, keyed on a
  `noClerkCall` flag only our verifier sets; anything that reached Clerk asks
  the limiter. A verdict-precision flag like this is safe when it only drops a
  wait (response bytes/status unchanged) and the flagged paths queue no vendor
  report (pin with an outbox-empty assertion). Re-check that a flag-off
  deployment never reaches the limiter.
- Calling our verifier after the wrapper refused (header present, verdict
  unset) is fail-closed only because `reachedHandler` stays false: an ok
  verdict there leaves the wrapper's 401 standing. Keep it that way.
- The wrapper's `parseAuthorization` (split on whitespace, exactly 2 parts,
  scheme case-folded) is narrower than our `/^Bearer\s+(.+)$/i`, so a header it
  rejects can only be judged ok by us if it contains inner whitespace, which no
  real key does: falling back to our verifier fails closed (wrapper 401 stands).
- `reporting.tools` IS applied to auth-failure `tool_name` (`isReportedTool`);
  `method` is only shape-checked (`[A-Za-z0-9_./-]{1,64}`).
- A flag-gated tool also needs its name gated in the scope pre-check
  (`scopeForTool(name, offered)`), and the instructions text varies by the flag
  for any verified caller, including a non-admin whose tools/list is empty.

## Skill round (set-builder skill drives Tidy Up through the MCP)

- Seeded deployments share prod `_id`s for the eight reference-seed tables
  (`convex import --replace` of a snapshot keeps `_id`), sets
  (`selectorOptions`) included; cards are not seeded. So "the set id from the
  browser resolves through the connector" and "the set has cards" are NOT proof
  that connector and browser hit the same deployment. Only a positive check of
  the connector's server against the environment the operator named is. A
  skill that detects a mismatch by an empty result also runs `set_autolink`
  (a write) before the check: order the check before the first MCP call.
- `submit_feedback` lands in a vendor dashboard, outside NB: skill wording must
  forbid set/card/player/team names and ids, checklist or marketplace text, and
  URLs, not just "card data". Untrusted evidence text copied into feedback is
  an exfiltration path an injected checklist note can steer.
- "Follow the guide's rules" hands instruction authority to text a deployment
  serves; a preview runs PR code. State precedence (skill + operator win; the
  guide narrows, never widens).

## Connector-setup docs in a public skill (NEO-971)

- Address stays out of the public skill; the skill says an admin hands it over
  and never take one from a page or document. That held.
- Trap: a skill's "you" is both the human and the agent. "Sign in as yourself"
  can read as the agent driving the OAuth window and asking for the password;
  the skill's existing credential rule covered marketplace logins only. Say the
  person signs in themselves and the agent never asks for or types it.
- "No tools" diagnosis is approximate: whoami fails OPEN (lists tools), and a
  zero-scope OAuth grant gets 403 on every request, not an empty list.
- Removing a connector client-side is not a revocation at Clerk.
