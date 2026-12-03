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
