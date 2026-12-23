---
name: machine-callers-run-public-functions-under-a-minted-jwt
description: The tidy *As internal variants (answerAs, setWorklistAs, runSetAs) skip requireAdmin; a remote caller (MCP, key, OAuth) must reach public functions under a Clerk-minted convex JWT, never call *As after its own role check
metadata:
  type: project
---

NB stores no role; `requireAdmin` reads the `role` claim of the `convex` JWT template. The `*As` internal variants added for step 1 of the set-building MCP take a bare `userId` and do NOT check admin. An HTTP action cannot change its own `ctx.auth`, so a remote caller that verified a key or OAuth token has two choices: call `*As` after a role check in the HTTP layer (one bug = privilege bypass, and every future dealer/collector tool needs its own `*As`), or mint a real session JWT (the `/machine/token` path in `convex/machineAuth.ts`) and call the public function through a loopback client so `requireAdmin` and ownership checks decide.

**Why:** NEO-928 planning (2026-12-21): Jason wants the same remote endpoint to grow into dealer and collector tools, and the plan's rule is "the role is never trusted to the MCP layer".

**How to apply:** plan remote tools onto public functions under a minted JWT; keep `*As` for the server executor only. Budget-sensitive public actions (setWorklist, runSet) need a clamped `budgetMs` arg for callers with short timeouts. Related: [[admin-role-of-other-users-comes-from-clerk]].
