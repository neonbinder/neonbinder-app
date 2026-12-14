---
name: patterns-display-name-renames-the-collector-cascade-option
description: NEO-816 a parallel's Display Name renames its option in the collector's cascade, so a cleanup drill after a red mid-Display-Name must accept either name; Pick List tag and packing-line strings
metadata:
  type: reference
---

While a parallel carries a Display Name, the inventory's collector cascade lists it by
that name ("Kanji Script"), not the full name ("Anime Kanji"). A `finally` cleanup that
drills to the parallel by the full name times out after a red between the save and the
clear, so the box and its copies stay behind. Fix: after drilling the insert,
`expect(option(full).or(option(display))).toBeVisible()`, then pick whichever is there.

Strings a spec can assert (insert "Anime", parallel "Anime Kanji", Display Name "Kanji Script"):
- Pick List (Spacious) variant tag title: `Insert parallel: Anime Kanji Script`, cleared
  `Insert parallel: Anime Kanji` (`variantTag(row, name, "Insert parallel")`).
- Buyer packing list line, set paragraph: `2024 <set> Anime Kanji Script` / `2024 <set> Anime Kanji`.
- Box tile with two copies: `..., Anime Kanji, 2 copies, for sale`.

Seeds: `seedPickOrder` over the box with a hand-made card works by card number;
`seedPackingOrder({ orderNo, held: [{ cardId, quantity }] })` takes the drawer's
`detail=` id. Put the packing order on the `label-packing` label through Label
History's Edit orders; `removeSeededOrders` deletes both sales (and the label link).
