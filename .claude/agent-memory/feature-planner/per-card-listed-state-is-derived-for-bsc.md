---
name: per-card-listed-state-is-derived-for-bsc
description: Where "is this card listed on X" lives - eBay/MySlabs have per-card link rows with status; BSC has none and must be derived from the variant sync record + outbox; SportLots is not a listing platform
metadata:
  type: project
---

NB stores no listing mirror. Per card and owner:
- eBay: `marketplaceListingLinks` (prefix owner, platform, card; one row per condition bucket) `status` draft/live/ended.
- MySlabs: `myslabsListingLinks` (prefix owner, card; one row per raw condition or graded copy) `status` posting/live/pending/ended/sold.
- BSC (by-set sheet push): nothing per card. Only the variant's `marketplaceListingSyncs` record (lastSuccessAt, `problems[]` capped at 200 with `problemsTotal`) plus a `listingOutbox` row meaning "queued", plus NB's own for-sale count in LISTED boxes (`listsOnMarketplaces`).
- SportLots is not in `listingPlatformValidator` at all: NB never lists there.
Both link tables' schema comments said "nothing user-facing reads it"; a user-facing reader must update that contract.
Hold reasons split by `lib/collection/sync-report.ts` (NB decision vs error vs reportable).

**Why:** NEO-793 listed-on chips planning (2026-12-11) found no existing per-card query; the closest per-card read pattern is `listingDrainMyslabs.releaseMyslabsPosting`.
**Since NEO-793 the answer has one home:** `convex/cardListedOn.ts` `forCard` with the pure rule in `lib/collection/listed-on.ts` (listed/queued/off per site). Reuse it; don't re-derive. It ports the drain: BSC needs the owner's `pushesCounts` state, the `foldBscTargets` pushable conditions, and problems matched per condition (card id, or the card's own ref for a duplicate sheet row); eBay and MySlabs count only `live` as listed.

**How to apply:** plan "listed on" features on `forCard`; never infer BSC listing from a link slot alone. See [[inventory-only-drawer-ui-gates-on-surface-not-side]].
