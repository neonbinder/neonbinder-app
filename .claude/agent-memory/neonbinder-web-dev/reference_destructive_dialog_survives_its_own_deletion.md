---
name: reference_destructive_dialog_survives_its_own_deletion
description: A dialog whose action deletes the row its host panel shows — hold the preview in state, call onDone from a ref, focus the host's notice after the heading effect
metadata:
  type: reference
---

A portalled dialog launched from a keyed detail panel (PlayerDetail `key={selected._id}`) whose action deletes that panel's row:

- Read an expensive preview ONCE with `useConvex().query` into state (token ref guards a swap racing a slow answer); a live `useQuery` would flip to `null` the moment the row is deleted and tear the dialog down mid-loop.
- Drive the paged mutation loop in an async function that calls `onDoneRef.current(...)` (ref refreshed in an effect), so it finishes even if the host unmounts the dialog first.
- Keep controls `aria-disabled` (not `disabled`) while running so focus is never dropped to `<body>`; Escape/scrim refuse.
- The confirmation lives at the SCREEN (the new panel is keyed again): park the target id in a ref, and focus the notice in a screen `useEffect` keyed on the selected id — it runs after the child's layout-effect heading focus.
- `Autocomplete` options take only a STRING `getDescription`; a `SportTag` cannot render inside an option without editing the primitive.
- `convex/_generated/api.d.ts` is gitignored and stale in a worktree until codegen; hand-add the module line locally to typecheck against the real `api.<module>`.
