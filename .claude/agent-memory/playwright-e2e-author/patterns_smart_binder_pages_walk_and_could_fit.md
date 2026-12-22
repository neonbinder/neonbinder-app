---
name: patterns_smart_binder_pages_walk_and_could_fit
description: NEO-925 smart binder on the seed's 2024 Topps Chrome - walking a sorted binder's pages, cover have/need count waits, dashboard Could fit link names and the boxed-card (Inventory side) link
metadata:
  type: pattern
---

- **Could fit link names** are the card's listing title, set then checklist then player then number: `2024 Topps Chrome Base Shohei Ohtani #1 Los Angeles Dodgers Baseball`; a boxed one ends `... In a box`. Match `^2024 Topps Chrome <checklist> <player> #<n>\b`, never `#<n> <player>` (that order is the Find cards / pocket label: `2024 Topps Chrome #1 Shohei Ohtani, ...`). The preview is 3 cards.
- Could fit is read once per dashboard load; a fits row written by a background job after a box write may need a reload: gate each load on a card that fits from the start, then a bounded `count()` branch with `page.reload()`.
- **Walking a sorted binder with empty slots**: no Home/End, the step is not in the URL (the open binder is: `b=`), so `page.reload()` returns to the inside cover. Turn with "Next pages" (desktop, two pages a step: left page 2s) or "Next page" (phone, page s+1); pages are groups `Page <n>[, <section>]` inside region `<binder>, open`; a section is `<set>` for Base, `<set> <parallel>` for a parallel. Gate the walk on a slot of page 1 being drawn (e.g. `..., in another binder. Move it here`) and Next enabled: the cover's "1 have, N need" can land before page 1 draws its slots (Next read as aria-disabled once).
- The cover count is `getByText(/^1 have, \d+ need$/)` (on the page, not in the cover, so phone-safe). After a setting that recomputes fits (Show every parallel), the count moves in two hops (the owned parallel card first, the whole parallel once the recompute lands): wait with `expect.poll(readNeed).toBeGreaterThanOrEqual(...)`, not "changed from N".
- The seed's Gold Wave Refractors' first ordinary row is the same player/number as Base's first (#1); the collector checklist's count status `^\d+ cards?$` reads 300.

Plants that proved `smart-binder-parallels-and-copies`: couldFit reading `held` only (red at the In a box link); binderNeeds ignoring `allParallels` (red at the need poll).

Related: [[patterns_smart_binder_fits_on_add_cards]]
