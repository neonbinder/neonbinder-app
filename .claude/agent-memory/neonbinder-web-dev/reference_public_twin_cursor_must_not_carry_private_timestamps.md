---
name: public-twin-cursor-must-not-carry-private-timestamps
description: A visitor-facing paged read that shares the owner's reader must not hand back a cursor holding a private row's _creationTime; seal it (AES-CBC keyed on an id the visitor never sees) because a fallback re-read rules out a second .paginate()
metadata:
  type: reference
---

When a public query reuses the collector's page reader (`boxPages.readBoxPage`), its cursor is whatever the reader
resumes from. If that is a private row's `_creationTime` (when the collector added a card of their own), the visitor
can read it. Fix in the shared reader with an opt-in `sealed` flag the public twin passes, never by forking the reader.

**Why not `.paginate()`:** the public twin re-reads at a smaller cap when a page is heavy, which would be a second
paginate in one function (Convex allows one). The seal is `crypto.subtle` AES-CBC, key = SHA-256 of a string made from the
box id (never in any public answer), zero IV; `crypto.subtle` works in queries and under convex-test. A cursor that does
not open reads as "start of the private lines" (a forged raw time is ignored too). The owner's own cursor stays plain.

**How to test:** page with `numItems: 2`, assert no cursor contains any line's `String(_creationTime)` or a `"c"` key, and
that small pages concatenate to the same keys as one big page. Flip the flag off once to see the test go red.
