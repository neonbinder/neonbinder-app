---
name: reference-pending-focus-in-refs-and-hook-tuple
description: React Compiler lint (react-hooks/refs, set-state-in-effect) on a desk hook that parks focus after a render — keep "focus this next" in a ref and return the root ref beside the frame, never inside it
metadata:
  type: reference
---

A hook that returns `{ rootRef, status, ... }` makes the compiler lint flag every `d.status` read in the component as "Cannot access refs during render" — return a tuple `[frame, rootRef]` and keep the ref out of the object.

A "focus this once it exists" request (pile button becoming a chip, Show more landing on the first added tile, a moved card's neighbour) is a mutable want, not render output: store it in a `useRef`, write it in the event handler, and read/clear it in an effect with no deps array. `useState` + `setX(null)` inside that effect trips `react-hooks/set-state-in-effect`. The effect only runs on a re-render, which the same press causes (the store's window prop changes), so no extra state is needed.
