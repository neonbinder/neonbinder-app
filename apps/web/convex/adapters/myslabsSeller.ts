/**
 * NEO-749 — the MySlabs SELLER client: the REST calls NB makes on a
 * collector's own MySlabs account to list their slabs (POST /slabs, GET and
 * PUT and DELETE /slabs/{id}) and read their own slabs (GET /my/slabs).
 *
 * Convex default runtime (fetch only, no "use node"), the `ebaySeller.ts`
 * pattern. Called from the listing drainer (`listingDrainMyslabs.ts`). Every
 * call is made for an explicit owner: the bearer token comes from
 * `credentials.getSiteTokenForUser` (site "myslabs"; the browser service holds
 * the API key in Secret Manager and does the client-credentials exchange,
 * Convex never sees either, and the contract version and fake-service checks
 * live in that path), and a 401 refreshes through
 * `credentials.refreshSiteTokenForUser` ONCE per session, then retries once.
 * A second 401 kills the session.
 *
 * Not configured (`lib/myslabsEnv.myslabsConfig()` null) or paused
 * (`NEONBINDER_PAUSED_PLATFORMS` names "myslabs"): no session opens and
 * MySlabs is never contacted.
 *
 * Every answer is narrowed here before anything else reads it. Failures carry
 * an NB-written sentence plus the HTTP status; the sentence is never MySlabs'
 * own text (which can echo the request). A refusal (a 4xx other than 401 and
 * 429) also carries `detail`, a short sanitised line from MySlabs' error body
 * (`myslabsErrorDetail`). The drain stores it on the card's sync problem and
 * the collector reads it after "MySlabs turned this one down. Reason:"
 * (NEO-762). Logs carry platform, operation, status, timing and that detail:
 * never a token or a request body we send; the detail is MySlabs' own reason
 * text, sanitised. A 429 names when to come back
 * (`retryAfterMs`, parsed by `lib/myslabsListing.myslabsThrottleWaitMs`); the
 * adapter does not retry it, the drain parks the owner until then.
 *
 * Shapes are from MySlabs' published API v2 OpenAPI document and the capture
 * of 2026-12-07 (price and shipping come back as JSON numbers; the lists are
 * bare arrays).
 */
