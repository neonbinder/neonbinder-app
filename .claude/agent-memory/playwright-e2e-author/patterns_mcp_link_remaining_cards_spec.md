---
name: patterns-mcp-link-remaining-cards-spec
description: NEO-1176 set_build linkRemaining over the remote MCP - how to get a linked list beside an unlinked one on a real BSC set with no fault and no delete, refusal order, tag title, plants
metadata:
  type: project
---

**Fixture, no fault and no delete:** on a brand-new real set with a Base and one BSC parallel, store the parallel
(`set_reconcile_save` with `accept: true`, its options read `kind: "store"`), then add ONE card by hand to the parallel in
the Set Builder BEFORE `set_build`. A plain build skips a row that holds cards, so it builds the Base only
(`created: 1`), all linked, and the hand-added card stays unlinked. `set_build { linkRemaining: true }` then links it
and adds the parallel's missing cards; the Base runs again too.

- **Refusal order:** fetch still running, nothing left to link, a failed or parked row ("1 still needs you."), then
  "Run set_fetch first ...". The fetch sentence shows only on a finished run with something left to link. Never open the
  wizard after the build: opening it asks the marketplaces, which counts as the fetch.
- **An autograph set holds the parallel** (AU with no format is pink): save the Base's `autographFormat` first.
- **BSC tag in the card list:** its title is `BSC source: <row>` once the row has a BSC list of its own, and
  "Listable on BuySportsCards" otherwise: match `/^(Listable on BuySportsCards|BSC source: .+)$/`. The list draws only the
  rows in view (10 of 11 tags counted), so read the heading `Cards (N)` for the count and search one number for its tag.
- A list nobody has recorded fails its first build ("BSC answered with an error"): with the recorder on, that run records
  it and the next fresh run passes. Stop the recorder before the last runs, to prove the recordings are enough.

**Plants:** `fetchSettledSinceBuilt` always true; `mode = "addNew"` without `linkMode` (the card is replaced, not
linked); the attach skipped; a Base card's `platformData` emptied in the same step. `seed` before each: fresh-only.

**Why:** NEO-1115, 2027-01-02. **How to apply:** any spec over linking a built set. Related:
[[set-up-wizard-link-mode-fixture]], [[patterns-mcp-set-up-tools-spec-shape]].
