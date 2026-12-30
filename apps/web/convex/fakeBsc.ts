"use node";

/**
 * NEO-552 — this deployment's handle on the standing fake BSC
 * (`services/fake-bsc`, CONTRACT.md): the ID token default-runtime callers
 * need for it, and the run-scoped test controls (reset, faults, orders,
 * misses). Every action is internal and a no-op, sending nothing, unless the
 * deployment is in fake mode (`resolveBscTarget`): on a production deployment
 * they cannot reach anything.
 *
 * Namespaces: a fake account is `nb+<convexSlug>-<userTag>@fake.invalid`, and
 * its namespace is `<convexSlug>-<userTag>` (`testing.fakeBscNamespaceFor`).
 * Every `ns` and `prefix` must sit under this deployment's own prefix
 * (`<convexSlug>-`, from `CONVEX_CLOUD_URL`), so one deployment cannot reset,
 * fault or read another's state.
 */
import { v } from "convex/values";
import { internalAction } from "./_generated/server";
import { BscConfigError, fakeBscControlFetch, resolveBscTarget } from "./lib/bscHttp";
import { ebayTargetMode, type EbayTargetMode } from "./lib/ebayEnv";
import { myslabsConfig } from "./lib/myslabsEnv";
import { myslabsValueToCents } from "./lib/myslabsListing";
import {
  fakeBscFaultRuleValidator,
  fakeBscOrderValidator,
  fakeBscPrefixFor,
  fakeBscSheetPriceValidator,
  MAX_FAKE_BSC_SHEET_PRICES,
  fakeEbayNoticeTopicValidator,
} from "./testing";
import { idTokenExpiresAt, nodeBscIdToken } from "./lib/bscFakeIdToken";

/**
 * Per control attempt. The fake answers at once once warm, but a cold start
 * (a new instance, recordings still loading) can take most of this.
 */
export const CONTROL_TIMEOUT_MS = 30_000;
/** One retry, on a network error or a 503 (a cold or loading fake); never on a timeout. */
const CONTROL_ATTEMPTS = 2;
/** The pause before the retry: the fake's Retry-After, within these bounds. */
const CONTROL_RETRY_DEFAULT_MS = 1_000;
const CONTROL_RETRY_MAX_MS = 5_000;

