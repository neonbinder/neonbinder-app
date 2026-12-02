---
name: reference-mlb-link-only-new-skips-operator-adopts
description: set-sync-work mlb-link --only-new never sends an operator `adopt:` answer; and a replayed adopt decision needs the NB row to answer to the name and carry no other MLB id
metadata:
  type: reference
---

The driver's `isPinned` (teams step) treats any `adopt` in the answers file as already linked, so a
review answer `adopt:<id>` merged under `--only-new` is silently dropped (the row count does not
change). A one-off `resend: true` on that answers entry (and `isPinned` honouring it) sends it.
Server side (`bulkLoad.loadTeams`): a decision may only pick a row that shares the incoming name or
answers to it by alias, so add the alias first (`teams:saveTeamFields {id, aliases}` as admin); and
`adopt()` holds the whole row when the NB row already carries a different `mlbamId` (a national
side that came from a Caribbean Series winter id cannot take the WBC id; it stays ambiguous for an operator).
Restore the driver from its `.pre-*` backup note before any normal run: a blanket change would re-send
every earlier operator adopt.
