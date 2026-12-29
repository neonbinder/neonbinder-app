---
name: nightly-clock-seam-and-shared-roster-path-limits
description: convex-test a nightly whose season comes from a clock seam - the loader refuses a stint year past the real year + 1, and one repeated source id fails a whole applyRosterRows call
metadata:
  type: reference
---

Writing a nightly roster sync on `applyRosterRows` (first met with a season read
from a test clock seam):

- The loader refuses a stint year greater than the REAL calendar year + 1, so a
  seam set further ahead fails every club with "starts in <year>; expected a
  whole year between 1800 and ..." and the run reads as `partial`.
- One source id repeated within a call throws "appears more than once in this
  call", which fails that whole team. So dedupe by id in the source read (keep the
  first row), as `lib/npb/parse.ts`, `adapters/nhlGameRosters.ts` and
  `adapters/cfl.ts` do.
