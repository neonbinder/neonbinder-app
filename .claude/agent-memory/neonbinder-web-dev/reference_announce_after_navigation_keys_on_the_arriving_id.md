---
name: reference_announce_after_navigation_keys_on_the_arriving_id
description: A live-region line that belongs to the card a router replace lands on must be held as pending keyed to that id and said by the render that reaches it; a rAF/timer races the router transition
metadata:
  type: reference
---

A sentence said "on the arriving card" (Tidy Up's "Card #N deleted.") cannot be set from a `requestAnimationFrame` after `replaceCard`: the router commits its transition on its own schedule, so the frame can land before the new URL, and the walk's `saidOnCard !== currentId` reset then clears the line. Hold it as state `{ forId, line }` (forId `null` = the end screen) and set it in a render-phase block placed AFTER the reset block, when `currentId === forId` (an effect trips `react-hooks/set-state-in-effect`). Test it with a hand-built `<Router location navigator>` whose `replace` queues until the test releases it (real replace, delayed commit); assert absent before release, present after, and that it fails on the old code.

Also: a pressed chip must be an opaque fill (`bg-pick-blue text-pick-blue-ink`), never a translucent wash with neon-blue-text; TEXT_NEVER_ON bars neon-blue-text from `row-hover` in dark.
