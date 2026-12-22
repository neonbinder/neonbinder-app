---
name: box-delete-is-optimistic-wait-for-off-the-shelf
description: deleteOpenBox/deleteBoxNamed return on the optimistic removal; a passing spec that ends there can leave its box behind. Wait for "<box> is off the shelf."
metadata:
  type: pattern
---

`deleteOpenBox` returns once the confirm has closed and `deleteBoxNamed` once the box has
left the list. Both follow `removeContainer`'s optimistic update, which runs as the write is
SENT, not when the server answers. A spec whose last act is the delete closes its page
straight away, and the box can stay: seen once (NEO-931), an empty `Price<token>` box on the
shelf after a run that passed.

**Why:** the leftover shows in no result; only the shelf (or the deployment's containers) has it.
**How to apply:** after a delete that ends a spec, wait for the status line
`<box> is off the shelf.`, which is said after the server answers.

Related: [[patterns_collection_optimistic_writes_wait_for_the_notice]]

A drawn line hidden from assistive tech (`aria-hidden`) beside an sr-only live region reads as
two `getByText` matches: prove the drawn one by its box (between two named neighbours) and the
heard one by its 1x1 box. See `expectDropRefused` in `add-cards-top-level-tab.spec.ts`.
