---
name: patterns-sync-status-tab-errors-and-admin-copy-neo759
description: NEO-759 Sync status tab error lines, card buttons, seller-fix holds absent, Admin read-only reason copy, killed-run flip, arrival focus on "Listed now"
metadata:
  type: project
---

Porting the eBay listing specs to the by-set tab (NEO-759, see [[patterns-sync-status-tab-by-set-neo759]]):

- **Error line** (after the audit round): `syncRun().line` text is "<Platform><N> listed, <M> error(s)<time>..."; "N listed"
  and ", M errors" are two spans (ink, pink), nothing unseen after them, so `getByText("0 listed, 1 error")` matches nothing.
  Assert `toHaveText(/^eBay0 listed, 1 error(?!s)/)` (the time follows), pink on `getByText(/^, 1 error$/)`, ink on
  `getByText("0 listed", { exact: true })`. "Synced, " (sr-only) still only on a line with no error.
- **Error card**: inside the list "Errors in <set> on <platform>", a button "#C1 George Brett, in <set> on <platform>"
  (tail sr-only; match `^#C1 George Brett ?, in ...$`), described (`toHaveAccessibleDescription`) by its sentence; a
  rejected card with detail reads "<Platform> turned this one down. Reason: <detail>". Click opens the card panel
  (`detail=` on the same URL, same CardDrawer dialog on phones); Back closes it and focus returns to the button.
  Report: "Report to our crew about <set> on <platform>". Don't press it in a listing spec (writes a report).
- Sets are `article`s named by their h3 (`setItem` = `recent.getByRole("article", { name, exact })`).
- "Show all N errors" needs > 10 errors on a set; no seed or demo set has that: unit test only.
- Demo Report (DemoReport) flips to a focused `role=status` "Reported to our crew about <set> on <platform>":
  filter `getByRole("status")` by `hasText` (the sr-only tail is in textContent), then `toBeFocused`.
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