/** How the control retry pauses; a test replaces `sleep`. */
export const fakeBscControlClock = {
  sleep: (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** A throw worth one retry: not our own refusal, not the per-attempt timeout. */
function retryableThrow(error: unknown): boolean {
  if (error instanceof BscConfigError) return false;
  const name = error instanceof Error ? error.name : "";
  return name !== "TimeoutError" && name !== "AbortError";
}

function retryPauseMs(res: Response | null): number {
  const raw = res?.headers.get("retry-after");
  const seconds = raw !== null && raw !== undefined ? Number(raw) : NaN;
  if (!Number.isFinite(seconds) || seconds < 0) return CONTROL_RETRY_DEFAULT_MS;
  return Math.min(seconds * 1000, CONTROL_RETRY_MAX_MS);
}

/**
 * A control call to the fake (`__fake/...`, never `/api`, which goes
 * through `bscFetch` and the gate): at most two attempts, the second only
 * after a network error or a 503. Null outside fake mode, sending nothing.
 * Throws what the last attempt threw. Logs route, status and timing only.
 */
async function controlFetch(path: string, route: string, init: () => RequestInit): Promise<Response | null> {
  for (let attempt = 1; ; attempt += 1) {
    const startedAt = Date.now();
    let res: Response | null;
    try {
      res = await fakeBscControlFetch(
        path,
        { ...init(), signal: AbortSignal.timeout(CONTROL_TIMEOUT_MS) },
        { idToken: nodeBscIdToken },
      );
    } catch (error) {
      logControl(route, startedAt, undefined, error, attempt);
      if (attempt < CONTROL_ATTEMPTS && retryableThrow(error)) {
        await fakeBscControlClock.sleep(CONTROL_RETRY_DEFAULT_MS);
        continue;
      }
      throw error;
    }
    if (res === null) return null;
    logControl(route, startedAt, res.status, undefined, attempt);
    if (res.status === 503 && attempt < CONTROL_ATTEMPTS) {
      const pause = retryPauseMs(res);
      await res.body?.cancel().catch(() => undefined);
      await fakeBscControlClock.sleep(pause);
      continue;
    }
    return res;
  }
}
/** The most miss entries returned; the fake's list can be long. */
const MAX_MISSES = 500;

/** Namespace and prefix characters (a Convex slug, a hyphen, a hex tag). */
const NS_CHARS = /^[a-z0-9-]{1,128}$/;

/** This deployment's own prefix (`<convexSlug>-`), or null when it cannot be formed. */
function ownPrefix(): string | null {
  try {
    return fakeBscPrefixFor(process.env.CONVEX_CLOUD_URL);
  } catch {
    return null;
  }
}

/** True for a namespace of this deployment's: under its prefix, and longer than it. */
export function isOwnNamespace(ns: string, prefix: string | null = ownPrefix()): boolean {
  return prefix !== null && NS_CHARS.test(ns) && ns.startsWith(prefix) && ns.length > prefix.length;
}

/** True for a prefix at or under this deployment's own. */
export function isOwnPrefix(candidate: string, prefix: string | null = ownPrefix()): boolean {
  return prefix !== null && NS_CHARS.test(candidate) && candidate.startsWith(prefix);
}

const controlResult = v.union(
  v.object({ ok: v.literal(true), skipped: v.boolean() }),
  v.object({ ok: v.literal(false), status: v.optional(v.number()), error: v.string() }),
);
type ControlResult =
  | { ok: true; skipped: boolean }
  | { ok: false; status?: number; error: string };

/** POSTs `body` to `__fake/<route>`; no-op outside fake mode. Logs route, status and timing only. */
async function control(route: string, body: unknown): Promise<ControlResult> {
  const payload = JSON.stringify(body);
  let res: Response | null;
  try {
    res = await controlFetch(`__fake/${route}`, route, () => ({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: payload,
    }));
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.name : "unknown" };
  }
  if (res === null) return { ok: true, skipped: true };
  await res.body?.cancel().catch(() => undefined);
  return res.ok ? { ok: true, skipped: false } : { ok: false, status: res.status, error: "http" };
}

function logControl(route: string, startedAt: number, status?: number, error?: unknown, attempt = 1): void {
  console.log(
    JSON.stringify({
      msg: "fake_bsc_control",
      platform: "bsc",
      operation: route,
      attempt,
      ...(status !== undefined ? { status } : {}),
      ...(error !== undefined ? { error: error instanceof Error ? error.name : "unknown" } : {}),
      ms: Date.now() - startedAt,
    }),
  );
}

const notFormed = (what: string): ControlResult => ({ ok: false, error: `${what} refused` });

/**
 * A Google ID token for the fake's origin, for default-runtime callers
 * (`actionBscIdTokenSource`). Null outside fake mode.
 */
export const idToken = internalAction({
  args: {},
  returns: v.union(
    v.null(),
    v.object({ audience: v.string(), token: v.string(), expiresAt: v.number() }),
  ),
  handler: async () => {
    const target = resolveBscTarget(process.env);
    if (target.mode !== "fake") return null;
    const token = await nodeBscIdToken(target.origin);
    return {
      audience: target.origin,
      token,
      expiresAt: idTokenExpiresAt(token, Date.now() + 10 * 60_000),
    };
  },
});

/**
 * Clears one namespace's state (listings, photos, orders, faults, needs-model
 * misses). The fake keeps its catalogue misses, the recorder's to-do list,
 * until they are recorded.
 */
export const resetNamespace = internalAction({
  args: { ns: v.string() },
  returns: controlResult,
  handler: async (_ctx, args): Promise<ControlResult> => {
    if (!isOwnNamespace(args.ns)) return notFormed("namespace");
    return await control("reset", { ns: args.ns });
  },
});

/**
 * Clears every namespace under `prefix`: this deployment's own (`<slug>-`) or
 * narrower. Catalogue misses stay listed until recorded, as above.
 */
export const resetPrefix = internalAction({
  args: { prefix: v.string() },
  returns: controlResult,
  handler: async (_ctx, args): Promise<ControlResult> => {
    if (!isOwnPrefix(args.prefix)) return notFormed("prefix");
    return await control("reset", { prefix: args.prefix });
  },
});

/**
 * Installs fault rules on one namespace (replaces the old stall switch). One
 * list per namespace for both marketplaces (a post replaces it); eBay rules
 * (`ebay/...` templates, kinds `ebayError` and `unauthorized`) ride in it, and
 * so do `myslabsRefusal` and `myslabsLostCreate` (NEO-774) on a `myslabs/` template.
 * `emptyBody` (NEO-807) rides a BuySportsCards template only.
 */
export const setFaults = internalAction({
  args: { ns: v.string(), rules: v.array(fakeBscFaultRuleValidator) },
  returns: controlResult,
  handler: async (_ctx, args): Promise<ControlResult> => {
    const { ns } = args;
    if (!isOwnNamespace(ns)) return notFormed("namespace");
    if (args.rules.length > 50) return notFormed("rules");
    for (const rule of args.rules) {
      // NEO-555: eBay templates are longer than BSC's, and may end in `/*` (a prefix).
      // Never a bare `*`, a mid-path star or a `//` or `..` segment.
      const template = rule.match.pathTemplate;
      if (!/^[A-Za-z0-9/:_.-]{1,200}(?:\/\*)?$/.test(template) || template.includes("//") || template.includes("..")) {
        return notFormed("rules");
      }
      if (rule.kind === "ebayError" || rule.kind === "unauthorized") {
        if (!template.startsWith("ebay/")) return notFormed("rules");
      } else if (rule.kind === "myslabsRefusal" || rule.kind === "myslabsLostCreate") {
        // NEO-770: MySlabs' 400 grade refusal; NEO-774: the slab made, the answer lost.
        // status and errorIds belong to ebayError only.
        if (!template.startsWith("myslabs/") || rule.status !== undefined || rule.errorIds !== undefined) {
          return notFormed("rules");
        }
      } else if (rule.status !== undefined || rule.errorIds !== undefined) {
        return notFormed("rules");
      } else if (rule.kind === "emptyBody" && (template.startsWith("ebay/") || template.startsWith("myslabs/") || template.startsWith("identity/"))) {
        // NEO-807: a 200 with no body is BuySportsCards' answer only.
        return notFormed("rules");
      }
      if (rule.match.cardId !== undefined && !/^[A-Za-z0-9_-]{1,64}$/.test(rule.match.cardId)) {
        return notFormed("rules");
      }
    }
    return await control("faults", { ns, rules: args.rules });
  },
});

/**
 * NEO-1098 — replaces the market prices on one namespace's seller sheet
 * (`POST /__fake/sheet-prices`, CONTRACT.md "Seller sheet market prices"), in
 * dollars. `[]` clears them; each call replaces the set, so a retry is safe.
 * Bounded by `testing.setMyBscSheetPrices`.
 */
export const setSheetPrices = internalAction({
  args: { ns: v.string(), prices: v.array(fakeBscSheetPriceValidator) },
  returns: controlResult,
  handler: async (_ctx, args): Promise<ControlResult> => {
    if (!isOwnNamespace(args.ns)) return notFormed("namespace");
    if (args.prices.length > MAX_FAKE_BSC_SHEET_PRICES) return notFormed("prices");
    return await control("sheet-prices", { ns: args.ns, prices: args.prices });
  },
});

/**
 * Injects one order into a namespace's seller order history, in NB's terms
 * (`testing.fakeBscOrderValidator`, bounded by `testing.addMyBscOrder`); the
 * fake renders BSC's wire shape from it.
 */
export const addOrder = internalAction({
  args: { ns: v.string(), order: fakeBscOrderValidator },
  returns: controlResult,
  handler: async (_ctx, args): Promise<ControlResult> => {
    if (!isOwnNamespace(args.ns)) return notFormed("namespace");
    if (args.order.items.length > 50) return notFormed("order");
    return await control("orders", { ns: args.ns, order: args.order });
  },
});

/** NEO-810 — a tracking number the fake takes: 1-64 printable ASCII (it takes junk on purpose, so a spec can prove NB refuses it). */
const FAKE_TRACKING_NUMBER = /^[\x21-\x7e]{1,64}$/;
/** An order id or number the fake's ship control takes. */
const FAKE_ORDER_KEY = /^[A-Za-z0-9_-]{1,64}$/;
/** eBay's carrier code as the fake takes it. */
const FAKE_CARRIER_CODE = /^[A-Za-z0-9_]{1,32}$/;
const isValidMs = (n: number): boolean => Number.isFinite(n) && n > 0 && n < 8.64e15;

/**
 * NEO-810 — ships one of the namespace's BuySportsCards orders (the fake's
 * `POST /__fake/orders/ship`): READY_TO_SHIP becomes SHIPPED and the order
 * detail carries a package with this tracking number. The order is named by
 * `orderId` or `orderNo`, exactly one. A second call on a shipped order adds
 * another package (the fake stops at 5). Skipped outside fake mode.
 */
export const shipOrder = internalAction({
  args: {
    ns: v.string(),
    orderId: v.optional(v.string()),
    orderNo: v.optional(v.string()),
    trackingNumber: v.string(),
    shippedDateMs: v.optional(v.number()),
  },
  returns: controlResult,
  handler: async (_ctx, args): Promise<ControlResult> => {
    if (!isOwnNamespace(args.ns)) return notFormed("namespace");
    if ((args.orderId === undefined) === (args.orderNo === undefined)) return notFormed("order");
    const key = args.orderId ?? args.orderNo ?? "";
    if (!FAKE_ORDER_KEY.test(key)) return notFormed("order");
    if (!FAKE_TRACKING_NUMBER.test(args.trackingNumber)) return notFormed("trackingNumber");
    if (args.shippedDateMs !== undefined && !isValidMs(args.shippedDateMs)) return notFormed("shippedDateMs");
    return await control("orders/ship", {
      ns: args.ns,
      ...(args.orderId !== undefined ? { orderId: args.orderId } : { orderNo: args.orderNo }),
      trackingNumber: args.trackingNumber,
      ...(args.shippedDateMs !== undefined ? { shippedDateMs: args.shippedDateMs } : {}),
    });
  },
});

/** One request the fake had no recording for. */
type FakeBscMiss = { method: string; path: string };

/** Narrows the fake's miss list; anything unreadable is dropped, never trusted. */
export function narrowMisses(body: unknown): FakeBscMiss[] {
  const list =
    typeof body === "object" && body !== null && Array.isArray((body as { misses?: unknown }).misses)
      ? ((body as { misses: unknown[] }).misses)
      : [];
  const out: FakeBscMiss[] = [];
  for (const item of list) {
    if (out.length >= MAX_MISSES) break;
    if (typeof item !== "object" || item === null) continue;
    const { method, path } = item as { method?: unknown; path?: unknown };
    if (typeof method !== "string" || typeof path !== "string") continue;
    if (!/^[A-Z]{3,7}$/.test(method) || path.length > 512) continue;
    out.push({ method, path });
  }
  return out;
}

const missesResult = v.union(
  v.object({
    ok: v.literal(true),
    skipped: v.boolean(),
    misses: v.array(v.object({ method: v.string(), path: v.string() })),
  }),
  v.object({ ok: v.literal(false), status: v.optional(v.number()), error: v.string() }),
);
type MissesResult =
  | { ok: true; skipped: boolean; misses: FakeBscMiss[] }
  | { ok: false; status?: number; error: string };

/** GETs `__fake/misses?<query>`; skipped outside fake mode. Caller auth only (no admin key). */
async function fetchMisses(query: string): Promise<MissesResult> {
  let res: Response | null;
  try {
    res = await controlFetch(`__fake/misses?${query}`, "misses", () => ({ method: "GET" }));
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.name : "unknown" };
  }
  if (res === null) return { ok: true, skipped: true, misses: [] };
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    return { ok: false, status: res.status, error: "http" };
  }
  const body: unknown = await res.json().catch(() => null);
  return { ok: true, skipped: false, misses: narrowMisses(body) };
}

