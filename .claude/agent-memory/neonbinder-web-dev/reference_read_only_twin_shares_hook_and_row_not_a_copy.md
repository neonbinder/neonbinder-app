---
name: read-only-twin-shares-hook-and-row-not-a-copy
description: giving a read-only twin of an owner view the owner's behaviour — split the dnd wrapper off the row, share a state hook and a press hook; a second role=status breaks getByRole("status") tests
metadata:
  type: reference
---

To give a read-only twin (a visitor's view) the owner's interaction without a parallel copy: pull the owner's state into one hook (`useBoxStack`: spread state, status line, plan/slot helpers) and the card press into another (`useCardPress`, taking the dnd activator ref as an optional arg). Split the row component so the `useDroppable` call lives in the owner's thin wrapper and the shared inner row takes `rowRef`/`over` props; the twin renders the inner row alone, so no drag hook is ever called on the read-only side. Hooks must run before an early `return null` on a missing card — filter in the caller's item function instead.

Adding the owner's sr-only `role="status"` line to a page that already has one makes `getByRole("status")` ambiguous in existing page tests; those tests change to `getAllByRole("status")` + a text check (E2E specs here filter status by text, so they were unaffected).

A hook that reads the first `.nb-box-row` to measure width must be re-keyed when the twin has no rows yet (all loose) and one appears later.
