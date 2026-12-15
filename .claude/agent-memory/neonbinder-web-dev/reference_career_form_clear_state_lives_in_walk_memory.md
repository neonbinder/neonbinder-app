---
name: reference-career-form-clear-state-lives-in-walk-memory
description: Tidy Up career form — "emptied form" is one signal (Clear or by hand), kept in WalkMemory per card+player+team, and the walk's save() reads it; Esc in the empty team box must call onDone
metadata:
  type: reference
---

A form that must outlive its own unmount (Esc, Back) and silence a server default keeps its flag in `WalkMemory` (survives `leaveCard`, like `heldBack`), and the walk reads it in `save()` instead of each form registering a hook. A before-save `wrote` key is the GAP (player + the row's own team), never the player and never the team the form was changed to. The auto-open suppression takes `cleared` as a prop read only at mount and on the prefill false-to-true transition, never as a continuous driver, or Clear would close the form it just emptied. A name-box Escape that stops propagation (CareerTeamEntry) must itself call `onDone` on an empty form once Clear parks focus there.