/**
 * The requests the fake answered 501 (unrecorded) for in one namespace, so a
 * run can fail on them. Skipped outside fake mode.
 */
export const misses = internalAction({
  args: { ns: v.string() },
  returns: missesResult,
  handler: async (_ctx, args): Promise<MissesResult> => {
    if (!isOwnNamespace(args.ns)) return { ok: false, error: "namespace refused" };
    return await fetchMisses(`ns=${encodeURIComponent(args.ns)}`);
  },
});

/**
 * Every miss across this deployment's namespaces (`<slug>-`), for the E2E
 * report job (`npx convex run fakeBsc:reportMisses`). Skipped outside fake mode.
 */
export const reportMisses = internalAction({
  args: {},
  returns: missesResult,
  handler: async (): Promise<MissesResult> => {
    const prefix = ownPrefix();
    if (prefix === null) return { ok: false, error: "prefix refused" };
    return await fetchMisses(`prefix=${encodeURIComponent(prefix)}`);
  },
});

/**
 * True when the fake's `/__fake/health` says its recordings and write captures
 * are still loading (`loading: true`, or `writeCaptures.loading: true`). Only a
 * boolean true counts: a body without it reads as loaded, as before.
 */
export function healthIsLoading(body: unknown): boolean {
  if (typeof body !== "object" || body === null) return false;
  if ((body as { loading?: unknown }).loading === true) return true;
  const wc = (body as { writeCaptures?: unknown }).writeCaptures;
  return typeof wc === "object" && wc !== null && (wc as { loading?: unknown }).loading === true;
}

/**
 * The most write endpoints a health answer may list; a longer list is unreadable, never cut short.
 * BSC's two plus the eBay writes the fake requires come to fifteen (NEO-555).
 */
const MAX_MISSING_CAPTURES = 20;

/**
 * The write endpoints named in the fake's `/__fake/health`, narrowed: fixed
 * vocabulary only. Null when the list is absent, longer than
 * `MAX_MISSING_CAPTURES`, holds any entry that is not an endpoint name, or the
 * answer is still loading: a loading fake has not read its captures, so its
 * list (empty or full) is never an answer.
 */
export function narrowMissingCaptures(body: unknown): string[] | null {
  if (healthIsLoading(body)) return null;
  const wc = typeof body === "object" && body !== null ? (body as { writeCaptures?: unknown }).writeCaptures : undefined;
  const missing = typeof wc === "object" && wc !== null ? (wc as { missing?: unknown }).missing : undefined;
  if (!Array.isArray(missing) || missing.length > MAX_MISSING_CAPTURES) return null;
  // An eBay capture may carry a variant after its path (`... /publish #refused`).
  const named = missing.filter(
    (m): m is string => typeof m === "string" && /^[A-Z]{3,7} [A-Za-z0-9/_.:-]{1,128}( #[a-z0-9_]{1,32})?$/.test(m),
  );
  // One unreadable entry makes the whole list unreadable: dropping it could
  // turn a real "missing" into "none missing".
  return named.length === missing.length ? named : null;
}

const writeCapturesResult = v.union(
  v.object({ ok: v.literal(true), skipped: v.boolean(), missing: v.array(v.string()) }),
  v.object({ ok: v.literal(false), status: v.optional(v.number()), error: v.string() }),
);
type WriteCapturesResult =
  | { ok: true; skipped: boolean; missing: string[] }
  | { ok: false; status?: number; error: string };

/**
 * The pauses between health reads while the fake says it is still loading
 * (a cold start reads every recording and capture from its bucket before it
 * can answer). 45 s of pauses in all; the reads themselves add a little.
 */
export const HEALTH_LOADING_PAUSES_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 10_000, 10_000, 10_000];
/** A wall-clock stop as well, so slow health reads cannot stretch the wait past the pauses' budget. */
const HEALTH_LOADING_BUDGET_MS = HEALTH_LOADING_PAUSES_MS.reduce((a, b) => a + b, 0);

/**
 * The overall wall-clock a health read may spend waiting out a cold start: a
 * read that times out (`CONTROL_TIMEOUT_MS`) is asked again until this much
 * time has passed since the check began. A cold fake measured about 52 s from
 * the request to the first answer (Cloud Run starts an instance in about 16 s,
 * the fake loads its recordings for about 34 s, then listens), against the 30 s
 * a single read waits. 120 s is two and a half times that, and is four reads of
 * 30 s, so a read that is still hanging at the end is given a fair last chance.
 */
export const HEALTH_COLD_START_BUDGET_MS = 120_000;
/** A timed-out read that came back sooner than this did not wait out the 30 s limit (it threw at once). */
export const HEALTH_FAST_TIMEOUT_MS = 5_000;
/** The pause before reading again after such a fast timeout, so reads are never back to back. */
export const HEALTH_FAST_TIMEOUT_PAUSE_MS = 1_000;

/** A read that ended in the per-attempt timeout (our own abort, never a refusal). */
function isTimeout(error: unknown): boolean {
  const name = error instanceof Error ? error.name : "";
  return name === "TimeoutError" || name === "AbortError";
}

