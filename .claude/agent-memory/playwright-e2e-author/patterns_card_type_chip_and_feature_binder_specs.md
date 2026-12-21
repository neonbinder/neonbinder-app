---
name: patterns-card-type-chip-and-feature-binder-specs
description: NEO-743 card-type chips (TC, LL ...) and the smart binder "Card feature" line: how to mint a team card, what the collector labels a hand-made Insert › Base card, and plants that prove both specs
metadata:
  type: reference
---

- **A team card needs no fixture data:** `addCardViaForm` with `beforeSubmit: () => createTeamInCardForm(page, team)`
  and no player picked is born with TC pressed (`isTeamCardShape`: a team and no player). A card with neither is
  not TC, which gives a same-set negative for a feature filter.
- **Chips are in the title AND the description (NEO-915).** They close the title after the sport, in stored order,
  and are the first thing a full title gives up (then listed in "Left out to fit", with no Tidy Up check). So EVERY
  hand-added card with a team and no picked player (`addCardViaForm`'s name is not a player) is born TC and its title
  ends " TC" when there is room: compute exact titles with `otherAttributes: ["TC"]` and
  `attributeTags: startingTagMap()` in the `assessListingTitle` inputs, and pad the token so the cut is the same on
  every runner. Pick a card name with no word of the long forms, or the description assert can pass on the name.
- **MGR is a toggle since NEO-743**: a `getByText("MGR", { exact: true })` count of 0 now fails on every card (the
  chip always shows its text). Assert `Toggle MGR` `aria-pressed` instead; the count of 1 stays the "no read-only
  twin" proof.
- **Collector labels for a hand-made `Insert` › `Base` card carry the row name:** Find cards' button reads
  `Add 2024 <set> Base #1, <team> from Main`; the Have button stays `Have #1`. The rule summary in Find cards reads
  `Cards you already have that fit: 2024 Topps <set>, and team cards.` (the Sets picker's option is `2024 <set>`).
- **Plants:** dropping the tag-chip push in `titleAttributeEntries` should redden the title asserts; the binder
  feature leaf (`lib/collection/binder-rule.ts`) matching everything reddens the other card's `toHaveCount(0)`
  (lib/ plant needs a convex/ comment touch, see [[patterns-checklist-total-and-lib-plants-reaching-convex]]);
  `isTeamCardShape` false reddens both.

- **After a Regenerate** wait on the exact title and on the description line (`/^First Card \(1st\)\.$/m`), never on
  "Saved Card title" (not said when the chip had no room). A toggle within 10 s of a Regenerate reads
  `Saved Attributes. Description rebuilt`; aria-pressed reads the stored row, so its flip is the save proof.
- **Long forms are `hidden` spans behind aria-describedby**: `toHaveAccessibleDescription("Team Card")` reads them.
  Plant: point the chip's describedby at another id (Received "").
- **Smart binder "Leave these out"** is a checkbox on every rule line, same name each: scope to the line's
  `listitem` in list "Rule lines" filtered by `has: page.getByRole("combobox", { name: "Line 2" })`. Delete the
  positive binder before the negated one, or the card it holds is out of Main and its absence proves nothing.
  Summary reads `..., and not team cards.`. Plant: drop the `!` in `binder-rule.ts`'s negate branch (with a convex/
  file in the same plant so it is pushed).

Related: [[patterns_trait_chip_specs_neo693]].

- **Checklist chip claims (NEO-743) through a PASTED checklist on a hand-made set:** a name cell like
  `Team Leaders LL` / `Checklist 1-10 CL` parses as the row's card NAME (no player), so no Player tile
  asks; since the name strip the letters come OUT of the card name (`Team Leaders`), like RC. Plant for
  the strip: make `dropChipTokens` (`lib/checklists/parse-published-checklist.ts`) return its input; it
  runs at client parse, so it reddens `toHaveValue("Team Leaders")` with no convex/ touch. A team cell is never read for
  chips (`AS Roma`), but an unknown team opens the walk: `settleWalkAfterCommit(..., { opens: true })`
  then `saveForLater`. Plant: drop the `chips` spread in `lib/checklists/apply-published-row.ts` plus a
  convex/ comment touch (one-source cards go through `checklistOnlyCard` -> `applyChecklistRow`).
- **BSC ASR/FBC live:** no test-controlled BSC card exists, but the recorded 2024 Topps Chrome Base
  results carry ASR (#36 Gunnar Henderson and ten more; no FBC anywhere in the recordings), and the seed
  commits that Base, so a read-only drawer check proves AS. The alias is applied at fetch: its plant
  (`bscAttributeTokens.ts` drop `["ASR","AS"]`) needs `plant --fresh` (setup re-fetches with it), then
  a `--fresh` run after, or the planted data stays in the seed.
- **A checklist-side name strip without the same strip on BSC names opens Match Cards.** 1984 Topps
  Football's BSC names keep " LL" on #202-207, the checklist's no longer do: 6 name conflicts, the dialog
  opens, and `opens(false)` facts (smart-binder-secondary-player) go red at the saved line. Re-run every
  spec whose fixture set has chip-lettered names after a parser strip change.
- **Both sides strip through one helper since 48e59eeb** (`lib/cards/chip-name-tokens.ts`, used by the
  checklist parser and BSC's `parsePlayersField`). smart-binder-secondary-player reads #202's drawer after the
  fetch: Card name `1983 Passing Leaders - Dan Marino / Steve Bartkowski`, `Toggle LL` pressed. Plant that reaches
  the name assert (not the saved line): `dropChipTokens` returns its input plus a convex/ comment touch, so both
  sides keep "LL", the names still agree, Match Cards sits out, and the name reads "... Bartkowski LL". Reverting
  only BSC's strip reddens earlier, at the saved line (Match Cards opens on #202-207). The plant needs a fetch: a
  seed where 1984 is still empty (`seed`, then `plant --expect`), and `--fresh` after it.
- **Learn a live value in one run without stopping the spec:** a temporary `expect.soft(x).toHaveValue("__probe__")`
  plus `expect.soft(dialog).toMatchAriaSnapshot("- text: __probe__")` prints the value and the whole dialog's
  ARIA tree in the report while the rest of the spec still runs. Replace it with the real assert before the plant.

- **Optgroups in a closed `<select>` (PW 1.63):** `select.getByRole("group")` finds 0 (options are special-cased
  visible, optgroups are not) and PW never names an optgroup from its `label` attribute (Chromium does). Use
  `getByRole("group", { includeHidden: true })`, count them, `toHaveAttribute("label", ...)` and each group's
  option count. The smart-binder "Which" picker: "What's on it" 13, "Card type" 11, last option `1st cards (first card)`.
- **Collection card detail "Card type" row:** open from the checklist with `Details for #N` (exact, one copy);
  dialog name matches `#N\b`; term `/^Card type$/` (the panel also has "Type"/"Insert": match exactly), definition
  `/^Team Card$/`. Negative on a chipless card after a positive `/^Set$/` term. Plant: `CardTypesRow` returns null.
- **Chip title:** `chips.getByTitle("Team Card", { exact: true })` toHaveAccessibleName("Toggle TC").

- **Why a card carries TC is decided once, at insert.** Read it off the drawer's `Toggle TC` before trusting a title
  that ends " TC". A name ruled "not a player" on the walk was still a pending name at insert, so that card has no TC;
  a card whose sources DISAGREE on the player is inserted with no ids and no pending names, so `isTeamCardShape` read
  it as a team card (seen on the NEO-915 branch: a real player's card with TC in its title). Check whether that is
  still so before computing an exact title for a disputed card, and never add " TC" to make such a spec pass.
- **A spec that picks "the first walk card whose title has room" can land on a twin.** BSC lists 2010 Topps Peak
  Performance Relics `PPR-DU` twice, identical (SET-REGISTRY's checklist table), so `editCardButton` finds 2 rows.
  Expect the twins' count by name and open either; do not skip past them on the walk, because `skipCard` proves a move
  by a different face and the twins' faces read the same.
- **Plants:** `enterKeepsTyped={false}` in `TagChipField` reddens the `aria-selected` "false" assert, not the later
  Enter one (the first suggestion arrives preselected).
