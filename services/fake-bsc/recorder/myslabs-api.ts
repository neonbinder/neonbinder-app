/**
 * The MySlabs recorder's one door to the real MySlabs API (CONTRACT.md,
 * "Recorder: MySlabs").
 *
 *   - One host, fixed: `https://myslabs.com/api/v2`. There is no way to point
 *     this client anywhere else, and a redirect is an error.
 *   - Tokens: one client-credentials token per run (re-granted once, by the
 *     cleanup, if a try answers 401).
 *   - Paced: at most one call a second; at most `MAX_MYSLABS_CALLS` a run.
 *   - No retries. The first 401, 429, 5xx, timeout or network error stops the
 *     run (`MyslabsStop`). Only a cleanup may try again (`attempt`).
 *   - Credentials and the token live in this object only; nothing here logs,
 *     and an error carries a label, a status and a reason, never a value or a
 *     response body.
 */
import type { MyslabsCredentials } from "./myslabs-credentials";

export const MYSLABS_API_BASE = "https://myslabs.com/api/v2";
export const MAX_MYSLABS_CALLS = 60;
export const MIN_MYSLABS_INTERVAL_MS = 1000;
export const MYSLABS_CALL_TIMEOUT_MS = 30_000;
export const MAX_MYSLABS_BODY_BYTES = 8 * 1024 * 1024;

export interface MyslabsResponse {
  status: number;
  /** Parsed JSON, or null (empty, or not JSON). */
  body: unknown;
  /** Every response header's name, lowercased and sorted: never a value. */
  headerNames: string[];
  /** The values of the headers that speak of a limit: `retry-after` and the `x-ratelimit-*` family. */
  limitHeaders: Record<string, string>;
}

export type MyslabsStopReason = "unauthorized" | "rate_limited" | "server_error" | "timeout" | "network" | "too_large" | "cap" | "token_refused" | "token_malformed";

/** Ends the run. Carries only the call's label, status and, for a 429, the seconds MySlabs named. */
export class MyslabsStop extends Error {
  constructor(
    readonly reason: MyslabsStopReason,
    readonly label: string,
    readonly status: number,
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(`${label}: stopped (${reason}${status ? `, HTTP ${status}` : ""}${retryAfterSeconds !== null ? `, available again in ${retryAfterSeconds} s` : ""})`);
    this.name = "MyslabsStop";
  }
}

export interface MyslabsCall {
  /** Shown in the plan and in errors: method and path with no id value. */
  label: string;
  method: "GET" | "POST" | "PUT" | "DELETE";
  /** Under `/api/v2`, starting with `/`. */
  path: string;
  query?: Record<string, string>;
  json?: unknown;
}

export interface MyslabsApiDeps {
  creds: MyslabsCredentials;
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  maxCalls?: number;
}

const LIMIT_HEADER_RE = /^(retry-after|x-ratelimit-[a-z-]+|ratelimit-[a-z-]+|x-rate-limit-[a-z-]+|x-throttle-[a-z-]+)$/;

/** The seconds a MySlabs 429 body names (`Expected available in N seconds.`), or null. */
export function throttleSeconds(body: unknown): number | null {
  const detail = body && typeof body === "object" ? (body as { detail?: unknown }).detail : undefined;
  const m = typeof detail === "string" ? /Expected available in (\d{1,9}) second/.exec(detail) : null;
  return m ? Number(m[1]) : null;
}

/**
 * Every URL in a string cut to its origin and path (no credentials, query or
 * fragment): a field error can echo the slab's picture URL with a signed query.
 * A URL the parser refuses is cut at its first `?` or `#`.
 */
