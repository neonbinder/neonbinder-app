---
name: patterns-neo752-collected-parallel-add-only-specs
description: NEO-752 handles for a collected parallel (Check for new cards, Added N / No new cards, section summary), the Cards (N) heading as the card total, born cards keep the marketplace prefix, rerun traps
metadata:
  type: pattern
---

A parallel with any `collectionCopies` copy (a Have, or a box quantity) is never
rebuilt (NEO-752). Handles:

- Row button: `Check for new cards` (busy `Checking…`); while its mode query loads it
  reads `Rebuild from Base` with aria-busy/aria-disabled and ignores presses, so wait on
  `getByRole("button", { name: "Check for new cards", exact: true, disabled: false })`.
  No confirm. Notice (role=status): `<P> — Added 2 new cards.` / `<P> — No new cards.`
  (anchor `^`; the sr-only status beside the button only says "Checking for new cards…").
- Base Parallels section: summary `1 has cards in your collection, so a run only adds its
  new cards. The rest get a fresh copy of Base's cards, …`; the parallel is NOT named in
  any list (its sleeve title is aria-hidden). Replace confirm counts withCards-1. Ledger
  line `<P> — Added N new cards` / `No new cards` (scope `section.getByRole("listitem")`).
- Card total: the set builder's `heading level 2 "Cards (N)"` (web-first, exact). A
  one-shot read of "N of M cards" right after a build read the OLD total: never read a
  count once after a write; assert the expected value.
- Born cards keep the marketplace number WITH the parallel prefix (`#BCV-41`), unlike
  copies of Base (bare `#26`). A "no row reads BCV-" negative breaks on a rerun; search
  the specific copy numbers (`BCV-26`) instead.
- 2026 Bowman Chrome: BSC's two extras are `BCV-41 Christian Kirk`, `BCV-53 Travis
  Etienne Jr.` (198 -> 200). The 2024 Topps Chrome first parallel had no BSC extras, so
  spec 1 takes its "No new cards" branch; a born-drop plant stays green there.
- Rerun of the section spec on one seed: run 1 then REBUILDS a 300-card parallel and
  took >7 s with no BSC wait (red at "stopped after 1"); fresh seeds build an empty one.
- Siblings editing convex/ mid-session: the Vite client and the pushed server diverge
  (ArgumentValidationError "extra field"); re-push with the workspace script, rerun.

Plants that went red: drop born cards in `convex/lib/parallelNewCards.ts` (Bowman red at
"Chrome's check for new cards"); count add-only parallels as replaced in
`BaseParallelsBuildSection.tsx` tally (section spec red at the Replace confirm).
Related: [[blocked-parallel-via-a-collector-copy]], [[patterns_sibling_edits_reload_a_local_vite_run]]
