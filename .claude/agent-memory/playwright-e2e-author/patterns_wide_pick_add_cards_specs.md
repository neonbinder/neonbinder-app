---
name: patterns_wide_pick_add_cards_specs
description: Add cards on a wide pick (NEO-939) - recorded card-check answers, link the player, photo order, plants, a typed value the page still holds
metadata:
  type: pattern
---

`support/wide-pick.ts` records the card check's answers per pair (no model is called) and
returns the photos to drop. What cost a run each:

- **Photos upload in natural NAME order, not drop order.** A prefix in only the front's
  name re-sorts the pile, so fronts and backs pair wrongly ("3 waiting" for 4 pairs).
  `recordScans` puts each pair in a numbered folder (`1/…1-front.jpg`, `1/…2-back.jpg`).
- **A hand-made card needs a linked player.** "Wrong card? Find it" and the rows name a card
  through its player; an unlinked one gives an empty Find list and rows that read `#3` only.
  `addPlayerCard(page, card, "new" | "onFile")` links it.
- **A single version is Matched with no model**, so a "Likely Base" or "Check this" card
  must be on Base AND a parallel. Haiku unsure + Sonnet under the bar = Check this. Two such
  cards with the same version list share one question, asked on the first tile only.
- **A picked row has no version picker any more**: change it through "Wrong card? Find it".
- Titles differ by place: a tile says `2026 <set> Base`; Prices needed and the panel below
  say `2026 <set>`.
- The panel below the lanes is an inner scroll box (70vh): its bottom looks cut in a
  full-page or element screenshot. Not a bug.

**A value the page still holds is not a read-back.** A serial typed on a tile stays in the
page until its write lands, and Save sends the typed text, so a plant that broke the write
STAYED GREEN. Read it in a second tab on the run's URL
(`intakeLanes(secondTab).tile(...)`). Same family:
[[patterns_collection_optimistic_writes_wait_for_the_notice]] (a Have right before a `goto`
was lost, and the later "never on the panel" assertion was vacuous until the notice wait).

**Plants** (client only, `page.context().route` so the second tab is covered too, see
[[plant-a-client-break-with-page-route]]): `serial.tsx` writes a fixed serial;
`wideChecks.tsx` `ask(lookInAll)` to `ask(retry)`.

Each run is one job start of the 12 per hour ([[patterns_add_cards_run_start_caps]]): two
specs, two projects and plants fit once an hour, so plan the runs.
