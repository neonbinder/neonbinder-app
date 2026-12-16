---
name: patterns-stage-an-intake-run-by-hand
description: How to stage an unfinished Add Cards box run with saved cards for a manual check, without the preprocess pipeline (no product code)
metadata:
  type: project
---

Staging an Add Cards run for a human to try (not a spec): drive the app's own
functions with `npx convex run --identity '{"subject":"<clerk id>","role":"admin"}'`
on the worktree's own deployment, plus internal functions with no identity.

- Box run: `testing:seedMyTestPlaceholderStream` (job), `collectionContainers:create`
  box + `setContainerListed false`, `intakeRuns:createIntakeRun`. The loose-photos
  and other seeds home in Main (a binder), and `setIntakeRunHome` refuses a
  binder->box move, so they cannot make a box run.
- Photos: `totalImages` must be > 0 or "Done adding photos" finalizes the job as
  failed. So use the real path: `createPlaceholderImageUploadUrl` (POST form
  fields then `file`), `confirmPlaceholderImageUpload`, then at once internal
  `placeholderPipeline:recordImageOutcome` with a fake read
  (`{side, players, team, card_number}`). Whichever lands first, the row ends
  `done`, and the later completion is ignored. Upload real bytes (a rendered
  card face): a missing object 404s non-retryably and can win the race.
- Then `manuallyPairPlaceholderImages`, poll `intakeMatches`, `pickIntakeCard`,
  `setIntakeMatchPrice`, `saveIntakeMatch` (details.grading for a slab). A box
  card saves only with a price: to get a "no price" copy, save it at $1 and then
  `collection:updateCopy` without `minPriceCents`.
- Saved tiles say "The scans aged out" (no crop was recorded): cosmetic.
- The idle sweep closes a collecting job after 30 min untouched, and the Done
  button then disappears. Stage it shortly before the person opens it.
- `saleStickers:mint` (idempotent) previews what a print will include.

Example: the NEO-831 worktree's `scratchpad/stage-add-cards-run.mjs` (it is not
kept in the repo).
