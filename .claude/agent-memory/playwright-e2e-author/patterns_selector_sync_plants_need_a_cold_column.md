---
name: patterns-selector-sync-plants-need-a-cold-column
description: Plants on the Set Builder sync path (ensureSelectorOptions, BSC token read, paused notice) only go red on a spec whose column is cold on this seed; which specs cover which branch; reading convex logs on macOS
metadata:
  type: feedback
---

Plants on the Set Builder sync path stay green on many specs that look like they cover it (NEO-780 regression proof, 2026-12-10).

- **A plant on the sync path needs a cold column.** `ensureSelectorOptions` returns `already_populated` before any actor or token fork. A spec that drills warm columns (sets-resync-already-loaded) never reaches the fork. A hand-made path (column-sync-failed-shows-only-the-error) short-circuits on "no marketplace ids" before it too.
- **A forced Sync whose answer the spec does not need stays green.** set-rename-survives-resync-and-suggests-bsc-name passed on a reused seed while its forced Sync Sets failed ("BuySportsCards could not be reached" in the Convex log). On a fresh seed, run `seed` first and then the plant with `--expect` (never `plant --fresh`, which seeds and runs setup with the plant in), and its first cold drill goes red.
- **Cold BSC drills that go red when the caller's token read breaks:** known-brand-files-set-and-operator-move-sticks (Baseball 1990 Sets) and brand-via-all-brands-narrows-sportlots (Hockey Years).
- **The paused sync notice** ("SportLots is on pause: nothing from SportLots was asked for or changed.") is asserted by custom-entry-survives-resync, which forces Sync Sports. sportlots-paused-shows-notice reads the pause config strip, so it never sees the sync notice.
- **Owner vs caller with the same user id cannot be told apart** while SportLots is paused. The owner run only drops SportLots and the waitKey. To prove a spec reaches the fork, plant an owner id that has no BSC sign-in.
- **Proving a plant reached the code:** macOS has no `timeout`. Use `perl -e 'alarm 45; exec @ARGV' npx convex logs --history 3000 --success --jsonl > file`, then filter by function name and time.

**Why:** a green plant here usually means the column was warm, not that the branch is unprotected. **How to apply:** pick the covering spec by where its column is cold, and confirm from the Convex log that the planted branch ran. Related: [[patterns_e2e_run_tool_in_practice]], [[reference_planted_break_on_convex_code]].
