---
name: paused-query-answers-after-the-save-line
description: Skipping a live query during a save speeds the save (its await waits for every subscribed re-run), but its answer and anything gated on it now lands about one query after the "Saved" line
metadata:
  type: reference
---

A Convex mutation's `await` resolves only on the Transition that carries every
subscribed query's re-run, so a query re-keyed by each committed page delays the
"Saved N cards." line. Skipping it while `committing` (NEO-626, the career gaps;
same hold as `useSettleLeafOnRead`) removes that wait.

**The trade:** the line no longer implies the query has answered. Badges, the
"N need you" count and a walk gated on `ready` appear one query later. A spec
helper that reads "is the walk open?" once at the line can then say no for a
walk opened by that query alone (`settleWalkAfterCommit`: pass `opens: true`).

**How to apply:** `ready` must include `!paused` (with no pairs to ask, the
hook would otherwise report ready mid-save), and the pause must end in a
`finally`. Related: [[reference-convex-mutation-resolves-after-queries-reflect-it]].
