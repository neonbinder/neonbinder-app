---
name: split-a-mixed-file-into-part-commits-by-reverse-edits
description: When three briefed parts all edit one big file and each must be its own commit, finish the code, then derive each earlier state by reverse-replacing that part's blocks in a scratchpad copy
metadata:
  type: reference
---

`git add -p` is unavailable (interactive flags are refused), and hunks of parts that touch the same function
(e.g. a row component's badge, count and describedby) do not split cleanly by line.

**How to apply:** write all parts, save the final file to the scratchpad, then python-`replace` each part's blocks
back out (asserting `count == 1` per block) to get the state before part N. Commit order: place the earliest
state in the tree, `git add` explicit paths, commit, copy the next state in, repeat; the last copy is the final
file. Split a shared test file the same way (a badge-only copy for the first commit). Lint and run the
related tests at each state. A suite run can also write golden-corpus snapshots into the tree: revert
those before the report.
