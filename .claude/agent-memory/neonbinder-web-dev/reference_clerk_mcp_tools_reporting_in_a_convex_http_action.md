---
name: clerk-mcp-tools-reporting-in-a-convex-http-action
description: How @clerk/mcp-tools reporting fits a Convex HTTP action (no waitUntil) — wrap with clerkInstrumentHandler + our verifyToken, substitute our own refusal responses, recording fetch + scheduled action, and the 1 s refusal gather
metadata:
  type: reference
---

`@clerk/mcp-tools` 1.2.x runs in Convex's default runtime (bundles; dynamic
`import()` of absent optional peers sit in `try`). Pattern that works:

- Only the public entries export anything: the report-context builders
  (`beginToolCallContext`, `reportAuthFailure`) are internal, so reporting needs
  `clerkInstrumentHandler` (the wrapper) plus `clerkInstrumentServer` on each
  per-request `McpServer`. Pass our own `verifyToken` (auth info shaped by
  `toClerkAuthInfo`, `token` = the PUBLIC credential id, never the bearer) and
  `discoverable: false`. Pass `authInfo` to `transport.handleRequest`, or tool
  calls are never reported.
- The wrapper builds its own 401 body/challenge; when the inner handler was not
  reached, return our own response for our verdict. Existing response tests then
  pass unchanged.
- No `ctx.waitUntil` in an HTTP action: give the wrapper a collecting
  `waitUntil`, read the response body through (that is what fires its post-response
  flush), await the collected promises under a cap, swallow errors.
- `reporting.fetch` must be ONE stable module function (the library caches a
  reporter per fetch identity; a per-request closure leaks one each call). Make
  it record the batch into a module outbox and answer `{accepted:n}`; hand the
  recorded batches to a scheduled internal action that adds the secret from env.
  Never the key in scheduler args.
- A refused request waits ~1 s: `drainAuthFailures` gathers bursts for
  FLUSH_DELAY_MS (1000) with no option to shorten it. Authorized calls add ~0-30 ms.
- `clerkInstrumentServer(server, { tools: false })` and register
  `submitFeedbackTool` yourself, so the tool follows your scope/admin/usage rules.
- The reporting outbox is module state: a unit test that calls the recording
  fetch must `takeOutbox()` or the next test sees its batch.

## Module state does not survive between Convex HTTP requests (NEO-928 fix round)

A module-level variable (a gate, an outbox) is re-created for every HTTP action
request in the default runtime: a probe counter read 1 on every call. So a
"once per 10 s" module-level gate never closes and events left in a module-level
outbox for "the next request" are lost. A cross-request bound needs the
rate-limiter component (mcp/limits.ts) or a table. Prove it live with a one-line
counter log before relying on isolate reuse. Also: the wrapper's refusal drain
coalesces (`drainAuthFailures` returns undefined while another is running), so a
test that follows a refusal test sees a 1 ms settle unless the earlier tail was
awaited; `reporting.tools` takes `(name) => boolean` and also filters tool_call events.
