---
name: meter-a-mutation-in-convex-test-via-exported-impl
description: To measure the db operations a Convex mutation makes (a read-budget pin), export its body as an impl function taking ctx and run it inside t.run with a counting Proxy over ctx.db
metadata:
  type: reference
---

A registered mutation cannot be wrapped from a convex-test caller, so a "how many
reads does a 50-card chunk cost" test needs the body exported (`fooImpl(ctx, userId,
args)`; the mutation is auth + cap + `fooImpl`). Inside `t.run`, call it with
`{ ...ctx, db: proxy }`. The Proxy counts a call as one op when it returns a
Promise (get, first, take, collect, insert, patch) and recurses into builder objects
(query, withIndex), adding the array length as documents read.

Measured on NEO-694 `linkOnOpenCards`: 50 cards, one lone-alias name each = 672
ops (572 reads of 322 docs, 100 writes). The meter charged on the settle's
`SETTLE_PAGE_READ_BUDGET` (600) over-estimates a heavy-ambiguity chunk (370 real ops
for about 600 metered) and under-estimates a link-heavy one, so assert real ops < 900.

A passing test prints nothing: log a probe with `appendFileSync`, then turn the
number into an assertion and delete the probe.
