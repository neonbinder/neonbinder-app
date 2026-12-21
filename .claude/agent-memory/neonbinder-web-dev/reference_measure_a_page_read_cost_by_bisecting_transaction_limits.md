---
name: reference-measure-a-page-read-cost-by-bisecting-transaction-limits
description: How to put a real number on a Convex function's db calls and documents read in convex-test (bisect transactionLimits, or read getTransactionMetrics via the syscall in t.run), and pin it with transactionLimits true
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

**Faster than bisecting: read the metrics directly (NEO-925).** Inside one
`t.run(async (ctx) => ...)`, call the function's own handler
(`(fn as any)._handler(ctx, args)`, the registered export keeps it) and then
`JSON.parse(await (globalThis as any).Convex.asyncSyscall("1.0/getTransactionMetrics", "{}"))`:
convex-test tracks `databaseQueries` / `documentsRead` used and remaining on
every transaction, enforced or not. One run gives every number; keep it in a
throwaway test file, never in a committed one. To PIN the result, build the
harness with `transactionLimits: true` (Convex's real defaults, enforced) and
assert behaviour at cap scale; flip the code under test once to see it trip.
Each `ctx.db.get` is one index range: a walk that already read card rows
(`by_selector_option` pages) and then `get`s each again doubles its ranges.
A one-variant cap fixture never reaches a `MAX_CANDIDATES`-style cap when the
walk takes `MAX_VARIANT_CARDS` (2,000) per variant: spread cards over 3+.

Quickest of all for a public query that needs an identity: a temporary
`console.log(JSON.stringify(await (ctx as any).meta.getTransactionMetrics()))`
at the end of the handler, run through `s.me.query(...)` with
`npx vitest run <file> -t <name> --silent=false` (the suite hides console
output otherwise); delete the line and grep for it before handing back.

Related: [[reference_convex_test_transaction_limits_pin_the_read_set]].
