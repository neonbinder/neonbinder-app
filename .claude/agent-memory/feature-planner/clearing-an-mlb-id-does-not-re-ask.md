---
name: clearing-an-mlb-id-does-not-re-ask
description: Removing a player's MLB id alone does not bring the MLB person back as a question; the nightly auto-adopts a lone name candidate (D8), so an undo must raise the identity question itself
metadata:
  type: project
---

The nightly roster pass (`mlbSyncWrites.applyRoster` -> `loadRosterPlayers` preview -> `planPlayerLinks`) adopts a `held` row with exactly ONE candidate as the operator's rule (D8), and adopts by name + equal birth year. So clearing `externalIds.mlbamId` from a wrongly linked player re-links him the next night whenever he is the only same-name player, or still carries the matching birth year. Only a name tie (two or more candidates, not all dated) comes back as a question on its own.

**Why:** found planning NEO-699 "Undo link" (2026-11-29). Rule 9 forbids storing a "not this person" answer, but a `playerIdentity` suggestion is a question, and `openIdentityIds` makes the nightly leave an MLB person alone while one holds (`nameTie` holds while nobody holds the id).

**How to apply:** any plan that detaches an MLB link (undo, split, repair script) raises the identity question in the same mutation, and clears the birth year the link filled. Also: `players.birthDate` has no editor writer; only MLB-derived paths write it, so it is safe to treat as "came with the MLB id". See [[reversible-auto-links-are-decisions-not-fast-path-answers]].
