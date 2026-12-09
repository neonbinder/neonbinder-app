---
name: parity-pin-greps-the-panel-call-literal
description: components/SetUp/leaf-build.parity.test.tsx pins the exact source text of ParallelBuildButton's build call; a changed call shape fails it only in the related/full run
metadata:
  type: reference
---

`leaf-build.parity.test.tsx` reads `ParallelBuildPanel.tsx` as text and expects the literal
`buildParallel({ parallelId, waitKey })`. Adding an argument to that call (a conditional spread, a multi-line
object) turns it red. Keep the plain call as its own branch (`addOnly ? buildParallel({..., expectMode}) : buildParallel({ parallelId, waitKey })`)
rather than editing the pinned line. `vitest related` on the panel file finds it; running only the panel's own tests does not.

A new disabled-until-answered gate on a button that a CardChecklist-level test mock renders (`useQuery` mock keyed by ref string)
needs the mock to answer that ref, or every test with cards sees a not-ready button: add the ref to the test's api map AND its `useQuery` switch.
