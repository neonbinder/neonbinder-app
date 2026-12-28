---
name: new-field-with-legacy-fallback-vacuous
description: A new stored field with a fallback for old rows — tests run "with" and "without" the field, but identical fixtures let the fallback pass both
metadata:
  type: project
---

A diff adds a stored field (e.g. a list of photo tokens) plus a fallback for rows written before it (compare a content hash), and parameterises the test over "row has it" / "row predates it". If the fixture's content is identical, the fallback satisfies both variants, so never writing the field or deleting its branch stays green (seen NEO-982).

**How to apply:** ask for a fixture where the two comparisons disagree (same photos, different price or title) and an assert that the field was recorded. See [[reread-proof-needs-a-changed-read]].
