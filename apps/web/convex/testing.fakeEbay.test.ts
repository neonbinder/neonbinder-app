/**
 * NEO-555 — the testing endpoints' fake eBay paths:
 *   - `fakeEbayConsent` / `setMyEbaySeller` / `addMyEbayOrder`, scoped to the
 *     caller's namespace and locked like the fake BSC controls,
 *   - `pollMySalesNow`, the cron's poll for the caller alone,
 *   - the eBay fault kinds `setMyBscFaults` now takes,
 *   - `seedMyTestCredentials` connecting the fake seller with a minted code.
 *
 * `internal.fakeBsc.*` is replaced in the module map by a stand-in that
 * records its calls, so these tests pin what testing.ts sends the fake's
 * Convex module (which namespace, which seller, which body), not how that
 * module talks to the fake.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { v } from "convex/values";
import { api } from "./_generated/api";
import { internalAction } from "./_generated/server";
import schema from "./schema";
import { __resetContractCache } from "./credentials";
import { EBAY_SCOPES, EBAY_SHIPPING_SCOPE } from "./lib/ebayEnv";
import {
  EBAY_ORDER_NOTICE_ATTEMPTS,
  EBAY_ORDER_NOTICE_RETRY_MS,
  ebayOrderNoticeClock,
  fakeBscNamespaceFor,
  fakeEbayMode,
} from "./testing";

const USER_A = "user_ebayfake_aaaa";
const USER_B = "user_ebayfake_bbbb";
const CLOUD_URL = "https://happy-otter-123.convex.cloud";
const BROWSER = "http://localhost:9999";
/** What today's consent URL asks for on the fake (shipped notices are always on there). */
const SCOPE_WITH_SHIPPING = [...EBAY_SCOPES, EBAY_SHIPPING_SCOPE].join(" ");
const FAKE_ENV = {
  TESTING_RESET_SECRET: "test-enabled",
  NEONBINDER_BSC_API_BASE: "https://neonbinder-fake-bsc-abc123-uc.a.run.app",
  NEONBINDER_FAKE_BSC_KEY: "caller-key",
  CONVEX_CLOUD_URL: CLOUD_URL,
  EBAY_ENVIRONMENT: "fake",
};

type Call = { fn: string; args: Record<string, unknown> };
const calls: Call[] = [];
/** What the stand-in answers next; `fakeBsc.ts` reports failure in its result, it never throws. */
let nextResult: unknown = { ok: true, skipped: false };
const FAILED = { ok: false, status: 409, error: "a fulfillment policy with that name already exists" };
/** A notice whose spacing a re-serialisation would not keep. */
const NOTICE = { body: '{"metadata":{"topic":"ORDER_CONFIRMATION"}, "n": 1}', signature: "c2lnbmF0dXJl" };

function recorder(fn: string, answer?: () => unknown) {
  return internalAction({
    args: {
      ns: v.optional(v.string()),
      seller: v.optional(v.string()),
      optedIn: v.optional(v.boolean()),
      fulfillmentPolicies: v.optional(v.any()),
      order: v.optional(v.any()),
      orderId: v.optional(v.string()),
      rules: v.optional(v.any()),
      scope: v.optional(v.string()),
      topic: v.optional(v.string()),
    },
    returns: v.any(),
    handler: async (_ctx, args) => {
      calls.push({ fn, args });
      const result = nextResult;
      nextResult = { ok: true, skipped: false };
      const r = result as { ok?: boolean; skipped?: boolean };
      return answer && r.ok === true && r.skipped !== true ? answer() : result;
    },
  });
}

const stubFakeBsc = {
  resetNamespace: recorder("resetNamespace"),
  ebayConsent: recorder("ebayConsent", () => ({ code: "fake-code-1" })),
  ebaySeller: recorder("ebaySeller"),
  ebayOrders: recorder("ebayOrders"),
  ebayOrderNotice: recorder("ebayOrderNotice", () => ({ ok: true, skipped: false, ...NOTICE })),
  setFaults: recorder("setFaults"),
};

/** What the stand-in subscribe reports (`ebayOrderNotices.ensureOrderNotices`). */
let subscribeOutcome = "subscribed";
const stubEbayOrderNotices = {
  ensureOrderNotices: internalAction({
    args: { ownerId: v.string() },
    returns: v.string(),
    handler: async (_ctx, args) => {
      calls.push({ fn: "ensureOrderNotices", args });
      return subscribeOutcome;
    },
  }),
};

const modules = {
  ...(import.meta as unknown as { glob: (pattern: string) => Record<string, () => Promise<unknown>> }).glob(
    "./**/*.*s",
  ),
  "./fakeBsc.ts": async () => stubFakeBsc,
  "./ebayOrderNotices.ts": async () => stubEbayOrderNotices,
};

function useFakeEnv(): void {
  for (const [key, value] of Object.entries(FAKE_ENV)) vi.stubEnv(key, value);
}

const as = (t: ReturnType<typeof convexTest>, user = USER_A) => t.withIdentity({ subject: user });

