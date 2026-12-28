"use node";

/**
 * Convex → preprocess Cloud Run adapter (NEO-170; fast/heavy split NEO-175).
 *
 * Two SERVICES now, selected per call, both stateless and both speaking the
 * same routes. Every route is JSON, takes `job_id` + `user_id` and NEVER an
 * object path — see the `placeholderJobs` table comment in schema.ts for why
 * that is a hard rule rather than a style preference. Each service re-derives
 * the GCS path from the job id on its own side.
 *
 *   POST /extract        → unzip the upload, list the entries it accepted (FAST)
 *   POST /process-entry  → crop + orient + classify + hash ONE entry (FAST first,
 *                          HEAVY on escalation)
 *   POST /derive-copy-photos → the sizes a saved copy keeps, from one entry's
 *                          processed output (FAST; NEO-427)
 *   POST /read-card-pair, /check-version, /border-values → card
 *                          identification (FAST; NEO-939, `lib/intakeModels.ts`)
 *   POST /auto-crop      → find the card's edges in one stored photo, sent as
 *                          bytes (FAST first, HEAVY on escalation; NEO-988)
 *   POST /warmup         → force an instance resident (FAST fired directly on
 *                          start; HEAVY enqueued on the heavy pool, to the
 *                          instance limit, on start and on the first escalation)
 *
 * FAST is the classical-only service every image hits first; it cold-starts in
 * seconds and returns `needs_escalation: true` (no crop) for a card its fast
 * path cannot settle. HEAVY runs the full BiRefNet cascade, cold-loads the
 * model in ~180-240s, and is where those escalations go. `/extract` is a per-job unzip that needs no
 * model, so it goes to FAST — routing it to HEAVY would cold-start the 191s
 * service just to unzip, on every batch, and defeat the whole split.
 *
 * The services are stateless: every scrap of orchestration state (which entries
 * exist, which are done, what to retry, what the batch's progress is) lives in
 * Convex. That is what lets the pools cancel, retry and resume without a service
 * needing a job table.
 */

import { ActionCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { isNonRetryableError, NonRetryableError } from "@convex-dev/workpool";
import { Agent } from "undici";
import { buildAuthHeaders } from "../lib/cloudRunAuth";
import { preprocessAudienceFor } from "../preprocessAudience";
import { WARMUP_HEAVY_FETCH_TIMEOUT_MS } from "../lib/preprocessWarmup";
import {
  classifyAdapterError,
  newRequestId,
  recordAdapterCall,
} from "../observability";
import {
  baselineToWire,
  isPreprocessBaseline,
  parseDhash,
  parseWireBaseline,
  type PreprocessBaseline,
  type PreprocessBaselineWire,
} from "../lib/preprocessBaseline";
// NEO-643 — the names the classify step reads off a card are cleansed as they
// come in, like every external name.
import { cleanseExternalName } from "../../lib/entities/cleanse-name";
import { parseCropBox, photoEditToWire, type PhotoEdit, type PhotoEditCrop } from "../lib/photoEdit";
import {
  checkVersionRequestProblem,
  parseBorderValues,
  parseCheckVersionResponse,
  parseIntakeRecording,
  parseReadCardPairResponse,
  preprocessFailure,
  recordedCheckResponse,
  recordedReadResponse,
  type CardPair,
  type CardPairRead,
  type CheckTier,
  type CheckVersionAnswer,
  type CheckVersionOption,
  type CheckVersionReference,
  type IntakeRecording,
  type PreprocessResult,
  type ReferenceContentType,
} from "../lib/intakeModels";

// The escalation-hint contract (NEO-315 D4) lives in a pure lib module so the
// default-runtime settle in placeholderPipeline.ts can read it too (a default-
// runtime module cannot import this "use node" one). Re-exported so Node callers
// have one import site; default-runtime code and schema.ts import the lib
// directly, and the Convex validator is deliberately NOT re-exported from a
// Node action module.
export {
  isPreprocessBaseline,
  parseDhash,
  parseWireBaseline,
  readEscalationHints,
} from "../lib/preprocessBaseline";
export type { PreprocessBaseline, PreprocessBaselineWire } from "../lib/preprocessBaseline";

/**
 * Which preprocess service a call is aimed at: its base URL and the env-var name
 * that URL came from (only used to point a misconfiguration error at the right
 * variable — see `getIdTokenClient`).
 */
type PreprocessService = { url: string; envVarName: string };

/**
 * Base URL of the HEAVY preprocess service (the full BiRefNet cascade).
 *
 * Local default is port 8081, NOT 8080 — 8080 is the browser service's local
 * port (see credentials.ts `browserUrl()`), and both run at once during
 * full-stack local dev. Pointing preprocess at 8080 would silently send
 * `/extract` to the browser service, which answers 404 and looks like a
 * terminal INPUT_NOT_FOUND.
 */
export function preprocessHeavyUrl(): string {
  return process.env.NEONBINDER_PREPROCESS_URL || "http://localhost:8081";
}

/**
 * Base URL of the FAST preprocess service (classical-only).
 *
 * **Falls back to the heavy URL when `NEONBINDER_PREPROCESS_FAST_URL` is unset.**
 * That fallback is the graceful-degradation story for the window BEFORE NEO-175
 * Phase 3 terraform deploys a separate fast service: with only one service
 * running (in its default `heavy` role, see Phase 1), fast == heavy == that one
 * service, which always crops and never returns `needs_escalation: true` — so no
 * escalation ever fires and the pipeline behaves exactly as it did pre-split.
 * Once Phase 3 sets this variable, the two diverge and escalations start
 * flowing. Local dev likewise runs a single service on 8081 unless a dev sets
 * the variable to run two.
 */
export function preprocessFastUrl(): string {
  return process.env.NEONBINDER_PREPROCESS_FAST_URL || preprocessHeavyUrl();
}

const FAST_SERVICE = (): PreprocessService => ({
  url: preprocessFastUrl(),
  envVarName: "NEONBINDER_PREPROCESS_FAST_URL",
});

const HEAVY_SERVICE = (): PreprocessService => ({
  url: preprocessHeavyUrl(),
  envVarName: "NEONBINDER_PREPROCESS_URL",
});

/**
 * Per-call fetch budgets, split by service because their latencies differ by
 * two orders of magnitude (NEO-175). One shared 240s budget is wrong for both:
 * too long for the fast lane, too SHORT for a cold heavy call.
 *
 * FAST `/process-entry` is classical-only — ~4s warm, ~26s on a cold instance
 * (role=fast skips the model load, measured 2026-08-21). 60s clears a cold
 * start with margin while failing fast: the whole point of the fast lane is
 * that nobody waits on it, so a stuck fast request must retry in seconds, not
 * sit for minutes.
 *
 * HEAVY `/process-entry` is the full BiRefNet cascade — ~124s warm (measured),
 * and a COLD instance additionally pays the ~191s model load at container
 * startup, so a cold heavy call is ~315s wall-clock. The budget MUST exceed
 * that: the pre-split 240s aborted exactly the cold requests that were about to
 * succeed and retried them into another cold start, turning a 6-image
 * escalation batch into tens of minutes. 400s clears cold-load + inference with
 * margin. (GPU — NEO-173, quota-blocked — is the path back to seconds; until
 * then heavy is CPU-bound and 315s is the real cold number, not a preview
 * artifact: the preview instance is the terraform 4vCPU/16Gi sizing.)
 *
 * `/extract` is I/O-bound (unzip up to the 500MB signed-policy cap, see
 * adapters/placeholderUploads.ts) and hits the FAST service (no model), so it
 * keeps its own generous budget rather than the fast process-entry one.
 */
/**
 * NEO-411: the connection pool every preprocess request goes through, with
 * undici's own header and body timeouts switched off.
 *
 * Node's built-in fetch gives up on a response whose headers take more than
 * 300s (undici's default `headersTimeout`), whatever `AbortSignal.timeout` the
 * caller set. A cold heavy call can take longer than that, so every heavy call
 * and heavy warm-up that ran past 300s died with "fetch failed"
 * (UND_ERR_HEADERS_TIMEOUT) before our 400s / 330s budgets were reached: six
 * of them in five red E2E runs on 2026-10-30/31, all at 300.4-300.9s. With
 * these off, the per-call `AbortSignal.timeout` is the only limit, which is
 * what the budgets below were always meant to be.
 */
const preprocessDispatcher = new Agent({ headersTimeout: 0, bodyTimeout: 0 });

/**
 * A network failure's own reason, e.g. "UND_ERR_HEADERS_TIMEOUT", so a cut
 * request names its cause in the log instead of a bare "fetch failed".
 */
export function networkCauseOf(err: unknown): string | undefined {
  const cause = (err as { cause?: { code?: unknown } } | null)?.cause;
  return typeof cause?.code === "string" ? cause.code : undefined;
}

const PREPROCESS_FAST_TIMEOUT_MS = 60_000;
const PREPROCESS_HEAVY_TIMEOUT_MS = 400_000;
const PREPROCESS_EXTRACT_TIMEOUT_MS = 240_000;

/**
 * Terminal HTTP statuses. Retrying any of these re-runs a request whose
 * outcome is already decided:
 *
 *   400 INVALID_IDENTIFIER   — malformed job/user id
 *   401 / 403                — our OIDC token or internal key is wrong; a retry
 *                              sends the same bad credential
 *   404 INPUT_NOT_FOUND      — no such upload
 *   413 INPUT_TOO_LARGE      — the zip exceeds what the service will open
 *   415                      — wrong content type
 *   422 ZIP_REJECTED         — the zip failed the safety checks (zipsafe.py);
 *                              it will fail them identically forever
 *
 * Everything else — 429, 5xx, network errors, timeouts — is transient and gets
 * the pool's retry policy.
 */
const TERMINAL_STATUSES = new Set([400, 401, 403, 404, 413, 415, 422]);

/**
 * Retry rationale — deliberately NOT the same as this repo's other adapters,
 * and the differences are the point:
 *
 *  - `loginWithRetry` (convex/credentials.ts) retries ONLY on 503. Retrying a
 *    failed marketplace login fires another ~30s login at a shared account; in
 *    NEO-29 that turned one hiccup into a ~6-minute burst of serialized BSC
 *    logins and tripped bot protection — the retry caused the failures it was
 *    meant to fix.
 *  - `wikidata` does not retry 429 at all: it is a third party's quota, we do
 *    not get to decide how much of it we are entitled to, and a 3-second inter-
 *    request gap is already the conservative answer.
 *
 * Preprocess is neither. It is OUR service, so a 429 is our own capacity
 * telling us to wait rather than a stranger's quota; the requests are
 * idempotent (GCS writes are write-once, and re-processing an entry produces
 * the same output object); and each workpool caps in-flight work at its own
 * service's entire instance ceiling (`PREPROCESS_MAX_PARALLELISM` for fast,
 * `HEAVY_MAX_PARALLELISM` for heavy, whose slots heavy warm-ups share since
 * NEO-299). A retry therefore re-orders load in time but cannot amplify it —
 * the pool physically cannot have more than N requests outstanding no matter
 * how many are retrying. That is the property NEO-29's retry loop lacked.
 */
function classifyHttpStatus(status: number, code: string | undefined, body: string): Error {
  const label = code ? `${code} (HTTP ${status})` : `HTTP ${status}`;
  const detail = body ? `: ${body.slice(0, 400)}` : "";
  if (TERMINAL_STATUSES.has(status)) {
    return new NonRetryableError(`preprocess ${label}${detail}`);
  }
  return new Error(`preprocess ${label}${detail}`);
}

/**
 * Recover the service's error code (INVALID_IDENTIFIER, ZIP_REJECTED, …) from
 * a thrown adapter error.
 *
 * The code travels in the message rather than on a custom field because
 * `NonRetryableError` is a `ConvexError` with a fixed data shape, and the
 * workpool serializes a thrown error down to its message string before the
 * onComplete hook ever sees it. Parsing the message back is therefore not a
 * shortcut — it is the only channel that survives the round trip.
 *
 * Two wrappings have to be tolerated (both pinned by tests):
 *  - `NonRetryableError.message` is itself a JSON envelope,
 *    `{"__convexWorkpoolNonRetryable":true,"message":"preprocess …"}` — the
 *    real text sits one (or more) `.message` unwraps down;
 *  - by the time an error reaches an onComplete hook or a log line the runtime
 *    may have prefixed it ("Uncaught Error: …"), so the marker is searched for
 *    anywhere in the text, not anchored to the start.
 *
 * Returns undefined when the response carried no code (Cloud Run's own
 * 429/503, a non-JSON body), which callers should treat as "transport-level,
 * not service-level".
 */
export function parsePreprocessErrorCode(message: string): string | undefined {
  let text = message;
  for (let depth = 0; depth < 3; depth++) {
    let unwrapped: string | undefined;
    try {
      const parsed = JSON.parse(text) as { message?: unknown };
      if (parsed && typeof parsed.message === "string") unwrapped = parsed.message;
    } catch {
      // Not a JSON envelope — `text` is already the real message.
    }
    if (unwrapped === undefined) break;
    text = unwrapped;
  }
  return /\bpreprocess ([A-Z][A-Z0-9_]+) \(HTTP \d+\)/.exec(text)?.[1];
}

/** One entry the extract step found inside the uploaded zip. */
export type ExtractEntry = {
  index: number;
  name: string;
  accepted: boolean;
  content_type: string;
  size_bytes: number;
  reason?: string | null;
};

export type ExtractResponse = {
  entries: ExtractEntry[];
  accepted_count: number;
  rejected_count: number;
};

/**
 * Per-entry result as the service sends it. Field names mirror
 * `ProcessResponse` in services/preprocess/app/main.py (snake_case on the wire);
 * the Convex row stores them camelCased — see placeholderImages in schema.ts.
 */
type ProcessEntryWire = Omit<ProcessEntryResponse, "baseline" | "dhash"> & {
  dhash?: unknown;
  /**
   * NEO-315 D4. Present (possibly null) on a FAST decline from a revision that
   * implements it; absent from older revisions and from crop results.
   */
  baseline?: PreprocessBaselineWire | null;
};

/**
 * Per-entry result as `callProcessEntryFast` / `callProcessEntryHeavy` RETURN
 * it: the wire body, untouched, except for the two escalation-hint fields,
 * which are narrowed at this boundary.
 */
export type ProcessEntryResponse = {
  players: string[];
  player: string | null;
  team: string | null;
  card_number: string | null;
  side: string;
  rotation_degrees: number;
  orient_confidence: number;
  text_count: number;
  cropped_source: string;
  /**
   * 16-char lowercase hex, or null. Perceptual hash used by the pairing pass.
   * Narrowed here: anything that is not a well-formed hash becomes null. Since
   * NEO-315 a FAST decline carries it too (computed before the decline), so the
   * heavy request can hand it back instead of re-hashing.
   */
  dhash: string | null;
  output_written: boolean;
  /**
   * NEO-175 Phase 1 contract. Always present, default `false`.
   *
   *   false → a completed crop result (all the fields above carry their values).
   *   true  → the FAST role declined this card: the classical fast path could
   *           not settle it, so there is NO crop result and nothing was written,
   *           and the response is a 200 whose only meaningful fields are this
   *           one and the escalation hints (`baseline`, `dhash`).
   *           Convex re-enqueues the entry to the HEAVY service, which runs the
   *           full cascade and returns a completed result. The heavy service
   *           always crops, so its responses always carry `false`.
   *
   * No crop, image bytes, or secrets ever ride an escalation response.
   */
  needs_escalation: boolean;
  /**
   * NEO-315 D4 — the FAST service's Vision orientation read, parsed from the
   * wire `baseline` and camelCased (the ONE camelCase field in this bag, because
   * it is the one the adapter rewrites). Null when the response had none — an
   * older revision, a crop result, or a malformed value, which is dropped rather
   * than trusted. Read it off a settled workpool result with
   * `readEscalationHints` (convex/lib/preprocessBaseline.ts).
   */
  baseline: PreprocessBaseline | null;
  /**
   * NEO-481 — the box the winning crop stage cut, in the EXIF-uprighted
   * original's pixels, narrowed field by field (`parseCropBox`). Absent when
   * the stage had no box, the revision predates it, or any value was bad: a
   * malformed box is dropped, never refused, because the settle stores it.
   */
  crop_box?: PhotoEditCrop;
};

/**
 * NEO-643 — cleanse one classify name field (`team`, `player`): cleansed, or
 * `null` when nothing is left of it. The wire is a third party's, so a value
 * that is not a string at run time passes through untouched.
 */
function cleanseNameField(value: string | null): string | null {
  if (typeof value !== "string") return value;
  return cleanseExternalName(value) || null;
}

/**
 * NEO-643 — cleanse a classify `players` list; empties drop. A non-list, or a
 * non-string entry, passes through untouched.
 */
function cleansePlayerList(value: string[]): string[] {
  if (!Array.isArray(value)) return value;
  return value
    .map((p) => (typeof p === "string" ? cleanseExternalName(p) : p))
    .filter((p) => p !== "");
}

/**
 * Narrow the escalation hints and the crop box, cleanse the names the classify
 * step read (NEO-643), and pass everything else through.
 */
function normalizeProcessEntry(wire: ProcessEntryWire): ProcessEntryResponse {
  const { crop_box: rawCropBox, ...rest } = wire as ProcessEntryWire & { crop_box?: unknown };
  const cropBox = parseCropBox(rawCropBox);
  return {
    ...rest,
    players: cleansePlayerList(rest.players),
    player: cleanseNameField(rest.player),
    team: cleanseNameField(rest.team),
    dhash: parseDhash(wire.dhash),
    baseline: parseWireBaseline(wire.baseline),
    ...(cropBox ? { crop_box: cropBox } : {}),
  };
}

/**
 * Headers for a preprocess call: OIDC bearer + the shared internal key.
 *
 * BOTH are sent during the transition. The internal key (`x-internal-key`) is
 * what the service checks today (`_verify_internal_key` in main.py); the OIDC
 * token is what it will check once Cloud Run IAM is flipped to
 * invoker-only. Sending both means neither side has to deploy in lockstep with
 * the other.
 *
 * TODO(NEO-171): delete the `x-internal-key` half — and the
 * NEONBINDER_PREPROCESS_INTERNAL_KEY env var with it — once the IAM flip has
 * shipped and the service stops requiring the header. Until then a missing key
 * is left to the service to reject (503 EXTRACT_NOT_CONFIGURED / 401) rather
 * than pre-empted here, because in loopback dev the service may legitimately
 * run without one.
 */
async function preprocessHeaders(service: PreprocessService): Promise<Record<string, string>> {
  // Normalize the audience through the base-host allowlist BEFORE minting the
  // token (SECURITY control #3, NEO-175): a tagged preview host must be REACHED
  // at the tagged URL but AUTHORIZED against the base service URL, or Cloud Run
  // IAM 403s the token once invoker-only is enforced. `preprocessAudienceFor`
  // rewrites only OUR recognized preprocess hosts and returns anything else
  // verbatim (fail closed). Both services' URLs go through it.
  const headers = await buildAuthHeaders(
    preprocessAudienceFor(service.url),
    service.envVarName,
  );
  const internalKey = process.env.NEONBINDER_PREPROCESS_INTERNAL_KEY;
  if (internalKey) {
    headers["x-internal-key"] = internalKey;
  }
  return headers;
}

/** A 200 whose body isn't JSON. Retryable, as any plain Error is to the pool. */
class NotJsonResponseError extends Error {}

/**
 * POST a JSON body to a preprocess route and parse the response, recording an
 * `adapter_sync_call` telemetry event for EVERY request (success or failure).
 *
 * Errors are thrown, never returned as `{success:false}`: the workpool decides
 * whether to retry by looking at what came out of the action, and a soft
 * failure object reads as success.
 */
async function preprocessPost<T>(
  ctx: ActionCtx,
  service: PreprocessService,
  path: string,
  // JSON, or (NEO-481's bytes form of `/render-edit`) a multipart form.
  body: Record<string, unknown> | FormData,
  operation: string,
  // Per-call fetch budget (ms). Fast/heavy/extract differ by orders of
  // magnitude — see the PREPROCESS_*_TIMEOUT_MS constants.
  timeoutMs: number,
  // Correlation for the telemetry event only — never sent to the service (the
  // service re-derives everything from `body`). `jobId`/`entryIndex` let a
  // preprocess `adapter_sync_call` in PostHog be joined to the exact
  // `placeholderImages` row it processed. Both are opaque/positional, never a
  // path or PII; see the AdapterCall comment in observability.ts.
  correlation?: { jobId?: string; entryIndex?: number },
): Promise<T> {
  const started = Date.now();
  const requestId = newRequestId();
  let statusCode: number | undefined;

  const record = async (success: boolean, errorText?: string) => {
    await recordAdapterCall(ctx, {
      requestId,
      operation,
      platform: "preprocess",
      duration_ms: Date.now() - started,
      success,
      status_code: statusCode,
      // Not "marketplace_fetch" — that stage name means an outbound call to a
      // third-party marketplace. This is our own Cloud Run service, and the
      // dashboard needs to be able to separate "preprocess is saturated" from
      // "BSC is slow".
      stage: "preprocess_call",
      error_class: classifyAdapterError(errorText),
      // Undefined for callers that pass no correlation (warmup) — the property
      // is simply absent on those events rather than null.
      jobId: correlation?.jobId,
      entryIndex: correlation?.entryIndex,
    });
  };

  let response: Response;
  try {
    const headers = await preprocessHeaders(service);
    const multipart = body instanceof FormData;
    // fetch writes a multipart body's own Content-Type, boundary included.
    if (multipart) delete headers["Content-Type"];
    response = await fetch(`${service.url}${path}`, {
      method: "POST",
      headers,
      body: multipart ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
      dispatcher: preprocessDispatcher,
    } as RequestInit);
  } catch (err) {
    // Network failure, DNS failure, or AbortSignal.timeout firing
    // (`TimeoutError`). All transient by construction — a plain Error, so the
    // pool retries.
    const cause = networkCauseOf(err);
    const message = (err instanceof Error ? err.message : String(err)) + (cause ? ` (${cause})` : "");
    const isTimeout = err instanceof Error && err.name === "TimeoutError";
    const text = isTimeout
      ? `preprocess request timed out after ${timeoutMs / 1000}s: ${path}`
      : `preprocess request failed (network): ${path}: ${message}`;
    await record(false, text);
    throw new Error(text);
  }

  statusCode = response.status;

  if (!response.ok) {
    const raw = await response.text().catch(() => "");
    let code: string | undefined;
    try {
      // The service's error bodies carry a top-level `error_code`
      // ("INVALID_IDENTIFIER", "ZIP_REJECTED", …) alongside human-readable
      // `detail`/`reason` fields — see the JSONResponse sites in
      // services/preprocess/app/main.py. Only accept SCREAMING_SNAKE strings so
      // a human sentence in `detail` can never masquerade as a machine code.
      const parsed = JSON.parse(raw) as { error_code?: unknown };
      if (typeof parsed.error_code === "string" && /^[A-Z][A-Z0-9_]+$/.test(parsed.error_code)) {
        code = parsed.error_code;
      }
    } catch {
      // Non-JSON error body (e.g. Cloud Run's own 429/503 HTML). Fine — the
      // status alone determines retryability.
    }
    const error = classifyHttpStatus(response.status, code, raw);
    await record(false, error.message);
    throw error;
  }

  let parsed: T;
  try {
    parsed = (await response.json()) as T;
  } catch (err) {
    // A 200 whose body isn't JSON is a bug on the service side, but it is not
    // obviously permanent (a truncated response mid-deploy looks like this),
    // so treat it as retryable. A model route reads it as BAD_RESPONSE and
    // does not (`identifyPost`).
    const text = `preprocess returned a non-JSON 200 from ${path}: ${
      err instanceof Error ? err.message : String(err)
    }`;
    await record(false, text);
    throw new NotJsonResponseError(text);
  }

  await record(true);
  return parsed;
}

/**
 * Unzip a placeholder upload and list what came out.
 *
 * Terminal on 400 INVALID_IDENTIFIER, 404 INPUT_NOT_FOUND, 413
 * INPUT_TOO_LARGE and 422 ZIP_REJECTED — all four describe the upload itself,
 * which will not change between attempts. Retryable on 502/503 (including
 * 503 EXTRACT_NOT_CONFIGURED, which is a deploy-ordering state that resolves
 * itself) and on Cloud Run's own 429.
 */
export async function callExtract(
  ctx: ActionCtx,
  args: { jobId: string; userId: string },
): Promise<ExtractResponse> {
  return preprocessPost<ExtractResponse>(
    ctx,
    // FAST: unzip needs no model, and routing it to HEAVY would cold-start the
    // 191s service on every batch just to open an archive.
    FAST_SERVICE(),
    "/extract",
    { job_id: args.jobId, user_id: args.userId },
    "preprocessExtract",
    PREPROCESS_EXTRACT_TIMEOUT_MS,
    // Extract is a per-job call — no entryIndex, so a slow extract still joins
    // to its batch in the telemetry.
    { jobId: args.jobId },
  );
}

/**
 * Crop, orient, classify and hash a single entry against the FAST service — the
 * first stop for every image. One call per image; the fast workpool is what
 * keeps the fan-out inside the fast service's capacity. A `needs_escalation:
 * true` response means the classical path declined and Convex must re-enqueue
 * the entry to `callProcessEntryHeavy`.
 */
export async function callProcessEntryFast(
  ctx: ActionCtx,
  args: { jobId: string; userId: string; entryIndex: number },
): Promise<ProcessEntryResponse> {
  const wire = await preprocessPost<ProcessEntryWire>(
    ctx,
    FAST_SERVICE(),
    "/process-entry",
    { job_id: args.jobId, user_id: args.userId, entry_index: args.entryIndex },
    // Distinct operation names so the telemetry dashboard can separate fast load
    // from heavy load — the two services scale independently and "which one is
    // saturated" is the whole question.
    "preprocessProcessEntryFast",
    PREPROCESS_FAST_TIMEOUT_MS,
    { jobId: args.jobId, entryIndex: args.entryIndex },
  );
  return normalizeProcessEntry(wire);
}

/**
 * The same call against the HEAVY service — the full BiRefNet cascade an
 * escalated entry is routed to. Its response always carries `needs_escalation:
 * false`, and the heavy workpool bounds the fan-out to the heavy service's own,
 * smaller instance ceiling.
 *
 * `baseline` and `dhash` (NEO-315 D4) are the hints the FAST decline carried,
 * as `readEscalationHints` returned them. Each is sent — snake_case — only
 * when present AND well-formed; an absent or malformed hint is simply left out
 * of the request, which is exactly the pre-NEO-315 request, so the heavy
 * service recomputes. Never sends `null`: an older heavy revision that does
 * not know the field must see the request it always saw.
 */
export async function callProcessEntryHeavy(
  ctx: ActionCtx,
  args: {
    jobId: string;
    userId: string;
    entryIndex: number;
    baseline?: PreprocessBaseline;
    dhash?: string;
  },
): Promise<ProcessEntryResponse> {
  const body: Record<string, unknown> = {
    job_id: args.jobId,
    user_id: args.userId,
    entry_index: args.entryIndex,
  };
  if (isPreprocessBaseline(args.baseline)) body.baseline = baselineToWire(args.baseline);
  const dhash = parseDhash(args.dhash);
  if (dhash !== null) body.dhash = dhash;
  const wire = await preprocessPost<ProcessEntryWire>(
    ctx,
    HEAVY_SERVICE(),
    "/process-entry",
    body,
    "preprocessProcessEntryHeavy",
    PREPROCESS_HEAVY_TIMEOUT_MS,
    { jobId: args.jobId, entryIndex: args.entryIndex },
  );
  return normalizeProcessEntry(wire);
}

/**
 * The code `/derive-copy-photos` answers when an entry's processed scan is not
 * in the bucket: its lifecycle rule removed it, so a retry can't bring it back.
 * A bare 404 (a revision without the route) is not this.
 */
export const OUTPUT_NOT_FOUND_CODE = "OUTPUT_NOT_FOUND";

const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

type DeriveCopyPhotosWire = { image?: unknown; thumb?: unknown; content_type?: unknown };

/** The sizes a saved copy keeps of one entry, decoded and checked for shape. */
export type DerivedCopyPhotos = {
  image: Uint8Array<ArrayBuffer>;
  thumb: Uint8Array<ArrayBuffer>;
  contentType: "image/jpeg" | "image/webp";
};

function decodeBase64(value: unknown, field: string, path = "/derive-copy-photos"): Uint8Array<ArrayBuffer> {
  if (typeof value !== "string" || !BASE64_RE.test(value)) {
    throw new Error(`preprocess returned an unreadable ${field} from ${path}`);
  }
  return Uint8Array.from(Buffer.from(value, "base64"));
}

/**
 * The listing size and thumbnail of one processed entry (NEO-427), for an entry
 * without the stored ones `/process-entry` writes (`intakePhotos.ts`). FAST: there
 * is no model in it. Writes nothing on the service, so it is safe to repeat.
 *
 * Thrown as every other call here is: terminal on the 4xx codes (404
 * `OUTPUT_NOT_FOUND_CODE` is the one a caller reads), plain on a transient
 * failure. The sizes are for the caller to check against what it stores.
 */
export async function callDeriveCopyPhotos(
  ctx: ActionCtx,
  args: { jobId: string; userId: string; entryIndex: number },
): Promise<DerivedCopyPhotos> {
  const wire = await preprocessPost<DeriveCopyPhotosWire>(
    ctx,
    FAST_SERVICE(),
    "/derive-copy-photos",
    { job_id: args.jobId, user_id: args.userId, entry_index: args.entryIndex },
    "preprocessDeriveCopyPhotos",
    PREPROCESS_FAST_TIMEOUT_MS,
    { jobId: args.jobId, entryIndex: args.entryIndex },
  );
  if (wire.content_type !== "image/jpeg" && wire.content_type !== "image/webp") {
    throw new Error("preprocess returned an unknown content type from /derive-copy-photos");
  }
  return {
    image: decodeBase64(wire.image, "image"),
    thumb: decodeBase64(wire.thumb, "thumb"),
    contentType: wire.content_type,
  };
}

// ─── NEO-939 — card identification ──────────────────────────────────────────

/**
 * The budget for the two routes that call a model. The service gives one model
 * request 45 s (and 5 s to connect), sends nothing again once 60 s have passed,
 * so its model part ends by about 120 s; reading and resizing the photos, and a
 * cold FAST instance (about 36 s, p95), come on top. Its README asks callers
 * for 180 s or more. Cloud Run cuts the request at 300 s.
 */
export const PREPROCESS_IDENTIFY_TIMEOUT_MS = 200_000;

/**
 * The same POST as every call above, answered with a typed result instead of a
 * throw. Retryability is the throw's own (`classifyHttpStatus`: a timeout, a
 * network failure, 429 and 5xx may pass; the terminal 4xx do not), and nothing
 * of the service's words is carried on: a code only.
 */
async function identifyPost<T>(
  ctx: ActionCtx,
  path: string,
  body: Record<string, unknown> | FormData,
  operation: string,
  timeoutMs: number,
  parse: (raw: unknown) => T | null,
  // False on a model route: the model has answered and been paid for.
  retryBadResponse: boolean,
  correlation?: { jobId?: string; entryIndex?: number },
): Promise<PreprocessResult<T>> {
  let raw: unknown;
  try {
    raw = await preprocessPost<unknown>(ctx, FAST_SERVICE(), path, body, operation, timeoutMs, correlation);
  } catch (err) {
    // On a model route a body that isn't JSON is an unreadable answer like the
    // others: the model was paid for, so it is not asked again.
    if (err instanceof NotJsonResponseError && !retryBadResponse) return preprocessFailure("BAD_RESPONSE", false);
    const message = err instanceof Error ? err.message : String(err);
    const status = /\bpreprocess (?:[A-Z][A-Z0-9_]+ \()?HTTP (\d{3})/.exec(message)?.[1];
    const code =
      parsePreprocessErrorCode(message) ??
      (status ? `HTTP_${status}` : message.includes("timed out") ? "TIMEOUT" : "UNREACHABLE");
    return preprocessFailure(code, !isNonRetryableError(err));
  }
  const value = parse(raw);
  return value === null ? preprocessFailure("BAD_RESPONSE", retryBadResponse) : { ok: true, value };
}

/**
 * The recording a test deployment's pair asks for by its front photo's file
 * name (`testing.storeMyTestIntakeRecording`), or null to call the service.
 * Never anything but null without `TESTING_RESET_SECRET`, so production cannot
 * reach it. A pair that asks for a recording that cannot be read is a failure:
 * it must not fall through to a paid model call.
 */
async function recordingFor(ctx: ActionCtx, pair: CardPair): Promise<IntakeRecording | "unreadable" | null> {
  if (!process.env.TESTING_RESET_SECRET) return null;
  const storageId: string | null = await ctx.runQuery(internal.testing.intakeRecordingIdFor, {
    userId: pair.userId,
    jobId: pair.jobId,
    entryIndex: pair.frontIndex,
  });
  if (storageId === null) return null;
  try {
    const blob = await ctx.storage.get(storageId as Id<"_storage">);
    return (blob && parseIntakeRecording(await blob.text())) || "unreadable";
  } catch {
    return "unreadable";
  }
}

function pairBody(pair: CardPair): Record<string, unknown> {
  return {
    user_id: pair.userId,
    job_id: pair.jobId,
    front_index: pair.frontIndex,
    back_index: pair.backIndex,
    ...(pair.frontEditVersion !== undefined ? { front_edit_version: pair.frontEditVersion } : {}),
    ...(pair.backEditVersion !== undefined ? { back_edit_version: pair.backEditVersion } : {}),
  };
}

/** The printed facts on a pair and its front's 12 border numbers. One model call. */
export async function callReadCardPair(ctx: ActionCtx, pair: CardPair): Promise<PreprocessResult<CardPairRead>> {
  const recording = await recordingFor(ctx, pair);
  if (recording === "unreadable") return preprocessFailure("RECORDING_UNREADABLE", false);
  if (recording) {
    const value = recordedReadResponse(recording);
    return value ? { ok: true, value } : preprocessFailure("RECORDING_UNREADABLE", false);
  }
  return identifyPost(
    ctx,
    "/read-card-pair",
    pairBody(pair),
    "preprocessReadCardPair",
    PREPROCESS_IDENTIFY_TIMEOUT_MS,
    parseReadCardPairResponse,
    false,
    { jobId: pair.jobId, entryIndex: pair.frontIndex },
  );
}

/**
 * Which of `versions` the pair is. One model call, on the tier named. Pass
 * what `shuffleVersions` made: the model reads the versions in this order.
 */
export async function callCheckVersion(
  ctx: ActionCtx,
  args: CardPair & {
    tier: CheckTier;
    versions: CheckVersionOption[];
    references?: CheckVersionReference[];
  },
): Promise<PreprocessResult<CheckVersionAnswer>> {
  const references = args.references ?? [];
  const problem = checkVersionRequestProblem(args.versions, references);
  if (problem) return preprocessFailure(problem, false);

  const recording = await recordingFor(ctx, args);
  if (recording === "unreadable") return preprocessFailure("RECORDING_UNREADABLE", false);
  if (recording) {
    const recorded = recording[args.tier];
    if (!recorded) return preprocessFailure("RECORDING_MISSING", false);
    const value = recordedCheckResponse(recorded, args.versions);
    return value ? { ok: true, value } : preprocessFailure("RECORDING_MISMATCH", false);
  }

  const form = new FormData();
  form.append(
    "request",
    JSON.stringify({
      ...pairBody(args),
      tier: args.tier,
      versions: args.versions.map(({ key, label }) => ({ key, label })),
      reference_keys: references.map((r) => r.key),
    }),
  );
  references.forEach((r, i) => {
    form.append("references", new Blob([r.image], { type: r.contentType }), `reference-${i}`);
  });
  const sent = new Set(args.versions.map((o) => o.key));
  return identifyPost(
    ctx,
    "/check-version",
    form,
    args.tier === "sonnet" ? "preprocessCheckVersionSonnet" : "preprocessCheckVersionHaiku",
    PREPROCESS_IDENTIFY_TIMEOUT_MS,
    (raw) => parseCheckVersionResponse(raw, sent),
    false,
    { jobId: args.jobId, entryIndex: args.frontIndex },
  );
}

/** The 12 border numbers of one front, sent as bytes. No model, so the FAST budget. */
export async function callBorderValues(
  ctx: ActionCtx,
  args: { image: Uint8Array<ArrayBuffer>; contentType: ReferenceContentType },
): Promise<PreprocessResult<number[]>> {
  const form = new FormData();
  form.append("image", new Blob([args.image], { type: args.contentType }), "photo");
  return identifyPost(
    ctx,
    "/border-values",
    form,
    "preprocessBorderValues",
    PREPROCESS_FAST_TIMEOUT_MS,
    (raw) => parseBorderValues((raw as { border?: unknown } | null)?.border),
    true,
  );
}

/**
 * NEO-481 — `/render-edit`'s budget. FAST, but a cold instance takes about
 * 23 s (p50) to 36 s (p95) to answer, and the render of a 64 MP original plus
 * a re-read rides on top. The save does not wait on it (it renders in the
 * background), so this only bounds a stuck call.
 */
const PREPROCESS_RENDER_EDIT_TIMEOUT_MS = 120_000;

/** `/render-edit`'s answer when the scan's `extracted/` original has aged out. */
export const ENTRY_NOT_FOUND_CODE = "ENTRY_NOT_FOUND";

/**
 * What a scan-form `/render-edit` read off the new crop, when `classify` was
 * asked for: the `/process-entry` field names, untouched. The commit mutation
 * narrows them (`imageFieldsFromResult`), as the settle does a process result.
 */
export type RenderEditClassify = {
  players?: unknown;
  team?: unknown;
  card_number?: unknown;
  side?: unknown;
  text_count?: unknown;
  dhash?: unknown;
  orient_confidence?: unknown;
};

const CLASSIFY_KEYS = ["players", "team", "card_number", "side", "text_count", "dhash", "orient_confidence"] as const;

/**
 * Render one hand edit of a scan from its `extracted/` original (the scan
 * form). The service writes the full-resolution crop at
 * `output/edits/{index:04d}/{version}.jpg` and its 1600/360 sizes beside it
 * (`lib/placeholderObjects.ts` names them), and refuses a version that
 * exists. With `classify` it also reads the new crop, and those fields come
 * back for the commit to narrow; without it, `classified` is null.
 *
 * Throws as every call here does. A 404 `ENTRY_NOT_FOUND_CODE` means the
 * original aged out (`parsePreprocessErrorCode`).
 */
export async function callRenderEdit(
  ctx: ActionCtx,
  args: { jobId: string; userId: string; entryIndex: number; edit: PhotoEdit; version: number; classify: boolean },
): Promise<{ classified: RenderEditClassify | null }> {
  const wire = await preprocessPost<Record<string, unknown>>(
    ctx,
    FAST_SERVICE(),
    "/render-edit",
    {
      job_id: args.jobId,
      user_id: args.userId,
      entry_index: args.entryIndex,
      edit: photoEditToWire(args.edit),
      version: args.version,
      classify: args.classify,
    },
    "preprocessRenderEdit",
    PREPROCESS_RENDER_EDIT_TIMEOUT_MS,
    { jobId: args.jobId, entryIndex: args.entryIndex },
  );
  // A read that failed still answers 200 (the objects are written) with
  // `classified: false` and its read fields empty: nothing to write then.
  if (!args.classify || !wire || typeof wire !== "object" || wire.classified !== true) return { classified: null };
  const classified: RenderEditClassify = {};
  for (const key of CLASSIFY_KEYS) if (key in wire) classified[key] = wire[key];
  // NEO-643: the names the new crop read are cleansed like a process result's.
  if (Array.isArray(classified.players)) classified.players = cleansePlayerList(classified.players as string[]);
  if (typeof classified.team === "string") classified.team = cleanseNameField(classified.team);
  return { classified };
}

/** `/render-edit`'s answer: each size an object, carrying its bytes (`data_b64`) only in the bytes form. */
type RenderEditWire = {
  image?: { data_b64?: unknown } | null;
  thumb?: { data_b64?: unknown } | null;
  content_type?: unknown;
};

/**
 * Render one hand edit of a stored photo (the bytes form): the photo goes up
 * as multipart (`image`, plus `edit` as JSON) and its 1600/360 sizes come
 * back as `{ width, height, size_bytes, data_b64 }`. Writes nothing on the service.
 *
 * NEO-381 — `size: "catalog"` caps the image at 1000 px on its long edge
 * instead (never enlarged); the thumb is 360 px either way. Sent only when
 * given, so a copy photo's call is unchanged. A stock photo always renders
 * through this form, so Convex writes the files to the catalog key itself.
 */
export async function callRenderEditBytes(
  ctx: ActionCtx,
  args: {
    image: Uint8Array<ArrayBuffer>;
    contentType: "image/jpeg" | "image/webp" | "image/png";
    edit: PhotoEdit;
    size?: "copy" | "catalog";
  },
): Promise<DerivedCopyPhotos> {
  const form = new FormData();
  form.append("image", new Blob([args.image], { type: args.contentType }), "photo");
  form.append("edit", JSON.stringify(photoEditToWire(args.edit)));
  if (args.size !== undefined) form.append("size", args.size);
  const wire = await preprocessPost<RenderEditWire>(
    ctx,
    FAST_SERVICE(),
    "/render-edit",
    form,
    "preprocessRenderEditBytes",
    PREPROCESS_RENDER_EDIT_TIMEOUT_MS,
  );
  const contentType = wire.content_type ?? "image/jpeg";
  if (contentType !== "image/jpeg" && contentType !== "image/webp") {
    throw new Error("preprocess returned an unknown content type from /render-edit");
  }
  return {
    image: decodeBase64(wire.image?.data_b64, "image", "/render-edit"),
    thumb: decodeBase64(wire.thumb?.data_b64, "thumb", "/render-edit"),
    contentType,
  };
}

// ─── NEO-988 — auto crop of one stored photo ────────────────────────────────

type AutoCropWire = {
  needs_escalation?: unknown;
  baseline?: unknown;
  outcome?: unknown;
  content_type?: unknown;
  image?: { data_b64?: unknown } | null;
  thumb?: { data_b64?: unknown } | null;
};

export type AutoCropAnswer =
  /** FAST declined; `baseline` is what it measured, as JSON, for HEAVY. */
  | { needsEscalation: true; baseline?: string }
  | { needsEscalation: false; outcome: "already_cropped" | "not_found" }
  | ({ needsEscalation: false; outcome: "cropped" } & DerivedCopyPhotos);

type AutoCropInput = {
  image: Uint8Array<ArrayBuffer>;
  contentType: "image/jpeg" | "image/webp";
  /** HEAVY only: the FAST answer's `baseline`, as JSON. */
  baseline?: string;
};

/**
 * `/auto-crop`: one photo up as multipart, the box found by the service. A
 * cropped answer carries the 1600/360 sizes. Writes nothing on the service.
 * Errors are thrown as every call here throws them, except a 200 we can't use:
 * the crop is paid for by then, so it is terminal.
 */
async function callAutoCrop(
  ctx: ActionCtx,
  service: PreprocessService,
  operation: string,
  timeoutMs: number,
  args: AutoCropInput,
): Promise<AutoCropAnswer> {
  const form = new FormData();
  form.append("image", new Blob([args.image], { type: args.contentType }), "photo");
  if (args.baseline !== undefined) form.append("baseline", args.baseline);
  let wire: AutoCropWire;
  try {
    wire = await preprocessPost<AutoCropWire>(ctx, service, "/auto-crop", form, operation, timeoutMs);
  } catch (err) {
    if (err instanceof NotJsonResponseError) throw new NonRetryableError(err.message);
    throw err;
  }
  try {
    return autoCropAnswerOf(wire);
  } catch (err) {
    throw new NonRetryableError(err instanceof Error ? err.message : String(err));
  }
}

/** The wire answer read, or a throw when it is out of shape. */
function autoCropAnswerOf(wire: AutoCropWire): AutoCropAnswer {
  if (!wire || typeof wire !== "object") throw new Error("preprocess returned an empty answer from /auto-crop");
  if (wire.needs_escalation === true) {
    const baseline = wire.baseline;
    return {
      needsEscalation: true,
      ...(baseline && typeof baseline === "object" && !Array.isArray(baseline)
        ? { baseline: JSON.stringify(baseline) }
        : {}),
    };
  }
  if (wire.outcome === "already_cropped" || wire.outcome === "not_found") {
    return { needsEscalation: false, outcome: wire.outcome };
  }
  if (wire.outcome !== "cropped") throw new Error("preprocess returned an unknown outcome from /auto-crop");
  if (wire.content_type !== "image/jpeg") {
    throw new Error("preprocess returned an unknown content type from /auto-crop");
  }
  return {
    needsEscalation: false,
    outcome: "cropped",
    image: decodeBase64(wire.image?.data_b64, "image", "/auto-crop"),
    thumb: decodeBase64(wire.thumb?.data_b64, "thumb", "/auto-crop"),
    contentType: wire.content_type,
  };
}

/** The FAST service's try, on `/process-entry`'s FAST budget. */
export async function callAutoCropFast(ctx: ActionCtx, args: AutoCropInput): Promise<AutoCropAnswer> {
  return callAutoCrop(ctx, FAST_SERVICE(), "preprocessAutoCropFast", PREPROCESS_FAST_TIMEOUT_MS, args);
}

/** The HEAVY service's, for a card FAST declined: on `/process-entry`'s HEAVY budget. */
export async function callAutoCropHeavy(ctx: ActionCtx, args: AutoCropInput): Promise<AutoCropAnswer> {
  return callAutoCrop(ctx, HEAVY_SERVICE(), "preprocessAutoCropHeavy", PREPROCESS_HEAVY_TIMEOUT_MS, args);
}

/**
 * How long a FAST warm-up call waits before giving up.
 *
 * A fast instance has no model to load and cold-starts in seconds, so a fast
 * warm-up that has not answered in a minute has already done its one useful
 * thing (landed on an instance and started it) and waiting longer buys nothing.
 */
const WARMUP_FETCH_TIMEOUT_MS = 60_000;

// The HEAVY warm-up budget (330s) is WARMUP_HEAVY_FETCH_TIMEOUT_MS in
// convex/lib/preprocessWarmup.ts, shared with the heavy pool's dedup window;
// the reason it is so much longer than the fast budget is written there.

/**
 * Best-effort warm-up of ONE preprocess instance — start it (and, on heavy,
 * load the BiRefNet model) so the first real `/process-entry` does not pay the
 * cold start.
 *
 * **This function NEVER throws.** It runs as background work (a fire-and-forget
 * scheduled action for fast, a heavy-pool worker for heavy), usually before any
 * image needs processing, and nothing downstream depends on it succeeding: a warm-up that fails, times
 * out, or hits a service that has not deployed `/warmup` yet simply means the
 * cold start happens later, exactly as it does today. So every failure path
 * records telemetry, logs, and returns `{ warmed: false }` rather than
 * propagating — a warm-up must never be able to fail a start or a batch.
 *
 * Only the 2xx/non-2xx distinction is read; the response BODY is advisory (the
 * service returns `{status:"warm"}`, but we do not depend on its shape). Same
 * auth headers as every other preprocess call, so it rides the same
 * x-internal-key / OIDC transition. `container_concurrency = 1` means one
 * warm-up warms exactly one instance.
 *
 * Takes the target service and its fetch budget so the same swallow-everything
 * body serves both the FAST fan-out (fired directly, N-wide) and each HEAVY
 * warm-up (one per heavy-pool slot, see `warmHeavyWorker` in
 * placeholderBatch.ts). `operation` names which, so the telemetry can tell a
 * fast warm-up from a heavy one.
 */
async function callWarmupFor(
  ctx: ActionCtx,
  service: PreprocessService,
  operation: string,
  timeoutMs: number,
): Promise<{ warmed: boolean }> {
  const started = Date.now();
  const requestId = newRequestId();
  let statusCode: number | undefined;

  // Even telemetry must not throw into the caller — the whole contract of this
  // function is that it cannot fail a start.
  const record = async (success: boolean, errorText?: string) => {
    await recordAdapterCall(ctx, {
      requestId,
      operation,
      platform: "preprocess",
      duration_ms: Date.now() - started,
      success,
      status_code: statusCode,
      stage: "preprocess_call",
      error_class: classifyAdapterError(errorText),
    }).catch(() => {});
  };

  try {
    const response = await fetch(`${service.url}/warmup`, {
      method: "POST",
      headers: await preprocessHeaders(service),
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(timeoutMs),
      dispatcher: preprocessDispatcher,
    } as RequestInit);
    statusCode = response.status;
    // Drain the body so the socket can be reused; its contents are ignored.
    await response.text().catch(() => "");

    if (!response.ok) {
      await record(false, `preprocess warmup HTTP ${response.status}`);
      console.warn(`[${operation}] non-2xx (non-fatal): HTTP ${response.status}`);
      return { warmed: false };
    }
    await record(true);
    return { warmed: true };
  } catch (err) {
    // Network failure, timeout (AbortSignal), or DNS — all non-fatal. A cold
    // start simply happens later.
    const cause = networkCauseOf(err);
    const message = (err instanceof Error ? err.message : String(err)) + (cause ? ` (${cause})` : "");
    await record(false, `preprocess warmup failed: ${message}`);
    console.warn(`[${operation}] failed (non-fatal): ${message}`);
    return { warmed: false };
  }
}

/** Warm one FAST instance. Fired PREPROCESS_MAX_PARALLELISM-wide on start. */
export function callWarmupFast(ctx: ActionCtx): Promise<{ warmed: boolean }> {
  return callWarmupFor(ctx, FAST_SERVICE(), "preprocessWarmupFast", WARMUP_FETCH_TIMEOUT_MS);
}

/**
 * Warm one HEAVY instance. Called only from `warmHeavyWorker`, which the heavy
 * workpool runs HEAVY_MAX_PARALLELISM-wide on batch start, on warm-on-intent and
 * on a batch's first escalation. Never fired beside the pool: a heavy warm-up
 * occupies an instance for its whole cold load, so it has to hold a pool slot
 * for that long or the pool over-dispatches (see WARMUP_HEAVY_FETCH_TIMEOUT_MS).
 */
export function callWarmupHeavy(ctx: ActionCtx): Promise<{ warmed: boolean }> {
  return callWarmupFor(
    ctx,
    HEAVY_SERVICE(),
    "preprocessWarmupHeavy",
    WARMUP_HEAVY_FETCH_TIMEOUT_MS,
  );
}
