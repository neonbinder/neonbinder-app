/**
 * `ebay-notice check` and `ebay-notice setup` (NEO-1118, CONTRACT.md
 * "Recorder: eBay order notices"): what eBay's Notification API answers this
 * app and seller for the ORDER_CONFIRMATION topic, and the one-time setup of
 * the app's alert email and destination.
 *
 * `check` reads only, except with `--probe-subscribe`: one POST subscription,
 * DISABLED, to a destination id that does not exist, which should create
 * nothing. If it does create one, it is deleted at once. A subscription that
 * was there before the probe is never deleted by the id eBay's answer names,
 * and the POST is not sent while the topic has a subscription of its own.
 *
 * `setup` never updates or deletes a destination or a config that exists.
 *
 * Nothing printed here is a token, a secret, an email, the verification token
 * or a user id: only statuses, eBay error ids and the few named fields below,
 * each passed through `safe()`.
 */
import { EBAY_ORDER_NOTICE_SCHEMA_VERSION, EBAY_ORDER_TOPIC_ID } from "../src/ebay/notifications";
import { endpointName, REFUSED } from "../src/ebay/sample";
import type { EbayOp } from "../src/ebay/paths";
import { shapeOf } from "../src/shape";
import { EbayStop, errorIdsOf, type EbayApi, type EbayCall, type EbayResponse } from "./ebay-api";
import { CLEANUP_TRIES, GUARDED_SIGNALS, holdStdioErrors, type CaptureSink, type StoredCapture } from "./ebay-capture";

const BASE = "/commerce/notification/v1";
/** Not a destination any app holds: the probe must have nothing to deliver to. */
export const PROBE_DESTINATION_ID = "nbprobe-no-such-destination";
export const PROBE_FLAG = "--probe-subscribe";
/** Typed back on the terminal before the probe writes to production. */
export const PROBE_CONFIRM_WORD = EBAY_ORDER_TOPIC_ID;
export const DESTINATION_NAME = "neonbinder-order-notices";
/** The destination's verification token comes from this variable, never a flag. */
export const VERIFICATION_TOKEN_VAR = "EBAY_ORDER_NOTICE_VERIFICATION_TOKEN";

const label = (method: string, path: string) => `${method} commerce/notification/v1/${path}`;

const N = {
  topic: { label: label("GET", `topic/${EBAY_ORDER_TOPIC_ID}`), method: "GET", host: "api", path: `${BASE}/topic/${EBAY_ORDER_TOPIC_ID}`, token: "app" } as EbayCall,
  config: { label: label("GET", "config"), method: "GET", host: "api", path: `${BASE}/config`, token: "app" } as EbayCall,
  putConfig: (alertEmail: string): EbayCall => ({ label: label("PUT", "config"), method: "PUT", host: "api", path: `${BASE}/config`, json: { alertEmail }, token: "app" }),
  destinations: { label: label("GET", "destination"), method: "GET", host: "api", path: `${BASE}/destination`, query: { limit: "100" }, token: "app" } as EbayCall,
  createDestination: (endpoint: string, verificationToken: string): EbayCall => ({
    label: label("POST", "destination"),
    method: "POST",
    host: "api",
    path: `${BASE}/destination`,
    json: { name: DESTINATION_NAME, status: "ENABLED", deliveryConfig: { endpoint, verificationToken } },
    token: "app",
  }),
  subscriptions: { label: label("GET", "subscription"), method: "GET", host: "api", path: `${BASE}/subscription`, query: { limit: "100" }, token: "user" } as EbayCall,
  probe: (schemaVersion: string): EbayCall => ({
    label: label("POST", "subscription"),
    method: "POST",
    host: "api",
    path: `${BASE}/subscription`,
    json: { topicId: EBAY_ORDER_TOPIC_ID, destinationId: PROBE_DESTINATION_ID, status: "DISABLED", payload: { deliveryProtocol: "HTTPS", format: "JSON", schemaVersion } },
    token: "user",
  }),
  deleteSubscription: (id: string): EbayCall => ({ label: label("DELETE", "subscription/<id>"), method: "DELETE", host: "api", path: `${BASE}/subscription/${encodeURIComponent(id)}`, token: "user" }),
};

