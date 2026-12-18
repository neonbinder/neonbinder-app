---
name: index-projection-from-merged-value
description: A scalar index key projected from a field a re-read patches only when present must be computed from (fresh ?? stored) on every upsert, or a read-version catch-up never fills it
metadata:
  type: feedback
---

When a row carries a field that a re-read keeps when the read lacks it (e.g.
`marketplaceSales.shipments`: the eBay poll fetches tracking only when eBay
lists more fulfilments than NB holds), a scalar index key derived from that
field (NEO-903's shipment group key) must be recomputed on EVERY upsert from
the merged value (`fresh ?? existing`), not written only "in the same patch as
the field". Otherwise rows that already hold the field are re-read by an
`ORDER_READ_VERSION` catch-up without the field, and the key is never filled.

**Why:** the catch-up is the no-migration fill path; it only works if the
upsert writes the key regardless of what the read carried.

**How to apply:** for any derived/index-only field, check every upsert path
for "patch names X only when the read carried X" and compute from the merged
value. Also grep `returns` validators that pass a stored sub-object through
field by field (e.g. `listingSync.saleValidator.totals`): a new optional
stored key throws at runtime there ([[strict-returns-drift-is-invisible-to-typecheck]]).
A catch-up is best-effort (page cap), so readers must treat a missing key as
"no group", i.e. main's behaviour.
