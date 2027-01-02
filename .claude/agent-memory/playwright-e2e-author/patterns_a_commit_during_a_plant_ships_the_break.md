---
name: patterns-a-commit-during-a-plant-ships-the-break
description: A plant edits the shared working tree, so a coordinator's commit made meanwhile can contain the planted break; check HEAD after every plant
metadata:
  type: feedback
---

A plant changes product files in the shared worktree for one to two minutes. If someone commits the
same file in that window, the commit contains the break. The tool then restores the working copy, so
the tree is right, the unplanted run is green, and only HEAD is wrong (`git diff HEAD` shows your
planted line coming back).

**Why:** NEO-1115: a plant that dropped a button's held state was committed with an audit fix 10 s after
it started.

**How to apply:** compare `git rev-parse HEAD` before and after each plant, and run
`git diff HEAD -- app components convex` (from `apps/web`) after the last one: it must be empty. If it
is not, say so at the top of the report, naming the file and line. Name the files you plan to plant in
when a sibling is still committing. Related: [[patterns-planted-break-collides-with-a-sibling-plant]].