// ── Reading eBay's answers ─────────────────────────────────────────────────

/** An eBay id that goes into a path. "." and ".." would address another resource. */
const ID_RE = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,128}$/;
const idOf = (v: unknown): string | null => (typeof v === "string" && ID_RE.test(v) ? v : null);
const ok2xx = (s: number) => s >= 200 && s < 300;
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const list = (v: unknown): Array<Record<string, unknown>> => (Array.isArray(v) ? v.map(obj) : []);
/** A list answer that can be relied on. A 2xx with no JSON object is not an empty list: it says nothing. */
const readable = (r: EbayResponse): boolean => ok2xx(r.status) && !!r.body && typeof r.body === "object" && !Array.isArray(r.body);

/** A short code, scope URL or path as eBay sent it; anything else (an email has an `@`) is not shown. */
function safe(v: unknown): string {
  if (v === undefined || v === null) return "(none)";
  return typeof v === "string" && /^[A-Za-z0-9_.:/-]{1,200}$/.test(v) ? v : "(not shown)";
}

/** A path segment this long may be a key or a token, so it is not shown. */
const HIDDEN_SEGMENT_LENGTH = 20;

/** The path of a destination's endpoint. The host names a deployment, so it is never shown. */
export function endpointPath(endpoint: unknown): string {
  if (typeof endpoint !== "string") return "(none)";
  try {
    const path = safe(new URL(endpoint).pathname);
    if (path === "(not shown)") return path;
    return path.split("/").map((s) => (s.length >= HIDDEN_SEGMENT_LENGTH ? "<hidden>" : s)).join("/");
  } catch {
    return "(not shown)";
  }
}

/** An endpoint in the one form compared and sent, or null when it is not a URL. */
function normalEndpoint(v: unknown): string | null {
  if (typeof v !== "string") return null;
  try {
    return new URL(v).href;
  } catch {
    return null;
  }
}

const idsText = (r: EbayResponse): string => {
  const ids = errorIdsOf(r.body);
  return ids.length ? `, errorIds ${ids.join(",")}` : "";
};
const answerLine = (call: EbayCall, r: EbayResponse) => `${call.label} (${call.token} token): HTTP ${r.status}${idsText(r)}`;

function stoppedLines(api: EbayApi, err: unknown): string[] {
  if (!(err instanceof EbayStop)) return [`stopped: ${err instanceof Error ? err.message : "error"}`];
  const lines = [`stopped: ${err.message}`];
  // A token refusal is RFC 6749's `{error}`, not eBay's `errors[]`.
  if (err.reason === "token_refused") lines.push(`  OAuth error: ${safe(obj(api.lastGrant?.body).error)}`);
  return lines;
}

// ── check ──────────────────────────────────────────────────────────────────

/** The plan `ebay-notice check` prints before anything is sent. */
export function noticeCheckPlan(probe: boolean): string[] {
  const lines = [
    "token refresh grant (no scope parameter)",
    "token client credentials grant",
    `GET commerce/notification/v1/topic/${EBAY_ORDER_TOPIC_ID} (app token)`,
    "GET commerce/notification/v1/config (app token)",
    "GET commerce/notification/v1/destination (app token)",
    "GET commerce/notification/v1/subscription (user token)",
  ];
  if (probe) {
    lines.push(`POST commerce/notification/v1/subscription (user token; DISABLED, destination id ${PROBE_DESTINATION_ID}, which does not exist: it should create nothing, and is deleted at once if it does; not sent if the list above shows a subscription for this topic elsewhere or has more pages)`);
  }
  return lines;
}

export interface NoticeCheckDeps {
  api: EbayApi;
  /** Where the shapes go (`--fake`), or null to print only. */
  sink: CaptureSink | null;
  probe: boolean;
  report: (line: string) => void;
  /** Ends the process on a second stop signal during the probe. Default: `process.exit`. */
  exit?: (code: number) => void;
}

