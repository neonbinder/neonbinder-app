---
name: ebay-drain-plans-match-targets-by-identity
description: The eBay drain pairs plans with fold targets by object identity, so replacing plan.target (e.g. to cap a quantity) silently breaks `p.target === t` checks
metadata:
  type: reference
---

`listingDrainEbay.syncEbayVariant` matches `plans` against the fold-derived
`overstocked` list with `p.target === t`. Copying a target onto a plan
(`plan.target = { ...plan.target, quantity }`) makes that plan invisible to
those checks.

**Why:** harmless only for plans whose target can never be in the filtered
list (a raising plan is never overstocked); any other rewrite would send a
reduction twice or skip a ledger step.

**How to apply:** before rewriting a plan's target, grep for `.target ===`
and confirm the plan cannot be in the compared list. A flag's first-seen time
also depends on clear and set never both hitting one link in a run: check the
withdraw list and the ready list are disjoint.
