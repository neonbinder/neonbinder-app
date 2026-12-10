/**
 * NEO-780 — `fetchBscSelectorOptionsAs`: the BSC selector fetch run for a
 * NAMED owner with no signed-in caller (the nightly new-set check).
 *
 * The three things that make it the owner's, never `ctx.auth`'s:
 *   - the token is the owner's saved BSC sign-in (`siteTokenFor` with the
 *     owner's id and `explicitUserId`); `siteTokenForCurrentUser` is never asked
 *     (it would throw "Not authenticated" on this empty identity),
 *   - the call gate is bound to the owner's domain (`ns:<namespace>` on the
 *     fake, the one `"deployment"` key on real BSC),
 *   - the call carries no signed-in identity at all (`t.action`, no
 *     `withIdentity`).
 * And the public `fetchBscSelectorOptions` is exactly as before: it refuses a
 * caller who is not an admin. `bscTokenCallsGateKey.test.ts` pins the signed-in
 * caller's own key.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { resetBscInflightForTests } from "./lib/bscCallTelemetry";
import { fakeBscNamespaceFor } from "./testing";
import * as bscAdapter from "./adapters/buysportscards";
import * as selectorOptionsModule from "./selectorOptions";

vi.mock("./lib/bscFakeIdToken", () => ({
  nodeBscIdToken: async () => "stub-id-token",
  idTokenExpiresAt: (_token: string, fallback: number) => fallback,
}));

const st = vi.hoisted(() => ({
  keys: [] as string[],
  tokenReads: [] as Array<{ userId: string; site: string; opts: unknown }>,
  currentUserReads: 0,
}));

vi.mock("./credentials", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./credentials")>();
  return {
    ...actual,
    siteTokenFor: async (_ctx: unknown, userId: string, site: string, opts: unknown) => {
      st.tokenReads.push({ userId, site, opts });
      return { token: `tok-for-${userId}` };
    },
    siteTokenForCurrentUser: async () => {
      st.currentUserReads += 1;
      throw new Error("Not authenticated");
    },
  };
});
await import("./credentials");

vi.mock("./bscCallGate", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./bscCallGate")>();
  const { openBscCallGate } = await import("../lib/testing/bsc-open-gate");
  return {
    ...actual,
    bscCallGateFor: (_ctx: unknown, key: string) => {
      st.keys.push(key);
      return openBscCallGate();
    },
  };
});

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const CLOUD_URL = "https://happy-otter-123.convex.cloud";
const OWNER = "user_neo780_nightly_owner";
const ADMIN = {
  subject: "admin_neo780_signed_in",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_neo780_signed_in",
  name: "Admin",
  role: "admin",
};

function armFake() {
  vi.stubEnv("NEONBINDER_BSC_API_BASE", "https://neonbinder-fake-bsc-0000-uc.a.run.app");
  vi.stubEnv("NEONBINDER_FAKE_BSC_KEY", "caller-key");
  vi.stubEnv("TESTING_RESET_SECRET", "armed");
  vi.stubEnv("CONVEX_CLOUD_URL", CLOUD_URL);
}

function stubFetch() {
  const sent: Array<{ headers: Headers }> = [];
  vi.stubGlobal("fetch", (async (_url: string, init: RequestInit) => {
    sent.push({ headers: new Headers(init.headers) });
    return Response.json({ aggregations: { sport: [{ label: "Baseball", slug: "baseball", count: 3 }] } });
  }) as typeof fetch);
  return sent;
}

beforeEach(() => {
  resetBscInflightForTests();
  st.keys.length = 0;
  st.tokenReads.length = 0;
  st.currentUserReads = 0;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const ownerFetch = (t: ReturnType<typeof convexTest>) =>
  t.action(internal.adapters.buysportscards.fetchBscSelectorOptionsAs, {
    ownerId: OWNER,
    level: "sport",
    parentFilters: {},
  });

describe("fetchBscSelectorOptionsAs runs as the owner, with no signed-in caller", () => {
  test("the token is the owner's saved sign-in, and the caller's identity is never asked", async () => {
    const t = convexTest(schema, modules);
    stubFetch();
    const result = await ownerFetch(t);
    expect(result).toMatchObject({ success: true, options: [{ value: "Baseball", platformValue: "baseball" }] });
    expect(st.tokenReads).toEqual([
      { userId: OWNER, site: "buysportscards", opts: { explicitUserId: true } },
    ]);
    expect(st.currentUserReads).toBe(0);
  });

  test("on the fake, the call gate is the owner's namespace, not a signed-in user's", async () => {
    armFake();
    const t = convexTest(schema, modules);
    const sent = stubFetch();
    await ownerFetch(t);
    expect(new Set(st.keys)).toEqual(new Set([`ns:${fakeBscNamespaceFor(OWNER, CLOUD_URL)}`]));
    // A token-bearing request names no namespace header: the fake reads the token.
    for (const { headers } of sent) expect(headers.get("x-nb-fake-ns")).toBeNull();
  });

  test("on real BuySportsCards, the gate is the one deployment key", async () => {
    vi.stubEnv("CONVEX_CLOUD_URL", CLOUD_URL);
    const t = convexTest(schema, modules);
    stubFetch();
    await ownerFetch(t);
    expect(st.keys.length).toBeGreaterThanOrEqual(1);
    expect(new Set(st.keys)).toEqual(new Set(["deployment"]));
  });

  test("no token for the owner is a failed answer, never a throw", async () => {
    const t = convexTest(schema, modules);
    stubFetch();
    const credentials = await import("./credentials");
    vi.spyOn(credentials, "siteTokenFor").mockResolvedValueOnce(null);
    const result = await ownerFetch(t);
    expect(result.success).toBe(false);
    expect(result.options).toEqual([]);
  });
});

describe("the public fetch is unchanged and nothing public runs as the owner", () => {
  test("fetchBscSelectorOptions still refuses a caller with no identity and a non-admin", async () => {
    const t = convexTest(schema, modules);
    stubFetch();
    const args = { level: "sport", parentFilters: {} };
    await expect(t.action(api.adapters.buysportscards.fetchBscSelectorOptions, args)).rejects.toThrow(
      /Not authenticated/,
    );
    await expect(
      t.withIdentity({ ...ADMIN, role: "user" }).action(api.adapters.buysportscards.fetchBscSelectorOptions, args),
    ).rejects.toThrow(/Admin access required/);
    expect(st.tokenReads).toEqual([]);
  });

  test("a signed-in admin's fetch still reads THEIR token through the caller's identity path", async () => {
    const t = convexTest(schema, modules);
    stubFetch();
    const result = await t
      .withIdentity(ADMIN)
      .action(api.adapters.buysportscards.fetchBscSelectorOptions, { level: "sport", parentFilters: {} });
    // The stub throws "Not authenticated" for the caller path: it was taken.
    expect(st.currentUserReads).toBe(1);
    expect(st.tokenReads).toEqual([]);
    expect(result.success).toBe(false);
  });

  test("every owner-mode entry is internal; the public ones are not", () => {
    type Registered = { isInternal?: boolean; isPublic?: boolean };
    const reg = (fn: unknown) => fn as Registered;
    for (const fn of [
      bscAdapter.fetchBscSelectorOptionsAs,
      selectorOptionsModule.ensureSelectorOptionsAs,
      selectorOptionsModule.fetchAggregatedOptionsAs,
      selectorOptionsModule.syncSetsAcrossManufacturersAs,
      selectorOptionsModule.getSelectorOptionsInternal,
      selectorOptionsModule.getSelectorOptionByIdInternal,
      selectorOptionsModule.getAncestorChainInternal,
      selectorOptionsModule.storeSelectorOptionsInternal,
    ]) {
      expect(reg(fn).isInternal).toBe(true);
      expect(reg(fn).isPublic).not.toBe(true);
    }
    for (const fn of [
      bscAdapter.fetchBscSelectorOptions,
      selectorOptionsModule.ensureSelectorOptions,
      selectorOptionsModule.fetchAggregatedOptions,
      selectorOptionsModule.syncSetsAcrossManufacturers,
      selectorOptionsModule.getSelectorOptions,
      selectorOptionsModule.getSelectorOptionById,
      selectorOptionsModule.getAncestorChain,
      selectorOptionsModule.storeSelectorOptions,
    ]) {
      expect(reg(fn).isPublic).toBe(true);
    }
  });
});
