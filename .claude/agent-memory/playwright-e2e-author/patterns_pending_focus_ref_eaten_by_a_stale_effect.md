---
name: pending-focus-ref-eaten-by-a-stale-effect
description: Intermittent toBeFocused "inactive" after an action (Save key, Disconnect): a focus-target ref set after await is consumed by a passive effect still pending from a query-update render; deterministic repro without act()
metadata:
  type: reference
---

Shape (NEO-761 diagnosis of MySlabsPanel, from NEO-749): the component sets
`focusNext.current = "heading"` after `await action()`, then `setPhase(...)`, and
a `useEffect([phase, connection, ...])` moves focus or DROPS the move when the
rendered phase says it "can't land". When the Convex Transition that changes the
subscribed query commits just before the ActionResponse (wire log: Transition
and ActionResponse in the same ms), that render's passive effects are still
pending when the continuation writes the ref. React flushes them before the
setPhase render, with the OLD phase in their closure, so the move is dropped (or
`.focus()` lands on an element under `inert` behind a dialog, a no-op) and never
retried. Red is intermittent and project-agnostic; mobile just hit it first.

**Read the evidence:** failure screenshot scroll position (a focused heading or
field would have been scrolled into view; the page sat where the click was), and
`client-wire.log` in the trace attachments for the Transition/ActionResponse order.

**Prove it without timing:** a vitest with `IS_REACT_ACT_ENVIRONMENT = false`,
`createRoot` (not RTL render, act flushes effects), a sibling `Probe` whose
`useLayoutEffect` resolves the action promise during the commit of the query
update render. Control case (resolve first, then update) passes; same-commit case
fails. Fix to suggest: tag the pending move with the phase object it waits for
and ignore it in effects whose `phase` differs (or hold the target in state so it
batches with setPhase). Product bug: report, never loosen the spec.

Related: [[strictmode-masks-single-invocation-effect-bugs]], [[red-run-script-and-client-wire-log]].
