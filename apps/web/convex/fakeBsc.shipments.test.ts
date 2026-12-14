/**
 * NEO-810 — the fake's shipping controls in `fakeBsc.ts` (`shipOrder`,
 * `ebayFulfillment`, `myslabsTracking`) and the testing endpoints that reach
 * them (`shipMyBscOrder`, `fulfilMyEbayOrder`, `setMyMyslabsTracking`). Each
 * acts only on this deployment's own namespaces and only on the fake;
 * elsewhere it sends nothing. The fake takes junk tracking numbers on purpose,
 * so the controls pass them through (NB's own 8-40 check is what a spec
 * proves). `fetch` is stubbed; nothing leaves the process.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { fakeBscNamespaceFor } from "./testing";

vi.mock("./lib/bscFakeIdToken", () => ({
  nodeBscIdToken: async () => "stub-id-token",
  idTokenExpiresAt: (_token: string, fallback: number) => fallback,
}));

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const FAKE_ORIGIN = "https://neonbinder-fake-bsc-0000-uc.a.run.app";
const CLOUD = "https://happy-otter-123.convex.cloud";
const NS = "happy-otter-123-0123456789ab";
const OTHER_NS = "sad-badger-456-0123456789ab";
const USER = "user_shipctl_aaaa";

function armFake(over: Record<string, string> = {}) {
  const env: Record<string, string> = {
    NEONBINDER_BSC_API_BASE: FAKE_ORIGIN,
    NEONBINDER_FAKE_BSC_KEY: "caller-key",
    TESTING_RESET_SECRET: "armed",
    CONVEX_CLOUD_URL: CLOUD,
    EBAY_ENVIRONMENT: "fake",
    EBAY_CLIENT_ID: "",
    EBAY_RU_NAME: "",
    MYSLABS_ENVIRONMENT: "fake",
    ...over,
  };
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
}

type Spy = ReturnType<typeof stubFetch>;
function stubFetch(answer: () => Response | Promise<Response>) {
  const spy = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => answer());
  vi.stubGlobal("fetch", spy);
  return spy;
}
const bodyOf = (spy: Spy, i = 0) => JSON.parse(String(spy.mock.calls[i][1]?.body)) as Record<string, unknown>;
const urlOf = (spy: Spy, i = 0) => String(spy.mock.calls[i][0]);

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const t = () => convexTest(schema, modules);

describe("shipOrder (BuySportsCards)", () => {
  test("posts the order, tracking number and date to the fake's ship control", async () => {
    armFake();
    const spy = stubFetch(() => Response.json({ ok: true }));
    const out = await t().action(internal.fakeBsc.shipOrder, { ns: NS, orderNo: "N-1", trackingNumber: "9400111899223197428490", shippedDateMs: 1_800_000_000_000 });
    expect(out).toEqual({ ok: true, skipped: false });
    expect(urlOf(spy)).toBe(`${FAKE_ORIGIN}/__fake/orders/ship`);
    expect(bodyOf(spy)).toEqual({ ns: NS, orderNo: "N-1", trackingNumber: "9400111899223197428490", shippedDateMs: 1_800_000_000_000 });
  });

  test("names the order by id or by number, exactly one", async () => {
    armFake();
    const spy = stubFetch(() => Response.json({ ok: true }));
    await t().action(internal.fakeBsc.shipOrder, { ns: NS, orderId: "abc123", trackingNumber: "ABCDEFGH12" });
    expect(bodyOf(spy)).toEqual({ ns: NS, orderId: "abc123", trackingNumber: "ABCDEFGH12" });
    for (const both of [{}, { orderId: "a", orderNo: "b" }]) {
      expect(await t().action(internal.fakeBsc.shipOrder, { ns: NS, trackingNumber: "ABCDEFGH12", ...both })).toMatchObject({ ok: false });
    }
    expect(spy).toHaveBeenCalledTimes(1);
  });

  test("passes a junk tracking number through (the fake takes it); refuses an unprintable one, another namespace, a bad date", async () => {
    armFake();
    const spy = stubFetch(() => Response.json({ ok: true }));
    expect(await t().action(internal.fakeBsc.shipOrder, { ns: NS, orderNo: "N-1", trackingNumber: "x y" })).toMatchObject({ ok: false });
    expect(await t().action(internal.fakeBsc.shipOrder, { ns: NS, orderNo: "N-1", trackingNumber: "short1" })).toEqual({ ok: true, skipped: false });
    expect(await t().action(internal.fakeBsc.shipOrder, { ns: NS, orderNo: "N-1", trackingNumber: "x".repeat(65) })).toMatchObject({ ok: false });
    expect(await t().action(internal.fakeBsc.shipOrder, { ns: OTHER_NS, orderNo: "N-1", trackingNumber: "ABCDEFGH12" })).toMatchObject({ ok: false });
    expect(await t().action(internal.fakeBsc.shipOrder, { ns: NS, orderNo: "N-1", trackingNumber: "ABCDEFGH12", shippedDateMs: -5 })).toMatchObject({ ok: false });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  test("a refusal from the fake is a failure with its status; outside the fake nothing is sent", async () => {
    armFake();
    stubFetch(() => Response.json({ error: "no such order" }, { status: 404 }));
    expect(await t().action(internal.fakeBsc.shipOrder, { ns: NS, orderNo: "N-1", trackingNumber: "ABCDEFGH12" })).toEqual({ ok: false, status: 404, error: "http" });
    vi.unstubAllEnvs();
    armFake({ NEONBINDER_BSC_API_BASE: "" });
    const spy = stubFetch(() => Response.json({}));
    expect(await t().action(internal.fakeBsc.shipOrder, { ns: NS, orderNo: "N-1", trackingNumber: "ABCDEFGH12" })).toEqual({ ok: true, skipped: true });
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("ebayFulfillment", () => {
  const ARGS = { ns: NS, orderId: "27-12345-67890", trackingNumber: "1Z999AA10123456784", carrierCode: "UPS" };

  test("posts the fulfilment to the fake eBay's control", async () => {
    armFake();
    const spy = stubFetch(() => Response.json({ ok: true, fulfillmentId: "F1" }));
    expect(await t().action(internal.fakeBsc.ebayFulfillment, { ...ARGS, seller: "alt", shippedDateMs: 1_800_000_000_000 })).toEqual({ ok: true, skipped: false });
    expect(urlOf(spy)).toBe(`${FAKE_ORIGIN}/__fake/ebay/fulfillments`);
    expect(bodyOf(spy)).toEqual({ ...ARGS, seller: "alt", shippedDateMs: 1_800_000_000_000 });
  });

  test("refuses a bad order id, carrier code, number or namespace before sending", async () => {
    armFake();
    const spy = stubFetch(() => Response.json({ ok: true }));
    for (const bad of [{ orderId: "a/b" }, { orderId: "" }, { carrierCode: "U P S" }, { carrierCode: "" }, { trackingNumber: "" }, { ns: OTHER_NS }, { shippedDateMs: 0 }]) {
      expect(await t().action(internal.fakeBsc.ebayFulfillment, { ...ARGS, ...bad })).toMatchObject({ ok: false });
    }
    expect(spy).not.toHaveBeenCalled();
  });

  test("skipped, sending nothing, outside the fake eBay; a 404 is a failure with the fake's reason", async () => {
    armFake({ NEONBINDER_BSC_API_BASE: "", EBAY_ENVIRONMENT: "sandbox", EBAY_CLIENT_ID: "c", EBAY_RU_NAME: "r" });
    const spy = stubFetch(() => Response.json({}));
    expect(await t().action(internal.fakeBsc.ebayFulfillment, ARGS)).toEqual({ ok: true, skipped: true });
    expect(spy).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
    armFake();
    stubFetch(() => Response.json({ error: "unknown order" }, { status: 404 }));
    expect(await t().action(internal.fakeBsc.ebayFulfillment, ARGS)).toEqual({ ok: false, status: 404, error: "http", detail: "unknown order" });
  });
});

describe("myslabsTracking", () => {
  test("posts the slab and tracking number to the fake MySlabs' control", async () => {
    armFake();
    const spy = stubFetch(() => Response.json({ ok: true }));
    expect(await t().action(internal.fakeBsc.myslabsTracking, { ns: NS, slabId: 42, trackingNumber: "9400111899223197428490" })).toEqual({ ok: true, skipped: false });
    expect(urlOf(spy)).toBe(`${FAKE_ORIGIN}/__fake/myslabs/tracking`);
    expect(bodyOf(spy)).toEqual({ ns: NS, slabId: 42, trackingNumber: "9400111899223197428490" });
  });

  test("refuses a bad slab id, number or namespace; skipped outside the fake MySlabs; a 409 (not paid) is a failure", async () => {
    armFake();
    const spy = stubFetch(() => Response.json({ ok: true }));
    for (const bad of [{ slabId: 0 }, { slabId: 1.5 }, { trackingNumber: "" }, { ns: OTHER_NS }]) {
      expect(await t().action(internal.fakeBsc.myslabsTracking, { ns: NS, slabId: 7, trackingNumber: "ABCDEFGH12", ...bad })).toMatchObject({ ok: false });
    }
    expect(spy).not.toHaveBeenCalled();
    stubFetch(() => Response.json({ error: "slab is not paid" }, { status: 409 }));
    expect(await t().action(internal.fakeBsc.myslabsTracking, { ns: NS, slabId: 7, trackingNumber: "ABCDEFGH12" })).toMatchObject({ ok: false, status: 409 });
    vi.unstubAllEnvs();
    armFake({ MYSLABS_ENVIRONMENT: "production" });
    const none = stubFetch(() => Response.json({}));
    expect(await t().action(internal.fakeBsc.myslabsTracking, { ns: NS, slabId: 7, trackingNumber: "ABCDEFGH12" })).toEqual({ ok: true, skipped: true });
    expect(none).not.toHaveBeenCalled();
  });
});

describe("the testing endpoints", () => {
  const as = (tt: ReturnType<typeof convexTest>) => tt.withIdentity({ subject: USER });
  const ns = () => fakeBscNamespaceFor(USER, CLOUD);

  test("shipMyBscOrder, fulfilMyEbayOrder and setMyMyslabsTracking send the caller's own namespace and no other", async () => {
    armFake();
    const spy = stubFetch(() => Response.json({ ok: true }));
    const caller = as(t());
    expect(await caller.action(api.testing.shipMyBscOrder, { orderNo: "N-1", trackingNumber: "9400111899223197428490" })).toEqual({ shipped: true });
    expect(await caller.action(api.testing.fulfilMyEbayOrder, { orderId: "27-1-2", trackingNumber: "1Z999AA10123456784", carrierCode: "FEDEX" })).toEqual({ fulfilled: true });
    expect(await caller.action(api.testing.setMyMyslabsTracking, { slabId: "42", trackingNumber: "9400111899223197428490" })).toEqual({ set: true });
    expect(spy.mock.calls.map((_c, i) => [urlOf(spy, i).replace(FAKE_ORIGIN, ""), bodyOf(spy, i).ns])).toEqual([
      ["/__fake/orders/ship", ns()],
      ["/__fake/ebay/fulfillments", ns()],
      ["/__fake/myslabs/tracking", ns()],
    ]);
    expect(bodyOf(spy, 2).slabId).toBe(42);
  });

  test("a caller cannot name a namespace, and an anonymous caller is refused; no flag, no call", async () => {
    armFake();
    const spy = stubFetch(() => Response.json({ ok: true }));
    await expect(as(t()).action(api.testing.shipMyBscOrder, { orderNo: "N-1", trackingNumber: "ABCDEFGH12", ns: OTHER_NS } as never)).rejects.toThrow();
    await expect(t().action(api.testing.shipMyBscOrder, { orderNo: "N-1", trackingNumber: "ABCDEFGH12" })).rejects.toThrow();
    await expect(t().action(api.testing.fulfilMyEbayOrder, { orderId: "1-2", trackingNumber: "ABCDEFGH12", carrierCode: "UPS" })).rejects.toThrow();
    await expect(t().action(api.testing.setMyMyslabsTracking, { slabId: "1", trackingNumber: "ABCDEFGH12" })).rejects.toThrow();
    vi.unstubAllEnvs();
    armFake({ TESTING_RESET_SECRET: "" });
    await expect(as(t()).action(api.testing.shipMyBscOrder, { orderNo: "N-1", trackingNumber: "ABCDEFGH12" })).rejects.toThrow();
    expect(spy).not.toHaveBeenCalled();
  });

  test("a slab id that is not a whole number is refused before the fake; the fake's refusal is thrown with its reason", async () => {
    armFake();
    const spy = stubFetch(() => Response.json({ error: "slab is not paid" }, { status: 409 }));
    await expect(as(t()).action(api.testing.setMyMyslabsTracking, { slabId: "7x", trackingNumber: "ABCDEFGH12" })).rejects.toThrow(/slabId must be a whole number/);
    expect(spy).not.toHaveBeenCalled();
    await expect(as(t()).action(api.testing.setMyMyslabsTracking, { slabId: "7", trackingNumber: "ABCDEFGH12" })).rejects.toThrow(/did not set the tracking number: slab is not paid \(409\)/);
  });
});
