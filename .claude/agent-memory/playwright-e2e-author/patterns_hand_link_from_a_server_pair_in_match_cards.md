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

**Before converting, grep for the other path's coverage.** Converting a server pair to a hand link
removes the server-pair-untouched proof from that spec. On NEO-736 the OKC Blazers #4 conversion was
reverted: numbers-differ's #SIG-RL already Unlinks and re-links before an untouched Confirm, so after
the conversion NO spec Confirmed a server pair untouched. Each top comment now names the other spec.

**Why:** NEO-736 coverage audit (twice: first asking for the hand link, then catching the lost server
pair). The isolating plant for the untouched-preselect settle: in `CardPairingModal.tsx`
`confirmedNameOf`, replace only the last `return shown && … ? shown.chosen : undefined;` with
`return undefined;` (a clicked pill still settles), `--fresh --expect 'Sources disagree|Player [A-Z]'`
on a fresh-only spec; red lands on the untouched card's walk tile.
**How to apply:** any Match Cards hand-link proof; check both paths (server pair and hand link, each
left untouched) still have a spec before moving one. Related: [[patterns-checklist-is-a-match-cards-source]]
