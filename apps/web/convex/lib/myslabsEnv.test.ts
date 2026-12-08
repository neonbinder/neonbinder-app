import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  MYSLABS_PRODUCTION_API_BASE,
  __resetMyslabsFakeLogThrottle,
  fakeMyslabsRequested,
  myslabsConfig,
  myslabsConfigured,
} from "./myslabsEnv";

const FAKE_ROOT = "https://neonbinder-fake-bsc-0000-uc.a.run.app";

/** A fully wired fake-mode deployment, then `over` on top (a "" unsets). */
function fakeEnv(over: Partial<Record<string, string>> = {}) {
  const env: Record<string, string> = {
    MYSLABS_ENVIRONMENT: "fake",
    TESTING_RESET_SECRET: "armed",
    NEONBINDER_BSC_API_BASE: FAKE_ROOT,
    NEONBINDER_FAKE_BSC_KEY: "caller-key",
    ...over,
  };
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
}

let errors: string[];

beforeEach(() => {
  __resetMyslabsFakeLogThrottle();
  errors = [];
  vi.spyOn(console, "error").mockImplementation((line: unknown) => {
    errors.push(String(line));
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("myslabsConfig (NEO-749)", () => {
  test("is null when nothing is set", () => {
    vi.stubEnv("MYSLABS_ENVIRONMENT", "");
    expect(myslabsConfig()).toBeNull();
    expect(myslabsConfigured()).toBe(false);
    expect(fakeMyslabsRequested()).toBe(false);
  });

  test("production picks the real API base", () => {
    vi.stubEnv("MYSLABS_ENVIRONMENT", "production");
    expect(myslabsConfig()).toEqual({ environment: "production", apiBase: MYSLABS_PRODUCTION_API_BASE });
    expect(myslabsConfigured()).toBe(true);
  });

  test("an unknown environment (even eBay's sandbox word) is not configured", () => {
    vi.stubEnv("MYSLABS_ENVIRONMENT", "sandbox");
    expect(myslabsConfig()).toBeNull();
    vi.stubEnv("MYSLABS_ENVIRONMENT", "staging");
    expect(myslabsConfig()).toBeNull();
  });

  test("a wired fake deployment points apiBase at the fake", () => {
    fakeEnv();
    expect(myslabsConfig()).toEqual({ environment: "fake", apiBase: `${FAKE_ROOT}/myslabs/api/v2` });
    expect(myslabsConfigured()).toBe(true);
    expect(fakeMyslabsRequested()).toBe(true);
  });

  // The rule: unusable fake settings are "not configured", loudly, and never
  // production.
  test.each([
    ["no testing flag (a production deployment)", { TESTING_RESET_SECRET: "" }, "not_a_test_deployment"],
    ["no fake BSC base (the BSC is real)", { NEONBINDER_BSC_API_BASE: "" }, "bsc_target_not_fake"],
    ["a base that is not the fake's host", { NEONBINDER_BSC_API_BASE: "https://example.com" }, "fake_target_misconfigured"],
    ["no caller key", { NEONBINDER_FAKE_BSC_KEY: "" }, "fake_target_misconfigured"],
  ])("%s: not configured, logged, never production", (_name, over, reason) => {
    fakeEnv(over);
    expect(myslabsConfig()).toBeNull();
    expect(myslabsConfigured()).toBe(false);
    const logged = errors.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ msg: "myslabs_fake_misconfigured", platform: "myslabs", reason, outcome: "not_configured" });
    // Platform and reason only: no key, URL or env value.
    expect(errors.join("")).not.toMatch(/caller-key|example\.com|a\.run\.app/);
  });

  test("the misconfiguration log repeats at most once a minute per reason", () => {
    fakeEnv({ TESTING_RESET_SECRET: "" });
    myslabsConfig();
    myslabsConfig();
    expect(errors).toHaveLength(1);
  });

  test("only the exact word fake asks for it", () => {
    vi.stubEnv("MYSLABS_ENVIRONMENT", "Fake");
    expect(fakeMyslabsRequested()).toBe(false);
  });
});
