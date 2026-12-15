---
name: patterns_sticker_caption_pink_from_minted_names
description: NEO-831 sticker caption over 20 is pink and holds a card; ATTEMPT_TOKEN in a card name/surname or a long insert name makes fixtures pink by accident; caption arithmetic, Caption tile handles, plants
metadata:
  type: patterns
---

**Caption arithmetic** (`convex/lib/stickerCaption.ts`): pieces year, set, insert, parallel, number, last
name (card name for a no-player card), print run; while >15 drop year, set, number, name, insert,
parallel, run, never below 2 pieces ("#" drops alone first). Insert/parallel + name >15 falls back to
"#<num> <name>" if that fits 15 (blue, "uses the number and name" note); insert + parallel has no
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
"The insert or parallel didn't fit, so this uses the number and name.". The fallback note is only
visible on a card in the walk for another pink (e.g. no team).

**Plants:** a throw in `captionLevel` breaks the server's card create (red at addCardViaForm, not at the
tile); a tile plant (`level` never "fix") goes red at "To fix". Walk helper: `captionsAtLeast` makes a
known-pink caption a hard expectation. See [[patterns_title_fixture_arithmetic]].
