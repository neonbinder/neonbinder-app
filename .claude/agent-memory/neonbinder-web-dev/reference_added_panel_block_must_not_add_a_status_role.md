---
name: added-panel-block-must-not-add-a-status-role
description: a shared block dropped into Player/Team detail panels must not mount a permanent role=status; existing tests and specs find the panel's one status by role
metadata:
  type: reference
---

PlayerManagement / TeamManagement detail panels each carry ONE `role="status"` (the "Saved <name>." line) that tests find with `getByRole("status")` (TeamManagement.test: `within(panel).getByRole("status", {name: ""})`). A new block with its own always-mounted live region makes that ambiguous and fails existing tests (and Playwright strict mode). Mount the block's status only once it has a result.

Also: a block that may render nothing inside a `space-y-*` panel root needs `className="contents"` while empty, or the empty root still takes a gap slot. And a row whose accessible name is its content (no `aria-label`) must keep any aria-describedby target OUTSIDE the button; a row with `aria-label` (team rows) may keep it inside.
