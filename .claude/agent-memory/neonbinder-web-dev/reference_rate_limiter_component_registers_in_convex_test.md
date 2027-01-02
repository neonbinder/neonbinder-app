---
name: rate-limiter-component-registers-in-convex-test
description: A Convex component that ships a `/test` helper (rate-limiter) can run for real in convex-test; `npx convex codegen` regenerates the tracked api.d.ts incl. components
metadata:
  type: reference
---

`@convex-dev/rate-limiter/test` exports `register(t, "rateLimiter")`; call it right after `convexTest(schema, modules)` and `t.run(ctx => limiter.limit(ctx, ...))` hits the real component (token bucket, per-key), so a limit test needs no mock. Only components WITHOUT a test helper (workpool) hit "Component not registered" when a schedule drains.

A new `app.use(component)` needs the tracked `convex/_generated/api.d.ts` regenerated: `npx convex codegen --typecheck disable` from apps/web against the worktree's own deployment adds the module lines and the `components.<name>` entry in one go (hand-editing misses the components block). Run it before `npm run typecheck`.

An MCP-style loopback fake: route by `getFunctionName(ref)` (from `convex/server`) on the mock client so one `query` mock can answer a probe query and the tool's function differently.

A `fixed window` with no `start` opens at a random point (`now - Math.random() * period`), so a test that fills one window can roll over mid-run. `vi.spyOn(Math, "random").mockReturnValue(0)` opens it at the first consumption, which also makes `retryAfter` exact.

A `token bucket` refills while a fill-to-refusal loop runs: once the rate is high enough (600 a minute is one token per 100 ms) the "N+1th is refused" call passes. Hold `Date.now` still around the loop and the refused take (NEO-1185).
