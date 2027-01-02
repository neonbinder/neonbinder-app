---
name: patterns-e2e-run-tool-in-practice
description: How playwright/tools/e2e-run.mjs behaves in a live agent run (NEO-622 step V) — 180 s Bash auto-background vs the slice, plant auto re-seed, digest path quirks
metadata:
  type: feedback
---

Live behaviour of `e2e-run.mjs` seen on its first validation (2026-11-20). Check
the tool's current code before relying on any line here; some may be fixed.

- **The Bash tool moves a command to the background at ~180 s** whatever
  `timeout` you pass, so `wait` with a slice over 180 s gets backgrounded (the default slice is 170 s now, which stays in the foreground).
  That is harmless: you get a task notification with the digest when the run
  ends. Do not start a second `wait` while the backgrounded one runs. Passing
  `--slice 170` keeps `wait` in the foreground.
- **`plant` re-seeds by itself** when the spec has already run on this seed
  (`ranOnSeed` → fresh): seed + setup + bootstrap, about 3-4 min, even for a
  public spec like the landing smoke test. Budget for it, or plant before the first plain run.
  **Except with `--expect`**: it skips that re-seed, so a fresh-only spec that
  already ran reds at its fixture step (`PLANT RED (--expect not matched)`). Run
  `seed` first (about 3 min), then the plant (NEO-671).
- **To exercise the 75 → `wait` cycle**, pass `--slice 5`.
- A plant that went red as planted prints `PASS (exit 0)` in the header, and the verdict
  is the `PLANT RED as planted` line below it. Read that line, not the header.
- After a plant re-seeds, the digest's "ran on this seed ... rerun with --fresh"
  note can point at the run from before the re-seed. Ignore it for a plant.
- The digest's `json:` path can name `setup.json`. The spec report is
  `<runDir>/<project>.json` (e.g. `e2e.json`).
- The screenshot or trace path in the digest can be redacted (`[long token removed]`) or
  clipped at 200 chars. Find the files yourself with `ls <runDir>/results/<project>/*/`
  (screenshot, `error-context.md`, trace).
- The digest's "convex/: CHANGED since the push (rerun with --push)" compares
  against e2e-run's OWN push stamp. A push by the workspace's deployment script
  (its seed path runs `convex dev --once`) does not update it, so the warning can
  be stale. Check the deployed code by a function or behaviour only the
  current commit has before you trust or dismiss it.
- `seed` does not start Vite. After `stop-vite`, its setup phase dies on
  `net::ERR_CONNECTION_REFUSED` at the sign-in hop (the reset and import still
  ran). Harmless: the next `run --setup` starts Vite and runs setup again.
- **Several authors on one runner:** a `wait` then `run` in two calls loses the lock to
  another author's queued command almost every time (exit 3). Put the retry in ONE
  backgrounded Bash call: `for i in $(seq 1 15); do wait; run --slice 0 <specs> > file; [ rc != 3 ] && break; done`,
  then read the file on the notification. `status` plus the newest run's `job.json`
  (`"specs"`) tells whose run holds the lock. In zsh, a spec list in a plain variable
  does not word-split; use an array for `git add -- $F`.