/**
 * Which required write endpoints (BSC's two and the eBay writes) the fake has no real capture for
 * (`/__fake/health` `writeCaptures.missing`; CONTRACT.md, "Write capture"). CI runs
 * it with the preview deploy key before seeding (`npx convex run
 * fakeBsc:writeCaptureStatus`) and fails when `missing` is not empty. Skipped
 * outside fake mode. A health body without the field is an error, never "none missing".
 * While the fake answers `loading: true` its list means nothing (the captures
 * are not read yet), so this asks again on `HEALTH_LOADING_PAUSES_MS`; still
 * loading after that is `fake still loading`, never a missing list.
 * A read that times out (the fake is cold and has not started listening, NEO-686)
 * is asked again, up to `HEALTH_COLD_START_BUDGET_MS` since the check began; after
 * that the answer is `{ ok: false, error: "TimeoutError" }` (or `AbortError`).
 * Other callers of `controlFetch` still never retry a timeout.
 */
export const writeCaptureStatus = internalAction({
  args: {},
  returns: writeCapturesResult,
  handler: async (): Promise<WriteCapturesResult> => {
    const startedAt = Date.now();
    // The loading wait is counted from the fake's first sign of life after any
    // timeouts, so a cold start spent timing out does not eat it.
    let loadingStartedAt = startedAt;
    let loadingReads = 0;
    for (let read = 1; ; read += 1) {
      let res: Response | null;
      const readStartedAt = Date.now();
      try {
        res = await controlFetch("__fake/health", "health", () => ({ method: "GET" }));
      } catch (error) {
        if (isTimeout(error)) {
          const elapsed = Date.now() - startedAt;
          const gaveUp = elapsed >= HEALTH_COLD_START_BUDGET_MS;
          logHealthTimeout(read, elapsed, gaveUp);
          if (!gaveUp) {
            // A real timeout spaces reads 30 s apart; one thrown at once (e.g. before the request
            // went out) would otherwise send reads back to back until the budget ends.
            if (Date.now() - readStartedAt < HEALTH_FAST_TIMEOUT_MS) {
              await fakeBscControlClock.sleep(
                Math.min(HEALTH_FAST_TIMEOUT_PAUSE_MS, HEALTH_COLD_START_BUDGET_MS - elapsed),
              );
            }
            loadingStartedAt = Date.now();
            loadingReads = 0;
            continue;
          }
        }
        return { ok: false, error: error instanceof Error ? error.name : "unknown" };
      }
      if (res === null) return { ok: true, skipped: true, missing: [] };
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        return { ok: false, status: res.status, error: "http" };
      }
      const body: unknown = await res.json().catch(() => null);
      if (healthIsLoading(body)) {
        const elapsed = Date.now() - loadingStartedAt;
        const pause = HEALTH_LOADING_PAUSES_MS[loadingReads];
        loadingReads += 1;
        if (pause === undefined || elapsed >= HEALTH_LOADING_BUDGET_MS) {
          logHealthLoading(loadingReads, elapsed, true);
          return { ok: false, error: "fake still loading" };
        }
        logHealthLoading(loadingReads, elapsed, false);
        await fakeBscControlClock.sleep(Math.min(pause, HEALTH_LOADING_BUDGET_MS - elapsed));
        continue;
      }
      const missing = narrowMissingCaptures(body);
      if (missing === null) return { ok: false, error: "health answer has no writeCaptures" };
      return { ok: true, skipped: false, missing };
    }
  },
});

/** A health read that timed out; `gaveUp` when the cold-start budget is spent. Route, count and timing only. */
function logHealthTimeout(read: number, elapsedMs: number, gaveUp: boolean): void {
  console.log(
    JSON.stringify({
      msg: "fake_bsc_health_timeout",
      platform: "bsc",
      operation: "health",
      read,
      gaveUp,
      ms: elapsedMs,
    }),
  );
}

function logHealthLoading(read: number, elapsedMs: number, gaveUp: boolean): void {
  console.log(
    JSON.stringify({
      msg: "fake_bsc_health_loading",
      platform: "bsc",
      operation: "health",
      read,
      gaveUp,
      ms: elapsedMs,
    }),
  );
}

// ── The fake eBay's test controls (NEO-555) ─────────────────────────────────
//
// Run-scoped like the BSC controls above (CONTRACT.md, "Consent and seller
// seeding"): `ns` must sit under this deployment's own prefix. Unlike them,
// they act only when THIS deployment is on the fake eBay (`EBAY_ENVIRONMENT=fake`
// and a usable fake target; `ebayTargetMode() === "fake"`): beside a sandbox
// or production eBay they send nothing. A caller seeds the namespace of a test
// user (`testing.fakeBscNamespaceFor`), the same one the user's BSC hops use.

/** Which seller of the namespace: `main` is the default, `alt` the second eBay account for the same NB user. */
export const fakeEbaySellerValidator = v.union(v.literal("main"), v.literal("alt"));
export type FakeEbaySeller = "main" | "alt";

/** One shipping service of a seeded fulfillment policy (the fake's own bounds). */
export const fakeEbayServiceValidator = v.object({
  code: v.string(),
  costCents: v.optional(v.number()),
  freeShipping: v.optional(v.boolean()),
  carrier: v.optional(v.string()),
});

/** One fulfillment policy the seller starts with: NB never creates shipping policies (NEO-423). */
export const fakeEbayFulfillmentPolicyValidator = v.object({
  name: v.string(),
  costType: v.optional(v.union(v.literal("FLAT_RATE"), v.literal("CALCULATED"))),
  services: v.array(fakeEbayServiceValidator),
});
export type FakeEbayFulfillmentPolicy = (typeof fakeEbayFulfillmentPolicyValidator)["type"];

/** One refund on an injected order (NEO-903): the fake renders it on `paymentSummary.refunds` (and on the line when `lineIndex` is set). */
export const fakeEbayRefundValidator = v.object({
  amountCents: v.number(),
  status: v.optional(v.union(v.literal("REFUNDED"), v.literal("PENDING"), v.literal("FAILED"))),
  lineIndex: v.optional(v.number()),
});

/** One order a spec injects into the seller's order history, in NB's own terms; the fake renders eBay's wire shape. */
export const fakeEbayOrderValidator = v.object({
  orderId: v.optional(v.string()),
  paymentStatus: v.optional(
    v.union(
      v.literal("PAID"),
      v.literal("PARTIALLY_REFUNDED"),
      v.literal("FULLY_REFUNDED"),
      v.literal("PENDING"),
      v.literal("FAILED"),
    ),
  ),
  cancelled: v.optional(v.boolean()),
  fulfillmentStatus: v.optional(
    v.union(v.literal("NOT_STARTED"), v.literal("IN_PROGRESS"), v.literal("FULFILLED")),
  ),
  creationDateMs: v.optional(v.number()),
  lines: v.array(
    v.object({
      sku: v.optional(v.string()),
      title: v.optional(v.string()),
      quantity: v.number(),
      priceCents: v.optional(v.number()),
      listingId: v.optional(v.string()),
    }),
  ),
  /** 0-10 (NEO-903). Absent leaves the order with none. */
  refunds: v.optional(v.array(fakeEbayRefundValidator)),
});
export type FakeEbayOrder = (typeof fakeEbayOrderValidator)["type"];

