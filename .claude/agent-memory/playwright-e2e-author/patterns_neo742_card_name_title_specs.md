---
name: patterns-neo742-card-name-title-specs
description: NEO-742 card name stands in for players in titles; people-only test, sport repeat drop on a pnm-token sport, parallel-only plant in titleNaming
metadata:
  type: feedback
---

NEO-742: a card's own name stands where the players go. `titleNaming` in
`convex/features/generateListing.ts` splits it into people only when every word is a
linked player's NB name, a `playerLinks.nameOnCard` or a cameo's; otherwise it stands
whole and no player is named. A name with a ruled-out person in it ("Pete Rose & Harry
'Pete' Rose", Harry ruled out) is NOT people-only: whole subject, team/cameo cut around it.

**Why:** expected titles must come from the code (tsx, `.mts`, `assessListingTitle` +
`leftOutOfTitle`), and two input facts change the answer: `teamSplits` (an MLB team row
has a location, so step 13 cuts the city before the cameo at 15) and repeats (a minted
sport `pnm<token>` equals the surname word `Pnm<token>`, so the sport is dropped as a
repeat of the subject).

**How to apply:**
- Compute with and without `teamSplits`; real MLB teams carry the split.
- A printed-spelling proof reads the walk's Listing title tile right after the link:
  `tidyTile(page, "Listing title").getByText(<exact title>, { exact: true })`, plus a
  `getByText(<NB name>)` count 0. Plant: in `storedCardTitle.ts` drop `subjectName` when
  the card has playerLinks; the red shows the NB name ("Joshua ...").
- To prove a parallel copy's title assert on an adopting sole writer, plant `--fresh`
  in `titleNaming`, conditioned on `inputs.titleLevels?.[0]?.typeName === "Parallel"`, so
  the Base asserts pass and only the copy reds; then reseed (the next `--fresh` run does).
- Sibling authors plant in the same worktree: `run`/`plant` return "lock held" or
  "plant manifest present"; `wait`, then rerun. Never edit while `convex/` shows their plant.
