---
name: reference_arrival_by_next_marker_must_be_consumed
description: A "the wizard's Next brought you here" flag kept in react-router history state survives Back (POP restores the entry's state) and refresh; the step that acts on it must read it once and replace the entry's state without it
metadata:
  type: reference
---

An auto-action that should fire only when Next arrives at a step (Set Up's Map Base save-and-skip, NEO-724) cannot key on `location.state.from` alone: `navigate(-1)` restores the entry's old state, and a refresh keeps `history.state`. Put an explicit `advance: true` beside `from` in the state Next pushes, have the step latch it in a `useState` initializer at mount, and `navigate({search}, {replace:true, state:{from}})` once in a mount effect. A rail link carries no state, so it never fires either.

Also: a step that saves data other steps' "done" marks read must have `go.next` read the marks through a ref updated in an effect (the closure `onClose` calls was made seconds earlier). A form-level latch (state disarmed by the first confirm) is needed so a picker remounted by Retry does not auto-confirm again.
