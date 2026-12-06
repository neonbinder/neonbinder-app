---
name: drive-the-new-path-not-the-old-one
description: When a change adds a default/implicit path beside an existing explicit one (preselect vs click), the spec must drive the new path or it stays green under a revert
metadata:
  type: feedback
---

When a product change extends a behaviour that already existed for an explicit action
(e.g. Match Cards' Confirm already settled a *clicked* name pill; NEO-736 made it settle
the untouched *preselect* too), a rewritten spec that only clicks proves nothing new: it
stays green if the change is reverted.

**Why:** caught on NEO-736 before planting: the clicked-pill variant of a spec would have
passed on the pre-change product. Only the preselect (left untouched) discriminates.

**How to apply:** before choosing "click X" vs "leave the default" in a spec that a brief
says may do either, read the pre-change code path (git diff of the feature commit) and pick
the action only the new code handles. Then plant the revert (restore the old condition) and
confirm red. Related: [[a-green-suite-can-mean-the-test-stopped-testing]].
