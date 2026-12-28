---
name: patterns_sticker_caption_pink_from_minted_names
description: NEO-831 sticker caption over 20 is pink and holds a card; since NEO-1056 only a number over 20 (or none) makes a generated one pink; caption rule, Caption tile handles, plants
metadata:
  type: patterns
---

**Caption arithmetic** (`convex/lib/stickerCaption.ts`; read its header, the rule changed with
NEO-1056): pieces year, set, variant levels, number, last name (card name for a no-player card), print
run. While >15 they drop year, set, last name, levels from the top, number, run; past year and set a
caption with its number stands at 20, and dropped pieces come back where they fit (year and set only
up to 15 and only with the "#"). Over 20 at 2 pieces: number + print run drops the number if anything
else fits beside the run; else fallbacks run, and they are refilled too (a number-only fallback reads
"2026 #12" on a set with a year). So a generated pink caption needs a number over 20 with no print
run (or no number). <=15 clean, 16-20 blue (a tile note only: no mark,
no pill, no walk stop), >20 pink (`captionOverLimit`, mark reason "caption is over the 20-character
limit"). Don't work a caption out by hand: run `stickerCaptionResult` over the fixture's inputs.

**Fixture trap (mostly gone, NEO-1056):** a long minted name is now left out before the number, so
it no longer makes a caption pink, but it changes what the caption SAYS. A spec that needs a pink
caption mints a card number over 20 on a card with no print run. Pick a minted prefix that is not the tail of another:
`getByText` is a case-insensitive substring, so `Na<token>` would match team `SNA<token>`.

**Caption tile handles:** group "Caption" (after "Listing title"; prove order with `.or()` + nth
`toHaveAccessibleName`), description "To fix"/"To check", textbox "Caption for #<n>", meter text
"N/20", button "Save caption" (aria-disabled over 20 or blank: `toBeDisabled()`), "Edit caption".
Notes: "Over 20 characters, so it can't print." / "Over 15 characters, so it prints smaller." /
"The full caption didn't fit, so this is a shorter one.". The fallback note is only
visible on a card in the walk for another pink (e.g. no team).

**Plants:** a throw in `captionLevel` breaks the server's card create (red at addCardViaForm, not at the
tile); a tile plant (`level` never "fix") goes red at "To fix". Walk helper: `captionsAtLeast` makes a
known-pink caption a hard expectation. See [[patterns_title_fixture_arithmetic]].

**Walk callers:**
- The name piece is the WHOLE string for a card name, a ruled-out ("Not a player") name and a
  still-pending printed name; linked players give surnames joined " & ". A pink caption a fixture
  can't avoid: `answerPinkCaptionTile(page)` on the walk.
- **Answer the caption LAST before Save & next:** every walk answer rebuilds the stored caption
  (`convex/tidyListingText.ts rebuildListingText`), so a later Player/Team answer overwrites a
  shortened caption (pink again). A link can heal it (pending full name -> surname): assert
  `pinkTile(page, "Caption")` toHaveCount(0) web-first, never a racing count().
- Title-arithmetic specs: tsx over `assessListingTitle` AND `stickerCaptionResult`, both token
  lengths; move the characters the names lose into the set name (padEnd) so cut steps stay the same.
  Card numbers cap at 32 (`MAX_CARD_NUMBER_LENGTH`), so a longer number is no lever.
- A spec's own walk loop with a `TILES` list for skipped-card reports needs "Caption" in it, or a
  caption-only skip reports `pink: []`.
- `addCardViaForm({ playerName })` only types the Card name: no player is linked, so "First Last<token>"
  is whole on that card's caption while the same player on a checklist row gives the surname.

**A blue caption of 15 or fewer in the collection drawer:** the shorter-one note shows only while the
stored caption is still what the generator makes today, and a set-builder drawer edit (AU, print run)
does not rebuild it. So the card must be BORN with the facts: set the row's Autographed on the
attributes panel after the other cards stand, then quick-add the card with two catalogue players
("Base #5 Dual AU"). To check such a caption without a deployment, run `addCustomCard` and
`stickerCaptions.forCard` under convex-test. A card with players is named "#5 A / B" in inventory rows,
and "#5 <first last name>" in the sticker dialog's "Left out" lines.
