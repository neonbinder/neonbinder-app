---
name: reference-a-react-hook-cannot-move-under-convex
description: Moving a rule "into convex/" that lives in a file with a React hook — extract the pure settle/run functions, leave the hook, export-star stub at the old path
metadata:
  type: reference
---

`components/SetSelector/base-match-probe.ts` mixed a React hook with the queue's batching and judging. The rule
(batching, settling, sign-in stop) moved to `convex/lib/` as pure functions the hook calls; the hook stays in `components/`
(convex/ must not import React) and the old path re-exports the moved names with `export *`. The server gets its own runner
over the same settle functions, with a deadline the browser's queue never needed (report that bound as a behaviour change).
A status-only field that disagreed with production's default (`listsState ?? "running"`) is fixed on the status read, not
on the default the web hook relies on.
