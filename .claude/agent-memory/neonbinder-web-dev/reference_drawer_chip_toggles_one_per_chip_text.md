---
name: drawer-chip-toggles-one-per-chip-text
description: The card drawer's chip toggles come from the Tags list via convex/lib/drawerChips.ts; loading-state, RC alias and test-fixture gotchas
metadata:
  type: reference
---

The drawer's "Subset attributes" toggles are one per chip TEXT (case-folded), built by `drawerChips(tags)` in `convex/lib/drawerChips.ts` (pure, next to `cardChips`), not per token.

- `knownTags` undefined = list not loaded: `drawerChips(undefined)` falls back to `startingTagMap()`, so the 13 show held (`aria-disabled`, press is a no-op) and a starting chip's token never flashes as a read-only pill. Any component test that clicks a chip toggle must pass a loaded list (`startingTagMap()`), or it silently no-ops.
- A chip of RC (and any built-in text, `isBuiltInChipText`) is skipped: it is the existing RC toggle via `chipAliasOf`.
- Toggle label = the first tag in list order that carries the chip, so two tags with chip "co"/"CO" label by token order, not by which is "the" starting tag. Test lists must be token-sorted like the server's.
- Hidden `aria-describedby` spans need index-based ids: a chip is free text and may hold spaces.
- Previewing a NEW card's title (wizard `card-titles.ts`) must pass `teamCard: isTeamCardShape(...)` to `assessNewCardListing`, else TC (a tag with a chip now) is missing from the preview. A card is only on that step when over the cap, so a test needs an OVER set plus the `listingShortName` draft to leave room for TC.
