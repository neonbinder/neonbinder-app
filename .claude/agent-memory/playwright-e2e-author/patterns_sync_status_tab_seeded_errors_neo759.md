---
name: patterns-sync-status-tab-seeded-errors-neo759
description: Seeding errors onto Inventory's by-set Sync status tab (NEO-759) with /testing/seed-dashboard; line text shapes, pink proof, one-set-per-call limit
metadata:
  type: project
---

`seedMyTestSync` writes on the caller's NEWEST boxed copy's variant only, on every listing platform, so
one call reaches one set. Two held states on one set are proved in sequence: `syncHeld=noPrice` then
`syncHeld=rejected` (the second replaces the untouched seed record). Redirect straight to the tab with
`redirect=${encodeURIComponent("/inventory?tab=sync")}`.

**Why:** the brief wanted a noPrice set and a rejected set; the seed cannot write two sets in one call,
and a second set would need a second boxed copy.

**How to apply:**
- A seeded held record has no `counts`, so the platform line reads `<Platform>Synced, <time>` (no
  "N listed") when clean and `<Platform>1 error<time>...` with an error (no unseen tail since the audit round). `syncRun().line`
  needs "N listed"/"Sync failed" and misses both: filter the set item's listitems yourself.
- Pink proof without evaluate: `getByText(/^(?:, )?1 error$/)` `toHaveCSS("color", /^rgb\((255, 64, 163|196, 0, 104)\)$/)`
  (`--neon-pink-text` dark/light), paired with the platform name `not.toHaveCSS` the same.
- The card button and the Report sit under every platform line with the same card name: scope by the line.
- Reports need a per-attempt set (prefix in SET-REGISTRY, see `sse`); withdraw from the dashboard's
  "With our crew" row (`Withdraw report for <label> on <platform>`).
Related: [[patterns-sync-status-tab-by-set-neo759]].
