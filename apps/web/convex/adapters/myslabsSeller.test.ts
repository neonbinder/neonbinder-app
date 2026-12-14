/**
 * NEO-749 — the MySlabs seller client: request shapes and headers per call,
 * the failure classes (401 refresh once, 403 not a seller, 429 with its wait),
 * narrowing of answers, the crash-safe find-by-SKU scan, and logs that never
 * carry a token or a body. `fetch` is stubbed; nothing reaches MySlabs.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  MYSLABS_MAX_SCAN_PAGES,
  createSlab,
  deleteSlab,
  findSlabByExternalId,
  getSlab,
  isMyslabsSlabId,
  myslabsErrorDetail,
  listMySlabsPage,
  openMyslabsSellerSession,
  readMyslabsSlab,
  readMyslabsSlabList,
  sayMyslabsFailure,
  updateSlab,
  type MyslabsSellerSession,
} from "./myslabsSeller";

interface Seen {
  url: URL;
  init: RequestInit;
  headers: Record<string, string>;
  json: unknown;
}

let seen: Seen[] = [];
let answers: Array<Response | Error>;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
const empty = (status: number): Response => new Response(null, { status });

beforeEach(() => {
  seen = [];
  answers = [];
  vi.stubEnv("MYSLABS_ENVIRONMENT", "production");
  vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "");
  vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    seen.push({
      url: new URL(String(url)),
      init: init ?? {},
      headers,
      json: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
    });
    const next = answers.shift();
    if (!next) throw new Error("unexpected extra fetch");
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function session(over: Partial<MyslabsSellerSession> = {}): MyslabsSellerSession {
  return {
    ownerId: "owner",
    token: "tok-1",
    config: { environment: "production", apiBase: "https://myslabs.com/api/v2" },
    reauthAttempted: false,
    dead: false,
    ...over,
  };
}

const noCredentialCalls = { runAction: vi.fn() } as never;

/** The JSON log lines `log` captured. */
function lines(log: { mock: { calls: unknown[][] } }): Array<Record<string, unknown>> {
  return log.mock.calls
    .map((c) => String(c[0]))
    .filter((l) => l.startsWith("{"))
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

const SLAB = {
  id: 578,
  title: "2021 Topps #1",
  for_sale: true,
  sold: false,
  status: "Buy It Now",
  sold_date: null,
  price: 25.5,
  shipping_cost: 0,
  allow_offer: true,
  external_id: "NB3-abc-R-A",
};

describe("openMyslabsSellerSession", () => {
  test("refuses with notConfigured when the env is unset, without reading a token", async () => {
    vi.stubEnv("MYSLABS_ENVIRONMENT", "");
    const runAction = vi.fn();
    const r = await openMyslabsSellerSession({ runAction } as never, "owner");
    expect(r).toMatchObject({ ok: false, failure: { kind: "notConfigured" } });
    expect(runAction).not.toHaveBeenCalled();
  });

  test("refuses with paused when myslabs is paused", async () => {
    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "myslabs");
    const runAction = vi.fn();
    const r = await openMyslabsSellerSession({ runAction } as never, "owner");
    expect(r).toMatchObject({ ok: false, failure: { kind: "paused" } });
    expect(runAction).not.toHaveBeenCalled();
  });

  test("no token (null, or a throw) is no_token", async () => {
    for (const runAction of [vi.fn().mockResolvedValue(null), vi.fn().mockRejectedValue(new Error("boom"))]) {
      const r = await openMyslabsSellerSession({ runAction } as never, "owner");
      expect(r).toMatchObject({ ok: false, failure: { kind: "no_token" } });
    }
  });

  test("a token opens a session on the production API base; the token is read for site myslabs and this owner", async () => {
    const runAction = vi.fn().mockResolvedValue({ token: "abc" });
    const r = await openMyslabsSellerSession({ runAction } as never, "owner");
    expect(r).toMatchObject({
      ok: true,
      value: { ownerId: "owner", token: "abc", config: { environment: "production", apiBase: "https://myslabs.com/api/v2" }, dead: false },
    });
    expect(runAction).toHaveBeenCalledWith(expect.anything(), { site: "myslabs", userId: "owner" });
  });
});

