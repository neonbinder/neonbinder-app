---
name: fake-built-from-spec-gets-error-shapes-wrong
description: A fake built from a marketplace's API spec answers refusals in the spec's shape, not the real one's; probe the real API with bad bodies before trusting any fake error body
metadata:
  type: reference
---

MySlabs' spec says a missing field is `{"error": "The field 'x' is required"}`; the real API answers Django REST framework's `{field: ["This field is required."]}`. The fake passed every test because the tests pinned the fake's own shape, and NB's `myslabsErrorDetail` had been written to read both.

**How to apply:** when a fake is built from a spec, mark each error body "from spec" in CONTRACT.md until a probe with deliberately bad bodies (omit each required field, bad enum, out-of-range, null) confirms it. Pin one assertion per probed case with the exact body. A real 500 on an over-long field comes after every validation (a DB length failure), so model it last. Real enum lists differ from the spec's (a card grader `OTHER`, no `REDEMPTION`), and the refusal message prints them in the real order, so keep the constant in that order.
