---
name: dialog-row-switch-handback-race
description: Swapping one focus-restoring dialog for the next (key change) lets the old dialog's rAF hand-back steal focus; return a detached element, not null
metadata:
  type: reference
---

TidyUpWalk's unmount cleanup restores focus in a `requestAnimationFrame` with
`restoreFocusRef.current ?? opener`. When a host swaps one walk for the next in
one commit (`key` change, Tidy Up All), that hand-back runs AFTER the new
dialog took focus and pulls it back to the page behind.

- A getter-based restore ref returning `null` is NOT enough: the `?? opener`
  fallback (captured at open) still focuses the opener. Return a detached
  element instead (`nowhereToFocus()` in `components/SetUp/useTidyAll.ts`);
  the cleanup's `document.contains(target)` check makes it a no-op.
- Clear the "switching" flag from an effect keyed on the row param, two rAFs
  later: the old dialog's cleanup rAF is registered in the same commit, before
  that effect, so FIFO order puts the clear after the hand-back.
- Prove it: a mock host that copies the real focus effect (focus own button on
  mount; rAF hand-back on cleanup), then delete the guard and watch the test
  fail.
- A dialog host that renders `null` while its own queries load leaves a gap
  between rows; the Convex client's cached `getCardChecklist` (the attention
  probe's) fills the cards at once, but the chain/row queries are a round trip.
