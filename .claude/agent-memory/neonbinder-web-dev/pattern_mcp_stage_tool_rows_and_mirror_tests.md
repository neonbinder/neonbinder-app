---
name: mcp-stage-tool-rows-and-mirror-tests
description: Adding MCP rows over existing public Convex functions (convex/mcp/registry.ts): output schemas, the 64 KiB body cap, the preview-as-read-row pattern, testing zod against Convex validators, and guide-text pins
metadata:
  type: feedback
---

- **A write that has a dry run gets two rows, as `set_answer_preview` / `set_answer`:** a `writes: false, dryRun: true` read row (sets:read) that calls the function with `dryRun: true`, and a write row whose schema has no `dryRun` at all. A read-scoped key can then never reach the real write.
- **An `outputSchema` lists every top-level key the function can return** (a refusal union has `ok`, `message` plus each success field, all optional); nested objects are `z.looseObject`. Client-side validators reject a key the schema never named.
- **The endpoint body is capped at 64 KiB** (`MAX_BODY_BYTES` in `mcp/server.ts`), so a text input (a pasted checklist) needs its own `.max()` well under it; a longer text cannot be sent and the guide tells the agent to leave it for the admin.
- **Mirror test (zod vs Convex validators):** no public parser exists, so call the real function through `convex-test` with the same args and treat any throw that is NOT an argument-validation error as "validators accepted it" (the handler then refused by sentence). Check the accepted samples AND bad samples (unknown action type, wrong enum, missing field) in both directions. Swap made-up ids for real rows of the right table, because `v.id` checks the table.
- **A tool row's `run` receives parsed args**: in tests, parse with `z.object(row.inputSchema)` first (as the server does) so an extra key is dropped, then call `row.run`.
- **`mcpGuide` is a template literal**: no backticks, no `${`. Line-wrapped prose breaks `toContain` pins, so fold whitespace (`.replace(/\s+/g, " ")`) before asserting a quoted sentence. Pin refusal phrases against the function's exported message constants too, so a reworded refusal leaves a red test, not a stale guide.
- A read that may reach a marketplace through the fetch cache (`fetchRawOptions`) still takes `readOnlyHint: true`; set `openWorldHint: true` on it as well.
- Reconcile-style stages come before Group in the wizard (`components/SetUp/steps.ts` STEPS: checklist, fetch, base, inserts, parallels, group, attributes, build); the parity doc's older row lists Group first.
