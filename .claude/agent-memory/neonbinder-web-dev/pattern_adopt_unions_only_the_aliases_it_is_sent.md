---
name: adopt-unions-only-the-aliases-it-is-sent
description: A loader adopt adds only the row's `aliases`, never the row's name, and never renames; a rerun after a name-rule fix needs the new name sent as an alias
metadata:
  type: reference
---

`bulkLoad.loadRosterPlayers` adopts by source id or decision and calls `unionPlayerAliases(player, row.aliases)`: only the aliases the row carries are added (capped at 32), the row's `name` is not, and the NB name is never changed. So:

- A source whose own pages spell one person two ways (a player page "Ferrent, Jo", a roster page "Ferrent, Joh") needs the reading's other spellings sent as `aliases` on every row, not only on rows named from the reading. Otherwise the nightly's name check (`nameDiffers`: the name or any alias, after `normalizeEntityName`) raises a `playerName` suggestion forever.
- After fixing a romanizer, a rerun against rows loaded with the old name must send the new name inside `aliases` (the loader drops an alias equal to the player's name, so it is safe on rows that already match). Fresh loads do not need it.
- A suggestion row is re-raised by every nightly that still sees the difference and cleared by the sweep once the alias exists, so the proof of an alias repair is the next full nightly's `cleared` count.
- `npbSync:runNow` returns at once and the run reads `NPB_SYNC_ENABLED` per club; removing the flag right after the call fails every club ("sync is off") and wastes the fetch. Keep the flag until `readState.lastRun.finishedAt` moves.
