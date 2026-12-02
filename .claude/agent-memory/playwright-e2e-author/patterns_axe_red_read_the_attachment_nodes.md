---
name: patterns-axe-red-read-the-attachment-nodes
description: An expectAccessible red prints only "first: <selector>"; the run's e2e.json carries the sanitised axe attachment (base64) with every node's target and failureSummary, which names the real cause (e.g. a field squeezed to 12px)
metadata:
  type: feedback
---

The digest of an axe red shows one line per rule and only the first node's
selector, often an `mb-field-<useId>` class that names nothing. The full
answer is in the run's own report:

- `.e2e-local/runs/<run>/e2e.json` (or `e2e-mobile.json`): walk
  `suites[].specs[].tests[].results[].attachments[]`, pick the one named
  `axe <label> (<project>)`, base64-decode `body`, then read
  `modes.light|dark.violations[].nodes[]` (`target`, `failureSummary`). Node
  HTML is stripped on purpose; target + summary is enough.
- `target-size` with "partially obscured (smallest space is 12px by 42px)" on
  two inputs means a layout squeeze, not a small control: look at the
  screenshot for overlapping labels. NEO-678: a new `auto` grid column (a
  "Manager" checkbox) in a ~440px desktop detail column crushed the two `1fr`
  year fields to ~12px once a team chip was held; the phone layout (2 columns)
  was fine, so only desktop went red.

**Why:** the first-node selector alone led nowhere; the summary named the cause
in one read.
**How to apply:** any axe red: decode the attachment before forming a theory,
then report the layout gap as a product finding (never scope the check away).
To validate the rest of the flow past it, see
[[patterns-plant-the-missing-fix-to-validate-past-a-product-red]] (a plant that
removes the red step works too, when the fix is not yours to guess).
