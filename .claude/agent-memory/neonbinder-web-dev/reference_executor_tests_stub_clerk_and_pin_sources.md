---
name: reference_executor_tests_stub_clerk_and_pin_sources
description: How the Set Up executor is tested without a network — a stateful stubbed Clerk fetch with an async per-call hook, tests identities are not Clerk ids, and source-grep pins over non-test convex files
metadata:
  type: reference
---

- A Clerk fake that REMEMBERS (users, sessions, tickets) and records every request beats per-test one-shot stubs: assert what was sent (exact revoke id, no `POST /sessions`, no revoke for a foreign session). Give the stub an awaited `override(call)` hook so a race can be driven deterministically (store the winner's row between ticket redeem and our store).
- convex-test identities like `admin_x` are not Clerk ids: `readClerkUserRole` refuses them at the subject-shape check before any fetch. To exercise the role read, patch the run's actor to a `user_...` id.
- `t.run` returns `null` for an `undefined` field; compare `x ?? undefined`.
- Pin "only this function writes X" with a source scan over non-test `convex/**/*.ts` (skip `_generated`, `*.test.ts`): a regex for `actorUserId\s*:\s*undefined` must hit only the one helper file.
- Scheduled functions stay pending under fake timers; a pump scheduled by `go` hides a later pump's delay, so cancel pending `_scheduled_functions` before measuring.
- To run `setUpFetchDriver.drive` through the REAL `withActorSession` (so `sessionBegin` touches the run): stub `CLERK_SECRET_KEY` / `CLERK_FRONTEND_API_URL`, answer user, session and token reads in a `fetch` stub, pre-insert the `executorActorSessions` row (the create path needs the limiter component), and mock only `lib/executorClient.makeExecutorClient`.
- A gate never reads a shared activity timestamp (`lastActivityAt` is touched by any worker that shows up); stamp a dedicated field where the thing it stands for happens.
