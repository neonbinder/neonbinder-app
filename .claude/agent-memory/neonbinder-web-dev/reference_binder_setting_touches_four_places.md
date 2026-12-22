---
name: binder-setting-touches-four-places
description: A new collection binder setting (BinderSettings) needs its key in FOUR hand-kept key lists — the demo's lives in store.ts demoOps, not demoStore.ts; the could-fit strip's per-binder data rides ShelfBinder in screen/shelf-model.ts, not fake-data.ts
metadata:
  type: reference
---

Adding a field to `BinderSettings` (`app/collection/final/data/types.ts`) is not
enough: three loops copy settings by an explicit key list and silently drop a
key they don't name.

- `data/convexStore.ts` `setSettings.withOptimisticUpdate` key array.
- `data/convexStore.ts` `setBinderSettings` undo `back` object (every field, `?? null`).
- `app/collection/final/store.ts` `demoOps.setBinderSettings` key array — the
  demo's reducer. `data/demoStore.ts` only calls it, so a plan that says
  "demoStore passes it through" really means store.ts.
- `MyBindersTab.tsx` `changeSettings` status words: an unnamed key reads
  "Saved <binder>.".

Dashboard: `ShelfBinder` (the could-fit strip's input) is defined in
`app/dashboard/screen/shelf-model.ts`; `DashCard` in `dashboard/dash-card.ts`.
`fake-data.ts` only builds them, so "the type in fake-data" usually means
shelf-model.ts. Keep new ShelfBinder fields optional so the demo builder
compiles untouched.

A BinderSettingsDialog test that clicks "Edit the rule" renders RuleBuilder,
which needs `../catalog/search` `useSearchText` mocked as well as the store
hooks (copy RuleBuilder.features.test.tsx's two vi.mock blocks).

How to apply: when briefed to add a binder setting, grep all four key lists
before claiming ownership is complete, and flag any outside your file list.
Related: [[reference_component_tests_hand_build_the_api_mock]].
