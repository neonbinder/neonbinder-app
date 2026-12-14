---
name: portalled-dialogs-escape-a-pages-data-theme
description: A dark-only public page that scopes dark with data-theme on its root still gets light dialogs, because DialogFrame portals to body; wrap the page in ForceDark
metadata:
  type: reference
---

`data-theme="dark"` on a page's root div only scopes the page. `DialogFrame` (and any `createPortal(document.body)`) renders outside it, so a scanner, sheet or dialog follows the visitor's own mode and can come up light on a dark-only page.

Wrap the page body in `ForceDark` (`components/primitives/ForceDark`), which holds `<html data-theme>` dark while the page is mounted. Keep the root `data-theme="dark"` too.

Component tests mock `@/components/primitives/ForceDark` to a passthrough: `useThemeOverride` needs the app's ThemeProvider.

Bottom sheet from `DialogFrame`: scrim `items-end justify-center sm:items-center`, panel `rounded-t-2xl sm:rounded-2xl`, plus `inertBackground`, `trapTab` and focus back to the opener (the Print price stickers dialog is the model).

`.test.ts` files under `app/` are never collected (only `.test.tsx` there); name hook tests `.test.tsx` and use `renderHook`.
