---
name: pattern-next-card-pick-waits-on-a-card-being-resolved
description: Tidy Up walk (NEO-694) — Save & next never lands on a card another write is resolving; pickHold gate + busy wait with a timeout, holds keyed off live row fingerprints
metadata:
  type: reference
---

The Tidy Up walk's `order` is derived from live rows, so a write that resolves a
card (Apply to all, the open pass's auto-link, a name just linked on another card)
reaches the client AFTER Save & next has already picked it. The card then opens
already whole — "an open card moved by itself".

Pattern that fixed it (`walk-order.pickNextCard`, `WalkMemory.pickHold`,
`TidyUpWalk` `advancing` state):

- The pick asks `pickHold(cardId, waitingPlayerNames)`: `resolving` (an
  ApplyToAllButton call in flight or in its settle grace), `linking` (the open
  pass's chunk is out, or a single-card check is running), `check` (waiting
  names not looked at since the walk's last write — `noteWrite` bumps an epoch
  in `onAnswered`, so a card is re-checked with the existing `linkOnOpen`).
- A held pick WAITS (Save/Skip/Back/Delete aria-disabled, same as `saving`),
  re-picks on every render, and a `PICK_WAIT_MS` timer sets `pickExpired`
  so nothing waits forever. The open card is never re-checked for leaving.
- "Its live row changed" = a JSON fingerprint of the row compared per held
  id (query results are fresh objects every update, so identity is useless).
- `ApplyToAllButton` takes `cardIds` (the cards it offers); omitted = every
  card the walk knows. Every new Apply-to-all caller should pass them.
- Queued (not in-flight) cards are not waited on: the existing single-card
  `linkOnOpen` runs on them first (`checkCard`), which is quicker than the queue.

Test traps: an async mock that calls `view.rerenderCards` inside `act` needs a
`nextFrame()` after the click before `waitFor` sees the URL; fake only
`setTimeout`/`clearTimeout` (`vi.useFakeTimers({ toFake: [...] })`) so rAF-based
helpers keep working.
