---
name: bsc-token-reads-per-minute-and-convex-log-stream
description: A "we couldn't sign in to BSC" alert on the fake can be the browser service's 60/min per-credential-key limiter, driven by our own token reads; how to measure it, and why the Convex log stream must start before the run
metadata:
  type: project
---

**Signature:** the page shows the alert "we couldn't sign in to BSC, so nothing
changed — try again in a bit"; Convex logs show `marketplace_limiter` with
`limiter: browser_service_rate_limit`, `outcome: rejected_429`, `limit: 60` on
`/credentials/:key/token` (readCachedToken) and on `/login` (authenticateBsc),
then `getBscToken` `error_class: no_credentials` and `checklist_side_failed`
`kind: no_sign_in`. Not the fake BSC and not the per-user BSC call gate.

**Mechanism:** the browser service limits 60 requests per minute per
credential key (one user + site, `services/browser/src/index.ts`). Every
`fetchBscChecklist` and `probeBscChecklistBatch` reads the token through it,
so anything that runs BSC lines in parallel for one user (NEO-754's 3-wide
Set Up Fetch) can push one test user past 60/min by itself. Seen 2026-12-08:
one-at-a-time Fetch peaked at 42-47 token reads per 60 s in CI logs; 3-wide
peaked at 65 and the spec's next BSC fetch went red.

**How to measure:** count `adapter_sync_call` lines with
`operation: getBscToken` in the convex-logs jsonl, sliding 60 s window, peak
count; compare with an earlier green run's CI artifact.

**Log capture:** `npx convex logs --history` keeps only ~1,300 recent events
(about 30 s of a busy spec), so start `npx convex logs --success --jsonl` in
the background before the run and kill it after. OCC retries are the events
with a non-null `occInfo`.

**How to apply:** on that alert, count token reads per minute before calling
it environment; a peak at or over 60 from your own deployment is a product
finding for whoever raised the concurrency. Related: [[fake-bsc-faults-and-the-call-gate]].
