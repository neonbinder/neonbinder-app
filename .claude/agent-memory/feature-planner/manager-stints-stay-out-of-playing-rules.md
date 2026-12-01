---
name: manager-stints-stay-out-of-playing-rules
description: players.teamYears can hold role "manager" stints; every playing-career rule reader must filter them, integrity readers keep them, display labels them
metadata:
  type: project
---

`players.teamYears[].role` ("manager", NEO-676) puts managing stints in the same array as playing
stints. ~20 readers (card team fill, career span, card-year name matching, coverage, binder
"played for", default spine/livery team, candidate descriptions) treat every stint as playing.
NEO-678 plans one `playingStints()` helper applied at each rule reader plus a pin test; integrity
readers (sport-removal guard, editors, split, undo) keep every stint; display lists manager stints
labelled.

**Why:** parity: no manager stint existed before NEO-678, so excluding them keeps every production
output; including them would silently change card team fills (a retro card filling the team a man
later managed).

**How to apply:** any plan that adds a stint role, or a new `teamYears` reader, classifies the
reader (rule / integrity / display). Stint identity is (teamId, fromYear, role), so React keys and
aria-labels built from team + years collide for a player-manager; add the role. See
[[aria-names-and-roles-are-the-spec-handles]].
