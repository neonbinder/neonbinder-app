---
name: settings-section-moves-with-state-neo749
description: RESOLVED in 08e85dde. A sub-section drawn in two tree positions by state remounts on the flip; fix = one fixed sibling slot per child, no lifted draft
metadata:
  type: project
---

MySlabsPanel (NEO-749): at 54beef5d SettingsSection drew inside the h2's `section` when not connected and as a sibling when connected, so it remounted on connect/disconnect (lost Saved line, field errors, in-flight live text, focus). RESOLVED in 08e85dde: one flex-col wrapper, children in fixed slots (h2 section, settings, key block, PhaseLine, webhook); draft lift removed; live PhaseLine always mounted in its own slot.

- Live text for a flow sits in a fixed slot even when that is far from the trigger; judged acceptable (SR hears it; focus goes to h2/key field).
- `empty:absolute` on the always-mounted live `p` inside a flex gap column avoids phantom gaps.
- Switch primitive is a native `type=checkbox` (no role=switch): E2E must use checkbox / isChecked, never aria-checked.

**How to apply:** when a section changes parent by state, list what component state dies on the remount; the fix is a stable slot, not state lifting.
