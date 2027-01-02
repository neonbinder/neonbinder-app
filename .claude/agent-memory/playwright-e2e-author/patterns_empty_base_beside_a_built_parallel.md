---
name: patterns-empty-base-beside-a-built-parallel
description: NEO-1138 UI route to an empty Base beside a Parallel type that holds cards (the Build step's source pick above failed rows) on a hand-made set, and why a fresh set cannot start there
metadata:
  type: project
---

A hand-made set that already holds a card gets no "Set up this set" door (no marketplace part to link), so the state is
reached only through a run that already exists:

1. Parallel type with Gold and Blue, then `Base` by "+ Custom", no cards. "Set up this set", rail to Build, Build it: no
   question (no parallel holds a card yet), "Base: Built 0 cards", Gold and Blue fail on "Base has no cards yet".
2. Set Builder: add one card to Gold by hand with "No Team for the new card" pressed (an unteamed card is pink and holds Blue).
3. "Continue set up" opens on Checklist (the first step not done), so go to Build by the rail again. The question now sits
   above "Build results"; "Try again for Blue" has the question as its accessible description.
4. "Copy from Gold", then Try again for Blue: "Blue: Built 1 card". Gold turns to "Built 1 card" by itself.

On a custom sport the Base's own job ends "Built 0 cards", not failed. Related: [[patterns-set-up-wizard-no-base-set-fixture]].

**Why:** NEO-1138, 2027-01-01. **How to apply:** any spec or manual check that needs an empty Base that does not count.
