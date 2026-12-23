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
  or so after sign-in the cookie is not written yet and the page lands on /signin.
- `/v1/environment` unanswered: "Loading..." for as long as it hangs. A 500 lets
  the page through.
- `/v1/dev_browser` one 500: clerk-js retries, everything is answered, and the
  page still stays on "Loading..." for good. Only a reload recovers.
- The ticket call (`/v1/client/sign_ins`) 500: "[testing] Error: ..." for good.
- A signed-in page keeps sending session token calls, so "no Clerk request in
  flight" never comes on a stuck page unless those are left out.
- Playwright reports nothing more for a request whose document or page went away.
- To sign in first, wait for the destination's heading, not `waitForURL(/dashboard/)`:
  that matches the `redirect=` query of the sign-in hop.

**How to apply:** `support/clerk-stall.ts` waits these out; read its header and the
`HTTP clerk` lines of client-wire.log before calling a "Loading..." red a stall.
