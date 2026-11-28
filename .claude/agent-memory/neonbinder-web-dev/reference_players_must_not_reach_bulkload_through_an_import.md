---
name: players-must-not-reach-bulkload-through-an-import
description: players.ts importing a module that imports bulkLoad.ts makes a load-order cycle; a module-level read in bulkLoad of a players.ts export captures undefined
metadata:
  type: reference
---

bulkLoad.ts imports constants from players.ts (`MAX_PLAYER_TEAM_YEARS`, `MAX_PLAYER_ALIASES`) and read one at MODULE level (`const MAX_ROSTER_STINTS_PER_ROW = MAX_PLAYER_TEAM_YEARS`). The moment players.ts statically imports something that reaches bulkLoad (NEO-677: `mlbSyncSuggestions.ts` for `raiseBirthYearEdit`, which itself imports the loaders for approve), a test whose entry is players.ts loads bulkLoad first and that constant is `undefined`: the per-row stint cap silently stops refusing (a test fails with "created: 2, cap-reached", not an import error).

**How to apply:** when a module players.ts / teams.ts imports needs the loaders, check for the cycle first; read a cycle-member's export inside a function (`const cap = () => MAX_X`), never at module level. Only `bulkLoad.players.test.ts` caught it, so run it after touching players.ts imports.
