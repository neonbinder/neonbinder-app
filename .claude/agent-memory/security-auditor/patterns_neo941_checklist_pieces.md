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

**Delta (fix round) — what closed it and what a resend comparator must cover.** The fix split the refusal
three ways: every held key matches the incoming section → "already arrived"; some held → start over; a held key
whose content differs → collision. Comparing content is the right shape, but check that the comparator covers
every field that distinguishes two sections under one folded key: the section's `group` (the variant type, which
is exactly what makes a heading collide) and every stored row field (teams, print runs, flags), not just
number/players/cardName. A fingerprint over a subset lets a same-heading section with the same card list in another
group read as a resend and be skipped. Also: a resend of the LAST piece whose sections all landed but whose
`finish` never ran gets "send the next one" with no next piece; the terminal step needs its own answer.
Cost of a comparator query that reads stored chunks: bounded by the caller's own upload bytes (internal, owner-
derived id), but the stored cap can equal the platform per-function read cap, and key count is unchecked before
the call; pass the incoming row counts and read chunks only for held keys whose row count already matches.

**Delta 2 — what held.** Group compared in stored form; a typed mapped-type field list (`[K in keyof StoredRow]-?`)
makes the fingerprint fail to compile when a stored field is added; the section cap runs before the per-key lookup,
and chunks are read only on a row-count match; the per-section checks were extracted into one helper both the
mutation and the pre-check call, in the same order. The resent-terminal-step finish is safe on identity because it
reuses the owner-derived open-upload lookup and the public `finish` (owner + uploading + refuse-if-ready re-checked
in its own transaction). Residual: "every key held and matching" does not bind the resend to the TAIL of the upload,
so an earlier piece resent with the terminal label finishes a short checklist. When a resend may trigger a terminal
write, also require the held sections to be the last ones stored (their ordinals end at the header's count).

**Delta 3 — tail binding.** The terminal-resend finish now requires the piece's highest held ordinal to equal the
header's arrived count less one (ordinals are contiguous because `addSections` refuses a `firstOrdinal` other than
the header's count). The count is read in an earlier query than the held keys; a concurrent append makes it stale,
but `finish` re-compares both counts in its own transaction, so the race fails closed. What it cannot bind: the
server never learns the file's total, so the most recent `next` piece resent as `last` before the true last piece
is sent still finishes short. Owner-only, own data, no exposure; the guard is the agent checking stored counts
against the source. A declared total on `first` would close it. When auditing a "finish on resend" path, ask whether
the server knows the total, not just whether the piece is the tail of what arrived.
