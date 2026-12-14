---
name: patterns-whole-box-specs-seed-hop-and-prod-build-timing
description: NEO-815/816 box specs - /testing/seed-box-lines seeds and clears 1,000 lines a visit (unbuilt=1 leaves sections unbuilt); judge thousand-tile timing on a prod build via e2e-run --port; sorted-box divider and parallel handles
metadata:
  type: pattern
---

**Seeding a big box.** (NEO-815 big-box mode: one card past 200 lines breaks the readers, seed many cards: [[patterns-big-box-fixture-many-cards-and-row-fold]].) No UI writes hundreds of lines. `support/collection.ts`
has `openBoxId` (the open box's `b=`), `seedBoxLines(page, box, card, n)` and
`clearBoxLines(page, box, seeded)` over `/testing/seed-box-lines`
(`seedMyTestBoxLines` / `clearMyTestBoxLines`, 1,000 lines a visit, each visit a
page of its own at the launch gate). Card id: the drawer's `detail=`. Each visit
deals line i into row i mod 5 and the box reads in slot order, so with 5,001
lines the first 5,000 loaded are all but Row 5's last ("Row 5, 999 cards").
Clear in `finally` BEFORE deleting the box (a box with lines moves them all into
Unsorted), and count `seeded` before the first visit so a red part-way clears too.
`resetMyTestState` collects every copy in one function: an account with more
than ~4,000 copies cannot be reset (read limit 4096), so never leave one behind.

**Timing of thousands of tiles.** On the dev Vite a 5,000-tile owner box draws
about 180 tiles/s (3,600 at 20 s); on a production build it is about 9 s, the
press past the cap about 1.2 s. CI serves production builds. Judge a budget on
a prod build: `vite build --outDir <scratch>`, serve it with the testing sign-in
hooked into `vite preview` ([[patterns-local-production-build-with-testing-sign-in]]),
then `e2e-run run --port <that port>` (it uses a server already up on the port).
A product plant for such a spec needs a rebuilt snapshot: rsync `apps/web`
(no node_modules/playwright) to scratch, symlink node_modules, edit, build, serve.
Dig deeper is gone from every box desk (Up for Trade keeps its own); a box past
2,000 lines opens as row piles (big-box specs), and the 5,000-line spec was retired.

**Handles.** A sorted box's parallel divider is the listitem
`Insert parallel divider: <shown name>`; a tile is `<season> <set>[ <insert>] #<n>
<players>, <parallel shown>, for sale`. The Set Builder attributes heading of a
sub-variant reads `Attributes for <name> (Parallel)`. Group Parallels with a
word-prefix pair offers `Accept all suggestions (1)`, then "1 promotion, 0
demotions" and `Save 1 change`. On /collection a card drawer's "Where it lives"
lists binders only: box a card from /inventory?tab=checklists ("Adding to" the
box, then the quantity field). The collector cascade's sub step under an insert
is the column `Parallels`. Wait for "<box> is sorted by set." in Box settings
before Done: Done right after the tick lost the flip once.
