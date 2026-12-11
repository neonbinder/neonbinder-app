---
name: first-league-in-a-sport-holds-its-ebay-cards
description: Creating a sport's first league row makes the eBay drain hold every card in that sport with no leagueId (noLeague); teamless cards only get a league from the set's single league
metadata:
  type: project
---

The eBay drain holds a card `noLeague` when the card has no `leagueId` AND its sport has at least one `leagues` row (`listingDrainEbay.ts` sportHasLeagues probe + `ebayLeagueMissing`). So the first league ever created in a sport (NEO-792: ATP/WTA under Tennis) flips every unleagued card in that sport from "lists without a League aspect" to "held" at once. Live listings stay up; new listings stop.

A card's league is derived only from its teams' leagues, else (no team) the set's single effective league (`cardLeague.deriveCardLeagueId`). A teamless sport with a mixed set (men and women) gets no league from either, so a per-person league needs a player-level input to the card rule, applied at every derive/settle site (insert, player-set change via `syncCardPlayerLinks`, set cascade, set-team cascade) plus a per-player recompute over `cardPlayerLinks.by_player_and_sport`.

**Why:** a plan that "just creates the leagues" silently stops listing a whole sport.
**How to apply:** any plan adding leagues to a sport that had none must land the card-league fill in the same PR, chain the league creation with the fill on prod, and report the count of cards that will stay held (no derivable league) before arming. Related: [[kept-counter-semantics-change-is-a-write-path-audit]].

**Since NEO-792:** a sport flagged teamless (`teamlessSport`) is exempt: `ebayLeagueMissing` takes `sportIsTeamless`, so its unleagued cards keep listing without a League. Team sports still hold. A teamless card's league comes from its players' shared `players.leagueId`.
