---
name: silent-noop-walk-helper-new-tile
description: A new Tidy Up tile answered by a walk-helper branch that returns early when not pink proves nothing; multi-part features also leave settings fields, camera modals and drop paths unproven
metadata:
  type: feedback
---

A helper branch such as `answerPinkXTile` returns early when the tile is not pink, so the walk
specs stay green whether or not the new tile or its attention item works.

**Why:** NEO-831 added a Caption tile, a pink attention item and a helper; no spec asserted the
tile live, and the one hand-made over-limit card was only read on the card panel.

**How to apply:** for a new tile or attention kind, require a spec that makes a card pink on
purpose, asserts the tile and its pink item on the checklist, fixes it in the walk, and runs axe on
the tile pink and blue. For a multi-part feature also check: each settings field has a live
edit-and-effect spec; each button-opened modal (camera scanner) has an open/denied/close spec with
axe; each seller action pair (Confirm / drop) has both paths live, not one plus an "absent after"
assert. See [[one-big-spec-many-screens-axe-gap]].
