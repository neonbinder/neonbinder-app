---
name: neo737-step-past-adversarial
description: NEO-737 Tidy Up step-past race tests - fixtures, what held, singular end-screen label
metadata:
  type: reference
---

TidyUpWalk step-past (settled untouched card replaced forward) held under: two cards settling in one rerender (chain to next card / end screen), settle+unsettle in one act, rerender+Save in one act, keyDown marking touched, Back from end screen.
- Fixture: `onB(rows)` (Save off blue first card onto b), `whole(id,n)` row, `view.rerenderCards`.
- End-screen review button label is singular for one card: "Review the skipped card" (not "Review the 1 skipped").
- Tests live in the "NEO-737 adversarial" describe in TidyUpWalk.test.tsx; no product bug found.
