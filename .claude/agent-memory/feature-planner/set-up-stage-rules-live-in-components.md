---
name: set-up-stage-rules-live-in-components
description: Where each Set Up wizard stage's rules sit in the browser (scoring, seeds, reducers, orchestration) — what any no-screen client (MCP, server executor, native) must port first
metadata:
  type: project
---

The Set Up wizard's server calls are thin; the stage rules sit in component files (found planning NEO-940, 2026-12-22):

- Map Base preselect: pure scorers exported from `BaseSetPicker.tsx` (`scoreBaseSetMatch`, `soleExactMatch`, `preselectScore`, `preselectedChecklistKeys`) + `baseChecklistOf` in `BaseMappingForm.tsx`.
- Reconcile: seed inside `ReconciliationModal.tsx` (useMemo `seed`), reducer in `reconciliation-sources.ts`, Confirm builder inline; the auto-store-vs-open decision, held filtering, twins and the store loop are in `VariantForm.tsx`.
- Group Parallels: `groupingReducer` / `buildInitialState` / `computeDiff` in `ParallelGroupingModal.tsx`.
- Attributes: Build it's "fill empty Total Cards" is a browser loop in `AttributesGrid.tsx` (`fillTotalsRef`).
- Match Cards: seed, ~900-line reducer and Confirm builder inside `CardPairingModal.tsx`.
- Reconcile Parallels' Base check (NEO-325): verdict rules in `lib/cards/base-match.ts`, orchestration (which pending sets are probed, set aside, left out of Keep all) in the hook `components/SetSelector/base-match-probe.ts` over `api.baseMatchProbe.*`. Easy to miss: it is not in the modal's reducer or VariantForm, and NEO-941's first server port left it out.
- Reconcile's Show mapped reveal makes Ready-set links draggable, so a replay pull-guard must accept them for ATTACH, PAIR and GROUP.
- Fetch and build executors: `useSetUpFetchDriver.ts`, `useSetUpRunner.ts` + `leaf-build.ts` (imports sentences from `CardChecklist.tsx` / `ParallelBuildPanel.tsx`, so Convex can't import it as is).
- MCP `ToolContext.convex` picks only query/action; a tool needing a mutation must widen it.

**Why:** a plan that only lists the Convex functions a screen calls misses most of the work; these must move to `convex/lib/` (web re-imports them) before a server or native caller can run the stage.
**How to apply:** for any no-screen or native Set Up work, budget a verbatim port per bullet, pinned by the component's existing tests or a parity test (the `leaf-build.parity.test.tsx` precedent). Related: [[machine-callers-run-public-functions-under-a-minted-jwt]], [[scheduled-marketplace-work-has-no-caller-identity]].