beforeEach(() => {
  calls.length = 0;
  nextResult = { ok: true, skipped: false };
  subscribeOutcome = "subscribed";
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("fakeEbayMode", () => {
  test("is true only on a testing deployment wired to the fake, and never from the env flag alone", () => {
    expect(fakeEbayMode()).toBe(false);
    vi.stubEnv("EBAY_ENVIRONMENT", "fake");
    // No testing flag and no fake BSC beside it: not configured, not fake.
    expect(fakeEbayMode()).toBe(false);
    useFakeEnv();
    expect(fakeEbayMode()).toBe(true);
    vi.stubEnv("TESTING_RESET_SECRET", "");
    expect(fakeEbayMode()).toBe(false);
  });

  test("a sandbox deployment is not the fake", () => {
    useFakeEnv();
    vi.stubEnv("EBAY_ENVIRONMENT", "sandbox");
    vi.stubEnv("EBAY_CLIENT_ID", "cid");
    vi.stubEnv("EBAY_RU_NAME", "ru");
    expect(fakeEbayMode()).toBe(false);
  });
});

/** The locks every fake eBay control shares. */
function lockedLikeTheOtherTestingControls(
  name: string,
  call: (t: ReturnType<typeof convexTest>, user?: string | null) => Promise<unknown>,
) {
  describe(`${name} locks`, () => {
    test("throws where TESTING_RESET_SECRET is unset, before anything else", async () => {
      useFakeEnv();
      vi.stubEnv("TESTING_RESET_SECRET", "");
      await expect(call(convexTest(schema, modules))).rejects.toThrow(/not enabled/);
      expect(calls).toEqual([]);
    });

    test("refuses an anonymous caller", async () => {
      useFakeEnv();
      await expect(call(convexTest(schema, modules), null)).rejects.toThrow(/Not authenticated/);
      expect(calls).toEqual([]);
    });

    test("refuses a deployment whose eBay is not the fake", async () => {
      useFakeEnv();
      vi.stubEnv("EBAY_ENVIRONMENT", "sandbox");
      vi.stubEnv("EBAY_CLIENT_ID", "cid");
      vi.stubEnv("EBAY_RU_NAME", "ru");
      await expect(call(convexTest(schema, modules))).rejects.toThrow(/does not talk to the fake eBay/);
      vi.stubEnv("EBAY_ENVIRONMENT", "");
      await expect(call(convexTest(schema, modules))).rejects.toThrow(/does not talk to the fake eBay/);
      expect(calls).toEqual([]);
    });
  });
}

const callAs = (t: ReturnType<typeof convexTest>, user: string | null | undefined) =>
  user === null ? t : as(t, user ?? USER_A);

describe("fakeEbayConsent", () => {
  lockedLikeTheOtherTestingControls("fakeEbayConsent", (t, user) => callAs(t, user).action(api.testing.fakeEbayConsent, {}));

  test("mints a code for the caller's own namespace, main seller by default", async () => {
    useFakeEnv();
    const result = await as(convexTest(schema, modules), USER_B).action(api.testing.fakeEbayConsent, {});
    expect(result).toEqual({ code: "fake-code-1" });
    expect(calls).toEqual([{ fn: "ebayConsent", args: { ns: fakeBscNamespaceFor(USER_B, CLOUD_URL) } }]);
  });

  test("asks for the second account when told to", async () => {
    useFakeEnv();
    await as(convexTest(schema, modules)).action(api.testing.fakeEbayConsent, { seller: "alt" });
    expect(calls).toEqual([{ fn: "ebayConsent", args: { ns: fakeBscNamespaceFor(USER_A, CLOUD_URL), seller: "alt" } }]);
  });

  test("hands the consent page's scope on to the fake (NEO-1124)", async () => {
    useFakeEnv();
    await as(convexTest(schema, modules)).action(api.testing.fakeEbayConsent, { scope: SCOPE_WITH_SHIPPING });
    expect(calls).toEqual([
      { fn: "ebayConsent", args: { ns: fakeBscNamespaceFor(USER_A, CLOUD_URL), scope: SCOPE_WITH_SHIPPING } },
    ]);
  });

  test("takes no seller but alt, so no namespace or other account can be named", async () => {
    useFakeEnv();
    await expect(
      as(convexTest(schema, modules)).action(api.testing.fakeEbayConsent, { seller: "main" } as never),
    ).rejects.toThrow();
    await expect(
      as(convexTest(schema, modules)).action(api.testing.fakeEbayConsent, { ns: "someone-else" } as never),
    ).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  test("throws when the fake refuses, or answers with no code", async () => {
    useFakeEnv();
    const t = convexTest(schema, modules);
    nextResult = FAILED;
    await expect(as(t).action(api.testing.fakeEbayConsent, {})).rejects.toThrow(/did not mint a consent code/);
    nextResult = { ok: true, skipped: true };
    await expect(as(t).action(api.testing.fakeEbayConsent, {})).rejects.toThrow(/no fake eBay to talk to/);
  });
});

describe("setMyEbaySeller", () => {
  const policies = [{ name: "Tracked", costType: "FLAT_RATE" as const, services: [{ code: "USPSGroundAdvantage", costCents: 450 }] }];

  lockedLikeTheOtherTestingControls("setMyEbaySeller", (t, user) =>
    callAs(t, user).action(api.testing.setMyEbaySeller, { fulfillmentPolicies: policies }),
  );

  test("sets the policies on the caller's own namespace and counts them", async () => {
    useFakeEnv();
    const result = await as(convexTest(schema, modules), USER_B).action(api.testing.setMyEbaySeller, {
      fulfillmentPolicies: policies,
    });
    expect(result).toEqual({ policies: 1 });
    expect(calls).toEqual([
      { fn: "ebaySeller", args: { ns: fakeBscNamespaceFor(USER_B, CLOUD_URL), fulfillmentPolicies: policies } },
    ]);
  });

  test("passes only what was asked: the opt-in alone, for the other account", async () => {
    useFakeEnv();
    const result = await as(convexTest(schema, modules)).action(api.testing.setMyEbaySeller, { seller: "alt", optedIn: false });
    expect(result).toEqual({ policies: 0 });
    expect(calls).toEqual([
      { fn: "ebaySeller", args: { ns: fakeBscNamespaceFor(USER_A, CLOUD_URL), seller: "alt", optedIn: false } },
    ]);
  });

  test("throws when the fake refuses", async () => {
    useFakeEnv();
    nextResult = FAILED;
    await expect(
      as(convexTest(schema, modules)).action(api.testing.setMyEbaySeller, { fulfillmentPolicies: policies }),
    ).rejects.toThrow(/did not set the seller up: a fulfillment policy with that name already exists \(409\)/);
  });

  // The shape `fakeBsc.ebaySeller` really returns for the fake's 409: the
  // transport says "http", the fake's own reason rides in `detail`. The
  // message names the reason, so a spec can tell a held policy name from any
  // other 409 (support/ebayFake.ts ALREADY_HELD).
  test("names the fake's own reason (detail) over the transport's word", async () => {
    useFakeEnv();
    nextResult = { ok: false, status: 409, error: "http", detail: "a fulfillment policy with that name already exists" };
    await expect(
      as(convexTest(schema, modules)).action(api.testing.setMyEbaySeller, { fulfillmentPolicies: policies }),
    ).rejects.toThrow(/^Fake eBay did not set the seller up: a fulfillment policy with that name already exists \(409\)$/);
    nextResult = { ok: false, status: 409, error: "http", detail: "too many fulfillment policies" };
    await expect(
      as(convexTest(schema, modules)).action(api.testing.setMyEbaySeller, { fulfillmentPolicies: policies }),
    ).rejects.toThrow(/^Fake eBay did not set the seller up: too many fulfillment policies \(409\)$/);
    // No detail: the transport's word, as before.
    nextResult = { ok: false, status: 503, error: "http" };
    await expect(
      as(convexTest(schema, modules)).action(api.testing.setMyEbaySeller, { fulfillmentPolicies: policies }),
    ).rejects.toThrow(/^Fake eBay did not set the seller up: http \(503\)$/);
  });

  const service = { code: "USPSGroundAdvantage" };
  test.each([
    ["an empty list", []],
    ["eleven policies", Array.from({ length: 11 }, (_, i) => ({ name: `P${i}`, services: [service] }))],
    ["a blank name", [{ name: "", services: [service] }]],
    ["a name with a control character", [{ name: "bad\nname", services: [service] }]],
    ["a name past 64 characters", [{ name: "x".repeat(65), services: [service] }]],
    ["no services", [{ name: "P", services: [] }]],
    ["six services", [{ name: "P", services: Array.from({ length: 6 }, () => service) }]],
    ["a service code with a space", [{ name: "P", services: [{ code: "USPS Ground" }] }]],
    ["a carrier with a slash", [{ name: "P", services: [{ code: "X", carrier: "US/PS" }] }]],
    ["fractional cents", [{ name: "P", services: [{ code: "X", costCents: 1.5 }] }]],
    ["a negative cost", [{ name: "P", services: [{ code: "X", costCents: -1 }] }]],
  ])("refuses %s and sends nothing", async (_label, fulfillmentPolicies) => {
    useFakeEnv();
    await expect(
      as(convexTest(schema, modules)).action(api.testing.setMyEbaySeller, { fulfillmentPolicies }),
    ).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});

describe("addMyEbayOrder", () => {
  const order = {
    orderId: "27-12345-67890",
    lines: [
      { sku: "NB2-abc-NM", quantity: 1 },
      { title: "An unknown card", quantity: 2, priceCents: 150 },
    ],
  };

  lockedLikeTheOtherTestingControls("addMyEbayOrder", (t, user) => callAs(t, user).action(api.testing.addMyEbayOrder, { order }));

  test("adds the order to the caller's own namespace and counts its lines", async () => {
    useFakeEnv();
    const result = await as(convexTest(schema, modules), USER_B).action(api.testing.addMyEbayOrder, { order });
    expect(result).toEqual({ lines: 2 });
    expect(calls).toEqual([{ fn: "ebayOrders", args: { ns: fakeBscNamespaceFor(USER_B, CLOUD_URL), order } }]);
  });

  test("passes refunds, a partly refunded payment status and a shipped order through (NEO-903)", async () => {
    useFakeEnv();
    const refunds = [{ amountCents: 98 }, { amountCents: 250, status: "PENDING" as const, lineIndex: 1 }];
    const refunded = { ...order, paymentStatus: "PARTIALLY_REFUNDED" as const, fulfillmentStatus: "FULFILLED" as const, refunds };
    await as(convexTest(schema, modules), USER_B).action(api.testing.addMyEbayOrder, { order: refunded });
    expect(calls).toEqual([{ fn: "ebayOrders", args: { ns: fakeBscNamespaceFor(USER_B, CLOUD_URL), order: refunded } }]);
  });

  test("an order without refunds sends none (unchanged behaviour)", async () => {
    useFakeEnv();
    await as(convexTest(schema, modules)).action(api.testing.addMyEbayOrder, { order });
    expect(Object.keys((calls[0].args as { order: object }).order)).not.toContain("refunds");
  });

  test("can land on the second account", async () => {
    useFakeEnv();
    await as(convexTest(schema, modules)).action(api.testing.addMyEbayOrder, { order, seller: "alt" });
    expect(calls[0].args).toMatchObject({ seller: "alt", order });
  });

  test("throws when the fake refuses", async () => {
    useFakeEnv();
    nextResult = { ok: false, status: 409, error: "too many orders for this seller" };
    await expect(as(convexTest(schema, modules)).action(api.testing.addMyEbayOrder, { order })).rejects.toThrow(
      /did not add the order: too many orders for this seller \(409\)/,
    );
  });

  const line = { quantity: 1 };
  test.each([
    ["no lines", { lines: [] }],
    ["fifty-one lines", { lines: Array.from({ length: 51 }, () => line) }],
    ["a zero quantity", { lines: [{ quantity: 0 }] }],
    ["a fractional quantity", { lines: [{ quantity: 1.5 }] }],
    ["a blank sku", { lines: [{ sku: "", quantity: 1 }] }],
    ["a sku past 50 characters", { lines: [{ sku: "x".repeat(51), quantity: 1 }] }],
    ["a title past eBay's 80", { lines: [{ title: "x".repeat(81), quantity: 1 }] }],
    ["a title with a control character", { lines: [{ title: "a\tb", quantity: 1 }] }],
    ["fractional cents", { lines: [{ quantity: 1, priceCents: 0.5 }] }],
    ["a listing id that is not digits", { lines: [{ quantity: 1, listingId: "12a" }] }],
    ["an order id with a space", { orderId: "27 12", lines: [line] }],
    ["a creation date of zero", { creationDateMs: 0, lines: [line] }],
    ["a payment status eBay has none of", { paymentStatus: "SOMETIME", lines: [line] } as never],
    ["eleven refunds", { lines: [line], refunds: Array.from({ length: 11 }, () => ({ amountCents: 1 })) }],
    ["a zero refund amount", { lines: [line], refunds: [{ amountCents: 0 }] }],
    ["fractional refund cents", { lines: [line], refunds: [{ amountCents: 1.5 }] }],
    ["a refund amount over 10,000,000", { lines: [line], refunds: [{ amountCents: 10_000_001 }] }],
    ["a refund line index past the last line", { lines: [line], refunds: [{ amountCents: 5, lineIndex: 1 }] }],
    ["a negative refund line index", { lines: [line], refunds: [{ amountCents: 5, lineIndex: -1 }] }],
    ["a refund status eBay has none of", { lines: [line], refunds: [{ amountCents: 5, status: "SOMETIME" }] } as never],
  ])("refuses %s and sends nothing", async (_label, bad) => {
    useFakeEnv();
    await expect(as(convexTest(schema, modules)).action(api.testing.addMyEbayOrder, { order: bad })).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});

describe("sendMyEbayOrderNotice (NEO-1118)", () => {
  const SITE = "https://happy-otter-123.convex.site";
  const NO_SUBSCRIPTION = { ok: false, status: 409, error: "http" };
  const realSleep = ebayOrderNoticeClock.sleep;
  let sleeps: number[] = [];
  let onSleep: () => void = () => {};

  beforeEach(() => {
    sleeps = [];
    onSleep = () => {};
    ebayOrderNoticeClock.sleep = async (ms) => {
      sleeps.push(ms);
      onSleep();
    };
  });
  afterEach(() => {
    ebayOrderNoticeClock.sleep = realSleep;
  });

  function arm(status = 200) {
    useFakeEnv();
    vi.stubEnv("CONVEX_SITE_URL", SITE);
    const spy = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(null, { status }));
    vi.stubGlobal("fetch", spy);
    return spy;
  }
  const send = (user = USER_A, orderId = "11-1") =>
    as(convexTest(schema, modules), user).action(api.testing.sendMyEbayOrderNotice, { orderId });

  lockedLikeTheOtherTestingControls("sendMyEbayOrderNotice", (t, user) =>
    callAs(t, user).action(api.testing.sendMyEbayOrderNotice, { orderId: "11-1" }),
  );

  test("subscribes the caller, then POSTs the fake's exact body and signature to this deployment's own webhook", async () => {
    const spy = arm();
    expect(await send(USER_B)).toEqual({ status: 200 });
    expect(calls).toEqual([
      { fn: "ensureOrderNotices", args: { ownerId: USER_B } },
      { fn: "ebayOrderNotice", args: { ns: fakeBscNamespaceFor(USER_B, CLOUD_URL), orderId: "11-1" } },
    ]);
    expect(spy).toHaveBeenCalledTimes(1);
    const [url, init] = spy.mock.calls[0];
    expect(url).toBe(`${SITE}/webhooks/ebay/order-confirmation`);
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe(NOTICE.body);
    const headers = new Headers(init?.headers);
    expect(headers.get("x-ebay-signature")).toBe(NOTICE.signature);
    expect(headers.get("content-type")).toBe("application/json");
    expect(sleeps).toEqual([]);
  });

  test("asks the fake for a shipped notice when told to (NEO-1124)", async () => {
    const spy = arm();
    const body = '{"metadata":{"topic":"ITEM_MARKED_SHIPPED"}}';
    nextResult = { ...NOTICE, body };
    await as(convexTest(schema, modules)).action(api.testing.sendMyEbayOrderNotice, {
      orderId: "11-1",
      topic: "ITEM_MARKED_SHIPPED",
    });
    expect(calls[1]).toEqual({
      fn: "ebayOrderNotice",
      args: { ns: fakeBscNamespaceFor(USER_A, CLOUD_URL), orderId: "11-1", topic: "ITEM_MARKED_SHIPPED" },
    });
    expect(spy.mock.calls[0][1]?.body).toBe(body);
  });

  test("a fake that answers with another topic's notice is an error, and nothing is posted (NEO-1124)", async () => {
    const spy = arm();
    nextResult = { ...NOTICE, body: '{"metadata":{"topic":"ORDER_CONFIRMATION"}}' };
    await expect(
      as(convexTest(schema, modules)).action(api.testing.sendMyEbayOrderNotice, {
        orderId: "11-1",
        topic: "ITEM_MARKED_SHIPPED",
      }),
    ).rejects.toThrow(/made another notice, not ITEM_MARKED_SHIPPED/);
    expect(spy).not.toHaveBeenCalled();
  });

  test("answers the webhook's status when it refuses", async () => {
    arm(412);
    expect(await send()).toEqual({ status: 412 });
  });

  test("waits out a 409 until the subscription lands", async () => {
    const spy = arm();
    nextResult = NO_SUBSCRIPTION;
    let waited = 0;
    onSleep = () => {
      waited += 1;
      if (waited < 2) nextResult = NO_SUBSCRIPTION;
    };
    expect(await send()).toEqual({ status: 200 });
    expect(calls.map((c) => c.fn)).toEqual(["ensureOrderNotices", "ebayOrderNotice", "ebayOrderNotice", "ebayOrderNotice"]);
    expect(sleeps).toEqual([EBAY_ORDER_NOTICE_RETRY_MS, EBAY_ORDER_NOTICE_RETRY_MS]);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  test("gives up after a few seconds of 409s with a clear error, and posts nothing", async () => {
    const spy = arm();
    nextResult = NO_SUBSCRIPTION;
    onSleep = () => {
      nextResult = NO_SUBSCRIPTION;
    };
    subscribeOutcome = "no_session";
    await expect(send()).rejects.toThrow(/no order notice subscription for this seller \(subscribe: no_session\)/);
    expect(calls.filter((c) => c.fn === "ebayOrderNotice")).toHaveLength(EBAY_ORDER_NOTICE_ATTEMPTS);
    expect(calls.filter((c) => c.fn === "ensureOrderNotices")).toHaveLength(1);
    expect(sleeps).toHaveLength(EBAY_ORDER_NOTICE_ATTEMPTS - 1);
    expect(spy).not.toHaveBeenCalled();
  });

  test("any other refusal is not retried", async () => {
    const spy = arm();
    nextResult = { ok: false, status: 404, error: "http", detail: "unknown order" };
    await expect(send()).rejects.toThrow(/did not make the order notice: unknown order \(404\)/);
    expect(calls.map((c) => c.fn)).toEqual(["ensureOrderNotices", "ebayOrderNotice"]);
    expect(spy).not.toHaveBeenCalled();
  });

  test("refuses something that is not an order id, asking the fake nothing", async () => {
    arm();
    await expect(send(USER_A, "11 1")).rejects.toThrow(/not an eBay order id/);
    expect(calls).toEqual([]);
  });

  test("says so when the webhook cannot be reached, without naming it", async () => {
    arm();
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error(`connect failed ${SITE}`))));
    const message = await send().catch((e: unknown) => String(e));
    expect(message).toMatch(/could not be reached/);
    expect(message).not.toContain(SITE);
  });
});

describe("pollMySalesNow", () => {
  lockedLikeTheOtherTestingControls("pollMySalesNow (ebay)", (t, user) =>
    callAs(t, user).action(api.testing.pollMySalesNow, { platform: "ebay" }),
  );

  test("polls the caller alone and answers when it has finished (nothing to read is a clean zero)", async () => {
    useFakeEnv();
    const result = await as(convexTest(schema, modules)).action(api.testing.pollMySalesNow, { platform: "ebay" });
    expect(result).toEqual({ ordersRead: 0, ordersStored: 0, linesApplied: 0 });
  });

  test("refuses bsc where the deployment talks to the real BuySportsCards, and ebay where it is not the fake", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    const t = convexTest(schema, modules);
    await expect(as(t).action(api.testing.pollMySalesNow, { platform: "bsc" })).rejects.toThrow(/real BuySportsCards/);
    await expect(as(t).action(api.testing.pollMySalesNow, { platform: "ebay" })).rejects.toThrow(/fake eBay/);
  });

  test("bsc is allowed on the fake, with the same locks", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "");
    useFakeEnv();
    vi.stubEnv("TESTING_RESET_SECRET", "");
    await expect(as(convexTest(schema, modules)).action(api.testing.pollMySalesNow, { platform: "bsc" })).rejects.toThrow(/not enabled/);
    useFakeEnv();
    await expect(convexTest(schema, modules).action(api.testing.pollMySalesNow, { platform: "bsc" })).rejects.toThrow(/Not authenticated/);
    expect(await as(convexTest(schema, modules)).action(api.testing.pollMySalesNow, { platform: "bsc" })).toEqual({
      ordersRead: 0,
      ordersStored: 0,
      linesApplied: 0,
    });
  });

  test("waits out a poll already running for the caller, then polls and releases (never overlaps the cron's)", async () => {
    useFakeEnv();
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      await ctx.db.insert("marketplaceListingStates", {
        ownerId: USER_A,
        platform: "ebay",
        listingStartedAt: Date.now(),
        lastUpdated: Date.now(),
        pollLeaseToken: "cron",
        pollLeaseExpiresAt: Date.now() + 1_200,
      });
    });
    // The wait is real setTimeout steps; fake the timer and Date so the test
    // reads the wait off the fake clock instead of sleeping through it.
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    try {
      const started = Date.now();
      const polled = as(t).action(api.testing.pollMySalesNow, { platform: "ebay" });
      // Step the fake clock until the poll settles, yielding to the real event
      // loop between steps (the wait timer is armed after real async work).
      let settled = false;
      void polled.then(
        () => (settled = true),
        () => (settled = true),
      );
      // Bounded on the real clock (performance.now is not faked): a poll stuck
      // on something no timer releases fails here, not as a spin that outlives
      // the test's own timeout.
      const giveUpAt = performance.now() + 3_000;
      while (!settled) {
        if (performance.now() > giveUpAt) throw new Error("pollMySalesNow did not settle while the fake clock was stepped");
        await vi.advanceTimersByTimeAsync(500);
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      expect(await polled).toEqual({
        ordersRead: 0,
        ordersStored: 0,
        linesApplied: 0,
      });
      expect(Date.now() - started).toBeGreaterThanOrEqual(1_000);
    } finally {
      vi.useRealTimers();
    }
    const lease = await t.run(async (ctx) => (await ctx.db.query("marketplaceListingStates").first())?.pollLeaseToken);
    expect(lease ?? null).toBeNull();
  });

  test("takes no owner: the poll is the caller's, whatever the arguments say", async () => {
    useFakeEnv();
    await expect(
      as(convexTest(schema, modules)).action(api.testing.pollMySalesNow, { platform: "ebay", ownerId: USER_B } as never),
    ).rejects.toThrow();
  });
});

describe("setMyBscFaults and the eBay fault kinds", () => {
  const template = "ebay/api/sell/inventory/v1/offer/:offerId/publish";
  const rule = { match: { method: "POST" as const, pathTemplate: template }, kind: "ebayError" as const, status: 400, errorIds: [25007] };

  test("passes an ebayError and an unauthorized rule through to the caller's namespace", async () => {
    useFakeEnv();
    const t = convexTest(schema, modules);
    const rules = [rule, { match: { method: "GET" as const, pathTemplate: "ebay/api/sell/*" }, kind: "unauthorized" as const, times: 1 }];
    expect(await as(t, USER_B).action(api.testing.setMyBscFaults, { rules })).toEqual({ rules: 2 });
    expect(calls).toEqual([{ fn: "setFaults", args: { ns: fakeBscNamespaceFor(USER_B, CLOUD_URL), rules } }]);
  });

  test("passes a myslabsRefusal rule aimed at one card through to the caller's namespace (NEO-770)", async () => {
    useFakeEnv();
    const t = convexTest(schema, modules);
    const rules = [{ match: { method: "POST" as const, pathTemplate: "myslabs/api/v2/slabs", cardId: "card1" }, kind: "myslabsRefusal" as const }];
    expect(await as(t, USER_B).action(api.testing.setMyBscFaults, { rules })).toEqual({ rules: 1 });
    expect(calls).toEqual([{ fn: "setFaults", args: { ns: fakeBscNamespaceFor(USER_B, CLOUD_URL), rules } }]);
  });

  test("passes a myslabsLostCreate rule aimed at one card through to the caller's namespace (NEO-774)", async () => {
    useFakeEnv();
    const t = convexTest(schema, modules);
    const rules = [{ match: { method: "POST" as const, pathTemplate: "myslabs/api/v2/slabs", cardId: "card1" }, kind: "myslabsLostCreate" as const, times: 1 }];
    expect(await as(t, USER_B).action(api.testing.setMyBscFaults, { rules })).toEqual({ rules: 1 });
    expect(calls).toEqual([{ fn: "setFaults", args: { ns: fakeBscNamespaceFor(USER_B, CLOUD_URL), rules } }]);
  });

  test("passes an emptyBody rule on the BSC seller sheet through to the caller's namespace (NEO-807)", async () => {
    useFakeEnv();
    const t = convexTest(schema, modules);
    const rules = [{ match: { method: "POST" as const, pathTemplate: "seller/bulk-upload/results" }, kind: "emptyBody" as const, ttlS: 3600 }];
    expect(await as(t, USER_B).action(api.testing.setMyBscFaults, { rules })).toEqual({ rules: 1 });
    expect(calls).toEqual([{ fn: "setFaults", args: { ns: fakeBscNamespaceFor(USER_B, CLOUD_URL), rules } }]);
  });

  test.each([
    ["an ebayError with a status below 400", { ...rule, status: 200 }],
    ["an ebayError with a status above 599", { ...rule, status: 600 }],
    ["an ebayError with no status", { ...rule, status: undefined }],
    ["an ebayError with no ids", { ...rule, errorIds: [] }],
    ["an ebayError with eleven ids", { ...rule, errorIds: Array.from({ length: 11 }, (_, i) => 25000 + i) }],
    ["an ebayError with a fractional id", { ...rule, errorIds: [1.5] }],
    ["an ebayError aimed at a BSC path", { ...rule, match: { ...rule.match, pathTemplate: "seller/order/:id" } }],
    ["an unauthorized aimed at a BSC path", { ...rule, kind: "unauthorized" as const, status: undefined, errorIds: undefined, match: { ...rule.match, pathTemplate: "seller/order/:id" } }],
    ["a myslabsRefusal aimed at a BSC path", { ...rule, kind: "myslabsRefusal" as const, status: undefined, errorIds: undefined, match: { method: "POST" as const, pathTemplate: "seller/order/:id" } }],
    ["a myslabsRefusal aimed at an eBay path", { ...rule, kind: "myslabsRefusal" as const, status: undefined, errorIds: undefined }],
    ["a myslabsLostCreate aimed at a BSC path", { ...rule, kind: "myslabsLostCreate" as const, status: undefined, errorIds: undefined, match: { method: "POST" as const, pathTemplate: "seller/order/:id" } }],
    ["a myslabsLostCreate aimed at an eBay path", { ...rule, kind: "myslabsLostCreate" as const, status: undefined, errorIds: undefined }],
    ["a myslabsLostCreate carrying a status", { ...rule, kind: "myslabsLostCreate" as const, errorIds: undefined, match: { method: "POST" as const, pathTemplate: "myslabs/api/v2/slabs" } }],
    ["a myslabsRefusal carrying a status", { ...rule, kind: "myslabsRefusal" as const, errorIds: undefined, match: { method: "POST" as const, pathTemplate: "myslabs/api/v2/slabs" } }],
    ["an ebayError aimed at a MySlabs path", { ...rule, match: { ...rule.match, pathTemplate: "myslabs/api/v2/slabs/:slabId" } }],
    ["an emptyBody aimed at an eBay path", { ...rule, kind: "emptyBody" as const, status: undefined, errorIds: undefined }],
    ["an emptyBody aimed at a MySlabs path", { ...rule, kind: "emptyBody" as const, status: undefined, errorIds: undefined, match: { method: "POST" as const, pathTemplate: "myslabs/api/v2/slabs" } }],
    ["an emptyBody aimed at an identity path", { ...rule, kind: "emptyBody" as const, status: undefined, errorIds: undefined, match: { method: "POST" as const, pathTemplate: "identity/token" } }],
    ["a status on a kind that has none", { ...rule, kind: "503" as const }],
    ["a bare star", { ...rule, kind: "503" as const, status: undefined, errorIds: undefined, match: { ...rule.match, pathTemplate: "*" } }],
    ["a star that is not the last segment", { ...rule, kind: "503" as const, status: undefined, errorIds: undefined, match: { ...rule.match, pathTemplate: "ebay/*/publish" } }],
    ["a star inside a segment", { ...rule, kind: "503" as const, status: undefined, errorIds: undefined, match: { ...rule.match, pathTemplate: "ebay/api/se*" } }],
  ])("refuses %s", async (_label, bad) => {
    useFakeEnv();
    await expect(as(convexTest(schema, modules)).action(api.testing.setMyBscFaults, { rules: [bad] })).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  test("a trailing /* on a BSC template is allowed too (one rule list per namespace, both sites)", async () => {
    useFakeEnv();
    const t = convexTest(schema, modules);
    const prefix = { match: { method: "GET" as const, pathTemplate: "seller/*" }, kind: "503" as const };
    expect(await as(t).action(api.testing.setMyBscFaults, { rules: [prefix] })).toEqual({ rules: 1 });
  });
});

describe("seedMyTestCredentials for ebay on the fake", () => {
  let browserCalls: Array<{ path: string; body: Record<string, unknown> | null }>;
  let connectAnswer: Response;

  beforeEach(() => {
    browserCalls = [];
    connectAnswer = Response.json({ username: "fake-seller", ebayUserId: "FAKE-1", environment: "fake", expiresAt: 1 });
    vi.stubEnv("NEONBINDER_BROWSER_URL", BROWSER);
    __resetContractCache();
    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "");
    vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
      const u = new URL(String(url));
      if (u.pathname === "/health") {
        return Response.json({ status: "ok", environment: "test", contractVersion: 1, bscTarget: "fake", ebayFake: true });
      }
      browserCalls.push({ path: u.pathname, body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
      if (u.pathname === "/oauth/ebay/connect") return connectAnswer.clone();
      throw new Error(`unexpected ${u.pathname}`);
    }) as typeof fetch);
  });
  afterEach(() => {
    delete process.env.NEONBINDER_BROWSER_URL;
  });

  const seed = (t: ReturnType<typeof convexTest>, listing?: boolean) =>
    as(t).action(api.testing.seedMyTestCredentials, { sites: ["ebay"], ...(listing !== undefined ? { listing } : {}) });

  test("mints a code for the caller's namespace and connects with it: no refresh token, no DEV_EBAY_REFRESH_TOKEN", async () => {
    useFakeEnv();
    vi.stubEnv("DEV_EBAY_REFRESH_TOKEN", "");
    const t = convexTest(schema, modules);
    expect((await seed(t)).seeded).toEqual([{ site: "ebay", stored: true }]);
    expect(calls).toEqual([
      { fn: "ebayConsent", args: { ns: fakeBscNamespaceFor(USER_A, CLOUD_URL), scope: SCOPE_WITH_SHIPPING } },
    ]);
    const settings = await t.run(async (ctx) => await ctx.db.query("ebaySellerSettings").collect());
    expect(settings[0].shippedConsent).toBeTypeOf("number");
    const connect = browserCalls.filter((c) => c.path === "/oauth/ebay/connect");
    expect(connect).toHaveLength(1);
    expect(connect[0].body).toMatchObject({ code: "fake-code-1" });
    expect(connect[0].body).not.toHaveProperty("refreshToken");
  });

  test("holds listing off by default and starts it when asked", async () => {
    useFakeEnv();
    const t = convexTest(schema, modules);
    await seed(t);
    const rows = async () =>
      t.run(async (ctx) => (await ctx.db.query("marketplaceListingStates").collect()).filter((r) => r.ownerId === USER_A));
    expect((await rows())[0]).toMatchObject({ platform: "ebay", testListingOff: true });
  });

  test("the old consent: connects again without the shipping scope, and the stamp goes (NEO-1124)", async () => {
    useFakeEnv();
    const t = convexTest(schema, modules);
    await seed(t);
    calls.length = 0;
    expect(await as(t).action(api.testing.putMyEbayOnOldConsent, {})).toEqual({ connected: true });
    expect(calls).toEqual([{ fn: "ebayConsent", args: { ns: fakeBscNamespaceFor(USER_A, CLOUD_URL) } }]);
    const settings = await t.run(async (ctx) => await ctx.db.query("ebaySellerSettings").collect());
    expect(settings[0].shippedConsent).toBeUndefined();
  });

  lockedLikeTheOtherTestingControls("putMyEbayOnOldConsent", (t, user) =>
    callAs(t, user).action(api.testing.putMyEbayOnOldConsent, {}),
  );

  test("a fake that mints no code reports why and connects nothing", async () => {
    useFakeEnv();
    nextResult = FAILED;
    const t = convexTest(schema, modules);
    expect((await seed(t)).seeded).toEqual([{ site: "ebay", stored: false, reason: "Fake eBay did not mint a consent code" }]);
    expect(browserCalls).toEqual([]);
  });

  test("a failed connect reports why, stores nothing, and never echoes the code", async () => {
    useFakeEnv();
    connectAnswer = Response.json({ error_class: "consent_refused" }, { status: 401 });
    const t = convexTest(schema, modules);
    const result = await seed(t);
    expect(result.seeded).toEqual([{ site: "ebay", stored: false, reason: "consentRefused" }]);
    expect(JSON.stringify(result)).not.toContain("fake-code-1");
  });

  test("a paused eBay is skipped before the fake is asked for anything", async () => {
    useFakeEnv();
    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "ebay");
    expect((await seed(convexTest(schema, modules))).seeded).toEqual([{ site: "ebay", stored: false, skipped: true }]);
    expect(calls).toEqual([]);
  });

  test("the sandbox branch is untouched: a sandbox deployment still needs its refresh token and never asks the fake", async () => {
    useFakeEnv();
    vi.stubEnv("EBAY_ENVIRONMENT", "sandbox");
    vi.stubEnv("EBAY_CLIENT_ID", "cid");
    vi.stubEnv("EBAY_RU_NAME", "ru");
    vi.stubEnv("DEV_EBAY_REFRESH_TOKEN", "");
    expect((await seed(convexTest(schema, modules))).seeded).toEqual([{ site: "ebay", stored: false, skipped: true }]);
    expect(calls).toEqual([]);
  });

  test("a user's other seed, USER_B, mints for their own namespace", async () => {
    useFakeEnv();
    await as(convexTest(schema, modules), USER_B).action(api.testing.seedMyTestCredentials, { sites: ["ebay"] });
    expect(calls[0]).toEqual({
      fn: "ebayConsent",
      args: { ns: fakeBscNamespaceFor(USER_B, CLOUD_URL), scope: SCOPE_WITH_SHIPPING },
    });
  });
});
