---
name: patterns_mlb_suggestion_review_specs
description: NEO-677 Player/Team Management MLB suggestion specs — seed hops (suggestion + NEO-676 fields), fixtures, handles, the in-spec 1024px check, why league chips live elsewhere
metadata:
  type: reference
---

- **Seed:** `seedMlbSuggestion(page, {...})` (`support/mlb-suggestions.ts`) opens a second page on
  `/testing/seed-mlb-suggestion?suggestion=<JSON>` (calls `api.testing.seedMyTestMlbSuggestion`).
  Targets are found by exact name (player name / team full name), exactly one row deployment-wide,
  so mint every name from `ATTEMPT_TOKEN`. The open admin page picks the row up live (subscribed).
- **Fixtures:** everything in `customSport(env)` (`drillToCustom(page, { sport })`, then the Players
  link): no lookup, re-runs on one seed. Teams via `createTeamInCareerEditor`. Suggestions and their
  approve paths are sport-agnostic, so a custom sport works. Mint an mlbamId per attempt (hash of the
  token, >= 900000) or "A new player" fails on a re-run ("Another player already holds this MLB id").
- **Handles:** toggle `/^Needs review \(\d[\d,]*\+?\)$/` + aria-pressed; review rows
  `main > listitem > button {name: full name, exact}` with the kinds as accessible description;
  blocks `group "MLB suggestion: name|new name|parent club|which player for X"` (identity is a
  fieldset+legend, still role group). Identity radios: the painted radio covers the input, so
  `.check()` times out on "intercepts pointer events": click the choice TEXT, assert `toBeChecked`.
- **Never assert counts** (all accounts admin; a red run leaves its suggestions pending).
- **Review mode is component state:** a goto resets it; a same-route Link/Back does not. The toggle
  vanishes at count 0, so leave review mode while one of your own rows is still pending.
- **Product reds found (2026-11-28):** (1) TeamDetail's draft ("Also known as", Active to) seeds only
  on selection, so after "Keep ours"/"Add the new name" the box shows stale values (a later Save would
  drop the alias / reopen the era). (2) Parent club Link pushes `?team=<parent>`; Back restores the
  child URL but the screen stays on the parent (followed-param guard). Validate the tail past a red
  with a fix plant + `--expect` on the next known red.
- **NEO-676 fields:** `seedMlbFields(page, {player|team|league})` BEFORE the suggestion that reads them
  (one player per call). Birth date line `Birth date: May 4, 1994` is a focusable <p> (focus parks
  there after `Use YEAR`); block result lines sit OUTSIDE the group (group goes to count 0, the line
  takes focus: `getByText(..., {exact}).toBeFocused()`). holderOutsideSport: seed the holder's
  mlbamId via seedMlbFields, then the identity row; Link adds Baseball (`Remove sport Baseball`).
  Both 2026-11-28 product reds are fixed (asserts unchanged went green).
- **League "Class by year" does not fit these specs:** a league created by hand is looked up on
  Wikidata even in a custom sport (class-only search), so it needs a `recordedNoMatchName` (fresh-only).
  Home for it: the league-management spec.
- **1024 filter row:** in-spec under `if (!isMobile)`: `setViewportSize`, `expect.poll` a boundingBox
  predicate (control's middle within the Filter box's height), restore the viewport (house precedent:
  demo-pick-list-condensed-rows). Plant `min-w-[13rem]` on the counter turns it red.
- **Layout probe:** a throwaway spec with `test.use({ viewport })`, boundingBox of perceivable
  locators pushed as annotations, screenshot into scratchpad; read annotations from e2e.json; `rm`.
