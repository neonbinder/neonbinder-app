---
name: patterns-server-executor-minted-session
description: Server-side executor that mints a Clerk session for a stored actor and replays public fns over loopback; agent dialog reducers; server URL fetch; tombstone fallback, idle-revoke race, sweep terminals (NEO-940)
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

# Schema-stage traps for the stored actor and its session

- Tombstone plus legacy fallback (actor -> use; tombstone -> refuse; neither ->
  older starter field): every clear must set the tombstone in the same patch, or
  a cleared actor silently resolves to a DIFFERENT admin. Stamp the tombstone at
  INSERT on new rows so "neither" can only be a pre-deploy row; the fallback is
  then provably transitional and an internal `userId`-arg writer of the starter
  field stops being an identity source.
- Idle revoke races resume. Detach (CAS-clear the stored session) inside a
  mutation that evaluates the same "open work" predicate the claim mutation
  writes, THEN revoke; the worker reads the stored session inside its claim
  mutation. A mint 4xx is "actor refused" only if the session it used is still
  the stored one; otherwise it is a stranded lap. Else a sweep turns a resume
  into a cleared actor.
- A sweep that deletes only after a successful revoke leaks forever on an
  already-ended session: 404 / not active / owner mismatch = clear and delete;
  retry only on 5xx, bounded by the session's own lifetime (store createdAt).
- A store-if-absent session mutation must also refuse when the row is gone or
  its actor differs from the one the session was made for; the caller revokes.
- Narrowing an "args validators contain no secret field" grep to "functions that
  are scheduled" misses workpool enqueues (their component tables keep args
  too), helper indirection and refs held in variables. Keep the grep over every
  args validator and allowlist the internal store/clear mutations by name.

# Diff-stage traps (PR 1 build review)

- `lookupOwnedSession` (the MCP's helper) folds 429/408/401/403 into `none`. A
  caller that answers `none` with "forget the stored session and create one"
  orphans a LIVE session (unrevoked, 7 days) and adds sign-ins exactly while
  Clerk is rate-limiting. A reuse path needs a strict read: 200 + owner/active
  = reuse, 404 or 200-not-ours = forget, anything else = upstream.
- What serializes detach-vs-resume is the WORKER'S LEASE written in an earlier
  committed mutation (claim, or a driver tick) before the session is read, not
  making the session read itself a mutation: a read-only mutation still commits
  before a later detach and hands out a session that detach then revokes.
  Check the order "lease committed -> session read", and that the open-work
  predicate counts that lease.
- Clearing the actor on a refusal without comparing against a newer stamp
  fails closed (nobody acts, Retry recovers); acceptable. If a guard is wanted,
  a numeric stamp generation passed through settle is B1-compatible (numbers
  are not identity).
- Classifying "actor refused" by substring of a job's failure text
  (`Not authenticated|Admin access required`) also matches upstream error text
  carried into the failure: fail-closed, but check which strings reach it.
- An hourly sweep that `take(N)`s an index of session-holding rows, where rows
  with open work keep their session, starves rows past N for as long as the
  first N stay busy; and a purge that re-arms "while a session is held" leans
  on that sweep reaching the row. Page with a cursor or order by age.
- An MCP write tool that takes a child id (a parallel to pick as a source) and
  derives its parent from the row must check the parent sits under the set the
  call names; the underlying public mutation checks only parent/child shape.