import type { ActionCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { isPlatformPaused } from "../marketplacePause";
import { myslabsConfig, type MyslabsConfig } from "../lib/myslabsEnv";
import { actionBscIdTokenSource, resolveBscTarget } from "../lib/bscHttp";
import { signForFake } from "../lib/fakeMarketplace";
import { COPY_PHOTO_TOKEN_PLACEHOLDER, redactSensitive } from "../lib/redactMarketplaceText";
import { MYSLABS_PAGE_COUNT, myslabsThrottleWaitMs, myslabsValueToCents } from "../lib/myslabsListing";
import { readTrackingNumber } from "../lib/saleShipments";
import { readCappedText } from "./bscSeller";

/** The `credentials` site key for MySlabs. */
const SITE = "myslabs" as const;

export const MYSLABS_TIMEOUTS_MS = {
  read: 30_000,
  write: 60_000,
} as const;

export const MYSLABS_MAX_BYTES = {
  slab: 256 * 1024,
  /** A page of slabs, each with its description. */
  list: 8 * 1024 * 1024,
  /** A refusal body. */
  small: 64 * 1024,
} as const;

/** Pages a find-by-SKU scan reads at most (`MYSLABS_PAGE_COUNT` slabs each); beyond it the answer is unknown, never "absent". */
export const MYSLABS_MAX_SCAN_PAGES = 100;

export type MyslabsFailureKind =
  | "notConfigured"
  | "paused"
  | "no_token"
  | "signed_out"
  | "notSeller"
  | "throttled"
  | "timeout"
  | "network"
  | "http"
  | "bad_response";

export interface MyslabsFailure {
  kind: MyslabsFailureKind;
  httpStatus?: number;
  /** A 429's wait, ms (`kind: "throttled"` only). */
  retryAfterMs?: number;
  /** NB-written; safe for logs and the sync record. */
  message: string;
  /** MySlabs' own reason for a refusal, one sanitised line (`myslabsErrorDetail`). Stored on the card's sync problem and shown to the collector (NEO-762), so it stays sanitised and short. */
  detail?: string;
}

export type MyslabsResult<T> = { ok: true; value: T } | { ok: false; failure: MyslabsFailure };

export interface MyslabsSellerSession {
  ownerId: string;
  token: string;
  config: MyslabsConfig;
  reauthAttempted: boolean;
  dead: boolean;
  /** The session's one token refresh, once started (`reauthOnce`). */
  reauth?: Promise<boolean>;
}

type SessionCtx = Pick<ActionCtx, "runAction">;

const SIGNED_OUT = "MySlabs signed NeonBinder out. Add your MySlabs key again in Profile → Credentials → MySlabs.";
const NOT_SELLER =
  "Your MySlabs account isn't an approved seller yet. Ask MySlabs to approve it, then press Sync.";

/**
 * What a failure SAYS (NB copy; callers show it as it is, or put their own
 * sentence for the step in its place). The operation and status never go in
 * it: they go to the structured `myslabs_seller_error` log line.
 */
export const MYSLABS_SAYS = {
  timeout: "MySlabs took too long to answer. Try again in a bit.",
  network: "NeonBinder couldn't reach MySlabs. Try again in a bit.",
  busy: "MySlabs isn't answering right now. Try again in a bit.",
  refused: "MySlabs turned that one down. Try again in a bit.",
  unreadable: "MySlabs sent back something NeonBinder couldn't read. Try again in a bit.",
  throttled: "MySlabs asked NeonBinder to slow down. Listing picks up again by itself in a bit.",
} as const;

/**
 * A MySlabs failure in NB's words for the step that hit it. The adapter's own
 * sentences (signed out, not a seller, timeout, no network, not connected,
 * throttled) pass through; MySlabs saying no (a 4xx) gets `refused`, the
 * step's own sentence; MySlabs busy (5xx) or an answer NB couldn't read gets
 * `busy`.
 */
export function sayMyslabsFailure(failure: MyslabsFailure, refused: string, busy: string = MYSLABS_SAYS.busy): string {
  if (failure.kind === "bad_response") return busy;
  if (failure.kind !== "http") return failure.message;
  return (failure.httpStatus ?? 0) >= 500 ? busy : refused;
}

function failure(
  kind: MyslabsFailureKind,
  message: string,
  extra: { httpStatus?: number; retryAfterMs?: number; detail?: string | null } = {},
): MyslabsFailure {
  return {
    kind,
    message,
    ...(extra.detail ? { detail: extra.detail } : {}),
    ...(extra.httpStatus !== undefined ? { httpStatus: extra.httpStatus } : {}),
    ...(extra.retryAfterMs !== undefined ? { retryAfterMs: extra.retryAfterMs } : {}),
  };
}

function logCall(operation: string, startedAt: number, outcome: string, httpStatus?: number): void {
  console.log(
    JSON.stringify({
      msg: "myslabs_seller_call",
      platform: "myslabs",
      operation,
      outcome,
      ...(httpStatus !== undefined ? { httpStatus } : {}),
      durationMs: Date.now() - startedAt,
    }),
  );
}

function logFailure(operation: string, httpStatus: number, extra: { reason?: string; retryAfterMs?: number; detail?: string } = {}): void {
  console.log(JSON.stringify({ msg: "myslabs_seller_error", platform: "myslabs", operation, httpStatus, ...extra }));
}

const DETAIL_MAX = 200;
const DETAIL_MAX_FIELDS = 5;
const DETAIL_MAX_MESSAGES = 3;

const COPY_PHOTO_PATH_TOKEN = /\/copy-photo\/[0-9a-f]{32}(?=\/|$)/gi;

/**
 * Every URL cut to its origin and path: a field error can echo an image URL,
 * and a query can hold a signature. A copy-photo path carries a 32-hex
 * capability token, replaced by `<token>`.
 */
function trimUrls(v: string): string {
  return v.replace(/https?:\/\/[^\s"'<>)\]]+/gi, (m) => {
    try {
      const u = new URL(m);
      return `${u.origin}${u.pathname.replace(COPY_PHOTO_PATH_TOKEN, `/copy-photo/${COPY_PHOTO_TOKEN_PLACEHOLDER}`)}`;
    } catch {
      return m.split(/[?#]/)[0].replace(/\/\/[^/@]*@/, "//").replace(COPY_PHOTO_PATH_TOKEN, `/copy-photo/${COPY_PHOTO_TOKEN_PLACEHOLDER}`);
    }
  });
}

/**
 * One short line from a MySlabs error body, for the log: `{detail: "..."}`,
 * `{error: "..."}`, or Django REST framework's field errors
 * (`{allow_offer: ["minimum_offer is required ..."]}` reads
 * `allow_offer: minimum_offer is required ...`). URLs are cut to origin and
 * path, anything outside printable ASCII becomes `?`, the shared redaction
 * floor takes out emails, long runs, digit runs and tokens, and the line is at
 * most 200 characters. Null for any other body.
 */
export function myslabsErrorDetail(body: unknown): string | null {
  if (!isRecord(body)) return null;
  let line: string | null = null;
  if (typeof body.detail === "string") line = body.detail;
  else if (typeof body.error === "string") line = body.error;
  else {
    const parts: string[] = [];
    for (const [field, value] of Object.entries(body)) {
      if (parts.length >= DETAIL_MAX_FIELDS) break;
      if (!Array.isArray(value)) continue;
      const messages = value.filter((m): m is string => typeof m === "string").slice(0, DETAIL_MAX_MESSAGES);
      if (messages.length > 0) parts.push(`${field}: ${messages.join(" ")}`);
    }
    if (parts.length > 0) line = parts.join("; ");
  }
  if (line === null) return null;
  // The floor both marketplaces share (`lib/redactMarketplaceText`): emails, long runs, digit runs, 32-hex tokens, scheme-less copy-photo paths.
  const clean = redactSensitive(trimUrls(line).replace(/[^\x20-\x7e]/g, "?")).slice(0, DETAIL_MAX).trim();
  return clean === "" ? null : clean;
}

function isAbort(err: unknown): boolean {
  return err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Opens a session for `ownerId`, or says why it cannot. Reads the token once. */
export async function openMyslabsSellerSession(
  ctx: SessionCtx,
  ownerId: string,
): Promise<MyslabsResult<MyslabsSellerSession>> {
  const config = myslabsConfig();
  if (!config) return { ok: false, failure: failure("notConfigured", "MySlabs isn't hooked up on this NeonBinder yet.") };
  if (isPlatformPaused(SITE)) return { ok: false, failure: failure("paused", "MySlabs is paused on NeonBinder right now.") };
  const startedAt = Date.now();
  let token: { token: string } | null = null;
  try {
    token = await ctx.runAction(internal.credentials.getSiteTokenForUser, { site: SITE, userId: ownerId });
  } catch {
    token = null;
  }
  logCall("token", startedAt, token ? "ok" : "no_token");
  if (!token) {
    return {
      ok: false,
      failure: failure("no_token", "NeonBinder couldn't reach your MySlabs account. Add your MySlabs key again in Profile → Credentials → MySlabs."),
    };
  }
  return { ok: true, value: { ownerId, token: token.token, config, reauthAttempted: false, dead: false } };
}

interface SendOptions {
  operation: string;
  method: "GET" | "POST" | "PUT" | "DELETE";
  /** API path from the API base, e.g. `/slabs/12`. */
  path: string;
  query?: Record<string, string>;
  json?: unknown;
  timeoutMs: number;
  maxBytes: number;
}

interface SendValue {
  status: number;
  body: unknown;
}

function headersFor(session: MyslabsSellerSession, opts: SendOptions): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${session.token}`,
    Accept: "application/json",
  };
  if (opts.json !== undefined) headers["Content-Type"] = "application/json";
  return headers;
}

/**
 * The session's single token refresh. The first caller starts it; a caller
 * arriving while it runs, or after, gets the same answer. A session opened
 * with `reauthAttempted` already true never refreshes. True when the session
 * now holds a fresh token.
 */
async function reauthOnce(ctx: SessionCtx, session: MyslabsSellerSession): Promise<boolean> {
  if (!session.reauth) {
    if (session.reauthAttempted) return false;
    session.reauthAttempted = true;
    session.reauth = (async () => {
      const startedAt = Date.now();
      let next: { token: string } | null = null;
      try {
        const r = await ctx.runAction(internal.credentials.refreshSiteTokenForUser, { site: SITE, userId: session.ownerId });
        if (r.refreshed) {
          next = await ctx.runAction(internal.credentials.getSiteTokenForUser, { site: SITE, userId: session.ownerId });
        }
      } catch {
        next = null;
      }
      logCall("reauth", startedAt, next ? "ok" : "failed");
      if (!next) return false;
      session.token = next.token;
      return true;
    })();
  }
  return await session.reauth;
}

/**
 * Fake mode only: `init` signed for the fake (caller key, ID token in both
 * headers, no redirect), as the eBay seller client does. The target is read
 * again here and must still be the fake. Throws when it is not or no token can
 * be had: `send` turns a throw into a `network` failure, nothing is sent.
 */
async function fakeInitFor(ctx: SessionCtx, init: RequestInit): Promise<RequestInit> {
  const target = resolveBscTarget(process.env);
  if (target.mode !== "fake") throw new Error("fake MySlabs target unavailable");
  return await signForFake(
    target,
    init,
    actionBscIdTokenSource(() => ctx.runAction(internal.fakeBsc.idToken, {})),
  );
}

/**
 * One request with the session's token: a 401 refreshes once per session and
 * retries once; a second 401 kills the session. A 429 is `throttled` with the
 * wait MySlabs named. Any other non-2xx fails `http` with its status. Returns
 * the parsed JSON (null for an empty body) with the status.
 */
async function send(ctx: SessionCtx, session: MyslabsSellerSession, opts: SendOptions): Promise<MyslabsResult<SendValue>> {
  if (session.dead) return { ok: false, failure: failure("signed_out", SIGNED_OUT, { httpStatus: 401 }) };
  const qs = opts.query ? `?${new URLSearchParams(opts.query).toString()}` : "";
  const url = `${session.config.apiBase}${opts.path}${qs}`;
  const attempt = async (): Promise<Response | MyslabsFailure> => {
    const startedAt = Date.now();
    try {
      const init: RequestInit = {
        method: opts.method,
        headers: headersFor(session, opts),
        ...(opts.json !== undefined ? { body: JSON.stringify(opts.json) } : {}),
        // The bearer token goes to MySlabs' API host and nowhere else.
        redirect: "error",
        signal: AbortSignal.timeout(opts.timeoutMs),
      };
      const res = await fetch(url, session.config.environment === "fake" ? await fakeInitFor(ctx, init) : init);
      logCall(opts.operation, startedAt, res.ok ? "ok" : "http_error", res.status);
      return res;
    } catch (err) {
      const kind = isAbort(err) ? "timeout" : "network";
      logCall(opts.operation, startedAt, kind);
      return failure(kind, kind === "timeout" ? MYSLABS_SAYS.timeout : MYSLABS_SAYS.network);
    }
  };

  const sentWith = session.token;
  let res = await attempt();
  if (!(res instanceof Response)) return { ok: false, failure: res };
  if (res.status === 401) {
    await res.text().catch(() => "");
    // Already replaced by a concurrent call's refresh: retry with it. Otherwise
    // refresh (or wait on the one already running); a refresh that gives back
    // the token that was just refused is no refresh.
    const fresh = session.token !== sentWith || ((await reauthOnce(ctx, session)) && session.token !== sentWith);
    if (session.dead || !fresh) {
      session.dead = true;
      return { ok: false, failure: failure("signed_out", SIGNED_OUT, { httpStatus: 401 }) };
    }
    res = await attempt();
    if (!(res instanceof Response)) return { ok: false, failure: res };
    if (res.status === 401) {
      await res.text().catch(() => "");
      session.dead = true;
      return { ok: false, failure: failure("signed_out", SIGNED_OUT, { httpStatus: 401 }) };
    }
  }

  let text: string | null;
  try {
    text = await readCappedText(res, res.ok ? opts.maxBytes : MYSLABS_MAX_BYTES.small);
  } catch (err) {
    const timedOut = isAbort(err);
    logFailure(opts.operation, res.status, { reason: timedOut ? "body_timeout" : "body_unreadable" });
    return {
      ok: false,
      failure: failure(timedOut ? "timeout" : "bad_response", timedOut ? MYSLABS_SAYS.timeout : MYSLABS_SAYS.unreadable, {
        httpStatus: res.status,
      }),
    };
  }
  let body: unknown = null;
  if (text !== null && text.trim() !== "") {
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      body = undefined;
    }
  }
  if (res.status === 429) {
    const retryAfterMs = myslabsThrottleWaitMs(body);
    logFailure(opts.operation, 429, { retryAfterMs });
    return { ok: false, failure: failure("throttled", MYSLABS_SAYS.throttled, { httpStatus: 429, retryAfterMs }) };
  }
  if (!res.ok) {
    const detail = res.status < 500 ? myslabsErrorDetail(body) : null;
    logFailure(opts.operation, res.status, detail ? { detail } : {});
    const refused = res.status >= 500 ? MYSLABS_SAYS.busy : MYSLABS_SAYS.refused;
    return { ok: false, failure: failure("http", refused, { httpStatus: res.status, detail }) };
  }
  if (text === null) {
    logFailure(opts.operation, res.status, { reason: "body_too_large" });
    return { ok: false, failure: failure("bad_response", MYSLABS_SAYS.unreadable, { httpStatus: res.status }) };
  }
  if (body === undefined) {
    logFailure(opts.operation, res.status, { reason: "body_not_json" });
    return { ok: false, failure: failure("bad_response", MYSLABS_SAYS.unreadable, { httpStatus: res.status }) };
  }
  return { ok: true, value: { status: res.status, body } };
}

/** A 403 on a write or a read is MySlabs saying this account may not sell (the spec's 403 is "Must have a seller account"). */
function asSeller<T>(r: MyslabsResult<T>): MyslabsResult<T> {
  if (!r.ok && r.failure.kind === "http" && r.failure.httpStatus === 403) {
    return { ok: false, failure: failure("notSeller", NOT_SELLER, { httpStatus: 403 }) };
  }
  return r;
}

// ── Narrowed answers ────────────────────────────────────────────────────────

/** MySlabs slab ids are decimal integers; anything else never reaches a URL. */
const SLAB_ID = /^[0-9]{1,20}$/;

export function isMyslabsSlabId(value: string): boolean {
  return SLAB_ID.test(value);
}

/**
 * The few fields of a slab NB reads. Never the buyer, and of the payment only
 * `tracking_number` (NEO-810): not the buyer, the address, the invoice or the
 * amounts.
 */
export interface MyslabsSlab {
  /** Decimal text. */
  id: string;
  externalId: string | null;
  /** The slab's own title (a label for a sale NB did not list; never decides NB behaviour). */
  title: string | null;
  forSale: boolean;
  sold: boolean;
  /** The human label ("Buy It Now", "Payment Pending", "Sold BIN"…). Never decides NB behaviour. */
  status: string | null;
  /** Set once a payment completes. */
  soldDate: string | null;
  priceCents: number | null;
  shippingCents: number | null;
  allowOffer: boolean | null;
  /**
   * NEO-810 — `payment.tracking_number`, only when it is 8-40 letters and
   * digits (else absent). MySlabs names no carrier and no shipped date.
   */
  trackingNumber?: string;
}

function idText(value: unknown): string | null {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value === "string" && SLAB_ID.test(value)) return value;
  return null;
}

/** Narrows one slab object (an answer of POST/GET/PUT, or a list entry); null when it has no readable id. */
export function readMyslabsSlab(raw: unknown): MyslabsSlab | null {
  if (!isRecord(raw)) return null;
  const id = idText(raw.id);
  if (id === null) return null;
  const trackingNumber = isRecord(raw.payment) ? readTrackingNumber(raw.payment.tracking_number) : null;
  return {
    id,
    externalId: typeof raw.external_id === "string" && raw.external_id.length > 0 ? raw.external_id.slice(0, 255) : null,
    title: typeof raw.title === "string" && raw.title.trim().length > 0 ? raw.title.slice(0, 200) : null,
    forSale: raw.for_sale === true,
    sold: raw.sold === true,
    status: typeof raw.status === "string" ? raw.status.slice(0, 64) : null,
    soldDate: typeof raw.sold_date === "string" && raw.sold_date.length > 0 ? raw.sold_date.slice(0, 64) : null,
    priceCents: myslabsValueToCents(raw.price),
    shippingCents: myslabsValueToCents(raw.shipping_cost),
    allowOffer: typeof raw.allow_offer === "boolean" ? raw.allow_offer : null,
    ...(trackingNumber !== null ? { trackingNumber } : {}),
  };
}

/** Narrows a list answer (a bare array; capped, unreadable entries skipped). Null when it is not an array. */
export function readMyslabsSlabList(body: unknown): MyslabsSlab[] | null {
  if (!Array.isArray(body)) return null;
  const out: MyslabsSlab[] = [];
  for (const entry of body.slice(0, 1000)) {
    const slab = readMyslabsSlab(entry);
    if (slab) out.push(slab);
  }
  return out;
}

// ── Calls ───────────────────────────────────────────────────────────────────

const badId = (): MyslabsFailure => failure("bad_response", MYSLABS_SAYS.unreadable);

/** `POST /slabs` with the full body → the slab MySlabs made (201). */
export async function createSlab(
  ctx: SessionCtx,
  session: MyslabsSellerSession,
  body: Record<string, unknown>,
): Promise<MyslabsResult<MyslabsSlab>> {
  const r = asSeller(
    await send(ctx, session, {
      operation: "createSlab",
      method: "POST",
      path: "/slabs",
      json: body,
      timeoutMs: MYSLABS_TIMEOUTS_MS.write,
      maxBytes: MYSLABS_MAX_BYTES.slab,
    }),
  );
  if (!r.ok) return r;
  const slab = readMyslabsSlab(r.value.body);
  return slab ? { ok: true, value: slab } : { ok: false, failure: failure("bad_response", MYSLABS_SAYS.unreadable, { httpStatus: r.value.status }) };
}

/** `GET /slabs/{id}` → the slab, or null when MySlabs has no such slab (404). */
export async function getSlab(
  ctx: SessionCtx,
  session: MyslabsSellerSession,
  slabId: string,
): Promise<MyslabsResult<MyslabsSlab | null>> {
  if (!isMyslabsSlabId(slabId)) return { ok: false, failure: badId() };
  const r = asSeller(
    await send(ctx, session, {
      operation: "getSlab",
      method: "GET",
      path: `/slabs/${slabId}`,
      timeoutMs: MYSLABS_TIMEOUTS_MS.read,
      maxBytes: MYSLABS_MAX_BYTES.slab,
    }),
  );
  if (!r.ok) return r.failure.kind === "http" && r.failure.httpStatus === 404 ? { ok: true, value: null } : r;
  const slab = readMyslabsSlab(r.value.body);
  return slab ? { ok: true, value: slab } : { ok: false, failure: failure("bad_response", MYSLABS_SAYS.unreadable, { httpStatus: r.value.status }) };
}

/** `PUT /slabs/{id}` with the FULL body (a patch is not accepted) → the updated slab. */
export async function updateSlab(
  ctx: SessionCtx,
  session: MyslabsSellerSession,
  slabId: string,
  body: Record<string, unknown>,
): Promise<MyslabsResult<MyslabsSlab>> {
  if (!isMyslabsSlabId(slabId)) return { ok: false, failure: badId() };
  // No `asSeller`: a 403 on a PUT may be a slab that is sold or being paid for, so it stays that card's refusal.
  const r = await send(ctx, session, {
    operation: "updateSlab",
    method: "PUT",
    path: `/slabs/${slabId}`,
    json: body,
    timeoutMs: MYSLABS_TIMEOUTS_MS.write,
    maxBytes: MYSLABS_MAX_BYTES.slab,
  });
  if (!r.ok) return r;
  const slab = readMyslabsSlab(r.value.body);
  return slab ? { ok: true, value: slab } : { ok: false, failure: failure("bad_response", MYSLABS_SAYS.unreadable, { httpStatus: r.value.status }) };
}

/**
 * `DELETE /slabs/{id}?reject_pending_offers=true`: no open offer outlives the
 * listing. `alreadyGone` is a 404 (MySlabs no longer has it, which is what the
 * caller wanted). A 403 is MySlabs saying the slab is sold or in the payment
 * flow ("Cannot delete a sold slab" / "being paid for"): it comes back as an
 * `http` failure with `httpStatus: 403`, never as `notSeller`, so the caller
 * can leave the slab to the sale path.
 */
export async function deleteSlab(
  ctx: SessionCtx,
  session: MyslabsSellerSession,
  slabId: string,
): Promise<MyslabsResult<{ alreadyGone: boolean }>> {
  if (!isMyslabsSlabId(slabId)) return { ok: false, failure: badId() };
  const r = await send(ctx, session, {
    operation: "deleteSlab",
    method: "DELETE",
    path: `/slabs/${slabId}`,
    query: { reject_pending_offers: "true" },
    timeoutMs: MYSLABS_TIMEOUTS_MS.write,
    maxBytes: MYSLABS_MAX_BYTES.small,
  });
  if (r.ok) return { ok: true, value: { alreadyGone: false } };
  if (r.failure.kind === "http" && r.failure.httpStatus === 404) return { ok: true, value: { alreadyGone: true } };
  return r;
}

export interface MyslabsListQuery {
  status: "for-sale" | "sold";
  page: number;
  pageCount?: number;
  query?: string;
  /** One of the API's sort words; the for-sale list defaults to oldest first, and the sold list takes `completion_date_*` (or price). */
  sort?: "created_date_asc" | "completion_date_asc" | "completion_date_desc";
}

/** `GET /my/slabs` one page (a bare array), oldest first so paging stays stable while slabs are added. */
export async function listMySlabsPage(
  ctx: SessionCtx,
  session: MyslabsSellerSession,
  q: MyslabsListQuery,
): Promise<MyslabsResult<MyslabsSlab[]>> {
  const r = asSeller(
    await send(ctx, session, {
      operation: "listMySlabs",
      method: "GET",
      path: "/my/slabs",
      query: {
        status: q.status,
        sort: q.sort ?? (q.status === "sold" ? "completion_date_asc" : "created_date_asc"),
        page: String(q.page),
        page_count: String(q.pageCount ?? MYSLABS_PAGE_COUNT),
        ...(q.query !== undefined ? { query: q.query } : {}),
      },
      timeoutMs: MYSLABS_TIMEOUTS_MS.read,
      maxBytes: MYSLABS_MAX_BYTES.list,
    }),
  );
  if (!r.ok) {
    // A page past the last one may answer 404 (a Django paginator's "Invalid page"): the end of the list, not a failure.
    if (q.page > 1 && r.failure.kind === "http" && r.failure.httpStatus === 404) return { ok: true, value: [] };
    return r;
  }
  const list = readMyslabsSlabList(r.value.body);
  return list ? { ok: true, value: list } : { ok: false, failure: failure("bad_response", MYSLABS_SAYS.unreadable, { httpStatus: r.value.status }) };
}

/**
 * What `findSlabByExternalId` knows. `unconfirmed` is for the for-sale list only:
 * a list that came back empty while NB has a slab on the account that is, or may
 * be, live (a live link, or one still posting) cannot be trusted (NEO-774 saw `[]` for live slabs; NEO-819: MySlabs said that was the
 * account's vacation mode, and with it off the list returns every live slab).
 * Any other for-sale list read to its end is the answer: without the SKU it is
 * `absent`.
 */
export type MyslabsSlabLookup =
  | { kind: "found"; slab: MyslabsSlab }
  | { kind: "absent" }
  | { kind: "unconfirmed" };

export interface MyslabsLookupOptions {
  /**
   * Asked only when the for-sale list answered empty on page 1: whether NB has
   * a slab on this owner's account that is, or may be, live (a live MySlabs link
   * with a slab id, or one still `posting`). If it does, the empty list is
   * unreliable and the lookup is `unconfirmed`. When omitted the empty list is
   * not trusted either (fail closed).
   */
  nbHoldsLiveSlabs?: () => Promise<boolean>;
}

/**
 * The crash-safe look before a re-POST: the owner's slab whose `external_id`
 * is `sku` on one list (`for-sale`, or NEO-749 B3 `sold`: a slab that sold in
 * the crash window is no longer on the for-sale list).
 * Asks MySlabs' own search for the SKU first (whether it searches
 * `external_id` is unconfirmed; a hit is used, a miss proves nothing), then
 * reads the list page by page.
 *
 * - A hit is `found`.
 * - A list read to its end without one is `absent`, except a for-sale list
 *   whose page 1 was empty while NB has a slab for the owner that is, or may
 *   be, live: that is `unconfirmed` (see `MyslabsSlabLookup`). The hint's
 *   answer never enters that decision; only the page scan's page 1 does.
 * - A scan that cannot finish (a failure, or more than `MYSLABS_MAX_SCAN_PAGES`
 *   pages) is a failure: "absent" is never guessed.
 */
export async function findSlabByExternalId(
  ctx: SessionCtx,
  session: MyslabsSellerSession,
  sku: string,
  status: "for-sale" | "sold" = "for-sale",
  options: MyslabsLookupOptions = {},
): Promise<MyslabsResult<MyslabsSlabLookup>> {
  const hinted = await listMySlabsPage(ctx, session, { status, page: 1, query: sku });
  if (!hinted.ok) return hinted;
  const hit = hinted.value.find((s) => s.externalId === sku);
  if (hit) return { ok: true, value: { kind: "found", slab: hit } };
  for (let page = 1; page <= MYSLABS_MAX_SCAN_PAGES; page += 1) {
    const r = await listMySlabsPage(ctx, session, { status, page });
    if (!r.ok) return r;
    const found = r.value.find((s) => s.externalId === sku);
    if (found) return { ok: true, value: { kind: "found", slab: found } };
    if (r.value.length < MYSLABS_PAGE_COUNT) {
      if (status === "for-sale" && page === 1 && r.value.length === 0) {
        const holds = options.nbHoldsLiveSlabs ? await options.nbHoldsLiveSlabs() : true;
        if (holds) return { ok: true, value: { kind: "unconfirmed" } };
      }
      return { ok: true, value: { kind: "absent" } };
    }
  }
  return { ok: false, failure: failure("bad_response", MYSLABS_SAYS.unreadable) };
}
