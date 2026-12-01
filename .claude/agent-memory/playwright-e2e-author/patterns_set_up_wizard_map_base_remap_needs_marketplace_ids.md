---
name: set-up-wizard-map-base-remap-needs-marketplace-ids
description: Set Up wizard Map Base re-map mode ("Next"/"Re-map Base Set" footer, NEO-708) is unreachable on a hand-made set; checklist-only Base stays in first-map mode
metadata:
  type: project
---

The wizard counts a Base as mapped (`baseIsMapped`, set-up-facts.ts) only when it has a slot id
on EVERY non-paused marketplace side. A checklist-linked section is not a side. So a hand-made
set (R7a: never attach a marketplace to it) reopening Map Base after Confirm is still in
first-map mode: the form with the linked section `aria-selected=true`, footer "Confirm Base Set";
unticking the only section holds it with "Pick a set to go on."; Confirm with the pick unchanged
writes nothing and advances. The re-map footer flip ("Next" while picks equal the mapping,
"Re-map Base Set" once they differ) needs a Base with marketplace ids, i.e. a real set.

**Why:** NEO-708 briefs asked to assert "Next"/"Re-map Base Set" on the hand-made wizard fixture;
it cannot hold there.

**How to apply:** on a hand-made wizard spec, assert the first-map behaviour on revisit (footer
Back past skipped steps pops to `step=base`). Plant for that assert: in BaseSetPicker's label,
make the initial branch read "Next" when `embedded && picksAreCurrent` (first visit stays
"Confirm", revisit flips). Re-map-mode E2E needs a real set's sole writer; flag it, don't fake
ids. Single-section checklist: no "Show all checklist sections" box renders.

**Re-map mode IS reachable on a real set (NEO-708):** `set-checklist-pdf-topps-chrome-2026` (sole
writer, fresh-only) maps the Base to BSC in the Set Builder, then deletes its token set's cards, so
at its cleanup the set is card-less with one Base: the row shows "Set up this set". Rail link
`/^Map Base\s*, done$/` (mobile: "Checklist · 1 of 8" disclosure first) opens re-map mode:
"Currently mapped: BSC — Base" (BSC's slot label, not the candidate's "… set listing"), footer
"Next", sr-only status "Next will keep the current mapping." (role=status, filter by text);
untick BASE CARDS -> "Re-map Base Set" + "No cards are linked through the current mapping yet.".
The wizard's background fetch there made no fake-BSC miss. Footer asserts: `toBeEnabled()`, never
`not.toHaveAttribute("aria-disabled")` (vacuous on a missing button). Plants: `embedded &&
picksAreCurrent` -> `false &&` (red at Next), `picksAreCurrent = true ||` (red at Re-map Base Set).
