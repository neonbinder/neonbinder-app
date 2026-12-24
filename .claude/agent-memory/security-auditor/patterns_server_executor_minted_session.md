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

# Per-actor session (one per admin, reused across runs) traps

- Store-if-absent must NOT insert when the row is missing: the claim always
  leaves a row, so "no row" means a refusal/sweep detached it mid-create. An
  insert there stores a fresh session for a just-refused user (the run's actor
  is cleared only later, by settle). Refuse; the creator revokes its own.
- A detach with no compare (sweep dropping a "no session yet" row) can delete
  a session stored since the snapshot and never revoke it: compare on
  "still no session", or revoke what detach returns.
- Best-effort revokes after the row is gone (rotation's old session, a race
  loser, a refused mint) orphan a live session for Clerk's 7 days on a 5xx.
  Not a bearer without the secret key, and the JWT role claim refuses a demoted
  user, so note-level; the consistent fix keeps it somewhere the sweep reads.
- A deployment-wide sign-in bucket shared with an MCP that non-admins reach
  (tools/list opens a session to ask whoami) lets N signed-in non-admins at
  the per-user cap drain it. Give the MCP a sub-cap below the shared bucket.
- Comments claiming "every sign-in caller takes this bucket" go stale when a
  public httpAction (machine token exchange) creates sessions outside it.

# Delta traps: retiring list, detached store, sub-cap (fix-round review)

- "Store refuses when the row is gone" closes the insert, not the ABA: the row
  can be deleted and RE-CLAIMED by another worker; the stale creator's
  store-if-absent then writes into the new claim. Bind store to the claim it
  was granted (claim returns a numeric token, e.g. its `creatingUntil`; store
  requires equality). Numbers only, so the no-identity-in-args pins still hold.
- A capped "sessions awaiting revoke" list that keeps the newest
  (`slice(-N)`) drops the oldest LIVE session with no log and no revoke. Ask
  what bounds production of entries: if creates still succeed while revokes
  fail (separate endpoints, or a 429 from an unbucketed caller), nothing does.
  Minimum: log the eviction (stage only); stronger: claim refuses `create`
  while the list is full.
- A sweep time budget checked only between rows is short by the worst row:
  count per-call timeout x calls per row (list revokes are lookup + revoke
  each, plus role read, plus detach-revoke). A kill between detach and
  revoke/restore orphans the detached session. Check inside inner loops too.
- A global MCP sub-bucket taken after the per-user budget protects the shared
  bucket's other takers, but signed-in non-admins can now starve ADMIN MCP
  session opening at a lower threshold. State it as the tradeoff.

# Delta traps, round 3 (claim token held)

- A claim token equal to the claim's own expiry (`now + CLAIM_MS`) is held:
  a collision needs a detach AND a re-claim whose frozen mutation `Date.now`
  equals the original claim's, and the re-claimer passed its own role check
  anyway. Negligible; a counter would only matter if claims were frequent.
- A token arg named `claim` (not `token`) slips the B1 "no actor/session/token
  in args" regex by name, which is fine for a number; check the TYPE is
  `v.number()`, not that the regex stays green.
- A wait for a condition only the hourly sweep clears (full retiring list),
  handed back with a 5 s retry, re-runs the per-job role read every lap and
  spends the 10-minute wait budget, then takes counted laps to a "Retry"
  failure. Fail-closed availability only; a retry near the sweep cadence is
  cheaper upstream.

# Scheduled commit tail for an agent-answered dialog (NEO-942 review)

- A public action that validates, then `runAfter(0, tail)` and returns
  "scheduled", leaves the row in its waiting status (parked) until the tail
  settles. If the guide tells the agent "still parked = not confirmed, ask
  again", the agent re-confirms into the in-flight window and two tails
  commit. Re-checks inside the tail (status/attempt/batch read in a query) do
  not serialise: both read before either settles. Look for a CAS claim in a
  mutation (a numeric lease on the row) taken by the public call and required
  by the tail, and check the downstream commit has no per-leaf lock of its own.
- Settle bound only to `{jobId, attempt}` is not enough when a re-park keeps the
  attempt and swaps the batch: bind the batch id (a string, not identity) too.
- Opaque handles = unsalted SHA-256 over (leaf, batch, key) where the caller
  knows leaf and batch and the key is a marketplace ref: invertible by
  enumeration when refs are low-entropy. Acceptable only when the same caller
  can already read the refs through an admin-gated query; say so, or HMAC with
  a deployment secret.
- Gate order: compare attempt/batch before the owner check gives non-owners an
  equality oracle on another user's batch id; owner first.

# Confirm lease, delta review (NEO-942 fix round)

- A lease stamped at CLAIM time (`now + N`, N > action limit) only guarantees a
  live tail outlives it if the scheduler starts the tail within N − limit. The
  tail's start check is usually EQUALITY (`row.lease === args.lease`), which an
  expired-but-unreplaced lease still passes, while the claim treats expired as
  free: a late-starting tail plus a re-confirm = two commits. Cheap fix: the
  tail also refuses when `args.lease - Date.now() < action limit`.
- Release by compare-and-clear on the value is safe against a newer lease; the
  report path's blanket `cleared` patch is not, but it only lands for a tail
  that passed the equality check, so it reduces to the late-start case above.
- A lease taken only by the MCP path does not serialise the web dialog's own
  commit of the same row (browser commit + unbound `report`); check whether the
  web ledger reads the in-flight flag.
- Binding settle to a batch via an optional arg: confirm the build worker's
  calls pass nothing and every non-parked branch ignores it.

# Two holders of one lease, delta 3 (browser joins the MCP's lease)

