/**
 * NEO-749 — the testing endpoints' fake MySlabs paths:
 *   - `getMyFakeMyslabsKey` / `connectMyFakeMyslabsSeller` / `markMyMyslabsSlab` /
 *     `listMyMyslabsSlabs` / `setMyMyslabsVacation`, scoped to the caller's namespace and locked like the
 *     fake eBay controls,
 *   - `pollMySalesNow` for MySlabs,
 *   - `seedMyTestCredentials` connecting the fake seller.
 *
 * `internal.fakeBsc.*` is replaced in the module map by a stand-in that
 * records its calls, so these tests pin what testing.ts sends the fake's
 * Convex module (which namespace, which slab, which event), not how that
 * module talks to the fake (`fakeBsc.myslabs.test.ts`).
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { v } from "convex/values";
import { api } from "./_generated/api";
import { internalAction } from "./_generated/server";
import schema from "./schema";
import { __resetContractCache } from "./credentials";
import { fakeBscNamespaceFor, fakeMyslabsMode } from "./testing";

// The adapter's two calls `endMyMyslabsSlab` makes are spied; every other export stays real.
const adapter = vi.hoisted(() => ({
  open: vi.fn(),
  del: vi.fn(),
}));
vi.mock("./adapters/myslabsSeller", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./adapters/myslabsSeller")>()),
  openMyslabsSellerSession: adapter.open,
  deleteSlab: adapter.del,
}));

const USER_A = "user_myslabsfake_aaaa";
const USER_B = "user_myslabsfake_bbbb";
const CLOUD_URL = "https://happy-otter-123.convex.cloud";
const BROWSER = "http://localhost:9999";
const ACCOUNT_KEY = "a".repeat(64);
const FAKE_ENV = {
  TESTING_RESET_SECRET: "test-enabled",
  NEONBINDER_BSC_API_BASE: "https://neonbinder-fake-bsc-abc123-uc.a.run.app",
  NEONBINDER_FAKE_BSC_KEY: "caller-key",
  CONVEX_CLOUD_URL: CLOUD_URL,
  MYSLABS_ENVIRONMENT: "fake",
};

type Call = { fn: string; args: Record<string, unknown> };
const calls: Call[] = [];
/** What the stand-in answers next; `fakeBsc.ts` reports failure in its result, it never throws (except the key). */
let nextResult: unknown = { ok: true, skipped: false };
let keyFails = false;
const FAILED = { ok: false, status: 409, error: "http", detail: "that slab is not for sale" };

function recorder(fn: string, answer?: () => unknown) {
  return internalAction({
    args: {
      ns: v.optional(v.string()),
      slabId: v.optional(v.number()),
      event: v.optional(v.string()),
      limit: v.optional(v.number()),
      on: v.optional(v.boolean()),
    },
    returns: v.any(),
    handler: async (_ctx, args) => {
      calls.push({ fn, args });
      if (fn === "myslabsClient" && keyFails) throw new Error("fake MySlabs key failed: 500");
      const result = nextResult;
      nextResult = { ok: true, skipped: false };
      const r = result as { ok?: boolean; skipped?: boolean };
      return answer && r.ok === true && r.skipped !== true ? answer() : result;
    },
  });
}

const stubFakeBsc = {
  resetNamespace: recorder("resetNamespace"),
  myslabsClient: recorder("myslabsClient", () => ({ key: "ZmFrZS1waWFy" })),
  myslabsMark: recorder("myslabsMark"),
  myslabsVacation: recorder("myslabsVacation"),
  myslabsSlabs: recorder("myslabsSlabs", () => ({
    ok: true,
    skipped: false,
    total: 2,
    slabs: [
      { id: 12, title: "NB card twelve", status: "ON_SALE", externalId: "NB3-x-R-A", priceCents: 1200, shippingCents: 450, minimumOfferCents: 875 },
      { id: 11, title: "NB card eleven", status: "SOLD", externalId: "NB3-y-R-B", priceCents: 999, shippingCents: 0 },
    ],
  })),
};