const EBAY_SERVICE_CODE = /^[A-Za-z0-9_]{1,64}$/;
const EBAY_ORDER_ID = /^[0-9A-Za-z-]{1,64}$/;
/** A consent URL's `scope` value: scope URLs and spaces, bounded. */
const EBAY_CONSENT_SCOPE = /^[A-Za-z0-9:/._ -]{1,1000}$/;
const isWhole = (n: unknown, min: number, max: number): boolean =>
  typeof n === "number" && Number.isInteger(n) && n >= min && n <= max;

/** The first reason a fulfillment-policy seed would be refused, or null. Mirrors the fake's own bounds so a bad seed never leaves. */
export function fulfillmentPoliciesRefusal(policies: FakeEbayFulfillmentPolicy[]): string | null {
  if (policies.length < 1 || policies.length > 10) return "fulfillmentPolicies must hold 1-10";
  for (const p of policies) {
    if (p.name.length < 1 || p.name.length > 64 || /[\u0000-\u001f\u007f]/.test(p.name)) return "policy name";
    if (p.services.length < 1 || p.services.length > 5) return "services must hold 1-5";
    for (const sv of p.services) {
      if (!EBAY_SERVICE_CODE.test(sv.code)) return "service code";
      if (sv.costCents !== undefined && !isWhole(sv.costCents, 0, 100_000)) return "service costCents";
      if (sv.carrier !== undefined && !EBAY_SERVICE_CODE.test(sv.carrier)) return "service carrier";
    }
  }
  return null;
}

/** The first reason an injected order would be refused, or null. */
export function ebayOrderRefusal(order: FakeEbayOrder): string | null {
  if (order.orderId !== undefined && !EBAY_ORDER_ID.test(order.orderId)) return "orderId";
  if (order.creationDateMs !== undefined && !(Number.isFinite(order.creationDateMs) && order.creationDateMs > 0 && order.creationDateMs < 8.64e15)) {
    return "creationDateMs";
  }
  if (order.lines.length < 1 || order.lines.length > 50) return "lines must hold 1-50 lines";
  for (const l of order.lines) {
    if (l.sku !== undefined && (l.sku.length < 1 || l.sku.length > 50)) return "line sku";
    if (l.title !== undefined && (l.title.length < 1 || l.title.length > 80 || /[\u0000-\u001f\u007f]/.test(l.title))) return "line title";
    if (!isWhole(l.quantity, 1, 1_000)) return "line quantity";
    if (l.priceCents !== undefined && !isWhole(l.priceCents, 0, 10_000_000)) return "line priceCents";
    if (l.listingId !== undefined && !/^\d{1,40}$/.test(l.listingId)) return "line listingId";
  }
  if (order.refunds !== undefined) {
    if (order.refunds.length > 10) return "refunds must hold 0-10";
    for (const [i, r] of order.refunds.entries()) {
      if (!isWhole(r.amountCents, 1, 10_000_000)) return `refunds[${i}].amountCents`;
      if (r.lineIndex !== undefined && !isWhole(r.lineIndex, 0, order.lines.length - 1)) return `refunds[${i}].lineIndex`;
    }
  }
  return null;
}

/** Fixed, secret-free reasons an eBay control did not run. */
type EbayControlFailure = { ok: false; status?: number; error: string; detail?: string };

/** The fake's own error text for a refused control: a short validation reason, never a secret. */
async function refusalDetail(res: Response): Promise<string | undefined> {
  const body: unknown = await res.json().catch(() => null);
  const text = typeof body === "object" && body !== null ? (body as { error?: unknown }).error : undefined;
  return typeof text === "string" ? text.slice(0, 200).replace(/[\u0000-\u001f\u007f]/g, " ") : undefined;
}

/**
 * POSTs `body` to `__fake/ebay/<route>`. `skipped` outside fake mode and when
 * this deployment is not on the fake eBay; otherwise the fake's JSON answer.
 */
async function ebayControl(
  route: "consent" | "seller" | "orders" | "fulfillments" | "order-notice",
  body: unknown,
): Promise<{ kind: "skipped" } | { kind: "answer"; body: unknown } | ({ kind: "failed" } & EbayControlFailure)> {
  if (ebayTargetMode() !== "fake") return { kind: "skipped" };
  const payload = JSON.stringify(body);
  let res: Response | null;
  try {
    res = await controlFetch(`__fake/ebay/${route}`, `ebay/${route}`, () => ({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: payload,
    }));
  } catch (error) {
    return { kind: "failed", ok: false, error: error instanceof Error ? error.name : "unknown" };
  }
  if (res === null) return { kind: "skipped" };
  if (!res.ok) {
    const detail = await refusalDetail(res);
    return { kind: "failed", ok: false, status: res.status, error: "http", ...(detail !== undefined ? { detail } : {}) };
  }
  return { kind: "answer", body: await res.json().catch(() => null) };
}

const ebayControlFailure = v.object({
  ok: v.literal(false),
  status: v.optional(v.number()),
  error: v.string(),
  detail: v.optional(v.string()),
});

/**
 * A single-use authorization code for the namespace's seller (the fake's
 * `POST /__fake/ebay/consent`), which the ordinary code grant
 * (`credentials.connectEbay {code}`) exchanges: it replaces eBay's consent
 * page in fake mode. Throws, with a fixed message, when it cannot give one:
 * a namespace that is not this deployment's, a deployment not on the fake
 * eBay, or a fake that refused. Never returns a code from anywhere else.
 *
 * NEO-1124: `scope` is the consent URL's space-separated `scope`. Without it
 * the fake's session holds the five scopes of before shipped notices, and
 * refuses the shipped subscription.
 */
export const ebayConsent = internalAction({
  args: { ns: v.string(), seller: v.optional(fakeEbaySellerValidator), scope: v.optional(v.string()) },
  returns: v.object({ code: v.string() }),
  handler: async (_ctx, args): Promise<{ code: string }> => {
    if (!isOwnNamespace(args.ns)) throw new Error("fake eBay consent refused: namespace");
    if (args.scope !== undefined && !EBAY_CONSENT_SCOPE.test(args.scope)) {
      throw new Error("fake eBay consent refused: scope");
    }
    const out = await ebayControl("consent", {
      ns: args.ns,
      ...(args.seller !== undefined ? { seller: args.seller } : {}),
      ...(args.scope !== undefined ? { scope: args.scope } : {}),
    });
    if (out.kind === "skipped") throw new Error("fake eBay consent unavailable: this deployment is not on the fake eBay");
    if (out.kind === "failed") throw new Error(`fake eBay consent failed: ${out.status ?? out.error}`);
    const code = typeof out.body === "object" && out.body !== null ? (out.body as { code?: unknown }).code : undefined;
    // The code is opaque, but bounded: the connect action refuses one over 4096 characters.
    if (typeof code !== "string" || code.length === 0 || code.length > 4096) {
      throw new Error("fake eBay consent failed: unreadable answer");
    }
    return { code };
  },
});

const ebaySellerResult = v.union(
  v.object({
    ok: v.literal(true),
    skipped: v.boolean(),
    fulfillmentPolicyIds: v.array(v.string()),
    optedIn: v.union(v.boolean(), v.null()),
  }),
  ebayControlFailure,
);
type EbaySellerResult =
  | { ok: true; skipped: boolean; fulfillmentPolicyIds: string[]; optedIn: boolean | null }
  | EbayControlFailure;

