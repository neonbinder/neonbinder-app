---
name: one-off-lane-latency-is-clerk-token-wait
description: Measuring a slow useOneOffQuery read; on page load it waits on Clerk's skip_cache session-token refresh, not the server
metadata:
  type: reference
---

A read on the one-off lane (`src/hooks/useOneOffQuery.ts`, plain HTTP) asks Clerk
for a token first. On a page load Clerk is mid-refresh (`POST .../tokens?debug=skip_cache`)
and `getToken()` waits for that request: measured 0.4-1.6 s (NEO-925, Fits on Add cards),
while the query itself ran 40-50 ms and the HTTP round trip 0.1-0.2 s. After load the
token is cached and the read goes out at once.

How to measure without guessing:
- Server: `npx convex logs --history --success --jsonl` (stream; kill after ~30 s).
  Each `Completion` has `executionTime`, `usageStats.databaseReadDocuments` and
  `caller` (`HttpApi` = one-off lane, `SyncWorker` = websocket). Line them up
  against the page's own subscriptions' completions.
- Client: a headless Playwright script under `apps/web/scratchpad/` (gitignored;
  it must sit under apps/web to resolve `@playwright/test`), signing in through
  `/testing/sign-in?redirect=/collection&worker=8` and waiting for
  `u.pathname === "/collection"` (a regex on the URL matches the sign-in URL's
  own `redirect=`). Log `request`/`requestfinished` for `/api/query` and Clerk
  `tokens`, plus temporary `console.log` probes in the component.

Don't move a bounded-but-possibly-heavy read onto the websocket to dodge this
(NEO-845: it would hold every subscription's Transition). Show a quiet pending
line instead. Related: [[app-wide-usequery-needs-its-own-boundary]].
