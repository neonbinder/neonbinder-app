---
name: patterns_global_code_table_specs
description: Specs that write a deployment-wide rule table whose values cannot hold digits (staff codes) - letter-only minting by worker, twin cards for before/after, one plant with two independent breaks
metadata:
  type: reference
---

- A value that allows no digits cannot hold `ATTEMPT_TOKEN`: mint letters from the worker and the
  attempt's random number (`ownStaffCode`, `support/staff-codes.ts`).
- Before/after proof: give two cards the same text, one before the rule and one after. An inline
  edit saved with unchanged text writes nothing, so the same card cannot be retyped.
- Once the table has been written, its rows win over the starting list in `lib/`: a plant that
  edits the starting list stays green. Break a reader instead (the mutation, or the client hook).
- One `plant` can hold a break per spec; `--expect` needs only one match, so read the digest to see
  that each spec went red for its own break.
