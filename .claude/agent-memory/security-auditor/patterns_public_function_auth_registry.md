---
name: public-function-auth-registry
description: convex/publicFunctionAuth.test.ts + publicFunctionAuthGuards.test.ts are the deliberate registry of public-surface auth decisions — new public Convex functions must be added there, not only to colocated tests
metadata:
  type: project
---

`apps/web/convex/publicFunctionAuth.test.ts` and
`convex/publicFunctionAuthGuards.test.ts` exist as the **registry** of every
public-surface auth decision (NEO-154, NEO-202, NEO-208). Their own docblocks
say the decisions "live here as assertions" because a decision recorded only in
a ticket comes undone the next time someone copies a neighbouring function.

They deliberately do **not** enumerate the whole API and fail on anything
unguarded — an allowlist is where a real hole would get parked to make CI green.
That is exactly why a new public function has to be added by hand.

**Why:** a branch can ship auth coverage in a colocated test
(`players.management.test.ts`, `teams.search.test.ts`) and still leave the
registry silent, so the two files pass unchanged while the public surface grew.
Green output from those two files is therefore **not** evidence that new
functions are gated — check the diff for whether they were touched.

**How to apply:** on any branch adding `query`/`mutation`/`action` exports,
diff those two test files. If they are unchanged, say so explicitly in the
audit and recommend one assertion per new function (anonymous + signed-in
non-admin), even when colocated tests already cover it.

Related: [[convex-auth-boundary]].

## Older admin mutations are often unpinned (seen NEO-602)

ADMIN_GATED does not cover every `requireAdmin` public function: editors that predate
the registry (e.g. `teams.saveTeamFields`) can be gated in code with no anon/non-admin
rejection pin anywhere. On any diff that changes a public function's behaviour, even
with the gate untouched, grep both registry files for `api.<module>.<fn>`; if absent,
recommend the one-line entry in the same PR.

## Partial registry touch hides a skipped function (seen NEO-773)

A diff can add a registry block for its admin functions and still skip a new
`testing.*` action in the same diff, pinning that one only in its own file. The
testing seeds have a shared case list in the registry (NEO-555 fake eBay, NEO-749
fake MySlabs: anonymous / secret unset / not-the-fake); a new fake-marketplace
control belongs in that list. Grep the registry for every new export by name,
not just "was the file touched".

## Telemetry entry points get skipped (seen NEO-787)

A diff added a registry block for its admin read and pinned its internal
functions by kind, but left a new signed-in `usageEvents.record` mutation (a
browser-only telemetry door) out of both files. "Fire and forget" mutations
look harmless and slip the per-function grep; they are still a public write
door with an external, billed fan-out (one scheduled capture per call). Same
diff: a role helper landed in one module while a local copy with a
"TODO swap once unit A lands" stayed in another. Grep for the role literal
repo-wide, not just the files the diff rewired.
