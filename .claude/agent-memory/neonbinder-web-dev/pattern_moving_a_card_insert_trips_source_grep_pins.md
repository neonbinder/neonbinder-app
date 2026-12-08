---
name: pattern_moving_a_card_insert_trips_source_grep_pins
description: Extracting an insertCardRow/playerIds write into a helper reds two source-grep pins (cardCounts.pin, cardChecklist.playerLinksPin) that the targeted vitest run misses
metadata:
  type: feedback
---

Two pin tests read `convex/*.ts` source, so a refactor that moves a card insert (or a `playerIds:` write) into a helper reds them only in the full `npm run test:unit`, not in `vitest related` on the module's own tests.

- `cardCounts.pin.test.ts` ("every function that inserts or deletes a card keeps a ledger"): the function CONTAINING `await insertCardRow(` must flush (`.flush(ctx)`) or take `ledger: CardCountLedger` as a parameter; its `seen` set lists those functions by name. A helper called per card takes the ledger as a parameter (the page's closer flushes) and goes into the `seen` set.
- `cardChecklist.playerLinksPin.test.ts`: every line starting `playerIds:` must be followed by `playerLinks:`; build a card's own-players facts with shorthand properties (`{ playerIds, playerLinks, pendingPlayerNames }`) so no stray line starts with `playerIds:`.

**Why:** NEO-752 extracted the parallel copy body into `insertOneCopy` and added `insertOneBorn`; both pins went red only in the end-of-assignment full run.

**How to apply:** after moving or adding a card writer in `parallelChecklistBuild.ts` / `selectorOptions.ts`, run `npx vitest run convex/cardCounts.pin.test.ts convex/cardChecklist.playerLinksPin.test.ts convex/cardPlayerLinks.pin.test.ts` before the full suite.
