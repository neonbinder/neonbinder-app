---
name: neo725-armed-per-row-resolver
description: Armed one-off = internalAction pager + per-row internalMutation that re-runs the verdict and re-checks the env flag; what held and the cheap pin it lacked
metadata:
  type: project
---

Shape that held (NEO-725 age-rule identity resolver): dry run by default; apply
needs exact confirm literal AND env flag in the action; the per-row
internalMutation re-checks the flag itself and re-runs the full eligibility
verdict in its own transaction before writing (TOCTOU closed), then writes via
the same helper the operator's click uses. Each row is its own txn, so a throw
rolls back only that row; a second run is a no-op because answered rows are
deleted and the new holder trips an "id now held" skip.

**Why:** the per-row mutation carries no identity (CLI has none), so only the
`internalMutation` keyword plus the flag stands between it and the public.

**How to apply:** on the next armed one-off, check (1) mutation re-checks flag,
(2) verdict re-run in-txn, not trusted from the query page, (3) mid-page
time-stop resumes from the page's own cursor, not continueCursor, (4) returns
project ids/names only, never the server-only external id, (5) a keyword pin in
publicFunctionAuth.test.ts like the reset-batch list (often missing: note it).
Related: [[neo304-armed-subtree-wipe]], [[public-function-auth-registry]].

**Widening a capped read for a one-off (NEO-725 delta):** replacing a
merged-to-8 helper with a per-leg `take(bound)` helper held when (a) "full" =
ANY leg returned `bound` rows, checked before the per-row gets, and maps to a
skip (fail closed); (b) the page size was re-derived from the new per-row
worst case. Check bytes as well as documents: the page comment budgets
documents only, and a player row with full teamYears/aliases arrays makes the
byte limit the tighter one. A query over the limit throws (no write), so it is
an operability note, not exposure. An exported helper taking `bound` as a bare
argument has no internal clamp; fine while its only callers are internal.
