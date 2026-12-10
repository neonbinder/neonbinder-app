/**
 * MySlabs' error bodies (CONTRACT.md, "Fake MySlabs"). A refused slab write is
 * Django REST framework's field-error shape, `{"<field>": ["<message>"]}`
 * (probed against the real API 2026-12-08, NEO-761; the spec's
 * `{"error": "The field '<name>' is required"}` is not what it answers). Every
 * other refusal is `{"detail": "..."}`; the token endpoint answers
 * `{"error": "<code>"}`. Messages are fixed text: never an echo of the request.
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

/** A DRF field-error body: `{field: [message]}`. */
export function fieldErrorBody(field: string, message: string): Record<string, string[]> {
  return { [field]: [message] };
}

/** `This field is required.` (probed on title, price and year; the same pattern for the other required fields). */
export function fieldRequiredBody(field: string): Record<string, string[]> {
  return fieldErrorBody(field, "This field is required.");
}

/** `This field may not be null.` (probed on `minimum_offer` with offers on; the same pattern for the other fields). */
export function fieldNullBody(field: string): Record<string, string[]> {
  return fieldErrorBody(field, "This field may not be null.");
}

/**
 * `Invalid <label>. Expected one of ['A', 'B']` (probed on category, condition,
 * card type and publish type; the same pattern for the lot type).
 */
export function invalidChoiceMessage(label: string, values: readonly string[]): string {
  return `Invalid ${label}. Expected one of [${values.map((v) => `'${v}'`).join(", ")}]`;
}

/**
 * The refusal of an unknown `publish_type`: the one message under each of the
 * four fields that depend on it (probed 2026-12-08; the real output was
 * truncated after these four).
 */
export function invalidPublishTypeBody(values: readonly string[]): Record<string, string[]> {
  const message = invalidChoiceMessage("publish type", values);
  return { condition: [message], category: [message], card_type: [message], publish_type: [message] };
}

/** The 500 the real API answers a title past 150 characters (probed; the body is not known, the fake's is its own). */
export const SERVER_ERROR_BODY = { detail: "A server error occurred." };

/**
 * The 400 of a create or update with `allow_offer` true and `minimum_offer`
 * omitted (a real capture, 2026-12-08). An explicit `null` is a different
 * answer, `fieldNullBody("minimum_offer")`.
 */
export const MINIMUM_OFFER_REQUIRED_BODY = { allow_offer: ["minimum_offer is required if allow_offer is set to True"] };

/**
 * The 400 of a graded card whose `grade` is above 10 (probed against the real
 * API 2026-12-08 with grade 11, NEO-761; CONTRACT.md, "Fake MySlabs", slab
 * writes). The `myslabsRefusal` fault answers it (NEO-770): a recorded refusal
 * about the card itself, not about a setting of NB's.
 */
export const GRADE_TOO_HIGH_BODY = { grade: ["Ensure this value is less than or equal to 10.0."] };

export function badParamBody(param: string): { detail: string } {
  return { detail: `Invalid ${param} param` };
}

/**
 * `res.locals` key the `myslabsLostCreate` fault sets (NEO-774): the router
 * makes the slab, then answers 503 in place of the 201, so the caller never
 * learns the slab's id. Captured 2026-12-09 as the wire fact behind it: a
 * create NB cannot see afterwards (the lists never show an API slab).
 */
export const LOST_CREATE_LOCAL = "myslabsLostCreate";
