---
name: derived-card-index-moves-per-card-budget-tests
description: A new per-card derived row turns per-card op-band tests red far from the change; run the whole convex folder, and a type-checker census can pin every card write site
metadata:
  type: reference
---

Hooking a new derived table into the card write seam (`syncCardPlayerLinks`)
reddens per-card budget tests in other modules: the commit chunk with defaults,
the player merge page, the open-cards link chunk and Apply to all (NEO-939).
They count `ctx.db` calls per card with margins of about one call.

**How to apply:** pass the already-held card in (no re-read), skip the `by_card`
diff when the seam shows the card had nothing indexed, and reuse a leaving row on
a swap. One write per card is the floor, so a band may still move; say the
measured numbers. Get the baseline from a `git archive HEAD` copy in scratch with
`node_modules` symlinked, never by editing the shared worktree.

`cardMatchKeys.pin.test.ts` finds every `db` write of a card with the TypeScript
checker (id type plus whether the value can carry the field), which catches
patch objects built elsewhere that a text grep misses. Source-reading pin tests
import nothing, so `vitest related` never runs them.

Related: [[reference_convex_system_op_budget_and_bounded_walks]],
[[reference_source_slice_tests_key_on_export_names]].
