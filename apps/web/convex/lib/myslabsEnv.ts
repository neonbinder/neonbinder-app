/**
 * NEO-749 — whether this deployment is wired to MySlabs, and which MySlabs.
 *
 * Read from Convex env on every call (cheap; env can change without a
 * deploy). Convex holds no MySlabs key: the browser service holds it in
 * Secret Manager and does every token exchange. Convex needs only which
 * MySlabs to talk to:
 *
 *   MYSLABS_ENVIRONMENT  "production" | "fake"
 *
 * Unset or any other value means MySlabs is NOT configured: Connect is
 * refused, and the drain and the poll skip MySlabs without error
 * (`myslabsConfig()` null). Safe to import from any runtime.
 *
 * `fake` points every MySlabs call at the standing fake (`services/fake-bsc`,
 * CONTRACT.md "Fake MySlabs"), the service the fake BSC and fake eBay live on.
 * It is valid ONLY beside `TESTING_RESET_SECRET` and a fake BSC target
 * (`resolveBscTarget` says `fake`: the one host pin and caller key). Anything
 * else is "not configured", logged loudly; it NEVER falls back to production,
 * whatever else is set. Mirrors `lib/ebayEnv.ts`.
 */
import { resolveBscTarget, type BscEnv } from "./bscHttp";

export type MyslabsEnvironment = "production" | "fake";

export interface MyslabsConfig {
  environment: MyslabsEnvironment;
  /** REST API base, e.g. `https://myslabs.com/api/v2`. */
  apiBase: string;
}

/** The real MySlabs API base. */
export const MYSLABS_PRODUCTION_API_BASE = "https://myslabs.com/api/v2";

function envValue(name: string, env: BscEnv = process.env): string | null {
  const raw = env[name];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * True when this deployment ASKED for the fake MySlabs
 * (`MYSLABS_ENVIRONMENT=fake`), whether or not the ask is usable. Key naming
 * reads this, not `myslabsConfig()`: a test deployment whose fake settings are
 * unusable must still use fake keys (and be refused), never a bare per-user key.
 */
export function fakeMyslabsRequested(env: BscEnv = process.env): boolean {
  return envValue("MYSLABS_ENVIRONMENT", env) === "fake";
}

/** Logged at most once a minute per reason: `myslabsConfig()` runs on every call and every subscribed query. */
const FAKE_MISCONFIG_LOG_EVERY_MS = 60_000;
const fakeMisconfigLoggedAt = new Map<string, number>();

/** Tests only: the throttle otherwise leaks across cases. */
export function __resetMyslabsFakeLogThrottle(): void {
  fakeMisconfigLoggedAt.clear();
}

function logFakeMisconfigured(reason: string): void {
  const now = Date.now();
  const last = fakeMisconfigLoggedAt.get(reason);
  if (last !== undefined && now - last < FAKE_MISCONFIG_LOG_EVERY_MS) return;
  fakeMisconfigLoggedAt.set(reason, now);
  // Platform and reason only: no env value, URL or key.
  console.error(
    JSON.stringify({ msg: "myslabs_fake_misconfigured", platform: "myslabs", reason, outcome: "not_configured" }),
  );
}

/** The fake MySlabs config, or null (logged) when `MYSLABS_ENVIRONMENT=fake` is not beside everything it needs. */
function fakeMyslabsConfig(env: BscEnv): MyslabsConfig | null {
  if (!envValue("TESTING_RESET_SECRET", env)) {
    logFakeMisconfigured("not_a_test_deployment");
    return null;
  }
  const target = resolveBscTarget(env);
  if (target.mode !== "fake") {
    logFakeMisconfigured(target.mode === "misconfigured" ? "fake_target_misconfigured" : "bsc_target_not_fake");
    return null;
  }
  return { environment: "fake", apiBase: `${target.origin}/myslabs/api/v2` };
}

/** The deployment's MySlabs wiring, or null when it is not configured. */
export function myslabsConfig(env: BscEnv = process.env): MyslabsConfig | null {
  const environment = envValue("MYSLABS_ENVIRONMENT", env);
  if (environment === "fake") return fakeMyslabsConfig(env);
  if (environment === "production") return { environment: "production", apiBase: MYSLABS_PRODUCTION_API_BASE };
  return null;
}

/** True when the deployment is wired to MySlabs. */
export function myslabsConfigured(): boolean {
  return myslabsConfig() !== null;
}
