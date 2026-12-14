---
name: usedeferredvalue-focus-follow-effects-find-the-old-row
description: useDeferredValue(copies) in a desk makes "focus the card after it moved" effects run against the PREVIOUS render; gate them on deferred === live and put both in deps
metadata:
  type: reference
---

`BoxDesk` draws `useDeferredValue(copies)` (NEO-815, 5,000-line boxes). The
effect that puts the keyboard on a card after `onPlace` resolves finds
`[data-box-copy=id]` by id: with a lagging value that element is the OLD one
(the card in the row it just left); it is focused, then the deferred render
remounts it in its new row and focus drops to <body>. Three BoxDesk tests caught
it. Fix: `if (copies !== live) return;` at the top of every such effect and
`live` in the deps; for the hunt "found" focus keep a `foundDone` ref so a page
landing later does not take focus back.

Anything else that queries the DOM by id for something derived from the value
(scroll-into-view on a hunt, focus after a move) needs the same gate.
