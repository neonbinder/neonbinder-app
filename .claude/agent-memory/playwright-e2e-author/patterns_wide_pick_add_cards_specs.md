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
- The panel below the lanes scrolls with the page (NEO-965), and its sections load as they
  near the screen.

**A value the page still holds is not a read-back.** A serial typed on a tile stays in the
page until its write lands, and Save sends the typed text, so a plant that broke the write
STAYED GREEN. Read it in a second tab on the run's URL
(`intakeLanes(secondTab).tile(...)`). Same family:
[[patterns_collection_optimistic_writes_wait_for_the_notice]] (a Have right before a `goto`
was lost, and the later "never on the panel" assertion was vacuous until the notice wait).

**Plants** (client only, `page.context().route` so the second tab is covered too, see
[[plant-a-client-break-with-page-route]]): `serial.tsx` writes a fixed serial;
`wideChecks.tsx` `ask(lookInAll)` to `ask(retry)`.

**The other wide-pick states** (sport run, tie, switch question, Reference Scans):

- **A tie has no Version picker.** Two sets with the same number and name, and a recorded
  `setText` naming neither, give "More than one set has this card."; the drawer says "It
  could be in: A, B." and offers only "Wrong card? Find it" (two options, told apart by
  the checklist). An unmatched tile is `Unmatched photo N`, but its drawer is "No card
  picked".
- "Switch to X?" counts only cards NB matched and nobody saved: a card picked by hand is
  not in "N cards matched in ..." and stays put on "Match them again".
- "Cards are matched in X." is said after the answer lands and empties after 5 s; assert it
  right after the press, by `status` text, and assert 0 while the question is open.
- A saved copy is a Reference Scan only from the pair's own front: picked by hand or
  Matched, never a Likely Base one, and only once the tile says "Photos are in!".
- `pickIntakeSet` takes a row with parallels by "Only <title>"; the panel stays open until
  one of the two buttons is pressed, and Enter on the empty box chooses neither.
- **Set aside every card a spec leaves unsaved.** "Done adding photos" does not take a run
  with a waiting card off the dashboard's Hopper, and leftover runs there change what the
  next spec's whole-page axe check sees.
- A pair with NO recording is not refused on a test deployment: the read goes to the real
  service. Only a recording that is broken or lacks an answer fails closed.

**The live card check** (`add-cards-wide-pick-live-card-check`, nothing recorded):

- Which model answers follows the VERSION NAMES the set offers. For #315, which carries a
  "Hot 100" mark: Base + `Hot 100` or Base + `Gold` were settled by the first model (80, 72);
  Base + `Hot 100` + `Hot 100 Black` went on to the second one, every run. Close names buy
  the second call.
- The screen never says which model answered. Two or more versions plus an empty serial
  number is what makes any verdict a model's; read `decidedBy` on the match row with
  `npx convex data intakeMatches` in development.
- A card no model would name is an `Unmatched photo N, read #315 …` tile: match the end of
  the article's name, not the whole.
- A front whose name opens with a recording prefix that points nowhere
  (`nb-recording~nosuchrecording~`) fails the check with no model called: a free way to see
  "Couldn't finish looking this one up."

**A drawer that must scroll** (review drawer, in the sport-run spec): assert its last button
is `not.toBeInViewport()` first, then `page.mouse.wheel` over it, then the last button and
Close `toBeInViewport({ ratio: 1 })`. The wheel matters: a click or `scrollIntoView` also
moves an `overflow: hidden` box a person cannot. On the Pixel 7 project this drawer just
fits, so the check was red on its precondition; the spec drops to 375 x 667 for it.
Several plants fit in one run start: a temporary copy re-routes the module and reopens the
same `?run=` per plant, catching each red ([[plant-a-client-break-with-page-route]]).

**A single-checklist card is Matched before its serial number is read**, for about a second
with a recorded read. `support/convex-transition-hold.ts` holds the server's frame that
carries it, so "Reading…" and "Save 0 matched" are asserted on cue.

Each run is one job start of the 12 per hour ([[patterns_add_cards_run_start_caps]]): two
specs, two projects and plants fit once an hour, so plan the runs.
