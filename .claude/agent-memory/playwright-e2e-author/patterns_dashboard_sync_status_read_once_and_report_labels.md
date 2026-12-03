---
name: patterns-dashboard-sync-status-read-once-and-report-labels
description: Dashboard Sync status is read once per mount (not live); the card panel and Sync status name a reported set differently; review links whose href waits on a second query
metadata:
  type: feedback
---

Three traps met on the NEO-720 report specs (dashboard Sync status, card panel Report, crew review):

1. **Sync status is read once per visit** (`useDashboardServer` `useSyncAlertsRaw` → `useReadOnce`, NEO-392), while
   the "With our crew" rows are a live subscription (`crewDesk.mine`). A change made in a second tab (a seed hop such
   as `?syncFinish=clean`) moves the crew row live but leaves the Sync status article stale until the next load:
   `page.reload()` before asserting the article or its failure sentence is gone.

2. **Two labels for one set.** Sync status's Report button names the set by the server label
   ("2024 Topps <set> Base"); the card panel's Report (`CardDetail` → `setLabel(card.set)`) names it the collection way
   ("2024 <set>"). The request thread heading and dashboard row use the server label. Read each label off its own
   button: the panel's links ("Open request for …", "Reported, see thread for …") carry the panel label; the thread
   heading, the crew row and Sync status's own links carry the server one.

3. **A link whose href depends on a second query** (`SyncReportReview` "Open the set builder": bare
   `/admin/set-builder` until `getAncestorChain` answers). A click right after the review's heading can land on the
   bare page. Assert `toHaveAttribute("href", /^\/admin\/set-builder\?/)` before clicking, and report the loading
   fallback as a product finding.

4. **View links are relative.** `ParamLink`-based links (e.g. "See what's syncing", `SyncStatusLink`, `?tab=sync`)
   stay on the page they are on. Hosted off Inventory (the SyncButton on a /requests thread) they land on
   `/requests?tab=sync`, which `toHaveURL(/tab=sync/)` happily passes: assert the destination's own heading, not the
   param. NEO-720 fixed it with a replace-redirect on the Requests page.

**Why:** all four looked like timing on the first run; each is a concrete mechanism visible in the screenshot and
error-context (stale article beside a crew tab showing none; heading text differs from the captured label; URL bare).

**How to apply:** global `region "Sync status" article toHaveCount(0)` after `?clear=1` is order-dependent locally
(no failure reset without `PW_FAILURE_RESET=1`): scope it to the attempt's own set label. See also
[[patterns-negative-asserts-pass-on-a-dead-page]].
