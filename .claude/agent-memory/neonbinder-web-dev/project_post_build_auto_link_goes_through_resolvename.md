---
name: post-build-auto-link-goes-through-resolvename
description: Every Tidy Up auto link after the build (linkOnOpen, pickSourceValue, the settle on read) shares tidyPickSource.resolveName; a leg added there reaches all three, and `via` decides whether the walk says anything
metadata:
  type: project
---

NEO-681: build-time rule 4 (`narrowSameNamePlayersByCardYear`, selectorOptions commit) only sees the team the commit wrote. A team linked AFTER the build (Muncy-type cards) is only reachable through `tidyPickSource.resolveName`, which `linkOnOpen`, `pickSourceValue` and the settle (`linkWaitingPlayerNames`) all call. Add a leg there, never a parallel rule.

- `Resolved.playerLink.via` is `"lone"` (NEO-680, has the "Linked X to Y." sentence) or `"cardTeam"` (silent, like rule 4). `linkOnOpen` filters its return to `lone`; the settle passes `onlyCardTeam` so a lone alias match still waits for the walk's open and its note.
- `convex/lib/cardTeamNames.ts` holds `cardTeamNamesOf` so `tidyNames` and `tidyPickSource` share it without an import cycle (tidyPickSource already imports tidyNames).
- A client hook that adds a new `api.<module>` to `CardChecklist` breaks every CardChecklist.*.test.tsx hand-built api mock (six files); add the module to each mock in the same change.

**Why:** the settle on read is what keeps these cards out of both Tidy Ups. **How to apply:** before adding a post-build link rule, put it in resolveName and decide its `via` and whether it speaks.
