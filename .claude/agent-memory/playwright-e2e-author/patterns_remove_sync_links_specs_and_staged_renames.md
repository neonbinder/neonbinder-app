---
name: patterns-remove-sync-links-specs-and-staged-renames
description: NEO-771 Remove Sync Links handles (button, dialog, notes), the button as the visible proof a link is stored (live Wikidata spec), and why a git mv in a shared worktree gets swept into a sibling's commit
metadata:
  type: project
---

Admin Players panel after NEO-771: no per-link UI at all (no "Linked …" line, no
Undo link / Take off buttons, no header Wikidata link, no "Wikidata id" field).

- Handles: button "Remove Sync Links" (exact) in the heading row, shown only
  while the player holds any link (MLB id, any NFL slot, Wikidata id); dialog
  "Remove sync links from <name>?", Cancel focused on open, confirm "Yes, remove
  them"; group "What goes with the links" lists only details (birth date, birth
  year, "<team> · S–S"), never the ids themselves; nothing to list = no group and
  "The links come off. No cards or player details change.". Note is role=status,
  focused: "Sync links removed." or "... The question about who this is appears
  below." when a who-is-this was raised (MLB id, NFL player id; an ESPN id alone
  raises none).
- **The button is the perceivable proof a link is stored.** The live Wikidata
  enrichment spec waits for it on a hand-added Hockey player (no MLB/NFL link
  possible), since the QID is no longer shown. Its absence before enrichment is
  not asserted (the live answer can beat the check).
- Plants that bite (RemoveSyncLinks.tsx): `return null` when closed, swap the two
  note texts, `stints.slice(1)` in the list, `stints.length >= 0` in hasDetails
  (ESPN-only branch). Enrichment: drop the `externalIds` patch in
  `applyEnrichmentInternal` (fresh-only spec: `plant --fresh`, 600 s wait).

**Why:** a `git mv` stages the rename in the shared index; a sibling builder's
commit in the same worktree carried my two renames (old content) in its commit.
**How to apply:** in a shared worktree rename with plain `mv` and stage both
paths only in your own `git commit -- <paths>`; or commit right after `git mv`.
