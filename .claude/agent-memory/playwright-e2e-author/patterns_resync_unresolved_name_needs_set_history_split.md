---
name: patterns-resync-unresolved-name-needs-set-history-split
description: A UI re-sync leaves a name unresolved only when set history can't settle it - link two cards to two different same-name players; usePastedChecklist is a no-op when a same-row-count chip is up
metadata:
  type: feedback
---

A convex-test that calls `commitCardChecklist` directly skips the client gate, so it reaches
"two players answer, the commit can't settle it". Through the UI the gate's set history (NEO-424
rule A, `convex/setHistory.ts`) links any folded spelling of a name the set's cards already link to
exactly ONE player, so a re-sync of a card linked to one of two same-name players is settled and the
"unresolved name" branch never runs (NEO-694: the plant stayed green twice).

**Why:** a fixture that matches the convex-test precondition still went green under the planted break.

**How to apply:** to make a re-sync leave a name unresolved, link the name on TWO cards to TWO
different same-name players (walk's same-name pick: `Link to <name>, born YYYY` vs
`Link to <name>, option 2 of 2` for an undated hand-made player). Then the walk shows the waiting
row as a pick step "Printed on #1, #3".

Also: `usePastedChecklist` returns early when `Official checklist: N rows` is already visible, so a
re-paste with the same row count silently re-syncs the OLD checklist. Remove it first
("Remove the official checklist", chip hidden, add button visible). Related:
[[patterns_name_lookup_status_and_same_name_fixtures]], [[reference_same_name_player_panel]].