describe("requests", () => {
  test("createSlab POSTs the full body with the bearer token, no redirect and a timeout", async () => {
    answers.push(json(SLAB, 201));
    const body = { title: "t", price: "25.50", external_id: "NB3-abc-R-A" };
    const r = await createSlab(noCredentialCalls, session(), body);
    expect(r).toMatchObject({ ok: true, value: { id: "578", externalId: "NB3-abc-R-A", forSale: true, priceCents: 2550, shippingCents: 0 } });
    expect(seen).toHaveLength(1);
    expect(seen[0].url.href).toBe("https://myslabs.com/api/v2/slabs");
    expect(seen[0].init.method).toBe("POST");
    expect(seen[0].headers).toMatchObject({ Authorization: "Bearer tok-1", Accept: "application/json", "Content-Type": "application/json" });
    expect(seen[0].json).toEqual(body);
    expect(seen[0].init.redirect).toBe("error");
    expect(seen[0].init.signal).toBeInstanceOf(AbortSignal);
  });

  test("getSlab reads one slab, and a 404 is null (MySlabs no longer has it)", async () => {
    answers.push(json(SLAB), json({ detail: "Not found" }, 404));
    const found = await getSlab(noCredentialCalls, session(), "578");
    expect(found).toMatchObject({ ok: true, value: { id: "578", status: "Buy It Now" } });
    expect(seen[0].url.href).toBe("https://myslabs.com/api/v2/slabs/578");
    expect(seen[0].init.method).toBe("GET");
    expect(await getSlab(noCredentialCalls, session(), "579")).toEqual({ ok: true, value: null });
  });

  test("updateSlab PUTs the full body to the slab", async () => {
    answers.push(json({ ...SLAB, price: 30 }));
    const body = { title: "t", price: "30.00" };
    const r = await updateSlab(noCredentialCalls, session(), "578", body);
    expect(r).toMatchObject({ ok: true, value: { id: "578", priceCents: 3000 } });
    expect(seen[0].url.href).toBe("https://myslabs.com/api/v2/slabs/578");
    expect(seen[0].init.method).toBe("PUT");
    expect(seen[0].json).toEqual(body);
  });

  test("deleteSlab DELETEs with reject_pending_offers=true; a 204 is done and a 404 is already gone", async () => {
    answers.push(empty(204), json({ detail: "Not found" }, 404));
    expect(await deleteSlab(noCredentialCalls, session(), "578")).toEqual({ ok: true, value: { alreadyGone: false } });
    expect(seen[0].url.href).toBe("https://myslabs.com/api/v2/slabs/578?reject_pending_offers=true");
    expect(seen[0].init.method).toBe("DELETE");
    expect(seen[0].init.body).toBeUndefined();
    expect(await deleteSlab(noCredentialCalls, session(), "578")).toEqual({ ok: true, value: { alreadyGone: true } });
  });

  test("a slab id that is not decimal never reaches a URL", async () => {
    for (const id of ["", "12a", "../x", "1 2", "-1", "1".repeat(21)]) {
      expect(await getSlab(noCredentialCalls, session(), id)).toMatchObject({ ok: false, failure: { kind: "bad_response" } });
      expect(await updateSlab(noCredentialCalls, session(), id, {})).toMatchObject({ ok: false });
      expect(await deleteSlab(noCredentialCalls, session(), id)).toMatchObject({ ok: false });
    }
    expect(seen).toHaveLength(0);
    expect(isMyslabsSlabId("578")).toBe(true);
    expect(isMyslabsSlabId("57 8")).toBe(false);
  });

  test("listMySlabsPage asks one page of the owner's own slabs, oldest first, and reads a bare array", async () => {
    answers.push(json([SLAB, { ...SLAB, id: "579" }]));
    const r = await listMySlabsPage(noCredentialCalls, session(), { status: "sold", page: 2, pageCount: 25 });
    expect(r).toMatchObject({ ok: true, value: [{ id: "578" }, { id: "579" }] });
    expect(seen[0].url.pathname).toBe("/api/v2/my/slabs");
    expect(Object.fromEntries(seen[0].url.searchParams)).toEqual({ status: "sold", sort: "completion_date_asc", page: "2", page_count: "25" });
  });

  test("the sold list takes the sort a caller names (newest payment first for the sales poll); the for-sale list defaults to oldest created", async () => {
    answers.push(json([SLAB]), json([SLAB]));
    await listMySlabsPage(noCredentialCalls, session(), { status: "sold", page: 1, sort: "completion_date_desc" });
    await listMySlabsPage(noCredentialCalls, session(), { status: "for-sale", page: 1 });
    expect(seen[0].url.searchParams.get("sort")).toBe("completion_date_desc");
    expect(seen[1].url.searchParams.get("sort")).toBe("created_date_asc");
  });

  test("a list that is not a bare array is bad_response; a page past the end (404) is an empty page, page 1 is not", async () => {
    answers.push(json({ results: [] }), json({ detail: "Invalid page." }, 404), json({ detail: "Not found" }, 404));
    expect(await listMySlabsPage(noCredentialCalls, session(), { status: "for-sale", page: 1 })).toMatchObject({
      ok: false,
      failure: { kind: "bad_response" },
    });
    expect(await listMySlabsPage(noCredentialCalls, session(), { status: "for-sale", page: 3 })).toEqual({ ok: true, value: [] });
    expect(await listMySlabsPage(noCredentialCalls, session(), { status: "for-sale", page: 1 })).toMatchObject({
      ok: false,
      failure: { kind: "http", httpStatus: 404 },
    });
  });
});

