---
name: cache-seam-begin-must-always-settle
description: A fetch-cache header taken with begin() is `fetching` until settled; an early return leaves Retry refused as in_flight; ledger lines mix declared and seam-made headers
metadata:
  type: reference
---

- `beginCacheWrite` moves the header to `fetching` (new generation). Any exit after it that does not call store/fail leaves it `fetching` for 10 minutes, and every retry reads `in_flight` (fetches live, writes nothing). Begin lazily, right before the request, after every early refusal (no cookie, no token, unscoped), and settle on every path including a thrown walk.
- An attempt that stops BEFORE the seam (no sign-in) never touches the header: a declared line stays `waiting` forever in the ledger. The caller (`setUpFetch.fetchLine`) must settle `waiting` -> `failed` itself (`markLineFailed`) so Retry shows.
- `statusForSet` lists every header of the set: the seam also writes unlabelled `options` headers and unlabelled checklist headers for requests nobody declared (a probe, a fan-out combo). Consumers filter `kind === "checklist"`; tests count `kind` first.
- A declared line and the seam's header are one row only when the key is byte-identical: derive a line's request from the stored `requestKey` (parse `request`), never recompute, when re-running it.
- A partial walk (SportLots first page) must not begin a write: it can only fail the header and would flip a `waiting` line to failed.
