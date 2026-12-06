---
name: pattern-tidy-walk-steps-off-a-settled-forward-card
description: Tidy Up walk (NEO-737) — one effect steps off any forward-arrived, untouched card that leaves order; how "forward" and "touched" are tracked and the lint/ordering traps
metadata:
  type: reference
---

The walk's single silent step (a replace to the next card, or the end screen) covers the skeleton
AND a shown card that settles later. Rules it keys on, all in memory:

- "Forward": `forward` state `{id, key: entryKey}` set by advance, the first-card resolve and the
  step itself; cleared in the render phase when the router entry changed and the card is not it
  (so Back / a pasted link never match). Same shape as `probe`.
- "Touched": a `useRef<Set>` marked by capture-phase pointer/key input in the panel (a write only
  reaches `useAnswered` AFTER the server answers, by which time the card has already settled from
  that very write, so answered-only is a race), by `onAnswered`, by an open inline part or armed
  Delete (effect declared before the step effect), plus `WalkMemory.hasOperatorWork`. Never use
  "focus is in a field": the walk itself focuses the first pink tile's input.
- Guards: not held, not saving/afterSave/deleting, careerGapsReady, not in `reviewing`.
- Drop the stepped card from `trail` too, or footer Back (no browser history) lands on it.

Traps: the effect must sit AFTER the `afterSave` state it reads (react-hooks "accessed before
declared"); moving that useState up instead trips `set-state-in-effect` on its own effect.
Unit tests that click with `fireEvent.click` fire no pointerdown: add `fireEvent.pointerDown` to
model a real operator touch.
