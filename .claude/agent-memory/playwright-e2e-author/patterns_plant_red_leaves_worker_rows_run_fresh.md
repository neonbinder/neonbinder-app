---
name: patterns-plant-red-leaves-worker-rows-run-fresh
description: A planted red (or any mid-spec red of a self-cleaning collection spec) leaves its minted box and copies on the worker account; sibling specs reading card counts then go red. Run the batch with --fresh afterwards.
metadata:
  type: feedback
---

A self-cleaning collection spec that goes red mid-body (a planted break,
or a first-draft cleanup bug) leaves its minted box and copies on the worker
account. A planted red is not recorded as a real run, and the next run did
not clear the account: a sibling spec that reads a card's "Your copies"
("None yet...") or deltas off box counts then fails on rows it never made.

**Why:** NEO-765: two planted reds of a box spec left boxed copies of the
first Base card; `inventory-boxes-sell-take-off-sale` then failed on
"None yet. Fill in what you know below and add it." Same specs passed after
`--fresh`.

**How to apply:** after plants or a red on a writing collection spec, run the
final validation batch with `--fresh` (or `--project both`, which re-seeds
between projects but not before desktop). Read the red's ARIA snapshot for a
minted name from your own spec before suspecting the sibling.

Also: the inventory's Checklists tab reopens at the drill's top after a tab
change (the "Adding to" box is remembered, the drilled set is not), so a
cleanup that returns to it must call `drillToCollectorBase` again.
