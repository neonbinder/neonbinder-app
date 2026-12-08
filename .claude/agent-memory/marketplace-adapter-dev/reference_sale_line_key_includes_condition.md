---
name: sale-line-key-includes-condition
description: marketplaceSales line key is platformCardId|condition|sku, so rewriting a stored condition at apply makes the next re-record append a duplicate unapplied line unless the re-record reuses the stored one
metadata:
  type: reference
---

`saleItemKey` (lib/pickLines) matches a re-read line to a stored one on
`platformCardId|condition|sellerSku`, and the Pick List line id hashes it. If an
apply later replaces `condition` (a MySlabs raw code A holds Mint and Near Mint,
so the lowered copy's own condition is the truthful word), the next
`recordOrderCore` for the same order builds a fresh line with the old
provisional condition, finds no match, and keeps both: a duplicate UNAPPLIED
line that a later apply would lower again.

**How to apply:** the record step reads the stored line for the slab/order first
and passes ITS condition into the projected order (`recordMyslabsSlab`); only the
first record uses the provisional word. Pin it with a re-read-after-apply test
(check twice, then poll: one line, one lowering).

Also: the fake MySlabs sold list rejects `created_date_*` sorts (400); the sold
list takes `completion_date_*` or price, and a sale awaiting payment has no date
and sorts last under `completion_date_desc`, so a "stop at the first payment older
than the cursor" read never sees pending slabs: they are the webhook's and the
stored-pending re-check's.
