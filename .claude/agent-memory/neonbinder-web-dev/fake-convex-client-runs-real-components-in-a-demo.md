---
name: fake-convex-client-runs-real-components-in-a-demo
description: How to run production Convex-bound components in a no-backend demo with a nested ConvexProvider and a fake client answering by function name
metadata:
  type: reference
---

A no-backend demo can render the REAL components (checklist panel, Group Parallels, Attributes panel, Tidy Up walk) by wrapping them in `<ConvexProvider client={fake}>`. The nested provider overrides the app's.

- The hooks only call `watchQuery(ref, args)` (returns `{onUpdate, localQueryResult, journal}`), `query`, `mutation`, `action`, `connectionState`, `subscribeToConnectionState`. Answer by `getFunctionName(ref)`.
- Type each answer as `FunctionReturnType<typeof api.x.y>` so a changed validator fails the typecheck, not the demo.
- `localQueryResult` must return the SAME object while the answer is deep-equal, or `useQuery` consumers re-render forever. Re-run answers when the in-memory store's version moves.
- A query answer may be async (a production helper that awaits `db.get`): return the last value (or undefined = loading) and call the watch's callbacks when it settles.
- An unanswered function must throw loudly and name itself. The first missing one crashes the error boundary, so discover the rest iteratively: a script opens each view, reads `console.error`, you add the answer, repeat. Batch the "not eligible" shapes of sibling controls (conversion, move-to-brand) in one go by grepping the panel's children for `api.` calls.
- Reuse production pure code instead of re-deriving: `titleForStoredCard(ctx, card)` (convex/storedCardTitle.ts) only needs `ctx.db.get(id)`, so a fake `db.get` over the store gives the real listing title; `needsTidyUp` / `deriveCardAttention` give the real counts.
- Keep fixture ids in a tiny module (`ids.ts`) that fixtures import: two modules that read each other's constants at load time hit a TDZ error when the store imports the fixtures.
- Seed shapes that look right on paper but break the real component: a set row's value is "Bowman Chrome" (the year is its own level), or the face header reads "2026 2026 Bowman Chrome".
