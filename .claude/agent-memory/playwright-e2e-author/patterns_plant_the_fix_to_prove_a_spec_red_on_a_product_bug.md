---
name: patterns_plant_the_fix_to_prove_a_spec_red_on_a_product_bug
description: When a new spec is correctly red on a product bug, plant the one-line product fix to prove the rest of the spec (and both projects) passes; order the bug's assert last
metadata:
  type: feedback
---

A spec that asserts the correct behaviour goes red on a product bug (hard rule 1),
which leaves every line after the red unproven. Two moves:

- **Order the assert that the bug breaks as late as the feature allows**, so the
  rest of the flow is proven on the real code before it.
- **Plant the product fix** with `e2e-run.mjs plant --edit fix.json --project both`
  (no `--expect`): exit 1 "PLANT STAYED GREEN" is here the proof that the spec
  passes end to end, on desktop and mobile, once the product is fixed. The tool
  restores the file; nothing is committed. Report the fix as the product finding.
- Then still plant a BREAK of the core rule with `--expect '<regex>'` to prove the
  spec fails for the feature, and run the unplanted spec on both projects so the
  report states the real red per project.

**Why:** NEO-792's drawer still showed "It can't list until it has one." for a
teamless card (server sent a null reason, the client's default copy kept the
tail), the final assert; the fix plant showed the whole spec green on both projects.

**How to apply:** any new spec handed back red on a product bug. Note `--project both`
stops after a desktop red: run mobile on its own for the unplanted per-project result.

Related: [[a-green-suite-can-mean-the-test-stopped-testing]]
