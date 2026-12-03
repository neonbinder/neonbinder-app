---
name: patterns-request-thread-specs-second-tab-crew
description: NEO-720 request-thread specs - crew acts in a second tab of the same context so the collector's tab proves live updates; a testing mutation needs a /testing hop before a spec can call it
metadata:
  type: feedback
---

Request-thread specs (NEO-720, `/requests`, sync reports) play crew and collector on one admin account. Put the crew in `context.newPage()` (same session) and run seed hops there too, so the collector's tab stays on the dashboard or the open thread and every change is proved LIVE: a row leaving after a seeded sync finish is then a real `toHaveCount(0)` on a page already proven loaded, not a negative on a fresh load.

**Why:** a negative assert right after a `/testing/...` hop's redirect can pass before the crew-desk query loads (dead-page trap); and the live arrival line ("New message from our crew.") only shows on a thread that is open when the message lands.

**How to apply:**
- A thread opened while a crew message arrives may stay unread (markRead runs on mount only); `page.reload()` the thread before asserting a row without "New reply", so the spec holds whichever way the product treats arrivals.
- A Convex testing mutation (e.g. `seedMyTestSyncFinish`) is unreachable from a spec until `/testing/seed-dashboard` (or another hop page) maps a URL param to it: no `evaluate`, no client. Check the hop page before writing the step; if missing, report it as a gap for the owner of the page.
- The Admin tab's unread count is shared by every admin (all workers' reports): assert only its presence (`/^\d+\+? unread$/`); the per-report proof is the "New message" tag on the row. Filter the report row by the per-attempt set's single-token name, not the note: the row quotes the collector's NEWEST message, so a note filter breaks after a reopen (assert the quote, “<note>”, where it changes).
- Enter Card Requests at `/admin/card-requests?status=waiting` (or `?kind=sync`): the bare page replaces itself with `?kind=sync` when only sync reports hold an unread message, which other workers decide in CI.
- On /requests a phone shows the thread alone: the "Show" chips are hidden while a thread is open, so assert a link's `show=` by URL on both and the lit chip only on desktop.
- An empty `role="alert"` with `empty:hidden` leaves the accessibility tree: "cleared" is `toHaveCount(0)`, not `toHaveText("")`.
- Page-wide negatives ("Sync to see it land." count 0) catch earlier attempts' rows on the same worker account (plant runs leave fixed-awaiting reports); scope them to this attempt's row or Sync status article.
- Report specs need a per-attempt hand-made set (`rtc`, `fsr`, `nlg` in SET-REGISTRY): a crew close settles every open report on (variant, platform).