/**
 * Seeds the seller's account (the fake's `POST /__fake/ebay/seller`): the
 * Selling Policy Management opt-in, and shipping policies, which NB never
 * creates. Seeding policies opts the seller in unless `optedIn: false`.
 * Skipped outside the fake eBay. `fulfillmentPolicyIds` are the policies'
 * ids in the order given.
 */
export const ebaySeller = internalAction({
  args: {
    ns: v.string(),
    seller: v.optional(fakeEbaySellerValidator),
    optedIn: v.optional(v.boolean()),
    fulfillmentPolicies: v.optional(v.array(fakeEbayFulfillmentPolicyValidator)),
  },
  returns: ebaySellerResult,
  handler: async (_ctx, args): Promise<EbaySellerResult> => {
    if (!isOwnNamespace(args.ns)) return { ok: false, error: "namespace refused" };
    if (args.fulfillmentPolicies !== undefined) {
      const refusal = fulfillmentPoliciesRefusal(args.fulfillmentPolicies);
      if (refusal !== null) return { ok: false, error: "fulfillmentPolicies refused", detail: refusal };
    }
    const out = await ebayControl("seller", {
      ns: args.ns,
      ...(args.seller !== undefined ? { seller: args.seller } : {}),
      ...(args.optedIn !== undefined ? { optedIn: args.optedIn } : {}),
      ...(args.fulfillmentPolicies !== undefined ? { fulfillmentPolicies: args.fulfillmentPolicies } : {}),
    });
    if (out.kind === "skipped") return { ok: true, skipped: true, fulfillmentPolicyIds: [], optedIn: null };
    if (out.kind === "failed") {
      const { kind: _kind, ...failure } = out;
      return failure;
    }
    const b = typeof out.body === "object" && out.body !== null ? (out.body as Record<string, unknown>) : {};
    const ids = Array.isArray(b.fulfillmentPolicyIds)
      ? b.fulfillmentPolicyIds.filter((id): id is string => typeof id === "string").slice(0, 10)
      : [];
    return {
      ok: true,
      skipped: false,
      fulfillmentPolicyIds: ids,
      optedIn: typeof b.optedIn === "boolean" ? b.optedIn : null,
    };
  },
});

const ebayOrdersResult = v.union(
  v.object({ ok: v.literal(true), skipped: v.boolean(), orderIds: v.array(v.string()) }),
  ebayControlFailure,
);
type EbayOrdersResult = { ok: true; skipped: boolean; orderIds: string[] } | EbayControlFailure;

/**
 * Injects one order into the seller's order history (the fake's `POST
 * /__fake/ebay/orders`), in NB's terms (`fakeEbayOrderValidator`). A new PAID
 * order sells down its SKUs' offers, as eBay does; a known `orderId` replaces
 * its order (so a cancel or refund can follow a sale). Skipped outside the
 * fake eBay.
 */
export const ebayOrders = internalAction({
  args: { ns: v.string(), seller: v.optional(fakeEbaySellerValidator), order: fakeEbayOrderValidator },
  returns: ebayOrdersResult,
  handler: async (_ctx, args): Promise<EbayOrdersResult> => {
    if (!isOwnNamespace(args.ns)) return { ok: false, error: "namespace refused" };
    const refusal = ebayOrderRefusal(args.order);
    if (refusal !== null) return { ok: false, error: "order refused", detail: refusal };
    const out = await ebayControl("orders", {
      ns: args.ns,
      ...(args.seller !== undefined ? { seller: args.seller } : {}),
      order: args.order,
    });
    if (out.kind === "skipped") return { ok: true, skipped: true, orderIds: [] };
    if (out.kind === "failed") {
      const { kind: _kind, ...failure } = out;
      return failure;
    }
    const b = typeof out.body === "object" && out.body !== null ? (out.body as Record<string, unknown>) : {};
    const ids = Array.isArray(b.orderIds) ? b.orderIds.filter((id): id is string => typeof id === "string").slice(0, 20) : [];
    return { ok: true, skipped: false, orderIds: ids };
  },
});

const ebayFulfillmentResult = v.union(v.object({ ok: v.literal(true), skipped: v.boolean() }), ebayControlFailure);
type EbayFulfillmentResult = { ok: true; skipped: boolean } | EbayControlFailure;

/**
 * NEO-810 — adds one shipping fulfilment to one of the seller's orders (the
 * fake's `POST /__fake/ebay/fulfillments`): the order becomes FULFILLED, its
 * `lastModifiedDate` moves (so NB's next "modified since" poll returns it with
 * a `fulfillmentHrefs` entry), and `shipping_fulfillment` answers this
 * tracking number and carrier code. Skipped outside the fake eBay.
 */
export const ebayFulfillment = internalAction({
  args: {
    ns: v.string(),
    seller: v.optional(fakeEbaySellerValidator),
    orderId: v.string(),
    trackingNumber: v.string(),
    carrierCode: v.string(),
    shippedDateMs: v.optional(v.number()),
  },
  returns: ebayFulfillmentResult,
  handler: async (_ctx, args): Promise<EbayFulfillmentResult> => {
    if (!isOwnNamespace(args.ns)) return { ok: false, error: "namespace refused" };
    if (!EBAY_ORDER_ID.test(args.orderId)) return { ok: false, error: "orderId refused" };
    if (!FAKE_TRACKING_NUMBER.test(args.trackingNumber)) return { ok: false, error: "trackingNumber refused" };
    if (!FAKE_CARRIER_CODE.test(args.carrierCode)) return { ok: false, error: "carrierCode refused" };
    if (args.shippedDateMs !== undefined && !isValidMs(args.shippedDateMs)) return { ok: false, error: "shippedDateMs refused" };
    const out = await ebayControl("fulfillments", {
      ns: args.ns,
      ...(args.seller !== undefined ? { seller: args.seller } : {}),
      orderId: args.orderId,
      trackingNumber: args.trackingNumber,
      carrierCode: args.carrierCode,
      ...(args.shippedDateMs !== undefined ? { shippedDateMs: args.shippedDateMs } : {}),
    });
    if (out.kind === "skipped") return { ok: true, skipped: true };
    if (out.kind === "failed") {
      const { kind: _kind, ...failure } = out;
      return failure;
    }
    return { ok: true, skipped: false };
  },
});

const ebayOrderNoticeResult = v.union(
  v.object({ ok: v.literal(true), skipped: v.boolean(), body: v.string(), signature: v.string() }),
  ebayControlFailure,
);
type EbayOrderNoticeResult = { ok: true; skipped: boolean; body: string; signature: string } | EbayControlFailure;

/**
 * NEO-1118 — the signed notice eBay would post for one of
 * the seller's orders (`topic`, NEO-1124: ORDER_CONFIRMATION when absent, or
 * ITEM_MARKED_SHIPPED, which also needs the order fulfilled) (the fake's `POST /__fake/ebay/order-notice`): the exact
 * JSON `body` and its `X-EBAY-SIGNATURE` value. The fake sends nothing itself;
 * `testing.sendMyEbayOrderNotice` delivers it. 409 until the seller has an
 * enabled subscription to that topic. Skipped (both strings empty) outside the fake eBay.
 */
