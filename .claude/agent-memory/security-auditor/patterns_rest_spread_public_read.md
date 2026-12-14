---
name: rest-spread-public-read
description: A public query returning `{a,b,...rest} = doc` with a strict returns validator throws (not leaks) when a new owner-only schema field is added; omit it explicitly
metadata:
  type: project
---

Public reads that strip fields by rest-destructuring the stored doc (e.g. the anonymous profile-by-username read drops userId and shelf switches, returns `...publicData`) rely on the hand-written `returns` validator. Convex (and convex-test, "Unexpected field") rejects extra keys, so a new owner-only schema field does not leak: it makes the public read throw for every row that has the field set (NEO-810 qrLogoUrl).

**Why:** the schema comment "never on a public read" is true only by accident; the user-visible effect is a broken public page.

**How to apply:** when a diff adds a field to a table that a public read rest-spreads, require the field in the destructured omit list plus a test that sets the field and calls the anonymous read. Grep `...publicData` / `...rest` returns in the touched module.
