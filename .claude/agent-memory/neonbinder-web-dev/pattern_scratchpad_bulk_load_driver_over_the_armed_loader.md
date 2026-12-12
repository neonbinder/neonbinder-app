---
name: pattern_scratchpad_bulk_load_driver_over_the_armed_loader
description: Writing a scratchpad driver over bulkLoad preview/upsert for a big roster: what the loader refuses outright, how to read read-only, how decisions and resume must work
metadata:
  type: reference
---

A driver over `bulkLoad:previewPlayers` / `upsertPlayers` (NEO-792, 16k rows) learned:

- **Read with `convex run --inline-query`** (sandboxed, read-only, no identity, works on prod): page a big table by `.withIndex("by_sport_id", q => q.eq("sportId", id).gt("_creationTime", t)).take(1500)`. No new function, no 500-row `listForManagement` cap.
- **The loader aborts a whole chunk on one bad row**: a name `normalizeEntityName` folds to nothing (Georgian, Cyrillic, CJK only), a birth year outside `MIN_BIRTH_YEAR..maxBirthYear()`, career years outside `MIN_CAREER_YEAR..maxCareerYear()`. Import those bounds from `lib/players/career-years.ts`, set such rows aside up front and list them in the review.
- **A row's league resolves by NB league name or alias only** (not abbreviation): send the full name.
- **Held rows need an answer, written once the preview is read**: a held row with exactly one candidate that no other held row shares gets `{adopt: id}`; re-preview just those rows. A shared candidate gets no answer (the preview cannot see the refusal).
- **Rerun needs a new `loadStartedAt`**: the same epoch makes rows the first run created look like `created-this-run` twins. Keep a state file (epoch, next row, created ids) so a resume reuses the epoch and a rerun takes a fresh one and sends no `{create:true}`.
- **The loader does not look up a row's ALIASES against NB players**, only its name; an NB spelling that is merely one of the row's aliases still duplicates unless the NB player gets the row's name as an alias first, before the write.
- A chunk of 100 rows usually fits one call (162 calls for 16k rows); still drive `hasMore`/`nextKey`. About 33 rows/s writing on a dev deployment.
