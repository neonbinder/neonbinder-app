---
name: reference_pins_that_a_new_card_player_writer_trips
description: A module that moves cards between players is scanned by source pins; the sanctioned route for each read and write
metadata:
  type: reference
---

A module that rewrites card player ids (a merge) is scanned by pin tests that match TEXT, comments included:

- `cardSecondaryPlayers.pin` lists every file that mentions the cameo list field. Read cameos through `cameoIdsOf(card)`, and hand `refreshedListingDescription` the whole card minus `listingDescription` as its "patch". Change cameos through `setCardSecondaryPlayers`.
- `cardPlayerLinks.pin` / `cardSecondaryPlayers.pin`: only `removeCardRow` calls `deleteCardPlayerLinks` / `deleteCardSecondaryPlayerLinks`. An index row whose card is gone goes through its owner: `syncCardPlayerLinks(ctx, cardId, [], undefined)` for a player-link row, `deleteOrphanCameoLink(ctx, linkId)` (cardSecondaryPlayers.ts, re-reads the link and confirms the card is missing) for a cameo-link row.
- `lib/players/playing-stints-pin.test.ts` fails on any new `.teamYears` read; a file that must carry every stint goes in its `INTEGRITY_FILES` regex list.
- A paged "move everything off player X" step reads X's FIRST index page every call, because each handled row leaves the index (no cursor, a rerun resumes).
- A combined count over two players' index rows counts distinct card ids, since a card carrying both ends up with one.

Worst 50-card page for such a step (full players, 8 teams, full cameos, builder description) measures about 2,450 db calls and 4,400 docs: under the 4,096 / 16,384 limits.
