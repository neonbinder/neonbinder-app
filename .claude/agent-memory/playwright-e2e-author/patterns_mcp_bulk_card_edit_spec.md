---
name: patterns-mcp-bulk-card-edit-spec
description: NEO-1115 card_edit team swap and carryToParallels over the remote MCP - quick no-Base fixture, whole-set before/after compare, controls, team lookup by league, and plants
metadata:
  type: project
---

**Quickest hand-made set with parallels, no wizard:** `drillToCustom(... variantType: "Insert")` only (no Base), then over
the MCP: `set_checklist_import` (sections `STARS`, `STARS GOLD`, `ICONS`, lines `SC-1 Name - Team`), `set_fetch`,
`set_reconcile_save` with `actions: []`, `set_group_save` placements, `set_build`. Four rows are built in under 20 s.

- A catalogue team's `team_search` row has `name: "Yankees"` and `location: "New York"`: join them. The same full name
  exists in other sports and leagues, so filter on `leagueId` from `league_list`.
- Controls that make a swap spec worth having: the same player under another team, and a teammate under the old team.
- Compare `set_cards` whole by card id before and after; a renumbered card keeps its id.
- A carry with a miss: renumber the card in one parallel first (an edit without the carry), no delete needed.

**Plants:** rollback off (`args.dryRun && out === null`) reds "a previewed swap writes nothing"; `planSwap` writing any team
of the player; dropping `out.misses.push` reds `notCarried`. For a No Team answer the text is cleared in
`confirmCardNoTeamImpl` (cardChecklist.ts), NOT in `updateCard`'s `teamNone` branch: a plant there stays green.

**Why:** NEO-1115, 2027-01-02. **How to apply:** any spec over bulk card edits. Related:
[[patterns-mcp-read-back-and-edit-tools-spec]], [[patterns-mcp-set-up-tools-spec-shape]].
