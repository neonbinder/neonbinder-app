---
name: commit-lease-check-is-mandatory-when-live
description: An opt-in "caller presents its token" check does not protect a row from callers that never opt in; make the write refuse when a live holder exists
metadata:
  type: reference
---

A compare-and-set lease that only the holder's own commit presents (`if (held === undefined) return`) lets every other caller of the same writer (a refetch, the Set Builder screen) write straight through a live lease. The check has to be mandatory in the writer: read the row's holder from the index (`setUpJobs.by_leaf`), refuse an absent token while a lease is live, and refuse a present one unless it names the same leaf (bind the token to the target) and is still the row's. Generalise "held by a browser" to "the live holder's lease" so a second holder kind (the scheduled tail) passes its own.

Moving a shared predicate (`isRunActor`) into `convex/lib/` breaks source-slice tests that `indexOf` it in the old module (`publicFunctionAuthGuards.test.ts`); grep for the function name in `*.test.ts` before moving it. See [[reference_source_slice_tests_key_on_export_names]].
