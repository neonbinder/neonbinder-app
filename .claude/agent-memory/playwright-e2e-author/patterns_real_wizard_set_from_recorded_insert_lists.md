---
name: patterns_real_wizard_set_from_recorded_insert_lists
description: Picking a real BSC set for a Set Up wizard Reconcile spec from the fake's recorded filter reads, and proving the step's loading skeleton with holdConvexAction on fetchRawOptions
metadata:
  type: reference
---

**A wizard Reconcile spec on a marketplace store needs a REAL set** (a hand-made set never carries
a marketplace id, R7a), brand new (no cards, a Base type) and unclaimed in SET-REGISTRY.md. Pick it
from data, not guesses: download only the `search/bulk-upload/filters` recordings (about 140 objects;
the manifest's `pathTemplate`), then list every body whose `request.body.filters` has `setName` and
`variant:["insert"]` and no `variantName`: `response.body.aggregations.variantName` is that set's
insert list. Small lists (about 10) make cheap fixtures. Also confirm the set's variant-type read
(filters with `setName`, no `variant`) and the year's sets read are recorded, then grep every
worktree's SET-REGISTRY.md and tests for the set name (a same-named hand-made fixture is not a
claim). Register the row in the same change (rule 1: fake-served, no owner approval).

**Reaching a step:** open the door ("Set up this set") from `drillToSet`, then rewrite `?step=` on
`page.url()` and `page.goto` it; the wizard renders any step whose type exists, in any order.

**Proving a load state without racing it:** `holdConvexAction(page, "setReconciliation:fetchRawOptions")`
before `signIn`, `arm()` just before the navigation that mounts the step, assert the skeleton
(group "Reconcile <Kind>", its sr-only status line, held Next, no "Syncing" heading), poll
`holding()` (the BSC read happened server-side), run axe, then `release()`.

**Rerun-safe rename on a real set:** locate the box by either name
(`/^NeonBinder set name for (<BSC name>|<prefix>[A-Za-z0-9]+)$/`), rename to `<prefix><ATTEMPT_TOKEN>`;
a sync is id-keyed and never renames an NB row, so the next run adopts it.
Related: [[reference-survey-fake-bsc-recordings-for-a-fixture]], [[patterns_hold_a_read_to_prove_a_wait_line]]
