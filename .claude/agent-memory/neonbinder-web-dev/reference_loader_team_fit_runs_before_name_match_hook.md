---
name: loader-team-fit-runs-before-name-match-hook
description: A roster source's nameMatchMayLink test passes vacuously when the loader's own career/team fit already holds the match; seed a team outside the sport's "world" leagues
metadata:
  type: reference
---

For a slot-tested sport, `loadRosterPlayers` holds a name match when the player
has a stint at a "world" team (by league level) whose source id the row does not
list. That is before `RosterSource.nameMatchMayLink` matters, and the question it
raises looks the same as the hook's (`nameTie`, one target).

**Why:** "same-name player is asked about" tests went green with the hook removed
when the seeded stint was at a top-league club.

**How to apply:** to prove the hook, seed no stints, or a stint at a team in a
league the loader's world test ignores; then break the hook and see red. See
[[roster-loader-seeds-look-like-this-run]].
