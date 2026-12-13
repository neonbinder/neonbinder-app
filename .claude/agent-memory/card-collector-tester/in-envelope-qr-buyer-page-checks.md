---
name: in-envelope-qr-buyer-page-checks
description: Checks for any page reached from a code packed INSIDE the shipment (order QR sticker) — reader already holds the cards; plus driver quirks for /track passes
metadata:
  type: feedback
---

A code that ships inside the envelope is read by someone who already has the envelope open.
Judge every state's copy from that seat: "getting packed" / "on the way" / "Track with <carrier>"
contradict the reader's hands (marketplace ship flags lag the real mailing, so "preparing" is the
common case, not the edge). Lead with what's in the envelope; ship state is secondary.

**Why:** NEO-810 pass (2026-12-13) — the headline set was written as if the page were a pre-arrival tracker.

**How to apply:** for any in-package QR/NFC/insert feature, ask "who scans this, and when?" before
reviewing headings; also ask about bulk print (dealers pack dozens of orders) and real-printer scan
density at the sticker size.

Driver quirks: the public shell (`/track`, signed-out pages) is pinned dark, so light/dark emulation
changes nothing there — say so rather than report a theme bug. A headless `window.print` stub never
fires `afterprint`, so a Print button stays aria-busy/faded until the 120 s fallback: not a finding.
Order tokens are readable with `npx convex data marketplaceSales --limit 8 --order desc --format jsonLines`.
