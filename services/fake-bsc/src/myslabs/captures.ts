/**
 * MySlabs write and read captures (CONTRACT.md, "Fake MySlabs", "Captures"):
 * the endpoint names `/__fake/write-captures` accepts for MySlabs, each with
 * the fake's own answer to check a capture against. Unlike eBay's and BSC's,
 * none is on the required list (`Captures.missing`): the capture is a
 * one-time run by the account owner, and a required name would turn
 * `/__fake/health` `writeCaptures.missing` non-empty, which Convex and the
 * E2E seed read, until it was run.
 */
import { shapeOf, type Shape } from "../shape";
import { DUPLICATE, endpointName, REFUSED, sampleAnswers, SOLD } from "./sample";

/** Every MySlabs capture endpoint name, in the order the sample walks them. */
export const MYSLABS_CAPTURE_ENDPOINTS: readonly string[] = Object.freeze([
  endpointName("token"),
  endpointName("createSlab"),
  endpointName("createSlab", REFUSED),
  endpointName("getSlab"),
  endpointName("updateSlab"),
  endpointName("updateSlab", REFUSED),
  endpointName("mySlabs"),
  endpointName("mySlabs", SOLD),
  endpointName("createSlab", DUPLICATE),
  endpointName("deleteSlab"),
]);

const SET = new Set(MYSLABS_CAPTURE_ENDPOINTS);

export function isMyslabsCaptureEndpoint(v: unknown): v is string {
  return typeof v === "string" && SET.has(v);
}

/** The object name a capture is stored under: `write-captures/<slug>.json`. */
export function myslabsCaptureSlug(endpoint: string): string {
  return `myslabs-${endpoint
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")}`.slice(0, 150);
}

interface OptionalRule {
  readonly path: string;
}

/** A list item's fields that exist only for some slabs (a graded slab has a grade, a raw one a condition, ...). */
const LIST_VARIES: readonly OptionalRule[] = [{ path: "[].grade" }, { path: "[].condition" }, { path: "[].minimum_offer" }];

/**
 * Paths the fake's answer carries that a stored capture may legitimately lack.
 * `payment`'s buyer fields are PII: the recorder drops them before anything
 * leaves memory (`recorder/myslabs-capture.ts` `sanitiseBody`), so no capture
 * has them; the rest of a sold slab's payment is optional because the page the
 * capture read may hold only unpaid sales. If the capture has a path, its
 * types are still compared.
 */
const CAPTURE_OPTIONAL: Record<string, readonly OptionalRule[]> = {
  [endpointName("mySlabs")]: LIST_VARIES,
  [endpointName("mySlabs", SOLD)]: [...LIST_VARIES, { path: "[].payment" }],
};

const isBelow = (path: string, parent: string): boolean => path.startsWith(`${parent}.`) || path.startsWith(`${parent}[]`);

/** Is `path` one a capture of `endpoint` may lack? */
export function isOptionalMyslabsCapturePath(endpoint: string, path: string): boolean {
  const rules = Object.hasOwn(CAPTURE_OPTIONAL, endpoint) ? CAPTURE_OPTIONAL[endpoint] : [];
  return rules.some((r) => path === r.path || isBelow(path, r.path));
}

let cached: Record<string, { status: number; shape: Shape }> | null = null;

/** The status and shape the fake answers this endpoint with (from the sample walk). */
export function myslabsSynthesisedCapture(endpoint: string): { status: number; shape: Shape } {
  if (!cached) {
    cached = {};
    for (const [name, a] of Object.entries(sampleAnswers())) cached[name] = { status: a.status, shape: a.body === undefined ? {} : shapeOf(a.body) };
  }
  const got = cached[endpoint];
  if (!got) throw new Error("no synthesised answer for this MySlabs capture endpoint");
  return got;
}
