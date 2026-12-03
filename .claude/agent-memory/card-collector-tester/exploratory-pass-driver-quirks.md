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
