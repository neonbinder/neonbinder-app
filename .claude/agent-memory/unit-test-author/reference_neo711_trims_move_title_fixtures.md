---
name: neo711-trims-move-title-fixtures
description: NEO-711 small trims ("#", periods, "&", "Jr", plurals) make 81-85 char title fixtures fit before any cut; how to keep a cut-order test biting, and probing sweeps with tsx
metadata:
  type: reference
---

Since NEO-711, before every numbered cut the generator tries six trims (number "#",
periods not between digits, " & " -> ", " then " ", "Jr", listed plurals in level names).
A fixture that was a few characters over 80 now fits by trims alone, so a test meant
to pin step N silently stops reaching it.

- To keep a step-N test biting, lengthen the filler (e.g. `"Q".repeat(n)` set name) until
  the all-trims title is still over 80 but the step-N cut fits; keep the old length as its
  own case pinning the trimmed literal (never delete the case).
- A title missing "Jr" was rendered with trims 1-5 on, so it has no `#`, `.`, `&` or `,`:
  a good invariant for sweep tests instead of the old "suffix never trimmed" regex.
- Trims are put back after step 25: an over-cap (STOP) title is printed untrimmed.
- Many players joined by " & " collapse under trim 4, so a 20-player "STOP" fixture now fits.
- Probe exact sweep output with a `npx tsx` script in the worktree `scratchpad/` importing
  `listingInputsForCard` / `assessListingTitle` / `leftOutOfTitle`, then pin literals.
- Cut order lives in the `ROW` table (step numbers); a source-scan pin must read `ROW`
  values, not the call order inside `planCuts` (see [[reference-neo609-title-levels-test-patterns]]).

Adversarial pass (generateListing.adversarial.test.ts):
- vitest's setup swallows console.log; to probe many fixtures at once inside a test
  (needed for the `uncapped` doMock raw title), appendFileSync to scratchpad/ instead.
- Trim budget for fixture sizing: "#"=1, each non-digit period=1, " & "->", "=1 then
  " "=1 more, " Jr"=3, plural=1 (2 for -es words). Size raw so the target trim is the first fit.
- `foldTrims` in leftOutOfTitle strips "Jr" from both sides, so father/son cards
  ("Vladimir Guerrero" + "Vladimir Guerrero Jr.", or "Ken Griffey Sr." + "Ken Griffey Jr.")
  never list the missing son: a fold that hides a real loss. Left as it.todo.

Planted-break proof (coverage-audit round):
- Plant in one bash call: cp original to scratchpad, python exact-string replace (assert
  count==1), run vitest to a log, cp back, then shasum + `git diff --exit-code`. Keeps the
  plant live only for the run when an E2E agent shares the worktree.
- `if (Math.random() < 2) return false;` / `&& Math.random() > 2` disables a branch without
  unreachable-code complaints from esbuild.
- trimToFit no-op reddens the trims/cutLoop/adversarial/generateListing/titleLevels/subject
  files but none of the college or parallel-copy tests (their fixtures are sized past trims);
  the college flip reddens only steps.test.ts, listingTitleCollege and the parallel-copy test.

Set-name retitle cut reason (tidyCards.apply.test.ts):
- To get a card cut past its team UNDER the new short name: set the leaf's
  `metadata.listingShortName` first, search player-name length with
  `titleForStoredCard` + `titleCutFields`, then unset metadata and `stampGeneratedTitle`
  (writes only the title, so truncated/reason start absent and a deleted write line bites).
- The open card and the scheduled pages both go through `retitleCardForSetName`; pin both.
- The NEO-645 refused-write list in publicFunctionAuthGuards snapshots the base leaf's
  metadata, so leaf-metadata setters (setTitleDrop) fit; add a not-vacuous admin row.
