---
name: fold-focus-flag-is-per-commit
description: Moving focus when a click folds/unmounts the region that held it — record "focus was inside" synchronously in the handler, consume and clear it in a no-deps effect so a stale flag never moves focus on a later commit
metadata:
  type: reference
---

An effect that rescues lost focus (activeElement is body) must not fire for a
focus that was on body all along: NEO-716 tests assert "nothing had focus,
nothing moves". So:

- In the handler, BEFORE the commit, set `flagRef = region.contains(document.activeElement)`
  (assign both ways, never only `true`).
- Read AND clear it in an effect with NO dependency array (every commit), and
  act only on the fold transition (`!was && now`). Keyed on `[folded]` alone the
  flag survives an unconsumed click and fires on a later unrelated fold.
- Track `wasFolded` in a ref so mount-folded and the operator's own fold click
  (focus stays on the toggle) do nothing.
- A render-time `if (count > 0 && open) setOpen(false)` resets a user-opened
  disclosure without a set-state-in-effect.
- Test the effect alone by `vi.stubGlobal("requestAnimationFrame", () => 0)`
  so the rAF fallback cannot be what passes.

Related: [[ref-cleanup-sees-focus-before-removal]] (toggle unmounting while focused).
