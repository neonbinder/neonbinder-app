---
name: time-a-save-without-touching-the-spec
description: Timing click-to-"Saved" in an existing Playwright spec without editing playwright/ (scratch reporter plus Convex logs); step titles are too generic to match alone
metadata:
  type: reference
---

To time a save inside a real spec without adding a file under `playwright/`:
pass `--reporter=line,<scratch>/reporter.cjs` whose `onStepEnd` appends every
`pw:api` / `expect` step (title, startTime, duration), and record
`npx convex logs --jsonl --success` beside the run.

**Why:** reporter step titles read only "Click" and `Expect "toBeVisible"`, so
match the Confirm click as the last Click before the save's first server
function, not by name.

**How to apply:** a Click step's start includes the actionability wait (hundreds
of ms on a long dialog), and a `toBeVisible` can overshoot by its polling
interval. Compare runs on the server log (action start to the discard mutation
done), and say which clock a quoted number came from.
