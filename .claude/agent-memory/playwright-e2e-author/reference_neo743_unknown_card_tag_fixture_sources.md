---
name: reference-neo743-unknown-card-tag-fixture-sources
description: Where an unknown card tag (a chip neither ATTRIBUTE_TOKENS nor the attributeTags table knows) can come from for an E2E fixture - only a marketplace's attribute field; no UI path puts a free chip on a hand-made card
metadata:
  type: reference
---

NEO-743 (2026-12-07). An "unknown tag" is a token in `cardTraits(card).other`
(`convex/lib/cardAttributes.ts`) that `isCodeAttributeToken` does not claim and
the global `attributeTags` table does not define.

Sources of a card's `attributes`, checked:
- Card drawer chips: toggles of the code table only; any other stored token is
  preserved read-only. No free-text chip.
- Add Card form / quick add: no attributes field at all.
- Set attributes panel ("Set attribute toggles") and the Set Up wizard grid:
  node defaults for known traits only.
- Published / pasted checklist: `chipClaimsOf` (`lib/cards/chip-name-tokens.ts`)
  reads a fixed regex of card-type chips, and `startCandidateBatch` refuses an
  unknown chip. So a checklist can never carry a minted token.
- BSC `playerAttribute` (`parsePlayerAttributeTokens` then
  `normalizeBscAttributeTokens`) keeps every unmapped token: this is the ONLY
  source, so the token is fixed by the recording, never per-worker, and lives
  on a real set (R7a; naming it rewrites that card's title).

Recorded unknown tokens on small sets (survey of the `fake-bsc.sh sets` cache,
`~/.cache/neonbinder-fake-bsc-sets/data`, one JSON per request; walk
`response.body` rows' `playerAttribute`, key by `request.body.filters`):
1995 hockey team sets carry HC (head coach), MAS (mascot), TR (trainer), ACO;
2026 Topps Now inserts carry WS/WC/ALDS/NLDS; 2026 Topps Pro Debut Base PD;
2010 Topps Silk Collection MANU. Several of those sets already have sole
writers (Fort Worth Fire, Roanoke Express, Dayton Bombers): the unknownTag blue
check adds a stop on those cards, so walk counts there may move.

Tokens on exactly one recorded set (survey 2026-12-07) and who owns the set:
ACO (1995 Halifax Mooseheads QMJHL, owned by the BSC-stall spec), MATCH/OU/OAK
(2026 Bowman Anime insert, owned by the Bowman grouping spec), FRAC (2026 Topps
Chrome Big Ticket Players; Chrome's Inserts reconcile is owned, fresh-only),
MANU (2010 Topps Silk Collection, all 201 cards, owned by the set-history spec),
AP/POY/MVP/ROY/DPOY/ROO (2014 Topps Football Base, owned), FS (2026 Topps Base,
708 cards). Only PD (2026 Topps Pro Debut Base, 200 cards, PD on 162) is
unowned, and it has no publisher checklist fixture and no recorded
card-listing reads (team lookups would be unrecorded 501s).
CI runs desktop and mobile as separate passes with a reset between them, and
the reset drains the tag table, so one fixed token per set serves both projects
there; locally `--project both` re-seeds between projects.

A per-worker unique unknown tag therefore needs a product or testing path that
does not exist; ask the coordinator before building around it.
Related: [[reference_survey_fake_bsc_recordings_for_a_fixture]], [[patterns_trait_chip_specs_neo693]]

**Spec shape that landed (set-history spec, 2026-12-07):**
- A Silk title sits at 79/80, so an unknown MANU is often NOT printed: it shows under "Left out to fit"
  as button "Put back MANU". A "title carries the tag" proof reads the title once and asserts the button's
  count from it (0 when printed, 1 when not), never `.or()`; or it picks a card whose title prints it. The whole
  "Listing title" group's text contains the token via that button: assert on the title paragraph
  (`getByRole("paragraph").filter({ hasText: surname })`) and on `Put back <token>` count 0 after.
- Admin → Tags rows have no name; in rename mode the row's Forget/Rename buttons are replaced by
  Save/Discard, so a row filtered on its Forget button vanishes mid-rename. Filter on the token pill
  (`has: getByText(token, { exact: true })`).
- Blue proof on the tile: sr-only `To check` count 1, `To fix` count 0.

**What the blue check moved in existing specs (desktop sweep, 2026-12-07):** only pill counts on
cards whose LAST pink is cleared mid-spec: the card stays in "N need you" as blue, so the to-fix
count drops and the total does not (Roanoke's LIVE_PLAYER carries TR; Fort Worth #17 Scorch MAS).
Prove the reason with `tidyTile(page, "Card tag")` described "To check" before Save & next (a
single token's tile is "Card tag", several "Card tags"). Specs whose tagged cards stay pink, or are
walked by `walkAnsweringEverything`/`tidyForTheParallelBuild`, did not move.
Separately, the Title tile's "Shorten the set name for every card" opens on the set row's bare
name when clicked before the card's `previewListingTitle` answers (no perceivable loading state):
an intermittent red in the 1996 Score spec, a product race, not a spec fix.

**Chip and name (NEO-915 replaced the chip mapping, 2026-12-19):**
- Tile and Admin → Tags share two fields: `combobox "Chip for tag T"` (free text, at most 4) and
  `textbox "Name for tag T"`, one `Save tag T`. Use the helpers in `support/tags.ts`. The tile refuses both
  blank; the Tags page takes it as "Left out of listings".
- The list is global and a chip shared by two tags is ONE drawer toggle naming both: never give an own tag a
  starting tag's chip (it would change the LL toggle in every worker's drawer). Use `ownChip(env)`.
- The walk's answer line is a `role=status` that is sr-only except for a card-tag answer: prove
  "shown" by its boundingBox height > 1 (toBeVisible passes on sr-only).
- A tag with a chip in the drawer: `Toggle <chip>` (group "Subset attributes") pressed, no pill in group
  "Card attributes". One with neither chip nor name: pill text "T (dropped from listings)", title "Dropped from listings".
- Admin edits do NOT rebuild stored text ("next time it's rebuilt"): prove a Tags-page change on a
  card by Regenerate in the drawer.
- The starting tags are always listed, so the Tags empty state is never on screen.
- Reaching /admin/tags by the hub link right after `signIn("/admin")`: never `page.goto` first —
  signIn returns mid-hop and a goto lands on the Clerk sign-in page. Wait on the link with LAUNCH_GATE.
- After picking an insert, the Inserts column search is gone: re-drill (`drillToSet` + Variant Types
  Insert) before opening another insert.
- Bare "SN" survey (fake-BSC cache): only 2024 Topps Chrome Black Ivory Autographs and 2026 Topps
  Chrome 1991 Gold/Purple Refractors carry it; no spec commits those cards, so no live #'d proof.
