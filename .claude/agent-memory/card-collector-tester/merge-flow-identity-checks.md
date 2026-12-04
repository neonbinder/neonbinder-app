---
name: merge-flow-identity-checks
description: What to check on any "merge these two rows" flow (players, teams): fuzzy picker misfires, same-name copy, identity signals above the fold
metadata:
  type: feedback
---

Checks that found real issues on the player merge pass (NEO-726):

- The picker is a fuzzy autocomplete with the first option pre-highlighted, so one
  ArrowDown + Enter picks a stranger (other name, other sport) and the preview offers it
  with no warning. Always try a keyboard misfire and read what the preview says.
- Same-name pairs are the main use, so every sentence that names the rows (title, "is
  deleted", the done notice) needs the birth year or it reads "Merge X into X?".
- The facts that say "two real people" (different birth year, different Wikidata or
  league id, different sport) must sit at the top, not under "What moves"; on a phone
  they fall below the fold behind the sticky footer.
- A different-person signal is a rule question (warn or refuse?), not a copy fix.

**Why:** a merge deletes a row with no undo; picking the wrong keeper is the costly error.
**How to apply:** any merge/combine/fold flow, players or teams.