export interface NoticeCheckOutcome {
  ok: boolean;
  stored: number;
}

function describeTopic(r: EbayResponse, report: (l: string) => void): string {
  let schema = EBAY_ORDER_NOTICE_SCHEMA_VERSION;
  if (r.status !== 200) {
    report("  means: eBay did not describe the topic to this app; see the error ids");
    return schema;
  }
  const t = obj(r.body);
  const payloads = list(t.supportedPayloads);
  report(`  status ${safe(t.status)}, scope ${safe(t.scope)}, context ${safe(t.context)}`);
  const scopes = Array.isArray(t.authorizationScopes) ? t.authorizationScopes.map(safe) : [];
  report(`  authorization scopes: ${scopes.length ? scopes.join(" ") : "(none listed)"}`);
  report(`  schema versions: ${payloads.length ? payloads.map((p) => `${safe(p.schemaVersion)}${p.deprecated === true ? " (deprecated)" : ""}`).join(", ") : "(none listed)"}`);
  report("  means: the app can see the topic; subscribing needs one of the scopes above");
  const current = payloads.find((p) => p.deprecated !== true && typeof p.schemaVersion === "string" && /^\d{1,3}(\.\d{1,3})?$/.test(p.schemaVersion));
  if (current) schema = current.schemaVersion as string;
  return schema;
}

function describeConfig(r: EbayResponse, report: (l: string) => void): void {
  if (r.status === 200) report("  means: an alert email is configured (not shown); setup will leave it");
  else if (r.status === 404) report("  means: no notification config yet; setup would create it");
  else report("  means: unexpected answer; see the error ids");
}

function describeDestinations(r: EbayResponse, report: (l: string) => void): void {
  if (!ok2xx(r.status)) {
    report("  means: the destinations could not be read; see the error ids");
    return;
  }
  const all = list(obj(r.body).destinations);
  report(`  count: ${all.length}${obj(r.body).next ? " (first page; there are more)" : ""}`);
  for (const d of all) report(`  status ${safe(d.status)}, endpoint path ${endpointPath(obj(d.deliveryConfig).endpoint)}`);
}

function describeSubscriptions(r: EbayResponse, report: (l: string) => void): void {
  if (r.status === 403) {
    report("  means: this user token may not read subscriptions: the consent lacks a notification subscription scope");
    return;
  }
  if (!ok2xx(r.status)) {
    report("  means: the subscriptions could not be read; see the error ids");
    return;
  }
  const all = list(obj(r.body).subscriptions);
  report(`  count: ${all.length}${obj(r.body).next ? " (first page; there are more)" : ""}`);
  for (const s of all) report(`  topic ${safe(s.topicId)}, status ${safe(s.status)}, schema version ${safe(obj(s.payload).schemaVersion)}`);
  report("  means: the user token can read subscriptions");
}

function probeMeaning(r: EbayResponse): string {
  const ids = errorIdsOf(r.body);
  if (ok2xx(r.status)) return "eBay CREATED a subscription to a destination that does not exist, which was not expected";
  if (r.status === 403 || ids.includes(195011)) return "not authorized: the seller's consent needs a notification subscription scope (or the app may not use this topic)";
  if (ids.includes(195007) || ids.includes(195015)) return "eBay refused the made-up destination, so the scopes consented today are enough to get that far";
  if (r.status === 409 || ids.includes(195012)) return "a subscription for this topic already exists on this seller";
  return "not one of the expected answers; read the error ids";
}

interface Removal {
  /** No subscription points at the probe's destination any more. */
  gone: boolean;
  deleted: number;
}

/**
 * Deletes every subscription pointing at the probe's destination id (and the
 * one the POST named, when the caller knows it is new), at most `CLEANUP_TRIES`
 * rounds, checked by reading the list again. A list with more pages never
 * shows that nothing is left. Nothing else is ever touched.
 */
