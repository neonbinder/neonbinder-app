---
name: set-up-wizard-link-mode-fixture
description: How to get a hand-made Base under a REAL set (refused Variant Types sync via bscFake), and wizard/checklist locator quirks met on NEO-779 (rail names, virtualised card list, Map Base auto-save rule)
metadata:
  type: project
---

- A real set's Variant Types column syncs from BSC only while it is EMPTY (EntityColumn auto-sync /
  ensure path), and a BSC-synced Base carries the `variant` facet (linked). To leave a Base with no
  BSC id under a real set: `bscFake.setFaults([bscFault.answersUnavailable(BSC_PATH.filters)])`
  after the Sets row is visible and before clicking it, assert `columnSyncError(page, "Variant Types")`,
  `bscFake.clear()`, then `addCustomEntry(page, "Variant Types", "Base", { confirm: "required" })`.
  The column is non-empty afterwards, so it never re-syncs. The spec is fresh-only.
- Map Base's BSC pick (the "<set> — set listing (BSC)" candidate) writes the Base's setName slot,
  never `variant`, so it does NOT make such a Base fetchable on BSC (NEO-779 finding).
- Map Base auto-saves a lone pre-pick (NEO-724) only when no card is at stake; a Base holding cards
  shows "N cards are linked through the current mapping…" and waits for Next.
- Wizard rail link names read "Checklist , skipped Uses this set's cards" (space before the comma,
  skip line appended): match with /^Checklist ?, skipped …$/.
- The Set Builder card list is virtualised (about 10 rows rendered): count cards by the
  `heading "Cards (N)"` (level 2), find one card via the "Search cards" searchbox.

**Why:** cost three fresh-seed runs to learn on NEO-779 (2026-12-09).
**How to apply:** any spec that needs an unlinked part under a real set, or reads wizard rail state.
