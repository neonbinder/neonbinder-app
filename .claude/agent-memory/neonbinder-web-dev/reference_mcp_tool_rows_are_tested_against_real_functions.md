---
name: mcp-tool-rows-are-tested-against-real-functions
description: Test an MCP registry row by calling row.run with a context whose client is convex-test's withIdentity handle; a fake client answering anything proves nothing about leaks. Also how the read/write ToolContext split is typed.
metadata:
  type: reference
---

- `convex/mcp/registry.ts` rows are plain objects: `toolByName(name).run(args, { feedbackOffered: false, convex: async () => t.withIdentity(ADMIN) as unknown as WriteClient })`
  runs the REAL public function on convex-test (same `(ref, args)` call shape as the loopback client). A leak test
  (sentinels planted in run/job/fetch rows, stringify every output) belongs there; `server.test.ts`'s fake client
  answers whatever the test says, so it can only pin which functions are called and in what order.
- S6 split: `defineTool<I, W extends boolean>` types `ctx` from the row's own `writes` literal (`WriteToolContext` for
  `true`, `ToolContext` with no `mutation` for `false`); `McpToolRow.run` takes the wide one so the server hands every
  row the full client. Convex's tsconfig excludes `*.test.ts`, so typecheck test files with a scratch tsconfig that
  extends it and includes them (the existing server.test.ts has one baseline error).
- Every request takes a `calls` token; a write row takes `writes` on top, so a budget assertion is
  `["calls","writes"]` for a write and `["calls"]` for a read, never `["writes"]`.
- A follow-up call a tool makes after its own (set_answer's `setUp.kick`) shows up in the fake's `ran` list; give the
  HAPPY table an `after` list rather than loosening the equality.
- `row.run` SKIPS the zod input schema: parse through `z.object(tool.inputSchema)` first, or a round trip passes
  while the server would refuse the value. A zod cap on a value the tool itself handed out (question key, cursor that
  carries its whole input) must be at least what the backend can emit; NEO-1115 needed a 4096 cursor cap where the
  shared one was 200.
