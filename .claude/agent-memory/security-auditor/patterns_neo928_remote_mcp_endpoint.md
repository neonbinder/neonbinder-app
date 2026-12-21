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
- Endpoint is dark (503 before any Clerk call) until MCP_RESOURCE_URL is set.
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
