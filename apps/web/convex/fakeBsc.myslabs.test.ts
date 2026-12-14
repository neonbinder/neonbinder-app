/**
 * NEO-749 — the fake MySlabs' controls in `fakeBsc.ts`: `myslabsClient`,
 * `myslabsMark` and `myslabsSlabs`. Each acts only on this deployment's own
 * namespaces and only when the deployment is on the fake MySlabs; beside the
 * real MySlabs, an unconfigured one, a real BSC or no testing flag it sends
 * nothing. `fetch` is stubbed; nothing leaves the process.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";

vi.mock("./lib/bscFakeIdToken", () => ({
  nodeBscIdToken: async () => "stub-id-token",
  idTokenExpiresAt: (_token: string, fallback: number) => fallback,
}));

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const FAKE_ORIGIN = "https://neonbinder-fake-bsc-0000-uc.a.run.app";
const NS = "happy-otter-123-0123456789ab";
const OTHER_NS = "sad-badger-456-0123456789ab";

function armFake(over: Record<string, string> = {}) {
  const env: Record<string, string> = {
    NEONBINDER_BSC_API_BASE: FAKE_ORIGIN,
    NEONBINDER_FAKE_BSC_KEY: "caller-key",
    TESTING_RESET_SECRET: "armed",
    CONVEX_CLOUD_URL: "https://happy-otter-123.convex.cloud",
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
const headersOf = (spy: Spy, i = 0) => new Headers(spy.mock.calls[i][1]?.headers);

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const t = () => convexTest(schema, modules);

const NOT_FAKE: Array<[string, Record<string, string>]> = [
  ["the real MySlabs", { MYSLABS_ENVIRONMENT: "production" }],
  ["MySlabs unconfigured", { MYSLABS_ENVIRONMENT: "" }],
  ["the real BSC", { NEONBINDER_BSC_API_BASE: "" }],
  ["no testing flag", { TESTING_RESET_SECRET: "" }],
];

describe("myslabsClient", () => {
  test("asks the fake for the namespace's pair and returns the key a seller pastes: base64 of id:secret", async () => {
    armFake();
    const spy = stubFetch(() => Response.json({ clientId: `fake-myslabs-s-${NS}`, clientSecret: "fake-myslabs-client-secret" }));
    const out = await t().action(internal.fakeBsc.myslabsClient, { ns: NS });
    expect(urlOf(spy)).toBe(`${FAKE_ORIGIN}/__fake/myslabs/client`);
    expect(spy.mock.calls[0][1]?.method).toBe("POST");
    expect(bodyOf(spy)).toEqual({ ns: NS });
    expect(headersOf(spy).get("x-nb-fake-bsc-key")).toBe("caller-key");
    expect(headersOf(spy).get("x-nb-fake-id-token")).toBe("stub-id-token");
    expect(Buffer.from(out.key, "base64").toString("utf8")).toBe(`fake-myslabs-s-${NS}:fake-myslabs-client-secret`);
  });

  test("another deployment's namespace is refused before anything is sent", async () => {
    armFake();
    const spy = stubFetch(() => Response.json({}));
    await expect(t().action(internal.fakeBsc.myslabsClient, { ns: OTHER_NS })).rejects.toThrow(/namespace/);
    await expect(t().action(internal.fakeBsc.myslabsClient, { ns: "happy-otter-123-" })).rejects.toThrow(/namespace/);
    expect(spy).not.toHaveBeenCalled();
  });

  test.each(NOT_FAKE)("beside %s there is no key to give: it throws and sends nothing", async (_name, over) => {
    armFake(over);
    const spy = stubFetch(() => Response.json({}));
    await expect(t().action(internal.fakeBsc.myslabsClient, { ns: NS })).rejects.toThrow(/unavailable/);
    expect(spy).not.toHaveBeenCalled();
  });

  test.each([
    ["a refusal", () => new Response("", { status: 400 }), /failed: 400/],
    ["no pair", () => Response.json({}), /unreadable/],
    ["a secret with a colon (not the fake's shape)", () => Response.json({ clientId: "a", clientSecret: "b:c" }), /unreadable/],
    ["a body that is not JSON", () => new Response("nope", { status: 200 }), /unreadable/],
  ])("%s from the fake throws a fixed message", async (_name, answer, message) => {
    armFake();
    stubFetch(answer);
    await expect(t().action(internal.fakeBsc.myslabsClient, { ns: NS })).rejects.toThrow(message);
  });
});

describe("myslabsMark", () => {
  test("posts the slab and event to /__fake/myslabs/mark and drops the envelope", async () => {
    armFake();
    const spy = stubFetch(() => Response.json({ ok: true, slabId: 7, event: "PAYMENT_COMPLETE", envelope: { slab: { id: 7 } } }));
    const out = await t().action(internal.fakeBsc.myslabsMark, { ns: NS, slabId: 7, event: "PAYMENT_COMPLETE" });
    expect(out).toEqual({ ok: true, skipped: false });
    expect(urlOf(spy)).toBe(`${FAKE_ORIGIN}/__fake/myslabs/mark`);
    expect(bodyOf(spy)).toEqual({ ns: NS, slabId: 7, event: "PAYMENT_COMPLETE" });
  });

  test("a move the fake refuses is reported with its own reason", async () => {
    armFake();
    stubFetch(() => Response.json({ error: "that slab is not for sale" }, { status: 409 }));
    expect(await t().action(internal.fakeBsc.myslabsMark, { ns: NS, slabId: 7, event: "NON_PAYMENT" })).toEqual({
      ok: false,
      status: 409,
      error: "http",
      detail: "that slab is not for sale",
    });
  });

  test("another deployment's namespace and a bad slab id are refused before anything is sent", async () => {
    armFake();
    const spy = stubFetch(() => Response.json({}));
    expect(await t().action(internal.fakeBsc.myslabsMark, { ns: OTHER_NS, slabId: 7, event: "PAYMENT_COMPLETE" })).toEqual({
      ok: false,
      error: "namespace refused",
    });
    for (const slabId of [0, -1, 1.5]) {
      expect(await t().action(internal.fakeBsc.myslabsMark, { ns: NS, slabId, event: "PAYMENT_COMPLETE" })).toEqual({
        ok: false,
        error: "slabId refused",
      });
    }
    expect(spy).not.toHaveBeenCalled();
  });

  test("takes only MySlabs' three events", async () => {
    armFake();
    const spy = stubFetch(() => Response.json({}));
    await expect(
      t().action(internal.fakeBsc.myslabsMark, { ns: NS, slabId: 7, event: "REFUND" as never }),
    ).rejects.toThrow();
    expect(spy).not.toHaveBeenCalled();
  });

  test.each(NOT_FAKE)("beside %s it is skipped and sends nothing", async (_name, over) => {
    armFake(over);
    const spy = stubFetch(() => Response.json({}));
    expect(await t().action(internal.fakeBsc.myslabsMark, { ns: NS, slabId: 7, event: "PAYMENT_COMPLETE" })).toEqual({
      ok: true,
      skipped: true,
    });
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("myslabsVacation", () => {
  test.each([true, false])("posts on=%s to /__fake/myslabs/vacation", async (on) => {
    armFake();
    const spy = stubFetch(() => Response.json({ ok: true, vacation: on }));
    expect(await t().action(internal.fakeBsc.myslabsVacation, { ns: NS, on })).toEqual({ ok: true, skipped: false });
    expect(urlOf(spy)).toBe(`${FAKE_ORIGIN}/__fake/myslabs/vacation`);
    expect(bodyOf(spy)).toEqual({ ns: NS, on });
  });

  test("a refusal from the fake is reported with its own reason", async () => {
    armFake();
    stubFetch(() => Response.json({ error: "on must be a boolean" }, { status: 400 }));
    expect(await t().action(internal.fakeBsc.myslabsVacation, { ns: NS, on: true })).toEqual({
      ok: false,
      status: 400,
      error: "http",
      detail: "on must be a boolean",
    });
  });

  test("another deployment's namespace is refused before anything is sent, and a non-boolean never validates", async () => {
    armFake();
    const spy = stubFetch(() => Response.json({}));
    expect(await t().action(internal.fakeBsc.myslabsVacation, { ns: OTHER_NS, on: true })).toEqual({
      ok: false,
      error: "namespace refused",
    });
    await expect(t().action(internal.fakeBsc.myslabsVacation, { ns: NS, on: "on" as never })).rejects.toThrow();
    expect(spy).not.toHaveBeenCalled();
  });

  test.each(NOT_FAKE)("beside %s it is skipped and sends nothing", async (_name, over) => {
    armFake(over);
    const spy = stubFetch(() => Response.json({}));
    expect(await t().action(internal.fakeBsc.myslabsVacation, { ns: NS, on: true })).toEqual({ ok: true, skipped: true });
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("myslabsSlabs", () => {
  const answer = () =>
    Response.json({
      total: 3,
      slabs: [
        { id: 9, title: "NB card nine", external_id: "NB3-a-R-A", price: "12.00", shipping_cost: "4.50", minimum_offer: 8.75, status: "For Sale", internal: { status: "ON_SALE", pendingOffers: 0 } },
        { id: 8, title: "NB card eight", external_id: "NB3-b-R-B", status: "Sold", internal: { status: "SOLD", pendingOffers: 0 } },
        { id: "x", title: "no numeric id: dropped" },
      ],
    });

  test("reads the namespace's slabs with a GET and a bounded limit, and keeps only what a spec reads, a minimum offer included (absent when the slab has none)", async () => {
    armFake();
    const spy = stubFetch(answer);
    const out = await t().action(internal.fakeBsc.myslabsSlabs, { ns: NS, limit: 5000 });
    expect(urlOf(spy)).toBe(`${FAKE_ORIGIN}/__fake/myslabs/slabs?ns=${NS}&limit=200`);
    expect(spy.mock.calls[0][1]?.method).toBe("GET");
    expect(out).toEqual({
      ok: true,
      skipped: false,
      total: 3,
      slabs: [
        { id: 9, title: "NB card nine", status: "ON_SALE", externalId: "NB3-a-R-A", priceCents: 1200, shippingCents: 450, minimumOfferCents: 875 },
        { id: 8, title: "NB card eight", status: "SOLD", externalId: "NB3-b-R-B", priceCents: 0, shippingCents: 0 },
      ],
    });
  });

  test("another deployment's namespace is refused before anything is sent", async () => {
    armFake();
    const spy = stubFetch(answer);
    expect(await t().action(internal.fakeBsc.myslabsSlabs, { ns: OTHER_NS })).toEqual({ ok: false, error: "namespace refused" });
    expect(spy).not.toHaveBeenCalled();
  });

  test.each(NOT_FAKE)("beside %s it is skipped and sends nothing", async (_name, over) => {
    armFake(over);
    const spy = stubFetch(answer);
    expect(await t().action(internal.fakeBsc.myslabsSlabs, { ns: NS })).toEqual({ ok: true, skipped: true, total: 0, slabs: [] });
    expect(spy).not.toHaveBeenCalled();
  });

  test("a refusal from the fake is reported, not thrown", async () => {
    armFake();
    stubFetch(() => new Response("", { status: 500 }));
    expect(await t().action(internal.fakeBsc.myslabsSlabs, { ns: NS })).toEqual({ ok: false, status: 500, error: "http" });
  });
});
