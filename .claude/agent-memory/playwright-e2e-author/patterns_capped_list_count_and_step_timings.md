---
name: patterns-capped-list-count-and-step-timings
description: A count whose page list is capped (smart binder MAX_NEEDS 900) and other specs' writes move it; guard page asserts by an upper bound; measure waits with test.step durations from the JSON report
metadata:
  type: feedback
---

**Shared-catalogue counts move under you.** A smart binder on 2024 Topps Chrome with
"Show every parallel" counts every built parallel; base-parallels-build-from-section builds
one (300 cards) per seed, which takes the need past the 900 slots the binder draws
(NEO-925: 622 need fresh, 922 after the build). Assert "at least" (before + the cards you
know), never an exact delta, and record the state with
`test.info().annotations.push({ type, description })` so the report says which one ran.

**Pages past a cap: guard by an upper bound, not by hope.** The binder draws only the
first 900 empty slots in walk order (Base, Insert, then parallels by name). A page of
parallel P is certain only while `needBefore + others < 900`, where
`others = need - (needBefore + P's cards + your own cards)` is every slot that could sort
ahead of P. Assert P's pages inside that guard; outside, annotate and skip only that part.

**Read a count line without waiting:** `Number(re.exec((await loc.allTextContents())[0] ?? "")?.[1])`
gives NaN while the line is absent, so an `expect.poll` never hangs on `textContent()`
when the line vanishes mid-recompute.

**Measured times without a trace:** wrap each wait in `test.step("name", ...)`; the
run's `<project>.json` carries `results[].steps[].duration`. A green run keeps no trace,
so this is the way to report a wait's real length (Jason's rule: >7 s only while the UI
shows a waiting state). Poll backoff makes a short step read ~1.9 s; treat it as an upper bound.

Plant for a "count survives the cap" product fix: make the tally return null when the
read is truncated; the spec reds at the count poll with `Received NaN`.
Related: [[patterns-e2e-run-tool-in-practice]].
