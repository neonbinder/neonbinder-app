---
name: set-up-wizard-link-mode-fixture
description: How to get a hand-made Base under a REAL set (refused Variant Types sync via bscFake), build it from a pasted checklist, and the wizard/Match Cards states met on NEO-779 (rail names, first build parks, link-run navigation)
metadata:
  type: project
---

- A real set's Variant Types column syncs from BSC only while it is EMPTY. To leave a Base with no
  BSC variant under a real set: `bscFake.setFaults([bscFault.answersUnavailable(BSC_PATH.filters)])`
  after the Sets row is visible and before clicking it, assert `columnSyncError(page, "Variant Types")`,
  `bscFake.clear()`, then `addCustomEntry(page, "Variant Types", "Base", { confirm: "required" })`.
  Fresh-only. A "+ Custom" row under a real set needs Jason's explicit exception (R7a).
- Right after that the set row shows "Set up this set" (0 cards, one Base): a brand-new run, so the
  cards can come from a pasted checklist (`setChecklistPanel` → "Paste one instead"); `NNO <name>`
  lines parse as NNO.
- That first build PARKS even though BSC is skipped for the Base: the client expects BSC (the chain
  has a BSC set id) and the server answers without it. Match Cards shows "BSC only (0)" and
  "Checklist only (N)": "Keep all checklist-only cards" → "Keeping (N)" → Confirm.
- A finished run on a set still linkable shows "Some cards still need linking." and footer "Build it"
  (no Done); leave via the "Back to the Set Builder" link. The door then reads "Link remaining cards"
  (href `step=fetch`). In the link run, Next from Fetch goes straight to Build when Map Base and
  Attributes are checked from the first run (NEO-724).
- Map Base auto-saves a lone pre-pick (NEO-724) only when no card is LINKED (cards without refs do
  not count since NEO-779).
- Rail link names are exact: "Checklist, skipped Uses this set's cards" (sr-only label + skip line).
- Set Builder card list is virtualised: count by `heading "Cards (N)"` (level 2), find a card via
  the "Search cards" searchbox.
- The set's door is not proof that cards were linked: eligibility reads the Base's BSC variant
  (leaf resolvability), not card refs.

**Why:** cost several fresh-seed runs to learn on NEO-779 (2026-12-09/10).
**How to apply:** any spec that needs an unlinked part under a real set, or reads wizard link mode.
