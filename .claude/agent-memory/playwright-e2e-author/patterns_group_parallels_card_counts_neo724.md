---
name: patterns_group_parallels_card_counts_neo724
description: Proving the Set Up wizard Group Parallels row card counts (NEO-724) on a hand-made set; where counts come from, locators, negatives and plants
metadata:
  type: project
---

Wizard Group Parallels rows show "N cards"/"1 card" (sibling of the name button) from `useRowCardCounts`: a row linked to a checklist section counts its rows; else a fetched marketplace line's rowCount. The Set Builder popup gets no counts.

- **Fixture with counts and no marketplace:** hand-made set, one hand-made insert under `Insert` (no section: no count), Base, paste a checklist with insert sections, then Reconcile inserts "Make its own set from checklist section: X" + "Save N sets". Real BSC fixtures like Topps NPB have no recorded card results, so no BSC counts there.
- With a hand-made insert row the auto-save from Map Base lands on step=group (inserts checked); footer Back goes to Reconcile inserts (parallels skipped). The status then reads "Base set linked. Skipped to Group Parallels."
- **Row locator:** `page.getByRole("region", { name: "Inserts", exact: true }).getByRole("group", { name: <row>, exact: true })` (dnd-kit sets role group + aria-labelledby the name). Count = `row.getByText("2 cards", { exact: true })`; any count = `/^\d[\d,]* cards?$/`, pane-wide `toHaveText([...])` for the exact set.
- Plants (red): drop `cardCounts={cardCounts}` in GroupStep; `?? (embedded ? undefined : 0)` (popup "0 cards"); `?? (embedded ? 0 : undefined)` (wizard negative).

Spec: tests/set-selector/set-up-wizard-group-parallels-shows-each-rows-card-count.spec.ts (prefix `sgc`). Related: [[set-up-wizard-next-skips-checked-steps]]
