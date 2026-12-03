---
name: patterns-neo726-player-merge
description: NEO-726 player merge — first public path that deletes a players row; delete safety rests on the derived link index; delete-by-_id slips a table-name pin
metadata:
  type: project
---

NEO-726 added `playerMerge.mergePreview` / `mergeStep` (requireAdmin first, both
pinned in publicFunctionAuthGuards.test.ts with anon + non-admin write-nothing
pins and an MLB-id-not-in-preview pin). Patterns worth reusing:

- **Delete safety = the derived index.** The finish step deletes the player only
  when `cardPlayerLinks` / `cardSecondaryPlayerLinks` hold no row for it. Those
  tables are derived ("the card wins"), so a card missing its index row keeps a
  dangling id after the delete. Any future path that deletes an entity on
  "index says nothing references it" inherits this: ask whether the index
  backfill was applied on the target deployment.
- **Name-scan pins miss `ctx.db.delete(row._id)`.** The single-writer pins grep
  for the TABLE NAME; deleting a row fetched through a sanctioned reader by its
  `_id` writes that table without naming it. Grep new modules for
  `ctx.db.delete(` on rows that came from another module's page helper.
- **Client-driven phases are not enforced server-side.** `finish` checks only
  the card/cameo indexes, not that binders/questions phases ran; skipping them
  leaves dangling ids in other users' binder rules. Acceptable when admin-only
  and readers drop missing ids; say so rather than ticket it.
- **A pin-dodge recipe in agent memory** ("never name the field") is a hygiene
  note: reword to the sanctioned helper, not the evasion.

Related: [[public-function-auth-registry]], [[patterns-public-surface-prs-skip-the-guards-file-pins]].
