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
  Otherwise it is crowded: hard-assert exactly the cap shown (`toHaveLength(CAP)`, a named constant commented with the
  product constant) AND shown < count, push a `crowded` annotation, skip that read's row checks. `shown < count` alone lets a
  lowered cap or dropped rows make every read crowded and stay green (an audit's cap-3 plant did).
- The FIRST own-row read after the sync is hard: crowded there fails by name ("crowded before the first read: no proof this
  run"), since every later read would be crowded too. Put it straight after the sync (move unrelated sections, e.g. the hub,
  after it) to keep the race window short. A precondition read from shown rows only ("no Tennis set before") says so in a comment.
- A row that IS shown is always checked; a built row shown after the build is always red (assert it before the judgement).
- Every Back to the tab remounts and re-reads: judge each later read, not once per spec.
- Key rows by label AND sport line: another sport can list the same "2026 Panini Panini Instant"; scope door links through that row.
- Plants: the cap cut to 3 goes RED at the exact-cap assert (`--expect` its message); the query omitting the set goes RED at
  the first read's door; keeping it after the build goes RED at the built-row check. Each needs `plant --fresh` on a fresh-only
  spec (on a spent seed the precondition fails first and `--expect` does not match).

Related: [[patterns-teardown-count-assert-and-lane-clear]], [[patterns-bsc-team-lane-is-shared-across-shards]].
