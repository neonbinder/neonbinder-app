"use node";

import { action, internalAction } from "./_generated/server";
import type { ActionCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { api, internal } from "./_generated/api";
import { v } from "convex/values";
import { getCurrentUserId } from "./auth";
import { randomUUID } from "crypto";
import { oidcAudienceFor } from "./browserAudience";
import { buildAuthHeaders } from "./lib/cloudRunAuth";
import {
  classifyAdapterError,
  recordCredentialTest,
  sanitizeLoginDiagnostic,
} from "./observability";
import type { CredentialTestProperties } from "./observability";
import { isPlatformPaused } from "./marketplacePause";
import {
  BROWSER_FETCH_TIMEOUT_MS,
  BROWSER_LOGIN_BUSY_BACKOFF_MS,
  BROWSER_LOGIN_MAX_ATTEMPTS,
  BROWSER_LOGIN_TIMEOUT_MS,
} from "./lib/browserLoginTimeouts";
import { ebayConfig, ebayConfigured, fakeEbayRequested } from "./lib/ebayEnv";
import {
  EBAY_ORDER_NOTICE_TOPIC,
  EBAY_SHIPPED_NOTICE_TOPIC,
  deleteSubscription,
  getSubscriptions,
  withdrawOffer,
  type EbaySellerSession,
} from "./adapters/ebaySeller";
import { ebayOrderNoticeDestinationId, ebayVerifyRequestJson } from "./lib/ebayNotice";
import { fakeMyslabsRequested, myslabsConfig, myslabsConfigured } from "./lib/myslabsEnv";
import { deleteSlab, type MyslabsSellerSession } from "./adapters/myslabsSeller";
import { waitForMyslabsDrainToStandDown } from "./lib/myslabsDrainWait";
import {
  fakeBscCredentialKeyFor,
  fakeBscCredentialKeyPrefixFor,
  fakeBscMode,
  fakeBscPrefixFor,
  fakeBscUsernameFor,
} from "./testing";
import {
  isAbortTimeout,
  logMarketplaceLimiter,
  scrubLogText,
  errorForLog,
} from "./lib/marketplaceFetchFailure";

const MAX_INPUT_LENGTH = 256;
const SUPPORTED_SITES = ["buysportscards", "sportlots"];

function isSupportedSite(site: string): boolean {
  return (SUPPORTED_SITES as readonly string[]).includes(site);
}

/**
 * Per-site login wiring. Deliberately explicit (no dynamic dispatch): adding a
 * marketplace means adding a row here, which is the right place to confirm the
 * new site's login route accepts transient credentials (NEO-141) and returns
 * `error_class: "reauth_required"` when its session is unrecoverable.
 *
 * `displayName` is user-visible — it appears verbatim in the messages returned
 * by `saveCredentials`.
 *
 * `failureMessage` is for a login the marketplace processed and refused; it
 * points the user at their credentials. `transientMessage` (NEO-281) is for a
 * login the marketplace never answered — see `isTransientLoginFailure` for the
 * exact classes — where Convex writes nothing about the user's session, so the
 * copy must not blame the user. `pausedMessage` (NEO-287) is for a login the
 * operator has switched off with `NEONBINDER_PAUSED_PLATFORMS`: the browser
 * service is never called, nothing is written, and the copy says so.
 * `siteMessage` (NEO-288) is for a login the marketplace answered by turning
 * US away — see `isSiteSideLoginFailure` for the exact classes — where, again,
 * nothing about the user's credentials was learned and nothing is written, so
 * the copy must say the refusal was the site's, not the password's.
 */
const SITE_LOGIN: Record<
  string,
  {
    path: string;
    displayName: string;
    /** PostHog `platform` property (NEO-43). Must stay stable. */
    platform: CredentialTestProperties["platform"];
    failureMessage: string;
    transientMessage: string;
    pausedMessage: string;
    siteMessage: string;
    successMessage: string;
  }
> = {
  buysportscards: {
    path: "/login/bsc",
    displayName: "BuySportsCards",
    platform: "buysportscards",
    failureMessage: "BSC login failed. Please check your credentials and try again.",
    transientMessage: "BSC didn't answer. Nothing changed — try again in a minute.",
    pausedMessage:
      "BuySportsCards sign-ins are on pause right now. Nothing was changed — your saved session is safe.",
    // NEO-288 copy: pending Jason sign-off
    siteMessage:
      "BSC wouldn't let us in the door — that's on them, not your password. Nothing changed on your end. Give it another go in a bit.",
    successMessage: "BSC account authenticated successfully! Token stored.",
  },
  sportlots: {
    path: "/login/sportlots",
    displayName: "SportLots",
    platform: "sportlots",
    failureMessage: "SportLots login failed. Please check your credentials and try again.",
    transientMessage: "SportLots didn't answer. Nothing changed — try again in a minute.",
    pausedMessage:
      "SportLots sign-ins are on pause right now. Nothing was changed — your saved session is safe.",
    // NEO-288 copy: pending Jason sign-off
    siteMessage:
      "SportLots wouldn't let us in the door — that's on them, not your password. Nothing changed on your end. Give it another go in a bit.",
    successMessage: "SportLots account authenticated successfully! Session cookie stored.",
  },
};

function siteDisplayName(site: string): string {
  return SITE_LOGIN[site]?.displayName ?? site;
}

function browserUrl() {
  return process.env.NEONBINDER_BROWSER_URL || "http://localhost:8080";
}

/**
 * NEO-321 follow-up — a browser-service path as a log-safe route name: the
 * credential key (which embeds a user id) and any query are dropped.
 * `/credentials/<key>/token` → `/credentials/:key/token`.
 */
function browserRouteOf(path: string): string {
  return path
    .split(/[?#]/)[0]
    .replace(/^\/credentials\/(?!check(?:\/|$))[^/]+/, "/credentials/:key");
}

/**
 * NEO-321 follow-up — the browser service limits every route to 60 requests a
 * minute per credential key (and `/health` per caller IP — one bucket for all
 * of Convex), and answers 429 past it (`express-rate-limit`,
 * services/browser/src/index.ts). That is OUR limit, not a marketplace's, and
 * nothing logged it: a 429 on the token read reads as "no token" and the
 * fetch fails as "didn't answer". Log it, with the limiter's own headers.
 */
function logBrowserRateLimit(
  response: Response,
  route: string,
  waitedMs: number,
  who: { site?: string; operation?: string } = {},
): void {
  const num = (name: string): number | undefined => {
    const raw = response.headers.get(name);
    const n = raw === null ? NaN : Number(raw);
    return Number.isFinite(n) ? n : undefined;
  };
  logMarketplaceLimiter({
    limiter: "browser_service_rate_limit",
    ...(who.site ? { platform: who.site } : {}),
    ...(who.operation ? { operation: who.operation } : {}),
    route,
    waitedMs,
    outcome: "rejected_429",
    limit: num("ratelimit-limit"),
    remaining: num("ratelimit-remaining"),
    resetSec: num("ratelimit-reset"),
    retryAfterSec: num("retry-after"),
  });
}

// NEO-20: the browser service Cloud Run instance requires IAM-authenticated
// requests. The OIDC handshake itself (service-account credentials → ID token →
// Authorization header, plus the fail-closed guard on non-https non-loopback
// audiences) moved to convex/lib/cloudRunAuth.ts in NEO-170, when the
// preprocess service became a second caller of the identical logic. Nothing
// about the browser-service behavior changed: this file still resolves the
// audience with oidcAudienceFor() before handing it over.

async function buildBrowserAuthHeaders(): Promise<Record<string, string>> {
  // Send requests to browserUrl() (possibly a tagged pr-N--- preview host) but
  // mint the OIDC token against the base service URL that Cloud Run expects.
  return buildAuthHeaders(oidcAudienceFor(browserUrl()), "NEONBINDER_BROWSER_URL");
}

// ---------------------------------------------------------------------------
// NEO-143: browser-service contract guard
//
// Convex and the browser service ship from the same commit but go live at
// different moments, so every release passes through a window where one side is
// new and the other is old. release.yml now promotes the browser service to
// 100% BEFORE it pushes Convex, which makes "service is older than Convex" a
// bug rather than a routine state — but ordering alone is a process guarantee,
// and NEO-143 happened because nothing mechanical was watching.
//
// This is the mechanical check. Before any authenticated call, we confirm the
// service that will answer is new enough to understand it.
//
// What it prevents is not the loud failure — it is the SILENT one. NEO-141
// moved the marketplace password onto a transient field of the login request.
// An older service ignores that field and logs in with the stored secret
// instead, so a user changing their password sees success while the old
// password is quietly used. Detecting that after the response is useless; the
// login already happened. Hence a pre-flight probe, not a response header.
// ---------------------------------------------------------------------------

/**
 * The minimum `contractVersion` this Convex build requires from the browser
 * service. Raise this in the SAME release that starts speaking a new shape, and
 * only after a release in which the service already advertises that version.
 * See services/browser/src/contract-version.ts for the bump procedure.
 */
const REQUIRED_CONTRACT_VERSION = 1;

const CONTRACT_CACHE_TTL_MS = 60_000;
const HEALTH_TIMEOUT_MS = 10_000;

/** Thrown when the live browser service is too old for this Convex build. */
export class BrowserServiceOutdatedError extends Error {
  /**
   * What the user should actually be told. The generic "could not reach X"
   * copy the credential actions fall back to would be wrong here: the service
   * is reachable and the credentials may be perfectly good — the deploy is
   * simply mid-flight. Telling someone to re-check a correct password sends
   * them to change it for no reason.
   */
  readonly userMessage =
    "The marketplace connection service is updating right now. Nothing was changed — please try again in a moment.";

  constructor(
    readonly serviceVersion: number,
    readonly requiredVersion: number,
  ) {
    super(
      `Browser service contract v${serviceVersion} is older than the required v${requiredVersion}. ` +
        `Refusing to send a request it may silently misinterpret.`,
    );
    this.name = "BrowserServiceOutdatedError";
  }
}

/**
 * User-facing copy for a failed credential operation. Keeps the mid-deploy case
 * distinguishable from a genuine connectivity or credential problem.
 */
function credentialFailureMessage(error: unknown, site: string): string {
  if (error instanceof BrowserServiceOutdatedError) return error.userMessage;
  if (error instanceof FakeBscBrowserNotFakeError) return error.userMessage;
  if (error instanceof FakeEbayBrowserNotFakeError) return error.userMessage;
  if (error instanceof FakeMyslabsBrowserNotFakeError) return error.userMessage;
  return `Could not reach ${siteDisplayName(site)} to verify your credentials. Nothing was saved — please try again.`;
}

/**
 * The last `/health` answer: its contract version and (NEO-552) which
 * BuySportsCards the service talks to. `bscTarget` is null when the service
 * did not say (a revision predating the field) or said something unknown.
 * `ebayFake` (NEO-555) is true only when the service said exactly `true`: it
 * would honour a fake eBay key. A revision predating the field, or any other
 * value, is null (neither answer).
 */
let cachedContract: {
  url: string;
  version: number;
  bscTarget: "real" | "fake" | null;
  ebayFake: boolean | null;
  /** NEO-749: true only when the service said exactly `true`: it would honour a fake MySlabs key. */
  myslabsFake: boolean | null;
  checkedAt: number;
} | null = null;

/** Reset the cached contract probe. Exported for tests. */
export function __resetContractCache() {
  cachedContract = null;
}

async function assertBrowserContract(headers: Record<string, string>): Promise<void> {
  const url = browserUrl();
  const now = Date.now();

  // Only a SATISFIED result is cached-and-trusted. A cached "too old" is
  // re-probed every time: during a deploy the service is being replaced
  // underneath us, and making the user wait out a TTL after it is already
  // healthy would turn a 2-second window into a minute-long outage.
  if (
    cachedContract &&
    cachedContract.url === url &&
    cachedContract.version >= REQUIRED_CONTRACT_VERSION &&
    now - cachedContract.checkedAt < CONTRACT_CACHE_TTL_MS
  ) {
    return;
  }

  const healthStartedAt = Date.now();
  let response: Response;
  try {
    response = await fetch(`${url}/health`, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
  } catch (err) {
    // NEO-321 follow-up — our own 10s timer on the contract probe; a fire
    // here fails the token read it guards.
    if (isAbortTimeout(err)) {
      logMarketplaceLimiter({
        limiter: "browser_health_timeout",
        route: "/health",
        waitedMs: Date.now() - healthStartedAt,
        timeoutMs: HEALTH_TIMEOUT_MS,
        outcome: "aborted",
      });
    }
    throw err;
  }
  if (response.status === 429) {
    logBrowserRateLimit(response, "/health", Date.now() - healthStartedAt);
  }
  if (!response.ok) {
    throw new Error(
      `Browser service health check failed (${response.status}) — refusing to send a request whose shape it may not support.`,
    );
  }
  const body = (await response.json().catch(() => ({}))) as {
    contractVersion?: unknown;
    bscTarget?: unknown;
    ebayFake?: unknown;
    myslabsFake?: unknown;
  };

  // A service predating NEO-143 does not report the field at all. Treat that as
  // version 0 — it is exactly the "old service" case this guard exists for, and
  // defaulting it to "probably fine" would defeat the entire mechanism.
  const version = typeof body.contractVersion === "number" ? body.contractVersion : 0;
  // NEO-552: read by `assertBrowserTalksToFakeBsc`. A missing or unknown value
  // is neither answer, so a fake deployment refuses it.
  const bscTarget = body.bscTarget === "real" || body.bscTarget === "fake" ? body.bscTarget : null;
  const ebayFake = typeof body.ebayFake === "boolean" ? body.ebayFake : null;
  const myslabsFake = typeof body.myslabsFake === "boolean" ? body.myslabsFake : null;
  cachedContract = { url, version, bscTarget, ebayFake, myslabsFake, checkedAt: now };

  if (version < REQUIRED_CONTRACT_VERSION) {
    throw new BrowserServiceOutdatedError(version, REQUIRED_CONTRACT_VERSION);
  }
}

/**
 * NEO-552 — thrown when a deployment wired to the fake BSC is about to send a
 * BuySportsCards credential call (`/login/bsc`, or any `/credentials/*` call
 * naming a BSC key) to a browser service that does not say it talks to the
 * fake. That service would sign in to (or store a session for) the real site
 * under this deployment's fake key, so the request is never sent.
 */
export class FakeBscBrowserNotFakeError extends Error {
  readonly userMessage =
    "This test deployment's BuySportsCards connection is not set up for the test BuySportsCards. Nothing was changed.";

  constructor(readonly reported: "real" | "fake" | null) {
    super(
      `This deployment uses the fake BuySportsCards but the browser service reports bscTarget=${reported ?? "missing"}. ` +
        `Refusing to send a BuySportsCards credential call.`,
    );
    this.name = "FakeBscBrowserNotFakeError";
  }
}

const BSC_KEY_MARK = "buysportscards-credentials-";

/** Whether a browser-service request names a BSC credential (its path or body). */
function namesBscCredential(path: string, body: unknown): boolean {
  if (browserRouteOf(path) === "/login/bsc") return true;
  if (path.includes(BSC_KEY_MARK)) return true;
  return typeof body === "string" && body.includes(BSC_KEY_MARK);
}

/**
 * NEO-552 — the env-mismatch guard on the Convex side. Outside fake mode, or
 * for a request that names no BSC credential, it does nothing. In fake mode it
 * refuses unless the cached `/health` answer for this browser URL says
 * `bscTarget: "fake"`; a revision predating the field is refused too.
 *
 * It reads the probe `browserAuthHeaders` has just made or trusted (every
 * caller computes the headers before the request is sent), so it adds no
 * call of its own. Logs `fake_bsc_browser_not_fake` with the route and what
 * the service reported, never a key.
 */
function assertBrowserTalksToFakeBsc(path: string, body: unknown, operation: string): void {
  if (!fakeBscMode() || !namesBscCredential(path, body)) return;
  const url = browserUrl();
  const reported = cachedContract && cachedContract.url === url ? cachedContract.bscTarget : null;
  if (reported === "fake") return;
  console.error(
    JSON.stringify({
      msg: "fake_bsc_browser_not_fake",
      platform: "buysportscards",
      operation,
      route: browserRouteOf(path),
      reported: reported ?? "missing",
    }),
  );
  throw new FakeBscBrowserNotFakeError(reported);
}

/**
 * NEO-555 — thrown when a deployment wired to the fake eBay is about to send
 * an eBay credential call (`/oauth/ebay/*`, or any `/credentials/*` call
 * naming an eBay key) to a browser service that does not say it would honour a
 * fake eBay key (`/health` `ebayFake: true`). A revision that does not know
 * the fake key form would read it as a bare key or refuse it; either way the
 * request is never sent.
 */
export class FakeEbayBrowserNotFakeError extends Error {
  readonly userMessage =
    "This test deployment's eBay connection is not set up for the test eBay. Nothing was changed.";

  constructor(readonly reported: boolean | null) {
    super(
      `This deployment uses the fake eBay but the browser service reports ebayFake=${reported === null ? "missing" : String(reported)}. ` +
        `Refusing to send an eBay credential call.`,
    );
    this.name = "FakeEbayBrowserNotFakeError";
  }
}

const EBAY_KEY_MARK = "ebay-credentials-";

/** Whether a browser-service request names an eBay credential (its route, path or body). */
function namesEbayCredential(path: string, body: unknown): boolean {
  if (path.split(/[?#]/)[0].startsWith("/oauth/ebay/")) return true;
  if (path.includes(EBAY_KEY_MARK)) return true;
  return typeof body === "string" && body.includes(EBAY_KEY_MARK);
}

/**
 * NEO-555 — the env-mismatch guard for eBay, the counterpart of
 * `assertBrowserTalksToFakeBsc`. Outside fake mode (`EBAY_ENVIRONMENT` is not
 * `fake`), or for a request that names no eBay credential, it does nothing.
 * In fake mode it refuses unless the cached `/health` answer for this browser
 * URL says `ebayFake: true`. Reads the probe `browserAuthHeaders` has just
 * made or trusted, so it adds no call. Logs `fake_ebay_browser_not_fake` with
 * the route and what the service reported, never a key.
 */
function assertBrowserTalksToFakeEbay(path: string, body: unknown, operation: string): void {
  if (!fakeEbayRequested() || !namesEbayCredential(path, body)) return;
  const url = browserUrl();
  const reported = cachedContract && cachedContract.url === url ? cachedContract.ebayFake : null;
  if (reported === true) return;
  console.error(
    JSON.stringify({
      msg: "fake_ebay_browser_not_fake",
      platform: "ebay",
      operation,
      route: browserRouteOf(path),
      reported: reported === null ? "missing" : String(reported),
    }),
  );
  throw new FakeEbayBrowserNotFakeError(reported);
}

/**
 * NEO-749 — the first browser-service contract version that has the MySlabs
 * routes (`POST /myslabs/connect`, `/myslabs/refresh`). Not folded into
 * `REQUIRED_CONTRACT_VERSION`: an older service still serves every other call,
 * so only a request to a `/myslabs/` route waits for it.
 */
const REQUIRED_MYSLABS_CONTRACT_VERSION = 3;

/**
 * NEO-749 — thrown when a deployment wired to the fake MySlabs is about to
 * send a MySlabs credential call (`/myslabs/*`, or any `/credentials/*` call
 * naming a MySlabs key) to a browser service that does not say it would honour
 * a fake MySlabs key (`/health` `myslabsFake: true`). Never sent.
 */
export class FakeMyslabsBrowserNotFakeError extends Error {
  readonly userMessage =
    "This test deployment's MySlabs connection is not set up for the test MySlabs. Nothing was changed.";

  constructor(readonly reported: boolean | null) {
    super(
      `This deployment uses the fake MySlabs but the browser service reports myslabsFake=${reported === null ? "missing" : String(reported)}. ` +
        `Refusing to send a MySlabs credential call.`,
    );
    this.name = "FakeMyslabsBrowserNotFakeError";
  }
}

const MYSLABS_KEY_MARK = "myslabs-credentials-";

/** Whether a browser-service request names a MySlabs credential (its route, path or body). */
function namesMyslabsCredential(path: string, body: unknown): boolean {
  if (path.split(/[?#]/)[0].startsWith("/myslabs/")) return true;
  if (path.includes(MYSLABS_KEY_MARK)) return true;
  return typeof body === "string" && body.includes(MYSLABS_KEY_MARK);
}

/**
 * NEO-749 — the MySlabs counterpart of `assertBrowserTalksToFakeEbay`, and the
 * version gate for the MySlabs routes. A `/myslabs/` route needs the service's
 * `contractVersion` to be at least 3 (an older one answers 404, which would
 * read as "service not ready" at best); in fake mode (`MYSLABS_ENVIRONMENT=
 * fake`, usable or not) a request naming a MySlabs credential also needs
 * `myslabsFake: true`. Reads the probe `browserAuthHeaders` has just made or
 * trusted, so it adds no call. Logs the route and what the service reported,
 * never a key.
 */
function assertBrowserSupportsMyslabs(path: string, body: unknown, operation: string): void {
  if (!namesMyslabsCredential(path, body)) return;
  const url = browserUrl();
  const contract = cachedContract && cachedContract.url === url ? cachedContract : null;
  if (path.split(/[?#]/)[0].startsWith("/myslabs/")) {
    const version = contract?.version ?? 0;
    if (version < REQUIRED_MYSLABS_CONTRACT_VERSION) {
      throw new BrowserServiceOutdatedError(version, REQUIRED_MYSLABS_CONTRACT_VERSION);
    }
  }
  if (!fakeMyslabsRequested()) return;
  const reported = contract?.myslabsFake ?? null;
  if (reported === true) return;
  console.error(
    JSON.stringify({
      msg: "fake_myslabs_browser_not_fake",
      platform: "myslabs",
      operation,
      route: browserRouteOf(path),
      reported: reported === null ? "missing" : String(reported),
    }),
  );
  throw new FakeMyslabsBrowserNotFakeError(reported);
}

/**
 * Auth headers for a browser-service call, gated on the contract check.
 *
 * Every outbound call funnels through here — including `loginWithRetry`, which
 * calls `fetch` directly rather than `browserFetch`. That is deliberate: the
 * login path is the one NEO-141 broke, so the guard is placed where it cannot
 * be bypassed by adding another call site.
 *
 * NEO-120: exported (with {@link browserFetch} and {@link credKey}) for
 * `convex/postage.ts` and `convex/shipping.ts`, which need the same
 * IAM-authenticated channel to the browser service for EasyPost postage without
 * inheriting the marketplace credential machinery wrapped around it. EasyPost
 * is not a marketplace, and adding it to SUPPORTED_SITES would leak it into
 * listUserSites, /credentials/check, the Credentials tab and the login flows.
 */
export async function browserAuthHeaders(): Promise<Record<string, string>> {
  const headers = await buildBrowserAuthHeaders();
  await assertBrowserContract(headers);
  return headers;
}

/** NEO-120: exported alongside {@link browserAuthHeaders}, same reasoning. */
export async function browserFetch(
  path: string,
  init: RequestInit,
): Promise<Response> {
  // NEO-552: never send a BSC credential call from a fake deployment to a
  // browser service that is not on the fake. Before the try: a refusal is
  // not a timeout.
  assertBrowserTalksToFakeBsc(path, init.body, "browserFetch");
  // NEO-555: likewise for eBay.
  assertBrowserTalksToFakeEbay(path, init.body, "browserFetch");
  // NEO-749: the MySlabs routes need contract v3, and a fake key needs a fake service.
  assertBrowserSupportsMyslabs(path, init.body, "browserFetch");
  const startedAt = Date.now();
  try {
    return await fetch(`${browserUrl()}${path}`, {
      ...init,
      signal: AbortSignal.timeout(BROWSER_FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError") {
      // NEO-321 follow-up — our own 15s timer on a browser-service call.
      logMarketplaceLimiter({
        limiter: "browser_fetch_timeout",
        route: browserRouteOf(path),
        waitedMs: Date.now() - startedAt,
        timeoutMs: BROWSER_FETCH_TIMEOUT_MS,
        outcome: "aborted",
      });
      throw new Error(
        `Browser service request timed out after ${BROWSER_FETCH_TIMEOUT_MS / 1000}s: ${path}`,
      );
    }
    throw err;
  }
}

/**
 * NEO-120: exported alongside {@link browserFetch}, same reasoning.
 *
 * NEO-552: the one place a browser-service key is named. On a deployment wired
 * to the fake BSC (`fakeBscMode`), a BuySportsCards key carries the
 * deployment's slug (`fakeBscCredentialKeyFor`), so deployments that share a
 * Clerk test user keep separate sessions; it throws there without a
 * `CONVEX_CLOUD_URL`. Every other site, and BSC on any deployment talking to
 * the real site (production included), keeps the bare per-user key.
 */
export function credKey(site: string, userId: string) {
  if (site === "buysportscards" && fakeBscMode()) {
    return fakeBscCredentialKeyFor(userId, process.env.CONVEX_CLOUD_URL);
  }
  // NEO-555: the same for eBay on a deployment that asked for the fake eBay
  // (`EBAY_ENVIRONMENT=fake`, usable or not: an unusable one is refused, it
  // never falls back to a bare key). The browser service reads the form.
  if (site === "ebay" && fakeEbayRequested()) {
    return fakeEbayCredentialKeyFor(userId, process.env.CONVEX_CLOUD_URL);
  }
  // NEO-749: the same for MySlabs on a deployment that asked for the fake
  // MySlabs (`MYSLABS_ENVIRONMENT=fake`, usable or not).
  if (site === "myslabs" && fakeMyslabsRequested()) {
    return fakeMyslabsCredentialKeyFor(userId, process.env.CONVEX_CLOUD_URL);
  }
  return `${site}-credentials-${userId}`;
}

/** Every browser-service key this deployment's fake MySlabs sessions are stored under starts with this. Throws without a usable `CONVEX_CLOUD_URL`. */
export function fakeMyslabsCredentialKeyPrefixFor(cloudUrl: string | undefined): string {
  return `myslabs-credentials-fake-${fakeBscPrefixFor(cloudUrl)}`;
}

/**
 * NEO-749 — a test user's fake MySlabs session key,
 * `myslabs-credentials-fake-<convexSlug>-<clerkUserId>`: the eBay key's twin
 * (`fakeEbayCredentialKeyFor`), for the same reason. The browser service gives
 * it the fake target and refuses it in production.
 */
export function fakeMyslabsCredentialKeyFor(userId: string, cloudUrl: string | undefined): string {
  return `${fakeMyslabsCredentialKeyPrefixFor(cloudUrl)}${userId}`;
}

/** Every browser-service key this deployment's fake eBay sessions are stored under starts with this. Throws without a usable `CONVEX_CLOUD_URL`. */
export function fakeEbayCredentialKeyPrefixFor(cloudUrl: string | undefined): string {
  return `ebay-credentials-fake-${fakeBscPrefixFor(cloudUrl)}`;
}

/**
 * NEO-555 — a test user's fake eBay session key,
 * `ebay-credentials-fake-<convexSlug>-<clerkUserId>`: the BSC key's twin
 * (`fakeBscCredentialKeyFor`), for the same reason. The browser service gives
 * it the fake config and the 72 h expiry, and refuses it in production.
 */
export function fakeEbayCredentialKeyFor(userId: string, cloudUrl: string | undefined): string {
  return `${fakeEbayCredentialKeyPrefixFor(cloudUrl)}${userId}`;
}

function validateInputLength(value: string, fieldName: string) {
  if (value.length > MAX_INPUT_LENGTH) {
    throw new Error(`${fieldName} exceeds maximum length of ${MAX_INPUT_LENGTH} characters`);
  }
}

// Run a credential operation (store / test-login / delete) under the
// per-(user, site) lock so it can't race another credential op against the
// same key (e.g. a Clear interleaving an in-flight login → corrupted token).
// On contention (another op already in flight) returns `busyResult` WITHOUT
// running body — idiomatic "loser re-runs" (the UI also disables the action
// reactively, so a user rarely hits this). Releases in a finally so the happy
// path frees the lock immediately; a server-minted token guards release.
async function withCredentialLock<T>(
  ctx: Pick<ActionCtx, "runMutation">,
  userId: string,
  site: string,
  op: "store" | "test" | "delete",
  body: () => Promise<T>,
  busyResult: T,
): Promise<T> {
  const token = randomUUID();
  const askedAt = Date.now();
  const lock = (await ctx.runMutation(
    internal.userProfile.acquireCredentialLock,
    { userId, site, op, token },
  )) as { acquired: boolean; heldBy?: string };
  if (!lock.acquired) {
    // NEO-321 follow-up — the lock turned this op away. For a fetch-driven
    // refresh that means "use the cached token or none", which a checklist
    // fetch then fails on. No user id in the line.
    logMarketplaceLimiter({
      limiter: "credential_lock",
      platform: site,
      operation: op,
      waitedMs: Date.now() - askedAt,
      outcome: "busy",
      heldBy: lock.heldBy,
    });
    return busyResult;
  }
  const heldFrom = Date.now();
  try {
    return await body();
  } finally {
    await ctx.runMutation(internal.userProfile.releaseCredentialLock, {
      userId,
      site,
      token,
    });
    // NEO-321 follow-up — how long this op held the lock, so a "busy" above
    // can be matched to the hold that caused it (or to none: a lock left by a
    // crashed op holds until its lease runs out).
    logMarketplaceLimiter({
      limiter: "credential_lock",
      platform: site,
      operation: op,
      waitedMs: 0,
      outcome: "released",
      heldMs: Date.now() - heldFrom,
    });
  }
}

/**
 * The connect-and-store half of `saveCredentials` (NEO-141), shared with the
 * testing seed (`storeTestCredentials`). `listing` says what the stored
 * sign-in does to marketplace listing (NEO-370 Revision 5, see
 * `userProfile.updateSiteCredentialStatus`): "save" for the collector's own
 * save, "testOff" only from the testing seed.
 */
async function connectAndStore(
  ctx: ActionCtx,
  userId: string,
  site: string,
  username: string,
  password: string,
  listing: "save" | "testOff",
): Promise<{ success: boolean; message: string }> {
  return withCredentialLock(ctx, userId, site, "store", async () => {
    try {
      // NEO-141: connect-and-store. The password is handed to the login
      // route for this one request only — the browser service persists the
      // resulting session, never the password. There is therefore no
      // "store now, verify later": a login we cannot complete gives us
      // nothing worth storing.
      const outcome = await runSiteLogin(
        ctx,
        userId,
        site,
        { username, password },
        "saveCredentials",
      );

      if (!outcome.success) {
        // Store NOTHING on failure. Leaving `hasCredentials` untouched is
        // the whole point: a half-saved credential is what NEO-140 was.
        //
        // NEO-281: only send the user to their password when the
        // marketplace actually refused it. If it never answered, say so.
        // NEO-287: and if the operator paused the marketplace, the login
        // was never attempted — the paused copy goes out verbatim and is
        // never rewritten into "check your username and password".
        // NEO-288: a site-side refusal (challenge / automated_access)
        // arrives here as `transient` with the per-site `siteMessage`
        // already in `message`, so it too goes out verbatim.
        return {
          success: false,
          message: outcome.paused || outcome.transient
            ? outcome.message
            : `Could not sign in to ${siteDisplayName(site)}. Nothing was saved — check your username and password and try again.`,
        };
      }

      await ctx.runMutation(internal.userProfile.updateSiteCredentialStatus, {
        userId,
        site: site,
        hasCredentials: true,
        // A successful login is proof no re-auth is pending.
        needsReauth: false,
        listing,
      });

      return {
        success: true,
        message: `Connected to ${siteDisplayName(site)} successfully. Your password was not stored — only the session it created.`,
      };
    } catch (error) {
      // NEO-1150 — scrubbed. A failed fetch says why on its cause, so the
      // cause and its code stay.
      const cause = error instanceof Error ? error.cause : undefined;
      const code = (cause as { code?: unknown } | undefined)?.code;
      const causeText = cause
        ? ` (cause: ${errorForLog(cause)}${typeof code === "string" ? ` [${scrubLogText(code)}]` : ""})`
        : "";
      console.error(
        `[saveCredentials] store site=${site} url=${browserUrl()} threw: ${errorForLog(error)}${causeText}`,
      );
      return {
        success: false,
        message: credentialFailureMessage(error, site),
      };
    }
  }, {
    success: false,
    message: "Another credential operation is in progress — try again.",
  });
}

/**
 * Save (or clear) credentials for a site — the single client-facing entry
 * point for both operations (NEO-89: previously two separate public actions,
 * `storeSiteCredentials` and `deleteSiteCredentials`, each paired with its
 * own separate client-triggered Convex flag update — a non-atomic pair that
 * could drift apart if the client was interrupted between them).
 *
 * - `username`+`password` both provided → CONNECT-AND-STORE (NEO-141). The
 *   password is sent transiently to the site's login route and is never
 *   persisted anywhere; the browser service stores only
 *   `{username, token, expiresAt, refreshToken?}`. On success we atomically
 *   mark `hasCredentials: true` and clear `needsReauth`.
 *
 *   NEO-141 removed the old `PUT /credentials/:key` write. Two reasons: (a) we
 *   must stop storing passwords at all, and (b) that PUT wrote a
 *   username/password-only secret version which WIPED any cached token — so
 *   the very next `getSiteToken` saw "no token" and, pre-NEO-140, deleted the
 *   `hasCredentials: true` this action had just set. Saving triggered the bug
 *   it was meant to fix.
 *
 *   Consequence for callers: saving now either FULLY succeeds (credentials
 *   verified against the marketplace and a session stored) or FULLY fails
 *   (nothing stored at all). The old "credentials were saved, but
 *   authentication failed" middle state no longer exists.
 *
 * - Both omitted/blank → delete from the browser service (DELETE) — a
 *   genuinely distinct GCP operation, not a blank overwrite. DELETE removes
 *   the whole secret; a "store with empty strings" would only add a blank
 *   version to a secret that still exists. (NEO-115 note: `updateCredentials`
 *   now also prunes prior versions, so a blank overwrite would in fact destroy
 *   the old material — but it would still leave an empty secret behind and
 *   `credentialsExist` would still report true, so DELETE remains the correct
 *   operation here.) Then atomically clear `hasCredentials`.
 *
 * Either way the Convex flag write happens server-side, inside this same
 * action, immediately after the browser-service call succeeds — no second
 * client round-trip that can be interrupted.
 */
export const saveCredentials = action({
  args: {
    site: v.string(),
    username: v.optional(v.string()),
    password: v.optional(v.string()),
  },
  returns: v.object({
    success: v.boolean(),
    message: v.string(),
  }),
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) {
      throw new Error("Not authenticated");
    }
    // NEO-415: eBay never takes a username and password. It connects through
    // eBay's own consent page (`ebayConnect.beginConnect` / `completeConnect`)
    // and disconnects there too.
    if (args.site === "ebay") {
      return { success: false, message: "eBay connects under Profile → Credentials → eBay, not with a password." };
    }
    if (!isSupportedSite(args.site)) {
      return { success: false, message: `Unsupported site: ${args.site}` };
    }

    const hasUsername = !!args.username;
    const hasPassword = !!args.password;

    if (hasUsername !== hasPassword) {
      return {
        success: false,
        message: "Provide both username and password, or neither (to clear credentials).",
      };
    }

    if (hasUsername && hasPassword) {
      const username = args.username!;
      const password = args.password!;
      validateInputLength(username, "Username");
      validateInputLength(password, "Password");

      // NEO-370 Revision 5: the collector's own save starts listing on a
      // listing platform's site (and clears an E2E test marker).
      return connectAndStore(ctx, userId, args.site, username, password, "save");
    }

    // Clear branch — both username and password omitted/blank.
    return withCredentialLock(ctx, userId, args.site, "delete", async () => {
      try {
        const key = credKey(args.site, userId);
        const response = await browserFetch(`/credentials/${key}`, {
          method: "DELETE",
          headers: await browserAuthHeaders(),
        });

        if (!response.ok) {
          return {
            success: false,
            message: "Failed to delete credentials",
          };
        }

        await ctx.runMutation(internal.userProfile.removeSiteCredentialStatus, {
          userId,
          site: args.site,
        });

        return {
          success: true,
          message: `Credentials deleted successfully for ${args.site}`,
        };
      } catch (error) {
        console.error(`[saveCredentials] delete site=${args.site} threw:`, errorForLog(error));
        return {
          success: false,
          message: "Failed to delete credentials",
        };
      }
    }, {
      success: false,
      message: "Another credential operation is in progress — try again.",
    });
  },
});

/**
 * NEO-370 Revision 5 — the testing seed's connect-and-store
 * (`testing.seedMyTestCredentials`): `saveCredentials`' store path for the
 * seeded user, where the seed decides whether the stored sign-in lists
 * (`listing` true: as a collector's own save) or not (false: the E2E test
 * marker, `marketplaceListingStates.testListingOff`). Internal, and fails
 * closed where the testing flag is unset (production), so no product path
 * can reach the marker.
 */
export const storeTestCredentials = internalAction({
  args: {
    userId: v.string(),
    site: v.string(),
    username: v.string(),
    password: v.string(),
    listing: v.boolean(),
  },
  returns: v.object({ success: v.boolean(), message: v.string() }),
  handler: async (ctx, args) => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("Test credential seeding is not enabled on this deployment");
    }
    if (!isSupportedSite(args.site)) {
      return { success: false, message: `Unsupported site: ${args.site}` };
    }
    validateInputLength(args.username, "Username");
    validateInputLength(args.password, "Password");
    return connectAndStore(ctx, args.userId, args.site, args.username, args.password, args.listing ? "save" : "testOff");
  },
});

/** What one site's end-of-run cleanup did. Counts only: no id or key. */
type FakeSessionCleanup = { users: number; deleted: number; failed: number; truncated: boolean };

const fakeSessionCleanupValidator = v.object({
  users: v.number(),
  deleted: v.number(),
  failed: v.number(),
  truncated: v.boolean(),
});

/**
 * Deletes one site's fake session for every user in `userIds`, through the
 * browser service's `DELETE /credentials/:key` (a missing secret is already
 * gone), and clears the user's flag for that site, under the credential lock.
 * The WHOLE key must be this deployment's fake prefix for the site plus a plain
 * id: a user id carrying `/`, `.` or `%` could otherwise walk the DELETE path
 * onto another key (`a/../../credentials/<other>`). A non-match sends nothing
 * and counts as failed. The key is URL-encoded into the path.
 */
async function deleteFakeSessionsForSite(
  ctx: Pick<ActionCtx, "runMutation" | "runQuery">,
  site: "buysportscards" | "ebay" | "myslabs",
  prefix: string,
  userIds: string[],
  truncated: boolean,
): Promise<FakeSessionCleanup> {
  const ownKey = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[A-Za-z0-9_]+$`);
  let deleted = 0;
  let failed = 0;
  for (const userId of userIds) {
    const key = credKey(site, userId);
    if (!ownKey.test(key)) {
      failed++;
      continue;
    }
    const ok = await withCredentialLock<boolean>(
      ctx,
      userId,
      site,
      "delete",
      async () => {
        try {
          const response = await browserFetch(`/credentials/${encodeURIComponent(key)}`, {
            method: "DELETE",
            headers: await browserAuthHeaders(),
          });
          await response.body?.cancel().catch(() => undefined);
          if (!response.ok && response.status !== 404) return false;
        } catch {
          return false;
        }
        await ctx.runMutation(internal.userProfile.removeSiteCredentialStatus, { userId, site });
        return true;
      },
      false,
    );
    if (ok) deleted++;
    else failed++;
  }
  return { users: userIds.length, deleted, failed, truncated };
}

/**
 * NEO-552 / NEO-555 / NEO-749 — the end-of-run cleanup of this deployment's
 * fake sessions, BuySportsCards, eBay (since NEO-555) and MySlabs (since
 * NEO-749). Each one is a Secret Manager secret
 * (`buysportscards-credentials-fake-<slug>-<userId>`,
 * `ebay-credentials-fake-<slug>-<userId>`,
 * `myslabs-credentials-fake-<slug>-<userId>`; see `credKey`), and Secret Manager
 * bills per active version, so the E2E workflow calls this after both passes
 * (`e2e.yml`, the `e2e` job) rather than leaving one secret per test user per
 * preview per site. The browser service's 72 h TTL on fake keys is the
 * backstop for a run that never gets here.
 *
 * For every user on this deployment (`testing.fakeBscCleanupUserIds`) it
 * deletes that user's fake key for each site that is in fake mode (BSC:
 * `fakeBscMode`; eBay: `EBAY_ENVIRONMENT=fake`; MySlabs:
 * `MYSLABS_ENVIRONMENT=fake`). A site NOT in fake mode is
 * skipped: a bare key there is a real session. Outside fake mode altogether
 * (production, or a deployment on the real marketplaces) it deletes nothing
 * and says `{fake: false}`.
 *
 * Answer: `{fake: true, bsc?: {users, deleted, failed, truncated}, ebay?: {...}, myslabs?: {...}}`,
 * one object per site that was in fake mode (`e2e.yml` reads them with jq).
 *
 * Internal: reached only by `convex run` with the deployment's deploy key, like
 * the other CLI testing helpers. Reports counts, never ids or keys, and never
 * throws for a failed delete (the workflow only warns).
 */
export const deleteFakeSessionsFromCli = internalAction({
  args: {},
  returns: v.union(
    v.object({ fake: v.literal(false) }),
    v.object({
      fake: v.literal(true),
      bsc: v.optional(fakeSessionCleanupValidator),
      ebay: v.optional(fakeSessionCleanupValidator),
      myslabs: v.optional(fakeSessionCleanupValidator),
    }),
  ),
  handler: async (
    ctx,
  ): Promise<
    { fake: false } | { fake: true; bsc?: FakeSessionCleanup; ebay?: FakeSessionCleanup; myslabs?: FakeSessionCleanup }
  > => {
    const bscFake = fakeBscMode();
    const ebayFake = fakeEbayRequested();
    const myslabsFake = fakeMyslabsRequested();
    if (!process.env.TESTING_RESET_SECRET || (!bscFake && !ebayFake && !myslabsFake)) {
      console.log(JSON.stringify({ msg: "fake_session_cleanup", outcome: "not_fake" }));
      return { fake: false };
    }
    const startedAt = Date.now();
    // Throw without CONVEX_CLOUD_URL: with no slug there is no prefix that
    // is provably this deployment's, so nothing is deleted.
    const bscPrefix = bscFake ? fakeBscCredentialKeyPrefixFor(process.env.CONVEX_CLOUD_URL) : null;
    const ebayPrefix = ebayFake ? fakeEbayCredentialKeyPrefixFor(process.env.CONVEX_CLOUD_URL) : null;
    const myslabsPrefix = myslabsFake ? fakeMyslabsCredentialKeyPrefixFor(process.env.CONVEX_CLOUD_URL) : null;
    const { userIds, truncated } = (await ctx.runQuery(internal.testing.fakeBscCleanupUserIds, {})) as {
      userIds: string[];
      truncated: boolean;
    };
    const out: { fake: true; bsc?: FakeSessionCleanup; ebay?: FakeSessionCleanup; myslabs?: FakeSessionCleanup } = {
      fake: true,
    };
    if (bscPrefix !== null) out.bsc = await deleteFakeSessionsForSite(ctx, "buysportscards", bscPrefix, userIds, truncated);
    if (ebayPrefix !== null) out.ebay = await deleteFakeSessionsForSite(ctx, "ebay", ebayPrefix, userIds, truncated);
    if (myslabsPrefix !== null) {
      out.myslabs = await deleteFakeSessionsForSite(ctx, "myslabs", myslabsPrefix, userIds, truncated);
    }
    for (const [platform, result] of [
      ["buysportscards", out.bsc],
      ["ebay", out.ebay],
      ["myslabs", out.myslabs],
    ] as const) {
      if (!result) continue;
      console.log(
        JSON.stringify({
          msg: "fake_session_cleanup",
          platform,
          operation: "deleteFakeSessions",
          outcome: result.failed === 0 ? "ok" : "partial",
          ...result,
          elapsedMs: Date.now() - startedAt,
        }),
      );
    }
    return out;
  },
});

/**
 * Get credential metadata for a site (no secrets — safe for frontend use).
 */
export const getSiteCredentials = action({
  args: {
    site: v.string(),
  },
  returns: v.union(
    v.object({
      username: v.string(),
      site: v.string(),
      hasToken: v.boolean(),
      expiresAt: v.optional(v.float64()),
      // NEO-141: whether the stored session can still be renewed WITHOUT the
      // user. `hasToken` alone no longer answers that — a BSC access token
      // lasts an hour, but the refresh token behind it lasts 24h and is what
      // actually determines whether we can carry on unattended.
      hasRefreshToken: v.boolean(),
      refreshExpiresAt: v.optional(v.float64()),
    }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) {
      throw new Error("Not authenticated");
    }
    if (!isSupportedSite(args.site)) {
      return null;
    }

    try {
      const key = credKey(args.site, userId);
      const response = await browserFetch(`/credentials/${key}/metadata`, {
        method: "GET",
        headers: await browserAuthHeaders(),
      });

      if (response.status === 404) return null;
      if (!response.ok) return null;

      const data = await response.json() as {
        username?: string;
        hasToken?: boolean;
        expiresAt?: number;
        hasRefreshToken?: boolean;
        refreshExpiresAt?: number;
      };

      return {
        username: data.username || "",
        site: args.site,
        hasToken: !!data.hasToken,
        ...(data.expiresAt && { expiresAt: data.expiresAt }),
        // Absent on a browser revision predating NEO-141, which coerces to
        // false — i.e. "assume the session is NOT renewable". That is the safe
        // direction: it costs a redundant sign-in, never a wrong skip.
        hasRefreshToken: !!data.hasRefreshToken,
        ...(data.refreshExpiresAt && { refreshExpiresAt: data.refreshExpiresAt }),
      };
    } catch (error) {
      console.error(`Failed to retrieve credential metadata for ${args.site}`);
      return null;
    }
  },
});

/**
 * How close to expiry we treat a token as stale and force a refresh
 * before handing it back. 5 minutes accounts for clock skew + the
 * couple of seconds a downstream fetch might take to reach the
 * marketplace. Without this buffer, getSiteToken happily returns a
 * token that expires mid-request and produces a confusing 401.
 */
const TOKEN_REFRESH_LEEWAY_MS = 5 * 60 * 1000;

/**
 * NEO-552 — on a deployment wired to the fake BSC, every test user signs in
 * as `nb+<convexSlug>-<userTag>@fake.invalid`, and the fake keeps that run's
 * listings, orders and faults under the namespace in it. The browser service
 * stores that session under a key that names this deployment too
 * (`credKey` → `fakeBscCredentialKeyFor`), so another deployment's seed
 * cannot replace it.
 *
 * This guard is the backstop for the session still not being this
 * deployment's: a key written by hand, an older seed, or a real BSC account.
 * In fake mode only, a BSC session is used only when its stored username is
 * this deployment's own (`fakeBscUsernameFor`). A mismatch refuses the token
 * (the caller sees "no credentials", as for any missing session) and logs
 * `fake_bsc_namespace_clash` naming both namespaces. Re-seeding the user on
 * this deployment (`testing.seedMyTestCredentials`, which compares the same
 * username) repairs it. It never re-seeds here.
 *
 * A match is remembered per user for {@link FAKE_SESSION_CHECK_TTL_MS}, so
 * the extra metadata read costs one browser-service call per user per
 * window, not one per BSC call.
 */
const FAKE_SESSION_CHECK_TTL_MS = 2 * 60_000;
const fakeSessionCheckedAt = new Map<string, number>();

/** Tests only: the match cache otherwise leaks across cases. */
export function __resetFakeBscSessionCheck(): void {
  fakeSessionCheckedAt.clear();
}

/** The namespace part of a fake sign-in (`nb+<ns>@fake.invalid`), for the log. */
function fakeNamespaceOf(username: string): string {
  const m = /^nb\+([a-z0-9-]{1,100})@fake\.invalid$/i.exec(username.trim());
  return m ? m[1].toLowerCase() : "not-a-fake-account";
}

/**
 * Null when the stored BSC session may be used on this deployment, else why
 * not. Outside fake mode, or for another site, always null. An unreadable
 * answer is not a clash (the token read then fails or succeeds on its own).
 */
async function fakeBscSessionClash(site: string, userId: string): Promise<string | null> {
  if (site !== "buysportscards" || !fakeBscMode()) return null;
  const key = credKey(site, userId);
  const checkedAt = fakeSessionCheckedAt.get(key);
  if (checkedAt !== undefined && Date.now() - checkedAt < FAKE_SESSION_CHECK_TTL_MS) return null;
  let expected: string;
  try {
    expected = fakeBscUsernameFor(userId, process.env.CONVEX_CLOUD_URL);
  } catch {
    // No deployment slug: this deployment cannot name its own namespace, so
    // no session can be proven its own. Fail closed.
    return "this deployment has no CONVEX_CLOUD_URL to name its fake namespace";
  }
  const response = await browserFetch(`/credentials/${key}/metadata`, {
    method: "GET",
    headers: await browserAuthHeaders(),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  const data = (await response.json().catch(() => null)) as { username?: unknown } | null;
  const stored = typeof data?.username === "string" ? data.username : null;
  if (stored === null) return null;
  const norm = (value: string) => value.trim().toLowerCase();
  if (norm(stored) === norm(expected)) {
    fakeSessionCheckedAt.set(key, Date.now());
    return null;
  }
  return `the stored BuySportsCards session belongs to namespace ${fakeNamespaceOf(stored)}, not this deployment's ${fakeNamespaceOf(expected)}; re-seed this test user here`;
}

/**
 * Read the raw token + expiresAt from the browser service's secret store.
 * Internal helper for getSiteToken — does NOT trigger refresh.
 *
 * Three outcomes, and keeping them distinct is the entire fix for NEO-140:
 *
 *   - `{token, expiresAt?}` — 200, a token is cached.
 *   - `null`               — "no token right now" for ANY recoverable reason:
 *                            the secret exists but nothing is cached yet
 *                            (204), or a transient non-OK response. Caller
 *                            falls through to the mint/re-auth path.
 *   - `"not_found"`        — the secret genuinely does not exist. ONLY this
 *                            licenses `getSiteToken` to self-heal a stale
 *                            `hasCredentials` flag (NEO-89 "ghost
 *                            credentials").
 *
 * NEO-140 root cause: the browser service used to answer 404 for BOTH "no
 * token cached" (a completely normal state) and "no such secret", separable
 * only by the response body. This function read the status alone, collapsed
 * both into `"not_found"`, and so deleted live users' credential status while
 * their secrets sat ENABLED in Secret Manager. The service now answers 204 for
 * the benign case.
 *
 * ⚠️ DO NOT DELETE THE BODY CHECK ON 404. It is permanent, not a migration
 * shim. Convex/Vercel and Cloud Run deploy on independent schedules, so "new
 * Convex + old browser service" is a real, recurring rollout window in which a
 * bare `404 {"error":"No token available"}` still arrives — and treating that
 * as absence is exactly the destructive bug. Every `.json()` here is guarded:
 * a 204 has no body at all, and a malformed body must never be able to throw
 * its way into the destructive branch.
 */
async function readCachedToken(
  site: string,
  userId: string,
): Promise<{ token: string; expiresAt?: number } | null | "not_found"> {
  const key = credKey(site, userId);
  const readStartedAt = Date.now();
  const response = await browserFetch(`/credentials/${key}/token`, {
    method: "GET",
    headers: await browserAuthHeaders(),
  });

  // NEO-321 follow-up — a 429 here is the browser service's own limiter, and
  // every other non-OK status (404 aside, handled below) is silently "no
  // token" to the caller. Say which it was.
  if (response.status === 429) {
    logBrowserRateLimit(
      response,
      "/credentials/:key/token",
      Date.now() - readStartedAt,
      { site, operation: "readCachedToken" },
    );
    // Drain the body so the connection is released; a cancel error must
    // never replace the throw below.
    try {
      await response.body?.cancel();
    } catch {
      // ignore
    }
    throw new TokenReadRateLimited();
  } else if (!response.ok && response.status !== 404) {
    console.warn(
      JSON.stringify({
        msg: "site_token_read_failed",
        site,
        status: response.status,
        elapsedMs: Date.now() - readStartedAt,
      }),
    );
  }

  // Current contract: secret exists, nothing cached. Recoverable — mint one.
  if (response.status === 204) return null;

  if (response.status === 404) {
    const body = (await response
      .json()
      .catch(() => null)) as { error?: string } | null;
    const error = typeof body?.error === "string" ? body.error : "";
    // Self-heal ONLY on a POSITIVELY identified absence. The browser service
    // always answers a genuine absence with a well-formed
    // `{"error":"Credentials not found"}` (or "No active version"), so
    // requiring that match costs us nothing real. The legacy deploy-skew body
    // "No token available" falls through to `null` below, as it must.
    //
    // Everything else on a 404 is recoverable, and the asymmetry is
    // deliberate. A 404 we cannot parse is AMBIGUOUS, not evidence: an HTML
    // error page from Cloud Run or a load balancer, a request that landed on a
    // revision without this route, a truncated body. Deleting a user's
    // credentials on an ambiguous signal is precisely the bug NEO-140 was, and
    // routing an unrecognised body into the destructive branch would rebuild
    // that bug behind a different door.
    //
    // The two failure modes are not symmetric, so choose the recoverable one:
    //   - wrongly "not_found" → we destroy a live credential, and NOTHING on
    //     any success path re-asserts the flag; the user must re-authenticate.
    //   - wrongly `null`      → a stale flag survives a little longer, and the
    //     next genuine absence (which parses fine) heals it anyway.
    if (/credentials not found|no active version/i.test(error)) {
      return "not_found";
    }
    return null;
  }

  if (!response.ok) return null;

  const data = (await response
    .json()
    .catch(() => null)) as { token?: string; expiresAt?: number } | null;
  if (!data || typeof data.token !== "string" || data.token.length === 0) {
    // 200 with no usable token is not absence either — fall through to mint.
    return null;
  }
  return typeof data.expiresAt === "number"
    ? { token: data.token, expiresAt: data.expiresAt }
    : { token: data.token };
}

/**
 * NEO-754: the browser service answered 429 to a token READ. That is the
 * service's own limiter, not evidence the token is missing or stale, so
 * `siteTokenFor` must not take it for "no cached token" and mint one (a real
 * sign-in, into a limiter that is already full). Thrown only by
 * `readCachedToken`; every other non-OK status still reads as `null`.
 */
export class TokenReadRateLimited extends Error {
  constructor() {
    super("token read rate limited (429)");
    this.name = "TokenReadRateLimited";
  }
}

/**
 * Get site token, transparently refreshing if the cached token has
 * expired (or is within `TOKEN_REFRESH_LEEWAY_MS` of expiry).
 *
 * This is the single entry point Convex adapters should use to obtain
 * a marketplace token. The architecture intent: a user signs into
 * BSC/SportLots once via Profile → Site Credentials, and from then on
 * fetches "just work" without having to re-click "Test Credentials"
 * every hour. When the token goes stale, this helper invokes the
 * site's authenticate action (which calls the browser service's
 * cached-or-fresh login flow), then re-reads the token. The browser
 * service's existing logic — validate cached token via the
 * marketplace's profile endpoint, fall through to Puppeteer on 401 —
 * means refresh is fast (~300ms) when the token is genuinely fresh
 * but stored with a wrong expiresAt, and only slow (~10s) on a real
 * re-auth.
 *
 * Returns only the token, never username/password.
 *
 * NEO-140 — what this function is and is NOT allowed to destroy:
 *   - Genuine absence (`readCachedToken` → `"not_found"`) is the ONLY signal
 *     that may clear `hasCredentials`, and only while no credential op holds
 *     the lock.
 *   - A dead-but-present session surfaces as `error_class: "reauth_required"`
 *     from the login route. That FLAGS `needsReauth` (set inside the
 *     authenticate* actions this function refreshes through) and never
 *     deletes: the secret and username are still there, only the session
 *     expired, and since NEO-141 we hold no password to renew it silently.
 *
 * NEO-278 — once `needsReauth` is flagged, the refresh is NOT re-run on every
 * call: `refreshSiteToken` skips it while the last `reauth_required` outcome
 * is younger than `REAUTH_RETRY_INTERVAL_MS`, and this function falls back to
 * the cached token (stale path) or null (mint path) exactly as it does for a
 * failed refresh. After the interval one attempt is made again.
 *
 * NEO-20: internalAction (not action). Tokens must never be reachable
 * via Convex RPC from a frontend client — only other Convex backend
 * code (adapters) may call this.
 */
export const getSiteToken = internalAction({
  args: {
    site: v.string(),
  },
  returns: v.union(
    v.object({
      token: v.string(),
      expiresAt: v.optional(v.float64()),
    }),
    v.null(),
  ),
  handler: async (ctx, args): Promise<{ token: string; expiresAt?: number } | null> => {
    return await siteTokenForCurrentUser(ctx, args.site);
  },
});

/**
 * The body of `getSiteToken` as a plain function, for a caller that is
 * already an action and would otherwise spend two action hops (and the
 * scheduler's wait between them) to reach it. The identity is the one on
 * `ctx.auth`, exactly what `ctx.runAction(getSiteToken)` propagates; no
 * identity throws "Not authenticated", exactly as the action does. The token
 * goes back to the caller and nowhere else: this logs nothing.
 */
export async function siteTokenForCurrentUser(
  ctx: ActionCtx,
  site: string,
): Promise<{ token: string; expiresAt?: number } | null> {
  const userId = await getCurrentUserId(ctx);
  if (!userId) {
    throw new Error("Not authenticated");
  }
  return await siteTokenFor(ctx, userId, site);
}

/**
 * NEO-370 — the user an identity-less entry acts for. `explicitUserId` is the
 * owner the scheduler passed; a caller that DOES carry an identity may only
 * name itself. Both present and different is a bug or an attack, never a
 * fallback: it throws. Neither present throws "Not authenticated".
 */
export async function actingUserId(
  ctx: Pick<ActionCtx, "auth">,
  explicitUserId: string | undefined,
): Promise<string> {
  const identity = await getCurrentUserId(ctx);
  if (explicitUserId !== undefined && identity && identity !== explicitUserId) {
    throw new Error("A signed-in caller can only act for itself");
  }
  const userId = explicitUserId ?? identity;
  if (!userId) throw new Error("Not authenticated");
  return userId;
}

/**
 * NEO-370 — `getSiteToken` for work that runs with NO caller identity: a
 * scheduled listing drain or the order poll acts for the collector it was
 * scheduled for, and the identity a user-driven call would carry is absent.
 * The same body as `getSiteToken` (pause, the NEO-140 self-heal rules, the
 * NEO-278 backoff, the credential lock), keyed on the `userId` the scheduler
 * passed instead of on `ctx.auth`.
 *
 * Internal only, like `getSiteToken`: never reachable over RPC, and a caller
 * must only ever pass the owner of the row it is working on.
 */
export const getSiteTokenForUser = internalAction({
  args: {
    site: v.union(v.literal("buysportscards"), v.literal("sportlots"), v.literal("ebay"), v.literal("myslabs")),
    userId: v.string(),
  },
  returns: v.union(
    v.object({
      token: v.string(),
      expiresAt: v.optional(v.float64()),
    }),
    v.null(),
  ),
  handler: async (ctx, args): Promise<{ token: string; expiresAt?: number } | null> => {
    const userId = await actingUserId(ctx, args.userId);
    return await siteTokenFor(ctx, userId, args.site, { explicitUserId: true });
  },
});

/**
 * NEO-370 — `refreshSiteTokenAfterRejection` for identity-less work (see
 * `getSiteTokenForUser`). Same guards: the pause, the NEO-278 backoff and the
 * credential lock. Answers `{ refreshed: false }` for any of them or a failed
 * login; never throws for a refresh failure.
 */
export const refreshSiteTokenForUser = internalAction({
  args: {
    site: v.union(v.literal("buysportscards"), v.literal("sportlots"), v.literal("ebay"), v.literal("myslabs")),
    userId: v.string(),
  },
  returns: v.object({ refreshed: v.boolean() }),
  handler: async (ctx, args): Promise<{ refreshed: boolean }> => {
    const userId = await actingUserId(ctx, args.userId);
    if (isPlatformPaused(args.site)) return { refreshed: false };
    // NEO-483: every caller is answering a refusal (a 401 on the token it
    // was handed), so the login must not hand the same token back.
    return {
      refreshed: await refreshSiteToken(ctx, userId, args.site, { explicitUserId: true, tokenRefused: true }),
    };
  },
});

/**
 * NEO-780 — whether a NAMED owner has a BSC token, for the nightly new-set
 * check (no signed-in caller). The same read as `getSiteTokenForUser`, but only
 * a boolean leaves this action: the bearer is never returned or logged. Lives
 * here because the token read is Node-only and the check's module is not.
 */
export const ownerHasBscToken = internalAction({
  args: { ownerId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args): Promise<boolean> => {
    const res = await siteTokenFor(ctx, args.ownerId, "buysportscards", { explicitUserId: true });
    return !!res?.token;
  },
});

/**
 * The body of `getSiteToken` / `getSiteTokenForUser`. `explicitUserId` makes a
 * refresh name the user to the login action rather than leave it to the
 * caller's identity (which identity-less work does not have).
 *
 * NEO-780 — exported for the owner-actor BSC adapter path (a "use node" module),
 * which reads a NAMED owner's token with `{ explicitUserId: true }`. Plain
 * function: never reachable over RPC.
 */
export async function siteTokenFor(
  ctx: ActionCtx,
  userId: string,
  site: string,
  opts: { explicitUserId?: boolean } = {},
): Promise<{ token: string; expiresAt?: number } | null> {
  // `args.site` keeps the body as it was in `getSiteToken`.
  const args = { site };
  // NEO-287: a paused marketplace is not contacted at all — not even to
  // read the cached token, because a cached-but-stale token would lead
  // straight into `refreshSiteToken` and a stored-session login. Returning
  // null here means the adapters take their `no_credentials` exit, which
  // writes nothing (no `needsReauth`, no NEO-278 stamp, no self-heal), so
  // the stored session and every flag come out of the pause exactly as they
  // went in. The adapters guard this earlier still (before asking for the
  // token); this is the backstop for any caller that does not.
  if (isPlatformPaused(args.site)) {
    console.log(
      JSON.stringify({ msg: "marketplace_token_paused", site: args.site, op: "getSiteToken" }),
    );
    return null;
  }
  // NEO-415: a deployment not wired to eBay never asks the service for an
  // eBay token (and never self-heals a flag on its answer).
  if (args.site === "ebay" && !ebayConfigured()) return null;
  // NEO-749: likewise for MySlabs.
  if (args.site === "myslabs" && !myslabsConfigured()) return null;

  try {
    // NEO-552 — fake mode: never use another deployment's BSC session.
    const clash = await fakeBscSessionClash(args.site, userId);
    if (clash !== null) {
      console.error(
        JSON.stringify({ msg: "fake_bsc_namespace_clash", site: args.site, operation: "getSiteToken", reason: clash }),
      );
      return null;
    }
    const cached = await readCachedToken(args.site, userId);

    if (cached === "not_found") {
      // The secret doesn't exist at all — not "stale," genuinely absent.
      // Self-heal the Convex flag rather than wasting a doomed re-auth
      // attempt (there's nothing to log in with). This is the fix for
      // NEO-89: whatever caused the drift (an interrupted delete, a
      // deleted-out-from-under-us secret), the UI now corrects itself the
      // next time anyone hits this path instead of staying wrong forever.
      //
      // NEO-140 narrowed what reaches here. `readCachedToken` used to return
      // "not_found" for a plain "no token cached yet" 404 too, so this
      // destructive branch fired on a perfectly healthy account — the single
      // most damaging line in the credential flow. It is now reachable only
      // when the browser service says the SECRET is missing.
      //
      // Guard: skip if a saveCredentials store/delete is actively holding
      // the lock right now — a 404 mid-write is an expected transient, not
      // proof of absence, and self-healing here would both race the flag
      // the in-flight op is about to set and clobber the lock entry it's
      // holding (security-auditor finding, NEO-89 review).
      const locked = await ctx.runQuery(internal.userProfile.hasLiveCredentialLock, {
        userId,
        site: args.site,
      });
      if (!locked) {
        // TOCTOU: the lock check races the store it is meant to defer to.
        // A store can hold the lock while we read the secret mid-write (404),
        // then set `hasCredentials: true` and RELEASE before the check above
        // runs — so the guard reads "unlocked" and we delete the flag that
        // store just wrote. The window is small but the loss is total, since
        // nothing on any success path re-asserts the flag.
        //
        // Confirm before destroying. A second read costs one round trip on a
        // path that has already conceded a re-auth, and it collapses the race:
        // if the store finished, the secret now exists and this read no longer
        // says "not_found". Never delete on a single observation — that is the
        // whole lesson of NEO-140.
        const confirmed = await readCachedToken(args.site, userId);
        if (confirmed === "not_found") {
          await ctx.runMutation(internal.userProfile.removeSiteCredentialStatus, {
            userId,
            site: args.site,
          });
        }
      }
      return null;
    }

    if (!cached) {
      // No cached token, but the secret itself exists. Mint a fresh token
      // via re-auth before giving up — otherwise the caller fails with
      // `no_credentials` even though credentials exist. Confirmed E2E root
      // cause: a worker's token was evicted ~18min after warm, so a later
      // sport/year fetch got a null token and the column came up empty (no
      // Football, etc.).
      //
      // NEO-140: this branch was written for the seeded-but-never-warmed
      // case, but was UNREACHABLE for it — that case produced a 404, which
      // the old `readCachedToken` collapsed into "not_found", so it took the
      // destructive branch above instead of landing here. Now that 204 (and
      // a legacy "No token available" 404) map to `null`, the branch finally
      // does the job it was written for. This restores intended behaviour
      // rather than adding new behaviour.
      //
      // If the re-auth fails because the session is unrecoverable, the
      // authenticate* action flags `needsReauth` on its way out; we return
      // null and never delete.
      const minted = await refreshSiteToken(ctx, userId, args.site, opts);
      if (!minted) return null;
      const afterMint = await readCachedToken(args.site, userId);
      return afterMint === "not_found" ? null : afterMint;
    }

    const isFresh =
      typeof cached.expiresAt === "number" &&
      cached.expiresAt > Date.now() + TOKEN_REFRESH_LEEWAY_MS;
    if (isFresh) return cached;

    // Stale (or unknown expiry) — kick off a re-auth via the site's
    // own authenticate action. Each site has its own action because
    // the login flow + post-login bookkeeping (e.g. BSC sellerId
    // capture) differs per marketplace.
    const refreshed = await refreshSiteToken(ctx, userId, args.site, opts);
    if (!refreshed) {
      // Refresh failed (or was skipped by the NEO-278 re-auth backoff);
      // fall back to the (likely stale) cached token rather than null —
      // let the caller's 401 path surface a clear "please re-login" error
      // if the cache really is dead.
      return cached;
    }

    // NEO-754: a 429 here keeps what the old `null` meant (fall back to the
    // cached token), the refresh having already succeeded.
    const fresh = await readCachedToken(args.site, userId).catch((e: unknown) => {
      if (e instanceof TokenReadRateLimited) return null;
      throw e;
    });
    return fresh === "not_found" ? null : (fresh ?? cached);
  } catch (error) {
    // NEO-754: a rate-limited read already logged its limiter line in
    // `readCachedToken`. No mint, no login, no `needsReauth`, no self-heal.
    if (error instanceof TokenReadRateLimited) {
      console.warn(
        JSON.stringify({ msg: "site_token_read_rate_limited", site: args.site }),
      );
      return null;
    }
    console.error(`Failed to retrieve token for ${args.site}`);
    // NEO-321 follow-up — why, scrubbed (the error can name a browser
    // route with the credential key in it). The caller sees only "no
    // token", so this line is the only place the reason survives.
    const detail =
      error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    console.error(
      JSON.stringify({
        msg: "site_token_failed",
        site: args.site,
        errorClass: classifyAdapterError(detail),
        error: scrubLogText(detail),
      }),
    );
    return null;
  }
}

/**
 * NEO-278: how long `getSiteToken` waits after a `reauth_required` outcome
 * before letting a fetch-driven refresh try the stored-session login again.
 *
 * Since NEO-141 the browser service holds no password, so once a session has
 * lapsed that login is doomed until the user signs in again — every attempt
 * answers `reauth_required` in ~100ms. Before this backoff `getSiteToken`
 * re-ran it on EVERY selector/checklist fetch (token GET + lock + action +
 * login POST + PostHog failure event + flag write + unlock, ~1s per platform),
 * which on 2026-09-14 meant ~1,500 pointless logins in a day and a NEO-43
 * alert that never cleared.
 *
 * The retry is deliberately kept, not removed: the browser service may grow a
 * silent re-auth (the other half of NEO-278), and a user who signs in again
 * clears the flag anyway. 15 minutes bounds the noise at ~4 attempts an hour
 * per platform per user while still picking up a recovered session promptly.
 */
const REAUTH_RETRY_INTERVAL_MS = 15 * 60 * 1000;

/**
 * NEO-278: true while a fetch-driven refresh should be skipped because the last
 * stored-session login for this (user, site) already answered `reauth_required`
 * less than `REAUTH_RETRY_INTERVAL_MS` ago. A flag with no `reauthObservedAt`
 * (a row flagged before the field existed, or by `testing.markSiteNeedsReauth`)
 * is NOT in backoff: it retries once, and that outcome stamps it.
 *
 * Read-only: nothing here writes credential status, and a successful login
 * anywhere (`applyLoginOutcome`, `saveCredentials`) clears the flag and the
 * stamp together, so the backoff cannot outlive the condition it tracks.
 */
async function inReauthBackoff(
  ctx: { runQuery: (ref: any, args: any) => Promise<any> },
  userId: string,
  site: string,
): Promise<boolean> {
  const state = (await ctx.runQuery(internal.userProfile.getSiteReauthState, {
    userId,
    site,
  })) as { needsReauth: boolean; reauthObservedAt?: number };
  if (!state.needsReauth || typeof state.reauthObservedAt !== "number") return false;
  const sinceMs = Date.now() - state.reauthObservedAt;
  if (sinceMs >= REAUTH_RETRY_INTERVAL_MS) return false;
  console.log(
    `[getSiteToken] platform=${site} op=refresh skipped: re-auth pending, observed ${Math.round(sinceMs / 1000)}s ago (retry after ${REAUTH_RETRY_INTERVAL_MS / 60_000}m)`,
  );
  // NEO-321 follow-up — the same fact as a limiter line: a stale token is
  // handed back unrefreshed (or none), and the fetch fails on it.
  logMarketplaceLimiter({
    limiter: "reauth_backoff",
    platform: site,
    operation: "refreshSiteToken",
    waitedMs: 0,
    outcome: "refresh_skipped",
    sinceMs,
    retryAfterMs: REAUTH_RETRY_INTERVAL_MS - sinceMs,
  });
  return true;
}

/**
 * Internal helper — invoke the site's authenticate action to refresh
 * its token. Returns true on success, false on any failure. Does not
 * throw. Site list is intentionally explicit (no dynamic dispatch) so
 * adding a new marketplace requires explicit wiring here — which is
 * the right place to confirm the new site's auth flow handles cached
 * tokens properly.
 *
 * Two callers, both fetch-driven: `getSiteToken`, and
 * `refreshSiteTokenAfterRejection` (an adapter whose request the marketplace
 * refused with a token the cache still called fresh). The user-initiated
 * paths (`testSiteCredentials`, `saveCredentials`) run their own login
 * directly and are never subject to the NEO-278 backoff below — a user who
 * clicks "Test" or signs in again must always get a real attempt.
 *
 * NEO-483 — `tokenRefused`: the caller is answering a refusal of the token
 * the cache handed it (the two after-rejection actions). For BSC it rides to
 * the browser service's `/login/bsc` so the login skips its cached-token
 * check, which during a BSC profile stall would otherwise hand the refused
 * token straight back. Other sites ignore it.
 */
async function refreshSiteToken(
  ctx: {
    runQuery: (ref: any, args: any) => Promise<any>;
    runAction: (ref: any, args: any) => Promise<unknown>;
    runMutation: (ref: any, args: any) => Promise<any>;
  },
  userId: string,
  site: string,
  opts: { explicitUserId?: boolean; tokenRefused?: boolean } = {},
): Promise<boolean> {
  // NEO-370: identity-less work names the user to the login action; a
  // user-driven call leaves it to the identity it carries (its args stay
  // `{}`, exactly as before).
  const loginArgs = opts.explicitUserId ? { userId } : {};
  // NEO-278: checked BEFORE contending for the lock, so a suppressed refresh
  // costs one indexed query rather than a lock round-trip. Returning false
  // here lands on the same fallbacks a failed refresh does — the cached token
  // on the stale path, null on the mint path — both of which are safe and
  // neither of which writes anything.
  if (await inReauthBackoff(ctx, userId, site)) return false;

  // Contend for the per-(user, site) credential lock: a background refresh runs
  // the same login that writes a token to Secret Manager, so without this a
  // fetch-driven re-auth could re-mint a token right after a user Clear (the
  // same corruption class). On contention treat as refresh-failed (false) —
  // getSiteToken then falls back to the cached token or null, both safe.
  return withCredentialLock(ctx, userId, site, "test", async () => {
    try {
      if (site === "buysportscards") {
        const result = (await ctx.runAction(internal.credentials.authenticateBsc, {
          ...loginArgs,
          ...(opts.tokenRefused === true ? { tokenRefused: true } : {}),
        })) as {
          success: boolean;
        };
        return result.success;
      }
      if (site === "sportlots") {
        const result = (await ctx.runAction(internal.credentials.authenticateSportlots, loginArgs)) as {
          success: boolean;
        };
        return result.success;
      }
      if (site === "ebay") {
        // NEO-415: no login. The browser service renews the access token
        // with the stored refresh token (eBay's refresh grant) and stores
        // it; the caller re-reads the cached token. Already under the lock.
        return await refreshEbayToken(ctx, userId);
      }
      if (site === "myslabs") {
        // NEO-749: no login either. MySlabs' client-credentials grant has no
        // refresh token, so the browser service presents the stored key again
        // and stores the new 24 h bearer; the caller re-reads the cached token.
        return await refreshMyslabsToken(ctx, userId);
      }
      console.warn(`[refreshSiteToken] no refresh handler for site: ${site}`);
      return false;
    } catch (error) {
      console.error(`[refreshSiteToken] ${site} refresh threw:`, errorForLog(error));
      return false;
    }
  }, false);
}

/**
 * NEO-325 security follow-up — the ONLY way an adapter may force a re-auth
 * after the marketplace refused a request (BSC's 401 with a token our cache
 * still called fresh). It is `refreshSiteToken`, so the refresh inherits both
 * of that function's guards:
 *
 *   - the NEO-278 `inReauthBackoff` check: a session whose stored-session
 *     login answered `reauth_required` under 15 minutes ago is not logged in
 *     again, and
 *   - the per-(user, site) `withCredentialLock`: a refresh never runs beside
 *     another credential op (a Clear, a store, or a second refresh), which
 *     could otherwise interleave two Secret Manager writes for one key.
 *
 * Calling `authenticateBsc` / `authenticateSportlots` directly from an adapter
 * skipped both; a batch with two calls in flight then ran concurrent unlocked
 * logins. Answers `{ refreshed: false }` for a backoff skip, a busy lock, a
 * failed login or a paused marketplace alike (the caller fails its request
 * either way); `refreshed: true` means a login succeeded and the caller should
 * re-read the token. Never throws for a refresh failure.
 *
 * Writes credential status only, through the login it runs (`needsReauth`,
 * the NEO-278 stamp, the lock). Logs carry the platform and the outcome,
 * never a credential.
 */
export const refreshSiteTokenAfterRejection = internalAction({
  args: {
    site: v.union(v.literal("buysportscards"), v.literal("sportlots")),
  },
  returns: v.object({ refreshed: v.boolean() }),
  handler: async (ctx, args): Promise<{ refreshed: boolean }> => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) {
      throw new Error("Not authenticated");
    }
    // NEO-287 — a paused marketplace is never logged in to.
    if (isPlatformPaused(args.site)) return { refreshed: false };
    // NEO-483: the marketplace refused the cached token; see `refreshSiteToken`.
    return { refreshed: await refreshSiteToken(ctx, userId, args.site, { tokenRefused: true }) };
  },
});

/**
 * List all sites with stored credentials for the current user.
 */
export const listUserSites = action({
  args: {},
  returns: v.array(
    v.object({
      site: v.string(),
      hasCredentials: v.boolean(),
    }),
  ),
  handler: async (ctx): Promise<Array<{ site: string; hasCredentials: boolean }>> => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) return [];

    try {
      const keys = SUPPORTED_SITES.map((site) => credKey(site, userId));
      const response = await browserFetch(`/credentials/check`, {
        method: "POST",
        headers: await browserAuthHeaders(),
        body: JSON.stringify({ keys }),
      });

      if (!response.ok) return [];

      const data = await response.json() as { results: Record<string, boolean> };

      return SUPPORTED_SITES.map((site) => ({
        site,
        hasCredentials: data.results[credKey(site, userId)] || false,
      }));
    } catch (error) {
      console.error("Failed to list user credentials");
      return [];
    }
  },
});

/**
 * Test credentials for a site — dispatches to adapter test functions.
 */
export const testSiteCredentials = action({
  args: {
    site: v.string(),
  },
  returns: v.object({
    success: v.boolean(),
    message: v.string(),
    details: v.optional(v.string()),
  }),
  handler: async (ctx, args): Promise<{ success: boolean; message: string; details?: string }> => {
    console.log(`[testSiteCredentials] Starting credential test for site: ${args.site}`);
    const userId = await getCurrentUserId(ctx);
    if (!userId) {
      throw new Error("Not authenticated");
    }

    // Hold the per-(user, site) lock across the whole login round-trip (the
    // inner authenticate action, up to ~60s/attempt). The inner authenticate*
    // actions do NOT re-acquire — the lock is non-reentrant on the same key.
    return withCredentialLock(ctx, userId, args.site, "test", async () => {
      try {
        switch (args.site) {
          case "buysportscards": {
            console.log("[testSiteCredentials] Dispatching to authenticateBsc");
            const result = await ctx.runAction(
              internal.credentials.authenticateBsc,
              {},
            );
            console.log(`[testSiteCredentials] authenticateBsc returned: success=${result.success}`);
            return result;
          }

          case "sportlots": {
            console.log("[testSiteCredentials] Dispatching to authenticateSportlots");
            const result = await ctx.runAction(
              internal.credentials.authenticateSportlots,
              {},
            );
            console.log(`[testSiteCredentials] authenticateSportlots returned: success=${result.success}`);
            return result;
          }

          default:
            console.log(`[testSiteCredentials] Unsupported site: ${args.site}`);
            return {
              success: false,
              message: `Unsupported site: ${args.site}`,
            };
        }
      } catch (error) {
        console.error(
          `[testSiteCredentials] Error testing credentials for ${args.site}:`,
          errorForLog(error),
        );
        return {
          success: false,
          message: "Authentication test failed. Please check your credentials and try again.",
        };
      }
    }, {
      success: false,
      message: "Another credential operation is in progress — try again.",
    });
  },
});

// Shared login retry for the marketplace authenticate actions. Marketplace
// logins (BSC, SportLots) can transiently fail or be delayed — a dropped
// request, a slow page, a 503 while the browser service serializes Puppeteer
// logins, or a collision when concurrent workers log into the shared test
// account. Rather than surface the first failure (which fails the whole E2E
// flow), retry a few times with backoff spread across a wider window so a
// transient miss gets another shot. Returns the parsed success payload, or a
// failure with the last error detail after all attempts are exhausted.
// Sanitized login-failure diagnostics returned by the browser service (NEO-29
// observability). Never contains credentials/tokens — the browser service
// redacts them before returning. Forwarded to PostHog so we can spot long-term
// failure patterns (e.g. a CAPTCHA/challenge page served to the CI context).
type LoginDiagnostic = {
  url?: string;
  title?: string;
  challengeDetected?: boolean;
  snippet?: string;
};

async function loginWithRetry(
  loginUrl: string,
  key: string,
  label: string,
  // NEO-141: transient credentials for a connect-and-store. When present the
  // browser service logs in with THESE and persists only the resulting session
  // — the password is never written to Secret Manager and never leaves this
  // request. When absent the service falls back to the stored secret.
  transient?: { username: string; password: string },
  // NEO-483 (BSC only): the caller's token was just refused, so the service
  // must not answer from its cached-token check. Sent only when true; an
  // older service ignores the field.
  tokenRefused?: boolean,
): Promise<{ success: boolean; data: { success: boolean; message?: string; storeName?: string; sellerId?: string } | null; detail: string; diagnostic?: LoginDiagnostic; errorClass?: string }> {
  // Retry ONLY on 503 (browser service busy serializing Puppeteer logins) —
  // back off and wait our turn. Do NOT retry an actual login failure: a real
  // marketplace login takes ~30s, and retrying it just fires another login at
  // the same shared account. With 3 workers warming at once, retrying turned a
  // single hiccup into a sustained ~6-min burst of serialized BSC logins that
  // tripped BSC's bot protection (NEO-29 run 26610313677: 6 straight 500s, then
  // recovery) — the retry caused the failures it was meant to fix. So on any
  // non-503 failure we return immediately (with the diagnostic) — matching the
  // pre-NEO-29 behavior that ran green.
  const maxAttempts = BROWSER_LOGIN_MAX_ATTEMPTS;
  let detail = "no attempt made";
  let diagnostic: LoginDiagnostic | undefined;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const attemptStartedAt = Date.now();
    try {
      const headers = await browserAuthHeaders();
      const body = JSON.stringify({
        key,
        ...(transient ?? {}),
        ...(tokenRefused === true ? { tokenRefused: true } : {}),
      });
      // NEO-552: the login path calls `fetch` directly, so it carries the
      // fake-BSC guard itself. Checked on the path only (the body holds the
      // transient password and is never inspected or logged).
      assertBrowserTalksToFakeBsc(new URL(loginUrl).pathname, key, label);
      const response = await fetch(loginUrl, {
        method: "POST",
        headers,
        body,
        signal: AbortSignal.timeout(BROWSER_LOGIN_TIMEOUT_MS),
      });
      if (response.status === 429) {
        // NEO-321 follow-up — the browser service's limiter, not a login.
        logBrowserRateLimit(response, "/login", Date.now() - attemptStartedAt, {
          operation: label,
        });
      }
      if (response.ok) {
        const data = (await response.json().catch(() => ({ success: false }))) as {
          success: boolean;
          message?: string;
          storeName?: string;
          sellerId?: string;
          diagnostic?: LoginDiagnostic;
        };
        if (data.success) {
          return { success: true, data, detail: "ok" };
        }
        // Login ran and failed — do NOT retry (avoids hammering the account).
        if (data.diagnostic) diagnostic = data.diagnostic;
        return {
          success: false,
          data: null,
          detail: data.message || "login reported success=false",
          diagnostic,
        };
      }
      if (response.status === 503) {
        detail = "browser service busy (503)";
        console.log(`[${label}] 503 (attempt ${attempt}/${maxAttempts}) — backing off`);
        // NEO-321 follow-up — a wait WE add (5s, 10s, 15s), then give up.
        logMarketplaceLimiter({
          limiter: "browser_login_503_backoff",
          operation: label,
          waitedMs: attempt < maxAttempts ? BROWSER_LOGIN_BUSY_BACKOFF_MS * attempt : 0,
          outcome: attempt < maxAttempts ? "retrying" : "gave_up",
          attempt,
          maxAttempts,
        });
        if (attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, BROWSER_LOGIN_BUSY_BACKOFF_MS * attempt));
          continue;
        }
        return { success: false, data: null, detail, diagnostic };
      }
      // Any other non-OK (e.g. 500 from a failed/timed-out login) — capture the
      // diagnostic and return immediately, no retry.
      const err = (await response.json().catch(() => ({ error: response.statusText }))) as {
        error?: string;
        diagnostic?: LoginDiagnostic;
        // NEO-43: stable tag classified by the browser service at the true
        // point of failure, using the same vocabulary as its browser_login_call
        // log line. Preferred over re-deriving one here — BSC's caller-facing
        // error is the deliberately generic "Authentication failed", which
        // classifyAdapterError can only bucket as "other".
        error_class?: string;
      };
      if (err.diagnostic) diagnostic = err.diagnostic;
      detail = err.error || response.statusText;
      console.log(
        `[${label}] login failed: ${scrubLogText(detail)}` +
          (diagnostic?.challengeDetected ? " [challenge page detected]" : ""),
      );
      return { success: false, data: null, detail, diagnostic, errorClass: err.error_class };
    } catch (e) {
      // NEO-143: a contract-guard refusal is NOT a login failure and must not
      // be flattened into one. Returning success:false here would report "check
      // your username and password" for a request we deliberately never sent —
      // sending the user to change a password that is perfectly good, which is
      // precisely the kind of quiet misattribution the guard exists to remove.
      // Let it propagate to the action's catch, which renders the deploy-aware
      // message.
      if (e instanceof BrowserServiceOutdatedError) throw e;
      // NEO-552: likewise a fake-BSC guard refusal: nothing was sent.
      if (e instanceof FakeBscBrowserNotFakeError) throw e;
      // Network/timeout to the browser service — do not retry (avoid hammering).
      if (isAbortTimeout(e)) {
        // NEO-321 follow-up — our own 60s timer on the login call.
        logMarketplaceLimiter({
          limiter: "browser_login_timeout",
          operation: label,
          waitedMs: Date.now() - attemptStartedAt,
          timeoutMs: BROWSER_LOGIN_TIMEOUT_MS,
          outcome: "aborted",
        });
      }
      detail = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
      console.log(`[${label}] login request threw: ${errorForLog(e)}`);
      return { success: false, data: null, detail, diagnostic };
    }
  }
  return { success: false, data: null, detail, diagnostic };
}

/**
 * NEO-43 stable tag meaning "this session is dead and cannot be renewed from
 * what we hold — the user must sign in again". Emitted by the browser service
 * at the true point of failure (a BSC refresh grant rejected, or a SportLots
 * session dead with no transient password supplied). This is the authoritative
 * re-auth signal; do not try to re-derive it from message text.
 */
const REAUTH_REQUIRED = "reauth_required";

/**
 * NEO-281: "the marketplace didn't answer" — nothing is known about the user's
 * credentials, so the copy must not send them to their password.
 *
 * - `"other"`: the browser service's catch-all. It only ever arrives on a 5xx
 *   — every 422 is forced to `reauth_required` or `invalid_credentials` and
 *   every 400 to `bad_key_format` / `missing_key` / `invalid_credentials`
 *   (`loginFailureOutcome` in services/browser) — so on a login route it means
 *   "we could not complete the exchange and could not name why": the
 *   marketplace 5xx'd, rate-limited or timed out on every probe.
 * - `"timeout"`: the marketplace exchange timed out inside the service.
 * - `undefined`: the service never classified anything — the request to it
 *   threw (network, our 60s abort), or it stayed 503-busy through every retry.
 *
 * Every other class is a verdict the copy already handles: `reauth_required`
 * and `invalid_credentials` are about the credentials; `challenge` and
 * `automated_access` are the site turning us away (`SITE_SIDE_ERROR_CLASSES`,
 * NEO-288); `oom` / `bad_key_format` / `missing_key` keep their existing copy
 * deliberately. `applyLoginOutcome` writes nothing for any of the transient
 * cases.
 */
const TRANSIENT_ERROR_CLASSES: ReadonlySet<string | undefined> = new Set([
  "other",
  "timeout",
  undefined,
]);

function isTransientLoginFailure(errorClass: string | undefined): boolean {
  return TRANSIENT_ERROR_CLASSES.has(errorClass);
}

/**
 * NEO-288: "the marketplace turned US away" — it answered, but the refusal is
 * about NeonBinder's access, not about the user's password, so the copy must
 * not send them to their credentials either.
 *
 * - `"challenge"`: the site interposed a bot check or refused the login as a
 *   non-human request. For SportLots this now includes the refusal bodies it
 *   returns to automated sign-ins (`Invalid login request.`, `Security
 *   verification failed…`): the service's login diagnostic detects them as a
 *   challenge page and `loginFailureOutcome` then FORCES `error_class:
 *   "challenge"` whatever the adapter's error string was — the password was
 *   never evaluated.
 * - `"automated_access"`: the browser service's owner-issued automated-access
 *   key was refused or is missing on its side (a 502 on the login route). The
 *   user's credentials never reached the marketplace.
 *
 * Both are the site's decision about us, and both can clear without the user
 * doing anything. Nothing about the user's stored credentials is changed:
 * `hasCredentials` and `needsReauth` are left exactly as they were, and the
 * stored session, if any, stays put. The outcome rides the NEO-281 `transient`
 * path so every caller takes its existing "nothing changed" branch with the
 * per-site `siteMessage` in place of `transientMessage`. Additive: the service
 * already returned `error_class` as a free string, so no contract bump.
 */
const SITE_SIDE_ERROR_CLASSES: ReadonlySet<string> = new Set([
  "challenge",
  "automated_access",
]);

function isSiteSideLoginFailure(errorClass: string | undefined): boolean {
  return errorClass !== undefined && SITE_SIDE_ERROR_CLASSES.has(errorClass);
}

type SiteLoginOutcome = {
  success: boolean;
  message: string;
  details?: string;
  /** The browser service says only a fresh password can fix this. */
  reauthRequired: boolean;
  /**
   * NEO-281: the marketplace never answered; nothing is known about the
   * credentials and nothing was written. `message` already carries the
   * per-site `transientMessage`; callers that rewrite the failure copy must
   * keep it rather than blaming the user's password.
   *
   * NEO-288: also set when the marketplace answered by turning US away
   * (`isSiteSideLoginFailure`) — same "nothing is known, nothing was written"
   * contract, with `message` carrying the per-site `siteMessage` instead.
   */
  transient: boolean;
  /**
   * NEO-287: the operator has paused this marketplace. No login was attempted,
   * the browser service was never called, nothing was written and no PostHog
   * `credential_test_failed` was recorded — a pause is not a failure. `message`
   * carries the per-site `pausedMessage`; callers must return it verbatim.
   */
  paused: boolean;
};

/**
 * Run a marketplace login and record its NEO-43 instrumentation. Shared by
 * `saveCredentials` (with transient credentials — connect-and-store) and the
 * per-site authenticate* actions (without — the stored session path), so the
 * two can never drift apart on error classification, PostHog properties or
 * sellerId capture.
 *
 * Does NOT touch the credential lock: every caller already holds it.
 * Does NOT write credential status — see `applyLoginOutcome`, which callers
 * invoke separately so `saveCredentials` can decline to write anything at all
 * on failure.
 */
async function runSiteLogin(
  ctx: ActionCtx,
  userId: string,
  site: string,
  transient: { username: string; password: string } | undefined,
  label: string,
  // NEO-483: see `refreshSiteToken`. BSC only; ignored for every other site.
  opts: { tokenRefused?: boolean } = {},
): Promise<SiteLoginOutcome> {
  const cfg = SITE_LOGIN[site];
  if (!cfg) {
    return {
      success: false,
      message: `Unsupported site: ${site}`,
      reauthRequired: false,
      transient: false,
      paused: false,
    };
  }

  // NEO-287: every login path — `saveCredentials`, `testSiteCredentials` →
  // authenticate*, `refreshSiteToken` from `getSiteToken`, and the SportLots
  // adapter's forced re-auth — funnels through here, so this one check is the
  // whole "no fresh sign-ins while paused" guarantee. Checked before the
  // browser service is contacted and before any instrumentation: a paused
  // login is an operator decision, not a credential failure, so it must not
  // feed the NEO-43 failure rate. `applyLoginOutcome` writes nothing for it
  // (neither `success` nor `reauthRequired`), so `needsReauth` and the stored
  // session are untouched.
  if (isPlatformPaused(site)) {
    console.log(JSON.stringify({ msg: "marketplace_login_paused", site, op: label }));
    return {
      success: false,
      message: cfg.pausedMessage,
      reauthRequired: false,
      transient: false,
      paused: true,
    };
  }

  const key = credKey(site, userId);
  const startedAt = Date.now();
  const result = await loginWithRetry(
    `${browserUrl()}${cfg.path}`,
    key,
    label,
    transient,
    site === "buysportscards" && opts.tokenRefused === true ? true : undefined,
  );
  const durationMs = Date.now() - startedAt;

  if (!result.success || !result.data) {
    await recordCredentialTest(ctx, userId, false, {
      platform: cfg.platform,
      reason: result.detail,
      // Prefer the browser service's own tag; fall back to local
      // classification for failures it never got to answer — notably the
      // 60s AbortSignal timeout, which is the HANG case. A true hang
      // produces no browser_login_call log line at all, so this event is
      // the only record of it.
      error_class: result.errorClass ?? classifyAdapterError(result.detail),
      duration_ms: durationMs,
      ...sanitizeLoginDiagnostic(result.diagnostic),
    });
    // NEO-281: a marketplace that did not answer is not a user who typed the
    // wrong password. Same misattribution the ticket exists to remove.
    // NEO-288: neither is a marketplace that answered by turning US away
    // (challenge / automated_access). Both ride `transient: true` so callers
    // keep the copy as-is and write no credential status; only the message
    // differs — "didn't answer" versus "wouldn't let us in".
    const siteSideFailure = isSiteSideLoginFailure(result.errorClass);
    const transientFailure = siteSideFailure || isTransientLoginFailure(result.errorClass);
    return {
      success: false,
      message: siteSideFailure
        ? cfg.siteMessage
        : transientFailure
          ? cfg.transientMessage
          : cfg.failureMessage,
      reauthRequired: result.errorClass === REAUTH_REQUIRED,
      transient: transientFailure,
      paused: false,
    };
  }

  const loginResult = result.data;

  // Persist the BSC seller id, read live from BSC's profile inside this
  // login, on the user's profile. It is never taken from env or config. This
  // runs before the caller writes the credential status (connectAndStore's
  // `updateSiteCredentialStatus`, which starts listing), so a save that
  // returns the id has it saved before listing turns on.
  //
  // NEO-483: the read is best-effort. A password login can succeed without an
  // id (a stalled or reshaped profile read), and a token renewal or silent
  // re-authorize never reads it. Then nothing is stored here, and for an
  // owner who already lists on BSC with no account stored, the background
  // read (`bscSellerId.ts`) is armed to start in 30 s. A first save is armed
  // by listing setup instead (`listingSync.setUpListing`), since the owner
  // does not list yet at this point. The drain never reads the id live; it
  // waits (`awaitingSeller`) until the account lands.
  //
  // NEO-483 audit: only a password sign-in (`transient` set: the collector's
  // Connect/save, or the testing seed's store, which stands in for one) is a
  // user action. A renewal, a silent re-authorize and Test Credentials run
  // on the stored session and arm WITHOUT `userAction`, so a chain that gave
  // up or found no seller profile cools down instead of being restarted by
  // every hourly renewal (`ensureBscSellerIdFetch`, `coolingDown`).
  let sellerFetch: "started" | "inFlight" | "coolingDown" | "notListing" | "known" | "notArmed" | null = null;
  if (site === "buysportscards") {
    if (loginResult.sellerId) {
      await ctx.runMutation(internal.userProfile.setMarketplaceAccountIdInternal, {
        userId,
        site: "buysportscards",
        accountId: loginResult.sellerId,
      });
    } else {
      try {
        // The default first wait (30 s) applies.
        sellerFetch = await ctx.runMutation(internal.bscSellerId.ensureFetch, {
          ownerId: userId,
          ...(transient !== undefined ? { userAction: true } : {}),
        });
      } catch {
        sellerFetch = "notArmed";
        // Arming the read never fails a login; the next drain claim re-arms it.
        console.warn(
          JSON.stringify({ msg: "bsc_seller_id_fetch", platform: "bsc", operation: "ensure", outcome: "not_armed" }),
        );
      }
    }
  }

  // NEO-43: the success counterpart. Without it only an absolute failure
  // count is computable, never a rate.
  await recordCredentialTest(ctx, userId, true, {
    platform: cfg.platform,
    duration_ms: durationMs,
  });

  return {
    success: true,
    message:
      site === "buysportscards" && !loginResult.storeName ? bscUnconfirmedSuccessMessage(sellerFetch) : cfg.successMessage,
    details: loginResult.storeName ? `Store: ${loginResult.storeName}` : undefined,
    reauthRequired: false,
    transient: false,
    paused: false,
  };
}

/**
 * NEO-483 audit (security note 2): a BSC sign-in that came back without a
 * store name did not have its token confirmed by BSC's profile read: either
 * the read stalled (the browser service serves the cached token unchecked)
 * or the session was renewed, which never reads the profile. "Authenticated
 * successfully" overstates that, so Test Credentials says what is known.
 * "We'll keep checking" only when the background seller-account read is
 * actually running for this owner (`started` / `inFlight`).
 */
function bscUnconfirmedSuccessMessage(
  sellerFetch: "started" | "inFlight" | "coolingDown" | "notListing" | "known" | "notArmed" | null,
): string {
  const checking = sellerFetch === "started" || sellerFetch === "inFlight";
  return checking
    ? "Your saved BuySportsCards sign-in is in place. Couldn't confirm your store name right now; we'll keep checking."
    : "Your saved BuySportsCards sign-in is in place. Couldn't confirm your store name right now; test again in a few minutes.";
}

/**
 * Reflect a login outcome onto the user's credential status.
 *
 * - Success → `hasCredentials: true` AND `needsReauth` cleared. This is the
 *   NEO-140 self-recovery requirement: a user whose flag was wrongly wiped
 *   used to be able to authenticate successfully and STILL see "no
 *   credentials", because neither authenticate* action ever wrote the flag
 *   back. Now any successful login re-asserts it.
 * - `reauth_required` → FLAG, never delete. The secret is still there.
 * - Any other failure → write nothing. A transient marketplace hiccup is not
 *   evidence about what we have stored.
 */
async function applyLoginOutcome(
  ctx: Pick<ActionCtx, "runMutation">,
  userId: string,
  site: string,
  outcome: SiteLoginOutcome,
): Promise<void> {
  if (outcome.success) {
    await ctx.runMutation(internal.userProfile.updateSiteCredentialStatus, {
      userId,
      site,
      hasCredentials: true,
      needsReauth: false,
    });
    return;
  }
  if (outcome.reauthRequired) {
    await ctx.runMutation(internal.userProfile.setSiteReauthState, {
      userId,
      site,
      needsReauth: true,
    });
  }
}

/**
 * Re-authenticate BSC from the STORED session via the browser service, which
 * renews (BSC refresh grant) or re-logs-in and writes the new token back to
 * Secret Manager. No password is involved — NEO-141 stopped storing one; a
 * session that cannot be renewed comes back as `error_class: "reauth_required"`
 * and flags `needsReauth` instead of destroying credential status (NEO-140).
 *
 * On success this re-asserts `hasCredentials: true` and clears `needsReauth`,
 * so a user whose flag was wrongly wiped recovers just by authenticating.
 *
 * NEO-20: internalAction. Frontend triggers a re-auth via the public
 * testSiteCredentials wrapper, never directly. Direct invocation would
 * expose the success/sellerId metadata to unauthorized callers.
 */
export const authenticateBsc = internalAction({
  // NEO-370 — `userId` is passed only by identity-less work (a scheduled
  // listing drain or order poll, through `refreshSiteTokenForUser`); a
  // user-driven call sends `{}` and is the caller's identity, as before.
  // NEO-483 — `tokenRefused`: set only by `refreshSiteToken` answering a BSC
  // refusal of the cached token (see there).
  args: { userId: v.optional(v.string()), tokenRefused: v.optional(v.boolean()) },
  returns: v.object({
    success: v.boolean(),
    message: v.string(),
    details: v.optional(v.string()),
  }),
  handler: async (ctx, args): Promise<{ success: boolean; message: string; details?: string }> => {
    console.log("[authenticateBsc] Starting BSC authentication");
    // Throws for no user at all, and for an identity naming another user.
    const userId = await actingUserId(ctx, args.userId);

    try {
      console.log(
        `[authenticateBsc] Using browser URL: ${browserUrl()}, calling POST /login/bsc`,
      );

      // Log in via the browser service using the STORED session (no transient
      // credentials — this action is the re-auth/verify path, not a connect).
      const outcome = await runSiteLogin(
        ctx,
        userId,
        "buysportscards",
        undefined,
        "authenticateBsc",
        { tokenRefused: args.tokenRefused === true },
      );
      await applyLoginOutcome(ctx, userId, "buysportscards", outcome);

      return {
        success: outcome.success,
        message: outcome.message,
        details: outcome.details,
      };
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unknown error";
      await recordCredentialTest(ctx, userId, false, {
        platform: "buysportscards",
        reason: detail,
        error_class: classifyAdapterError(detail),
      });
      console.error("Failed to authenticate BSC");
      return {
        success: false,
        message: "BSC authentication failed. Please try again.",
      };
    }
  },
});

/**
 * Re-authenticate SportLots from the STORED session via the browser service,
 * which revalidates (or re-establishes) the session cookie and stores it back
 * in Secret Manager. See authenticateBsc for the NEO-140/NEO-141 semantics —
 * same self-recovery on success, same flag-don't-delete on reauth_required.
 *
 * NEO-20: internalAction. Triggered indirectly by the frontend through
 * testSiteCredentials; never invoked over Convex RPC.
 */
export const authenticateSportlots = internalAction({
  // NEO-370 — see `authenticateBsc`.
  args: { userId: v.optional(v.string()) },
  returns: v.object({
    success: v.boolean(),
    message: v.string(),
    details: v.optional(v.string()),
  }),
  handler: async (ctx, args): Promise<{ success: boolean; message: string; details?: string }> => {
    // Throws for no user at all, and for an identity naming another user.
    const userId = await actingUserId(ctx, args.userId);

    try {
      // Stored-session path — see authenticateBsc.
      const outcome = await runSiteLogin(
        ctx,
        userId,
        "sportlots",
        undefined,
        "authenticateSportlots",
      );
      await applyLoginOutcome(ctx, userId, "sportlots", outcome);

      return {
        success: outcome.success,
        message: outcome.message,
        details: outcome.details,
      };
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unknown error";
      await recordCredentialTest(ctx, userId, false, {
        platform: "sportlots",
        reason: detail,
        error_class: classifyAdapterError(detail),
      });
      console.error("Failed to authenticate SportLots");
      return {
        success: false,
        message: "SportLots authentication failed. Please try again.",
      };
    }
  },
});

// ─── NEO-415: eBay (OAuth, no password) ──────────────────────────────────────
//
// eBay signs in through eBay's own consent page, never with a username and
// password, so it has no SITE_LOGIN row. The browser service holds the client
// secret and the refresh token and does every token exchange:
//   POST /oauth/ebay/connect  {key, code | refreshToken, expectEbayUserId?}
//                             → 200 {username, ebayUserId, environment, expiresAt}
//                             | 409 account_mismatch (expectEbayUserId differs; nothing stored)
//   POST /oauth/ebay/refresh  {key}                      → {token, expiresAt}
//   POST /webhooks/ebay/verify {signatureHeader, body}   → 200 {valid}
//                             | 502 ebay_unavailable | 503 ebay_not_configured
// Reading the token is the existing `GET /credentials/<key>/token`, and
// disconnect is the existing `DELETE /credentials/<key>`. Every one runs under
// the per-(user, "ebay") credential lock. Errors are `{error_class}` from a
// closed set; a 404 whose body is not that JSON is an older service without
// the route ("service not ready"), never absence. A 500 `internal` is the
// service's own store fault: transient, never a reason to ask for a fresh
// connection.

/** What an eBay connect can come back with (NB-side words, never eBay's). */
export type EbayConnectError =
  | "busy"
  | "notConfigured"
  | "consentRefused"
  | "unavailable"
  | "serviceNotReady"
  | "badRequest"
  | "internal"
  /** A different eBay seller than the one NB's listings sit on. */
  | "accountSwitch"
  /** The service's eBay environment is not this deployment's. */
  | "environmentMismatch";

const ebayConnectErrorValidator = v.union(
  v.literal("accountSwitch"),
  v.literal("environmentMismatch"),
  v.literal("busy"),
  v.literal("notConfigured"),
  v.literal("consentRefused"),
  v.literal("unavailable"),
  v.literal("serviceNotReady"),
  v.literal("badRequest"),
  v.literal("internal"),
);

/** The browser service's `error_class`, or null when the body is not that JSON. */
async function serviceErrorClass(response: Response): Promise<string | null> {
  const body = (await response.json().catch(() => null)) as { error_class?: unknown } | null;
  return body && typeof body.error_class === "string" ? body.error_class.slice(0, 40) : null;
}

function logEbayCredentialCall(operation: string, startedAt: number, outcome: string, httpStatus?: number): void {
  console.log(
    JSON.stringify({
      msg: "ebay_credential_call",
      platform: "ebay",
      operation,
      outcome,
      ...(httpStatus !== undefined ? { httpStatus } : {}),
      durationMs: Date.now() - startedAt,
    }),
  );
}

/** Account id shape `userProfile.setMarketplaceAccountIdInternal` accepts for eBay. */
const EBAY_USER_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

type EbayConnectResult = { ok: true; username: string; ebayUserId: string } | { ok: false; error: EbayConnectError };

/** Pages of stale link rows a connect clears before listing starts (200 rows a page). */
const MAX_STALE_LINK_PAGES = 100;

/**
 * Best effort: a session the service stored but NB refused (`DELETE
 * /credentials/<key>`; already under the lock), and the saved sign-in with
 * it, so no flag claims a session that is gone. Logged; never throws.
 */
async function discardEbaySession(ctx: Pick<ActionCtx, "runMutation">, userId: string, reason: string): Promise<void> {
  const startedAt = Date.now();
  try {
    const response = await browserFetch(`/credentials/${credKey("ebay", userId)}`, {
      method: "DELETE",
      headers: await browserAuthHeaders(),
    });
    logEbayCredentialCall(`discard_${reason}`, startedAt, response.ok ? "ok" : "http_error", response.status);
    if (!response.ok && response.status !== 404) return;
  } catch {
    logEbayCredentialCall(`discard_${reason}`, startedAt, "network");
    return;
  }
  await ctx.runMutation(internal.userProfile.removeSiteCredentialStatus, { userId, site: "ebay" });
}

/**
 * NEO-555 — the `environment` a connect answer must carry to be kept. The
 * deployment's own environment, compared strictly: `"fake"` is expected ONLY
 * when this deployment is in fake mode (`config.environment === "fake"`, which
 * `ebayConfig()` grants only beside a test deployment and a fake BSC target),
 * and a deployment on the sandbox or production never accepts a `"fake"`
 * echo. That is what stops a bare key's session being kept on the strength of
 * a fake answer (B1 security audit).
 */
export function expectedConnectEnvironment(config: { environment: "sandbox" | "production" | "fake" }): string {
  return config.environment;
}

/**
 * Exchanges a consent `code` (or, sandbox testing deployments only, a
 * refresh token minted out of band) for a stored eBay session, then records
 * the connection: the seller's immutable eBay user id
 * (`marketplaceAccountIds.ebayUserId`, the seller-conflict key), the display
 * username, and the saved sign-in, which starts listing
 * (`updateSiteCredentialStatus` → `listingSync.setUpListing`, or the E2E
 * marker for `listing: "testOff"`).
 *
 * Account switches: while NB's link rows sit on the profile's account, or the
 * saved sign-in is working (a reconnect, NEO-1124), the service is told to
 * accept only that seller (`expectEbayUserId`; `409 account_mismatch` stores
 * nothing), and `ebayConnect.recordEbayConnection` checks again before writing
 * the id. Any refusal AFTER the service stored a session (no usable user id,
 * an environment that is not this deployment's, the record refusing or
 * throwing) discards that session. Except on a reconnect over a working
 * sign-in: there an unreadable answer or a failed record leaves it in place,
 * since what the service stored can only be that same seller's session.
 *
 * `askedShipped`: the consent asked for the shipping scope (NEO-1124).
 */
export const connectEbay = internalAction({
  args: {
    userId: v.string(),
    code: v.optional(v.string()),
    refreshToken: v.optional(v.string()),
    listing: v.union(v.literal("save"), v.literal("testOff")),
    askedShipped: v.optional(v.boolean()),
  },
  returns: v.union(
    v.object({ ok: v.literal(true), username: v.string(), ebayUserId: v.string() }),
    v.object({ ok: v.literal(false), error: ebayConnectErrorValidator }),
  ),
  handler: async (ctx, args): Promise<EbayConnectResult> => {
    if ((args.code === undefined) === (args.refreshToken === undefined)) {
      return { ok: false, error: "badRequest" };
    }
    if (args.refreshToken !== undefined && !process.env.TESTING_RESET_SECRET) {
      throw new Error("Seeding an eBay connection is not enabled on this deployment");
    }
    if (args.refreshToken !== undefined && ebayConfig()?.environment !== "sandbox") {
      throw new Error("Seeding an eBay connection needs the eBay sandbox");
    }
    const config = ebayConfig();
    if (!config || !ebayConfigured()) return { ok: false, error: "notConfigured" };
    const grant = args.code !== undefined ? { code: args.code } : { refreshToken: args.refreshToken as string };
    if ((grant.code ?? grant.refreshToken ?? "").length > 4096) return { ok: false, error: "badRequest" };
    return await withCredentialLock<EbayConnectResult>(
      ctx,
      args.userId,
      "ebay",
      "store",
      async () => {
        const startedAt = Date.now();
        const guard: { expectEbayUserId: string | null; working: boolean } = await ctx.runQuery(
          internal.ebayConnect.connectGuard,
          { ownerId: args.userId },
        );
        // A reconnect over a working sign-in: the service stores nothing but
        // that seller's session, so a failure after it never discards it.
        const keepOnFailure = guard.working && guard.expectEbayUserId !== null;
        let response: Response;
        try {
          response = await browserFetch("/oauth/ebay/connect", {
            method: "POST",
            headers: { ...(await browserAuthHeaders()), "Content-Type": "application/json" },
            body: JSON.stringify({
              key: credKey("ebay", args.userId),
              ...grant,
              ...(guard.expectEbayUserId !== null ? { expectEbayUserId: guard.expectEbayUserId } : {}),
            }),
          });
        } catch {
          logEbayCredentialCall("connect", startedAt, "network");
          return { ok: false, error: "unavailable" };
        }
        if (!response.ok) {
          const errorClass = await serviceErrorClass(response);
          logEbayCredentialCall("connect", startedAt, errorClass ?? "unreadable", response.status);
          if (response.status === 404 && errorClass === null) return { ok: false, error: "serviceNotReady" };
          if (response.status === 409 && errorClass === "account_mismatch") return { ok: false, error: "accountSwitch" };
          if (errorClass === "consent_refused") return { ok: false, error: "consentRefused" };
          if (errorClass === "ebay_not_configured") return { ok: false, error: "notConfigured" };
          if (errorClass === "bad_request") return { ok: false, error: "badRequest" };
          if (errorClass === "internal") return { ok: false, error: "internal" };
          return { ok: false, error: "unavailable" };
        }
        // From here the service has stored a session: every refusal discards it.
        const body = (await response.json().catch(() => null)) as
          | { username?: unknown; ebayUserId?: unknown; environment?: unknown }
          | null;
        const username = typeof body?.username === "string" ? body.username.trim().slice(0, 64) : "";
        const ebayUserId = typeof body?.ebayUserId === "string" ? body.ebayUserId.trim() : "";
        if (!EBAY_USER_ID_RE.test(ebayUserId)) {
          // NB cannot tell whose session it is, so it cannot check
          // one-owner-per-account: refuse to keep it.
          logEbayCredentialCall("connect", startedAt, "no_user_id", response.status);
          if (!keepOnFailure) await discardEbaySession(ctx, args.userId, "no_user_id");
          return { ok: false, error: "unavailable" };
        }
        if (body?.environment !== expectedConnectEnvironment(config)) {
          // A session from the other eBay (sandbox vs production vs the
          // fake) than the one this deployment lists on: its ids mean
          // nothing here.
          logEbayCredentialCall("connect", startedAt, "environment_mismatch", response.status);
          await discardEbaySession(ctx, args.userId, "environment_mismatch");
          return { ok: false, error: "environmentMismatch" };
        }
        const displayName = username.length > 0 ? username : ebayUserId;
        let recorded: { kind: "accountSwitch" } | { kind: "recorded"; staleLinks: boolean };
        try {
          recorded = await ctx.runMutation(internal.ebayConnect.recordEbayConnection, {
            ownerId: args.userId,
            ebayUserId,
            ebayUsername: displayName,
            ...(args.askedShipped === true ? { askedShipped: true } : {}),
          });
        } catch {
          logEbayCredentialCall("connect", startedAt, "record_failed", response.status);
          if (!keepOnFailure) await discardEbaySession(ctx, args.userId, "record_failed");
          return { ok: false, error: "internal" };
        }
        if (recorded.kind === "accountSwitch") {
          logEbayCredentialCall("connect", startedAt, "account_switch", response.status);
          await discardEbaySession(ctx, args.userId, "account_switch");
          return { ok: false, error: "accountSwitch" };
        }
        if (recorded.staleLinks) {
          // Link rows left from the account a Disconnect could not fully
          // end: their offer ids mean nothing on this account, so they are
          // deleted (accepted in security review: those listings stay up on
          // the old account, and Disconnect told the collector how many).
          let pages = 0;
          for (let cursor: string | null = null; pages < MAX_STALE_LINK_PAGES; pages += 1) {
            const page: { cursor: string; isDone: boolean } = await ctx.runMutation(
              internal.ebayConnect.purgeEbayLinksPage,
              { ownerId: args.userId, keepLive: false, cursor },
            );
            if (page.isDone) break;
            cursor = page.cursor;
          }
          logEbayCredentialCall("connect_stale_links", startedAt, "cleared");
        }
        logEbayCredentialCall("connect", startedAt, "ok", response.status);
        await ctx.runMutation(internal.userProfile.updateSiteCredentialStatus, {
          userId: args.userId,
          site: "ebay",
          hasCredentials: true,
          needsReauth: false,
          listing: args.listing,
        });
        return { ok: true, username: displayName, ebayUserId };
      },
      { ok: false, error: "busy" },
    );
  },
});

/**
 * Deletes the stored eBay session (`DELETE /credentials/<key>`; a 404 is
 * already gone) and clears the saved sign-in, which stops listing there
 * (`removeSiteCredentialStatus` → `listingOutbox.stopListingForSite`). What
 * eBay lists is left as it is. Under the credential lock.
 */
export const disconnectEbay = internalAction({
  args: { userId: v.string() },
  returns: v.object({ ok: v.boolean() }),
  handler: async (ctx, args): Promise<{ ok: boolean }> => {
    return await withCredentialLock(
      ctx,
      args.userId,
      "ebay",
      "delete",
      async () => {
        const startedAt = Date.now();
        try {
          const response = await browserFetch(`/credentials/${credKey("ebay", args.userId)}`, {
            method: "DELETE",
            headers: await browserAuthHeaders(),
          });
          logEbayCredentialCall("disconnect", startedAt, response.ok ? "ok" : "http_error", response.status);
          if (!response.ok && response.status !== 404) return { ok: false };
        } catch {
          logEbayCredentialCall("disconnect", startedAt, "network");
          return { ok: false };
        }
        await ctx.runMutation(internal.userProfile.removeSiteCredentialStatus, { userId: args.userId, site: "ebay" });
        return { ok: true };
      },
      { ok: false },
    );
  },
});

/** Time Disconnect spends taking listings down under the lock (the lock's lease is 5 minutes). */
const EBAY_WITHDRAW_BUDGET_MS = 3 * 60 * 1000;
/** A cached eBay access token closer than this to expiring is renewed before Disconnect uses it. */
const EBAY_TOKEN_MIN_LIFE_MS = 5 * 60 * 1000;

/**
 * An eBay access token for work that already holds the owner's credential
 * lock (Disconnect): the cached one, renewed first (`refreshEbayToken`, no
 * second lock) when it is missing or about to lapse. Null when there is
 * none to be had.
 */
async function ebayTokenUnderLock(ctx: Pick<ActionCtx, "runMutation">, userId: string): Promise<string | null> {
  const cached = await readCachedToken("ebay", userId).catch(() => null);
  if (cached === "not_found") return null;
  const fresh =
    cached !== null && (cached.expiresAt === undefined || cached.expiresAt - Date.now() > EBAY_TOKEN_MIN_LIFE_MS);
  if (fresh) return cached.token;
  if (!(await refreshEbayToken(ctx, userId))) return cached?.token ?? null;
  const renewed = await readCachedToken("ebay", userId).catch(() => null);
  return renewed !== null && renewed !== "not_found" ? renewed.token : null;
}

/**
 * Withdraws every live NB listing on the owner's eBay account and marks each
 * link ended, a page at a time (`ebayConnect.liveEbayLinksPage`,
 * `ebayConnect.markEbayLinksEnded`). `session` null (eBay paused, not wired,
 * no token): nothing is sent and every live listing counts as not ended.
 * Returns how many were ended and how many are still live.
 */
async function withdrawLiveEbayListings(
  ctx: Pick<ActionCtx, "runQuery" | "runMutation" | "runAction">,
  userId: string,
  session: EbaySellerSession | null,
): Promise<{ ended: number; notEnded: number }> {
  const startedAt = Date.now();
  let ended = 0;
  let notEnded = 0;
  for (let cursor: string | null = null; ; ) {
    const page: { offers: Array<{ sku: string; offerId: string }>; cursor: string; isDone: boolean } =
      await ctx.runQuery(internal.ebayConnect.liveEbayLinksPage, { ownerId: userId, cursor });
    const endedSkus: string[] = [];
    for (const offer of page.offers) {
      if (!session || session.dead || Date.now() - startedAt > EBAY_WITHDRAW_BUDGET_MS) {
        notEnded += 1;
        continue;
      }
      const r = await withdrawOffer(ctx, session, offer.offerId);
      // 404: eBay no longer has it live.
      if (r.ok || r.failure.httpStatus === 404) endedSkus.push(offer.sku);
      else notEnded += 1;
    }
    if (endedSkus.length > 0) {
      await ctx.runMutation(internal.ebayConnect.markEbayLinksEnded, { ownerId: userId, skus: endedSkus });
      ended += endedSkus.length;
    }
    if (page.isDone) break;
    cursor = page.cursor;
  }
  return { ended, notEnded };
}

/** NEO-1118: how long Disconnect waits on eBay for the whole order-notice step. */
const EBAY_ORDER_NOTICE_DROP_MS = 10_000;

/**
 * NEO-1118: ends this seller's order-notice subscriptions (NEO-1124: the
 * shipped one too, whatever the switch says now) while Disconnect
 * still holds a token. Best effort: it never fails Disconnect, and a
 * subscription left behind sends notices that match no profile. Every call
 * together is held to `EBAY_ORDER_NOTICE_DROP_MS`, so a slow eBay cannot hold
 * Disconnect or its credential lock. Nothing is asked while order notices are
 * off (no destination id).
 */
async function dropOrderNoticeSubscription(
  ctx: Pick<ActionCtx, "runAction">,
  session: EbaySellerSession | null,
): Promise<void> {
  if (!session || session.dead || ebayOrderNoticeDestinationId() === null) return;
  const startedAt = Date.now();
  let ok = false;
  const deadline = startedAt + EBAY_ORDER_NOTICE_DROP_MS;
  try {
    const listed = await getSubscriptions(ctx, session, deadline);
    if (listed.ok) {
      ok = true;
      for (const subscription of listed.value) {
        if (subscription.topicId !== EBAY_ORDER_NOTICE_TOPIC && subscription.topicId !== EBAY_SHIPPED_NOTICE_TOPIC) continue;
        const dropped = await deleteSubscription(ctx, session, subscription.subscriptionId, deadline);
        ok = ok && dropped.ok;
      }
    }
  } catch {
    ok = false;
  }
  logEbayCredentialCall("disconnect_order_notice", startedAt, ok ? "ok" : "failed");
}

/**
 * Disconnect, all under the owner's eBay credential lock (`delete`), so no
 * publish's token refresh or second connect runs beside it: every live NB
 * listing is withdrawn on eBay and marked ended, the order-notice
 * subscription is dropped (NEO-1118, best effort), the stored session goes
 * (`DELETE /credentials/<key>`; 404 is already gone) with the saved sign-in,
 * the link rows go except any still live, and the settings and the profile's
 * eBay user id go (`ebayConnect.forgetEbayConnection`). The caller stopped
 * listing first. A session that will not delete changes nothing more:
 * `ok: false`. `notEnded`: listings still live on eBay.
 */
export const disconnectEbayAndWithdraw = internalAction({
  args: { userId: v.string() },
  returns: v.object({ ok: v.boolean(), notEnded: v.number() }),
  handler: async (ctx, args): Promise<{ ok: boolean; notEnded: number }> => {
    return await withCredentialLock<{ ok: boolean; notEnded: number }>(
      ctx,
      args.userId,
      "ebay",
      "delete",
      async () => {
        const startedAt = Date.now();
        const config = ebayConfig();
        let session: EbaySellerSession | null = null;
        if (config && !isPlatformPaused("ebay")) {
          const token = await ebayTokenUnderLock(ctx, args.userId);
          // Renewed just now (or fresh): a 401 is final, never a second refresh under this lock.
          if (token) session = { ownerId: args.userId, token, config, reauthAttempted: true, dead: false };
        }
        const withdrawn = await withdrawLiveEbayListings(ctx, args.userId, session);
        logEbayCredentialCall("disconnect_withdraw", startedAt, session ? "ok" : "no_session");
        await dropOrderNoticeSubscription(ctx, session);
        try {
          const response = await browserFetch(`/credentials/${credKey("ebay", args.userId)}`, {
            method: "DELETE",
            headers: await browserAuthHeaders(),
          });
          logEbayCredentialCall("disconnect", startedAt, response.ok ? "ok" : "http_error", response.status);
          if (!response.ok && response.status !== 404) return { ok: false, notEnded: withdrawn.notEnded };
        } catch {
          logEbayCredentialCall("disconnect", startedAt, "network");
          return { ok: false, notEnded: withdrawn.notEnded };
        }
        await ctx.runMutation(internal.userProfile.removeSiteCredentialStatus, { userId: args.userId, site: "ebay" });
        let keptLive = 0;
        for (let cursor: string | null = null; ; ) {
          const page: { cursor: string; isDone: boolean; keptLive: number } = await ctx.runMutation(
            internal.ebayConnect.purgeEbayLinksPage,
            { ownerId: args.userId, keepLive: true, cursor },
          );
          keptLive += page.keptLive;
          if (page.isDone) break;
          cursor = page.cursor;
        }
        await ctx.runMutation(internal.ebayConnect.forgetEbayConnection, { ownerId: args.userId });
        return { ok: true, notEnded: keptLive };
      },
      { ok: false, notEnded: 0 },
    );
  },
});

/**
 * NEO-415: asks the browser service whether an eBay Notification API push
 * is really from eBay (`POST /webhooks/ebay/verify`; the service holds the
 * app credentials eBay's public key needs). `body` is the raw request text
 * as Convex received it. `unavailable` covers the service or eBay being
 * down, an older service, and an answer NB cannot read: the caller answers
 * eBay with a 500 so eBay retries.
 *
 * NEO-1118: `allowFake` adds `fake: true` to the request, on a fake-mode
 * deployment only, so the service checks against the fake eBay's key. Only
 * the order-notice endpoint passes it; the account-deletion handler never
 * does.
 */
export const verifyEbayNotification = internalAction({
  args: { signatureHeader: v.string(), body: v.string(), allowFake: v.optional(v.boolean()) },
  returns: v.union(v.literal("valid"), v.literal("invalid"), v.literal("unavailable"), v.literal("notConfigured")),
  handler: async (_ctx, args): Promise<"valid" | "invalid" | "unavailable" | "notConfigured"> => {
    const startedAt = Date.now();
    let response: Response;
    try {
      response = await browserFetch("/webhooks/ebay/verify", {
        method: "POST",
        headers: { ...(await browserAuthHeaders()), "Content-Type": "application/json" },
        body: ebayVerifyRequestJson(args.signatureHeader, args.body, args.allowFake === true),
      });
    } catch {
      logEbayCredentialCall("verify_notification", startedAt, "network");
      return "unavailable";
    }
    if (response.ok) {
      const body = (await response.json().catch(() => null)) as { valid?: unknown } | null;
      const verdict = body?.valid === true ? "valid" : body?.valid === false ? "invalid" : "unavailable";
      logEbayCredentialCall("verify_notification", startedAt, verdict, response.status);
      return verdict;
    }
    const errorClass = await serviceErrorClass(response);
    logEbayCredentialCall("verify_notification", startedAt, errorClass ?? "unreadable", response.status);
    if (response.status === 503 && errorClass === "ebay_not_configured") return "notConfigured";
    // 400 means NB sent a shape the service refuses (a bug on our side, not
    // a verdict on the notice); 502 is eBay unreachable.
    return "unavailable";
  },
});

/**
 * The eBay branch of `refreshSiteToken` (already under the credential lock):
 * asks the browser service to renew the access token. True when it did; a
 * `reauth_required` answer (eBay refused the refresh token, or none is
 * stored) flags `needsReauth`; anything else (not configured, eBay or the
 * store down, an older service) is a failed refresh that writes nothing.
 */
async function refreshEbayToken(
  ctx: Pick<ActionCtx, "runMutation">,
  userId: string,
): Promise<boolean> {
  if (!ebayConfigured()) return false;
  const startedAt = Date.now();
  let response: Response;
  try {
    response = await browserFetch("/oauth/ebay/refresh", {
      method: "POST",
      headers: { ...(await browserAuthHeaders()), "Content-Type": "application/json" },
      body: JSON.stringify({ key: credKey("ebay", userId) }),
    });
  } catch {
    logEbayCredentialCall("refresh", startedAt, "network");
    return false;
  }
  if (response.ok) {
    await response.text().catch(() => "");
    logEbayCredentialCall("refresh", startedAt, "ok", response.status);
    await ctx.runMutation(internal.userProfile.setSiteReauthState, { userId, site: "ebay", needsReauth: false });
    return true;
  }
  const errorClass = await serviceErrorClass(response);
  logEbayCredentialCall("refresh", startedAt, errorClass ?? "unreadable", response.status);
  if (response.status === 401 && errorClass === "reauth_required") {
    await ctx.runMutation(internal.userProfile.setSiteReauthState, { userId, site: "ebay", needsReauth: true });
  }
  return false;
}

// ─── NEO-749: MySlabs (an API key, no password, no consent page) ─────────────
//
// A MySlabs seller pastes the ONE key MySlabs hands out (a base64 of
// `client_id:client_secret`, from https://www.myslabs.com/api/v2/keys; NB never
// fetches it). The browser service holds it in Secret Manager and does every
// token exchange; Convex never stores, returns or logs it:
//   POST /myslabs/connect  {key: <secret id>, myslabsKey: <pasted string>}
//                          → 200 {accountKey, expiresAt}
//                          | 400 bad_request | 401 invalid_client | 403 not_seller
//                          | 502/503 unavailable | 500 internal
//   POST /myslabs/refresh  {key}                  → {token, expiresAt}
// Reading the 24 h bearer is the existing `GET /credentials/<key>/token`, and
// disconnect is the existing `DELETE /credentials/<key>`. Every one runs under
// the per-(user, "myslabs") credential lock. Both /myslabs/ routes need the
// service's `contractVersion` to be 3 or more (`assertBrowserSupportsMyslabs`).
// `accountKey` (sha256 hex of the client id) is the one-owner-per-account key,
// stored on the profile (`marketplaceAccountIds.myslabsAccountKey`); the check
// itself is `listingSync.setUpListing` (`sellerAccountHolder`), as for eBay.

/** What a MySlabs connect can come back with (NB-side words, never MySlabs'). */
export type MyslabsConnectError =
  | "busy"
  | "notConfigured"
  /** MySlabs refused the key (401 invalid_client). Nothing was stored. */
  | "keyNotAccepted"
  /** The key works but the account is not an approved seller (403 not_seller). */
  | "notSeller"
  /** A different MySlabs account than the one NB has slabs on (409 account_switch). Nothing was stored. */
  | "accountSwitch"
  | "unavailable"
  | "serviceNotReady"
  | "badRequest"
  | "internal";

const myslabsConnectErrorValidator = v.union(
  v.literal("busy"),
  v.literal("notConfigured"),
  v.literal("keyNotAccepted"),
  v.literal("notSeller"),
  v.literal("accountSwitch"),
  v.literal("unavailable"),
  v.literal("serviceNotReady"),
  v.literal("badRequest"),
  v.literal("internal"),
);

/** The longest pasted key the browser service reads (its `MAX_KEY_LENGTH`). */
const MYSLABS_PASTED_KEY_MAX_LENGTH = 1024;
/** `accountKey` as the service sends it: sha256, lower-case hex. */
const MYSLABS_ACCOUNT_KEY_RE = /^[0-9a-f]{64}$/;

/** Operation and outcome only: never a key, a token, a slab id or a response body. */
function logMyslabsCredentialCall(operation: string, startedAt: number, outcome: string, httpStatus?: number): void {
  console.log(
    JSON.stringify({
      msg: "myslabs_credential_call",
      platform: "myslabs",
      operation,
      outcome,
      ...(httpStatus !== undefined ? { httpStatus } : {}),
      durationMs: Date.now() - startedAt,
    }),
  );
}

type MyslabsConnectResult = { ok: true } | { ok: false; error: MyslabsConnectError };

/** A thrown browser-service call: an older or fake-less service is "not ready", anything else "unavailable". */
function myslabsCallFailure(err: unknown): MyslabsConnectError {
  return err instanceof BrowserServiceOutdatedError || err instanceof FakeMyslabsBrowserNotFakeError
    ? "serviceNotReady"
    : "unavailable";
}

/**
 * Best effort: a session the service stored but NB refused (`DELETE
 * /credentials/<key>`; already under the lock), and the saved sign-in with it,
 * so no flag claims a session that is gone. Logged; never throws. When the
 * DELETE fails the session is still at rest and the sign-in stays saved, so the
 * credential is flagged `needsReauth` (so is a DELETE that worked but whose
 * status removal threw, same path): the seller is asked to connect again
 * (which replaces the stored session) and the drain, which refuses a
 * `needsReauth` credential, does not work on it. The drain hold stays with the
 * caller either way.
 */
async function discardMyslabsSession(ctx: Pick<ActionCtx, "runMutation">, userId: string, reason: string): Promise<void> {
  const startedAt = Date.now();
  let discarded = false;
  try {
    const response = await browserFetch(`/credentials/${credKey("myslabs", userId)}`, {
      method: "DELETE",
      headers: await browserAuthHeaders(),
    });
    await response.body?.cancel().catch(() => undefined);
    logMyslabsCredentialCall(`discard_${reason}`, startedAt, response.ok ? "ok" : "http_error", response.status);
    discarded = response.ok || response.status === 404;
  } catch {
    logMyslabsCredentialCall(`discard_${reason}`, startedAt, "network");
  }
  if (discarded) {
    try {
      await ctx.runMutation(internal.userProfile.removeSiteCredentialStatus, { userId, site: "myslabs" });
      return;
    } catch {
      // The session is gone but its saved sign-in stays: the flag path below.
      logMyslabsCredentialCall(`discard_${reason}`, startedAt, "status_remove_failed");
    }
  }
  try {
    await ctx.runMutation(internal.userProfile.setSiteReauthState, {
      userId,
      site: "myslabs",
      needsReauth: true,
      markStored: true,
    });
  } catch {
    logMyslabsCredentialCall(`discard_${reason}`, startedAt, "reauth_flag_failed");
  }
}

/**
 * Hands the pasted MySlabs key to the browser service (`POST /myslabs/connect`:
 * it proves the key with MySlabs, then stores it), then records the
 * connection: the account key on the profile, the settings row with its
 * webhook token (minted on the first connect, kept by a replace) and the saved
 * sign-in, which starts listing (`updateSiteCredentialStatus` →
 * `listingSync.setUpListing`, or the E2E marker for `listing: "testOff"`).
 * Nothing is stored when MySlabs refuses the key. A refusal AFTER the service
 * stored a session (no usable account key, the record throwing) discards it.
 */
export const connectMyslabs = internalAction({
  args: {
    userId: v.string(),
    /** The string the seller pasted. Sent to the browser service and nowhere else; never logged or returned. */
    key: v.string(),
    listing: v.union(v.literal("save"), v.literal("testOff")),
  },
  returns: v.union(
    v.object({ ok: v.literal(true) }),
    v.object({ ok: v.literal(false), error: myslabsConnectErrorValidator }),
  ),
  handler: async (ctx, args): Promise<MyslabsConnectResult> => {
    if (!myslabsConfigured()) return { ok: false, error: "notConfigured" };
    const pasted = args.key.trim();
    if (pasted.length === 0 || pasted.length > MYSLABS_PASTED_KEY_MAX_LENGTH) return { ok: false, error: "badRequest" };
    // The drain stands still while the key is replaced (as Disconnect does
    // before it touches anything): a link turning `posting` after the guard
    // below read the links, while the service swapped the key for another
    // account's, would leave NB with slabs on one account and the key of
    // another. Held before the lock; a refusal below puts it back.
    const heldSince = await ctx.runMutation(internal.myslabsConnect.holdMyslabsDrain, { ownerId: args.userId });
    const release = async () => {
      if (heldSince !== null) {
        await ctx.runMutation(internal.myslabsConnect.releaseMyslabsDrain, { ownerId: args.userId, startedAt: heldSince });
      }
    };
    if (!(await waitForMyslabsDrainToStandDown(ctx, args.userId))) {
      await release();
      return { ok: false, error: "busy" };
    }
    // Set once the service has answered ok: from there the session is the
    // new one and the drain only comes back through the paths below.
    let serviceStored = false;
    try {
      return await withCredentialLock<MyslabsConnectResult>(
        ctx,
        args.userId,
        "myslabs",
        "store",
        async () => {
          const startedAt = Date.now();
          // While NB has slabs out on the account the profile names, the service
          // is told to accept only that account's key (`409 account_switch`
          // before it overwrites the stored one).
          const guard: { expectAccountKey: string | null } = await ctx.runQuery(
            internal.myslabsConnect.connectGuard,
            { ownerId: args.userId },
          );
          let response: Response;
          try {
            response = await browserFetch("/myslabs/connect", {
              method: "POST",
              headers: { ...(await browserAuthHeaders()), "Content-Type": "application/json" },
              body: JSON.stringify({
                key: credKey("myslabs", args.userId),
                myslabsKey: pasted,
                ...(guard.expectAccountKey !== null ? { expectAccountKey: guard.expectAccountKey } : {}),
              }),
            });
          } catch (err) {
            logMyslabsCredentialCall("connect", startedAt, "network");
            return { ok: false, error: myslabsCallFailure(err) };
          }
          if (!response.ok) {
            const errorClass = await serviceErrorClass(response);
            logMyslabsCredentialCall("connect", startedAt, errorClass ?? "unreadable", response.status);
            if (response.status === 404 && errorClass === null) return { ok: false, error: "serviceNotReady" };
            if (errorClass === "invalid_client") return { ok: false, error: "keyNotAccepted" };
            if (errorClass === "not_seller") return { ok: false, error: "notSeller" };
            if (response.status === 409 && errorClass === "account_switch") return { ok: false, error: "accountSwitch" };
            if (errorClass === "bad_request") return { ok: false, error: "badRequest" };
            if (errorClass === "internal") return { ok: false, error: "internal" };
            return { ok: false, error: "unavailable" };
          }
          // From here the service has stored a session: every refusal discards it.
          serviceStored = true;
          const body = (await response.json().catch(() => null)) as { accountKey?: unknown } | null;
          const accountKey = typeof body?.accountKey === "string" ? body.accountKey : "";
          if (!MYSLABS_ACCOUNT_KEY_RE.test(accountKey)) {
            // NB cannot tell whose session it is, so it cannot check
            // one-owner-per-account: refuse to keep it.
            logMyslabsCredentialCall("connect", startedAt, "no_account_key", response.status);
            await discardMyslabsSession(ctx, args.userId, "no_account_key");
            return { ok: false, error: "unavailable" };
          }
          let recorded: { kind: "accountSwitch" } | { kind: "recorded"; staleLinks: boolean };
          try {
            recorded = await ctx.runMutation(internal.myslabsConnect.recordMyslabsConnection, {
              ownerId: args.userId,
              accountKey,
            });
          } catch {
            logMyslabsCredentialCall("connect", startedAt, "record_failed", response.status);
            await discardMyslabsSession(ctx, args.userId, "record_failed");
            return { ok: false, error: "internal" };
          }
          if (recorded.kind === "accountSwitch") {
            // The service's own check normally stops this first.
            logMyslabsCredentialCall("connect", startedAt, "account_switch", response.status);
            await discardMyslabsSession(ctx, args.userId, "account_switch");
            return { ok: false, error: "accountSwitch" };
          }
          if (recorded.staleLinks) {
            // Rows a Disconnect kept (live, pending) from the account it left:
            // their slab ids mean nothing on this one, so they are deleted
            // (those slabs stay up on the old account; Disconnect told the
            // collector how many).
            let purged = false;
            let pages = 0;
            for (let cursor: string | null = null; pages < MAX_STALE_LINK_PAGES; pages += 1) {
              const page: { cursor: string; isDone: boolean } = await ctx.runMutation(
                internal.myslabsConnect.purgeMyslabsLinksPage,
                { ownerId: args.userId, cursor, dropHeld: true },
              );
              if (page.isDone) {
                purged = true;
                break;
              }
              cursor = page.cursor;
            }
            if (!purged) {
              // Cut short: rows of the old account remain and the record keeps
              // reporting them (`staleLinks`), so the next connect carries on.
              // Listing stays held (the drain must not work them against this
              // account's key) and is not started: the seller connects again.
              // The session the service stored is discarded: no key at rest
              // while the screen says not connected. The profile keeps the
              // account key, so the next connect still finds the stale rows.
              logMyslabsCredentialCall("connect_stale_links", startedAt, "partial");
              await discardMyslabsSession(ctx, args.userId, "stale_links_partial");
              return { ok: false, error: "internal" };
            }
            logMyslabsCredentialCall("connect_stale_links", startedAt, "cleared");
          }
          // Done with the key: listing goes back as it was, so the sign-in
          // saved below finds it running (a replaced key starts no new walk).
          await release();
          logMyslabsCredentialCall("connect", startedAt, "ok", response.status);
          await ctx.runMutation(internal.userProfile.updateSiteCredentialStatus, {
            userId: args.userId,
            site: "myslabs",
            hasCredentials: true,
            needsReauth: false,
            listing: args.listing,
          });
          return { ok: true };
        },
        { ok: false, error: "busy" },
      );
    } finally {
      // The service never stored a session (refused, unreachable, lock busy,
      // throw): the old key and account stand, so listing goes back. Once it
      // has stored one, the paths above own the drain.
      if (!serviceStored) await release();
    }
  },
});

/** Time Disconnect spends taking slabs down under the lock (the lock's lease is 5 minutes). */
const MYSLABS_WITHDRAW_BUDGET_MS = 3 * 60 * 1000;
/** A cached MySlabs bearer closer than this to expiring is renewed before Disconnect uses it. */
const MYSLABS_TOKEN_MIN_LIFE_MS = 5 * 60 * 1000;

/**
 * A MySlabs bearer token for work that already holds the owner's credential
 * lock (Disconnect): the cached one, renewed first (`refreshMyslabsToken`, no
 * second lock) when it is missing or about to lapse. Null when there is none
 * to be had.
 */
async function myslabsTokenUnderLock(ctx: Pick<ActionCtx, "runMutation">, userId: string): Promise<string | null> {
  const cached = await readCachedToken("myslabs", userId).catch(() => null);
  if (cached === "not_found") return null;
  const fresh =
    cached !== null && (cached.expiresAt === undefined || cached.expiresAt - Date.now() > MYSLABS_TOKEN_MIN_LIFE_MS);
  if (fresh) return cached.token;
  if (!(await refreshMyslabsToken(ctx, userId))) return cached?.token ?? null;
  const renewed = await readCachedToken("myslabs", userId).catch(() => null);
  return renewed !== null && renewed !== "not_found" ? renewed.token : null;
}

/**
 * Takes every live NB slab on the owner's MySlabs account down (a slab with a
 * payment pending is left alone, as the drain leaves it) and marks each link
 * ended, a page at a time (`myslabsConnect.liveMyslabsLinksPage`,
 * `markMyslabsLinksEnded`). `session` null (MySlabs paused, not wired, no token
 * to be had) or dead (MySlabs refused the token): nothing more is sent and
 * every live slab left counts as not ended. Returns how
 * many were ended and how many are still live.
 */
async function withdrawLiveMyslabsSlabs(
  ctx: Pick<ActionCtx, "runQuery" | "runMutation" | "runAction">,
  userId: string,
  session: MyslabsSellerSession | null,
): Promise<{ ended: number; notEnded: number }> {
  const startedAt = Date.now();
  let ended = 0;
  let notEnded = 0;
  for (let cursor: string | null = null; ; ) {
    const page: { slabs: Array<{ linkId: Id<"myslabsListingLinks">; slabId: string }>; cursor: string; isDone: boolean } =
      await ctx.runQuery(internal.myslabsConnect.liveMyslabsLinksPage, { ownerId: userId, cursor });
    const endedLinks: Array<Id<"myslabsListingLinks">> = [];
    for (const slab of page.slabs) {
      if (!session || session.dead || Date.now() - startedAt > MYSLABS_WITHDRAW_BUDGET_MS) {
        notEnded += 1;
        continue;
      }
      // `deleteSlab` takes a 404 (MySlabs no longer has it) as done.
      const r = await deleteSlab(ctx, session, slab.slabId);
      if (r.ok) endedLinks.push(slab.linkId);
      else notEnded += 1;
    }
    if (endedLinks.length > 0) {
      await ctx.runMutation(internal.myslabsConnect.markMyslabsLinksEnded, { ownerId: userId, linkIds: endedLinks });
      ended += endedLinks.length;
    }
    if (page.isDone) break;
    cursor = page.cursor;
  }
  return { ended, notEnded };
}

/**
 * Disconnect, all under the owner's MySlabs credential lock (`delete`), so no
 * drain's token refresh or second connect runs beside it, in THIS order:
 * every live NB slab is withdrawn on MySlabs and its link marked ended, THEN
 * the stored session goes (`DELETE /credentials/<key>`; 404 is already gone)
 * with the saved sign-in, the link rows go except any still live or with a
 * payment pending, and the profile's account key and the webhook token go
 * (`myslabsConnect.forgetMyslabsConnection`; the settings stay). The caller
 * stopped listing first. A session that will not delete changes nothing more:
 * `ok: false`. `notEnded`: slabs still live on MySlabs.
 */
export const disconnectMyslabsAndWithdraw = internalAction({
  args: { userId: v.string() },
  returns: v.object({ ok: v.boolean(), notEnded: v.number() }),
  handler: async (ctx, args): Promise<{ ok: boolean; notEnded: number }> => {
    return await withCredentialLock<{ ok: boolean; notEnded: number }>(
      ctx,
      args.userId,
      "myslabs",
      "delete",
      async () => {
        const startedAt = Date.now();
        const config = myslabsConfig();
        let session: MyslabsSellerSession | null = null;
        if (config && !isPlatformPaused("myslabs")) {
          const token = await myslabsTokenUnderLock(ctx, args.userId);
          // Renewed just now (or fresh): a 401 is final, never a second refresh under this lock.
          if (token) session = { ownerId: args.userId, token, config, reauthAttempted: true, dead: false };
        }
        const withdrawn = await withdrawLiveMyslabsSlabs(ctx, args.userId, session);
        logMyslabsCredentialCall("disconnect_withdraw", startedAt, session ? "ok" : "no_session");
        try {
          const response = await browserFetch(`/credentials/${credKey("myslabs", args.userId)}`, {
            method: "DELETE",
            headers: await browserAuthHeaders(),
          });
          await response.body?.cancel().catch(() => undefined);
          logMyslabsCredentialCall("disconnect", startedAt, response.ok ? "ok" : "http_error", response.status);
          if (!response.ok && response.status !== 404) return { ok: false, notEnded: withdrawn.notEnded };
        } catch {
          logMyslabsCredentialCall("disconnect", startedAt, "network");
          return { ok: false, notEnded: withdrawn.notEnded };
        }
        await ctx.runMutation(internal.userProfile.removeSiteCredentialStatus, { userId: args.userId, site: "myslabs" });
        let keptLive = 0;
        for (let cursor: string | null = null; ; ) {
          const page: { cursor: string; isDone: boolean; keptLive: number } = await ctx.runMutation(
            internal.myslabsConnect.purgeMyslabsLinksPage,
            { ownerId: args.userId, cursor },
          );
          keptLive += page.keptLive;
          if (page.isDone) break;
          cursor = page.cursor;
        }
        await ctx.runMutation(internal.myslabsConnect.forgetMyslabsConnection, { ownerId: args.userId });
        return { ok: true, notEnded: keptLive };
      },
      { ok: false, notEnded: 0 },
    );
  },
});

/**
 * The MySlabs branch of `refreshSiteToken` (already under the credential
 * lock): asks the browser service to present the stored key again and store a
 * new bearer. True when it did; `invalid_client` (MySlabs refused the key, or
 * none is stored) flags `needsReauth`; anything else (MySlabs or the store
 * down, an older service) is a failed refresh that writes nothing.
 */
async function refreshMyslabsToken(ctx: Pick<ActionCtx, "runMutation">, userId: string): Promise<boolean> {
  if (!myslabsConfigured()) return false;
  const startedAt = Date.now();
  let response: Response;
  try {
    response = await browserFetch("/myslabs/refresh", {
      method: "POST",
      headers: { ...(await browserAuthHeaders()), "Content-Type": "application/json" },
      body: JSON.stringify({ key: credKey("myslabs", userId) }),
    });
  } catch {
    logMyslabsCredentialCall("refresh", startedAt, "network");
    return false;
  }
  if (response.ok) {
    // The body carries the new bearer: dropped unread; the caller re-reads the cached token.
    await response.body?.cancel().catch(() => undefined);
    logMyslabsCredentialCall("refresh", startedAt, "ok", response.status);
    // A listing state a failed discard left held keeps its re-auth prompt.
    await ctx.runMutation(internal.userProfile.setSiteReauthState, {
      userId,
      site: "myslabs",
      needsReauth: false,
      keepWhileHeld: true,
    });
    return true;
  }
  const errorClass = await serviceErrorClass(response);
  logMyslabsCredentialCall("refresh", startedAt, errorClass ?? "unreadable", response.status);
  if (response.status === 401 && errorClass === "invalid_client") {
    await ctx.runMutation(internal.userProfile.setSiteReauthState, { userId, site: "myslabs", needsReauth: true });
  }
  return false;
}
