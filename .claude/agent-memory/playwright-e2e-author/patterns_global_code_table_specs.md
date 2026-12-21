---
name: patterns_global_code_table_specs
description: Specs that write a deployment-wide rule table whose values cannot hold digits (card tags) - letter-only minting by worker, twin cards for before/after, never use a built-in value as the "unknown" example, plant a reader
metadata:
  type: reference
---

- Only capitals come off a name, so a tag cannot hold `ATTEMPT_TOKEN`: mint letters from the worker
  and the attempt's random number (`ownTag`, `support/tags.ts`).
- Before/after proof: give two cards the same text, one before the rule and one after. An inline
  edit saved with unchanged text writes nothing, so the same card cannot be retyped.
- Built-in values always listed by the reader mean the list is never empty: do not wait for or
  assert an empty state, and do not assert a count.
- When a value becomes built in, specs whose "unknown" example carries it go stale without naming
  it: survey the recorded marketplace data for the value, then check the specs on those sets
  ([[reference-survey-fake-bsc-recordings-for-a-fixture]]).
- Plant a break in a reader (the mutation, or the client hook), not in the starting list.
- One `plant` can hold a break per spec; `--expect` needs only one match, so read the digest to see
  that each spec went red for its own break.
