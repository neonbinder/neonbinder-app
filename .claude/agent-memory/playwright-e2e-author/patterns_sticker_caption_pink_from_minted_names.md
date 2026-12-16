---
name: patterns_sticker_caption_pink_from_minted_names
description: NEO-831 sticker caption over 20 is pink and holds a card; ATTEMPT_TOKEN in a card name/surname or a long insert name makes fixtures pink by accident; caption arithmetic, Caption tile handles, plants
metadata:
  type: patterns
---

**Caption arithmetic** (`convex/lib/stickerCaption.ts`): pieces year, set, insert, parallel, number, last
name (card name for a no-player card), print run; while >15 drop year, set, number, name, insert,
parallel, run, never below 2 pieces ("#" drops alone first). Insert/parallel + name >15 falls back to
"#<num> <name>" if that fits 15 (blue, "so this is the short one" note); insert + parallel has no
fallback. <=15 clean, 16-20 blue (a tile note only: no mark, no pill, no walk stop), >20 pink
(`captionOverLimit`, mark reason "caption is over the 20-character limit").

**Fixture trap:** a token (11-12 chars) in a card name or surname leaves "Base <Name><token>" or
"<num> <Surname><token>" over 20, so old specs got an extra pink item (pill ", N to fix" up by one,
mark names gain "; caption is over…", "nothing on the blue card is pink" fails). Fix the fixture, not
the claim: in a per-attempt set drop the token from card names; for players in a shared sport keep the
token as the whole surname or a 2-letter prefix (`Pat Sc<token>`), and keep insert names short (a long
insert name + any token surname is always >20). Compute before running.

**Caption tile handles:** group "Caption" (after "Listing title"; prove order with `.or()` + nth
`toHaveAccessibleName`), description "To fix"/"To check", textbox "Caption for #<n>", meter text
"N/20", button "Save caption" (aria-disabled over 20 or blank: `toBeDisabled()`), "Edit caption".
Notes: "Over 20 characters, so it can't print." / "Over 15 characters, so it prints smaller." /
"The full caption didn't fit, so this is the short one." (also on a "#<num> Dual AU" caption, NEO-860). The fallback note is only
visible on a card in the walk for another pink (e.g. no team).

**Plants:** a throw in `captionLevel` breaks the server's card create (red at addCardViaForm, not at the
tile); a tile plant (`level` never "fix") goes red at "To fix". Walk helper: `captionsAtLeast` makes a
known-pink caption a hard expectation. See [[patterns_title_fixture_arithmetic]].

**Walk callers (the 77-spec sweep):**
- The name piece is the WHOLE string for a card name, a ruled-out ("Not a player") name and a
  still-pending printed name; linked players give surnames joined " & ". So `Chk Rfa<token>` stays
  pink after "Not a player": mint one token of 14-15 (`Ck<token>`). Two surnames, a real name or a
  long real insert can't be fixed by the fixture: `answerPinkCaptionTile(page)` on the walk.
- Custom insert + token surname: rule 3 only rescues a one-letter prefix (`Bob Q<token>`, "1 Q<t>" 15).
- **Answer the caption LAST before Save & next:** every walk answer rebuilds the stored caption
  (`convex/tidyListingText.ts rebuildListingText`), so a later Player/Team answer overwrites a
  shortened caption (pink again). A link can heal it (pending full name -> surname): assert
  `pinkTile(page, "Caption")` toHaveCount(0) web-first, never a racing count().
- Title-arithmetic specs: tsx over `assessListingTitle` AND `stickerCaptionResult`, both token
  lengths; move the characters the names lose into the set name (padEnd) so cut steps stay the same.
  Card numbers cap at 32 (`MAX_CARD_NUMBER_LENGTH`), so a longer number is no lever.
- A spec's own walk loop with a `TILES` list for skipped-card reports needs "Caption" in it, or a
  caption-only skip reports `pink: []`.
- Any spec with an ANCHORED badge label (`needs attention: no team on this card yet$`) breaks too, not only
  walk callers: the caption reason joins the label. Card name under Insert > Base: 3-letter prefix + token
  ("Base Nta<token>", 20 at worst). Pick a prefix that is not the tail of another minted prefix:
  `getByText` is a case-insensitive substring, so `Na<token>` would match team `SNA<token>`.
- `addCardViaForm({ playerName })` only types the Card name: no player is linked, so "First Last<token>"
  stands whole on that card's caption while the same player on a checklist row gives the surname. Pass
  `cardName: <surname>` when the spec does not read the hand-added card's name. A Base card and its
  parallel copy both fit with number `1` + a one-letter prefix (`V<token>`: "1 V<t>" 15).
