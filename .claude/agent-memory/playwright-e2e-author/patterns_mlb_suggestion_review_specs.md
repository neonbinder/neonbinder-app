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
- **Review mode is in the URL (round 5, `?review=1`, written with replace):** a refresh or pasted link
  keeps it; the toggle vanishes at count 0 (param dropped), so leave review mode while one of your own
  rows is still pending. One refresh assert is enough (teams spec); after `page.reload()` the first
  assert takes LAUNCH_GATE (cold load, R4).
- **Round 5-6 copy:** blocks are "Ours: …" / "MLB: …" `<p>`s (a bold label span + text), so
  `group.getByText("Ours: X", { exact: true })` matches the line. The block's result line and its
  role=alert refusal sit OUTSIDE the group (siblings); filter the alert by its words. A team rename
  with no Active from is refused server-side; fill "Active from" on Team Management's own form and Save.
  Identity reasons (idHeldTwice: both players hold the id via seedMlbFields; holdsOtherId: target holds
  another id, row id held by nobody) render like nameTie; only holderOutsideSport differs.
- **Geometry checks** (note under the question, phone fit): `expect.poll` over boundingBox predicates,
  `scrollIntoViewIfNeeded` first for viewport fit.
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
- **Undo link (NEO-699/701, `admin-players-mlb-undo-link`):** what a link writes is seeded with
  `seedMlbFields` (player birthDate/birthYear/mlbamId; `team: { name, mlbamId }` with no parentClubs);
  the undo takes back only a playing `{S,S}` stint (S = current UTC year) on a team holding an MLB id.
  The re-asked "Who is" offers players answering to the name **in baseball** (falls back to the home
  sport only when no Baseball exists), and alias rows are indexed per sport the player plays: a
  custom-sport alias holder is offered only after "Add sport" -> "Add sport Baseball", added BEFORE the
  alias Save. Radio detail (born, stints `<team> <from>–<to>`) is `aria-describedby`:
  `toHaveAccessibleDescription`. `syntheticMlbamId(token)` in `support/mlb-suggestions.ts` mints ids.
  Client and server change together here: a sibling builder's uncommitted `convex/` edit makes the
  live Vite client send args the deployment rejects (the dialog shows "Could not undo the link."):
  rerun with `--push` once the tree is still.
- **NEO-678 manager / draft questions:** `seedMlbSuggestion` takes `source: "manager"|"draft"` (manager
  needs `rosterTeamName`, draft none). Career history rows are links named `<club> · S–S[ · Manager]`
  with Remove `Remove <club> S [manager ]stint`; a player-manager fixture (playing stint on the club
  via `addCareerStint` + Save, then the manager link) proves the stints are not merged (count 2). The
  draft side's "no stint" is only provable by count against a pre-existing stint; plant the seed's
  `source` passthrough (drop draft) to prove the draft asserts bite. Don't plant a component a sibling
  builder is editing (the plant's byte-exact restore would fight their edit).
- **NEO-678 follow-ups (candidate "· Manager", playing-rule consumer):** an identity question stops
  holding once its target holds the MLB id (`holdsLive`), so a second Link to the same MLB person is
  impossible: a manager Link always writes exactly one `{S,S}` stint (tenure 0) and can never outlast a
  longer playing stint. The spine-label consumer proof is therefore the career CHIPS (managed club =
  no chip), not the default colour; plant `playingStints` -> `[...(stints ?? [])]` turns the chip
  `toHaveCount(0)` red. To see a candidate's "· Manager" line, seed one more question on the linked
  manager with a NEW id + `reason: "holdsOtherId"` and Dismiss it; after a link that carried
  `mlbBirthDate`, his radio is named `<name>, born YYYY (this player)` and its description starts
  "Born <date>". The aria-hidden `dt` ("Manager"/"Draft"/"Season") is `group.getByText(x, {exact})`.

**Seeded rows are filtered by the live predicate (NEO-771).** The list only shows a suggestion `suggestionStillHolds` says still holds. A `playerIdentity` row with reason `holdsOtherId` stands only while the target holds a *different* id in that slot (and nobody holds the asked one): seed the target's own id first (`seedFootballLinks` in `support/football-suggestions.ts` for gsis; the MLB field seed for mlbam), else the row is silently absent and the review-row click times out. Seed hops for football: `seedFootballSuggestion`, `seedFootballLinks`, ids from `syntheticGsisId`.

**Review mode depends on the deployment's whole count (NEO-822).** `useMlbReview` drops `?review=1` the moment the pending count hits zero. On your own deployment your last answer empties it (toggle off, list back to master rows named `<name> <sport>`), on CI other workers' rows keep it on. A spec that answers its last question and then needs the review list again must re-arm: `expect(toggle).toBeVisible()`, then click only if `aria-pressed` is not `"true"`, then assert pressed. A `reviewRow(name).toHaveCount(0)` after that answer is vacuous on a lone deployment (the master row's name carries the sport).

**Proving a hidden sync link is held:** links have no UI, so prove one through Remove Sync Links' re-ask. It raises one "Who is this?" per id held (CFBD athlete ids are many-valued since NEO-822), every one in the player's OWN name, so the groups read alike: count them, scoped to the attempt's player name (`toHaveCount(n)`), and dismiss with `.first()` in a bounded loop. Plant the approve's link condition back to "only when nothing held" to see the count drop.
