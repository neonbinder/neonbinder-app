---
name: review-pane-kind-must-stay-sticky
description: An admin review pane that picks its component by the open item's kind must not re-derive the kind from the filtered list — a decided item leaves the Waiting list and the pane remounts, losing its outcome line
metadata:
  type: reference
---

On /admin/card-requests the review pane (`?open=<id>`) chooses RequestReview or
PhotoReview (NEO-381) by the item's kind. The list (`collectionRequests.queue`
by status) names the kind only while the item is in it; a deep link to another
chip's item, or the list still loading, needs a probe (`catalogPhotos.review`,
which answers null for a card or set request).

Trap: approving or declining drops the item out of the Waiting list on the
next render, so a kind read live from the list goes undefined, the pane shows
"Loading…" and the review remounts — its `done` status line and "Back to the
list" button vanish. Hold the kind in state once known (`CatalogReview` in
page.tsx, keyed by the id) and skip the probe after that.

**How to apply:** any pane that dispatches on a property of a row in a
filtered, reactive list: capture the property at open, keyed by the id.
Related: [[reference_count_gated_row_tears_out_its_own_dialog]].
