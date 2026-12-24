---
name: moving-client-logic-to-convex-lib-needs-its-import-closure
description: Moving a pure client module into convex/lib drags its pure imports along; convex never imports components, so move the closure and leave export-star stubs
metadata:
  type: reference
---

No convex file imports from `components/` (only comments mention it), and `convex/lib/*.ts` is not linted. When a rule moves into `convex/lib/<area>/` for the server and native clients, move the pure modules it imports too (e.g. a label helper, a copy-strings file), `git mv` them, and leave `export * from "<relative path to convex/lib/...>"` stubs at the old paths so every importer and test keeps working with no edit.

- Types a component owns (props shapes, result types) go to a `*-types.ts` beside them; the component re-exports and also `import type`s them (a bare `export type {…} from` does not bring names into local scope).
- A `useMemo` seed or a click-handler item builder becomes a pure function taking only the props it reads; the effect/ref/focus state stays in the component.
- When two builders share a worktree and `git mv` has staged one's rename, commit with an array of explicit paths (`P=(…); git add -- "${P[@]}"; git commit -- "${P[@]}"`); zsh does not word-split a string var.
- Parity test for a moved decision: run the planner over a branch table AND `between()/inOrder()` the form's source to pin how each plan kind maps to effects.