export function trimUrls(v: string): string {
  return v.replace(/https?:\/\/[^\s"'<>)\]]+/gi, (m) => {
    try {
      const u = new URL(m);
      return `${u.origin}${u.pathname}`;
    } catch {
      return m.split(/[?#]/)[0].replace(/\/\/[^/@]*@/, "//");
    }
  });
}

/** The short text of an error body (`detail`, else `error`): URLs trimmed to origin and path, printable, at most 200 characters. */
export function errorTextOf(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const b = body as { detail?: unknown; error?: unknown };
  const v = typeof b.detail === "string" ? b.detail : typeof b.error === "string" ? b.error : null;
  return v === null ? null : trimUrls(v).replace(/[^\x20-\x7e]/g, "?").slice(0, 200);
}

function stopFor(status: number): MyslabsStopReason | null {
  if (status === 401) return "unauthorized";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "server_error";
  return null;
}

export class MyslabsApi {
  private readonly creds: MyslabsCredentials;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly maxCalls: number;
  private token: string | null = null;
  private lastCallAt = -Infinity;
  private grants = 0;
  /** Calls made this run, token grants included. */
  calls = 0;

  constructor(deps: MyslabsApiDeps) {
    // The caller's own object: `forget` blanks it too.
    this.creds = deps.creds;
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.maxCalls = Math.min(deps.maxCalls ?? MAX_MYSLABS_CALLS, MAX_MYSLABS_CALLS);
  }

  /** Drops every credential and token this object holds. */
  forget(): void {
    this.creds.clientId = "";
    this.creds.clientSecret = "";
    this.token = null;
  }

  private async pace(label: string): Promise<void> {
    if (this.calls >= this.maxCalls) throw new MyslabsStop("cap", label, 0);
    const wait = this.lastCallAt + MIN_MYSLABS_INTERVAL_MS - this.now();
    if (wait > 0) await this.sleep(wait);
    this.lastCallAt = this.now();
    this.calls += 1;
  }

  private async send(label: string, url: string, init: RequestInit): Promise<MyslabsResponse> {
    if (!url.startsWith(`${MYSLABS_API_BASE}/`)) throw new Error(`${label}: refusing a URL outside ${MYSLABS_API_BASE}`);
    await this.pace(label);
    let res: Response;
    let buf: Buffer;
    try {
      res = await this.fetchImpl(url, { ...init, redirect: "error", signal: AbortSignal.timeout(MYSLABS_CALL_TIMEOUT_MS) });
      // Reading the body can fail or time out too (the deadline covers it).
      buf = Buffer.from(await res.arrayBuffer());
    } catch (err) {
      // The cause carries the request (headers included): dropped.
      const name = err instanceof Error ? err.name : "";
      throw new MyslabsStop(name === "TimeoutError" || name === "AbortError" ? "timeout" : "network", label, 0);
    }
    if (buf.length > MAX_MYSLABS_BODY_BYTES) throw new MyslabsStop("too_large", label, res.status);
    let body: unknown = null;
    if (buf.length > 0) {
      try {
        body = JSON.parse(buf.toString("utf8"));
      } catch {
        body = null;
      }
    }
    const names: string[] = [];
    const limitHeaders: Record<string, string> = {};
    res.headers.forEach((value, name) => {
      const n = name.toLowerCase();
      names.push(n);
      if (LIMIT_HEADER_RE.test(n)) limitHeaders[n] = value.replace(/[^\x20-\x7e]/g, "?").slice(0, 100);
    });
    return { status: res.status, body, headerNames: names.sort(), limitHeaders };
  }

  /**
   * The run's bearer token (`POST /oauth2/token`, client credentials, Basic).
   * A second grant is refused unless `regrant` allows it (the cleanup's one).
   */
  async grantToken(opts: { regrant?: boolean } = {}): Promise<MyslabsResponse> {
    if (this.grants >= (opts.regrant ? 2 : 1)) throw new Error("one token grant per run (two with the cleanup's single re-grant)");
    this.grants += 1;
    const label = "POST oauth2/token";
    const basic = Buffer.from(`${this.creds.clientId}:${this.creds.clientSecret}`).toString("base64");
    const r = await this.send(label, `${MYSLABS_API_BASE}/oauth2/token`, {
      method: "POST",
      headers: { authorization: `Basic ${basic}`, "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({ grant_type: "client_credentials", scope: "read write" }).toString(),
    });
    const stop = stopFor(r.status);
    if (stop) throw new MyslabsStop(stop, label, r.status, r.status === 429 ? throttleSeconds(r.body) : null);
    if (r.status !== 200) throw new MyslabsStop("token_refused", label, r.status);
    const t = r.body && typeof r.body === "object" ? (r.body as { access_token?: unknown }).access_token : undefined;
    if (typeof t !== "string" || t.length === 0 || t.length > 8192) throw new MyslabsStop("token_malformed", label, r.status);
    this.token = t;
    return r;
  }

  /** One call, any status returned; still paced and capped. Network failures stop the run. */
  async attempt(call: MyslabsCall): Promise<MyslabsResponse> {
    if (!this.token) throw new Error(`${call.label}: no token (grant first)`);
    const url = new URL(`${MYSLABS_API_BASE}${call.path}`);
    for (const [k, v] of Object.entries(call.query ?? {})) url.searchParams.set(k, v);
    const headers: Record<string, string> = { authorization: `Bearer ${this.token}`, accept: "application/json" };
    let body: string | undefined;
    if (call.json !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(call.json);
    }
    return this.send(call.label, url.href, { method: call.method, headers, body });
  }

  /** One call; the first 401, 429 or 5xx stops the run. */
  async call(call: MyslabsCall): Promise<MyslabsResponse> {
    const r = await this.attempt(call);
    const stop = stopFor(r.status);
    if (stop) throw new MyslabsStop(stop, call.label, r.status, r.status === 429 ? throttleSeconds(r.body) : null);
    return r;
  }
}
