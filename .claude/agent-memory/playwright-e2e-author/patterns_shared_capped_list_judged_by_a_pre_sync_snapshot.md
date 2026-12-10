---
name: patterns-shared-capped-list-judged-by-a-pre-sync-snapshot
description: A global newest-first list cut at N rows (Sets to Build, NEO-788) - judge each read against a snapshot taken before the spec's own sync; key rows by label AND sport
metadata:
  type: project
---

A list that is global (every sport), newest first and cut at a cap cannot prove "my row is listed" or "my row left" on its own:
another shard's year-wide sync (hundreds of newer sets) can push the spec's rows past the cut at any moment (NEO-788, the
Sets to Build spec; an "older row" pair went red at its own presence check).

**Why:** creation order is fixed, so a spec cannot make its rows newer, and no filter exists on the list. Any concurrent writer
of newer rows breaks a fixed pivot row.

**How to apply:**
- Read the list once BEFORE the spec's own sync and keep its row keys (`before`). Every one of them is older than the spec's rows.
- At each later read (after the h2 count has landed; the list is read once on mount, rows render with the count), the read can
  judge the spec's rows when the spec's row is shown, OR the heading count equals the rows shown, OR any `before` row is still shown.
  Otherwise it is crowded: hard-assert the cut (shown < count), push a `crowded` annotation, skip that read's row checks.
- A row that IS shown is always checked; a built row shown after the build is always red (assert it before the judgement).
- Every Back to the tab remounts and re-reads: judge each read, not once per spec. Chain dependent steps (a second wizard visit
  that relies on the first) on a flag from the first, not on a later read.
- Key rows by label AND sport line: another sport can list the same "2026 Panini Panini Instant"; scope door links through that row.
- Prove the crowded branch cannot false-red with a green plant that shrinks the cap (cap 3): the run stays green with `crowded`
  annotations. Prove the real breaks with plants that omit the set and keep it after the build; both need `plant --fresh` on a
  fresh-only spec (on a spent seed the precondition fails first and `--expect` does not match).

Related: [[patterns-teardown-count-assert-and-lane-clear]], [[patterns-bsc-team-lane-is-shared-across-shards]].
