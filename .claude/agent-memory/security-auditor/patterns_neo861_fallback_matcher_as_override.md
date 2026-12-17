---
name: neo861-fallback-matcher-as-override
description: A matcher built to fill a silence (link or ask) changes its failure direction when reused to overrule an existing answer; re-check every cap and loose key
metadata:
  type: feedback
---

When a tie-break helper that only ever filled a silence (rule 6b) is reused to OVERRULE a working answer (rule 5a), re-derive each "can only link fewer" comment.

**Why:** a truncated card-side key set, a dangling team row or a loose name key used to cost a question. For the incumbent, the same miss now reads as "never played there" and moves the link.

**How to apply:** check the two reads separately. For the incumbent, misses are dangerous; for the challenger, false hits are (team name keys carry no sport, and `sameNamePlayers` includes other-sport members whose stints are on other sports' teams). Also check that every caller still makes the weaker link visible or at least logs it: the parallel build does neither.
