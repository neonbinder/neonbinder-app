---
name: patterns-price-sticker-batch-specs
description: NEO-831 price sticker batch print specs; an over-20 caption fixture, priced copies leave the quantity count, panel settles on Sticker caption, Add Cards has two same-named print buttons
metadata:
  type: project
---

- **Over-20 sticker caption fixture:** only the generator makes one, from a long name. A hand-made set
  (`Insert` > `Base`) card whose card name is one long token (`Captionlong<token>`) keeps "Base <name>"
  at the two-piece floor, which is over 20. No seeded card has one.
- **A copy with its own price leaves the checklist quantity count:** the row reads "also here: Raw with
  notes" and the quantity field drops to 0. Typing 0 to clean up does nothing for it, so remove the line
  from the card panel. Only plain copies are pulled with quantity 0.
- **The card panel is whole once "Sticker caption" has a value.** The field mounts late, above the copy
  list, and moves a Details-opened edit form. Wait for `not.toHaveValue("")` before you fill the form.
  A save clicked mid-move once stored the wrong quantity (x10) and no price.
- **Add Cards has two "Print price stickers" buttons:** the embedded checklist's, inside region
  "Checklist, <title>", and the done run's, in no named container. Prove the run's button by count
  (1 before Done, 2 after). Pressing it needs a product name fix first (hard rule 2).
- Left-out lines name a hand-made card "#N" only (no players): `No price yet: #2`, `Under your $0.90 minimum: #3`.
- Plants that went red: minimum ignored (`floorCents < 0`), the caption refusal disabled, the print reading another owner's override.

Related: [[patterns-compute-titles-with-tsx-before-a-title-spec-runs]]
