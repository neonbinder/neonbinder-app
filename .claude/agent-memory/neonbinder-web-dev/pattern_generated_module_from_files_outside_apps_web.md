---
name: generated-module-from-files-outside-apps-web
description: Serving a repo-root file (a skill, a doc) from Convex: a committed *.generated.ts, its staleness test, and the CI path filter that makes the test run
metadata:
  type: project
---

A Convex function cannot read a repo file at run time, so text kept elsewhere in the repo ships as a committed generated module (`scripts/set-builder-skill.mjs`, `npm run skill:build` / `skill:check`).

- **Name it `x.generated.ts`.** The Convex CLI skips files with more than one dot as entry points, so it needs no `_generated/api.d.ts` entry and is only bundled through whatever imports it.
- **Write one array item per line of text**, joined with `\n`, so a source edit reads as a line diff.
- **The staleness test goes in `scripts/*.test.mjs`** (node environment, may read files). A test under `convex/` is edge runtime.
- **Add the source path to the `web` filter in `pr-pipeline.yml`.** `.claude/**` and `docs/**` alone are inert, so the web unit lane would not run and the stale module would merge; a matched area filter also defeats the inert skip.

**Why:** NEO-972, the MCP serving the set-builder skill.
**How to apply:** any time the app serves a file whose source must stay outside `apps/web`. See [[mcp-stage-tool-rows-and-mirror-tests]].
