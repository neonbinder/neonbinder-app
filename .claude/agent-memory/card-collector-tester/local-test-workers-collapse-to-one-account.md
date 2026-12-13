---
name: local-test-workers-collapse-to-one-account
description: Locally, /testing/sign-in?worker=N with no TEST_EMAIL_N signs in as the same user as every other such worker, so a concurrent E2E bootstrap wipes the pass's data
metadata:
  type: feedback
---

Locally only workers with their own `TEST_EMAIL_<n>` in `.env.local` are distinct users;
every other index (3 and up, typically) falls back to `TEST_EMAIL`. A spec run "on worker 8"
and an exploratory pass "on worker 3" are the same account, and the spec's bootstrap/reset
wipes the pass's boxes, copies and public username mid-walk (boxes vanish, a public link
turns to "Nothing to see here", the profile username swaps to the spec's).

**Why:** a NEO-804 pass lost its box twice to a parallel spec run before anyone noticed.

**How to apply:** before seeding, `ps aux | grep "playwright test"` and
`grep -o '^TEST_EMAIL[_0-9]*' apps/web/.env.local`. If a run is live on a fallback worker,
wait for it (background `while kill -0 <pid>`) or ask the coordinator to pause it. If data
vanishes mid-pass, suspect this before the product. Visitor (signed-out) views are easiest
in a headless Playwright context, not by signing the shared Chrome profile out. See
[[local-build-exploratory-driver]].
