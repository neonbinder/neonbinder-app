/**
 * NEO-780 — WHO a selector sync runs as.
 *
 * `caller` is today's behaviour: the signed-in admin on `ctx.auth`. Their
 * token, their BSC call-gate domain and their identity on the reads.
 *
 * `owner` is the nightly new-set check: no signed-in user, a NAMED owner
 * (a Clerk user id from the deployment's env). The owner's saved BSC sign-in
 * and the owner's call-gate domain are used, and `ctx.auth` is never read for
 * either.
 *
 * Only an internal function may build an `owner` actor. A public function
 * always passes `{ kind: "caller" }` after `requireAdmin`.
 */
export type SyncActor = { kind: "caller" } | { kind: "owner"; ownerId: string };

/** The one actor every public entry point passes. */
export const CALLER_ACTOR: SyncActor = { kind: "caller" };
