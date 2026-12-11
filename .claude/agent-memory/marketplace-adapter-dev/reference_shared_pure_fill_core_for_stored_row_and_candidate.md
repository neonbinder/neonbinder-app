---
name: shared-pure-fill-core-for-stored-row-and-candidate
description: A fill rule needed by a stored cardChecklist row AND a fresh-sync candidate row lives as a pure function in convex/lib; both writers call it
metadata:
  type: reference
---

When a BSC answer must fill both a stored card (`applyBscAttributeFill`, background lane) and a fresh candidate (`resolveCandidateTeams`), extract the merge as a pure function (`convex/lib/bscAttributeFill.ts`, takes plain values, returns merged/printRun/unnumbered) and call it from both; do not write a second rule. The fresh path also needs the arg threaded through selectorOptions -> mutation args -> the `answerKey` disagreement check (else two entries for one ref can differ silently).

First-wins reading ("first PR token is the run, a later one stays as text/raw token") replaced "two runs = none" in NEO-790; checklist columns use `??=` with new sources (team cell, whole-token cell) held in separate vars and joined after the name cells' run.
