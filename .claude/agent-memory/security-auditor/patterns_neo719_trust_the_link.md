---
name: neo719-trust-the-link
description: Removing a secondary cross-check (BSC sheet cardNo vs NB number) leaves the slot ref as the sole key; what still guards, what now lists, how to judge the validator removal
metadata:
  type: project
---

NEO-719 dropped the planner's card-number check (bscSheetPlan) by Jason's ruling "once the set is built we should trust the link".

- What still stops a wrong card: no ref, ref shared by two NB cards (exactly-one), ref not on THIS variant's sheet (cross-set mislinks still held), duplicate/unreadable rows, price, condition.
- What now lists: two cards in one variant with swapped refs (each unique, each on sheet). That is the accepted cost; the guard was the only thing catching it. Weight of every `platformData.bsc.ref` writer went up.
- Check the module header and sibling comments for stale "never the wrong card listed" claims after a guard removal.
- Removing a field from an internalQuery return validator consumed only by `runQuery` in the same module is deploy-safe: args unchanged, value never stored or scheduled; an in-flight old action reading the missing field falls back (`?? []`) and fails closed.
- Keep a retired problem-reason literal in the schema union while stored sync records / syncReports carry it (see [[revert-narrows-input-validator]]).
