---
name: publish-generic-error-is-card-or-outage
description: eBay's publish 500/25001 is both "this one offer" and "eBay down"; only a landed publish tells them apart, and recovery must be ordered before that call
metadata:
  type: reference
---

A generic marketplace server error on a per-item call (eBay publish 500 with
25001, "A system error has occurred") does not say whether the item or the
platform is at fault. The id cannot decide it.

**How to apply:** hold the one item (keep its outbox row), and read "platform
down" only from several failures with nothing landed. If a repair step
(delete and remake) can fix the item, run it before that verdict, or several
broken items together read as an outage; bound it so a real outage deletes
only a few. A delete answered 5xx or timing out may have happened: drop the
stored offer id and let the SKU adoption path find it again.

Related: [[ebay-media-500-is-ambiguous]].
