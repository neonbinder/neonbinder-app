---
name: exploratory-pass-driver-quirks
description: Browser-driving quirks for local exploratory passes (window resize lag, live lists shifting, seeding hops that succeed but show nothing, where hand-made teams come from)
metadata:
  type: reference
---

- Chrome `resize_window` can apply a beat late; a click sent right after it lands in the old coordinate frame. Take a fresh screenshot after resizing before any coordinate click, or click by `find` ref.
- Admin review lists are live subscriptions: specs sharing the deployment add rows mid-pass, shifting everything below. Click by ref, not by coordinate, and don't settle other specs' rows.
- Testing seed hops (e.g. `/testing/seed-mlb-suggestion`) report "Seeded ..." even when the row agrees with live NB data; the screen query then drops it, so nothing shows. Seed a value that actually disagrees.
- Admin Team Management has no "add team" button; to make a hand-made team, use a player's Career history "+ Add team" picker, which opens the New Team dialog (and lets you create your own league).
- `navigate` with a URL copied from tab context fails when ids show as REDACTED; use `back`/`forward` or click through instead.
- Playwright `locator.click()` scrolls a sticky wizard footer "into view" when the root has `scroll-padding-bottom`, so a footer-position check after it reads a false jump. Measure with `page.mouse.click(x,y)` from `boundingBox()`; a keyboard Tab into the footer is the real-user case that does scroll.
- A fresh `goto` of a wizard step shows the app's full-page "Loading..." first; to catch a step's own skeleton, navigate in-app (rail link) and poll every ~60 ms.

- **A second tab can appear in your own Chrome tab group and drive the same test user** (another session sharing the extension). It navigated, reported and read threads while I worked, so unread badges cleared and threads reopened "by me". Before calling a state change a bug, check the tab list and the event's timestamp; if a foreign tab is live, confirm through code or a headless run (`/testing/sign-in` per context) instead.
- **The Chrome extension cannot fill a file input** (no file-upload tool; Add front opens an OS dialog). Drive uploads from a small headless Playwright script (sign in via `/testing/sign-in?redirect=...`, click through by role, `setInputFiles` on the labelled hidden input); the Chrome tab sees the result live through Convex.
- **Before Decline/Approve on an admin review, re-read the open item's heading.** When the live list shrinks under you, a click on an old row position can hit nothing and leave the previous item (another session's) open; I once declined a foreign request that way. Click rows by `find` ref and confirm the heading first.
- **A branch that changes `services/preprocess` cannot be exercised end to end locally**: the per-worktree deployment calls the dev preprocess, so any new request field/route fails ("Didn't come out" style). Report it as unverified, and check whether the outcome copy promises success before the async job finishes.
- **Testing seed hops validate like the real writer.** A sync-suggestion hop (e.g. football `playerIdentity`) refuses a draft with an empty `sourceName` as "not fit to store"; pass every name field. Sport-row labels set by an ops script (e.g. a managing-stint label) are absent on a fresh deployment until a seed hop or the script sets them, so copy reads the fallback word first.
- **After Dismiss/Keep, read the toast's subject.** A toast naming the player ("Dismissed <name>.") reads as if the person was dismissed; check every outcome line names the question, not the row.
