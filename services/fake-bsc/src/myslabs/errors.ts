/**
 * MySlabs' error bodies (CONTRACT.md, "Fake MySlabs"). From the API spec
 * (`/api/v2`): a 400 on a missing field is `{"error": "The field '<name>' is
 * required"}`; every other refusal is Django REST framework's
 * `{"detail": "..."}`; the token endpoint answers `{"error": "<code>"}`.
 * Messages are fixed text: never an echo of the request.
 */

export const NOT_AUTHENTICATED_BODY = { detail: "Authentication credentials were not provided." };
export const NOT_FOUND_BODY = { detail: "Not found" };
/** The 403 the spec shows on the slab writes for an account that is not an approved seller. */
export const NOT_A_SELLER_BODY = { detail: "Must have a seller account to create a slab" };

/** `Request was throttled. Expected available in N seconds.` (the spec's 429 body). */
export function throttledBody(seconds: number): { detail: string } {
  const n = Math.max(0, Math.trunc(seconds));
  return { detail: `Request was throttled. Expected available in ${n} second${n === 1 ? "" : "s"}.` };
}

/** `The field '<name>' is required` (the spec's 400 on a create or update). */
export function fieldRequiredBody(field: string): { error: string } {
  return { error: `The field '${field}' is required` };
}

/** Not in the spec: the fake's own wording for a field that is present but not allowed. */
export function fieldInvalidBody(field: string): { error: string } {
  return { error: `The field '${field}' is invalid` };
}

/**
 * The one DRF field-error body (`{field: [messages]}`) the fake answers, from
 * the 2026-12-08 probe of a create with `allow_offer` true and no
 * `minimum_offer`. Its other 400s are `{"error": ...}`.
 */
export const MINIMUM_OFFER_REQUIRED_BODY = { allow_offer: ["minimum_offer is required if allow_offer is set to True"] };

export function badParamBody(param: string): { detail: string } {
  return { detail: `Invalid ${param} param` };
}
