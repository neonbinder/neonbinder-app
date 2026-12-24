---
name: patterns-neo941-checklist-pieces-spec-and-plants
description: NEO-941 MCP checklist import in pieces — what each refusal says, where each plant goes red, and picking --expect from the FIRST assertion a plant reaches
metadata:
  type: reference
---

The MCP spec `mcp-set-setup-from-checklist-text-to-build` sends its checklist as `first` (2 sections)
then `last` (4 sections), each piece over four lines (see the tiny-piece parse memory).

- A headless `last` (a piece minus its first heading) is refused with
  "N card lines in this piece sit under no section heading" (singular for 1). A resent piece as
  `next` is refused "Section \"X\" already arrived in an earlier piece." A `next` after the last is
  refused by the import's early "already has a checklist" check, not by "no open upload".
- `set_setup`: while open, `checklistUpload {sectionCount, cardCount}` and no `checklistSourceKind`
  / `checklistSectionCount`; once stored, the two counts and no `checklistUpload`.

- A `next` with nothing open: "No checklist upload of yours is open" (the stored-checklist check
  runs first, so only before any `first`). A headless piece's PREVIEW is `ok: true`,
  `preview.canSave: false`, `problem` "...under no section heading", plus `received`.
- **Proving `first` starts over needs a grown upload first.** `ownAgentUploadForSet` returns the
  OLDEST open upload, so with `start` planted not to retire, a resend of piece one right after
  piece one still reads piece one's counts (green). Land a `next` piece (STARS + GOLD) first, then
  resend `first` and assert piece one's counts: the no-retire plant goes red there.

**Plants:** dropping `savePiece`'s duplicate check still refuses the resend, one layer down
(`addSections`: "Two sections are named “X”"), so the spec goes red on the message, not on a
doubled count. Making `last` skip `finish` goes red at the FIRST assertion that needs a stored
checklist: the whole-text second import now succeeds. An `--expect` aimed at the later set_setup
read reported "RED (--expect not matched)". **How to apply:** choose `--expect` from the first
assertion downstream of the plant, not the one you think of as "the" proof.
