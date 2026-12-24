---
name: patterns-clerk-stall-reproduction-and-what-clerk-js-does
description: How clerk-js behaves when its API stalls (7 s client timeout, stub session from the cookie, dev_browser latch) and how to reproduce a stall with page.route in a throwaway spec (NEO-584)
metadata:
  type: reference
---

Measured on clerk-js 5.128 (2026-12-23) by holding its requests with `page.route`
in a throwaway spec (never in a committed one: a route turns the HTTP cache off).

- `/v1/client` unanswered: clerk-js aborts it itself at 7 s (net::ERR_ABORTED on
  the same document, so an abort is not always a navigation) and loads from the
  session cookie. With the cookie the page recovers in place; in the first second
  or so after sign-in the cookie is not written yet and the page lands on /signin,
  once `/v1/environment` is in. Its second `/v1/client` has no such timeout.
- Both held, then answered together (500 or 200) just after sign-in: the page still
  lands on /signin, with a late response to `/v1/client` on record. `clerk-stall.ts`
  counts an answer after clerk-js's give-up as none and reopens the page once; a real
  sign-out lands on the form again and stands. A call only still open at the landing is
  not a give-up: an app redirect bug at 4 s went green when it counted as one.
- `/v1/environment` unanswered: "Loading..." for as long as it hangs. A 500 lets
  the page through.
- `/v1/dev_browser` one 500: clerk-js retries, everything is answered, and the
  page still stays on "Loading..." for good. Only a reload recovers.
- The ticket call (`/v1/client/sign_ins`) 500: "[testing] Error: ..." for good.
  It starts right after `/api/auth/testing` answers, so whether `clerk-stall.ts`
  sees it hang depends on that answer coming within 0.5 s (0.31 s at p95 on CI
  previews). To measure an endpoint there without Observability Plus: newest `vercel
  logs function-invocations` for the last 30 min, or `vercel logs runtime` for a day,
  where a handler's last log time less the epoch ms inside `requestId` is its latency.
- A signed-in page keeps sending session token calls, so "no Clerk request in
  flight" never comes on a stuck page unless those are left out.
- Playwright reports nothing more for a request whose document or page went away.
- To sign in first, wait for the destination's heading, not `waitForURL(/dashboard/)`:
  that matches the `redirect=` query of the sign-in hop.

- A fulfilled 500 needs `access-control-allow-origin` and `-credentials`, or the
  browser reports a CORS failure (no response) instead of a 5xx.
- The scrubber: a look-ahead past its cut (cut at 2000 + 300, mask, cut at 2000) does
  nothing when the recorder already cut the line at 2000. Drop the word a cut goes
  through, at every cut, and test the scrubber through the recorder (`recordWire`),
  sweeping the length so the cut passes over every character of the host.

**How to apply:** `support/clerk-stall.ts` waits these out; read its header and the
`HTTP clerk` lines of client-wire.log before calling a "Loading..." red a stall.
