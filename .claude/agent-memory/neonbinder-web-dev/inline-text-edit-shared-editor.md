---
name: inline-text-edit-shared-editor
description: components/forms/InlineTextEdit is the one inline pencil-and-field editor; hosts own the text, labels, error wording and focus after a save
metadata:
  type: project
---

`components/forms/InlineTextEdit.tsx` (NEO-706, moved out of `RenameEntityControl`) draws only the pencil, or the field plus its `role="alert"` line, as siblings. The host puts them in a wrapping flex row and hides its own copy of the text while `onBusyChange(true)`.

- Pass `onSaved` when the host places focus itself (Tidy's `useAnswered`): the pencil refocus is skipped after a save only, still done after Esc or an unchanged close.
- `describeError` decides the refusal wording; the default is `e.message`. A ConvexError's `.data` string is not in `.message`, so a host reading server refusals must pass one.
- `ariaDisabled` keeps the pencil focusable but inert (the Tidy walk's convention: never native `disabled` on a control the keyboard sits on).
- In a Tidy tile, register the open field with `useInlinePart(open, () => handle.cancel(), scopeRef)` so Enter and Esc never mean Save & next / Save for later.
- A mock of `convex/_generated/api` that lists modules by hand needs the new module added, or every test that renders the host crashes on `api.<module>` being undefined.
