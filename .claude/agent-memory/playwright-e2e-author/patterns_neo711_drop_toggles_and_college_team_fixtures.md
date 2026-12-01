---
name: patterns-neo711-drop-toggles-and-college-team-fixtures
description: NEO-711 Tidy Up Drop Team/Drop Number toggles (no-player cards, progress-bar proof, plants) and a college team via the catalogue's NCAA league; trims vs cut steps in title arithmetic
metadata:
  type: reference
---

**Drop toggle fixture shape.** Cards with a card name and NO player (quick-add "Card name"
only) plus a minted team with no Location: no career gap, no pink, only the blue cut-short
item, so the walk's toggles are the only thing moving them. Lengths with the token padded to
12: team-only = long team + short number; number-only = long number (26) + short team (the
refill puts the number back first, then the team); both = long number + long team. Compute
with `assessListingTitle(inputs, { quiet: { team|number: true } }).coreFits` per card first.

**Proving a release.** At done 0 the bar reads 0% whatever is planned, so the proof is a move:
press on card 1, Save & next must land past the released card (bar 1 of 3 vs 1 of 4), and the
last Save & next must reach the end screen past a still-released card. Chips: assert the
whole accessible name and `aria-pressed`; scope to the Listing title group. Space and Enter on
a focused chip both toggle (Enter does not fire Save & next).

**Plants that work (client, no push):** `releasedRows` returning rows unchanged (red at the
tile staying "To check"); `dropCount` ignoring the other toggle (red at "(2 cards)" vs
"(1 card)"). A plant run once showed the walk remounting mid-test (two `forgetLeaf` mutations
and a resubscribe burst in client-wire.log, no navigation): the plant's own file write
reaching Vite late, an HMR remount. Read the wire log, rerun the plant once; not a spec bug.

**College team without League Management.** The reference seed's Baseball `NCAA` league has
level `college`; pick it in the card form's New team dialog: combobox "League" (exact),
fill "NCAA", option `^NCAA\b`. Step 12 then keeps the Location and drops the Name. Plant
`teamTitleSplit.ts`'s level read (keep the types: `&& league === null`; a literal that cannot
match fails Convex's typecheck and the plant push).

**Trims are not steps.** Trim 1 (the "#") is tried before step 1, so a title at exactly 81
keeps its type name now; a number like `H.9-…` exercises trim 2 (period) at 82. Neither is
ever in "Left out to fit". See [[patterns-compute-titles-with-tsx-before-a-title-spec-runs]].

**Since the stored settings (NEO-711 late): chips have no count.** Names are exactly "Drop Team
when necessary" / "Drop Number when necessary"; pressing writes the checklist row, so the pill
moves live with the walk open (assert `needsYouPill` by whole name; at 0 it unmounts). The tile's
role=status says "Saved …"/"Cleared …" (scope to the tile: unscoped text matches chip + status).
Panel: `getByLabel("Set feature <name>", { exact: true }).getByRole("button", { name, exact })`.
Reload proof: finish the walk, reload, reopen, skip to a card that shows the stored-on chip.
Client plant: `liveAttentionFor`'s `titleDrops: home ? leafTitleDrops : undefined` -> `undefined`.

**Cameo is a Tidy Up cut (step 14) now:** a parallel build whose copies cut a cameo opens the
"Card titles" dialog after the Built line, over whatever drawer is opening next. Its pills sit
in unnamed lists: `titles.getByRole("listitem").filter({ hasText: /^Name,?\s*$/ }).first()`.
Convex plant: `TIDY_UP_ROW = ROW.cameo` -> `ROW.team` (titlesToFix keys on `tidyUp`).
`run --fresh` right after a spec that built/synced a real set fails the seed's verify
(selectorOptions over the expected count): run `seed` standalone, retry once.
