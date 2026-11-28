---
name: patterns_settle_on_read_and_demo_tidy_up_all
description: NEO-681 — prove a settle-on-read link by staging stints AFTER the build; Tidy Up All on /demo/set-up (row ids, last-card skip by hand, no axe inside the walk); snapshot plants for client wiring
metadata:
  type: pattern
---

**Settle on read (card's linked team picks one of two namesakes).** The build's own narrowing
(`narrowSameNamePlayersByCardYear`, rules 3-6b) would link at the commit if any stint existed, so a
stint present at the commit proves the BUILD, not the read. Fixture: two namesakes with NO career
(b. 1990 plain create, b. 1991 "anyway" fork), the card teams made by `createTeamInCareerEditor` (no
stint), paste + Sync (walk opens on both; Save for later), THEN `addCareerStint` + Save in Players,
then `page.goBack()`: the checklist re-mounts and its `useSettleLeafOnRead` fires once. Prove it
with the pill's whole name ("2 need you, 2 to fix" -> "1 needs you, 1 to fix") with the walk shut,
then the walk holding only the tie card, then the card on the right namesake's "Cards for <name>"
list. Client plant that reddens it: CardChecklist `useSettleLeafOnRead(variantId, cards, tidyOpen)`
-> `..., true)` (red at the pill).

**Tidy Up All on the demo** (`/demo/set-up?step=build`, public, `page.goto`): the build starts on
mount; "Match Cards for Base" -> dialog `/^Match Cards/` -> "Confirm card matches"; then
"Tidy Up for Base" (6 cards) and "Tidy Up for Chrome Prospect Autographs" (4) and "Tidy Up All".
Row ids in the URL are the fixture ids (`row=base`, `row=autos`), `tidyAll=1`. Titles:
`Tidy up 2026 … Bowman Chrome[ Chrome Prospect Autographs]`. Pink = `toHaveCSS("color",
/rgb\((255, 64, 163|196, 0, 104)\)/)` (neon-pink-text dark|light).
- Skip a row's LAST card by `tidyFooterButton(page, "skip", { usable: true }).click()`, not
  `skipCard`: its done-URL branch waits for the end screen, which a run never shows (restart
  replaces the done entry).
- Read the last card with `tidyCardIdentity(page).allTextContents()`; after Back assert `toHaveText`.
- No `expectAccessible` with the walk open on the demo: the demo has no app banner, so the walk's
  own header is the only banner and the check throws "painted neither light nor dark". The ledger
  check runs single-mode with a note.
- Plant: `useTidyAll` `const next = nextTidyRowId(...)` -> `null` (red at row 2's title).

Plants of client wiring while the owner uses the worktree Vite: HEAD snapshot on a spare port
([[plant-product-breaks-in-a-head-snapshot]]); baseline green there first, plant both, restart Vite.

**A team made INSIDE the walk settles the leaf too** (`TeamNameRow`/`TeamFillChips` `onCreated` ->
`settleLeaf()`, NEO-681). Every other card waiting on that printed team name links by itself, so
the Team tile offers no "Apply to all cards printing “X”" afterwards; the Player tile's Apply to all
is untouched. `useSettleLeafOnRead` is paused while the walk is open, so a mid-walk red like this is
the in-walk trigger, not the on-read one. Prove it: absence of the Team Apply button (paired with
the club's Edit), the next card's Team tile reading the club linked, the drawer's `Remove team X`.
Plant: drop `settleLeaf();` from `TeamNameRow`'s `onCreated` (red at the absence assert; with the
old spec that plant STAYS GREEN, which is how to tell this cause from another).
