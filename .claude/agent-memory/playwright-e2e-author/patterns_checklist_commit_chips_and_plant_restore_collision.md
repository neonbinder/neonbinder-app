---
name: checklist-commit-chips-and-plant-restore-collision
description: NEO-923 — no live wizard "Card titles" step (only the parallel build's dialog); pasted checklist rows are persons unless Team/Checklist-shaped; plant exit 4 when a sibling edits the planted file
metadata:
  type: feedback
---

- The checklist wizard has no "Card titles" step any more: `CardTitlesStep` renders only inside
  `ParallelTitlesDialog` (stored cards). A brief asking to assert a wizard title "preview" has
  nothing to drive; prove the commit's stored title in the card drawer instead and say so.
- A pasted checklist has no card-name column. A name cell is a person (pending player name) unless
  the parser's not-a-person shapes match (`^checklist`, `team$`, `team card$`, `TC$`, team leaders).
  So "<word> Stadium" is a pending player and STAD (needs no pending name) is never born from a
  pasted row; a row whose name cell equals its team cell is born TC by the name rule (pending
  player == pending team). Proof site: `checklist-chip-claims-born-...` row #5.
- `plant` exit 4 "changed since the plant (not by it)": another builder edited the planted file
  mid-run. Revert only your planted line by hand (keep their edit), `rm .e2e-local/plant/manifest.json`,
  then the next `run ... --push` restores the deployment (status shows "pushed, unchanged since").

**Why:** both cost a run each on NEO-923. **How to apply:** check `CardTitlesStep` callers before
promising a preview assert; check `NOT_A_PERSON_SHAPES` before designing a pasted row.
