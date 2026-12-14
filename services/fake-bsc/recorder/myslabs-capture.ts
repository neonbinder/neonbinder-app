/**
 * `myslabs-capture` and `myslabs-undo` (CONTRACT.md, "Recorder: MySlabs"). One
 * real slab on the account owner's MySlabs seller account, to capture what the
 * API spec cannot say, then deleted in the same run. Each run keeps, per
 * endpoint it exercised, only `{endpoint, status, shape}` (key paths and
 * types, never a value), and prints plain answers to the open questions.
 *
 *   - The slab is `for_sale: false`, titled `NB CAPTURE ...`, priced and
 *     imaged with the operator's own `--image-url`; exactly the requests the
 *     dry run prints are sent.
 *   - Every body is sanitised in memory before a shape is taken: buyer, email,
 *     address and similar keys are dropped (`sanitiseBody`), so no capture,
 *     file or line holds PII. A sold page can hold real buyers.
 *   - Once the slab is created a `finally` deletes whatever the run made (at
 *     most three tries each, one token re-grant allowed on a 401) and checks
 *     it is gone. Nothing is uploaded unless that was verified.
 */
import { DUPLICATE, endpointName, REFUSED, SOLD } from "../src/myslabs/sample";
import type { MyslabsOp } from "../src/myslabs/paths";
import { keySegment, shapeOf, type Shape } from "../src/shape";
import { captureDate, GUARDED_SIGNALS, holdStdioErrors } from "./ebay-capture";
import { errorTextOf, MyslabsStop, trimUrls, type MyslabsApi, type MyslabsCall, type MyslabsResponse } from "./myslabs-api";

export interface StoredCapture {
  endpoint: string;
  status: number;
  shape: Shape;
}

export interface CaptureSink {
  uploadCapture(c: StoredCapture): Promise<{ verdict: string; paths: string[] }>;
}

export const TITLE_PREFIX = "NB CAPTURE";
export const CAPTURE_TITLE = "NB CAPTURE — test listing, deleted automatically";
export const CAPTURE_PRICE = "999.99";
export const CAPTURE_NEW_PRICE = "998.99";
/** The slab takes offers, so the capture records the answer an offers-on slab gets (the 2026-12-08 probe: a create with `allow_offer` and no `minimum_offer` is refused). */
export const CAPTURE_MINIMUM_OFFER = "699.99";
/** Delete: tries each, in the cleanup. */
export const CLEANUP_TRIES = 3;
/** A for-sale list read when looking for leftovers: slabs per page and pages. */
const SWEEP_PAGE_COUNT = 50;
const SWEEP_MAX_PAGES = 5;

export function captureExternalId(now: number): string {
  return `NBCAPTURE-${captureDate(now)}`;
}

/** What the recorder may use as a slab picture: an `https` URL MySlabs can fetch, within MySlabs' 200 characters. */
export function checkImageUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error("--image-url is not a URL");
  }
  if (u.protocol !== "https:") throw new Error("--image-url must be an https URL");
  if (raw.length > 200 || /\s/.test(raw)) throw new Error("--image-url must be at most 200 characters, with no spaces (MySlabs' limit)");
  if (u.username || u.password) throw new Error("--image-url must not carry a user name or password");
  return raw;
}

// ── The requests (the dry run prints exactly these) ──────────────────────────

/** The create body: one raw card, NOT for sale, offers on with a minimum offer. */
export function createBody(imageUrl: string, externalId: string): Record<string, unknown> {
  return {
    title: CAPTURE_TITLE,
    price: CAPTURE_PRICE,
    shipping_cost: "0.00",
    year: 2024,
    publish_type: "RAW_CARD_SINGLE",
    category: "BASEBALL",
    condition: "MYSLABS_A",
    for_sale: false,
    allow_offer: true,
    minimum_offer: CAPTURE_MINIMUM_OFFER,
    slab_image_1: imageUrl,
    external_id: externalId,
  };
}

/** The refused create: the same slab with offers on and NO minimum offer (the answer is a 400; if MySlabs accepts it the run deletes that slab too). Its own external_id, so it never muddies the duplicate check. */
export function refusedCreateBody(imageUrl: string, externalId: string): Record<string, unknown> {
  const { minimum_offer: _minimum, ...rest } = createBody(imageUrl, externalId);
  return { ...rest, external_id: `${externalId}-NOMIN` };
}

/**
 * How the PUT body carries `card_type` (NEO-749: the first capture's PUT, with
 * `card_type: null`, was answered HTTP 400 and the spec is ambiguous: it lists
 * `card_type` as required but needs none for a raw single). The update step
 * tries these in order until one answers 2xx; `null` comes last because it is
 * the one already known to be refused.
 */
export type PutVariant = "omitted" | "empty_string" | "null";
export const PUT_VARIANTS: readonly PutVariant[] = ["omitted", "empty_string", "null"];
const PUT_VARIANT_LABEL: Record<PutVariant, string> = { omitted: "card_type omitted", empty_string: 'card_type ""', null: "card_type null" };

