---
name: patterns-parallel-build-followed-per-tick
description: A multi-parallel build is waited on tick by tick with followParallelBuild (set-builder.ts), never one expectAfterMarketplace on the end heading
metadata:
  type: feedback
---

A parallel build run ("Building parallels of X — k of N" heading, then "X parallels — …")
is followed with `followParallelBuild(page, source, { what })` from `support/set-builder.ts`
(NEO-722 / NEO-577). Each heading tick gets its own 7 s plus BSC credit; the helper returns
the end heading's text, so assert the exact end ("stopped after 1 of N", "4 built") after it
with a plain 7 s expect.

**Why:** Jason, 2026-12-08: each tick is a change the operator sees, so it gets its own
budget. One wait across a whole run summed every parallel's own time against one 7 s.

**How to apply:**
- After a Stop press, first assert the "Stopping after this one…" button (it appears at once),
  then follow the build. A stopped run keeps "— k of N" until the in-flight parallel returns.
- Anything that appears only after the run ends (a drawer coming back, the Card titles
  dialog) is then a plain 7 s step, not a marketplace wait.
- A single-parallel rebuild from a row ("Rebuild from X") is not a ticking run; the helper
  does not apply there.
- A red reading "<what>: parallel k of N … BuySportsCards held it 0.0 s" is one parallel's
  own build being slow, which is a product finding to report, not a budget to raise.
- To plant a break, replace the helper's per-tick `expectAfterMarketplace` with a 500 ms
  `expect(...).toBeVisible`, but only on a spec that already reaches its first tick.

Related: [[patterns-bsc-budget-rules-and-sportlots-helper]].
