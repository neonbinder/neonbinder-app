---
name: alsosportids-pin-bans-any-mention
description: players.sportsIndexPin.test.ts fails on the bare string "alsoSportIds" in any convex module except players.ts and schema.ts, comments included
metadata:
  type: reference
---

A new query/view that wants a player's additional sports must call `additionalSportIds(ctx, playerId)` (players.ts, reads `playerSports`), not read the derived `players.alsoSportIds` copy. The pin is a text `includes`, so even a comment naming the field in another module turns the full `test:unit` red; `vitest related` on the module does not catch it. Cost: one indexed read per player row, so a 200-row list view pays up to 200 extra reads. Cheaper option needs a tiny exported reader in players.ts.
