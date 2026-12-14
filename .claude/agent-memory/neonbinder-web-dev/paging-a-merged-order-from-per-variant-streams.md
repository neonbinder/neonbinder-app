---
name: paging-a-merged-order-from-per-variant-streams
description: Pattern for paging a cross-variant sorted list (a box row in dealer order) without a stored sort key - per-stream positions in the cursor, a frontier for big streams, and where the read cost really goes
metadata:
  type: reference
---

Built for NEO-815 (`convex/boxPages.ts`, `lib/collection/box-order.ts`). The shape generalises to any "sorted page over copies of catalog rows".

- **One stream per variant**, each in the catalog's own order (`cardChecklist.by_selector_option_and_sort`: `sortOrder`, then `_creationTime`). Small stream (the box holds few of the variant) is read whole from `by_owner_home_set_variant`; big stream walks the catalog in batches and probes `by_owner_and_card` per card.
- **Cursor = per-stream last-consumed position**, never a global sort key. A global key breaks as soon as a number is edited (the checklist's `sortOrder` keeps the old place), because a later card can then have a smaller key than one already emitted and would be skipped. Per-stream positions cannot lose or double a card; only the merge order is approximate.
- **Merge rule:** emit a head only if its key is at or below the lowest frontier of every OTHER unfinished stream (a stream's own items are already in its order, so it must not be held back by its own frontier, or a non-monotone stream deadlocks). A big stream's frontier is the key of the last catalog card scanned, empty cards included. Scan the lowest-frontier stream first.
- **Progress guarantee:** a page that scanned its budget and emitted nothing force-emits the smallest head; a big stream whose buffer is empty resumes at its scan position (past empty cards), otherwise at its last emitted card. Without both, a sparse stream re-scans the same cards forever.
- **Group emission:** all lines of one card go out together, so the cursor never splits a card; a page may overshoot its line cap by a few.
- **Cost reality (20k+ line box, real numbers in the NEO-815 report):** the dominant read is the small streams' lines across ALL rows of the box (about 5x what the row needs), re-read every page. An index `[ownerId, homeId, slot, setId, variantId]` on copies would cut it, but a new index on a big table can block the prod deploy (see convex-large-index note), so it is a recommendation, not something to slip into a builder unit.
- Decide small vs big from the section rows (six point reads), never by reading 301 lines to find out.
- A mutation test pays off here: remove the frontier gate and the order test must go red (it did).
