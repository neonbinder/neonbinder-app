---
name: pure-port-of-a-component-effect-with-rendered-parity-test
description: Moving a UI pre-select rule to convex/ when it lives in component effects, not a pure function: port it as a pure lib and pin it with a rendered-component parity test
metadata:
  type: feedback
---

When a rule (a pre-select, a default) lives in a component's effects, write the pure version in `convex/lib/` and add a `.test.tsx` under `components/` that renders the real component on fixture cases and compares the rows it marks `aria-selected` with what the pure function picks. Do not edit the component when the brief puts it out of scope; flag that it could import the lib.

**Why:** the server (MCP, native clients) must offer the same default the screen does, and a plain unit test of the port cannot prove that.

**How to apply:** one `it.each(CASES)`; include twins (two exact matches pick nothing), a sole fallback row, and "already linked" cases. Name rows in the test the way the dialog's aria-labels name them.

Related: an opaque handle for marketplace ids is `h_` + 12 hex of SHA-256 over set, side and id (`convex/lib/optionHandles.ts`); an action must re-fetch and re-resolve on save, never trust a handle from an earlier call. `attributesRowsOfSet` takes `Pick<QueryCtx,"db">` so queries can call it. A recorder wrapping a real mutation with `vi.mock` + `_handler` is the way to assert what a server action sent.
