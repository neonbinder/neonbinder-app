/**
 * NEO-982 — the rules for a "stuck" listing (`stuck` on a link row, see
 * `schema.listingStuckValidator`), shared by the drains that set it and the
 * mutations that clear it. Pure.
 */

/** 4xx answers that are not the marketplace saying no to the change. */
const PASSING: ReadonlySet<number> = new Set([401, 404, 408, 425, 429]);

/**
 * Whether a marketplace's answer is a refusal that will stand, so the listing
 * is flagged for the seller: a 4xx that is not about NB's sign-in (401), the
 * listing being gone (404), the request's timing (408, 425) or the call budget
 * (429). A missing bulk entry, a 5xx, a timeout or a dead session is never a
 * refusal: the next run tries again. `status` is an HTTP failure's status, or
 * a bulk entry's own.
 */
export function isStandingRefusal(status: number | undefined): boolean {
  if (status === undefined) return false;
  return status >= 400 && status < 500 && !PASSING.has(status);
}

/** The status of an adapter failure that is the marketplace saying no; `undefined` for every other failure. */
export function refusedStatusOf(failure: { kind: string; httpStatus?: number }): number | undefined {
  return failure.kind === "http" ? failure.httpStatus : undefined;
}
