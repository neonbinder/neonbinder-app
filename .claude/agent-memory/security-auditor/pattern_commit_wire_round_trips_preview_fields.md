---
name: commit-wire-round-trips-preview-fields
description: commitCardChecklist (admin action) takes back the preview fields the browser got from fetchCardChecklist; numeric fields on it are only v.number() unless bounded at the commit boundary
metadata:
  type: reference
---

The checklist sync previews cards to the browser and the browser sends the same shape back to `commitCardChecklist` (`commitCardValidator` = `previewCardFields` + review fields). That is the trust boundary: parser/adapter bounds (e.g. `MAX_BSC_PRINT_RUN`) do not survive the round trip, and Convex `v.number()` admits negatives, fractions, NaN and Infinity. `updateCard` and `checkPublishedChecklist` bound their numbers; the commit path historically does not (`printRun` included).

**Why:** a new numeric card field on the commit wire is stored as sent and can reach a listing title on a marketplace.
**How to apply:** for any new numeric field in `previewCardFields`, check for a bound/guard where the commit action maps `cards` into chunk rows, not only in the parser and `updateCard`.

Related: name parsers run after `cleanseExternalName`, which collapses whitespace; a regex with a leading `\s+` or adjacent `\s*:?\s*` is quadratic on raw whitespace runs, so it is only safe while every caller cleanses first. Prefer a single `\s` anchor and `\s*(?::\s*)?`.

Fix shape that held (NEO-714 `unnumberedPrintRun`): one exported predicate (`isUnnumberedPrintRun`) used at every door: the parser, `updateCard` (throw), the commit action's chunk mapping (drop, not throw, so one bad card does not refuse the sync), and the stored-checklist row facts read by the parallel build (re-checked, since stored rows are another round trip). Grep the field's `v.number()` validators and confirm each public one is either a read-only query arg or passes the predicate before a write.