export const ebayOrderNotice = internalAction({
  args: {
    ns: v.string(),
    seller: v.optional(fakeEbaySellerValidator),
    orderId: v.string(),
    topic: v.optional(fakeEbayNoticeTopicValidator),
  },
  returns: ebayOrderNoticeResult,
  handler: async (_ctx, args): Promise<EbayOrderNoticeResult> => {
    if (!isOwnNamespace(args.ns)) return { ok: false, error: "namespace refused" };
    if (!EBAY_ORDER_ID.test(args.orderId)) return { ok: false, error: "orderId refused" };
    const out = await ebayControl("order-notice", {
      ns: args.ns,
      ...(args.seller !== undefined ? { seller: args.seller } : {}),
      orderId: args.orderId,
      ...(args.topic !== undefined ? { topic: args.topic } : {}),
    });
    if (out.kind === "skipped") return { ok: true, skipped: true, body: "", signature: "" };
    if (out.kind === "failed") {
      const { kind: _kind, ...failure } = out;
      return failure;
    }
    const b = typeof out.body === "object" && out.body !== null ? (out.body as Record<string, unknown>) : {};
    if (typeof b.body !== "string" || b.body.length === 0 || typeof b.signature !== "string" || b.signature.length === 0) {
      return { ok: false, error: "unreadable answer" };
    }
    return { ok: true, skipped: false, body: b.body, signature: b.signature };
  },
});

/**
 * Which eBay this deployment's calls reach: `fake`, `sandbox`, `production`,
 * or `unconfigured` (nothing is sent). For CI and wrapper checks
 * (`npx convex run fakeBsc:ebayTarget`): a preview that does not say `fake`
 * would not talk to the fake eBay. Reads this deployment's own environment
 * only; sends nothing.
 */
export const ebayTarget = internalAction({
  args: {},
  returns: v.object({
    mode: v.union(v.literal("fake"), v.literal("sandbox"), v.literal("production"), v.literal("unconfigured")),
  }),
  handler: async (): Promise<{ mode: EbayTargetMode }> => ({ mode: ebayTargetMode() }),
});

// ── The fake MySlabs' test controls (NEO-749) ───────────────────────────────
//
// The fake MySlabs lives on the same service as the fake BSC and fake eBay
// (`services/fake-bsc`, CONTRACT.md "Fake MySlabs"). Like the eBay controls
// above, these act only when THIS deployment is on the fake MySlabs
// (`MYSLABS_ENVIRONMENT=fake` beside a usable fake target; `myslabsConfig()`
// says `fake`): beside the real MySlabs, or with MySlabs unconfigured, they
// send nothing. A caller seeds the namespace of a test user and checks it with
// `isOwnNamespace`. Nothing the fake answers here is a secret: its client pair
// is the fixed public one.

/** The slab events the fake's `mark` control takes: MySlabs' own three webhook words. */
export const fakeMyslabsEventValidator = v.union(
  v.literal("SOLD_PAYMENT_PENDING"),
  v.literal("PAYMENT_COMPLETE"),
  v.literal("NON_PAYMENT"),
);
export type FakeMyslabsEvent = (typeof fakeMyslabsEventValidator)["type"];

/** Most slabs one list control reads (the fake caps its own at 1000). */
export const MAX_FAKE_MYSLABS_SLABS = 200;

/** The fake's client id and secret are short fixed tokens; anything else is not its answer. */
const MYSLABS_CLIENT_PART = /^[A-Za-z0-9_-]{1,200}$/;

/**
 * Calls `__fake/myslabs/<route>`: a POST with `body`, or a GET with `query`.
 * `skipped` outside fake mode and when this deployment is not on the fake
 * MySlabs; otherwise the fake's JSON answer.
 */
async function myslabsControl(
  route: "client" | "mark" | "slabs" | "tracking" | "vacation",
  request: { body: unknown } | { query: string },
): Promise<{ kind: "skipped" } | { kind: "answer"; body: unknown } | ({ kind: "failed" } & EbayControlFailure)> {
  if (myslabsConfig()?.environment !== "fake") return { kind: "skipped" };
  let res: Response | null;
  try {
    res =
      "body" in request
        ? await controlFetch(`__fake/myslabs/${route}`, `myslabs/${route}`, () => ({
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(request.body),
          }))
        : await controlFetch(`__fake/myslabs/${route}?${request.query}`, `myslabs/${route}`, () => ({ method: "GET" }));
  } catch (error) {
    return { kind: "failed", ok: false, error: error instanceof Error ? error.name : "unknown" };
  }
  if (res === null) return { kind: "skipped" };
  if (!res.ok) {
    const detail = await refusalDetail(res);
    return { kind: "failed", ok: false, status: res.status, error: "http", ...(detail !== undefined ? { detail } : {}) };
  }
  return { kind: "answer", body: await res.json().catch(() => null) };
}

/**
 * The namespace's MySlabs key as a seller pastes it: base64 of
 * `client_id:client_secret`, the fake's fixed pair for the namespace (the
 * fake's `POST /__fake/myslabs/client`). Throws, with a fixed message, when it
 * cannot give one: a namespace that is not this deployment's, a deployment not
 * on the fake MySlabs, or a fake that refused. Never returns a key from
 * anywhere else.
 */
export const myslabsClient = internalAction({
  args: { ns: v.string() },
  returns: v.object({ key: v.string() }),
  handler: async (_ctx, args): Promise<{ key: string }> => {
    if (!isOwnNamespace(args.ns)) throw new Error("fake MySlabs key refused: namespace");
    const out = await myslabsControl("client", { body: { ns: args.ns } });
    if (out.kind === "skipped") throw new Error("fake MySlabs key unavailable: this deployment is not on the fake MySlabs");
    if (out.kind === "failed") throw new Error(`fake MySlabs key failed: ${out.status ?? out.error}`);
    const b = typeof out.body === "object" && out.body !== null ? (out.body as Record<string, unknown>) : {};
    const { clientId, clientSecret } = b;
    if (
      typeof clientId !== "string" ||
      typeof clientSecret !== "string" ||
      !MYSLABS_CLIENT_PART.test(clientId) ||
      !MYSLABS_CLIENT_PART.test(clientSecret)
    ) {
      throw new Error("fake MySlabs key failed: unreadable answer");
    }
    return { key: Buffer.from(`${clientId}:${clientSecret}`, "utf8").toString("base64") };
  },
});

const myslabsMarkResult = v.union(v.object({ ok: v.literal(true), skipped: v.boolean() }), ebayControlFailure);
type MyslabsMarkResult = { ok: true; skipped: boolean } | EbayControlFailure;

/**
 * Moves one of the namespace's slabs through a sale (the fake's `POST
 * /__fake/myslabs/mark`): `SOLD_PAYMENT_PENDING` (sold, no payment),
 * `PAYMENT_COMPLETE` (paid) or `NON_PAYMENT` (back for sale). The fake answers
 * 404 for a slab it does not have and 409 for a transition that does not
 * apply. The webhook envelope it hands back is dropped: NB's sales poll reads
 * the sale from MySlabs' list. Skipped outside the fake MySlabs.
 */