const modules = {
  ...(import.meta as unknown as { glob: (pattern: string) => Record<string, () => Promise<unknown>> }).glob(
    "./**/*.*s",
  ),
  "./fakeBsc.ts": async () => stubFakeBsc,
};

function useFakeEnv(): void {
  for (const [key, value] of Object.entries(FAKE_ENV)) vi.stubEnv(key, value);
}

const as = (t: ReturnType<typeof convexTest>, user = USER_A) => t.withIdentity({ subject: user });
const callAs = (t: ReturnType<typeof convexTest>, user: string | null | undefined) =>
  user === null ? t : as(t, user ?? USER_A);

beforeEach(() => {
  adapter.open.mockReset();
  adapter.del.mockReset();
  calls.length = 0;
  nextResult = { ok: true, skipped: false };
  keyFails = false;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("fakeMyslabsMode", () => {
  test("is true only on a testing deployment wired to the fake, and never from the env flag alone", () => {
    expect(fakeMyslabsMode()).toBe(false);
    vi.stubEnv("MYSLABS_ENVIRONMENT", "fake");
    // No testing flag and no fake BSC beside it: not configured, not fake.
    expect(fakeMyslabsMode()).toBe(false);
    useFakeEnv();
    expect(fakeMyslabsMode()).toBe(true);
    vi.stubEnv("TESTING_RESET_SECRET", "");
    expect(fakeMyslabsMode()).toBe(false);
  });

  test("a production deployment is not the fake", () => {
    useFakeEnv();
    vi.stubEnv("MYSLABS_ENVIRONMENT", "production");
    expect(fakeMyslabsMode()).toBe(false);
  });
});

/** The locks every fake MySlabs control shares. */
function lockedLikeTheOtherTestingControls(
  name: string,
  call: (t: ReturnType<typeof convexTest>, user?: string | null) => Promise<unknown>,
  /** Extra assertion run after each refused call, for controls that reach MySlabs by another door than the fake's. */
  alsoUntouched: () => void = () => {},
) {
  describe(`${name} locks`, () => {
    test("throws where TESTING_RESET_SECRET is unset, before anything else", async () => {
      useFakeEnv();
      vi.stubEnv("TESTING_RESET_SECRET", "");
      await expect(call(convexTest(schema, modules))).rejects.toThrow(/not enabled/);
      expect(calls).toEqual([]);
      alsoUntouched();
    });

    test("refuses an anonymous caller", async () => {
      useFakeEnv();
      await expect(call(convexTest(schema, modules), null)).rejects.toThrow(/Not authenticated/);
      expect(calls).toEqual([]);
      alsoUntouched();
    });

    test("refuses a deployment whose MySlabs is not the fake", async () => {
      useFakeEnv();
      vi.stubEnv("MYSLABS_ENVIRONMENT", "production");
      await expect(call(convexTest(schema, modules))).rejects.toThrow(/does not talk to the fake MySlabs/);
      vi.stubEnv("MYSLABS_ENVIRONMENT", "");
      await expect(call(convexTest(schema, modules))).rejects.toThrow(/does not talk to the fake MySlabs/);
      expect(calls).toEqual([]);
      alsoUntouched();
    });
  });
}

/** A browser service that honours a fake MySlabs key, and the connect answer it gives. */
function stubBrowser(connectAnswer: () => Response = () => Response.json({ accountKey: ACCOUNT_KEY, expiresAt: Date.now() + 86_400_000 })) {
  const browserCalls: Array<{ path: string; body: Record<string, unknown> | null }> = [];
  vi.stubEnv("NEONBINDER_BROWSER_URL", BROWSER);
  __resetContractCache();
  vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "");
  vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url));
    if (u.pathname === "/health") {
      return Response.json({ status: "ok", environment: "test", contractVersion: 3, bscTarget: "fake", ebayFake: true, myslabsFake: true });
    }
    browserCalls.push({ path: u.pathname, body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
    if (u.pathname === "/myslabs/connect") return connectAnswer();
    throw new Error(`unexpected ${u.pathname}`);
  }) as typeof fetch);
  return browserCalls;
}

