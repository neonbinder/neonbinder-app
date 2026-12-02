---
name: exploratory-pass-driving-recipe
description: How to drive a local-build exploratory pass headlessly (Playwright persistent profile), which flows reach the wizard's Card titles step, and driver traps
metadata:
  type: reference
---

Driving a Mode 2 pass without browser MCP tools: a small node script that `require`s
`@playwright/test` from the worktree's `apps/web`, `launchPersistentContext` on a
scratchpad profile dir (sign-in survives between runs), screenshots straight to disk.
Sign in with `/testing/sign-in?redirect=/set-selector&worker=<n>`; not every worker has a
saved BSC sign-in (no sign-in = "Set Builder requires marketplace credentials"), so try a
few workers and keep the profile of the one that works.

- One script run = one tab with empty history: `page.goBack()` from the first page lands on
  a blank page. Visit another app page first before judging Back.
- Light/dark and phone width in ONE run: `page.emulateMedia({colorScheme})` +
  `setViewportSize` — needed when the state (an open wizard) can't be recreated cheaply.
- The review wizard (and its Card titles step) only opens from a marketplace fetch. A
  hand-made row with a pasted publisher's checklist + Sync says "Saved 0 cards". Hand-added
  cards reach the attention walker's per-card title fixer only after Regenerate.
- Registry sets are read-only for us; a small non-registry real set (a team "Topps Now
  Road to Opening Day" base set, ~10 cards, players already in the catalogue) reaches the
  Card titles step with no player/team steps. Check SET-REGISTRY.md first.
- With SportLots paused, "Select Base Set" reopens on every visit to a BSC-only base row;
  Confirm (BSC preselected) to get past it.

Related: [[pasted-checklist-format-traps]]

With the Chrome browser tools (2026-11-22): a hand-made set under Baseball > 2024 > Topps reaches the Tidy Up walk with real NB/Wikidata lookups. Set level "Paste one instead" (sections like BASE / FUTURE STARS), then + Custom "Insert" type, Reconcile Inserts: tick "Show all checklist sections", Keep all, Save. Open an insert and press the card-list fetch button (accessible name "Sync card checklist"). The walk opens by itself after the save; `?tidy=` holds the position. Use a sport with real players, not a hand-made sport, if you want lookups. Viewing a registry set's walk is read-only only if you answer nothing; close it with Esc.

Building a shareable demo link (2026-11-25): the Chrome tools REDACT query values in reported URLs, so read the
drill ids instead with a read-only query on the worktree's own deployment, from `apps/web`:
`npx convex run selectorOptions:getAncestorChain '{"id":"<leaf id>"}' --identity '{"subject":"x","role":"admin"}'`
(leaf id = newest row of `npx convex data selectorOptions --limit 8 --order desc`; a full table dump crashes the CLI).
Card ids: `selectorOptions:getCardChecklist '{"selectorOptionId":…}'` the same way. `&tidy=first` opens the walk at its
first card; `&tidy=<cardId>` at that card, so other cards can be shown without answering anything.
Screenshots: `save_to_disk` saves at the `scale` you pass, so omit scale for a full-res file; `zoom` on the dialog's
box gives a crisp crop. Hover the mouse off the dialog first or the cursor lands in the image.

Fake BSC on a worktree deployment (2026-11-26): it answers only RECORDED catalogue requests. A real set the
Sets column lists but no spec uses (e.g. an unlisted 2024 Topps set) fails "Couldn't sync variant types" every
time, so it cannot be walked. Registry sets are claimed by sole-writer specs. For a wizard/flow walk, make your
own hand-made set (+ Custom set, then + Custom variant types Base / Insert / Parallel) and paste a checklist with
sections; it runs end to end with no marketplace. Say in the report that the BSC fetch / Match Cards path was
therefore not exercised.

Fastest Tidy Up walk (2026-11-29): Baseball > year > + Custom brand > + Custom set > "Paste one instead" (BASE heading +
"N Name, Team" lines) > + Custom "Base" > select it > Confirm Base Set (checklist ticked) > "Fetch from Marketplaces" in the
empty Cards panel. With no ids it builds from the checklist only and the walk auto-opens (~3 s). On a local deployment
lookups are near-instant, so "Checking…" lines are hard to catch; say so rather than claim they never show. End-screen
"N cards fixed" counts Save & next presses only; cards resolved by Apply to all are not counted.

Showing a cut title fast (2026-12-01): a hand-made Insert with a pasted CSV (`number,player,team`, `No Team` cells) builds via
"Fetch from Marketplaces" with no walk, except a row whose title overflows 80 chars: a 4-player "A / B / C / D" row opens the
Tidy Up walk on that card with its "Left out to fit" pills. Card fields live under "Card fields" > "Show features" in the walk.
The pasted-checklist chip does not survive a reload (the leaf shows "Add the official checklist" again); cards stay.
