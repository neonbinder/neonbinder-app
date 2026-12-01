---
name: patterns-file-drop-with-native-locator-drop
description: Drop a file on a drop zone with Playwright's native locator.drop (1.63+), on a perceivable child inside the drop target; never evaluateHandle a DataTransfer
metadata:
  type: feedback
---

To prove a file drop zone, use `locator.drop({ files: { name, mimeType, buffer } })` (Playwright 1.63+;
check `node_modules/playwright-core/types/types.d.ts` for `drop(payload`). It builds the DataTransfer
in the page and fires dragenter/dragover/drop, and throws if no dragover listener cancels, so a zone
that stopped accepting drops fails at the drop itself.

**Why:** the older recipe (`page.evaluateHandle(() => new DataTransfer())` + `dispatchEvent`) is
`evaluate`, which GUIDE hard rules 2 and 8 forbid outside the no-flash check.

**How to apply:** `drop` dispatches on the located element itself, and events bubble UP only. When the
handlers sit on an inner frame (not the named region, e.g. so a portaled dialog's drops do not reach
it), target a perceivable child inside that frame (hint text, a button), not the region. Do not assert
a transient "Reading <file>…" line for a tiny text file: it clears as the preview opens (R10 race);
assert the outcome (preview naming the file, or the alert). First used NEO-707.
