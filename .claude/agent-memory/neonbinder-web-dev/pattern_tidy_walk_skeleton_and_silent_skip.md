---
name: pattern-tidy-walk-skeleton-and-silent-skip
description: How Tidy Up shows a held next card as a skeleton and steps off it silently (probe chain, replace, no trail growth) and the lint/typing traps met building it
metadata:
  type: project
---

Tidy Up never waits on the next card (NEO-694): the pick navigates at once, and a card
`memory.pickHold` says is held renders as an aria-busy skeleton with nothing of the card on it.

- State is one `probe` ({ids chain, router entryKey}); `skeleton` is derived each render from
  the memory holds, never held. A card that settles and still needs the operator clears the probe
  in the render phase (React's adjust-state-while-rendering), so it is never re-skeletoned by a
  later write.
- The silent step is `replaceCard(next)` (history replace) inside `startTransition` together with
  the chain extension; the skeleton stays up until that replace commits, otherwise the resolved card
  draws for one frame. The trail only grows for a card that is not under the skeleton, so Back
  (footer or browser) never lands on a card the user never saw.
- `react-hooks/set-state-in-effect` rejects a bare `setX` in an effect body; wrap the state and the
  navigation in `startTransition` (or move the clear to the render phase) instead of a disable comment.
- `WalkMemory.noteRows` must bump when a card leaves a hold that still holds others, or a partial
  release never re-renders the waiter.
- The card's own `useLinkOnOpen` call is the "check"; it marks the card checked (`markChecked`) so
  the "check" hold lifts. Announcements for a card under the skeleton are parked as link notes and said
  only if the card is then shown.
- Existing loading look: `bg-chip motion-safe:animate-pulse` bars and the dashed `border-rule-strong`
  tile shell (TidyTile's waiting state); there is no shared Skeleton primitive in `components/`.
