---
name: patterns-sync-status-tab-by-set-neo759
description: NEO-759 seller Sync status tab is grouped by set; handles, the queue/idle evidence, and why finished-run steps are read on /admin/sync-status
metadata:
  type: project
---

NEO-759 rebuilt `/inventory?tab=sync` (SyncStatusScreen.tsx). The old per-platform regions,
"Nothing syncing right now.", "Nothing waiting.", finished-run step lists and held-back rows are gone
from the seller's tab; `/admin/sync-status` still renders the old SyncStatusView (steps, "2 listed,
2 updated", "1 taken to 0", "held back").

**Why:** Jason wanted the tab by set, errors only; the plan put finished-run evidence on Admin.

**How to apply:**
- Regions by h2: "Syncing now", "Queued for the next sync (N)" (list has the same name), "Listed now",
  "Recent syncs". All `support/collection.ts`: `syncStatusTab`, `syncRun(page, set, platform)`,
  `queueSettled(page, set, platform)`, `finishedRun` + `openAdminSyncStatus`.
- Set: an `article` named by its h3 (`exact`); its platform line is an inner li, textContent `^<Platform>Synced, N listed`
  ("Synced, " is sr-only and only on a line with NO error, so it doubles as the no-error proof).
  Anchor the line regex on the outcome: an error item "BuySportsCards didn't answer" also starts
  with the platform name.
- Absence evidence as a visible locator: `main.filter({ hasNot: page.getByRole(...) })` then the
  "Listed now" h2 inside it (inner rooted at page is fine: the target is a descendant of main).
- Groups skip a set while it runs, so the set's line coming back is the finished signal (with the
  queue settled first, as NEO-433).
- Read Admin on `page.context().newPage()` so the seller page keeps its drilled checklist; close it
  only after the checks pass, so a red keeps it for the failure screenshot.
- Arrival focus: SyncStatusTab focuses the "Listed now" h2 (not the first h2), whatever runs or waits above it.
Related: [[listing-specs-race-the-sales-poll]], [[patterns_marketplace_listing_spec_shape]].
