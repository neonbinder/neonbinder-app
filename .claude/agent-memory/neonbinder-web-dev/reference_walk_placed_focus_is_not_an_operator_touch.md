---
name: walk-placed-focus-is-not-an-operator-touch
description: A tile's onFocus that registers "the operator opened this" must skip focus the walk placed itself (focusWithoutOpening sets a flag for that one focus); key, pointer and change set it instead. Also: a render a store bump causes inside act(async) defers its effects to the act's end.
metadata:
  type: reference
---

The Tidy walk places focus on the first pink tile's first control with
`focusWithoutOpening`, which sets `data-quiet-focus` for the length of that one
`.focus()`. A tile whose `onFocus` marks the box as the operator's (an inline
part, so the card counts as touched and the walk never steps off it) therefore
froze a card that had settled by itself. `isQuietFocus(e.currentTarget)` in
`primitives/Autocomplete` is the read; the box registers instead on a key, a
pointer press, a change or a focus the operator moves there, so a real touch
still keeps the card.

Test it at three levels: the tile with an `InlineStackProvider` and a probe
(`focusWithoutOpening` registers nothing; `.focus()`, keyDown, pointerDown and
change do), the walk with the real tile switched on (`realTitleTile`,
`realCaptionTile`), and a red run with the guard removed.

A store-driven re-render test must wait OUTSIDE `act(async)`: a nested `rerender`
inside an open async act queues its effects until the act exits, so a ref a hook
updates in an effect is stale when the code under test reads it a tick later.
