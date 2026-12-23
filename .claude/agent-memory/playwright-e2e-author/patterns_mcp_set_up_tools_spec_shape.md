---
name: patterns-mcp-set-up-tools-spec-shape
description: NEO-940 remote-MCP Set Up spec — support/mcp-client.ts, lazy session echo on refused calls, set_setup poll cadence, per-row build steps, a plant that passes tsc, and the action-idle signature
metadata:
  type: feedback
---

**Client:** `support/mcp-client.ts` (`mcpClient(api, key)`, `mcpSiteUrl(page)`,
`initialize()`, `call`, `toolError`, `toolNames`, `post(body, { anonymous })`). Both
MCP specs use it; never re-inline post/rpc/call.

**A refused tool call may carry no `Mcp-Session-Id`.** The server opens the caller's
Convex session lazily (`ctx.convex()`), so a call the SDK's zod schema refuses (a bad
enum value) answers 200, `isError: true`, `"Input validation error: ..."` and no
session header. `toolError` passes `refusable` so the echo may be absent (one that is
present must still match). A thrown refusal inside `run` is the constant
`"NeonBinder could not run this tool..."` text and does echo the session.

**Polling `set_setup`:** one MCP call is about 0.5 s end to end (key check plus the
query), so poll every 250 ms; a 1 s interval plus a call cut at the deadline missed a
build that was done by 5.7 s. The server builds checklist rows one at a time
(about 2.7–3.0 s each with no marketplace ids), so poll one row at a time, each its own
7 s step (the `followParallelBuild` precedent), not the whole set in one 7 s. For the
fetch, read `fetch.driver.asks` first and wait for `asks + 1` settled, so a no-op
`set_fetch` goes red.

**Plant in `convex/mcp/registry.ts`:** a bare `throw` before code makes the rest
unreachable and `convex dev --once` fails tsc (`picked` possibly null, never-typed),
so the plant phase errors (exit 2) before any spec runs. Use
`if (setId) throw new Error("PLANTED...")`. Expect regex `set_build: NeonBinder could
not run this tool`.

**A slow row with healthy child calls is the action sitting idle.** One red had row 1
at 7.47 s against 2.9 s green: the candidate watch's 1 s poll read came 2.85 s after
the last, and `resolveEntities` started about 2 s after the fence was met, with every
child call at 25–360 ms. Report it as measured (see
[[action-stall-between-child-calls]]); never widen the budget.

**Why:** NEO-940, 2026-12-23. **How to apply:** any spec driving `/mcp` tools that
poll server work. Related: [[patterns-e2e-run-tool-in-practice]], [[reference-planted-break-on-convex-code]].
