---
name: combined-entry-links-resolve-by-any-member-id
description: A list entry that folds several rows (combined eBay orders) must answer id lookups by ANY member, not just the head — other screens link the id they know
metadata:
  type: reference
---

When the server folds several rows into one list entry (NEO-903 combined eBay orders on the Sales tab), the entry's own id is the head's, but the Pick List and other deep links (`?sorder=<id>`) carry whichever member's id they hold. Match (`holds(entry, id)`) on the head AND every member for "is this the wanted entry", the paging-until-found loop, the marked/focused entry, and the card-id gather for line names (members' lines are not on the head's `items`). Keep the member type as `Omit<Entry, "combined">` so members cannot nest. The entry-level total comes from the server (`amount`), never summed in the client.
