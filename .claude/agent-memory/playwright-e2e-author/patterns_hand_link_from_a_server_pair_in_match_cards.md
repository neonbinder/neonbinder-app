---
name: patterns-hand-link-from-a-server-pair-in-match-cards
description: Turning a server checklist pair into a hand link inside one Match Cards sitting (chip Unlink, Select row, Link), when a spec needs the hand-link path with a name difference and no spare card
metadata:
  type: feedback
---

When a spec needs Match Cards' HAND-LINK path on a card with a name difference, and the fixture's
only differing cards are server pairs, convert one in place instead of adding a fixture:

1. The pair's chip Unlink, `getByRole("button", { name: /^Unlink card #N .* from checklist row #N / })`.
   A one-marketplace (BSC + checklist) card goes to Keeping ("Keeping (1)"), its row back to the
   checklist column as `radio "Select #N <checklist name> · <team>…"`.
2. Click that radio, then `button /^Link selected checklist row to #N /` (on the kept card).
3. The status reads "Linked checklist row N to #N <label>. Moved to Matched. <rows left>"; the row's
   "Name conflict on #N" group and "Name for #N" radiogroup return, marketplace name preselected.
   The same Unlink locator now names the hand link's chip (same aria-label shape).

A tie row (same number and player on two lines) cannot stand in: both rows name the card's own
player, so a hand link shows no pills.

**Why:** NEO-736 coverage audit wanted "a hand link settles its preselect on Confirm" proved live;
the OKC Blazers spec's #4 took this route, and a plant returning `undefined` from the untouched-
preselect settle turned it red on #4's Sources disagree tile in the walk.
**How to apply:** any Match Cards hand-link proof; keep the server-pair variant covered elsewhere
(say which spec in the top comment). Related: [[patterns-checklist-is-a-match-cards-source]]
