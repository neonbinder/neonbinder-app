---
name: gate-a-network-read-with-a-superset-query
description: When an action adds a paid/slow fetch that only matters for some rows, gate it with an internal query whose eligibility is a SUPERSET of the loader's, sharing the loader's own reader; unread rows fall to the trivial answer
metadata:
  type: reference
---

NEO-701 added a per-person MLB career fetch to the nightly roster pass. The
fetch only changes a verdict when some NB candidate holds a stint the rule can
test, so an `internalQuery` gate (`careerReadsNeeded`) runs first and the action
fetches only for the ids it returns, in one batched call.

- Make the gate's eligibility a superset of the loader's (never narrower), and
  export the loader's own reader (`readStintTeamFacts`, `rowPlayerName`) so the
  two cannot drift. A superset costs one extra call; a subset silently changes
  verdicts.
- With nothing testable the rule is vacuously true, so rows the gate skips can
  carry the trivial input (just the roster's own club) and behave identically.
- A fetch failure or a person the API omits goes into the action's existing
  `unreadable` set (no write, no question) rather than a guess.
- Test the "no call" case by asserting on the stub's recorded paths, and the
  one-batch case by asserting the FIRST call names every gated person (a later
  roster no longer needs a man the first one linked).
