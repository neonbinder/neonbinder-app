---
name: root-tsc-ooms-use-a-scratch-tsconfig-of-touched-files
description: Whole-app `npx tsc -p .` in apps/web can run out of heap in the agent shell; typecheck only the components/app/lib files you touched with a throwaway tsconfig that extends tsconfig.json and lists them
metadata:
  type: reference
---

`npx tsc -p . --noEmit` in `apps/web` can die with "heap out of memory" (4 GB
default) on a loaded machine, so the "grep the root run for your own files"
advice needs a cheaper way. Write `tsconfig.scratch-<ticket>.json` beside
`tsconfig.json` with `{"extends": "./tsconfig.json", "include": ["src/vite-env.d.ts", <the
touched .ts/.tsx files>], "exclude": ["node_modules", "dist"]}` and run
`NODE_OPTIONS=--max-old-space-size=6144 npx tsc -p tsconfig.scratch-<ticket>.json --noEmit`.
tsc follows imports, so a changed `convex/lib` type that breaks a component shows
up; only baseline noise (walk-memory.tsx, fakeBscNamespace.ts BigInt) remains. Do
not set `baseUrl` (TS 6 rejects it; `paths` already resolves `@/*`). Delete the
file afterwards: it is untracked scratch.
