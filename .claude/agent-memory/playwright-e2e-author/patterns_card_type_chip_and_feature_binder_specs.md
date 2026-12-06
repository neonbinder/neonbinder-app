---
name: patterns-card-type-chip-and-feature-binder-specs
description: NEO-743 card-type chips (TC, LL ...) and the smart binder "Card feature" line: how to mint a team card, what the collector labels a hand-made Insert › Base card, and plants that prove both specs
metadata:
  type: reference
---

- **A team card needs no fixture data:** `addCardViaForm` with `beforeSubmit: () => createTeamInCardForm(page, team)`
  and no player picked is born with TC pressed (`isTeamCardShape`: a team and no player). A card with neither is
  not TC, which gives a same-set negative for a feature filter.
- **Card-type chips are in the description, never the title.** After "Regenerate card title" wait on the
  description lines (`toHaveValue(/^Team Card \(TC\)\.$/m)`), then assert the title has no `\bTC\b`. Pick a card
  name with no word of the long forms, or the description assert can pass on the name.
- **MGR is a toggle since NEO-743**: a `getByText("MGR", { exact: true })` count of 0 now fails on every card (the
  chip always shows its text). Assert `Toggle MGR` `aria-pressed` instead; the count of 1 stays the "no read-only
  twin" proof.
- **Collector labels for a hand-made `Insert` › `Base` card carry the row name:** Find cards' button reads
  `Add 2024 <set> Base #1, <team> from Main`; the Have button stays `Have #1`. The rule summary in Find cards reads
  `Cards you already have that fit: 2024 Topps <set>, and team cards.` (the Sets picker's option is `2024 <set>`).
- **Plants:** `attributeInTitle` forced true reddens the title assert (the title gains "TC LL"); the binder
  feature leaf (`lib/collection/binder-rule.ts`) matching everything reddens the other card's `toHaveCount(0)`
  (lib/ plant needs a convex/ comment touch, see [[patterns-checklist-total-and-lib-plants-reaching-convex]]);
  `isTeamCardShape` false reddens both.

Related: [[patterns_trait_chip_specs_neo693]].