describe("failure classes", () => {
  test("a 403 on a create or a read is notSeller, with NB's own sentence", async () => {
    answers.push(json({ detail: "Must have a seller account to create a slab" }, 403), json({ detail: "x" }, 403));
    const post = await createSlab(noCredentialCalls, session(), {});
    expect(post).toMatchObject({ ok: false, failure: { kind: "notSeller", httpStatus: 403 } });
    expect(JSON.stringify(post)).not.toContain("Must have");
    expect(await listMySlabsPage(noCredentialCalls, session(), { status: "for-sale", page: 1 })).toMatchObject({
      ok: false,
      failure: { kind: "notSeller" },
    });
  });

  test("a 403 on a PUT or a DELETE is that slab's refusal (sold, or being paid for), never notSeller", async () => {
    answers.push(json({ detail: "x" }, 403), json({ detail: "Cannot delete a sold slab" }, 403));
    expect(await updateSlab(noCredentialCalls, session(), "578", {})).toMatchObject({ ok: false, failure: { kind: "http", httpStatus: 403 } });
    expect(await deleteSlab(noCredentialCalls, session(), "578")).toMatchObject({ ok: false, failure: { kind: "http", httpStatus: 403 } });
  });

  test("a 429 is throttled with the seconds MySlabs named, and is never retried", async () => {
    answers.push(json({ detail: "Request was throttled. Expected available in 120 seconds." }, 429));
    const r = await createSlab(noCredentialCalls, session(), {});
    expect(r).toMatchObject({ ok: false, failure: { kind: "throttled", httpStatus: 429, retryAfterMs: 120_000 } });
    expect(seen).toHaveLength(1);
  });

  test("a 429 with no readable wait is 15 minutes", async () => {
    answers.push(new Response("Too Many Requests", { status: 429 }));
    expect(await createSlab(noCredentialCalls, session(), {})).toMatchObject({
      ok: false,
      failure: { kind: "throttled", retryAfterMs: 15 * 60 * 1000 },
    });
  });

  test("a 400 and a 500 are http failures with NB's words; MySlabs' reason rides only on `detail`, for a 4xx only", async () => {
    answers.push(json({ error: "The field 'price' is invalid" }, 400), json({ detail: "boom" }, 500));
    const refused = await createSlab(noCredentialCalls, session(), {});
    const busy = await createSlab(noCredentialCalls, session(), {});
    expect(refused).toMatchObject({ ok: false, failure: { kind: "http", httpStatus: 400 } });
    expect(busy).toMatchObject({ ok: false, failure: { kind: "http", httpStatus: 500 } });
    if (!refused.ok && !busy.ok) {
      expect(refused.failure.message).not.toContain("price");
      expect(busy.failure.message).not.toContain("boom");
      expect(refused.failure.detail).toBe("The field 'price' is invalid");
      expect("detail" in busy.failure).toBe(false);
      expect(sayMyslabsFailure(refused.failure, "REFUSED", "BUSY")).toBe("REFUSED");
      expect(sayMyslabsFailure(busy.failure, "REFUSED", "BUSY")).toBe("BUSY");
    }
  });

  test("a timeout and a network error say so; an unreadable 2xx is bad_response", async () => {
    const timeout = new Error("t");
    timeout.name = "TimeoutError";
    answers.push(timeout, new Error("ECONNRESET"), new Response("<html>", { status: 200 }), json({ nothing: true }, 201));
    expect(await createSlab(noCredentialCalls, session(), {})).toMatchObject({ ok: false, failure: { kind: "timeout" } });
    expect(await createSlab(noCredentialCalls, session(), {})).toMatchObject({ ok: false, failure: { kind: "network" } });
    expect(await createSlab(noCredentialCalls, session(), {})).toMatchObject({ ok: false, failure: { kind: "bad_response" } });
    expect(await createSlab(noCredentialCalls, session(), {})).toMatchObject({ ok: false, failure: { kind: "bad_response" } });
  });
});

