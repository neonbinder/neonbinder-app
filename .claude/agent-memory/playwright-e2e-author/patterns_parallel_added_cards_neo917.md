---
name: patterns-parallel-added-cards-neo917
description: NEO-917 — specs where a parallel build adds the marketplace's own cards ("N added that X doesn't have"), their counts, why a build can lose to the team lane, and how to get a wizard ledger saying "left off"
metadata:
  type: patterns
---

- **A BSC-linked parallel holds its source's copies PLUS what BSC alone lists.** `Cards (n)`,
  title fixes and "every row is on screen" claims all move. Pin n as copied + added, and find a
  card through `searchbox "Search cards"`: a long list opens on its LAST cards.
- **Added cards compete with the team lane.** Each added card reads its player's other cards, and
  the queued lookups write one of those about every 0.5 s. A transaction longer than that is
  replayed until its retries run out and the build reads "Failed". Read `npx convex logs --jsonl`
  attempts before blaming the machine; the cure is page size, not the spec.
- **"Waiting on <Base>" with Base fully built** = Base cards still waiting on a team lookup, not a
  hang. Against unrecorded cards the lane retries after 1 minute, then 5, then hands them over, so
  the hold lasts 6+ minutes after another spec floods the lane. Use a fresh seed, or a checklist
  that names every team.
- **Wizard ledger with "· N left off" cheaply:** 2026 Bowman football, paste the Base checklist
  fixture, keep only Chrome in Reconcile Parallels, "Build it", tidy Base: Chrome reads "2 left off".
  Tidied from the ledger, the walk can close with no "Done (Esc)" screen, so don't expect it there.
- `e2e-run --project both` stops after a red desktop pass: run `--project mobile` separately.

Related: [[patterns-foil-colour-checklist-spec-shape]].
