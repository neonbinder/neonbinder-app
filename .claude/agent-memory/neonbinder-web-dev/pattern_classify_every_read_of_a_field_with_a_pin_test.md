---
name: pattern-classify-every-read-of-a-field-with-a-pin-test
description: General technique for a stored array that gains a second kind of entry: one pure filter helper at each rule read plus a text-scan pin test that fails on any unclassified read. Historical example NEO-678 (players.teamYears role manager), later reversed by NEO-738.
metadata:
  type: reference
---

When an array that many readers treat as one kind gains a second kind of entry, classify every read:
one pure filter helper applied at each RULE read; integrity readers (editors, writers, guards, sync)
keep the whole array; a pin test scans non-test source for the property, passes a line only if it
calls the helper, and otherwise requires an allowlist entry keyed on (file, trimmed code line,
count). Exact counts make stale entries fail too.

**Historical example:** NEO-678 did this for `players.teamYears` with `playingStints()` and
`lib/players/playing-stints-pin.test.ts`. NEO-738 later reversed the product rule (a manager stint
counts in every career rule), so the helper and pin were deleted. The technique stands; the example
no longer exists in the tree. Check `git log` before assuming either file is there.

**How to apply:** filter where the property is read, not only inside a callee; when a callee filters,
allowlist its callers' lines as "filtered inside" and pin the callee's source with a regex. Exempt
files another unit is rewriting by path, not by line. A generic `<T extends { role?: "manager" }>`
rejects an object type with NO `role` property (weak-type check): add the optional property to the
type. Twin-world tests (entity with the entry alone vs plus the second kind, each in a fresh
convexTest) must be mutation-checked: make the helper `filter(() => true)` and watch them go red.
Never dodge the scan by destructuring the property; that is the blind spot such a test documents.
Confirm the product rule is settled first: a pin like this is costly to unwind if the rule flips.
