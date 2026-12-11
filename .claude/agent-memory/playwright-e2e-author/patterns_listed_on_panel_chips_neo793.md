---
name: patterns-listed-on-panel-chips-neo793
description: Reading the Inventory card panel's "Listed on" chips (NEO-793) in listing specs - exact list name, toHaveText array, queued vs poll-first, absence on /collection, client plant
metadata:
  type: feedback
---

- **Locator:** `drawer.getByRole("list", { name: "Listed on", exact: true }).getByRole("listitem")`.
  `exact` matters: a box's checkbox is "Listed on marketplaces". Read the chips with
  `toHaveText([bsc, ebay, myslabs])` (order is the panel's, BSC first): an li is named by
  its author only (title), so never `toHaveAccessibleName` ([[listitem-name-is-author-only]]).
  Words: `BSC (BuySportsCards), on|queued|off`, `eBay, ...`, `MySlabs, ...`.
- **Queued before the press races the 15-minute poll.** Read the chip with a
  `queued|on` regex, keep its text, then hold it hard inside the Sync status branch
  that still shows the full queue: a queue still holding every card written before the
  read means no drain ran, so the chip had to say queued. Never a bare hard "queued".
- **Absence on /collection is non-vacuous only with a copy counted there**: the panel's
  copies read is not side-scoped, so a box copy shows "1 for sale" on /collection too;
  guard with that headline and the `term` "Set", then `toHaveCount(0)` on the list.
- **Other sites' chips depend on the worker's history**: bootstrap connects only BSC
  (not syncing) + SportLots; eBay and MySlabs specs disconnect at the end, so off.
- **The BSC chip is derived from the set's BSC sync record**, which outlives the spec
  that made it (until a per-user reset). Run a BSC listing spec and then any spec that
  boxes a Future Stars card on the same worker, and the BSC chip can read on with BSC
  not syncing. To check a red like that, rerun the second spec alone after `bootstrap`:
  if it passes, the red depends on spec order, which is a product finding.
- **e2e-run on a seed it did not make** (the workspace script's seed) plans `setup`,
  which reds on a warm seed. Run Playwright directly (`.env.local` loaded, own
  `--output`), `bootstrap` first, and plant by hand (backup, edit, run, copy back,
  `git diff --quiet HEAD`).
- **Plant:** the chip state is mapped client-side (`CardDetail.tsx` `ListedOnRow`), so a
  plant there reaches Vite at once; a `lib/collection/listed-on.ts` plant needs a Convex
  push ([[patterns_checklist_total_and_lib_plants_reaching_convex]]).

**Why:** NEO-793 extended the BSC and eBay Future Stars listing specs with these reads.
**How to apply:** any spec asserting where a card is listed from its panel.
Related: [[listing-specs-race-the-sales-poll]], [[patterns_marketplace_listing_spec_shape]].