export const myslabsMark = internalAction({
  args: { ns: v.string(), slabId: v.number(), event: fakeMyslabsEventValidator },
  returns: myslabsMarkResult,
  handler: async (_ctx, args): Promise<MyslabsMarkResult> => {
    if (!isOwnNamespace(args.ns)) return { ok: false, error: "namespace refused" };
    if (!Number.isSafeInteger(args.slabId) || args.slabId < 1) return { ok: false, error: "slabId refused" };
    const out = await myslabsControl("mark", { body: { ns: args.ns, slabId: args.slabId, event: args.event } });
    if (out.kind === "skipped") return { ok: true, skipped: true };
    if (out.kind === "failed") {
      const { kind: _kind, ...failure } = out;
      return failure;
    }
    return { ok: true, skipped: false };
  },
});

/**
 * NEO-810 — sets `payment.tracking_number` on one of the namespace's PAID
 * slabs (the fake's `POST /__fake/myslabs/tracking`); the slab read shows it
 * and its `updated_date` moves. The fake answers 404 for a slab it does not
 * have and 409 for one that is not paid. MySlabs names no carrier and no
 * shipped date, so there is none to send. Skipped outside the fake MySlabs.
 */
export const myslabsTracking = internalAction({
  args: { ns: v.string(), slabId: v.number(), trackingNumber: v.string() },
  returns: myslabsMarkResult,
  handler: async (_ctx, args): Promise<MyslabsMarkResult> => {
    if (!isOwnNamespace(args.ns)) return { ok: false, error: "namespace refused" };
    if (!Number.isSafeInteger(args.slabId) || args.slabId < 1) return { ok: false, error: "slabId refused" };
    if (!FAKE_TRACKING_NUMBER.test(args.trackingNumber)) return { ok: false, error: "trackingNumber refused" };
    const out = await myslabsControl("tracking", {
      body: { ns: args.ns, slabId: args.slabId, trackingNumber: args.trackingNumber },
    });
    if (out.kind === "skipped") return { ok: true, skipped: true };
    if (out.kind === "failed") {
      const { kind: _kind, ...failure } = out;
      return failure;
    }
    return { ok: true, skipped: false };
  },
});

const myslabsSlabsResult = v.union(
  v.object({
    ok: v.literal(true),
    skipped: v.boolean(),
    total: v.number(),
    slabs: v.array(
      v.object({
        id: v.number(),
        title: v.string(),
        status: v.string(),
        externalId: v.string(),
        priceCents: v.number(),
        shippingCents: v.number(),
        /** The `minimum_offer` NB sent, in whole cents; absent when the slab has none (offers off). */
        minimumOfferCents: v.optional(v.number()),
      }),
    ),
  }),
  ebayControlFailure,
);
type FakeMyslabsSlab = {
  id: number;
  title: string;
  status: string;
  externalId: string;
  /** The `price` NB sent, in whole cents (0 when the fake's slab has none NB could read). */
  priceCents: number;
  /** The `shipping_cost` NB sent, in whole cents (0 likewise). */
  shippingCents: number;
  /** The slab's `minimum_offer` in whole cents; absent when the fake's slab carries none. */
  minimumOfferCents?: number;
};
type MyslabsSlabsResult =
  | { ok: true; skipped: boolean; total: number; slabs: FakeMyslabsSlab[] }
  | EbayControlFailure;

/**
 * The namespace's slabs, newest first (the fake's `GET /__fake/myslabs/slabs`):
 * id, title, the fake's own status word and the `external_id` NB sent, for a
 * spec to read. At most `MAX_FAKE_MYSLABS_SLABS`; `total` is the whole count.
 * Skipped outside the fake MySlabs.
 */
export const myslabsSlabs = internalAction({
  args: { ns: v.string(), limit: v.optional(v.number()) },
  returns: myslabsSlabsResult,
  handler: async (_ctx, args): Promise<MyslabsSlabsResult> => {
    if (!isOwnNamespace(args.ns)) return { ok: false, error: "namespace refused" };
    const limit = Math.min(Math.max(Math.trunc(args.limit ?? MAX_FAKE_MYSLABS_SLABS), 1), MAX_FAKE_MYSLABS_SLABS);
    const out = await myslabsControl("slabs", { query: `ns=${encodeURIComponent(args.ns)}&limit=${limit}` });
    if (out.kind === "skipped") return { ok: true, skipped: true, total: 0, slabs: [] };
    if (out.kind === "failed") {
      const { kind: _kind, ...failure } = out;
      return failure;
    }
    const b = typeof out.body === "object" && out.body !== null ? (out.body as Record<string, unknown>) : {};
    const slabs: FakeMyslabsSlab[] = [];
    for (const raw of Array.isArray(b.slabs) ? b.slabs.slice(0, MAX_FAKE_MYSLABS_SLABS) : []) {
      if (typeof raw !== "object" || raw === null) continue;
      const s = raw as Record<string, unknown>;
      const internal = typeof s.internal === "object" && s.internal !== null ? (s.internal as Record<string, unknown>) : {};
      if (typeof s.id !== "number" || !Number.isSafeInteger(s.id)) continue;
      const minimumOfferCents = myslabsValueToCents(s.minimum_offer);
      slabs.push({
        id: s.id,
        title: typeof s.title === "string" ? s.title.slice(0, 200) : "",
        status: typeof internal.status === "string" ? internal.status.slice(0, 40) : typeof s.status === "string" ? s.status.slice(0, 40) : "",
        externalId: typeof s.external_id === "string" ? s.external_id.slice(0, 200) : "",
        priceCents: myslabsValueToCents(s.price) ?? 0,
        shippingCents: myslabsValueToCents(s.shipping_cost) ?? 0,
        ...(minimumOfferCents !== null ? { minimumOfferCents } : {}),
      });
    }
    return { ok: true, skipped: false, total: typeof b.total === "number" ? b.total : slabs.length, slabs };
  },
});

const myslabsVacationResult = v.union(v.object({ ok: v.literal(true), skipped: v.boolean() }), ebayControlFailure);
type MyslabsVacationResult = { ok: true; skipped: boolean } | EbayControlFailure;

/**
 * Puts the namespace's fake seller on vacation, or brings it back (the fake's
 * `POST /__fake/myslabs/vacation`, NEO-819). While it is on, the fake answers
 * `[]` to the for-sale and no-status reads of `GET my/slabs`, as MySlabs does
 * for a seller on vacation. Off by default; the fake's reset clears it.
 * Skipped outside the fake MySlabs.
 */
export const myslabsVacation = internalAction({
  args: { ns: v.string(), on: v.boolean() },
  returns: myslabsVacationResult,
  handler: async (_ctx, args): Promise<MyslabsVacationResult> => {
    if (!isOwnNamespace(args.ns)) return { ok: false, error: "namespace refused" };
    const out = await myslabsControl("vacation", { body: { ns: args.ns, on: args.on } });
    if (out.kind === "skipped") return { ok: true, skipped: true };
    if (out.kind === "failed") {
      const { kind: _kind, ...failure } = out;
      return failure;
    }
    return { ok: true, skipped: false };
  },
});