describe("a 401: refresh once per session, then retry once", () => {
  test("refreshes through refreshSiteTokenForUser (site myslabs), retries with the new token and keeps it", async () => {
    const runAction = vi
      .fn()
      .mockResolvedValueOnce({ refreshed: true })
      .mockResolvedValueOnce({ token: "tok-2" });
    answers.push(json({ detail: "Authentication credentials were not provided." }, 401), json(SLAB, 201), json(SLAB));
    const s = session();
    const ctx = { runAction } as never;
    expect(await createSlab(ctx, s, {})).toMatchObject({ ok: true });
    expect(seen.map((x) => x.headers.Authorization)).toEqual(["Bearer tok-1", "Bearer tok-2"]);
    expect(runAction).toHaveBeenCalledTimes(2);
    expect(runAction.mock.calls[0][1]).toEqual({ site: "myslabs", userId: "owner" });
    expect(await getSlab(ctx, s, "578")).toMatchObject({ ok: true });
    expect(seen[2].headers.Authorization).toBe("Bearer tok-2");
    expect(runAction).toHaveBeenCalledTimes(2);
  });

  test("a second 401 kills the session: signed_out, and no later call is sent", async () => {
    const runAction = vi.fn().mockResolvedValueOnce({ refreshed: true }).mockResolvedValueOnce({ token: "tok-2" });
    answers.push(json({}, 401), json({}, 401));
    const s = session();
    const ctx = { runAction } as never;
    expect(await createSlab(ctx, s, {})).toMatchObject({ ok: false, failure: { kind: "signed_out", httpStatus: 401 } });
    expect(s.dead).toBe(true);
    expect(await getSlab(ctx, s, "578")).toMatchObject({ ok: false, failure: { kind: "signed_out" } });
    expect(seen).toHaveLength(2);
  });

  test("a refresh that fails, or gives back the refused token, is signed_out", async () => {
    answers.push(json({}, 401));
    const failed = await createSlab({ runAction: vi.fn().mockResolvedValue({ refreshed: false }) } as never, session(), {});
    expect(failed).toMatchObject({ ok: false, failure: { kind: "signed_out" } });
    answers.push(json({}, 401));
    const same = await createSlab(
      { runAction: vi.fn().mockResolvedValueOnce({ refreshed: true }).mockResolvedValueOnce({ token: "tok-1" }) } as never,
      session(),
      {},
    );
    expect(same).toMatchObject({ ok: false, failure: { kind: "signed_out" } });
  });

  test("a session that already spent its refresh (the credential lock is held) never refreshes", async () => {
    answers.push(json({}, 401));
    const runAction = vi.fn();
    const r = await createSlab({ runAction } as never, session({ reauthAttempted: true }), {});
    expect(r).toMatchObject({ ok: false, failure: { kind: "signed_out" } });
    expect(runAction).not.toHaveBeenCalled();
  });
});

describe("narrowing", () => {
  test("a slab keeps only the few fields NB reads, and price and shipping come back as numbers", () => {
    expect(
      readMyslabsSlab({
        ...SLAB,
        payment: { buyer: "Jane Smith", buyer_email: "jane@example.com", buyer_shipping_address: { line1: "1 Main" } },
        description: "x".repeat(100),
      }),
    ).toEqual({
      id: "578",
      externalId: "NB3-abc-R-A",
      title: "2021 Topps #1",
      forSale: true,
      sold: false,
      status: "Buy It Now",
      soldDate: null,
      priceCents: 2550,
      shippingCents: 0,
      allowOffer: true,
    });
  });

  test("NEO-810: of the payment only tracking_number is read, held to 8-40 letters and digits; no carrier, no date", () => {
    const withPay = (payment: unknown) => readMyslabsSlab({ ...SLAB, payment });
    expect(withPay({ tracking_number: "9400111899223197428490", buyer: "Jane Smith", buyer_shipping_address: { line1: "1 Main" } })).toMatchObject({
      trackingNumber: "9400111899223197428490",
    });
    const text = JSON.stringify(withPay({ tracking_number: "9400111899223197428490", buyer: "Jane Smith", buyer_email: "j@example.com", buyer_shipping_address: { line1: "1 Main" }, invoice_id: "INV9" }));
    for (const leak of ["Jane Smith", "j@example.com", "1 Main", "INV9", "carrier"]) expect(text).not.toContain(leak);
    for (const bad of ["1234567", "has space 1234", "x".repeat(41), "", null, 12345678901, undefined]) {
      expect(withPay({ tracking_number: bad })?.trackingNumber).toBeUndefined();
    }
    expect(withPay({ tracking_number: "x".repeat(40) })?.trackingNumber).toBe("x".repeat(40));
    expect(withPay(null)?.trackingNumber).toBeUndefined();
    expect(withPay("not an object")?.trackingNumber).toBeUndefined();
    expect(readMyslabsSlab(SLAB)).not.toHaveProperty("trackingNumber");
  });

  test("a slab with no readable id is not a slab; a list skips such entries and is capped", () => {
    expect(readMyslabsSlab({ title: "x" })).toBeNull();
    expect(readMyslabsSlab({ id: "abc" })).toBeNull();
    expect(readMyslabsSlab({ id: 0 })).toBeNull();
    expect(readMyslabsSlab(null)).toBeNull();
    expect(readMyslabsSlabList([SLAB, null, { id: "x" }, { ...SLAB, id: 7 }])?.map((s) => s.id)).toEqual(["578", "7"]);
    expect(readMyslabsSlabList(Array.from({ length: 1500 }, (_, i) => ({ id: i + 1 })))).toHaveLength(1000);
    expect(readMyslabsSlabList({ results: [] })).toBeNull();
  });

  test("a paid sale carries its sold date; nothing of the payment is read", () => {
    const slab = readMyslabsSlab({ ...SLAB, sold: true, for_sale: false, sold_date: "2026-12-07T10:00:00Z", payment: { buyer: "x" } });
    expect(slab).toMatchObject({ sold: true, forSale: false, soldDate: "2026-12-07T10:00:00Z" });
    expect(JSON.stringify(slab)).not.toContain("buyer");
  });
});

