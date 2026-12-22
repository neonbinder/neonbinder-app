---
name: filechooser-bare-key-race-and-local-trace-masks-it
description: waitForEvent("filechooser") then keyboard.press can miss the picker on a busy page; local traces hide it, CI has traces off; how to widen it
metadata:
  type: reference
---

`page.waitForEvent("filechooser")` switches Chrome's picker interception on in the background; nothing awaits it. A bare
`page.keyboard.press()` right after it can reach the page first when the main thread is busy: the button gets its click, the
picker opens unseen, the wait times out (NEO-870). A locator click is safe: its actionability reads come after the arming.

**How to apply:** arm the picker, THEN `locator.focus()` and `toBeFocused()` (page round trips that queue behind the arming), then press.

- **Local traces mask it.** Config: trace off in CI, retain-on-failure locally; a trace snapshots the page before each action,
  which is an extra round trip. To reproduce a CI-only race of a few ms, put `test.use({ trace: "off" })` in a throwaway copy (file level, not in a describe).
- **Widen it:** `setInterval` with a 30 ms busy loop every 30 ms, started 100 ms before the focus: old order missed 35 of 40 in the real walk, new order 0 of 40.
- **Read the wire log before blaming focus.** A key that hits Save & next navigates and sends `tidyLookups:forgetLeaf` within
  0.5 s; none of that means the key went elsewhere. A CI `error-context.md` can be taken after the failure reset remounted
  the page, so its `[active]` element is the remounted page's, not the failure's. See [[failure-screenshot-shows-the-finally-end-state]].
- Drawer Regenerate (NEO-927): the title shows, and `readonly` comes ~13 ms later, so value + `toBeEditable` prove no save.
  Put another line on the drawer's one status first, then await "Saved Card title".
