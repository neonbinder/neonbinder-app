---
name: patterns-both-projects-locally-worker-index-vs-reseed
description: Running a spec batch on e2e then e2e-mobile on one per-worktree deployment — when a different WORKER_INDEX is enough and when only a re-seed works (sole-writer set specs)
metadata:
  type: feedback
---

A spec whose only fresh-only state is a `recordedNoMatchPlayer(env, pool)` name
(keyed by `WORKER_INDEX`) and per-attempt minted teams can run a second time
without a re-seed: pass a different `WORKER_INDEX` (8 desktop, 9 mobile, 10/11 for
a planted-break or recheck run). Locally 3-11 all fall back to `TEST_EMAIL`, so it
is the same user; run `bootstrap` for the new index first.

A spec that commits a SHARED registry set (e.g. `tidy-up-team-link-saves-the-printed-name-as-a-team-alias`,
via `fetchOneMarketplaceSetChecklistToTidyWalk`) does NOT separate by worker: its
second run fails at `No cards in this checklist yet.` (the precondition, by
name). That red is the documented "re-seed first", not a product bug: re-run
`agent-convex.sh --seed`, then `setup` and `bootstrap`, then the mobile run.

**Through `e2e-run.mjs` the swap is not free (NEO-645, 2026-11-23):** `run`/`plant
--worker N` for an index not bootstrapped since the seed runs the `setup` project
again, and `setup` asserts a cold Manufacturers column, so on a warmed seed it reds
("No manufacturers" / sync error at 45 s) before the spec starts: a plant reports
`PLANT ERROR: a setup/bootstrap phase failed`. The seed's recorded setup stays green
and other authors' runs are unaffected, but nothing of yours ran. So with e2e-run a
second fresh-only run (mobile, or a plant) needs a fresh seed: hand it back as
"needs fresh run" when you may not reseed.

That failing `setup` still opens with `/testing/reset` (per-user wipe plus
seed-credentials) for that index, and locally the index IS the shared `TEST_EMAIL`
user: a parallel author's per-user rows go too. Don't `--worker N` the tool when
another author shares the worktree. The tool's "already ran on this seed, re-seeding"
check reads only its own run records: a manual `npx playwright test` run is invisible
to it, so a following `plant` without `--expect` does not re-seed and reds on the
fresh-only precondition (seen NEO-678, 2026-12-01). Run `seed` yourself first.

**Why:** NEO-617 batch run, 2026-11-19 — 7/8 mobile specs passed on a fresh
WORKER_INDEX, the sole-writer one failed on its precondition.
**How to apply:** before a two-project local batch, sort the specs: player-name-only
ones take a worker swap; any spec in SET-REGISTRY's sole-writer list needs the re-seed,
so run those first on mobile after a re-seed, or budget the ~6 min re-seed.
Related: [[patterns_rerun_a_fresh_only_spec_without_a_reseed]].

**A second worker beside another session's e2e-run (NEO-773, 2026-12-09):** the
tool's per-worktree lock refuses a second run (exit 3), and its `plant` on an index
it never bootstrapped plans `setup` (a re-seed), so when the coordinator assigns
you a parallel index, run Playwright directly with `.env.local` loaded, that
`WORKER_INDEX`, and your OWN `--output=` plus `PW_REPORT_DIR`/`PLAYWRIGHT_JSON_OUTPUT_FILE`
under `.e2e-local/<yours>/` (the config's `outputDir` is shared and Playwright
empties it at start, which would delete the other session's red artifacts). Run
`--project=bootstrap` for the index first (seconds). Plant by hand: back the file
up, edit, run, copy back and `cmp`; prefer a client-side plant, since a `convex/`
plant re-pushes functions under the other session's run.
