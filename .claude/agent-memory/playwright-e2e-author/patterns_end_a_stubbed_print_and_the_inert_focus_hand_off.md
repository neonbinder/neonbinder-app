---
name: patterns-end-a-stubbed-print-and-the-inert-focus-hand-off
description: NEO-1102 stubClosablePrintDialog ends a captured print (afterprint) with no evaluate; a rAF focus hand-off after a dialog closes can hit a still-inert page
metadata:
  type: project
---

- **Prove what the app does after a print:** `stubClosablePrintDialog(page)` in place of `stubPrintDialog`,
  read the pages, then `close()`. It uses `exposeBinding` (the print frame awaits it and fires `afterprint`
  on itself), so no `evaluate`. The iframe goes, so a second print on the same page reads its own document.
- **A focus hand-off that is red in a browser and green in jsdom: look at `inert`.** jsdom ignores `inert`,
  so a unit test cannot see it. A dialog that releases `inertBackground` in a passive effect cleanup
  releases it after the commit; a host's `requestAnimationFrame(() => el.focus())` asked for at the close
  can run first, and `focus()` on an inert element does nothing.
- **How it was measured:** a temporary copy of the spec with an init script that wraps
  `HTMLElement.prototype.focus` and logs `closest("[inert]")` and `activeElement` before and after, plus a
  MutationObserver on `inert`; the focus assertion made `expect.soft` in the copy only, so the same run
  also proved the rest of the spec.

**Why:** the first red read as "focus went nowhere", with no focused element in the snapshot.
**How to apply:** any `toBeFocused` red just after a modal closes and its opener is removed.
Related: [[patterns_focus_park_vs_deferred_tiles_and_prod_build_plants]]
