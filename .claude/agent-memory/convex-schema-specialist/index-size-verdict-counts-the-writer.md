---
name: index-size-verdict-counts-the-writer
description: Deciding whether a new index trips the 100k-doc deploy check — size the table from what writes its rows (per order, per user, per card), not from the table's name; a bearer-token index on an optional field
metadata:
  type: reference
---

The non-TTY deploy refuses a new non-staged index only on a table with
>= 100,000 docs (see [[lookup-on-a-100k-table-goes-in-a-side-table]]). Answer
"is this table that big?" from its writers, not a guess:

- Grep `ctx.db.insert("<table>"` outside tests; read each writer's key
  (e.g. `marketplaceSales` = one row per (owner, platform, orderId), only
  from `recordOrderCore` plus test seeds that never run on prod).
- Rows per real-world event x events: a per-order table scales with
  sellers' real order volume; a per-card or per-player table scales with the
  reference catalogue (the dangerous ones: players, cardChecklist,
  selectorOptions).
- Never query prod to confirm; tell the coordinator the dashboard row count
  is the check if the margin is not obvious.

Bearer-token index on an optional field (`labelPurchases.by_scan_page_token`,
`marketplaceSales.by_track_page_token`): every tokenless row sits in the
index under the missing value, so the lookup must only ever be called with a
shape-checked string arg (`q.eq(field, undefined)` would match every
tokenless row). Optional for good, no backfill needed when the token is
minted lazily.
