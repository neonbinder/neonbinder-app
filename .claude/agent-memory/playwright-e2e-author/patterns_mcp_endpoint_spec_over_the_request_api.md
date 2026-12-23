---
name: patterns-mcp-endpoint-spec-over-the-request-api
description: NEO-928 remote MCP spec shape (JSON-RPC via playwright.request, site host from convexUrlOf, set id from ?set=); a missing Mcp-Session-Id on initialize is a Clerk session failure, read it from convex logs
metadata:
  type: project
---

Driving `POST <site>/mcp` from a spec (NEO-928, `tests/admin/mcp-set-building-clears-a-pending-name-over-the-remote-endpoint`):

- Site host: `convexUrlOf(page)` (support/scanner-app.ts) with `.convex.cloud` -> `.convex.site`.
- Client: the built-in `playwright` fixture, `playwright.request.newContext({ baseURL })`, disposed in `finally`. Headers: `accept: application/json, text/event-stream` (the SDK transport wants both), `mcp-protocol-version` on every call after initialize, echo `mcp-session-id`.
- `test.use({ screenshot: "off", trace: "off" })`: every call carries the API key as a Bearer, and a local trace records request headers.
- Set id for `set_questions`: `new URL(page.url()).searchParams.get("set")` after the drill (precedent: admin-sets-to-build).
- Pending-name fixture: per-attempt sport + pasted one-row checklist (`number,player,team` / `1,<Two Words>,No Team`), Sync, walk opens; question kind `playerName`, `printed` = the name, answer `createPlayer` with the question's `key`, `sportId`, card ids.
- Linked proof: card drawer `playerChip(drawer, NAME)` (absent before: `anyPlayerChip` count 0).
- A UI-made key is unscoped = every MCP scope, so tools/list includes `set_answer`.

**Missing `mcp-session-id` on initialize** (initialize still 200) means `openSession` failed: the server swallows it by design. Read the stage from the deployment's logs: `npx convex logs --history 3000 > file &`, wait ~25 s, `pkill -f "<worktree>/apps/web/node_modules/.bin/convex logs"` (it tails forever; there is no `timeout` on macOS), grep `mcp_session_failed`. Seen: `stage: fapi_sign_in, status: 429` (Clerk Frontend API refusing the ticket sign-in from Convex's egress) while `/machine/token` had created sessions on the same deployment earlier. Report it; do not retry-loop in the spec. See [[patterns-console-check-from-traces-and-vite-log]].

**After an API Keys step the page is on Profile**: `page.goto(<set url captured after the walk closed>)`, gate on the `Search cards` searchbox, before any drawer read.

**A revoked key keeps opening /mcp for ~40 s** (measured once, 2026-12-21: 200 at 0.8 s ... 40.0 s, 401 at 40.8 s). The product holds no cache (convex/mcp/auth.ts calls Clerk `/api_keys/verify` every request) and Clerk's listing shows `revoked: true` at once, so the lag is the verify endpoint. A single-shot "revoked key is refused" assert at 7 s goes red: a product/vendor finding for the coordinator, never a longer budget without sign-off.

**Never poll /mcp `initialize` to measure anything**: each one opens a Clerk session (ticket sign-in), so ~40 polls spent the dev Clerk budget and the next two runs got no `Mcp-Session-Id` (FAPI 429) even after a 110 s wait. Measure with at most a handful of calls, and budget the runs after it.
