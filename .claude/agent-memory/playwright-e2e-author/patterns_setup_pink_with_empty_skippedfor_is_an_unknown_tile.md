---
name: setup-pink-empty-skippedfor-is-an-unknown-tile
description: setup red "Base cards left pink: {}" means a pink Tidy Up tile the walk helper has no name or answer for; find it in the trace DOM
metadata:
  type: feedback
---
Setup red `Base cards left pink: {}` (skipped > 0, empty tally) means the walk
met a pink tile that `walkAnsweringEverything` can't name or answer, usually a
new attention kind the branch just added (NEO-831: the sticker-caption tile,
"Over 20 characters, so it can't print."). This isn't timing, and it isn't your spec.

**Why:** `skippedFor` counts only the tile names the helper knows, so a new kind
leaves the tally empty while the card stays pink and holds the parallel build.

**How to apply:** unzip the setup trace into the scratchpad, grep the `*.trace`
DOM for the pink note text (or "To fix") to find the tile and the card. Report it
to whoever owns the new tile: tidy-walk.ts needs an answer for it. Every spec run
is blocked until then, because e2e-run always runs setup after a seed.
