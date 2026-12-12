---
name: patterns-neo800-packing-list-and-label-row-status
description: NEO-800 packing list specs — Label History row has several role=status (row line + each Copy button), the packing order seed, and a buyer context reading ?order=
metadata:
  type: project
---

- A Label History row holds more than one `role=status`: the row's own line and one per
  Copy button. `row.getByRole("status")` is a strict-mode violation; filter it by text
  (`.filter({ hasText: /^Orders saved\.$/ })`).
- `seedPackingOrder` (support/pick-list.ts) writes a SHIPPED BSC order over the reference
  2024 Topps Chrome with no box; the link to a label lives on the sale, so the per-user
  reset clears it while the `label-packing` label stays. A red without PW_FAILURE_RESET
  leaves the order linked and the next run fails its "None yet" precondition: rerun with
  `--fresh`, and run with `PW_FAILURE_RESET=1` while iterating.
- The buyer's order list has no name: scope it as the list holding "Quantity: N"
  (`getByRole("list").filter({ hasText: "Quantity: 3" })`); the rail and scan lists hold none.
- `locator.check()` on a controlled box whose onChange is a no-op throws "Clicking the
  checkbox did not change its state" at the check line: a plant's `--expect` should match
  that text, not "toBeChecked".

Related: [[patterns-e2e-run-tool-in-practice]]
