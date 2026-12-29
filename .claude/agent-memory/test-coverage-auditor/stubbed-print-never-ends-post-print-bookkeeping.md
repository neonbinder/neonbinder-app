---
name: stubbed-print-never-ends-post-print-bookkeeping
description: The E2E print stub never fires afterprint, so anything run after a print resolves (record, close dialog, focus return) is unexercised for 120 s; the spec must end the print itself
metadata:
  type: feedback
---

`stubPrintDialog` (support/print-capture.ts) replaces `window.print` and never
fires `afterprint`. `printHtmlDocument` resolves only on that event or a long
fallback far past the 7 s budget.

**Why:** a feature that records or changes state after a successful print
(NEO-1102 printed counts) looks covered by a capture-and-decode spec while the
post-print half never runs.

**How to apply:** when a diff adds behaviour after a print call, require the
spec to dispatch `afterprint` on the print frame's window (after reading the
frame's markup, since the frame is then removed), then assert the dialog closes
and the effect. Also ask what a browser-level print cancel does: it fires
`afterprint` too.
