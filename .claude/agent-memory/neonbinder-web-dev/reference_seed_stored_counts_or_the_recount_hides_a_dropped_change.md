---
name: seed-stored-counts-or-the-recount-hides-a-dropped-change
description: A test of collection tally/container counts passes with a CountChange dropped unless the count rows are seeded first; absent counts are recounted from the rows
metadata:
  type: reference
---

`applyCopyChanges` moves a kept number by the changes it is given, but when the
number is ABSENT (no `count` on a container, no `tally` on Main) it recounts
from the rows. A fresh convex-test fixture has neither, so a write that forgets
to describe one of its lines still ends with correct numbers.

**How to apply:** before the write under test, patch each home with
`count: { copies: 0, lines: 0 }` and insert Main with a zero `tally` plus
`tallyScope: "collection"`. Then plant the dropped change once and see red.
The `card_added` capture and the `listingOutbox` rows are not recounted, so
they pin the change list on their own.
