---
name: per-row-hook-counts-use-report-up-probes
description: A ledger that needs a live per-row subscription (card count per built leaf) renders a null probe component per row that reports up through a stable callback; the header and hold rules read the parent's map
metadata:
  type: reference
---

A list header (N need you) and a row's hold both depend on a per-row `useQuery` (Set Up Build ledger: `getCardChecklist` per built leaf). Hooks cannot loop, so render `<Probe key={id} onChange>` (returns null) per row; it computes the number with the production predicates and calls `onChange(id, facts | undefined)` from an effect, cleanup reports `undefined`. The parent keeps a Map in state with an equality guard (return `prev` when unchanged) so a probe re-reporting the same facts never re-renders. Derive row states in a pure function of (jobs, map) and test that; the probe needs only one small test with `needsTidyUp`/`blocksParallelBuild` mocked.

Related gate trap: in zsh a `FILES="a b c"` variable is not word-split, so `eslint $FILES` sees one path; use an array `FILES=(a b)` and `"${FILES[@]}"`.
