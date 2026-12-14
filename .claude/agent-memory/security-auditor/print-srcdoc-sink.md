---
name: print-srcdoc-sink
description: lib/print bodyHtml lands verbatim in a same-origin, unsandboxed iframe srcdoc; any marketplace/external text there must be HTML-escaped
metadata:
  type: reference
---

`printHtmlDocument` (apps/web/lib/print/print-html.ts) sets `iframe.srcdoc = buildDocument(...)`
on a SAME-ORIGIN iframe with no `sandbox`. Anything interpolated into `bodyHtml` executes with
the app's origin if unescaped, so every print builder is an XSS sink for marketplace values
(order numbers, label URLs from EasyPost).

**How to apply:** on a print-HTML diff, check each interpolation: text and attribute values
through the file's escape helper (order-sticker-html.ts `escapeAttr` covers & < > " ' and is
safe for both); CSS should only ever receive computed numbers/booleans, never external strings.
Platform display names come from NB's static `PLATFORM_NAME` map, not the marketplace.
Seen clean on NEO-810 (sticker caption).
