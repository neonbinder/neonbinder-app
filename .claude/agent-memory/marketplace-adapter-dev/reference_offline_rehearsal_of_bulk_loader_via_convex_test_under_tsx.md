---
name: reference-offline-rehearsal-of-bulk-loader-via-convex-test-under-tsx
description: Run the real bulkLoad previews and upserts against a prod export in memory, from a plain tsx script; and what the rehearsal catches that a preview cannot
metadata:
  type: reference
---

A rollout script can rehearse the armed loader with no deployment: `convex-test` runs under plain `tsx`.

- Build the modules map by walking `convex/` (skip tests and `.d.ts`), `() => import(pathToFileURL(file).href)` per file, keyed `./relative/path.ts`; no `import.meta.glob` needed.
- Bare imports (`convex-test`, `convex/server`) do not resolve from a script that lives outside `apps/web`; use `createRequire(<apps/web>/package.json).resolve(...)` plus a dynamic `import(pathToFileURL(...))`.
- Stream only the needed tables out of the export zip with `unzip -p`, re-mint ids (a prod id fails the codec), drop fields that point at tables you did not load, rebuild `franchises` as stub rows, sync `teamAliases` / `playerAliases` through the owner modules' `syncTeamAliases` / `syncPlayerAliases`.
- Take `loadStartedAt` AFTER the copy is inserted, or every player reads as "created this run".
- A script copied into `<worktree>/scratchpad/rollout/` resolves `../../apps/web`; to test it without writing in the worktree, copy it into a temp tree whose `apps` is a symlink to the worktree's.

What the rehearsal caught that a dry run could not:

- A preview is a query: rows of one call never see each other's writes. Two era rows with the SAME name on one id (New Orleans Hornets 2002-2004 and 2007-2012, two Houston Comets) came back `ambiguous` only on the apply: an adopt row with no `yearsActive` reads as undated, so step 0 picks the sibling already holding the id. Send NB's own years on adopt rows.
- A "rerun writes nothing" check that only counts fills and creates passes while rows are held: count `ambiguous` too.
