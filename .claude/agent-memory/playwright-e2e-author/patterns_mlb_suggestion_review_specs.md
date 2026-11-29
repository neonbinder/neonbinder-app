---
name: patterns_mlb_suggestion_review_specs
description: NEO-677 Player/Team Management MLB suggestion specs — seed hop, fixtures, handles, the two product reds found, and the 1024px probe recipe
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
- **Layout probe:** a throwaway spec with `test.use({ viewport })`, boundingBox of perceivable
  locators pushed as annotations, screenshot into scratchpad; read annotations from e2e.json; `rm`.