/** The full PUT body: every field of the create, the price changed, `card_type` as the variant says. */
export function updateBody(imageUrl: string, externalId: string, variant: PutVariant = "null"): Record<string, unknown> {
  const base = { ...createBody(imageUrl, externalId), price: CAPTURE_NEW_PRICE };
  if (variant === "omitted") return base;
  return { ...base, card_type: variant === "empty_string" ? "" : null };
}

const enc = encodeURIComponent;
const C = {
  create: (json: unknown): MyslabsCall => ({ label: "POST slabs", method: "POST", path: "/slabs", json }),
  get: (id: number): MyslabsCall => ({ label: "GET slabs/<id>", method: "GET", path: `/slabs/${enc(String(id))}` }),
  put: (id: number, json: unknown): MyslabsCall => ({ label: "PUT slabs/<id>", method: "PUT", path: `/slabs/${enc(String(id))}`, json }),
  del: (id: number): MyslabsCall => ({ label: "DELETE slabs/<id>?reject_pending_offers=true", method: "DELETE", path: `/slabs/${enc(String(id))}`, query: { reject_pending_offers: "true" } }),
  mine: (status: "for-sale" | "sold", extra: Record<string, string> = {}): MyslabsCall => ({
    label: `GET my/slabs?status=${status}${extra.query ? " (query NB CAPTURE)" : ""}`,
    method: "GET",
    path: "/my/slabs",
    query: { status, page: "1", page_count: "1", ...extra },
  }),
};

/** The plan `myslabs-capture --yes` carries out, as printable lines (no secret in any). */
export function capturePlanLines(imageUrl: string, externalId: string): string[] {
  const body = (b: unknown) => JSON.stringify(b);
  return [
    "POST https://myslabs.com/api/v2/oauth2/token   Authorization: Basic base64(<MYSLABS_CLIENT_ID>:<redacted>)   grant_type=client_credentials&scope=read write",
    `POST https://myslabs.com/api/v2/slabs   Authorization: Bearer <redacted>   ${body(createBody(imageUrl, externalId))}   (creates ONE slab, not for sale, offers on with a minimum offer)`,
    "GET  https://myslabs.com/api/v2/slabs/<id>",
    `POST https://myslabs.com/api/v2/slabs   Authorization: Bearer <redacted>   ${body(refusedCreateBody(imageUrl, externalId))}   (offers on and NO minimum_offer: expected to be refused with HTTP 400; if MySlabs accepts it that slab is deleted too)`,
    `PUT  https://myslabs.com/api/v2/slabs/<id>   ${body(updateBody(imageUrl, externalId, "omitted"))}   (the price changes; card_type omitted)`,
    `PUT  https://myslabs.com/api/v2/slabs/<id>   ${body(updateBody(imageUrl, externalId, "empty_string"))}   (only if the PUT above was refused with a 4xx other than 401 or 429)`,
    `PUT  https://myslabs.com/api/v2/slabs/<id>   ${body(updateBody(imageUrl, externalId, "null"))}   (only if both PUTs above were refused; this body was refused in the first capture)`,
    "GET  https://myslabs.com/api/v2/my/slabs?status=for-sale&page=1&page_count=1",
    "GET  https://myslabs.com/api/v2/my/slabs?status=for-sale&query=NB CAPTURE&page=1&page_count=1   (is the not-for-sale slab hidden?)",
    "GET  https://myslabs.com/api/v2/my/slabs?status=sold&page=1&page_count=1   (one real sale may be read; its buyer fields are dropped in memory, never shown or kept)",
    "DELETE https://myslabs.com/api/v2/slabs/<id>?reject_pending_offers=true",
    "GET  https://myslabs.com/api/v2/slabs/<id>   (expect 404)",
    "PUT  https://myslabs.com/api/v2/slabs/<id>   (the PUT body that worked, or the card_type null one if none did, on the deleted slab: can it be updated after a delete?)",
    "GET  https://myslabs.com/api/v2/slabs/<id>   (still 404?)",
    `POST https://myslabs.com/api/v2/slabs   (the same body again: external_id ${externalId} reused after the delete)`,
    "DELETE https://myslabs.com/api/v2/slabs/<id>?reject_pending_offers=true   (only if that second POST created a slab)",
    "GET  https://myslabs.com/api/v2/slabs/<id>   (expect 404)",
  ];
}

// ── Sanitising ───────────────────────────────────────────────────────────────

/**
 * Keys that name a person, a contact or an address: the buyer, anything with
 * mail, phone or address in its name, and the usual address parts. Dropped
 * with everything below them.
 */
const PII_KEY_RE = /^(buyer.*|.*mail.*|.*phone.*|.*address.*|first_?name|last_?name|full_?name|user_?name|name|street.*|zip.*|postal.*|city|line[0-9]+|ip)$/i;
const MAX_DEPTH = 32;

/** A deep copy of a response body without any PII key. */
export function sanitiseBody(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return null;
  if (Array.isArray(value)) return value.map((v) => sanitiseBody(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (PII_KEY_RE.test(k)) continue;
      out[k] = sanitiseBody(v, depth + 1);
    }
    return out;
  }
  return value;
}

/** The shape of a response, taken from its sanitised copy; an empty answer is `{}`. */
export function shapeOfBody(r: MyslabsResponse): Shape {
  return r.body === null || r.body === undefined ? {} : shapeOf(sanitiseBody(r.body));
}

