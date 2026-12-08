---
name: reference-born-card-parity-with-commit-closures
description: Porting a commit-chunk closure (career fill, stored evidence) to a second writer — extract a factory/ctx helper, and test page deferral by wrapping createCardYearTeamCache in a vi.mock
metadata:
  type: reference
---

When a second card writer (parallel born cards) must follow the checklist commit's rules, the commit's logic lives in closures inside `commitCardChecklistChunk`. Lift each closure into an exported factory (`createCareerTeamFill`) or a ctx helper (`storedTeamEvidenceFor`, the query's handler body) and have the commit call it too; the commit's existing tests are the parity proof.

Testing a "page ends when the card-year team cache is spent" rule: the ceiling is a module constant (240 reads), so wrap `createCardYearTeamCache` in a `vi.mock("./players", ...)` that reads a hoisted `yearBudget` (reset in beforeEach). Two namesakes per name, both with a stint on one team, plus a printed team name, make each name read the team once. A first-card-of-page guard (`canDefer = processed > 1`) is the commit's livelock guard.

Partitioning `resolveVariationParents` by marketplace set means a fixture card with no `sourceBscSetSlug` is "unattributed" and never parents a card of a named set; give test stubs the slug the held card's slot carries.
