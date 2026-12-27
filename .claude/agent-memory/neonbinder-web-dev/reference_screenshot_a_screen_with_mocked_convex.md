---
name: screenshot-a-screen-with-mocked-convex
description: Look at a new apps/web screen (both themes, desktop and phone) with no Convex deployment or sign-in, via a throwaway vite harness that aliases convex/react
metadata:
  type: reference
---

When the server side is not pushed yet (a parallel builder owns `convex/`), a
screen can still be seen in a real browser:

- Put `index.html`, `main.tsx`, `convex-mock.tsx` and `vite.config.mjs` in the
  worktree's gitignored `scratchpad/`.
- `main.tsx` imports `@/app/globals.css`, sets `<html data-theme>` and wraps the
  page in Radix `<Theme>` and a `BrowserRouter`.
- The vite config uses `@vitejs/plugin-react` and `@tailwindcss/vite`, aliases
  `^convex/react$` to the mock and `@` to `apps/web`; symlink `node_modules`
  into the harness folder.
- Drive it with a `playwright-core` script placed under `apps/web/node_modules`
  so the import resolves. Delete both afterwards (`unlink` the symlink first).

Admin screens render without Clerk when the layout guard is left out.
