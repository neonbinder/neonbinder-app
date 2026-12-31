---
name: pattern-server-logs-leave-the-platform
description: Convex console lines and thrown error text are streamed to a log store, so log a name or scrubbed message, never a raw error object
metadata:
  type: project
---

Server logs are kept outside the app (NEO-1150, the privacy page says so), so
treat every `console.*` line and every thrown message as retained text.

- A caught error in a log line goes through `errorForLog` (beside
  `scrubLogText` in `convex/lib/marketplaceFetchFailure.ts`).
- Where the args hold personal data (an address), log `err.name` only:
  a Convex validator error's message quotes the rejected value.
- An external payload going into a `v.object` is cut to `validator.fields`
  first; an unknown field fails the write and prints the whole object. That
  does not cover a null or wrong type: before a write that must not be lost
  (money already spent), check the value too and drop the optional field
  (`fitsValidator` in `convex/postage.ts`). Convex logs that failure itself,
  so catching it is not enough.
- An HTTP request matching no route is logged by its real path, so a route
  with a token in the path needs a matcher for the other methods too.

**How to test it:** convex-test's validator message quotes only the failing
value (`String(value)`), not the whole object as the real backend does. Put the
sensitive string in the failing value or the "no address" assertion is vacuous.
