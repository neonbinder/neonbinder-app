---
name: patterns-vite-504-outdated-optimize-dep-after-npm-ci
description: A blank white page at setup's sign-in hop with "504 (Outdated Optimize Dep)" console errors = node_modules was reinstalled under a long-running Vite; stop-vite and rerun
metadata:
  type: feedback
---

Symptom: `setup` reds at its first assert (`Build set parameters from marketplace data`, 120 s),
the screenshot is a blank white page, and run.log shows `CONSOLE.error ... 504 (Outdated Optimize
Dep)`. Mechanism: `npm ci` in the worktree (someone reinstalled `node_modules`) deleted
`node_modules/.vite/deps/` under a Vite started hours earlier; that Vite keeps its old optimizer
hash in memory and answers every `/node_modules/.vite/deps/*.js?v=<hash>` with 504, so the SPA
never boots. Not timing, not the spec.

Check in one call: `curl -s localhost:<port>/src/main.tsx | grep -o '/node_modules/.vite/deps/[^"]*'`
and curl one of those URLs (504 = this), and `ls node_modules/.vite/` (no `deps/`; mtime of
`node_modules` newer than the Vite's start).

Fix: `e2e-run.mjs stop-vite` (only when the run tool started that Vite: its parent is the tool's
`npx --no-install vite ... __logfilter` wrapper), then the next `run` starts a fresh one. A setup
red after `--fresh` needs `--fresh` again (see [[patterns-e2e-run-tool-in-practice]]).

**Why:** cost one full fresh run (NEO-838). **How to apply:** any local run whose setup or spec
dies on a blank page. Related: [[patterns-local-run-backend-and-vite]].
