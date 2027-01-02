---
name: patterns-set-up-wizard-no-base-set-fixture
description: How to drive the Set Up wizard on a hand-made set with no Base (Insert + Parallel types) so the picked parallel builds from a real checklist section; no BSC recording needed
metadata:
  type: project
---

A no-Base wizard spec needs no fake-BSC recording: a hand-made set (drillToCustomSet, R9) with no
marketplace id asks no marketplace. Recipe proven in NEO-791 (`snb` prefix):

- Types: empty `Insert`, then `Parallel` with the hand-made parallels; the door "Set up this set"
  shows on the set's own row while it has 0 cards.
- A pasted checklist section (e.g. `SILVER`) is PENDING in BOTH Reconcile inserts and Reconcile
  parallels (no section is base-like without a Base), and Reconcile inserts holds Next ("Save 0
  sets") while it pends. Reach Reconcile parallels by the rail link, press "Make its own set from
  checklist section: SILVER" (creates parallel `Silver`, Title Case), expandReady, "Save 1 set": it
  lands on Group Parallels, then Next to Attributes.
- Ready lists no existing hand-made parallel to attach a section onto, so the source must be the
  section-made row, not a pre-made one.
- Skipping the checklist instead: the source builds "Built 0 cards" and its copies end "Didn't
  finish. Blocked — Silver has no cards yet" (not a useful end state).
- Unteamed minted names make the source pink, so its copies sit stably at "Waiting on Silver"
  (NEO-661 hold): a perceivable, stable proof of "copies from Silver" without a walk.
- The ledger's indent is CSS padding only (not perceivable): assert row order and "Waiting on X".

**Why:** a bounded "press Next until Build it" loop raced a Save that auto-advances the step (click
on a detached Next). Use each step's own heading instead. [[patterns-set-up-wizard-next-skips-checked-steps]]
**How to apply:** any wizard spec on a set without a Base, or any spec needing a built source parallel.

**Retry all on failed rows (NEO-1115), same empty-Base fixture with three parallels:** saving the pick
moves no row: all three stay "Didn't finish" until a retry. `Try again for <picked>` alone turns the
picked row to "Built 1 card" (it holds cards already) and leaves exactly two failed rows for Retry all.
The button lives in the ledger region (`/^Buil(ding|t) \d of 4\b/`), is gone below two failed rows, and
hands focus to the headline paragraph of that region. Its result is an sr-only status.
