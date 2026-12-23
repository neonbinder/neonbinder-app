---
name: anchored-refusal-matcher
description: Anchoring an error-text classifier (e.g. "is this requireAdmin's refusal") must admit every NB-authored wrapper prefix that feeds it; also grep a fix commit for planted throws
metadata:
  type: feedback
---

When a loose substring classifier on error text (`/Not authenticated|Admin access required/`) is
anchored to stop upstream text from tripping it, the anchored form must still admit every prefix the
house's OWN formatters put in front of the message before it reaches the classifier. In the Set Up
leaf build these were `Error: ` (errorLine), `Commit failed: ` (commitFailedLine) and `Failed — `
(failedText); the first anchored regex admitted only `Error: ` and the Convex client wrapper, so a
refusal on the commit or parallel path silently downgraded from "actor refused" (actor tombstoned,
pump stopped) to an ordinary failure (actor kept, pump continues).

**Why:** narrowing a security classifier trades false positives for false negatives; the false
negatives sit in whichever caller wraps the text, which the matcher's own test table never lists.

**How to apply:** for any classifier change, grep every call site, follow each argument back to its
formatter, and require one positive test row per formatter prefix. Related: a fix commit can also
carry a planted "PLANTED"/"throw new Error" probe left from a "make it red" check — grep the diff for
it before approving (see [[server-executor-minted-session]]).

**Follow-up (redacted messages):** a production Convex deployment redacts a plain `Error`'s message
to `[Request ID: ...] Server Error`, so a text classifier alone never fires in prod. The fix that held:
keep the anchored text as a fast path and, on any failure, re-read the authority itself (Clerk role,
the same read the pre-job gate makes) and refuse only on a plain refusal (404, banned/locked,
not-admin, bad subject); 5xx/429/408/401/403/unreachable/unparseable stay an ordinary failure.
Check parity with the pre-job gate, never-throws, and per-lap caching of the re-read. Residual to
look for: the tombstone (`clearActor`) is clear-unconditional, so a settle that read "actor null" or
"refused" before an admin Retry restamped the run clears the fresh actor; fix is clear-if-equal on
the actor observed. Availability only (clearing removes authority), so note-level.
