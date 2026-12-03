---
name: reference_pins_that_a_new_card_player_writer_trips
description: A new module that moves cards between players trips four source-scan pins; the clean routes around each
metadata:
  type: reference
---

A module that rewrites card player ids (a merge) is scanned by pin tests that match TEXT, comments included:

- `cardSecondaryPlayers.pin` lists every file that mentions `secondaryPlayerIds` (even in a comment). Read cameos through `cameoIdsOf(card)`, hand `refreshedListingDescription` the whole card minus `listingDescription` as its "patch", and never name the field.
- `cardPlayerLinks.pin` / `cardSecondaryPlayers.pin`: only `removeCardRow` may call `deleteCardPlayerLinks` / `deleteCardSecondaryPlayerLinks`. An index row whose card is gone: `syncCardPlayerLinks(ctx, cardId, [], undefined)` removes the player-link rows through the writer; a cameo-link row has no such route.
- `lib/players/playing-stints-pin.test.ts` fails on any new `.teamYears` read; a file that must carry every stint goes in its `INTEGRITY_FILES` regex list.
- A paged "move everything off player X" step reads X's FIRST index page every call, because each handled row leaves the index (no cursor, a rerun resumes).

Worst 50-card page for such a step (full players, 8 teams, full cameos, builder description) measures about 2,450 db calls and 4,400 docs: under the 4,096 / 16,384 limits.
