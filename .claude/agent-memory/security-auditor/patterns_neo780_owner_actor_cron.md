---
name: patterns-neo780-owner-actor-cron
description: A cron that runs admin sync bodies as an env-named owner (SyncActor owner + internal twins) - what held, what to pin, and the admin-role gap
metadata:
  type: project
---

NEO-780 shared admin action bodies with an identity-less cron via `xFor(ctx,
args, run)` + `SyncActor` (`caller` | `owner`) and `internal*` twins of every
admin read/store the body reaches.

What held, and how to check it fast:
- `grep 'kind: "owner"'` must hit only internal handlers; public actions pass a
  `CALLER_*` constant after `requireAdmin` and take no `ownerId` arg.
- Every dispatcher on `actor.kind` sends owner to `internal.*`, caller to `api.*`
  (so the public path keeps its gate on every hop).
- Exported plain helpers (`siteTokenFor`, `readBscTokenFor`) are not RPC.
- A test reading `isInternal`/`isPublic` off the registered function pins the
  twins; check it also lists the cron's own entry/step functions (it did not).

Gap worth a note on any env-named owner: the admin role is a JWT claim, so a
stored Clerk user id cannot be re-checked as admin server-side; demotion does
not stop the night. Ops doc should say to clear the env when the owner changes.

**How to apply:** for any future "run as a named user" job, run the grep above,
check the internal-pin list covers entry + chained step, and flag token reads
that return the raw token only to test presence.