describe("findSlabByExternalId: the look before a re-POST", () => {
  const sku = "NB3-abc-R-A";
  const page = (n: number, from: number) => Array.from({ length: n }, (_, i) => ({ ...SLAB, id: from + i, external_id: `other-${from + i}` }));

  /** The caller's answer to "does NB have a slab on this account that is, or may be, live", and how often it was asked. */
  const holds = (answer: boolean) => {
    const asked = vi.fn(async () => answer);
    return { asked, options: { nbHoldsLiveSlabs: asked } };
  };

  test("MySlabs' own search is tried first; an exact external_id on it is the answer", async () => {
    const { asked, options } = holds(true);
    answers.push(json([{ ...SLAB, id: 9, external_id: "NB3-abc-R-AB" }, { ...SLAB, id: 10 }]));
    const r = await findSlabByExternalId(noCredentialCalls, session(), sku, "for-sale", options);
    expect(r).toMatchObject({ ok: true, value: { kind: "found", slab: { id: "10", externalId: sku } } });
    expect(seen).toHaveLength(1);
    expect(seen[0].url.searchParams.get("query")).toBe(sku);
    expect(seen[0].url.searchParams.get("status")).toBe("for-sale");
    expect(asked).not.toHaveBeenCalled();
  });

  test("when the search finds nothing the whole list is read, page by page, to its short last page", async () => {
    answers.push(json([]), json(page(50, 1)), json([...page(20, 51), { ...SLAB, id: 99 }]));
    const r = await findSlabByExternalId(noCredentialCalls, session(), sku);
    expect(r).toMatchObject({ ok: true, value: { kind: "found", slab: { id: "99" } } });
    expect(seen.map((s) => s.url.searchParams.get("page"))).toEqual(["1", "1", "2"]);
    expect(seen[1].url.searchParams.has("query")).toBe(false);
    expect(seen.every((s) => s.url.searchParams.get("status") === "for-sale")).toBe(true);
  });

  test("a for-sale list read to its end without the SKU is `absent`", async () => {
    const { asked, options } = holds(true);
    answers.push(json([]), json(page(50, 1)), json(page(3, 51)));
    expect(await findSlabByExternalId(noCredentialCalls, session(), sku, "for-sale", options)).toEqual({ ok: true, value: { kind: "absent" } });
    expect(seen).toHaveLength(3);
    // A list with slabs in it is believed: NB's own slabs are never asked about.
    expect(asked).not.toHaveBeenCalled();
  });

  test("an empty for-sale list with no live or posting NB slab on the account is `absent`", async () => {
    const { asked, options } = holds(false);
    answers.push(json([]), json([]));
    expect(await findSlabByExternalId(noCredentialCalls, session(), sku, "for-sale", options)).toEqual({ ok: true, value: { kind: "absent" } });
    expect(asked).toHaveBeenCalledTimes(1);
    expect(seen).toHaveLength(2);
  });

  test("an empty for-sale list while NB has a live or posting slab is `unconfirmed`: MySlabs' list is not believed", async () => {
    const { asked, options } = holds(true);
    answers.push(json([]), json([]));
    expect(await findSlabByExternalId(noCredentialCalls, session(), sku, "for-sale", options)).toEqual({ ok: true, value: { kind: "unconfirmed" } });
    expect(asked).toHaveBeenCalledTimes(1);
  });

  test("with no answer about NB's slabs given, an empty for-sale list is not trusted", async () => {
    answers.push(json([]), json([]));
    expect(await findSlabByExternalId(noCredentialCalls, session(), sku)).toEqual({ ok: true, value: { kind: "unconfirmed" } });
  });

  test("the hint's empty answer never counts as the empty page 1: only the page scan's page 1 does", async () => {
    const { asked, options } = holds(true);
    // The hint is empty, the scan's page 1 has slabs and ends short: a list that answered.
    answers.push(json([]), json(page(3, 1)));
    expect(await findSlabByExternalId(noCredentialCalls, session(), sku, "for-sale", options)).toEqual({ ok: true, value: { kind: "absent" } });
    expect(asked).not.toHaveBeenCalled();
  });

  test("only page 1 being empty counts: a list that ends with an empty page 2 is a list that answered", async () => {
    const { asked, options } = holds(true);
    answers.push(json([]), json(page(50, 1)), json([]));
    expect(await findSlabByExternalId(noCredentialCalls, session(), sku, "for-sale", options)).toEqual({ ok: true, value: { kind: "absent" } });
    expect(asked).not.toHaveBeenCalled();
  });

  test("the sold list: read to its end without the SKU is `absent`, an empty one too, and NB's slabs are never asked about", async () => {
    const { asked, options } = holds(true);
    answers.push(json([]), json(page(50, 1)), json(page(3, 51)));
    expect(await findSlabByExternalId(noCredentialCalls, session(), sku, "sold", options)).toEqual({ ok: true, value: { kind: "absent" } });
    expect(seen.every((s) => s.url.searchParams.get("status") === "sold")).toBe(true);
    seen = [];
    answers = [json([]), json([])];
    expect(await findSlabByExternalId(noCredentialCalls, session(), sku, "sold", options)).toEqual({ ok: true, value: { kind: "absent" } });
    expect(asked).not.toHaveBeenCalled();
  });

  test("a sold slab is found on the sold list", async () => {
    seen = [];
    answers = [json([{ ...SLAB, id: 77, sold: true, for_sale: false }])];
    expect(await findSlabByExternalId(noCredentialCalls, session(), sku, "sold")).toMatchObject({
      ok: true,
      value: { kind: "found", slab: { id: "77", sold: true } },
    });
  });

  test("a scan that cannot finish is a failure, never 'absent': a failed hint, a failed page, or too many pages", async () => {
    answers.push(json({ detail: "boom" }, 500));
    expect(await findSlabByExternalId(noCredentialCalls, session(), sku)).toMatchObject({ ok: false, failure: { kind: "http", httpStatus: 500 } });

    seen = [];
    answers = [json([]), json(page(50, 1)), json({ detail: "boom" }, 500)];
    expect(await findSlabByExternalId(noCredentialCalls, session(), sku)).toMatchObject({ ok: false, failure: { kind: "http", httpStatus: 500 } });

    seen = [];
    answers = [json([])];
    for (let i = 0; i < MYSLABS_MAX_SCAN_PAGES; i += 1) answers.push(json(page(50, i * 50 + 1)));
    const capped = await findSlabByExternalId(noCredentialCalls, session(), sku);
    expect(capped).toMatchObject({ ok: false, failure: { kind: "bad_response" } });
    expect(seen).toHaveLength(MYSLABS_MAX_SCAN_PAGES + 1);
  });
});

