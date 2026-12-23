---
name: patterns-server-executor-minted-session
description: Server-side executor that mints a Clerk session for a stored actor and replays public fns over loopback; plus agent-driven dialog reducers and server URL fetch. Conditions and traps (plan review, NEO-940)
metadata:
  type: project
---

# Server executor acting as a stored actor (plan-stage review)

Shape: internal action reads `actorUserId` from a run row, creates a Clerk
session (sign-in token -> FAPI), mints the `convex` JWT, calls PUBLIC
functions over a loopback ConvexHttpClient, revokes at the end. Acceptable
instead of `*For` variants, on these conditions (check each on the diff):

- The session helper must take a ROW id, never a userId arg: a
  `withActorSession(userId)` helper is a mint-a-session-for-anyone primitive
  for any internal caller. Writers of the actor field = only the userId
  `requireAdmin` returned, in named public mutations. Grep every `args`
  validator for the field name.
- Scheduler args = `{jobId, attempt}` only. `_scheduled_functions` keeps args
  after the run ([[patterns-filter-identity-where-minted]]): no JWT, no session
  id, no userId.
- Trap: if the worker reports its outcome over the same loopback session, an
  actor who lost admin can't report either; the job sits `building` until the
  lease ends, is re-claimed, fails again: a perpetual loop that opens a Clerk
  session per lap. Settle auth failures and crashes through an INTERNAL
  mutation, stop on auth failure, cap attempts per job, and check the actor's
  role (BAPI user read) before creating a session.
- The role is a JWT claim, so a demotion lands within one JWT lifetime, not
  "on every call". Claims moved into an internal pump carry no identity at all.
- Sign-in creation is per Clerk instance and shared with the MCP and
  /machine/token: reuse one session per run (owner+active check before reuse),
  have a global creation budget and an env kill switch. Revoke by exact,
  owner-checked session id; never "revoke all of the user's sessions".
- An agent-callable `kick` must not re-stamp the actor (opening a page would
  switch identity); batch ownership must equal the actor or confirm refuses.

# Agent actions replayed through a web dialog's reducer

- A dialog's action union usually has INTERNAL actions (stream absorb, seed,
  tag load) that inject raw state, marketplace platform data included. The
  agent gets an allowlist of operator actions, not "whatever the reducer
  ignores".
- Index-addressed actions shift as earlier ones apply: address by an opaque
  per-seed handle and resolve to the current index at replay.
- Bind the replay to the batch it was answered against (expected batch id +
  attempt); a re-park otherwise applies old answers to new cards.
- Candidate keys are often marketplace refs: hand the agent opaque handles,
  never the refs (same for Base/reconcile option ids).

# Server fetch of an agent-supplied URL

"https + public address" alone is not a guard in Convex (DNS rebinding,
redirect hops, v6/mapped forms). Prefer a host allowlist with
`redirect: "error"`; stream with a byte cap and an AbortSignal (absent
Content-Length reads the whole body, [[patterns-neo592-bounded-r2-get]]); sniff
magic bytes. pdf.js in node runs a fake worker on the main thread, so a
setTimeout cannot pre-empt a synchronous parse: use a worker thread with
resource limits, or prove the timeout fires in the spike. A URL preview on a
read scope with readOnlyHint is an auto-run outbound fetch an injected page
can steer.

See also [[patterns-neo928-remote-mcp-endpoint]], [[patterns-neo906-llm-facing-set-runners]].
