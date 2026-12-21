---
name: stored-union-gains-a-member-normalise-at-the-one-reader
description: When a stored Convex union (attributeTags.meaning) gets a new member but old rows stay, keep the old members in the schema and the job args, write only the new one, and give every reader one normaliser output; put the wire validator on the normalised shape
metadata:
  type: reference
---

NEO-915 pattern. Production holds rows of every kind, so: (1) the schema union keeps
the old members and ADDS the new one; (2) one pure `readXxx(stored)` turns any kind
into the shape readers want, called only where rows are read (`tagsInForce`,
`tagMeaningBeforeWrite`, a scheduled job's `oldMeaning`); (3) the wire/return
validators describe the NORMALISED shape (no `kind`), never the stored union; (4) a
scheduled job's arg keeps the full stored union so jobs queued before the deploy
still validate; (5) writers write only the new member (`storedXxx(meaning)`), and
"saving the same thing again" compares NORMALISED meanings so an old row of the same
meaning is not rewritten; (6) tests insert raw rows of each old kind with
`ctx.db.insert` (convex-test accepts them while the union has them) and call the
internal job directly with each old `oldMeaning`.
