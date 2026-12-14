---
name: sync-source-suggestion-spec-shape
description: Shape of a Player Management spec for a new sync source's suggestions (NEO-827 NPB after CFBD/nflverse); custom sport works for nameTie; Remove Sync Links' raised question names the team when one stint went
metadata:
  type: reference
---

A new sync source (NEO-827 `npb`) reuses the football testing hop
(`seedFootballSuggestion` with `syncSource`) and `seedFootballLinks` for the
team code; mint ids in the fixture range in `support/football-suggestions.ts`.

- Players in `customSport(env)` are fine even for a source whose sport is
  Baseball: a `nameTie` identity row judges no sport; only `holderOutsideSport`
  and "A new player" read the source's sport row. A Baseball create would hit a lookup.
- Season S = current UTC year: the take-off's undo season before any night ran
  (`<source>UndoSeason`), so Link's stint on the coded team is what the Remove
  Sync Links dialog lists.
- The question Remove Sync Links raises is in the player's own name and carries
  the roster team when exactly ONE stint was removed: "X's S roster has <player>
  on the <team> roster. Who is this?" (no team otherwise).
- Multi-source list note is sorted after MLB: "CFBD and NPB have a suggestion."
- Plants that went red as planted: rename the source in
  `lib/mlb-sync/source-words.ts`; break the `<source>TeamIdsOf` predicate in
  `convex/mlbSyncSuggestions.ts` (dialog loses the stint list).
Related: [[patterns_neo752_collected_parallel_add_only_specs]]
