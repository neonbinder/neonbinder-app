---
name: patterns-sync-status-tab-errors-and-admin-copy-neo759
description: NEO-759 Sync status tab error lines, card buttons, seller-fix holds absent, Admin read-only reason copy, killed-run flip, arrival focus on "Listed now"
metadata:
  type: project
---

Porting the eBay listing specs to the by-set tab (NEO-759, see [[patterns-sync-status-tab-by-set-neo759]]):

- **Error line**: `syncRun().line` text is "<Platform><N> listed, <M> error(s), <M> error(s) to look at<time>..."
  (sr-only tail only on a line WITH an error; "Synced, " only on one without). Assert with
  `toHaveText(/^eBay0 listed, 1 error, 1 error to look at/)`; `listed(n)` at count 0 is the no-"Synced" negative.
- **Error card**: a button named `problemCardName` ("#C1 George Brett") inside the line; click opens the card
  panel (`detail=` on the same URL); Back closes it and focus returns to the button. Report button name:
  "Report to our crew about <set> on <platform>" (sr-only tail). Don't press it in a listing spec (writes a report).
- **Seller-fix holds (noPhoto, noPrice...) are NOT on the tab** (Jason's ruling 2). Pair "Synced, N listed" with
  `setItem.getByText(/held back|skipped/)` count 0; prove the hold on Admin.
- **Admin is read-only copy**: `problemCopyReadOnly` differs from the seller sentence. noPhoto on Admin:
  "No photo on a copy of this card yet, and eBay listings need one."; titleTooLong: "Its title is over the
  80-character limit for listings, so it's held back until it's shortened in the set builder."
- **Killed run (/testing/killed-drain)**: tab shows it under "Syncing now", then flips: `running` count 0,
  `idle`, line back with the old count ("Synced, 2 listed": the dead record settles idle, no new error).
  The failed step is only on Admin (`finishedRun().step(label, "failed")`).
- **Paused / not connected**: tile blockers are nested listitems (pink); not connected is a plain `<p>`, so
  `tile.getByRole("listitem")` count 0 proves "nothing pink". Paused shows only when connected (not-connected wins).
- **Arrival focus** ("See what's syncing"): SyncStatusTab focuses the "Listed now" h2 always, not the first h2.
- A `has:` locator must be page-rooted (`page.getByRole(...)`), never `line.getByRole(...)`.

**Why:** the tab shows errors only; ledgers and holds moved to Admin's old view.
**How to apply:** any spec reading a set's sync result on `/inventory?tab=sync`.
