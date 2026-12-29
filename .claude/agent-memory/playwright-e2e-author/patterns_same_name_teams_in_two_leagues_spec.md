---
name: same-name-teams-in-two-leagues-spec
description: NEO-991 fixture for two undated teams of one name in two leagues; the set's league chips are optimistic, so a goto before "Saved League" drops the save; a read-only catalogue player keeps it re-runnable
metadata:
  type: reference
---

- **League chips are optimistic.** The set's League row moves its chips at once and shows "Saving League…" until the write lands. `drillToCustom` starts with a `page.goto`, which drops a write still in flight. Wait for "Saved League", then prove it after the reload on the leaf ("Leagues from above").
- **A read-only catalogue player avoids a fresh-only spec in Baseball.** Open his Players panel only to reach the career editor (`createTeamInCareerEditor` takes the chip off, nothing is saved). On the card he has no stint on the minted team, so the walk opens on a blue Career check: Skip it, never Save & next, which writes a stint to him.
- **Prove which same-name team is linked by Card league**, never the chip: the picker adds " · <league>" only when another listed team reads the same (`teamChip(..., { leagueMayFollow: true })`).
- **A location edit that used to be refused** keeps the full name: make the team with the whole name in Name, then split it into Location and Name.
- **Counter-fixture:** leave both leagues on the one-league set; the name is asked and the "Edit <team>" step goes red.

Related: [[set-league-and-card-league-specs]], [[career-team-link-fixture-and-counter-fixture-proof]].