- A lease shared by a server tail and a browser commit bounds only the tail:
  the action limit caps the tail, nothing caps the browser (laptop sleep,
  stalled socket; queued mutations replay on wake). Unless the browser renews
  the lease by compare-and-set between write chunks and aborts on refusal, the
  lease is advisory past its expiry and the double commit returns.
- A blanket "cleared" patch in a public, unbound report (no attempt, no batch,
  no lease) clears whoever's lease is live now: a late browser report drops a
  newer MCP lease mid-tail. Bind the browser's report to attempt (+ lease).
- A public claim/release pair added beside a gated action must copy the
  action's owner check (actor === caller, checked first), not just
  requireAdmin; otherwise any admin re-claims another's row every expiry
  (perpetual lock-out) and a compare-and-clear release on a timestamp lease is
  brute-forceable from the reactive "confirming" flag. Tag the lease with its
  holder kind so a browser release cannot drop a server tail's lease.
- A query that derives a boolean from `Date.now()` (lease live) does not
  re-run when the lease lapses; the UI flag sticks until some write touches
  the rows the query reads. The mutation-side claim is unaffected.

# Delta 4 (renew CAS, holder tag, report bound to lease)

- Holder-tagged lease held: renew/release filter on the tag, the tail's own
  release stays untagged (value match only), every clear writes both fields.
  Check every writer of the lease field also clears the tag (grep the field).
- Renew-then-write is two transactions: it shrinks the lapse window to one
  write's round trip but does not close it (a chunk in flight at sleep replays
  on reconnect). Only a lease compare inside the write mutation closes it.
- An optional binding arg on a public report (lease) is not an oracle when the
  unbound call still lands: the guess buys nothing the omission doesn't. The
  gap is the unbound call itself: on a row whose lease is live, a report with
  neither lease nor batch should be refused, or it clears the holder's lease.
- An owner check reused from a server gate (actor === caller) fails closed on a
  tombstoned actor (null). For a server tail that is right (nothing to run as);
  for a browser path committing in the caller's own session it is a dead end
  for the real owner, with "another admin" copy. Name the null case separately.

# Delta 5 (lease compared inside the write mutations)

- An OPTIONAL lease arg checked inside each write transaction closes the
  holder's own lapse window (OCC serialises it against the claim), and it is no
  probe: omitting it skips the check, so a guess buys nothing. The gap moves to
  every OTHER caller of the same write that never claims: grep every client
  `commit` caller, not only the one the fix wraps. An auto-run "refetch" build
  inside the dialog (fires when the caller's batch reads "gone") commits with
  no lease, and per-user candidate batches mean ANOTHER admin always reads
  "gone". The closing shape: when the leaf's job holds a live lease, a write
  with no lease is refused (index the job by leaf) and the server tail presents
  its own lease too.
- A lease check that reads the job by an arg jobId must also bind
  `job.leafId === selectorOptionId`, or it proves "some lease is held", not
  "this leaf's".
- A public report bound only by an equality-compared TIMESTAMP lease, admin-gated
  but not holder-gated, is a brute-force door (thousands of guesses, window
  known from the reactive "confirming" flag) once the unbound call is refused.
  Gate the lease-bound branch on the same holder check the lease mutations use.
- "Any admin when the actor is tombstoned" is fine for a browser path that
  commits in the caller's own session (no minting); check the server gate still
  refuses null, and that "is it yours" UI flags derived from the actor then read
  false for the real holder (cosmetic).

# Delta 6 (lease mandatory in the write, holder-agnostic compare)

- "No lease presented + a live lease on this leaf = refuse" closes every
  non-claiming writer at once (Set Builder screen, refetch, any future caller)
  without enumerating them. Confirm it reads the job by the LEAF index inside
  the write, not by an arg id, and that every lease-holder (server tail too)
  now presents its lease, or the holder refuses itself.
- Dropping the holder-kind compare from the write check makes the presented
  branch "anyone with the value". A timestamp lease (`claimNow + N`, ms) is
  guessable from the reactive "confirming" flag to within latency, and a
  fixed tail lease is never renewed, so a few hundred calls find it. Behind
  requireAdmin that only buys a hostile admin a double commit they could
  approximate anyway (note); the cheap bind is the run-actor check in the
  write too, since auth propagates from an action into its runMutation calls.
- `take(N)` on an index assumed to hold one row per key is ascending by
  creation: if the invariant breaks, the NEWEST (live) row is the one past the
  bound, so the guard fails open. Verify the invariant (insert guard + purge
  deletes children before parent) and say so, or read descending.
- A multi-phase action whose lease check sits only in its main writes still
  runs its side writes (player creates between prelude and chunk) in the race
  window; note-level when those writes are adopt-on-rerun.

# Delta 7 (actor bound in the first phase only)

- An identity check placed only in a multi-phase action's FIRST mutation is
  sound for the whole action when: every phase mutation is internal, the public
  action is their only caller, no runMutation precedes the first phase, and the
  phase wrapper rethrows. The action's auth is fixed for its life, so later
  phases inherit the bind. Grep for other callers of each phase to confirm.
- What it does not cover: the stored actor changing mid-action (a re-stamp by
  another admin's go/retry). The lease compare in each phase still guards
  concurrency; only re-checking the actor per phase closes the identity drift
  (note-level behind requireAdmin).
- Put the actor check AFTER the lease check and throw the same text: then a
  non-actor learns nothing about whether their lease value was right.
- A required leaf-id arg on an internal writer is caller-asserted, not derived
  from the payload (stints carry player ids, not the leaf). Safe with one
  caller; the shared *Impl stays reachable unleased through public doors.
