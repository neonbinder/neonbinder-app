---
name: reference-measure-a-page-read-cost-by-bisecting-transaction-limits
description: How to put a real number on a paginated public query's db calls and documents read in convex-test, so a page-size cap is chosen from a measurement rather than a guess
metadata:
  type: reference
---

To size a page (e.g. a 200-line public box page) measure it: build a fresh
`convexTest({ schema, modules, transactionLimits: { databaseQueries: N } })`
per probe, seed with raw `t.run` inserts (inserts are not reads, so a tight cap
does not break seeding; a seed that goes through mutations burns the cap), run
the query, and bisect N for the smallest cap that still returns the whole page.
Do the same for `documentsRead`. Cap is fixed at construction, hence one `t`
per probe. Write results with `appendFileSync` (passing tests hide console).

Measure two fixtures: lines sharing a variant/players/teams (the reader's
per-page caches make this ~2 calls a line) and the worst shape (every line its
own card, variant, 3 players, 2 teams, ~8 calls a line). Compare with Convex's
4,096 db calls / 32,000 documents / 16 MiB per function. The slug must be 3+
chars (`isSlug`) or a public box read silently answers empty and every bisect
"needs" the maximum.

Related: [[reference_convex_test_transaction_limits_pin_the_read_set]].
