---
name: recognition-fix-tested-at-one-caller
description: a "recognise older generated text" helper is fixture-tested, but only one of its many callers (rename, player edit, refresh) runs it with the stamped old text
metadata:
  type: feedback
---

When a change adds an older-build recognition form (generatedTextForms and the like), the unit test pins the helper against a main-generated fixture and one caller (the tag-edit retitle). The other callers (set rename, player edits, description refresh, parallel copies) are never run with a stamped old text, so a wiring slip there goes unseen.

**Why:** NEO-915 audit found 5 callers, 1 with a stamped-text test; also a whole describe (titleSourceChips Card name chips) vanished from a rewritten test file while its function stayed.

**How to apply:** grep callers of the helper; ask for one convex-test per caller family with the stamped text. Diff `origin/main...HEAD` test titles removed per file and confirm each has a living replacement; a rewritten file can lose unrelated describes. Chip/tag edits proven only on production-shaped text leave the new-shape edit (chip A to B, chip cleared) unproven through a stored card.
