---
name: patterns-mcp-read-back-and-edit-tools-spec
description: NEO-1115 fixture facts for set_questions paging/mustFix/rowId/rows, set_search, set_cards, card_edit, set_attributes_save and set_update_cards in one remote-MCP spec, and which plants prove each
metadata:
  type: project
---

One per-attempt custom-sport set with two one-card rows covers every filter (`mcp-set-building-clears-a-pending-name`):

- Row 1: a pasted one-row checklist with an unknown name (`playerName`, pink). Row 2: a hand-added card with no team
  (`noTeam`, pink). Two questions are enough to prove `limit: 1` (two pages, same keys and order as one call) and `rowId`.
- `leaves` also lists the variant type itself (`Insert`, `total: 0`): filter on `total`, never count the list.
- A blue question for `mustFix`, with no lookup: `card_edit` print run 25, then the row's Print run 50 through
  `set_attributes_save`. The key is `defaultPrintRun` (`printRun` is a different, derived field). The card then asks
  `printRun` (blue), and `set_update_cards` on that row both resolves it and is the change to see on the card.
- Compare `set_cards` whole before and after every preview or refusal (the server's own proof), then read the drawer
  ("Print run" spinbutton, "Toggle RC" pressed, title) for what the admin sees.

**Plants that type-check and keep the answer's flags right:** to make a preview write, leave `dryRun` alone and disable the
rollback (`if (args.dryRun && out === null) throw ...`): it reds at "a preview writes nothing". Passing `dryRun: false`
reds earlier, at the flag, and proves less. Related: [[patterns-mcp-set-up-tools-spec-shape]].

**Why:** NEO-1115, 2027-01-01. **How to apply:** any spec over the read-back or edit tools.
