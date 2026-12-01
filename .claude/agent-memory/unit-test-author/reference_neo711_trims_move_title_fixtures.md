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
