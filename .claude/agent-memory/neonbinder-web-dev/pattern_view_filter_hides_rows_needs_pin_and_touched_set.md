---
name: pattern-view-filter-hides-rows-needs-pin-and-touched-set
description: A live-derived "hide the clean rows" view filter must pin the focused row and keep every row the operator touched, or rows vanish under their hands
metadata:
  type: reference
---

A filter that hides rows by a predicate over LIVE state (Match Cards' "Only cards that need you") lets a row vanish the moment an operator action or a re-delivery makes it clean. Two view-only React states fix it, never stored: a `pinnedKey` set by `onFocusCapture` on the row and cleared by `onBlurCapture` when `relatedTarget` is outside the row (when `relatedTarget` is null, a window blur leaves `document.activeElement` inside the row, so keep the pin then), and a `touchedKeys` set added to at every dispatch site the operator drives. Cleared also by the toggle itself.

Test it by mutation: remove the pin and touch lines and watch the tests go red. A row "turning clean while focused" is driven in a test by re-rendering with a changed `sources` prop, since ABSORB never re-scores an existing pair. `act(() => el.blur())` releases the pin; `fireEvent.blur` does not move `activeElement`.

Announce a toggle from its onChange only, never from an effect on the count, so streaming drift stays silent.