async function removeProbeSubscriptions(api: EbayApi, createdId: string | null, report: (l: string) => void, captures: StoredCapture[]): Promise<Removal> {
  let deleted = 0;
  const remove = async (id: string): Promise<boolean> => {
    const d = await api.attempt(N.deleteSubscription(id));
    if (!ok2xx(d.status)) {
      report(`  ${answerLine(N.deleteSubscription(id), d)}`);
      return false;
    }
    if (deleted === 0) captures.push({ endpoint: endpointName("deleteSubscription"), status: d.status, shape: d.body === null ? {} : shapeOf(d.body) });
    deleted += 1;
    return true;
  };
  let directOk = false;
  if (createdId) directOk = await remove(createdId).catch(() => false);
  for (let i = 1; i <= CLEANUP_TRIES; i++) {
    try {
      const r = await api.attempt(N.subscriptions);
      if (!readable(r)) {
        report(`  ${answerLine(N.subscriptions, r)}`);
        if (directOk) return { gone: true, deleted };
        continue;
      }
      const left = list(obj(r.body).subscriptions).filter((s) => s.destinationId === PROBE_DESTINATION_ID);
      if (left.length === 0) {
        if (!obj(r.body).next) return { gone: true, deleted };
        report("  the subscription list has more pages: it does not show that no probe subscription is left");
        return { gone: false, deleted };
      }
      for (const s of left) {
        const id = idOf(s.subscriptionId);
        if (id) await remove(id);
      }
    } catch (err) {
      report(`  cleanup failed: ${err instanceof EbayStop ? err.reason : "error"} (try ${i} of ${CLEANUP_TRIES})`);
    }
  }
  return { gone: false, deleted };
}

/** Why the list read before the probe forbids the POST, or null. */
function probeBlocker(before: EbayResponse): string | null {
  if (!readable(before)) return null;
  const others = list(obj(before.body).subscriptions).some((s) => s.topicId === EBAY_ORDER_TOPIC_ID && s.destinationId !== PROBE_DESTINATION_ID);
  if (others) return `this seller already has an ${EBAY_ORDER_TOPIC_ID} subscription to another destination`;
  return obj(before.body).next ? "the subscription list has more pages, so it cannot be checked" : null;
}

/**
 * The one write of `check`. `before` is the subscription list as read before
 * it. Answers false when a probe subscription may be left on eBay.
 */
