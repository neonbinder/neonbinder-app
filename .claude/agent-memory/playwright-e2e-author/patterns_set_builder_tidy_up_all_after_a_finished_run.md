---
name: patterns_set_builder_tidy_up_all_after_a_finished_run
description: NEO-739 — reaching the Set Builder's "Tidy Up All" tab from a finished Set Up run (wizard's "Back to the Set Builder" link while Done is held), reload/Esc proofs, plant site
metadata:
  type: pattern
---

**Getting back to the set row while Done is held.** After `buildTwoTidyRowsInSetUp` both rows are
pink, so the wizard's footer `Done` is `aria-disabled`. Leave by the top bar's link
`Back to the Set Builder` (it goes to the set's own drill path, the same place Done opens): the
set row then shows the Base option un-drilled and the tab carries button `Tidy Up All` instead of
link `Continue set up`. No extra wait needed: the button arrives inside 7 s once the jobs query
and the attention probes load.

**What proves "over the Set Builder":** the URL keeps `/admin/set-builder?` (never `/set-up`) with
`tidyAll=1`, `row=` and `set=`. A `page.reload()` on the second row's first card is a cold launch
(LAUNCH_GATE on the walk's name) and brings back the same row and card (`tidyCardIdentity` texts
read before, `toHaveText` after). Esc after the reload still reaches the dialog's own key handler
and focus lands on `Tidy Up All`.

**Negative in a spec whose build ends clean:** `Tidy Up All` count 0 sits beside the
`Continue set up` count 0 on the set row; once a variant is selected the button is gone anyway
(not the deepest selection), so the negative must be placed BEFORE clicking Base.

**Plant:** `SetTidyUpAll` `onClick={() => void startTidyAll()}` -> `onClick={() => undefined}` reds
at the Base's title with `--expect 'Tidy up 2026 <prefix>'` (no re-seed needed). The whole spec is
about 20-24 s on both projects. See [[patterns_set_up_wizard_two_tidy_rows_and_walk_sitting]].

**Clearing the whole run for real (the button's "gone" state).** The fixture's four pink cards clear
inside budget: per card `answerPinkPlayerTiles` (Add as new player on the minted name) +
`answerPinkTeamTiles({ noTeam: "noTeamOnCard" })`, then Save & next (a Career gap's default stint
lands on the attempt's own player). `walkAnsweringEverything` does NOT fit a Tidy Up All run: a run
passes `skipSummary`, so there is no end screen, and the last card closes the dialog.
`saveAndNext`/`skipCard` also fail on a ROW's last card: the walk writes `tidy=done` to the address
on its way to the next row, and `expectMovedFrom` then waits for an end screen that never comes.
Click `tidyFooterButton(..., { usable: true })` directly on each row's last card and prove the move
by the next row's title (or the dialog's count 0 after the last row).

**Gone state asserts:** `getByRole("status").filter({ hasText: /^Everything's tidy\.$/ })` count 0
while the button shows (paired), count 1 after; focus on
`getByRole("group", { name: "Set Selector columns", exact: true })`. Plants that red there:
blank the status text (reds at the status count); drop both the restoreRef fallback and the
park effect's `.focus()` (reds at `toBeFocused`). A wizard-side plant in `useBuildTidyAll`'s
`startTidyAll` (`if (!first)` -> `if (first)`) reds the wizard spec at the Base's title.

**No other spec locates a group that "Set Selector columns" could shadow** (scan of every
`getByRole("group", ...)`: no unnamed group, no non-exact name or regex that the new name matches).
