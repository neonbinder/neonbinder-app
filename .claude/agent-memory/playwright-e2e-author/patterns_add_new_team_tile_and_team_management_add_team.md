---
name: patterns-add-new-team-tile-and-team-management-add-team
description: NEO-709 handles - Tidy Up Team tile "+ Add new team" inline form, and Team Management "Add team" under a League filter; fixtures that avoid Wikidata
metadata:
  type: project
---

Two NEO-709 entry points to the New team form, and how specs reach them.

- **Team tile "+ Add new team"** shows only while the tile is NOT pink (`!open`): on a teamless
  card, answer "No team on this card" first; the card stays on screen and the tile reads
  "No team on this card." with "+ Add team" and "+ Add new team" (both exact). The inline form is
  `group` "New team: unnamed" (initialName ""), focus lands in textbox "New team name", the create
  button's accessible name is `Create team <full name>`. After create the tile shows group
  `Team <name>` and "+ Another team".
- **Team Management "Add team"** renders only while the League `<select>` holds a specific league
  ("All leagues" and "No league" hide it). Dialog is `dialog` "New team" (h2), its League field is a
  `combobox` named "League" whose value is the league's abbreviation ?? name. Scope to the dialog:
  the page's filter `<select>` is also a combobox labelled "League". Create selects the team, resets
  the filter to All leagues and writes `?team=` (replace), so Back skips list states.
- **Fixture:** make the league in `customSport(env)` - no `sportConfig.wikidata`, so a minted league
  name costs no lookup and the spec re-runs on one seed (leagues in Baseball are looked up: use
  `recordedNoMatchName` there, fresh-only). Teams are never looked up on creation.

- **Back on a one-card walk:** "Save for later" already steps history back, so a `goBack()` after
  it leaves the checklist (Inserts column reopens). For a Back/Forward read-back, use the browser's
  Back to close the walk (no `tidy=`), then `goForward()` reopens the same card.

**Why:** the "+ Add new team" button is absent on a pink tile, so a spec that looks for it on the
first open card sees nothing; and a minted Baseball league is a refused live lookup.
**How to apply:** reuse for any spec on the tile's create path or Team Management's add path.
See [[patterns-team-management-era-alias-specs]].