async function probe(deps: NoticeCheckDeps, schemaVersion: string, before: EbayResponse, captures: StoredCapture[]): Promise<boolean> {
  const { api, report } = deps;
  const blocker = probeBlocker(before);
  if (blocker) {
    report(`probe not sent: ${blocker}`);
    return true;
  }
  // Null when the list could not be read: then no id from eBay's answer is trusted.
  const preIds = readable(before) ? new Set(list(obj(before.body).subscriptions).map((s) => s.subscriptionId)) : null;
  const exit = deps.exit ?? ((code: number) => process.exit(code));
  // As in the production capture: the first stop signal must not skip the delete.
  let signals = 0;
  const onSignal = (): void => {
    signals += 1;
    if (signals === 1) {
      report("interrupt ignored: making sure nothing was left on eBay first; interrupt again to stop now");
      return;
    }
    report(`stopped: a probe subscription may be left; run this again with ${PROBE_FLAG} to remove it`);
    exit(130);
  };
  const releaseStdio = holdStdioErrors();
  for (const s of GUARDED_SIGNALS) process.on(s, onSignal);
  try {
    const call = N.probe(schemaVersion);
    let r: EbayResponse | null = null;
    try {
      r = await api.attempt(call);
    } catch (err) {
      report(`${call.label}: no answer (${err instanceof EbayStop ? err.reason : "error"}); checking whether it created anything`);
    }
    if (r) {
      report(answerLine(call, r));
      report(`  means: ${probeMeaning(r)}`);
      const keep = (variant?: string) => captures.push({ endpoint: endpointName("createSubscription", variant), status: r!.status, shape: r!.body === null ? {} : shapeOf(r!.body) });
      if (ok2xx(r.status)) keep();
      else if ([400, 403, 409].includes(r.status)) keep(REFUSED);
      // A clear refusal created nothing. A 409 may be a subscription an earlier probe left.
      if (r.status >= 400 && r.status < 500 && r.status !== 409) return true;
    }
    const named = r && ok2xx(r.status) ? idOf(/\/subscription\/([^/?#]+)\/?$/.exec(r.location ?? "")?.[1]) : null;
    if (named && preIds?.has(named)) report("  eBay named a subscription that was there before the probe: it is not deleted by that id");
    const createdId = named && preIds && !preIds.has(named) ? named : null;
    const out = await removeProbeSubscriptions(api, createdId, report, captures);
    // A 2xx says one exists: seeing none without having deleted one proves nothing.
    const gone = out.gone && !(r !== null && ok2xx(r.status) && out.deleted === 0);
    if (!gone) {
      report(`NOT deleted: a probe subscription (destination ${PROBE_DESTINATION_ID}) may be left on eBay; run this again with ${PROBE_FLAG} to remove it`);
      return false;
    }
    report(out.deleted > 0 ? `deleted ${out.deleted} probe subscription(s)` : "no probe subscription is listed: nothing was created");
    return true;
  } finally {
    for (const s of GUARDED_SIGNALS) process.off(s, onSignal);
    setImmediate(releaseStdio);
  }
}

export async function runNoticeCheck(deps: NoticeCheckDeps): Promise<NoticeCheckOutcome> {
  const { api, sink, report } = deps;
  const captures: StoredCapture[] = [];
  const read = async (call: EbayCall, op: EbayOp | null): Promise<EbayResponse> => {
    const r = await api.call(call);
    report(answerLine(call, r));
    if (op && ok2xx(r.status)) captures.push({ endpoint: endpointName(op), status: r.status, shape: r.body === null ? {} : shapeOf(r.body) });
    return r;
  };
  let ok = true;
  try {
    const user = await api.grantUser({ noScope: true });
    report(`token refresh grant (no scope): HTTP ${user.status}`);
    const app = await api.grantApp();
    report(`token client credentials grant: HTTP ${app.status}`);
    const schemaVersion = describeTopic(await read(N.topic, "getTopic"), report);
    describeConfig(await read(N.config, null), report);
    describeDestinations(await read(N.destinations, null), report);
    const subscriptions = await read(N.subscriptions, "listSubscriptions");
    describeSubscriptions(subscriptions, report);
    if (deps.probe) ok = await probe(deps, schemaVersion, subscriptions, captures);
  } catch (err) {
    for (const l of stoppedLines(api, err)) report(l);
    return { ok: false, stored: 0 };
  }
  let stored = 0;
  if (sink) {
    try {
      for (const c of captures) {
        const v = await sink.uploadCapture(c);
        stored += 1;
        report(`stored ${c.endpoint} (HTTP ${c.status}): fake verdict ${v.verdict}${v.paths.length ? `; differs: ${v.paths.join(", ")}` : ""}`);
      }
    } catch {
      report("the shapes could not be stored on the fake");
      ok = false;
    }
  }
  return { ok, stored };
}

// ── setup ──────────────────────────────────────────────────────────────────

export function endpointProblem(v: string): string | null {
  if (v.length > 500) return "is too long";
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return "is not a URL";
  }
  if (u.protocol !== "https:") return "must be https";
  // A bare `?` or `#` leaves search and hash empty but stays in `href`.
  if (u.username || u.password || /[?#]/.test(v)) return "must carry no user, query or fragment";
  // eBay refuses localhost and internal addresses.
  if (u.hostname === "localhost" || /^[0-9.]+$/.test(u.hostname) || u.hostname.startsWith("[")) return "must name a public host, not an address or localhost";
  return null;
}

export function alertEmailProblem(v: string): string | null {
  return v.length <= 254 && /^[^\s@<>",;]{1,64}@[^\s@<>",;]{1,190}\.[A-Za-z]{2,24}$/.test(v) ? null : "is not an email address";
}

/** `--confirm-prod` must carry this before `setup` writes to production. */
export const SETUP_PROD_PHRASE = DESTINATION_NAME;

/** eBay: 32 to 80 characters of letters, digits, `_` and `-`. */
export function verificationTokenProblem(v: string): string | null {
  return /^[A-Za-z0-9_-]{32,80}$/.test(v) ? null : "must be 32 to 80 letters, digits, _ or -";
}

/** The plan `ebay-notice setup` prints: never the token, the email or the host. */
export function noticeSetupPlan(endpoint: string): string[] {
  return [
    "token client credentials grant",
    "GET commerce/notification/v1/config; only if there is none, PUT config with the alert email",
    "GET commerce/notification/v1/destination; only if none has this endpoint:",
    `POST commerce/notification/v1/destination (name ${DESTINATION_NAME}, ENABLED, endpoint path ${endpointPath(endpoint)}, the verification token); eBay challenges the endpoint before it answers`,
  ];
}

export interface NoticeSetupDeps {
  api: EbayApi;
  endpoint: string;
  alertEmail: string;
  verificationToken: string;
  report: (line: string) => void;
}

export interface NoticeSetupOutcome {
  ok: boolean;
  destinationId: string | null;
}

export async function runNoticeSetup(deps: NoticeSetupDeps): Promise<NoticeSetupOutcome> {
  const { api, report } = deps;
  const endpoint = new URL(deps.endpoint).href;
  const failed: NoticeSetupOutcome = { ok: false, destinationId: null };
  const call = async (c: EbayCall): Promise<EbayResponse> => {
    const r = await api.call(c);
    report(answerLine(c, r));
    return r;
  };
  const destinationFor = (r: EbayResponse) => list(obj(r.body).destinations).find((d) => normalEndpoint(obj(d.deliveryConfig).endpoint) === endpoint);
  let createSent = false;
  try {
    await api.grantApp();
    const config = await call(N.config);
    if (config.status === 404) {
      const put = await call(N.putConfig(deps.alertEmail));
      if (!ok2xx(put.status)) {
        report("the config was not created; nothing else was sent");
        return failed;
      }
      report("config created with the alert email");
    } else if (config.status === 200) {
      report("a config exists: left as it is");
    } else {
      report("the config could not be read; nothing was written");
      return failed;
    }

    const before = await call(N.destinations);
    if (!readable(before)) {
      report("the destinations could not be read; no destination was created");
      return failed;
    }
    const existing = destinationFor(before);
    if (existing) {
      const id = idOf(existing.destinationId);
      report(`a destination for this endpoint already exists (status ${safe(existing.status)}): left as it is, none created`);
      report(`destination id: ${id ?? "(not shown)"}`);
      return { ok: id !== null, destinationId: id };
    }

    if (obj(before.body).next) {
      report("the destination list has more pages, so one for this endpoint may be unseen; no destination was created");
      return failed;
    }

    createSent = true;
    const made = await call(N.createDestination(endpoint, deps.verificationToken));
    if (!ok2xx(made.status)) {
      report(
        made.status === 409
          ? "eBay says it conflicts with a destination it holds; nothing was changed"
          : "eBay refused the destination: check that the endpoint answers its challenge with this verification token",
      );
      return failed;
    }
    let id = idOf(/\/destination\/([^/?#]+)\/?$/.exec(made.location ?? "")?.[1]);
    if (!id) {
      const after = await call(N.destinations);
      id = idOf(destinationFor(after)?.destinationId);
    }
    if (!id) {
      report("created, but its id could not be read: run setup again to print it (no second one is created)");
      return failed;
    }
    report("destination created");
    report(`destination id: ${id}`);
    return { ok: true, destinationId: id };
  } catch (err) {
    for (const l of stoppedLines(api, err)) report(l);
    if (createSent) report("the destination may have been created: run setup again (it creates none when one exists for this endpoint)");
    return failed;
  }
}
