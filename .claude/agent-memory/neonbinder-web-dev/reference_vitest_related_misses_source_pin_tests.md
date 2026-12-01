---
name: vitest-related-misses-source-pin-tests
description: `vitest related <module>` never runs pin tests that readFileSync the module (no import edge); grep for the file name in tests before trusting it. Probe generator output with npx tsx instead of guessing lengths.
metadata:
  type: reference
---

`npx vitest related convex/features/generateListing.ts --run` follows the import
graph only. A pin test that reads the module as text
(`readFileSync(".../features/generateListing.ts")`, e.g.
`convex/cardSecondaryPlayers.pin.test.ts`, which regex-reads the `ROW` step
table) has no import edge, so it is skipped and goes red later in the full run.

**How to apply:** after editing a module, also run
`grep -rln '<module file name>' convex lib components app src --include='*.test.*'`
and run what it finds. Related: [[source-slice-tests-key-on-export-names]].

Probing titles: to find the exact length / literal a title test needs, write a
small script in the worktree's `scratchpad/` that imports the generator by
relative path and prints `assessListingTitle(card)` (title, length, dropped,
tidyUpSteps), and run it with `npx tsx <script> '<json cards>'` from
`apps/web`. Seconds per probe, versus a vitest round trip per guess. For
component helpers that are hard to import, a temporary `console.log` in the
test plus `--silent=false --reporter=verbose` shows the values. See also
[[cut-fixtures-search-by-length]].
