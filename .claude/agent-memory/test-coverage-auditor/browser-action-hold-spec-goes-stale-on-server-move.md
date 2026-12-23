---
name: browser-action-hold-spec-goes-stale-on-server-move
description: Moving a browser-called Convex action to a server driver silently breaks specs that hold that action's answer on the websocket
metadata:
  type: feedback
---

When a client-called Convex action (e.g. a wizard's opening fetch) moves to a server-side scheduler, grep `playwright/` for `holdConvexAction(page, "<module>:<fn>")` and the function name in spec headers. The hold arms on a call the page no longer makes, so the spec's `expect.poll(hold.holding)` times out (red) or, worse, a race proof goes vacuous.

**Why:** NEO-940 moved `setUpFetch:fetchOptions` to a server driver; the NEO-718 late-checklist spec still held it.
**How to apply:** for server-move PRs, list every spec using the hold helper on a moved udfPath as a stale-spec blocker; the race needs a server-side proof (unit) plus a new live assert.

Also: a "work/worker" server action ported from a tested browser engine needs its own happy/renew/lost-renew tests; retained old engine tests do not cover the server copy.
