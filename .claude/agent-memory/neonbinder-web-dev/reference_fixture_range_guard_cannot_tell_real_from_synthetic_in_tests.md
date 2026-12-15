---
name: fixture-range-guard-test-ids
description: A "fixture id >= floor" seed guard passes any regex-valid id above the floor, so a test's "real id" must sit BELOW the floor; also never prettier --write a file the repo does not format
metadata:
  type: reference
---

Seed fixtures (convex/testing.ts) guard planted ids by a numeric floor (ESPN basketball ids: 9000000, real ids stop near 5.5M, teams near 132052).

- A test that wants "a real id held by the row" must use a value below the floor ("4430807", "13"). A made-up "real-looking" big number (an NBA.com franchise id like 1610612737) is above the floor, counts as a fixture, and the refusal never fires.
- A basketball/identity suggestion row needs a non-empty source name (`mlbName`), or `upsertSuggestion` answers "invalid" and the seed throws "not fit to store".
- `npx prettier --write` on convex/testing.ts rewrote ~2,000 lines: the file is not prettier-formatted at baseline. Edit by script or Edit tool only; restore from `git show HEAD:<path>` if it happens before other edits are lost (diff-and-patch of the formatted copy fails).
