---
name: patterns-parallel-from-section-and-left-out-fixtures
description: NEO-1107 fixtures for a parallel built from its own checklist section, a card left out in Match Cards, and why a build opens Card titles over the page
metadata:
  type: project
---

- **Per-card print run on a hand-made set:** only the foil x colour CSV layout (`buildProSetCsv`) reads one; "/25" in pasted text or a Seq. column is not a run. Section name is `<Subset> <Foil> <Colour>`.
- **A variation in a checklist-only sync is not flagged as one** (`2b (… Variation)` on a leaf with no marketplace cards is a plain card, no RC from #2). Put the variation in the parallel's own section instead: the build makes it a variation of the copied plain card, after the plain cards, so it is last in "Added".
- **The "next free letter" rule (`bornVariationNumbers`) is provable with no marketplace:** a section row `3, Aaron Judge (Bat Variation)` with no plain #3 in the section stays unpaired from the insert's regular #3, is built `#3b` with no parent (its row is top level, no "Show 1 variation"), and the insert's #3 is Left off. The built sentence reads the same without the rule (the counts don't change), so only the "See which cards" list and the rows prove it. A 40-line tsx script over the parser, `pairSectionWithSource` and `bornVariationNumbers` settles a fixture row before any run.
- **Leave a BSC card out by Unlink, then Remove from save list** in Match Cards. Dropping its checklist row instead asks BSC for that card one by one (unrecorded on the fake).
- **A copy whose title loses a word opens Card titles over the page** and adds ", N titles need a fix" to the built line. Keep set, insert, section and variation names short to avoid it, or press "Not now".
- **A plant's `--expect` can match the spec's own locator text.** Read the planted run's `error-context.md` and quote what the page said.

**Why:** each of these cost a red run. **How to apply:** when writing a spec about what a parallel build keeps, adds or leaves out. See [[patterns-foil-colour-checklist-spec-shape]].
