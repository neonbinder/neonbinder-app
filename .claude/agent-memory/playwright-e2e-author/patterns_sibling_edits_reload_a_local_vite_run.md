---
name: sibling-edits-reload-a-local-vite-run
description: A local spec red with "element not found" on a link that exists in other runs can be a Vite HMR reload caused by a sibling agent editing files in the same worktree; check the Vite log timestamps
metadata:
  type: pattern
---

In a shared worktree another agent's edits (even `*.test.tsx` under `app/`, or a new scratch spec under `playwright/`) make the running Vite dev server hot-update or full-reload the page under a running spec. Signature: one red on a step that is green on every rerun, the failure screenshot showing the page in a different state than the assertion implies. Proof: the Vite log (`[vite] hmr invalidate ... / page reload <file>`) has lines at the red's timestamp. Rerun; do not touch timeouts.

Also: never create a scratch spec inside `playwright/tests/` mid-run for the same reason; make it between runs and delete it.

Related: [[patterns_local_run_backend_and_vite]], never diagnose timing first (GUIDE).

Pick List / Sales eBay specs (NEO-520): the toggle of a title-only eBay line is named `Pulled <title>, not in NB, eBay <order>` even though no "Not in NB" chip renders; a no-title line is `Unmatched sale, eBay <order>`. A `has:` filter built from a locator scoped to the same group never matches (GUIDE has/hasNot gotcha); build it with `pickRow`.

NEO-645 additions: Vite's `server.watch.ignored` covers only `playwright/report` and `playwright/results`, so a Playwright `--output` inside the project (e.g. `.e2e-local/...`) and any rsync into a frozen run snapshot's `playwright/` both reload pages under running tests. Put `--output` in the scratchpad. With no Vite log at hand, the trace proves it: unzip `trace.zip` to the scratchpad and list `console` events `[vite] connecting...` against the `before` actions; one not preceded by a `goto` is an unprompted reload (a black failure screenshot is the page mid-reload).

NEO-773 addition: even a sibling's edit to `playwright/SET-REGISTRY.md` full-reloaded the page mid-spec (a feature field's Enter "lost" its Saved toast; the snapshot showed the drawer gone). Exact proof without the Vite log: in the trace's `*-trace.network`, the reload re-fetches `src/main.tsx?t=<epoch ms>` and `*-trace.trace` has an `event` `dialog` of type `beforeunload`; `date -r <epoch s>` matched the file's `stat` mtime to the second. Rerun once; delete the unzipped trace afterwards (it holds testing tokens).

NEO-736 addition: an `hmr update /components/SetSelector/CardPairingModal.tsx` from a sibling mid-run remounted the set builder: Match Cards vanished and the "Select Base Set" picker reopened (the page's opening state), reading as a plain locator timeout on the next Match Cards click. `page reload .e2e-local/.../traces/resources/*.html` lines in the same log are harmless (Vite reloads only a page whose own path is that html). Before a `plant` on a product file, `git status` it: a plant during a sibling's unit-test run on that file turns their gates red; wait until their edits are committed.

NEO-956 addition: Tailwind's Vite plugin sends a full reload with NO log line when any file it scans changes, and creating or deleting a scratch file under `convex/` counts (a sibling's temporary tsconfig there was enough). Signature: `page.evaluate: Execution context was destroyed` inside `expectAccessible`. Proof without a log line: the trace's `main.tsx?t=<epoch ms>` of the reload against the mtime of the DIRECTORY the file was deleted from.
