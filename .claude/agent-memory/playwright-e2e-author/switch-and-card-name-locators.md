---
name: switch-and-card-name-locators
description: Driving the Switch primitive (sr-only checkbox) and finding a minted card's quantity field when its name is a card name, not a linked player
metadata:
  type: feedback
---

1. The `components/primitives/Switch.tsx` checkbox is `sr-only` under a drawn track: `getByRole("checkbox", { name }).click()` times out ("<div class=relative> intercepts pointer events"). Click the row label's text (`getByText("<label>", { exact: true })`, scoped), or focus + Space; assert state on the checkbox.
**Why:** NEO-749's MySlabs settings spec went red on its first CI run this way; the eBay offers spec already used the label click.
**How to apply:** any switch built on that primitive.

2. `addCardViaForm`'s `playerName` fills "Card name": the card has NO linked player. Rows show the name (`cardSubject`), but accessible names use `shortCardName` ("#1" alone), so `Quantity of .*<name>.*` never matches, and the Pick List's "Pulled #1 ..." is a prefix other rows may share. Find the field via `getByRole("listitem").filter({ hasText })`, and scope Pick List rows by the order's link.
**Why:** same NEO-749 CI run.
**How to apply:** any spec that mints cards through the Set Builder form and reads inventory names.
