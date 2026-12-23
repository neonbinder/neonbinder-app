---
name: patterns-mcp-match-cards-parked-row-spec
description: NEO-942 - making a Set Up row PARK for Match Cards on a real BSC set (Map Base via the rail, or the checklist is no source), question/preview shapes, Build ledger line text, and a commit-only plant
metadata:
  type: feedback
---

**A pasted checklist on a BSC-mapped Base is NOT a source of the Base's build** until Map Base links its
section. The set's Variant Types sync maps the Base to BSC, so the rail shows "Map Base , done" and Next
from Fetch goes straight past it (NEO-724). Built that way the row is BSC-only: one source, no park, the
checklist-only row silently not saved (BSC's number kept). Open Map Base from the rail
(`/^Map Base\s*, done$/`): BASE CARDS is PRESELECTED beside "Currently mapped: BSC — Base", the sr-only
pick status reads "Next will link these picks." (assert with `toHaveText`, never `toBeVisible`: it is
visually hidden), and Next links it. Check it on the deployment, not by theory:
`npx convex run --inline-query` over `publishedChecklistLinks` (empty = not linked) and the leaf's
`cardChecklist` rows (`by_selector_option`).

**Fixture that parks:** a real single-leaf BSC set with its results recorded (1995 hockey minor-league
sets), checklist pasted as BSC's rows with one number printed `NNO` (numbers-differ pair, BSC's digits
preselected) plus one minted row BSC lacks, every row `No Team` (no per-card BSC read). Measured: parked
~2.5 s after `set_build`, built ~2.6 s after `match_cards_confirm` (7 s each).

**Shapes:** `match_cards_questions` lists only matched rows that need someone (17 of 18 at 100% are
absent), `numbers.options` as `{source: "bsc"|"checklist", value}`; preview summary
`{matched, kept, saved, dropped, droppedCards: [{from, number, name}], droppedOmitted}`. A second confirm
after the row is built answers `{ok: false, reason: "This row is not waiting on Match Cards (anymore)."}`.
The Build ledger's list item text includes its button ("Base: Needs matchingMatch Cards"): match the line
with a `^` regex and scope the "Match Cards for Base" button to the item.

**Plant:** drop CHOOSE_NUMBER in `setUpExecutor.confirmTail`'s replay only: preview still passes, the
commit keeps BSC's number, red at the Set Builder's `Edit card NNO, <player>`. Proves the spec reads the
committed card, not the preview. Fresh-only spec: a plant without `--expect` re-seeds by itself.

**Held state and refusal share ONE lease window** (one park per seed): open the dialog first (the
ledger behind it is out of the tree), `await` `match_cards_confirm` (the lease is taken before it answers
`scheduled`), THEN click the dialog's Confirm. Fired in one `Promise.all` the browser's claim lands first
and the MCP is the one refused. Measured: alert 0.2 s after the answer, axe (both themes, scoped to the
region "Set up <year> <set>") done 1.2 s, built seen 1.9 s. A held aria-disabled door: Enter, then the
proof AFTER axe (a read right after the key is vacuous: the dialog mounts a frame later). A door that
opens clears the refusal (`setMatchRefusal(null)`), so "alert still visible" is the guard's proof.
Plants: drop `confirming` in `orderedJobsOf` (red at aria-disabled), drop the BuildLedger onClick guard
(red at the post-axe alert). Each plant spends the fresh-only set: `seed` before each.

**Why:** NEO-942, 2026-12-23; three fresh runs lost to the Map Base skip and the sr-only status. **How to
apply:** any spec that needs a Set Up row to park. Related: [[patterns-mcp-set-up-tools-spec-shape]],
[[patterns-match-cards-skip-is-a-per-fixture-fact]].
