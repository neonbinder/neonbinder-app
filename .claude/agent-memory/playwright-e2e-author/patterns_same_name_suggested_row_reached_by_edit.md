---
name: same-name-suggested-row-reached-by-edit
description: NEO-681/694 walk same-name pick "suggested" row - the open pass links a card whose stint exists at open; stage the stint in a 2nd tab while the card is on screen
metadata:
  type: patterns
---

The pick step marks a row `Link to <name>, suggested, ...` when exactly one namesake has a stint on
the card's LINKED team covering the set year. The same test is `tidyPickSource.resolveName`'s
card-team leg, which three paths run first: the settle on read (once per CardChecklist mount and on
walk close, paused while the walk is open), `linkOnOpen` when the card opens in the walk, and a
Sources pick. So a card in that state is always auto-linked before the pick shows.

Live route since NEO-694 (used in `tidy-up-card-team-links-the-same-name-player-when-the-checklist-is-read`):
the walk's open pass links every pink card it can at open, so a stint added BEFORE the walk opens
takes the card out of the walk (it is never shown). Reach the pick on a card that is ON SCREEN:
- Card waits with its team linked and nobody on that team; open the walk and go to it (pink, no row
  suggested).
- Add the namesake's stint in a SECOND tab (`page.context().newPage()`, `/admin/players`,
  `expectPlayersLoaded(admin, LAUNCH_GATE)`). A second tab's save is not a walk write: the open card
  is not re-linked, but the candidates are read live, so the row turns "suggested" while it stays
  pink and nothing links.
- Click it to link; `Edit <name>` takes it back and the pick asks again, still suggested.
- A tie card (both namesakes on the team) shows the pick with `/\bsuggested\b/` rows count 0: the
  same locator gives 0 there and 1 on the suggested card.
See [[tidy-walk-open-pass-and-second-tab-data]].

Do not move the mouse or skip an axe check to dodge a contrast red on a hovered or tinted row; the
suggested row's detail line and the Attributes grid's checked chip on a hovered row both failed dark
contrast (NEO-681) and were reported as product gaps. To prove the tail past such a red, comment the
axe call out for one diagnostic run from a backup copy and restore it (no product HMR while the
owner uses the worktree Vite).
