---
name: tidy-walk-waiting-state-and-deferred-autoopen-neo626
description: Tidy Up walk has no initial focus while "Finding the next card."; the deferred post-commit auto-open can push a second walk over a hand-opened one
metadata:
  type: project
---

Found auditing NEO-626 (career gaps paused during a save); code-read only.

- `TidyUpWalk` places focus only once there is a card or the end screen. While waiting on `careerGapsReady`, inert blurs the opener to body: nothing announced, Escape/Enter dead. Check any change that lengthens the wait.
- `openTidyAfterCommitRef` is not cleared or guarded by a hand open from the "N need you" pill; `tidy.open()` always pushes, so a deferred auto-open stacks a second entry and one close may not close.

**Why:** any new delay between "Saved N cards." and the auto-open widens both.
**How to apply:** verify whether fixed before re-reporting.
