# E2E Set Registry

Every set the Playwright suite touches is listed here. Two rules govern this file:

1. **A real (marketplace-backed) set needs no owner approval when it is served
   by the fake BSC (NEO-552): its reads are already recorded, or are recorded
   with `fake-bsc.sh record` and nothing else.** Register it here (its row, its
   claim and its sole writer) in the same commit, and keep this list current;
   managing the registry is the whole requirement (Jason, 2026-11-20). Widening
   an existing spec's claim on a set works the same way. **Owner approval is
   still needed for anything beyond loading a set into the fake**: a write to a
   real marketplace (`fake-bsc.sh capture`, eBay sandbox writes), a SportLots
   set (shared account, no fake), or a change to the fake's code. Entries below
   marked "approved by Jason" predate this rule.
2. **Every custom set prefix must be registered below before use.** The registry
   exists so two flows never silently collide on the same name.

## Real marketplace-backed sets

These are provisioned once by `tests/setup.spec.ts` at the head of every run and are
**READ-ONLY for all other flows**.

### When SportLots is paused (NEO-287) every real set is BSC-ONLY

**Whether a run is paused or live is that run's `PAUSED_PLATFORMS`.** Live,
every set below is provisioned from both marketplaces; paused, from BSC alone.
This section describes the paused mode the flows branch on. Never read it as
today's state: check which one a run used with
`gh run view <run-id> --log | grep -m1 "PAUSED_PLATFORMS: "` (empty = live)
before reading a failure against it.

The operator switch `NEONBINDER_PAUSED_PLATFORMS=sportlots` (mirrored to the
flows as `-e PAUSED_PLATFORMS`; README → "Operator switches") means nothing is
asked of SportLots, so under it every row in this table is provisioned from
BuySportsCards alone for the whole run:

* **2024 Topps Chrome** — `Base` (335 cards) and `Insert` → Future Stars
  fetched on the NEO-255 one-marketplace path: every BSC card kept, no
  `Match Cards` dialog, every row a solo-kept "BSC only" card with no `SL`
  badge and no SportLots id anywhere in the chain. `Parallel` → Gold Wave
  Refractors is BUILT FROM BASE (NEO-321) from BSC alone, so its copies
  carry Base's "BSC only" tag and no `SL` badge either. The Base is confirmed **BSC-only** in the picker by
  the seed. Because `baseHasMapping` counts the SportLots slot only, such a
  Base still reads as unmapped: every later drill auto-opens the picker
  again, and `drillToBaseVariant` leaves it the no-write way
  (Cancel → Close → "Map Base Set") on every read-only set.
* **Manufacturer rows are hand-made, or minted by the year-wide Sets sync.**
  The Manufacturers column itself syncs only from SportLots' brand list
  (`convex/platformLevels.ts`), so under the pause it syncs to nothing. The
  year-wide Sets sync (BSC phase) then mints a brand row for every set whose
  name starts with an entry of NB's own known-brands list
  (`convex/knownBrands.ts`, NEO-294), and since NEO-527 that list also names
  the majors SportLots used to supply (Bowman, Classic, Donruss, Finest, Fleer,
  ITG, O-Pee-Chee, Pacific, Panini, Pinnacle, Score, Skybox, SP, Stadium Club,
  Topps, Ultra, Upper Deck). So on a year some sync has already filed,
  `selectOrCreate` finds the sync's row (a hand-made row of the same name is
  adopted by its prefix, never doubled); on a cold year the row is added
  through the column's own "+ Custom" form by the path's **sole writer**: `Topps` under Baseball → 2024 by `tests/setup.spec.ts`; `Score` under
  Baseball → 1996 by `inserts-1996-score-…` (via `CREATE_MANUFACTURER: "1"`
  on the drill); `Topps` under Hockey → 2024 by `set-rename-…` (via
  `drillToColdManufacturer`, which adds a ROW under the pause), and
  `SPx` under Hockey → 1997 by `brand-via-all-brands-…` (its own "+ Custom"
  step — the flow's feature). A hand-made row carries no ids and is a row
  like any other (invariant 6); `syncSetsAcrossManufacturers` files BSC's
  sets under it by its set-name prefix (`metadata.setNamePrefix`, defaulted
  to the name at creation — NEO-237), and when the pause lifts the next
  manufacturer sync matches SportLots' own row to it by name and attaches
  the id — no second row.
* **"All Brands" is a VIEW, not a row (NEO-237).** It is pinned to the top
  of every Manufacturers column in both modes and never created, synced or
  typed: `checklist-one-marketplace-…` reaches Hockey → 1995's one-sided set
  through it (`MANUFACTURER: "All Brands"` on the cold util, which taps the
  pinned entry), and the row that holds the sets no brand claims is the
  year's **`Unknown`** row, minted by the year-wide Sets sync (BSC phase)
  under the pause, or by the manufacturer sync live, when it routes
  SportLots' own "All Brands" option onto it. Since 2026-09-21 that row is
  listed FIRST among the column's data rows, directly under the view,
  rather than alphabetically among the brands; no flow reads the column by
  position (every row tap is an exact name under the header or the search
  box), so nothing in the suite depends on either order. Typing "All Brands"
  into "+ Custom" is refused.
* Everything that says "MAPPED on BOTH sides" below is mapped on the BSC side
  only under the pause, and every `SL only` / `SportLots only` expectation is
  vacuous. Flows branch on `output.SL_PAUSED`, never on the screen (R10).
* **Below Years the tree looks BSC-only, not paused** (GUIDE → "Operator
  switches"). The seeded catalogue (NEO-330) loads the sport rows with their
  SportLots ids, so `Baseball` HAS a SportLots id and the Sports column never
  syncs on first visit (no per-column notice at the root). Years is the first
  sync that runs with SportLots' id in hand, so it carries the paused sentence
  ("SportLots is on pause: nothing from SportLots was asked for or changed.").
  The year rows it writes carry no SportLots id, so every level beneath skips
  SportLots for want of ids: Manufacturers holds only the pinned All Brands
  view entry over its idle empty text with no notice, the base picker's
  SportLots pane reads "SportLots wasn't asked: <set> has no SportLots link." A brand's
  Sets column (a hand-made brand, or
  any brand under the pause) ends "done" with "SportLots skipped: no
  SportLots ids on this path." since NEO-237 made Sync Sets two-sided — a
  notice, not a failure; the seed's strict asserts key on failure copy only.

| Set | Variant types provisioned | Provisioned by |
|---|---|---|
| Baseball → 2024 → Topps → Topps Chrome | `Base` (full checklist), `Insert` → "Future Stars" (~20 cards), `Parallel` → "Gold Wave Refractors" (300 cards, BUILT FROM BASE since NEO-321 — copies of Base's cards linked to Gold Wave's own BSC + SportLots cards). NEO-661: a parallel build refuses a source with ANY pink card, so before Gold Wave is built the seed's Tidy Up walk on Base answers every pink (`walkAnsweringEverything` with `noTeam: "prefilledElseNoTeamOnCard", title: "cut"`): a teamless card gets its suggested chip clicked (a click saves it, NEO-656), else is answered "No team on this card"; an over-limit title is cut at the last word boundary that fits 80 and saved; no card may be skipped. Measured on the first run: 23 cards walked, 2 titles cut, 0 cards answered No team. It then waits out "Still looking up teams" (card #300's own BSC lookup) and walks again if a Base card turned pink | `tests/setup.spec.ts`; **sole writer** of the cards of the base parallels its two runs build before Stop (the first two buildable rows under `Parallel`, in the type's child order — measured first: `Sepia Refractors`; NEO-496's second run skips the first, blocked by the spec's own collection copy): `tests/set-selector/base-parallels-build-from-section.spec.ts` (NEO-321, NEO-496) — see "2024 Topps Chrome › Parallel — the base-parallel build". Approved: Jason, 2026-10-04; two parallels (NEO-496): Jason, 2026-11-12 |
| Baseball → 2024 → Topps → Topps Stars of MLB Network | `Base` (10 cards on BSC) — variant types synced and Base MAPPED by the seed (BSC-only under a SportLots pause, so it reads unmapped), checklist EMPTY at seed time; then fetched with its publisher's checklist uploaded first (card 1 left out, so BSC is asked about card 1 alone) and COMMITTED in-flow through Match Cards (NEO-645). Card 1's person, Lauren Shehadi, is CREATED in the worker's custom sport on the walk; every other name is left for later | `tests/setup.spec.ts` (provisions it); `tests/set-selector/sport-no-teams-bsc-no-team-answer-stamps-no-team-once-the-person-is-added.spec.ts` — **sole writer** of the set and its cards, **fresh-only** (a rerun on the same seed fails by name at "No cards in this checklist yet."; the run-start reset is its cleanup); `tests/set-selector/checklist-junk-and-accent-names-pair-as-the-same-player.spec.ts` — read-only **reader** (NEO-643), which works whether the set is still empty or already holds the writer's 10 cards: it leaves by Match Cards' Cancel → Discard, so nothing is saved and the set's card count is unchanged. NEO-645 (overnight decision 10): a fetch now commits, so the set is no longer the read-only wizard fixture: `checklist-wizard-link-to-existing-player` merged into `tidy-up-link-to-existing-player-in-any-sport` (decision 20), `checklist-wizard-career-team-entry` became `tidy-up-new-player-keeps-only-the-ticked-wikidata-career` (its NEO-656 name) on its own hand-made set (prefix `tcw`), and `checklist-wizard-back-to-matching-resumes-decisions` is retired and its file deleted (decision 12). ✅ **Approved by Jason 2026-11-09** (NEO-475, replacing Topps Big League); this spec on it **approved by Jason 2026-11-19** (NEO-426: "Do both the MLB Network and the Onit sets") — see "Topps Stars of MLB Network" |
| Baseball → 2024 → Topps → Topps Big League | none since NEO-475 — RETIRED as a fixture (310 cards; every wizard fetch read them all from BSC) | was `tests/setup.spec.ts` and the read-only wizard flows; no flow touches it now |
| Baseball → 2024 → BBM → BBM Rookie Edition Premium | `Base` — 36 cards (RP01-RP36), variant types synced, fetched and COMMITTED in-flow (NOT pre-synced; NEO-645: the fetch saves the cards before the walk opens, decision 10); RP03 `Shuya Yamada` LINKED to the flow's b. 1851 row. The `BBM` brand row is a known brand (`convex/knownBrands.ts`) the seed's year-wide 2024 Sets sync mints, and the set is filed under it by name | `tests/set-selector/tidy-up-same-name-player-asks-which-one.spec.ts` — **sole writer** (fresh-only since NEO-645); writes one global `players` row, `Shuya Yamada` b. 1851. ✅ **Approved by Jason 2026-11-09** (NEO-475, replacing Topps Chrome NPB) — see "BBM Rookie Edition Premium" |
| Baseball → 2024 → Topps → Topps Chrome NPB | none since NEO-475 — RETIRED as a fixture (216 cards) | was `tests/set-selector/checklist-wizard-same-name-pick-step.spec.ts`; no flow touches it now |
| Baseball → 2024 → Topps → Topps 206 | none — variant types sync on first use; Base stays **UNMAPPED** (NOT pre-synced) | `tests/set-selector/base-mapping-cancel-recovers.spec.ts` — **sole writer**, and it writes nothing |
| Hockey → 1995 → Unknown (via the All Brands view) → Tulsa Oilers CHL | `Base` — made by hand through "+ Custom" with BSC down (`bscFake`) from the column's first Variant Types sync to the end of the first Set Up run, so neither that sync nor the wizard's Fetch (NEO-1108) gives it a BSC variant; 19 cards BUILT by that run from a pasted checklist (BSC's 18 players, #1 Colin Baustad printed `NNO`, plus `tos<token>` #19, every row `No Team`; BSC skipped for the Base; Fetch passed by the rail), then, BSC back, LINKED to BSC by a second, linking run (Fetch syncs the Base's BSC variant; Match Cards confirmed). NEO-828: the pasted checklist also carries a `PLAQUE AUTOGRAPHS` section (#PA-1..3) BSC does not list, which the first build makes its own checklist-only insert `tosins<token>` (3 cards) through Reconcile inserts, where it opens kept (NEO-1108); it is never linked, and the spec proves it does not bring the "Link remaining cards" door back. Fresh-only (NOT pre-synced) | `tests/set-selector/set-up-wizard-links-an-existing-sets-cards-to-bsc.spec.ts` — **sole writer** (NEO-779). The "+ Custom" Base under this real set is an exception to R7a's no-hand-made-row-under-a-real-set rule, ✅ **approved by Jason 2026-12-10** for this spec only. Before: RETIRED (NEO-645, decision 19) as `checklist-wizard-skip-commits-and-unskip`'s set (✅ approved 2026-10-10, NEO-330) |
| Hockey → 1995 → Unknown (via the All Brands view) → Memphis RiverKings CHL | `Base` — its Variant Types synced from BSC on the first visit (the Base gets its BSC variant); 19 cards BUILT by a Set Up run over the remote MCP endpoint (NEO-942): the checklist is pasted in the wizard (BSC's 18 players as the fake's recording numbers them, #1 Scott Brower printed `NNO`, plus `mcc<token>` #19, every row `No Team`), Map Base links `BASE CARDS` beside BSC's base, `set_build` fetches the row from BSC and the checklist and it PARKS for Match Cards (one numbers-differ pair, one checklist-only row); with the row's Match Cards dialog open on the Build step, `match_cards_confirm` KEEPS #19 and chooses the checklist's `NNO` for #1, the dialog's own Confirm pressed while that confirm holds the row is REFUSED (nothing committed; the held "Match Cards for Base" and its alert are read), and the server commits the 19 cards once. No player or team is created (the names stay waiting). Fresh-only (NOT pre-synced) | `tests/admin/mcp-match-cards-confirms-a-parked-row.spec.ts` — **sole writer** (NEO-942, rule 1: served by the fake BSC from its existing recordings, nothing recorded for it), **FRESH-ONLY** (a rerun on the same seed fails by name at the "Set up this set" door; the next seed is its cleanup). Runs on BOTH projects (each gets its own seed). Was a SPARE since NEO-645 (`checklist-wizard-career-team-commits`, its old sole writer, became `tidy-up-career-tile-writes-stints-to-the-player` on its own hand-made set, prefix `tcg`). First approved by Jason 2026-10-10 (NEO-330). Measured on its NEO-942 runs: the row parked 2.5 s after `set_build`, built 2.6 s after the confirm (the browser's refusal alert up 0.2 s after the confirm answered, axe on both themes done by 1.2 s, built seen by 1.9 s) |
| Hockey → 1995 → Unknown (via the All Brands view) → San Antonio Iguanas CHL | `Base` — 18 cards, fetched and COMMITTED in-flow, BSC only; BSC plus its publisher's checklist (Match Cards); one row LINKED to the catalogue's Wayne Gretzky, one moved to Football and linked to this worker's real recorded Football name (`recordedNoMatchName`, NEO-413), the rest left unanswered (Skip, Save for later) (NOT pre-synced) | `tests/set-selector/tidy-up-link-to-existing-player-in-any-sport.spec.ts` — **sole writer** (NEO-645: `checklist-wizard-link-commits` and `checklist-wizard-link-to-existing-player` merged, decision 20). ✅ **Approved by Jason 2026-10-10** (NEO-330). Measured: **16 unknown players, 0 teams** (16 rows settled) |
| Hockey → 1995 → Unknown (via the All Brands view) → Fort Worth Fire CHL | `Base` — 18 cards, fetched and COMMITTED in-flow (NOT pre-synced), BSC plus a pasted copy of `1995-hockey-fort-worth-fire-chl-base` in which the #17 row names Wayne Gretzky instead of `Scorch`, so Match Cards opens. On the Tidy Up walk the team `Fort Worth Fire` (Hockey) is CREATED (the first card's "+ New team"; a team made in the walk links all 18 cards by itself, NEO-681); on #17 the cameo shortcut answers `Scorch` "not a player" at set scope and adds the catalogue's Wayne Gretzky as a cameo; every other name is skipped | `tests/set-selector/tidy-up-sources-disagree-cameo-shortcut-names-the-card-and-adds-the-player.spec.ts` — **sole writer** (NEO-645), **FRESH-ONLY** (a rerun on the same seed fails by name at "No cards in this checklist yet."). Was the retired `checklist-wizard-skip-not-a-person` (sole reader, Cancel → Discard), ✅ **Approved by Jason 2026-10-10** (NEO-330). Measured: **18 need you** before the team, **16** after it, **15** after the cameo (the old "16 unknown players, 0 teams" was wrong) |
| Baseball → 2024 → Topps → Topps Heritage | `Base` — SportLots base mapping CONFIRMED in-flow (NOT pre-synced) | `tests/set-selector/sets-base.spec.ts` — **sole writer** of that mapping. ✅ **RATIFIED 2026-09-09** (NEO-260) — it was already in use and had never been listed |
| Baseball → 1996 → Score → Score | `Insert` (reconciled in-flow, NOT pre-synced) | `tests/set-selector/inserts-1996-score-one-nb-set-two-bsc-sources.spec.ts` — **sole writer** |
| Hockey → 2024 → Topps → Topps NHL Sticker Collection | none — the flow never goes below `Variant Types` (NOT pre-synced) | `tests/set-selector/set-rename-survives-resync-and-suggests-bsc-name.spec.ts` — **sole writer** |
| Hockey → 1995 → Unknown (reached through the All Brands view) → Roanoke Express ECHL | `Base` — 25 cards, fetched and COMMITTED in-flow (Match Cards' Confirm saves them, NEO-645), BSC only (NOT pre-synced); NEO-569: NCAA is added to the Base row's League list before the fetch. On the Tidy Up walk: one player CREATED (Chris Pollack) with two stints (a real recorded one-word club, NEO-413, created inline with no league, and the catalogue's Wisconsin Badgers, NCAA), the printed `Roanoke Express` answered "Not a team" for the checklist, one card answered "No team on this card", one given a team CREATED inline (`RXO<token>T`), one hand-made `NB272-…` card; then RE-SYNCED once; last, the club is saved on his card | | `tests/set-selector/checklist-one-marketplace-match-cards-keeps-every-card.spec.ts` — **sole writer**. ✅ **APPROVED 2026-09-09** (NEO-260); manufacturer row renamed by NEO-237 (the marketplace's "All Brands" option is routed onto the year's `Unknown` row, never stored under its label) |
| Hockey → 1997 (the whole year) | a manufacturer row `SPx` linked through SportLots' All Brands option; the per-brand SportLots reviews the year-wide Sync Sets leaves behind (NEO-306: SportLots-only names are no longer saved as sets; the reviews stay unsaved, labels never read or asserted); the year's BSC sets filed under the brands / `Unknown` and the prefix-matching ones re-homed to `SPx`. No checklist is fetched. | `tests/set-selector/brand-via-all-brands-narrows-sportlots.spec.ts` — **sole writer** of the year. ✅ Claimed by Jason 2026-09-21 (NEO-237 §0.1); the prefix `SPx` **measured** on PR #272's preview 2026-09-21 — see the Hockey 1997 section |
| Baseball → 2024 → Topps → Topps MLB at Rickwood Field Negro Leagues Collection | none since NEO-330 — RETIRED as a fixture: the reference catalogue holds its Negro League clubs and players, so it no longer raises the team steps the alias flow needs | was `tests/set-selector/checklist-wizard-link-team-saves-alias.spec.ts` (NEO-284, approved 2026-09-16); no flow touches it now |
| Baseball → 1996 → All Brands (the view lists every set of the year; the set is expected under the year's `Unknown` row, as no brand's name prefixes it) → New Haven Ravens Rally Raffle | `Base` — 9 cards (one an NNO raffle entry card), BSC only (the SportLots picker is CANCELLED in-flow), fetched and COMMITTED in-flow by Match Cards' Confirm (NEO-645; NOT pre-synced). On the Tidy Up walk the club `New Haven Ravens` is LINKED to the minted `Loc<token> Ali<token>` on #12 with "Remember … as a name for this team" UNTICKED (no alias; #13 still asks), then on #13 with it on, which saves the alias, and the saved alias links the other six cards by itself (NEO-681; no "Apply to all" is pressed); the two unknown players are left unanswered (Skip and Save for later write nothing). The NEO-574 career rides (checklist-only rows `#901`-`#903`, a second per-worker player) are gone since NEO-645: the set commits its 9 cards | `tests/set-selector/tidy-up-team-link-saves-the-printed-name-as-a-team-alias.spec.ts` (was `checklist-wizard-link-team-saves-alias`) — **sole writer**. ✅ **Approved by Jason 2026-11-09** (NEO-475, replacing Line Up Venezuelan Winter League). Probed: **1 unknown club + 2 unknown players** — see "The TEAM-link alias fixture" |
| Baseball → 1996 → All Brands → Line Up Venezuelan Winter League | none since NEO-475 — RETIRED as a fixture (300 cards, 200 unknown players + 8 clubs) | was `tests/set-selector/checklist-wizard-link-team-saves-alias.spec.ts` (NEO-330); no flow touches it now. Its players' recorded no-matches still back `support/recorded-names.ts` |
| Baseball → 2025 (the whole year) → Topps → Topps Welcome to the Club: 3X MVP | `Base` — 36 cards, BSC only (the SportLots picker is CANCELLED in-flow), fetched and COMMITTED in-flow (NOT pre-synced): the one team step, `Philadelphia Athletics`, LINKED by the operator to the catalogue's 1901–1954 row (remember-box unticked, no alias written); Brooklyn Dodgers linked automatically at the fetch. The year's Manufacturers and Topps Sets syncs are this flow's too: no other flow drills Baseball → 2025 | RETIRED (NEO-645): was `tests/set-selector/checklist-wizard-past-era-team-link-commits.spec.ts` — **sole writer** of the year; replaced by the hand-made `pes`/`per` fixture ("Custom sets"), since a fetch now saves the set before the walk opens. No spec reads or writes the set or Baseball → 2025 now. ✅ **Approved by Jason 2026-10-11** (NEO-330). Measured: **0 unknown players + 1 unknown team** (1 row once its lookup settles) — see "The PAST-ERA team fixture" |
| Baseball → 2026 → Bowman (the whole brand-year) | **setup:** Bowman's Sets synced and its SportLots review SAVED (NEO-306): the set `Bowman Sterling` (+ Base), `All-America Game Autos` under Bowman › `Insert`, every other SportLots-only name under Bowman › `Parallel`; Bowman's Variant Types synced. **inserts flow:** Bowman › `Insert` reconciled and grouped — `Anime Kanji` promoted to a parallel of `Anime`, re-synced; `Anime`'s checklist COMMITTED, which BUILDS all of `Anime`'s parallels (NEO-312). **links flow:** Bowman › `Parallel` re-synced and saved (BSC's `Blue` paired with the filed row); `Blue`'s SportLots link promoted to `Bowman Blue` and folded back; the Parallel row `All-America Game Autos Red Ink` moved under Bowman › Insert › `All-America Game Autos` as the parallel `Red Ink` | `tests/setup.spec.ts` (Sets + review + Variant Types; the paused-mode `Bowman` manufacturer row), `tests/set-selector/bowman-insert-grouping-builds-parallels.spec.ts` (Bowman › Insert's BSC inserts and their grouping), `tests/set-selector/bowman-sportlots-links-move-between-set-parallel-insert.spec.ts` (Bowman › Parallel, `Blue`, `Bowman Blue`, `Red Ink`) — **one sole writer per row**, split from one flow at 570 s of the 600 s kill (NEO-312, owner-approved shape). Requested by the owner 2026-09-21 (NEO-293) |
| Baseball → 2026 → All Brands (the pinned view; since NEO-527 the set is filed under the year's `Donruss` brand, which the seed's year-wide 2026 Sets sync mints from the known-brands list; it sat under `Unknown` before) → Donruss › `Insert` › Retro 1997 Donruss Signature Series Autographs | `Insert` set `Retro 1997 Donruss Signature Series Autographs` — 14 cards `SIG-AM`..`SIG-RL`, BSC only (SportLots paused: the Insert column fills straight from BSC, no Reconcile), fetched twice in-flow, each through Match Cards (BSC and the checklist are two sources, NEO-496): a 13-row upload that is DISCARDED (Match Cards' Cancel, before anything saves), then a 14-row upload with one misspelled name (paired by a near name) that is COMMITTED at Confirm (NEO-645). Its Tidy Up walk links the `Oakland A's` row to the 1968-2024 Oakland Athletics (no alias), answers each card's autograph format ("On-card auto": every card is AU) and Skips a card whose Career tile is up (NEO-656: Save & next would write a stint onto a catalogue player; no "seen" mark exists). **Then (NEO-496, PHASE C) the whole SET:** its stored checklist (an in-memory xlsx in Panini's layout: Base, Base Rated Prospects, their Red runs, Donruss Ballpark Stars Signatures, Unleashed) uploaded, replaced by the same as a CSV, and REMOVED at the end; `Base` mapped (BSC's base with both checklist base sections); `Parallel`'s first visit reconciled and SAVED (BSC's `Red` with the two Red sections); `Insert` re-synced and its reconcile SAVED (the near-miss `Donruss Ballparks Stars Signatures` and `Unleashed` linked to their sections); `Unleashed`'s 22 cards COMMITTED (its 20 paired cards plus two checklist-only rows, `21` Roman Anthony and `22` Kristian Campbell, kept with "Keep all" and saved with no marketplace link; BSC's two football cards, SG-CO and SG-TB, left unkept; its Tidy Up walk left with Save for later, nothing written). NOT pre-synced; see "Baseball → 2026 → Donruss › Insert › Retro 1997 Donruss Signature Series Autographs" below | `tests/set-selector/checklist-published-numbers-differ-pair-by-player-and-the-walk-notes-the-numbers.spec.ts` — **sole writer** of the set, fresh-only. Approved by Jason 2026-11-11 (NEO-490, plan decision J6); the claim widened to the set's Base, Parallel and Insert types by Jason 2026-11-11 (NEO-496, Q8/N4). It shares Baseball → 2026 with the seed's Bowman rows and the Topps Chrome set-checklist fixture, and writes none of them |
| Baseball → 2026 → All Brands (the pinned view; since NEO-527 the set is filed under the year's `Topps` brand, which the seed's year-wide 2026 Sets sync mints from the known-brands list; it sat under `Unknown` before) → Topps Chrome | the SET's stored publisher checklist (a per-attempt PDF in Topps' layout: BASE CARDS, FUTURE STARS, `E2E <TOKEN>`) uploaded and, at the end, REMOVED; Variant Types synced on first entry; `Base` mapped to BSC's base with the checklist's BASE CARDS section; the Inserts column's first sync opens Reconcile Inserts, SAVED (Future Stars linked to BSC's and to the FUTURE STARS section; the token section made its own set, renamed to the single token `<token>`; NEO-625: BSC's `Exposé` insert, BSC id `exposé`, made its own set from BSC's Pending list); the token set's 3 checklist-only cards COMMITTED, then deleted with the token row; Future Stars fetched through Match Cards and DISCARDED (never committed, so its parallels are never built); NEO-708: with the set still card-less, its row's Set Up wizard OPENED (which begins the set's run and its background marketplace fetch, NEO-691) and its Map Base step read in re-map mode, a pick changed and put back, Next pressed with the picks as mapped (no write), then left by "Back to the Set Builder". NOT pre-synced | `tests/set-selector/set-checklist-pdf-topps-chrome-2026.spec.ts` — **sole writer** of the set's checklist, of its token rows and of its Set Up run, fresh-only (the Inserts reconcile, the Base mapping and the run stay; the run-start reset is their cleanup). ✅ **Approved by Jason 2026-11-11** (NEO-496, Q8); see "Baseball → 2026 → Topps Chrome — the set-level checklist fixture" |
| Baseball → 2026 → All Brands (the pinned view; BSC files the set under the brand `Pro Set`, so the option reads "Pro Set Metal Pro Set") → Pro Set Metal | the SET's stored publisher checklist (a per-attempt CSV in Pro Set's foil × colour layout: two subsets and three parallels, 20 rows) uploaded and KEPT; Variant Types synced on first entry (`Insert`, `Proof`); the Inserts column's first sync opens Reconcile Inserts, SAVED with 5 sets (BSC's other 421 inserts left pending, not saved); Group Parallels SAVED (all four under `1989 Pro Set Base`); `1989 Pro Set Base`'s 4 checklist-only cards COMMITTED and its 4 parallels BUILT, the two BSC lists with 185 of BSC's own cards each (NEO-917). NOT pre-synced | `tests/set-selector/set-checklist-foil-colour-pro-set-metal.spec.ts` — **sole writer** of the whole set, fresh-only; the run-start reset is its cleanup. ✅ **Approved by Jason 2026-11-19** (NEO-616); see "Baseball → 2026 → Pro Set Metal — the foil × colour checklist fixture" |
| Baseball → 1990 (the whole year) | Every brand row NB's known-brands list mints for the year (`CMC`, and since NEO-527 the majors, `Topps` among them, whose flagship `Topps` set the flow reads as filed under it), the year's `Unknown` row, and every BSC set of the year filed under one of them; one set (expected `CMC…`) is MOVED to `Unknown` by the operator control and left there. No checklist is fetched, no Base is mapped, nothing is renamed or deleted, and NO row is added to Baseball's shared Years column (1990 is synced, and the drill selects it). | `tests/set-selector/known-brand-files-set-and-operator-move-sticks.spec.ts` — **sole writer** of the year. ✅ Claimed by Jason 2026-09-22 (NEO-294); see the Baseball 1990 section |
| Baseball → 2025 (the whole year) | the year's Manufacturers and year-wide Sets synced cold in-flow (SportLots' Bowman review left UNSAVED); `Bowman Draft`'s Variant Types synced; Bowman Draft › `Insert` reconciled and SAVED (every Ready set, the `Prospect Dual Autographs` family made its own sets by "Keep all"); `Prospect Dual Autographs`' checklist COMMITTED at Match Cards' Confirm (NEO-645); if the Tidy Up walk opens, every card is read and SKIPPED (Skip writes nothing) — no player, team or league minted (NOT pre-synced) | `tests/set-selector/tidy-up-bsc-two-club-team-value-links-both-clubs-never-one-combined-team.spec.ts` — **sole writer** of the year, not self-cleaning (the run-start reset is its cleanup). Owner chose an uncontested set, 2026-10-10 (NEO-333 option B); see "Baseball → 2025 — the NEO-333 dual-team fixture" |
| Baseball → 2025 → Bowman › Bowman Draft › Insert › Bowman Draft Nights Autographs | `Insert` set `Bowman Draft Nights Autographs` — made its own set from the Reconcile Inserts dialog by its exact "Make its own set" button (its four refractor siblings are NOT made sets); its 5 cards (BDNA-SH, -EW, -GF, -KA, -XN, each AU + SN99 in BSC's attribute field) fetched and COMMITTED in-flow (NOT pre-synced); no name is answered on the walk (no player, team or league minted); the part's autograph format answered on the walk's Autograph tile and applied to all, the card the walk opened on changed to sticker on the tile, the format changed in Set details, cleared and answered again from the header, and one other card's `autographed` toggled once by hand (BDNA-KA, or BDNA-EW when the walk opens on BDNA-KA) | `tests/set-selector/tidy-up-autograph-tile-asks-the-format-applies-it-to-all-and-changes-per-card.spec.ts` — **sole writer** of those five cards, not self-cleaning (the run-start reset is its cleanup). ✅ **Approved by Jason 2026-10-14** (NEO-345); shares the YEAR and the Bowman Draft Insert reconcile with the dual-team spec above (a different insert, different rows) — see "Baseball → 2025 — the NEO-345 autograph fixture" |
| Baseball → 2024 → Topps → Topps (the flagship: BSC's Series 1 + 2 set) | `Insert` — Variant Types synced on first entry; the `Insert` reconcile SAVED twice (once built, once re-synced): every Ready set it holds, including `City Connect Swatch Collection Relics (Series One)` linked to SportLots **299607** and `… (Series Two)` linked to **307437**. No checklist is fetched (NOT pre-synced; the `Topps` row itself is the seed's 2024 Topps Sets sync) | `tests/set-selector/reconcile-sportlots-twins-save-each-to-its-own-set.spec.ts` — **sole writer**, not self-cleaning (the run-start reset is its cleanup). ✅ Approved by Jason 2026-10-08 (NEO-325); see "SportLots twin names" |
| Football → 2014 (the whole year) → Topps → Topps (the flagship) | `Base` — the year's Years, Manufacturers and year-wide Sets synced cold in-flow; `Topps`' Variant Types synced; the Base picker CONFIRMED on both sides; the checklist fetched and COMMITTED in-flow through the Match Cards dialog, with BSC's #442 unlinked and then deliberately linked to a SportLots-only card and saved under the SportLots name (live branch); with SportLots paused, the Tidy Up walk (NEO-645) takes the checklist's No Team on #6a and accepts NB's pick (the Chiefs) on #38a; every other card SKIPPED, nothing written (NOT pre-synced) | `tests/set-selector/checklist-team-leader-cards-pair-and-the-walk-settles-the-checklist-team-claims.spec.ts` — **sole writer** of the year, not self-cleaning (the run-start reset is its cleanup). ✅ **Approved by Jason 2026-10-13** (NEO-343/NEO-344) — see "Football → 2014 — the NEO-343 team-leader fixture" |
| Baseball → 2024 → Topps → Topps Chrome › `Insert` › Future Stars (the seed's anchor, for the marketplace listing specs) | none of its own: the seed's Future Stars checklist above (20 cards; no new set, no new row) | `tests/collection/inventory-bsc-listing-2024-topps-chrome-future-stars.spec.ts` is the **sole writer of its BuySportsCards quantities** and `tests/collection/inventory-ebay-listing-2024-topps-chrome-future-stars.spec.ts` of **the first three cards' eBay listings**; `tests/profile/ebay-refusals-and-sign-out.spec.ts` (NEO-555, desktop only) lists the 4th and 5th on eBay; none writes a card, player, team or variant of the set. `tests/collection/inventory-bsc-listing-empty-sheet-names-the-relink.spec.ts` (NEO-807) starts syncing on BuySportsCards with the worker's fake answering every seller sheet read EMPTY (`bscFault.answersEmpty`), so its one boxed copy of the first card never reaches the fake seller: it writes **no** BuySportsCards quantity, only the user's own rows (see the section). All four run in the ordinary shards (NEO-552, NEO-555: both marketplaces are the fake, one seller per test user, nothing shared). ✅ **Approved by Jason 2026-11-09** (NEO-475, replacing 1988 Topps Base, now retired) — see "2024 Topps Chrome › Insert › Future Stars — the marketplace listing fixture" Also READ by `tests/set-selector/checklist-three-sources-link-rows-to-matched-and-unmatched-cards.spec.ts` (NEO-490): **read-only** (it only ever cancels, like `checklist-pairing-dialog-cancel`), WRITTEN and PAUSED until SportLots resumes (section "Three-source Match Cards" below) |
| Football → 2026 → Bowman → Bowman (BSC's "2026 Bowman"; the brand row is hand-made under a SportLots pause) | `Base` — BSC's 200-card base checklist fetched and SAVED in-flow (not by the seed), wizard walked; then `Parallel` › `Chrome` with its Card prefix set to `BCV-` FIRST and its cards BUILT FROM BASE: 200, of which 198 are copies of Base (each linked to Chrome's own BSC card by number with the prefix off BSC's) and, since NEO-917, two are BSC's own Chrome cards Base doesn't have, `#BCV-41 Christian Kirk` and `#BCV-53 Travis Etienne Jr.` (a born card keeps BSC's number, prefix included). NB's numbers on Chrome's copies of Base stay bare (`#26`, never `#BCV-26`). NEO-752: once the spec has boxed #26 and #54 Chrome is collected; the spec then deletes `#BCV-53` through the checklist and its row's `Check for new cards` adds exactly that card back: 200 again. Built by the spec, NOT pre-synced; the tree stays after a run and a rerun on the same seed adopts it | `tests/collection/inventory-bsc-listing-2026-bowman-chrome-prefix.spec.ts` is the **sole writer** of the set's rows and of the **BuySportsCards quantities** of its `Chrome` cards (it writes no other Football row). Like the Future Stars BuySportsCards spec it runs in the ordinary shards since NEO-552 (BuySportsCards is the fake: one account per test user, nothing shared). ✅ **Offered and approved by Jason (the owner), 2026-11-06** (NEO-458) — see "Football → 2026 → Bowman › Chrome — the BuySportsCards card-prefix listing fixture" |
| Baseball → 2010 → Topps → Topps (the flagship) | `Insert` → `Team Bonus` (20 cards), `Silk Collection` (201 cards), `Peak Performance` (100 cards) and `Turkey Red` (100 cards) and, from the prior-year phase, `Peak Performance Relics` (158 cards) — the year's Years, Manufacturers and Sets synced cold in-flow, Variant Types synced on first entry, both fetched BSC only and COMMITTED in-flow (NOT pre-synced). `Team Bonus`: its one unknown name, `Kendry Morales`, moved to Football and added as a new player (Baseball not added to his sports). `Silk Collection`: Morales arrives auto-linked from the set's history, is changed and re-linked from the wizard, the one other unknown name (`Michael Brantley`, a Football player of that name made from `/catalog/players` first) shows the one-namesake suggestion and is SKIPPED. `Peak Performance`: Bob Gibson and Joe Morgan arrive linked as Hall of Famers, Joe Morgan changed and re-linked, the St. Louis Browns LINKED to the catalogue's 1902–1953 row, the other names SKIPPED. `Turkey Red`: the St. Louis Browns arrive linked from George Sisler's stint (NEO-602: a name several eras answer to is settled by the players or asked, never by set history) and the wizard opens on its Save step for that one link, which is confirmed. `Peak Performance Relics`: Rickie Weeks, who is on no 2010 card of the set and has no Baseball namesake, arrives as a SUGGESTION from the 2009 edition ("Last year's edition of this set had Rickie Weeks (Football). Same one?"), linked and saved; its other unknown name is already answered by what `Peak Performance` committed. The Base is never fetched | `tests/set-selector/tidy-up-set-history-links-a-player-across-variants.spec.ts` — **sole writer** of those four inserts and of the year, and of the Football players `Michael Brantley` and `Rickie Weeks`, and (NEO-743) of the global card tags `MANU` and `SER2` (named, dropped, renamed, forgotten). ✅ **Set approved by Jason 2026-11-03** (NEO-424; Team Bonus/Silk Collection chosen by the probe) — see "Baseball → 2010 — the NEO-424 set-history fixture" |
| Baseball → 2009 → Topps → Topps (the prior-year edition of the flagship) | `Insert` → `Career Best Jumbo Jerseys` (54 cards) — the year's Years, Manufacturers and Sets synced cold in-flow, Variant Types synced on first entry, fetched BSC only and COMMITTED in-flow (NOT pre-synced). Its one unknown name, `Rickie Weeks`, is moved to Football and added as a new player (Baseball not added to his sports); every other name is a catalogue row. The Base and every other 2009 variant are never fetched | `tests/set-selector/tidy-up-set-history-links-a-player-across-variants.spec.ts` — **sole writer** of that insert and of the year. ✅ Set approved by Jason 2026-11-04 (NEO-424, rule E1: the prior year's edition suggests a name's player) — see "Baseball → 2010 — the NEO-424 set-history fixture" |
| Football → 1984 (the whole year) → Topps → Topps (BSC's "1984 Topps"; the brand row is hand-made under a SportLots pause) | `Base` — 396 cards. The year's Years, Manufacturers and Sets synced cold in-flow; the Base picker CANCELLED under a pause (confirmed on both sides when SportLots is live); the checklist fetched with its publisher's checklist uploaded first and COMMITTED in-flow by Match Cards' Confirm (NEO-645); the Tidy Up walk that opens is closed with Save for later, so every name and the 28 team-leader disagreements stay as the commit stored them (NOT pre-synced). Then card #355 (Fred Dean) gets Dan Marino under "Also on this card" and loses him again at the end | `tests/collection/smart-binder-secondary-player.spec.ts` — **sole writer** of the year and of every card of the set, and the ONLY spec that puts Dan Marino under "Also on this card" on any card. Not fresh-only: a rerun on the same seed ADOPTS the committed checklist, and its one card write is undone by the body and by its failure hook. ✅ **Set chosen by Jason 2026-11-14** (NEO-528: "1984 Topps Football #355 Fred Dean with a Dan Marino cameo") — see "Football → 1984 — the NEO-528 cameo fixture" |
| Football → 1996 (the whole year) → Unknown (via the All Brands view) → Jimmy Dean All-Time Greats | `Base` (4 cards) and `Mail-In` › `Mail Away Autographs` (4 cards: Tony Dorsett, Steve Largent, Gale Sayers, Bart Starr, the last an autograph on BSC), all of the set's 8 BSC cards. The year's Years, Manufacturers and year-wide Sets synced cold in-flow. `Base` is made by hand through "+ Custom" after BSC (`bscFake`) refuses the column's first Variant Types sync; BSC is back before the wizard opens, and its Fetch LINKS that Base and adds `Mail-In` (NEO-1108). The Set Up wizard's Fetch stores the Mail-In list with nobody reconciling it and Build COMMITS all of it. The pasted checklist (inline in the spec) names the Base cards with their teams and adds three insert sections BSC does not list, `Zenith Legends`, its parallel `Zenith Legends Gold` and a second `Mail Away Autographs` (the Mail-In list's own name, numbered `MA-1`..`MA-4`), all of the same four players and built from the checklist alone. NOT pre-synced; no player or team is created | `tests/set-selector/set-up-wizard-fetch-gets-mail-in-lists-and-build-saves-their-cards.spec.ts` — **sole writer** of the set (NEO-1104), **fresh-only** (a rerun on the same seed fails by name at the refused Variant Types sync; the run-start reset is its cleanup). The "+ Custom" Base under this real set is an exception to R7a's no-hand-made-row-under-a-real-set rule, ✅ **approved by Jason 2027-01-01** for this spec only. Fake-served (rule 1): the catalogue reads and the four Mail-In cards' listings come from the fake's recordings. Under a SportLots pause BSC alone maps the Base; the live path is unwritten |
| Baseball → 2011 → Leaf → Leaf Pete Rose Legacy (BSC's "2011 Leaf Pete Rose Legacy"; the year's Leaf brand row is made by the spec under a SportLots pause) | `Base` — 75 cards, with "Player on every card" STORED on Base before the fetch (Pete Rose as the player, Johnny Bench as a cameo); the checklist fetched with its publisher's checklist uploaded first and COMMITTED in-flow, the four player disagreements answered with the checklist's names, every review name skipped one by one as not a person or not a team (NOT pre-synced). Then `Parallel` › `Printing Plates Black` BUILT FROM BASE (43 cards: the plate's BSC list has 60, 43 of them Base numbers) | `tests/set-selector/every-card-player-before-fetch-leaves-named-cards-blank.spec.ts` — **sole writer** of the set, its Base and Parallel rows and their cards, and of the year's Leaf brand row; the ONLY spec that stores "Player on every card" values on it, and the ONLY spec that lists Johnny Bench under "Also on this card" anywhere. Not fresh-only: a rerun on the same seed ADOPTS the committed checklist and the built parallel. ✅ **Set chosen by Jason 2026-11-15** (NEO-528 scenario 1: "keep them blank") — see "Baseball → 2011 — the NEO-528 every-card player fixture" |
| Baseball → 2026 → Topps → Topps (the flagship; with SportLots paused the year's sync files it under NB's known brand `Topps` (NEO-527), not Unknown) | `Insert` — the column synced from BSC (no Reconcile under a SportLots pause); `Profiles` (25 cards, `TP-1`..`TP-25`) with Ken Griffey Jr. STORED as a cameo on every card before the fetch; the checklist fetched with its publisher's checklist uploaded first and COMMITTED in-flow, every review name skipped (NOT pre-synced). The collector then holds `TP-4` in Main, makes a smart binder for Griffey with Include cameos, and removes both again | `tests/set-selector/every-card-cameo-before-fetch-reaches-committed-cards.spec.ts` — **sole writer** of the 2026 Topps Insert column sync and of `Profiles`' rows and cards; the ONLY spec that lists Ken Griffey Jr. under "Also on this card" anywhere (its `Cameos: 1 have, 24 need` is catalogue-wide). Not fresh-only: a rerun ADOPTS the committed checklist; its binder and copy are removed by the body and by its failure hook. ✅ **Set chosen by Jason 2026-11-15** (NEO-528 scenario 2) — see "Baseball → 2026 Topps › Insert › Profiles — the NEO-528 cameo-before-fetch fixture" |
| Baseball → 2026 → Topps → Topps NPB (BSC's "Topps NPB"; with SportLots paused the seed's year-wide 2026 Sets sync files it under NB's known brand `Topps`, NEO-527) | `Insert` — BSC's 10 inserts STORED by the Set Up wizard's Reconcile inserts step (BSC only, id-keyed; a rerun stores the same 10 rows), then listed in Reconcile and SAVED with BSC's `Nippon Nights` RENAMED to a per-attempt single token `npbr<ATTEMPT_TOKEN>` (a rerun on the same seed adopts that row by either name: a sync never renames an NB row); `Parallel` — the save moves the wizard on to Reconcile parallels, whose own sync may store BSC's 10 parallels. Opening the wizard begins the set's Set Up run and its background lists fetch (NEO-691). Variant Types synced on first entry (`Base`, `Insert`, `Parallel`); the Base is never mapped and NO card is written, so the set stays brand new. NOT pre-synced. The fake's recordings hold the year's sets, the set's variant types and its insert and parallel lists (no card results, none needed) | `tests/set-selector/set-up-wizard-reconcile-inserts-lists-a-bsc-only-store-for-renaming.spec.ts` — **sole writer** of the set (NEO-724), re-runnable without a re-seed; no other spec reads it. Served by the fake BSC (rule 1: registered, no owner approval needed). Not the hand-made `npb`/`nps` sport of the NEO-715 bilingual PDF spec, which never touches this real set |
| Baseball → 2026 → ONIT Athlete → ONIT Athlete Arizona State Sun Devils (the year's `ONIT Athlete` brand row and the set are listed by the seed's year-wide 2026 Sets sync) | The set itself is read first (NEO-859, assert only): the seed's sync gave it `Arizona State Sun Devils baseball` as its whole-set team and that team's league `NCAA` from its name. `Base` — 29 cards (`B-1`..`B-29`), BSC only: Variant Types synced on first entry, the Base picker CANCELLED under a SportLots pause, the checklist fetched with its publisher's checklist uploaded first (`B-1` left out, so its team comes from its BSC listing) and COMMITTED in-flow through Match Cards. `B-1`'s person, Austin Musso, is CREATED in the worker's custom sport (Baseball not added to his sports) on the NEO-645 walk; every other name is left for later (Save for later writes nothing). NOT pre-synced | `tests/set-selector/sport-no-teams-listing-team-holds-back-the-default.spec.ts` — **sole writer** of the set and its cards, **fresh-only** (a rerun on the same seed fails by name at "No cards in this checklist yet."; the run-start reset is its cleanup). ✅ **Approved by Jason 2026-11-19** (NEO-426: "Do both the MLB Network and the Onit sets") — see "Baseball → 2026 → ONIT Athlete Arizona State Sun Devils — the NEO-426 listed-team fixture" |
| Baseball → 2026 → Pulse → Pulse Premier (the `Pulse` brand row and the set are listed by the seed's year-wide 2026 Sets sync; NB's known brand) | `Parallel` — the set's Variant Types (`Insert`, `Parallel`, no Base) and the Parallel type's 13 parallels synced from BSC on first entry, and the Parallel type's chosen source set to `Silver` (NOT pre-synced; no card is fetched, synced or built) | `tests/set-selector/base-parallels-no-base-2026-pulse-premier.spec.ts` — **sole writer** of the set's Variant Types and Parallels column syncs and of the Parallel type's chosen source; the ONLY spec that picks a source on it, and it only ever picks `Silver`. Not fresh-only: fetch or adopt (a rerun on the same seed finds Silver picked and re-picks it through Change). Registered under rule 1 (served by the fake BSC; Jason named the set 2026-11-25, NEO-673: "pick + plan only") — see "Baseball → 2026 → Pulse › Pulse Premier — the NEO-673 chosen-source fixture" |
| Baseball → 2026 → Wild Card → Wild Card Splat Summer Splash | `Insert` — 179 of the 180-card `Rainbow Blue` COMMITTED in-flow (one left out in Match Cards) and its parallel `Rainbow Blue Auto` BUILT from it (179); every `… Auto` grouped under its insert. No `Base` or `Parallel` type on BSC. See its section below | `insert-parallel-numbered-with-an-extra-ending-builds-every-card` (NEO-917, NEO-1107), **sole writer**, fresh-only |
| Baseball → 2026 → All Brands (the pinned view; the seed's year-wide 2026 Sets sync lists it) → Topps Now Road to Opening Day Athletics (BSC's "2026 Topps Now Road to Opening Day Athletics") | `Base` — BSC's 10 cards (`OD-121`..`OD-130`, every one with BSC's attribute `PR921`), BSC only: Variant Types synced on first entry, the Base picker CANCELLED (exactly one marketplace stays attached), the checklist fetched with a PASTED checklist naming the same 10 cards, each `No Team` (no per-card lookup; it prints no print run) and SAVED in-flow (Match Cards sits out: every card pairs at 100%). Whatever Tidy Up walk opens is left with Save for later (no player created, nothing answered). The set's Insert and Parallel types are never opened. NOT pre-synced. The fake's recordings hold the set's filters, Base results and every Base card's listing | `tests/set-selector/bsc-pr-attribute-becomes-unnumbered-print-run.spec.ts` — **sole writer** of the set (NEO-790), **fresh-only** (a rerun on the same seed fails by name at "No cards in this checklist yet."; the run-start reset is its cleanup); no other spec reads it. Served by the fake BSC (rule 1: registered, no owner approval needed) |
| Baseball → 2026 → All Brands (the pinned view; the seed's year-wide 2026 Sets sync lists it) → Panini National Convention Private Signings | `Base` — BSC's 11 cards (`PS-AR`..`PS-TB`, each marked AU), and `Parallel` › `Gold Prizm` — the same 11 numbers and names. Variant Types synced on first entry; over the remote MCP endpoint a pasted checklist (`BASE CARDS`, the 11 cards, every row `No Team`, so no per-card BSC read), Map Base (BSC's listing and the section), the one parallel stored, the Base's autograph format On Card; ONE card (`PS-PS`) added by hand to `Gold Prizm`; `set_build` COMMITS the Base; then `set_build` with `linkRemaining` links the hand-added card and adds the parallel's other ten. The players are the catalogue's, read only; the cards link them and STAND (the next seed is the cleanup). NOT pre-synced | `tests/admin/mcp-set-build-links-remaining-cards-after-a-fetch.spec.ts` — **sole writer** (NEO-1176, rule 1: served by the fake BSC; its Base list and its `Gold Prizm` list were recorded 2027-01-02 for this spec, its Variant Types 2026-11-24), **FRESH-ONLY** (a rerun on one seed fails by name at the "Set up this set" door). Desktop only |
| Tennis → 2026 → All Brands (the pinned view; the year-wide 2026 Sets sync mints `Panini` from the known-brands list and files the set under it) → Panini Instant | `Base` — BSC's 4 cards (`1`..`4`, all Jannik Sinner) fetched with a pasted checklist and SAVED in-flow (not by the seed); the year's other 7 BSC sets are created by the same sync; one of them, `Topps Graphite`, is opened by its Sync link and its Variant Types synced (`Base`, `Insert`, `Parallel`), the other 6 are never opened; the list is also read filtered to Tennis (NEO-791's Sport filter, `?sport=`), which shows the year's Tennis sets alone | **sole writer of Tennis → 2026**, fresh-only: `tests/admin/admin-sets-to-build.spec.ts` (NEO-780). See "Tennis → 2026 — the NEO-780 Sets to build fixture" |

### Football → 1984 — the NEO-528 cameo fixture (Topps › Base, card #355) ✅ chosen by Jason 2026-11-14

`tests/collection/smart-binder-secondary-player.spec.ts` proves a smart binder's "Include cameos" on a
REAL card: #355 Fred Dean, with Dan Marino added under "Also on this card" in the set builder's drawer.
Marino's own card in the same checklist is #123. It replaced the hand-made `cmo<token>` card (Custom sets
below, retired).

* **Fetch or adopt.** The spec drills Football › 1984 › Topps cold, opens `Topps` › `Base` and branches on
  the checklist's own state: empty, it uploads `1984-football-topps-base.csv` (Publisher's checklist
  fixtures below), syncs and confirms Match Cards, which commits (NEO-645); the Tidy Up walk that opens is closed
  with "Save for later", so the 28 team-leader cards whose BSC team disagrees and every name stay as
  the commit stored them; already committed (a rerun on the
  same seed), it adopts the cards as they are. Both branches end on the same unconditional asserts on #355.
* **One card write, undone.** Dan Marino goes onto #355 and comes off again (the drawer's ×), at the end and
  in the failure hook, so the set is left as the fetch committed it. Both read the drawer's `Card description`
  first (`Fred Dean, #355` loaded, then whether it carries `Cameo: Dan Marino`): the chips load after the
  card, so a chip check alone could pass on a drawer that had not loaded yet.
* **Catalogue-wide counts.** A smart binder counts a player's cameos across the whole catalogue (narrowed
  here by the rule's set line), so the spec's exact `Cameos: 1 have, 0 need` holds only while no other
  spec lists Dan Marino under "Also on this card". None may.
* **Catalogue.** Dan Marino is one Football row (b. 1961); Fred Dean is two (b. 1952 and b. 1955). The
  review wizard's handling of the two Fred Deans and of the set's team-leader (`TL`), championship (`CCG`)
  and league-leader (`LL`) cards is not this spec's claim: every staged name is skipped.

### Baseball → 2011 — the NEO-528 every-card player fixture (Leaf › Leaf Pete Rose Legacy › Base) ✅ chosen by Jason 2026-11-15

`tests/set-selector/every-card-player-before-fetch-leaves-named-cards-blank.spec.ts` proves that "Player on
every card" stored BEFORE a fetch never overrides what a listing names: a name entity review rules out as
not a person leaves its card with no player (Jason, 2026-11-15: "No, keep them blank"), a resolved name keeps
its own player, and a stored cameo reaches every committed card either way. It replaced the PROPOSED Dayton
Bombers ECHL entry (Jason: not that set).

* **Why this set.** Every card names Pete Rose or a storyline ("1975 World Champions" #10, "Former
  Teammates" #18, ...), so Pete Rose as the every-card player is a plausible operator choice, and the
  storyline cards are the ruled-out names. #4 names "Pete Rose & Harry 'Pete' Rose".
* **Fetch or adopt.** Empty: Pete Rose and Johnny Bench are stored on Base, `2011-leaf-pete-rose-legacy-base.csv`
  is uploaded, the four player disagreements (#4, #27b, #36, #38b) take the checklist's side, every review
  name is skipped one at a time, #1 (no team: its high school was skipped) is left for later, 75 cards are
  saved. Committed: adopted as it is. Then `Parallel` › `Printing Plates Black` is built from Base (or
  adopted, built): its copies of #10 and #4 are checked.
* **What it cannot show.** No card of this set lists nobody, so the default FILLING a nobody-card is
  `player-on-every-card` (quick-add) plus unit tests; every card has a team claim, so the wizard's "Cards
  with no players" group and titles step never show a ruled-out card (unit-tested; the committed titles are
  asserted instead).
* **Catalogue-wide counts.** No other spec may list Johnny Bench under "Also on this card".

### Baseball → 2026 Topps › Insert › Profiles — the NEO-528 cameo-before-fetch fixture ✅ chosen by Jason 2026-11-15

`tests/set-selector/every-card-cameo-before-fetch-reaches-committed-cards.spec.ts` stores Ken Griffey Jr. as a
cameo on `Profiles` before its 25 cards are fetched, commits them from `2026-topps-insert-profiles.csv`, and
checks `TP-4` (Gunnar Henderson) and `TP-3` (Hank Aaron) keep their own player and carry Griffey under "Also on
this card" and as `Cameo: Ken Griffey Jr.` in the description. The collector then holds `TP-4` in Main, makes a
smart binder "Ken Griffey Jr. · Baseball, and 2026 Topps" with Include cameos, adds `TP-4` from Find cards
(tagged as his cameo), and the cover reads `Cameos: 1 have, 24 need`: all 25 cards carry him.

* **The 2026 brand.** BSC gives no brand, and with SportLots paused no SportLots brand list supplies one;
  NB's known brands (NEO-527, `convex/knownBrands.ts`) file the set under `Topps` rather than Unknown when
  the seed syncs Baseball › 2026 (2026 Bowman's drill). So the drill is `drillToSet` (Baseball › 2026 ›
  Topps › Topps), then `Insert` › `Profiles`. If the brand list changes, the drill fails at the Topps pick.
* **Catalogue-wide counts.** `24 need` holds only while no other spec lists Ken Griffey Jr. under "Also on
  this card"; none may. The binder and the copy are removed by the body and its failure hook.

### 2024 Topps NHL Sticker Collection — NEO-211, sole-writer ⚠️ SUBSTITUTED, NEEDS SIGN-OFF

The owner approved **Hockey → 1972-73 → Topps → "Topps"** on 2026-09-03
(NEO-211 plan of record, decision 5). **That set does not exist in NeonBinder's
synced taxonomy.** Verified live against dev the same day:

* the Years column for Hockey holds PLAIN four-digit years — filtering `1972`
  returns exactly one row, `1972`, and there is no `1972-73`;
* **Hockey → 1972 → Topps returns ZERO sets.** The column settles (its
  `Syncing Sets` panel comes and goes) showing only `Sync Sets` and `+ Custom`;
* **Hockey → 2024 → Topps returns three** — `Topps NHL Sticker Collection`,
  `Topps Now NHL Stickers`, `Topps Now The Gr8 Chase` — and the first carries a
  BSC link plus the variant types `Base` and `Parallel`.

So the SHAPE the plan asked for is available on the same sport and manufacturer,
one year apart, and the flow is written against it. Because rule 1 above requires
owner approval for **every** real set, this substitution is flagged rather than
assumed: confirm it, or name a different set and change the four `env:` values
in the flow's STEP 1 plus the four name literals below it.

It exists to prove one thing that no custom set can express: **a NeonBinder
rename survives a forced marketplace re-sync, and the marketplace's own name
comes back as a suggestion rather than as an overwrite.**

A hand-made Set node carries no marketplace ids, and neither does anything
created under it. A marketplace side is fetched only when the ids that side
needs are present on the ancestors (NEO-239) — so for a hand-made set neither
side is resolvable, neither is fetched, and there is no id to match on, no
marketplace label to disagree with our name, and no forced sync worth forcing.
The feature only exists where a real marketplace holds an opinion about what the
row is called.

`setName` is a **BSC-only level** — the SportLots adapter returns
`success: true, options: []` for it by design — so a renamed set can only ever
disagree with one marketplace, and the flow's `1 suggestion` assertion is exact
rather than data-dependent.

**What the flow does, and what it leaves behind** (this IS the contract):

| | |
| -- | -- |
| drills | Hockey → 2024 → Topps → `Topps NHL Sticker Collection`, all four levels COLD (see `drillToColdManufacturer` in support/set-builder.ts) |
| writes | renames the set row to `TCG`, forces `Sync Sets`, then ACCEPTS BSC's suggestion |
| leaves | the set named **`Topps NHL Sticker Collection`** again — accepting restores the baseline, so the flow is idempotent |
| never touches | cards, players, teams, or anything below `Variant Types` |

The flow tolerates a run that died between the rename and the accept (the row
left as `TCG`) by selecting on the regex `Topps NHL Sticker Collection|TCG` and
skipping the rename when the row already reads `TCG`. CI never needs that:
`tests/setup.spec.ts` resets the set-builder tables at the head of every run, so the set
is always re-synced from BSC under its own name.

**Sole writer.** Exactly ONE flow may ever touch this set. A second would race
it on `selectorOptions`, which is global and unscoped, and the whole point of
the fixture is a rename that is observable for the duration of one sync.

**Cost.** Four cold syncs on a fresh deployment — years, manufacturers, sets
(one `syncSetsAcrossManufacturers` call for the whole year) and variant types —
plus the forced `Sync Sets`. Measure it before adding anything to this flow; it
is budgeted against the 600s per-flow kill in `run-e2e-queue.sh`.

**Two taxonomy facts this fixture pinned down**, both worth knowing before
choosing any future real set:

* ~~`EntitySelector` renders a column's search input only above 8 entries.~~
  **Superseded by NEO-224:** every open column renders exactly one search box
  (the column's combobox and the cascade's focus target) — loading, empty or
  full. So the box is no longer a "this column has rows" signal: gate on the
  column's LISTBOX (`id: "<Column title>"`, rendered only once the column holds
  a row), or type the row's name first and wait for the filtered row under the
  box. (`BaseSetPicker`'s own search boxes keep their above-8 rule.)
* An **empty** column renders its `Sync <X>` / `+ Custom` buttons immediately and
  only switches to the `Syncing <X>` panel once `ensureSelectorOptions` has
  round-tripped. So "the idle button is visible" is NOT proof the column has
  data — a probe on 2026-09-03 dumped an empty Sets column at exactly that
  moment. `drillToColdManufacturer` (support/set-builder.ts) waits out the `Syncing <X>` panel
  before gating on content, for that reason.

### 1996 Score — approved for NEO-137, sole-writer

Added with owner approval for NEO-137 Phase 5. It is the ONLY set in the
catalog that exhibits the shape the feature exists for, so the feature cannot
be end-to-end tested without it:

| source | set | cards |
| -- | -- | -- |
| BSC | Dugout Collection Artist's Proofs Series 1 | 110 |
| BSC | Dugout Collection Artist's Proofs Series 2 | 110 |
| SportLots | Dugout Collection Artists Proofs | 220 (`#A1-`, `#B1-`) |

BSC splits the Artist's Proofs into two series; SportLots carries one combined
set. Proving that ONE NeonBinder set can map to BOTH BSC sets and that single
SportLots set is the acceptance criterion of NEO-137, and no other registered
set can express it.

**What the flow leaves behind** (this IS the contract — the flow reconciles on
every run, so these are the values it re-establishes):

| | |
| -- | -- |
| NB insert rows | exactly ONE, built as `Dugout Collection Artists Proofs` |
| its BSC mappings | both series |
| its SportLots mappings | the one combined set |
| its card checklist | **220** cards, every one paired across both marketplaces |
| its FIRST card's name | carries a `NB203-<ATTEMPT_ID>` marker (NEO-203, below) |
| its NB insert row's name | carries a ` NB211-<ATTEMPT_ID> Hologram Foil Rainbow Refractor Edition` suffix (NEO-211, NEO-535, below) — applied at STEP 3b, BEFORE the card fetch (NEO-335 Phase 2) |
| its NB insert row's `Set name in titles` | `DCAP<token>`, written by the commit from the wizard's Card titles step (NEO-335 Phase 2, NEO-535, below); every card title the commit writes opens with it |

**NEO-203 — the flow now re-syncs the set once more before it ends.** Its
STEP 7 edits the first card's name in NeonBinder, re-fetches the same
checklist, and declines the marketplace's competing name in the re-sync review
dialog. Two consequences worth knowing:

* The set is left with **220 cards still**, but the first card's NeonBinder
  name carries the run's `ATTEMPT_ID` marker. Nothing else reads that card, and
  `tests/setup.spec.ts`'s reset clears it at the head of every run, so it accumulates
  only across local re-runs that skip a reseed.
* This is the ONLY end-to-end coverage of the re-sync content-diff review, and
  it lives here rather than in its own flow because the costly part of testing
  a re-sync is having a committed marketplace-backed set to re-sync — which
  this flow has just built, and which the sole-writer rule below forbids a
  second flow from building.

**NEO-335 Phase 2 / NEO-535 — the Card titles step and "Set name in titles".**
A card under an insert row carries the insert's name in its title's
description, which the title builder never cuts (NEO-535), so the flow renames
the insert row to its NB211 marker plus a filler tail (` Hologram Foil Rainbow
Refractor Edition`) at STEP 3b, BEFORE the first card fetch (the rename used to
open STEP 8): the description alone is then over 80 characters, every card's
title is still over the cap after every cut, and the wizard's `Card titles`
step is certain. STEP 4b asserts the `Set name in titles` box opens prefilled
with the builder's description (`1996 Score <renamed>…`, over 80, so it "sits
out"), replaces it with `DCAP<token>`, asserts `Every title fits now.`, and
saves; STEP 5 reads a stored card's title opening `DCAP<token> `. So the insert
row also ends with `metadata.listingShortName = DCAP<token>`, and all 220 card
titles open with it. Nothing else reads either.

**NEO-535 — what the flow leaves behind when SportLots is PAUSED (the other branch).**
The table above is the LIVE contract. With SportLots paused nothing reconciles, so the
two BSC series stay two NB rows and the flow proves the Card titles step on ONE of
them (it would otherwise run only behind the SportLots-live branch, SL being down):

| | |
| -- | -- |
| NB insert rows | TWO: `Dugout Collection Artist's Proofs Series 2` (BSC's own name, never fetched) and Series 1 **renamed** to `Dugout Collection Artists Proofs Hologram Foil Series II` (a FIXED 56-character string, no minted token, so the title arithmetic is exact on every runner) |
| Series 1's checklist | **110** cards, BSC only, fetched with `1996-score-insert-dugout-collection-artists-proofs-series-1.csv` uploaded first (see "Published-checklist fixtures": every row names a team, so BSC is asked for no card one by one) |
| its `Set name in titles` | `1996 Score Dugout Collection Artists Proofs`, written by the commit from the wizard's Card titles step |
| three cards the flow reads back | #104 LaTroy Hawkins (a title typed by hand), #106 Derek Jeter (fits with full names: the builder's own title, untouched by the box), #107 Michael Tucker (lost "Michael": opens with the box text); #76 Todd Hollandsworth runs over 80 after every cut |

The arithmetic is the title builder's (`assessListingTitle` over the captured file, with the
description `1996 Score <name>` at 67 characters): of the 110 cards 65 fit whole and 45 are
LISTED on the step (all but one lost a first name; #76 runs over 80; under the step's
50-row cap, so every row is drawn). Three names the catalogue lacked on 2026-11-14 (Frank
Rodriguez first) opened the wizard on a name step; on a deployment that already holds
them the wizard opens straight on Card titles, and the flow accepts both. Measured on a
per-worktree deployment, SportLots paused, 2026-11-14: 20 s desktop, 21 s mobile, `Saved
110 cards` inside the 7 s budget. Sole writer, fresh-only, exactly as the live branch: a
second run on one seed fails at the Series 1 row's original name, by name.

**NEO-211 — the flow now also re-syncs the INSERT LEVEL once, after all of
that.** Its STEP 3b renames the single insert row (appending ` NB211-<ATTEMPT_ID>`);
its STEP 8 then forces `Sync Inserts`, saves the reconcile dialog with no edits, and then
DECLINES both marketplaces' competing names in the new Name Suggestions dialog.
Consequences worth knowing:

* The set still ends with **exactly ONE** insert row and **220** cards. Only the
  insert row's NAME changes, and it changes to a per-attempt marker for the same
  reason the NB203 card marker does — it has to be unmistakably ours and unique
  to the run. `tests/setup.spec.ts`'s reset clears it at the head of every run.
* The row also ends with `declinedUpstreamLabels` set on both sides, which is
  what makes the marketplace stop suggesting those names. Nothing else reads
  that field.
* This is the ONLY end-to-end coverage of the DECLINE half of the selector-sync
  suggestion dialog (Accept is covered on 1972-73 Topps Hockey, below), and of
  `storeReconciledOptions` being additive across a re-sync. It lives here for
  the same reason STEP 7 does: the costly part is having a committed,
  two-BSC-source insert row to re-sync, and the sole-writer rule forbids a
  second flow from building one.

**NEO-219 — STEP 9 opens the detach confirm on one BSC source and CANCELS.**
It presses the `×` on `Dugout Collection Artist's Proofs Series 1`, reads back
"110 cards were fetched from it" (the per-SOURCE count, which only this
two-source set can distinguish from the row's 220 total), and then presses
Cancel. **Nothing is detached.** The set is left with both BSC sources, the one
SportLots source and 220 paired cards — exactly as STEP 8 leaves it. This step
lives here for the same reason STEPs 7 and 8 do: the shape it needs (one NB row,
two sources, a known split) exists nowhere else, and the sole-writer rule below
forbids a second flow from building it.

220 is also the fan-out regression guard. BSC does not OR multi-value facets:
before `fetchBscChecklist` fanned out one request per source set, this exact
configuration returned 200 OK with zero rows and the UI reported "0 BSC cards".
A count of 110 means only one BSC source was fetched. Do not loosen it.

**Sole-writer, not read-only.** Unlike the Topps Chrome anchor, this set is NOT
pre-synced by `tests/setup.spec.ts` and is NOT read-only: the reconciliation IS the
thing under test, so the flows must perform it.

Exactly ONE flow may ever touch this set —
`tests/set-selector/inserts-1996-score-one-nb-set-two-bsc-sources.spec.ts`. Adding a second would
reintroduce the cross-runner interference the read-only rule exists to prevent.

It was briefly split into a producer/consumer pair on the old `provides:`/`requires:`
dependency graph. That was wrong, and the graph is gone (NEO-260): nothing
schedules one flow after another. `run-e2e-queue.sh` enqueues in LPT order
(alphabetical without timing history) and 8 runners claim from a shared queue
with no dependency handling. Any flow in that queue must be independent of every
other. Keeping it out of `tests/setup.spec.ts` also means its sync cost is paid by one
flow rather than added to every run's seed.

**No other real set exists in the suite.** If a flow needs marketplace-backed
data that isn't in the table above, it must either sync it itself (and accept the
30–90s cost, with owner approval) or — far more often the right answer — use a
per-worker custom set (see below).

### 2026 Bowman — setup + two concurrent flows, one sole writer per row (NEO-293, NEO-300, NEO-305, NEO-306, NEO-308, NEO-312)

Baseball → 2026 → Bowman is written by `tests/setup.spec.ts` and two flows that run
CONCURRENTLY against the same preview. Together they prove, in order, where
each marketplace "set" of the brand belongs in NB and that the operator can
move rows across that line with their links intact. Claim numbers are the
merged flow's (`flagship-colour-is-a-parallel-both-ways`, retired by the
NEO-312 split):

| claim | proved by | steps |
| -- | -- | -- |
| 1 — Sync Sets mints nothing; the review files it | `tests/setup.spec.ts` (its 2026 Bowman step, last in the seed) | 1 |
| 2–3 — Insert reconcile, Group Parallels, re-sync; the parallel build | `tests/set-selector/bowman-insert-grouping-builds-parallels.spec.ts` | 2–9 |
| 4–5 — `Blue` pairs, Promote / Make parallel of; Make insert of… | `tests/set-selector/bowman-sportlots-links-move-between-set-parallel-insert.spec.ts` | 10–14 |
| 9 — a moved SportLots link is never re-created by a later sync (NEO-312) | `tests/set-selector/bowman-sportlots-links-move-between-set-parallel-insert.spec.ts` | 15–16 |
| 10 — only an insert opens the sub-variants column: none under `Parallel`'s `Blue`, `Add custom Sub-Variants` under `Insert`'s `All-America Game Autos`, which holds `Red Ink` (NEO-334; NEO-425: the column shows only for an insert that has sub-variants, and has no Sync; reads only, no new write) | `tests/set-selector/bowman-sportlots-links-move-between-set-parallel-insert.spec.ts` | 10, 16 |

1. Sync Sets mints no SportLots-only set; the brand's review (the pill `N
   SportLots sets to sort`) files them — every row under Bowman › Parallel in
   bulk, `Bowman Sterling` as its own set, `All-America Game Autos` under
   Bowman › Insert (NEO-306).
2. Bowman › Insert — populated by the review, so an explicit `Sync Inserts` —
   reconciles BSC's inserts with SportLots'; `Anime` and its parallels become
   NB sets ("Make its own set", "Keep all"); Group Parallels nests `Anime
   Kanji` under `Anime` — over 200 suggestions, so the one Save goes out as
   several calls and a re-open finds nothing left to suggest (NEO-308); a
   second `Sync Inserts` leaves the grouped rows alone (NEO-293, NEO-300).
3. The promoted `Anime Kanji` keeps its BSC id as a working source and is
   built from its insert (NEO-312): Fetch from Marketplaces on `Anime` saves
   cards, the save builds all 4 of `Anime`'s parallels one at a time,
   `Anime Kanji` is built with cards, and its chip — tagged as a
   BSC variant, no "Needs re-mapping" — counts > 0 cards through its own slot
   (NEO-293, NEO-312).
4. Bowman › Parallel's sync pairs BSC's `Blue` with the review's `Blue`;
   `Promote to set` and `Make parallel of…` move that link out and back
   (NEO-305).
5. `Make insert of…` moves the review's Parallel row `All-America Game Autos
   Red Ink` under Bowman › Insert › `All-America Game Autos` as the new
   parallel `Red Ink` (NEO-306).

**History.** It was two flows until 2026-09-25, merged into one (owner
decision, NEO-306) because an insert column auto-syncs only when EMPTY and
whichever wrote Bowman › Insert first broke the other's first reconcile. The
one flow reached 570 s of the 600 s kill (CI run 36524859308), and NEO-312
split it again along lines that are measured disjoint (below), with the one
brand-wide write both halves need — Sync Sets and the review — moved into
the seed, where nothing races it. Every assertion of the merged flow is kept.

**Why the split is safe — the write sets, measured (code read + CI Convex
logs, NEO-312).** Flows run concurrently against one preview and set data is
global, so each brand- or set-wide write was checked for the rows it touches
and for a client-side plan that could go stale under the other flow:

| write | rows it touches | a stale client plan? |
| -- | -- | -- |
| SportLots review save (setup) | the brand's review rows → one set + rows under the Insert / Parallel types (`slSetReview.ts:653`, logged `sl_review_rows_under_type`: insert 1, parallel 40 + 39) | n/a — the seed runs alone |
| Sync Inserts reconcile (inserts flow, STEPS 2, 5b) | the Insert type's own children only, read fresh at save (`setReconciliation.ts:1505`); changed fields only, never `children` of a child (`:2127-2129`); the type's `children` by UNION (`:2137-2146`); rows elsewhere in the type's subtree HELD, never written (`selectorSyncStore.ts:487-517`; logged `selector_sync_held_elsewhere`, level `insert`) | seeds every existing insert into Ready (`setReconciliation.ts:1397-1398`) — re-stores `All-America Game Autos` as is; a parallel the links flow adds under it is a CHILD, never named, so it survives |
| Group Parallels Accept all + Save (inserts flow, STEP 4) | only the rows the plan changed (`ParallelGroupingModal.tsx:331-357`); every parent's `children` re-read and unioned at save (`selectorOptions.ts:7384-7392`); one variant type's tree (`selectorOptions.ts:7183`) | none: `Red Ink`, if present, is a parallel with an unchanged placement, so it is not in the diff |
| Sync Parallels reconcile (links flow, STEPS 10 and 15) | the Parallel type's own children (same store) | **seeds the Red Ink source row into Ready**; a Make insert of… landing while it is open would make the save re-create that row (`existingId` matched against siblings only, `setReconciliation.ts:1379-1385`; held-elsewhere is per variant type, `selectorSyncStore.ts:504-517`) — **so STEPS 10 and 14 are one flow, in that order**. **STEP 15 is the regression proof of the production bug this path had**: after Make insert of…, a plain later `Sync Parallels` re-created the moved row (the single-platform store auto-stored it; the two-sided reconcile auto-paired it into Ready). NEO-312 makes the save withhold any id a row anywhere in the set or brand already holds, and the client stop auto-storing or auto-pairing a held id |
| Promote to set (links flow, STEP 11) | `Blue` (`setParallelConversion.ts:1139`), a minted set + Base under the brand (`:1091`) | none outside the links flow |
| Make parallel of… (links flow, STEP 12) | `Blue` (`setParallelConversion.ts:702`), deletes the empty set + Base (`:785-786`) | none outside the links flow |
| Make insert of… (links flow, STEP 14) | a NEW parallel under `All-America Game Autos` (`setInsertConversion.ts:1170` → `:970-985`, parent `children` by union), the source row deleted (`:1256`) | its `Where it goes` list is a reactive query over the Insert type's inserts (`MakeInsertControl.tsx:230`) that the inserts flow's saves reshape — a UI race, not a data one: the pick is retried once, result-keyed |

The inserts flow never writes the Parallel type, `Blue`, a set, or the
review's `All-America Game Autos` subtree; the links flow never writes an
insert-level row. The Sets column gains `Bowman Blue` for the seconds
between STEPS 11 and 12; the inserts flow selects `Bowman` by its exact
name under the column's search box, so a transient sibling set is inert.

**Why this set.** Every claim needs what the marketplaces ANSWER: a REAL BSC
insert whose REAL BSC parallel word-prefixes it (so Group Parallels suggests
the nesting — maestro-web cannot drive the modal's drag), a brand whose
flagship BSC lists AND whose colours SportLots lists as sets, and SportLots
names that belong under an insert. Observed on production by the owner,
2026-09-21/24: BSC lists the sets Bowman, Bowman Chrome, Bowman Sapphire
Edition; under Bowman › Insert, `Anime` and its parallels `Anime Kanji`,
`Anime Black Refractors`, `Anime Red Refractors`, `Anime SuperFractors` as
insert-level variantNames; SportLots carries `Chrome Anime Kanji` (id 378117)
among ~479 sets for the year, plus the colours and the All-America products.
The alternative — nesting BSC-synced rows under a hand-made parent on 1996
Score — was rejected by the owner: a hand-made row must never anchor
marketplace data, and the harness must never dictate the data shape.

| | |
| -- | -- |
| drills | setup's drill is COLD on a fresh preview; under the pause it hand-makes the manufacturer row `Bowman` (the cold util's guarded create) and then selects the set once to sync its Variant Types. The two flows' drills are WARM and pass no `CREATE_MANUFACTURER` — setup is that row's sole writer, and two concurrent guarded creates could mint it twice |
| review (live) | bulk: every row → Bowman › `Parallel` (picking Bowman force-syncs its Variant Types inside the dialog, additive); row tick + bulk: `All-America Game Autos` → Bowman › `Insert`; per row: `Bowman Sterling` → its own set; saved at the 7000 bar |
| Insert reconcile (live) | `Sync Inserts` (the column holds the review's row); filters Ready and BSC to "Anime"; `Anime` its own set when Pending; the BSC filter cleared, then "Keep all" on the WHOLE BSC column — every pending BSC insert its own set (NEO-308; it was the "Anime"-filtered column before); **saves every Ready set** (the review's row comes back restored) |
| grouping | Group Parallels → `Accept all suggestions (N)` with N ≥ 201, asserted → `Save N changes` → the modal closes within 7000 (the save cut into ≤200-entry calls, NEO-308); every prefix pair nests, `Anime Kanji` and the other Anime parallels under `Anime`; a re-open reads `No changes yet` with no Accept-all button (every chunk landed) and leaves through Cancel |
| re-sync (NEO-300) | "Sync Inserts" again; live the reconcile re-opens and is saved with no edits, paused the single-platform store runs; both say "N already grouped as parallels. Leaving those be." and do not re-create a grouped row as an insert |
| fetch | on the INSERT `Anime` (NEO-312 — a parallel's checklist is built from its insert, never fetched): the pairing dialog when SportLots paired a set with it, the one-marketplace path otherwise (always, paused); the review is drained with "Skip remaining names" (no players created) |
| lookup hold (NEO-661) | the uploaded file leaves `#98` (CeeDee Lamb)'s team cell BLANK, so the fetch asks BSC for that one card's team; the spec's `bscFake` rule answers that `card-listing` read 429 (Retry-After 600 s, `times: 5`; this worker's own gate, NEO-628), so the card waits on the lane ("Still looking up teams for 1 card."). After the walk no card is pink and no "Building parallels of Anime" line shows (axe on that state); the fault and gate are cleared and the operator presses "No Team for this card" in `#98`'s drawer, and the build starts by itself. No `card-listing` answer is recorded for Anime (none needed: the lane never gets a turn before the release, and finds the card stamped after it). `#98` was chosen because the Baseball catalogue does not hold him (every `BA-` player is a catalogue player whose one team the save fills, which ends the wait), he has one card in the set, and his only copy is Anime Kanji's, whose titles fit either way. Measured, own deployment, SportLots paused, 2026-11-24: the walk 17 cards, ~15 s; the whole flow 124 s |
| parallel build (NEO-312) | the save starts the automatic build of `Anime`'s parallels in `Anime`'s own child order, one live fetch per parallel on the sides THAT parallel holds, and the flow lets it run to the end — all 4 built (CI 36516143308: 7 / 29 / 29 / 29 cards, ~3s for the run); the finished heading `Anime parallels — N built` and `Anime Kanji — Built N cards` are asserted; Stop is never pressed (unit-tested); `Anime Kanji`'s BSC chip then counts > 0 cards through its own slot and its Sync slot reads `Rebuild from Anime` |
| Parallel reconcile (live) | `Sync Parallels` (the column holds the review's rows); BSC's `Blue` lands on the review's restored `Blue` row (attached by id, the NEO-306 reconcile fix); every Ready set saved |
| promote / fold | `Blue`'s SportLots link → the set `Bowman Blue` (the row stays: BSC holds it) → `Make parallel of…` folds it back onto `Blue` |
| make insert | Bowman › Parallel › `All-America Game Autos Red Ink` → Bowman › Insert › `All-America Game Autos` › new parallel `Red Ink` (the dialog's `Find an insert` filter used when the list is over 12) |
| re-sync after the move (NEO-312, claim 9) | STEP 15: `Sync Parallels` again on Bowman › Parallel (live: the reconcile opens and every Ready set is saved; paused: the single-platform store, `Stored N variants (single platform)`), then `All-America Game Autos Red Ink` searched in the column — `No matches found` (the positive) and the row absent. STEP 16 (live): Bowman › Insert › `All-America Game Autos` › `Red Ink`, its SportLots chip (`Remove …Red Ink`) pressed, the confirm reads `Detach SportLots "…Red Ink"? …`, Cancel — the link is still on the moved row. The Inserts column is read in either shape (one row before the inserts flow's reconcile, ~140 after) |
| paused | no review, no pill; Insert and Parallel fill from BSC alone; grouping, re-sync, chip and one-marketplace fetch as live; `Blue` offers no Promote, and the SportLots-only claims have no paused form |

**What the three leave behind** (fresh-only; the scripted reset removes it
all at the head of every run):

| | |
| -- | -- |
| sets | `Bowman Sterling` (+ Base holding its SportLots id); no `Bowman Blue` |
| Insert | every set the Insert reconcile saved, with the ids the sync gave it — every pending BSC insert among them (NEO-308); every word-prefix pair nested by Accept All (`Anime Kanji` a parallel under `Anime`, its BSC slot tagged `variantName`); `All-America Game Autos` with the parallel `Red Ink` |
| Parallel | every SportLots-only colour the review filed, plus BSC's parallels; `Blue` with BSC + SportLots links; NO `All-America Game Autos Red Ink` (moved by STEP 14, and a second Parallels sync, STEP 15, did not bring it back) |
| `Anime` checklist | COMMITTED, every card from BSC (plus SportLots' when paired); its unknown names SKIPPED, so no players or teams are minted |
| `Anime`'s parallels | all 4 built as copies of `Anime`'s cards (NEO-312), each copy linked to its parallel's OWN BSC (and SportLots, when paired) card. NEO-535: the flow then presses `Rebuild from Anime` once, on `Anime Red Refractors`, so its copies are 29 fresh ones; `Anime Black Refractors`' 29 titles carry the flow's "Set name in titles" box (see the NEO-535 section below) |
| `Anime`'s #98 | NEO-661: "No Team for this card" (stamped by the operator in the drawer; the file left its team blank and BSC's lookup was refused), so its Kanji copy carries No Team |
| `Anime`'s BA-3 | NEO-535: its title is HAND EDITED to `2026 Bowman Anime Murakami #BA-3` (the one card write the flow makes on the insert's checklist) |
| the renames | NEO-535: `Anime Black Refractors` and `Anime Red Refractors` are renamed to long names during the flow and renamed BACK before it ends; a failed run leaves them renamed, which the next seed removes |
| `Anime Black Refractors`' BA-1 | NEO-581: its title is the operator's own, `2026 Bowman Anime Black Oh #BA-1`, saved through the Card titles dialog |
| never touched | Base, any other checklist, any card edit but BA-3's title (NEO-535), Black's BA-1 title (NEO-581) and #98's No Team (NEO-661) |

**NEO-535 — parallel copies and the Card titles dialog, proved HERE.** The
inserts flow owns the claim because it is the one spec that builds real
parallels from a real insert with names it controls (`Anime` is committed from
`fixtures/checklists/2026-bowman-insert-anime.csv`, 29 `BA-` cards on each
parallel). A copy's description is `2026 Bowman Anime ` + the parallel's name
and the builder never cuts a description word, so the parallel's NB name sets
whether a title can fit (arithmetic from the product's own builder over the
CSV; the same code runs in the spec):

| | |
| -- | -- |
| the ticker's dialog | BEFORE `Anime`'s cards are fetched, `Anime Black Refractors` is renamed `Anime Black Refractors Hologram Collectors Anniversary Platinum Rainbow Foil Edition` (description 102): every one of its 29 copies fails. The build ends, `Card titles` opens by itself listing that parallel ONLY (the other three fit), a shorter `Set name in titles` (`2026 Bowman Anime Black`) reads `Every title fits now.`, Save writes it. NEO-581: before the box, BA-1's own title (`2026 Bowman Anime Black Oh #BA-1`) is saved alone, and the ticker's `Fix N card titles` and its built line's `N titles need a fix` drop from 29 to 28; after the box save both leave the ticker (focus parked on it), and nothing after a reload offers them. The parallel then opens with titles that start with the box text, BA-1 holding its own title, and no `N need you` or `Fix card titles` |
| the carried hand edit | `Anime`'s BA-3 title is edited to drop the first name; `Anime Red Refractors` (renamed `Anime Red Refractors Hologram Foil Anniversary Ice`, description 62, with its 29 cards, each `/5` on BSC, NEO-1107) is rebuilt: BA-3 is the one card whose builder title would lose "Munetaka" and whose edit, re-headed, comes to exactly 80, so its copy reads `2026 Bowman <renamed parallel> Murakami #BA-3 /5` and is NOT in the dialog; BA-12, BA-19, BA-20 and BA-29 (the four longest names) are. `Not now` writes nothing; after a reload the parallel's checklist offers `Fix card titles` and opens the same four |
| why a SECOND parallel | once a parallel holds the box, step 1 of the title order (the builder's title with the box) fits and wins, so a hand edit is never reached; the carried edit only matters on a parallel with no box, which is why it is proved on a parallel no one has fixed |
| after | both renamed back to their BSC names |

A change to the CSV, the builder's cut order or either name's length moves
the counts (29, 4) and the 80-character edge; re-run the arithmetic (the
spec's comments name it) before editing any of them.

**One sole writer per row, fresh-only.** No other flow may drill into 2026
Bowman. A local re-run of either Bowman flow needs a fresh seed (reset +
`tests/setup.spec.ts`): the inserts flow's first reconcile and the links flow's
Promote both assume the seed's state.

**NEO-308 (the chunked Group Parallels save) is proven HERE, not in a flow of
its own.** Owner's call: live, on 2026 Bowman ("it has plenty"), not a seed
and not UI-built rows. It lives in the inserts flow, the sole writer of
Bowman › Insert's BSC inserts: Bowman › Insert only exists once that flow's
reconcile has run, the queue orders nothing, and the grouping it would save
is the one STEP 4 there saves. Re-runnability is the flow's
existing one — `tests/setup.spec.ts`'s reset at the head of every run; nothing
undoes a grouping inside the run, and nothing needs to:

* there is no bulk ungroup — a demotion is one `✕` or one `Select <row>`
  tick per row (maestro-web holds no Shift, so no range select), ~2s a tap,
  so undoing 200+ rows is 400s+ of taps;
* a re-sync leaves grouped rows alone by design (NEO-300);
* the only other reset is the scripted one (R7: never a flow step).

What NEO-308 needed from the fixture: a plan PAST 200 entries. Kept to the
"Anime" family, STEP 4 read `Accept all suggestions (130)` / `Save 130
changes` (green CI 36324889198; 141 in 35948573036) — one call, proving
nothing. STEP 2 now keeps the WHOLE pending BSC column (~140 of the 297
items BSC answers for Bowman's insert level, same run), the shape the
operator met on production (`Accept all suggestions (212)` → `Save 259
changes` → refused). ⚠️ NOT YET MEASURED: the resulting suggestion count
(STEP 4 asserts ≥ 201 and fails by name below it), the ~290-set reconcile
save and the 200+-entry grouping save against the 7000 bar, and whether BSC
lists a name the review already filed under Insert (a second
`All-America Game Autos` would make STEP 14's `Add to …` ambiguous).
Record them here after the first run.

**MEASURED 2026-09-25 on PR #288's Convex preview** (local Vite → the
preview; the review read out of `slSetReviews`, the rest from the flow's own
step timings):

* **the review: 81 SportLots-only names** (the pill read 81 and `Apply to 81
  selected`), brand-stripped, in folded order: `All-America Game Autos`,
  `All-America Game Autos Red Ink`, `Base Set`, the colours (`Black` …
  `Yellow Pattern`, 26), `Bowman Logo Pattern`, the `Bowman Sterling` family
  (12), `Prospects` (33), `Printing Plates …` (4), `Rookies and Veterans
  Autos` (8). **There is no bare `All-America`** (the first guess): the row
  filed as its own set is `Bowman Sterling`, a product of its own, which
  keeps its name as the set (`candidateDefaultName` adds no prefix to a
  label that already starts with the brand). So the save files **1 set, 79
  parallels, 1 insert**.
* Bowman's variant types: `Base`, `Insert`, `Parallel` — the names both old
  flows' green runs already read.
* the review save: the toast landed **0.71s** after the Save tap's ~2s — well
  inside 7000;
* the in-dialog Variant Types sync (forced, BSC + SportLots): **7.8s** against
  its 60000 marketplace ceiling;
* the Inserts reconcile opened in 7.3s and saved in 1.1s; the re-sync opened
  in 6.8s and saved in 1.0s;
* the checklist's own writes: the Match Cards close **1.06s** and `Saved N
  cards` **0.36s** after Confirm & Save — both now on the 7000 bar (they were
  60000 by inheritance);
* STEP 10's pairing landed: the Parallels column lists `Blue` with both `SL`
  and `BSC` badges (the NEO-306 reconcile fix attaching BSC's `Blue` to the
  review's row by id).
* still to read on the next run: STEP 14 (the Make insert of… path toast and
  whether "Where it goes" crossed 12 choices).

**Two traps the first runs found** (both fixed in the flow):
* the flow's `name:` was 417 bytes; Maestro names a debug directory after it
  and Linux refuses a path component over 255 bytes, so CI run 36164550212
  lost the flow before its first command (`File name too long`);
* the review's picker LISTS carry a React `useId` DOM id, which shadows their
  aria-label as Maestro's resource-id — the flow takes each list's option
  nearest below its trigger instead of naming the list.

`ensureSelectorOptions` has no "already syncing" guard; with one flow on the
brand-year nothing races it any more.

### Baseball → 2025 — the NEO-333 dual-team fixture (Bowman Draft › Insert › Prospect Dual Autographs)

`tests/set-selector/tidy-up-bsc-two-club-team-value-links-both-clubs-never-one-combined-team.spec.ts` proves NEO-333 live: a BSC
team value naming two clubs ("Boston Red Sox, Detroit Tigers") becomes two
team links, never one combined team. The owner first named 2026 Bowman ›
Insert › `Draft Pick Pairings Autographs`, the set he hit the bug on; that
insert exists only in 2026 Bowman (16 cards), whose insert level is
`bowman-insert-grouping-builds-parallels`' alone and only exists once that
flow's reconcile has run, so he chose an uncontested set instead (option B,
2026-10-10).

**The set.** Baseball → 2025 → Bowman › `Bowman Draft` › Insert › `Prospect
Dual Autographs`: per the published checklist, 14 cards, each signed by two
draftees, 10 from two organisations (PDA-BW is the same Bazzana / Willits,
Guardians / Nationals pair as 2026's DPPA-BWI). No flow opened 2025 before
this one.

**The target card: PDA-WW**, Kyson Witherspoon (Boston Red Sox) / Malachi
Witherspoon (Detroit Tigers).
* It is the LAST row in natural card-number order, and the checklist's
  react-virtuoso list opens at its end and renders only its ~440px window
  plus overscan. So the last row is the one row certain to be in the DOM; a
  card in the first half of a 14-row list may not be.
* Each club is ONE Baseball row in the reference catalogue, current and
  open-ended, with no alias (the only other "Detroit Tigers" is a Football
  row, and team resolution is per sport), so neither half raises a team
  step.
* No other card in the set carries either club, so the pair alone
  identifies the row.

**Why the whole year.** The cold drill's Sets sync is year-wide on BSC's
side: it files every 2025 BSC set under the year's brands. So the flow owns
Baseball → 2025 the way `known-brand-files-set-…` owns 1990 and
`brand-via-all-brands-…` owns Hockey 1997. No other flow may drill into
2025. SportLots' Bowman review (the `N SportLots sets to sort` pill) is
left unsaved, and nothing reads it.

**What it writes.** Everything the cold drill syncs (Manufacturers, Sets,
`Bowman Draft`'s Variant Types), every Ready set of the Insert reconcile
(the target family made its own sets by "Keep all" on the BSC column
filtered to its name) and the insert's committed `cardChecklist` rows (saved
at Match Cards' Confirm, NEO-645; any Tidy Up walk card is skipped, which
writes nothing). It creates no player,
team or league, and it renames, moves or deletes nothing. Fresh-only: a
re-run on the same preview finds the Insert column saved and fails at the
reconcile gate, by name.

**Which names are new on a fresh preview: none** (measured 2026-10-12,
NEO-330, read-only against a preview holding the catalogue). The catalogue
is a prod snapshot and prod has built this set:
* Players: all 21 draftees are single Baseball rows, and
  `players.resolveNameForReview` (set year 2025) answers each with one
  `playerId`.
* Teams: all 16 clubs BSC names resolve to exactly one row for 2025, BSC's
  bare "Athletics" on PDA-DM included. Every club with older same-name eras
  (Milwaukee Brewers, Washington Nationals, Baltimore Orioles, Cincinnati
  Reds) has one open-ended row covering 2025. No comma-joined value on the
  set names a team or an alias.
So the fetch saves `Saved 14 cards.` and (NEO-645) the Tidy Up walk opens
only if a card needs a person for another reason. An unsplit value would
resolve to nothing, stay a pending team name and put a comma-joined `Team …`
row on the walk's Team tile, which is what the flow's STEP 5 checks for on
every card the walk shows (and, when PDA-WW is one of them, that its tile
holds the two clubs as two settled teams). STEP 6 reads the stored card: its
row, and its drawer's two team chips. Before the catalogue
all 21 draftees were unknown, their live lookups took 34.8 s to settle, and
one staged a Wikidata career team (`Sydney Blue Sox`), skipped.

**No recorded lookups are needed.** Nothing is staged on the catalogue, so
nothing is looked up. Should a refresh stage names again, a name absent from
the recording is answered no-match and logged as refused (NEO-413; README →
"Enrichment fixtures"); the flow decides nothing that depends on a lookup's
answer.

**Verified 2026-10-12** against BSC's public catalog facets and #316's green
CI run: the set is `Bowman Draft` under the `Bowman` row, the insert's
variantName is `Prospect Dual Autographs` (14 cards, PDA-AD … PDA-WW), and
PDA-WW's BSC teams are Detroit Tigers and Boston Red Sox. In that run
SportLots paired no set with the insert (Pending → Keep all), so the fetch
took the one-marketplace path.

### Baseball → 2025 — the NEO-345 autograph fixture (Bowman Draft › Insert › Bowman Draft Nights Autographs) ✅ APPROVED by Jason 2026-10-14

`tests/set-selector/tidy-up-autograph-tile-asks-the-format-applies-it-to-all-and-changes-per-card.spec.ts` proves NEO-345
live (NEO-645, on the Tidy Up walk): a synced part's autograph format is the
operator's answer, asked by the walk's pink Autograph tile (the required
radiogroup "Autograph format"), applied to the part's AU cards by its "Apply to
all", changeable on the tile for one card
(Signed By seeded from the card's player, print run from BSC's `SN99`),
changeable from Set details, and asked again from the checklist header when a
stored part has an AU card that reads "None".

**Why this set, and not the dual-team one.** The dual-team insert (above)
lists its numbering only in the card's product name: BSC's attribute field
(`playerAttribute`) is empty for all 14 of its cards, and the sync reads that
field, so it sees no AU and no print run (#316's green run saved it with no
wizard). `Bowman Draft Nights Autographs` carries `["AU","SN99"]` on every card.
Probed on BSC's public catalogue, 2026-10-14: 5 cards, `BDNA-SH`
(Seth Hernandez, Pittsburgh Pirates), `BDNA-EW` (Eli Willits, Washington
Nationals), `BDNA-GF` (Gavin Fien, Texas Rangers), `BDNA-KA` (Kade Anderson,
Seattle Mariners), `BDNA-XN` (Xavier Neyens, Houston Astros); the target card
is `BDNA-KA`, a draftee the dual-team measurement found on the catalogue.
Whether Fien and Neyens are on it was not measured: if not, the wizard stages
two pink Player rows on the walk, which the spec leaves alone.

**Shared with the dual-team spec: the year and the Insert column's reconcile.**
Both specs drill Baseball → 2025 → Bowman › Bowman Draft and click the `Insert`
variant type; whichever shard gets there first finds the column empty and its
own two-sided sync opens the Reconcile Inserts dialog; the other finds the
column saved and opens the dialog from `Sync Inserts`
(`openInsertsReconcile`, support/set-builder.ts). Each makes only its own
insert a set (the dual-team spec by "Keep all" on its filtered column, this
spec by the exact "Make its own set: Bowman Draft Nights Autographs" button,
because its four `… Refractor` / `… Superfractor` siblings share the words and
must not become sets). Neither reads or writes the other's rows. If two shards
did hit the column at the very same moment their cold syncs would race; no
shard ordering is asked for. (The past-era spec no longer drills
`Baseball → 2025`: since NEO-645 it runs on its own hand-made `pes`/`per` sport,
"Custom sets".)

**What it writes.** Everything the cold drill syncs when it is first, the set
row, the five cards, and the part's `autographFormat` (set by the walk's
Apply to all, changed to Sticker, cleared and set again) with the cascaded
`autographed` values on those five cards, and the walk's own per-card answers
(the card it opens on: On card, then Sticker). It creates no player, team or league and renames,
moves or deletes nothing. Fresh-only: a re-run finds the checklist committed
and fails at "No cards in this checklist yet.", by name.

### Football → 2014 — the NEO-343 team-leader fixture (Topps › Base) ✅ APPROVED by Jason 2026-10-13

Proposed 2026-10-13 for NEO-343 (BSC's "<Team> TL" team-leader cards) and
NEO-344 (bare conflict values, and the picked value is the one saved).
Approved by Jason the same day, with the spec's full shape: the fetch, no
team-leader conflicts, then the pick, the save and the read-back. The spec is
`tests/set-selector/checklist-team-leader-cards-pair-and-the-walk-settles-the-checklist-team-claims.spec.ts`.

**Why this set.** BSC writes a team-leader card as `<Team> TL` only on Topps'
flagship football bases (2013, 2014, 2015) and their 2013 Mini / 2015
Oversized reprints, every one 440–500 cards; no small set carries one (BSC's
public catalog facets, 2026-10-13; a `<Team> TL` search across baseball,
basketball and hockey finds only 1990 SkyBox and 1974 O-Pee-Chee, both ~400).
2014 is the one whose SportLots rows name the card `<Team>` (`#110 Buffalo
Bills`), so the pair rests on the BSC `TL` parse alone. 2013's SportLots rows
read `<Team> Team`; the SportLots adapter parses those to the bare team too
(same PR), and that is covered by the adapters' unit tests only. A 2013 E2E
would need a second real year (its own cold drill, Base mapping and ~1,000-row
two-sided fetch, the same ~4–5 minutes as below) and was not added.

**Measured in the app (PR #335 run 38501127928, shard-desktop 1, 2026-10-13).**
The Match Cards dialog opens on `Matched (554)` with **8 name conflicts and 7
player conflicts**, `BSC only (0)` and `SportLots only (2)`: `#28 Vernon David ·
Jumping` and `#35 Navarro Bowman · Celebrating`. Every BSC card matched, #442
among them, so #442 is NOT BSC-only: the spec finds it in the Matched list,
unlinks it (BSC only 0 -> 1) and links it to the first SportLots-only card. The
spec bounds each conflict count at 12 (measured 8 and 7, 4 of slack for
catalogue drift).

**What the catalogues say (read 2026-10-13, public endpoints, NOT measured in
the app; the table below is superseded where the measured paragraph above
differs).**

| | |
| -- | -- |
| BSC base items | 554: 440 cards plus SP photo variations `1b`–`69b`, `365b`, and `442` (Jordan Lynch, SP). Measured: all 554 matched, none BSC-only |
| team-leader cards | 32: `#6a`, `38a`, `39a`, `68a`, `73`, `94`, `99`, `101`, `105`, `108`, `110`, `116`, `130`, `146`, `158`, `166`, `182`, `191`, `193`, `204`, `212`, `213`, `221`, `226`, `236`, `251`, `268`, `271`, `298`, `299`, `314`, `327` |
| SportLots `2014 Topps Base Set` | 447 public rows: #1–#440 plus variations `#9 [Running]`, `#25 [Red jersey]`, `#431 [Leaning left]` and `[Retail Factory Set]` on #356, #367, #374, #429, #434 |
| pre-fix header (prod, 2026-10-13) | 40 name conflicts, 38 player conflicts |
| natural conflicts after the fix | measured 8 name and 7 player; a handful of them (#72 Perry Riley / Riley Jr., #247 Robert Griffin III / Robert Griffin, #257 Super Bowl XLVIII / Seattle Seahawks Sb Champions, #405 George Atkinson III / George Atkinson) |

**What the spec relies on, to pin on its first run:** the dialog's matched
list opens on `#1a … #6a` with #6a (New England Patriots) the sixth row and
matched; `#442` is in the Matched list (measured: nothing is BSC-only), is unlinked there, and is then reached in the BSC column through `Filter BSC cards`; at least one SportLots-only card heads the
SportLots column (measured: two); both counts land at 12 or fewer (measured 8 and 7); the picker's first-ranked
candidate on each side is this set's Base (`2014 Topps Base Set` on
SportLots); what the review wizard stages (up to 32 team names reported as
players under the TC rule, plus non-person rows). Record the measured counts
and the wall-clock here.

**Cost (estimate, unmeasured).** Cold drill to the year ~30 s, Sets ~20 s,
Variant Types ~15 s, Base picker ~10 s (`checklist-one-marketplace-…`'s
measured cold path), a 554 + 447 card two-sided fetch ~60–90 s (Topps Big
League's 310 cards took ~40 s), the dialog steps ~40 s, the commit with a
skipped wizard ~20–60 s, the re-entry and the two checklist-search read-backs
~30 s: **~4–5 minutes**, among the suite's longest specs (`timings.json`
carries a placeholder of 270 s per project until CI refreshes it).

**Sole writer of Football → 2014.** No other spec opens the year. The spec
commits a deliberately mis-paired card (#442), so nothing else may read this
set's cards. FRESH-ONLY: a second run on the same seed finds the checklist
committed and fails at its empty-checklist assert; re-seed first.

**SportLots paused (NEO-489, NEO-591).** The paused branch uploads the set's own
captured file with two team cells changed (`usePublishersChecklist`'s
`teamCells`): `#6a` says `No Team` and `#38a` (the Chiefs' team-leader card) says
`Kansas City Chiefs / Prospect (Dallas Baptist)`, a mixed cell whose Prospect X is a second
printed team (NEO-591: X is a team like any other). Match Cards' `#38a` row reads as printed,
is unlinked and linked back, the wizard's two disagreements are answered (#6a the
checklist's, #38a the marketplace's, so Dallas Baptist is never created), and both cards are
read back (#38a keeps the Chiefs and is a Prospect Card). Relies on no Football team
answering to "Dallas Baptist". Still zero per-card
BSC calls. NEO-591 (variations) adds three more in-memory edits to the same upload:
`9a` renumbered `9` and `9b` dropped (Julius Thomas, BSC's #9a and #9b, share the one
row by its stem; #9b is unlinked in Match Cards and saved without the link), and `95`
split into `95a` and `95b` "(Photo Variation)" (Kyle Long, BSC's one #95, pairs 95a
and is saved as #95a; 95b is created as its variation, pre-kept, and saved). Relies on
Julius Thomas and Kyle Long being on no other row of the capture.

### The one sanctioned read-only visitor

`checklist-pairing-dialog-cancel` (NEO-137, extended by NEO-189) syncs
`Insert → Future Stars` on the real anchor and then **cancels** the card-pairing
dialog. Cancel returns before `commitCardChecklist`, so nothing is written and
the set is left exactly as `tests/setup.spec.ts` provisioned it — it reads, it does not
write.

Since NEO-189 it also unlinks two of the auto-matched pairs and cross-links
their halves, to raise the name-conflict warning on a merged row. That is still
read-only: unlink / link / choose-name are all `CardPairingModal` reducer state,
and the flow still exits through Cancel, which discards the candidate batch
without touching `cardChecklist`.

Since NEO-640 both branches sync. FS-20's row is left out of the uploaded
file, so the card with no row opens Match Cards (BSC and the file with
SportLots paused, all three live), focus lands on the dialog, and Cancel →
Discard writes nothing; the paused branch then syncs once more with the fake
holding BSC's catalogue read for this worker and presses "Cancel card fetch"
on the progress line: no dialog, no save, Sync usable again. Both cancel, so
the flow is still read-only.

It should stay the ONLY flow that fetches this set. **Do not add a second Future
Stars fetcher; extend this flow instead.**

The reason is now cost, not corruption. This paragraph used to say that
`startCandidateBatch` cleared every `checklistCandidates` row for a
`selectorOptionId` globally and that `getReadyCandidates` was not user-scoped, so
two runners could empty each other's live candidates mid-review. Both were true
when this was written and both were fixed in the same branch (`d553bc8`) — the
clear and the read are now scoped to the operator who fetched, and each runner
signs in as its own `dev+e2e-<N>` user. What remains is ~90s of live BSC/SL
round-trip per fetch, which is reason enough not to pay for it twice.

It cannot use a hand-made set: a hand-made subtree carries no marketplace ids,
so neither side is resolvable and neither is fetched (NEO-239) — it produces no
candidates, and `CardChecklist` deliberately skips the pairing dialog when all
three buckets are empty. The dialog is only reachable with real marketplace
data.

NEO-137's Phase 5 also calls for a full 1996 Score map-out. That needs a NEW
real set and therefore explicit owner approval — it is **not** in the suite.

### READ-ONLY means read-only

No flow other than `tests/setup.spec.ts` may add, edit, or delete cards, players, teams,
or variants on a real set. This is not a style preference: the E2E work queue
drains dynamically across 8 parallel runners, so any write to a shared set is
visible to whichever other flows happen to be running at that moment.

`fetchCardChecklist`'s custom-card pending-name pass reads **all** custom cards on
a `selectorOptionId` **globally** — there is no author scoping. A custom card
added to a shared set therefore seeds *other* workers' entity-review batches.

This was violated by two entity-review flows (since retired — see below) that
added cards `9001-*` / `9002-*` to 2024 Topps Chrome Base on every attempt and
never cleaned up. CI run `30505189226`: one of them (runner 4) left
`CDPlayerA/CDPlayerB-r4-a1-27829` behind at 01:30:33; 91s later the other
(runner 2) opened its wizard on 3 unknowns instead of its own 1 and failed.
Accumulated junk also showed up directly in the UI — "Cards (337)" against
"Found 335 cards". Both were moved onto per-worker custom sets at the time.
`NEO-109` (read-only `signed-by-autofills-from-players` failing on card #300) is
very likely the same pollution. Keep the lesson: the fix for a flow that needs
to write is a per-worker custom set, never "clean up afterwards".

### Retired: the six quick-add entity-review flows (NEO-220/221, 2026-09-05)

`checklist-fetch-cancel-dialog`, `checklist-fetch-unknown-entities-link-existing`,
`checklist-fetch-wizard-add-career-team`, `checklist-fetch-wizard-back-and-resume`,
`checklist-fetch-wizard-skip-not-a-person` and `checklist-keyboard-only-dialog`
(prefixes `fcd-`, `lce-`, `cte-`, `wbr-`, `skp-`, `kod-`) all reached the entity
review wizard the same way: type an invented name into the quick-add form's
free-text Players field, sync, and let the resulting `pendingPlayerNames` open
the wizard.

That path no longer exists. Quick-add's Players field is a **PlayerPicker**, so
a hand-added card is born linked (`playerIds`) and never carries a pending name
— the sync commits immediately and no wizard appears. The flows fixtured a
product path the product no longer has, so they were deleted rather than
rewritten around a fiction.

NEO-645 retired the wizard itself: a fetch saves its cards when Match Cards is
confirmed, and the per-card Tidy Up walk (`support/tidy-walk.ts`) asks what is
left. Its specs are the `tidy-up-*` and `tidy-walk-*` files under
`tests/set-selector/`; a hand-made, marketplace-free subtree reaches the walk
through a pasted checklist (`usePastedChecklist`), whose names are unknown.

Do not re-create them **the way they were written**: a marketplace-free subtree
cannot produce an unknown name any more.

**NEO-248 brought the coverage back on a REAL set.** The wizard opens only on
names a marketplace fetch returned that NeonBinder does not already hold, and
only **BSC** returns names at all — so the fixture has to be a real,
BSC-listed set, synced through the real hierarchy. It is
`Baseball → 2024 → Topps → Topps Stars of MLB Network → Base` since NEO-475
(Topps Big League before); read its section below before touching any of
these three.

| flow | what it owns |
|---|---|
| ~~`checklist-wizard-back-to-matching-resumes-decisions`~~ | retired and deleted (NEO-645, decision 12): the cards save on Match Cards' Confirm, so there is no review to park |
| ~~`checklist-wizard-link-to-existing-player`~~ | merged into `tidy-up-link-to-existing-player-in-any-sport` (NEO-645, decision 20) |
| ~~`checklist-wizard-career-team-entry`~~ | renamed `tidy-up-career-tile-reviews-a-new-players-wikidata-career` (NEO-645): the walk's Career tile; renamed again `tidy-up-new-player-keeps-only-the-ticked-wikidata-career` (NEO-656 J6: the Career tile no longer reviews a new player's Wikidata career) |

all sharing one fetch helper, and all three READ-ONLY (Cancel →
Discard) until NEO-645. A fourth, `checklist-wizard-skip-not-a-person`
(the per-row skip, and "Skip remaining names" deciding every row that is left,
lookups included), read this set until NEO-330: with the reference catalogue
loaded, Big League stages too few names for its footer skip, so it moved to
its own BSC-only set, Fort Worth Fire CHL (Jason, 2026-10-10; see "The 1995
minor-league hockey wizard fixtures"). It is still read-only.

Three SIBLING flows cover the **commit** side — what a decision is worth once it
is saved — and each gets its own real set so it can write without racing
anything:

| flow | fixture |
|---|---|
| `checklist-wizard-skip-commits-and-unskip` | Hockey 1995 Tulsa Oilers CHL (NEO-330; Topps Chicago Cubs before) |
| `checklist-wizard-career-team-commits` | Hockey 1995 Memphis RiverKings CHL (NEO-330; Topps Baltimore Orioles before) |
| `tidy-up-link-to-existing-player-in-any-sport` (was `checklist-wizard-link-commits`, NEO-645) | Hockey 1995 San Antonio Iguanas CHL (NEO-330; Topps Brooklyn Collection before) |
| `tidy-up-team-link-saves-the-printed-name-as-a-team-alias` | Baseball 1996 New Haven Ravens Rally Raffle (NEO-475; Line Up Venezuelan Winter League from NEO-330, Topps MLB at Rickwood Field before) — one-sided, see its own section (NEO-656: renamed from `tidy-up-team-link-remembers-the-name`; NEO-645: from `checklist-wizard-link-team-saves-alias`) |

See "The 1995 minor-league hockey wizard fixtures" below (and, for the history,
"The three COMMITTING entity-review fixtures"), and "The TEAM-link alias
fixture" after the one-marketplace section.

**They no longer own a custom-set prefix.** `wbr-`, `skp-`, `lce-` and `cte-`
are retired along with `fcd-` and `kod-`: these flows create nothing. The
discard confirm and the Enter commit live in STEP 6 of
`tests/set-selector/inserts-1996-score-one-nb-set-two-bsc-sources.spec.ts`.

### The 1995 minor-league hockey wizard fixtures — one set per flow (NEO-330) ✅ APPROVED by Jason 2026-10-10

Every CI preview now loads prod's reference catalogue (README → "A reference
catalogue is on every CI preview"), and the wizard stages only names the
deployment does not know. The three MLB team sets below and Topps Big League
no longer stage enough: CI run 38063558063 committed Cubs and Orioles straight
through with no wizard, Brooklyn's walk ran out of player rows, and
`checklist-wizard-skip-not-a-person` found nothing left for its footer skip.
Jason moved four flows onto four of the 1995 minor-league hockey spares listed
under the one-marketplace fixture. Each set is BSC-only and filed under the
year's `Unknown` row; Hockey's catalogue players are NHL-only, so their
rosters stay unknown. One more spec visits the year without touching these
sets: `brand-unknown-row-never-shown-to-collector` (NEO-527) drills it through
All Brands and adds a hand-made per-attempt set `nbu<token>` beside them under
`Unknown` (see the `nbu` custom-set prefix). The same spec does the same on
Baseball 1996 for its mixed brand column (`nbb`, `nbl`), beside 1996 Score and
New Haven Ravens Rally Raffle without touching either.

| flow | fixture | role | cards | measured unknowns (at open → settled) |
|---|---|---|---|---|
| `checklist-wizard-skip-commits-and-unskip` | Hockey → 1995 → Unknown → **Tulsa Oilers CHL** | sole writer (commits; every name skipped) | 18 | **16 players, 0 teams** → 19 rows (three Wikidata career clubs staged, e.g. `New Team: Columbus Chill`) |
| `checklist-wizard-career-team-commits` | Hockey → 1995 → Unknown → **Memphis RiverKings CHL** | sole writer (commits; one player + one hand-staged team + the club, NEO-574) | 18 | **15 players, 0 teams** → 15 (1 team, the club, since the checklist upload) |
| `tidy-up-link-to-existing-player-in-any-sport` | Hockey → 1995 → Unknown → **San Antonio Iguanas CHL** | sole writer (commits; two links) | 18 | **16 players, 0 teams** → 16 |
| `checklist-wizard-skip-not-a-person` | Hockey → 1995 → Unknown → **Fort Worth Fire CHL** | sole READER (Cancel → Discard) | 18 | **16 players, 0 teams** → 16 |

**How measured.** A throwaway probe per set (never committed) on PR #314's
preview, 2026-10-10, with the catalogue loaded and SportLots live: drill
Hockey → 1995 → the All Brands view, pick the set, cancel the base picker,
fetch on BSC, read the wizard (`Kept all N cards from BSC … N new players + M
new teams need confirmation`, the header, `Add remaining players as new (P)` and
`Skip remaining names (R)` once every lookup had settled), then Cancel —
nothing saved. Each probe left only the set's synced `Base` variant type
behind. Re-measure after every catalogue refresh: a bundle that gains these
rosters drains the fixtures. **A set an operator builds in PRODUCTION becomes
known on the next refresh**: the bundle is a copy of prod's players and teams,
so the moment someone builds one of these sets (or a set sharing its roster)
in prod, the next bundle carries its names and the fixture stops staging
them. The refresh procedure in `docs/operations/neo330-reference-seed.md`
re-measures every wizard fixture for exactly this reason.

**The path.** All four reach the wizard through
`fetchOneMarketplaceSetChecklistToTidyWalk` (support/tidy-walk.ts) (extracted from
`checklist-wizard-link-team-saves-alias`'s inline path; its drill, set pick and
cancelled picker are `openOneMarketplaceSetBase` (support/set-builder.ts), which a flow
re-entering a set it committed calls again): the cold drill util
with `MANUFACTURER: "All Brands"`, the set picked from the view, the base
picker CANCELLED (BSC answers; SportLots' 1995 catalogue is offered and
declined), the fetch takes the NEO-255 solo path ("Kept all 18 cards from
BSC") and opens the review with no pairing session behind it. Because the Base
stays unmapped on SportLots, every later drill would auto-open the picker
again; none happens, since each flow is its set's only visitor.

**Link target.** `tidy-up-link-to-existing-player-in-any-sport` links one row to **Wayne
Gretzky**, a reference-catalogue Hockey player. Verified read-only on the
preview: exactly one `players` row "Wayne Gretzky" (`gretzky wayne`) under
Hockey; the search for "Gretzky" also returns Brent Gretzky, a different
accessible name.

**Shared columns, concurrent first syncs — measured, nothing added to the
seed.** These four flows and `checklist-one-marketplace-match-cards-keeps-every-card`
all drill Hockey → 1995 → the All Brands view, cold, on parallel runners, and
`ensureSelectorOptions` has no in-flight guard (a column that opens empty
fires it; the action skips only when the column is already populated). Fired
FIVE `ensureSelectorOptions` calls at once, as five different E2E admin
accounts, on a cold Hockey year of the same preview (1994, which no flow
uses), first at the manufacturer level and then at the year-wide Sets level
the view opens: all ten ran (`ran: true, reason: synced`), each Sets sync took
~11s instead of ~6s, and the result held **no duplicate manufacturer row, one
`Unknown` row, no duplicate set (by name under a parent, by name across the
year, or by BSC or SportLots id) and no leftover sync-status row**. Every
store is an id-keyed mutation, so concurrent writers serialise on Convex's
transactions. The cost of a race is a doubled marketplace round-trip, never
a doubled row, so the columns are not pre-synced in `tests/setup.spec.ts` (whose time
every PR pays), and each flow keeps paying its own cold drill.

**Drain and re-runs.** The three writers commit, so after one run their sets
hold cards and re-sync instead (no review): a local re-run fails at the util's
`No cards in this checklist yet.` precondition until the preview is
re-seeded. The reader discards, so it can re-run; a red attempt leaves its
review batch, which the next fetch by the same account RESUMES (`N of M
reviewed`), so discard it before re-running locally. CI does not retry flows
(`MAESTRO_FLOW_RETRIES` defaults to 1) and reseeds every run.

**Remaining spares** (same shape, untouched): `Dunkin
Donuts Portland Pirates AHL`, `Halifax Mooseheads QMJHL`. Swapping one in needs
Jason's approval and a probe like the one above. `Dayton Bombers ECHL` is taken by `checklist-fetch-bsc-429-cooldown-holds-the-cards-back-and-queues-them` (NEO-552; Jason approved it on 2026-11-14; see "Two new committing specs" below), so it is no longer a spare.

### The three COMMITTING entity-review fixtures — one set per flow (NEO-248) — RETIRED by NEO-330

> **History.** These three sets are no longer used by any flow: NEO-330 moved
> their flows onto the 1995 minor-league hockey sets above, because the
> reference catalogue knows their rosters. Kept for the measurements and the
> two-sided mapping rule, which still governs `fetchChecklistToTidyWalk`.

The four `checklist-wizard-*` flows on Topps Big League are read-only: they
prove the wizard's decisions and always exit through Cancel → Discard. Three
sibling flows prove what happens when a review is **committed**, and each one
gets its **own real set**.

| flow | fixture | shape | measured unknowns |
|---|---|---|---|
| `checklist-wizard-skip-commits-and-unskip` | Baseball → 2024 → Topps → **Topps Chicago Cubs** | 17 cards, matched both sides | **11 — all players, 0 teams** |
| `checklist-wizard-career-team-commits` | Baseball → 2024 → Topps → **Topps Baltimore Orioles** | 17 cards, matched both sides | **8 — all players, 0 teams** |
| `checklist-wizard-link-commits` | Baseball → 2024 → Topps → **Topps Brooklyn Collection** | 50 cards, matched both sides | **12 — 11 players + 1 team** |

All measured live on PR #235's preview, 2026-09-06: each syncs its variant types
cleanly (a single `Base`, no reconcile dialog), each maps cleanly on BOTH sides,
and each opens the wizard on a player row.

#### ⚠️ BOTH SIDES MUST BE MAPPED — the rule that broke CI run 34045516761

An earlier version of these fixtures mapped Base on **BSC only**, to avoid
attaching a wrong SportLots set. That cannot work, and the reason is a
deliberate product rule rather than a bug: `baseHasMapping` in
`components/modules/SetSelector.tsx` is `slotIds(row, "sportlots").length > 0`.
Only the SportLots slot is exclusively written by `BaseSetPicker` — the BSC slug
is auto-populated by "Sync Variant Types", so testing it would suppress the
auto-prompt on every freshly synced Base.

A BSC-only mapping therefore never counts as mapped:

* `Re-map Base` never renders (the seed's own assertion failed on this), and
* `BaseMappingForm` keeps auto-opening its picker on every fresh mount, which
  would block the checklist for whichever flow arrived next.

**So a fixture set must be one whose SportLots side has a real counterpart**,
and specifically one where the picker's FIRST candidate is correct — that is
what `drillToBaseVariant` picks. Measured: `Baltimore Orioles`,
`Chicago Cubs` and the Brooklyn Collection match all rank first. Two Panini
basketball sets were dropped for exactly this: their SportLots lists are ~3111
rows whose top matches were unrelated ("Caitlin Clark Collection" variants), so
they could only ever have been mapped BSC-only.

#### Concurrency: one set, one writer — parallel-safe by construction

**CI cannot serialize two flows.** `run-e2e-queue.sh` filters only
`util` / `wip` / `setup`; the `isolated` and `serial-marketplace` lanes exist
ONLY in `run-e2e-smoke.sh`, the local runner, and nothing orders one flow after
another anywhere. So there is no lane to put a writer on, and "sole writer" has
to be structural rather than scheduled.

It is: **each of these three sets is touched by exactly one flow, and no flow
reads another's set.** Different sets share no `selectorOptionId`, no
`cardChecklist` rows and no skip records, so the three commit concurrently with
each other, with the four read-only Big League flows, and with everything else,
without interfering. Nothing needs restoring afterwards.

**They do drain their own fixtures, and that is accepted.** Committing makes
that set's players known, and a known name never reaches the wizard again — so a
second run against the same un-reseeded deployment would open on nothing. CI
reseeds the preview every run, so the drain never outlives one run. A local
re-run needs a fresh seed — rerun `npm run test:e2e:seed`.

#### Why these sets, specifically

* **Team sets have unknown players.** `tests/setup.spec.ts` only ever creates the ~494
  players from 2024 Topps Chrome — its 200-card base plus two inserts — so a
  team set's commons sit outside that roster. Measured 8–12 unknowns each.
* **The link flow needs BASEBALL specifically.** `EntityLinkSearch` queries
  `players.search({ query, sportId })`, scoped to the row's sport, so the link
  TARGET must share the fixture's sport. `Link to Shohei Ohtani` resolves on
  Topps Brooklyn Collection (verified live) while its own 11 players stay
  unknown. All three fixtures are baseball anyway, which also keeps the seed
  cheap — no second sport to cold-sync.
* **Two of the three surface NO unknown teams at all**, so the flows that act on
  player-only controls (career-team) need no kind guard and pay no poll for one.
  Only the link flow's fixture has a team (1 of 12), and it keeps its guard.
* **Name-collision note.** `Topps Chicago Cubs` is a strict prefix of
  `Topps Chicago Cubs Season Ticket Holder`. That is safe: the drill selects by
  `text:`, which Maestro anchors to the whole node, so it cannot match the
  longer row. Only `id:` selectors are regex finds.

#### Each flow provisions its OWN set — the seed does not

`tests/setup.spec.ts` deliberately provisions NOTHING for these three. Doing so cost
~2 minutes of SERIAL seed time and pushed the seed past its 600s wall
(run 34048184342); the seed runs once, before every runner starts, so anything
added there taxes every PR.

Instead each flow provisions its own set on its own runner, in parallel.
`fetchChecklistToTidyWalk` (support/tidy-walk.ts) already handles the cold
first-time path with no extra step: the warm drill's closing
`visible: "Base"` (60s) covers the cold variant-type sync, and
`drillToBaseVariant` (support/set-builder.ts) has a `when: visible "Select Base Set"` branch
maps BOTH sides (45s) and is simply skipped once the set is mapped — so it is
idempotent. Measured cold, end to end: 98s / 104s / ~110s against a 600s
per-flow timeout (`MAESTRO_FLOW_TIMEOUT_SEC` in `run-e2e-queue.sh`).

**Never fetch these sets in the seed**: it would create their players and empty
every wizard they exist to fill.

#### A re-sync raises no entity review — do not assert on one

Measured twice: once a set's checklist is committed, re-syncing it produces no
entity review at all, whatever decisions were taken. Any assertion of the form
"resolve a name once and it stops being asked about" therefore passes
regardless of what it claims to prove, and an earlier version of the link flow
carried exactly that. It also means these flows need a set that has never been
committed on the deployment — which CI guarantees by reseeding every run, and
which a LOCAL re-run does not: re-running one of these against an
already-committed preview fails at the wizard wait, correctly.

### 2024 Topps Chrome › Insert › Future Stars — the marketplace listing fixture (NEO-475) ✅ APPROVED by Jason 2026-11-09

Two seller specs list a collector's box counts on a real marketplace through
this insert:

- `tests/collection/inventory-bsc-listing-2024-topps-chrome-future-stars.spec.ts`
  proves that a collector's box counts reach BuySportsCards (NEO-370 Revisions 4
  and 5): the BSC sign-in removed on Profile (the form's consent warning shown
  before Connect) and saved again, which starts syncing (Rev 5: a saved sign-in
  syncs); the common price gate (none set holds the checklist's own rows; Add cards'
  photos go up without one, NEO-975, 2b); a binder copy's photo changes queue nothing (2c); a box with the
  first two cards; the checklist's Sync and the Sync status tab's "2 listed";
  Admin's read-only view; a buyer's order of the first card (NEO-555 D12: injected
  on the worker's fake seller, the sales poll run at once) on the Sales tab, its
  box count lowered to 0; then the box's "Listed on marketplaces" turned off,
  Sync, and "0 listed ... 1 taken to 0".
- `tests/collection/inventory-ebay-listing-2024-topps-chrome-future-stars.spec.ts`
  proves the same against the stand-in eBay (NEO-415, moved off the sandbox by
  NEO-555): Profile -> Credentials -> eBay (the test-mode line), the connection
  (the seed hop, `sites=ebay`, `listing=on`) and the setup
  (`connectEbayAndFinishSetup`: the seller's two shipping policies seeded on the
  fake, Ships from, Set me up where offered, a pick in each slot, "You're all
  set"), a box with the first three cards (a photo on two, one of them from a
  scanned pair), the checklist's Sync and the eBay section reading "2 listed, 1
  skipped" with the photoless card held back by name and reason; the NEO-481
  re-list after a photo edit; a buyer's order of the first card plus a line
  NeonBinder never listed (NEO-555 D9) on the Sales tab, the first card's box
  count lowered; then the box's "Listed on marketplaces" turned off, Sync, "0
  listed ... 2 taken to 0"; and Disconnect eBay. Both projects, any shard.
- `tests/profile/ebay-refusals-and-sign-out.spec.ts` (NEO-555, desktop only:
  `PROJECT_IGNORE` on the phone pass) boxes the checklist's **4th and 5th**
  cards with a photo each and lists them on the worker's own fake eBay seller
  while the fake refuses on cue (card details 25717, going live 25007, then
  one 401 on the details write, which NeonBinder renews from and retries): "2 skipped" twice, each card held back with
  its reason, then "2 listed"; Disconnect takes them down; the same seller is
  connected and set up once more by hand-pick (Set me up not offered) and
  disconnected. It never boxes the
  listing spec's three, and one worker runs its specs one after another, so
  the two never list side by side on one seller.

The NEO-535 over-80 pair (`inventory-ebay-listing-title-over-80-is-held-then-requeued`
and `-lists-once-shortened`) list on eBay too, on their own hand-made `ebt` set
(below), not on Future Stars. The NEO-978 signed-card spec
(`inventory-ebay-signed-card-with-no-autograph-type-is-held-then-lists`) does the
same on its own `agt` set.

None can be proved on a hand-made set (no marketplace card id, nothing to
list), so they use a real, synced one. None calls a marketplace itself: each
lists through the product (a saved sign-in or connection, Sync); the fake's
testing controls only seed what a seller would hold (shipping policies), inject
orders and set fault rules.

**Why this set** (NEO-475, Jason 2026-11-09). It replaced 1988 Topps Base (NEO-370,
retired below), whose 792-card BSC sheet reads took 6-8 s and drifted past
BSC's 30 s gateway (503), and whose seed build cost about 1,544 BSC calls a run.
Future Stars is 20 cards, already built by the seed for the shared 2024 Topps
Chrome anchor, so it costs no provisioning. 1988 was MODERN on BSC too (the
vintage cutoff is 1980, `convex/lib/bscConditions.ts`), so no condition or era
coverage is lost: every copy still sits at Excellent and a run reads the one
Excellent sheet. **The BuySportsCards spec lists at a $900 common price**, far
above anything a buyer pays, so a card a killed run leaves up does not sell (the
2026 Bowman Chrome prefix spec's pattern; that spec lists at $1,500, since
BuySportsCards has no price cap, NEO-809). The eBay specs keep $1.00: the fake has no buyers but the
orders a spec injects, and the price sits in the free Cards under $20 slot.

| | |
| -- | -- |
| ancestors | `Baseball → 2024 → Topps → Topps Chrome`, variant type `Insert`, row `Future Stars` (the seed's anchor). The collector's `drillToCollectorChecklist(page, TOPPS_CHROME_2024_FUTURE_STARS)` and `pickIntakeSet(page, TOPPS_CHROME_2024_FUTURE_STARS)` in the specs. The checklist, the card drawer and Sync status all name it `2024 Topps Chrome Future Stars` (an insert reads as part of the set's name) |
| provisioned | `tests/setup.spec.ts`, the "Insert: reconcile, Future Stars checklist" block (already there for the shared anchor). The listing specs add nothing to the seed |
| what the BSC SPEC writes | on BuySportsCards: the quantity (and the $900 price and SKU the drain sends) of the **first two cards** of the Future Stars checklist, 0 to 1 to 0. In NB: the signed-in user's own rows: the **listing state** (`marketplaceListingStates`, set by saving the sign-in with `listing=on`), one minted box `Bsc<token>` (set in-person mid-run, then emptied and deleted), two box `collectionCopies` (the first card's lowered to 0 and removed by the injected sale, NEO-555; its `marketplaceSales` row stays), one Main-binder copy of a third card with a photo added, swapped and removed and the copy removed again (2c), one Main-binder copy of the second card with a front photo, which its box copy's listing uses (3b2, NEO-973), removed in the tidy-up, one closed Add cards run (2b: two photos sent at the $900 Default Price for Run, nothing saved), `variantCommonPrices` (set to $900, then cleared) and `marketplaceListing*` records (outbox, per-set last result). It sets the worker's **public profile** (username `env.TEST_USERNAME` and a minted display name, so Admin can name the collector; the next per-user reset clears it), and it **removes the worker's BuySportsCards sign-in and saves it again** (the `/testing/seed-credentials` hop; no password typed) with `listing=on` to start syncing, and again without it at the end of the body (and in the afterEach on a failure) to stop |
| what the eBay SPEC writes | **on the worker's own fake eBay seller (`main`):** its two shipping policies (`NB Free Shipping`, `NB Tracked (USPS Ground Advantage)`, seeded by fixed name, already-held is done) and, where it has none, NeonBinder's standard payment and returns policies ("Set me up"; NB makes no shipping policy, NEO-423) and the inventory location; for the **first two cards** of the Future Stars checklist one inventory item and one offer each (SKU `NB2-<card>-<condition>`), published then withdrawn; two injected orders (one of the first card, one line NB never listed). All of it lives in the fake's memory until the pass's reset. **In NB:** the signed-in user's own rows: the eBay connection and setup (`ebaySellerSettings`, the stored session, the listing state), one minted box `Ebay<token>` (set in-person mid-run, then emptied and deleted), four box `collectionCopies` (the first card has a plain copy and a scanned one; a `collectionCopyPhotos` front on the second card's, and the first card's scanned copy has front and back from a scanned pair saved out of an Add cards run (NEO-427: one `intakeRuns` row, its placeholder job and photos, one `intakeMatches` row, closed by the tidy-up); the sale lowers the plain copy; the photoless ones leave by their quantity, the two with a photo through the card drawer's Remove; a photo alone sets no line apart for a quick count, NEO-431), `variantCommonPrices` (set to $1.00, then cleared), `marketplaceSales` (the order), the `marketplaceListingLinks` rows and `marketplaceListing*` records. **The refusals spec** writes the same kinds of row for the **4th and 5th cards** (box `Ebr<token>`, one copy each with a photo, the common price), lists them on the same worker's seller and takes them down by Disconnect; it also connects the worker's `alt` seller once ("Agree as another eBay account") and disconnects it |
| none writes | the set's cards, players, teams or variants. They are **sole writers of a marketplace seller account's rows for this insert**, never of NB's catalogue: R7a holds the set read-only for them as for every other consumer |
| the cards | the first rows in checklist order (two for BSC, three for eBay; the refusals spec the 4th and 5th), read off the quantity fields' names, so the choice follows the seed. The BSC spec's binder card (2c) is the LAST ordinary row of the Collection checklist, asserted to be neither box card; its lending binder copy (3b2) is the second box card's. eBay's third card is boxed without a photo to prove the held-back reason and is never listed. eBay's first card's photos are a scanned pair (`public/placeholder-fixtures/01-vorkle-front.jpg` and `02-vorkle-back.jpg`) dropped into an Add cards run into the box and saved onto that card (picked by hand with "Wrong card? Find it": the scan's number and player mean nothing in Future Stars); the second card's is `fixtures/intake/03-bowe-front.jpg`, attached through the card drawer's Photos box |
| writer | the BSC spec is the **sole writer among specs** of every BSC quantity for this insert, and the eBay listing spec of the first three cards' eBay listings (the refusals spec of the 4th and 5th). Since NEO-552 (BuySportsCards) and NEO-555 (eBay) both marketplaces are the fake: every worker has a seller of its own on each, so no seller is shared between workers, PRs or sessions, and no start-clean pass runs (the pass's reset clears the fake). Within one worker the specs run one after another, so the eBay listing spec and the refusals spec never list side by side on that worker's seller, and they box different cards. The BSC spec is the only spec that **starts syncing on BSC** (`listing=on`) or touches a worker's BSC sign-in outside `credentials-lifecycle` (its own `new-profile` account) and the bootstrap, besides `inventory-bsc-listing-2026-bowman-chrome-prefix` and NEO-807's `inventory-bsc-listing-empty-sheet-names-the-relink`. That one lists nothing: the `emptyBody` fault on `seller/bulk-upload/results` is armed before it starts syncing and held until after its afterEach has stopped syncing (the fixture's teardown runs last), so every run while it syncs fails at its first sheet read with NB's "doesn't recognise this variant any more" sentence, and no run reaches a send. It writes the user's public profile, a minted box `Bse<token>` with one copy of the first card (emptied and deleted), the common price ($900, cleared), every other box in-person (left), and the set's sync record (left as that error: a second run on the same seed fails at its freshness check by name, rerun with --fresh; a later listing spec's run replaces it). Its end state is the BSC spec's: connected, NOT syncing. eBay is connected (`sites=ebay` or the consent page) by the eBay listing spec, the refusals spec, `profile/ebay-connect-and-setup` (on the worker's isolated `new-profile` account and its `alt` seller, no card listed), `ebay-return-and-errors` (no card listed) and the over-80 pair (their own `ebt` set); each ends disconnected. NEO-535: `inventory-ebay-listing-title-over-80-is-held-then-requeued` holds a card with a 99-character title back, never listed, then queued again; `inventory-ebay-listing-title-over-80-lists-once-shortened` lists it once shortened. Both on the hand-made `ebt` set, not on Future Stars. The BSC and eBay specs run in the ordinary shards (any worker), on both projects (the refusals spec desktop only), once per pass on separate seeds |
| reads | the set's other consumers read it and write nothing: `checklist-search-narrows-and-clears` (types into its search) and `checklist-pairing-dialog-cancel` (syncs it with FS-20's row left out of the file, so Match Cards opens with SportLots paused or live (NEO-640), and Cancels; paused, it then syncs once more with BSC's catalogue read held on the fake and presses the progress line's "Cancel card fetch"; "The one sanctioned read-only visitor"). They can run in another shard while a listing spec lists: neither writes a card, and a marketplace quantity is per seller account, not per set. A spec added later must not save a BSC sign-in through the Profile form or pass `listing=on` to the seed hop, and must not leave cards in a box, or a worker still syncing would put them on real BSC |
| end state | BSC: **connected and NOT syncing (Profile reads "Not syncing.")**; eBay: **NOT connected** (Profile -> Credentials -> eBay offers Connect, the product's Disconnect having withdrawn every live listing). For both: the box deleted, the common price cleared, and **every OTHER box the worker had (Unsorted included) left in-person** (opened and unchecked before listing starts, asserted, never turned back on, since that would re-queue their cards; the Up for Trade pile is not a box that lists). The afterEach runs on a pass too: on a failure BSC's first zeroes the touched rows (empties the box, Sync, walks it to rest, "0 listed"), removes a binder copy left behind, clears the price, then removes the sign-in and saves it again WITHOUT `listing=on`; eBay's closes the scan run, clears the price, then disconnects. The fake seller's policies, location and withdrawn items stay in the fake's memory until the pass's reset |
| re-runs | **safe to re-run on the same seed**: the minted box differs per attempt, every count ends at 0, syncing is stopped or eBay disconnected. A re-run's first steps need the account "Not syncing." / eBay not connected, which the previous run's hook (or the bootstrap's reseed) guarantees |
| cron | the 15-minute order poll can run a set's sync before a press (NEO-433), and can store an injected order before the spec's own `pollNow`; every spec holds either order to a hard end state (see their headers). The poll is never waited for, and the account stops listing before each spec ends |
| what the deployment needs (eBay) | `EBAY_ENVIRONMENT=fake` and the fake's address (NEO-555). Nothing on a real or sandbox eBay account: the fake starts every seller empty, and the specs seed the shipping policies they pick. Without the wiring every eBay spec FAILS, naming what is missing (it never skips): the test-mode line is each one's first assert. Proven by component and unit tests only, never by these specs: that Set me up never makes a shipping policy (`app/profile/credentials/ebay/*.test.tsx`, `convex/ebayConnect.test.ts`) and the 3 oz card weight reaching the package eBay prices (`convex/listingDrainEbay.test.ts`); the no-shipping-policies state ("Make a shipping policy on eBay", "Check eBay again") is now `profile/ebay-connect-and-setup`'s. CI's `NEONBINDER_PAUSED_PLATFORMS` may name `ebay`: the specs then take their paused branch |
| measured | **Nothing yet on this insert.** Every BSC step, a read or double-check included, waits 7 s plus the seconds "Waiting on BuySportsCards" is up (`expectAfterMarketplace`); the per-step `bscReadCeiling` (15 s, signed off 2026-11-05 against the real site's 792-card sheet) is gone now that BSC is the fake, which read the sheet in 0.8 s at most (Jason, 2026-11-15: bring every BSC wait to the fake's pace); every eBay step, Go live included, is 7 s now that eBay is the fake (NEO-555); every other step is 7 s. **To record after the first run on the fake:** each BSC step's time (Read Excellent, the send, the double-check) and the takedown's; whether the first two cards carry both a BSC card id and a SportLots one; whether the zeroing Sync reads "2 taken to 0" (one BSC row per card) |

### 1988 Topps Baseball — RETIRED as a fixture by NEO-475 (2026-11-09)

1988 Topps Base (`Baseball → 1988 → Topps → Topps`, BSC's "1988 Topps"; NEO-370,
approved 2026-11-01) was the BuySportsCards and eBay listing fixture.
Its 792-card sheet reads took 6-8 s and drifted past BSC's 30 s gateway, and
the seed paid about 1,544 BSC calls a run to build it. Both seller specs moved
to Future Stars (above), and the seed no longer provisions the year. Nothing in
the suite reads 1988 now; adding it back is a new real set and needs the
owner's approval.

### Football → 2026 → Bowman › Chrome — the BuySportsCards card-prefix listing fixture (NEO-458) ✅ APPROVED by Jason 2026-11-06

`tests/collection/inventory-bsc-listing-2026-bowman-chrome-prefix.spec.ts`
proves that a card of a parallel whose BuySportsCards numbers carry a prefix
lists on Sync and is not held back as "numbers this card differently". The case
is 2026 Bowman Chrome: BSC files the cards as
`2026 Bowman`, parallel `Chrome`, numbered `BCV-<n>` (BCV-26 Dak Prescott,
BCV-54 Patrick Mahomes II), while NeonBinder holds the same cards bare (`#26`,
`#54`), because a parallel's cards are a copy of Base's and the prefix is only
what links them to BSC's. The owner, 2026-11-06: "you just need to set the prefix
to load the set. This should be easily recreatable in dev/test." He offered this
set as the fixture, which is the approval this file asks for.

**Why this set.** It is the case, not a stand-in: no hand-made parallel has a BSC
card id to list, and no other real set whose BSC numbers carry a prefix is
already in the suite. It is small: the Base checklist is 200 cards and Chrome is
built from it, so the whole tree is built in-flow inside the standard budgets (no
raised timeout; the cold drill, the Base fetch and the Chrome build each wait 7 s
plus the seconds "Waiting on BuySportsCards" is up, and the drill helpers keep their
old ceilings only while SportLots is live: GUIDE hard rule 3).

| | |
| -- | -- |
| ancestors | `Football → 2026 → Bowman → Bowman` (BSC calls it "2026 Bowman"; NB strips the year). Under a SportLots pause the brand `Bowman` is hand-made by `drillToColdManufacturer` and BSC's year-wide sets are filed under it by name. With SportLots live the brand is SportLots' own |
| built by | **the spec**, through the Set Builder: `drillToColdManufacturer` + `drillToBaseVariant`, the Base fetched and saved (the wizard's four unknown players added as new), `Parallel` › `Chrome` selected, **Card prefix `BCV-` saved first**, then "Build from Base". Not the seed: the seed gains nothing, and the spec asserts the numbers it produces are bare |
| what the SPEC writes | in NB: the set's rows above (additive, left in place), the 200 Base cards and Chrome's 200 (198 copies of Base plus BSC's own `#BCV-41` and `#BCV-53`, all from the build since NEO-917; with #26 and #54 boxed, `#BCV-53` is deleted and the `Check for new cards` adds it back; a second press adds nothing), and the signed-in user's own rows (the listing state, one minted box `Bsc<token>` emptied and deleted, two box copies, the common price, set to $900 so a copy a killed run leaves for sale is priced out of any sale, and cleared). On BuySportsCards: the quantity (and the $900 price and SKU the drain sends) of **#26 Dak Prescott** and **#54 Patrick Mahomes II** of Chrome, 0 to 1 to 0 |
| writer | **sole writer among specs** of every row of this tree and of its BSC quantities. Like `inventory-bsc-listing-2024-topps-chrome-future-stars` it starts syncing (`listing=on`) and ends not syncing; both run in the ordinary shards since NEO-552 (each worker its own fake BSC seller). No other spec writes Football 2026, Bowman or Chrome (checked 2026-11-06: the Football specs use 2014 or add players by hand). Football's Years column is synced by this spec and by the 2014 team-leader spec: additive and id-keyed, so concurrent syncs add nothing twice |
| start-clean | none (NEO-555 removed the seller jobs' start-clean pass with the jobs). The fake BSC keeps each worker's listings until the pass's reset, and the spec's own takedown Sync and failure hook are what zero its two rows. A run killed mid-spec can leave #26 and #54 at 1 on the worker's fake seller until the reset |
| end state | **connected to BSC and NOT syncing, the box deleted, the common price cleared, every other box in-person**, as the Future Stars BSC spec |
| re-runs | **safe to re-run on the same seed**: the build steps adopt a tree already there and assert the same end state (prefix `BCV-`, cards present, #26 and #54 bare); the box is minted per attempt. A first run and a rerun both leave Chrome at 200 (a run killed between the `#BCV-53` delete and the check leaves 199, and a rerun then reds at its card total: re-seed), and `Check for new cards` reads `Chrome — Added 1 new card (checked BSC).`, then `Chrome — No new cards (checked BSC).`, on both. A rerun skips the build, so only a first run reads the build's notice and its `Added (2)` list |
| cron | not waited for, as the Future Stars BSC spec |
| measured | **Local, own Convex deployment, 2026-11-06, run with SportLots paused (the set-building and collector half only: the seller steps were NOT run, see the PR):** the cold drill to the Sets column under a hand-made `Bowman` about 8 s; Base fetched (`Kept all 200 cards from BSC`) 13 s after the press, wizard with four unknown players ("Add remaining players as new", no team or league step), `Saved 200 cards.` 15 s; the Parallel column listed 62 BSC parallels with no dialog; `Build from Base` on `Chrome` with the prefix already saved: `Chrome — Built 198 cards, 2 left off — not on either marketplace's list, 2 on BSC that Base doesn't have`, 4 s. **NEO-752, own deployment, 2026-12-08, SportLots paused:** with #26 and #54 boxed, `Check for new cards` on Chrome answered `Chrome — Added 2 new cards (checked BSC).` (198 to 200, `#BCV-41 Christian Kirk` and `#BCV-53 Travis Etienne Jr.`) and a second press `Chrome — No new cards (checked BSC).` (the notices' wording since the copy pass; the first runs read `… new cards. BSC only.`), each inside 7 s after the BSC wait; desktop and mobile green. **NEO-917, own deployment, 2026-12-19, SportLots paused:** the build itself now adds those two (`Built 198 cards, …, 2 added that Base doesn't have`, 200 in all; since NEO-1107 the line reads `Built 200 cards, …`, the count being what Chrome holds); with `#BCV-53` deleted the check answers `Chrome — Added 1 new card (checked BSC).` in 1.1 s and a second press `Chrome — No new cards (checked BSC).` in 0.8 s. Every step inside the 7 s budget after its helper's own live-sync wait (a historical measurement, taken before the BSC budgets came down to the fake's pace). Spec half before the seller steps: 21-32 s on desktop and 23 s on mobile. **To record after the first seller run:** the Sync's steps and the takedown's |
| live SportLots | **not run when written**: the spec was exercised with SportLots paused only. Its live branches (the Match Cards dialog on the Base fetch, the Reconcile Parallels dialog on the Parallel column's first visit) follow the seed's pattern and were never run; the first live run must check them |

### Topps 206 — the unmapped-Base fixture for `base-mapping-cancel-recovers` (NEO-248) ✅ APPROVED

`base-mapping-cancel-recovers` needs a real set whose **Base is UNMAPPED**, so
that selecting Base auto-opens `BaseSetPicker` and the Cancel → message → Retry
recovery can be exercised. It used to use `Topps Big League`; it cannot any
more, because Big League became the wizard fixture and `tests/setup.spec.ts` mapped its
Base in the seed job (the wizard fixture is Topps Stars of MLB Network since
NEO-475, and the seed maps that one's Base instead). A mapped Base renders `Re-map Base` instead of opening the
picker, and the flow fails on its first assertion — CI run 34006917636.

**The two needs are irreconcilable on one set** (one requires Base unmapped, the
other requires it mapped), so they get different sets.

Verified live on PR #235's preview, 2026-09-05:

| | |
| -- | -- |
| variant types | `Base` (BSC pill), `Insert`, `Parallel` — clean sync, no reconcile dialog |
| Base state | UNMAPPED — "BSC — No sets attached" |
| picker | auto-opens with `Topps 206 — set listing (BSC)` pre-filled; SportLots candidates `206` and `Base Set`, both "likely match" |
| cancel | "Base mapping cancelled — nothing was linked. Click Retry to pick a set, or Close to leave it unmapped" + a working `Retry` |

**It writes nothing.** The flow cancels twice and never confirms, so Base is
still unmapped when it finishes — idempotent, no restore step needed. **No other
flow may map this set's Base**, or this one loses its precondition the same way
it just did.

**Name-collision note.** `Topps 206` is a strict prefix of `Topps 206 NPB`. That
is safe for the drill because Maestro `text:` matchers are full-node-anchored;
only `id:` selectors are regex FINDS. (`Topps 206 NPB` itself is unusable as a
fixture — it has only an `Insert` variant type and opens a 2534-row
`Reconcile Inserts` dialog on first drill.)

### The ONE-MARKETPLACE fixture — Hockey / 1995 / Unknown (via the All Brands view) / Roanoke Express ECHL (NEO-255) ✅ APPROVED

> **NEO-237 (2026-09-21) renamed the manufacturer row and changed how the
> flow reaches it.** "All Brands" is now a VIEW pinned to the top of the
> Manufacturers column, not a row; SportLots' no-filter option of that name
> is routed by the manufacturer sync onto the year's brand-unknown row, which
> NB mints as **`Unknown`** (`ensureBrandUnknownRow`) and never names after
> the marketplace's label. The flow drills the pinned view
> (`MANUFACTURER: "All Brands"` on `drillToColdManufacturer`, which taps
> the entry in both modes and creates nothing), picks the set from the
> year-wide list, and asserts the collapsed Manufacturers card reads
> `Unknown` — the live proof of the routing, the year-wide filing and the
> view's back-fill. STEP 8's title negative now covers both spellings
> (`Unknown` and `All Brands`). The text below is the 2026-09-07 measurement
> record and still describes the DATA; read "All Brands" in it as "the row
> now called Unknown" wherever it means the manufacturer row, and as the
> view where it means what the flow taps.

> **Approved by Jason, 2026-09-09 (NEO-260).** This section previously said the
> flow would keep its `wip` tag until approval landed. It never carried one —
> nothing excluded it and it had been running on every PR regardless, which is
> how the gap was found. The `wip` note and the NEO-258 stall rationale are both
> stale and are struck; the flow runs in the full suite like any other.

**What was asked for:** one new real set —
**Hockey → 1995 → All Brands (now `Unknown`) → Roanoke Express ECHL**, `Base` — touched by
exactly one flow, `tests/set-selector/checklist-one-marketplace-match-cards-keeps-every-card.spec.ts`, which
fetches and COMMITS its 25-card checklist. Everything below was measured live
on PR #242's Convex preview (`fine-egret-808`) on 2026-09-07, so the decision
can be made on numbers rather than on a guess.

`tests/set-selector/checklist-one-marketplace-match-cards-keeps-every-card.spec.ts` proves the NEO-255 rule:
when exactly ONE marketplace is **attached** to a set, "Sync card checklist"
skips the Match Cards dialog, keeps every fetched card as a single-marketplace
card ("BSC only"), and goes straight to the entity review with **no "Back to
matching"**.

> **NEO-496 (2026-11-11):** the spec was renamed from
> `checklist-one-marketplace-skips-match-dialog`. It uploads the publisher's
> checklist before both syncs, and BSC plus a checklist are two sources, so Match
> Cards now opens on this one-marketplace set: the card the file leaves out (Chris
> Pollack's) waits in "BSC only (1)" and the spec keeps it, so every fetched card
> is still saved, and the wizard offers "Back to Match Cards". The no-dialog path
> above still holds for a one-marketplace fetch with no checklist in play.

**There is currently ZERO one-sided coverage.** Every flow in the suite that
reaches the pairing dialog — `tests/setup.spec.ts` ×3, `checklist-pairing-dialog-cancel`,
`fetchChecklistToTidyWalk` and its four `checklist-wizard-*`
callers, the three `*-commits` siblings, `inserts-1996-score` — is on a set with
BOTH sides attached. They cover the ≥2 half of the rule, which this ticket does
not change; none of them can express the =1 half.

| | |
| -- | -- |
| ancestors | `Hockey → 1995 → Unknown` (reached through the All Brands view; the row was called All Brands before NEO-237) |
| set | **Roanoke Express ECHL** |
| variant type | `Base` (the set's ONLY variant type — clean sync, BSC pill, no reconcile dialog) |
| checklist | **25 cards**, all BSC-only — FETCHED and **COMMITTED** by the flow |
| unknown names | **25 — all players, 0 teams** ("25 new players + 0 new teams need confirmation", "0 of 25 reviewed" when measured; since NEO-335 Phase 2 the banner reads "25 names need a look before this saves." and the header "Step 1 of …", a count NEO-467 replaced with a progress bar), stable for 27s after the wizard opened |
| Base mapping | left **UNMAPPED** on SportLots, on purpose — the flow cancels the picker |
| writer | `tests/set-selector/checklist-one-marketplace-match-cards-keeps-every-card.spec.ts`, **sole writer** |
| pre-synced by `tests/setup.spec.ts` | **no** — the flow pays its own cold syncs, on its own runner, in parallel (the NEO-248 rule: nothing goes in the seed) |

#### The measurements, against the ten questions this section used to ask

1. **The year.** Hockey's Years column holds **122 plain four-digit rows,
   1905–2026** — no `1994-95` form anywhere. 1995 was taken and is populated.
2. **The seed brand — NOT NEEDED, and the old drill was wrong.** The registry
   used to say "All Brands" is minted by `syncSetsAcrossManufacturers` and so
   cannot be selected until some other manufacturer's Sets column has mounted,
   which is why the flow drilled twice. **Measured: false for Hockey.** The
   Manufacturers column for 1995 comes back as `All Brands, Bowman, Classic,
   Donruss, Finest, Fleer, ITG, O-Pee-Chee, Pacific, Panini, Pinnacle, Score,
   Skybox, SP, Stadium Club, Topps, Ultra, Upper Deck` — 18 rows, `All Brands`
   among them, straight off the SportLots brand list and before any Sets column
   has mounted (1997 returns the identical list). One drill pass is enough and
   the flow now does one.
3. **The set.** `All Brands` for 1995 holds **134 sets**. `Roanoke Express ECHL`
   was picked as a small, regex-safe, obviously-minor-league one: **25 cards**.
   (`Dayton Bombers ECHL`, 32 cards, was measured end-to-end as the pilot and is
   therefore already committed on that preview — see "spares" below.)
4. **The base picker — ⚠️ THE PROPOSAL'S STATED PREMISE IS DISPROVEN.** This
   section used to claim SportLots "cannot even be *offered* at the base picker"
   because All Brands carries no marketplace ids, and the flow asserted the
   picker's `SportLots returned no base set for <set>` line as its precondition.
   **Measured: the picker shows 1 BSC candidate
   (`Roanoke Express ECHL — set listing (BSC)`) and 321 SportLots candidates,
   and that line never appears.** All Brands is a real SportLots brand row, so
   it carries a SportLots id and the whole 1995 SportLots catalogue is
   offerable underneath it.
   **The fixture is still correct, for a different reason.** `attachedSidesOf`
   counts a SportLots id only on a row at `setName | variantType | insert |
   parallel` (`SL_SET_LEVELS`) — a MANUFACTURER's id is explicitly not enough.
   The set row and its `Base` row carry a BSC id and no SportLots id, and the
   flow cancels the picker rather than attaching one, so the sync sees exactly
   one attached side. The flow's precondition assertion was rewritten to what is
   actually true (`BSC base candidate: …` exists), and the one-sidedness is
   asserted by the product's own words at the result line.
5. **The entity-review wizard.** Opens, on a **New Team** or player row, ~0.8s
   after the fetch resolves. 25 unknown names, all players. Footer offers
   `Add remaining players as new (25)` / `Skip remaining names (25)` /
   `Cancel (Esc)` and — the point of the ticket — **no `Back to Match Cards`**.
6. **The count chain — all four agree.** Measured on the pilot set
   (`Dayton Bombers ECHL`, 32 cards): `Kept all 32 cards from BSC. Nothing to
   match, no other marketplace attached.` → `All reviewed — save 32 cards?` →
   `Saved 32 cards.` → header `Cards (32)`.
7. **The badge — NOT YET OBSERVED.** `candidateToPairingCard` maps bucket
   `bscOnly` → `unmatched: "sl"`, `commitCardChecklist` writes the
   `unmatched-sl` attribute, which the row no longer badges (NEO-793: the
   spec now asserts no `BSC only` on the row), so the assertion is right by construction — but the checklist's
   Virtuoso list renders no rows in the probe browser (it renders none for
   2024 Topps Chrome's 335 cards either, so that is the probe harness, not the
   product), and the Maestro run is blocked before it (below). **The one
   unverified assertion in the flow.**
8. **SL-pane substring collisions.** None. `SL only` appears nowhere on either
   screen (0 occurrences on the committed checklist page). The base picker's
   rows are `aria-label="SportLots base candidate: <name>"`, which no assertion
   in the flow touches. The `MultiSourcePanel` renders `No sets attached.` under
   BOTH its BSC and its SPORTLOTS column, side by side at the same y — still
   deliberately not asserted on.
9. **The progress line — TOO SHORT TO ASSERT, and that is a finding, not a
   flake.** Recorded at 250ms resolution:

   | fixture | line appears | denominator appears | replaced by the result |
   |---|---|---|---|
   | Roanoke Express ECHL (25 cards) | t=0.12s | t=1.12s (`0 of 25 cards ready.`) | t=1.37s |
   | Dayton Bombers ECHL (32 cards) | t=0.13s | t=2.38s (`0 of 32 cards ready.`) | t=3.13s |

   So the whole `Fetching from BSC… <n> of <m> cards ready.` sentence is on
   screen for ~1.3s / ~3.0s and the `<n> of <m>` half for ~0.25s / ~0.75s, and
   the numerator never left 0. maestro-web spends ~2s per step in
   `hierarchyBasedTap`'s view-hierarchy wait, so the window is gone before the
   command after the tap can read the screen. Widening it needs a fixture of
   hundreds of cards, which this flow then has to review and commit. **The flow
   therefore does not assert the inline progress line at all**, says so in its
   header, and leaves that line to the `soloProgressMessage` unit tests. It
   also does not assert its Cancel, which lives and dies in the same window.
   The sentence does not begin with `Match Cards` or `Saved <n>`, so it
   collides with nothing.
   > **NEO-640 (2026-11-21), superseded for this spec:** with the checklist
   > uploaded the run has two sources and starts on the two-source progress
   > line, a group named "Fetching from BSC and your checklist…" (the ticking
   > count is aria-hidden), which stands until the dialog opens; the spec
   > asserts the line and its "Cancel card fetch" right after the press, and
   > that the line is gone once Confirm unlocks. A press of that Cancel is
   > proved by `checklist-pairing-dialog-cancel`, on a fetch whose BSC read the
   > fake holds.
10. **Measured cost.** Against the 600s per-flow kill in `run-e2e-queue.sh`, on
    a cold preview: drill to the year ~30s (SportLots years + manufacturers),
    Sets column ~20s, variant types ~15s, base picker ~8s, checklist fetch
    1.4s, wizard 2s, `Skip remaining names` → `All reviewed` 0.5s, commit 1.2s
    (with a further ~15s tail as the attention count climbs to 25 — gone
    since NEO-335: the commit stamps every card whose fetch-time lookup
    answered, so the count is whole at "Saved", and the flow now asserts it
    within R5's 7s). The Maestro
    run reached the base picker's cancel at **t≈95s** including sign-in, so the
    whole flow should land near **~2 minutes** — comfortably inside the budget,
    and in the same band as `checklist-pairing-dialog-cancel` (2m29s, measured
    on the same preview the same evening).

#### What STEPs 5, 6, 6b, 6c, 7, 9 and 10 do, and what that writes (NEO-335)

> **NEO-645.** The review's steps below (`Cards with no team`, `Ready to
> save`, Confirm & Save) are retired: Match Cards' Confirm saves the cards and
> the Tidy Up walk asks the rest, card by card. The spec's header comment
> (`checklist-one-marketplace-match-cards-keeps-every-card`) is the current
> account of its steps; what it writes is unchanged (one player, two teams,
> the answers on four cards).

Past its names the review now walks a TEAMS step of its own (NEO-335 Phase 2:
subtitle `Cards with no team`, intro `Pick a team for each card, or leave it
for later.`, footer `Next (Enter)`) before the Save step (`Ready to save`,
`Save N cards?`, Confirm & Save). This fixture is a true blank: BSC lists no
team for any of the 25, so every card is on the teams step (the same 25 the
old attention count climbed to). The step prints no count, and since NEO-467
neither does the header: its progress bar (`Wizard progress`) names the step
in its value text. (The Tidy Up walk that replaced this review, NEO-645,
shows its bar alone, with no count and no value text, NEO-681.)

- **STEP 5** uploads `1995-hockey-roanoke-express-echl-base-one-live` (24 of the 25 cards; Chris Pollack's row is left out) before the sync, so BSC is asked about his card only (`Teams from your checklist: 24 of 25 cards.`), and asserts the sitting opens with nothing decided (a name step, no
`Decided (N)` history; NEO-467) and no step count anywhere. STEP 6 creates Chris Pollack (a recorded Hockey no-match the catalogue does not hold) and skips every other person. STEP 10 uploads the same file again; its final banner is exactly `Saved 25 cards. Teams from your checklist: 24 of 25 cards.`
- **STEP 6** creates the first player the wizard presents ("Add as New
  Player"; header `New player`), with ONE hand-staged career team
  this worker's real one-word club from `recordedNoMatchName(env, "checklist-one-marketplace-match-cards-keeps-every-card")` (NEO-413; written `<club>` below) (1994–1996), decided "Add as New Team" in its own New Team step
  (header `New team`). Every other name is skipped. Whichever Roanoke name
  that is, no other flow touches it.
- **STEP 6b** reads the teams step: that player's card is a player line with
  `<club>` CHECKED by default. Since Phase 2 a career pre-fills only when
  EXACTLY ONE of its teams covers `[setYear-1, setYear]` (C2,
  `careerTeamVerdict`); the set year is 1995, the window `[1994, 1995]`, and
  the 1994–1996 stint covers it — the only one that can (Wikidata career teams
  met on the way are skipped, and a skipped team string is not a team). The
  other 24 cards have no players (their names were skipped), so they share
  ONE line, `Cards with no players (24)`, on `Leave for later`. Its card list
  (`#NNO, #NNO, #NNO +21 · 24 cards`) opens; card 1 takes
  `Just this card… — #…` → `No team on this card`; card 2 takes
  `Just this card…` → `Other team…` → the search field (`Team name to find`),
  where NEO-518 comes first: the field is pressed, `pittsburgh` typed, and the
  set's league and year rank the list (this is a Hockey 1995 set, so the NHL's
  Pittsburgh Penguins lead the long-gone Pirates and the Panthers college team,
  all catalogue rows; the old context-free search listed the Penguins LAST),
  the Penguins are the highlighted option (`aria-selected`) and the create row is
  last, and Enter checks `Pittsburgh Penguins — #…` on that card (no write beyond
  the card's local answer); then card 2's real answer replaces the pick: `Other
  team…` again → `RXO<token>T` → `No matches.` → Enter → the New Team dialog →
  `Create team RXO<token>T`, which joins that card selected (the Penguins
  radio is then unchecked); the line itself stays on `Leave for later`.
- **STEP 6c** leaves with `Next (Enter)` and asserts the Save step fills the
  progress bar (`aria-valuenow` 100, never below the teams step's percent)
  and `Save 25 cards?`.
- **STEP 7** asserts the pill reads `22 need you` within 7s of
  `Saved 25 cards.` (25 − the "no team" card − the RXO card − the pre-filled
  card; one card per player here, measurement 5).
- **STEP 9** walks the drawer's `Next card` from `NB272-…` (it sorts first)
  to the two cards with a team chip, in whichever order the checklist shows
  them, and asserts `Remove team <club>` on one and
  `Remove team RXO<token>T` on the other.
- **STEP 10** re-syncs. The content review always opens (the pre-filled and
  RXO cards store a team BSC does not list; skipped cards store no player
  link against an incoming name), and the flow presses `Skip changes`. With
  no names left the review opens TEAMS-ONLY — on `Cards with no team`, no
  bulk links, ONE line `Cards with no players (22)`
  on `Leave for later` (exactly the cards left for later), the pre-filled card
  not asked again —
  then ONE Next lands on Save (`Ready to save`), `Save 25 cards?`, and Confirm & Save lands
  `Saved 25 cards.` again.

So the flow writes, on top of the 25 cards: one PLAYER (a real Roanoke name,
Hockey) with one stint, two TEAMS `<club>` and `RXO<token>T` (Hockey),
each on one card, `teamNoneConfirmedAt` on another, `teamCheckDoneAt` on
every card, and a second commit of the same 25 cards. The set stays single-use per preview
deployment and the flow remains its sole writer. Every card is `NNO`, so
cards are told apart by POSITION in the section, by the team they carry, or
by the drawer's own order — never by number or marketplace name.

#### What STEP 8 writes, and why it has to write anything (NEO-272)

The flow ends by opening a card's detail drawer and asserting that the server's
generated `listingTitle` carries the set name and NOT `All Brands` — the live
half of NEO-272, and the only place in the suite where the sync's legacy
adoption of a marketplace-supplied brand-unknown row is exercised.

It cannot read that title off one of the 25 committed cards. **Every card in
this set is numbered `NNO`** (measurement 3's checklist), so all 25 rows offer
an identically-named `Edit card NNO` control, and `CardChecklist`'s Virtuoso
list renders ~3 rows above its own scroll viewport whose bounds are real and
whose pixels are clipped (`increaseViewportBy={{top: 200, bottom: 400}}`). CI
run 34556066366 tapped the first of those at (687,233) — the `Cards (25)`
header — and the drawer never opened. NEO-272 made the labels distinguishable
("Edit card NNO, Jon Larson"), which fixes the screen-reader half, but the card
NAMES here are the marketplace's and unknowable to a flow.

So STEP 8 hand-adds **one** card, `NB272-${ATTEMPT_ID}`, with no card name (the
server defaults it to `Card #NB272-<attempt>`), and reads the title off that.
`addCustomCard` writes `generateListingTitle` at creation and composes it
through `findAncestorLabels`, which reads `metadata.isBrandUnknown` off the very
manufacturer row STEP 1's sync had to stamp. The added row carries no
marketplace ids, nothing attaches any to it, and it lands after every count
assertion in the flow, so `Kept all 25`, `Save 25 cards?`,
`Saved 25 cards` and `Cards (25)` are all already banked. This flow is the set's
sole writer (table above), and the set is single-use per preview deployment —
the same reason STEP 4 can assert an empty checklist.

#### The base-mapping panel: Close now dismisses it, and the flow taps it

Since 2026-09-08 (`0411cd8`, `13deac4`) pressing **Close** on the
"Base mapping cancelled — nothing was linked…" panel actually dismisses it for
that variantType and hands back a primary **`Map Base Set`** button; the page
also carries `pb-[50vh]` of scroll headroom. The flow uses both: it cancels the
picker, asserts the cancelled-mapping message, presses **Close**, and then
asserts the panel is gone and `Map Base Set` is offered. That last assertion
earns its place twice over — it is the positive proof that Cancel left the row
**unmapped**, because a Base that had picked up a SportLots mapping would read
`Re-map Base` instead, and the whole one-marketplace precondition would be gone.

All of that is verified green under Maestro on PR #242's preview. Two sibling
flows were re-run on the same build to prove the new button label collides with
nothing: `base-mapping-cancel-recovers` (53s) and
`checklist-wizard-skip-not-a-person` (6m14s), both of which gate on
`.*Select Base Set.*|.*Re-map Base.*` — `Map Base Set` matches neither.

#### ⛔ STILL NOT GREEN: a headless-Chrome frame stall, not the app

Root cause found on 2026-09-08 and written up in
`.claude/agent-memory/neonbinder-web-dev/reference_maestro_web_frame_stall_kills_scrolling.md`:
maestro-web's only scroll primitive is `window.scroll({behavior:'smooth'})`,
which is frame-driven, and headless Chrome's renderer stops producing frames at
the set-selection render (rAF 0 ticks in 2s while `setInterval` fires ~125).
Every scroll then moves 0px and still reports COMPLETED. It is not the app and
not this fixture — Topps Big League stalls at the same step.

The flow was rewritten to use **no scroll primitive after the set is selected**;
the one that remains is in STEP 2, before the set is picked, where frames are
still alive. That is not enough, because the checklist is below the fold and
maestro-web's element lookup is **viewport-bounded**, so it cannot be tapped or
asserted either. Measured at 1024x625, panel dismissed, app parked at scrollY 42:

| | document | on screen | |
|---|---|---|---|
| `Map Base Set` | 461–493 | 419–451 | ✅ |
| `Multi-source sets` | 534–554 | 492–512 | ✅ |
| `Cards` / `Add Card` | 809–841 | 767–799 | ❌ |
| `No cards in this checklist yet.` | 881–905 | 839–863 | ❌ |
| `Sync card checklist` | 921–953 | 879–911 | ❌ 254px under |

Four routes were tried and recorded in the flow's STEP 4 so they are not
retried: a direct `assertVisible` on the below-the-fold text (fails —
`Assertion is false: "No cards in this checklist yet." is visible`); the
keyboard (maestro-web supports ENTER and BACK_SPACE only, so focus cannot be
walked down with Tab); a pre-selection scroll (the app re-scrolls on every
column reveal — max 719 before the set becomes 219 after, and the sequence
settles at 42); and a scrollbar-track click (`tapOn: point: "99%, 85%"` landed
at (1013, 531) twice, hierarchy still `root=[0,0]`).

**The unblock is in the harness.** The same run scrolls and finishes green with
a second CDP client attached for its duration, which prevents the stall. The
flow keeps its `wip` tag until that lands; nothing about the fixture is in
question — every number in this section was measured on it.

#### Why the fixture has to be REAL

A hand-made subtree carries no marketplace ids on any ancestor, so neither side
is resolvable, neither is fetched (NEO-239), and `fetchCardChecklist` returns
`candidateCount: 0`. `CardChecklist` has skipped the dialog on that path since
NEO-137 — **it would pass whether NEO-255 shipped or not**, which is exactly
the R2 fall-through this fixture exists to avoid. The feature only exists where
one marketplace genuinely answers.

`syncSetsAcrossManufacturers`' BSC phase files every BSC set whose name
prefix-matches no brand's `setNamePrefix` under the year's brand-unknown row
(`Unknown`; "All Brands" before NEO-237) — the minor-league, junior, college
and team sets. Those sets get a BSC id and no SportLots id, at any level a
SportLots attachment can live on, which is what makes them one-sided. The
SportLots phase NEO-237 added SAVES the sets SportLots lists that NB has no
row for (since 2026-09-21; a review modal stood in between before) — but only
as NEW `setName` rows with their own Base: `routeSlSets` hides every entry
that an existing set EQUALS or word-boundary-PREFIXES, and no path attaches a
SportLots id to a row BSC filed. So the phase adds rows beside this set under
`Unknown` and cannot make this set itself two-sided; the flow reaches it by
its exact name through the search box, so the extra rows do not change what
it taps. (See item 4 above for what is NOT true of the row.)

#### Sole writer — and why this one cannot be read-only

The read-only `checklist-wizard-*` flows share one set (Topps Big League then,
Topps Stars of MLB Network since NEO-475) because they all exit through
Cancel → Discard. **This flow cannot.** The defining outcome of NEO-255
is that the cards are *kept*, and that is only observable after a commit: a
build that skipped the dialog and then committed nothing would pass a read-only
version of this flow. So it commits, on the 1996-Score / `*-commits` model —
its own real set, exactly one flow touching it, no flow reading it. Different
sets share no `selectorOptionId`, no `cardChecklist` rows and no skip records,
so it runs concurrently with everything else and nothing needs restoring.

It resolves every unknown name as a **skip** before committing: skips create no
players and no teams, so the commit mints nothing global, raises none of
NEO-236's per-team `New Team` steps, and leaves only this set's own cards and
skip records behind.

**It drains its own fixture**, deliberately and acceptably. After the commit the
set holds cards, so the next sync is a RE-sync (content-diff review, not a first
fetch) and its names are known. CI reseeds the preview every run, so the
first-fetch path is the CI path; a LOCAL re-run against an already-committed
deployment fails at STEP 4's `No cards in this checklist yet.` assertion,
correctly; the fix is a fresh `npm run test:e2e:seed`. **A local validation therefore gets
exactly one committing attempt per set per deployment.**

#### It also carries NEO-272's only live assertion (STEP 8)

The flow's last four commands open ONE committed card's detail drawer and assert
that the drawer's `Card title` names the set and **not** `All Brands`. That is a
second feature riding this fixture, documented as such in the flow's header, and
it is here because this is the suite's only subtree under a manufacturer row
whose brand NB has not identified — a flow of its own would need a second real
set and another owner approval for a claim this one is standing three lines away
from.

`All Brands` is not a brand: it is the marketplace's no-filter option on its
brand axis ("show all cards from all brands"), carried as a manufacturer row, and
the sets under it are the ones whose brand NB has not identified. Its name says
nothing about any card beneath it, so composing it into a buyer-facing listing
title is meaningless text — which is what STEP 8 pins.

Why the fixture is the right one, beyond convenience (updated for NEO-237):
SportLots' own brand list for Hockey 1995 carries its "All Brands" option
(measurement 2 above), and the manufacturer sync now ROUTES that option onto
the year's brand-unknown row — minted as `Unknown` with the flag set in the
same transaction (`ensureBrandUnknownRow`), the option's id attached, its
label never stored. The old *legacy adoption* branch is gone. What a live
run proves that `convex-test` cannot is the chain on real data: SportLots
really lists the option, the real adapter returns it, the sync routes it,
the year-wide Sets sync files this set under that row (STEP 2's `Unknown`
card), and the title generator drops the row (STEP 8). Every CI run of this
flow runs that chain cold.

It is **read-only**: nothing is typed, the drawer's fields commit only on Enter
or a changed blur, and `previewListingTitle` stays `"skip"` until Regenerate is
pressed, so the drawer costs no server round-trip. **Estimated at ~7-9s and not
yet measured** — no preview existed when it was written. First green run that
records a real title on this set should tighten STEP 8's positive assertion into
one anchored shape and note what it measured.

Note for a fixture swap: STEP 8's negatives name the literals `Unknown` (what
NB mints the brand-unknown row as, on every year) and `All Brands` (the
marketplace option's label, which must never be stored as a row name). STEP 1
hard-codes `All Brands` as the util's cue for the pinned VIEW, and STEP 2
asserts the collapsed card reads `Unknown`. A year whose brand-unknown row is
somehow named differently breaks STEP 2 first, loudly, so the three cannot
silently disagree — but they must be changed together.

#### Spares, if the set ever has to be swapped

Same shape, same ancestors, all verified present in the 134-set column and all
regex-safe: `Dayton Bombers ECHL` (**32 cards — already committed on PR #242's
preview by the pilot probe, so it is spent there**), `Dunkin Donuts Portland
Pirates AHL`, `Halifax Mooseheads QMJHL`. (`Tulsa Oilers CHL`, `Memphis
RiverKings CHL`, `San Antonio Iguanas CHL` and `Fort Worth Fire CHL` were
spares too; since NEO-330 each is a wizard flow's own fixture — see "The 1995
minor-league hockey wizard fixtures"; since NEO-942 Memphis RiverKings CHL is
`mcp-match-cards-confirms-a-parked-row`'s own.)
Swapping is a one-line edit to `output.SET` in the flow's STEP 0 plus the two
name literals in this section. Avoid names carrying regex metacharacters or a
`/` (`Electrolarm/Z-104 …`, `Kellogg´s …`).

### Hockey → 1997 — the via-All-Brands brand fixture (NEO-237) ✅ CLAIMED by Jason 2026-09-21

**What was asked for (plan §0.1, answered "yes, Hockey 1997 claimed"):** one
real YEAR — **Hockey → 1997** — owned end to end by exactly one flow,
`tests/set-selector/brand-via-all-brands-narrows-sportlots.spec.ts`, which proves
on live marketplace data that a brand SportLots has no entry for can be linked
THROUGH SportLots' "All Brands" option, narrowed by an NB-owned set-name
prefix, and that Sync Sets is two-sided (BSC filed by prefix / into `Unknown`,
then SportLots asked per brand). **NEO-306 changed what the SportLots phase
does with what it finds:** SportLots-only names are no longer saved as sets
(the 2026-09-21 auto-save is gone); each waits in its brand's review, opened
from the "N SportLots sets to sort" pill on that brand's own Sets column. This
flow never opens one (it works in the All Brands view, which has no pill);
what it reads of the SportLots phase is that it RAN — see (3) below.

Why 1997: the same SportLots brand list as 1995 (measurement 2 above — 18
entries, "1997 returns the identical list"), a full hockey year on both
marketplaces, and nothing else in the suite touches it. The year is COLD on
every CI run; the flow pays its own syncs on its own runner.

| | |
| -- | -- |
| ancestors | `Hockey → 1997` |
| what the flow WRITES | a manufacturer row **`SPx`** (via "+ Custom"; the create itself links it through All Brands because the year carries SportLots ids — there is no opt-in on the confirm since Jason's 2026-09-21 preview pass; prefix defaulted to its name); the per-brand SportLots reviews the year-wide sync writes (NEO-306; 74 SportLots-only names measured on the first run, see (3) below — unsaved, never read or asserted); the year-wide BSC filing (every brand plus `Unknown`) and the re-home of `SPx…` sets out of `Unknown` |
| what it never does | fetch a checklist, map a Base (the picker is cancelled), rename or delete anything |
| writer | **sole writer** of the whole year; no other flow may drill Hockey 1997 |
| pre-synced by `tests/setup.spec.ts` | **no** |
| re-runs | **fresh-only per deployment** (same contract as the 1995 fixture): a second run finds `SPx` already there, the "+ Custom" form SELECTS it with no confirm, and STEP 3 fails on the confirm sentence by name. Re-seed before re-running locally |

**The prefix is `SPx`, MEASURED 2026-09-21** on PR #272's Convex preview
(local Vite pointed at the preview after CI run 35658444013's seed; the
flow passed end to end in 4m24s). That run still pressed the confirm's
opt-in control; the same day's preview pass removed it (the create links
through All Brands whenever the year carries SportLots ids) and pinned the
year's `Unknown` row directly under the All Brands view in the Manufacturers
column. The flow's STEP 3 no longer branches on the control and STEP 5 reads
the attributes panel's SportLots cell instead; neither the order nor those
reads have been measured yet — the next CI run of the flow is the
measurement. It was chosen from the product's constraints first and the
reading confirmed them:

* SportLots' hockey brand list has no `SPx` entry, so the product can only be
  reached through All Brands — the case the feature exists for;
* it is one regex-safe token, and the word-boundary matcher keeps it apart
  from the real `SP` brand in both directions ("SPx" does not start with
  "SP" at a boundary; "SP Authentic" does not start with "SPx");
* the 1997-98 product is small: a base set and a handful of parallels, so the
  narrowed SportLots list sits at 1–8 entries;
* and BSC's set named exactly `SPx` (1) keeps the auto-save OUT of the prefix:
  `routeSlSets` hides every SportLots entry that a set NB already has EQUALS
  or word-boundary-PREFIXES, so under `Unknown` the `SPx…` entries are
  variants of that BSC set, never new roots — nothing named `SPx…` is minted
  from SportLots, the re-home moves only BSC's rows, and (2)'s picker pane
  (the adapter's narrowed list, which `BaseSetPicker` never filters by what
  is attached) reads the same in both worlds.

What the flow needs true of the lists, which step reads each, and what was
read:

1. BSC lists ≥1 set whose name starts with `SPx` for 1997 hockey — **read:
   a set named exactly `SPx`**, filed under `Unknown` by the year-wide sync
   and re-homed by the create; STEP 4 picks it in the view and reads
   `Manufacturers: SPx — change`, STEP 5 reads "N sets moved out of Unknown";
2. SportLots' all-brands list for 1997 holds 1–8 entries starting with
   `SPx` — **read: ≥1 `SportLots base candidate: …` and no search box** in
   STEP 4's picker pane (`BaseSetPicker` renders the box above 8);
3. the year-wide sync ASKS SportLots per brand — **read: 74** SportLots-only
   names classified as new on the first run, measured through the review
   modal that stood here until 2026-09-21. Since NEO-306 those names are
   written to each brand's review, not saved as sets, and the view says
   nothing about them. STEP 2 therefore reads what the sync says about the
   SportLots side: the notice `SportLots skipped: no SportLots ids on this
   path.`, asserted ABSENT live and PRESENT under the pause —
   `syncSetsAcrossManufacturers` puts "sportlots" into `skippedSides` only
   when NOT ONE brand of the year passes the ATTACH gate, so its absence
   means SportLots was asked. Neither reading is measured yet; the next CI
   run of the flow is that measurement. The 74 stays here as what this year
   answered, not as anything a step reads, and the labels behind it are
   SportLots' business — no flow may assert one as a literal.

   **Superseded by NEO-306 (kept for the record).** The review is now the
   surface where SportLots-only names are seen and filed, proved on 2026
   Bowman (`tests/setup.spec.ts`'s 2026 Bowman step, the merged flagship flow's STEP 1). What follows
   described the auto-save world. **The gap, and the affordance that would
   close it.** No step proves a set was SAVED, because nothing on screen tells an SL-minted set from a
   BSC-filed one: a set row is not terminal, so the view shows no `SL` pill
   on it (the id is on its Base, reachable only once the set is picked BY
   NAME), and a minted row's name is a SportLots label behind a brand prefix
   — no surface names one and no flow may guess one. This fixture's own brand
   cannot supply a reachable example either: BSC's set named exactly `SPx`
   word-boundary-prefixes every `SPx…` SportLots entry, so `routeSlSets`
   mints nothing under it. That is deliberate — it is what keeps (2)'s picker
   pane identical in both worlds — and it is also why no example exists here.
   Two ways out, neither taken on the PR that removed the notice:
   * **product, preferred (an affordance, not a notice):** put a set row's
     marketplace coverage ON the row — the `SL`/`BSC` pills `EntitySelector`
     already renders for terminal rows, derived from the subtree rather than
     the set's own empty `platformData` — AND a way to REACH such a row that
     does not need its name, since a pill is not searchable. The cheapest is
     the machinery NEO-237 already built: a `leadRow` group, or a second
     pinned entry beside `All Brands — every set in <year>` whose
     `aria-label` is a flow handle by construction, for the sets this year
     has no BSC listing for. It answers a real dealer question ("which of
     these can I not pull a checklist for?"), and it gives E2E a named handle
     to the row and then to its Base's `SL` pill. Jason's call — it is a UI
     change, not a test fixture.
   * **fixture:** a brand whose BSC set does NOT prefix-cover SportLots'
     entries, so the sync mints `<BRAND> <label>` rows the flow can find by
     its own prefix. That needs a live measurement of both lists for the
     candidate year and conflicts with (2) as written here. Re-measure and
     record before changing STEP 0.

If a replacement is ever needed, swap STEP 0's `BRAND` for another 1997-98
product SportLots has no brand for and re-measure — candidates considered,
none measured: `Zenith` (Pinnacle's; fails if SportLots spells it "Pinnacle
Zenith"), `Be A Player` (ditto), `Black Diamond` (Upper Deck's; fails if
spelled "Upper Deck Black Diamond"), `Leaf` (real brand, but ~10+ SportLots
entries, so (2) needs the search-box assertion rethought). Avoid names with
apostrophes or regex metacharacters (`Collector's Choice`, `McDonald's`).

The SportLots phase is year-wide (every brand's own list, the all-brands list
once per via-All-Brands brand and once for `Unknown`), so its reviews land
under whichever brands own the names; no brand, name or count is asserted at
all (see (3)). A set row is not a terminal row, so the view shows no
`SL` pill on one — the Base-carries-the-id shape is the helper's unit test,
and the link this fixture proves live is STEP 4's narrowed picker pane under
`SPx`.

### Baseball → 1990 — the known-brands fixture (NEO-294) ✅ CLAIMED by Jason 2026-09-22

One real YEAR — **Baseball → 1990** — owned end to end by exactly one flow,
`tests/set-selector/known-brand-files-set-and-operator-move-sticks.spec.ts`,
which proves on live marketplace data that (a) a BSC set whose name starts
with an entry of NB's curated known-brands list (`convex/knownBrands.ts`, 39
names at NEO-294, 70 since NEO-527) is filed under a brand row the sync
CREATES for it rather than under the year's `Unknown` (`CMC`, and since
NEO-527 the year's flagship `Topps` set under a sync-made `Topps` row, read off
the All Brands view as the option "Topps Topps"; with SportLots paused nothing
else can make that row, because the seed never drills 1990), and (b) an operator's later `Move to another brand`
outlives the next forced Sync Sets — the `metadata.brandSetByOperator` stamp
every automatic re-home skips.

**Why 1990, and why it replaced a proposed Hockey 1996.** 1996 was chosen
first on the reasoning that its SportLots brand list was bracketed by two
measured years; the brand it would have used (`Leaf`) was a hobby guess and
nothing about that year had been read. Jason moved the fixture on
2026-09-22: **Baseball 1990 is the year the ticket's own evidence came
from.** The collector pass read all 955 set names sitting under `Unknown` on
dev and curated the list from them, and 1990 — the great minor-league
team-set year — is the densest part of that sample. Brands the pass recorded
in THIS year's Unknown bucket: `ProCards`, `CMC`, `Star`, `Best`,
`Sportflics`, `Leaf`, `Swell`, `Perez-Steele`, `MSA`, `Little Sun`,
`Kenner`, `Eclipse`, `Boxscores`, `Mother's Cookies`. So "this year holds a
set the list claims" is a measurement rather than a guess.

**The brand the flow uses is `CMC`**, chosen off that measured list in this
order: not an English word (so it cannot quietly match an unrelated set —
that rules out `Star`, `Best`, `Eclipse`, the three the module itself flags
as accepted risks); no apostrophe (rules out `Mother's Cookies`, whose match
is one typographic apostrophe away from failing safe); one regex-safe token
with no whole-word prefix relation to any other entry; a MINOR-LEAGUE issuer,
so SportLots' baseball brand list almost certainly has no entry for it —
which is what keeps the claim honest once the pause lifts, and what rules out
`Leaf`, a major baseball brand of the era SportLots very likely does carry;
and the most numerous of the remaining names in the sample (`CMC` 27 against
`ProCards` 6, `MSA` 2, `Little Sun` 2, `Kenner` 2, and a handful of ones).
`ProCards` is the drop-in replacement, then `MSA`, `Sportflics`,
`Boxscores`, `Swell`, `Kenner`. Changing it is a one-line edit to the flow's
STEP 0.

| | |
| -- | -- |
| ancestors | `Baseball → 1990`, reached through the pinned All Brands view |
| what the flow WRITES | every brand row the known list mints for the year (expected `CMC` among others), the year's `Unknown` row, the year-wide BSC filing of every set under one of them, and ONE operator move of a `CMC…` set into `Unknown` (stamped `brandSetByOperator`) |
| what it never does | fetch a checklist, map a Base, rename or delete anything, create a brand by hand, or add a row to Baseball's shared Years column |
| writer | **sole writer** of the whole year; no other flow may drill Baseball 1990 |
| pre-synced by `tests/setup.spec.ts` | **no** — the flow pays its own cold syncs on its own runner |
| re-runs | **fresh-only per deployment**, the same contract as the 1995 and 1997 hockey fixtures: a second run finds the set already under `Unknown` and already stamped, so the flow's `Manufacturers: CMC — change` assertion fails by name. CI reseeds the preview every run, so the first-run path is the CI path; re-seed before re-running locally. The flow deliberately does NOT restore the set — a restore would make a re-run green while proving the filing from the operator's own move rather than from the list |

**The shared-sport question, answered: it adds no row above set level.**
Baseball's Years column is synced from the marketplaces and already holds
1990, and the year level of `drillToColdManufacturer` has no create path
at all (it goes red if the row is missing). Everything this flow creates
lands in the Manufacturers column of 1990, which nothing else drills. The
fold hazard in "Adding ROWS to a shared column" below therefore does not
apply, even though the SPORT is the one twenty other flows use.

#### What the first CI run must still measure

The collector pass read DEV. The flow runs against a PR preview seeded from
empty, and nothing had been pushed when it was written, so no reading was
possible against the code under test. Confirm and record here:

1. **BSC lists ≥1 set for Baseball 1990 whose name word-boundary-starts with
   `CMC`** — read off the flow's `Manufacturers: CMC — change` card. Swap
   STEP 0's `BRAND` from the ordered list above if not.
2. **The cost**, against `run-e2e-queue.sh`'s 600s per-flow kill. This is the
   open question the move to 1990 trades for certainty: it is a far bigger
   year than Hockey 1997, and the flow pays the year-wide Sets sync TWICE
   (cold, then forced). The only comparable figure is
   `brand-via-all-brands-narrows-sportlots` on Hockey 1997 — 4m24s for ONE
   year-wide sync that also made ~18 live SportLots POSTs this flow never
   makes. If the total lands near the kill, the cheap fix is to drop the
   flow's final re-pick (the breadcrumb and the card say the same thing
   twice); the expensive one is a smaller year, for which `Sportflics` (a
   mainstream 1986-90 issue) would be the brand.
3. **That the year stays under the two caps that would make the flow lie.**
   `MAX_SETS_PER_YEAR_VIEW` (1000) bounds what the All Brands view LISTS —
   past it the flow's filter could come back empty, which is a red, not a
   wrong green. `MAX_YEAR_SET_ROWS` (3000) bounds the year index — past it
   `plan.moves` is skipped WHOLESALE ("too many sets this year to move any
   out of Unknown"), which would make the survives-a-sync half pass
   **vacuously**, with no on-screen signal at all. Read the Convex log for
   `year set index truncated` on the first run. Both caps are well above "a
   few hundred BSC sets" — `setFromMarketplace`'s own description of a full
   baseball year — but 1990's minor-league team sets are exactly the tail
   that makes a year unusually long.
4. **Nothing about the known-brand COUNTS.** `syncSetsAcrossManufacturers`
   puts "N brands added from the known list" / "N sets filed under a known
   brand" into its `summary`, which reaches only `res.message` — and
   `ensureSelectorOptions` composes the column's done row from `pausedSides`
   / `failedPlatforms` / `skippedSides` / `unlinkedTotal` and nothing else,
   dropping `res.message` on success (`slCreated` was the one count that
   reached it; that sentence was removed 2026-09-22 — see the Hockey 1997
   section). Those two sentences have
   **no UI surface** and no flow may target them. The flow asserts the
   STRUCTURE instead (which brand row the set hangs off), which is the
   stronger claim anyway.

#### Why it cannot be a per-worker hand-made fixture

The known list is consulted inside `syncSetsAcrossManufacturers`, on the sets
a marketplace returned. A hand-made subtree carries no ids, so neither side
is resolvable, nothing is fetched and there is nothing to file (NEO-239) —
and with nothing to sync there is no automatic re-home for the operator's
stamp to survive either. The move CONTROL itself needs no marketplace, and
that half lives marketplace-free in `tests/set-selector/move-set-to-another-brand.spec.ts`
(`msb-` prefix below); only the two claims above need a real year.

### The TEAM-link alias fixture — Baseball / 1996 / All Brands / New Haven Ravens Rally Raffle (NEO-475) — approved by Jason 2026-11-09

One real set, touched by exactly one flow,
`tests/set-selector/tidy-up-team-link-saves-the-printed-name-as-a-team-alias.spec.ts`, which
fetches and COMMITS its checklist. It replaced the 300-card Line Up Venezuelan
Winter League (section below, now history) to cut the suite's BuySportsCards
traffic; the flow's feature and every assertion are unchanged (what it proves:
the section below).

| | |
| -- | -- |
| BSC cards | **9**, one an NNO raffle entry card (read-only probe, BSC only, SportLots paused, 2026-11-09) |
| unknown names | **1 club + 2 players** by the probe: the club `New Haven Ravens` (the row under test; the catalogue holds no team of the name) and `Edgard Velazquez`, `Rodney Pedraza`. The other cards resolve to catalogue players. Whether the wizard also stages the NNO card's name is **not yet measured** |
| recording | `New Haven Ravens`, Velazquez and Pedraza are recorded no-matches, so the club's New Team step opens with the whole name in `New team name` (no location, years or league to prefill), which the flow's NEO-307 check reads |
| path | Baseball → 1996 → the All Brands view (it lists every set of the year) → the set by its exact name. Its brand row is expected to be the year's `Unknown` (no known brand's name prefixes it; **inferred**, 1996 was not synced in the probe) |
| measured on the UI | **nothing yet**: the counts at open, the settled row count and the settle time are to be recorded from the first run. The flow keeps its 180 s lookup ceiling (set on the Venezuelan set's ~144 s live settle) until a run measures this one |
| live SportLots | **unmeasured**: chosen while SportLots was paused. The flow cancels the base picker either way, so the set stays one-sided; the live picker's SportLots candidates for 1996 are offered and declined, never checked here |

**Sole writer, self-cleaning on the TEAM side**, exactly as below: the club is
linked to the minted `Loc<token> Ali<token>` with its alias, the alias is read
back in Team Management, then removed. The set drains within a run (a
committed set's names are known); CI reseeds every run; a LOCAL re-run needs a
fresh seed. The Baseball → 1996 columns are shared with
`inserts-1996-score-one-nb-set-two-bsc-sources` (Score), as before.

### The TEAM-link alias fixture — Baseball / 1996 / All Brands / Line Up Venezuelan Winter League (NEO-330) — RETIRED by NEO-475

> **History.** No flow reads this set since NEO-475 (2026-11-09): the alias
> flow moved to New Haven Ravens Rally Raffle (above). Kept for what the flow
> proves and for the measurements; its players' recorded no-matches still back
> `support/recorded-names.ts`. Approved by Jason 2026-10-10.

One real set, touched by exactly one flow,
`tests/set-selector/checklist-wizard-link-team-saves-alias.spec.ts`, which fetches and COMMITS its
checklist. Approved by Jason 2026-10-10 for a probe and, on a measured team
row, the re-fixture; measured live on PR #314's Convex preview that day with
the reference catalogue loaded and SportLots live.

**What the flow proves** (NEO-284): a LINK decision on a TEAM row in the
entity-review wizard (since NEO-307 taken from the step's one `Search all
teams` combobox; since NEO-326 the combobox starts empty inside a "Link to
existing team" section, with the "Remember …" box directly under it) keeps
the checklist's raw spelling as an alias of the linked team, by default, and
the alias is written at COMMIT — so it needs a real set whose wizard raises
TEAM steps, and it needs to commit. Plus NEO-307's alias-clash refusal.
NEO-307's past-era team claims are not here (Jason, 2026-10-10: the
operator's past-era link belongs where the catalogue holds several
same-name clubs, and this set's clubs are absent from it); see "The PAST-ERA
team fixture" below.

**Why this set.** The reference catalogue holds every MLB-era club, the
Negro League clubs and current MiLB/indie clubs. On the old fixture (2024
Topps MLB at Rickwood Field Negro Leagues Collection) the flow could no longer
create its own `Pittsburgh Crawfords` (CI run 38063558063 failed on its
"No matches." precondition), and the set's clubs and players are catalogue
rows, so its review would not raise the team steps the flow needs. Jason
asked for national-team or defunct-MiLB candidates; this Venezuelan winter
league set is the one he approved for a probe. Its eight clubs are absent
from the catalogue.

| | |
| -- | -- |
| BSC cards | **300** (BSC `teamName` facets: Tigres de Aragua 47 listings, Leones del Caracas 38, Navegantes del Magallanes 35, Aguilas del Zulia 33, Pastora de Occidente 32, Tiburones de la Guaira 31, Caribes de Oriente 29, Cardenales de Lara 26) |
| unknown names | **200 players + 8 teams** at open (`Kept all 300 cards from BSC … 200 new players + 8 new teams need confirmation`, `0 of 208 reviewed · 208 still being looked up`) |
| settled | **211 rows** after ~144 s of LIVE Wikidata lookups (no other runner on the pool; measured before the recording, which now answers all 211): the 8 clubs, ONE staged league (`New League: Venezuelan Professional Baseball League`) and TWO staged career teams (`New Team: EDA Rhinos`, `New Team: Athletics` — Wikidata stints, not checklist clubs) |
| step order seen | the league, EDA Rhinos, Athletics, Navegantes, Cardenales, Tigres, Aguilas, Leones, Pastora, Caribes, Tiburones — the flow does not depend on it |
| cost | ~6–7 min end to end locally with LIVE lookups, ~144 s of it the lookups (before the recording) |

**The row under test is named.** The flow walks every team/league step,
reads its heading, links **Navegantes del Magallanes** to its minted team
`Loc<token> Ali<token>` (alias kept) and skips every other step. Until the
past-era claim moved out (NEO-330), it also linked **Tigres de Aragua** to
the catalogue's single `Pittsburgh Crawfords` row and read the linked card
back on a re-entry of the set; that wrote nothing onto the catalogue row
(remember-box unticked), so no cleanup was needed when it was dropped.

**One-sided, and the flow keeps it that way.** The set row and its `Base`
carry a BSC id only (it is in the All Brands view because no SportLots brand
claims it). The fetch util CANCELS the base picker, so exactly one side is
attached and the fetch takes the NEO-255 solo path ("Kept all 300 cards from
BSC").

**Sole writer, self-cleaning on the TEAM side.** The flow links Navegantes to
its per-attempt team, commits, reads the alias back in Team Management, then
REMOVES it (and the `Pca<token>` alias it gave the team for the clash check)
and saves. The set itself drains within a run like the other committing
fixtures (a committed set's names are known; a re-sync raises no review), and
CI reseeds every run. A LOCAL re-run needs a fresh seed.

**Concurrency and load.** No other flow reads this set. The Baseball → 1996
columns above it are shared with `inserts-1996-score-one-nb-set-two-bsc-sources`
(Score), which drills the `Score` brand; this flow opens the year's All Brands
view, whose first Sets sync is year-wide on BSC. A concurrent first sync
doubles the round-trip, never the rows (measured for Hockey 1994, see the 1995
hockey section). The batch's lookups no longer leave the deployment: the
NEO-289 enrichment recording answers all 211 of them (200 players, the 8
clubs, the 2 staged career teams and the staged league; checked offline
against the committed file, 2026-10-10). They still run through the
deployment-wide pool (`maxParallelism: 5`) that every runner's wizard flows
share, so on CI they can queue FIFO behind other flows' LIVE lookups. The
flow's 180 s lookup ceiling is the live-lane value, kept until the first CI
run with the recording deployed measures the recorded settle time to tighten
it to (R5). Read the convex-logs artifact before touching that number.

**Retired:** `Pittsburgh Crawfords` is no longer created or linked by the
flow (the catalogue has it). Both past-era claims (the automatic link of a
club held once, and the operator's link among several eras) live in
`tests/set-selector/tidy-up-past-era-team-links-by-itself-or-asks-which-era.spec.ts` (NEO-645, on
the hand-made `pes`/`per` fixture); the resolution rule itself
(`resolveTeamForSetYear` with `allowPastEra`) is unit-tested in
`lib/teams/team-era.test.ts`.

### The PAST-ERA team fixture — Baseball / 2025 / Topps / Topps Welcome to the Club: 3X MVP (NEO-330) — approved by Jason 2026-10-11

**RETIRED (NEO-645).** No spec reads or writes this set now. Its flow moved to
`tests/set-selector/tidy-up-past-era-team-links-by-itself-or-asks-which-era.spec.ts`
on the hand-made `pes`/`per` fixture ("Custom sets"): a fetch now saves the set
before the Tidy Up walk opens, so the real set would be fresh-only, and minted
eras re-run on one seed. The notes below are kept for history.

NEO-490: Jimmie Foxx's catalogue row has a stint at exactly ONE of the four
`Philadelphia Athletics` eras (the 1901-1954 club, 1925-35; probed 2026-11-11), so
the fetch now LINKS the club from his career (a decided row, "the player on the
card played there"; the Save step is the first screen) instead of asking. The
flow Changes that link and picks the era by its label as before, so the operator's
choice is still what the commit writes.
One real set, touched by exactly one flow,
`tests/set-selector/checklist-wizard-past-era-team-link-commits.spec.ts`, which fetches and COMMITS
its `Base`. The flow also claims the whole of **Baseball → 2025**: its drill
runs the year's first Manufacturers and Topps Sets syncs, and no other flow
drills that year. Approved by Jason 2026-10-11 after the probe below; the
earlier candidate, 2024 Topps' "1989 Topps Baseball 35th Anniversary
All-Stars" insert, clashed with the SportLots-twins flow's `Insert` column.

**What the flow proves** (NEO-307, both halves): on a 2025 set, a club the
catalogue holds ONCE in an era that ended long ago links on its own at the
fetch (Brooklyn Dodgers, cards #25–#27), and a club it holds in SEVERAL past
eras, none covering 2025, comes to the operator as one team step offering
every era by its label. The era the operator picks is what the commit writes
onto that club's cards (#34 and #35).

**Why this set.** Every retro Base checked (Archives, Tribute, Gilded, Museum,
Diamond Kings, Cooperstown) stages same-name legends as pick steps, so its
review is never just the team step. This is a 36-card star set whose twelve
players each resolve to one catalogue row (the fetch stages no player). Its clubs, per
BSC's `teamName` facets: Philadelphia Athletics on #34 and #35 (Jimmie Foxx),
Boston Red Sox on #36 (Foxx), Brooklyn Dodgers on #25–#27 (Roy Campanella),
and current MLB clubs on the rest.

| | |
| -- | -- |
| BSC cards | **36** (`Base`; the set also lists 13 parallels of 36 and 208 insert cards, which no flow touches) |
| unknown names | **0 players + 1 team** at open (`Kept all 36 cards from BSC … 0 new players + 1 new teams need confirmation`, `0 of 1 reviewed · 1 still being looked up`) |
| the step | `New Team: Philadelphia Athletics`; its empty `Search all teams` list offers the catalogue's four rows of the name, `same name · NA · 1871–1875`, `same name · MLB · 1876–1876`, `same name · AA · 1882–1890`, `same name · MLB · 1901–1954`, then one close match (`ACL Athletics`) |
| settled | the one lookup (Wikidata Q1264750 and ESPN) took ~8 s live; the NEO-289 recording now answers it (the team entry `philadelphia athletics` under Baseball's Q5369) |
| after the commit | MEASURED read-only: #34 and #35 carry the 1901–1954 row, #36 the Boston Red Sox, #25–#27 the one Brooklyn Dodgers row (1911–1957); no alias on any Athletics row |
| cost | 2m50s end to end locally (PR #314's preview, 2026-10-11) |

**The catalogue facts it depends on.** Four Baseball teams named
`Philadelphia Athletics` (eras above), one `Brooklyn Dodgers`, and a `Jimmie
Foxx` whose stints include the 1901–1954 Athletics (1925–1935) and the Red
Sox (1936–1942). A refresh that adds a row covering 2025, drops an era or
gives the name an alias changes the step or removes it, and the flow fails
on R2(a)–(c) by name: re-probe before re-pointing it.

**One-sided, and the flow keeps it that way.** The set's `Base` is listed on
BSC; the fetch util CANCELS the base picker, so the fetch takes the NEO-255
solo path ("Kept all 36 cards from BSC"). The re-entry for the read-back
cancels it again.

**Sole writer, drains within a run.** The operator's link is made with the
remember-box UNTICKED, so nothing is written onto the shared catalogue rows;
the only writes are the set's structure and its 36 cards. A committed set's
names are known and a re-sync raises no review, so the fixture is spent once
per run; CI reseeds every run. A LOCAL re-run needs a fresh seed.

### Topps Stars of MLB Network — the NEO-426 BSC-no-team fixture (NEO-475, NEO-645) ✅ APPROVED by Jason 2026-11-09

`Baseball → 2024 → Topps → Topps Stars of MLB Network → Base` is
`fetchChecklistToTidyWalk`'s default set. Until NEO-645 it was the read-only
entity-review wizard fixture: its readers fetched it and left by Cancel →
Discard, so it stayed empty. NEO-645 commits on Match Cards' Confirm, before the
walk, so a fetch that reaches the walk cannot leave it empty (overnight decision 10). Most of its
readers went elsewhere (`checklist-wizard-link-to-existing-player` merged into
`tidy-up-link-to-existing-player-in-any-sport`, decision 20;
`checklist-wizard-career-team-entry` became
`tidy-up-new-player-keeps-only-the-ticked-wikidata-career` (its NEO-656 name) on its own `tcw` set;
`checklist-wizard-back-to-matching-resumes-decisions` is retired, decision 12). One
reader remains: `checklist-junk-and-accent-names-pair-as-the-same-player` (below),
which leaves by Match Cards' Cancel before anything is saved.
`sport-no-teams-bsc-no-team-answer-stamps-no-team-once-the-person-is-added` (NEO-426, approved by Jason 2026-11-19) is now its **sole writer**,
**fresh-only**. It replaced Topps Big League (section below, now history): 10 BSC
cards per fetch instead of 310.

| | |
| -- | -- |
| BSC cards | **10** (read-only probe, BSC only, SportLots paused, 2026-11-09). The cards carry **no team** |
| unknown names | six names no sport holds: Lauren Shehadi #1, Robert Flores #2, Brian Kenny #4, Greg Amsinger #6, Lauren Gardner #9 and `Intentional Talk` #10 (a show, not a person). #7 Chris Young has two catalogue namesakes (b. 1979 and b. 1983), so his Player row asks which one. The other cards resolve to catalogue players |
| recording | the six are recorded no-matches; Chris Young's lookup is a recorded hit (dated MLB stints) |
| provisioned | `tests/setup.spec.ts`: variant types synced and the Base mapped (both sides live; BSC-only under a SportLots pause, where it reads unmapped and every drill cancels the picker), checklist asserted EMPTY. Filed under 2024 `Topps` by its name |
| file | `2024-topps-stars-of-mlb-network-base-shehadi-live`: the set's capture with card 1's row (Lauren Shehadi) LEFT OUT, the other nine rows unchanged (`No Team`). Made from the committed file with no BSC call. `Teams from your checklist: 9 of 10 cards` |
| live read | ONE per fetch: card 1's `card-listing` (BSC card id `3295b931e5cb6858d59e05b2447a9d02`), whose `teamName` is empty: BSC names no team. Recorded in the fake on 2026-11-19 (NEO-426) |
| the walk | Match Cards' Confirm saves the 10 cards and the walk opens. The walk is skipped to card 1 (it sorts behind the others until its listing's team lookup lands); there its Player and Team tiles are pink ("The listing has no team for this card. …"). Shehadi is moved to the worker's custom sport `E2E Test Sport <w>` (Baseball not added to her sports) and added as new; her lookup was a recorded no-match, and in the custom sport she costs none. The Team tile then reads "No team on this card." by itself; Save & next, then Save for later. Every other name is left for later |
| what it asserts | the stamp appears by itself when she is added; the committed card 1 reads `No Team`, unbadged, her linked, "No Team for this card" pressed, after a fresh load |
| the flag | the worker's custom sport is marked "No teams in this sport" for the spec's length, never a shared sport (marking Baseball would change every parallel spec's cards). Turned off by the body and, on a red, by the `afterEach` on a second page |
| measured | own deployment, SportLots paused, 2026-11-22 (NEO-645 walk): desktop green, 23 s. Mobile needs a fresh seed (CI) |

**No other flow may commit a checklist carrying the six names above**: a commit
makes them known, and this spec's walk would open on nothing new.

#### The fifth reader: junk and accents in a checklist's names (NEO-643)

`checklist-junk-and-accent-names-pair-as-the-same-player` proves that a checklist
name written with BSC's backslash for an accent (`Mark DeR\osa`), or with an
accent the card lacks (`Harold Reynólds`), pairs its card in Match Cards at 100%
with no name picker, and that a checklist-only row naming a catalogue player that
way (`Sh\ohei Ohtani`) reads, and is kept, as `Shohei Ohtani`. A second
checklist-only row ending in tags (`Mookie Betts HC / TA / MGR`) is kept as
`Mookie Betts` (NEO-871; MGR since NEO-915). Registered under rule 1: the fake already serves the set and the spec
adds no BSC request.

> **NEO-645: ported.** The spec keeps its Match Cards half and its
> checklist-only half and leaves by Match Cards' Cancel → Discard 2 pairings:
> nothing is saved and the walk never opens, so it still never commits on the
> shared Stars of MLB Network set. It meets the set either empty or holding the
> sole writer's 10 cards (shard order decides), works the same either way, and
> proves Cancel left the set's card count unchanged. Its walk half (a cleansed checklist-only name
> asks nothing of the operator) is now the convex unit test
> `convex/tidyNames.cleansedName.test.ts`.

| | |
| -- | -- |
| file | built in memory from `2024-topps-stars-of-mlb-network-base`: all 10 rows (so BSC is asked for no card), #3 and #5 respelled, plus rows `11` Shohei Ohtani and `12` Mookie Betts HC / TA / MGR (`No Team`), which BSC does not list |
| Match Cards | `Matched (10)`, `BSC only (0)`, `Checklist only (2)`; the matched toggle reads `Collapse matched cards` with no conflict clause |
| the walk | none: the spec leaves by Match Cards' Cancel → Discard 2 pairings, nothing saved, and the walk never opens. The walk half is now `convex/tidyNames.cleansedName.test.ts` |
| measured | own deployment, SportLots paused, 2026-11-21: desktop 13-15 s |

Why not the 2026 Donruss Signature Series insert (the brief's first choice): its
sole writer commits it in-pass, so a reader there would see an empty or a
committed set depending on shard order, and a file covering fewer than its 14
cards asks BSC live for each card it leaves out.

### Topps Big League — the entity-review wizard fixture (NEO-248) — RETIRED by NEO-475

> **History.** No flow reads this set since NEO-475 (2026-11-09): the three
> read-only flows moved to Topps Stars of MLB Network (above), and the seed no
> longer maps it. Kept for the reasoning (why a REAL set, why it must never be
> committed, why readers only), which still holds for its replacement.

`Baseball → 2024 → Topps → Topps Big League → Base` is the fixture for the four
`checklist-wizard-*` flows. It is a REAL, marketplace-listed set: it appears in
the Sets column via `Sync Sets`, its variant types sync normally (`Base` with a
BSC pill, `Insert`, `Parallel` — no reconcile dialog), and its Base maps
cleanly. Nothing about it is hand-made.

**Measured live on PR #235's preview, 2026-09-05:**

| | |
| -- | -- |
| Base pairing | **310 matched**, 0 BSC-only, 1 SportLots-only (`#228 John Doe`), 1 name conflict |
| unknown names | **88 — 87 players + 1 team** ("0 of 88 reviewed") |
| first row presented | a PLAYER (`Taylor Ward`, Wikidata Q56169880), *"No career-team history found."* |
| controls present | `Add as New Player`, `Link to Existing…`, `Skip — not a person`, the career-team mini-form, `Back to Match Cards`, `Add All Remaining as New (88)`, `Skip Remaining (88)` |
| cost | one live BSC + SportLots round-trip per flow (~40s fetch, ~30s to the wizard) |

**Why this set and not a hand-made one.** Three designs are dead and must not be
re-attempted:

1. A hand-added card's `pendingPlayerNames` — quick-add's Players field is a
   PlayerPicker now, so a hand-added card is born LINKED (NEO-220/221).
2. A hand-typed set with a **SportLots** set id attached.
   `fetchSportLotsChecklist` declares `players`/`teams` in its return validator
   but never sets them (see the doc comment on `tokenizeSlDescription`), so a
   SportLots-only fetch yields **zero** unknown names for any set — measured:
   `Big League Gameday Drip` committed 10 of 10 cards with no wizard, and the
   mascot sets did the same at 26 of 26. **Unknown names come from BSC.**
3. Creating a row with `+ Custom` and attaching marketplace data to it —
   rejected on product grounds: hand-creating a set exists only to AVOID
   syncing, so a test that syncs must sync through the real hierarchy, and
   `Base` is not something an insert set has.

**Why its players are unknown.** `tests/setup.spec.ts` commits 2024 Topps Chrome's Base,
Future Stars and Gold Wave players (~494 rows). Big League's base is a different
player pool — current players, prospects and veterans outside Chrome's 200 — so
87 of its 88 names are new. That is the fixture, and it is fragile in exactly
one way:

> ⚠️ **NOTHING MAY EVER COMMIT THIS SET'S CHECKLIST.** A commit creates those 87
> players, and a name that is known is not an unknown — the next fetch opens the
> wizard on nothing and all four flows fail. `tests/setup.spec.ts` therefore provisions
> the **structure only** (variant types + Base mapping) and asserts the
> checklist is still empty. Do not "warm" this set the way Topps Chrome is
> warmed: Topps Chrome is warmed so its players ARE known, and this set exists
> to be its opposite.

#### Concurrency: four readers, ZERO writers

All four flows exited through **Cancel → Discard** (the retired wizard's
`cancelBatch`, gone with it in NEO-645: a fetch now saves its cards). None committed,
none chose "Add as New" through to a save, none wrote a card, player, team or
skip record. That is what makes four flows on one shared set legal, and it is
not a style preference — it is the only safe design available, because:

* **CI cannot serialize two flows.** `run-e2e-queue.sh` filters only
  `util` / `wip` / `setup`. The `isolated` and `serial-marketplace` lanes exist
  ONLY in `run-e2e-smoke.sh`, the LOCAL runner. "Sole writer" (1996 Score) is a convention enforced by review,
  not a runtime mechanism — there is no lane to put a writer on.
* **Concurrent reads are genuinely safe.** `startCandidateBatch` clears and
  reads `checklistCandidates` scoped to the operator who fetched, and
  entity-review batches are keyed by selectorOption + user. Each runner signs in
  as its own account.

The price is one live BSC+SL round-trip per flow. State the measured cost in any
PR that adds a fifth reader.

**What is NOT covered end-to-end, as a consequence**, and where it lives instead:

| behaviour | why not here | covered by |
|---|---|---|
| commit-time `resolveTeamIdByName` for a staged career team | same — needs a commit | entity-review unit files |
| the link surviving commit re-resolution | same | entity-review unit files |

Restoring any of those end-to-end needs a SECOND real set with a single
sanctioned writer — the 1996 Score shape. That is an owner decision; do not
reach for it by letting one of these four flows write to a set the other three
read.

### BBM Rookie Edition Premium — the same-name PICK STEP fixture (NEO-475) ✅ APPROVED by Jason 2026-11-09

`Baseball → 2024 → BBM → BBM Rookie Edition Premium → Base` belongs to exactly
one flow, `tidy-up-same-name-player-asks-which-one` (was `checklist-wizard-same-name-pick-step`;
NEO-645 made it the set's sole WRITER, fresh-only), which reaches it through
`fetchChecklistToTidyWalk(page, env, { manufacturer: "BBM", set }, { firstFetch: true })`. It replaced
Topps Chrome NPB (section below, now history): 36 BSC cards per fetch instead
of 216. The flow, its b. 1851 `Shuya Yamada` and its assertions are unchanged.

| | |
| -- | -- |
| BSC cards | **36**, RP01-RP36 (read-only probe, BSC only, SportLots paused, 2026-11-09) |
| the name | **RP03 Shuya Yamada** (Hanshin). The catalogue's own undated Shuya Yamada plus the flow's b. 1851 row make two on file, so his row is the pick step |
| before him | RP01 Kaito Shimomura and RP02 Tsuyoshi Shiiba each resolve to ONE catalogue player and are linked at the fetch, so Yamada is the batch's first player row |
| other unknowns | Kota Nishidate RP13, Gouki Oda RP18, Kosuke Kawachi RP20, Ryotaro Sawayanagi RP27, Koichi Okumura RP33, all recorded hits. Sawayanagi's recorded career includes `Roki Techno Toyama` (2022-23), expected to stage a `New Team:` step (and its league) that the walk skips; Oda and Okumura carry undated clubs only |
| the brand | `BBM` is on NB's known-brands list (`convex/knownBrands.ts`), so the year-wide 2024 Sets sync (the seed's, through `Topps`) mints the row under 2024 and files this set under it. Under a SportLots pause that is the only way the row exists; nothing makes it by hand |
| measured on the UI | **nothing yet**: record the batch's rows and K (the walk's skips) from the first run |
| live SportLots | **unmeasured**: whether SportLots' 2024 brand list has BBM, the Base picker's first SportLots candidate and the Match Cards pairing; the first live run must check them |

NEO-645: the fetch saves the cards before the Tidy Up walk opens, so the flow COMMITS the
set (decision 10) and is fresh-only: re-seed before re-running. ⚠️ **No other flow may
fetch a checklist carrying `Shuya Yamada`**, and ⚠️ **no other flow may commit this set**.
The b. 1851 row is adopted on a second add. The NEO-490 career-team proof below no longer
rides on this flow (a second fetch of saved cards raises no name); it needs its own fixture.

NEO-490: the same flow now ALSO gives the b. 1851 row a 2024 stint at the
`Yomiuri Giants` (Player Management > Career history; a NPB club the catalogue
holds once, 1934-present) to prove the career-team rule: with a career on file
on both Yamadas and only the catalogue's at `Hanshin Tigers` (the club RP03
names), the fetch links him as a decided row ("Linked to Shuya Yamada · played
for the Hanshin Tigers") and the pick step never comes. The flow removes the
stint again at its end, and removes a stray one a red attempt left at its start
(the pick-step claim needs a rival with NO career). ⚠️ no other flow may give
either Shuya Yamada a stint.

### Baseball → 2026 → Donruss › Insert › Retro 1997 Donruss Signature Series Autographs — the published-checklist-by-player fixture (NEO-490) ✅ APPROVED by Jason 2026-11-11 (plan decision J6)

One flow, `checklist-published-numbers-differ-pair-by-player-and-the-walk-notes-the-numbers`, **sole writer** and
**fresh-only** (it commits in its second half; a re-run fails at "No cards in this
checklist yet." by name: re-seed first). It uploads PANINI'S OWN published
checklist (public; not a capture of BSC's answers) whose numbers (1-8, 10, 11,
13, 14, 16, 17) meet none of BSC's `SIG-xx`, so every row pairs to its card by
player name.

| | |
| -- | -- |
| the drill | Baseball > 2026 > **All Brands** > Sets `Donruss` (since NEO-527 its option reads "Donruss Donruss": the seed's year-wide 2026 Sets sync mints a `Donruss` brand from the known-brands list and files the set under it, with `Donruss Elite` and the rest of the line, each reading "… Donruss"; before NEO-527 it read "Donruss Unknown". The flow picks it by the option's name, `^Donruss \S+$`, since a bare "Donruss" text now also matches every sibling's brand) > Variant Types `Insert` > Inserts `Retro 1997 Donruss Signature Series Autographs`. Probed 2026-11-11 on a fresh seed, SportLots paused: Variant Types listed 1.5 s after the set was picked, the Inserts column filled 0.2 s after `Insert` was clicked, no Reconcile dialog |
| BSC cards | **14**, `SIG-AM`, `-BW`, `-DC`, `-FT`, `-GL`, `-HK`, `-JC`, `-JM`, `-JW`, `-KC`, `-KG`, `-ML`, `-MS`, `-RL`; every one tagged AU. BSC names **no team** on any of them (`card-listing` `teamName` is empty: captured with `capture-bsc-checklist-teams.mjs`, 0 rows with a team, 0 429s), so every team on screen comes from the checklist |
| fetch cost | measured 2026-11-11 (one marketplace, 13-row upload, SportLots paused): about 1.3 s from the Sync press to the Match Cards dialog; one bulk catalogue request plus 14 per-card lookups (all 200, 21-86 ms, no 429). Since NEO-496 every fetch with a checklist opens Match Cards (two sources); there is no "Kept all 14 cards from BSC" line here any more |
| names | every one of the 14 players is on the reference catalogue (`players:resolveNamesForReview`, card year 2026): no player is minted and no live lookup is waited on. **Frank Thomas** is two players on file and is linked as the Hall of Famer (the Player tile's purple "Linked for you" note); **Jacob Wilson** is two on file and is picked silently by the card's year; **Bobby Witt Jr.** and **George Lombard Jr.** carry the suffix in BOTH sources ("Jr." is not folded by `normalizeEntityName`, and the senior Bobby Witt / George Lombard are separate rows) |
| the one new club | Panini writes **"Oakland A's"** for Jacob Wilson. NB holds no club, alias or era of that name (`nameHeldAsAliasBy` is empty for it), so the walk's Team tile asks on #SIG-JW (rule 8: the checklist's claim is never rewritten). The flow links it to the **1968-2024 "Oakland Athletics"** row (`Oakland Athletics · 1968–2024`, the club the checklist names; the 2025-on "Athletics" row, which holds the alias "Oakland Athletics", is not it) with the remember-box OFF: **no alias is saved and no team is minted**. The other 12 clubs resolve to one row each for set year 2026 |
| files | `fixtures/checklists/2026-donruss-insert-retro-1997-donruss-signature-series-autographs.csv` (14 rows) `…-without-lowell.csv` (13 rows, row 17 Mike Lowell left out so the counts differ) and `…-misspelled-lowder.csv` (14 rows, row 11 read "Rhett Lowdr": equal counts, the 13 exact names and Lowder's near name all paired by the server; the operator unlinks the near pair and links it again). PHASE C's whole-set checklist is built in memory (`buildDonrussXlsx` / `buildDonrussCsv` in `fixtures/checklists/build-fixtures.mjs`), cut down from Panini's published sheet |
| live SportLots | **unmeasured**: SportLots is paused everywhere the suite runs. With it live this set may pair through Match Cards in two-marketplace mode; its brand row is SportLots' `Donruss` (adopted by name, no second row) |

`SIG-FT`, `SIG-BW` and `SIG-JW` are read back after the commit (team and number).
No other flow may fetch or write this insert.

**PHASE C, the whole set (NEO-496 plan decision 4) ✅ claim widened by Jason
2026-11-11 (Q8/N4).** Once the insert has committed, the same spec uploads the
SET's own checklist (Panini's spreadsheet layout, built in memory and cut down to
the sections it reads) and walks every sync of the set with it: Map Base Set
(`Base` and `Base Rated Prospects` are both the base), the `Parallel` type's first
visit (`Base Red` and `Base Rated Prospects Red` on BSC's bare `Red`), Sync Inserts
(Panini's `Donruss Ballpark Stars Signatures` is BSC's `Donruss Ballparks Stars
Signatures`, a near name) and `Unleashed`'s fetch (BSC lists 22 cards, two of them
football players, `SG-CO` Chris Olave and `SG-TB` Treylon Burks, that the file does
not: left unkept and discarded; the file's 20 paired cards and its two rows BSC
does not list (`21`, `22`, kept with "Keep all" as checklist-only cards) COMMITTED,
every wizard name skipped). It then replaces the checklist with the same content as a CSV (Sync
Inserts still finds every section) and removes it. The set's Base mapping, the
Parallel and Insert reconciles and Unleashed's 22 cards stay; the run-start reset
is their cleanup. No other flow may write the set's Base, Parallel or Insert types.

### Baseball → 2026 → Topps Chrome — the set-level checklist fixture (NEO-496) ✅ APPROVED by Jason 2026-11-11 (Q8)

One flow, `set-checklist-pdf-topps-chrome-2026`, **sole writer** of this set's
stored checklist and of the per-attempt rows it mints, **fresh-only** (R7a: the
Inserts column is synced and Future Stars linked by the first run, so a re-run
fails at the "Got the publisher's checklist?" precondition by name: re-seed
first). The checklist is a PDF built per attempt in Topps' layout
(`fixtures/checklists/build-fixtures.mjs`, `buildToppsPdf`), not a capture.

| | |
| -- | -- |
| the drill | Baseball > 2026 > **All Brands** > Sets `Topps Chrome` (since NEO-527 filed under the year's `Topps` brand, which the seed's year-wide 2026 Sets sync mints from the known-brands list, so the option reads "Topps Chrome Topps"; it sat under `Unknown` before. The set's name is its own exact text, so the picker's exact-text match still finds it). Its Variant Types sync from BSC on first use |
| the file | BASE CARDS (5 rows, `1`-`5`), FUTURE STARS (9 rows against BSC's 10 cards `FS-1`..`FS-10`: `FS-1`..`FS-8` as BSC lists them, Paul Skenes misspelled "Paul Skenns" and printed `109`, Carson Benge's `FS-10` left out), `E2E <TOKEN>` (Colt Keith `1`, Gunnar Henderson `2`, Bobby Witt Jr. `NNO`, all on the catalogue), a title line and one filler page of lone "Rookie" words (both skipped, by reason) |
| writes that stay | `Base` mapped to BSC's base (the picker preselects BASE CARDS); the set's Set Up run, begun by opening the wizard from the set's row once the token set's cards are gone (NEO-708: its Map Base step is read in re-map mode and left by Next with the picks unchanged, so the mapping is not rewritten; NEO-724: that Next goes past the checked Reconcile inserts to Reconcile parallels, which opens on the synced Parallel type and reads BSC's parallel list, and is left by Back with nothing saved; the wizard's background fetch reads only recorded BSC lists, no miss on the fake, measured 2026-11-30); the Inserts reconcile saved (Future Stars, and whatever else BSC lists that is Ready); NEO-625: one more Insert row, `Exposé`, made its own set from BSC's Pending list and linked to BSC's `exposé` (its accented id is the point: the Save once failed on it). No card of it is fetched. The run-start reset is its cleanup. Claim widened by one row, NEO-625 (approved by Jason 2026-11-20) |
| writes it cleans | the token set (`<token>`, single token, R7) and its 3 cards, deleted at the end; the set's checklist, removed at the end |
| never | a Future Stars card is never committed (its commit would build the grouped parallels): NEO-645 saves at Match Cards' Confirm, so its fetch leaves through Match Cards' own Cancel ("Discard N pairings"), nothing saved |
| live SportLots | **unmeasured**: SportLots is paused everywhere the suite runs |

### Baseball → 2026 → Pro Set Metal — the foil × colour checklist fixture (NEO-616) ✅ APPROVED by Jason 2026-11-19

One flow, `set-checklist-foil-colour-pro-set-metal`, **sole writer** of this set (its stored
checklist, its Inserts column, the grouping and the cards it commits) and **fresh-only** (R7a: a
second run on one seed fails at the "Got the official checklist?" precondition by name: re-seed
first). Nothing removes what it writes: the run-start reset is its cleanup (Jason, 2026-11-19).
Approved as "All Brands → Unknown"; BSC files the set under the brand `Pro Set`, so it is picked
through the year's All Brands view, whose option reads "Pro Set Metal Pro Set". The checklist is
a CSV built per attempt in Pro Set's own layout (`fixtures/checklists/build-fixtures.mjs`,
`buildProSetCsv`), not a capture.

| | |
| -- | -- |
| the drill | Baseball > 2026 > **All Brands** > Sets `Pro Set Metal` (the seed's year-wide 2026 Sets sync lists it). Its Variant Types sync from BSC on first use: `Insert` and `Proof`, **no Base** |
| BSC's inserts | 424, every one a foil parallel named "<subset> <foil> <colour>" (no plain subset is listed): BSC says `1989 Pro Set Autographs` where the checklist says `1989 Pro Set Auto`, `Red, White, and Blue` for `RWB`, `Super Prismatic Gold` with no colour (the checklist puts its run in the Silver column), `Next in Line` for `NIL`, `Talent To ado` for `Talent Tornado`, and Printing Plates the checklist has no column for. Card numbers are the checklist's own (`89B-1`..`89B-189`, 189 cards in `1989 Pro Set Base Prismatic Blue`) |
| the file | `1989 Pro Set Base` (`89B-1`..`89B-4`: Aaron Watson, Adam Serwinowski, Aidan West, Aiva Arquette, all on the catalogue) and `1989 Pro Set Base Mini` (`89M-1`..`89M-4`, the same players), with their real City Designations (`Cincinnati`, `Los Angeles N`, `Miami`). Parallels: `1989 Pro Set Base Prismatic Blue` every card `/5`, `1989 Pro Set Base Silver Circles RWB RWB` every card `/3` (the real file has 1 on every card), `1989 Pro Set Base Mini Prismatic Gold` every card `1/1`. Five sections, 20 rows |
| writes | the set's checklist; Inserts reconciled (Prismatic Blue and Mini Prismatic Gold ride on BSC's own; the subset, Mini and Silver Circles RWB RWB made their own sets; BSC's other 421 left pending, not saved); Group Parallels puts all four under `1989 Pro Set Base`; that subset's 4 cards committed, their City Designations settled on the Tidy Up walk's Team tile (`Miami` links the Marlins by itself; the operator links `Cincinnati` to the Reds and `Los Angeles N` to the Dodgers, the remember-box unticked, so no alias is saved), and its 4 parallels built. NEO-917: a build keeps the marketplace's cards the checklist doesn't have, so Prismatic Blue and Mini Prismatic Gold hold 189 each, the 4 copies plus 185 added from BSC (NEO-1107: each with BSC's own print run, so the rows show `/5` and `1/1`); Mini and Silver Circles RWB RWB hold 4. 25 card titles left something out: 5, 18, 0 and 2 |
| after it runs | most of the 370 added cards have no team yet and are queued for the team lookup, one about every half second, and those reads are unrecorded (`501`): the worker's BSC lane is busy for some minutes, so do not run it just before a spec that waits on a team lookup |
| recorded reads | the set's variant types, its Insert variants, Prismatic Blue's and Mini Prismatic Gold's results and their cards' listings |
| live SportLots | **unmeasured**: SportLots is paused everywhere the suite runs |

### Baseball → 2026 → Leaf › Leaf Vivid — the real unlicensed set for set-level No Team (NEO-556) — named by Jason 2026-11-15, owner sign-off to be confirmed in the PR

One flow, `set-no-team-fetch-under-leaf-vivid-proofs`, **sole writer** and **fresh-only**: it
commits the Proof checklist, hand-adds two Base cards and builds one parallel, so a second run on
the same seed meets cards already there (re-seed first). Leaf is unlicensed: BuySportsCards lists
none of these cards with a team, which is why the set proves "No Team" on real data. It ends with
the SET answering No Team (not taken back: nothing else may touch this set, and the next seed wipes it).

| | |
| -- | -- |
| the drill | Baseball > 2026 > Manufacturers `Leaf` (minted by the seed's year-wide 2026 Sets sync from the known-brands list, SportLots paused) > Sets `Leaf Vivid` (the sync lists Leaf Baseball Nation, Electrum, Metal, Seasons in the Sun and Vivid) > Variant Types `Base`, `Insert`, `Parallel`, `Proof` |
| Proof row | Variant Types `Proof` > Proofs `Animated Autographs Pre-Production Proofs Lazer Red`: **44** BSC cards, all printed `NNO` and `/1`, 44 distinct players already on the catalogue (no name step). BSC names no team on any card. Fetched through the one-marketplace path ("Kept all 44 cards from BSC") |
| the checklist | a ONE-row paste, `NNO,Pete Incaviglia,Texas Rangers` (no capture file: BSC names no team anywhere in the set, so a captured file would be 44 blanks). The other 43 cards are asked of BSC per card, answered `no team`; recorded by the recorder for the fake, never a spec change |
| Base | `Base` holds **193** BSC cards that the spec never fetches. It hand-adds two cards, `NNO` `Derek Curiel` and `NNO` `Kenedy Corona`, before the set answers, so they are teamless and unstamped (the panel's "Mark 2 teamless cards No Team" offer is the proof) |
| Parallel | Variant Types `Parallel` holds **46** BSC parallels; the build, stopped after the first, reaches `Animated Autographs Pre-Production Proofs Clear Green` (alphabetically first), whose BSC list of 25 cards holds both hand-added players; the other 23 are added as the parallel's own (NEO-917), so it holds 25. Later parallels may also be built before the stop lands; only the first is read |
| writes | the set-level No Team (and its copy to every row beneath), the Proof row's 44 cards, two Base cards, the built parallel(s). The two Base cards are teamless (pink), so the first build is refused (NEO-661: any pink card holds the parallels back); the spec then marks both No Team through the panel's "Mark 2 teamless cards No Team" offer, and the second build runs. No other flow may open this set |
| recorded reads | variant types for the set, the Proof row's results, 44 card listings, the first three parallels' results, Base's results and 193 listings when a probe opens it; the spec itself needs the first four and the first parallel |

### Baseball → 2026 → Onyx › Onyx Vintage › Base — the names-first NNO fixture (NEO-591) ✅ APPROVED by Jason 2026-11-18 (NEO-591)

One flow, `checklist-onyx-2026-bsc-pairs-by-name`, **sole writer**, and it writes
nothing, so it is **not fresh-only**: a re-run starts where the last one did (but a red
between its Sync and Cancel leaves the fetch's batch open, and the next run's columns show
the rows twice: reseed after one). Onyx
prints its Base checklist with no card numbers (every row `NNO`) and BSC numbers the
same cards `OV-<first two letters of each name>`, so the cards pair by name at the
lower confidence (names first, rule 7): the one real set where numbers confirm
nothing. One does not: BSC calls Max Kilby "Dax Kilby" (`#OV-MAKI`), no near name, so
that card and its row are left for the operator.

| | |
| -- | -- |
| the drill | Baseball > 2026 > **All Brands** > Sets `Onyx Vintage` (filed under the year's `Onyx` brand, which the year-wide 2026 Sets sync mints from the known-brands list, `convex/knownBrands.ts`; the All Brands view lists it whatever brand files it) > Variant Types `Base`, BSC only; the Base picker is cancelled (`openOneMarketplaceSetBase`) |
| the file | `fixtures/checklists/2026-onyx-vintage-baseball.pdf` (the committed Onyx PDF `set-checklist-pdf-onyx-2026` reads on its hand-made `onx` set), uploaded on the leaf with its `Base Cards` section ticked: 56 rows, every one `NNO` |
| BSC | the fake's recording of Onyx Vintage Base (56 cards, `OV-…`), plus the variant types and the year's sets it is reached through. No per-card read |
| what it reads | Match Cards (measured on the fake): `Matched (55)` with 1 name conflict, `BSC only (1)` = `#OV-MAKI Dax Kilby`, `Checklist only (1)` = `NNO Max Kilby`; `#OV-ANFI` Andrew Fischer's "Checklist: NNO" chip, 90%, "Numbers differ" and its "Number for #OV-ANFI" picker |
| writes | none. The Base picker is cancelled, the leaf's checklist is never stored, the fetch is cancelled and discarded ("Sync cancelled — no cards saved."), and the checklist is removed from the page |
| never | a card is never committed; no other flow may open this set |
| live SportLots | **unmeasured**: SportLots is paused everywhere the suite runs |

### Baseball → 2026 → ONIT Athlete Arizona State Sun Devils — the NEO-426 listed-team fixture ✅ APPROVED by Jason 2026-11-19

One flow, `sport-no-teams-listing-team-holds-back-the-default`, **sole writer** and **fresh-only**:
it proves a team a BSC listing names holds back "No teams in this sport" (the default never
reaches a card a listing gave a team; invariant 8). Jason, 2026-11-19: "Do both the MLB
Network and the Onit sets".

| | |
| -- | -- |
| the drill | Baseball > 2026 > Manufacturers `ONIT Athlete` (listed by the seed's year-wide 2026 Sets sync) > Sets `ONIT Athlete Arizona State Sun Devils` > Variant Types `Base` (BSC only: the picker is cancelled under a SportLots pause, so the drill helper reopens and cancels it on every visit). A 2025 set of the same name exists under 2025 and is not touched |
| cards | **29** (`B-1`..`B-29`), every one naming `Arizona State Sun Devils` on its BSC listing, a team the reference catalogue holds as `Arizona State Sun Devils baseball` (it resolves, so the lookup links it to `B-1`; the Team tile is plain). The players are not in the catalogue but two, so the walk asks about **27** names |
| file | `2026-onit-athlete-arizona-state-sun-devils-base-one-live`: the capture (`2026-onit-athlete-arizona-state-sun-devils-base`, 29 rows) with `B-1`'s row (Austin Musso) LEFT OUT. `Teams from your checklist: 28 of 29 cards`. Captured 2026-11-19 at `--rate 0.5`, 0 429s: `node playwright/tools/capture-bsc-checklist-teams.mjs --out <file> --sport baseball --year 2026 --set-name onit-athlete-arizona-state-sun-devils --variant base`, then the one-live copy from its cache with `--omit-number B-1` (no BSC call) |
| live read | ONE per fetch: `B-1`'s `card-listing`, naming the team. Recorded in the fake (with the set's other listings, from an exploratory fetch with no file) on 2026-11-19 |
| writes | the 29 cards (committed by Match Cards' Confirm, before the walk, `B-1` kept as BSC-only), the player `Austin Musso` in the worker's custom sport (Baseball not added to his sports), created on `B-1`'s Player tile. The walk is skipped to `B-1` and left with Save for later: no other name is answered. Nothing is minted |
| what it asserts | first (NEO-859, read before anything is written), the set's Attributes panel has the team `Arizona State Sun Devils baseball` (`Remove team …`) and exactly one league, `NCAA`: the year-wide Sets sync's scheduled fill read the one team in the set's name (`ONIT Athlete` is the brand's own words) and replaced the sport's default league with the team's. Then on `B-1` in the walk, the listed team is on the card while its person is unknown; adding him in the teamless sport (the default is asked again then) leaves the Team tile plain with the team and never "No team on this card."; the committed `B-1` reads the team and no `No Team`, carries no pink badge, and its editor shows `Remove player Austin Musso`, `Remove team Arizona State Sun Devils baseball` and "No Team for this card" not pressed, after a fresh load |
| cleanup | the custom sport's flag (body and `afterEach`). The set's cards stay until the next seed (fresh-only, as every committing real-set spec) |
| enrichment | the 27 staged names are NOT in the enrichment recording, so under `NEONBINDER_ENRICHMENT_FIXTURES` each lookup is refused (`enrichment_fixture_live_refused`) and answers no match. The spec does not depend on any answer; recording their no-matches is open |
| measured | own deployment, SportLots paused, 2026-11-19: no single green run timed yet (fresh-only; the first run reached the commit and the card checks and stopped at a reload, which the read-back now replaces with a drill). The wizard walk is 26 skips one row at a time, Musso presented last because his row waits on his card's BSC lookup. A fresh load of the set showed its card list scrolled away from the top (rows `B-20`..`B-29` drawn), so the read-back finds `B-1` through `Search cards` |
| live SportLots | **unmeasured**: SportLots is paused everywhere the suite runs |

### Baseball → 2026 → Pulse › Pulse Premier — the NEO-673 chosen-source fixture (rule 1; set named by Jason 2026-11-25)

One flow, `base-parallels-no-base-2026-pulse-premier`, **sole writer**, not fresh-only. It proves, on a
real BSC set whose Parallel type has no Base, that the operator picks the parallel the others copy
from and the section plans the rest from it. Jason, 2026-11-25: "pick + plan only: fetch, pick
Silver, assert 12 parallels and 'Build 12 parallels from Silver'; no sync/build". (BSC has no 2024
Pulse Premier; 2026 is the year.)

| | |
| -- | -- |
| the drill | Baseball > 2026 > Manufacturers `Pulse` (minted by the seed's year-wide 2026 Sets sync from the known-brands list) > Sets `Pulse Premier` > Variant Types `Parallel`. Its own steps, not `drillToSet` (R9 divergence: that helper waits for a `Base` variant type, which this set does not have) |
| BSC reads | the set's Variant Types and the Parallel type's filter list (13 parallels: White, Speckled Gold, Speckled Blue, Silver, Rose Gold, Red, Pink, Orange, Gunmetal, Green, Gold, Bronze, Blue), recorded in the fake. No card-listing read: nothing is fetched |
| writes | the two column syncs (Variant Types, Parallels; additive, id-keyed) and the Parallel type's chosen source (`Silver`). No card, no player, nothing minted |
| fetch or adopt | fresh, the section ("Parallels of this set") asks "Which parallel do the others copy from?" with nothing checked; on a rerun Silver is already the source ("Parallels from Silver"), so the spec presses Change, asserts "Silver (current)" unchecked, and re-picks it. Both branches end on the same asserts |
| what it asserts | the column lists 13; the picker lists the 13 by name, none checked, "Copy from…" held; after the pick: "Copying from Silver", "Build 12 parallels from Silver", the summary "12 parallels, all empty.", 12 parallels in the section's strip (by each sleeve's title) and none of them Silver, the column's `Silver (source)` tag; axe in light and dark at the list and after the pick |
| cleanup | none needed: the pick is the only write besides the syncs, and a rerun adopts it |
| measured | own deployment, SportLots paused, 2026-11-25: 7-9 s desktop and mobile, fresh and adopted |
| live SportLots | **unmeasured**: SportLots is paused everywhere the suite runs. With it live the brand and the Parallels column may also carry SportLots rows |

### Baseball → 2026 → Topps › Topps Update — the NEO-729 BSC-parallel-filed-as-an-insert fixture (rule 1: served by the fake BSC, recorded for this spec)

One flow, `set-up-wizard-reconcile-parallels-files-a-bsc-parallel-as-an-insert`, **sole writer** and
**fresh-only** (the door must read "Set up this set"; a second run on one seed fails there by name:
re-seed first). Nothing removes what it writes: the next seed is its cleanup. Jason, 2026-12-03: "BSC
has a bunch of these inserts listed as parallels instead of inserts." BSC lists Topps Update's "1991
Topps Baseball 35th Anniversary Chrome Autographs" (76 cards, `U91C-1`..`U91C-76`) and its
refractors under `variant=parallel`; Base is 352 cards and the real Base parallels 350.

| | |
| -- | -- |
| the drill | `drillToSet` Baseball > 2026 > Topps > `Topps Update` (the seed's year-wide 2026 Sets sync lists it under the known-brands `Topps`). Its Variant Types sync from BSC on first use: Base, Insert, Parallel, Promo |
| the checklist | pasted in the wizard: `BASE CARDS`, `BASE CARDS GOLD`, `BASE CARDS SPOTLIGHT` and `BASE CARDS SHIMMER`, each US13 Danny Jansen and US100 Andrew McCutchen (Texas Rangers, BSC's own). GOLD auto-pairs with BSC's Gold; SPOTLIGHT and SHIMMER pair nothing (no marketplace lists them), so every Parallels sync, the wizard's and the Set Builder's, is a two-source Reconcile (BSC + checklist) and its sets stay unsaved in Ready. The Base is mapped from BSC when the wizard opens, so `BASE CARDS` stays pending under Parallels and the Inserts save's Next stops there |
| writes | the set's checklist; the Base mapping; the Parallel `Gold` (with `BASE CARDS GOLD`); the autographs and `… Red Refractor` filed as NEW INSERTS under `Insert` (BSC's parallel filter kept on each); the Inserts store re-run (Save 2 sets); the refractor grouped under the autographs by hand (the step suggests nothing: neither set's card count is known there, NEO-854); the autographs' 76 cards committed from the uploaded capture below. The Tidy Up walk opens (every card's autograph format is unknown) and is left by Save for later. Then, in the Set Builder's own Reconcile Parallels (Save 3 sets): `Base Cards Spotlight` filed as a NEW INSERT (no BSC link) and BSC's `1991 Topps Baseball 35th Anniversary Oversized` saved as a Parallel; "Make insert of…" moves the Oversized under `Insert` as a new insert (its BSC link and filter kept) and its 16 cards are committed from the uploaded capture below (any walk left by Save for later); a second Reconcile Parallels files BSC's `… Autographs Orange Refractor` INTO `Base Cards Spotlight` and, by "Move all to Inserts" from the Base check's "don't match the Base" group, BSC's five `1991 Topps Baseball 35th Anniversary Chrome` Black, Blue, Gold and Purple Refractors and SuperFractor as NEW INSERTS (Save 7 sets); Spotlight then carries the Orange Refractor's BSC link. `BASE CARDS SHIMMER` stays pending. Last (NEO-1109), in the Set Builder's Reconcile Inserts: BSC's insert `All-Star Stitches` (60 cards, `AS-AC`..`AS-YY`) saved as an insert, and its 60 cards committed from BSC beside a pasted 60-row checklist, `No Team` on every row and `AS-RO` printed `Riley OBrien` (any walk left by Save for later) |
| recorded reads | the set's filters, its insert and parallel lists, Base results, the autographs' and the Oversized's results under `variant=parallel`, All-Star Stitches' results under `variant=insert` (`AS-RO` is `Riley O''Brien`), and the Base check's first-page reads for most parallels (recorded 2026-12-03). The wizard's background Fetch (one results read per line, 57 lines) and any Base check read left are NOT all recorded: the spec waits on neither in the wizard (it leaves Fetch by the rail, and the wizard's check has judged nothing when the spec acts), so they show only on the miss list. The second Set Builder Reconcile Parallels waits (BSC rule 1) only for the Base check's verdicts on the six sets its filter leaves (all six "don't match"; measured 2026-12-04, the whole column's check: 66 sets, 48 match, 18 don't) |
| measured | own deployment, SportLots paused, 2026-12-03: the test body 42-45 s desktop, 43-45 s mobile (the wizard part 24-28 s); every wait inside the 7 s budget except the two Set Builder Parallels syncs, waited on by BSC rule 1 (`expectAfterMarketplace`) |
| live SportLots | **unmeasured**: SportLots is paused everywhere the suite runs |

### Baseball → 2026 → Topps › Topps Now — the NEO-941 MCP Map Base and Reconcile fixture (rule 1: served by the fake BSC)

One flow, `admin/mcp-set-setup-maps-base-and-reconciles-bsc-sets`, **sole writer** and **fresh-only**
(the set's door must read "Set up this set"; a second run on one seed fails there by name: re-seed
first). Nothing removes what it writes: the next seed is its cleanup. Nothing in the app is keyed on
this set.

| | |
| -- | -- |
| the drill | `drillToSet` Baseball > 2026 > Topps > `Topps Now` (the seed's year-wide 2026 Sets sync lists it under the known-brands `Topps`). Its Variant Types sync from BSC on first use: Base (BSC's `base` variant, so the Base reads mapped with SportLots paused), Insert, Parallel |
| the checklist | pasted over the MCP (`set_checklist_import`): `BASE CARDS` (#1 Gunnar Henderson), `BASE CARDS SHIMMER` (#1 Gunnar Henderson; pairs with no BSC parallel, so Reconcile Parallels opens its dialog) and `DIAMOND HEROES` (#DH-1 Colt Keith), each `No Team` |
| BSC | the fake's whole-set recording: Base 872 cards, 10 inserts (`Relics Orange` 1 card … `Autographs FoilFractor` 51), 12 parallels (five of 833 cards that match the Base; seven of 1-3 cards that do not). Every Base has ONE BSC candidate on the fake (the base facet lists no variant names), the set listing |
| writes | the set's checklist; the Base's BSC set-listing link and its `BASE CARDS` section; the insert `Relics Orange` linked to BSC's `Relics Orange` and to `DIAMOND HEROES`. The parallels are only previewed. No card is written |
| recorded reads | the set's filters, its insert and parallel lists and card lists, the Base's card list; the Base's list asked with the set listing linked (`variant` holding both `base` and the set slug) was recorded 2026-12-23 for this spec |
| live SportLots | **unmeasured**: SportLots is paused everywhere the suite runs |

### Baseball → 2026 → Wild Card › Wild Card Splat Summer Splash — the NEO-917 number-ending fixture (rule 1: served by the fake BSC, recorded for this spec)

One flow, `insert-parallel-numbered-with-an-extra-ending-builds-every-card`, **sole writer** and
**fresh-only** (`Rainbow Blue` must read "No cards in this checklist yet."; a second run on one seed fails
there by name: re-seed first). It proves that a parallel whose numbers are its insert's plus extra letters
gets every card the insert kept, with NB's corrected name and number (NEO-1107). Nothing in the app is keyed on this set.

| | |
| -- | -- |
| the drill | `drillToColdManufacturer` Baseball > 2026 > `Wild Card` > Sets `Wild Card Splat Summer Splash` > Variant Types `Insert` (the set's only type, so not `drillToSet`, which waits for `Base`) |
| the cards | `Rainbow Blue` 180 (60 players on each of `SSSb1-`, `SSSb2-`, `SSSb3-`), `Rainbow Blue Auto` 180. 168 numbers differ by an ending (`SSSb1-AB` / `SSSb1-ABA` Adrian Beltre), 12 are the same on both (`SSSb1-MM` Mark McGwire), and 21 numbers are each on two players' cards (`SSSb1-PM` / `SSSb1-PMA`, Paul Molitor and Pedro Martinez) |
| the checklist | `2026-wild-card-splat-summer-splash-insert-rainbow-blue`, uploaded before the fetch: `No Team` on every row (the set is unlicensed), so no card is asked of BSC one by one. NEO-1107: uploaded with two corrections, so Match Cards opens: `SSSb1..3-GS` spelled `Gennei Sato` (invented; BSC `Genei Sato`) and `SSSb1-MH` numbered `SSSb1-MHO`, both taken there; `SSSb1-WB` Wade Boggs is unlinked and taken off the save list |
| recorded reads | the year's sets, the set's variant types and insert list, and the two card lists |
| writes | every suggested grouping of the set (109 `… Auto` inserts become parallels); the 179 cards kept; the build of `Rainbow Blue Auto` (179, BSC's `SSSb1-WBA` left out). The walk shows 6 cards: 5 new players (Gennei Sato, Jordin Griffin, KJ Scobey, Levi Clark, Noah Sheffield) and the JC Escarra same-name pick; each answer carries to the player's other two cards. Nothing is removed: the next seed is the cleanup |
| live SportLots | **unmeasured**: SportLots is paused everywhere the suite runs |

### Tennis → 2026 — the NEO-780 Sets to build fixture (rule 1: served by the fake BSC, recorded for this spec)

One flow, `admin-sets-to-build`, **sole writer of the whole sport-year** and **fresh-only** (it needs
the set's Base empty at the start; a second run on one seed fails there by name: re-seed first).
Nothing removes the built Base: the next seed is its cleanup. It proves the "Sets to Build" Catalog tab on a
set it owns: the row's "Set up" door (no Base cards) opens the Set Up wizard, a hand-added Base card
leaves it "Set up" (the wizard still takes the set, NEO-779), a set of the year with no Base type
(`Topps Graphite`) reads "Sync" (opens the Set Builder on the set, which syncs its Variant Types, so
back on the tab it reads "Set up"), and the Panini Instant row leaves the list once the Base
holds BSC-linked cards.

| | |
| -- | -- |
| why Tennis | the sport row carries a BSC id and no SportLots id, so the whole path is BSC-only whether SportLots is paused or live; no other spec reads or writes Tennis. BSC lists 8 Tennis 2026 sets, so the year adds 8 rows to the list, all newer than the seed's |
| the drill | `openOneMarketplaceSetBase` Tennis > 2026 > All Brands > `Panini Instant` (R9): the year-wide Sets sync (BSC only) creates the year's 8 sets and mints `Panini`; selecting the set syncs its Variant Types (`Base`, `Insert`); the Base picker is cancelled. List label `2026 Panini Panini Instant` |
| writes | the year's 8 sets and their brand rows (sync, additive); Panini Instant's Variant Types; Topps Graphite's Variant Types (its Sync link opens the Set Builder on it); a Set Up run (opening the wizard starts its marketplace fetch, NEO-691); one hand-added Base card `#99 stb<attempt token>` (prefix `stb`), deleted in-flow; the Base's 4 BSC cards, saved with a pasted checklist (`number,player,team`, rows 1-4 Jannik Sinner, `No Team`: a claim, so no card-listing read). Match Cards sits out (BSC and the checklist agree on every card). The walk opens on Jannik Sinner (no Tennis player of that name) and is closed with Save for later: no player is created |
| recorded reads | Tennis's year list, the 2026 year-wide set list, Panini Instant's filters (Variant Types, Base picker), Topps Graphite's filters (Variant Types; served by the fake, no miss, 2026-12-10), Base results, and whatever the wizard's background fetch asks (its Insert's 3 autographs), recorded 2026-12-10 |
| the year | not tied to the current one (NEO-1159): the list runs from the saved "Oldest year", and the spec saves 2026 on the screen before it reads the list, so this fixture lasts in any later year |
| the saved year | one value for the whole deployment, which no reset clears, so every worker reads it. Two specs write it, through `support/sets-to-build.ts`: `admin-teams-mlb-suggestions` only widens it to 2026 (`coverSetsFrom`); `admin-sets-to-build` does the same, then later picks 2024 and goes back to 2026 to prove an older year widens the list; between the two it presses Show more (NEO-1142), which needs over 100 sets listed from 2024, in Baseball too. Nothing may leave it newer than 2026: that takes another worker's rows or its dashboard tile away |
| live SportLots | no SportLots id anywhere on the path, so the same in both modes |

### Three-source Match Cards — WRITTEN, PAUSED UNTIL SPORTLOTS RESUMES (NEO-490)

`tests/set-selector/checklist-three-sources-link-rows-to-matched-and-unmatched-cards.spec.ts`
proves the three-source Match Cards screen (BSC only, SportLots only and the
checklist column, "Checklist only (n)" since NEO-496, together): a checklist row linked onto an unmatched BSC card moves the
card onto the keep shelf; Unlink on a linked BSC↔SL pair leaves the BSC half on the
shelf with its "Checklist #n" chip; Remove on a kept, linked card returns its row;
axe in light and dark on the three-column layout. Fixture: the seed's Future Stars
(both marketplaces, 20 cards) with `…-future-stars-publisher-numbering.csv`. It is
**read-only** on that shared anchor (it ends in Cancel → Discard).

* **Status: written, never run live.** It sits out the suite's one way, the
  `env.SL_PAUSED` branch (no skip, no fixme): the paused branch asserts what the
  pause shows on the set and returns; the live branch returns by itself when
  `PAUSED_PLATFORMS` no longer lists `sportlots`. Only the paused branch has run.
* **Switch it on** with the SportLots resume: once SportLots is un-paused
  everywhere (the repository variable and the deployments' env, GUIDE →
  "Operator switches") and a real SportLots sign-in has been seen working, run
  this spec once on its own deployment with `PAUSED_PLATFORMS` empty, fix whatever
  the first live run shows (the 90 s waits are unmeasured: replace each with the
  measured time plus 7 s), then leave it. NEO-339's parked work resumes at the
  same point.
* **Open:** the "Teams from your checklist" line after Confirm is said on the
  save's line, and a save would write to the shared Future Stars anchor, so the
  spec does not Confirm. It needs a sole-writer set that has BOTH marketplaces'
  ids; none in this registry is free. Propose one to the owner before adding it.

### Topps Chrome NPB — the same-name PICK STEP fixture (NEO-332) — RETIRED by NEO-475

> **History.** No flow reads this set since NEO-475 (2026-11-09): the pick-step
> flow moved to BBM Rookie Edition Premium (above). Kept for the reasoning (why
> a non-MLB set, why one row of our own), which still holds. Approved by Jason
> 2026-10-10.

`Baseball → 2024 → Topps → Topps Chrome NPB → Base` belongs to exactly one flow,
`checklist-wizard-same-name-pick-step`. `tests/setup.spec.ts` provisions nothing for it:
the flow syncs its variant types and maps Base on both sides on its first drill,
through `fetchChecklistToTidyWalk`, like the three committing
fixtures above.

**What the flow does to make the fixture.** Before it fetches, it adds a
Baseball player named after card #1 on `/catalog/players` — `Shuya Yamada`,
b. 1851 — beside the catalogue's own `Shuya Yamada` (below), so that name
reaches the wizard as a row two players on file answer to, which is what the
pick step ("Which Shuya Yamada is this?") is for. Card #1 is Shuya Yamada RC, Hanshin Tigers (TCDb), and BSC spells it the
same: the pick heading read `Which Shuya Yamada is this?` on the first live
fetch.

**Why NPB, and not an MLB team set.** The name only reaches the pick step while
card-year narrowing (`narrowSameNamePlayersByCardYear`) cannot pick one row: no
same-name player may hold a stint on the card's printed team covering 2024. The
b. 1851 row holds no stints at all. On an MLB team set the catalogue's own row for the
name would carry that stint and the step would never open.

**Two on file: the catalogue's man and ours (NEO-330 catalogue, measured
2026-10-11).** The reference catalogue is a prod snapshot and already holds a
`Shuya Yamada`: Wikidata-linked, Hanshin Tigers from 2026, no birth year. His
span covers a 2024 card within the ±2-year tolerance, so he survives the
narrowing; his only stint starts after 2024, so the card's team does not pick
him outright. The step therefore lists two and its intro reads `We've got 2 on
file under that name.` ⚠️ If a catalogue refresh moves his stint to 2024 or
earlier, or drops him, the step disappears: the flow fails at STEP 1 by name.

**Why one row of our own, not two (CI run 38197074499).** The flow used to fork
b. 1851 and b. 1852. On a catalogue preview the second create is REFUSED, every
time: `createByAdmin` (`adoptOrForkOnCreate`, NEO-254) forks past one undated
rival but refuses once there are several and any is undated — "2 players are
already filed under Shuya Yamada. Pick the right one instead of adding
another." The catalogue's row is undated, so a second dated fork cannot be made
through the product while he is on file.

**Read-only on the set.** The flow leaves through Cancel → Discard: it commits
nothing and creates nothing from the wizard. It does write one GLOBAL `players`
row named `Shuya Yamada` (b. 1851) that nothing deletes, so:

* ⚠️ **No other flow may fetch a checklist carrying that name.** Its wizard
  would open a pick step where it expects a New Player step.
* ⚠️ **No flow may commit this set.** A commit creates or links a Yamada with a
  2024 Hanshin stint, which narrows the name and removes the step for the rest
  of the run.
* **Re-runs are idempotent.** On a deployment that already holds the b. 1851
  row, the create ADOPTS (a birth year exactly one row carries), and the flow
  asserts the row exists rather than that it created it. A review batch a
  red attempt left behind is detected by one read of the decided count and
  cleared through `discardResumedReviewBatch` (with `SET` passed
  through) only when that count is not 0, so the normal path pays no 7s dwell.

**What the fetch stages, on the catalogue-loaded preview (2026-10-11).** Of the
set's 216 player names the catalogue holds 196, so the batch is **21 player
rows**: Shuya Yamada, inserted READY (no lookup until Create new), and **20
unknown NPB names** — Akinobu Okada, Adam Walker, Daisuke Miura, Hironori
Miyoshi, Kazuyoshi Tatsunami, Keishi Tsuda, Keisuke Honda, Kosuke Kawachi, Kota
Nishidate, Leandro Cedeno, Ryusei Satoh, Ryutaro Hatsuki, Satoshi Nakajima,
Taisei Ota, Takashi Uemoto, Takayuki Kajitani, Takero Okajima, Takumi Ohshiro,
Yuki Udagawa, Yuya Shinto. None is in the enrichment recording; Wikidata knows
all twenty. All twelve card teams are in the catalogue, so no team row exists at
open. Two lookups stage career teams the catalogue lacks: Adam Walker (Kanagawa
Future Dreams, Oisix Niigata Albirex Baseball Club, Rakuten Monkeys) and Leandro
Cedeno (Caribes de Anzoátegui, Leones del Caracas), plus any league those teams
need. Shuya Yamada's own lookup finds no career team. Every catalogue refresh can
change these counts: prod builds sets, and a name prod has built is known.
(Before the catalogue, on dev 2026-10-10, the same fetch staged 244 unknown
names.)

**No timing claim since NEO-394 (Jason, 2026-10-31).** The 20 unknown NPB names
are now in the enrichment recording, so their lookups settle at once and the
career teams they stage reach the wizard before its first read (CI run
41212224696, phone: it opened on "New Team: Kanagawa Future Dreams"). The old
STEP 1 claim ("opens on the pick step while the others are still looked up")
rested on those lookups being slow and live, and is gone. Jason chose to walk
to the pick step rather than keep the names live.

**The flow walks.** It runs `walkToPlayerRow` straight after the wizard opens,
which waits the batch out, answers each team and league step as a skip, and
stops on the first player row: Shuya Yamada's pick step, because rows are
inserted in card order and he is card #1. The pick step's content is asserted
there. Every later count is read relative to those skips (K), and the link's
read-back comes from `Back to previous decision` → `Decision for Shuya Yamada`,
because the Decided list folds past five.

**What a green CI run must show** (fill in from the first green run on the
catalogue preview): in the flow's `maestro.log`, STEP 1's
`"Which Shuya Yamada is this\?", Below "Step 1 of [0-9]+"` COMPLETED within
~1-2s of the fetch util's `Tidy up …` dialog gate (NEO-335 Phase 2: the
header's counter is "Step x of y" and no longer carries the "· N still being
looked up" tail, so STEP 1's "still looked up" half rests on that timing); in `convex-logs`, the 20 NPB names' `enrichment_fixture`
miss lines spread over ≥ ~12s and the first staged `team` lookup starting after
STEP 1 completed; total flow time against the per-flow cap.

**The kind guard.** Two flows (`link-to-existing`, `career-team`) act on
controls only a PLAYER row renders, and which row settles first is a race
between live Wikidata lookups. Each opens with a `when: visible: id: "Skip .* not
a team"` guard that skips a team row if that is what came up. On the 87-in-88
path the guard costs one poll and does nothing — a deliberate, documented R10
exception, taken because the alternative is a flake with no relationship to the
feature under test.


### Baseball → 2010 — the NEO-424 set-history fixture (Topps › Insert › Team Bonus + Silk Collection) ✅ Set approved by Jason 2026-11-03 (NEO-424; Team Bonus/Silk Collection chosen by the probe)

`Baseball → 2010 → Topps → Topps` belongs to exactly one flow,
`tidy-up-set-history-links-a-player-across-variants`. No other flow touches
2010. `tests/setup.spec.ts` provisions nothing for it: the flow drills the year
cold (Years, Manufacturers, the year-wide Sets sync), selects the set and syncs
its Variant Types on first entry (`Base`, `Insert`, `Parallel`).

**The paused drill hand-makes the `Topps` manufacturer row.** NeonBinder's
Manufacturer rows come from SportLots' brand list only, so under the pause the
2010 Manufacturers column holds just the pinned "All Brands" view and the cold
drill (`drillToColdManufacturer`) makes `Topps` through the column's own
"+ Custom" form. This flow is that row's sole writer. Live, the brand comes
from SportLots' list.

**Why this set, why insert to insert.** Set history covers the whole set, so
the flow never fetches the Base: its live BSC fetch took ~62 s to open the
wizard (measured on dev 2026-11-03; 86 name rows, mostly team-name and
leader cards presented as players), over the 7 s budget. The two inserts open in
1.5–5.2 s each (same probe).

**NEO-490 (2026-11-11): the historic clubs are linked, not asked.** Peak
Performance's three historic clubs (Washington Senators, Philadelphia Athletics,
St. Louis Browns) no longer raise New Team steps: the wizard links each to the
catalogue's row for the era the card's player played in (Walter Johnson, Jimmie
Foxx, George Sisler) and its Decided line reads "Linked to <club> · <player> played
there". The spec reads those three lines back instead of answering a team step.

**NEO-645: on the Tidy Up walk.** Match Cards' Confirm now SAVES each insert, then the walk opens
on the cards that need a person; the spec answers on the tiles and leaves with "Save for later".
STAR's Silk Collection card is in the walk for its blue career check (a player on file with no
stints), which is where the "Linked for you" set-history note and its "Edit STAR" are read. The
Hall of Famers' and historic clubs' links make no walk stop, so they are read back in the card
drawers (PP-4, PP-21, PP-22, TR92) and on the players' pages; the Joe Morgan pick step after Edit
is left to `tidy-up-same-name-player-asks-which-one`. The wizard wording below is history.

**NEO-743: the unknown card tags MANU and SER2.** BSC's player attribute carries `MANU` on all 201
`Silk Collection` cards and `SER2` on 70 `Peak Performance Relics` and 20 `Career Best Jumbo
Jerseys` cards; neither is in the code table, and the recordings carry neither on any other set. So
each card is a blue "Card tag" check and joins the walk (blue items open the walk after the commit).
The flow names `MANU` "Manufactured Relic" (no chip) on the first Silk card the walk shows (the leaf's
retitle takes MANU out of every Silk title; STAR's and Brantley's are read on the walk, the named
card's description in its drawer), gives `SER2` the chip `S2` and the name "Series Two" on the first
Relics card whose title prints SER2 (title, description and toggle read back in its drawer), then on
Catalog → Tags renames MANU, clears both of SER2's fields (left out of listings, read in the same
drawer) and forgets MANU, after which the Silk cards' check is back. The tags table is GLOBAL (one per deployment, not per user): this
flow is the sole writer of the `MANU` and `SER2` rows, forgets any it finds at its start, and
forgets what it wrote in `finally` ("Tags" below has the rules). The seed's reset drains the table.

**What the flow does.** NEO-424 proves that a name linked on a committed card of
a set links to the same player when ANOTHER variant of the set is synced,
whatever sport the player is filed under, and that the wizard shows the link and
lets the operator change it.
1. **`Team Bonus`** (20 cards). Its one unknown name is `Kendry Morales`; he is
   moved to Football in the wizard ("Sport for this name") and added as a new
   player with "Also add Baseball to their sports" left unticked. Saved.
2. **`Silk Collection`** (201 cards). Before anything: a FOOTBALL player named
   `Michael Brantley` is made from `/catalog/players` (his Football lookup is
   recorded as a no-match). The wizard opens with `Kendry Morales` already
   decided ("Linked to Kendry Morales (Football) · already on another card in
   this set") in the Decided list; `Michael Brantley`, the one other unknown
   name, shows the one-namesake suggestion (`Link to Michael Brantley
   (Football)` primary, `Add as New Player anyway` demoted, "We've only got one
   Michael Brantley (Football) on file. Same one?") and is skipped, not linked.
   Change on Morales reopens the step on `Link to Kendry Morales (Football)`;
   pressing it reads back `Linked to Kendry Morales`. Saved.
3. **`Peak Performance`** (100 cards; unknown rows: three historic clubs, Bob
   Gibson, Joe Morgan). Gibson and Morgan have two Baseball namesakes each and
   none active in 2010, exactly one a Hall of Famer: they arrive linked ("Linked
   to Joe Morgan · the Hall of Famer", no sport suffix, both Baseball). Change on
   Morgan lists both namesakes (the pick step); the b. 1943 Hall of Famer is
   linked again. The St. Louis Browns' team step is answered by LINKING the
   catalogue's row of that exact name (`same name · MLB · 1902–1953`), the
   remember-box unticked (no alias); the other two clubs and every other name are
   skipped.
4. **`Turkey Red`** (100 cards; a team in several eras). After `Peak Performance`
   every name on it is already answered (Joe Morgan from his link) except the St.
   Louis Browns, which arrive linked from the stint of the player on TR92, George
   Sisler. NEO-602 (Jason, 2026-11-19): the Browns are two catalogue rows
   (1883–1898, 1902–1953), and a name several eras answer to is the players' to
   settle, or the operator's, never set history's, even when the set already
   carries one era. A batch with only links made for the operator opens the
   wizard on its Save step (never a silent commit): "This name was linked for
   you. Give it a look before you save.", the Decided list open with "Linked to
   St. Louis Browns · George Sisler played there" and its Change, then Confirm &
   Save. Team set history where it still answers (a lone row from after the
   set's year, a bare nickname) is `tidy-up-set-history-links-a-printed-team-with-no-stop`'s. Measured on dev
   2026-11-03 as a re-sync of the committed set (a first fetch on a fresh seed has
   no "Review Changes" step; the re-sync's one diff, `#TR75`, is skipped).
5. **Read-back.** Kendry Morales's player page lists both Team Bonus and Silk
   Collection cards as Baseball guest cards (the auto-link added no sport) and
   no second `Kendry Morales` was minted.

6. **Prior year (rule E1).** The same flow then opens `Baseball → 2009 → Topps →
   Topps` cold and fetches `Career Best Jumbo Jerseys` (54 cards; its one
   unknown name is `Rickie Weeks`, one card, `CBRJ-RW`). He is moved to Football
   and added as a new player with "Also add Baseball to their sports" left
   unticked; saved. Back in 2010 it fetches `Peak Performance Relics` (158
   cards; unknown names `Rickie Weeks`, one card, `PPR-RW`, and `Bob Gibson`,
   which `Peak Performance` already answered as the Hall of Famer). Weeks is on no
   2010 card of the set, so set history has nothing, and no Baseball player is
   called that, so he stays unknown after both lookups. Rule E1 looks one year
   back, finds exactly one product there (2009 → Topps → Topps), a committed card
   linked to exactly one player of the name, and suggests him: `Link to Rickie
   Weeks (Football)` primary, `Add as New Player anyway` demoted, reason line
   "Last year's edition of this set had Rickie Weeks (Football). Same one?". The
   one namesake on file is the same player, so rule E2 would put the same button
   on screen: the reason line is the proof that E1 fired, and E2's "We've only
   got one Rickie Weeks (Football) on file. Same one?" must be absent. The link
   is pressed, read back and saved.
7. **Read-back.** Weeks's player page lists both cards (Career Best Jumbo Jerseys
   and Peak Performance Relics) as Baseball guest cards, and no second `Rickie
   Weeks` was minted.

**Why these two inserts (measured 2026-11-04 from BSC's public shop facets and
the dev catalogue).** A name must be on a 2009 AND a 2010 card, unknown to the
Baseball catalogue (a catalogue row never stages), absent from `Team Bonus`,
`Silk Collection`, `Peak Performance` and `Turkey Red` (their names are already
spent), and the inserts must stage nothing else that needs a lookup. Of 227
players on both years' inserts, three are unknown to the dev catalogue and on
both years by a name-key check (`Rickie Weeks`, `B.J. Upton`, `J.D. Drew`); the
gate's own resolver finds a catalogue row for the last two (it joins initials),
so only Weeks stages. Weeks's 2009
cards are `Silk Collection` (200) and `Career Best Jumbo Jerseys` (54); the
smaller wins. Every other name on both inserts resolves to exactly one catalogue
player except `Bob Gibson` (two on file; the Hall of Famer link `Peak
Performance` made). Not measured: the live SportLots side of either insert, and
whether the CI preview's catalogue (a prod snapshot) holds a `Rickie Weeks`: the
dev catalogue does not, like the other names above.

**Recorded lookups.** `Rickie Weeks` in Baseball (a hit; the wizard's first
lookup) and in Football (a no-match; the sport switch re-queues it), captured
2026-11-04, `docs/operations/neo289-enrichment-fixtures.md` §4a. His 2010 row is
a suggestion inserted ready and is never looked up.

**Measured on dev, 2026-11-03, BSC only (every fetch discarded; the `Step x of y` counts are from before NEO-467, whose header has no count).** `Team Bonus`:
20 cards, `Step 1 of 2`, one unknown name (Kendry Morales). `Silk Collection`:
201 cards, `Step 1 of 3`, two unknown names (Michael Brantley, Kendry Morales).
Both names are absent from every other spec and registry entry. The Base (for reference, never fetched here): 7 unknown
real players (Michael Dunn, Rickie Weeks, Kendry Morales, Jon Niese, Michael
Brantley, Joe Morgan and Chris Young, the last two pick steps) among 86 rows.
⚠️ Not measured: that Morales has exactly one card on each insert (the wizard
shows no card numbers and a discarded fetch stores none); the spec's last
assertion counts his cards (2) and fails by name if either insert repeats him.

**Fresh-only, sole writer.** It commits six checklists (the four 2010 inserts,
`Peak Performance Relics`, and the 2009 `Career Best Jumbo Jerseys`) and creates
the global Football `players` rows named `Kendry Morales` and `Rickie Weeks`
that nothing deletes. Each project
(desktop, mobile) runs on its own seed, so it passes once per seed; a re-run on
the same seed fails at `No cards in this checklist yet.`, by name. Not
self-cleaning (the run-start reset is its cleanup).

**Recorded lookup.** Moving the row to Football re-queues its enrichment lookup
in Football. His Football no-match is recorded (captured 2026-11-03, a completed
search confirmed twice; `docs/operations/neo289-enrichment-fixtures.md` §4a), so
the add sends nothing to Wikidata and logs no refusal.
The row's FIRST lookup, in Baseball when the wizard opens, is recorded too: a genuine
live hit (a Wikidata id, born 1983, three undated clubs), so the step shows that
Wikidata match, and no refusal is logged.

### Per-attempt custom SPORT rows — `custom-entry-survives-resync`, self-cleaning

`tests/set-selector/custom-entry-survives-resync.spec.ts` creates one custom SPORT row per attempt,
`TestCustomSport-<attempt>`, proves a marketplace re-sync does not delete it,
and — since NEO-219 — **deletes it again through the attributes header's delete
control** (STEP 4). It therefore leaves the Sports column exactly as it found it.
That delete is the flow's contract: if STEP 4 is ever removed, the flow goes back
to leaking one global sport row per run.

The row is safe to delete because it holds nothing — no years, sets, cards,
players or teams — which is the only condition `deleteSelectorOption` accepts.

## Custom sets

**A marketplace side is fetched only when the ids that side needs are present on
the ancestors** (NEO-239). BSC needs `sport`, `year` and `setName`; SportLots
needs `sport` and `year` (plus `manufacturer` to attach). A hand-made subtree
carries no ids on any ancestor, so neither side is ever resolvable, neither is
fetched, and it costs no marketplace sync at all — which is why the per-worker
fixtures below stay marketplace-free. This is the default choice for any flow
that needs to write.

This replaced NEO-22's "once custom, always custom" flag. There is no "custom"
mode any more: a row either carries marketplace ids or it does not, and the two
behave identically everywhere else — including in the entity-review wizard and
in rename, both of which now work on any row at any level. A missing id is never
guessed at from a display name; the side is simply skipped.

**Preferred shape:** a custom `SET_NAME` under the *real* `Baseball / 2024 /
Topps` ancestors. Keeping the real Sport ancestor means `fetchCardChecklist`
still derives `sport="baseball"` (`selectorOptions.ts` lowercases the sport
ancestor's value), so the real setup-synced Baseball roster stays available as
link targets and entity lookups behave as on a real set. A fully synthetic
`E2E Test Sport N` yields an empty roster and is only appropriate when the flow
genuinely needs a sport with no data.

Names are suffixed `-${WORKER_INDEX || 0}` so each of the 8 runners gets a
private `selectorOptionId`. Some flows additionally suffix `-${ATTEMPT_ID}`
where a retry must not observe its own prior debris — the two
`checklist-attention-*` flows (NEO-102) and
`tests/set-selector/checklist-title-length-refused-and-trimmed-on-the-listing-title-tile.spec.ts` (NEO-101) do it because they
assert an EXACT count of the cards needing attention, and an exact count is
only knowable on a checklist this attempt created from empty. The NEO-101 flow
additionally names the card its walker must present, so a leftover flagged row
would put the wrong question on screen.

| Prefix | Owning flow |
|---|---|
| `attr-edit-` | `tests/set-selector/set-attributes-edit.spec.ts` |
| `aes`, `aer`, `Ahx` | `tests/set-selector/tidy-up-team-name-on-two-eras-links-the-players-era-with-no-stop.spec.ts` (NEO-602 on the NEO-645 walk, per-attempt, single tokens; was `checklist-team-name-on-two-eras-follows-the-player`) — its OWN sport `aes<token>` (a year row above set level goes under a private ancestor, see the fold note below), year `2025`, brand `Topps` and ONE set `aer<token>` with `Insert` › `Base`, all hand-made with no marketplace id. The Base gets ONE card, `1`, from a pasted one-row publisher's checklist (checklist-only Sync), naming the player `Rick Ahp<token>` and two printed teams, `Loc<token> Ath<token> / Ahx<token>`: the first is linked to the older era by his stint with no stop, the second (no team on file, answered "Not a team" in the walk) keeps the card in the walk so its Team tile can be read. The 2025 year is load-bearing (it covers only the newer `Ath<token>` era). Nothing is deleted; the sport and its rows stand |
| `pes`, `per`, `Pef`, `Pea`, `Ped` | `tests/set-selector/tidy-up-past-era-team-links-by-itself-or-asks-which-era.spec.ts` (NEO-307/NEO-330 on the NEO-645 walk, per-attempt, single tokens; replaces `checklist-wizard-past-era-team-link-commits` and its real set) — its OWN sport `pes<token>`, year `2025`, brand `Topps` and ONE set `per<token>` with `Insert` › `Base`, all hand-made with no marketplace id. In Player Management, the player `Jim Pef<token>` (no stints) and three teams made in his career editor with their chips taken off: `Bro<token> Ped<token>` (1932–1957), `Kan<token> Pea<token>` (1955–1967, wearing `Phi<token> Pea<token>` as an alias) and `Phi<token> Pea<token>` (1901–1954, the dialog's second Create). The Base gets TWO cards from a pasted checklist (checklist-only Sync), both naming him: `1` prints `Phi<token> Pea<token>` (asked on the Team tile, linked by the operator to `Kan<token> Pea<token>`), `2` prints `Bro<token> Ped<token>` (linked by itself; a blue career check). The 2025 year is load-bearing (it covers no era). Not fresh-only. Nothing is deleted; the sport, its rows, the teams, the player and the two cards stand |
| `aeq`, `aen`, `aeb` | `tests/set-selector/tidy-up-two-era-team-name-is-asked-on-the-team-tile-when-the-player-cannot-tell.spec.ts` (NEO-602 on the NEO-645 walk, per-attempt, single tokens; was `checklist-two-era-team-name-asks-the-operator`) — its OWN sport `aeq<token>`, year `2025`, brand `Topps` and TWO sets, `aen<token>` and `aeb<token>`, each with `Insert` › `Base`, all hand-made with no marketplace id. Each Base gets ONE card, `1`, from a pasted one-row publisher's checklist (checklist-only Sync), printing the team `Loc<token> Ath<token>`: `aen` names the player `Nos Ahq<token>` (no stints), `aeb` names `Bot Ahq<token>` (a stint on each era). Each card's Team tile asks "Which team:"; the operator links `aen`'s card to the older era (one-click) and `aeb`'s to the newer (search). The 2025 year is load-bearing. Nothing is deleted; the sport and its rows stand |
| `aeo`, `aeu` | `tests/set-selector/tidy-up-two-era-team-name-links-silently-when-a-card-with-no-career-abstains.spec.ts` (NEO-602 on the NEO-645 walk, per-attempt, single tokens; was `checklist-two-era-team-name-silent-card-abstains`) — its OWN sport `aeo<token>`, year `2025`, brand `Topps` and ONE set `aeu<token>` with `Insert` › `Base`, all hand-made with no marketplace id. The Base gets TWO cards, `1` and `2`, from a pasted two-row publisher's checklist (checklist-only Sync), both printing the team `Bal<token> Ori<token>`: `1` names `Cur Aho<token>` (a stint on the current era), `2` names `Sil Aho<token>` (no stints; walked alone for its live blue Career check and Skipped, so no stint is written). The 2025 year is load-bearing (it covers only the current era). Nothing is deleted; the sport and its rows stand |
| `aeh`, `aeg`, `aei` | `tests/set-selector/tidy-up-set-history-links-a-printed-team-with-no-stop.spec.ts` (was `checklist-wizard-set-history-links-a-team`, NEO-645) (NEO-424 rule F as NEO-602 leaves it, per-attempt, single tokens) — its OWN sport `aeh<token>`, year `2025`, brand `Topps` and ONE set `aeg<token>` with TWO `Insert`-type variants, all hand-made with no marketplace id. `Base` gets ONE hand-added card, `1` (card name `H<token>`, no player linked), carrying the teams `Fut<token>` and `Lcn<token> Nic<token>`, both made in its card drawer; `aei<token>` gets TWO cards from a pasted two-row publisher's checklist (NEO-496 D10), `1` printing `Fut<token>` and `2` printing the bare nickname `Nic<token>`. The 2025 year is load-bearing (`Fut<token>` starts in 2026). Nothing is deleted; the sport and its rows stand |
| `tfs`, `tfa` | `tests/set-selector/tidy-up-team-fill-writes-the-one-career-team-in-the-window.spec.ts` (NEO-645 Q1-A career tier, per-attempt, single tokens) — its OWN sport `tfs<token>`, year `2025`, brand `Topps` and ONE set `tfa<token>` with `Insert` › `Base`, all hand-made with no marketplace id. THREE cards from a pasted three-row checklist with BLANK team cells (no claim), fetched with the checklist as its only source: `1` names `Ann Tfp<token>` (filled with his one career team at the commit), `2` and `3` name `Bob Tfq<token>` (two teams in the window, left teamless and skipped; `3` shows that a refresh keeps the pill's to-fix-first order, NEO-1086). The 2025 year is load-bearing (the stints are placed around its window). Nothing is deleted; the sport and its rows stand |
| `tbs`, `tbb` | `tests/set-selector/tidy-up-team-fill-takes-the-players-base-team-never-another-inserts.spec.ts` (NEO-645 Q1-A stored tier, NEO-656; per-attempt, single tokens) — its OWN sport `tbs<token>`, year `2025`, brand `Topps` and ONE set `tbb<token>` with `Base` and `Insert` › `Tbj<token>` (the other insert) and `Insert` › `Tbi<token>` (the insert under test), all hand-made with no marketplace id. Three pasted checklists, the checklist the only source: Base `1` `Ann P<token>` on `Tbx<token>`; `Tbj` `1` `Bob Q<token>` on `Tby<token>`; `Tbi` `1` Ann and `2` Bob with BLANK team cells (Ann's is filled from her Base card, Bob's is left teamless and skipped). Nothing is deleted; the sport and its rows stand |
| `tks`, `tkb` | `tests/set-selector/tidy-up-team-tile-keeps-the-chips-on-a-two-player-card-until-it-has-two-teams.spec.ts` (NEO-692, per-attempt, single tokens) — its OWN sport `tks<token>`, year `2025`, brand `Topps` and ONE set `tkb<token>` with `Insert` › `Base`, all hand-made with no marketplace id. TWO cards from a pasted two-row checklist, the checklist the only source: `1` and `2` both name `Ann Tkp<token> / Bob Tkq<token>` with BLANK team cells (no claim; both careers are ties, so neither is filled). #1 is given both teams on the walk's Team tile; #2 is left teamless. Nothing is deleted; the sport and its rows stand |
| `cag-` | `tests/set-selector/card-autograph-format-appears-with-au-and-saves.spec.ts` (NEO-693; was `card-autograph-always-visible-saves`) — per-worker (`cag-<worker>`), `Insert` › `Base`, ONE hand-added card `778<token>` (card name `Signed`, no player, no marketplace id anywhere beneath it): its AU chip is toggled on, the autograph format set to On Card, the title regenerated, all read back after a reload. The card is DELETED at the end. |
| `ctc` | `tests/set-selector/card-trait-chips-drive-title-and-reveal-fields.spec.ts` (NEO-693, per-attempt, single token: `ctc<token>`) — under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, ONE hand-added card `#1` (card name `Slide`, no player, no marketplace id anywhere beneath it): its trait chips (SP, AU, ERR) toggled, the Card error and Card variation fields written, the title regenerated. Kept short so every chip's word fits the 80-character title. The card is DELETED at the end; the set stands. |
| `ctw` | `tests/set-selector/card-title-says-the-sets-last-words-and-the-autograph-word-once.spec.ts` (NEO-864, NEO-904, per-attempt: `ctw<token> Chrome Update`) — under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Chrome Update Autographs`, ONE hand-added card `#1` (card name `Ace`, no player, no marketplace id anywhere beneath it): its AU chip is toggled on, its title typed over and regenerated, both read back after a reload. The set's name is three words on purpose, so the insert repeats its last TWO and never the whole name. The card is DELETED at the end; the set stands. |
| `ctk` | `tests/set-selector/card-type-chips-team-card-born-tc-and-in-the-title-and-description.spec.ts` (NEO-743, NEO-915, per-attempt, single token: `ctk<token>` padded with `x` to 12, so the title arithmetic is exact) — under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, ONE hand-added card `#1` (card name `Roster`, team `Ckt<token>`, no player, no marketplace id anywhere beneath it): born with the TC chip, LL, IR, PB and 1st toggled on and TC off, the title and description regenerated. The card is DELETED at the end; the set and the team stand. |
| `trp` | `tests/set-selector/card-drawer-team-named-card-takes-tc-when-its-typed-player-is-removed.spec.ts` (NEO-923, per-attempt, single token `trp<token>`) — under `E2E Test Sport <worker>` › 2026 › `Topps` (drillToCustomSet), `Insert` › `Base`, hand-made with no marketplace id anywhere beneath it. TWO hand-added cards: `#1` named `Trt<token>` after its own team `Trt<token>` with the player `Ann Trp<token>`, whose player is removed in the drawer (TC added, the description rebuilt, the title untouched); `#2` named `Trs<token> Stadium`, no player and no team, born STAD. Both cards are DELETED at the end; the set, the team and the player stand. Not fresh-only (the custom sport makes no lookup). |
| `sbcf` | `tests/collection/smart-binder-card-feature-team-cards.spec.ts` (NEO-743, per-attempt, single token: `sbcf<token>`) — under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, TWO hand-added cards, no marketplace id anywhere beneath them: `#1` (card name `Roster`, team `Sbm<token>`, no player: born TC) and `#2` (card name `Tally`, no team, no player). The collector Haves both in Main, a smart binder "this set, and Team cards" finds `#1` alone; the binder is deleted, both copies removed and both cards DELETED at the end; the set and the team stand. |
| `ccl` | `tests/set-selector/checklist-chip-claims-born-on-new-cards-team-cell-claims-none.spec.ts` (NEO-743, per-attempt, single token: `ccl<token>`) — under the REAL `Baseball` › 2024 › `Topps` (card `#3` names a catalogue player); `Insert` › `Base`, hand-made with no marketplace id anywhere beneath it. A PASTED eight-row synthetic checklist is the one source (no Match Cards, no BSC): `1` `Team Leaders LL` `No Team`, `2` `Checklist 1-10 CL` `No Team`, `3` Gunnar Henderson `AS Roma`, `4` `Ana Ccl<token> HC / TA / MGR` `No Team` (NEO-915; no player is made), `5` `Cct<token>` `Cct<token>` (NEO-923; no team or player is made), and NEO-1109's `6` `Eva Csp<token>, SP, VAR`, `7` `Uma Cpr<token> PR847, ERR` and `8` `CM Cpk<token>`, each `No Team` (no player is made). The checklist-only Sync COMMITS the eight cards (born LL, CL, no AS, HC + TA + MGR, TC, SP + VAR, a not-numbered run of 847 + ERR, and no tag); `AS Roma` is no Baseball team and `#4`'s to `#8`'s names no player, so the Tidy Up walk opens, is Skipped along to `#8` and left with Save for later (nothing written); `#1`'s title and description are rebuilt by Regenerate. All eight cards are DELETED at the end. The catalogue player is only READ. The set and its Base stand (per attempt, read by no other spec). |
| `cph` | `tests/set-selector/catalog-photo-admin-add-turn-remove.spec.ts` (NEO-381, per-attempt, single token `cph<token>`) — under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, ONE hand-added card `1` (card name `Stock<token>`, no player, no marketplace id anywhere beneath it). In its card panel the admin adds a stock front and back (`public/placeholder-fixtures/` scans), turns the front, removes it and Undoes the remove. The card is DELETED at the end, its stock photos with it; the set stands. No seeded or shared card ever gets a stock photo (it would show to every worker). |
| `cap-` | `tests/set-selector/card-autopopulates-features.spec.ts` |
| `ccrud-` | `tests/set-selector/custom-card-crud.spec.ts` |
| `cd-` | `tests/set-selector/card-detail-panel.spec.ts` |
| `cmo` | RETIRED (NEO-528, 2026-11-14): was `tests/collection/smart-binder-secondary-player.spec.ts`'s hand-made `cmo<token>` set under the real `Baseball` › 2024 › `Topps` (one hand-added card with a 2024 Topps Chrome Base player under "Also on this card"). The spec now uses a REAL card, Football › 1984 › Topps › Topps › Base #355 with Dan Marino (see "Football → 1984 — the NEO-528 cameo fixture"). Sets an earlier run left stand; no spec reads or writes them. Do not reuse the prefix. |
| `pev` | `tests/set-selector/player-on-every-card.spec.ts` (NEO-528, per-attempt, single token `pev<token>`) — under the REAL `Baseball` › 2024 › `Topps` (the pickers search the set's sport, Baseball, the players' sport); `Insert` › `Base`, four hand-added cards `5281-<attempt>` .. `5284-<attempt>` (card names `Every1<token>` ..). "Player on every card" is STORED on rows of this set (Base: a player, then cleared, and a cameo; the set row: a player), so it uses the players of the 2nd, 3rd and 4th ordinary rows of the seed's 2024 Topps Chrome Base (read only; the spec asserts none is the FIRST row's player, see `cmo`): two cards are born with the 2nd row's player, one names the 3rd row's player, all get the 4th row's player as a cameo. All four cards are DELETED at the end, and by a failure hook on a red run, so no catalogue card is left naming them; the set, its rows and their stored values stand (per attempt, read by no other spec). The commit-path copy (stored values reaching cards a FETCH creates) is NOT covered here: a hand-made row has no marketplace ids, and a fetch there stops at "No marketplace ids on this path" before it reads a publisher's checklist. It is proven on real sets by `every-card-player-before-fetch-leaves-named-cards-blank` (2011 Leaf Pete Rose Legacy) and `every-card-cameo-before-fetch-reaches-committed-cards` (2026 Topps Profiles), both registered above. |
| `sua` | `tests/set-selector/set-up-wizard-builds-a-brand-new-set-from-its-checklist.spec.ts` (NEO-681, per-attempt, single token `sua<token>`) — under the REAL `Baseball` › 2024 › `Topps` (the cards link catalogue players), ONE variant type titled `Base` made by hand, no marketplace id anywhere beneath it. The SET's checklist is pasted in the Set Up wizard (one section, `BASE CARDS`: `1` Gunnar Henderson and `2` Colt Keith, each `No Team`; the seed holds each name once, read only) and KEPT; Map Base links the section (no marketplace asked); Build it makes the set's run and its one Base job, which COMMITS the two cards. Both cards are DELETED at the end so no catalogue player keeps a card here; the set, its Base, its checklist and its finished run (every job built) stand (per attempt, read by no other spec). Re-runnable without a re-seed. |
| `stb` | `tests/admin/admin-sets-to-build.spec.ts` (NEO-780, per-attempt, single token `stb<token>`) — the Card name of ONE card added by hand to the Base of the REAL Tennis › 2026 › Panini Instant (the spec is that sport-year's sole writer, see "Tennis → 2026 — the NEO-780 Sets to build fixture"), number `99`, no player picked. DELETED in-flow before the Base is fetched, so nothing with the prefix stands. |
| `sud` | `tests/set-selector/set-up-wizard-checklist-step-takes-a-dropped-file.spec.ts` (NEO-707, per-attempt, single token `sud<token>`) — under the REAL `Baseball` › 2024 › `Topps`, ONE variant type titled `Base` made by hand, no marketplace id anywhere beneath it. A refused file and then a CSV (one section, `BASE CARDS`: `1` Gunnar Henderson and `2` Colt Keith, no team) are DROPPED on the Set Up wizard's Official checklist panel; the CSV is saved as the set's checklist and KEPT. Nothing is built: no card is made and no player is linked. The set, its Base, its checklist and its run (opening the wizard begins one) stand (per attempt, read by no other spec). Re-runnable without a re-seed. |
| `sum` | `tests/set-selector/set-up-wizard-map-base-waits-for-a-pick-when-no-section-is-pre-ticked.spec.ts` (NEO-724, per-attempt, single token `sum<token>`) — under the REAL `Baseball` › 2024 › `Topps`, ONE variant type titled `Base` made by hand, no marketplace id anywhere beneath it. The SET's checklist is pasted in the Set Up wizard (two sections, neither a base name: `ROOKIES` `1` Gunnar Henderson and `LEGENDS` `2` Colt Keith, each `No Team`) and KEPT; Fetch adds the set an `Inserts` type for them; Map Base is left unmapped (a section is ticked, never saved). Nothing is built: no card is made and no player is linked. The set, its types, its checklist and its run stand (per attempt, read by no other spec). Re-runnable without a re-seed. |
| `sue` | `tests/set-selector/set-up-entry-shows-only-on-a-brand-new-set-and-opening-it-begins-the-run.spec.ts` (NEO-681, NEO-691, per-attempt, single token `sue<token>`) — under the REAL `Baseball` › 2024 › `Topps`, ONE variant type titled `Base` made by hand, no marketplace id anywhere beneath it. ONE hand-added card `1` (card name `Sue<token>`, no player) is added in a second tab and DELETED again; then the wizard is opened and left on its first step (no checklist), which starts the set's run (NEO-691: the fetch starts as the wizard opens), and its Fetch step is visited (nothing to fetch). The run stands with no jobs, as do the set and its Base (per attempt, read by no other spec). Re-runnable without a re-seed. |
| `sus` | `tests/set-selector/set-up-wizard-checklist-step-skip-passes-a-set-with-no-checklist.spec.ts` (NEO-714, per-attempt, single token `sus<token>`) — under the REAL `Baseball` › 2024 › `Topps`, ONE variant type titled `Base` made by hand, no marketplace id anywhere beneath it. The Set Up wizard's Checklist step is passed with Skip (no checklist yet), then a checklist (one section, `BASE CARDS`: `1` Gunnar Henderson and `2` Colt Keith, each `No Team`) is pasted and KEPT. Nothing is built: no card is made and no player is linked. The set, its Base, its checklist and its run (opening the wizard begins one) stand (per attempt, read by no other spec). Re-runnable without a re-seed. |
| `snb` | `tests/set-selector/set-up-wizard-builds-a-set-with-no-base-from-a-picked-parallel.spec.ts` (NEO-791, per-attempt, single tokens) — ONE set `snb<token>` under the worker's hand-made sport (`E2E Test Sport <worker>` › 2026 › `Topps`), with an empty `Insert` type and a `Parallel` type holding `Gold` and `Blue`, all made by hand, NO Base and no marketplace id anywhere beneath it. The Set Up wizard's checklist is pasted (one section, `SILVER`: `1 Rookie Snbp<token>`, `2 Rookie Snbq<token>`, no team) and KEPT; Reconcile parallels makes the section its own parallel `Silver`; the Build step's pick makes Silver the Parallel type's source; Build it makes the set's run, whose Silver job COMMITS the two cards (pending names, pink; the walk is never opened, so no player is created) and whose Gold and Blue jobs stay waiting on Silver. Nothing is deleted: the set, its rows, the pick, the cards and the run stand (per attempt, read by no other spec). Re-runnable without a re-seed. |
| `sne` | `tests/set-selector/set-up-wizard-builds-a-set-with-no-base-from-a-picked-parallel.spec.ts` (NEO-1138, per-attempt, single token) — the same spec's second set, `sne<token>` under the worker's hand-made sport (`E2E Test Sport <worker>` › 2026 › `Topps`): a `Parallel` type holding `Gold`, `Blue`, `Red` and `Green` and an empty `Base` type, all made by hand, no marketplace id anywhere beneath it and no checklist. Build it builds the Base with 0 cards and fails the four parallels; a card (`1 Patch`, No Team) is then added to Gold by hand, the Build step's pick makes Gold the type's source, Blue's own Try again BUILDS it from Gold, and Retry all BUILDS Red and Green (one copied card each, NEO-1115). Nothing is deleted. Re-runnable without a re-seed. |
| `sui` | `tests/set-selector/set-up-wizard-late-checklist-adds-inserts-and-opens-reconcile-inserts.spec.ts` (NEO-718, per-attempt, single tokens `sui<token>`, `Sui<token>`) — ONE hand-made set `sui<token>` under `E2E Test Sport <w>` › 2026 › `Topps` (drillToCustomSet), with a `Parallel` type and then a `Base` type made by hand and NO Insert type; no marketplace id anywhere beneath it. The set's checklist is pasted in the Set Up wizard (`BASE CARDS`: `1` Ada Sui<token>, `2` Bo Sui<token>; `BASE CARDS RED`: the same two; `BALLPARK STARS`: `BS-1` Cy Sui<token>, `BS-2` Di Sui<token>; `GLOW STARS`: `GS-1` Cy Sui<token>; `NEON NIGHTS`: `NN-1` Di Sui<token>; no team on any line) and KEPT. The wizard's Fetch step ADDS the `Inserts` type (NEO-718); Map Base links `BASE CARDS`; Reconcile inserts saves the inserts `Ballpark Stars` and `Neon Nights` and leaves `GLOW STARS` Pending (NEO-1108). Nothing is built (no card, no player) and nothing is deleted: the set, its types, its checklist and its run are this attempt's alone, read by no other spec. Re-runnable without a re-seed. |
| `suc` | `tests/set-selector/set-up-wizard-build-goes-on-with-the-tab-closed.spec.ts` (NEO-940, per-attempt, single token `suc<token>`) — under the REAL `Baseball` › 2024 › `Topps` (the cards link catalogue players, as `sua`'s do), an empty `Insert` type and then a `Base` type made by hand, no marketplace id anywhere beneath it. The set's checklist is pasted in the Set Up wizard (`BASE CARDS`: `1` Gunnar Henderson, `2` Colt Keith; `STARS`: `SC-1` Gunnar Henderson, `SC-2` Colt Keith; each `No Team`; the seed holds each name once, read only) and KEPT; Map Base links `BASE CARDS`; Reconcile inserts makes the insert `Stars` from `STARS`; Build it fills the empty Total Cards (2 on the set, the Base and Stars) and makes the run's two jobs, which the server builds with the tab CLOSED, COMMITTING the four cards. All four cards are DELETED at the end so no catalogue player keeps a card here; the set, its rows, their Total Cards, its checklist and its finished run stand (per attempt, read by no other spec). Re-runnable without a re-seed. |
| `msu` | `tests/admin/mcp-set-up-fetches-and-builds-a-set-over-the-remote-endpoint.spec.ts` (NEO-940, per-attempt, single token `msu<token>`) — made as `suc`'s is: under the REAL `Baseball` › 2024 › `Topps`, an empty `Insert` type and then a `Base` type made by hand, no marketplace id anywhere beneath it. The checklist is pasted in the Set Up wizard (`BASE CARDS`: `1` Gunnar Henderson, `2` Colt Keith; `STARS`: `SC-1` Gunnar Henderson, `SC-2` Colt Keith; NEO-1107: `STARS GOLD`: `SC-1` Gunnar Henderson, `SC-3` Aaron Judge; each `No Team`; the seed holds each name once, read only) and KEPT; Map Base links `BASE CARDS`; Reconcile inserts makes the inserts `Stars` and `Stars Gold`, and Group Parallels saves Stars Gold under Stars; the wizard stops at Attributes and the remote MCP endpoint's `set_fetch` and `set_build` (an admin API key, made and revoked on Profile) fetch again and build the run's three jobs with no wizard tab open, COMMITTING the six cards and filling the empty Total Cards. NEO-1048: Base `2` is then deleted by hand, the insert `Stars Red` is added through "+ Custom" and put under `Stars` (`set_group_save`), and a second `set_build` builds that row alone (two cards copied from `Stars`). All eight cards are DELETED by the end so no catalogue player keeps a card here; the set, its rows, their Total Cards, its checklist and its finished run stand (per attempt, read by no other spec). Re-runnable without a re-seed. |
| `mst` | `tests/admin/mcp-set-setup-from-checklist-text-to-build.spec.ts` (NEO-941, per-attempt, single token `mst<token>`) — under the REAL `Baseball` › 2024 › `Topps` (the cards link catalogue players, as `msu`'s do), an empty `Insert` type and then a `Base` type made by hand and a `Parallels` type added over the remote MCP endpoint (`set_variant_type_add`, NEO-997), no marketplace id anywhere beneath it. The checklist is pasted over the same endpoint (`set_checklist_import`, text in two pieces of whole sections, `first` then `last`, an admin API key made and revoked on Profile) and KEPT: `BASE CARDS` and `BASE CARDS RED` (`1` Gunnar Henderson, `2` Colt Keith), `STARS`, `STARS GOLD` and `STARS RED` (`SC-1` Gunnar Henderson, `SC-2` Colt Keith) and `ICONS` (`IC-1` Gunnar Henderson), each `No Team` (the seed holds each name once, read only). Over the MCP: Map Base links `BASE CARDS`; Reconcile makes the inserts `Stars`, `Stars Gold`, `Stars Red` and `Icons` and the Base parallel `Base Cards Red`; Group Parallels puts `Stars Gold` (suggested) and `Icons` (by hand) under `Stars` and leaves `Stars Red` top-level (its suggestion dropped); Attributes sets the whole set's Set name in titles (`msn<token>`) and team (the catalogue's Baltimore Orioles, read only) and its leagues (the catalogue's `NCAA`, read only, in place of the sport's own; NEO-1057), `Stars`' autograph format On Card (carried to its parallels) and its Relic trait; `set_build` COMMITS eleven cards (Icons, a parallel of Stars with a section of its own, gets that section's one, NEO-1107). All eleven are DELETED at the end so no catalogue player keeps a card here; the set, its rows, their attributes, its checklist and its finished run stand (per attempt, read by no other spec). Re-runnable without a re-seed. |
| `sag` | `tests/set-selector/set-up-wizard-attributes-grid-folds-sorts-and-carries-autograph-format.spec.ts` (NEO-681, per-attempt, single tokens `sag…<token>`) — ONE hand-made set `sag<token>` under `E2E Test Sport <w>` › 2026 › `Topps` (drillToCustomSet), no marketplace id anywhere beneath it. Under `Insert`: five inserts made as `sagzebra<token>`, `Sagmango<token>`, `sagapple<token>`, `saggold<token>`, `sagred<token>`, then `saggold<token>` and `sagred<token>` moved under `sagzebra<token>` with Group Parallels; under `Parallel`: one Base parallel `sagblue<token>`; then a `Base` type. The wizard's Attributes step sets `On Card` on `sagzebra<token>` (carried to its two parallels) and clears it again. No cards; nothing built or deleted; the set and its rows stand (per attempt, read by no other spec). Re-runnable without a re-seed. |
| `sut` | `tests/set-selector/set-up-wizard-tidy-up-all-walks-both-tidy-rows-in-one-dialog.spec.ts` (NEO-681, NEO-811, per-attempt, single tokens `sut<token>`, `Sutbase<token>`, `Sutrookie<token>`, `Sc<token>`, `Sutclub<token>`) — first, in Player Management, the player `Pat Sc<token>` is added by hand in `E2E Test Sport <w>` and the team `Sutclub<token>` is made in his career editor with NO stint. Then ONE hand-made set `sut<token>` under `E2E Test Sport <w>` › 2026 › `Topps`, made and built by `support/set-up-wizard.ts` `buildTwoTidyRowsInSetUp`: an empty `Insert` type, then a `Base` type, no marketplace id anywhere beneath it. The set's checklist is pasted in the Set Up wizard (`BASE CARDS`: `1` Ada Sutbase<token>, `2` Bo Sutbase<token>, `3` Pat Sc<token> - Sutclub<token>; `STARS`: `RS-1` Cy Sutrookie<token>, `RS-2` Di Sutrookie<token>, `RS-3` Pat Sc<token> - Sutclub<token>; no team on the other lines) and KEPT; Map Base links `BASE CARDS`; Reconcile inserts makes the insert `Stars` from `STARS`; Build it COMMITS the six cards: four pink (an unknown player, no team) and #3 and #RS-3 blue (Pat and his club linked, a career gap), and the run's two jobs stand. Tidy Up All only Skips (writes nothing), so Pat's career stays empty. Nothing is deleted: the set, its rows, its cards, its run, Pat and his club are this attempt's alone, read by no other spec. Re-runnable without a re-seed. |
| `stc` | `tests/set-selector/set-up-wizard-tidy-up-all-carries-a-same-name-pick-to-later-cards-and-groups.spec.ts` (NEO-862, per-attempt, single tokens `stc<token>`, `Sy<token>`, `Stn<token>`, `Sto<token>`, `Stbase<token>`, `Ststar<token>`) — first, in Player Management, three players `Sy<token> Cam` (b. 1990, 1991 and 1992) are added by hand in `E2E Test Sport <w>` and the teams `Stn<token>` and `Sto<token>` are made in b. 1990's career editor; stints: b. 1990 `Stn` 2026; b. 1991 `Stn` 2026 and `Sto` 2010-2012; b. 1992 none. Then ONE hand-made set `stc<token>` under `E2E Test Sport <w>` › 2026 › `Topps`, made and built by `support/set-up-wizard.ts` `buildTwoTidyRowsInSetUp`: an empty `Insert` type, then a `Base` type, no marketplace id anywhere beneath it. The set's checklist is pasted in the Set Up wizard (`BASE CARDS`: `1` and `2` Sy<token> Cam - Stn<token>, `3` Ada Stbase<token>; `STARS`: `RS-1` Sy<token> Cam - Stn<token>, `RS-2` Sy<token> Cam - Sto<token>, `RS-3` Bo Ststar<token>; no team on `3` and `RS-3`) and KEPT; Build it COMMITS the six pink cards. Tidy Up All links #1 to b. 1990 by hand, and #2 and #RS-1 follow. Nothing is deleted: the set, its rows, its cards, its run, the players and the teams are this attempt's alone, read by no other spec. Re-runnable without a re-seed. |
| `sbt` | `tests/set-selector/set-builder-tidy-up-all-opens-the-run-over-the-set-once-the-build-is-done.spec.ts` (NEO-739, per-attempt, single tokens `sbt<token>`, `Sbtbase<token>`, `Sbtrookiestar<token>`) — ONE hand-made set `sbt<token>` under `E2E Test Sport <w>` › 2026 › `Topps`, made and built by `support/set-up-wizard.ts` `buildTwoTidyRowsInSetUp` (empty `Insert` type, then `Base`; `BASE CARDS`: `1` Ada Sbtbase<token>, `2` Bo Sbtbase<token>; `ROOKIE STARS`: `RS-1` Cy Sbtrookiestar<token>, `RS-2` Di Sbtrookiestar<token>; no team on any line; Reconcile inserts makes `Rookie Stars`; Build it COMMITS the four pink cards), no marketplace id anywhere beneath it. The spec then leaves the wizard for the Set Builder's set row and opens Tidy Up All there: the first run only Skips (writes nothing), the second creates the four players and answers "No team on this card" on each, the cards' only two pink tiles (a long name is no pink sticker caption, NEO-863). Nothing is deleted: the set, its rows, its cards and its run are this attempt's alone, read by no other spec. Re-runnable without a re-seed. |
| `sks` | `tests/set-selector/set-up-wizard-build-skip-sets-a-failed-row-aside-and-done-unlocks.spec.ts` (NEO-681, per-attempt, single tokens `sks<token>`, `skshost<token>`, `sksgold<token>`, `sksred<token>`) — ONE hand-made set `sks<token>` under the REAL `Baseball` › 2024 › `Topps` (its one card links a catalogue player), no marketplace id anywhere beneath it. Under `Insert`: `skshost<token>` (NO checklist section), with `sksgold<token>` and `sksred<token>` moved under it with Group Parallels; then a `Base` type. The set's checklist is pasted in the Set Up wizard (`BASE CARDS`: `1` Gunnar Henderson, `No Team`; the seed holds the name once, read only) and KEPT. Build it COMMITS the one Base card, builds the host EMPTY (0 cards), and both sub-variants FAIL (their source has no cards); both are SKIPPED, so the run's four jobs stand (two built, two skipped). The Base card is DELETED at the end so no catalogue player keeps a card here; the set, its rows, its checklist and its run stand (per attempt, read by no other spec). Re-runnable without a re-seed. |
| `sgc` | `tests/set-selector/set-up-wizard-group-parallels-shows-each-rows-card-count.spec.ts` (NEO-724, NEO-854, per-attempt, single tokens `sgc<token>`, `sgchand<token>`, `Sgcbase<token>`, and `Sgc<prefix><token>` per insert section, e.g. `Sgcgs<token>`) — ONE hand-made set `sgc<token>` under `E2E Test Sport <w>` › 2026 › `Topps` (drillToCustomSet), with TWO hand-made inserts `sgchand<token>` and `sgchand<token> Gold` under `Insert` (no checklist section) and then a `Base` type; no marketplace id anywhere beneath it. The set's checklist is pasted in the Set Up wizard (`BASE CARDS`: 1 card; `GLOW STARS` 2; `ANGRY RUNS` 2; `ANGRY RUNS AUTOGRAPHS` 1; `STADIUM CREDENTIALS` 3; `STADIUM CREDENTIALS AUTOGRAPHS` 2; `STADIUM CREDENTIALS AUTOGRAPHS BLACK FOIL` 2; `NEON NIGHTS` 2; minted players, no team) and KEPT. Map Base links `BASE CARDS`; Reconcile inserts makes each insert section its own set, and a second tab links `NEON NIGHTS` to the Black Foil insert (its count changes under a suggestion, so that save groups nothing), then unlinks it, and the suggestion is saved: Black Foil ends as a parallel of `Stadium Credentials Autographs`. Nothing is built and nothing is deleted: the set, its rows, its checklist and its run are this attempt's alone, read by no other spec. Re-runnable without a re-seed. |
| `lsy` | `tests/set-selector/league-split-season-and-high-school-level-shape-card-titles.spec.ts` (NEO-1099, per-attempt, single token: `lsy<token>` padded with `x` to 15, so the title arithmetic is exact) — under `E2E Test Sport <w>` › 2026 › `Topps` (drillToCustom, no marketplace id), `Insert` › `Base`, THREE hand-added cards `1` (`Ace`, no team), `2` (a slice of `Longshot`, renamed three letters shorter) and `3` (`Homecoming Senior Night`, renamed `Captain`). The set's League list holds the attempt's own league `Ly<token>s`, which the spec flags split-season through `seedMlbFields`; never the NBA or NHL rows, which every shard reads. `Lh<token>s` is a second league of its own, made with Level Other and saved as High School in its edit panel. Nothing is deleted: the set, its cards, both leagues and the two teams stand (per attempt, read by no other spec). |
| `tco` | `tests/set-selector/card-title-crowded-gives-up-the-team-then-the-first-name-before-auto.spec.ts` (NEO-1099, per-attempt, single token: `tco<token>` padded with `x` to 15, so the title arithmetic is exact) — under `E2E Test Sport <w>` › 2026 › `Topps` (drillToCustomSet, no marketplace id), `Insert` › `Gridiron Glimmer` with hand-added cards `6`, `8-202600000008` and `5`, and `Insert` › `Rookie Horizon Signatures` with `2` and `3`. Two players (`T.J. Q<token> III`, `Bartholomew R<token>`) and one team (`K<token>`) are minted in the add-card form; the custom sport has no Wikidata sport, so nothing is looked up. Nothing is deleted: all of it stands (per attempt, read by no other spec). |
| `twr` | `tests/set-selector/card-title-words-said-once-label-free-and-held-back-until-they-fit.spec.ts` (NEO-1099, per-attempt: `twr<token>` padded with `x` to 15, then ` Vault`) — under `E2E Test Sport <w>` › 2026 › `Historic Autographs`, a maker row this spec makes by hand under the worker's custom sport and reuses on later runs (drillToCustom, no marketplace id), `Insert` › `Vault` with hand-added cards `1` and `5` and `Insert` › `Best of 2026 Autographs` with `4`. No player, no team. Nothing is deleted: the set and its cards stand (per attempt, read by no other spec). |
| `lgm` | `tests/set-selector/set-league-multi-select-and-card-league.spec.ts` (NEO-569, per-attempt, single token `lgm<token>`) — under the REAL `Baseball` › 2024 › `Topps` (the set must be born with Baseball's league, so not a custom sport), `Insert` › `Base`, ONE hand-added card `569-<attempt>` (card name `LeagueCard<token>`) with two minted teams `LGN<token>` (league NCAA) and `LGB<token>` (league Major League Baseball), both in EXISTING catalogue leagues (the spec creates no league). The set row's League list gets NCAA added and removed again; the card's league follows its team, then a hand pick (KBO League) sticks across a reload. The card is DELETED at the end, and by a failure hook on a red run; the set, its rows and the two teams stand (per attempt, read by no other spec; there is no delete-team or delete-set). It replaces `sport-level-league-autopopulates` (League is no longer a Sport-row feature). |
| `sln`, `slb` | `tests/set-selector/tidy-up-same-name-teams-in-two-leagues-links-the-sets-league.spec.ts` (NEO-991, per-attempt, single tokens) — TWO sets, `sln<token>` and `slb<token>`, under the REAL `Baseball` › 2024 › `Topps` (the catalogue's leagues live in Baseball, so not a custom sport), each with `Insert` › `Base` and no marketplace id. `sln`'s League list is NCAA only (NCAA added, Major League Baseball removed), `slb`'s is both. Each Base gets ONE card, `1`, from a pasted one-row publisher's checklist (checklist-only Sync) naming the catalogue's Shohei Ohtani and printing the team `Loc<token> Slt<token>`, which is two teams (see `Slt` under Team names). His career is READ ONLY: each card's blue Career check is Skipped, so no stint is written. Creates no league and no player, so it re-runs on one seed. Nothing is deleted; the sets, their rows and the teams stand |
| `cdr-` | `tests/collection/card-collectors-own-cannot-be-deleted.spec.ts` (NEO-358, per-attempt: `cdr-<worker>-<attempt>`) — under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, ONE hand-added card `361-<attempt>` (card name `Held<token>`, no player, no marketplace id anywhere beneath it). The worker's own account marks it Have through `/collection`, the set builder's Del → Confirm is REFUSED (the collector guard), then the copy is removed and the same delete goes through: the card is DELETED at the end, the set and its rows stand. The same set also proves the collector's catalog hides a known-empty level: absent from `/collection` > Checklists > Sets before the card, offered with it, absent again after the delete. **Never aim a collector's copy at a card of a shared set** with this check: were the guard to break, the delete would take the card. Per-attempt so the card and its copy are this run's alone. |
| `crqa-` | `tests/collection/card-request-approve-moves-copy.spec.ts` (NEO-361, per-attempt: `crqa-<worker>-<attempt>`) — under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, one hand-added card `1<token>` (so the collector's catalog offers the set) and the card the admin's "Add and approve" adds, `9<token>` (title `Asked<token>`, no player, no marketplace id anywhere beneath it). The worker's own account requests `9<token>` (NEO-431: with a front and a back photo, stored as the request's own Convex files, the account's rows only) and files a copy; the approval moves that copy onto the new card; the copy is removed at the end. The set and both cards stand. |
| `crqd-` | `tests/collection/card-request-decline-stays-private.spec.ts` (NEO-361, per-attempt: `crqd-<worker>-<attempt>`) — under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, one hand-added card `1<token>` so the collector's catalog offers the set. The requested card (`8<token>` in a typed checklist `Foil<token>`) is DECLINED, so nothing is ever added to the set; the request, its private card and copy are removed by the spec. |
| `crqf` | `tests/collection/set-request-filing-held-for-a-common-price.spec.ts` (NEO-844, per-attempt, single token `crqf<token>`) — under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base` and `Insert` › `Gold`, ONE hand-added card `41` in each (card names `Boxed<token>`, `Loose<token>`; no player, no marketplace id anywhere beneath it). The same number in both on purpose: the worker's own account requests the set by name and files two private cards numbered `41` from it, the admin approves the request as this set, and neither card matches on its own. The collector then files both by hand (one held for `Base`'s common price), and the spec removes the one copy and clears that price at the end. The set and both cards stand. |
| `cps` | `tests/collection/catalog-photo-suggest-approve-decline.spec.ts` (NEO-381, per-attempt, single token `cps<token>`; PR preview only: needs the PR's `size=catalog` preprocess) — under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, TWO hand-added cards (no player, no marketplace id anywhere beneath them): `1` (`Sug<token>`), whose collector-suggested front is APPROVED as its stock photo, and `2` (`Dec<token>`), whose suggestion is DECLINED (its files deleted). The worker's own account owns a copy of each (with a front photo, card 1 up for trade, under its public name), makes the photo requests (card 2's first is WITHDRAWN and suggested again; card 1 is suggested a second time and that one DECLINED, its live stock photo untouched) and removes both copies at the end. The set, both cards and card 1's stock photo stand, per attempt. |
| `crqs` | `tests/collection/card-request-approve-as-stock-photo.spec.ts` (NEO-381, per-attempt, single token `crqs<token>`; PR preview only: needs the PR's `size=catalog` preprocess) — under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, one hand-added card `1<token>` (so the collector's catalog offers the set) and the card the admin's "Add and approve" adds, `9<token>` (title `Asked<token>`, no player, no marketplace id anywhere beneath it), approved with "Also use as the stock photo" ticked, so the request's front photo becomes its STOCK PHOTO. The worker's own account requests `9<token>` with a front photo (a Convex file the render takes over), files a copy, flags it up for trade under its public name, moves it into a per-attempt binder `Stk<token>` shared publicly, and removes the copy and DELETES the binder at the end. The set, both cards and card `9<token>`'s stock photo stand, per attempt. |
| `cnote-` | `tests/set-selector/card-notes.spec.ts` (NEO-367, per-attempt: `cnote-<worker key>-<attempt>`) — under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, ONE hand-added card `367-<attempt>` (card name `Noted<token>`, no player, no marketplace id anywhere beneath it) carrying a Notes value set in quick add and edited in the drawer, read on the collector's card detail, then cleared in the drawer and confirmed gone there. Nobody owns a copy; the card is DELETED at the end, the set and its rows stand. |
| `intk-` | `tests/collection/add-cards-from-photos-real-scans.spec.ts` (NEO-382, per-attempt: `intk-<worker>-<attempt>`) — under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, FOUR hand-added cards with real player names (the input under test, scoped by the per-attempt set): `160` Darren McFadden, `315` Dwayne Bowe, `47` Le'Veon Bell, `174` Antonio Brown (no player links, no marketplace id anywhere beneath it). The flow uploads real 2014 Score scans into an intake run, saves one copy each of #160 and #47 and two of #315 (its two scans are one tile, saved as one line of two, NEO-1073) into Main, each line with one pair of scans as photos, then REMOVES those lines through the checklist drawer. The set and its four cards stand. |
| `stkb` | `tests/collection/inventory-price-stickers-batch.spec.ts` (NEO-831, per-attempt: `stkb<ATTEMPT_TOKEN>`) — under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, SIX hand-added cards (no marketplace id anywhere beneath it; only `5` has player links): `1` Ace, `2` Bolt, `3` Cove, `4-WAVELENGTH-MATERIAL` `Captionoverlong<token>` (a 21-character number, which no fallback caption fits, and one long token for a name, so its catalog sticker caption is over 20, NEO-863), `NNO` Dart (print run 200, its copy serial number 146/200, NEO-929) and `5`, linked to the catalogue's George Brett and Jackie Robinson (read only) and born signed: the insert's Autographed is set to Sticker after the other five are added, so its caption is the shortened "Base #5 Dual AU" (NEO-1056). The flow gives the worker a public username, makes a minted box `Stb<token>`, boxes the cards with per-copy prices, sets and then removes a sticker caption override on `1`, prints price stickers (card panel and checklist), then pulls every copy (quantity 0) and DELETES the box. The user's 25¢ common price for this attempt's set (`variantCommonPrices`, NEO-844) stands with the set and its six cards. |
| `intkp-` | `tests/collection/add-cards-box-run-per-card-price.spec.ts` (NEO-481, per-attempt: `intkp-<ATTEMPT_TOKEN>`) — under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, THREE hand-added cards with real player names (what the scans read, scoped by the per-attempt set): `160` Darren McFadden, `315` Dwayne Bowe, `174` Le'Veon Bell (no player links, no marketplace id anywhere beneath it). The flow makes a minted box that lists nowhere and runs the six 2014 Score scans of those cards into it with no common price for the set (NEO-975), saves one card at its own tile price and one at the Default Price for Run, is refused on the third until the set's 25¢ common price is picked in the run's Common Prices (changed to $0.35 there and back), saves it at that, scans #160 twice more (NEO-1073: the first raises its $2.00 line to two copies, the second is a line of its own at $3.00), reads each line's price in the drawer, then REMOVES the four lines, closes the run and DELETES the box. The user's common price for this attempt's set (`variantCommonPrices`) stands with the set and its three cards. |
| `intkr-` | `tests/collection/add-cards-recrop-scan-rereads.spec.ts` (NEO-481, per-attempt: `intkr-<ATTEMPT_TOKEN>`) — under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, ONE hand-added card `160` Darren McFadden (a real name on purpose, scoped by the set; no player link, no marketplace id anywhere beneath it). The flow runs the card's two 2014 Score scans into Main, crops the front by hand on its original in the photo viewer (a new scan version, read again), saves the card, edits the saved copy's photo once more from its Saved tile, then REMOVES the copy and closes the run. The set and its card stand. |
| `intkc-` | `tests/collection/add-cards-crop-by-hand-rescues-failed-photo.spec.ts` (NEO-481, per-attempt: `intkc-<ATTEMPT_TOKEN>`) — under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, ONE hand-added card `160` Darren McFadden (a real name on purpose, scoped by the set; no player link, no marketplace id anywhere beneath it). The flow runs the card's two 2014 Score scans into Main, fails the front through `/testing/fail-placeholder-entry` (the account's own photo only), crops it by hand on its original in the photo viewer (read again, paired, matched), then closes the run. It saves no copy. The set and its card stand. |
| `intkd` | `tests/collection/add-cards-same-card-twice-raises-the-count.spec.ts` (NEO-1073, per-attempt, single token `intkd<ATTEMPT_TOKEN>`) — under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, THREE hand-added cards with real player names (what the scans read, scoped by the per-attempt set): `174` Le'Veon Bell, `315` Dwayne Bowe, `160` Darren McFadden (no player links, no marketplace id anywhere beneath it). The flow runs 2014 Score scans into Main: Bell's pair twice (one line, raised from 1 to 2) and both Bowe scans (split with "Different Cards" into two lines of 1), McFadden's pair scanned between them and set aside unsaved, then closes the run and REMOVES the three lines through the checklist drawer. The set and its three cards stand. |
| `intko` | `tests/collection/add-cards-numbered-card-twice-asks.spec.ts` (NEO-1073, per-attempt, single tokens `intko<ATTEMPT_TOKEN>`, `Onefit<ATTEMPT_TOKEN>`) — under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, ONE hand-added card `160` Darren McFadden with a print run of 1 (a real name on purpose: what the scans read, scoped by the per-attempt set; no player link, no marketplace id anywhere beneath it). The flow makes one smart binder whose rule is this set, runs the card's two 2014 Score scans into Main twice, sets the second scan aside, brings it back, answers "Second copy" and saves both, then closes the run, REMOVES both copies through the checklist drawer and DELETES the binder. The set and its card stand. |
| `intks` | `tests/collection/add-cards-files-into-smart-binder.spec.ts` (NEO-925, per-attempt, single tokens `intks<ATTEMPT_TOKEN>`, `Fitsa<ATTEMPT_TOKEN>`, `Fitsb<ATTEMPT_TOKEN>`, `Fitbox<ATTEMPT_TOKEN>`) — under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, TWO hand-added cards with real player names (what the scans read, scoped by the per-attempt set): `160` Darren McFadden, `315` Dwayne Bowe (no player links, no marketplace id anywhere beneath it). The flow makes two smart binders whose rule is this set and a minted box that lists nowhere, runs eight 2014 Score scans (McFadden, Bowe, the Bowe re-scan, and a Bell the set does not hold, set aside and never saved) into the box with no common price set, splits Bowe's one tile with "Different Cards" (NEO-1073), files Bowe into the first binder and McFadden, three copies, into the second through their Fits buttons (NEO-974: one in the binder, the other two in the box; NEO-975: on his own $1.50), picks the set's 25¢ common price, saves the Bowe re-scan into the box, then REMOVES all five copies, closes the run, DELETES both binders and the box. The user's common price for this attempt's set stands with the set and its two cards. |
| `sbp`, `sbq` | `tests/collection/smart-binder-parallels-and-copies.spec.ts` (NEO-925, per-attempt, single tokens `sbp<ATTEMPT_TOKEN>`, `sbq<ATTEMPT_TOKEN>`, `Wave<ATTEMPT_TOKEN>`, `Wall<ATTEMPT_TOKEN>`, `Sbq<ATTEMPT_TOKEN>`) — under the REAL `Baseball` › 2024 › `Topps`; `Parallel` › `Wave<token>` (a parallel by its type's title, NEO-334; no Base), THREE hand-added cards `1` `Ann Sbp<token>`, `2` `Bob Sbp<token>`, `3` `Cal Sbp<token>` (card names only: no player links, no marketplace id anywhere beneath them). The collector gives `Wave<token>` a 25¢ common price, boxes ONE copy of `#1` into Unsorted (the could-fit card on the Inventory side that the 2024 Topps Chrome entry above describes; it is the boxed parallel card, so no Topps Chrome parallel is ever collected) and types it back to 0 at the end. Its second set, `sbq<token>`, sits under `E2E Test Sport <worker>` › 2026 › `Topps` (drillToCustomSet, a set row only: nothing is added above set level), `Insert` › `Base`, no marketplace id anywhere beneath it: 350 cards from a pasted checklist (`1`..`350`, every row the one minted name `Big Sbq<token>`, `No Team`), saved by a checklist-only Sync; the Tidy Up walk that opens for the name is closed with Save for later, so the 350 cards stay pink and no player is created (the custom sport makes no lookup). Both sets go into the smart binder's rule (sbp, then 2024 Topps Chrome, then sbq) so its need is under the 900 slots the binder draws while parallels are off and past them once they are on, on every run. Both sets, their cards and the common price stand (per attempt, read by no other spec). Re-runnable without a re-seed. |
| `cvr` | `tests/collection/change-version-moves-a-saved-copy.spec.ts`, `change-version-joins-a-matching-line-by-keyboard.spec.ts` and `change-version-boxed-copy-held-for-a-common-price.spec.ts` (NEO-946, each its own per-attempt set, single tokens `cvr<ATTEMPT_TOKEN>`, `Wave<ATTEMPT_TOKEN>`, `Cvr<ATTEMPT_TOKEN>`; made by `makeTwoVersionSet` in `support/change-version.ts`) — under the REAL `Baseball` › 2024 › `Topps`; `Base` (a hand-made type of that title) and `Parallel` › `Wave<token>`, ONE hand-added card `7` in each under the same card name `Ann Cvr<token>` (no player links, no marketplace id anywhere beneath it). The collector's copy of the Base card is moved to the parallel and removed. A set of their own because no spec may collect a card of a 2024 Topps Chrome parallel (see "2024 Topps Chrome › Parallel — the base-parallel build"). The sets, their cards and the price spec's two 25¢ common prices stand (per attempt, read by no other spec). Re-runnable without a re-seed. |
| `swm` | `tests/collection/add-cards-set-change-asks-about-matches.spec.ts` (NEO-795, per-attempt, single token `swm<ATTEMPT_TOKEN>`) — under the REAL `Baseball` › 2024 › `Topps`; `Insert` › TWO inserts, `Alpha<ATTEMPT_TOKEN>` with hand-added `160` Darren McFadden and `315` Dwayne Bowe, and `Bravo<ATTEMPT_TOKEN>` with the same two players as `161` and `316` (real player names on purpose, what the scans read, scoped by the per-attempt set; no player links, no marketplace id anywhere beneath it). The flow runs the four 2014 Score scans of those cards into Main on Alpha, changes the run's set (Cancel, Escape, Match them again, Keep my matches), saves one copy each of Bravo's #316 and #161, then REMOVES both copies and closes the run. The set, its two inserts and four cards stand. |
| `emp-` | `tests/collection/add-cards-empty-set-holds-photos.spec.ts` (NEO-452, per-attempt: `emp-<worker>-<attempt>`) — under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, ONE hand-added card with a minted name that the spec adds so the collector's picker offers the set (the picker hides a set with no card), picks the set on Add cards in a second tab, and then DELETES from the set builder, so the set ends with no card. No marketplace id anywhere beneath it. It writes no run, no player and no team; the set and its empty Base row stand, per attempt |
| `hres-` | `tests/collection/add-cards-zip-over-50mp-photos-process.spec.ts` (NEO-446, per-attempt: `hres-<worker key>-<attempt>`) — under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, ONE hand-added card `315` Dwayne Bowe (the card the zip's 50 MP photos show; a real name on purpose, scoped by the per-attempt set; no player link, no marketplace id anywhere beneath it). The flow uploads a zip of two 50 MP photos into an intake run and reads the pair into the lanes; it SAVES nothing. The set, its card and the unsaved run stand. |
| `zstk` | `tests/collection/add-cards-zip-box-run-print-all-stickers.spec.ts` (NEO-1106, per-attempt, single tokens `zstk<ATTEMPT_TOKEN>`, `Zipbox<ATTEMPT_TOKEN>`) — under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, ONE hand-added card `315` Dwayne Bowe (the card in `bowe-50mp.zip`; a real name on purpose, scoped by the per-attempt set; no player link, no marketplace id anywhere beneath it). The flow makes a minted box that lists nowhere, runs the zip into it, saves the card at $2.00, opens "Print all stickers" and cancels it, then REMOVES the copy and DELETES the box. No common price is set. The set, its card and the finished run stand. |
| `PhotoFixture-` | `tests/collection/add-cards-saved-photos-failed.spec.ts` (NEO-427, seeded: `/testing/seed-placeholder-run?savedPhotoFailure=scanGone\|unusable\|error`, per-seed `PhotoFixture-<8hex>`) — under the REAL `Baseball` › 2024 › `Topps`, a hand-made set with a `Base` variant and one card `#1 Testcard`; the seed also makes a box `PhotoFixture-<8hex>` that lists nowhere, one quantity-1 copy in it with no photo, and an intake run with one SAVED pair in the named photo state. The spec writes nothing else (Try again and Add a photo only open the card's form); the seeded rows stand until the global reset. |
| `nlg` | `tests/dashboard/real-sync-held-no-league-reported-from-card-panel.spec.ts` (NEO-592, per-attempt, single token `nlg<token>`) — **sole writer**, and the only spec whose sync report hangs on it. Under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, ONE hand-added card `569<token>` (card name `Held<token>`, no player, no marketplace id anywhere beneath it). The worker's own account boxes one copy of it, seeds a held-for-no-league eBay record on its variant (`/testing/seed-dashboard?syncHeld=noLeague`; the seed hangs the hold on the copy's variant), reports it from the card's panel, opens its thread at /requests from "Open request" (NEO-720) and withdraws the report there through the confirm; the copy is removed (confirmed by the server) and the box deleted. **Why a set of its own:** an admin's close (`requests.crewClose`) settles every open report on the same variant and platform, whoever sent it, and every test account is an admin, so a report on a shared variant can be closed by another worker's spec mid-run (it was, by `real-sync-report-to-crew` on the seed's Topps Chrome Base). A per-attempt variant is a report group no other spec, worker or attempt can reach. The set, its rows and its card stand after the run (no spec reads them). |
| `rtc` | `tests/dashboard/real-sync-report-to-crew.spec.ts` (NEO-720, per-attempt, single token `rtc<token>`) — **sole writer**, and the only spec whose request hangs on it. Under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, ONE hand-added card `536<token>` (card name `Held<token>`, no marketplace id anywhere beneath it). The worker's own account boxes one copy of it, seeds a BuySportsCards set held for a shared link on its variant (`/testing/seed-dashboard?syncHeld=sharedLink`), reports it, answers it as the crew (reply, Mark fixed), finishes the seeded sync held and then clean (`/testing/seed-dashboard?syncFinish=held|clean`), reopens it with a reply and closes it; the copy is removed (confirmed by the server) and the box deleted. **Why a set of its own:** an admin's close settles every open report on the same variant and platform, whoever sent it (see `nlg`). The set, its rows and its card stand after the run (no spec reads them). |
| `nlt` | `tests/dashboard/real-sync-no-league-fixed-in-thread.spec.ts` (NEO-720, per-attempt, single token `nlt<token>`) — **sole writer**, and the only spec whose request hangs on it. Under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, ONE card `NL1` that links the catalogue's **George Brett** (only READ) and a minted team `NLT<token>` made with NO league (no marketplace id anywhere beneath it), so the card has no league and a REAL sync on the worker's own fake eBay seller holds it back `noLeague`. The worker's own account mints a box `Nlt<token>`, connects eBay, sets a common price, boxes one copy with a photo, syncs, reports the set from the dashboard; as the crew (a second tab) it picks **Major League Baseball** for the card in its set-builder panel (the card's own league; nothing written to leagues) and marks the report fixed; the thread's Sync then lists the card. The copy, the price and the box are removed and eBay disconnected by the flow; the request stays closed (fixed). **Why a set of its own:** an admin's close settles every open report on the same variant and platform (see `nlg`). The set, its rows, its card and the team stand after the run (no spec reads them). |
| `sse` | `tests/collection/inventory-sync-status-errors-report-and-panel.spec.ts` (NEO-759, per-attempt, single token `sse<token>`) — **sole writer**, and the only spec whose sync report hangs on it. Under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, ONE hand-added card `759<token>` (card name `Sse<token>`, no player, no marketplace id anywhere beneath it). The worker's own account boxes one copy of it (box `SyncErr<token>`), seeds a queued card and a set held for no price on its variant, then the same set held for a rejected card (`/testing/seed-dashboard?syncPending=1&syncHeld=noPrice`, then `?syncHeld=rejected`; the seed hangs on the copy's variant), reads them on Inventory's Sync status tab, opens the card's panel from the error and reports the set from the tab; the report is withdrawn from the dashboard's "With our crew", the seeds cleared, the copy removed (confirmed by the server) and the box deleted. **Why a set of its own:** an admin's close settles every open report on the same variant and platform (see `nlg`). The set, its rows and its card stand after the run (no spec reads them). |
| `fsr` | `tests/dashboard/real-sync-failed-set-report.spec.ts` (NEO-720, per-attempt, single token `fsr<token>`) — **sole writer**, and the only spec whose request hangs on it. Under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, ONE hand-added card `720<token>` (card name `Stuck<token>`, no marketplace id anywhere beneath it). The worker's own account boxes one copy of it, seeds a failed sync on its variant (`/testing/seed-dashboard?syncError=1`), reports the BuySportsCards set with its failure sentence, marks it fixed as the crew and finishes the seeded sync clean (`/testing/seed-dashboard?syncFinish=clean`); the copy is removed (confirmed by the server) and the box deleted. **Why a set of its own:** as `rtc`. The set, its rows and its card stand after the run (no spec reads them). |
| `nab` | `tests/dashboard/real-sync-report-to-crew-not-a-bug.spec.ts` (NEO-720, per-attempt, single token `nab<token>`) — **sole writer**, and the only spec whose request hangs on it. Under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, ONE hand-added card `535<token>` (player `Long<token>`, no marketplace id anywhere beneath it). The worker's own account boxes one copy of it, seeds a set held for a title over the listing limit on its variant (`/testing/seed-dashboard?syncHeld=titleTooLong`, every listing marketplace), reports the eBay set, closes it as the crew with Not a bug and a reason, and reads the closed thread; the seeds are cleared, the copy removed (confirmed by the server) and the box deleted. **Why a set of its own:** as `rtc`. The set, its rows and its card stand after the run (no spec reads them). |
| `cft-` | `tests/set-selector/card-features-editor-toggle.spec.ts` |
| `cna-` | `tests/set-selector/checklist-attention-badge-fix-or-check-pill-filter-and-walk-agree.spec.ts` (also `-${ATTEMPT_ID}`; NEO-645: four hand-added cards, `701-`/`702-<attempt>` teamless, `703` born linked, `704` with a 70-character team so its title is cut) |
| `twk` | `tests/set-selector/tidy-up-walk-one-card-at-a-time.spec.ts` (NEO-645, per-attempt, single token `twk<token>`) — under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, hand-made with no marketplace id. THREE hand-added cards `1`, `2`, `3` (card names `WalkA<token>`, `WalkB<token>`, `WalkC<token>`); `3` carries ONE minted team `Twk<token>` padded with `x` to 70 characters (no Location), made in the card form's New team dialog, so its title has to give the team up. The walk answers `2` "No team on this card" and marks `3` seen; `1` is skipped and stays flagged. Nothing is deleted: the set, its cards and the team stand (per attempt, read by no other spec). |
| `tdk` | `tests/set-selector/tidy-up-delete-card-takes-the-open-card-out-of-the-set-and-moves-on.spec.ts` (NEO-681, per-attempt, single token `tdk<token>`) — under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, hand-made with no marketplace id. THREE hand-added cards `1`, `2`, `3` (card names `DelA<token>`, `DelB<token>`, `DelC<token>`), all teamless (pink). The worker's own account marks `1` Have through `/collection`, so the walk's Delete card is REFUSED on it; card `2` is DELETED by the walk's Delete card (the feature under test). At the end the collector's copy of `1` is removed through the UI; the set and cards `1` and `3` stand (per attempt, read by no other spec). **Never aim this delete at a shared set's card.** |
| `tdn` | `tests/set-selector/tidy-up-drop-team-and-drop-number-when-necessary-release-cut-title-cards.spec.ts` (NEO-711, per-attempt, a single token: `tdn<token>` with the token padded to 12 characters, so the title arithmetic is exact on every runner) — under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Wide`, hand-made with no marketplace id. FOUR hand-added cards with a card name and NO player (`1`, `2`, `B<token>…` and `N<token>…`), each with a team minted in the New team dialog with no Location (`Ta`/`Tb`/`Td` padded to 24 characters, `Tc<token>`), so their stored titles lose the team, the number or both. The walk's Drop Team / Drop Number toggles write nothing; Save & next on those blue cards writes no title. Nothing is deleted: the set is the attempt's alone, read by no other spec. |
| `cnw` | `tests/set-selector/tidy-up-team-tile-other-team-links-existing-teams-to-a-teamless-card.spec.ts` (NEO-645, was `checklist-attention-walker-missing-team`; per-attempt, single token `cnw<token>`) — under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, hand-made with no marketplace id. FOUR hand-added cards `1`, `2`, `3`, `4` (card names `Cn1<token>`, `Cn2<token>`, `Cn3<token>`, `Cn4<token>`); `1` carries both minted teams (`Cnwa`, `Cnwb` below), made in the card form; the walk's Team tile links both to `2`, one to `3`, and the catalogue's `New York Yankees` (MLB, 1913–present; LINKED, read only) to `4` through "Other team…". Nothing is deleted: the set, its cards and the teams stand (per attempt, read by no other spec). |
| `ant` | `tests/set-selector/tidy-up-team-tile-add-new-team-puts-a-created-team-on-the-card.spec.ts` (NEO-709, per-attempt, single token `ant<token>`) — under the REAL `Baseball` › 2024 › `Topps`; `Insert` › `Base`, hand-made with no marketplace id. ONE hand-added card `1` (card name `Ao<token>`), answered "No team on this card" on the walk's Team tile, then given the minted team `Antn<token>t`, made in the tile's "+ Add new team" form. Nothing is deleted: the set, its card and the team stand (per attempt, read by no other spec). |
| `tuplongset` | `tests/set-selector/tidy-up-long-set-name-shortened-for-every-card-title.spec.ts` (NEO-497, NEO-645) — ONE set per attempt, `tuplongset` + `x` padding + `ATTEMPT_TOKEN`, ONE unbroken 100-character token (too long for any listing title; 200 is the set-name cap), under `E2E Test Sport <w>` › 2026 › `Topps` (drillToCustomSet). Hand-made, so no marketplace side is resolvable beneath it. Inside it, under `Insert`, `tuphost<token>` holds the parallel `tupgold<token>` (moved with Group Parallels). The insert gets three cards: `901` and `902`, each answered `No team on this card` in the Tidy Up walk, and `904`, which carries the team `Tuptm<token>` (padded with `x` to 70 characters, made in the card form's New team dialog) that no title can hold; its set name in titles is saved as `tups<token>`, then `tupb<token>` (Save and apply to all, which retitles all three); the parallel gets one card (`903`), left for later. Nothing is deleted; the set stands. |
| `onx` | `tests/set-selector/set-checklist-pdf-onyx-2026.spec.ts` (NEO-591, per-attempt, single token `onx<token>`) — ONE set per attempt under `E2E Test Sport <w>` › 2026 › `Topps` (drillToCustom up to the set), hand-made with no marketplace id. The SET's official checklist is the committed Onyx PDF (`fixtures/checklists/2026-onyx-vintage-baseball.pdf`: Base Cards 56, Player Autographs 38, Dual Autographs 2, every card NNO), uploaded and saved; the Inserts column's Reconcile saves both insert sections, which open kept (NEO-1108): `Insert` › `Dual Autographs` (no cards) and `Insert` › `Player Autographs`, whose checklist-only fetch SAVES the section's 38 cards (NEO-645: the cards save before the walk) and opens the Tidy Up walk, which is skipped to one player's card and closed with Save for later (no player or team is saved: the custom sport makes every name a new player with no lookup). The checklist is REMOVED at the end; the set, its two insert rows and `Player Autographs`' 38 cards stand (per attempt, read by no other spec). A red run leaves its own set's checklist behind, which no other spec reads. |
| `ppa` | `tests/set-selector/set-checklist-pdf-pieces-2026.spec.ts` (NEO-1131, per-attempt, single token `ppa<token>`) — ONE set per attempt under `E2E Test Sport <w>` › 2026 › `Topps` (drillToCustom up to the set), hand-made with no marketplace id. The SET's official checklist is the committed Pieces of the Past PDF (`fixtures/checklists/2026-pieces-of-the-past-historical-premium.pdf`, a Card Type column and nine Variation columns: 104 sections, 5,780 cards), uploaded, saved and REMOVED at the end. Nothing is synced or built, so no card, player or team is written; the empty set stands (per attempt, read by no other spec). A red run leaves its own set's checklist behind, which no other spec reads. |
| `npb`, `nps` | `tests/set-selector/set-checklist-pdf-npb-2026.spec.ts` (NEO-715, per-attempt, single tokens) — its OWN sport `npb<token>` › 2026 › `Topps` › ONE set `nps<token>` › `Base` (drillToCustom up to the set, then the Base type by hand), hand-made with no marketplace id. The SET's official checklist is the committed bilingual Topps Japan PDF (`fixtures/checklists/2026-topps-npb-baseball.pdf`: 10 sections, 433 cards, BASE CARDS 216), uploaded and saved; the Base is mapped to BASE CARDS in Select Base Set and its checklist-only fetch SAVES the 216 cards (NEO-645: before the walk). On the walk, card #44 (a MANAGER line) gets the team `Tokyo Yakult Swallows` and the player `Takahiro Ikeyama` made on it in the attempt's sport (the catalogue's Baseball namesake declined with "Add as new player anyway"), and "Add to career" writes his one manager stint (2026); Save for later closes the walk. A per-attempt sport, not the worker's `E2E Test Sport <w>`, because those writes would otherwise meet a re-run on the same seed. Nothing is deleted: the sport, its rows, checklist and 216 cards, the team, the player and his stint stand (per attempt, read by no other spec). Not fresh-only. |
| `tus`, `tut` | `tests/set-selector/set-checklist-pdf-topps-update-2026.spec.ts` (NEO-734, per-attempt, single tokens) — its OWN sport `tus<token>` › 2026 › `Topps` › ONE set `tut<token>` (drillToCustom up to the set), hand-made with no marketplace id. The SET's official checklist is the committed Topps PDF (`fixtures/checklists/2026-topps-update-series-baseball.pdf`: 98 sections, 3,729 cards), uploaded and saved; the Inserts column's Reconcile opens with all 98 sections kept (NEO-1108), six are put back in Pending and the other 92 saved as `Insert` rows, among them `Flagship Real One Autograph Cards`, whose checklist-only fetch SAVES the section's 56 cards (NEO-645: before the walk) and opens the Tidy Up walk, closed at once with Save for later (no player or team is saved). Three cards are then read in their drawers (#US1, #US12, #41). A per-attempt sport so these real players' names never meet another spec's rows. Nothing is deleted: the sport, its set and checklist, the 92 insert rows and the 56 cards stand (per attempt, read by no other spec). Not fresh-only. |
| `psp` | `tests/set-selector/checklist-prospect-and-place-team-cells-ask-only-the-unsettled-on-the-team-tile.spec.ts` (NEO-591 on the NEO-645 walk, per-attempt, single token `psp<token>`) — under the REAL `Baseball` › 2024 › `Topps` (the fetch settles a `Prospect (X)` team, a team printed as a place and the names against the set's sport and league (Major League Baseball, given to the set at creation), where the reference catalogue's Baseball teams and players live, so not a custom sport), `Insert` › `Base`, hand-made with no marketplace id. The leaf's official checklist is `fixtures/checklists/prospect-team-cells.csv` uploaded EDITED in memory (7 rows: `1` Gunnar Henderson `Prospect`, `2` Colt Keith `Prospect (Oklahoma Sooners)`, `3` Bobby Witt Jr. `Prospect (Dbp<token>)`, `4` J.P. Crawford `Seattle`, `5` Seiya Suzuki `New York`, `6` Matt McLain `Cincinnati Reds / Prospect (Oklahoma Sooners)`, `7` Seiya Suzuki `Chicago`). The checklist-only Sync COMMITS the seven cards and the Tidy Up walk opens on exactly four (`2`, `3`, `5`, `6`): the team `Dbp<token>` (per attempt, single token; it stays, like every minted row) is MINTED on #3's Team tile (+ New team, Create team), `New York` is answered `Not a team` on #5's and the card is SKIPPED (its preselected career team, the Chicago Cubs, is never saved), and the blue Career checks on #2, #3 and #6 are answered "Keep as is" before Save & next, because Save & next over an open Career gap writes the stint to the player (NEO-645 C8) and the catalogue players' careers are only READ (no catalogue career is written). The cards read back No Team, the catalogue's **Oklahoma Sooners** (NCAA), `Dbp<token>`, the catalogue's **Seattle Mariners**, teamless, the **Cincinnati Reds** plus the Sooners, and the **Chicago Cubs**, and are DELETED at the end. Relies on the reference catalogue holding a team named `Oklahoma Sooners`, more than one MLB team located in Seattle, New York and Chicago (Crawford's Mariners and Suzuki's Cubs stints settle two of them), and each of the six players once. The catalogue's players and teams are only READ. The set and its rows stand (per attempt, read by no other spec). |
| `clt-` | `tests/set-selector/custom-card-row-opens-panel-with-autotitle.spec.ts` |
| `cpx-` | `tests/set-selector/set-attributes-card-prefix.spec.ts` — an Insert row `CPXROW` under it carries the Card prefix under test; the flow clears the prefix before it ends. |
| `cvar-` | `tests/set-selector/variation-link-group-and-unlink.spec.ts` |
| `fp-` | `tests/set-selector/features-propagation.spec.ts` |
| `rpt-` | `tests/set-selector/set-attributes-reprint-toggle-rehydrates.spec.ts` (NEO-773) — per-worker (`rpt-<worker>`) under the REAL `Baseball` › 2024 › `Topps`, the set row ONLY (nothing beneath it, no marketplace id): its Reprint feature is flipped twice per run, so it ends where it started. Moved off the real 2024 Topps Chrome set because a set-level feature save follows down onto every row below holding the old value or none. |
| `msp-` | `tests/admin/player-sports-multi-sport-membership.spec.ts` (NEO-313) — under the REAL `Baseball` › 2024 › `Topps` (the set's sport must be Baseball: the flow gives a football player Baseball and proves a baseball card's picker finds him); `Insert` › `Base`, one card `316-<attempt>` linking this worker's real recorded Football player (`recordedNoMatchName`, NEO-413), DELETED at the end. The set and its rows stand. |
| `pmg` | `tests/admin/player-management-merge-duplicate.spec.ts` (NEO-726, per-attempt, single token `pmg<token>`) — ONE hand-made set `pmg<token>` under `E2E Test Sport <w>` › 2026 › `Topps` (drillToCustomSet), `Insert` › `Base`, no marketplace id anywhere beneath it. ONE hand-added card `726` (card name `Mrgcard<token>`) linking the attempt's duplicate player, which the spec then merges into a same-name player; the card is DELETED at the end. The set and its rows stand (per attempt, read by no other spec). Re-runnable without a re-seed. |
| `hcs` | `tests/collection/checklists-drill-offers-only-levels-with-cards.spec.ts` (NEO-364, per-attempt, single tokens) — its OWN sport `hcs<token>` (a collector's Sports column hides a sport until a card exists beneath it, so the sport must be new), year `2026`, brand `Topps` and ONE set `hcset<token>` with `Insert` › `Base`, all hand-made with no marketplace id. The flow adds ONE card `372<token>` (collector sees the sport appear), then DELETES it; the sport, year, brand, set and rows stand (a sport that has held a card cannot be deleted). It only READS the seed's 2024 Topps Chrome (no count text in the drill). One sport row per attempt joins the Sports column; no flow drills past it by position. |
| `msb-` | `tests/set-selector/move-set-to-another-brand.spec.ts` — its OWN sport `msb-sport-<worker>`, brand rows `Topps` / `Panini` under it in 2026 (hand-made, no ids), and ONE set `msb-a-<worker>` under `Topps`. The flow moves that set to `Panini` and back, so it ends where it started; `Panini` stays empty. Per-worker only (no count is asserted). **Never under `E2E Test Sport <worker>`** — it adds a brand row, see the fold note below. |
| `nbu` | `tests/collection/brand-unknown-row-never-shown-to-collector.spec.ts` (NEO-527, per-attempt, single tokens) — ONE hand-made set `nbu<token>` under the REAL `Hockey` › 1995 › **`Unknown`** (the year's brand-unknown row, picked by name in the admin Manufacturers column only after the spec has asserted it is listed, so a hand-made "Unknown" brand is never made in its place; the year-wide Sets sync that mints it is the one the 1995 wizard fixtures pay, reached through the All Brands view), with `Insert` › `Base` and ONE hand-added card `527<token>` (card name `Nbu<token>`, no player, no marketplace id anywhere beneath it). The worker's own account marks it Have in Main and reads it through Checklists (drill and search), Add cards' set pick, Request a card (opened and closed, nothing sent), Start building a set (browsed, never toggled), a per-attempt smart binder `Nbu<token>Binder` on the set (DELETED in-flow), the dashboard and the card's panel, then REMOVES the copy; the card is DELETED at the end, so the set is empty and hidden from every collector again. The set and its rows stand. Hockey 1995 because no other spec drills it in the collection and its collector brand column holds only the Unknown row's sets (the wizard fixtures commit there): the set changes no other spec's column title. It never writes under a registered 1995 set |
| `nbb`, `nbl` | the same spec (NEO-527, per-attempt, single tokens) — the MIXED brand column: `nbb<token>` under the REAL `Baseball` › 1996 › **`Topps`** and `nbl<token>` under the REAL `Baseball` › 1996 › **`Unknown`**, each with `Insert` › `Base` and ONE hand-added card (`528<token>` / `529<token>`, card names `Nbb<token>` / `Nbl<token>`, no player, no marketplace id). Both brand rows are minted by the year-wide Sets sync (Topps from NB's known-brands list), reached through the All Brands view; the spec asserts each is listed in the admin Manufacturers column before creating under it, so neither is ever hand-made. The collector only reads them (the drill, Request a card's field label); no copy is made. Both cards are DELETED at the end, so the sets are empty and hidden again; the sets and their rows stand. Baseball 1996 because no other spec drills it in the collection (its registered sets, 1996 Score and New Haven Ravens Rally Raffle, are set-builder fixtures), so the column turning "Brands and sets" breaks no other spec's brand drill. It never writes under a registered 1996 set |
| `nsf` | `tests/set-selector/column-sync-failed-shows-only-the-error.spec.ts` (NEO-450, per-attempt, single tokens) — its OWN sport `nsf<token>`, year `2026` and ONE brand `nsfb<token>`, all hand-made with no marketplace id. A private sport because the flow adds a brand row (see the fold note below). It writes nothing below the brand: the Sets column's failed sync is faked in the browser (`support/column-sync-fault.ts`), and the `Sync Sets` retry takes the no-ids path, which only clears that column's status. Nothing is deleted; the sport, year and brand stand. One sport row per attempt joins the Sports column; no flow drills past it by position. |
| `twf`, `twg` | `tests/set-selector/tidy-walk-player-name-fragment-asks-operator.spec.ts` (NEO-463 on the NEO-645 Tidy Up walk, per-attempt, single tokens) — its OWN sport `twf<token>`, year `2026`, brand `Topps` and ONE set `twg<token>` with `Insert` › `Base`, all hand-made with no marketplace id. The fuller player `Dee Frg<token>` is added in that sport from Player Management; the Base gets ONE card, `1`, from a pasted one-row publisher's checklist fetched with the checklist as its only source (NEO-496 D10: no marketplace is asked, no Match Cards), printing the bare `Frg<token>` with team `No Team`. The walk links the fuller player, takes it back with Change, and adds the one-name player `Frg<token>`. Replaces the Fort Worth Fire CHL reader (NEO-645 decision 10: the walk saves the cards before it opens, so a real set can no longer be fetched and left unwritten). Not fresh-only. Nothing is deleted; the sport, its rows, the card and both players stand |
| `tna`, `tnb` | `tests/set-selector/tidy-up-apply-name-to-all-links-every-card-waiting-on-the-name.spec.ts` (NEO-645, NEO-656, per-attempt, single tokens) — its OWN sport `tna<token>`, year `2026`, brand `Topps` and ONE set `tnb<token>` with `Insert` › `Base`, all hand-made with no marketplace id. The Base gets FOUR cards from a pasted four-row publisher's checklist (checklist-only Sync, as above): `1`, `2`, `3` print `Rea Tna<token>` (`1`, `2` with team `No Team`, `3` with a BLANK team cell, so it has no team), `4` prints `Oth Tna<token>` (`No Team`). The walk adds `Rea Tna<token>` as a new player on card `1` (the answer links `1` only), presses "Apply to all cards printing" for it (reaching `2` and `3`), Saves & nexts `1`, and Saves for later on card `1` again after Back; `3` and `4` stay flagged. Not fresh-only. Nothing is deleted; the sport, its rows, the four cards and the one player stand |
| `tpo`, `tpp` | `tests/set-selector/tidy-up-open-links-every-waiting-name-and-apply-to-all-then-enter-never-opens-a-resolved-card.spec.ts` (NEO-694, per-attempt, single tokens) — its OWN sport `tpo<token>`, year `2026`, brand `Topps` and ONE set `tpp<token>` with `Insert` › `Base`, all hand-made with no marketplace id. The Base gets SEVEN cards from a pasted seven-row publisher's checklist (checklist-only Sync), every team cell `No Team`: `1`, `2`, `3` print `Xan Tpo<token>`, `4` and `6` print `Wes Tpo<token>`, `5` prints `Yax Tpo<token>`, `7` prints `Zed Tpo<token>`. In Player Management ONE player `Pat Tpo<token>` is added by hand in that sport with the alias `Yax Tpo<token>`, so the walk's open links `5`. The walk adds `Xan Tpo<token>` as a new player on `1` and presses "Apply to all cards printing" for it (reaching `2` and `3`), Enter to `4`, adds `Wes Tpo<token>` as a new player there (the walk's check then links `6`), Enter to `7`, Back to `4` and Save for later; `7` stays flagged. Not fresh-only. Nothing is deleted; the sport, its rows, the seven cards and the three players stand |
| `tnd`, `tne` | `tests/set-selector/tidy-up-walk-steps-past-a-card-that-settles-with-nothing-left-to-do.spec.ts` (NEO-737, per-attempt, single tokens) — its OWN sport `tnd<token>`, year `2026`, brand `Topps` and ONE set `tne<token>` with `Insert` › `Base`, all hand-made with no marketplace id. In Player Management ONE player `Pat Tnd<token>` is added by hand in that sport, with three teams made in his career editor (`Ark<token>`, `Bay<token>`, `Cove<token>`) and one stint, Ark 2020–2026. The Base gets FOUR cards from a pasted four-row publisher's checklist (checklist-only Sync): `1` Pat · Bay, `2` and `3` Pat · Cove, `4` `Zed Tnd<token>` · No Team. The spec then saves a Bay 2026 and a Cove 2026 stint to Pat from a second tab while the walk is open, and leaves `4` flagged. Not fresh-only. Nothing is deleted; the sport, its rows, the four cards, Pat and his three stints stand |
| `tzr`, `tzs` | `tests/set-selector/tidy-up-re-sync-adds-no-waiting-name-for-an-accent-folded-spelling-of-a-linked-name.spec.ts` (NEO-694, per-attempt, single tokens) — its OWN sport `tzr<token>`, year `2026`, brand `Topps` and ONE set `tzs<token>` with `Insert` › `Base`, all hand-made with no marketplace id. First, in Player Management, TWO players `Zéphyr Tzr<token>` are added by hand (the second with birth year 1975, "Create anyway"). The Base gets THREE cards from a pasted three-row publisher's checklist (checklist-only Sync), team cells `No Team`: `1` and `3` print `Zéphyr Tzr<token>`, `2` prints `Bea Tzr<token>`; the walk's same-name pick links `1` to the undated player and `3` follows it (NEO-862), `2` is added as a new player, and `1` is then corrected with Back and Edit to the b. 1975 player, so the set holds two players for the name (set history cannot settle it). A second pasted checklist is then RE-SYNCED (Review Changes skipped) with `1` printing `Zephyr Tzr<token>`, `2` printing `Cal Tzr<token>` and `3` unchanged; the walk that opens is Saved for later, nothing answered. Not fresh-only. Nothing is deleted; the sport, its rows, the three cards and the four players stand |
| `tcm`, `tcn` | `tests/set-selector/tidy-up-player-tile-cameo-adds-and-removes-a-cameo-and-retitles-the-card.spec.ts` (NEO-645, per-attempt, single tokens) — its OWN sport `tcm<token>`, year `2026`, brand `Topps` and ONE set `tcn<token>` with `Insert` › `Base`, all hand-made with no marketplace id. The Base gets TWO cards from a pasted two-row publisher's checklist (checklist-only Sync): `1` prints `Cmb Tcm<token>` (`No Team`), `2` prints `Cma Tcm<token>` with a BLANK team cell, so it has no team. The walk adds both names as new players, adds `Cmb Tcm<token>` to card `2` as a cameo from the Player tile and removes it again; `2` stays flagged (no team). Not fresh-only. Nothing is deleted; the sport, its rows, the two cards and the two players stand |
| `trf`, `trg` | `tests/set-selector/tidy-up-re-fetch-starts-the-names-over-from-the-data-on-file.spec.ts` (NEO-645, per-attempt, single tokens) — its OWN sport `trf<token>`, year `2026`, brand `Topps` and ONE set `trg<token>` with `Insert` › `Base`, all hand-made with no marketplace id. The Base gets THREE cards from a pasted three-row publisher's checklist (checklist-only Sync), fetched TWICE (the second Sync's Review Changes is skipped): `1` prints `Chk Rfa<token>` (`No Team`; ruled Not a player, asked again by the re-fetch since nothing stores the ruling (NEO-656), and ruled out again), `2` prints `Dal Rfa<token>` (`No Team`; added as a new player), `3` prints `Daul Rfa<token>` with a BLANK team cell (linked by hand to `Dal Rfa<token>`; the card's own link keeps it linked through the re-fetch); `3` stays flagged (no team). Not fresh-only. Nothing is deleted; the sport, its rows, the three cards and the one player stand |
| `ata`, `atb` | `tests/set-selector/tidy-up-team-apply-to-all-fills-the-players-teamless-cards-at-once-and-leaves-the-claimed-and-unsettled-ones.spec.ts` (NEO-645, per-attempt, single tokens) — its OWN sport `ata<token>`, year `2026`, brand `Topps` and ONE set `atb<token>` with `Insert` › `Base`, all hand-made with no marketplace id. The Base gets FIVE cards from a pasted five-row publisher's checklist (checklist-only Sync): `1`, `2`, `3` print `Apl Ata<token>` with a BLANK team cell, `4` prints him with team `ATC<token>` (a claim; the team is never made), `5` prints `Apl Ata<token> / Two Ata<token>` with a blank cell. The walk adds `Apl Ata<token>` as a new player on card `1`, makes team `ATT<token>` on `1`'s Team tile and Applies to all, which writes at once with no career check and no stint (`2`, `3` take the team; `4`, whose cell claims another team, and `5`, with its second name unanswered, are not offered); `4` is skipped and `5` saved for later. Not fresh-only. Nothing is deleted; the sport, its rows, the five cards, the one player and the one team stand |
| `hps`, `hpt`, `hpi`, `hpv` | `tests/set-selector/insert-parallels-build-by-themselves-once-no-card-is-pink.spec.ts` (NEO-661, per-attempt, single tokens) — its OWN sport `hps<token>`, year `2026`, brand `Topps` and ONE set `hpt<token>` with `Insert` › `hpi<token>`, and ONE parallel `hpv<token>` grouped under it (Group Parallels), all hand-made with no marketplace id. The insert gets ONE card from a pasted one-row publisher's checklist (checklist-only Sync): `1` prints `Rookie Hps<token>` with a BLANK team cell. The walk adds the player as new and answers "No team on this card"; the parallel's build then copies the card. Not fresh-only. Nothing is deleted; the sport, its rows, the card, its copy and the player stand |
| `bns`, `bnt`, `bnp`, `bnq` | `tests/set-selector/base-parallels-no-base-pick-source.spec.ts` (NEO-673, per-attempt, single tokens) — its OWN sport `bns<token>`, year `2026`, brand `Topps` and ONE set `bnt<token>` with a `Parallel` variant type holding `Silver`, `Gold` and `Blue` (no Base), all hand-made with no marketplace id. The spec picks Silver as the parallel the others copy from, gives it two cards from a pasted two-row checklist (checklist-only Sync; players `Rookie Bnp<token>` and `Rookie Bnq<token>`, BLANK team cells, answered in the walk as new players with "No team on this card"), builds Gold and Blue from it, then changes the pick to Gold. Not fresh-only. Nothing is deleted; the sport, its rows, the cards, their copies and the players stand |
| `kds`, `kdt`, `kdi`, `kdp` | `tests/collection/add-cards-set-selector-type-to-drill.spec.ts` (NEO-781, per-attempt, single tokens; the per-attempt fixture approved by Jason 2026-12-10, Q4) — its OWN sport `kds<token>`, year `2026`, brand `Topps` and ONE set `kdt<token>` with `Insert` › `kdi<token>`, and ONE parallel `kdp<token>` grouped under it through Group Parallels, all hand-made with no marketplace id. One hand-added card on each level (`1` on the insert, `2` on the parallel), because the collector's drill lists only levels with cards. The spec then only reads it through Add cards' Set panel; no run is started. A private sport keeps every typed column of the collector's drill down to one match. Nothing is deleted; the sport, its rows and the two cards stand, per attempt, read by no other spec. |
| `wbs`, `wbt` | `tests/collection/add-cards-wide-pick-box-run-prices-and-bulk-saves.spec.ts` (NEO-939, per-attempt, single tokens `wbs<ATTEMPT_TOKEN>`, `wbt<ATTEMPT_TOKEN>`, `Wide<ATTEMPT_TOKEN>`) — its OWN sport `wbs<token>`, year `2026`, brand `Topps` and ONE set `wbt<token>` with `Base` (`1`, `2`, `3`, `4`, `9`) and `Parallel` › `Gold` (`2`, `3`, `4`, the same names), each card linked to a minted player (`Abe<token>` … `Eli<token>`), all hand-made with no marketplace id. The flow picks the whole set on Add cards, runs four pairs of the 2014 Score scans (the card check's answers recorded per pair, support/wide-pick.ts) into a minted box that lists nowhere, prices both checklists from Common Prices and changes one of them, saves all four cards, then REMOVES the copies, closes the run and DELETES the box. The user's common prices for the two checklists stand with the set. A private sport keeps the wide find to this attempt's cards. |
| `wns`, `wna`, `wnb` | `tests/collection/add-cards-wide-pick-binder-run-look-in-all-and-group-answer.spec.ts` (NEO-939, per-attempt, single tokens) — its OWN sport `wns<token>`, year `2026`, brand `Topps` and TWO sets, all hand-made with no marketplace id: `wna<token>` with `Base` (`1`, `2`, `9`) and `Parallel` › `Gold` (`1`, `2`), and `wnb<token>` with `Base` (`3`, `4`). The flow puts #9 in Main, runs four pairs of the 2014 Score scans into Main (recorded answers, as above) on set `wna<token>` and then on "Any sport", saves all four, then REMOVES the five copies and closes the run. Each card is linked to a minted player (`Fay<token>` … `Joy<token>`), so "Any sport" finds no other worker's card. The sport, its sets and cards stand, per attempt. |
| `wts`, `wta`, `wtb` | `tests/collection/add-cards-wide-pick-sport-run-tie-switch-and-scans.spec.ts` (NEO-939, per-attempt, single tokens) — its OWN sport `wts<token>`, year `2026`, brand `Topps` and TWO sets, all hand-made with no marketplace id: `wta<token>` with `Base` (`1`, `5`) and `wtb<token>` with `Base` (`5`, the same name). Each card is linked to a minted player (`Kit<token>`, `Lou<token>`). The flow runs two pairs of the 2014 Score scans into Main (recorded answers, as above) on the whole sport, settles #5 on `wtb<token>`, moves the pick to each set in turn, saves #5, stops and restarts matching on `wtb<token>`'s Base (Stock Photos; none there, sharing is off), then REMOVES the copy and closes the run. The sport, its sets and cards stand, per attempt. |
| `wls`, `wlt` | `tests/collection/add-cards-wide-pick-live-card-check.spec.ts` (NEO-939, per-attempt, single tokens) — its OWN sport `wls<token>`, year `2014`, brand `Score` and ONE set `wlt<token>` with `Base` (`160`, `315`) and `Parallel` › `Hot 100` and `Hot 100 Black` (`315` each), all hand-made with no marketplace id. The cards are linked to two players with the real names the photos print (`Darren McFadden`, `Dwayne Bowe`), made inside that sport. The flow runs two pairs of the 2014 Score scans into Main on the whole set with the card check LIVE (three or four paid model calls a run; add no card), saves #160 with sharing on (its front becomes the set's one stock photo; sharing is turned off again), sets #315 aside, then REMOVES the copy and closes the run. The sport, its set and cards stand, per attempt. |
| `shs`, `sht` | `tests/collection/add-cards-asks-once-to-share-photos-as-stock-photos.spec.ts` (NEO-976, per-attempt, single tokens) — its OWN sport `shs<token>`, year `2024`, brand `Topps` and ONE set `sht<token>` with `Base` (`1`, `2`), each card linked to a minted player (`Abe<token>`, `Ben<token>`), all hand-made with no marketplace id. The flow puts the account back to "never asked", runs two pairs of the 2014 Score scans into Main (recorded answers, as above) on the whole set, answers the sharing question yes, stops and restarts matching with its own checklist's stock photos, turns sharing off in Settings, then REMOVES the two copies. The sport, its set and cards stand, per attempt, their stock photos until the account's next reset. |
| `rvs`, `rvt` | `tests/admin/admin-shared-photos-review-and-change-version.spec.ts` (NEO-976, per-attempt, single tokens) — its OWN sport `rvs<token>`, year `2024`, brand `Topps` and ONE set `rvt<token>` with `Base` (`1`, `2`, `3`) and `Parallel` › `Gold` (`2`, `3`), each card linked to a minted player (`Abe<token>`, `Ben<token>`, `Cal<token>`), all hand-made with no marketplace id. The flow turns sharing on, runs three pairs of the 2014 Score scans into Main (recorded answers, as above), reviews the photos of its own two checklists on Collector Requests, adds a front to #3's copy by hand, turns sharing off and on again, moves #2's copy to `Gold`, then REMOVES the three copies and turns sharing off. The sport, its set and cards stand, per attempt, their approved stock photos until the account's next reset. |
| `srs`, `srt` | `tests/collection/add-cards-serial-number-one-checklist.spec.ts` (NEO-939, per-attempt, single tokens) — its OWN sport `srs<token>`, year `2026`, brand `Topps` and ONE set `srt<token>` with `Base` holding ONE hand-added card `160` Darren McFadden (a real name on purpose: what the scans read; no player link), no marketplace id. The flow runs that card's two 2014 Score scans into Main on the one checklist (its serial number recorded, support/wide-pick.ts), saves it, then REMOVES the copy and closes the run. The sport, its set and card stand, per attempt. |
| `tsk`, `tsl` | `tests/set-selector/tidy-up-not-a-player-clears-every-card-and-change-brings-it-back.spec.ts` (NEO-645, per-attempt, single tokens; replaces `checklist-wizard-skip-not-a-person` and `checklist-wizard-skip-commits-and-unskip`) — its OWN sport `tsk<token>`, year `2026`, brand `Topps` and ONE set `tsl<token>` with `Insert` › `Base`, all hand-made with no marketplace id. The Base gets THREE cards from a pasted three-row publisher's checklist (checklist-only Sync): `1` and `2` print `Arena Tsk<token>`, `3` prints `Oth Tsk<token>`, every team cell `No Team`. The walk answers `Arena Tsk<token>` "Not a player" on card `1` (the answer reaches `2`), then takes it back with Change; all three cards stay flagged. Not fresh-only. Nothing is deleted and no player is made; the sport, its rows and the three cards stand |
| `mcp`, `mcs` | `tests/admin/mcp-set-building-clears-a-pending-name-over-the-remote-endpoint.spec.ts` (NEO-928, per-attempt, single tokens) — its OWN sport `mcp<token>`, year `2026`, brand `Topps` and ONE set `mcs<token>` with `Insert` › `Base`, all hand-made with no marketplace id. The Base gets ONE card from a pasted one-row publisher's checklist (checklist-only Sync): `1` prints `Mia Mcp<token>`, team cell `Mct<token>` (NEO-1109: team text no team has; none is made). The name is answered over the remote MCP endpoint (`set_answer`, createPlayer), which makes the player `Mia Mcp<token>` in the sport, then the team text (`set_answer`, noTeam), which leaves the card No Team. Over the same endpoint the card takes RC and /25 (`card_edit`), its row Print run 50 (`set_attributes_save`), and the card then /50 (`set_update_cards`). A second hand-made row, `Insert` › `Extra`, holds one hand-added card, `2 Patch`, left with no team. Not fresh-only. Nothing is deleted; the sport, its rows, the card and the player stand |
| `mce` | `tests/admin/mcp-card-edit-swaps-a-team-and-carries-to-parallels.spec.ts` (NEO-1020, per-attempt, single token `mce<token>`; also the name of the API key it makes and revokes on Profile) — under the REAL `Baseball` › 2024 › `Topps` (its cards link the catalogue's Gunnar Henderson and Colt Keith and four of its teams, all read only), an empty `Insert` type made by hand and no Base, no marketplace id anywhere beneath it. Over the remote MCP endpoint a pasted checklist (`STARS`, `STARS GOLD`, `STARS RED`: `SC-1`, `SC-2`; `ICONS`: `IC-1`..`IC-3`; each row printing a team) makes the insert `Stars`, its parallels `Stars Gold` and `Stars Red` and the insert `Icons`; `set_build` COMMITS nine cards. `card_edit` then swaps Gunnar Henderson's Baltimore Orioles for New York Yankees on four of them, renumbers `Stars Red`'s `SC-2` to `SC-22`, and gives `Stars` and `Stars Gold` #SC-2 Detroit Tigers. All nine cards are DELETED at the end so no catalogue player keeps a card here; the set, its rows, its checklist and its finished run stand (per attempt, read by no other spec). Re-runnable without a re-seed. |
| `mlr` | `tests/admin/mcp-set-build-links-remaining-cards-after-a-fetch.spec.ts` (NEO-1176, per-attempt) — NOT a set: the name of the API key it makes and revokes on Profile. Its set is the REAL Panini National Convention Private Signings (see its row above) |
| `mcc` | `tests/admin/mcp-match-cards-confirms-a-parked-row.spec.ts` (NEO-942, per-attempt, single token `mcc<token>`) — NOT a set: the player name on the checklist-only card #19 the spec pastes into the REAL Memphis RiverKings CHL's Set Up checklist (see its row above), kept over the remote MCP endpoint and committed; also the name of the API key it makes and revokes on Profile. No player or team is created |
| `aut`, `auu` | `tests/set-selector/tidy-up-team-card-and-checklist-row-are-asked-like-any-name.spec.ts` (NEO-645 D3, per-attempt, single tokens) — its OWN sport `aut<token>`, year `2026`, brand `Topps` and ONE set `auu<token>` with `Insert` › `Base`, all hand-made with no marketplace id. The Base gets FIVE cards from a pasted five-row publisher's checklist (checklist-only Sync): `1` and `5` print `Auc<token> Club` as both player and team (team cards), `2` prints `Ava Auv<token>` under `Auc<token> Club`, `3` is `Checklist` with a blank team cell, `4` prints `Ida Auw<token>` with a blank team cell. The walk answers `1`'s name "Not a player", takes it back with Edit, answers it again and creates the team `Auc<token> Club` on `1`'s Team tile (both answers fan out to `5`, which leaves the walk with `1`); Saves & nexts `1`, skips `2` and `4` (they stay flagged) and answers `3` "No team on this card". Not fresh-only. Nothing is deleted and no player is made; the sport, its rows, the five cards and the team stand |
| `ten`, `teo` | `tests/set-selector/tidy-up-edit-names-rewrites-the-players-and-the-title-keeps-the-card-name.spec.ts` (NEO-706, NEO-742, per-attempt, single tokens) — its OWN sport `ten<token>`, year `2026`, brand `Topps` and ONE set `teo<token>` with `Insert` › `Base`, all hand-made with no marketplace id. The Base gets TWO cards from a pasted two-row publisher's checklist (checklist-only Sync, blank team cells): `1` prints `Kai Tep<token>`, `2` prints `Kai Tep<token> Leaders`. The walk makes the player `Kai Tep<token>` on `1` ("No team on this card"), then Edit names rewrites `2`'s players to `Kai Tep<token> / Uma Teq<token>` (Kai links, Uma waits; its card name stays `Kai Tep<token> Leaders`); Save for later. Not fresh-only. Nothing is deleted; the sport, its rows, the two cards and the player stand |
| `cdn`, `cdo` | `tests/set-selector/card-drawer-edit-names-relinks-the-players-and-the-title-keeps-the-card-name-and-its-rc.spec.ts` (NEO-706, NEO-742, per-attempt, single tokens) — its OWN sport `cdn<token>`, year `2026`, brand `Topps` and ONE set `cdo<token>` with `Insert` › `Base`, all hand-made with no marketplace id. The Base gets TWO cards from a pasted two-row publisher's checklist (checklist-only Sync, blank team cells): `1` prints `Kai Cdp<token>`, `2` prints `Lee Cdq<token>`. The walk makes both players ("No team on this card"); then `1`'s drawer Edit names rewrites its players to `Lee Cdq<token> / Max Cdr<token>` (Lee relinks, Max waits, `1` is pink; its card name stays `Kai Cdp<token>`), and the drawer sets `1`'s Card name to `Kai Cdp<token> RC`, turns its RC chip on, regenerates the title, and sets the name back to `Kai Cdp<token>` (the RC chip stays on). Not fresh-only. Nothing is deleted; the sport, its rows, the two cards and the two players stand |
| `cnm`, `cnn` | `tests/set-selector/tidy-up-card-name-tile-asks-a-no-player-card-for-its-name-and-titles-it.spec.ts` (NEO-645, per-attempt, single tokens) — its OWN sport `cnm<token>`, year `2026`, brand `Topps` and ONE set `cnn<token>` with `Insert` › `Base`, all hand-made with no marketplace id. The Base gets TWO cards from a pasted two-row publisher's checklist (checklist-only Sync, no Match Cards, no BSC), both with the team cell `No Team`: `3` prints no subject (NB names it `Card #3`), `4` prints `Team Card` (stored as its name). The walk answers `3`'s Card name tile `Checklist` (after refusing a blank and `Card #3`) and Saves & nexts it; `4` never enters the walk. Not fresh-only. Nothing is deleted and no player or team is made; the sport, its rows and the two cards stand |
| `crl`, `crs`, `Crt` | `tests/set-selector/tidy-up-same-name-player-linked-by-career-team.spec.ts` (NEO-490 on the NEO-645 walk, per-attempt, single tokens) — its OWN sport `crl<token>`, year `2020`, brand `Topps` and ONE set `crs<token>` with `Insert` › `Base`, all hand-made with no marketplace id. In Player Management, TWO players `Cal Crl<token>` in that sport (b. 1990 and b. 1991, so the second forks), each with ONE stint at the team `Crt<token>` (made in the career editor's New Team dialog): b. 1990 2010-2012, b. 1991 2024-2025. The Base gets TWO cards from a pasted checklist (checklist-only Sync): `1` prints `Cal Crl<token>` at `Crt<token>` (linked to the b. 1990 player by the career-team rule, no stop), `2` prints `Oth Crl<token>` (`No Team`, left flagged). Not fresh-only. Nothing is deleted; the sport, its rows, the team, both players and the two cards stand |
| `cbn`, `cbs`, `Cbt`, `Cbo` | `tests/set-selector/tidy-up-same-name-player-card-team-beats-active-namesake.spec.ts` (NEO-861 on the NEO-645 walk, per-attempt, single tokens) — its OWN sport `cbn<token>`, year `2020`, brand `Topps` and ONE set `cbs<token>` with `Insert` › `Base`, all hand-made with no marketplace id. In Player Management, TWO players `Cal Cbn<token>` in that sport (b. 1972 and b. 1995, so the second forks), each with ONE stint at a team of his own (both made in the career editor's New Team dialog): b. 1972 `Cbt<token>` 1994-2001, b. 1995 `Cbo<token>` 2019-2021. The Base gets TWO cards from a pasted checklist (checklist-only Sync): `1` prints `Cal Cbn<token>` at `Cbt<token>` (linked to the retired b. 1972 player by the card's team, no stop), `2` prints `Oth Cbn<token>` (`No Team`, left flagged). Not fresh-only. Nothing is deleted; the sport, its rows, both teams, both players and the two cards stand |
| `coh`, `cos`, `Cot`, `Cou` | `tests/set-selector/tidy-up-coach-card-links-by-team-and-season.spec.ts` (NEO-858 on the NEO-645 walk, per-attempt, single tokens) — its OWN sport `coh<token>`, year `2020`, brand `Topps` and ONE set `cos<token>` with `Insert` › `Base`, all hand-made with no marketplace id. In Player Management, two teams `Cot<token>t` and `Cou<token>t` (made in the career editor's New Team dialog) and TWO players `Cal Coh<token>` in that sport (b. 1960 and b. 1991, so the second forks): b. 1960 has ONE stint, a COACH one at `Cot<token>t` 2019-2021; b. 1991 played for `Cot<token>t` 2010-2012 and `Cou<token>t` 2019-2021. The Base gets TWO cards from a pasted checklist (checklist-only Sync): `1` prints `Cal Coh<token>` at `Cot<token>t` (linked to the b. 1960 coach, no stop), `2` prints `Oth Coh<token>` (`No Team`, left flagged). Not fresh-only. Nothing is deleted; the sport, its rows, the teams, both players and the two cards stand |
| `pnm`, `pns` | `tests/set-selector/tidy-up-possible-matches-pick-remembers-the-printed-name-as-a-player-alias.spec.ts` (NEO-671 on the NEO-645 walk, per-attempt, single tokens) — its OWN sport `pnm<token>`, year `2026`, brand `Topps` and ONE set `pns<token>` with `Insert` › `Base`, all hand-made with no marketplace id. In Player Management, ONE player `Joshua Pnm<token>` in that sport (added by hand, no aliases). The Base gets ONE card from a pasted checklist (checklist-only Sync): `1` prints `Josh Pnm<token>` (`No Team`), a close spelling of that player, so the Player tile shows Possible matches; the walk picks him there with the remember box on, which links the card and adds `Josh Pnm<token>` to his aliases. Not fresh-only. Nothing is deleted; the sport, its rows, the player and the card stand |
| `ctl`, `cts` | `tests/set-selector/tidy-up-card-team-links-the-same-name-player-when-the-checklist-is-read.spec.ts` (NEO-681, NEO-862, per-attempt, single tokens) — its OWN sport `ctl<token>`, year `2026`, brand `Topps` and ONE set `cts<token>` with `Insert` › `Base`, all hand-made with no marketplace id. In Player Management, five teams `Ctv<token>` .. `Ctz<token>` (made in the career editor's New Team dialog, no stint) and two players `Cam Ctl<token>` (b. 1990 and b. 1991, the second a fork). The Base gets FIVE cards from a pasted checklist (checklist-only Sync): `1` to `5` all print `Cam Ctl<token>`, at `Ctx`, `Cty`, `Ctz`, `Ctw` and `Ctv<token>`, so all wait on their player with the team linked. Stints are then added (b. 1990: `Ctx` and `Cty` 2026; b. 1991: `Cty` and `Ctv` 2026) and the re-read links #1 to b. 1990 and #5 to b. 1991, so the set holds two players for the name and no pick carries (NEO-862); #2 stays waiting, and #3 and #4 link to b. 1990 once his `Ctz` and `Ctw` stints are added. Not fresh-only. Nothing is deleted; the sport, its rows, the teams, the players and the cards stand |
| `svn`, `svs` | `tests/set-selector/tidy-up-same-name-player-lists-every-namesake-past-eight.spec.ts` (NEO-865 on the NEO-645 walk, per-attempt, single tokens) — its OWN sport `svn<token>`, year `2026`, brand `Topps` and ONE set `svs<token>` with `Insert` › `Base`, all hand-made with no marketplace id. In Player Management, NINE players `Cam Svn<token>` in that sport (b. 1990 to b. 1998, no career; each after the first forks). The Base gets ONE card from a pasted checklist (checklist-only Sync): `1` prints `Cam Svn<token>` (`No Team`), linked in the walk to the b. 1998 player. The shared name carries the token, so no other spec's name gains a namesake. Not fresh-only. Nothing is deleted; the sport, its rows, the nine players and the card stand |
| `tcg` | `tests/set-selector/tidy-up-career-tile-writes-stints-to-the-player.spec.ts` (NEO-645, NEO-656 J6; per-attempt, single token `tcg<token>`) — ONE hand-made set under the REAL `Baseball` › 2024 › `Topps` (the career gaps resolve against Baseball's catalogue teams), `Insert` › `Base`, no marketplace id; a pasted ten-row checklist is the one source. Writes a GLOBAL row with a real name, so the spec is FRESH-ONLY: the player `Domingo E. Carrasquel` (a recorded Baseball no-match, made in Players admin with a `Seattle Mariners` 2020–2024 stint; card `2` (`Colorado Rockies / Seattle Mariners`, a two-team cell: his only career team is on the card, so no swap pill and no "Or swap" line) gives him `Colorado Rockies` "2024" (one season) by "Add to career", card `3`'s `San Diego Padres` is changed on the Team tile to `Seattle Mariners` (no stint), card `4`'s `Chicago Cubs` gap, left open, gets "2024" from the Save & next default (which also clears card `5`, the Cubs again), card `6`'s `San Diego Padres` is swapped to `Chicago Cubs` by the Team tile's "Swap San Diego Padres for" pills (NEO-672, newest covering stint first; no stint written), and card `7` (`San Diego Padres / Seattle Mariners`) offers pills for the Rockies and the Cubs only, no Mariners pill (already on the card), and its Padres gap gets a MANAGER stint from the form's Manager box (NEO-738: it closes the gap and clears card `8`, the Padres again), card `9`'s `New York Mets` gap gets a COACH stint from the Coach box (NEO-858), and card `10`'s `Detroit Tigers` gap is Cleared, writes nothing and stays blue). Every stint written links a catalogue team; catalogue teams are linked, never written |
| `tcw` | `tests/set-selector/tidy-up-new-player-keeps-only-the-ticked-wikidata-career.spec.ts` (NEO-645, renamed in NEO-656; per-attempt, single token `tcw<token>`) — ONE hand-made set under the REAL `Baseball` › 2024 › `Topps`, `Insert` › `Base`, no marketplace id; a pasted two-row checklist is the one source (card `1` `Adam Walker` · `Fukuoka SoftBank Hawks`, card `2` `Keisuke Honda` · `Saitama Seibu Lions`). Writes two GLOBAL players with real names and recorded Wikidata careers, so the spec is FRESH-ONLY: `Adam Walker` made with the Hawks unticked (career: `Yomiuri Giants` 2022–2023 only; card `1` is left blue by Skip) and `Keisuke Honda` (`Saitama Seibu Lions` 2016–). No team is created and no stint is written beyond the Player tile's ticked career; catalogue teams are linked, never written |
| `tcs` | `tests/set-selector/tidy-up-career-tile-prefills-a-new-players-stint-from-the-card-team.spec.ts` (NEO-657, per-attempt, single token `tcs<token>`) — ONE hand-made set under the REAL `Baseball` › 2024 › `Topps`, `Insert` › `Base`, no marketplace id; a pasted six-row checklist is the one source. Writes six GLOBAL players with real names, each a Baseball Wikidata no-match (`Jose G. Urdaneta`, `Carlos Alvarez`, `Cristobal Colon`, `Antonio Armas Jr.` recorded; `Jesus Tiamo`, without the "CO" the 1996 Venezuelan set printed, which NEO-743 would read out of the name as a chip, is not recorded and is refused as a no-match; `Ruben Amaro Sr`, a recorded no-match in no pool and no other spec), so the spec is FRESH-ONLY; three get one stint each at a catalogue team (`Seattle Mariners`, `Colorado Rockies`, `Chicago Cubs`, read only); `Ruben Amaro Sr` is on a `Houston Astros` card and is cleared, so he gets none. No team is created; catalogue teams are linked, never written |
| `tcp` | `tests/set-selector/tidy-up-career-tile-prefills-each-new-player-on-a-two-player-card.spec.ts` (NEO-657 on a two-player card, NEO-656; per-attempt, single token `tcp<token>`) — ONE hand-made set under the REAL `Baseball` › 2024 › `Topps`, `Insert` › `Base`, no marketplace id; a pasted two-row checklist is the one source. Writes three GLOBAL players with real names, each a Baseball Wikidata no-match (`Bob Humphryes`, `Carlos Moreno`, `Gilberto Marcano`, without the "CO" the 1996 Venezuelan set printed, which NEO-743 would read out of the name as a chip; the recording holds only the "CO" spellings, so each lookup is refused as a no-match), so the spec is FRESH-ONLY; the first two get one stint each at the catalogue `Seattle Mariners` (read only). Card #2 links the catalogue's `Mike Trout`, `Chicago Cubs` and `Colorado Rockies` by name (read only; nothing is written to them). No team is created |
| `mtf` | `tests/set-selector/tidy-up-team-tile-offers-the-whole-career-unpicked-when-no-stint-covers-the-year.spec.ts` (NEO-330 on the NEO-645 walk, was `checklist-missing-team-fixer-hand-added-card`; per-attempt, single token `mtf<token>`; older runs left `mtf-<worker>-<attempt>` sets, which nothing reads) — under the REAL `Baseball` › 2024 › `Topps`: the quick-add PlayerPicker searches the set's sport, where the reference catalogue's Baseball rows live, and the real 2024 year is what makes the walk's Team tile offer the player's whole career ("No 2024 team on file"). `Insert` › `Base`, three cards: `851` (card name `Tfx<token>`) linking the catalogue's **Ozzie Smith** (two stints, San Diego Padres 1978–1981 and St. Louis Cardinals 1982–1996, so the whole career is offered with nothing picked) with no team, then given **St. Louis Cardinals** by its career chip and Save team on the walk's Team tile; and `852` (card name `Lgc<token>`), the positive control, linking the one-team **George Brett** (Kansas City Royals 1973–1993, MLB, the set's league), whose chip the legend rule PRESELECTS, then saved; and `853` (card name `Olg<token>`, NEO-922), linking **Jackie Robinson** (Kansas City Monarchs 1945, Negro American League, and Brooklyn Dodgers 1947–1956, MLB), whose one team in the set's league is PRESELECTED beside the other, then saved. All three cards are DELETED at the end. Every catalogue row is only READ (the flow writes the cards alone). Per-attempt because the pill count and the walk are exact. The set and its rows stand. |
| `mtp-` | `tests/set-selector/tidy-up-team-tile-preselects-a-lone-set-year-team-never-a-tie-or-under-a-no-team-set.spec.ts` (NEO-639 on the NEO-645 walk; replaces the retired walker's `checklist-missing-team-fixer-preselects-one-set-year-team`) (also `-${ATTEMPT_ID}`) — under `E2E Test Sport <w>` › 2026 › Topps (hand-made, no marketplace id; the custom sport has no Wikidata config, so the minted players are never looked up). On `/catalog/players` it creates two minted players in that sport, `Mtps<token>` (one stint, `MTA<token>X` 2025-2027) and `Mtpt<token>` (`MTB<token>X` 2025-2027, `MTC<token>X` 2026), and the three teams. `Insert` › `Base` gets four hand-added teamless cards linked to them, `961` and `963`/`964` (Mtps) and `962` (Mtpt). In the Tidy Up walk #961's preselected team is SAVED; the set is then saved as No Team (the mark-existing offer is not taken) and #963's team is saved by hand. All four cards are DELETED at the end; the set (at No Team), its rows, the players and teams stand. Per-attempt because the pill (`4 need you, 4 to fix`) and the walk are exact. Not fresh-only. |
| `parallel-feature-` | `tests/set-selector/cards-parallel-custom.spec.ts` — under `E2E Test Sport <w>` › 2026 › Topps; its hand-made `Parallel` type is a Parallel type by its title (NEO-334), so its rows are parallels of a Base the set never gets (the checklist shows the build-from-Base stand-in). |
| `pg-cancel-` | `tests/set-selector/parallel-grouping-cancel-discards.spec.ts` (also `-${ATTEMPT_ID}`) |
| `pg-demote-` | `tests/set-selector/parallel-grouping-demoted-parallel-takes-parallels.spec.ts` (also `-${ATTEMPT_ID}`) — three inserts `<ATTEMPT_ID> Stars` / `Stars Gold` / `Stars Blue`; Gold and Blue are saved as parallels of Stars, then Gold is demoted and Blue re-parented under it in one save (NEO-300). Per-attempt because the flow taps inside the Group Parallels body at positions that hold only for exactly these three rows. |
| `pg-move-` | `tests/set-selector/move-parallels-of-inserts-custom.spec.ts` |
| `pgl` | `tests/set-selector/parallel-grouping-long-set-reaches-off-screen-box.spec.ts` (NEO-472) — ONE set per attempt, `pgl<token>` (single token from `ATTEMPT_TOKEN`), under `E2E Test Sport <w>` › 2026 › Topps (drillToCustomSet). Twenty inserts `pgl<token>a` … `pgl<token>t`, none a word-prefix of another so nothing is suggested; `…a` is dragged onto `…t`'s box (the last, off screen) and saved as its parallel. Per-attempt because that move is the claim: a rerun must start with twenty top-level inserts. Nothing is deleted; the set stands. |
| `pgmulti` | `tests/set-selector/parallel-grouping-multi-select-moves-together.spec.ts` (NEO-300, NEO-472) — ONE set per attempt, `pgmulti<token>` (single token from `ATTEMPT_TOKEN`), under `E2E Test Sport <w>` › 2026 › Topps. Three inserts `<token> Aces` / `Bolt` / `Comet`, none a prefix of another so nothing is suggested; Bolt and Comet are ticked together and placed in Aces' box (Enter on the box, with the filter hiding them), Comet is sent back and placed again (Space), and both are saved as parallels of Aces in one save. Per-attempt because the save is the claim. Before NEO-472 the prefix was `pg-multi-<worker>-<ATTEMPT_ID>`; those sets may still stand on old deployments. |
| `pg-reject-` | `tests/set-selector/parallel-grouping-reject-parallel.spec.ts` (also `-${ATTEMPT_ID}`) |
| `pp-` | `tests/set-selector/player-picker-create-custom-card.spec.ts` |
| `rnm` | `tests/set-selector/rename-selector-option.spec.ts` (NEO-667) — ONE set per attempt, `rnm<token>old` (single token from `ATTEMPT_TOKEN`), under the REAL `Baseball` › 2024 › `Topps`, renamed in-flow in place to `rnm<token>new`. Inside it the variant type `rnmvt<token><80-letter tail>` (renamed in-flow to `rnmvtx<token><tail>`, kindless to kindless) and a type titled `Base`, opened for rename and cancelled. Per-attempt because the set holds a Base (one per set). Nothing is deleted; the set stands. |
| `shelf-` | `tests/dashboard/real-shelf.spec.ts` (NEO-464, NEO-532, per-attempt: `shelf-<worker key>-<attempt>`) — set A under `E2E Test Sport <w>` › 2026 › `Topps` (drillToCustom), hand-made with no marketplace id; `Base` holds TWO cards: `1` added first and `2` added after set B's card, so the dashboard's New on NeonBinder must count both although another set's card landed between them. Nothing is deleted; the set and its rows stand. |
| `shelfb-` | `tests/dashboard/real-shelf.spec.ts` (NEO-532, per-attempt: `shelfb-<worker key>-<attempt>`) — set B beside set A (same sport, year and brand), hand-made, `Base` with ONE card `1`, added between A's two cards. The dashboard lists it as its own tile. Nothing is deleted; the set and its row stand. Neither prefix is a prefix of the other (`shelf-` vs `shelfb-`). |
| `snt-` | `tests/set-selector/set-no-team-carries-down-to-cards.spec.ts` (NEO-556, also `-${ATTEMPT_ID}`) — under `E2E Test Sport <w>` › 2026 › Topps (hand-made, no marketplace id, so nothing is fetched or looked up). `Insert` › `Base` holds four hand-added cards `781-<attempt>` .. `784-<attempt>` (card names `Nta<token>` .. `Ntd<token>`; each sticker caption is the long number, with `Base` only where that fits 20, never over 20, NEO-1056), one given the team `SNA<token>` on the way in. Per-attempt because the mark-existing run states EXACT counts (`Mark 1 teamless card No Team`, `1 card has a team, and keeps it.`). The set is saved as No Team in-flow, so the set row, its `Insert` and `Base` rows stand at No Team; all four cards are deleted at the end. |
| `snf-` | `tests/set-selector/set-no-team-turns-off-and-reaches-new-rows.spec.ts` (NEO-556, also `-${ATTEMPT_ID}`) — under `E2E Test Sport <w>` › 2026 › Topps (hand-made, no marketplace id, so nothing is fetched or looked up). The set is saved as No Team BEFORE any row exists, then `Insert` › `Base` is made beneath it (copy-down) and holds four hand-added cards `791-<attempt>` .. `794-<attempt>` (card names `Nta<token>` .. `Ntd<token>`; each sticker caption is the long number, with `Base` only where that fits 20, never over 20, NEO-1056); the spec turns No Team off, puts the team `SNB<token>` on the `Base` row, and turns No Team back on, then turns it off on the set. Per-attempt because every step reads a row's exact answer. All four cards are deleted at the end; the set and its rows stand (the set ends with no team answer, `Base` at No Team). |
| `tls` | `tests/set-selector/sport-no-teams-stamps-no-team-so-the-card-makes-no-walk-stop.spec.ts` (NEO-426 on the NEO-645 walk, per-attempt, single token `tls<token>`) — under `E2E Test Sport <w>` › 2026 › `Topps` (drillToCustom), hand-made with no marketplace id, so the Sync is checklist-only and nothing is looked up. The spec turns the worker's custom SPORT's "No teams in this sport" on for its length (as do `sport-no-teams-bsc-no-team-answer-stamps-no-team-once-the-person-is-added` and `sport-no-teams-listing-team-holds-back-the-default`, each for its own length; a worker runs one spec at a time and each turns it off again, so the three never meet), pastes a three-row checklist into `Insert` › `Base` (cards `1` and `2`, the minted player `Teamless<token>`, a BLANK team cell; card `3`, the same player with the minted team `TLC<token>`), which the Sync commits; in the walk it creates the player (in the custom sport) on card `1`, presses "Apply to all cards printing" for him (reaching `2` and `3`) and creates the team on card `3`, then gives card `1` the minted team `TLW<token>` in the card editor, quick-adds card `4` for the same player, and turns the flag off again. Self-cleaning: its `afterEach`, on a second page, turns the sport's flag off if the body did not and deletes the four cards and the `Base`, `Insert` and set rows. |
| `plt` | `tests/admin/player-league-reaches-teamless-card.spec.ts` (NEO-792, per-attempt, single token `plt<token>`) — under `E2E Test Sport <w>` › 2026 › `Topps` (drillToCustom), hand-made with no marketplace id, so nothing is fetched or looked up. `Insert` › `Base` holds one quick-added card `792-<attempt>` linked to the minted player `Plp<token>` (made on Player Management in the custom sport), whose League is the minted `Plg<token>` (made on League Management in the custom sport). The spec turns the worker's custom SPORT's "No teams in this sport" on for its length, as the `tls` specs do (a worker runs one spec at a time and each turns it off again). Self-cleaning: the body, or its `afterEach` on a second page, turns the flag off and deletes the card; the set, its rows, the player and the league stand (this attempt's alone). |
| `WNA`, `WNB`, `wnm` | `tests/set-selector/set-name-fills-the-whole-set-team-and-league.spec.ts` (NEO-859, per-attempt, single tokens `WNA<token>`, `WNB<token>`, `wnm<token>`) — under `E2E Test Sport <w>` › 2026 › `Topps` (drillToCustom), hand-made with no marketplace id, so nothing is fetched or looked up; NOT Baseball, so the set has no default league and a league on it can only be the team's. `WNB<token>` (with a `Base`) is made before a team of that name exists; `wnm<token>` is only the set whose Team row mints the team `WNA<token>`; `WNA<token>` (with a `Base`) gets that team and its league (a scheduled fill that lands a moment after the set is made); `Deck WNA<token> Promos` holds the team among other words and gets the same. Opening the Set Up wizard on `WNB<token>` starts its run, which stands with no jobs. Then, with both teams on file, `WNA<token> WNB<token>` (two teams) under `Topps` and `WNA<token> Gold` under a hand-made brand `WNA<token>` (made by this spec through the Manufacturers column's "+ Custom"; its leading words are the team's name) are made, then `WNA<token> Rookies WNB<token>` under that brand, which gets `WNB<token>` (the brand's words do not count); the first two are read after that last fill lands and have neither team nor league. No cards; the sets and rows stand (per attempt, read by no other spec). |
| `stt-` | `tests/set-selector/set-team-carries-down-to-cards.spec.ts` (also `-${ATTEMPT_ID}`) — under `E2E Test Sport <w>` › 2026 › Topps, NOT Baseball: the New Team dialog's `League` combobox (NEO-307) then lists only leagues this worker minted, so its typed filters match exactly what the flow expects. It mints ONE league, `STL<token>L`, on STA's dialog and picks it back on STB's (see the minted-names table). Per-attempt because the cascade confirm's body is an EXACT card count. Its two cards are deleted at the end; the set, its `Insert` › `Base` rows and its three teams stand. |
| `tlfset` | `tests/set-selector/checklist-title-length-refused-and-trimmed-on-the-listing-title-tile.spec.ts` (NEO-101, NEO-645, per-attempt, single token `tlfset<token>`) — under the REAL `Baseball` › 2024 › `Topps` (drillToCustom), `Insert` › `Base`, three cards `#101`, `#102`, `#103` with the same over-long variation and the one minted team `TLF<token>` (`#103`'s title typed by hand); the walk's variation trim on `#101` is applied to the other two. Padded to fixed lengths (set to 18 characters, team to 15, with `x`) so every worker builds the same titles and each is asserted exactly (NEO-713), and never `tlf<token>`: a set name equal to its team's (`TLF<token>`, case-folded) is a repeat the generator leaves out of the title. Its cards end the attempt with no attention left (the Tidy Up walk saved `#101`, Apply to all trimmed the others). The walk's writes, Apply to all included, regenerate each card's title, so `#103`'s typed title is always overwritten (rebuilt from its fields, never left alone); the set stands. |
| `ttl` | `tests/set-selector/card-title-cut-order-and-set-name-in-titles-from-the-listing-title-tile.spec.ts` (NEO-535, NEO-609, per-attempt, a single token: `ttl<token>` padded with `x` to exactly 15 characters, so the title arithmetic is exact on every runner) — under the REAL `Baseball` › 2024 › `Topps`: the quick-add PlayerPicker searches the set's sport, where the reference catalogue's Baseball rows live. `Insert` › `Rw<token>` (a minted row padded to 14 characters, not `Base` as before NEO-609, so the level's own name and its `Insert` type name stay apart in every assertion) holds cards `Q9-1234567890123`, `H.9-1234567890123` (NEO-711: its period is a small trim), `91A-AA1234567890123456789`, `NB<token>-000…` (31 characters), `CH9-1234567890123` (given Case Hit), `D1`, `E1`, `K1`, `R1` (NEO-1099: given RC and SP), `F9-123456` and `G<token>000…` (31 characters); `Insert` › `Commemorative Anniversary Collectors Edition Hologram Series` holds card `C1` and a `Set name in titles` (`2024 Topps <set> Hologram Series`) on that row. `Insert` › `Patches` (NEO-713: a listed plural in a level's own name) holds card `P.9-P.123456789012345678`. Every card links the catalogue's **George Brett** (only READ); `D1`, `E1`, `K1` and `R1` each carry a team minted in the New team dialog (`Lc<token>`/`N<token>` with a Location, `Wh<token>` and `Fa<token>` without, and NEO-711's college team `Sc<token>`/`Ms<token>` filed in the reference catalogue's Baseball `NCAA` league, level College, which is only READ); NEO-852: in Team Management the `Wh<token>` team is given three short names for titles (an over-long one is refused first, nothing stored), and `E1` is regenerated from them on its Listing title tile (the cards before it in that walk are only Skipped); the NEO-645 Tidy Up walk records `C1` as "No team on this card" and its Listing title tile writes that row's `Set name in titles` (writes to this attempt's own rows only). Nothing is deleted: the set is the attempt's alone. Before NEO-609 the set was padded to 21 characters and the row was `Base`; before NEO-535 the prefix was `stn-` (one card `SN1` and a `Short name for titles` on `Base`); those sets may still stand on old deployments. |
| `sbf` | `tests/set-selector/signed-by-autofills-from-players.spec.ts` (NEO-693, per-attempt, a single token: `sbf<token>`) — under the REAL `Baseball` › 2024 › `Topps` (the quick-add PlayerPicker searches the set's sport): `Insert` › `Base`, ONE hand-added card `1` linked to the catalogue's **George Brett** (only READ), no marketplace id anywhere beneath it. Its features' Signed By is written, its AU chip turned on, its autograph format set (Sticker, None, On Card) and AU turned off again. The card is DELETED at the end; the set stands. Until NEO-693 the spec wrote card #300 of the shared 2024 Topps Chrome Base. |
| `prf` | `tests/set-selector/card-title-level-type-name-cut-quietly-tidy-up-cuts-are-a-listing-title-check.spec.ts` (NEO-609, per-attempt, a single token: `prf<token>` padded with `x` to exactly 15 characters, so the title arithmetic is exact on every runner) — under `E2E Test Sport <w>` › 2026 › `Topps` (drillToCustomSet; the custom sport makes no player lookup). Hand-made, so no marketplace side is resolvable beneath it. Its own variant type `Proofs` (the plural is the input under test: the title says it singular) with ONE level `Pre-Production Proofs Lazer Red` holding ONE card `PP-LR7` that links a player minted in the quick-add picker (`Bartholomew Qz<token>`) and a team minted in the New team dialog with no Location (`Tm<token>`); the card's print run is set to 25 and its cut title is marked seen with the Tidy Up walk's Save & next. Nothing is deleted: the set, the player and the team stand (per attempt, read by no other spec). |
| `prt` | `tests/set-selector/tidy-up-print-run-tile-flags-a-card-off-its-rows-print-run-and-uses-the-rows.spec.ts` (NEO-710, per-attempt, single token `prt<token>`) — under `E2E Test Sport <w>` › 2026 › `Topps` (drillToCustomSet), `Insert` › `Numbered Refractors` (too long for a sticker caption beside `#1 /99`, so the card's caption is `#1 Serial /99`, NEO-1056), all hand-made with no marketplace id. The insert's Print run (`defaultPrintRun`) is saved as 99; ONE hand-added card, `1` (card name `Serial`, no player, born No Team), is born /99, set to /50 in its drawer, then back to /99 by the Tidy Up walk's "Use /99". Nothing is deleted; the set, its insert and the card stand (per attempt, read by no other spec). Re-runnable without a re-seed. |
| `cpn` | `tests/set-selector/tidy-up-caption-tile-fixes-an-over-20-caption-by-hand-and-a-blue-caption-is-no-walk-stop.spec.ts` (NEO-831, per-attempt, single token `cpn<token>`) — under `E2E Test Sport <w>` › 2026 › `Topps` (drillToCustomSet), `Promo` › `Wavelength`, all hand-made with no marketplace id. FOUR hand-added cards; three with card names and no player: `1-WAVELENGTH-MATERIAL` `Overlongcaption` (born No Team; its 21-character number fits no fallback caption, so the generated one is pink, NEO-863, and is saved shorter in the walk), `3-WAVELONG` `Fab` (no team, answered "No team on this card" in the walk; the number is long so the level and number don't fit 20 and the caption falls back to number and name, NEO-1056), `102` `Mid` (born No Team, blue caption); and `5-WAVELONG` (NEO-860), no card name, two players made in the same custom sport (`Vo<token>`, `Zu<token>`, so no lookup), AU turned on, the format and "No team on this card" answered in the walk (caption `#5-WAVELONG` unsigned, then `#5-WAVELONG Dual AU`). Nothing is deleted; the set, its promo, the cards and the two players stand (per attempt, read by no other spec). Re-runnable without a re-seed. |
| `cwc` | `tests/set-selector/caption-words-reach-a-new-cards-caption.spec.ts` (NEO-856, per-attempt, single token `cwc<token>`) — under `E2E Test Sport <w>` › 2026 › `Topps` (drillToCustomSet), `Insert` › `Q<token>` and `Showstopper D<token>`, all hand-made with no marketplace id. FIVE hand-added cards with no team: `512-AB` and `513-AB` in `Q<token>` (card name `Pikeman`), and in `Showstopper D<token>` `514` and `515` (one player made in the custom sport, `Bo Montgomeryshire<token>`, so no lookup) and `516` (card name `Montgomeryshire<token>`). The Tidy Up walk is opened on them and only read (Skip, Save for later): an answer there would rebuild the caption under test. Its two caption words are the global table's ("Caption words" below) and are removed in a `finally`, which also clears that player's "Short caption name" (the body sets it and clears it). Nothing else is deleted; the set, its inserts, the cards and the player stand (per attempt, read by no other spec). Re-runnable without a re-seed. |
| `sfc` | `tests/set-selector/tag-added-on-admin-comes-off-a-typed-name-and-onto-the-card.spec.ts` (NEO-915, per-attempt, single token `sfc<token>`) — under `E2E Test Sport <w>` › 2026 › `Topps` (drillToCustomSet), `Insert` › `Base`, all hand-made with no marketplace id. TWO hand-added cards with no team, `1` and `2`, whose players are typed in the drawer's Edit names (`Ana Stp` + the token's last five characters, so the chip fits the title, with the attempt's own tag after it) and wait on a player: none is made, so no lookup. The tag is the global list's ("Tags" below) and is forgotten in a `finally`; `2` keeps it among its attributes, and the tag's chip and name in its title and description. Nothing else is deleted; the set and its cards stand (per attempt, read by no other spec). Re-runnable without a re-seed. |
| `upr` | `tests/set-selector/set-checklist-pr-suffix-becomes-unnumbered-print-run.spec.ts` (NEO-714, per-attempt, single token `upr<token>`) — under the REAL `Baseball` › 2024 › `Topps` (the cards link catalogue players), `Insert` › `Base`, all hand-made with no marketplace id. A pasted four-row publisher's checklist is the one source (checklist-only Sync, no Match Cards, no BSC): `1` "Gunnar Henderson PR25812" and `2` "Colt Keith PR: 25,812", each `No Team`; NEO-790: `3` "Aaron Judge (PR 5493)", `No Team`, and `4` "Mike Trout" with the team cell "Los Angeles Angels PR500" (the seed holds each name once, read only; the Angels are read only). The four cards are COMMITTED born with unnumbered print runs of 25812, 25812, 5493 and 500 (`4` linked to the Angels); `1`'s is edited to 7500 and cleared in its drawer. All four cards are DELETED at the end so no catalogue player keeps a card here; the set and its Base stand (per attempt, read by no other spec). Re-runnable without a re-seed. |
| `pow` | `tests/set-selector/parallel-with-its-own-checklist-section-builds-only-those-cards.spec.ts` (NEO-1107, per-attempt, single token `pow<token>`) — under the REAL `Baseball` › 2024 › `Topps` (the cards link catalogue players), an `Insert` type with `Arc` and its parallel `Sol Ice Red`, all hand-made with no marketplace id, so BSC is never asked. The set's checklist (a small foil × colour CSV built in memory) is KEPT; its section `Sol Ice Red` is the parallel's own. `Arc`'s four cards come from a checklist pasted on its leaf (`1` Gunnar Henderson, `2` Colt Keith, `3` Aaron Judge, `4` Mike Trout, each `No Team`); the parallel builds `1`, `2` and its own `2b` (Colt Keith's Bat Variation), `3b` (Aaron Judge's Bat Variation, printed on the plain `3` in the file) and `9` Jackson Chourio (Milwaukee Brewers, read only). No walk opens and no player is created. All nine cards are DELETED at the end so no catalogue player keeps a card here; the set, its rows and its checklist stand (per attempt, read by no other spec). Re-runnable without a re-seed. |
| `upd` | `tests/collection/card-detail-and-chase-show-unnumbered-print-run.spec.ts` (NEO-714, per-attempt, single token `upd<token>`) — under the REAL `Baseball` › 2024 › `Topps` (the cards link catalogue players), `Insert` › `Base`, all hand-made with no marketplace id. A pasted two-row publisher's checklist is the one source (checklist-only Sync, no Match Cards, no BSC): `1` "Gunnar Henderson PR25812" (born with an unnumbered print run of 25812) and `2` "Colt Keith" (none), each `No Team` (the seed holds each name once, read only). Card `1` is put on the worker's Want List and taken off again; both cards are DELETED at the end so no catalogue player keeps a card here; the set and its Base stand (per attempt, read by no other spec). Re-runnable without a re-seed. |
| `msl` | `tests/collection/inventory-myslabs-listing-and-sale.spec.ts` (NEO-749, per-attempt, single token `msl<token>`) — under `E2E Test Sport <w>` › 2026 › `Topps` (addCustomCard → drillToCustomSet), `Insert` › `Slabs`, all hand-made with no marketplace id: THREE hand-added cards `1`, `2` and `3`, each for a minted player (`Msla<token>`, `Mslb<token>`, `Mslc<token>`; the worker's own sport, so no lookup is made). Also mints a box `Msl<token>`. It lists cards 1 and 2 on the worker's own fake MySlabs seller (card 3 has no price of its own and is never listed, NEO-803) has card 2's slab taken down by a raised minimum (a Cancel first changes nothing) and put back up (NEO-973), and sells card 1 there (one paid MySlabs order stays stored on the worker's main account: MySlabs reports no shipped state; its Pick List line is pulled). Nothing is deleted: the set and cards stand; the copies, the box, the raised minimum and the MySlabs connection are removed by the flow. The sole writer of the set. |
| `mns` | `tests/collection/inventory-myslabs-in-person-sale-of-the-priced-copy-takes-the-slab-down.spec.ts` (NEO-973, per-attempt, single token `mns<token>`) — under `E2E Test Sport <w>` › 2026 › `Topps` (addCustomCard → drillToCustomSet), `Insert` › `Slabs`, all hand-made with no marketplace id: ONE hand-added card `1` for a minted player (`Mnsa<token>`; the worker's own sport, so no lookup is made). Also mints a box `Mns<token>`. It lists the card on the worker's own fake MySlabs seller, declines the take-down warning on Remove and on Take off sale (nothing moves), and sells one of its two copies in person (one paid in-person sale stays stored on the worker's main account; it is never on the Pick List). Nothing is deleted: the set and card stand; the copies, the common price, the box and the MySlabs connection are removed by the flow. The sole writer of the set. |
| `ebt` | `tests/collection/inventory-ebay-listing-title-over-80-is-held-then-requeued.spec.ts` (NEO-535) and its twin `tests/collection/inventory-ebay-listing-title-over-80-lists-once-shortened.spec.ts` (back in the suite with NEO-555: the fake publishes), both through `tests/collection/ebay-over-80-title-fixture.ts` — per-attempt, a single token: `ebt<token>` padded with `x` to exactly 21 characters, so the title arithmetic is exact on every runner, under the REAL `Baseball` › 2024 › `Topps`. Hand-made (no marketplace ids), `Insert` › `Commemorative Anniversary Collectors Edition Hologram Series` holds ONE card `C1` that links the catalogue's **George Brett** (only READ) and a minted team `EBT<token>` that plays in the catalogue's **Major League Baseball** (linked only, nothing written to leagues; NEO-569: the card takes its league from the team, so the listing is held only for its title); its stored title is 99 characters (no cut brings it under eBay's 80), which is the claim. The spec retypes it at 61 characters in the set builder. Also mints a box `Ebt<token>`. Nothing is deleted: the set and card stand; the copy, the common price, the box and the eBay connection are removed by the flow. The sole writer of the set; it lists on the worker's own fake eBay seller (see the Future Stars listing section). |
| `agt` | `tests/collection/inventory-ebay-signed-card-with-no-autograph-type-is-held-then-lists.spec.ts` (NEO-978, per-attempt, single token `agt<token>`), through `tests/collection/ebay-over-80-title-fixture.ts`'s `runHeldCardFlow` — ONE hand-made set under the REAL `Baseball` › 2024 › `Topps` (drillToCustom), `Insert` › `Prairie Skies`, no marketplace id; ONE card `C1` that links the catalogue's **George Brett** (only READ) and a minted team `AGT<token>` that plays in the catalogue's **Major League Baseball** (linked only, nothing written to leagues; NEO-569: the card takes its league from the team, so it is never held for a league). The card's AU chip is turned on with no autograph type, which is the claim (held from eBay), then On card is picked in its drawer and it lists. Also mints a box `Agt<token>`. Nothing is deleted: the set and card stand; the copy, the common price, the box and the eBay connection are removed by the flow. The sole writer of the set; it lists on the worker's own fake eBay seller (see the Future Stars listing section). |
| `etk` | `tests/collection/inventory-ebay-listing-thick-card-ships-as-a-3-oz-letter.spec.ts` (NEO-773, NEO-798, NEO-973, per-attempt, single token `etk<token>`) — ONE hand-made set under the REAL `Baseball` › 2024 › `Topps` (drillToCustom), `Insert` › `Heavy Stock`, no marketplace id; FOUR cards numbered `T<token>`, `U<token>`, `V<token>` and `W<token>` (minted, so the fake eBay item read names exactly one live listing), each linking the catalogue's **George Brett** (only READ) and a minted team `ETK<token>` that plays in the catalogue's **Major League Baseball** (linked only, nothing written to leagues; NEO-569: a card takes its league from its team, so `T`, `U` and `V` are never held for a league). `T`'s Card Thickness is set to 35 in its drawer; `W`'s own league is taken off in its drawer ("No league"), so eBay can't list it and a copy moved onto it takes a listing down (NEO-973). Also mints a box `Etk<token>`; one copy of `T` sits in the worker's Main binder for part of the flow. Nothing is deleted: the set and cards stand; the copies, the common price, the box and the eBay connection are removed by the flow (the copies and the connection after a failure too). The sole writer of the set; it lists on the worker's own fake eBay seller (see the Future Stars listing section). |
| `eta` | `tests/collection/inventory-ebay-listing-two-one-of-ones-each-list-under-their-own-title.spec.ts` (NEO-979, steps shared with `msa` in `tests/collection/one-of-one-copies.ts`; per-attempt, `eta<token>` with the token padded with `x` to 12 characters, so the title arithmetic is exact on every runner) — ONE hand-made set under the REAL `Baseball` › 2024 › `Topps` (drillToCustom), `Insert` › `Reel`, no marketplace id; ONE card `R1` that links the catalogue's **George Brett** (only READ) and a minted team `T<token>` that plays in the catalogue's **Major League Baseball** (linked only). Its print run is set to 1 after its first copy is listed, which is part of the claim. Also mints a box `Eta<token>`. Between listing and selling them, the first copy's only photo is removed and put back, so its listing comes down and goes up again (NEO-973), after eBay has refused to take both down and the seller has said each is down (NEO-982, steps shared with `msk` and `eqo` in `tests/collection/stuck-listing.ts`). Both copies are sold on the worker's own fake eBay seller (two shipped orders stay stored there); the common price, the box and the eBay connection are removed by the flow. Nothing else is deleted: the set, card and team stand. The sole writer of the set. Re-runnable without a re-seed. |
| `msa` | `tests/collection/inventory-myslabs-two-one-of-ones-each-list-and-the-sold-copy-leaves.spec.ts` (NEO-979, steps shared with `eta` in `tests/collection/one-of-one-copies.ts`; per-attempt, single token `msa<token>`) — under `E2E Test Sport <w>` › 2026 › `Topps` (addCustomCard → drillToCustomSet), `Insert` › `Reel`, all hand-made with no marketplace id: ONE hand-added card `NNO`, print run 1, named `Nova` + the token's last four characters (the worker's own sport, so no lookup is made; short so the title and its add-on fit eBay's 80). Also mints a box `Msa<token>`. It lists two copies on the worker's own fake MySlabs seller and sells one (one paid MySlabs order stays stored on the account; its Pick List line is pulled). The other copy, the common price, the box and the MySlabs connection are removed by the flow; the set and card stand. The sole writer of the set. Re-runnable without a re-seed. |
| `eqo` | `tests/collection/inventory-ebay-listing-lowered-quantity-refused-is-flagged-and-marked-fixed.spec.ts` (NEO-982, steps shared with `eta` and `msk` in `tests/collection/stuck-listing.ts`, the card made by `tests/collection/ebay-listable-card.ts`; per-attempt, single token `eqo<token>`) — ONE hand-made set under the REAL `Baseball` › 2024 › `Topps` (drillToCustom), `Insert` › `Reel`, no marketplace id; ONE card `Q<token>` that links the catalogue's **George Brett** (only READ) and a minted team `EQO<token>` that plays in the catalogue's **Major League Baseball** (linked only). Also mints a box `Eqo<token>`. It lists three copies as one listing on the worker's own fake eBay seller, which refuses to lower the quantity twice; one copy is added after the second (fault dropped by the flow, and by the afterEach on a failure). The eBay connection, the copies, the common price and the box are removed by the flow; the set, card and team stand. The sole writer of the set. Re-runnable without a re-seed. |
| `epf` | `tests/collection/inventory-ebay-publish-system-error-holds-one-card-by-name.spec.ts` (NEO-1177, the cards made by `tests/collection/ebay-listable-card.ts`; per-attempt, single token `epf<token>`) — ONE hand-made set under the REAL `Baseball` › 2024 › `Topps` (drillToCustom), `Insert` › `Reel`, no marketplace id; TWO cards: `A<token>`, linking the catalogue's **George Brett** and a minted team `EPA<token>`, and `B<token>`, linking the catalogue's **Ozzie Smith** and a minted team `EPB<token>` (both players only READ; both teams play in the catalogue's **Major League Baseball**, linked only). Also mints a box `Epf<token>`. It lists one copy of each on the worker's own fake eBay seller, which answers publishes with a system error twice over (faults dropped by the flow, and by the afterEach on a failure); the first card's two copies are sold there (one shipped order stays stored) and it is listed again. The eBay connection, the copies, the common price and the box are removed by the flow; the set, cards and teams stand. The sole writer of the set. Re-runnable without a re-seed. |
| `msk` | `tests/collection/inventory-myslabs-stuck-listing-is-flagged-and-marked-fixed.spec.ts` (NEO-982, steps shared with `eta`'s step 4b and `eqo` in `tests/collection/stuck-listing.ts`; per-attempt, single token `msk<token>`) — under `E2E Test Sport <w>` › 2026 › `Topps` (addCustomCard → drillToCustomSet), `Insert` › `Reel`, all hand-made with no marketplace id: ONE hand-added card `K1`, named `Kilo<token>` (the worker's own sport, so no lookup is made). Also mints a box `Msk<token>`. It lists one copy, twice, on the worker's own fake MySlabs seller, which refuses each take-down (fault dropped by the flow, and by the afterEach on a failure) until the slab is ended there. The copies, the common price, the box, the CARD (deleted in the Set Builder with its second slab still up, which is part of the claim) and the MySlabs connection are removed by the flow; the set stands. The sole writer of the set. Re-runnable without a re-seed. |
| `thk` | `tests/set-selector/update-cards-resolves-existing-cards.spec.ts` (NEO-773, per-attempt, single token `thk<token>`) — ONE hand-made set under the REAL `Baseball` › 2024 › `Topps` (drillToCustom), `Insert` › `Base`, no marketplace id anywhere beneath it; ONE hand-added card `#1` (card name `Patch`, no player, no team). The `Insert` variant type's Card Thickness is set to 25 (Base follows), then `Base` takes Card Thickness 130 and Print run 99 on its attributes panel, and Update Cards runs from the `Insert` type (one card re-checked against its own row, one checklist line), then once more with nothing to update. The card is DELETED at the end (and by the afterEach when the body went red after making it); the set, the type's 25 and Base's 130 and 99 stand. The sole writer of the set. |
| `kat` | `tests/set-selector/known-autograph-type-signs-the-card.spec.ts` (NEO-978, per-attempt, single token `kat<token>`) — ONE hand-made set under the REAL `Baseball` › 2024 › `Topps` (drillToCustom), `Insert` › `Base`, no marketplace id anywhere beneath it; TWO hand-added cards `#1` and `#2` (card names `Ink`, `Pen`, no player, no team). `Base` takes Autographed Sticker on its attributes panel between the two, Update Cards runs twice, and AU is toggled on card `#1`. Both cards are DELETED at the end; the set stands. |
| `svl` | `tests/set-selector/insert-sub-variants-column-only-when-it-has-some.spec.ts` (NEO-425) — ONE set per attempt, `svl<token>` (single token from `ATTEMPT_TOKEN`, which carries the runner), under `E2E Test Sport <w>` › 2026 › `Topps` (drillToCustomSet). Hand-made, so no marketplace side is resolvable beneath it and every wait is the 7 s budget. Inside it, under `Insert`, the flow creates three inserts, `svlhost<token>`, `svlsub<token>` and `svlleaf<token>`, then moves `svlsub<token>` under `svlhost<token>` with Group Parallels (one promotion, one Save). Per-attempt because that move is the claim: a retry must start with three top-level inserts and `svlhost<token>` holding no sub-variant. Nothing is deleted; the set stands. |
| `dsp` | `tests/collection/box-sorted-by-set-parallel-display-name.spec.ts` (NEO-816; per-attempt, single token `dsp<token>` from `ATTEMPT_TOKEN`) — ONE hand-made set under the REAL `Baseball` › 2024 › `Topps`, so the card form's PlayerPicker finds the reference catalogue's **George Brett** (only READ). `Insert` › `Anime` and `Insert` › `Anime Kanji`, the second grouped under the first by Group Parallels' one suggestion (Accept all); card `AK<token>` (George Brett, no team) under `Anime Kanji`. The spec types the Display Name `Kanji Script` on `Anime Kanji` in the attributes panel and clears it again. The insert and parallel names carry no token: the set is the attempt's alone. Nothing is deleted on the set (the debris); the collector's box and copy are removed through the UI. |
| `psn` | `tests/set-selector/insert-switch-parallels-name-themselves.spec.ts` (NEO-619) — ONE set per attempt, `psn<token>` (single token from `ATTEMPT_TOKEN`), under `E2E Test Sport <w>` › 2026 › `Topps` (drillToCustomSet). Hand-made, so no marketplace side is resolvable beneath it and every wait is the 7 s budget. Under `Insert`, the insert `psnpurple<token>` holds the parallel `psngold<token>` (moved there with Group Parallels); three hand-added cards, `1` on the insert and `2`, `3` on the parallel. The insert's "Parallels name themselves" switch is turned on, then off again before the flow ends. Nothing is deleted; the set stands. |
| `drn`, `drx` | `tests/set-selector/card-description-follows-renames.spec.ts` (NEO-535, per-attempt, single tokens) — ONE set per attempt, `drn<token>`, under `E2E Test Sport <w>` › 2026 › `Topps` (drillToCustomSet); the flow RENAMES it to `drx<token>` (so the set stands under its new name). Hand-made, no marketplace id anywhere beneath it. `Insert` › `Base` holds two cards, `71-<attempt>` and `72-<attempt>`, both linked to the minted player `Pold<token>` and team `Told<token>` (the player is made in the quick-add picker, in the custom sport, which has no Wikidata mapping, so no lookup is made); the flow renames the player (`Pnew<token>`, Players), the team (`Tnew<token>`, Team Management) and the set, reads card `71`'s Description after each, and leaves card `72`'s hand-written one alone. Nothing is deleted. Per-attempt because the renames are the claim: a rerun must start from the old names |
| `tp-` | `tests/set-selector/team-picker.spec.ts` |
| `tpr-` | `tests/set-selector/team-picker-ranks-by-set-context.spec.ts` (NEO-331) — under the REAL `Baseball` › 2024 › `Topps`: the picker ranks by the set's League feature, which is derived ONLY at the sport level for the four stick-and-ball sports (Baseball → "MLB"), so a synthetic sport would leave nothing to rank by. `Insert` › `Base`, whose checklist row is the picker's context. **Writes no card**: the whole flow runs in the quick-add form's TeamPicker, whose chips are local state, and cancels the form. Mints four teams and one league (see the team-names table); the set and its rows stand. Per-worker only. |
| `tpc-` | `tests/set-selector/team-picker-create-custom-card.spec.ts` |
| `vtk` | `tests/set-selector/variant-type-title-is-its-kind.spec.ts` (NEO-334) — ONE set per attempt, `vtk<token>` (single token: `ATTEMPT_ID` with its hyphens folded, which also carries the runner), under the REAL `Baseball` › 2024 › `Topps`. Hand-made, so neither marketplace side is resolvable at any level beneath it and its Base mapping answers "Nothing to link yet" without a round trip. Inside it the flow creates the variant types `Inserts` (renamed in-flow to `Insert`), `Parallel`, `vtkpro<token>` (renamed in-flow to `Base`) and `vtksec<token>`, the inserts `vtkins<token>` (under Inserts) and `vtkpar<token>` (under Parallel), and `vtksub<token>`, made as an insert under Inserts and moved under `vtkins<token>` by Group Parallels, so it is the sub-variant (NEO-425: an insert with none opens no Sub-Variants column, so Group Parallels is the only door to the first one). Per-attempt because the flow renames types and makes a Base: a retry in a set that already holds them would refuse the very creates it needs (one Base per set; singular/plural siblings refused). Nothing is deleted; the set stands. The kind words are deliberately NOT minted — they are the input under test, scoped by the per-attempt set. |
| `WOSet3-` | `tests/set-selector/new-chain-autopopulates-features.spec.ts` (under synthetic `E2E Test Sport N`) |
| `xb-` | `tests/set-selector/all-brands-view-lists-every-set.spec.ts` — its OWN sport `xb-sport-<worker>`, brand rows `Topps` / `Panini` under it in 2026 (hand-made, no ids), and one set under each: `xb-a-<worker>` (Topps) / `xb-b-<worker>` (Panini). Per-worker only (no count is asserted). **Never under `E2E Test Sport <worker>`** — it adds a brand row, see the fold note below. |
| `xsp-` | `tests/set-selector/card-player-picker-cross-sport.spec.ts` (NEO-313) — under the REAL `Baseball` › 2024 › `Topps` (the set's sport must be Baseball: the card's picker defaults to it and the flow switches it to Football); `Insert` › `Base`, one card `315-<attempt>` linking this worker's real recorded FOOTBALL player (`recordedNoMatchName`, NEO-413) as a guest, DELETED at the end. The set and its rows stand. |
| `xag-`, `xsrc-` | `tests/set-selector/cross-release-card-appears-in-guest-checklist.spec.ts` |
| `xbg-`, `xbs-` | `tests/set-selector/cross-release-import-reports-missing-numbers.spec.ts` |
| `xcg-`, `xsrc-` | `tests/set-selector/cross-release-hide-toggle-filters-guest-cards.spec.ts` |
| `xdg-`, `xds-` | `tests/set-selector/cross-release-unlink-keeps-card-in-home-set.spec.ts` |
| `xp-` | `tests/set-selector/custom-set-exists-elsewhere-offers-drill.spec.ts` — its OWN sport `xp-sport-<worker>`, brand rows `xp-<worker>-A` / `xp-<worker>-B` under it in 2026, and a set `xp-<worker>-<attempt> Chrome` under B. **It must never use `E2E Test Sport <worker>`** — see the fold note below. |

`xsrc-` is intentionally shared between the two cross-release flows that both
need the same guest-source set; it is still per-worker.

### Caption words (NEO-856): one global table, so every word is the attempt's own

Catalog -> Caption Words (`captionWords`) has no set, sport or owner: a row shortens
every caption made on the deployment while it stands, whichever worker makes it,
and the table holds at most 200 rows. The seed leaves it empty and nothing seeds
it. So a spec that writes there:

- puts its `ATTEMPT_TOKEN` in every word, never a real one ("Diamond King",
  "Dual", "Refractor"): a plain word would change the caption another worker's
  spec pins;
- never says a list is empty and never counts all of it;
- runs inside `withCaptionWordCleanup` (`support/caption-words.ts`), which removes
  its rows pass or fail.

A player's short caption name is not in this table: it is the "Short caption name"
field on his own record (/catalog/players), and it shortens only that player's cards.
Set it only on a player the spec made, never a seeded one (Pete Crow-Armstrong), and
pass him to `withCaptionWordCleanup` (`{ player }`), which clears it pass or fail.

Writers: `tests/admin/admin-caption-words-add-edit-remove.spec.ts` (`Aa<token> Crown`,
`Aa<token> Tide`, `Aa<token>d` renamed `Aa<token>e`; no player) and
`tests/set-selector/caption-words-reach-a-new-cards-caption.spec.ts` (`Q<token>`,
`D<token>`, and the short caption name of `Bo Montgomeryshire<token>`, a player it
makes, who stands without it).

### Tags (NEO-743, NEO-915): one global list, so a spec adds only tags of its own

Catalog -> Tags (`attributeTags`) has no set, sport or owner: while a tag is listed, it
comes off the end of every name fetched, pasted or typed on the deployment and is stored
on the card, whichever worker's spec does it. Its chip is a toggle in every card's drawer,
and one chip on two tags is one toggle that says both names. The starting tags are always
listed, with no row and no seed, so the list is never empty: the 17 staff codes (HC, TA, PC,
MAS...) read "Dropped from listings", the 13 card types their chip and name ("LL · League
Leaders"). MGR is NeonBinder's own chip, not a tag, and comes off a name too. So a spec
that writes there:

- adds only `ownTag(env)` (`support/tags.ts`): six capitals, `Z`, the worker's letter and
  the attempt's random number in letters (only capitals come off a name, so
  `ATTEMPT_TOKEN`, which holds digits, cannot be one); a second one is `ownTag(env, 1)`;
- gives it only `ownChip(env)` as its chip, NEVER a starting tag's: that would put its name on
  the LL toggle in every worker's drawers;
- NEVER edits or forgets a starting tag: another worker's checklist may be
  losing one at that moment, and a forgotten one stays off the list;
- never counts the list or says it is empty;
- runs inside `withTagCleanup`, which forgets its tags pass or fail.

Writers: `tests/admin/admin-tags-add-name-and-forget.spec.ts`,
`tests/set-selector/tag-added-on-admin-comes-off-a-typed-name-and-onto-the-card.spec.ts`,
and, for BSC's `MANU` and `SER2` only (chip `S2`),
`tests/set-selector/tidy-up-set-history-links-a-player-across-variants.spec.ts` (above).

### Adding ROWS to a shared column pushes other flows' controls under the fold

A per-worker custom SET is free. A per-worker custom **manufacturer, year or
sport row added under an ancestor other flows drill through is not** — it makes
that column taller for everybody.

The columns start at y≈380 (the Admin Tools block sits above them) and each row
is ~58px in the 1024×625 headless viewport, so a column's `Sync <X>` / `+ Custom`
buttons fall off the bottom at roughly the **fourth** row. `drillToCustom` (support/set-builder.ts)
waits for `Add custom <X>` **without scrolling** at several levels — a deliberate
guard against a CDP crash during re-render — so once those buttons are under the
fold the drill cannot recover and every consumer of that ancestor fails.

This is not hypothetical. `tests/set-selector/custom-set-exists-elsewhere-offers-drill.spec.ts`
originally created two brand rows under the SHARED `E2E Test Sport <worker>` ›
`2026`, which `drillToCustomSet` (support/set-builder.ts) pins 7 flows to. In PR #226 run 1
that took the Manufacturers column from one row (`Topps`) to three and broke
`team-picker-create-custom-card` — a flow with no relationship to it. The fix was
to give the flow its own sport.

**NEO-237 spends one of those rows in EVERY Manufacturers column:** the pinned
"All Brands" view entry sits above the data rows, so `E2E Test Sport <w> ›
2026` now shows two rows (the view, `Topps`) where it showed one, and the
`xp-` / `xb-` private sports show three. Not counted toward the search
threshold, never filtered, and no drill targets it by position — but it is
~58px of column everywhere. The first preview run of the suite is what
confirms `Add custom Manufacturers` still clears the fold in those columns;
if it does not, the fix is the product's (headroom), never a scroll in
`drillToCustom`'s unscrolled Level-3 wait.

**So: if a flow must create a row above SET level, give it a private ancestor.**
A private SPORT is the cheap one — the Sports column is long enough to render a
search input, every drill filters it first, and its list is capped by its own
`max-h-[400px]` scroller, so one more sport row is invisible to everyone.

## Team names (NEO-214)

`teams` is a GLOBAL table with no per-user scoping, and it is **empty at the
start of every run**: the scripted reset wipes it and nothing seeds a shared
fixture back in (NEO-214 deleted the "Seed Test Teams" button and the mutation
behind it, along with the "New York Yankees" / "New York Mets" rows the suite
used to lean on). A flow that needs a team therefore creates its own, and the
same registration rule as sets applies — **pick an unused prefix and add a row
here in the same commit**, so two flows never collide on a name.

Every one of these is created through the product, never seeded: TeamPicker's
`+ New team` row (`id: "New team <typed>"`) opens the **New Team dialog**, whose
`id: "Create team <composed full name>"` button calls `teams.findOrCreate` — on
whichever screen the flow is already standing. `/catalog/teams` has no "add a team" control
by design — it edits teams, it does not invent them — so a flow that needs a
team's COLOURS creates the team in a picker first and then colours it there.

**NEO-236 — a team name is now two columns.** `location` ("San Diego") is
optional and `name` ("Padres") is the nickname; the name the product shows
everywhere except the two admin master rows is the two composed. A prefix in
the table below is a NAME, and every flow here leaves Location EMPTY, so the
full name and the short name are the same string and every existing matcher is
unchanged. That is a fixture convenience, not the product rule: Location is
wherever a real team is from — city, state, region or school — and only a name
with no place in it ("Athletics", "Liverpool") is meant to ship blank. **`tests/admin/team-management-edit-a-team.spec.ts` is the one exception**:
it types `Loc${WORKER_INDEX}` into the Location box, so from the moment it
saves, its team answers to `Loc<w> TMT<token>` (heading, picker option,
chip, `Saved …` line, master-row `aria-label`) while the master row still
PRINTS `TMT<token>`. Any new flow that sets a Location must register it
here the same way, because the composed string is what every other surface
matches on.

That composed string is the ONE place a separator survives, and it is worth
being precise about why it is still safe. `nameNormalized` splits on
whitespace, so `Loc<w> TMT<token>` is indexed as two search terms — "loc\<w\>"
and "tmt\<token\>". The single-token rule protects the step where a flow types
a name **in order to create it** and then reaches for the `+ New team` row,
because a stray suggestion there covers the row and replaces the typed text.
That step still types `TMT<token>` alone; the second term arrives afterwards,
from a Save, and no flow anywhere types a name beginning "Loc", so it is never
queried. The suite's one deliberately multi-term query is the same flow's
full-name lookup at the bottom of the file, which exists to prove the typeahead
finds the composed row: it asserts on the exact composed option id
(`Add Loc<w> TMT<token>`) and never reaches for a create affordance, so a
suggestion cannot satisfy it by accident. Give a second flow a Location, or
type one into a picker before creating, and both arguments lapse — the
Location half would then need a per-attempt token of its own.

### NEO-236 — the review wizard's bulk add is about PLAYERS only

> **History (NEO-645).** The entity-review wizard this section describes, its
> steps and footers (`Confirm & Save`, `Skip remaining names`, `Add as New …`)
> and its helpers (`support/wizard.ts`: `advanceToSave`, `answerStepAsNew`)
> are retired. A fetch now saves its cards when Match Cards is confirmed, and
> the per-card Tidy Up walk (`support/tidy-walk.ts`) asks what is left. Kept
> for the reasoning only.

Jason, 2026-09-05: *"add all remaining as new should still process teams, it
should only apply to players."* The footer button is now
**`Add remaining players as new (N)`**, where N counts undecided PLAYERS, and
its sibling is **`Skip remaining names (N)`**, where N counts every undecided
row (skip still rules on teams — a skip creates nothing that could be filed
under the wrong league).

The consequence for flows: **the bulk tap no longer reaches the end of the
names on its own.** Every team the batch does not already hold — a checklist team name,
or a career team staged off a player's Wikidata history — gets its own
**New Team step** (`New Team: <name>`), because that step asks which LEAGUE and
the bulk path could only ever guess it from the enrichment's suggestion.

Two flows press that button — `tests/setup.spec.ts` (in its **Base** block only;
NEO-260 deleted the dead Insert and Parallel copies) and
`tests/set-selector/inserts-1996-score-one-nb-set-two-bsc-sources.spec.ts` — and each
now answers those steps with the same loop.
`tests/set-selector/signed-by-autofills-from-players.spec.ts` used to be the third; it
pressed the button inside a self-heal fallback that NEO-260 removed (see its
entry under the sole-writer notes):

```yaml
- repeat:
    times: 250
    while:
      notVisible:
        text: "Next \\(Enter\\)|.*Confirm & Save.*"
    commands:
      - runFlow:
          when:
            visible:
              id: "Add as New (Team|League)"
          commands:
            - tapOn:
                id: "Add as New (Team|League)"
```

> ⚠️ **ONE probe, keyed on the step's BUTTON — never one per step heading.**
> A `when: visible` that resolves FALSE pays a full settle; one that resolves
> TRUE costs a fraction of a second. Measured on the same loop, same flow, two
> CI runs: with a single `New Team: .*` probe that was true every iteration the
> loop cost **80.8s** (22 iterations, 7.6s of probing); adding a second
> `New League: .*` probe that was false in 23 of 29 iterations took it to
> **294.9s** — **+214s, of which +192s was probe overhead** and only 11.5s was
> the six league taps it existed to do. That regression alone pushed
> `inserts-1996-score…` from 386s past the runner's 600s `FLOW_TIMEOUT_SEC`.
> Key on something PRESENT whenever there is work, and the loop stays cheap.
>
> **`(Team|League)`, never `(Player|Team|League)`.** The id is a regex over the
> button's accessible name. A player row the bulk left undecided is an
> ambiguous same-name row — two NB players already carry that name and the
> wizard is asking which is on the card. `Add as New Player` there mints a
> third one silently, the exact failure NEO-254 exists to remove. Left out of
> the matcher, the loop runs out and the wait after it fails loudly instead.

> ⚠️ **`times`, never `maxRuns`.** This snippet used to be written with
> `maxRuns:`, which is not in `YamlRepeatCommand` at all — an unknown property
> is a HARD parse error that kills the whole flow before command one, and that
> is precisely how the seed job once died with
> `Unknown Property: maxRuns at …/setup.yaml`. The schema is `times` (the
> runaway guard) and `while` (the intent), and they combine.

One tap per step, accepting the Location, Name and League the step already
shows — what an operator who agrees with the pre-fill would do. Keyed on the
TERMINAL state (the names-done footer not yet visible) rather than on a step
being visible, because players and their staged teams drain at the same time
and a loop keyed on `New Team:` exits the first time it catches the batch
between lookups. `times` is a runaway guard; the `extendedWaitUntil` on the
names-done footer after the loop is still the real gate.

> **NEO-335 Phase 2 — the names-done footer is TWO states.** With every name
> decided the wizard walks on to a teams step ("Cards with no team") and/or a
> titles step ("Card titles"), each with a footer `Next (Enter)` and no
> Confirm & Save, before its Save step ("Ready to save", `Save N cards?`,
> Confirm & Save). So the terminal state is
> `Next \(Enter\)|.*Confirm & Save.*`, and
> `advanceToSave` (`support/wizard.ts`) walks the rest (Next
> on each, defaults kept) to the Save step.

> **It is `times`, not `maxRuns`.** This snippet published `maxRuns: 250`
> until NEO-260. `maxRuns` is not in Maestro's `YamlRepeatCommand` schema — it
> was invented — and an unknown property is a **hard parse error that kills the
> entire flow before a single command runs**, with a message pointing at a line
> nobody just edited. That is exactly how it took the seed job down once.
> Anyone who copy-pasted this block reproduced the outage the registry
> elsewhere describes. See the comment at `tests/setup.spec.ts`'s own loop.

### NEO-254 — a New LEAGUE step, and why no flow covers it on its own

> **History (NEO-645).** The entity-review wizard this section describes, its
> steps and footers (`Confirm & Save`, `Skip remaining names`, `Add as New …`)
> and its helpers (`support/wizard.ts`: `advanceToSave`, `answerStepAsNew`)
> are retired. A fetch now saves its cards when Match Cards is confirmed, and
> the per-card Tidy Up walk (`support/tidy-walk.ts`) asks what is left. Kept
> for the reasoning only.

The bulk mints no league either (`decideAllRemaining` returns early on any
`row.kind !== "player"`), so a team whose enrichment names a league NB does not
have gets a **`New League: <name>`** step staged AHEAD of it, and later teams
pick the staged one. Its footer is `Add as New League`, `Skip — no league` (not
"not a league" — the string IS a league; skipping says this TEAM has none) and
`Link to Existing…`; its form is `New league name` (pre-filled), plus
abbreviation, level, years, aliases and a Wikidata id.

**There is no dedicated flow asserting that step, deliberately.** It is not
reachable cheaply:

* The wizard only opens off a REAL fetch, and a league step needs a team whose
  live enrichment names a league NB is missing. Nothing about that is
  deterministic — whether it appears depends on what Wikidata returns for
  whichever names settle first, and on which leagues earlier flows have already
  created in the same shared deployment.
* It is also self-erasing: the seed's Base sync now answers league steps, so by
  the time any later flow runs, the obvious leagues (MLB and friends) exist and
  no step is staged for them. A flow asserting "a league step renders" would
  pass on a cold preview and quietly stop exercising anything on a warm one —
  the worst kind of green.
* Reaching one on demand would mean a NEW real marketplace-backed set chosen
  for the leagues it surfaces, which is a 30–90s sync and needs owner sign-off
  every time (see **Adding a set**).

So the step is covered where it is deterministic: `NewLeagueForm.test.tsx`,
`NewLeagueForm.test.tsx` pins the form and the decision. What the three E2E flows owe
it is only that they ANSWER it — which is the loop above, and which is enough,
because a league step they cannot answer stops the batch dead and fails them.

**NEO-307 — the one deterministic route in: a league the operator TYPES.**
Everything above is about a step an ENRICHMENT raises. A step the operator
raises by picking `Create “<typed>”` in a team step's `League` combobox has
neither problem: the flow's league (a real competition from `recordedNoMatchName`,
NEO-413; a minted `Lg<token>` until then) is missing from every sport's
catalogue, and nothing earlier in the run can have created it.
`tests/set-selector/checklist-wizard-career-team-entry.spec.ts` does exactly that on its minted
first-team step, answers the `New League: <league>` step the walk
presents, reads `<league> (new)` back on the team, and discards the batch — so
the step is asserted live without a new real set and without writing a
`leagues` row.

**NEO-331 — a league step needs a LEVEL, and none is pre-pressed.** `Add as
New League` (and the picker form's `Add league`, and League Management's
`Create league …`) is held until one of the six level pills is pressed. Every
drain answers a league step through `answerStepAsNew` (support/wizard.ts),
which reads the step's kind off the footer button and presses `Other` — the
level the step pre-pressed before NEO-331, so a drained league carries what it
always did. A flow whose assertions depend on a level presses it itself
(`tests/set-selector/team-picker-ranks-by-set-context.spec.ts`'s `Minor`).

**NEO-331 — a league step needs a LEVEL, and none is pre-pressed.** `Add as
New League` (and the picker form's `Add league`, and League Management's
`Create league …`) is held (aria-disabled) until one of the six level radios is
pressed. Every drain answers a league step through `answerStepAsNew` in
`support/wizard.ts`, which reads the step's kind off its heading, presses
`Other` first and waits for the step to leave the screen — the level the step pre-pressed before NEO-331, so a
drained league carries what it always did (the seed's Base wizard drain adds
the "Major League Baseball" league this way, abbreviation MLB). A spec whose
assertions depend on a level presses it itself (`team-picker-ranks-by-set-context`'s
`Minor`).

**Do not answer these with a seed.** `e2e-baseline.sh` says it outright —
NEO-214 removed the seed-teams fixture — and the standing rule is that E2E
fixtures come from the UI. Creating a real set's worth of teams through Team
Management first would cost far more wall-clock and would exercise the wrong
screen.

Two consequences worth knowing before writing a picker step:

* The typeahead matches and de-duplicates on the COMPOSED name, so typing a
  full name finds a split row and suppresses the create row. Reach for
  `id: "Add <full name>"`, not `id: "New team <full name>"`, once a row with
  that composed name exists.
* **Creating a team is TWO steps now (NEO-236).** The popover holds ONE create
  affordance — a row reading `+ New team "<typed>"…`, accessible name
  `New team <typed>` — and taking it OPENS a portalled dialog. The dialog is
  headed `New team: <typed>` and asks the three questions a `teams` row needs:
  `New team location (optional)`, `New team name` (pre-filled with the typed
  text) and a `League` combobox (NEO-307: one input, accessible name exactly
  `League`, over a listbox whose options read the sport's league names,
  `<name> (new)` for a league the batch staged, `Create <name>` for an
  enrichment suggestion NB lacks, `Create “<typed>”` ONLY when the typed text
  matches nothing (no league name, alias or abbreviation, staged league or
  suggestion contains it) — in the dialog it opens the league form
  pre-filled, and `Add league` writes the row; in the wizard it stages a
  `New League:` step — and `No league`, always, unfiltered). NEO-326 removed
  the form's `Shows as:` preview and its Location help line, so the composed
  name is asserted through the Create button's accessible name (below) and,
  after the write, the chip or row that reads it. Drive the League as: tap
  `id: "League"`, type a STRICT substring of the option, tap the option by its
  exact text, then read the input back as `{id: "League", text: <label>}` —
  never type the whole label, or the input's own text answers to the tap. Its
  Create button keeps the accessible name every flow already used —
  `Create team <composed full name>` — so the only change to an existing flow is
  the extra step that opens the dialog.
  * A flow that leaves Location blank and picks no League composes to exactly
    the typed name, which is why every matcher below is unchanged.
  * **Tap the dialog's Create button by `id`, never a second `pressKey: Enter`.**
    Create and Cancel are `NeonButton`s with an identical class string, and
    maestro-web re-finds the focused element by an XPath that falls back to that
    class — an Enter aimed at Create can land on Cancel.
  * The dialog is portalled to `document.body` at `z-[60]` and centred, so no
    scrolling ancestor can clip it. The POPOVER ROW still can: where the picker
    sits inside a short scroll box (the attention walker's `max-h-[70vh]` body,
    the bottom of the Players page's career editor), open the dialog with
    `pressKey: Enter` on the search input — guarded by
    `assertVisible: "No matches."` — instead of tapping the row.

Every name in this table is `<Prefix>${output.ATTEMPT_TOKEN}` — one
alphanumeric search token, no hyphen, underscore or space anywhere in it
(NEO-260). The token is derived once per flow, right after the launch gate:

```yaml
- evalScript: '${output.ATTEMPT_TOKEN = String(ATTEMPT_ID || Date.now()).split("-").join("")}'
```

`ATTEMPT_ID` is `<worker>-a<attempt>-<random>` — CI's `run-e2e-queue.sh` spells
the worker half `r<n>`, the local `run-e2e-smoke.sh` spells it `w<n>` — so
stripping its hyphens gives a token that is both per-attempt and per-worker: the
readability the old `${WORKER_INDEX}` prefix bought is folded INTO the token
rather than separated out by another hyphen. Strip the hyphens and use the
whole thing; never assume which letter the worker half starts with.

| Prefix | Owning flow | Notes |
|---|---|---|
| `CNAA`, `CNAB` | `tests/set-selector/checklist-attention-badge-fix-or-check-pill-filter-and-walk-agree.spec.ts` | two teams; CNAB is the born-linked card's alone, which is what makes its row assertion single-row |
| `CNAL` | `tests/set-selector/checklist-attention-badge-fix-or-check-pill-filter-and-walk-agree.spec.ts` | NEO-645: ONE team, `CNAL<token>` padded with `x` to 70 characters (one token, no Location), on card `704` alone, so that card's title has to give it up (the blue "listing title was cut short" badge) |
| `RXT` | `tests/set-selector/checklist-one-marketplace-match-cards-keeps-every-card.spec.ts` | RETIRED by NEO-413: the career team is a real recorded one-word club (`recordedNoMatchName`) |
| `RXO` | `tests/set-selector/checklist-one-marketplace-match-cards-keeps-every-card.spec.ts` | a HOCKEY team, `RXO<token>T`, created from the wizard's teams step through a line's "Other team…" picker and the New Team dialog it opens (NEO-335 Phase 2, C1), on the same card whose picker first proves the set-ranked `pittsburgh` search (NEO-518: the Penguins lead and Enter takes them, then this create replaces the pick); read back as `Remove team RXO<token>T` in a card drawer. Ends in a LETTER so no other attempt's longer token can contain it as a prefix (Convex search treats the last term as a prefix, which would turn the picker's `No matches.` into a match). Diverges from `RXT` at its third character |
| `CNAP` | `tests/set-selector/checklist-attention-badge-fix-or-check-pill-filter-and-walk-agree.spec.ts` | a PLAYER — the born-linked card #703's, created from the quick-add form's PlayerPicker ("Create player CNAP<token>") and read back from that card's drawer. The quick-add create path's one E2E since NEO-335 retired `set-fill-teams-from-teammate-card` (and its `ftl-`/`FTP`/`FTT` names). Diverges from CNAA/CNAB at its fourth character, and lives in `players.search`, not `teams.search` |
| `Tuptm` | `tests/set-selector/tidy-up-long-set-name-shortened-for-every-card-title.spec.ts` | NEO-645: ONE team, `Tuptm<token>` padded with `x` to 70 characters (one token, no Location), on card `904` of the attempt's `tuplongset` set, so its title still has to give the team up after the set name is shortened (the blue check beside the purple "Set name shortened to fit." note) |
| `Cnwa`, `Cnwb` | `tests/set-selector/tidy-up-team-tile-other-team-links-existing-teams-to-a-teamless-card.spec.ts` | NEO-645 (replaces `CNWT`): two teams `Cnwa<token>t` / `Cnwb<token>t`, Baseball, made in the card form's New team dialog on card `1`, then found by the walk's "Other team…" search. The trailing `t` keeps one attempt's name from being a search prefix of another's |
| `NBTeam` | `tests/set-selector/team-picker-create-custom-card.spec.ts` | created under `E2E Test Sport <w>`, not Baseball |
| `NBPlayer` | `tests/set-selector/player-picker-create-custom-card.spec.ts` | a PLAYER, not a team — `players.search` tokenises identically, and the row persists the same way |
| `Gw` | `tests/set-selector/checklist-wizard-link-commits.spec.ts` | RETIRED by NEO-413: the Football player is now a real recorded name (`recordedNoMatchName`) |
| `Gp` | `tests/set-selector/card-player-picker-cross-sport.spec.ts` | RETIRED by NEO-413 (real recorded Football name) |
| `Gm` | `tests/admin/player-sports-multi-sport-membership.spec.ts` | RETIRED by NEO-413 (real recorded Football name) |
| `PM` | `tests/admin/player-management-add-and-career-history.spec.ts` | the PLAYER this flow adds by hand (now a recorded real name, NEO-413); `PMU` below is the team it gives him and `PMT` the one it replaces. They diverge at their THIRD character, so neither name is a prefix of the other and neither picker can be answered by the other's row |
| `PMT` | `tests/admin/player-management-add-and-career-history.spec.ts` | the team held FIRST on the stint row and then swapped out through "Change team" (NEO-617); no stint is ever recorded at it |
| `PMU` | `tests/admin/player-management-add-and-career-history.spec.ts` | the team both stints are at: created first, cleared with its ×, then PICKED over `PMT` from the "Change team" search (NEO-617). Diverges from `PMT` at its third character, so neither search finds the other's row |
| `Pold`, `Pnew` | `tests/set-selector/card-description-follows-renames.spec.ts` | the PLAYER, before and after the rename (NEO-535), made in the worker's custom sport so no Wikidata lookup is made. Neither is a prefix of the other, so the collector's search for one never finds the other's text |
| `SLP` | `tests/spine-label/player-team-colors-default-to-longest-tenure.spec.ts` | the PLAYER; `SLA`/`SLB` are his two teams. This is the one flow that types a strict PREFIX of a minted name — see the prefix note below |
| `SLA`, `SLB` | `tests/spine-label/player-team-colors-default-to-longest-tenure.spec.ts` | coloured `#132448` / `#002d72` |
| `WNA`, `WNB` | `tests/set-selector/set-name-fills-the-whole-set-team-and-league.spec.ts` | NEO-859: two teams under `E2E Test Sport <w>`, no Location on purpose (the sets' names hold the team's bare name), both in the league `WNL<token>L` (minted from `WNA`'s New Team dialog; the trailing `L` as `STL`'s). `WNA` is made from the set `wnm<token>`'s Team row, `WNB` on Team Management. Both, and the league, stand |
| `STA`, `STB`, `STC` | `tests/set-selector/set-team-carries-down-to-cards.spec.ts` | three teams under `E2E Test Sport <w>`, diverging at their THIRD character so none is a prefix of another. Each carries the Location `Loc<token>` (typed into the DIALOG, never into a picker, so the composed `Loc<token> STA<token>` is never queried) — the same shape `tests/admin/admin-franchises-link-teams.spec.ts` gives its `Fr<token>A`/`Fr<token>B` pair, so `TMT` is no longer the only located team. STA is the set's first team, STB is card #2's hand-set override, STC is the set's replacement |
| `TLF` | `tests/set-selector/checklist-title-length-refused-and-trimmed-on-the-listing-title-tile.spec.ts` | kept SHORT on purpose: the name lands in a generated listing title measured against an 80-character cap. `TLF<token>` is 8-12 chars, 3 fewer than the `TLF-${ATTEMPT_ID}` it replaced and 4-8 fewer than the "New York Yankees" before that — the rename spends less of the budget, never more. Read the FIXTURE SIZING block in the flow before changing any name in it |
| `Told`, `Tnew` | `tests/set-selector/card-description-follows-renames.spec.ts` | the TEAM, before and after the rename (NEO-535), created in the New Team dialog under `E2E Test Sport <w>`. Neither is a prefix of the other |
| `TME` | `tests/admin/team-management-edit-a-team.spec.ts` | the throwaway PLAYER that flow creates on the way in, because a career editor is the only place outside the set-builder cascade where a team can be born. `TMT` below is the team it makes there; the two diverge at their third character |
| `TMT` | `tests/admin/team-management-edit-a-team.spec.ts` | the ONLY team in the suite with a `location` (`Loc${WORKER_INDEX}`), so once it saves its composed name is `Loc<w> TMT<token>` — see the composed-name note above for why the extra term is inert |
| `Alp` | `tests/set-selector/tidy-up-team-link-saves-the-printed-name-as-a-team-alias.spec.ts` | the throwaway PLAYER that flow creates to reach a career editor; `Ali` below is the team it makes there. The two diverge at their third character |
| `Ali` | `tests/set-selector/tidy-up-team-link-saves-the-printed-name-as-a-team-alias.spec.ts` | the team a checklist club is LINKED to; carries the Location `Loc<token>` (typed into the DIALOG, never into a picker), so the composed `Loc<token> Ali<token>` is what the link option, the Team tile's answered row and Team Management print. The link SEARCH types the single token `Ali<token>`. Its alias (the club's marketplace spelling) is removed again before the flow ends |
| `Pca` | `tests/set-selector/tidy-up-team-link-saves-the-printed-name-as-a-team-alias.spec.ts` | an ALIAS, not a team: typed into `Ali<token>`'s New Team dialog so the Team tile's inline New team alias-clash refusal (NEO-307) has a holder. Never searched; removed with the club's alias before the flow ends |
| `Atp` | `tests/admin/team-management-alias-across-eras.spec.ts` | the throwaway PLAYER (`Sam Atp<token>`) that flow creates in `E2E Test Sport <w>` to reach a career editor; `Ath` below is the pair of teams it makes there |
| `Ath` | `tests/admin/team-management-alias-across-eras.spec.ts`, `tests/set-selector/tidy-up-team-name-on-two-eras-links-the-players-era-with-no-stop.spec.ts`, `tests/set-selector/tidy-up-two-era-team-name-is-asked-on-the-team-tile-when-the-player-cannot-tell.spec.ts` | NEO-602: TWO teams per attempt in one sport, `Loc<token> Ath<token>` (Location `Loc<token>` typed into the DIALOG, 1968–2024) and `Ath<token>` (2025–present), which wears the older team's full name as an ALIAS (typed in Team Management in the admin flow, in the New Team dialog in the checklist flows). Every flow mints per attempt, each in its own sport (the token differs per spec and per attempt), so they never meet. The searches type the single token `Ath<token>` or a throwaway `Zzz<token>` (renamed in the dialog, as `admin-teams-two-eras` does), never the composed name. The admin flow moves the older team's start to 1969 on the way out |
| `Aka` | `tests/admin/team-management-alias-across-eras.spec.ts` | an ALIAS, not a team: the short second alias on `Ath<token>`. Never searched |
| `Ahp` | `tests/set-selector/tidy-up-team-name-on-two-eras-links-the-players-era-with-no-stop.spec.ts` | the PLAYER (`Rick Ahp<token>`), made in the flow's private sport `aes<token>` so no Wikidata lookup is made; his one stint (1979–1984) is on `Loc<token> Ath<token>`, and the pasted checklist's card names him |
| `Ahq` | `tests/set-selector/tidy-up-two-era-team-name-is-asked-on-the-team-tile-when-the-player-cannot-tell.spec.ts` | the two PLAYERS (`Nos Ahq<token>`, no stints; `Bot Ahq<token>`, stints 1979–1984 on `Loc<token> Ath<token>` and 2025–2025 on `Ath<token>`), made in the flow's private sport `aeq<token>` so no Wikidata lookup is made |
| `Ori`, `Bal`, `Bre`, `Mil` | `tests/set-selector/tidy-up-two-era-team-name-links-silently-when-a-card-with-no-career-abstains.spec.ts` | NEO-602 (the Orioles shape): TWO teams per attempt in the flow's private sport `aeo<token>`, `Bal<token> Ori<token>` (Location `Bal<token>`, 1954–present, the printed name is its own) and `Mil<token> Bre<token>` (Location `Mil<token>`, 1901–1902), which wears `Bal<token> Ori<token>` as an ALIAS typed into its New Team dialog. The searches type the single token `Bre<token>` or a throwaway `Zzz<token>` (renamed in the dialog), never a composed name |
| `Aho` | `tests/set-selector/tidy-up-two-era-team-name-links-silently-when-a-card-with-no-career-abstains.spec.ts` | the two PLAYERS (`Cur Aho<token>`, a 2023–2025 stint on `Bal<token> Ori<token>`; `Sil Aho<token>`, no stints), made in the flow's private sport `aeo<token>` so no Wikidata lookup is made |
| `Slt` | `tests/set-selector/tidy-up-same-name-teams-in-two-leagues-links-the-sets-league.spec.ts` | NEO-991: TWO Baseball teams per attempt with ONE full name, `Loc<token> Slt<token>`, both undated and told apart only by league (existing catalogue leagues Major League Baseball and NCAA), made in the career editor of the catalogue's Shohei Ohtani with each chip taken off and nothing saved on him. The first has Location `Loc<token>` and Name `Slt<token>`; the second is made with the whole name in Name (from a throwaway `Zzz<token>` search, renamed in the dialog) and split into Location and Name in Team Management. The searches type the single token `Slt<token>` or `Zzz<token>`, never the composed name |
| `Fut`, `Nic`, `Lcn` | `tests/set-selector/tidy-up-set-history-links-a-printed-team-with-no-stop.spec.ts` (was `checklist-wizard-set-history-links-a-team`, NEO-645) | NEO-424/NEO-602: TWO teams per attempt in the flow's private sport `aeh<token>`, both born in a card drawer's New Team dialog: `Fut<token>` (active from 2026, no location) and `Lcn<token> Nic<token>` (Location `Lcn<token>`, undated). The picker searches type the single tokens `Fut<token>` and `Nic<token>`, never a composed name |
| `H` (surname) | `tests/set-selector/tidy-up-set-history-links-a-printed-team-with-no-stop.spec.ts` (was `checklist-wizard-set-history-links-a-team`, NEO-645) | the PLAYER (`Sol H<token>`, the one-letter prefix keeping every title short; one stint `Fut<token>` 2025–, added once the team exists, so card #1 asks nothing), made in the flow's private sport `aeh<token>` so no Wikidata lookup is made; named on both checklist cards (the hand-added Base card carries the surname as its card name) |
| `Tfl`, `Tfm`, `Tfn` | `tests/set-selector/tidy-up-team-fill-writes-the-one-career-team-in-the-window.spec.ts` | NEO-645: THREE teams per attempt in the flow's private sport `tfs<token>`, each born in Player Management's career editor (New Team dialog, no Location): `Tfl<token>` padded with `x` to 70 characters (the `CNAL` trick: the filled card's title has to give it up, the blue stop that puts the filled card in the walk), `Tfm<token>` and `Tfn<token>` (both covering 2025) |
| `Tfp`, `Tfq` | `tests/set-selector/tidy-up-team-fill-writes-the-one-career-team-in-the-window.spec.ts` | the two PLAYERS (`Ann Tfp<token>`: one stint `Tfl…` 2020–2025; `Bob Tfq<token>`: `Tfm<token>` 2020–2025 and `Tfn<token>` 2025–2025), made in the private sport `tfs<token>` so no Wikidata lookup is made |
| `Tbx`, `Tbw`, `Tby`, `Tbv` | `tests/set-selector/tidy-up-team-fill-takes-the-players-base-team-never-another-inserts.spec.ts` | NEO-656: FOUR teams per attempt in the flow's private sport `tbs<token>`, each born in Player Management's career editor (New Team dialog, no Location) |
| `P`, `Q` (surnames) | `tests/set-selector/tidy-up-team-fill-takes-the-players-base-team-never-another-inserts.spec.ts` | the two PLAYERS (`Ann P<token>`: `Tbx…` 2020–2025 and `Tbw…` 2025–2025; `Bob Q<token>`: `Tby…` 2020–2025 and `Tbv…` 2025–2025; both careers are ties in 2025, so the career tier fills nothing), made in the private sport `tbs<token>` so no Wikidata lookup is made |
| `Tbi`, `Tbj` | `tests/set-selector/tidy-up-team-fill-takes-the-players-base-team-never-another-inserts.spec.ts` | the two hand-made INSERTS under `tbb<token>` |
| `Tkx`, `Tky` | `tests/set-selector/tidy-up-team-tile-keeps-the-chips-on-a-two-player-card-until-it-has-two-teams.spec.ts` | NEO-692: TWO teams per attempt in the flow's private sport `tks<token>`, each born in Player Management's career editor (New Team dialog, no Location); both players hold both (`Tkx…` 2020–2025, `Tky…` 2025–2025) |
| `Tkp`, `Tkq` | `tests/set-selector/tidy-up-team-tile-keeps-the-chips-on-a-two-player-card-until-it-has-two-teams.spec.ts` | the two PLAYERS (`Ann Tkp<token>`, `Bob Tkq<token>`), each with the stints `Tkx…` 2020–2025 and `Tky…` 2025–2025 (a career tie in 2025, so the commit fills nothing and the tile preselects nothing), made in the private sport `tks<token>` so no Wikidata lookup is made |
| `Ckt` | `tests/set-selector/card-type-chips-team-card-born-tc-and-in-the-title-and-description.spec.ts` | NEO-743: ONE Baseball team per attempt, `Ckt<token>` (no Location), made in the card form's New team dialog on card `#1` of the attempt's `ctk` set, so the card is born a team card (TC) |
| `Trt` | `tests/set-selector/card-drawer-team-named-card-takes-tc-when-its-typed-player-is-removed.spec.ts` | NEO-923: ONE team per attempt in the worker's custom sport, `Trt<token>` (no Location), made in the card form's New team dialog on card `#1` of the attempt's `trp` set, which is named after it |
| `Trp`, `Trs` | `tests/set-selector/card-drawer-team-named-card-takes-tc-when-its-typed-player-is-removed.spec.ts` | NEO-923: the PLAYER `Ann Trp<token>` (created in the card form's player picker in the worker's custom sport, so no Wikidata lookup) and the stadium card name `Trs<token> Stadium` |
| `Sbm` | `tests/collection/smart-binder-card-feature-team-cards.spec.ts` | NEO-743: ONE Baseball team per attempt, `Sbm<token>` (no Location), made in the card form's New team dialog on card `#1` of the attempt's `sbcf` set, so the card is born a team card (TC) |
| `MintedTeam` | `tests/set-selector/checklist-wizard-career-team-commits.spec.ts` | RETIRED by NEO-413 (real recorded one-word club) |
| `TPT` | `tests/set-selector/team-picker.spec.ts` | |
| `TPR` | `tests/set-selector/team-picker-ranks-by-set-context.spec.ts` | four teams `TPR<token>QZ` / `QY` / `QX` / `QW` (NEO-331), alphabetical order the REVERSE of their tier order: Z in Major League Baseball from 1958, Y in the minor league `TPRLg` below from 2000, X in Major League Baseball 1900–1957, W in no league from 1958. Z and X PICK the existing "Major League Baseball" in the New Team dialog's League combobox (an unanswered League leaves a team league-less since NEO-331); that row is the reference catalogue's on a catalogue preview (NEO-330: level Major, abbreviation MLB) and otherwise `tests/setup.spec.ts`'s (its Base wizard drain adds the New League step, level Other, abbreviation MLB), and this flow never creates it. The flow types the shared prefix `TPR<token>Q`, which ENDS IN A LETTER so no other attempt's longer token can prefix-match it and interleave its rows (a digit sorts before "Z"). `TPR` and `TPT` diverge at their third character |
| `TPRLg` | `tests/set-selector/team-picker-ranks-by-set-context.spec.ts` | RETIRED by NEO-413: the Minor league (load-bearing: it is what puts `TPR<token>QY` in tier 2) is a real recorded competition (`recordedNoMatchName`), created from Y's New Team dialog in **Baseball**; one per worker, so the flow is fresh-only |
| `ProbeTeam` / `TempTeam` | `tests/set-selector/checklist-wizard-career-team-entry.spec.ts` | RETIRED by NEO-413 (real recorded one-word clubs); never persisted, the flow discards its batch |
| `STL` | `tests/set-selector/set-team-carries-down-to-cards.spec.ts` | a LEAGUE, not a team, named `STL<token>L`: created from STA's New Team dialog (`Create “STL<token>L”` → `Add league`) under `E2E Test Sport <w>`, then picked as an existing league on STB's by typing `<token>L`. The trailing `L` is load-bearing: the create option appears only when the typed text is a substring of NO league, the token's random tail varies in length, so a bare `STL<token>` can sit inside an older attempt's name — a letter after the digits makes it contained in none. No flow deletes it, so one row per attempt stands in that worker's sport; nothing else types into that sport's League combobox except `No lea` |
| `Q`, `M` (Location `Sc`), leagues `Ly`, `Lh` | `tests/set-selector/league-split-season-and-high-school-level-shape-card-titles.spec.ts` | TWO teams under `E2E Test Sport <w>`, made in the card form's New Team dialog: `Q<token>` (no Location, no league) and `M<token>` with the Location `Sc<token>` (the school) in the league `Lh<token>s`. Each half is padded with `x` to one length and holds the attempt's token, and the picker is only ever typed the name half, so neither meets another attempt's team. Both leagues are made on League Management. All stand (nothing deletes a team or a league) |
| `SNA` | `tests/set-selector/set-no-team-carries-down-to-cards.spec.ts` | ONE team under `E2E Test Sport <w>`, typed into the quick-add form's picker and its New Team dialog (no Location, no league), then picked back as an existing option from the card drawer's picker. No other team in the spec, so no prefix to dodge; it stands (nothing deletes a team) |
| `SNB` | `tests/set-selector/set-no-team-turns-off-and-reaches-new-rows.spec.ts` | ONE team under `E2E Test Sport <w>`, created from the Attributes panel's picker and its New Team dialog (no Location; League answered `No league`), applied to the `Base` row, then replaced by No Team. It stands (nothing deletes a team) |
| `Lg` | `tests/set-selector/checklist-wizard-career-team-entry.spec.ts` | RETIRED by NEO-413 (a real recorded competition), staged and discarded; `tests/admin/league-management-add-and-edit.spec.ts` likewise takes a real recorded league |

### ⚠️ A name typed into a team picker must be a SINGLE search token

`teams.search` is a Convex SEARCH index: it matches on TOKENS split at
non-alphanumerics, not on substrings. So `CareerTeam-<attempt>` tokenizes to
["CareerTeam", "<attempt>"] and matches **any** persisted team sharing the
leading word — the per-attempt suffix buys nothing.

That is how CI run 34050688656 broke two flows at once. The committing
career-team flow persisted `CareerTeam-4180`; the read-only sibling then typed
`CareerTeam-9351`, the suggestion list offered 4180, its dropdown covered
"+ Add", and the tap landed on the suggestion — which REPLACED the typed name.
Renaming only the writer is NOT enough: reproduced locally, typing
`CareerTeam-w7a26340` with `CareerTeam-4180` still in the table failed
identically.

**The rule: every minted team or player name is separator-free**
(`MintedTeam<token>`, `TPT<token>`, `NBPlayer<token>`), so it is one token
nothing else can share. **This holds without exception, for every name in the
table above.**

The exception this section used to grant — that `TMT-`/`PMT-`/`SLA-`/`CNAA-`/
`TPT-`/`NBTeam-`/`TLF-` could keep their hyphens because "each is created and
consumed inside one flow that also removes it" — was simply **false**, and
NEO-260 retired both the claim and the names. **Nothing removes them.** There is
no delete-team (or delete-player) affordance anywhere in the product: the only
deletes in the codebase are the armed internal reset batches
(`selectorOptions:resetTeamsBatch` / `resetLeaguesBatch`, reachable only through
`e2e-baseline.sh reset`). The TeamPicker's `Remove team <name>` control **unlinks** a team
from a card; the row it points at is untouched.

So every team a flow creates stands for the **whole run**, on the one Convex
preview a pool of concurrent runners is draining a shared queue against. A name
another flow could type is therefore visible to that flow the moment it exists —
which is exactly what run 34050688656 was, two flows in the SAME run. (The
`seed` job's scripted reset does wipe `teams` at the START of each run, so the
rows do not survive from one run into the next; that is the only thing that ever
clears them, and it is no help at all against the run they were created in.)

**And derive the token from `${ATTEMPT_ID}`, not `output.ATTEMPT_ID`.** The
runner injects it with `-e ATTEMPT_ID=…`, which Maestro exposes as the binding
`${ATTEMPT_ID}`; it never populates `output.ATTEMPT_ID`. The older idiom
`output.ATTEMPT_ID || String(Date.now()).slice(-4)` therefore ALWAYS fell
through to a 4-digit value that recycles every ten seconds, so two runners
collided constantly. Correct form:

```yaml
- evalScript: '${output.ATTEMPT_TOKEN = String(ATTEMPT_ID || Date.now()).split("-").join("")}'
```

**Always per-ATTEMPT, not just per-worker.** `+ New team <name>` is offered only
while no team of that name exists, so a name a previous attempt left behind
renders `Add <name>` instead and the create step reaches for a control that is
not there. (`ATTEMPT_ID` carries the worker half before its first hyphen, so
stripping the hyphens keeps the worker inside the token — which is why no name
needs a separate `${WORKER_INDEX}` prefix any more.)

**Players follow the same rule** — `players` is global, equally empty, and
`players.search` is the same kind of index. Every minted player name in the
suite is separator-free and registered in the table above: `NBPlayer`
(`tests/set-selector/player-picker-create-custom-card.spec.ts`), `PM`
(`tests/admin/player-management-add-and-career-history.spec.ts`), `SLP`
(`tests/spine-label/player-team-colors-default-to-longest-tenure.spec.ts`) and the
throwaway `TME` that `tests/admin/team-management-edit-a-team.spec.ts` needs in order to reach
a career editor at all. There is no exception left, and no new one is coming: a
new player name is `<Prefix>${output.ATTEMPT_TOKEN}` like every team name.

**Typing a PREFIX of a minted name is still allowed — and it is still one
token.** One step in the suite does it deliberately: the spine designer's player
search in `tests/spine-label/player-team-colors-default-to-longest-tenure.spec.ts` types the bare
`SLP` and then taps the full `SLP<token>`, because maestro-web reports an
input's value as its text, so a full-name query would make the search box answer
to the same string as the option under it and the tap could land on the box. A
prefix of a single token still searches: Convex prefix-matches a query's LAST
term, which in a one-token query is the whole query. Two things bound how much
of the name a prefix may assume. It must be a prefix under BOTH runners —
`run-e2e-queue.sh` builds `ATTEMPT_ID` as `r<n>-a<attempt>-<random>` while
`run-e2e-smoke.sh` builds `w<n>-a<attempt>-<random>`, so nothing past the flow's
own literal prefix is portable — and whatever it narrows to must be confirmed by
a FULL-name assertion straight afterwards, because a prefix on its own no longer
identifies the attempt.

## Read-only consumers of the shared real set

These flows drill to 2024 Topps Chrome and do not write its **cards, players,
teams or variants**. They are the reason the set must stay pristine.

- `tests/set-selector/base-mapping-cancel-recovers.spec.ts`
- `tests/set-selector/checklist-bsc-team-enrichment.spec.ts`
- `tests/set-selector/checklist-renders-rich-fields.spec.ts` (NEO-693: also opens Base card `#300b`'s drawer and reads its VAR chip and Card variation; NEO-743: reads `#300b`'s AS chip off and `#36`'s (Gunnar Henderson, BSC `ASR`) AS chip pressed; writes nothing)
- `tests/set-selector/checklist-search-narrows-and-clears.spec.ts` (NEO-343 — Insert › Future Stars; types into the checklist search and clears it; writes nothing)
- `tests/collection/inventory-bsc-listing-2024-topps-chrome-future-stars.spec.ts` and `tests/collection/inventory-ebay-listing-2024-topps-chrome-future-stars.spec.ts` (NEO-475 — Insert › Future Stars; write only the signed-in user's own rows in NB and the worker's own fake seller's rows on BuySportsCards / eBay; see "2024 Topps Chrome › Insert › Future Stars — the marketplace listing fixture")
- `tests/profile/ebay-refusals-and-sign-out.spec.ts` (NEO-555 — Insert › Future Stars, the 4th and 5th cards; the same kinds of row as the eBay listing spec, desktop only)
- `tests/set-selector/drill-restores-from-url.spec.ts` (NEO-224 — picks rows and goes Back; writes nothing)
- `tests/set-selector/keyboard-only-drill.spec.ts` (NEO-224 — picks rows by keyboard; writes nothing)
- `tests/set-selector/multi-source-panel-opens-dialog.spec.ts` (NEO-325: also reads the Attach dialog's SportLots pane; ticks nothing)
- `tests/set-selector/reconcile-sportlots-twins-keep-their-own-ids.spec.ts` (NEO-325 — opens the `Parallel` reconcile, lets its Base check probe SportLots' pending sets, and never saves; see "SportLots twin names" below)
- `tests/set-selector/sets-base.spec.ts`
- `tests/set-selector/sets-resync-already-loaded.spec.ts`
- `tests/set-selector/topps-chrome-marketplace-read.spec.ts`
- `tests/collection/add-edit-remove-copy.spec.ts` (NEO-358 — the collector's `/collection`: drills to Base, reads it, and writes ONLY the signed-in user's `collectionCopies` on one Base card, removing them all before it ends; see "The collection spec's card" below)
- `tests/collection/binders-move-fold-trade-want.spec.ts` (NEO-359 — the collector's My Binders: makes two binders, files copies on the FIRST THREE ordinary Base rows (same row choice as above), moves them between the binders, wants one, then deletes both binders and removes the copies; writes ONLY the signed-in user's `collectionContainers`, `collectionCopies` and `collectionWants`, never the set, its cards, players or teams)
- `tests/collection/smart-binder-find-cards.spec.ts` (NEO-362 — a smart binder: puts one copy each of the FIRST TWO ordinary Base rows (same row choice as above) in Main, makes a smart binder whose rule is the set, adds one through Find cards, turns the other down and back, keeps the binder sorted with empty slots, then deletes the binder and removes both copies; writes ONLY the signed-in user's `collectionContainers`, `collectionCopies` and `collectionBinderDeclines`, never the set, its cards, players or teams)
- `tests/collection/smart-binder-parallels-and-copies.spec.ts` (NEO-925 — a smart binder's Show every parallel and Take more than one copy, and Could fit offering a boxed card: Haves ONE copy each of the FIRST TWO ordinary Base rows (same row choice as above) in Main, makes a smart binder `Wall<token>` whose rule is its own per-attempt set `sbp<token>`, the set, and its own `sbq<token>`, in that order (see `sbp`, `sbq` under the per-attempt prefixes) and files the second Base card there through Find cards, boxes ONE copy of `sbp<token>`'s `Parallel` › `Wave<token>` card `#1` into Unsorted, Haves a second copy of the second Base row in Main, reads the dashboard's Could fit and the binder's pages, ticks both settings, then deletes the binder, removes every copy of the two Base cards through their drawers and types the Wave copy back to 0. `Parallel` › Gold Wave Refractors is only READ (its checklist's card count, and that no page of it is drawn while Show every parallel is off; its cards count toward the binder's need once it is on, whatever other parallel of the set is built): no copy of it or of any other 2024 Topps Chrome parallel, and no common price for it (see "2024 Topps Chrome › Parallel — the base-parallel build" below). Writes ONLY the signed-in user's `collectionContainers`, `collectionCopies` and the binder's own fits rows here, never the set, its cards, players or teams)
- `tests/collection/public-share-link.spec.ts` (NEO-360 — public share links: sets the signed-in user's public name, makes one binder, files one graded copy on the FIRST ordinary Base row (same row choice as above) and one raw copy with a front and back photo on the SECOND, shares the binder and reads it signed out, keeps it sorted with its empty slots shared and puts that back, then removes the copies and deletes the binder; writes ONLY the signed-in user's `publicProfiles`, `collectionContainers`, `collectionCopies` and `collectionCopyPhotos` (and their R2 objects in the dev bucket, which expires them), never the set, its cards, players or teams)
- `tests/collection/inventory-boxes-sell-take-off-sale.spec.ts` (NEO-364 — the collector's My Boxes: files three copies of the FIRST ordinary Base row in Main, makes a box, sells two into it from the drawer at a typed price (NEO-479) once Base, cleared first, has its 25¢ common price (NEO-844, left set), files the box's card into Row 2, takes one off sale, deletes the box (its copy drops into Unsorted) and removes the rest; writes ONLY the signed-in user's `collectionContainers`, `collectionCopies` and `variantCommonPrices`, never the set, its cards, players or teams)
- `tests/collection/inventory-checklist-quick-quantity.spec.ts` (NEO-364 — the inventory's Checklists: makes sure Base has a common price (NEO-844), types counts on the FIRST THREE rows of the Base checklist, two into Unsorted and one into a minted box (quick entry), adds one more of the first to the minted box and Undoes it, lowers them, Undoes, then types everything back to 0 and deletes the box; writes ONLY the signed-in user's `variantCommonPrices`, `collectionContainers` and `collectionCopies`)
- `tests/collection/inventory-checklist-row-reads-the-stock.spec.ts` (NEO-844 — what an inventory checklist row shows: sets the signed-in user's common price for Base to $0.25, files two graded copies and raw copies of the SIXTH ordinary Base row into Unsorted and a minted box from the drawer, reads the row and the Show filter (the EIGHTH ordinary row is only read, as a card with no copy), then removes the copies and deletes the box; writes ONLY the signed-in user's `variantCommonPrices`, `collectionContainers` and `collectionCopies`, never the set, its cards, players or teams)
- `tests/collection/inventory-common-price-held-in-the-drawer.spec.ts` (NEO-844 — the drawer's Add and Sell held for want of a common price: clears the signed-in user's common price for Base if one is set, files one copy of the SEVENTH ordinary Base row into Unsorted from the drawer, takes it off sale, sells it back, then removes it and clears the price; writes ONLY the signed-in user's `variantCommonPrices` and `collectionCopies`, never the set, its cards, players or teams)
- `tests/collection/inventory-search-hit-held-for-a-common-price.spec.ts` (NEO-844 — a "Search every card" hit held for want of a common price: clears the signed-in user's common price for Base if one is set, sets it to $0.25 from the hit's own row, boxes ONE copy of the TENTH ordinary Base row into Unsorted and types it back to 0, leaving the price; writes ONLY the signed-in user's `variantCommonPrices` and `collectionCopies`, never the set, its cards, players or teams)
- `tests/collection/change-version-finds-the-card-by-search.spec.ts` (NEO-946 — Change version to a checklist with no card of the copy's number: Haves ONE copy of the ELEVENTH ordinary Base row in Main, moves it to the Future Stars insert's **#FS-12 Christopher Morel** from the drawer, then removes it; never a box, so nothing can list, and never a parallel of this set; writes ONLY the signed-in user's `collectionCopies`, never the set, its cards, players or teams)
- `tests/collection/inventory-list-filter-sort-search.spec.ts` (NEO-364 — the Inventory list: stocks the FIRST THREE rows of the Base checklist through quick entry (two in Unsorted, one in a minted box), flags one Up for trade, narrows/sorts/searches the list, reads the collection's "Every card I own" count before and after (the hard line), then removes the three lines and deletes the box; writes ONLY the signed-in user's `collectionContainers` and `collectionCopies`)
- `tests/collection/owned-card-found-beyond-the-catalog-page.spec.ts` (NEO-794 — an owned card past the catalog search's first 50 matches: reads the Checklists search's 50 "chrome" hits, then boxes ONE copy into Unsorted through quick entry of the FIRST ordinary Base row numbered #221 to #299 (skipping #247, #257, #261 and #270, which other specs name) that those hits do not name, finds it with My Boxes' card hunt and the Inventory list's filter, and types it back to 0; writes ONLY the signed-in user's `collectionCopies`, never the set, its cards, players or teams)
- `tests/collection/owned-binder-card-found-beyond-the-catalog-page.spec.ts` (NEO-794 — the binder side of the same card: picks it the same way (the shared `owned-card-past-the-catalog-page-fixture.ts`), Haves ONE copy into Main from the Collection's Checklists, finds it with My Binders' card hunt and the Collection's "Every card I own" filter, reads My Boxes' hunt for its absence, and takes the copy off with its Have toggle; writes ONLY the signed-in user's `collectionCopies`, never the set, its cards, players or teams)
- `tests/collection/inventory-box-sort-by-set.spec.ts` (NEO-765 — a box sorted by set: mints a box `Sort<token>`, files one copy each of the FIRST TWO ordinary Base rows and of the 8th ordinary Future Stars insert row into it through quick entry, ticks Sort by set, types every count back to 0 and deletes the box; writes ONLY the signed-in user's `collectionContainers`, `collectionCopies` and `variantCommonPrices` (25¢ on each checklist that has none, NEO-844))
- `tests/collection/inventory-box-hunt-needs-a-common-price.spec.ts` (NEO-844 — My Boxes' card hunt holds an add for want of a common price: clears the signed-in user's common price for Future Stars if one is set, mints a box `Hunt<token>`, has Slot in of the 9th ordinary Future Stars row held, sets 25¢ in the note and files the ONE copy, then types it back to 0 and deletes the box; the common price stays; writes ONLY the signed-in user's `collectionContainers`, `collectionCopies` and `variantCommonPrices`)
- `tests/collection/inventory-box-settings-and-share.spec.ts` (NEO-804 — a box's Box settings and its public share link: sets the signed-in user's public name, mints a binder `Lnk<token>` (only its link name is read), mints a box `Bx<token>`, turns its Sort by set on and back off, has a too-long rename refused and renames it `Shr<token>` in its settings, files ONE copy of the FIRST ordinary Base row into it from the drawer at a price, location and note of its own, puts it in Row 1, has the binder's link name refused for the box, shares the box publicly and reads it signed out, switches it back to private, then removes the copy through the drawer and deletes the box and the binder; writes ONLY the signed-in user's `publicProfiles`, `collectionContainers`, `collectionCopies` and `variantCommonPrices` (25¢ on Base if it has none, NEO-844), never the set, its cards, players or teams)
- `tests/collection/inventory-common-price-and-min-price.spec.ts` (NEO-378 — the inventory's Checklists: clears the signed-in user's common price for Base if one is set, reads what that holds back (NEO-844), sets, changes and clears it, files one box copy of the FIRST ordinary Base row into Unsorted from the drawer, gives it a minimum price of its own, takes it off sale and sells it back at the common price, then at a price of its own (NEO-479), then removes the copy and clears the common price; writes ONLY the signed-in user's `variantCommonPrices` and `collectionCopies`, never the set, its cards, players or teams)
- `tests/collection/inventory-suggested-common-price.spec.ts` (NEO-1098 — an inventory checklist's suggested common price: reads the FIRST TEN ordinary Base rows' names and ids, connects the worker's seller to BuySportsCards (the fake) listing, puts a price for each of those ten on the worker's own fake seller sheet, starts and closes an empty scanner run on Base so NB reads them, then sets, undoes and clears the signed-in user's common price for Base; does that twice, for a suggestion of 32¢ and one of 18¢; mints a box `Seen<token>` that lists nowhere, boxes nothing in it and deletes it; adds one copy of the first of the ten to Unsorted (in-person by then), moves it to Main and removes it; writes ONLY the signed-in user's `collectionContainers`, `collectionCopies`, `variantCommonPrices`, `intakeRuns`, `priceGuideValues` and `priceGuideChecklists` (dropped when the sign-in is removed at the end), never the set, its cards, players or teams, and no BuySportsCards quantity)
- `tests/collection/add-cards-run-shows-the-prices-seen.spec.ts` (NEO-1098 — the prices seen on Add Cards' waiting cards: reads the FIRST TWELVE ordinary Base rows' names and ids, clears the signed-in user's common price for Base if one is set, connects and seeds the fake sheet as above, sets that common price from the run's "Common Prices" and undoes it, and runs three scanned pairs (recorded answers), then the first of them again, into a minted box `Sold<token>` that lists nowhere, on the whole set; no card is saved, both runs are closed and the box deleted; the same per-user rows only, never the set, its cards, players or teams, and no BuySportsCards quantity)
- `tests/collection/add-cards-holds-photos-until-set.spec.ts` (NEO-452 — Add cards: reads the seed's Base only to pick it as the run's set. Two photos for a minted box that does not list wait only for the set and go up with no common price for Base (NEO-975; the signed-in user's own is set, changed and cleared in Common Prices, `variantCommonPrices`, per user, never the variant row itself), its run is closed and the box deleted; two photos dropped on the Main binder with no set wait in the browser (nothing on the server), and picking Base starts an `intakeRuns` run that is closed with "Done adding photos". NEO-750: on Add cards' own checklist it boxes one copy of the FIRST ordinary Base row into the minted box and types it back to 0, then Haves the same row into Main under the run and Undoes it. Writes ONLY the signed-in user's `collectionContainers`, `collectionCopies`, `variantCommonPrices`, `intakeRuns` and the run's placeholder job; never the set, its cards, players or teams)
- `tests/collection/add-cards-top-level-tab.spec.ts` (NEO-931 — the top-level Add Cards tab: reads the seed's Base only to pick it as the run's set. Clears the signed-in user's common price for Base if one is set, mints a box `Tab<token>` that lists nowhere, holds two photos for it until Base is picked and sends them with no common price (NEO-975), sets Base's to 25¢ in Common Prices, boxes ONE copy of the FIRST ordinary Base row into it and Undoes it, clears the price again, Haves the same row into Main and Undoes it, and sends two photos into Main; both runs are closed with "Done adding photos", nothing is saved from either, and the box is deleted. Writes ONLY the signed-in user's `collectionContainers`, `collectionCopies`, `variantCommonPrices`, `intakeRuns` and the runs' placeholder jobs; never the set, its cards, players or teams)
- `tests/collection/add-cards-zip-all-rejected-explains.spec.ts`, `tests/collection/add-cards-photo-over-limit-says-too-big.spec.ts` and `tests/collection/add-cards-zip-partly-accepted-explains.spec.ts` (NEO-446, set pick added by NEO-452 — Add cards: each reads the seed's Base only to pick it as the run's set on the Main binder, then drops photos the preprocess service turns away (or, in the partly accepted zip, one lone side that never pairs), so nothing is ever matched against the set. Each writes ONLY the signed-in user's own `intakeRuns` run and its placeholder job; nothing is saved; never the set, its cards, players or teams)
- `tests/collection/copy-photos-add-replace-remove.spec.ts` (NEO-377 — a copy line's photos: marks the FIRST ordinary Base row Have, adds, replaces and removes front and back photos on that copy, removes the copy and Undoes it, then removes it for good; writes ONLY the signed-in user's `collectionCopies` and `collectionCopyPhotos` (and their R2 objects in the dev bucket, which expires them), never the set, its cards, players or teams)
- `tests/collection/copy-photo-upload-retry.spec.ts` (NEO-431 — a copy line's photo upload under forced storage failures: marks the FIRST ordinary Base row (same row choice as above) Have in Main and answers only the browser's PUTs of the image file to the photo store, the thumbnail's PUT going up beside it untouched (one 503 then success saves silently; 503 every time, 403, a network failure and a PUT held without an answer (page clock moved past each stall window: 2.5 s, 5 s, then the attempt timeout) give up with the collector copy and a log line without the address; in real time a held first image PUT is aborted after 2.5 s and retried on the bucket's own host, which saves with a timing log line (NEO-466)), then saves a back photo once storage recovers and removes the copy; writes ONLY the signed-in user's `collectionCopies` and `collectionCopyPhotos` (the successful saves reach the dev bucket, which expires them), never the set, its cards, players or teams)
- `tests/collection/add-copy-with-photos-never-stacks.spec.ts` (NEO-431 — the drawer's Add form takes photos: marks the FIRST ordinary Base row (same row choice as above) Have in Main, holds a front and back photo in the form, Cancels (they drop), adds with them as its own line beside the identical plain one, adds a third line identical to that one, then removes all three; writes ONLY the signed-in user's `collectionCopies` and `collectionCopyPhotos` (and their R2 objects in the dev bucket, which expires them), never the set, its cards, players or teams)
- `tests/collection/card-photo-viewer-rotate-crop-saved-copy.spec.ts` (NEO-481 — the card photo viewer on a saved copy's photo: marks the FIFTH ordinary Base row Have in Main, adds a front photo, turns it and saves (a new photo row), crops it by keyboard and saves, Undoes that, then removes the copy (a finally removes it on any failure); writes ONLY the signed-in user's `collectionCopies` and `collectionCopyPhotos` (and their R2 objects in the dev bucket, which expires them; replaced rows sweep after the hour), never the set, its cards, players or teams)
- `tests/collection/copy-photos-auto-crop.spec.ts` (NEO-988 — Auto crop on a saved copy's photos: marks the TWELFTH ordinary Base row Have in Main, adds a front and a back scan with a wide background, auto crops both, Undoes that, removes the back, replaces the front with a photo that is already just the card and auto crops it again (nothing changes), then removes the copy (a finally removes it on any failure); writes ONLY the signed-in user's `collectionCopies`, `collectionCopyPhotos` (and their R2 objects in the dev bucket, which expires them) and `photoEditTickets`, never the set, its cards, players or teams)
- `tests/collection/add-copy-with-photos-saves-both-at-once.spec.ts` (NEO-466 — the drawer's Add form saves a front and back photo side by side: marks the FIRST ordinary Base row (same row choice as above) Have in Main, holds a front and back photo in the Add form and answers only the browser's PUTs of the image files to the photo store (the first image PUT is held, every try of it; the thumbnails' PUTs go through), waits for the other photo's image PUT to start while it is held, lets it through, then reads "Added ... with its front and back photos." and removes both lines; writes ONLY the signed-in user's `collectionCopies` and `collectionCopyPhotos` (and their R2 objects in the dev bucket, which expires them), never the set, its cards, players or teams)
- `tests/collection/inventory-photo-line-quick-quantity.spec.ts` (NEO-431 — the inventory's Checklists: adds a copy of the FOURTH ordinary Base row (#4; the other collection specs use the first three) to Unsorted from the drawer with a front and back photo, reads its count as 1, raises it to 2 with the +, types 0, Undoes, then types it back to 0; writes ONLY the signed-in user's `collectionCopies` and `collectionCopyPhotos` (and their R2 objects in the dev bucket, which expires them), never the set, its cards, players or teams)
- `tests/dashboard/real-filed-since-last-visit.spec.ts` (NEO-464 — the signed-in dashboard's "filed since your last visit": makes one binder, adds one copy of the FIRST ordinary Base row (same row choice as above) to Main and moves it into the binder, backdates the signed-in user's own dashboard visit, reads the news, then removes the copy and deletes the binder; writes ONLY the signed-in user's `collectionContainers`, `collectionCopies` and `userProfiles.dashboardVisit`, never the set, its cards, players or teams)
- `tests/dashboard/real-new-listings.spec.ts` (NEO-464 review round 4 — New Listings: makes one box, adds one copy of the THIRD ordinary Base row into it with its own price, reads the dashboard's New Listings tile and the boxes' shelf, then removes the copy and deletes the box; writes ONLY the signed-in user's `collectionContainers` and `collectionCopies`, never the set, its cards, players or teams)
- `tests/dashboard/real-sync-status-and-sale.spec.ts` (NEO-464 review round 4 — the sync status and Out the Door: makes one box, adds one copy of the FOURTH ordinary Base row into it, seeds a test order and test sync records through `/testing/seed-dashboard` (the caller's own `marketplaceSales`, `listingOutbox` and `marketplaceListingSyncs` rows, marked as tests, on a marketplace the account neither lists on nor is polled for; a failed set, then the same set recovered by a later sync), clears them (an afterEach clears them, the copy and the box on a failure too), then removes the copy and deletes the box; never the set, its cards, players or teams, and never a marketplace)
- `tests/dashboard/real-sections-fill-in.spec.ts` (NEO-912 — Out the Door with every order shipped: seeds one SHIPPED BuySportsCards order, `shp<token>`, through `/testing/seed-pick-order?packing=1` (`seedPackingOrder`) that NAMES Base **#3** x1 of this set, with no box and no copy taken, and clears it with its other test orders through `/testing/seed-dashboard?clear=1` (an afterEach does the same on a failure); writes ONLY the signed-in user's `marketplaceSales`, never the set, its cards, players or teams, and calls no marketplace)
- `tests/dashboard/real-set-board-leads-with-totals.spec.ts` (NEO-912 — the set boards leading the dashboard: presses the collector's "Building this set" on this set's Base checklist and lets it go at the end, and seeds one SHIPPED BuySportsCards order, `brd<token>`, through `/testing/seed-pick-order?packing=1` (`seedPackingOrder`) that NAMES Base **#3** x1, with no box and no copy taken, cleared through `/testing/seed-dashboard?clear=1` (after a failure an afterEach clears the order and the failure reset takes the set off); writes ONLY the signed-in user's `collectionBuildingSets`, `marketplaceSales` and intake run, never the set, its cards, players or teams, and calls no marketplace)
- `tests/dashboard/real-sold-copy-photo-out-the-door.spec.ts` (NEO-851 — Out the Door draws a sold card with the collector's own photo: makes a box `Door<token>`, adds one copy of the SIXTH ordinary Base row into it from the drawer with a front photo, seeds one BuySportsCards order `door<token>` over that box through `/testing/seed-pick-order` (that card ×1, which takes the copy, and one line NB cannot tie to a card), reads the order's row on the dashboard, then clears the order and deletes the box (an afterEach does the same on a failure, and removes the copy if the sale never took it); writes ONLY the signed-in user's `collectionContainers`, `collectionCopies`, `collectionCopyPhotos` (the sold copy's photo row stays until the per-user reset; its R2 objects are in the dev bucket, which expires them), `marketplaceSales` and `variantCommonPrices` (25¢ on 2024 Topps Chrome Base if none is set, NEO-866, left in place, as other specs on this checklist do), never the set, its cards, players or teams, and calls no marketplace)
- `tests/dashboard/real-sync-report-to-crew.spec.ts` — MOVED OFF this set (NEO-720): it boxes a card of its own per-attempt hand-made set `rtc<token>` (see "Custom sets"), because an admin's close settles every open report on the same variant and platform whoever sent it, and the spec now closes, reopens and closes its report as the crew and the collector. It reads nothing of this set; the SIXTH ordinary Base row it left is `real-sold-copy-photo-out-the-door`'s since NEO-851.
- `tests/dashboard/real-sync-held-no-league-reported-from-card-panel.spec.ts` — MOVED OFF this set (NEO-592): it boxes a card of its own per-attempt hand-made set `nlg<token>` (see "Custom sets"), because `requests.crewClose` settles every open report on the same variant and platform whoever sent it, and `real-sync-report-to-crew` (SIXTH row, eBay, closed by the crew) closed this spec's report from another worker. It reads nothing of this set; the SEVENTH ordinary Base row is free again.
- `tests/dashboard/real-sell-and-take-off-sale.spec.ts` (NEO-464 — a card going up for sale and coming down, as the dashboard shows it: makes one box, adds one copy of the FIFTH ordinary Base row to Main, sells it into the box from its panel over the dashboard at a typed price and takes it off sale again, then removes the copy and deletes the box (an afterEach does the same on a failure); writes ONLY the signed-in user's `collectionContainers` and `collectionCopies`, never the set, its cards, players or teams)
- `tests/dashboard/real-shelf-box-overflow.spec.ts` and `tests/dashboard/real-shelf-starters.spec.ts` (NEO-464 — the dashboard's boxes shelf: make seven empty boxes, and one, then delete them (an afterEach does the same on a failure); write ONLY the signed-in user's `collectionContainers`, read no set, card, player or team)
- `tests/collection/inventory-pick-list.spec.ts` (NEO-500 — the signed-in Pick List: makes a box `Pick<token>`, stocks it through the inventory's Checklists with ONE copy of **#205 Shea Langeliers** (given a front photo), THREE of **#211 Owen White** and (NEO-522) ONE of the Future Stars insert's **#FS-17 Triston Casas**, then seeds two BuySportsCards orders over that box through `/testing/seed-pick-order` (`<token>a`: #205 ×2, #211 ×1, #FS-17 ×1 and one line NB cannot tie to a card; `<token>b`: #211 ×1 and one such line), marks lines pulled, ships both orders, types #211's last copy back to 0 and deletes the box; writes ONLY the signed-in user's `collectionContainers`, `collectionCopies`, `collectionCopyPhotos` (R2 objects in the dev bucket, which expires them) and `marketplaceSales` (the per-user reset clears them), never the set, its cards, players or teams, and calls no marketplace. **#205, #211 and Future Stars #FS-17 are reserved for it:** its "Last ones" marker reads every box copy of #205 (and of #FS-17) on the account, so no other spec may put any of them in a box. #FS-17 is a user's box copy only: it writes no Future Stars card, BuySportsCards quantity or listing, so the seller specs (which take the checklist's first rows) stay that set's sole writers. **#208 is reserved as the unboxed described line (NEO-509):** the first order's `listed=208:Listed<token>` line is an unmatched sale that DESCRIBES 2024 Topps Chrome #208, filed between #205 and #211 under "Not in NB", so no spec may box or matched-sell #208 on that account; a second `listed=:Nonum<token>` line has no number at all and stays under Can't find it)
- `tests/collection/inventory-ebay-unmatched-sale.spec.ts` (NEO-520 — an eBay sale NeonBinder did not list: makes a box `Ebay<token>`, stocks it through the inventory's Checklists with ONE copy of **#215 Nolan Arenado**, then seeds two eBay orders through `/testing/seed-pick-order?platform=ebay` (`<token>e`: one line titled `2024 Topps Chrome #215 Nolan Arenado Thing<token>`, which NAMES the boxed card on purpose to prove no title ties a line to a card; `<token>g`: one line with a 150-character unspaced title naming nothing; `<token>f`: one line with no title), reads them on the Pick List (NEO-590: the first under Baseball's "Sales NB didn't list" divider, since the title names the reference seed's NB player Nolan Arenado, the second under the Other band, the untitled one under Can't find it; no Not in NB chip) and the Sales tab, pulls the first, ships all three, confirms the box still holds its one copy, types it back to 0 and deletes the box; writes ONLY the signed-in user's `collectionContainers`, `collectionCopies` and `marketplaceSales` (the per-user reset clears them), never the set, its cards, players or teams, and calls no marketplace. **#215 is reserved for it:** no other spec may box or sell #215 of 2024 Topps Chrome Base on that account, and the title's `#215` is never matched to a card (the seeded line has no NB SKU, so no copy is lowered))
- `tests/labels/packing-list.spec.ts` and `tests/labels/get-postage-rate.spec.ts` (NEO-800 — the buyer's packing list and the Print Shipping order picker: seed SHIPPED BuySportsCards orders through `/testing/seed-pick-order?packing=1` (`seedPackingOrder`) that NAME cards of this set, with no box and no copy taken (`applied`, no `from`): packing-list's `pk<token>a` reads Base **#2 Colt Keith** x3, the Future Stars insert's **#FS-12 Christopher Morel** x1 and one line NB has no card for that describes **#230** by a minted name; its `pk<token>b` reads Base **#4**; get-postage-rate's `rate<token>` (on the `new-profile` account) reads Base **#3**. They write ONLY the signed-in user's `marketplaceSales` (the per-user reset clears them) and, for packing-list, that sale's link to the account's "Packing Fixture Buyer" label, which the spec takes off again; never the set, its cards, players or teams, no box or copy, and they call no marketplace. A sale names a card without reserving it: no copy moves, so #2, #3, #4 and #FS-12 stay free for the box and binder specs; they avoid the Pick List's reserved #205, #211, #208, #215 and #FS-17, and #1 (not one card on Base))
- `tests/labels/order-track-on-label.spec.ts` (NEO-810 — the order QR sticker and the order's tracking page: seeds one SHIPPED BuySportsCards order, `qr<token>`, through `/testing/seed-pick-order?packing=1&tracking=<number>` that NAMES Base **#2 Colt Keith** x2 of this set, with no box and no copy taken. It writes ONLY the signed-in user's `marketplaceSales` row (the per-user reset clears it) and that sale's link to the account's "Scan Fixture Buyer" label (`label-scans`); its `finally` deletes the sale, which takes the link with it. Never the set, its cards, players or teams, no box or copy, and it calls no marketplace.)

**One flow on this set is NOT read-only** (corrected NEO-260; NEO-773 moved
`set-attributes-reprint-toggle-rehydrates` (was `topps-chrome-add-feature`)'s Reprint toggle off the set onto its own hand-made set, prefix `rpt-`,
because a set-level feature save now follows down onto every row below holding the old value or
none, so each flip wrote Reprint across this set's rows while other specs read and built them; NEO-693 moved
`signed-by-autofills-from-players` off card #300 onto its own hand-made set, prefix `sbf`,
because turning AU on left #300 a pink AU card with no format for a few seconds, which a
parallel build in another shard refuses as a Base source, NEO-661). It is the **sole writer of what its row names** (its approval is in the row) and
does not touch the Base checklist itself:

| Flow | What it writes | Tolerance |
|---|---|---|
| `tests/set-selector/base-parallels-build-from-section.spec.ts` (NEO-321) | the CARDS of the first buildable base parallel under `Parallel` (measured first: `Sepia Refractors`; `Aqua Lava Refractors` on a 2026-12-08 seed), rebuilt from Base by the section's first run, then sent again by its second run as an add-only check (NEO-752: the spec's own collection copy of one of its cards makes that run check for new cards and replace nothing; since NEO-917 the first run already kept every card the marketplace lists, so it adds none; the copy is removed before the spec ends). Both runs stop after the one in flight | sole writer of those rows' cards; no queue flow reads any base parallel's cards; never writes Base, a player, a team or a row. Approved: Jason, 2026-10-04; two parallels (NEO-496): Jason, 2026-11-12 — see the section below |

**`tests/set-selector/signed-by-autofills-from-players.spec.ts` no longer self-heals an empty Base
checklist (NEO-260; since NEO-693 it no longer reads this set at all).** It used to carry a `when:`-guarded fallback that fetched
and COMMITTED the entire shared Base checklist when it found the set empty —
a write to a registered shared set by a flow entitled to two card fields and
nothing else, and one that converted a failed seed into a green run proving
nothing. `tests/setup.spec.ts` is the flow's documented precondition. The fallback
is now a single positive assertion that the checklist has cards, so an unseeded
run fails loudly instead of rebuilding a fixture the rest of the queue is
reading. **Do not re-add a self-heal branch to any consumer of this set: the fix
for an empty shared set is to fix the seed.**

### The collection spec's card — 2024 Topps Chrome › Base (NEO-358)

`tests/collection/add-edit-remove-copy.spec.ts` proves the real `/collection`
for a signed-in collector. It writes nothing to the set: its only writes are
that user's own `collectionCopies` (per account, cleared by the bootstrap
reset), and it removes every copy it adds through the UI.

**The card.** The FIRST Base row that reads `#N First Last` (two or more
words, one player, no variation) and is not `#300`. The spec reads the number
and player off that row's own accessible name (`Details for #N First Last`), so
the choice follows the seed; the number is **not yet measured** (record it here
after the first green run). It is a Base card, so it is not one of
`base-parallels-build-from-section`'s rows (that spec rebuilds a PARALLEL's
cards, and the parallel's cards are copies OF Base cards, never Base itself).
Not #300: its team is the one Base card still asked of BSC live (the seed leaves its checklist
row out), and until NEO-693 it was `signed-by-autofills-from-players`' sole-write card.

**Why copies on it are safe.** A card with a collector's copy cannot be
deleted: `deleteCard`, the checklist finalize, the parallel rebuild and the
subtree wipe all refuse or skip it. Checked 2026-10-23 that no spec in
`tests/` deletes a card of this set: the 22 specs that drill to Topps Chrome
(`drillToSet` / `drillToBaseVariant`) contain no card delete, and every
card-deleting path is a parallel rebuild (`base-parallels-build-from-section`,
which never touches Base) or a re-commit of a DIFFERENT set. The seed's reset
runs before any spec, and the global reset clears `collectionCopies` before
the cards (it is in the drain order ahead of `cardChecklist`).

**NEO-380.** `tests/profile/default-condition-setting.spec.ts` uses the same
card (the same rule): with the account's default condition set to Near Mint it
marks the card Have, reads the add form, and removes the copy again. Per user,
like every copy here; it writes nothing to the set, and it leaves the account's
default on Excellent.

**NEO-359.** `tests/collection/binders-move-fold-trade-want.spec.ts` uses the same rule
for the first THREE ordinary Base rows (it reads the names before writing, since
a card with two lines drops out of the ordinary-row match). It puts copies on
the first, a slotted copy (undone at once) on the third and a Want on the second,
all per user, and removes them again. It writes only binders (the collection has
no box; the inventory's boxes are NEO-364's three specs below). The same "a card
with a collector's copy cannot be deleted" protection applies while its copy
exists; the spec's copy lives only for the run.

**NEO-364.** The `tests/collection/inventory-*.spec.ts` specs put BOX copies
(`collectionCopies` whose home is a box, per user) on the first rows of the Base
checklist: `inventory-boxes-sell-take-off-sale` on the first ordinary row (3
copies, sold into a minted box, then removed), `inventory-checklist-quick-quantity`
on the first three checklist rows (typed to 0 before it ends) and
`inventory-list-filter-sort-search` on the first three (removed through the
drawer). NEO-765's `inventory-box-sort-by-set` puts one copy each on the first
two ordinary Base rows and the 8th ordinary Future Stars row (typed to 0 before
it ends). NEO-804's `inventory-box-settings-and-share` puts one copy on the first
ordinary Base row (removed through the drawer). NEO-844's `inventory-box-hunt-needs-a-common-price` puts one copy
on the 9th ordinary Future Stars row (typed to 0 before it ends). NEO-805's `inventory-box-shared-page-stacks` puts one copy each on
the 11th to 14th ordinary Base rows and the 11th to 13th ordinary Future Stars rows (typed to 0 before it ends).
Every box they make is minted from `env.ATTEMPT_TOKEN` (`Sale…`, `Qty…`,
`Lst…`, `Sort…`, `Bx…`/`Shr…`, `Stk…`, `Hunt…`) and deleted before the spec ends. The same copy-protection and
concurrency notes apply: copies are per user, each shard owns one account.
NEO-378's `inventory-common-price-and-min-price` puts one copy of the first
ordinary row in Unsorted (removed through the drawer), sells it through the
drawer's Sell panel at the common price and at a price of its own (NEO-479; the
panel never writes the common price), and sets, then clears, the user's own
common price for Base (`variantCommonPrices`, per user, never the variant row
itself).

**NEO-794.** `tests/collection/owned-card-found-beyond-the-catalog-page` and
`tests/collection/owned-binder-card-found-beyond-the-catalog-page` claim the
ordinary Base rows **#221 to #299** (less #247, #257, #261, #270): each owns one copy
of the first such row that the Checklists search's 50 "chrome" hits do not name (read
off the screen each run by `owned-card-past-the-catalog-page-fixture.ts`, so the choice
follows the seed's ranking), the first boxed into Unsorted and typed back to 0, the
second Haved into Main and taken off again. Both may pick the same row: copies are per
user, and each shard owns one account. No other spec names a Base number in that range (checked 2026-12-11); a new
spec wanting a numbered Base row should take one outside it.

**Concurrency.** Copies are per user and each shard owns one account, so no
two shards see each other's copies. The spec's search results and "every card
of this player" list are catalog reads, and cards other specs add or edit
(the autograph and dual-team inserts) change no row this
spec asserts on.

### 2024 Topps Chrome › Parallel — the base-parallel build (NEO-321) — approved: Jason, 2026-10-04

`tests/set-selector/base-parallels-build-from-section.spec.ts` proves the `Parallels of Base`
section live, so it presses `Build N parallels from Base` on the shared
anchor's `Parallel` variant type, confirms `Replace and build` (K ≥ 1 on every
run: the seed builds Gold Wave) and presses `Stop after this one` while the
first build is in flight. It cannot use a hand-made set: a parallel with no
marketplace ids is skipped, never built (NEO-239), so the build is only
reachable on real data. No new real set: the rows are the seed's.

**No spec may put a copy of any 2024 Topps Chrome parallel in a collection**
(a binder or a box, any worker) other than this spec's own NEO-752 collected
copy. "In a collection" counts every collector's copy, so another spec's copy
changes the section's summary this spec reads (CI, NEO-925: a Gold Wave copy
boxed by `smart-binder-parallels-and-copies` made it read "Aqua Lava
Refractors and Gold Wave Refractors are in a collection"). A spec that needs a
collected parallel card makes its own per-attempt parallel (`sbp`).

| What it writes | Who else reads it | Why that is safe |
|---|---|---|
| the cards of the FIRST buildable parallel in `Parallel`'s own child order (`getParallelsForBuild` sorts by `parent.children`) — measured: `Sepia Refractors`. The flow asserts `stopped after 1`, so a Stop that lands after that build finished (writing the next one too) fails the run by name | nobody in the queue: no flow opens a Topps Chrome base parallel's checklist except `tests/setup.spec.ts` (Gold Wave, before the queue starts) | the build reads Base (the source) and never writes it; copies take Base's existing players and teams, so `players` / `teams` gain no row |
| if Stop never comes: every buildable parallel in order, Gold Wave included, until the flow's browser closes (a client-side run, "stopped when you left") | the same nobody | the flow fails by name at `Base parallels — stopped after …` |

**The row is `Sepia Refractors`** — measured in CI run 37179999943 (PR
#305), the first green run: the flow typed `Sepia Refractors` into the
Parallels search from the ledger line it read, and Convex logged exactly one
`parallel_checklist_built` for the run (copied 300, left off 35, BSC +
SportLots). The order is the `Parallel` reconcile's save order, so it is
fixed per seed and moves only if the reconcile saves in a different order;
the flow still reads the name off the ledger at run time and never assumes
it, so a reorder changes the write set without failing the flow. To
re-check it, read the `Inputting text:` line after `Input text
${output.BUILT}` in the flow's `maestro.log`. If it is ever `Gold Wave
Refractors`, nothing breaks (see the table), but the seed's pagination guard
then reads a set this flow rebuilt mid-queue — harmless, since the seed has
already passed, but worth knowing when reading a Gold Wave screenshot.

**NEO-752 — the collected parallel (was NEO-496's blocked parallel).** After
the first run the flow marks ONE card of the parallel it just built (the first
ordinary row of its collector checklist, `#N First Last`) Have in the worker's
own Main binder through the real `/collection`. A parallel holding a
collector's card is never rebuilt: the section's summary names it (`<parallel>
is in a collection, so it only gets new cards.`), nothing is blocked, the
replace confirm counts the parallels with cards less that one, and a second
`Build N parallels from Base` run, stopped after the one in flight, sends that
parallel first and only checks it for new cards: `No new cards`, the parallel's
`Cards (N)` unchanged. NEO-917 is why there is never one to add: the first run
itself keeps the marketplace cards no Base card claims (`, N added that Base
doesn't have`, listed under `Added (N)` when the line is opened), and the flow
asserts the total is the line's leading count (NEO-1107: copies and added cards together). Measured 2026-12-19, SportLots
paused: `Aqua Lava Refractors`, 300 copied, 35 left off, none added, so on this
seed the `Added` list is proven by 2026 Bowman's Chrome, not here. The copy is per user (`collectionCopies`,
cleared by the bootstrap reset) and is removed through the card drawer in a
`finally`, after which the parallel's own row offers `Rebuild from Base` again
and no `Check for new cards`; the next run's first build rebuilds the parallel from Base again.
Writes: the first buildable parallel's cards, one collection copy for the run.

Concurrent Base writers: none since NEO-693 (`signed-by-autofills-from-players`, which
edited card #300's `autographed` / `signedBy` and its AU chip, now writes its own hand-made
set, prefix `sbf`). A copy taken while a Base edit lands is either copied with it or
skipped ("skipped — Base changed them mid-build"); the flow asserts neither the card nor
the count, only that N > 0 cards were built and that a copy's title names its parallel.

### SportLots twin names (NEO-325) — read-only on the shared anchor, plus one sole writer

SportLots lists distinct sets under one name, and since NEO-325 every place
that names a marketplace set adds its id when the name is repeated on that
side: `Make its own set: <name> (#<id>)`, `Remove <name> (#<id>) from <set>`,
`SportLots base candidate: <name> (#<id>)`, and in Attach sets `Toggle <name>
(#<id>)`. The form is the same on both sides (`#` + the marketplace id). A
name SportLots does not repeat is unchanged. An Attach sets BSC set row that
is already attached shows a visible `attached` marker (`aria-hidden`) and a
screen-reader sentence `<label> is already attached`; that sentence is TEXT
in an sr-only span, not an accessible name, so no `id:` selector can match it
(it was a role-less span's `aria-label` before the NEO-325 a11y pass). The
SportLots pane never shows the marker: it drops attached ids instead. When
two Ready sets in the Reconcile dialog share a TITLE (two promoted twins,
both titled with the bare name), every control on each row names the row by
the ids it maps — `Remove <name> (#A) from <name> (#A)`, `NeonBinder set name
for <name> (#A)` — then `, N of M` if the ids are identical too. Ids from one
marketplace stay bare (`(#A)`, `(#A, #B)`); a row holding ids from BOTH names
each side, BSC first: `<title> (BSC #x · SportLots #y)`. A unique title is
unchanged. Neither twin flow builds a mixed-side shared title: the read-only
flow's two rows are SportLots-only, and City Connect's two rows pair a BSC and
a SportLots set each but carry different titles (Series One / Series Two).

Jason, 2026-10-08, two rules both flows now assert: **a marketplace twin is
never auto-linked or auto-created** — it waits unattached in Reconcile's
Pending for the operator (column sync creates no row for one); and
**Reconcile blocks Save while two Ready sets share a title**, saying "Two
sets are both named “<title>”. Rename one so you can tell them apart." (curly
quotes since NEO-325's copy pass; the flows match each quote with `.`). Three
or more read "<N> sets are all named “<title>”. Rename them …", and a single
Ready set beside a saved row reads "There's already a set named “<title>”
under <Set › Type>. Rename this one …" (or "here" without a parent path);
every form ends "so you can tell them apart.", which is the tail the flows'
negatives match. Each clashing title field also carries its own line, "Same
name as another set. Tip: add the release, like “Series 1” or “Update”."
(DRAFT copy) — no twin-flow selector matches it.

#### Read-only: `tests/set-selector/reconcile-sportlots-twins-keep-their-own-ids.spec.ts`

Proves the names and filtering live with no new real set: 2024 Topps Chrome's
`Parallel` reconcile already receives SportLots' whole 2024 Topps list (the
adapter's insert level is the brand-year list, brand-stripped), and that list
holds a real twin. Promoting both twins gives two Ready sets with one title,
so it also proves the same-title block (message + blocked Save) and that
renaming one clears it. It never presses Save, and leaves through Cancel →
`Discard N set changes`. Since the Parallel reconcile's Base check (NEO-325,
2026-10-09) it also proves that check on the same list's second twin,
"Chrome Black Refractor": one id matches the Base and stays listed, the other
is set aside with its reason (table below).

| | |
| -- | -- |
| twin | "Chrome Update Sapphire" — SportLots ids **323331** and **326059** (USCS18…USCS346 vs USCS24…USCS345, interleaved, one card — USCS220 — in both: SportLots split one checklist across two ids) |
| neighbour | "Chrome Update Sapphire Black Sapphire Refractor" (326060), the row left when the filter narrows past the twins |
| measured | 2026-10-08, SportLots' public buyer search (each row's set id and set name): 824 sets with stock under "2024 Topps Baseball" hold three same-name pairs — this one, "City Connect Swatch Collection" (299607 / 307437) and its "… Black" (299608 / 307438). Only this one starts with "Chrome", so only it shows under the dialog's default SportLots prefix filter. The DEALER list the dialog reads holds one more "Chrome" twin the public search could not see (no stock on one side): "Chrome Black Refractor" (**305604** / **309103**), listed as `Chrome Black Refractor (#305604)` / `(#309103)` (live dialog, 2026-10-08). Since NEO-325 it is never auto-paired, so the seed's Topps Chrome `Parallel` reconcile saves **41** sets, not 42 (BSC `Black Refractors` stays in Pending; `base-parallels-build-from-section` pins 41). Since the Base check (below) the flow DOES match it, as claim 5's fixture |
| writes | none: the dialog is client state (promotions and the rename included), Save is never pressed, and the flow closes it with Cancel → Discard |
| base check (claim 5) | The dialog checks every pending set of this `Parallel` (a Parallel type by its title, NEO-334) against the saved Base — 335 cards — by first card and per-marketplace count (`lib/cards/base-match.ts`), and sets a mismatch aside behind the toggle `N that don't match the Base, SportLots` (the same name open or closed; `aria-expanded` carries the state, so the flow proves open and closed by the revealed row) with its reason, `Doesn't match the Base — …`. The flow types the twin's name and proves ONE NAME, TWO VERDICTS: **309103** stays listed with its row status `, matches the Base`, **305604** is set aside and, revealed, carries its reason. The ids are the planner's reading (309103 = the Topps Chrome Black Refractor parallel, 305604 = the Topps Chrome Black set) and are **NOT YET MEASURED**: pin them, and the probe waits' ceilings, from the first run on a preview carrying the check. The Chrome Update Sapphire twins are USCS-numbered (another product), so they are set aside too; the flow reveals them and proves claims 1–4 on the revealed rows |
| base check reads | one query (`getBaseSignatureForVariantType`) and read-only probe actions (`probeSlFirstPage`, `probeSlCount`, `probeBscSets`) over the column's whole scope, two calls in flight per side, from the moment the dialog opens until it closes; nothing is stored. The seed's own Topps Chrome `Parallel` reconcile runs the same check for the second or two before it presses Save — Save writes Ready only, so it still saves the **41**; the check only changes what Pending SHOWS and what `Keep all` reaches |
| paused | no SportLots list, no twin; the flow does not press `Sync Parallels` (one marketplace takes the single-platform STORE path) |

#### Sole writer — Baseball → 2024 → Topps → Topps (the flagship) › `Insert`: `tests/set-selector/reconcile-sportlots-twins-save-each-to-its-own-set.spec.ts` — ✅ approved by Jason 2026-10-08

The after-save proof (Attach sets on each saved row no longer offers the
twin it holds, and still offers the other) needs a SAVE, which is a write to
a real set; the owner approved this set for it on 2026-10-08 (rule 1). The
flow is this set's **sole writer** and is **not self-cleaning**: like every
real-set sole writer it relies on the run-start reset (`e2e-baseline.sh
reset` before `tests/setup.spec.ts`), and it REQUIRES a fresh `Insert` column (the
reconcile must open on its own), so a dirty deployment fails it at that
gate, by name.

| | |
| -- | -- |
| set | Baseball → 2024 → Topps → **Topps** (BSC's flagship set: Series 1 + Series 2 in one) › `Insert` |
| twin | SportLots "City Connect Swatch Collection": **299607** = the Series One relics (every stocked card `CC-…`, 10 with stock) and **307437** = the Series Two relics (every stocked card `CC2-…`, 15 with stock) |
| BSC counterparts | `City Connect Swatch Collection Relics (Series One)` (32 cards, `CC-AB` … `CC-XB`) and `… (Series Two)` (40 cards, `CC2-ARE` … `CC2-ZN`), both BSC variant `Insert` under setName `Topps` |
| what the flow does | asserts both twins wait in Pending and neither series row is auto-matched; pairs Series One ↔ 299607 and Series Two ↔ 307437 (click one Pending item, then the other), asserts each Ready chip names its own twin and that Save is not blocked, presses `Save N sets`, then opens Attach sets on each saved row: its own twin's id is gone (`No matches for “<id>”.`), the other twin's `id:` is listed and its checkbox reads the bare name. Then the RE-SYNC: `Sync Inserts`, asserts exactly the two series rows come back as Ready sets each holding its own twin and no twin is back in Pending, saves again, and reads the column (each series row once, no row named for the twin) and both rows' Attach sets again |
| cost | no new sync tier: Sport/Year/Manufacturer/Sets are the seed's (the flagship `Topps` row is filed by the seed's 2024 Topps Sets sync); the flow pays one cold Variant Types sync for the flagship and two insert-level BSC + SportLots list fetches (the reconcile, then the re-sync), plus one SportLots list per Attach sets open (four). No checklist is fetched |
| writes | the flagship's Variant Types; every Ready set of the `Insert` reconcile (the auto-matched pairs plus the two built here — the Save writes all of Ready), twice: the re-sync's Save re-stores the same rows by id and must create none. No cards, players or teams. Nothing is detached or deleted. Not self-cleaning: the run-start reset is the cleanup |
| readers | none: no other flow drills below the flagship `Topps` set (only this flow passes `SET: "Topps"` to the drill), so nothing in the queue sees the rows mid-run |
| paused | the flow stops after the drill and writes nothing below the Variant Types |
| measured | CI 37874717642 + a local run against the PR preview (2026-10-08, green end to end, 8m25s): the reconcile opens on its own at ~36 s (cold) and holds **149** auto-matched Ready sets (`Save 149 sets`) with no shared title; the flagship `Topps` row is present after the seed. The dealer list's twins in this family are `… Gold` (**307439** / **299609**), NOT `… Black`: it lists ONE `City Connect Swatch Collection Black` and a `… Black /199`, so the re-sync's no-twin-in-Pending positive matches any `<name> <variant> (#id)` |

Why this set (the candidates weighed, 2026-10-08, all from the public
listings):

| candidate | NB set it would be | why the twins belong there | already loaded by | verdict |
| -- | -- | -- | -- | -- |
| **City Connect Swatch Collection** 299607 / 307437 | 2024 Topps › **Topps** › Insert, two rows (Series One, Series Two) | Series One and Series Two relics of one product; card prefixes `CC-` / `CC2-` match BSC's two series variants one-to-one | seed (Baseball / 2024 / Topps Sets) | **recommended** — each twin goes to its OWN row with its own BSC counterpart |
| City Connect Swatch Collection Black 299608 / 307438 | same set › Insert, the Black relics of each series | same split (`CC-` 2 stocked / `CC2-` 4 stocked) vs BSC `… Relics Black (Series One/Two)` | seed | possible, but the Black rows are parallels of the relics, so the faithful shape needs grouping too |
| Chrome Update Sapphire 323331 / 326059 | 2024 Topps › Topps **Chrome Update Sapphire Edition** › Base (BSC: 350 base cards) | one checklist SportLots split across two ids (interleaved numbers, a shared card): both twins belong to the SAME row | seed (Sets only) | rejected: a Topps Chrome product (owner: not Topps Chrome), and both twins land on one row, so Attach shows neither — no "the other is still offered" proof |
| Bowman vs Bowman Chrome (2022–2026) | 2026 Bowman (seed) / older years (cold) | — | — | **no twin exists**: SportLots names each product's sets with its product word (`Bowman Prospects` `BP-` vs `Bowman Chrome Prospects` `BCP-`), and it files the paper product's `BCP-` chrome prospects and Bowman Chrome's own in ONE set (`2025 Bowman Chrome Prospects` 337845 holds `BCP-1`…`BCP-150`, Bowman's own chrome prospects, AND `BCP-151` on, Bowman Chrome's). That is the 1996 Score shape (one SportLots set backing two NB sets), not a twin. Searched "<year> Bowman Baseball" for 2022, 2023, 2024, 2025 and 2026: zero same-name pairs |

No twin was found in the other provisioned scopes' public listings (2026
Bowman, 1996 Score, 1997 SPx, 2024 Topps hockey) either, nor in 2023 Topps
Baseball (689 sets with stock, for comparison), and none of the 2024
Topps sets the suite uses as a Base (Topps Chrome, Big League, Heritage,
Chicago Cubs, Baltimore Orioles, Brooklyn Collection, 206) is a twin.
SportLots disambiguates most repeats itself with a code (`Mega Box (Mojo
Refractor) (CMP183)` vs `(CMP651)`), so a true twin is rare and SportLots may
merge one. If it does, the flow fails by name at its first `Make its own
set: … (#…)` assert; find a replacement by paging the public search for a
scope the seed already provisions and grouping rows by `SetInfo` with more
than one `SetNbr`, then change the `evalScript` lines at the top of the flow
and this section.

### The Parallel reconcile's Base check (NEO-325) — which registered sets it reaches

The Reconcile dialog checks every PENDING marketplace set against the saved
Base only for a Parallel type (titled `Parallel`/`Parallels` — NEO-334) AND whose Base has
saved cards (`getBaseSignatureForVariantType` answers anything else with a
skip, and the dialog then shows no check at all). It never touches Ready, so
it never changes what a reconcile's Save writes; it changes what Pending
shows (mismatches behind the toggle `N that don't match the Base, <side>`)
and what `Keep all` reaches (only rows already checked and not set aside; the
button's name is `Keep all, <side> sets` when it reaches the whole column and
`Keep all N, <side> set(s)` when a filter or the check narrows it).

| Reconcile in the suite | Role | Base cards? | Check runs? | Effect on the flow |
| -- | -- | -- | -- | -- |
| `tests/setup.spec.ts` — 2024 Topps Chrome › `Parallel` | parallel | 335 (seeded earlier in setup) | yes | none: presses `Save N sets` at once; Ready (the 41) is untouched |
| `reconcile-sportlots-twins-keep-their-own-ids` — same column | parallel | 335 | yes | the flow's claim 5; its twin claims run on the revealed rows |
| `bowman-sportlots-links-move-between-set-parallel-insert` STEP 10 and its re-sync — 2026 Bowman › Bowman › `Parallel` | parallel | none (no flow fetches Bowman's Base checklist) | no (skip: no cards) | none; if a Base checklist is ever saved there, still none — the flow reads Ready chips and presses Save |
| `bowman-insert-grouping-builds-parallels` — 2026 Bowman › `Insert` | insert | — | no | none (its `Keep all N, BSC set(s)` / `Keep all, BSC sets` behave as without the check) |
| `inserts-1996-score-…`, `reconcile-sportlots-twins-save-each-to-its-own-set` — `Insert` columns | insert | — | no | none |

## Publisher's checklist fixtures (NEO-478, NEO-482)

A fetch that is given a publisher's checklist with a team beside each card asks
BuySportsCards for nothing per card (D4). The specs that used to make one
`card-listing` call per card (about 40 calls a set, thousands a run) now upload
a CSV through "Add the publisher's checklist" before Sync card checklist and
assert the same teams. **A fixture is a capture of BSC's own answers, never
invented data:** each file is what BSC says today, so every team assertion in
the moved specs is unchanged. Nothing here adds a set: every file belongs to a
set that is already registered above, and its owner spec is unchanged.

**The files** live in `playwright/fixtures/checklists/<year>-<sport>-<set>-<variant>.csv`
(`number,player,team`; a cell with several names joins them with `; `), and
`support/published-checklist.ts` (`CHECKLISTS`, `usePublishersChecklist`,
`expectTeamsFromChecklist`) is the only place a spec names one. A spec asserts
the result line `Teams from your checklist: N of M cards` with N read off the
file (`checklistFacts`, NEO-591: the product's own parser and names-first matcher
run on the file, N being the cards a row pairs with whose row answers the team:
naming one, saying `No Team`, or a Prospect claim), never typed; M is the set's
card count on the marketplace and is not pinned.

**`No Team` (NEO-489, Jason 2026-11-11).** A card that has no team reads exactly
`No Team` in its team cell. That is the publisher's claim, not a team name: the
card counts in `Teams from your checklist: N of M`, is never asked of BSC, and
never reaches "Cards with no team". A BLANK team cell makes no claim, so the
card is still asked of BSC: never leave one blank in a file a spec uploads. The
capture tool writes a card BSC gives no team as a blank cell, so `No Team` is
hand-set after a capture and listed in the table below (Stars of MLB Network,
the New Haven raffle card, 2014 Football #88): **a re-capture must put those
cells back.** Numbers are read as printed, in any case. The live per-card reads that remain are
the deliberate ones: the one-marketplace card, the dual-team card, the stall
spec's five, Topps Chrome #300, and Peak Performance Relics' four repeated numbers.

**How they are captured.** `playwright/tools/capture-bsc-checklist-teams.mjs`
(read its header). It lists the set's cards from BSC's public storefront search,
reads each card's own `card-listing` answer, parses both the way the adapter
does, and refuses a partial set. RUN IT FROM A LAPTOP only: never from a Convex
deployment (Convex's shared egress is what BSC pushes back on), and never while
a CI E2E run is calling it (`gh run list --status in_progress`). It paces
itself (`--rate`, calls a second, at most 2; the Topps Chrome capture used 0.5),
writes every 429 to stderr with its UTC time and counts them, and backs off on a 429; if a 429 outlasts its retries
it stops, writes nothing and reports how long the block lasted. Re-capture a
file when its set changes on BSC; the spec that uses it fails by name on the
`Teams from your checklist` line (or on the preview row count) if it is stale.

**Measured, 2026-11-10 (laptop, 1 call every 2 s, `--rate 0.5`; the Topps Chrome Base capture, 335 `card-listing` calls after 4 storefront pages): BSC still answered 429 six times, in five episodes, at calls 40, 77, 194 (twice, a retry after 15 s met it again, then a 30 s pause cleared it), 242 and 287, i.e. one episode per roughly 55 calls at half a call a second. Each cleared after 15 s but one (45 s). Times (US Central, CST): 20:33:42, 20:35:11, 20:39:20, 20:39:35, 20:41:41 and 20:43:27; the run took about 12 minutes. A pace of one call per 2 s lowers the rate of 429s, it does not remove them.**

**Measured, 2026-11-10, a second capture at the same pace (Silk Collection, 201 `card-listing` calls after 3 storefront pages, about 8 minutes): five more 429s in four episodes, at calls 45 (twice: the 15 s retry was refused again, a 30 s pause cleared it), 88, 128 and 175, at 20:48:55, 20:49:10, 20:51:07, 20:52:42 and 20:54:31 US Central (CST). One episode per 40 to 47 calls; three episodes cleared after 15 s, one after 45 s. Across both captures: 11 429s in 9 episodes over 536 calls at one call per 2 s.**

**Measured earlier, 2026-11-10 (laptop, 1 call a second): BSC answers 429 on the
`card-listing` endpoint after about every 50 sustained calls, even at 1 call a
second, and the block lasts about 45 s (the tool's 15 s then 30 s backoff
clears it; the longest single episode was 330 s).** The tool recovered every time; no capture was stopped by a block (one run, Topps 2014 football, stopped on a request timeout and resumed from its cache).
This is the same pushback a fetch without a checklist meets from Convex, and
the reason the specs upload instead of fetching card by card.

**Does a fetch with the file open Match Cards (NEO-640)?** A fetch with two or more sources (BSC and
the file are two) skips Match Cards only when every card is Matched at 100%. Each file's answer is
its `matchCards: { paused, live }` entry in `support/published-checklist.ts` (`MATCH_CARDS`), which
`settleChecklistFetch` reads; the specs never race the dialog against the saved line (a skip saves first, NEO-645). With SportLots
paused: every whole capture below SKIPS (each card pairs with its own row by number, or an NNO card
with its NNO row by player), and these OPEN: a file with a row left out (`-shehadi-live`,
`-one-live`, `-five-live`, `2024-topps-chrome-base`, `prospect-dual-autographs`), Peak Performance
Relics (PPR-DU is on two rows, both Dan Uggla: a tie), Pete Rose Legacy (rows naming other
players), and the publisher-numbered files (Future Stars publisher numbering, the three Signature
Series files: name pairs, shown with a %). An upload with rows appended, dropped, renumbered or split
opens too. Live, a set the seed maps to SportLots (Topps Chrome 2024, Stars of MLB Network) is
written to open (UNMEASURED: SportLots is paused). Every entry agrees with `checklistMatch` (the
product's matcher over the file and BSC's cards), and every file a spec uploads as is was measured
on a SportLots-paused run (NEO-640, desktop and mobile): the skips and the opens above. Not uploaded
whole by any spec, so read off the file only: `-full` / whole Roanoke / whole ONIT, Oklahoma City
Blazers (its spec pastes an edited copy), Memphis and New Haven (their specs append rows, which
open), whole 2014 Topps Football (the paused branch edits it) and Future Stars' publisher numbering
(its spec runs only while SportLots is live).

| file | set (registered above) | rows | rows with a team | spec |
|---|---|---|---|---|
| `2024-topps-stars-of-mlb-network-base` | Baseball > 2024 > Topps > Stars of MLB Network > Base | 10 | 10, every one `No Team` (hand-set, Jason 2026-11-11: the hosts and the show card have no team; BSC gave none, and the capture tool writes that as a blank cell, which makes no claim) | `fetchChecklistToTidyWalk`'s default file (no `target.set`); since NEO-645 no spec uploads it as is (`checklist-wizard-back-to-matching-resumes-decisions` was retired and deleted, decision 12); `checklist-junk-and-accent-names-pair-as-the-same-player` builds its checklist from it in memory (all 10 rows, #3 and #5 respelled, plus rows `11` and `12`), and it is the source of the next file; 10 matched, 0 live |
| `2024-topps-stars-of-mlb-network-base-shehadi-live` | same | 9 (card 1, Lauren Shehadi, LEFT OUT; made from the file above with no BSC call) | 9, every one `No Team` | `sport-no-teams-bsc-no-team-answer-stamps-no-team-once-the-person-is-added` (NEO-426); 9 matched, 1 live (card 1, whose listing names no team) |
| `2026-onit-athlete-arizona-state-sun-devils-base` | Baseball > 2026 > ONIT Athlete > ONIT Athlete Arizona State Sun Devils > Base | 29 (`B-1`..`B-29`) | 29, every one `Arizona State Sun Devils` | none uploaded whole: the source of the next file. Captured 2026-11-19 at `--rate 0.5`, 0 429s |
| `2026-onit-athlete-arizona-state-sun-devils-base-one-live` | same | 28 (`B-1`, Austin Musso, LEFT OUT; made from the capture's cache with `--omit-number B-1`, no BSC call) | 28 | `sport-no-teams-listing-team-holds-back-the-default` (NEO-426); 28 matched, 1 live (`B-1`, whose listing names the team) |
| `1995-hockey-tulsa-oilers-chl-base` | Hockey > 1995 > Tulsa Oilers CHL | 18 | 18 | none (NEO-645: `checklist-wizard-skip-commits-and-unskip` retired; see the `tsk`/`tsl` row in "Custom sets") |
| `1995-hockey-memphis-riverkings-chl-base` | Memphis RiverKings CHL | 18 | 18 | none uploaded (NEO-942's `mcp-match-cards-confirms-a-parked-row` pastes its own copy in the Set Up wizard: #1 printed `NNO`, plus `mcc<token>` #19, every row `No Team`) |
| `1995-hockey-san-antonio-iguanas-chl-base` | San Antonio Iguanas CHL | 18 | 18 | `tidy-up-link-to-existing-player-in-any-sport` |
| `1995-hockey-fort-worth-fire-chl-base` | Fort Worth Fire CHL | 18 | 18 | `tidy-up-sources-disagree-cameo-shortcut-names-the-card-and-adds-the-player` (NEO-645: pastes an edited copy, #17 naming Wayne Gretzky instead of `Scorch`; `checklist-wizard-skip-not-a-person` retired for the `tsk`/`tsl` row in "Custom sets"; `checklist-wizard-name-fragment-asks-operator` moved to the hand-made `twf`/`twg` fixture as `tidy-walk-player-name-fragment-asks-operator`) |
| `1996-new-haven-ravens-rally-raffle-base` | Baseball > 1996 > Rally Raffle (via All Brands) | 9 | 9 (the `NNO` raffle entry card's row says `No Team`, hand-set 2026-11-11; 8 name `New Haven Ravens`) | `tidy-up-team-link-saves-the-printed-name-as-a-team-alias` |
| `2025-topps-welcome-to-the-club-3x-mvp-base` | Baseball > 2025 > Topps > Welcome to the Club: 3X MVP | 36 | 36 | none (NEO-645: `checklist-wizard-past-era-team-link-commits` retired for the `pes`/`per` row in "Custom sets") |
| `2024-bbm-rookie-edition-premium-base` | BBM Rookie Edition Premium | 36 | 36 | `tidy-up-same-name-player-asks-which-one` |
| `2010-topps-insert-team-bonus` | Baseball > 2010 > Topps > Insert > Team Bonus | 20 | 20 | `tidy-up-set-history-links-a-player-across-variants` |
| `2010-topps-insert-peak-performance` | ... Peak Performance | 100 | 100 | same |
| `2010-topps-insert-peak-performance-relics` | ... Peak Performance Relics | 158 lines, 158 read as rows (a number column is trusted as printed, any case, NEO-489: `PPR-DLa/b`, `PPR-GSOa/b`, `PPR-KFa/b` are read) | 156 (NEO-591: N counts the cards a row pairs, by the product matcher, so `PPR-DU`'s tied pair is not in it. `PPR-CR`'s two rows, a number the file repeats, are split by their two players and pair; `PPR-DU`'s two rows are identical and so are BSC's two cards, a tie that stays unpaired (invariant 8): the spec keeps BSC's two in Match Cards and they are asked of BSC live, 2 live, down from 4; the two rows are left checklist-only and dropped. Rule 7) | same |
| `2010-topps-insert-silk-collection` | Baseball > 2010 > Topps > Insert > Silk Collection | 201, every number `NNO` (each card pairs by player: all 201 players are on one card each, so one card meets one row) | 201 | `tidy-up-set-history-links-a-player-across-variants`, phase 2 (uploaded before the Sync) |
| `2010-topps-insert-turkey-red` | ... Turkey Red | 100 | 100 | same |
| `2009-topps-insert-career-best-jumbo-jerseys` | Baseball > 2009 > Topps > Insert > Career Best Jumbo Jerseys | 54 (letter codes such as `CBRJ-CJC` are read as numbers) | 54 | same; its two Chris Carpenter cards name the St. Louis Cardinals, which is what lets the name gate pick the b. 1975 player of the two on file |
| `2026-football-bowman-base` | Football > 2026 > Bowman > Base | 200 | 200 | `inventory-bsc-listing-2026-bowman-chrome-prefix` (its Base build) |
| `2014-football-topps-base` | Football > 2014 > Topps > Base | 554 | 554 (card #88, `2014 NFLPA Rookie Premiere`, says `No Team`, hand-set 2026-11-11) | `checklist-team-leader-cards-pair-and-the-walk-settles-the-checklist-team-claims`. With SportLots paused the spec uploads it edited in memory (`usePublishersChecklist`'s `ChecklistEdits`): `#6a` says `No Team` and `#38a` `Prospect (Dallas Baptist)` (the only registered set whose BSC bulk answer carries a team), `9a` is renumbered `9` and `9b` dropped (Julius Thomas, BSC's #9a and #9b, share the one row by its stem), and `95` is split into `95a` and `95b` "(Photo Variation)" (Kyle Long, BSC's one #95, pairs 95a; 95b is created as its variation). Still 554 rows, 554 answered, 0 BSC calls; the file on disk is unchanged |
| `1995-hockey-oklahoma-city-blazers-chl-base` | Hockey > 1995 > Oklahoma City Blazers CHL | 18 | 18 | the new `checklist-published-upload-skips-bsc-and-settles-names-in-match-cards` (below) |
| `2026-topps-update-1991-topps-baseball-35th-anniversary-chrome-autographs` | Baseball > 2026 > Topps > Topps Update > Insert > 1991 Topps Baseball 35th Anniversary Chrome Autographs (BSC files it as a parallel; see its section above) | 76 | 76 | `set-up-wizard-reconcile-parallels-files-a-bsc-parallel-as-an-insert` (captured 2026-12-03, 0 429s; skips Match Cards) |
| `2026-topps-update-1991-topps-baseball-35th-anniversary-oversized` | Baseball > 2026 > Topps > Topps Update > Insert > 1991 Topps Baseball 35th Anniversary Oversized (BSC files it as a parallel; saved as a Parallel, moved by "Make insert of…"; see the set's section above) | 16 (`U91O-1`..`U91O-16`) | 16 | `set-up-wizard-reconcile-parallels-files-a-bsc-parallel-as-an-insert` (captured 2026-12-03, 0 429s; skips Match Cards) |
| `2026-wild-card-splat-summer-splash-insert-rainbow-blue` | Baseball > 2026 > Wild Card > Wild Card Splat Summer Splash > Insert > Rainbow Blue | 180 (21 numbers on two rows each, told apart by player) | 180 (every row `No Team`, set by hand: BSC names no team) | `insert-parallel-numbered-with-an-extra-ending-builds-every-card` (BSC's own card list, 2026-12-19; uploaded with two corrections, so it opens Match Cards) |
| `2024-topps-chrome-base` | Baseball > 2024 > Topps > Topps Chrome > Base (the seed's anchor) | 334 (335 cards; **card #300's row is left OUT**, so one card, Julio Rodriguez, is still asked of BSC live) | 334 | `setup` (the seed's Base fetch, D8 amended; NEO-591: it also proves the bare-stem rule here: row `300b` pairs only BSC's `#300b`, never "all versions" with the base `#300`, which waits in "BSC only (1)" and is kept); #300's live lookup is the one `checklist-bsc-team-enrichment` proves. Re-capture with `--omit-number 300`. The seed asserts its result line and fails by name on a "Checklist says otherwise" step |
| `2024-topps-chrome-insert-future-stars` | Baseball > 2024 > Topps > Topps Chrome > Insert > Future Stars (the seed's anchor) | 20 (`FS-1`..`FS-20`) | 20 | `setup` (the seed's Future Stars fetch: no `card-listing` call; the seller listing specs read the set it builds) |
| `1995-hockey-roanoke-express-echl-base` | Hockey > 1995 > Unknown (All Brands) > Roanoke Express ECHL > Base | 25, every number `NNO` (each pairs by player: the 25 players are each on one card and one row) | 25 | none uploaded whole: the source of the next file (uploading all 25 left the spec nothing to pre-fill, see "Deliberately not moved") |
| `1995-hockey-roanoke-express-echl-base-one-live` | same | 24 (**Chris Pollack's row is left OUT**: his is the one card BSC is asked about, per sync) | 24 | `checklist-one-marketplace-match-cards-keeps-every-card`, uploaded before STEP 5 and again before the STEP 10 re-sync, so the spec makes 2 live BSC lookups, not 50. Made from the full file with no BSC call: `node playwright/tools/capture-bsc-checklist-teams.mjs --out <file> --cache <the full file's cache> --sport hockey --year 1995 --set-name roanoke-express-echl --variant base --omit-player "Chris Pollack"` |
| `2025-bowman-draft-insert-bowman-draft-nights-autographs` | Baseball > 2025 > Bowman > Bowman Draft > Insert > Bowman Draft Nights Autographs | 5 (`BDNA-EW`, `-GF`, `-KA`, `-SH`, `-XN`) | 5 | `tidy-up-autograph-tile-asks-the-format-applies-it-to-all-and-changes-per-card` (the AU + SN99 tags come from BSC's checklist, not from the file) |
| `2025-bowman-draft-insert-prospect-dual-autographs` | Baseball > 2025 > Bowman > Bowman Draft > Insert > Prospect Dual Autographs | 13 (14 cards; **`PDA-WW`'s row is left OUT**: its "Boston Red Sox, Detroit Tigers" value is the live read the spec is about) | 13 | `tidy-up-bsc-two-club-team-value-links-both-clubs-never-one-combined-team`. Re-capture with `--omit-number PDA-WW` (`--set-name bowman-draft --variant insert --variant-name prospect-dual-autographs`) |
| `1996-score-insert-dugout-collection-artists-proofs-series-1` | Baseball > 1996 > Score > Score > Insert > Dugout Collection Artist's Proofs Series 1 | 110 (`1`..`110`, every number on one row) | 110 (a team on every row) | `inserts-1996-score-one-nb-set-two-bsc-sources`, SportLots-PAUSED branch (NEO-535), uploaded before its Sync. Captured 2026-11-14 with `node playwright/tools/capture-bsc-checklist-teams.mjs --out <file> --sport baseball --year 1996 --set-name score --variant insert --variant-name dugout-collection-artists-proofs-series-1` (3 BSC 429s, one episode, 105 s; no omissions) |
| `2026-bowman-insert-anime` | Baseball > 2026 > Bowman > Insert > Anime | 36 lines, all 36 read (`TBD` is a number as printed, NEO-489, so Terrell Owens' card pairs by it); six of the cards are football players. NEO-661: the spec uploads it with `#98`'s team cell BLANK (`teamCells`), so that one card is asked of BSC live, and the spec's fault answers 429 (no recording needed) | 36 (35 as the spec uploads it: `Teams from your checklist: 35 of 36 cards`) | `bowman-insert-grouping-builds-parallels`, PART 4 (Anime's fetch) |
| `1995-hockey-halifax-mooseheads-qmjhl-base-full` | Hockey > 1995 > Halifax Mooseheads QMJHL > Base | 26 (cards 1-25 and one `NNO`) | 26 | none uploaded whole: the source of the next file |
| `1995-hockey-halifax-mooseheads-qmjhl-base-five-live` | same | 21 (cards 1, 2, 3, 24 and 25 left OUT, so BSC is asked for exactly those five: #1-#3 are the stalled ids, #24 and #25 answer) | 21 | `checklist-fetch-bounds-a-bsc-stall-and-queues-the-cards`. Made from the full file with no BSC call: `node playwright/tools/capture-bsc-checklist-teams.mjs --out <file> --cache <the full file's cache> --sport hockey --year 1995 --set-name halifax-mooseheads-qmjhl --variant base --omit-number 1 --omit-number 2 --omit-number 3 --omit-number 24 --omit-number 25` |
| `2026-donruss-insert-retro-1997-donruss-signature-series-autographs` | Baseball > 2026 > Donruss > Insert > Retro 1997 Donruss Signature Series Autographs (see its section above) | 14, **PANINI'S OWN checklist, not a capture of BSC**: numbers 1-8, 10, 11, 13, 14, 16, 17 against BSC's `SIG-xx`, so no number matches and each row pairs by player at 90% (names first, NEO-591) | 14 | `checklist-published-numbers-differ-pair-by-player-and-the-walk-notes-the-numbers` (the misspelled upload, committed). N is read by `checklistFacts` against the capture's players under BSC's `SIG-` numbers (the spec's `bscNumber`) |
| `2026-donruss-insert-retro-1997-donruss-signature-series-autographs-without-lowell` | same | 13 (row 17, Mike Lowell, left OUT: the 13 rows pair by name and are applied, `Teams from your checklist: 13 of 14`; Mike Lowell's card is BSC-only and kept) | 13 | `checklist-published-numbers-differ-pair-by-player-and-the-walk-notes-the-numbers` (first part, discarded) |
| `2024-topps-chrome-insert-future-stars-publisher-numbering` | Baseball > 2024 > Topps > Topps Chrome > Insert > Future Stars | 19 (Future Stars as a publisher would number it, `101`-`119`: the same players as `FS-1`..`FS-19`, `FS-20` Brayan Rocchio left OUT; no number meets a BSC `FS-n` or a SportLots number, so each row pairs by name) | 19 | `checklist-three-sources-link-rows-to-matched-and-unmatched-cards` (live branch only; READ-ONLY, discarded; re-derive on its first live run). N is read by `checklistFacts` against the `futureStars2024` capture |
| `2026-donruss-insert-retro-1997-donruss-signature-series-autographs-misspelled-lowder` | same | 14 (row 11 spelled "Rhett Lowdr": the server pairs the 13 exact names and Lowder's near name, its % the names' score times 0.9 (numbers differ, NEO-591), read by `nearNamePair`; Match Cards opens with every source lined up, and the operator unlinks and re-links the near pair) | 14 (all applied; the near pair's spelling is a disagreement the wizard asks about first) | `checklist-published-numbers-differ-pair-by-player-and-the-walk-notes-the-numbers` (middle part, discarded). N is read by `checklistFacts` |
| `1984-football-topps-base` | Football > 1984 > Topps > Topps > Base (see its section above) | 396 | 396: 384 name a club, and 12 say `No Team`, hand-set 2026-11-14 (#7 and #8 are the 1983 AFC and NFC championship-game cards, #9 the Super Bowl card, #202-#207 league leaders, #394-#396 checklists; BSC gave them no team) | `smart-binder-secondary-player` (fetch-or-adopt; uploaded only when the set has no cards). `Teams from your checklist: 368 of 396`: the 28 team-leader cards (`<Club> Team Leaders` rows) open on "Checklist says otherwise", because BSC's answer for them reads `<Nickname> Team Leaders - <Player> TL` as the whole team; since NEO-645 the spec leaves them as the commit stored them (its walk is closed with Save for later). 0 live. Captured at `--rate 0.5` from a laptop, 0 429s |
| `2011-leaf-pete-rose-legacy-base` | Baseball > 2011 > Leaf > Leaf Pete Rose Legacy > Base (see its section above) | 75 (`27a/b`, `38a/b`, `52a/b` are read as printed; BSC's `27b`/`38b` names end in "SP", which the pairing key drops on both sides, NEO-591) | 75: 64 name a team, and 11 say `No Team`, hand-set 2026-11-15 (#12, #18, #25, #27a, #27b, #35, #38a, #38b, #52a, #52b and #59: BSC gives them none). Captured 2026-11-15 at `--rate 0.5`, 0 429s | `every-card-player-before-fetch-leaves-named-cards-blank`; 75 matched, 0 live |
| `2026-topps-insert-profiles` | Baseball > 2026 > Topps > Topps > Insert > Profiles (see its section above) | 25 (`TP-1`..`TP-25`) | 25 | `every-card-cameo-before-fetch-reaches-committed-cards`; 25 matched, 0 live |

**Publisher files on hand-made sets (NEO-591), not captures.** Two files are
read by specs on per-attempt hand-made sets (no marketplace, so nothing of BSC's
is in them and nothing is asked of BSC): `2026-onyx-vintage-baseball.pdf`, Onyx's
own published 2026 Vintage Baseball checklist (two Last Name / First Name groups
side by side, no card numbers: Base Cards 56, Player Autographs 38, Dual
Autographs 2), uploaded on the `onx` set by `set-checklist-pdf-onyx-2026`; and
`prospect-team-cells.csv`, five hand-written rows (`Prospect`, `Prospect
(Oklahoma)`, `Prospect (Dallas Baptist)`, `Seattle`, `Chicago`) naming catalogue
players, uploaded EDITED in memory on the `psp` set's `Base` by
`checklist-prospect-and-place-team-cells-ask-only-the-unsettled-on-the-team-tile` (#2 `Prospect (Oklahoma Sooners)`,
#3 `Prospect (Dbp<token>)`, and a sixth row, #6 Matt McLain `Cincinnati Reds / Prospect
(Oklahoma Sooners)`; the committed file stays as the parser's golden snapshot pins it). Both
sets are in the per-worker prefix table.

**Why a published-checklist upload is not a different flow to the ones it
replaced.** Every moved spec asserts the wizard's decisions, the saved cards or
a name step, not how the teams reached the wizard. The `Teams from your
checklist: N of M cards` line is the only new assertion, and it is what proves
the upload (not BSC) supplied the teams.

**Deliberately not moved.**
* `inserts-1996-score-*`: the two BSC series of 1996 Score repeat card numbers
  across series (both run 1-110), so rule 7's exactly-one-number match refuses
  most rows and a checklist would not cut the calls; the spec keeps its own
  fetch.
* `checklist-one-marketplace-match-cards-keeps-every-card` (Roanoke Express ECHL) moved only
  PART WAY (NEO-489), on purpose. Uploading all 25 rows (tried 2026-11-10 and put
  back) left the spec nothing to prove: a team the checklist names is a claim that
  stays (`checklistClaim` in `teams-on-cards.ts`), no rule fills another team over it
  and skipping the New Team step does not release it, so the created player's
  career-team pre-fill (STEP 6, what NEO-335 added) never happened. It now uploads
  the file above with Chris Pollack's row left OUT: 24 cards are claimed (they land
  on "Cards with no players", Leave for later, which is all the spec asked of them)
  and his card keeps its live lookup, the one whose skipped team name releases the
  claim. That is 1 live lookup per sync, 2 for the spec, down from 50.
* `checklist-bsc-team-enrichment` and `seed`'s card #300: their point is the live
  per-card read, so they keep it. The dual-team spec keeps ONE live read, `PDA-WW`
  (its row is left out of the file), and uploads the other 13 cards; the
  autograph-format spec uploads all five of its cards (NEO-478, wired 2026-11-10):
  its point is the format question, which comes from BSC's checklist tags, not
  from the file.

### Two new committing specs, one set each (Dayton Bombers ECHL approved by Jason 2026-11-14; Oklahoma City Blazers CHL still PROPOSED)

Both use a BSC-only set that is already a registered spare in "The 1995
minor-league hockey wizard fixtures" (or one next to it); neither adds a
SportLots dependency; both are SOLE WRITER and FRESH-ONLY (a re-run on the same
seed fails at `No cards in this checklist yet.` by name, and CI reseeds each
pass); every name is skipped, so the walk mints no player or team (the
sources-disagree spec adds two Hockey players by hand, below).

| spec | set | cards | role |
|---|---|---|---|
| `checklist-published-upload-skips-bsc-and-settles-names-in-match-cards` (NEO-478) | Hockey > 1995 > Unknown (All Brands) > **Oklahoma City Blazers CHL** > Base | 18 (numbered 1-18, one club) | sole writer; commits after Match Cards settles two name disagreements (NEO-736: the checklist's spelling picked on #2, BSC's preselect kept on #4); card #6's repeated number is looked up on BSC (D2). NEO-680: before the drill it adds `Kip Okc<token>` (Hockey) in Player Management with ONE alias, #2's checklist misspelling (no other spec prints it), so picking that spelling in Match Cards links #2 to him at the commit, shown on the walk with the purple "Linked by alias" note and no pink Player tile; #4's preselect writes BSC's spelling as a pending name. NEO-680 link on open: once the walk is open, a second tab adds `Kip Late<token>` (Hockey) with ONE alias, #16's printed name Barkley Swenson (no other spec prints it; the commit left it waiting, since no player answered to it then), so the walk, closed with Save for later and reopened from the pill, links #16 to him in its open pass and says so when it shows that card ("Linked Barkley Swenson to Kip Late<token>." on the walk's status line); the spec takes it back with Edit, so #16 ends waiting on its printed name. Both holders persist on the seed and answer only to names this spec prints. The walk shows no Sources disagree tile and every card it shows is skipped, so the end screen reads "N cards skipped, not ready to list" with N the cards the walk visited (the spec counts them; no fixed figure is asserted) |
| `checklist-fetch-bounds-a-bsc-stall-and-queues-the-cards` (NEO-487) | Hockey > 1995 > Unknown (All Brands) > **Halifax Mooseheads QMJHL** > Base (a spare listed above) | 26 (cards 1-25 and one `NNO`) | sole writer; hangs the three card ids in the spec's header on the fake BSC through `bscFake` (NEO-552) and holds the catalogue read (`search/bulk-upload/results`) for 6 s first, an answer under its 30 s timeout (NEO-628); the call gate those hangs open is this worker's own against the fake (NEO-628), so it runs in an ordinary shard |
| `checklist-fetch-bsc-429-cooldown-holds-the-cards-back-and-queues-them` (NEO-552) | Hockey > 1995 > Unknown (All Brands) > **Dayton Bombers ECHL** > Base (a spare listed above) | 32 (numbered) | **Approved by Jason, 2026-11-14 (R7a)**. Sole writer is this spec; fresh-only; the first 10 card-listing requests (one lookup wave) answered 429 by the fake, then the rule is spent, so a card asked after the 429 would be answered from its recording and lower the queued count; a lookup that never answered holds no pre-fill back (NEO-639), so NB's own career rule writes the team of #7 Kevin Brown (Los Angeles Kings) at the save and that card is never queued: on the Tidy Up walk 31 cards wait (NEO-645). **NEEDS A RUN:** on main (NEO-639, the old Teams step, measured 2026-11-21) four cards pre-filled (#7, #9 and #P2 Sergei Kharin, #16 Mike Murray) and 28 waited; the walk fills only at the commit (exactly-one-match players) and when a name is answered, so #9, #P2 and #16 are expected to stay waiting until a run says otherwise (no set-level team on purpose: one would settle every card); the catalogue read is held 15 s first, an answer under its 30 s timeout, so the page's wait line shows (NEO-628); no publisher's checklist uploaded; needs all 32 card-listing answers recorded; the call gate the 429 opens is this worker's own against the fake (NEO-628), so it runs in an ordinary shard |

Oklahoma City Blazers CHL is not one of the listed spares: it is proposed as a
new set (numbered 1-18, so the paste can repeat and misspell numbers). A
spare from the list cannot stand in for it unless it is numbered and its
numbers are unique: Dayton Bombers ECHL (32 cards, numbered) is the fallback,
Dunkin Donuts Portland Pirates AHL and Louisiana Ice Gators ECHL are all `NNO`
and cannot be used.

## Adding a set

**Custom set** — pick an unused prefix, add a row to the table above in the same
commit, and drill with `drillToCustom` (support/set-builder.ts):

```yaml
- runFlow:
    file: util-drill-to-custom.yaml
    env:
      SPORT: "Baseball"
      YEAR: "2024"
      MANUFACTURER: "Topps"
      SET_NAME: "myprefix-${WORKER_INDEX || 0}"
      VARIANT_TYPE: "Insert"
      VARIANT: "Base"
```

**Real set** — served by the fake BSC (recorded, or recorded for this spec with
`fake-bsc.sh record`): no approval needed (rule 1); anything beyond loading it
into the fake: ask the owner first. Then: extend
`tests/setup.spec.ts`'s provisioning and its CANONICAL PRE-SYNCED DATA block, add a
row to the real-set table above, and state the measured sync cost in the PR.
