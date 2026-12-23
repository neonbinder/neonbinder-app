/**
 * NEO-940 — a Clerk 429 is a wait, not a failure.
 *
 * Clerk's published limit on Create SignIn is 5 per 10 seconds, effectively per IP, so every Convex
 * action shares one bucket. When the server executor, the fetch driver or the MCP is told to wait (a 429
 * with or without `Retry-After`, our own `clerkSignIn` bucket, another worker already creating the
 * actor's session) the job or the lap is rescheduled; it never takes a stranded lap and never fails on
 * that alone, inside a budget of `CLERK_WAIT_BUDGET_MS` from the FIRST wait. Past the budget the existing
 * give-up (the third stranded lap, the fixed sentences) applies.
 *
 * Pure: no ctx, no clock but the one passed in, no `Math.random` but the one passed in.
 */

/** Back-off base: the first wait draws from 0..5 s, then 0..10 s, doubling. */
export const CLERK_WAIT_BASE_MS = 5_000;

/** Back-off cap. */
export const CLERK_WAIT_CAP_MS = 60_000;

/** How long waits go on not counting: 10 minutes from the first one. */
export const CLERK_WAIT_BUDGET_MS = 10 * 60 * 1000;

/** A wait in progress: when the first one began and how many there have been. */
export type ClerkWaitState = { since: number; count: number };

/**
 * `Retry-After` as milliseconds, or undefined: whole or fractional seconds, or an HTTP date. Capped at the
 * budget so one absurd header cannot park a job for a day.
 */
export function parseRetryAfterMs(header: string | null | undefined, now: number = Date.now()): number | undefined {
  if (header === null || header === undefined) return undefined;
  const text = header.trim();
  if (text === "") return undefined;
  let ms: number;
  if (/^\d+(\.\d+)?$/.test(text)) {
    ms = Number(text) * 1000;
  } else {
    const at = Date.parse(text);
    if (!Number.isFinite(at)) return undefined;
    ms = at - now;
  }
  if (!Number.isFinite(ms)) return undefined;
  return Math.min(Math.max(0, Math.ceil(ms)), CLERK_WAIT_BUDGET_MS);
}

/**
 * How long to wait before the next try: the larger of Clerk's own `Retry-After` and an exponential
 * back-off with full jitter (`random() * min(cap, base * 2^count)`), `count` being the waits so far.
 */
export function clerkWaitDelayMs(
  retryAfterMs: number | undefined,
  count: number,
  random: () => number = Math.random,
): number {
  const ceiling = Math.min(CLERK_WAIT_CAP_MS, CLERK_WAIT_BASE_MS * 2 ** Math.max(0, Math.min(count, 16)));
  const jittered = Math.floor(random() * ceiling);
  return Math.max(retryAfterMs ?? 0, jittered);
}

/**
 * One more wait. `within` is false once the first wait is `CLERK_WAIT_BUDGET_MS` old: the caller then
 * takes the counted, giving-up path instead. `state` is what to store for the next one (the first wait's
 * time is kept; the count only goes up).
 */
export function recordClerkWait(
  prev: ClerkWaitState | undefined,
  now: number,
): { state: ClerkWaitState; within: boolean; delayCount: number } {
  const since = prev?.since ?? now;
  const count = prev?.count ?? 0;
  return {
    state: { since, count: count + 1 },
    within: now - since < CLERK_WAIT_BUDGET_MS,
    delayCount: count,
  };
}
