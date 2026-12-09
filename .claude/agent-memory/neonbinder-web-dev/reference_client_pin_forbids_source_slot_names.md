---
name: client-pin-forbids-source-slot-names
description: convex/mlbamId.invariantPin.test.ts fails any file under components/, app/, src/ or lib/ (tests too) that spells mlbam, gsisId, espnAthleteId, nflverseCoach, nflverseTeam or playerSourceIds
metadata:
  type: reference
---

The NEO-676 client pin (`convex/lib/mlbamClientPin.ts`, regex
`/mlbam|gsisId|espnAthleteId|nflverseCoach|nflverseTeam|playerSourceIds/i`)
scans every client file, `.test.tsx` included. `vitest related` does not run it
(it reads the tree through fs), so only the full `test:unit` catches it.

**How to apply:** a component that drives a per-slot server function treats the
slot as opaque: pass back the `slot` the preview query returned, branch on the
server's answer (`asked`) rather than on a slot literal, and take operator words
from `SOURCE_SLOT_WORDS` in the pure `convex/lib/sourceSlots.ts`. Tests get slot
values by destructuring `PLAYER_SOURCE_SLOTS` from that module. Related:
[[client-imports-from-convex-only-pure-modules]].
