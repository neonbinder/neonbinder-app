---
name: header-number-null-is-zero
description: Number(headers.get("retry-after")) is 0 when the header is absent; a "finite and >= 0" check reads a missing header as "retry now"
metadata:
  type: reference
---

`Number(response.headers.get(x))` turns a missing header (null) into 0, which passes `Number.isFinite(n) && n >= 0`. A Retry-After reader written that way retries a 429 with no wait. Check `=== null` and a digit regex first (adapters/npb.ts `retryAfterMs`). A fake-clock test that asserts the first backoff wait equals the table value catches it.

Same adapter family: when slicing a list section out of a page, cut at the closing `</section>`, or footer/menu anchors with the same class leak in (found by a synthetic page with a decoy footer link).
