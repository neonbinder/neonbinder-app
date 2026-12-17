---
name: neo862-set-pick-test-patterns
description: NEO-862 linkSetPicks tests — run helper default allow-list, patching a registered internal fn's _handler to fail page 2, hook waits a macrotask, null action mock reads as failure
metadata:
  type: reference
---

- Server: the `run` helper fills `names` from each card's pending names unless given; `{linked, wrote}` is returned whole.
- Fail a later page: `import("./tidyCards").linkSetPicksPage._handler` swapped for a counter that throws on call 2, restored in `finally` (convex-test calls through the same module instance).
- Break-check each guard by replacing its one line and rerunning the one file; a scratch script that copies the file, replaces an exact string (asserting count 1) and restores keeps shared worktrees safe.
- Client: `useLinkOnOpen` waits a `setTimeout(0)` before the action, so `await act(async()=>{})` is not enough; wait 5ms. `useAction` mock defaults to resolving `null`, which the hook reads as a failed call.
- Hints: `m.loadFacts(async()=>({gateItems:[],setPickNames}))` for the facts hint, `m.noteRows(map)` for the leaf-row hint; `m.setLeaf` is required or the hook never reaches the action.
