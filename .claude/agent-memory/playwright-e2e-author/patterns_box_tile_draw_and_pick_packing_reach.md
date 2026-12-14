---
name: box-tile-draw-and-pick-packing-reach
description: NEO-815/816 - proving a box tile draws its card (role img inside the tile button), which width makes a pile a hairline, and why pick/packing seed hops cannot reach a hand-made set's card
metadata:
  type: reference
---

- **"Draws the card" is by role.** A box tile is a button named for its card; the drawn `CardFace` inside it is `role="img"`, and Playwright's `tile.getByRole("img")` finds it inside the button. A bare edge (`StackSlot.edge`) has only an aria-hidden span, so `expect(tile.getByRole("img")).toBeVisible()` is the draw proof, no class needed.
- **Hairline only on a phone.** A 64-card unsorted row: the pile step is `(rowWidth - 92) / 63`; desktop stays above `MIN_EDGE` (3 px), so no card is a hairline and "focus draws it whole" is proved only by the mobile run (faithful plant `edgeOnly && !found` stays green on desktop, red on mobile). Say so in the spec header.
- **Piled tiles are `tabIndex=-1`:** `locator.focus()` reaches them (Tab never does). Spread a stacked row with its toggle button, named like the row group (`Row N, K cards`, `aria-expanded`); scope the button to the group.
- **`content-visibility` plant:** `auto` -> `hidden` drops spread tiles out of the role tree, so the red lands at `locator.focus` (timeout), not at `toBeFocused`; widen `--expect` to include `locator.focus`.
- **Pick List / packing list cannot reach a hand-made set card.** `seedMyTestPickOrder` needs the card's `platformData.bsc.ref` (hand-made rows have none, R7a); `seedMyTestPackingOrder` reads only the reference 2024 Topps Chrome, Base or a named Insert row (not a parallel sub-variant). A Display Name proof on those surfaces needs a hop change (e.g. a caller-owned `cardId` line) or the eBay fake listing+sale path. See [[patterns_marketplace_listing_spec_shape]].