describe("MySlabs' reason for a refusal", () => {
  test("the offers-without-minimum 400 keeps its field error as one line", async () => {
    answers.push(json({ allow_offer: ["minimum_offer is required if allow_offer is set to True"] }, 400));
    const r = await createSlab(noCredentialCalls, session(), {});
    expect(r).toMatchObject({
      ok: false,
      failure: { kind: "http", httpStatus: 400, detail: "allow_offer: minimum_offer is required if allow_offer is set to True" },
    });
    if (!r.ok) expect(sayMyslabsFailure(r.failure, "REFUSED")).toBe("REFUSED");
  });

  test("a refusal with no readable reason has no detail; 401 and 429 never carry one", async () => {
    answers.push(empty(400), new Response("<html>nope</html>", { status: 400 }), json({ detail: "x" }, 429), json({ detail: "x" }, 401), json({ detail: "x" }, 401));
    for (let i = 0; i < 2; i += 1) {
      const r = await createSlab(noCredentialCalls, session(), {});
      expect(r).toMatchObject({ ok: false, failure: { kind: "http", httpStatus: 400 } });
      if (!r.ok) expect("detail" in r.failure).toBe(false);
    }
    const throttled = await createSlab(noCredentialCalls, session(), {});
    if (!throttled.ok) expect("detail" in throttled.failure).toBe(false);
    const signedOut = await createSlab(noCredentialCalls, session(), {});
    if (!signedOut.ok) expect("detail" in signedOut.failure).toBe(false);
  });

  test("the reason is logged on the error line, never the request, the token or buyer data", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    answers.push(json({ allow_offer: ["minimum_offer is required if allow_offer is set to True"] }, 400));
    await createSlab(noCredentialCalls, session({ token: "super-secret-token" }), { title: "private-title", buyer_email: "buyer@example.com" });
    const out = lines(log);
    expect(out.find((l) => l.msg === "myslabs_seller_error")).toMatchObject({
      platform: "myslabs",
      operation: "createSlab",
      httpStatus: 400,
      detail: "allow_offer: minimum_offer is required if allow_offer is set to True",
    });
    const all = JSON.stringify(out);
    for (const secret of ["super-secret-token", "private-title", "buyer@example.com"]) expect(all).not.toContain(secret);
  });

  describe("myslabsErrorDetail", () => {
    test("reads detail, error and DRF field errors", () => {
      expect(myslabsErrorDetail({ detail: "Not found" })).toBe("Not found");
      expect(myslabsErrorDetail({ error: "The field 'price' is required" })).toBe("The field 'price' is required");
      expect(myslabsErrorDetail({ detail: "from detail", error: "from error" })).toBe("from detail");
      expect(myslabsErrorDetail({ price: ["Ensure this value is greater than 0.", "Another."], year: ["Bad year."] })).toBe(
        "price: Ensure this value is greater than 0. Another.; year: Bad year.",
      );
    });

    // The real refusals of POST /slabs, probed 2026-12-08 (NEO-761).
    test("reads the real single-field refusals", () => {
      expect(myslabsErrorDetail({ title: ["This field is required."] })).toBe("title: This field is required.");
      expect(myslabsErrorDetail({ minimum_offer: ["This field may not be null."] })).toBe("minimum_offer: This field may not be null.");
      expect(myslabsErrorDetail({ grade: ["Ensure this value is less than or equal to 10.0."] })).toBe(
        "grade: Ensure this value is less than or equal to 10.0.",
      );
      expect(
        myslabsErrorDetail({ card_type: ["Invalid card type. Expected one of ['PSA', 'BECKETT', 'SGC', 'CGC', 'BVG', 'CSG', 'OTHER']"] }),
      ).toBe("card_type: Invalid card type. Expected one of ['PSA', 'BECKETT', 'SGC', 'CGC', 'BVG', 'CSG', 'OTHER']");
    });

    test("reads the category list whole, and the publish-type repeat under four keys within the 200-character cap", () => {
      const category =
        "Invalid category. Expected one of ['BASEBALL', 'BASKETBALL', 'FOOTBALL', 'HOCKEY', 'SOCCER', 'POKEMON', 'FORMULA_ONE', 'OTHER', 'OTHER_NONSPORT']";
      expect(myslabsErrorDetail({ category: [category] })).toBe(`category: ${category}`);
      const publish =
        "Invalid publish type. Expected one of ['SLABBED_CARD', 'SLABBED_COMIC', 'RAW_CARD_SINGLE', 'RAW_CARD_LOT', 'WAX', 'RAW_COMIC_SINGLE', 'RAW_COMIC_LOT']";
      const line = myslabsErrorDetail({ condition: [publish], category: [publish], card_type: [publish], publish_type: [publish] }) ?? "";
      expect(line).toHaveLength(200);
      expect(line.startsWith("condition: Invalid publish type. Expected one of ['SLABBED_CARD', 'SLABBED_COMIC', 'RAW_CARD_SINGLE'")).toBe(true);
    });

    test("anything else is null", () => {
      for (const body of [null, undefined, "text", 5, [], ["a"], {}, { detail: 5 }, { a: "string" }, { a: [1, 2] }, { a: {} }, { detail: "   " }]) {
        expect(myslabsErrorDetail(body)).toBeNull();
      }
    });

    test("URLs are cut to origin and path, so a signature or query never survives", () => {
      expect(myslabsErrorDetail({ slab_image_1: ["Could not fetch https://cdn.example.com/a/b.jpg?sig=SECRET&x=1#frag now"] })).toBe(
        "slab_image_1: Could not fetch https://cdn.example.com/a/b.jpg now",
      );
      expect(myslabsErrorDetail({ detail: "see http://user:pw@host.example/p?q=1" })).not.toMatch(/pw|q=1/);
    });

    test("a copy-photo capability token in a URL path is hidden", () => {
      const token = "0123456789abcdef0123456789ABCDEF";
      expect(myslabsErrorDetail({ slab_image_1: [`Could not fetch https://myslabs.com/copy-photo/${token}/1.jpg?sig=S now`] })).toBe(
        // The URL is cut to origin and path with the token hidden, then the shared floor takes the whole 33+ run (NEO-762).
        "slab_image_1: Could not fetch [redacted] now",
      );
      expect(myslabsErrorDetail({ detail: `see https://myslabs.com/copy-photo/${token}` })).toBe("see [redacted]");
      expect(myslabsErrorDetail({ detail: `see https://myslabs.com/copy-photo/${token}/` })).not.toContain(token);
    });

    test("keeps printable ASCII, at most 200 characters", () => {
      expect(myslabsErrorDetail({ detail: "caf\u00e9 \u0000 ok" })).toBe("caf? ? ok");
      const long = myslabsErrorDetail({ detail: "word ".repeat(100) });
      expect(long).toHaveLength(199);
      expect(myslabsErrorDetail({ f: ["word ".repeat(100)] })).toHaveLength(200);
      expect(myslabsErrorDetail({ detail: "w".repeat(500) })).toBe("[redacted]");
    });

    // NEO-762: the stored text meets the same floor as eBay's (lib/redactMarketplaceText).
    test("an email, a long token, a bare 32-hex value and a scheme-less copy-photo path are redacted", () => {
      expect(myslabsErrorDetail({ detail: "Sent to jane.doe@example.com failed" })).toBe("Sent to [redacted] failed");
      expect(myslabsErrorDetail({ detail: `Bad token ${"A1b2".repeat(10)} given` })).toBe("Bad token [redacted] given");
      expect(myslabsErrorDetail({ detail: "Bad key 0123456789abcdef0123456789ABCDEF given" })).toBe("Bad key [redacted] given");
      expect(myslabsErrorDetail({ slab_image_1: ["Could not fetch /copy-photo/0123456789abcdef0123456789abcdef/1.jpg now"] })).toBe(
        "slab_image_1: Could not fetch /copy-photo/<token>/1.jpg now",
      );
      expect(myslabsErrorDetail({ detail: "order 123456 and zip 90210 and 1234" })).toBe("order [redacted] and zip [redacted] and 1234");
    });

    test("the fake's not-a-seller refusal passes the floor unchanged", () => {
      expect(myslabsErrorDetail({ detail: "Must have a seller account to create a slab" })).toBe("Must have a seller account to create a slab");
    });

    test("a copy-photo token survives neither a URL that will not parse nor a scheme-less path", () => {
      const token = "0123456789abcdef0123456789abcdef";
      expect(myslabsErrorDetail({ detail: `see https://[bad/copy-photo/${token}/x` })).not.toContain(token);
      expect(myslabsErrorDetail({ detail: `see mysl.co/copy-photo/${token}` })).not.toContain(token);
    });

    test("bounds the fields and messages it reads", () => {
      const many = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`f${i}`, ["m1", "m2", "m3", "m4"]]));
      const line = myslabsErrorDetail(many) ?? "";
      expect(line.startsWith("f0: m1 m2 m3; f1:")).toBe(true);
      expect(line).not.toContain("m4");
      expect(line).not.toContain("f5");
    });
  });
});

describe("logs", () => {
  test("carry platform, operation, status and timing, never the token or a body", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    answers.push(json({ detail: "secret-body-text price 25.50", buyer: "Jane Buyer" }, 400), json(SLAB, 201));
    await createSlab(noCredentialCalls, session({ token: "super-secret-token" }), { title: "private-title" });
    await createSlab(noCredentialCalls, session({ token: "super-secret-token" }), { title: "private-title" });
    const out = lines(log);
    expect(out.length).toBeGreaterThan(0);
    for (const l of out) expect(l).toMatchObject({ platform: "myslabs" });
    expect(out.find((l) => l.msg === "myslabs_seller_call")).toMatchObject({ operation: "createSlab", outcome: "http_error", httpStatus: 400 });
    const all = JSON.stringify(out);
    // MySlabs' own reason is logged on the error line (`detail`); the token, the request and the buyer fields never are.
    for (const secret of ["super-secret-token", "private-title", "Jane Buyer"]) expect(all).not.toContain(secret);
  });
});
