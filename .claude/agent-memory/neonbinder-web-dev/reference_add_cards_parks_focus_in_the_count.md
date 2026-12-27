---
name: add-cards-parks-focus-in-the-count
description: Add Cards puts focus in the next card's Count after every save, so "wait while the collector types" must not read a focused Count as typing
metadata:
  type: reference
---

After a save, `RealAddCardsTab` moves focus to the next tile's Count input (`QTY_ATTR`); only an empty lane leaves it on a heading.

So anything that waits for the collector to stop typing (the NEO-976 sharing question, `intake/ScanStockPhotoAsk.tsx`) would never open in the keyboard flow if a focused field alone counted. Count it only after an `input` event in it.

A modal that opens after a save also needs a short settle (two clear looks): the card drawer closes and `focusTile` runs a frame later, and `Overlay` records the opener at mount. Put initial focus on the title, so the Enter meant for the next card presses nothing.
