---
name: intake-set-pick-commits-live-so-confirmations-wait-for-fold
description: Add cards' Set panel writes the run's variant live while the drill is open (NEO-781), so any question about a set change must hold the write and ask when the panel folds; the server is the gate
metadata:
  type: project
---

On Add cards, `RealSetButton` settles a pick live (`useSettledPick`) and the screen calls
`setIntakeRunVariant` on the open run before the panel folds; the same mutation is also
called from the creation-window handover. A set change never creates a run or moves scans:
it patches the run's variant in place, and `intakeRuns.variantId` keeps no history, so
"created with X" read off a run row is only its current value.

**Why:** NEO-795 planning found that a confirmation that pops on the live settle would
interrupt a drill that is still heading for a parallel, and a client-only count races the
matcher.

**How to apply:** for any rule that asks before a run's set changes, the mutation decides
(it returns "ask" with nothing written, or applies the answer in one transaction), and the
screen asks once the panel has folded. Route every caller (live pick, fold, handover)
through one client helper. See [[checklist-sync-is-one-time-never-store-dialog-answers]].
