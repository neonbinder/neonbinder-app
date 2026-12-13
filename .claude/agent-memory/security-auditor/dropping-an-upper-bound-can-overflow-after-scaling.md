---
name: dropping-an-upper-bound-can-overflow-after-scaling
description: When a diff removes a numeric ceiling from a parser that later scales (dollars*100), check finiteness AFTER scaling; a finite input can become Infinity
metadata:
  type: feedback
---

When a diff deletes an upper bound from a money/number parser, re-check the
finiteness guard's position. `Number.isFinite(n) && n >= 0 ? Math.round(n*100)/100`
passes a finite n near 1e307 and returns Infinity; the old ceiling was what
kept the scaled value finite. A digits-only string regex does not help
(300 nines is finite, x100 is not).

**Why:** seen on the fake BSC's `readDollars` when its $100,000 ceiling was
dropped (NEO-809); the doc claimed "any finite price" while the result could
be non-finite and then serialise as null.

**How to apply:** on any "remove the cap" diff, test the largest finite input
through the whole conversion; fix by checking the scaled result, or keep a
sanity ceiling such as `Number.MAX_SAFE_INTEGER` cents. Related: NB's own
entry bound is `isPriceCents` in convex (safe integer, capped), so marketplace
plans may rely on writers rather than re-capping.
