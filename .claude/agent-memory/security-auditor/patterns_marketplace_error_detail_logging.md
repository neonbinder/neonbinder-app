---
name: patterns-marketplace-error-detail-logging
description: How to audit an adapter that logs a marketplace's own error text: what the house sanitiser strips, what it leaves (path-embedded capability tokens), and the severity bar
metadata:
  type: feedback
---

An adapter may keep a marketplace's refusal reason as a log-only `detail` (MySlabs, NEO-761): one line read from `{detail}`, `{error}` or DRF `{field: [msgs]}`, URLs cut to origin + path, non-printable-ASCII to `?`, capped at 200 chars, never on the user-facing `message` or in a stored row.

**Why:** the earlier rule was "never the marketplace's text, it can echo the request"; logging it was accepted because the request holds only NB's own listing data (title, price, hashed-owner SKU, photo URL), already sent to the marketplace and public once listed, and Convex logs are team-only.

**How to apply:** check (1) `detail` never reaches a returns validator, a stored lastError/problem row or a UI string (grep `failure.detail`); (2) 401/429 and the token endpoint stay off this path; (3) a capability token in a URL *path* (e.g. the copy-photo route `/copy-photo/<token>/...`) survives origin+path trimming: note-level, not a blocker, while that URL is the one handed to the marketplace anyway. Escalate only if the request body would carry a secret, a raw user id or buyer PII.
