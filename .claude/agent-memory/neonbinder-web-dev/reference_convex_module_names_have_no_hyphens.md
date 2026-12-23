---
name: convex-module-names-have-no-hyphens
description: Moving a kebab-case web helper into convex/ means renaming it camelCase — Convex refuses hyphens in module paths — and leaving a one-line `export *` stub at the old path
metadata:
  type: reference
---

A file under `convex/` (every `convex/lib/**` file is pushed as a module) may only have alphanumerics, underscores and periods in its path; the web helpers are kebab-case (`pairing-cards.ts`). When a rule is ported into `convex/lib/<area>/` for the native clients, rename it camelCase (`pairingCards.ts`) and leave `export * from "../../convex/lib/<area>/pairingCards";` at the old path, so no importer, test or `vi.mock` changes. Check the moved file's relative imports (`../../../lib/...`, no `@/`), and bundle-check with `npx esbuild <files> --bundle --platform=neutral '--external:convex' '--external:convex/*'` (quote the globs in zsh): `convex dev --once` fails with a silent exit 1 on an unresolvable import.

A moved module that types `FunctionReturnType<typeof api.x.y>` takes `import type { api } from "../../_generated/api"`; only the Convex-client binding (`convexLeafBuildDeps`) stays in the web file. A source-slice parity test that reads the old file must read old + new concatenated, with only its path assertions changed.
