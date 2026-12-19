/**
 * NEO-720 — the request engine's bounds. Env-free; `convex/requests.ts` reads
 * them and the thread's reply box shows the body one.
 */

/** A message body, in characters (a collector's note was already this long). */
export const MAX_REQUEST_BODY = 2000;
/**
 * The thread cap: it counts EVERY message on the thread (collector, crew and
 * events, as `messageCount` does), and only a collector post is refused once
 * it is reached. Crew posts and events always land.
 */
export const MAX_COLLECTOR_THREAD_MESSAGES = 200;
/** Messages a thread read returns (the newest; an older one is cut). */
export const MAX_THREAD_READ = 250;
/** Collector messages one owner may send in an hour, across threads. */
export const MAX_COLLECTOR_MESSAGES_PER_HOUR = 30;
/** One hour, in ms: the window the cap above counts in. */
export const HOUR_MS = 60 * 60 * 1000;
/** Requests one collector list read returns (one more says "more"). */
export const MAX_MY_REQUESTS = 100;
/** Requests a crew queue read returns (one more says "more"). */
export const MAX_CREW_QUEUE = 100;
/** Resolved requests a crew read returns when it asks for no `limit`, and the step "Show more" takes. */
export const CLOSED_QUEUE_PAGE = 50;
/** The most resolved requests one crew read returns, whatever `limit` asks. */
export const CLOSED_QUEUE_MAX = 500;
/** Unread requests a badge counts before it reads "99+". */
export const UNREAD_BADGE_CAP = 99;
/** The most sync requests one crew close or reply to a group settles. */
export const MAX_REQUEST_GROUP = 100;
