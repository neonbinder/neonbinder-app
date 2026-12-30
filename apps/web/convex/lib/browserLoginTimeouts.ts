/**
 * How long Convex waits on the browser service (`credentials.ts`). Here, not
 * there, so a default-runtime module can size a lease from the same numbers
 * (NEO-1098, `priceGuide.PRICE_READ_LEASE_MS`): `credentials.ts` is "use node".
 */

/** One token or credential request. */
export const BROWSER_FETCH_TIMEOUT_MS = 15_000;
/** One marketplace sign-in attempt. */
export const BROWSER_LOGIN_TIMEOUT_MS = 60_000;
/** Attempts a sign-in gets while the service answers 503 (busy). */
export const BROWSER_LOGIN_MAX_ATTEMPTS = 4;
/** The wait after a busy sign-in attempt, times that attempt's number. */
export const BROWSER_LOGIN_BUSY_BACKOFF_MS = 5_000;
/** The longest one sign-in can take: every attempt timing out, and every wait between them. */
export const BROWSER_LOGIN_WORST_MS =
  BROWSER_LOGIN_MAX_ATTEMPTS * BROWSER_LOGIN_TIMEOUT_MS +
  BROWSER_LOGIN_BUSY_BACKOFF_MS * ((BROWSER_LOGIN_MAX_ATTEMPTS * (BROWSER_LOGIN_MAX_ATTEMPTS - 1)) / 2);