- **`setup ✘ not since seed` can be a dead seed, not a pending phase.** `setup` warms
  the deployment (syncs Manufacturers, etc.) before it asserts a cold column, so once
  its FIRST attempt after a seed dies part-way, every later attempt reds earlier (e.g.
  the paused branch's "No manufacturers available" with the listbox full). Every
  `run` then dies in setup for every author. Check the run dirs since `seededAt` for
  a first setup red; if so, no spec can run until a reseed: hand back "needs fresh
  seed", never reseed a shared worktree deployment yourself.
- `status` on a worktree with no `.e2e-local/` yet can crash (ENOENT on
  run.lock). Any `run` creates the folder.

**Why:** these cost time or misled the first live run. **How to apply:** any
agent driving e2e-run from the Bash tool. Related: [[patterns_local_run_backend_and_vite]].
- A `setup` red after `--fresh` leaves a half-built seed: a plain `run` re-runs `setup` on it and fails at "No manufacturers available" (setup expects an empty catalogue). Re-run with `--fresh`, not without. A Card titles dialog that opens after a parallels build (copies over 80) intercepts the next click; close it with "Not now" in the spec, naming the copies it lists (NEO-645).
- `--project both`: the mid-run reseed between desktop and mobile can fail its own verify ("FAIL selectorOptions N rows (expected 17)", then "seed failed: see run.log" and no mobile pass): rows written after the reset by work the desktop specs left scheduled. `e2e-run.mjs seed` once more, then `run --project mobile <specs>`; the second seed verified clean (NEO-693).
- `status`/the digest header say "convex/: CHANGED since the push at <t> (rerun with --push)" after a push made by the workspace's deployment script rather than `--push`: the tool tracks only its own pushes. With a clean `git status` and a script push from HEAD, it is stale bookkeeping, not stale code (NEO-743).
- Two agents in one worktree share the lock: a sibling running plants back to back re-takes it before a plain `wait` then `plant` reaches it (exit "refused: a plant manifest is still present"). In one Bash call, loop a few times: `wait --slice 150`, then the run with `--slice 0`, and retry only on "refused"/lock text (NEO-743).
- An adopting spec's desktop green says nothing about its fetch path: on a fresh seed (a sibling's `--project both` reseed) the same spec fetches and commits the whole checklist first. A red there, before your lines, is that path's finding; once the save lands, a rerun adopts and reaches your assertions (NEO-743).
- **Plant runs leave a red's leftovers locally** (the NEO-592 failure reset is
  opt-in off CI). A plant that reds mid-spec can leave copies or boxes that make
  the next spec on the worker read a different screen (seen: an eBay plant's box
  copy hid the next BSC spec's add form). Prefix plant runs with
  `PW_FAILURE_RESET=1`. Caveat: that reset re-saves marketplace sign-ins, so the
  next BSC seller spec's first press waits on the seller account again.
- **`run --setup` on a seed that already ran setup fails** setup's cold-path
  assertion (it expects an empty Manufacturers column). To redo bootstrap or
  clear state, use `--fresh`, not `--setup` (NEO-759, 2026-12-08).
- **A plant on a spec whose first press waits on the BSC seller account** reds
  at the walk, not at the planted step, when a product gap stops the wait being
  credited. Warm the account with one unplanted run (no failure reset), then plant.
- **A plant's "already ran on this seed" check is per project** (NEO-790): after `run --fresh --project mobile`, a desktop `plant` without `--expect` did NOT re-seed, so a fresh-only spec on a REAL set (shared by both projects) red at its "No cards in this checklist yet." precondition (`PLANT RED (reason unchecked)`), while a per-worker hand-made-set spec reded as planted. After a mobile run: `seed`, then `plant --expect`. Worktree `scratchpad/` from `--edit` is `../../scratchpad/x.json` (paths resolve from apps/web).
- **One combined plant stops at the first red assertion.** To prove each new assertion site (e.g. bracketed name vs team cell), follow with a narrower plant of just the second break on the same seed (the first red was pre-commit, so the set stayed empty).
- **A `convex/` plant must typecheck.** The plant's push runs `tsc`; prefixing a guard with `false &&` breaks the narrowing later lines rely on (`r.failure` on an ok-union, `plan.link` possibly null), so the push fails, the tool restores and reports ERROR (exit 2), not a red. Break the data instead: empty the constant the guard reads (`new Set<number>([])`) or flip a comparison value.

**Shared worktree lock (NEO-1107):** right after another author's run, pass `--fresh` even for a spec that
needs no fresh seed. Without it the tool can decide "setup not since seed" and re-run `setup` on an
already set-up seed, which reds at "No manufacturers available" with the 2024 brands on screen. Two of
two runs without `--fresh` did this; all with it passed.

**Offline title check before a title-spec run:** since NEO-1107 a parallel's copy keeps BSC's print run
(`SN10` in the recording's `playerAttribute` becomes `/10` in the title). Read the parallel's recorded
rows for `SN` tokens, then run `assessParallelCopyTitle` with that `printRun` before picking a name length.
