---
name: scheduled-fill-negatives-are-vacuous
description: When a write lands through a scheduled job (runAfter(0)) after creation, a "nothing filled" assert right after creation passes before the job runs; positives wait fine with web-first expects
metadata:
  type: feedback
---

A field filled by a scheduled job a moment after the row is created (NEO-859 follow-up: a set's
whole-set team read from its name moved out of the insert into `runAfter(0)`) changes how a spec
can prove it.

- **Positive** ("the set has team X"): a plain web-first `expect(...).toBeVisible()` on the open,
  reactive panel waits for the job inside the 7 s budget. No sleep, no budget raise.
- **Negative** ("this name fills nothing"): asserted right after creation it passes even if the
  job would wrongly fill a moment later. Prove it only after something that shows the job had its
  chance (e.g. a later-created row whose fill DID land, then come back), or leave the negative to
  the unit tests that run `finishAllScheduledFunctions`.

**Why:** Jason forbids sleeps and timeout raises (QUICK hard rules 3-4), and a vacuous negative is
a test that stopped testing ([[a-green-suite-can-mean-the-test-stopped-testing]]).

**How to apply:** whenever a brief says a fill/derivation is "scheduled" or "lands a moment after",
audit every negative in the touched specs for this ordering.
