---
name: done-line-on-a-subscribed-row
description: A row from a subscribed list that must end on a done line needs held state lifted above the section's visibility gate; sr-only suffixes compute with a space before them
metadata:
  type: reference
---

A Convex mutation that removes its own row from a subscribed list unmounts the
row before (or as) the press resolves, taking the done line and focus with it.

**How to apply:** hold the pressed row (item + index) in a hook merged over the
live list (`useStuckRows` in `app/collection/final/StuckListingNotice.tsx`),
and put that hook ABOVE whatever decides the section shows at all (a count
gate would unmount the section when the last row drops). Keep the merge
component mounted while the list is empty.

Telling identical controls apart with an sr-only suffix: the accessible-name
computation puts a space before an sr-only span, so ", listing 1 of 2" reads
"Label , listing 1 of 2". Use " (listing 1 of 2)".

A refused press must keep the held row too when the list has already dropped
it, or the error and focus unmount with it. The press closure holds a stale
list, so mark the row `refused` and decide during render (drop the hold only
while the live list still has it).
