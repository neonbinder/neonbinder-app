---
name: patterns-neo941-checklist-pieces
description: Piece-by-piece upload over start/addSections/finish; one "already received, send the next" refusal also fires on partial landing and on heading collisions, steering the agent to skip sections
metadata:
  type: project
---

NEO-941 split the MCP checklist import into `piece: first|next|last`, each piece running the panel's
`start` / `addSections` / `finish` mutations from one action. What held: the open upload is found by
`createdByUserId === caller && sourceKind === "agentText"` (no cross-admin or browser append), `addSections`
re-checks owner + status + `firstOrdinal` + section key inside its transaction, `start`/`finish` carry
`refuseIfReady`, totals (sections, rows, bytes via the planner's all-flags upper bound) are pre-checked.

The trap: a piece can span several `addSections` transactions, so it can half-land (action dies between
batches, or a later batch trips a per-section check the pre-check does not repeat). A resend then hits the
"section already arrived ... if this piece was already saved, send the next one" refusal, the same message
a heading collision across pieces gets (a whole paste renames the second; pieces cannot). Following the
message skips real sections, and `finish` passes because it only compares the header's own counts.

**How to apply:** for any client-sequenced multi-call write keyed by name, the "already saved, move on"
answer is only safe when every key of the resend is held; any partial overlap must say "start over".
Also check registry pins hit the new arg (see [[patterns-neo495-scoped-capped-list]]).