describe("getMyFakeMyslabsKey", () => {
  lockedLikeTheOtherTestingControls("getMyFakeMyslabsKey", (t, user) => callAs(t, user).action(api.testing.getMyFakeMyslabsKey, {}));

  test("asks for the caller's own namespace and hands back the key", async () => {
    useFakeEnv();
    const result = await as(convexTest(schema, modules), USER_B).action(api.testing.getMyFakeMyslabsKey, {});
    expect(result).toEqual({ key: "ZmFrZS1waWFy" });
    expect(calls).toEqual([{ fn: "myslabsClient", args: { ns: fakeBscNamespaceFor(USER_B, CLOUD_URL) } }]);
  });

  test("takes no namespace, so no other user's key can be named", async () => {
    useFakeEnv();
    await expect(
      as(convexTest(schema, modules)).action(api.testing.getMyFakeMyslabsKey, { ns: "someone-else" } as never),
    ).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});

describe("connectMyFakeMyslabsSeller", () => {
  lockedLikeTheOtherTestingControls("connectMyFakeMyslabsSeller", (t, user) =>
    callAs(t, user).action(api.testing.connectMyFakeMyslabsSeller, {}),
  );

  test("connects with the caller's own fake key, listing on, and records the connection", async () => {
    useFakeEnv();
    const browserCalls = stubBrowser();
    const t = convexTest(schema, modules);
    expect(await as(t).action(api.testing.connectMyFakeMyslabsSeller, {})).toEqual({ connected: true });
    expect(calls).toEqual([{ fn: "myslabsClient", args: { ns: fakeBscNamespaceFor(USER_A, CLOUD_URL) } }]);
    const connect = browserCalls.filter((c) => c.path === "/myslabs/connect");
    expect(connect).toHaveLength(1);
    expect(connect[0].body).toMatchObject({ myslabsKey: "ZmFrZS1waWFy" });
    const state = await t.run(async (ctx) =>
      (await ctx.db.query("marketplaceListingStates").collect()).find((r) => r.ownerId === USER_A && r.platform === "myslabs"),
    );
    expect(state?.listingStartedAt).toBeTypeOf("number");
    expect(state?.testListingOff).not.toBe(true);
    const profile = await t.run(async (ctx) => (await ctx.db.query("userProfiles").collect()).find((p) => p.userId === USER_A));
    expect(profile?.marketplaceAccountIds?.myslabsAccountKey).toBe(ACCOUNT_KEY);
  });

  test("a key MySlabs refuses throws with the reason and connects nothing", async () => {
    useFakeEnv();
    stubBrowser(() => Response.json({ error_class: "invalid_client" }, { status: 401 }));
    const t = convexTest(schema, modules);
    await expect(as(t).action(api.testing.connectMyFakeMyslabsSeller, {})).rejects.toThrow(/did not connect: keyNotAccepted/);
    expect(await t.run(async (ctx) => (await ctx.db.query("marketplaceListingStates").collect()).length)).toBe(0);
  });
});

describe("markMyMyslabsSlab", () => {
  lockedLikeTheOtherTestingControls("markMyMyslabsSlab", (t, user) =>
    callAs(t, user).action(api.testing.markMyMyslabsSlab, { slabId: "7", event: "PAYMENT_COMPLETE" }),
  );

  test("marks the slab on the caller's own namespace, the id as a number", async () => {
    useFakeEnv();
    const result = await as(convexTest(schema, modules), USER_B).action(api.testing.markMyMyslabsSlab, {
      slabId: "42",
      event: "SOLD_PAYMENT_PENDING",
    });
    expect(result).toEqual({ slabId: "42", event: "SOLD_PAYMENT_PENDING" });
    expect(calls).toEqual([
      { fn: "myslabsMark", args: { ns: fakeBscNamespaceFor(USER_B, CLOUD_URL), slabId: 42, event: "SOLD_PAYMENT_PENDING" } },
    ]);
  });

  test.each(["", "0", "-3", "1.5", "7x", " 7", "12345678901234567"])("refuses the slab id %j before calling the fake", async (slabId) => {
    useFakeEnv();
    await expect(
      as(convexTest(schema, modules)).action(api.testing.markMyMyslabsSlab, { slabId, event: "PAYMENT_COMPLETE" }),
    ).rejects.toThrow(/slabId must be a whole number/);
    expect(calls).toEqual([]);
  });

  test("takes only MySlabs' three events, and no namespace", async () => {
    useFakeEnv();
    const t = convexTest(schema, modules);
    await expect(as(t).action(api.testing.markMyMyslabsSlab, { slabId: "7", event: "REFUND" } as never)).rejects.toThrow();
    await expect(
      as(t).action(api.testing.markMyMyslabsSlab, { slabId: "7", event: "NON_PAYMENT", ns: "someone-else" } as never),
    ).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  test("throws the fake's own reason when it refuses the move", async () => {
    useFakeEnv();
    nextResult = FAILED;
    await expect(
      as(convexTest(schema, modules)).action(api.testing.markMyMyslabsSlab, { slabId: "7", event: "NON_PAYMENT" }),
    ).rejects.toThrow("Fake MySlabs did not mark the slab: that slab is not for sale (409)");
  });
});

describe("setMyMyslabsVacation", () => {
  lockedLikeTheOtherTestingControls("setMyMyslabsVacation", (t, user) =>
    callAs(t, user).action(api.testing.setMyMyslabsVacation, { on: true }),
  );

  test.each([true, false])("sends on=%s for the caller's own namespace and nothing else", async (on) => {
    useFakeEnv();
    const result = await as(convexTest(schema, modules)).action(api.testing.setMyMyslabsVacation, { on });
    expect(result).toEqual({ on });
    expect(calls).toEqual([{ fn: "myslabsVacation", args: { ns: fakeBscNamespaceFor(USER_A, CLOUD_URL), on } }]);
  });

  test("takes no namespace and only a boolean", async () => {
    useFakeEnv();
    const t = convexTest(schema, modules);
    await expect(
      as(t).action(api.testing.setMyMyslabsVacation, { on: true, ns: "someone-else" } as never),
    ).rejects.toThrow();
    await expect(as(t).action(api.testing.setMyMyslabsVacation, { on: "yes" } as never)).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  test("throws the fake's own reason when it refuses, and when there is no fake to ask", async () => {
    useFakeEnv();
    const t = convexTest(schema, modules);
    nextResult = FAILED;
    await expect(as(t).action(api.testing.setMyMyslabsVacation, { on: true })).rejects.toThrow(
      "Fake MySlabs did not set vacation mode: that slab is not for sale (409)",
    );
    nextResult = { ok: true, skipped: true };
    await expect(as(t).action(api.testing.setMyMyslabsVacation, { on: true })).rejects.toThrow(/no fake MySlabs to talk to/);
  });
});

describe("listMyMyslabsSlabs", () => {
  lockedLikeTheOtherTestingControls("listMyMyslabsSlabs", (t, user) => callAs(t, user).action(api.testing.listMyMyslabsSlabs, {}));

  test("lists the caller's slabs, ids as text", async () => {
    useFakeEnv();
    const result = await as(convexTest(schema, modules)).action(api.testing.listMyMyslabsSlabs, {});
    expect(result).toEqual({
      total: 2,
      slabs: [
        { id: "12", title: "NB card twelve", status: "ON_SALE", externalId: "NB3-x-R-A", priceCents: 1200, shippingCents: 450, minimumOfferCents: 875 },
        { id: "11", title: "NB card eleven", status: "SOLD", externalId: "NB3-y-R-B", priceCents: 999, shippingCents: 0 },
      ],
    });
    expect(calls).toEqual([{ fn: "myslabsSlabs", args: { ns: fakeBscNamespaceFor(USER_A, CLOUD_URL) } }]);
  });

  test("throws when the fake refuses or the deployment has no fake to ask", async () => {
    useFakeEnv();
    const t = convexTest(schema, modules);
    nextResult = FAILED;
    await expect(as(t).action(api.testing.listMyMyslabsSlabs, {})).rejects.toThrow(/did not list the slabs/);
    nextResult = { ok: true, skipped: true, total: 0, slabs: [] };
    await expect(as(t).action(api.testing.listMyMyslabsSlabs, {})).rejects.toThrow(/no fake MySlabs to talk to/);
  });
});

describe("endMyMyslabsSlab", () => {
  const SESSION = { ownerId: USER_A, token: "t", config: {}, reauthAttempted: false, dead: false };
  lockedLikeTheOtherTestingControls(
    "endMyMyslabsSlab",
    (t, user) => callAs(t, user).action(api.testing.endMyMyslabsSlab, { slabId: "7" }),
    // This control goes through the seller adapter, not the fake's routes: no session opened, nothing deleted.
    () => {
      expect(adapter.open).not.toHaveBeenCalled();
      expect(adapter.del).not.toHaveBeenCalled();
    },
  );

  test("ends the slab through the caller's own seller session, never another user's", async () => {
    useFakeEnv();
    adapter.open.mockResolvedValue({ ok: true, value: SESSION });
    adapter.del.mockResolvedValue({ ok: true, value: { alreadyGone: false } });
    const result = await as(convexTest(schema, modules), USER_B).action(api.testing.endMyMyslabsSlab, { slabId: "42" });
    expect(result).toEqual({ slabId: "42", alreadyGone: false });
    expect(adapter.open).toHaveBeenCalledTimes(1);
    expect(adapter.open.mock.calls[0][1]).toBe(USER_B);
    expect(adapter.del).toHaveBeenCalledWith(expect.anything(), SESSION, "42");
    // It never goes through the fake's control routes (no fake change, no namespace argument).
    expect(calls).toEqual([]);
  });

  test("a slab MySlabs no longer has counts as ended", async () => {
    useFakeEnv();
    adapter.open.mockResolvedValue({ ok: true, value: SESSION });
    adapter.del.mockResolvedValue({ ok: true, value: { alreadyGone: true } });
    expect(await as(convexTest(schema, modules)).action(api.testing.endMyMyslabsSlab, { slabId: "9" })).toEqual({
      slabId: "9",
      alreadyGone: true,
    });
  });

  test.each(["", "0", "-3", "1.5", "7x", " 7", "12345678901234567"])("refuses the slab id %j before touching MySlabs", async (slabId) => {
    useFakeEnv();
    await expect(as(convexTest(schema, modules)).action(api.testing.endMyMyslabsSlab, { slabId })).rejects.toThrow(
      /slabId must be a whole number/,
    );
    expect(adapter.open).not.toHaveBeenCalled();
    expect(adapter.del).not.toHaveBeenCalled();
  });

  test("takes no namespace or owner", async () => {
    useFakeEnv();
    await expect(
      as(convexTest(schema, modules)).action(api.testing.endMyMyslabsSlab, { slabId: "7", ns: "someone-else" } as never),
    ).rejects.toThrow();
    expect(adapter.open).not.toHaveBeenCalled();
  });

  test("throws when the caller has no usable MySlabs session", async () => {
    useFakeEnv();
    adapter.open.mockResolvedValue({ ok: false, failure: { kind: "no_token", message: "x" } });
    await expect(as(convexTest(schema, modules)).action(api.testing.endMyMyslabsSlab, { slabId: "7" })).rejects.toThrow(
      "Fake MySlabs did not end the slab: no_token",
    );
    expect(adapter.del).not.toHaveBeenCalled();
  });

  test("throws MySlabs' own refusal (a sold slab cannot be ended)", async () => {
    useFakeEnv();
    adapter.open.mockResolvedValue({ ok: true, value: SESSION });
    adapter.del.mockResolvedValue({ ok: false, failure: { kind: "http", httpStatus: 403, message: "x", detail: "Cannot delete a sold slab" } });
    await expect(as(convexTest(schema, modules)).action(api.testing.endMyMyslabsSlab, { slabId: "7" })).rejects.toThrow(
      "Fake MySlabs did not end the slab: Cannot delete a sold slab (403)",
    );
  });
});

describe("pollMySalesNow for MySlabs", () => {
  test("throws where TESTING_RESET_SECRET is unset, and for an anonymous caller", async () => {
    useFakeEnv();
    vi.stubEnv("TESTING_RESET_SECRET", "");
    await expect(as(convexTest(schema, modules)).action(api.testing.pollMySalesNow, { platform: "myslabs" })).rejects.toThrow(/not enabled/);
    useFakeEnv();
    await expect(convexTest(schema, modules).action(api.testing.pollMySalesNow, { platform: "myslabs" })).rejects.toThrow(/Not authenticated/);
  });

  test("refuses a deployment whose MySlabs is not the fake", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    await expect(
      as(convexTest(schema, modules)).action(api.testing.pollMySalesNow, { platform: "myslabs" }),
    ).rejects.toThrow(/fake MySlabs/);
  });

  test("on the fake it polls the caller alone and answers when finished", async () => {
    useFakeEnv();
    const result = await as(convexTest(schema, modules)).action(api.testing.pollMySalesNow, { platform: "myslabs" });
    expect(result).toEqual({ ordersRead: 0, ordersStored: 0, linesApplied: 0 });
  });

  test("a fake MySlabs does not unlock the other platforms' polls", async () => {
    useFakeEnv();
    const t = convexTest(schema, modules);
    await expect(as(t).action(api.testing.pollMySalesNow, { platform: "ebay" })).rejects.toThrow(/fake eBay/);
  });
});

describe("seedMyTestCredentials for myslabs on the fake", () => {
  const seed = (t: ReturnType<typeof convexTest>, listing?: boolean) =>
    as(t).action(api.testing.seedMyTestCredentials, { sites: ["myslabs"], ...(listing !== undefined ? { listing } : {}) });

  test("connects with the caller's own fake key, holding listing off by default", async () => {
    useFakeEnv();
    const browserCalls = stubBrowser();
    const t = convexTest(schema, modules);
    expect((await seed(t)).seeded).toEqual([{ site: "myslabs", stored: true }]);
    expect(calls).toEqual([{ fn: "myslabsClient", args: { ns: fakeBscNamespaceFor(USER_A, CLOUD_URL) } }]);
    expect(browserCalls.filter((c) => c.path === "/myslabs/connect")).toHaveLength(1);
    const state = await t.run(async (ctx) =>
      (await ctx.db.query("marketplaceListingStates").collect()).find((r) => r.ownerId === USER_A && r.platform === "myslabs"),
    );
    expect(state).toMatchObject({ platform: "myslabs", testListingOff: true });
  });

  test("starts listing when asked", async () => {
    useFakeEnv();
    stubBrowser();
    const t = convexTest(schema, modules);
    await seed(t, true);
    const state = await t.run(async (ctx) =>
      (await ctx.db.query("marketplaceListingStates").collect()).find((r) => r.ownerId === USER_A && r.platform === "myslabs"),
    );
    expect(state?.testListingOff).not.toBe(true);
    expect(state?.listingStartedAt).toBeTypeOf("number");
  });

  test("a fake that gives no key reports why and connects nothing", async () => {
    useFakeEnv();
    const browserCalls = stubBrowser();
    keyFails = true;
    expect((await seed(convexTest(schema, modules))).seeded).toEqual([
      { site: "myslabs", stored: false, reason: "Fake MySlabs did not give a key" },
    ]);
    expect(browserCalls).toEqual([]);
  });

  test("a refused key reports why and stores nothing", async () => {
    useFakeEnv();
    stubBrowser(() => Response.json({ error_class: "invalid_client" }, { status: 401 }));
    expect((await seed(convexTest(schema, modules))).seeded).toEqual([{ site: "myslabs", stored: false, reason: "keyNotAccepted" }]);
  });

  test("a paused MySlabs is skipped before the fake is asked for anything", async () => {
    useFakeEnv();
    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "myslabs");
    expect((await seed(convexTest(schema, modules))).seeded).toEqual([{ site: "myslabs", stored: false, skipped: true }]);
    expect(calls).toEqual([]);
  });

  test("off the fake there is no test key to seed: skipped, the fake never asked", async () => {
    useFakeEnv();
    vi.stubEnv("MYSLABS_ENVIRONMENT", "production");
    expect((await seed(convexTest(schema, modules))).seeded).toEqual([{ site: "myslabs", stored: false, skipped: true }]);
    expect(calls).toEqual([]);
  });
});
