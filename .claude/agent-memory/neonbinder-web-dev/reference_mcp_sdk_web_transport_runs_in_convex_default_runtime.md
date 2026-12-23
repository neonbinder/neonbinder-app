---
name: reference-mcp-sdk-web-transport-runs-in-convex-default-runtime
description: The official MCP SDK's web-standard Streamable HTTP transport bundles and runs in Convex's default runtime (no "use node"); one server+transport per request, and Clerk's verifyMachineAuthToken (from @clerk/backend/internal) covers OAuth tokens
metadata:
  type: reference
---

`@modelcontextprotocol/sdk` (1.x) `server/mcp.js` + `server/webStandardStreamableHttp.js` bundle with Convex's esbuild and run in an httpAction: `new McpServer(...)`, `new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })`, `await server.connect(transport)`, `transport.handleRequest(request, { parsedBody })`. Proven on a real push (ajv is bundled but never constructs code at runtime).

- A stateless transport throws "cannot be reused across requests": build server AND transport per request. That also suits per-caller tool lists (register only the tools the caller's scopes cover; the SDK then lists and refuses the rest).
- The SDK wires tools/list only when a tool is registered; for an empty list call `server.server.registerCapabilities({tools:{}})` + `setRequestHandler(ListToolsRequestSchema, ...)`.
- It needs `zod` as a direct dependency (peer) and expects both `application/json` and `text/event-stream` in Accept.
- `@clerk/mcp-tools` also bundles, but owns the 401/metadata/verification flow; not worth it when keys and OAuth share one caller shape.
- `verifyMachineAuthToken(token, { secretKey, audience })` from `@clerk/backend/internal` verifies Clerk OAuth access tokens (at+jwt via JWKS, `oat_` opaque via the Backend API) and API keys; an `ak_` key still goes through the repo's own `lib/clerkMachine.verifyApiKey`.
- `npx convex dev --once` typechecks for ~3 minutes; `--typecheck=disable` after a separate `npm run typecheck` pushes in ~10 s.