// ── Describing a refusal ────────────────────────────────────────────────────

const MAX_TEXT = 200;
const MAX_ERROR_KEYS = 20;
const MAX_ERROR_STRINGS = 10;

/** A printable-ASCII copy of a string with its URLs trimmed, at most 200 characters. */
export { trimUrls };
const plainText = (v: string): string => trimUrls(v).replace(/[^\x20-\x7e]/g, "?").slice(0, MAX_TEXT);

export interface ErrorBodyDescription {
  /** The shape of the sanitised body (key paths and types only). */
  shape: Shape;
  /** An object body's top-level key names (a key that is itself data shows as `*`), at most 20. */
  keys: string[];
  /** The top-level string and string-array values of an object body (or a bare string array's items, under `[]`), printable and cut to 200 characters. */
  strings: Array<{ key: string; text: string | string[] }>;
}

/**
 * What an error body says, without anything that could be buyer data: its
 * shape, and for an object its top-level keys and string values. Only for our
 * own writes' refusals (create, update, delete, a read of the slab we made);
 * never used on the sold list, whose rows are real sales. The body goes
 * through the PII sanitiser first.
 */
export function describeErrorBody(body: unknown): ErrorBodyDescription {
  const clean = sanitiseBody(body);
  const out: ErrorBodyDescription = { shape: clean === null || clean === undefined ? {} : shapeOf(clean), keys: [], strings: [] };
  const strs = (v: unknown): string[] | null => (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string") ? v.slice(0, MAX_ERROR_STRINGS).map((x) => plainText(x as string)) : null);
  if (isObj(clean)) {
    for (const [k, v] of Object.entries(clean).slice(0, MAX_ERROR_KEYS)) {
      const key = keySegment(k);
      out.keys.push(key);
      if (typeof v === "string") out.strings.push({ key, text: plainText(v) });
      else if (strs(v)) out.strings.push({ key, text: strs(v)! });
    }
  } else if (strs(clean)) out.strings.push({ key: "[]", text: strs(clean)! });
  return out;
}

/** One line for a description: `object, keys [detail]; detail: "..."`. */
export function describeLine(d: ErrorBodyDescription): string {
  const top: string = d.shape[""]?.[0] ?? "empty";
  const head = top === "object" ? `object, keys [${d.keys.join(", ")}]` : top === "empty" ? "no JSON body" : top;
  const texts = d.strings.map(({ key, text }) => `${key}: ${Array.isArray(text) ? `[${text.map((t) => JSON.stringify(trimUrls(t))).join(", ")}]` : JSON.stringify(trimUrls(text))}`);
  return [head, ...texts].join("; ");
}

/** Is this a refusal worth describing: a 4xx other than 401 and 429 (those stop the run)? */
const isRefusal = (status: number): boolean => status >= 400 && status < 500 && status !== 401 && status !== 429;

// ── What the run learned ────────────────────────────────────────────────────

export interface ListFacts {
  /** The JSON type of the answer's top level. */
  top: "array" | "object" | "other";
  /** An object's own key names (only fixed field names; at most 20). */
  keys: string[];
  /** Items on the page when it is an array. */
  items: number | null;
}

export interface Findings {
  u1: { sent: string; status: number | null; returned: string | null; sameAsSent: boolean | null };
  u2: { headers: Array<{ call: string; name: string; value: string }>; headerNames: string[] };
  u3: { status: number | null; created: boolean; text: string | null };
  u4: { status: number | null; text: string | null; resurrected: boolean | null };
  u5: { forSale: ListFacts | null; sold: ListFacts | null };
  u6: { soldDatePresent: boolean | null };
  u7: { status: number | null; text: string | null };
  u8: { hiddenFromForSale: boolean | null };
  /** The PUT body variants tried, in order, each answer's status and error description (null for a 2xx), and the one that worked. */
  u9: { tried: Array<{ variant: PutVariant; status: number; text: string | null }>; worked: PutVariant | null };
  /** Every refusal (4xx other than 401 and 429) the run saw, with a PII-safe description of its body. The sold list is never described. */
  refusals: Array<{ call: string; status: number; description: string | null }>;
  throttledSeconds: number | null;
}

export function emptyFindings(imageUrl: string): Findings {
  return {
    u1: { sent: plainUrl(imageUrl) ?? "(not a URL)", status: null, returned: null, sameAsSent: null },
    u2: { headers: [], headerNames: [] },
    u3: { status: null, created: false, text: null },
    u4: { status: null, text: null, resurrected: null },
    u5: { forSale: null, sold: null },
    u6: { soldDatePresent: null },
    u7: { status: null, text: null },
    u8: { hiddenFromForSale: null },
    u9: { tried: [], worked: null },
    refusals: [],
    throttledSeconds: null,
  };
}

const ok2xx = (s: number) => s >= 200 && s < 300;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function listFacts(r: MyslabsResponse): ListFacts {
  const body = sanitiseBody(r.body);
  if (Array.isArray(body)) return { top: "array", keys: [], items: body.length };
  if (isObj(body)) return { top: "object", keys: Object.keys(body).filter((k) => /^[a-z_]{1,40}$/.test(k)).sort().slice(0, 20), items: null };
  return { top: "other", keys: [], items: null };
}

/** A URL with its query and fragment cut and a length cap: the slab's own picture, never a token. */
function plainUrl(v: unknown): string | null {
  if (typeof v !== "string") return null;
  try {
    const u = new URL(v);
    return `${u.origin}${u.pathname}`.slice(0, 150);
  } catch {
    return "(not a URL)";
  }
}

const idOf = (r: MyslabsResponse): number | null => {
  const id = isObj(r.body) ? r.body.id : undefined;
  return typeof id === "number" && Number.isInteger(id) && id > 0 ? id : null;
};

/** Plain answers to the open questions, one or two lines each. Built from `Findings` only. */
export function findingsLines(f: Findings): string[] {
  const lines: string[] = ["answers:"];
  const u1 = f.u1;
  lines.push(
    u1.status === null
      ? "  U1 external image URL: not tested (the slab was not created)"
      : ok2xx(u1.status)
        ? `  U1 external image URL: accepted (HTTP ${u1.status}); slab_image_1 came back as ${u1.returned ?? "(null)"} (${u1.sameAsSent ? "the URL we sent, unchanged" : "a different URL: MySlabs re-hosted it"})`
        : `  U1 external image URL: the create answered HTTP ${u1.status}; see the notes above`,
  );
  if (f.u2.headers.length === 0) lines.push("  U2 rate-limit headers: none seen on any response");
  else {
    lines.push("  U2 rate-limit headers seen:");
    for (const h of f.u2.headers) lines.push(`      ${h.name}: ${h.value}   (${h.call})`);
  }
  lines.push(`      all response header names seen: ${f.u2.headerNames.join(", ") || "(none)"}`);
  if (f.throttledSeconds !== null) lines.push(`      a 429 named ${f.throttledSeconds} seconds`);
  lines.push(
    f.u3.status === null
      ? "  U3 duplicate external_id after a delete: not tested"
      : f.u3.created
        ? `  U3 duplicate external_id after a delete: ACCEPTED (HTTP ${f.u3.status}); a reused external_id is not refused`
        : `  U3 duplicate external_id after a delete: REFUSED (HTTP ${f.u3.status})${f.u3.text ? `: "${f.u3.text}"` : ""}`,
  );
  lines.push(
    f.u4.status === null
      ? "  U4 PUT on a deleted slab: not tested"
      : `  U4 PUT on a deleted slab: HTTP ${f.u4.status}${f.u4.text ? ` "${f.u4.text}"` : ""}${f.u4.resurrected ? " (IT CAME BACK; it was deleted again)" : ""} (a PUT on a pending or sold slab was not tried)`,
  );
  const l = (x: ListFacts | null) => (x === null ? "not read" : x.top === "array" ? `an array (${x.items} item(s))` : x.top === "object" ? `an object with keys [${x.keys.join(", ")}]` : "neither an array nor an object");
  lines.push(`  U5 my/slabs answer: for-sale page is ${l(f.u5.forSale)}; sold page is ${l(f.u5.sold)}`);
  lines.push(`  U6 GET slabs/<id> carries sold_date: ${f.u6.soldDatePresent === null ? "not read" : f.u6.soldDatePresent ? "yes" : "no"}`);
  lines.push(
    f.u7.status === null
      ? "  U7 non-seller 403: no 403 seen (this account is an approved seller)"
      : `  U7 403 seen: HTTP ${f.u7.status}${f.u7.text ? ` "${f.u7.text}"` : ""}`,
  );
  lines.push(`  U8 a for_sale:false slab in the for-sale list: ${f.u8.hiddenFromForSale === null ? "not read" : f.u8.hiddenFromForSale ? "hidden (not listed)" : "VISIBLE (listed)"} (U8: the real for-sale list showed every live for_sale:true slab on 2026-12-13, so "hidden" here means this for_sale:false slab was left off it; but an account in vacation mode answers [] for the whole list, so a "hidden" with vacation mode on says nothing)`);
  const label = (v: PutVariant) => PUT_VARIANT_LABEL[v];
  const tried = f.u9.tried.map((t) => `${label(t.variant)} -> HTTP ${t.status}${t.text ? ` (${t.text})` : ""}`).join("; ");
  lines.push(
    f.u9.tried.length === 0
      ? "  U9 PUT body: not tried"
      : f.u9.worked !== null
        ? `  U9 PUT body: ${label(f.u9.worked)} works; tried in order: ${tried}`
        : `  U9 PUT body: NONE worked; tried in order: ${tried}`,
  );
  return lines;
}

// ── The run ─────────────────────────────────────────────────────────────────

export interface CaptureDeps {
  api: MyslabsApi;
  sink: CaptureSink | null;
  now: number;
  imageUrl: string;
  report: (line: string) => void;
  /** Ends the process on a second stop signal (tests pass a recorder). Default: `process.exit`. */
  exit?: (code: number) => void;
}

export interface CaptureOutcome {
  ok: boolean;
  stage: "write" | "cleanup" | null;
  reason: string | null;
  /** Requests that changed the account (0 = nothing written). */
  writes: number;
  stored: number;
  /** Captures the fake refused or could not be reached for (the slab was already deleted). */
  uploadFailed: number;
  /** Shapes only, whatever the run's end: the CLI may write them to files. */
  captures: StoredCapture[];
  findings: Findings;
  /** Slab ids that could not be verified gone. */
  leftovers: number[];
  /** True when a create was sent whose slab id was never read (it may exist). */
  unknownCreate: boolean;
}

interface Progress {
  writes: number;
  ids: number[];
  unknownCreate: boolean;
}

function signalExitCode(signal: string): number {
  return signal === "SIGHUP" ? 129 : signal === "SIGTERM" ? 143 : 130;
}

/** What a failed run prints: the leftovers and the command that removes them. Terminal only. */
export function failureLines(o: CaptureOutcome): string[] {
  if (o.writes === 0) return [`nothing written: ${o.reason ?? "stopped"}`];
  if (o.stage === null) return [`the slab was deleted (verified), but ${o.reason ?? "the shapes were not all stored"}`];
  const lines = [`the run failed after ${o.writes} write(s): ${o.reason ?? "stopped"}`];
  if (o.leftovers.length === 0 && !o.unknownCreate) {
    lines.push("the cleanup removed what the run made (verified)");
    return lines;
  }
  lines.push(`THE CLEANUP COULD NOT BE VERIFIED.${o.leftovers.length ? ` Slab id(s): ${o.leftovers.join(", ")}.` : ""}${o.unknownCreate ? " A create was sent whose answer was lost: a slab titled \"NB CAPTURE\" may exist." : ""}`);
  lines.push(`  run: node dist/recorder/cli.js myslabs-undo${o.leftovers.length ? ` --slab-id ${o.leftovers.join(",")}` : ""} --yes   (same MYSLABS_CLIENT_ID / MYSLABS_CLIENT_SECRET environment)`);
  if (o.unknownCreate) lines.push("  the undo cannot see a slab that is not for sale (it sweeps the for-sale list), so the owner must check their listings on myslabs.com for a title starting \"NB CAPTURE\" and delete it there.");
  else lines.push("  or delete it on myslabs.com.");
  return lines;
}

/**
 * The capture holds off stop signals while a slab may exist: a signal that
 * kills the process mid-run would leave it there (`finally` does not run on a
 * signal). The first Ctrl-C, terminal close or `kill` is noted and the run,
 * cleanup included, carries on. A second one stops at once after printing what
 * may be left and the command that removes it. The handlers cover the whole
 * run and are removed afterwards, with a no-op 'error' listener on stderr and
 * stdout (`holdStdioErrors`): a closed terminal must not end the run either.
 */
export async function runMyslabsCapture(deps: CaptureDeps): Promise<CaptureOutcome> {
  const exit = deps.exit ?? ((code: number) => process.exit(code));
  const progress: Progress = { writes: 0, ids: [], unknownCreate: false };
  let signals = 0;
  const say = (line: string) => {
    try {
      deps.report(line);
    } catch {
      // a closed terminal: nothing to do
    }
  };
  const onSignal = (received: unknown) => {
    const signal = typeof received === "string" && received.length <= 16 ? received : "stop signal";
    signals += 1;
    if (signals === 1) {
      say("interrupt ignored: the cleanup must finish first (a slab may exist); interrupt again to stop now without it");
      return;
    }
    if (signals > 2) return;
    const outcome: CaptureOutcome = {
      ok: false,
      stage: progress.writes === 0 ? null : "cleanup",
      reason: `stopped by a second ${signal} before the cleanup was verified`,
      writes: progress.writes,
      stored: 0,
      uploadFailed: 0,
      captures: [],
      findings: emptyFindings(deps.imageUrl),
      leftovers: [...progress.ids],
      unknownCreate: progress.unknownCreate,
    };
    for (const line of failureLines(outcome)) say(line);
    exit(signalExitCode(signal));
  };
  const releaseStdio = holdStdioErrors();
  for (const s of GUARDED_SIGNALS) process.on(s, onSignal);
  try {
    return await runGuarded(deps, progress, say);
  } finally {
    for (const s of GUARDED_SIGNALS) process.off(s, onSignal);
    // A failed write's 'error' event is queued with process.nextTick: remove the listener only after it has drained.
    setImmediate(releaseStdio);
  }
}

async function runGuarded(deps: CaptureDeps, progress: Progress, report: (line: string) => void): Promise<CaptureOutcome> {
  const { api, sink, imageUrl } = deps;
  const externalId = captureExternalId(deps.now);
  const f = emptyFindings(imageUrl);
  const captures: StoredCapture[] = [];
  const names = new Set<string>();
  const keep = (op: MyslabsOp, r: MyslabsResponse, variant?: string): void => {
    captures.push({ endpoint: endpointName(op, variant), status: r.status, shape: shapeOfBody(r) });
  };
  // `describe: false` (the sold list, whose rows are real sales) keeps the body unread: the 403 is noted by status only.
  const note = (call: string, r: MyslabsResponse, describe = true): void => {
    for (const n of r.headerNames) names.add(n);
    for (const [name, value] of Object.entries(r.limitHeaders)) f.u2.headers.push({ call, name, value });
    if (r.status !== 403) return;
    if (describe) f.u7 = { status: 403, text: errorTextOf(r.body) };
    else if (f.u7.status === null) f.u7 = { status: 403, text: null };
  };
  // Records a refusal's description (findings) and returns it. `describe: false` keeps the body unread: the sold list holds real sales.
  const refused = (call: string, r: MyslabsResponse, describe = true): string | null => {
    if (!isRefusal(r.status)) return null;
    const description = describe ? describeLine(describeErrorBody(r.body)) : null;
    f.refusals.push({ call, status: r.status, description });
    return description;
  };
  const refusal = (what: string, r: MyslabsResponse, describe = true): void => {
    const d = refused(what, r, describe);
    const t = describe ? errorTextOf(r.body) : null;
    report(`note: ${what} answered HTTP ${r.status}${d ? ` (${d})` : t ? ` "${t}"` : ""}`);
  };
  const created = new Set<number>();
  const gone = new Set<number>();
  let failure: string | null = null;
  let createSent = false;

  // Counted before it is sent: a write whose answer never came may still have landed.
  const write = async (call: MyslabsCall): Promise<MyslabsResponse> => {
    progress.writes += 1;
    const r = await api.call(call);
    note(call.label, r);
    return r;
  };
  const read = async (call: MyslabsCall, describe = true): Promise<MyslabsResponse> => {
    const r = await api.call(call);
    note(call.label, r, describe);
    return r;
  };

  try {
    const t = await api.grantToken();
    note("POST oauth2/token", t);
    keep("token", t);

    // 1. Create: one raw card, not for sale.
    createSent = true;
    progress.unknownCreate = true;
    const post = await write(C.create(createBody(imageUrl, externalId)));
    const id = ok2xx(post.status) ? idOf(post) : null;
    f.u1.status = post.status;
    if (id === null) {
      if (ok2xx(post.status)) throw new Error("the create answered 2xx without a slab id");
      progress.unknownCreate = false;
      refusal("the create", post);
      throw new Error(post.status === 403 ? "the account is not an approved seller (HTTP 403)" : `the create answered HTTP ${post.status}`);
    }
    progress.unknownCreate = false;
    created.add(id);
    progress.ids.push(id);
    keep("createSlab", post);
    const returned = isObj(post.body) ? post.body.slab_image_1 : undefined;
    f.u1.returned = plainUrl(returned);
    f.u1.sameAsSent = typeof returned === "string" ? returned === imageUrl : null;
    report(`created slab ${id} (not for sale)`);

    // 2. Read it back.
    const got = await read(C.get(id));
    if (ok2xx(got.status)) {
      keep("getSlab", got);
      f.u6.soldDatePresent = isObj(got.body) ? "sold_date" in got.body : null;
    } else refusal("GET slabs/<id>", got);

    // 2b. Offers on and no minimum offer: the real API refuses it (the 2026-12-08 probe). The answer is
    // kept as the `#refused` create capture, which the fake's own refusal is checked against. If it is
    // accepted after all, that slab is deleted like the others. Unknown until it answers definitely.
    progress.unknownCreate = true;
    const noMin = await write(C.create(refusedCreateBody(imageUrl, externalId)));
    keep("createSlab", noMin, REFUSED);
    const noMinId = ok2xx(noMin.status) ? idOf(noMin) : null;
    if (noMinId !== null) {
      progress.unknownCreate = false;
      created.add(noMinId);
      progress.ids.push(noMinId);
      report(`note: a create with allow_offer true and no minimum_offer was ACCEPTED (HTTP ${noMin.status}), slab ${noMinId}; it is deleted with the others`);
    } else if (!ok2xx(noMin.status)) {
      progress.unknownCreate = false;
      refusal("a create with allow_offer true and no minimum_offer", noMin);
    }

    // 3. Update: the whole body, the price changed. The first capture's body (`card_type: null`)
    // was refused with an unreadable 400, so card_type is tried omitted, "", then null, each a
    // write, until one answers 2xx. Only the first refusal is kept as a capture (the others are
    // in U9). A 401, 429 or 5xx stops the run, as everywhere.
    let refusedKept = false;
    for (const variant of PUT_VARIANTS) {
      const put = await write(C.put(id, updateBody(imageUrl, externalId, variant)));
      if (ok2xx(put.status)) {
        keep("updateSlab", put);
        f.u9.tried.push({ variant, status: put.status, text: null });
        f.u9.worked = variant;
        break;
      }
      refusal(`PUT slabs/<id> (${PUT_VARIANT_LABEL[variant]})`, put);
      f.u9.tried.push({ variant, status: put.status, text: isRefusal(put.status) ? describeLine(describeErrorBody(put.body)) : errorTextOf(put.body) });
      if (isRefusal(put.status) && !refusedKept) {
        keep("updateSlab", put, REFUSED);
        refusedKept = true;
      }
    }

    // 4. The seller's lists: one slab a page, so a real sale is read once at most.
    const forSale = await read(C.mine("for-sale"));
    if (ok2xx(forSale.status)) {
      keep("mySlabs", forSale);
      f.u5.forSale = listFacts(forSale);
    } else refusal("GET my/slabs (for-sale)", forSale);
    const mine = await read(C.mine("for-sale", { query: "NB CAPTURE", page_count: "50" }));
    if (ok2xx(mine.status) && Array.isArray(mine.body)) {
      f.u8.hiddenFromForSale = !mine.body.some((s) => isObj(s) && s.id === id);
    } else refusal("GET my/slabs (query)", mine);
    const sold = await read(C.mine("sold"), false);
    if (ok2xx(sold.status)) {
      keep("mySlabs", sold, SOLD);
      f.u5.sold = listFacts(sold);
    } else refusal("GET my/slabs (sold)", sold, false);

    // 5. Delete it, and check it is gone.
    const del = await write(C.del(id));
    if (ok2xx(del.status)) {
      keep("deleteSlab", del);
      gone.add(id);
    } else {
      refusal("DELETE slabs/<id>", del);
      throw new Error(`the delete answered HTTP ${del.status}`);
    }
    const after = await read(C.get(id));
    if (after.status !== 404) report(`note: GET slabs/<id> after the delete answered HTTP ${after.status}, not 404`);

    // 6. U4: can a deleted slab be updated?
    const lateWrite = await write(C.put(id, updateBody(imageUrl, externalId, f.u9.worked ?? "null")));
    refused("PUT slabs/<id> (deleted slab)", lateWrite);
    f.u4 = { status: lateWrite.status, text: errorTextOf(lateWrite.body), resurrected: null };
    const lateRead = await read(C.get(id));
    f.u4.resurrected = lateRead.status === 200;
    if (f.u4.resurrected) gone.delete(id);

    // 7. U3: the external_id again, after the delete.
    // Unknown until it answers definitely: a timeout or a 5xx on this create may have made a slab.
    progress.unknownCreate = true;
    const dup = await write(C.create(createBody(imageUrl, externalId)));
    keep("createSlab", dup, DUPLICATE);
    refused("POST slabs (duplicate external_id)", dup);
    const dupId = ok2xx(dup.status) ? idOf(dup) : null;
    f.u3 = { status: dup.status, created: dupId !== null, text: errorTextOf(dup.body) };
    if (dupId !== null) {
      progress.unknownCreate = false;
      created.add(dupId);
      progress.ids.push(dupId);
    } else if (!ok2xx(dup.status)) progress.unknownCreate = false;
  } catch (err) {
    failure = err instanceof MyslabsStop ? err.message : err instanceof Error ? err.message : "error";
    if (err instanceof MyslabsStop && err.retryAfterSeconds !== null) f.throttledSeconds = err.retryAfterSeconds;
    // A 401 or 429 refused the request before it did anything: no slab came of it. A timeout or a 5xx may have.
    if (err instanceof MyslabsStop && (err.reason === "unauthorized" || err.reason === "rate_limited")) progress.unknownCreate = false;
    report(`stopped: ${failure}`);
  } finally {
    // Remove whatever the run made, whatever happened above.
    const regrant = { used: false };
    for (const id of created) {
      if (gone.has(id)) continue;
      if (await cleanupDelete(api, id, regrant, report)) gone.add(id);
    }
  }

  // Verify: every slab the run made answers 404.
  const leftovers: number[] = [];
  for (const id of created) {
    let verified = false;
    try {
      verified = (await api.attempt(C.get(id))).status === 404;
    } catch {
      verified = false;
    }
    if (!verified) leftovers.push(id);
  }
  f.u2.headerNames = [...names].sort();
  const unknownCreate = createSent && progress.unknownCreate;
  const base = { writes: progress.writes, captures, findings: f, leftovers, unknownCreate };
  if (leftovers.length > 0 || unknownCreate) return { ok: false, stage: "cleanup", reason: failure ?? "the slab could not be verified gone", stored: 0, uploadFailed: 0, ...base };
  if (failure) return { ok: false, stage: "write", reason: failure, stored: 0, uploadFailed: 0, ...base };
  const { stored, failed } = await store(sink, captures, report);
  return { ok: failed === 0, stage: null, reason: failed > 0 ? `${failed} capture(s) could not be uploaded to the fake` : null, stored, uploadFailed: failed, ...base };
}

async function store(sink: CaptureSink | null, captures: StoredCapture[], report: (l: string) => void): Promise<{ stored: number; failed: number }> {
  if (!sink) return { stored: 0, failed: 0 };
  let stored = 0;
  let failed = 0;
  for (const c of captures) {
    try {
      const v = await sink.uploadCapture(c);
      stored += 1;
      report(`stored ${c.endpoint} (HTTP ${c.status}, ${Object.keys(c.shape).length} path(s)): fake verdict ${v.verdict}${v.paths.length ? `; differs: ${v.paths.join(", ")}` : ""}`);
    } catch {
      // The slab is already deleted: keep going, so one refused upload does not lose the rest. The error text is the fake's, not ours to print.
      failed += 1;
      report(`could not store ${c.endpoint} (the fake did not take it); the shape is still in --out if you gave one`);
    }
  }
  return { stored, failed };
}

/** Up to `CLEANUP_TRIES` tries; one token re-grant is allowed across the whole cleanup when a try answers 401. */
async function cleanupDelete(api: MyslabsApi, id: number, regrant: { used: boolean }, report: (l: string) => void): Promise<boolean> {
  for (let i = 1; i <= CLEANUP_TRIES; i++) {
    try {
      const r = await api.attempt(C.del(id));
      if (ok2xx(r.status) || r.status === 404) return true;
      report(`cleanup: DELETE slabs/<id> answered HTTP ${r.status} (try ${i} of ${CLEANUP_TRIES})`);
      if (r.status === 401 && !regrant.used) {
        regrant.used = true;
        await api.grantToken({ regrant: true });
      }
    } catch (err) {
      report(`cleanup: DELETE slabs/<id> failed: ${err instanceof MyslabsStop ? err.reason : "error"} (try ${i} of ${CLEANUP_TRIES})`);
      if (err instanceof MyslabsStop && (err.reason === "cap" || err.reason === "token_refused" || err.reason === "token_malformed")) return false;
    }
  }
  return false;
}

// ── Undo ────────────────────────────────────────────────────────────────────

export interface UndoOutcome {
  ok: boolean;
  lines: string[];
}

/** The plan `myslabs-undo --yes` carries out. */
export function undoPlanLines(slabIds: number[]): string[] {
  return [
    "POST https://myslabs.com/api/v2/oauth2/token   (client credentials from the environment)",
    `GET  https://myslabs.com/api/v2/my/slabs?status=for-sale&query=NB CAPTURE&page_count=${SWEEP_PAGE_COUNT}   (up to ${SWEEP_MAX_PAGES} pages; only a title starting "${TITLE_PREFIX}" is touched)`,
    ...slabIds.map((id) => `GET  https://myslabs.com/api/v2/slabs/${id}   (must be titled "${TITLE_PREFIX}..." or it is left alone)`),
    "DELETE https://myslabs.com/api/v2/slabs/<id>?reject_pending_offers=true   (each slab found)",
    "GET  https://myslabs.com/api/v2/slabs/<id>   (expect 404)",
  ];
}

const titleOf = (v: unknown): string | null => (isObj(v) && typeof v.title === "string" ? v.title : null);

/**
 * `myslabs-undo`: deletes every slab on the account whose title starts with
 * `NB CAPTURE` (found in the for-sale list, plus any `slabIds` given, each
 * checked by title first), then checks each is gone. A not-for-sale slab may
 * be missing from the list: pass its id.
 */
export async function runMyslabsUndo(api: MyslabsApi, slabIds: number[]): Promise<UndoOutcome> {
  const lines: string[] = [];
  await api.grantToken();
  const found = new Map<number, string>();
  for (let page = 1; page <= SWEEP_MAX_PAGES; page++) {
    const r = await api.call({ label: "GET my/slabs (for-sale, query NB CAPTURE)", method: "GET", path: "/my/slabs", query: { status: "for-sale", query: TITLE_PREFIX, page: String(page), page_count: String(SWEEP_PAGE_COUNT) } });
    if (!ok2xx(r.status) || !Array.isArray(r.body)) {
      lines.push(`the for-sale list answered HTTP ${r.status}; stopping the sweep`);
      break;
    }
    for (const s of r.body) {
      const title = titleOf(s);
      const id = isObj(s) && typeof s.id === "number" ? s.id : null;
      if (id !== null && title !== null && title.startsWith(TITLE_PREFIX)) found.set(id, title);
    }
    if (r.body.length < SWEEP_PAGE_COUNT) break;
  }
  for (const id of slabIds) {
    const r = await api.call(C.get(id));
    if (r.status === 404) {
      lines.push(`slab ${id}: already gone`);
      continue;
    }
    const title = ok2xx(r.status) ? titleOf(r.body) : null;
    if (title !== null && title.startsWith(TITLE_PREFIX)) found.set(id, title);
    else lines.push(`slab ${id}: left alone (${ok2xx(r.status) ? `its title does not start with "${TITLE_PREFIX}"` : `HTTP ${r.status}`})`);
  }
  if (found.size === 0) lines.push(`no slab titled "${TITLE_PREFIX}..." found in the for-sale list`);
  let ok = true;
  if (found.size === 0 && slabIds.length === 0) {
    // The capture slab is not for sale, so the for-sale sweep cannot see it: finding nothing is not "nothing there".
    ok = false;
    lines.push("this does NOT mean nothing is left: the undo only sees slabs for sale and the capture slab is not for sale (whether the for-sale list shows a for_sale:false slab is U8, unanswered; and an account in vacation mode gets [] from that list, as on 2026-12-09, so turn vacation mode off before relying on the sweep). Pass --slab-id <id> (a failed run prints it), or check your listings on myslabs.com for a title starting \"NB CAPTURE\" and delete it there.");
  }
  for (const id of found.keys()) {
    const d = await api.call(C.del(id));
    lines.push(`delete slab ${id}: HTTP ${d.status}`);
    const check = await api.call(C.get(id));
    if (check.status === 404) lines.push(`verified: slab ${id} is gone`);
    else {
      ok = false;
      lines.push(`NOT verified: slab ${id} answered HTTP ${check.status}; delete it on myslabs.com`);
    }
  }
  return { ok, lines };
}
