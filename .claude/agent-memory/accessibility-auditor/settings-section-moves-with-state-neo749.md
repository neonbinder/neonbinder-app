---
name: settings-section-moves-with-state-neo749
description: A sub-section rendered in two tree positions by state (above the key form vs sibling under the panel) remounts on the flip; what survives, what is lost
metadata:
  type: project
---

MySlabsPanel (NEO-749 54beef5d): SettingsSection draws inside the h2's `section` (above the key) when not connected, and as a sibling region after it when connected. A different parent = remount on connect/disconnect.

- Typed amounts survive via a lifted `settingsDraft`; lost on remount: the "Saved." status line, field errors/aria-invalid, an in-flight save's live-region text, focus if the user was inside the section.
- Focus after Save key / Disconnect is safe because it targets the h2 / key field (not the settings). Only a user typing in settings while "Checking your key" runs gets pulled to the h2.
- Nested region (not connected) vs sibling region (connected) is a landmark-tree inconsistency, note-level.
- Switch primitive is a native `type=checkbox` (no role=switch): E2E must use checkbox / isChecked, never aria-checked.

**How to apply:** when a section changes parent by state, list what component state dies on the remount and whether focus can be inside it.
