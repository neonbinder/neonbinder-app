---
name: patterns-neo800-packing-list-and-label-row-status
description: NEO-800 packing list specs — row statuses, packing seed, taken-row click (mouse at the box), self-cleaning finally, second label via label-scans-empty, both projects without a reseed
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

- A taken row (`aria-disabled="true"` checkbox in OrderPicker): Playwright refuses `click()` on the
  box AND on the text of its label (it inherits the control's disabled state: "element is not
  enabled"). Prove "a click leaves it unchecked" with `page.mouse.click` at the box's
  `boundingBox()` centre, plus `focus()` + Space; assert `toBeDisabled()`,
  `toHaveAccessibleDescription("On <name>’s label")` (curly apostrophe).
- A second label to show a taken row: add `label-scans-empty` to the sign-in's `sites=` ("Scan
  Fixture Empty Buyer", idempotent). The Print Shipping picker is gated on a return address (or a
  display name) as well as the EasyPost key, so the main worker account never reaches it
  without a profile write.
- Locally the failure reset is off, and turning it on may be refused when someone else is using
  the deployment. The spec is the label's sole writer, so a `finally` (flag set at the body's last
  line) reloads Label History, unticks every ticked box and saves: one red at "None yet" cleans a
  leftover, and the next run is green. Leftovers go to annotations, never thrown.
- `--project both` re-seeds before mobile. When a reseed is off-limits, run `--project desktop`
  and `--project mobile` one after the other (the mobile worker needs no setup of its own).

Related: [[patterns-e2e-run-tool-in-practice]] [[patterns_aria_disabled_refusal_by_keyboard]]
