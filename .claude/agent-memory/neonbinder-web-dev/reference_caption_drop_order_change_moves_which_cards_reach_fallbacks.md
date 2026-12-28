---
name: caption-drop-order-change-moves-which-cards-reach-fallbacks
description: Changing the sticker caption's drop order changes which cards reach the over-20 fallbacks, so tests and specs that prove a fallback go red or vacuous far from the edit
metadata:
  type: reference
---

`stickerCaption.ts` runs its fallbacks only when the 2-piece floor is over 20.
Which two pieces are the floor depends on the drop order, so a reorder moves
cards into and out of the fallbacks (Dual AU, player short caption name,
number + name).

**Why:** NEO-1056 changed the order twice (name before number, then levels
before number). The first broke 34 unit tests and several E2E specs, among them
ones about caption words, short names and a sticker print that never mention the
order; the second another 37 unit tests. Grepping specs for "caption" also misses
`printed.captions.filter(c => c.includes(surname))`.

**How to apply:** keep the old rule exported beside the new one, then run both
over each spec's card inputs in a scratch `tsx` script (vary ATTEMPT_TOKEN
length, 7 to 12: "#" and name fit are token-dependent), and compare the old one
with `git show origin/main:` of the module over a generated set. The number is
now never dropped, so the floor is level + number, or number + print run. A
fallback fixture needs that floor over 20: a long level for no-run cards; for
serial-numbered cards only an unnumbered "PR N" beside a long number gets there,
because every fallback keeps "/N". "Every level + number" steps are reachable
only that way. Card names added by `addCardViaForm` stand whole in a caption,
they are not cut to a surname.
