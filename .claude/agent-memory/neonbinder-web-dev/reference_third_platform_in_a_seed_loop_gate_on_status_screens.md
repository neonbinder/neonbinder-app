---
name: third-platform-in-a-seed-loop-gate-on-status-screens
description: Adding a platform to a testing seed loop (seedMyTestSync, quietPlatformOf) breaks every dashboard/seed unit test unless the platform is skipped where the deployment is not wired to it
metadata:
  type: reference
---

When a new listing platform (MySlabs, NEO-749) joins a `["bsc","ebay"]` testing seed loop, an unconditional loop adds a third seeded row and a third `platforms[]` entry everywhere: `seedMyTestSync` results, `dashboard.syncAlerts`, the "refused when NB polls them all" sale seed (the new platform is always quiet, so the refusal never fires). 13 `testing.test.ts` cases went red.

Fix: iterate one shared `SEEDED_PLATFORMS` list and `continue` where `!platformOnStatusScreens(platform)` (the one function Sync status already uses), so an unwired deployment behaves exactly as before and only a wired one (fake MySlabs in CI) sees the third platform. Add a test that stubs `MYSLABS_ENVIRONMENT=production` (configured without any fake env) to cover the wired case.

Also: a testing hop page that reads `?platform=` must refuse an unknown value; "anything else is BSC" silently seeds a BSC order for a typo'd or new platform (app/testing/seed-pick-order).

Related: [[reference_convex_components_unregistered_in_convex_test]]
