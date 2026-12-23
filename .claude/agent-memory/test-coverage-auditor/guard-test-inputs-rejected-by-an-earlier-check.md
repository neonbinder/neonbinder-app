---
name: guard-test-inputs-rejected-by-an-earlier-check
description: A "row outside your set/owner" test whose inputs are the wrong level or type never reaches the ownership comparison
metadata:
  type: project
---

A scope guard of the form "right kind of row AND in the caller's set" was tested
with a set row, another set row and a junk string. All three fail the kind check,
so deleting the set comparison left the test green (NEO-946).

**Why:** the test name claims the scope rule; only the type rule runs.

**How to apply:** for each guard clause, ask for one input that passes every
earlier clause and fails only that one (e.g. a card-bearing row of another set).
Related: [[inner-guard-covered-only-through-outer-guard]].
