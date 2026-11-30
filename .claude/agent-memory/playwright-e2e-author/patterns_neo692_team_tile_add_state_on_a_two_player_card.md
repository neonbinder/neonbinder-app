---
name: neo692-team-tile-add-state
description: NEO-692 Team tile ADD state on a multi-player card (teams < players) — chip names, hidden buttons, fixture that reaches it with no preselect
metadata:
  type: project
---

NEO-692: a card with >= 2 linked players and 1..(players-1) teams keeps TeamFillChips under its "Team <name>" rows.

- ON chip name: `<team>, on this card · <years>` (regex `^<team>, on this card( · .+)?$`); off chip `^<team>( · .+)?$` (the comma keeps the two apart). Scope chips by the list named after the career heading (`TIE_HEADING` on a tie fixture).
- Hidden in that state: "No team on this card" and "+ Another team" only. The line's "Apply to the other … card" / "Apply to all N other … cards" SHOWS (main's Apply to all, restored by the NEO-692 audit fix: any card with >= 1 team and a teamless same-line card). "Apply to all cards printing “X”" (NameApplyToAll) is not hidden either.
- Count is `row.playerIds` (linked players only; cameos and pending names don't count), so a card with one linked + one pending name never enters it.
- The line Apply button returns null at count 0: a second teamless card with the same pair makes it show in the add state AND after the second pick (the positive for "+ Another team" is step 3's rows).
- Fixture with no commit fill and no preselect: hand-made sport, both players with the SAME two stints covering the set year (career tie), checklist row `1,A / B,` (blank team cell). Spec: `tidy-up-team-tile-keeps-the-chips-on-a-two-player-card-until-it-has-two-teams`.

- Plants that go red (2026-11-29): union -> `[...teamIds]` (red at the second pick's row: the no-change guard sees one id and skips the write), `teamsOnCard.length < playerCount` -> `false` and ", on this card" -> ", suggested" (both red at the ON chip).

**Why:** Jason 2026-11-29: keep showing buttons until teams = players.
**How to apply:** a spec ending a multi-player card at fewer teams than players and asserting "+ Another team" will go red (line Apply still shows); single-player and no-player cards are unaffected. Related: [[team-apply-to-all-fixture]].
