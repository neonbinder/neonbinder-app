/**
 * NEO-720 — the request engine's shared words. Env-free: the Convex backend
 * and the browser both import this, so nothing here reads the environment or
 * touches a database. The stored shapes live in `convex/schema.ts`
 * (`requestValidator`); `convex/requests.ts` pins these unions to them at
 * compile time, so a kind added to one and not the other fails typecheck.
 */

/** What a request is about. A later kind widens this, the schema's `requestKindValidator` and `kinds.ts`. */
export type RequestKind = "sync" | "card" | "set" | "photo";

/** `open` until either side closes it; any reply on a closed one reopens it. */
export type RequestState = "open" | "closed";

/** The two sides of a thread. The crew is one shared side. */
export type RequestSide = "collector" | "crew";

/** How the crew closed a sync request. */
export type SyncResolution = "fixed" | "notABug";
/** How a card, set or photo request was decided. */
export type CatalogResolution = "added" | "declined";
/** Every resolution a close can carry. */
export type RequestResolution = SyncResolution | CatalogResolution;

/** A thread event a message may carry. */
export type RequestEvent = "closed" | "reopened";

/**
 * The collector's status chips on /requests: what is waiting for them
 * (`newReply`), what is open, what is closed.
 */
export type RequestShow = "newReply" | "open" | "closed";

/**
 * The kind chips on /requests and on the crew's list. Several kinds can share
 * one chip (card and set are both "Cards & sets"). See `kinds.ts` `CHIPS`.
 */
export type RequestChip = "listings" | "catalog";

/**
 * Where a Mark-fixed request stands, worked out live from the owner's sync
 * record (nothing stored): `syncToSee` until a sync that started after the
 * fix finishes cleanly; `stillHeld` when one did finish and the request is
 * still awaiting (the settle would have cleared it had the cards landed).
 */
export type RequestAwaiting = "syncToSee" | "stillHeld";
