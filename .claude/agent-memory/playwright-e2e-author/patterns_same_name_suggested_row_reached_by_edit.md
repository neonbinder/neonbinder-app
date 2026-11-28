---
name: same-name-suggested-row-reached-by-edit
description: NEO-681 walk same-name pick "suggested" row - every live route auto-links first (settle on read, linkOnOpen); reach the pick by Edit on the auto-linked card; stage the stint in a 2nd tab after the read
metadata:
  type: patterns
---

The pick step marks a row `Link to <name>, suggested, ...` when exactly one namesake has a stint on
the card's LINKED team covering the set year. The same test is `tidyPickSource.resolveName`'s
card-team leg, which three paths run first: the settle on read (once per CardChecklist mount and on
walk close, paused while the walk is open), `linkOnOpen` when the card opens in the walk, and a
Sources pick. So a card in that state is always auto-linked before the pick shows.

Live route (used in `tidy-up-card-team-links-the-same-name-player-when-the-checklist-is-read`):
- Card waits with its team linked and nobody on that team; the page has already read (settled).
- Add the namesake's stint in a SECOND tab (`page.context().newPage()`, `/admin/players`,
  `expectPlayersLoaded(admin, LAUNCH_GATE)`), so tab 1 does not remount and does not settle.
- Open the walk, reach the card: it opens linked (`Edit <name>` visible, nothing pink).
- `Edit <name>` takes it back and holds it back from the open-link for the sitting: the pick shows,
  the one row is "suggested", pink is back, nothing links until the click.
- A tie card (both namesakes on the team) shows the pick with `/\bsuggested\b/` rows count 0: the
  same locator gives 0 there and 1 on the suggested card.

Do not move the mouse or skip an axe check to dodge a contrast red on a hovered or tinted row; the
suggested row's detail line and the Attributes grid's checked chip on a hovered row both failed dark
contrast (NEO-681) and were reported as product gaps. To prove the tail past such a red, comment the
axe call out for one diagnostic run from a backup copy and restore it (no product HMR while the
owner uses the worktree Vite).
