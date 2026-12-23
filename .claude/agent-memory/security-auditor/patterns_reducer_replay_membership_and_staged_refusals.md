---
name: patterns-reducer-replay-membership-and-staged-refusals
description: Server replay of a web dialog's reducer for an agent — the reducer trusts its UI to offer only pending items; handle books that carry extra ids leak them as titles; opt-in in-transaction refusals on the LAST of several stores; all-sides "mapped" predicates vs per-slot overwrite; runtime-dependent redirect:"manual"
metadata:
  type: project
---

# Replaying a dialog reducer for an agent (NEO-941 review)

- **A UI reducer does not check membership.** `PROMOTE_*` / `ATTACH` in a
  drag-and-drop reducer take any item: the UI only ever offers pending rows.
  Once the server resolves agent handles against a "book" that holds MORE than
  pending (items already linked to saved sets, candidate lists, twin ids), the
  agent can promote/attach rows the dialog would never offer. "A no-op from
  the reducer = refusal" does not catch it, because these are not no-ops.
  Check: every item-taking action asserts the resolved item is in
  `state.pending[source]` at dispatch.
- **Placeholder items leak ids.** A book entry built as `{ value: id,
  platformValue: id }` (to give a bare id list a handle) becomes a set title
  through `defaultTitleOf(item) = item.value`, then reaches every output that
  echoes titles (`sets[].name`, store hold labels) — a marketplace id in a
  read-scope dry run. Grep the book for entries whose display value is an id.
- **Opt-in "refuse inside the transaction" flags only cover the store that
  gets them.** A confirm that runs store A (placements, additive) and then
  store B (with the unlink refusal) commits A before B refuses; the "nothing
  was written" claim and the refusal message are then false. Walk the confirm
  runner's order and check the catch reports partial progress.
- **"Mapped" as an all-sides predicate is not "no link replaced".** A write
  that refreshes a slot in place (SL primary, BSC setName slot) on a row
  mapped on one side only replaces that side's id while the all-sides check
  says "not mapped". For an agent door, refuse a pick on any side whose
  current link exists and differs, in the mutation.
- **`redirect: "manual"` is runtime-dependent** (browser: opaqueredirect,
  status 0; others may follow). Status-0 fails closed through a `!== 200`
  check, but a runtime that follows silently bypasses the per-hop host check:
  also refuse `res.redirected` or `res.url` differing from the requested URL.
- An empty allowlist checked as the FIRST line of the URL checker (before
  parse) is a clean dormant switch; re-audit the whole fetch path when the
  first host is added.

See also [[patterns-server-executor-minted-session]],
[[patterns-neo928-remote-mcp-endpoint]], [[patterns-neo211-additive-selector-sync]].

## Delta round (fix commit) — what to check on the fixes

- **"Never replace a held link" guards often cover only marketplace slots.** A
  sibling arg with REPLACE semantics (`checklistSectionKeys`: present replaces,
  `[]` clears) is a second link door. Once the agent is allowed "sections-only"
  calls on an already-mapped row, a subset of the linked keys detaches the rest.
  Check: under the agent flag, incoming keys must be a superset of the linked
  keys, in the action AND in the mutation.
- **Preflight-by-throw ("check only, always throws so the txn rolls back").**
  Verify there is no success `return` at handler depth before the throw (awk the
  handler range for 4- and 6-space-indented `return`, then confirm each hit is
  inside a closure). A paged mutation that broke out early on a write budget
  still reaches the check, which is what makes it sound.
- **A preflight has a false-negative window** (state the first committed store
  changes, or a concurrent session). The real store's in-txn refusal still
  holds, so it is safety-neutral, but the catch for that refusal must still say
  "partly saved" when the earlier store committed.
- **Server port of a browser probe loop**: check the binding drops optional
  args (wait keys) harmlessly, the runner dedupes ids, the wall-clock budget
  leaves room under the action limit for the writes that follow, and read-scope
  tools now drive outbound marketplace calls (and any inline re-auth) per call.
- **Verdict reasons carry marketplace TEXT, not ids** (observed card number,
  card name, players): not a B4 id leak, but it is marketplace-sourced text in
  agent context; a names-are-data line in the tool description covers it.

## Delta round 2 — when parity reverts a membership guard

- **"Resolve like the dialog" re-opens drags from Ready links.** A PAIR/GROUP of a
  saved set's link plus a Pending item makes a NEW item carrying an id a saved
  row holds. It is safe only because the store's match pass 1 is ONE in-order
  loop doing tier 0 (existingId) and tier 1 (id) together, and the seed puts
  saved rows first in Ready (new sets append): the saved row claims itself at
  tier 0, the new item hits "claimed" and is withheld. Reverse the order and the
  new item claims the row at tier 1 and `setPrimarySlotId` overwrites its other
  side; refuseUnlink and the unlink preflight miss it (the new id is in the
  fetch's returned ids). Ask for a real (non-dry) save test pinning the saved
  row unchanged; a dryRun test does not reach the store's match.
- **Reducer ATTACH is additive** (adds to the target, removes only from Pending):
  a Ready-link ATTACH cannot detach. Check the reducer, not the replay.
- **Replace-semantics writers doom more than the guard checks.** An add-only
  guard filtered to `link.setId === row.parentId` while the writer deletes every
  link not (that set AND wanted): links to another set slip past (stale-only
  data, but compare the two predicates).
- Probe scope widened to "every resolved handle": bounded if the book is the
  dialog's own items and the runner dedupes.
