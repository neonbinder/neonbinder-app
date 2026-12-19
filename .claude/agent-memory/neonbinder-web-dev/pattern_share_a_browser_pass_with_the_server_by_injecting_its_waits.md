---
name: share-a-browser-pass-with-the-server-by-injecting-its-waits
description: Moving a browser-run async pass (Tidy Up's open pass) into convex/lib so the server runs the same body - interface for the memory, inject the waits, prove equivalence by driving the browser class inside convex-test
metadata:
  type: pattern
---

To run a UI-driven pass on the server without forking it (NEO-906 1b): move the function body into `convex/lib/<name>.ts` unchanged, type its memory as an interface (`PassMemory`) that the browser class implements and a server class implements, and turn every browser-only wait (`setTimeout(0)` for a live query) into an injected field (`pass.tick`). The web keeps a thin wrapper that supplies the old default so existing tests call it unchanged. The lib file must stay pure: the web bundle imports it, so it cannot import a server module (caps hand-copied in the client move into the lib and the convex modules re-export them).

- Extract public handlers as `xImpl(ctx, userId, args)` after the `requireAdmin` line; an action calls an action's Impl directly with its own ctx, a mutation is reached through a new `internalMutation` wrapper that takes `userId`. Leave a param out when the body never reads it.
- The server's "rows" are a cached map re-read in the tick via an internal query; project only the fields the pass reads.
- Equivalence test: seed two identical worlds, drive the real browser `WalkMemory` + wrapper through the PUBLIC functions on one (refresh the rows map after each call, pass a no-op tick) and the server action on the other, compare a name-keyed snapshot (card number -> links, lookup rows), and assert the snapshot differs from the seed so it is not two empty worlds. Importing a `components/*.tsx` module into a convex test works (the `@` alias exists in that project).
- `enqueue` schedules a workpool job; use `vi.useFakeTimers({ toFake: ["setTimeout"] })` and `cancelScheduled` in afterEach, and yield with `await t.run(async () => {})` instead of timers.
- `seedTidyWorld` does not fill parents' `children`; patch the set's `children` before any `collectDescendantIds` walk.
