---
name: log-only-text-promoted-to-stored
description: When marketplace error text moves from log-only to a stored, client-read field (NEO-762): check the sanitiser floor per adapter and code-unit truncation
metadata:
  type: project
---

Promoting a marketplace's own error text from the log line to a stored field
(`marketplaceListingSyncs.problems[].detail`, NEO-762) changes what the
sanitiser has to guarantee.

- Each adapter had its own log-grade sanitiser (eBay: email / 33+ run / 5+
  digit redaction; MySlabs: URL query + copy-photo token trim, ASCII only).
  The shared finisher (`lib/refusalDetail`) only strips Cc/Cf and caps, so
  the two paths store different floors. Ask for the redaction floor in the
  shared finisher, not per adapter.
- `.slice(0, n)` on UTF-16 code units can leave a lone surrogate; harmless
  in `console.log`, but Convex strings must be valid Unicode, so a stored
  value can fail the writing mutation (deterministically, on every retry).
  Probe with an emoji at position max-2 via `node --experimental-strip-types`
  on the pure module (the adapter module imports `_generated/api`; copy the
  function inline if codegen is absent).
- Enumerate writers with `grep -n "detail:"` across every drain; holds are
  NB-written, only `rejected` carries marketplace text.
- Readers were owner (`requireSignedIn` + own record), admin review
  (`requireAdmin`), crew request snapshot copied server-side from the
  caller's own record; all React text.

**How to apply:** any "show the marketplace's own words" change.
Related: [[neo475-body-scrubber]], [[signed-url-scrub-coverage]].
