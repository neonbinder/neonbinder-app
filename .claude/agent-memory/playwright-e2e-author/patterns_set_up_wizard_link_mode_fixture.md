---
name: set-up-wizard-link-mode-fixture
description: How to get a hand-made Base under a REAL set (refused Variant Types sync via bscFake), build it from a pasted checklist, and the wizard/Match Cards states met on NEO-779 (rail names, first build parks, link-run navigation)
metadata:
  type: project
---

- A real set's Variant Types column syncs from BSC only while it is EMPTY. To leave a Base with no
  BSC variant under a real set: `bscFake.setFaults([bscFault.answersUnavailable(BSC_PATH.filters)])`
  after the Sets row is visible and before clicking it, assert `columnSyncError(page, "Variant Types")`,
  `bscFake.clear()`, then `addCustomEntry(page, "Variant Types", "Base", { confirm: "required" })`.
  Fresh-only. A "+ Custom" row under a real set needs Jason's explicit exception (R7a).
- Right after that the set row shows "Set up this set" (0 cards, one Base): a brand-new run, so the
  cards can come from a pasted checklist (`setChecklistPanel` → "Paste one instead"); `NNO <name>`
  lines parse as NNO.
- That first build PARKS even though BSC is skipped for the Base: the client expects BSC (the chain
  has a BSC set id) and the server answers without it. Match Cards shows "BSC only (0)" and
  "Checklist only (N)": "Keep all checklist-only cards" → "Keeping (N)" → Confirm.
- A finished run on a set still linkable shows "Some cards still need linking." and footer "Build it"
  (no Done); leave via the "Back to the Set Builder" link. The door then reads "Link remaining cards"
  (href `step=fetch`). In the link run, Next from Fetch goes straight to Build when Map Base and
  Attributes are checked from the first run (NEO-724).
- Map Base auto-saves a lone pre-pick (NEO-724) only when no card is LINKED (cards without refs do
  not count since NEO-779).
- Rail link names are exact: "Checklist, skipped Uses this set's cards" (sr-only label + skip line).
- Set Builder card list is virtualised: count by `heading "Cards (N)"` (level 2), find a card via
  the "Search cards" searchbox.
- Since NEO-779's fix, eligibility reads card refs (a part counts until one of its cards holds a
  ref on that side), so the door and Build's offer stay up after the variant sync until the link
  build writes refs. A finished run with no settled checklist fetch line reads "Link remaining cards"
  in the Build footer (goes back through Fetch); with a settled line it reads "Build it".
- Fetch declares the Base's checklist line only when the Base carries a SportLots slot: with SL
  paused a Base-only set's Fetch shows "Nothing to fetch". Anything keyed on "a checklist line is
  ok" never fires there; check that before asserting a state that depends on it.
- Debug without a browser: unzip the run's trace.zip into scratchpad and grep the `*.trace` files
  for copy strings to see what a step showed earlier; delete the extraction at once (tokens).

**Why:** cost several fresh-seed runs to learn on NEO-779 (2026-12-09/10).
**How to apply:** any spec that needs an unlinked part under a real set, or reads wizard link mode.

**Round 3 (d1d9ad6f) additions:**
- A fresh mount of a finished run (browser Back, reload, the door) asks the marketplaces on open and
  flips the Build footer from "Link remaining cards" to "Build it" once that ask settles (in a
  linking run the ask also runs the Base's variant sync). Never assert or click "Link remaining
  cards" after a Back/reload: press it on the mount that saw the run finish.
- Match Cards set-card radios read "Select #<n> <name> · <team>" (checklistRowLine carries the team
  cell; "No Team" rows included).
- Untidied players keep the row pink ("Built · N cards left"), so Done stays held with "1 still needs
  you." after a link build: leave via "Back to the Set Builder".
- Leaf-gate plant that reaches the post-Fetch Build: in `linkableSides`, claim "linked" only when the
  Base's BSC facet plan has `variant` (models the pre-fix "slot means linked"). Claiming linked
  always goes red earlier, at the first build (the Base already has a BSC slot there).

**NEO-828 (checklist-only insert in link mode):** add a second ALL-CAPS section to the pasted
checklist (preview reads "2 sections"); Fetch adds the `Inserts` type (NEO-718), Map Base then lands
on `step=inserts`: "Make its own set from checklist section: <SECTION>", `expandReady`, rename via the
lone `textbox /^NeonBinder set name for /` to a minted `<pfx><token>`, footer "Save 1 set", Group
Parallels Next, Attributes. The fake serves Tulsa's insert reads fine (no 501). Ledger row text is
`<insert>: Built…`; the link run gives the insert a job too and it reads Built. Set Builder: Variant
Types "Inserts" -> Inserts column -> the insert -> `Cards (N)`; two `goBack`s return to the set row and
the later "Back to Fetch" history step still works. Plant for the slotless skip: `asked = undecided`
in `linkableSides`; reds at the post-confirm Done (footer "Link remaining cards"). `plant` on a
fresh-only spec needs `--fresh` with `--expect` (else no reseed and a precondition red).

**NEO-1108 (Fetch links a hand-made Base):** the wizard's Fetch now runs the Variant Types sync on every
ask while Inserts or Parallels are missing or unlinked (a first run too), so `bscFake.clear()` right after
the refused column sync no longer leaves the Base unlinked. Keep the one `answersUnavailable(filters)` rule
on through the whole first run, `clear()` just before pressing "Link remaining cards". With BSC down the
Fetch footer is "Retry all" (no Next); the way on is the rail link `Map Base, not done` (on a phone open the
rail toggle first). Reached by the rail Map Base never auto-saves: press its Next. That Next asks the
marketplaces again, so clearing the fault any earlier would link the Base.

**NEO-1108, later (every Fetch syncs all variant types):** the sync no longer depends on Inserts or Parallels
being missing or unlinked. To prove a healthy first Fetch links a hand-made Base and adds a missing type:
refuse the column sync, add "Base", `bscFake.clear()` BEFORE clicking "Set up this set" (the wizard asks as
it opens), assert one variant type, then go on. Proof the Base was linked: Set Builder > Base shows one
"Listable on BuySportsCards" title per card. A Base never reads "BSC source: ..." (its BSC slot is a
variant type, not a set). Opening a Base with no SportLots set pops "Select Base Set" over the cards: Cancel it.
Plant: replace the `await syncVariantTypesKeepingNotice(...)` in `fetchOptions` with a clean-answer literal.
Red at the linking run's Fetch "Next" with the page on "Fetching…" and BSC held 0.0 s (usual: 2.7-3.0 s): grep the
Convex logs for `"stage":"role_lookup","status":429`. Clerk rate-limited the server fetch driver, which waits out
its Retry-After (7 s seen) before asking BSC. Not the spec, not BSC.
