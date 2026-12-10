---
name: owner-mode-sync-actor-seam
description: how an admin-only Convex action body was shared with an identity-less owner run (plain *For function + SyncActor, internal twins of every admin read/store it calls); pitfalls hit
metadata:
  type: reference
---

To run an admin action's body with no signed-in user (a cron as a named owner):
move the body into `xFor(ctx, args, run)` (`run = {actor, bscOnly}`), keep
`requireAdmin` + arg checks in the public action, add an `internalAction xAs`.
Every public query/mutation/action the body reaches through `ctx.runQuery/Mutation/Action(api.*)`
needs an internal twin and a dispatcher keyed on `actor.kind` (reads, the store
mutation, the BSC adapter fetch). Grep the body for `api\.`, `requireAdmin`,
`getCurrentUserId` and the helper functions it calls (they hide `api.` calls too).

- Public path must stay byte-identical: dedent bodies by 2 only after checking no
  multi-line template literal (odd backtick count per line); extract `returns`
  validators to consts shared by the public and internal action.
- Reuse the pause mechanism for "skip SportLots": add the side to the `paused`
  set threaded into `resolvableSides`; then filter that side out of notice text.
- SportLots adapter actions are admin-gated, so an owner run must force BSC only
  or it fails closed on a gate it can never pass.
- A new `lib/` module needs two hand lines in `_generated/api.d.ts` in a worktree.
- Gate-key tests: mock `siteTokenFor` AND `siteTokenForCurrentUser` (throwing) in
  `vi.mock("./credentials")` to prove which path was taken; `isInternal`/`isPublic`
  flags on the registered function prove visibility.
- Another builder may share the worktree: commit explicit paths only.
