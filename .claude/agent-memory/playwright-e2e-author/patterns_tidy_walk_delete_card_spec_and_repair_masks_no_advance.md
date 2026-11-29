---
name: patterns_tidy_walk_delete_card_spec_and_repair_masks_no_advance
description: NEO-681 Tidy Up "Delete card" spec handles, collector-owned refusal fixture, and why a "delete doesn't advance" plant stays green (the stale-id repair lands on the same card)
metadata:
  type: pattern
---

**Handles:** footer `walk.getByRole("button", { name: "Delete card", exact: true })`; armed it is
"Confirm delete" (same element, stays focused). Checklist rows behind the walk read
"Delete card <n>, <name>" / "Confirm delete card <n>…", so scope to the walk dialog AND exact.
"Directly after Back" = `back.focus()` then Tab lands on it (Back is aria-disabled on the first
card but still focusable). Refusal = `walk.getByRole("alert")` "Hold up! A collector has this card,
so it stays in the catalog." (one owner reads "A collector"). Deleted line is the walk's sr-only
`role=status` "Card #<n> deleted." (an empty status sits beside the must-fix status).

**Refusal fixture:** the worker's own account owns the card: `/collection?tab=checklists`, drill
Baseball › 2024 › Topps › set › Insert › Base with `collectorCascade`, Binder combobox "Main",
"Have #<n>", wait for status "Added #<n> to Main" (server answer). Clean up through the drawer's
"Remove #<n>, Raw, Excellent" + `confirmRemoved`. Costs ~6 s; whole spec ~22 s.

**Plant trap:** dropping `replaceCard(next)` (delete doesn't advance) STAYS GREEN on a sequential
skip-then-delete flow: the card vanishes from `cards`, the walk's stale-id repair picks the first
unpassed card, which is the same next card, also by replace. Plants that do red: push instead of
replace (`goToCard(next, cardId)`) reds at browser Back; skipping the mutation reds at the refusal
alert. Only a sitting with an earlier unpassed card (opened by pasted link) tells "advance" from
"repair".

Related: [[patterns_plant_product_breaks_in_a_head_snapshot]], [[patterns_sr_only_counts_as_visible_and_caret_proof]].
