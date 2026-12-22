---
name: incremental-insert-beside-a-generation-sweep
description: Appending rows to a generation-swept derived table (collectionBinderFits) between recomputes — stamp max(generation, nextGeneration), plan in a query, keep catalog order when deferring a class of candidates
metadata:
  type: project
---

`collectionBinderFits` is rewritten by `recomputeFits` (plan query → claim
generation → write pages → `finishFits` deletes every row with an older
generation). Anything that inserts rows *between* recomputes (NEO-925's
owned-parallel upkeep) must survive that sweep and stay cheap on the save path.

- **Stamp `max(state.generation, state.nextGeneration)`**, not `state.generation`.
  A recompute already claimed (nextGeneration = G+1) sweeps everything < G+1, and
  its plan may have run before the copy arrived, so a row stamped G vanishes until
  the next nightly pass. A window between plan and claim stays; nightly heals it.
- **Plan in a query, write by point reads.** A scheduled mutation that lists the
  owner's containers (`by_owner_and_system` prefix) has every container in its read
  set, and every copy write patches its home's `count` (and Main's `tally`), so it
  conflicts with the very save storm that scheduled it. Query selects (binder,
  card) pairs; mutation re-checks `by_binder_card`, state, last order, inserts.
- **Trigger only on what changes the fact.** "Owned anywhere" changes on a new
  line (`change.before === null`), not on a move between homes; filter there
  before scheduling.
- **Deferring a class of candidates (parallels last so the cap drops them first)
  reorders the stored `order`**, which is the empty-slot draw order. Keep each
  candidate's walk position and merge back before assigning `order`; cap the
  deferred list at `MAX_CANDIDATES - kept` so the plan's `db.get`s stay inside the
  4,096-range budget ([[convex-two-transaction-limits]]).
- **"Owned" vs Want/Trade:** Want and Trade are shelf rows, never a copy's home;
  Up for Trade is the copy's `upForTrade` flag. A "not in Want/Trade home" filter
  is dead code; decide the flag explicitly.

Related: [[version-stamp-rewind-pattern]], [[convex-occ-read-set-is-the-third-budget]].
