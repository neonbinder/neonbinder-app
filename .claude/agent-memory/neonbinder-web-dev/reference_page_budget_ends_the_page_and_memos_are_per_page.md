---
name: reference-page-budget-ends-the-page-and-memos-are-per-page
description: A per-page memo/meter in a paged mutation (team cache, "fewer than two rows" set, read budget) changes cost never answers; budget ends the page and hands unvisited ids to the action loop; test it by mocking a constant getter
metadata:
  type: reference
---

Pattern from the NEO-681 settle (`tidySettleTeamNames.settleTeamNamesPage`):

- One `createCardYearTeamCache()` per page, threaded through the shared resolver; a memo only, so answers never move.
- A page-local set of player-name keys that reached fewer than two rows is safe to skip ONLY when the caller links by the card's team alone (`onlyCardTeam`).
- The read budget is checked BEFORE each card and never for the first, so every page progresses; reaching it returns the unvisited ids (optional `unvisited` in `returns`) and the action puts them first in its queue. Never degrade an answer when the budget is spent (production's `CARD_YEAR_TEAM_READS_PER_TRANSACTION` rule).
- Test seams: spy via `vi.mock("./players", spread + wrapper)`; lower the constant with a getter mock of the module that exports it (the page must import it from another module, a same-module reference is not mockable). Keys the spy sees are `normalizeEntityName(name)`, which strips hyphens.
- Resolver tests that `toEqual({state:"pending"})` forbid adding fields to the result: pass out-params (a Set, a meter object) in an options bag instead.

See [[reference-convex-system-op-budget-and-bounded-walks]].
