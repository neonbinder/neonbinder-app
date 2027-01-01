/**
 * NEO-1118 — eBay order notices (`ebayOrderNotices.ts`): the endpoint's checks
 * in order, both rate limits, a burst sharing one poll, log lines with no ids,
 * the challenge, each subscription answer, what Connect and Disconnect do, and
 * the daily pass.
 *
 * NEO-1124: the ITEM_MARKED_SHIPPED notice on the same route, the shipped
 * subscription, the consent stamp and the reconnect that earns it.
 *
 * `fetch` is stubbed for the browser service (verify, connect, session) and
 * eBay's subscription calls. Nothing leaves the test. Timers are faked, so a
 * scheduled poll or subscribe is recorded and never runs by itself.
 */
import { createHash } from "node:crypto";
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { __resetContractCache } from "./credentials";
import {
  ORDER_NOTICES_PER_MINUTE,
  ORDER_NOTICES_PER_SELLER_PER_MINUTE,
  ORDER_NOTICE_SELLERS_PER_PAGE,
  ORDER_NOTICE_STAGGER_MS,
  ORDER_ID_PROFILES_READ,
  SHAPE_MAX_KEYS,
} from "./ebayOrderNotices";
import {
  FAKE_EBAY_ORDER_NOTICE_DESTINATION_ID,
  FAKE_EBAY_ORDER_NOTICE_VERIFICATION_TOKEN,
  MAX_ORDER_VERIFY_REQUEST_BYTES,
  ebayOrderNoticeDestinationId,
  ebayOrderNoticeToken,
} from "./lib/ebayNotice";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const creds = vi.hoisted(() => ({ token: "tok-1" as string | null }));

vi.mock("./credentials", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./credentials")>();
  const { internalAction } = await import("./_generated/server");
  const { v } = await import("convex/values");
  return {
    ...actual,
    getSiteTokenForUser: internalAction({
      args: { site: v.string(), userId: v.string() },
      returns: v.any(),
      handler: async () => (creds.token === null ? null : { token: creds.token }),
    }),
    refreshSiteTokenForUser: internalAction({
      args: { site: v.string(), userId: v.string() },
      returns: v.any(),
      handler: async () => ({ refreshed: false }),
    }),
  };
});
await import("./credentials");

const OWNER = "collector_notice_001";
const EBAY_USER = "ma8vp1jySJC";
const ORDER_ID = "27-12345-67890";
const NOW = 1_700_000_000_000;
const BROWSER = "http://localhost:9999";
const PATH = "/webhooks/ebay/order-confirmation";
const TOKEN = "order-notice-token-0123456789-0123456789";
const DESTINATION = "dest-1";
const SITE_URL = "https://nb-test.convex.site";
const SUBSCRIPTION_PATH = "/commerce/notification/v1/subscription";

type Call = { host: "browser" | "ebay"; method: string; path: string; search: string; json: any };

let calls: Call[];
let events: string[];
let verifyAnswer: () => Response;
let connectAnswer: () => Response;
/** When NB read eBay's orders (the sales poll). */
let orderReads: number[];
/** What eBay answers; null = the default for that call. */
let ebay: {
  list: (search: URLSearchParams) => Response;
  create: (topic: string) => Response;
  enable: () => Response;
  remove: () => Response;
};

const json = (body: unknown, status = 200) => Response.json(body, { status });
const subscription = (over: Record<string, unknown> = {}) => ({
  subscriptionId: "sub-1",
  topicId: "ORDER_CONFIRMATION",
  destinationId: DESTINATION,
  status: "ENABLED",
  ...over,
});
const refusal = (status: number, errorId?: number) => json(errorId === undefined ? {} : { errors: [{ errorId }] }, status);

async function fakeFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const u = new URL(String(url));
  const method = init?.method ?? "GET";
  const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
  if (u.origin === BROWSER) {
    if (u.pathname === "/health") {
      return json({ status: "ok", environment: "test", contractVersion: 4, bscTarget: "fake", ebayFake: true });
    }
    calls.push({ host: "browser", method, path: u.pathname, search: u.search, json: body });
    if (u.pathname === "/webhooks/ebay/verify") return verifyAnswer();
    if (u.pathname === "/oauth/ebay/connect") return connectAnswer();
    if (method === "GET" && u.pathname.endsWith("/token")) return json({ token: "tok-1", expiresAt: Date.now() + 3_600_000 });
    if (method === "DELETE") {
      events.push("forget-session");
      return new Response(null, { status: 204 });
    }
    throw new Error(`unexpected browser call ${method} ${u.pathname}`);
  }
  calls.push({ host: "ebay", method, path: u.pathname, search: u.search, json: body });
  if (u.pathname === SUBSCRIPTION_PATH && method === "GET") {
    events.push("list-subscriptions");
    return ebay.list(u.searchParams);
  }
  if (u.pathname === SUBSCRIPTION_PATH && method === "POST") return ebay.create(body.topicId);
  if (u.pathname === "/sell/fulfillment/v1/order" && method === "GET") {
    orderReads.push(Date.now());
    return json({ total: 0, orders: [] });
  }
  if (u.pathname.startsWith(`${SUBSCRIPTION_PATH}/`) && u.pathname.endsWith("/enable")) return ebay.enable();
  if (u.pathname.startsWith(`${SUBSCRIPTION_PATH}/`) && method === "DELETE") {
    events.push(`delete-subscription:${u.pathname.split("/").pop()}`);
    return ebay.remove();
  }
  if (u.pathname.endsWith("/withdraw")) {
    events.push("withdraw");
    return json({});
  }
  throw new Error(`unexpected eBay call ${method} ${u.pathname}`);
}

let lines: string[];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  calls = [];
  events = [];
  lines = [];
  creds.token = "tok-1";
  verifyAnswer = () => json({ valid: true });
  connectAnswer = () => json({ username: "slabking", ebayUserId: EBAY_USER, environment: "sandbox", expiresAt: 1 });
  orderReads = [];
  vi.stubEnv("EBAY_SHIPPED_NOTICES", "");
  ebay = {
    list: () => json({ total: 0 }),
    create: () => new Response(null, { status: 201, headers: { location: `${SUBSCRIPTION_PATH}/sub-1` } }),
    enable: () => new Response(null, { status: 204 }),
    remove: () => new Response(null, { status: 204 }),
  };
  process.env.NEONBINDER_BROWSER_URL = BROWSER;
  __resetContractCache();
  vi.stubEnv("EBAY_CLIENT_ID", "cid");
  vi.stubEnv("EBAY_RU_NAME", "ru");
  vi.stubEnv("EBAY_ENVIRONMENT", "sandbox");
  vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "");
  vi.stubEnv("TESTING_RESET_SECRET", "");
  vi.stubEnv("CONVEX_SITE_URL", SITE_URL);
  vi.stubEnv("EBAY_ORDER_NOTICE_VERIFICATION_TOKEN", TOKEN);
  vi.stubEnv("EBAY_ORDER_NOTICE_DESTINATION_ID", DESTINATION);
  vi.stubGlobal("fetch", fakeFetch);
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    });
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
  delete process.env.NEONBINDER_BROWSER_URL;
});

function newTest() {
  const t = convexTest(schema, modules);
  rateLimiterTest.register(t, "rateLimiter");
  return t;
}
type T = ReturnType<typeof newTest>;

/** A connected, listing seller (what `requestEbayNudge` polls for). */
async function seedSeller(
  t: T,
  opts: { owner?: string; ebayUserId?: string; listing?: boolean; credential?: Record<string, unknown> | null } = {},
) {
  const owner = opts.owner ?? OWNER;
  const ebayUserId = opts.ebayUserId ?? EBAY_USER;
  await t.run(async (ctx) => {
    await ctx.db.insert("userProfiles", {
      userId: owner,
      marketplaceAccountIds: { ebayUserId },
      siteCredentials:
        opts.credential === null ? [] : [{ site: "ebay", hasCredentials: true, ...(opts.credential ?? {}) }],
    } as never);
    if (opts.listing !== false) {
      await ctx.db.insert("marketplaceListingStates", {
        ownerId: owner,
        platform: "ebay",
        listingStartedAt: NOW,
        platformAccountId: ebayUserId,
        lastUpdated: NOW,
      });
    }
  });
}

function notice(opts: { userId?: unknown; topic?: string; lines?: number } = {}): string {
  return JSON.stringify({
    metadata: { topic: opts.topic ?? "ORDER_CONFIRMATION", schemaVersion: "1.0", deprecated: false },
    notification: {
      notificationId: "49feeaeb-4982-42d9-a377-9645b8479411_33f7e043",
      eventDate: "2026-12-29T12:00:00.000Z",
      publishDate: "2026-12-29T12:00:01.000Z",
      publishAttemptCount: 1,
      data: {
        user: { userId: "userId" in opts ? opts.userId : EBAY_USER, username: "slabking" },
        order: {
          orderId: ORDER_ID,
          orderLineItems: Array.from({ length: opts.lines ?? 1 }, (_, i) => ({
            // About 110 characters a card, as a real line is.
            orderLineItemId: `10000000${String(i).padStart(6, "0")}`.padEnd(44, "0"),
            listingId: `4000000${String(i).padStart(7, "0")}`,
            quantity: 1,
          })),
        },
      },
    },
  });
}

const post = (t: T, body: string = notice(), signature: string | null = "sig") =>
  t.fetch(PATH, {
    method: "POST",
    body,
    headers: {
      "content-type": "application/json",
      ...(signature === null ? {} : { "x-ebay-signature": signature }),
    },
  });

const verifyCalls = () => calls.filter((c) => c.path === "/webhooks/ebay/verify");
const ebayCalls = () => calls.filter((c) => c.host === "ebay");
const scheduled = (t: T, name: string) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter((f) => f.name.includes(name)),
  );
const nudges = async (t: T) => (await scheduled(t, "runEbayNudge")).length;
const outcomes = (msg: string) =>
  lines.flatMap((line) => {
    try {
      const parsed = JSON.parse(line) as { msg?: string; outcome?: string };
      return parsed.msg === msg ? [parsed.outcome] : [];
    } catch {
      return [];
    }
  });

// ── The challenge ──────────────────────────────────────────────────────────

describe("GET: eBay's endpoint challenge", () => {
  const expected = (code: string, token: string) =>
    createHash("sha256").update(code + token + `${SITE_URL}${PATH}`).digest("hex");

  test("answers with the hash of code, token and this route's URL", async () => {
    const t = newTest();
    const res = await t.fetch(`${PATH}?challenge_code=abc`, { method: "GET" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ challengeResponse: expected("abc", TOKEN) });
  });

  test("is 503 without a token and 400 without a challenge code", async () => {
    const t = newTest();
    expect((await t.fetch(PATH, { method: "GET" })).status).toBe(400);
    vi.stubEnv("EBAY_ORDER_NOTICE_VERIFICATION_TOKEN", "");
    expect((await t.fetch(`${PATH}?challenge_code=abc`, { method: "GET" })).status).toBe(503);
  });

  test("needs no destination id (eBay challenges while the destination is being made)", async () => {
    const t = newTest();
    vi.stubEnv("EBAY_ORDER_NOTICE_DESTINATION_ID", "");
    expect((await t.fetch(`${PATH}?challenge_code=abc`, { method: "GET" })).status).toBe(200);
  });
});

describe("the fake-mode constants", () => {
  function armFake() {
    vi.stubEnv("EBAY_ENVIRONMENT", "fake");
    vi.stubEnv("TESTING_RESET_SECRET", "armed");
    vi.stubEnv("NEONBINDER_BSC_API_BASE", "https://neonbinder-fake-bsc-0000-uc.a.run.app");
    vi.stubEnv("NEONBINDER_FAKE_BSC_KEY", "caller-key");
    vi.stubEnv("CONVEX_CLOUD_URL", "https://happy-otter-123.convex.cloud");
  }

  test("apply in fake mode, whatever env holds", async () => {
    armFake();
    expect(ebayOrderNoticeToken()).toBe(FAKE_EBAY_ORDER_NOTICE_VERIFICATION_TOKEN);
    expect(ebayOrderNoticeDestinationId()).toBe(FAKE_EBAY_ORDER_NOTICE_DESTINATION_ID);
    expect(FAKE_EBAY_ORDER_NOTICE_VERIFICATION_TOKEN).toMatch(/^[A-Za-z0-9_-]{32,80}$/);
  });

  test.each(["sandbox", "production", "", "nonsense"])("never apply when EBAY_ENVIRONMENT is %j", (environment) => {
    armFake();
    vi.stubEnv("EBAY_ENVIRONMENT", environment);
    vi.stubEnv("EBAY_ORDER_NOTICE_VERIFICATION_TOKEN", "");
    vi.stubEnv("EBAY_ORDER_NOTICE_DESTINATION_ID", "");
    expect(ebayOrderNoticeToken()).toBeNull();
    expect(ebayOrderNoticeDestinationId()).toBeNull();
  });

  test("never apply to a fake request that is not on a test deployment", () => {
    armFake();
    vi.stubEnv("TESTING_RESET_SECRET", "");
    vi.stubEnv("EBAY_ORDER_NOTICE_VERIFICATION_TOKEN", "");
    vi.stubEnv("EBAY_ORDER_NOTICE_DESTINATION_ID", "");
    expect(ebayOrderNoticeToken()).toBeNull();
    expect(ebayOrderNoticeDestinationId()).toBeNull();
  });

  test("the order endpoint asks the verifier for the fake key; account deletion never does", async () => {
    const t = newTest();
    armFake();
    await seedSeller(t);
    expect((await post(t)).status).toBe(200);
    expect(verifyCalls()[0].json).toEqual({ signatureHeader: "sig", body: notice(), fake: true });

    vi.stubEnv("EBAY_DELETION_VERIFICATION_TOKEN", TOKEN);
    const deletion = JSON.stringify({
      metadata: { topic: "MARKETPLACE_ACCOUNT_DELETION" },
      notification: { data: { userId: EBAY_USER } },
    });
    verifyAnswer = () => json({ valid: false });
    const res = await t.fetch("/webhooks/ebay/account-deletion", {
      method: "POST",
      body: deletion,
      headers: { "x-ebay-signature": "sig" },
    });
    expect(res.status).toBe(412);
    expect(verifyCalls()[1].json).toEqual({ signatureHeader: "sig", body: deletion });
  });

  test("outside fake mode no `fake` field is sent at all, even when asked", async () => {
    const t = newTest();
    await seedSeller(t);
    expect((await post(t)).status).toBe(200);
    await t.action(internal.credentials.verifyEbayNotification, { signatureHeader: "s", body: "b", allowFake: true });
    expect(verifyCalls().map((c) => Object.keys(c.json).sort())).toEqual([
      ["body", "signatureHeader"],
      ["body", "signatureHeader"],
    ]);
  });
});

// ── The notice, check by check ─────────────────────────────────────────────

describe("POST: the checks, in order", () => {
  test("over 64 KB is 413, before anything is read of NB", async () => {
    const t = newTest();
    await seedSeller(t);
    expect((await post(t, "x".repeat(64 * 1024 + 1))).status).toBe(413);
    expect(calls).toEqual([]);
  });

  test.each([
    ["not JSON", "nope"],
    ["another topic", notice({ topic: "MARKETPLACE_ACCOUNT_DELETION" })],
    ["no user id", notice({ userId: undefined })],
    ["a user id that is not one", notice({ userId: "a b/c" })],
    ["a user id that is not a string", notice({ userId: 12 })],
  ])("%s is 200 and dropped", async (_label, body) => {
    const t = newTest();
    await seedSeller(t);
    expect((await post(t, body)).status).toBe(200);
    expect(calls).toEqual([]);
    expect(await nudges(t)).toBe(0);
  });

  test("eBay paused is 200 and dropped, even for a known seller", async () => {
    const t = newTest();
    await seedSeller(t);
    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "ebay");
    expect((await post(t)).status).toBe(200);
    expect(calls).toEqual([]);
    expect(outcomes("ebay_order_notice")).toEqual(["paused"]);
  });

  test("a seller no profile holds is 200, even when a listing state still names the account", async () => {
    const t = newTest();
    await t.run(async (ctx) => {
      await ctx.db.insert("marketplaceListingStates", {
        ownerId: OWNER,
        platform: "ebay",
        listingStartedAt: NOW,
        platformAccountId: EBAY_USER,
        lastUpdated: NOW,
      });
    });
    expect((await post(t)).status).toBe(200);
    expect(calls).toEqual([]);
    expect(outcomes("ebay_order_notice")).toEqual(["no_owner"]);
  });

  test("a check already pending is 200 with no verify and no rate-limit spend", async () => {
    const t = newTest();
    await seedSeller(t);
    expect((await post(t)).status).toBe(200);
    for (let i = 0; i < ORDER_NOTICES_PER_SELLER_PER_MINUTE * 2; i += 1) expect((await post(t)).status).toBe(200);
    expect(verifyCalls()).toHaveLength(1);
    expect(outcomes("ebay_order_notice").slice(1)).toEqual(
      Array.from({ length: ORDER_NOTICES_PER_SELLER_PER_MINUTE * 2 }, () => "pending"),
    );
    expect(await nudges(t)).toBe(1);
  });

  test("not configured is 503: no token", async () => {
    const t = newTest();
    await seedSeller(t);
    vi.stubEnv("EBAY_ORDER_NOTICE_VERIFICATION_TOKEN", "");
    expect((await post(t)).status).toBe(503);
    expect(verifyCalls()).toEqual([]);
  });

  test("not configured is 503: eBay not wired", async () => {
    const t = newTest();
    await seedSeller(t);
    vi.stubEnv("EBAY_CLIENT_ID", "");
    expect((await post(t)).status).toBe(503);
    expect(verifyCalls()).toEqual([]);
  });

  test("a missing or oversized signature header is 412, whatever the body size", async () => {
    const t = newTest();
    await seedSeller(t);
    expect((await post(t, notice(), null)).status).toBe(412);
    expect((await post(t, notice(), "s".repeat(4097))).status).toBe(412);
    expect((await post(t, notice({ lines: 120 }), null)).status).toBe(412);
    expect(verifyCalls()).toEqual([]);
    expect(await nudges(t)).toBe(0);
  });

  test("a 40-card order verifies and nudges", async () => {
    const t = newTest();
    await seedSeller(t);
    const body = notice({ lines: 40 });
    expect(body.length).toBeGreaterThan(4096);
    expect((await post(t, body, "s".repeat(400))).status).toBe(200);
    expect(verifyCalls()).toHaveLength(1);
    expect(verifyCalls()[0].json.body).toBe(body);
    expect(await nudges(t)).toBe(1);
  });

  test("a verify request over the size limit is 200 too_long: no verify, no nudge", async () => {
    const t = newTest();
    await seedSeller(t);
    const body = notice({ lines: 90 });
    expect(JSON.stringify({ signatureHeader: "sig", body }).length).toBeGreaterThan(MAX_ORDER_VERIFY_REQUEST_BYTES);
    expect((await post(t, body)).status).toBe(200);
    expect(verifyCalls()).toEqual([]);
    expect(await nudges(t)).toBe(0);
    expect(outcomes("ebay_order_notice")).toEqual(["too_long"]);
  });

  test("a notice longer than the verifier reads is too_long even when the request fits", async () => {
    const t = newTest();
    await seedSeller(t);
    const pad = (n: number) => JSON.stringify({ ...JSON.parse(notice()), pad: "x".repeat(n) });
    const atLimit = pad(8192 - pad(0).length);
    expect(atLimit.length).toBe(8192);
    const over = `${atLimit} `;
    expect(JSON.stringify({ signatureHeader: "sig", body: over }).length).toBeLessThan(MAX_ORDER_VERIFY_REQUEST_BYTES);
    expect((await post(t, over)).status).toBe(200);
    expect(verifyCalls()).toEqual([]);
    expect((await post(t, atLimit)).status).toBe(200);
    expect(verifyCalls()).toHaveLength(1);
    expect(outcomes("ebay_order_notice")).toEqual(["too_long", "accepted"]);
  });

  test("the size limit is the encoded request's bytes, exactly", async () => {
    const t = newTest();
    await seedSeller(t);
    verifyAnswer = () => json({ valid: false });
    const base = JSON.parse(notice()) as { notification: { pad?: string } };
    const encodedLength = (pad: number) => {
      // Quotes grow when encoded, so the request's bytes run out before the notice's own length limit.
      base.notification.pad = '"'.repeat(1500) + "a".repeat(pad);
      return JSON.stringify({ signatureHeader: "sig", body: JSON.stringify(base) }).length;
    };
    const fits = MAX_ORDER_VERIFY_REQUEST_BYTES - encodedLength(0);
    encodedLength(fits);
    expect((await post(t, JSON.stringify(base))).status).toBe(412);
    encodedLength(fits + 1);
    expect((await post(t, JSON.stringify(base))).status).toBe(200);
    expect(verifyCalls()).toHaveLength(1);
  });

  test.each([
    ["invalid", () => json({ valid: false }), 412],
    ["unavailable", () => json({ error_class: "ebay_unavailable" }, 502), 500],
    ["verification not configured", () => json({ error_class: "ebay_not_configured" }, 503), 503],
  ])("a verifier answer of %s is refused and nothing is nudged", async (_label, answer, status) => {
    const t = newTest();
    await seedSeller(t);
    verifyAnswer = answer;
    expect((await post(t)).status).toBe(status);
    expect(await nudges(t)).toBe(0);
  });

  test("a verified notice asks for the seller's poll, and stores nothing from the notice", async () => {
    const t = newTest();
    await seedSeller(t);
    expect((await post(t)).status).toBe(200);
    expect(await nudges(t)).toBe(1);
    const rows = await t.run(async (ctx) => ({
      sales: await ctx.db.query("marketplaceSales").collect(),
      state: await ctx.db.query("marketplaceListingStates").first(),
    }));
    expect(rows.sales).toEqual([]);
    expect(rows.state?.pollNudgeAt).toBe(NOW + 5_000);
    expect(JSON.stringify(rows.state)).not.toContain(ORDER_ID);
  });

  test("a verified notice for a seller NB is not polling is still 200", async () => {
    const t = newTest();
    await seedSeller(t, { listing: false });
    expect((await post(t)).status).toBe(200);
    expect(await nudges(t)).toBe(0);
  });

  test("every NB owner on the account is nudged", async () => {
    const t = newTest();
    await seedSeller(t);
    await seedSeller(t, { owner: "collector_notice_002" });
    expect((await post(t)).status).toBe(200);
    expect(verifyCalls()).toHaveLength(1);
    expect(await nudges(t)).toBe(2);
  });
});

test("two owners on one account with only the first pending: verified, and the second is nudged", async () => {
  const t = newTest();
  await seedSeller(t);
  await seedSeller(t, { owner: "collector_notice_002" });
  expect(await t.mutation(internal.listingSales.requestEbayNudge, { ownerId: OWNER })).toBe("scheduled");
  expect((await post(t)).status).toBe(200);
  expect(verifyCalls()).toHaveLength(1);
  const jobs = await scheduled(t, "runEbayNudge");
  expect(jobs.map((j) => (j.args[0] as { ownerId: string }).ownerId)).toEqual([OWNER, "collector_notice_002"]);
});

describe("rate limits", () => {
  test(`a seller's notices past ${ORDER_NOTICES_PER_SELLER_PER_MINUTE} a minute are dropped with a 200`, async () => {
    const t = newTest();
    await seedSeller(t);
    verifyAnswer = () => json({ valid: false });
    for (let i = 0; i < ORDER_NOTICES_PER_SELLER_PER_MINUTE; i += 1) expect((await post(t)).status).toBe(412);
    expect((await post(t)).status).toBe(200);
    expect(verifyCalls()).toHaveLength(ORDER_NOTICES_PER_SELLER_PER_MINUTE);
    expect(outcomes("ebay_order_notice").at(-1)).toBe("rate_limited");
  });

  test(`past ${ORDER_NOTICES_PER_MINUTE} a minute overall, another seller's notice is dropped`, async () => {
    const t = newTest();
    const sellers = Math.ceil(ORDER_NOTICES_PER_MINUTE / ORDER_NOTICES_PER_SELLER_PER_MINUTE) + 1;
    for (let s = 0; s < sellers; s += 1) await seedSeller(t, { owner: `owner-${s}`, ebayUserId: `EB-${s}` });
    verifyAnswer = () => json({ valid: false });
    for (let i = 0; i < ORDER_NOTICES_PER_MINUTE; i += 1) {
      const s = Math.floor(i / ORDER_NOTICES_PER_SELLER_PER_MINUTE);
      expect((await post(t, notice({ userId: `EB-${s}` }))).status).toBe(412);
    }
    expect((await post(t, notice({ userId: `EB-${sellers - 1}` }))).status).toBe(200);
    expect(verifyCalls()).toHaveLength(ORDER_NOTICES_PER_MINUTE);
    expect(outcomes("ebay_order_notice").at(-1)).toBe("rate_limited");
  });

  test("a seller over their own limit does not spend the overall one", async () => {
    const t = newTest();
    await seedSeller(t, { owner: "owner-a", ebayUserId: "EB-A" });
    await seedSeller(t, { owner: "owner-b", ebayUserId: "EB-B" });
    verifyAnswer = () => json({ valid: false });
    for (let i = 0; i < 30; i += 1) await post(t, notice({ userId: "EB-A" }));
    expect(verifyCalls()).toHaveLength(ORDER_NOTICES_PER_SELLER_PER_MINUTE);
    expect((await post(t, notice({ userId: "EB-B" }))).status).toBe(412);
    expect(verifyCalls()).toHaveLength(ORDER_NOTICES_PER_SELLER_PER_MINUTE + 1);
  });
});

test("30 notices for one order at once ask for one poll", async () => {
  const t = newTest();
  await seedSeller(t);
  const answers = await Promise.all(Array.from({ length: 30 }, () => post(t)));
  expect(answers.map((r) => r.status)).toEqual(Array.from({ length: 30 }, () => 200));
  expect(await nudges(t)).toBe(1);
});

test("no log line carries a seller, order, notice or owner id", async () => {
  const t = newTest();
  await seedSeller(t);
  verifyAnswer = () => json({ valid: false });
  await post(t);
  verifyAnswer = () => json({ error_class: "ebay_unavailable" }, 502);
  await post(t);
  verifyAnswer = () => json({ valid: true });
  await post(t);
  await post(t);
  await post(t, notice({ userId: "stranger-1" }));
  await post(t, notice({ lines: 90 }), null);
  await t.action(internal.ebayOrderNotices.ensureOrderNotices, { ownerId: OWNER });
  expect(lines.length).toBeGreaterThan(5);
  for (const line of lines) {
    for (const id of [EBAY_USER, "stranger-1", OWNER, ORDER_ID, "49feeaeb", "slabking", DESTINATION, "tok-1"]) {
      expect(line).not.toContain(id);
    }
  }
});

// ── Subscriptions ──────────────────────────────────────────────────────────

describe("ensureOrderNotices", () => {
  const ensure = (t: T) => t.action(internal.ebayOrderNotices.ensureOrderNotices, { ownerId: OWNER });
  const writes = () => ebayCalls().filter((c) => c.method !== "GET");

  test("creates the subscription when there is none (201)", async () => {
    const t = newTest();
    expect(await ensure(t)).toBe("subscribed");
    expect(writes()).toHaveLength(1);
    expect(writes()[0]).toMatchObject({
      method: "POST",
      path: SUBSCRIPTION_PATH,
      json: {
        topicId: "ORDER_CONFIRMATION",
        destinationId: DESTINATION,
        status: "ENABLED",
        payload: { deliveryProtocol: "HTTPS", format: "JSON", schemaVersion: "1.0" },
      },
    });
  });

  test("an enabled one is left alone", async () => {
    const t = newTest();
    ebay.list = () => json({ subscriptions: [subscription()] });
    expect(await ensure(t)).toBe("already");
    expect(writes()).toEqual([]);
  });

  test("a disabled one is enabled", async () => {
    const t = newTest();
    ebay.list = () => json({ subscriptions: [subscription({ status: "DISABLED" })] });
    expect(await ensure(t)).toBe("enabled");
    expect(writes().map((c) => c.path)).toEqual([`${SUBSCRIPTION_PATH}/sub-1/enable`]);
  });

  test("follows the next page to find it", async () => {
    const t = newTest();
    ebay.list = (search) =>
      search.get("continuation_token") === "t2"
        ? json({ subscriptions: [subscription()] })
        : json({
            subscriptions: [subscription({ subscriptionId: "other", topicId: "SOMETHING_ELSE" })],
            next: `https://api.sandbox.ebay.com${SUBSCRIPTION_PATH}?limit=100&continuation_token=t2`,
          });
    expect(await ensure(t)).toBe("already");
    expect(ebayCalls()).toHaveLength(2);
  });

  test.each([
    ["195012 (it already exists)", () => refusal(409, 195012), "already"],
    ["403 with 195011", () => refusal(403, 195011), "needs_consent"],
    ["a bare 403", () => refusal(403), "needs_consent"],
    ["195011 on another status", () => refusal(400, 195011), "needs_consent"],
    ["195015 (destination not enabled)", () => refusal(409, 195015), "destination_disabled"],
    ["a 500", () => refusal(500, 195000), "failed"],
  ])("a create answered %s reads as %s", async (_label, answer, outcome) => {
    const t = newTest();
    ebay.create = answer;
    expect(await ensure(t)).toBe(outcome);
  });

  test("a disabled destination is logged as an error", async () => {
    const t = newTest();
    const error = vi.spyOn(console, "error");
    ebay.create = () => refusal(409, 195015);
    await ensure(t);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("destination_disabled"));
  });

  test.each([
    ["409 with 195015", () => refusal(409, 195015), "destination_disabled"],
    ["403", () => refusal(403), "needs_consent"],
    ["500", () => refusal(500), "failed"],
  ])("enabling a disabled one answered %s reads as %s", async (_label, answer, outcome) => {
    const t = newTest();
    const error = vi.spyOn(console, "error");
    ebay.list = () => json({ subscriptions: [subscription({ status: "DISABLED" })] });
    ebay.enable = answer;
    expect(await ensure(t)).toBe(outcome);
    if (outcome === "destination_disabled") {
      expect(error).toHaveBeenCalledWith(expect.stringContaining("destination_disabled"));
    } else {
      expect(error).not.toHaveBeenCalled();
    }
  });

  test.each(["ENABLED", "DISABLED"])(
    "a %s one naming another destination is deleted and created for ours",
    async (status) => {
      const t = newTest();
      ebay.list = () => json({ subscriptions: [subscription({ status, destinationId: "dest-other" })] });
      expect(await ensure(t)).toBe("subscribed");
      expect(writes().map((c) => [c.method, c.path])).toEqual([
        ["DELETE", `${SUBSCRIPTION_PATH}/sub-1`],
        ["POST", SUBSCRIPTION_PATH],
      ]);
      expect(writes()[1].json.destinationId).toBe(DESTINATION);
    },
  );

  test.each([
    ["403", () => refusal(403), "needs_consent"],
    ["500", () => refusal(500), "failed"],
  ])("a delete of one pointing elsewhere answered %s creates nothing", async (_label, answer, outcome) => {
    const t = newTest();
    ebay.list = () => json({ subscriptions: [subscription({ destinationId: "dest-other" })] });
    ebay.remove = answer;
    expect(await ensure(t)).toBe(outcome);
    expect(writes().map((c) => c.method)).toEqual(["DELETE"]);
  });

  test("one with no destination id is taken as ours", async () => {
    const t = newTest();
    ebay.list = () => json({ subscriptions: [subscription({ destinationId: undefined })] });
    expect(await ensure(t)).toBe("already");
    expect(writes()).toEqual([]);
  });

  test("a refused list creates nothing", async () => {
    const t = newTest();
    ebay.list = () => refusal(403, 195011);
    expect(await ensure(t)).toBe("needs_consent");
    expect(writes()).toEqual([]);
  });

  test("without a destination id nothing is asked of eBay", async () => {
    const t = newTest();
    vi.stubEnv("EBAY_ORDER_NOTICE_DESTINATION_ID", "");
    expect(await ensure(t)).toBe("not_configured");
    expect(calls).toEqual([]);
  });

  test("no token, or eBay paused, asks nothing", async () => {
    const t = newTest();
    creds.token = null;
    expect(await ensure(t)).toBe("no_session");
    creds.token = "tok-1";
    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "ebay");
    expect(await ensure(t)).toBe("no_session");
    expect(ebayCalls()).toEqual([]);
  });
});

// ── Connect and Disconnect ─────────────────────────────────────────────────

describe("Connect", () => {
  const ME = { subject: OWNER, issuer: "https://clerk.test" };

  async function connect(t: T) {
    const me = t.withIdentity(ME);
    const begun = await me.mutation(api.ebayConnect.beginConnect, {});
    const state = new URL((begun as { authorizeUrl: string }).authorizeUrl).searchParams.get("state") as string;
    return await me.action(api.ebayConnect.completeConnect, { code: "c", state });
  }

  test("schedules the subscribe and returns without waiting on eBay, even when subscribing then fails", async () => {
    const t = newTest();
    ebay.create = () => refusal(500);
    expect(await connect(t)).toEqual({ ok: true, ebayUsername: "slabking" });
    expect(ebayCalls()).toEqual([]);
    const jobs = await scheduled(t, "ensureOrderNotices");
    expect(jobs).toHaveLength(1);
    expect(jobs[0].args[0]).toEqual({ ownerId: OWNER });
    expect(await t.action(internal.ebayOrderNotices.ensureOrderNotices, { ownerId: OWNER })).toBe("failed");
  });

  test("schedules nothing without a destination id", async () => {
    const t = newTest();
    vi.stubEnv("EBAY_ORDER_NOTICE_DESTINATION_ID", "");
    expect((await connect(t)).ok).toBe(true);
    expect(await scheduled(t, "ensureOrderNotices")).toEqual([]);
  });
});

describe("Disconnect", () => {
  const disconnect = (t: T) => t.action(internal.credentials.disconnectEbayAndWithdraw, { userId: OWNER });

  async function withLiveListing(t: T) {
    await seedSeller(t);
    await t.run(async (ctx) => {
      const sel = await ctx.db.insert("selectorOptions", { level: "sport", value: "x", platformData: {}, isCustom: false, children: [], lastUpdated: NOW } as never);
      const card = await ctx.db.insert("cardChecklist", {
        selectorOptionId: sel, cardNumber: "1", cardName: "P", listingTitle: "t", sportId: sel, platformData: {}, isCustom: false, sortOrder: 0, lastUpdated: NOW,
      } as never);
      await ctx.db.insert("marketplaceListingLinks", { ownerId: OWNER, platform: "ebay", cardId: card, conditionCode: "NM", sku: "S", status: "live", offerId: "O1", listingId: "L1", lastUpdated: NOW });
    });
  }

  test("drops the subscription after the withdrawals and before the session goes", async () => {
    const t = newTest();
    await withLiveListing(t);
    ebay.list = () => json({ subscriptions: [subscription(), subscription({ subscriptionId: "keep", topicId: "OTHER" })] });
    expect(await disconnect(t)).toEqual({ ok: true, notEnded: 0 });
    expect(events).toEqual(["withdraw", "list-subscriptions", "delete-subscription:sub-1", "forget-session"]);
  });

  test.each([
    ["the delete fails", () => (ebay.remove = () => refusal(500))],
    ["the list fails", () => (ebay.list = () => refusal(500))],
    ["eBay is unreachable", () => (ebay.list = () => { throw new TypeError("down"); })],
  ])("still disconnects when %s", async (_label, arm) => {
    const t = newTest();
    await seedSeller(t);
    ebay.list = () => json({ subscriptions: [subscription()] });
    arm();
    expect(await disconnect(t)).toEqual({ ok: true, notEnded: 0 });
    expect(events).toContain("forget-session");
  });

  test("asks nothing about subscriptions without a destination id", async () => {
    const t = newTest();
    await seedSeller(t);
    vi.stubEnv("EBAY_ORDER_NOTICE_DESTINATION_ID", "");
    expect(await disconnect(t)).toEqual({ ok: true, notEnded: 0 });
    expect(events).toEqual(["forget-session"]);
  });

  test("makes no subscription call without a session", async () => {
    const t = newTest();
    await seedSeller(t);
    // The service holds no eBay session for this seller.
    vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
      if (new URL(String(url)).pathname.endsWith("/token")) return json({ error: "not found" }, 404);
      return fakeFetch(url, init);
    });
    expect(await disconnect(t)).toEqual({ ok: true, notEnded: 0 });
    expect(ebayCalls()).toEqual([]);
    expect(events).toEqual(["forget-session"]);
  });

  test.each([
    ["the list hangs", "list"],
    ["the list is slow and then the delete hangs", "delete"],
  ])("waits about 10 s at most on eBay when %s, and still forgets the session", async (_label, hangs) => {
    const t = newTest();
    await seedSeller(t);
    // `AbortSignal.timeout` on the faked clock.
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException("timed out", "TimeoutError")), ms);
      return controller.signal;
    });
    const hang = (signal: AbortSignal) =>
      new Promise<Response>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
      });
    vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
      const u = new URL(String(url));
      if (u.origin !== BROWSER && u.pathname.startsWith(SUBSCRIPTION_PATH)) {
        const method = init?.method ?? "GET";
        events.push(method);
        if (method === "GET" && hangs === "delete") {
          await new Promise((resolve) => setTimeout(resolve, 8_000));
          return json({ subscriptions: [subscription()] });
        }
        return hang(init!.signal as AbortSignal);
      }
      return fakeFetch(url, init);
    });

    let answer: unknown = null;
    const done = disconnect(t).then((r) => (answer = r));
    for (let i = 0; i < 1_000 && !events.includes("GET"); i += 1) await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(events).not.toContain("forget-session");
    await vi.advanceTimersByTimeAsync(1_000);
    await done;
    expect(answer).toEqual({ ok: true, notEnded: 0 });
    expect(events).toEqual(hangs === "delete" ? ["GET", "DELETE", "forget-session"] : ["GET", "forget-session"]);
  });

  test("account deletion makes no subscription call", async () => {
    const t = newTest();
    await seedSeller(t);
    await t.action(internal.ebayConnect.processAccountDeletion, { ebayUserId: EBAY_USER, attempt: 0 });
    expect(events).toEqual(["forget-session"]);
  });
});

// ── The daily pass ─────────────────────────────────────────────────────────

describe("ensureAllOrderNotices (the daily cron and the backfill)", () => {
  const run = (t: T) => t.mutation(internal.ebayOrderNotices.ensureAllOrderNotices, {});

  async function seedMix(t: T) {
    await seedSeller(t, { owner: "a", ebayUserId: "EB-A" });
    await seedSeller(t, { owner: "b", ebayUserId: "EB-B" });
    await seedSeller(t, { owner: "reauth", ebayUserId: "EB-C", credential: { needsReauth: true } });
    await seedSeller(t, { owner: "signed-out", ebayUserId: "EB-D", credential: null });
    await t.run(async (ctx) => {
      await ctx.db.insert("userProfiles", { userId: "never-ebay" });
    });
  }

  test("schedules one staggered check per connected seller, skipping those who must sign in again", async () => {
    const t = newTest();
    await seedMix(t);
    expect(await run(t)).toEqual({ scheduled: 2, isDone: true });
    const jobs = await scheduled(t, "ensureOrderNotices");
    expect(jobs.map((j) => j.args[0])).toEqual([{ ownerId: "a" }, { ownerId: "b" }]);
    expect(jobs.map((j) => j.scheduledTime)).toEqual([NOW, NOW + ORDER_NOTICE_STAGGER_MS]);
  });

  test("does nothing without a destination id", async () => {
    const t = newTest();
    await seedMix(t);
    vi.stubEnv("EBAY_ORDER_NOTICE_DESTINATION_ID", "");
    expect(await run(t)).toEqual({ scheduled: 0, isDone: true });
    expect(await scheduled(t, "ensureOrderNotices")).toEqual([]);
  });

  test("does nothing while eBay is paused", async () => {
    const t = newTest();
    await seedMix(t);
    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "ebay");
    expect(await run(t)).toEqual({ scheduled: 0, isDone: true });
    expect(await scheduled(t, "ensureOrderNotices")).toEqual([]);
  });

  test("does nothing when eBay isn't wired here", async () => {
    const t = newTest();
    await seedMix(t);
    vi.stubEnv("EBAY_CLIENT_ID", "");
    expect(await run(t)).toEqual({ scheduled: 0, isDone: true });
    expect(await scheduled(t, "ensureOrderNotices")).toEqual([]);
    expect(await scheduled(t, "ensureAllOrderNotices")).toEqual([]);
  });

  test("pages through every seller", async () => {
    const t = newTest();
    await t.run(async (ctx) => {
      for (let i = 0; i < ORDER_NOTICE_SELLERS_PER_PAGE + 1; i += 1) {
        await ctx.db.insert("userProfiles", {
          userId: `s-${i}`,
          marketplaceAccountIds: { ebayUserId: `EB-${String(i).padStart(4, "0")}` },
          siteCredentials: [{ site: "ebay", hasCredentials: true }],
        } as never);
      }
    });
    expect(await run(t)).toEqual({ scheduled: ORDER_NOTICE_SELLERS_PER_PAGE, isDone: false });
    const next = await scheduled(t, "ensureAllOrderNotices");
    expect(next).toHaveLength(1);
    expect(next[0].scheduledTime).toBe(NOW + ORDER_NOTICE_SELLERS_PER_PAGE * ORDER_NOTICE_STAGGER_MS);
    const cursor = (next[0].args[0] as { cursor: string }).cursor;
    expect(await t.mutation(internal.ebayOrderNotices.ensureAllOrderNotices, { cursor })).toEqual({
      scheduled: 1,
      isDone: true,
    });
  });
});

// ── Shipped notices (NEO-1124) ─────────────────────────────────────────────

const SHIPPED = "ITEM_MARKED_SHIPPED";
const SHIPPING_SCOPE = "https://api.ebay.com/oauth/api_scope/commerce.shipping";
const ME = { subject: OWNER, issuer: "https://clerk.test" };

const switchOn = () => vi.stubEnv("EBAY_SHIPPED_NOTICES", "on");

/** The shipped fields, over the defaults, under `data.itemMarkedShipped` as production sends them; `flat` puts them in `data`. */
function shippedNotice(
  over: Record<string, unknown> = { publicUserId: EBAY_USER },
  { flat = false }: { flat?: boolean } = {},
): string {
  const fields = {
    username: "slabking",
    orderId: ORDER_ID,
    lineItemId: "10000000000001",
    itemId: "400000000001",
    transactionId: "2000000000001",
    trackingNumber: "9400100000000000000000",
    carrier: "USPS",
    shippedDate: "2026-12-30T11:59:00.000Z",
    ...over,
  };
  return shippedData(flat ? fields : { itemMarkedShipped: fields });
}

/** A shipped notice around exactly this `data`. */
function shippedData(data: Record<string, unknown>): string {
  return JSON.stringify({
    metadata: { topic: SHIPPED, schemaVersion: "1.0", deprecated: false },
    notification: {
      notificationId: "7d1b0c1e-0000-4000-8000-000000000001",
      eventDate: "2026-12-30T12:00:00.000Z",
      data,
    },
  });
}

const settingsRow = (t: T) =>
  t.run(async (ctx) =>
    ctx.db
      .query("ebaySellerSettings")
      .withIndex("by_owner", (q) => q.eq("ownerId", OWNER))
      .unique(),
  );

async function stamp(t: T) {
  await t.run(async (ctx) => {
    await ctx.db.insert("ebaySellerSettings", { ownerId: OWNER, shippedConsent: NOW, lastUpdated: NOW });
  });
}

const status = (t: T) => t.withIdentity(ME).query(api.ebayConnect.connectionState, {});

async function begin(t: T) {
  const begun = await t.withIdentity(ME).mutation(api.ebayConnect.beginConnect, {});
  if (!("authorizeUrl" in begun)) return { refused: begun.error, state: "", scopes: [] as string[] };
  const params = new URL(begun.authorizeUrl).searchParams;
  return {
    refused: null,
    state: params.get("state") as string,
    scopes: (params.get("scope") as string).split(" "),
  };
}
const complete = (t: T, state: string) => t.withIdentity(ME).action(api.ebayConnect.completeConnect, { code: "c", state });
const connectCalls = () => calls.filter((c) => c.path === "/oauth/ebay/connect");
const credential = (t: T) =>
  t.run(async (ctx) => (await ctx.db.query("userProfiles").first())?.siteCredentials?.[0]);
const topicsCreated = () =>
  calls.filter((c) => c.path === SUBSCRIPTION_PATH && c.method === "POST").map((c) => c.json.topicId);
const topicOutcomes = () =>
  lines.flatMap((line) => {
    const parsed = JSON.parse(line) as { msg?: string; topic?: string; outcome?: string };
    return parsed.msg === "ebay_order_subscription" ? [`${parsed.topic}:${parsed.outcome}`] : [];
  });

describe("POST: the shipped notice", () => {
  test.each([
    ["wrapped in itemMarkedShipped", false],
    ["with its fields in data", true],
  ])("a verified one %s asks for the seller's poll, matched on publicUserId, and its log names the topic", async (_l, flat) => {
    switchOn();
    const t = newTest();
    await seedSeller(t);
    expect((await post(t, shippedNotice(undefined, { flat }))).status).toBe(200);
    expect(verifyCalls()).toHaveLength(1);
    expect(await nudges(t)).toBe(1);
    const logged = lines.filter((l) => l.includes('"ebay_order_notice"'));
    expect(JSON.parse(logged[0])).toMatchObject({ topic: SHIPPED, outcome: "accepted" });
    for (const line of lines) for (const id of [EBAY_USER, "slabking", ORDER_ID, "9400100"]) expect(line).not.toContain(id);
  });

  test("a username alone never matches", async () => {
    switchOn();
    const t = newTest();
    await seedSeller(t, { ebayUserId: "slabking" });
    expect((await post(t, shippedNotice({}))).status).toBe(200);
    expect((await post(t, shippedNotice({ publicUserId: "someone-else" }))).status).toBe(200);
    // The order shape's field is not read on a shipped notice either.
    expect((await post(t, shippedNotice({ user: { userId: "slabking" } }))).status).toBe(200);
    expect(calls).toEqual([]);
    expect(await nudges(t)).toBe(0);
    expect(outcomes("ebay_order_notice")).toEqual(["no_owner", "no_owner", "no_owner"]);
  });

  test("a purchase (another seller's id) is dropped before verification and spends no limit", async () => {
    switchOn();
    const t = newTest();
    await seedSeller(t);
    for (let i = 0; i < ORDER_NOTICES_PER_MINUTE * 2; i += 1) {
      expect((await post(t, shippedNotice({ publicUserId: "another-seller" }))).status).toBe(200);
    }
    expect(calls).toEqual([]);
    verifyAnswer = () => json({ valid: false });
    for (let i = 0; i < ORDER_NOTICES_PER_SELLER_PER_MINUTE; i += 1) {
      expect((await post(t, shippedNotice())).status).toBe(412);
    }
  });

  test("with the switch off it is dropped before any lookup; the order notice still works", async () => {
    const t = newTest();
    await seedSeller(t);
    expect((await post(t, shippedNotice())).status).toBe(200);
    expect((await post(t, shippedNotice({ publicUserId: "another-seller" }))).status).toBe(200);
    expect(calls).toEqual([]);
    expect(await nudges(t)).toBe(0);
    expect(outcomes("ebay_order_notice")).toEqual(["switched_off", "switched_off"]);
    expect((await post(t)).status).toBe(200);
    expect(await nudges(t)).toBe(1);
  });

  test("a bad signature is 412 and nothing is nudged", async () => {
    switchOn();
    const t = newTest();
    await seedSeller(t);
    verifyAnswer = () => json({ valid: false });
    expect((await post(t, shippedNotice())).status).toBe(412);
    expect(await nudges(t)).toBe(0);
  });

  // A packing session marks many orders at once: some poll must start after the last notice.
  test.each([0, 500, 2_000, 7_000])("50 notices %i ms apart end with a poll that starts after the last", async (gap) => {
    switchOn();
    const t = newTest();
    await seedSeller(t);
    let last = NOW;
    for (let i = 0; i < 50; i += 1) {
      last = Date.now();
      expect((await post(t, shippedNotice())).status).toBe(200);
      await vi.advanceTimersByTimeAsync(gap);
      await t.finishInProgressScheduledFunctions();
    }
    for (let i = 0; i < 40; i += 1) {
      await vi.advanceTimersByTimeAsync(5_000);
      await t.finishInProgressScheduledFunctions();
    }
    expect(orderReads.length).toBeGreaterThan(0);
    expect(Math.max(...orderReads)).toBeGreaterThan(last);
  });

  test("one dropped by the limit after the poll started is covered by the second look", async () => {
    switchOn();
    const t = newTest();
    await seedSeller(t);
    await post(t, shippedNotice());
    await vi.advanceTimersByTimeAsync(5_000);
    await t.finishInProgressScheduledFunctions();
    expect(orderReads).toHaveLength(1);
    // Spend the seller's bucket on notices that nudge nothing, then one more.
    verifyAnswer = () => json({ valid: false });
    for (let i = 0; i < ORDER_NOTICES_PER_SELLER_PER_MINUTE; i += 1) await post(t, shippedNotice());
    await vi.advanceTimersByTimeAsync(1);
    const last = Date.now();
    await post(t, shippedNotice());
    expect(outcomes("ebay_order_notice").at(-1)).toBe("rate_limited");
    await vi.advanceTimersByTimeAsync(60_000);
    await t.finishInProgressScheduledFunctions();
    expect(Math.max(...orderReads)).toBeGreaterThan(last);
  });
});

describe("POST: a refused notice says why, by shape only", () => {
  const noticeLines = () =>
    lines.filter((l) => l.includes('"ebay_order_notice"')).map((l) => JSON.parse(l) as Record<string, unknown>);
  const SECRETS = [EBAY_USER, "slabking", ORDER_ID, "9400100", "49feeaeb", "400000000001", OWNER];
  const noValues = () => {
    for (const line of lines) for (const value of SECRETS) expect(line).not.toContain(value);
  };
  const refusedShape = async (body: string) => {
    const t = newTest();
    await seedSeller(t);
    expect((await post(t, body)).status).toBe(200);
    expect(calls).toEqual([]);
    expect(await nudges(t)).toBe(0);
    noValues();
    const [line] = noticeLines();
    expect(line.outcome).toBe("not_an_order");
    return line;
  };

  test("bad_json has no shape", async () => {
    const line = await refusedShape(`{"${EBAY_USER}": slabking`);
    expect(line).toMatchObject({ reason: "bad_json" });
    expect(line).not.toHaveProperty("shape");
    expect(line).not.toHaveProperty("topic");
  });

  test.each([
    ["missing", {}, "missing"],
    ["null", { data: null }, "null"],
    ["a string", { data: ORDER_ID }, "string"],
    ["an array", { data: [ORDER_ID] }, "array"],
  ])("no_data: data %s", async (_label, notification, type) => {
    const line = await refusedShape(JSON.stringify({ metadata: { topic: SHIPPED }, notification }));
    expect(line).toMatchObject({ reason: "no_data", topic: SHIPPED, shape: { data: type, user: "missing" } });
  });

  test.each([
    ["ITEM_SOLD", "ITEM_SOLD"],
    ["item.sold", "other"],
    [`ORDER_${ORDER_ID}`, "other"],
    ["A".repeat(65), "other"],
    [12, "other"],
  ])("unknown_topic: %j is logged as %s", async (sent, logged) => {
    const line = await refusedShape(
      JSON.stringify({ metadata: { topic: sent }, notification: { data: { orderId: ORDER_ID } } }),
    );
    expect(line).toMatchObject({ reason: "unknown_topic", topic: logged, shape: { data: { orderId: "string" } } });
  });

  test("no_seller on an order notice gives every level's keys and types, null apart from missing", async () => {
    const line = await refusedShape(notice({ userId: null }));
    expect(line).toMatchObject({ reason: "no_seller", topic: "ORDER_CONFIRMATION" });
    expect(line.shape).toEqual({
      top: { metadata: "object", notification: "object" },
      metadata: { topic: "string", schemaVersion: "string", deprecated: "boolean" },
      notification: {
        notificationId: "string",
        eventDate: "string",
        publishDate: "string",
        publishAttemptCount: "number",
        data: "object",
      },
      data: { user: "object", order: "object" },
      itemMarkedShipped: "missing",
      user: { userId: "null", username: "string" },
    });
  });

  test("no_seller on a shipped notice with no usable order id either", async () => {
    switchOn();
    const line = await refusedShape(shippedNotice({ publicUserId: 12, orderId: `${ORDER_ID} x` }));
    expect(line).toMatchObject({
      reason: "no_seller",
      topic: SHIPPED,
      shape: {
        data: { itemMarkedShipped: "object" },
        itemMarkedShipped: { publicUserId: "number", orderId: "string" },
        user: "missing",
      },
    });
  });

  test("a wrapper with neither field is refused with its own keys and types", async () => {
    switchOn();
    const line = await refusedShape(shippedData({ itemMarkedShipped: { trackingNumber: "9400100000000000000000", lines: [ORDER_ID] } }));
    expect(line).toMatchObject({ reason: "no_seller", topic: SHIPPED });
    expect(line.shape).toMatchObject({
      data: { itemMarkedShipped: "object" },
      itemMarkedShipped: { trackingNumber: "string", lines: "array" },
    });
  });

  test("fields beside a wrapper object are not read", async () => {
    switchOn();
    const line = await refusedShape(shippedData({ itemMarkedShipped: {}, publicUserId: EBAY_USER, orderId: ORDER_ID }));
    expect(line).toMatchObject({ reason: "no_seller", shape: { itemMarkedShipped: {} } });
  });

  test.each([
    ["a string", ORDER_ID, "string"],
    ["an array", [{ publicUserId: EBAY_USER, orderId: ORDER_ID }], "array"],
    ["null", null, "null"],
  ])("a wrapper that is %s, with no flat fields, is refused with its type", async (_l, wrapper, type) => {
    switchOn();
    const line = await refusedShape(shippedData({ itemMarkedShipped: wrapper }));
    expect(line).toMatchObject({
      reason: "no_seller",
      topic: SHIPPED,
      shape: { data: { itemMarkedShipped: type }, itemMarkedShipped: type },
    });
  });

  test.each([
    ["a string", ORDER_ID],
    ["an array", [{ publicUserId: "another-seller" }]],
    ["null", null],
  ])("a wrapper that is %s leaves the flat fields beside it read", async (_l, wrapper) => {
    switchOn();
    const t = newTest();
    await seedSeller(t);
    expect((await post(t, shippedData({ itemMarkedShipped: wrapper, publicUserId: EBAY_USER }))).status).toBe(200);
    expect(await nudges(t)).toBe(1);
  });

  test("an order notice is not read through a shipped wrapper", async () => {
    const body = JSON.parse(notice({ userId: undefined }));
    body.notification.data.itemMarkedShipped = { publicUserId: EBAY_USER, user: { userId: EBAY_USER } };
    const line = await refusedShape(JSON.stringify(body));
    expect(line).toMatchObject({ reason: "no_seller", topic: "ORDER_CONFIRMATION" });
  });

  test("hostile key names are counted, not logged, and the line stays bounded", async () => {
    const data: Record<string, unknown> = {
      [EBAY_USER + " x"]: 1,
      [ORDER_ID]: 1,
      "a\nforged": 1,
      ["k".repeat(5_000)]: 1,
    };
    for (let i = 0; i < 500; i += 1) data[`field_${i}`] = "slabking";
    const body = JSON.stringify({ metadata: { topic: "x" }, notification: { data } }).replace(
      '"field_0"',
      '"__proto__":1,"field_0"',
    );
    const wrapped = `{"metadata":{"topic":"x"},"notification":{"data":{"itemMarkedShipped":${JSON.stringify(data)}}}}`;
    for (const [sent, level, count] of [[body, "data", 505], [wrapped, "itemMarkedShipped", 504]] as const) {
      lines.length = 0;
      const line = await refusedShape(sent);
      const shape = line.shape as Record<string, Record<string, unknown>>;
      expect(Object.keys(shape[level])).toHaveLength(SHAPE_MAX_KEYS + 1);
      expect(shape[level]["+unnamed"]).toBe(count - SHAPE_MAX_KEYS);
      for (const logged of lines) {
        expect(logged).not.toContain("forged");
        expect(logged).not.toContain("kkkk");
        expect(logged.length).toBeLessThan(2_000);
      }
    }
  });
});

describe("POST: a shipped notice with no usable publicUserId", () => {
  async function seedSale(t: T, over: { ownerId?: string; platform?: "ebay" | "bsc"; orderId?: string } = {}) {
    const orderId = over.orderId ?? ORDER_ID;
    await t.run(async (ctx) => {
      await ctx.db.insert("marketplaceSales", {
        ownerId: over.ownerId ?? OWNER,
        platform: over.platform ?? "ebay",
        orderId,
        orderNo: orderId,
        orderDate: NOW,
        status: "PAID",
        totals: {},
        items: [],
        firstSeenAt: NOW,
        lastUpdated: NOW,
      });
    });
  }
  const sales = (t: T) => t.run(async (ctx) => await ctx.db.query("marketplaceSales").collect());
  const noticeLine = () => JSON.parse(lines.filter((l) => l.includes('"ebay_order_notice"'))[0]);

  test.each([
    ["absent", undefined],
    ["null", null],
    ["not an id", "a b/c"],
    ["not a string", 12],
  ])("%s: the owner of the stored order is nudged, after verification, and nothing is written", async (_l, id) => {
    switchOn();
    const t = newTest();
    await seedSeller(t);
    await seedSeller(t, { owner: "collector_other_002", ebayUserId: "other-seller" });
    await seedSale(t);
    const before = await sales(t);
    expect((await post(t, shippedNotice({ publicUserId: id }))).status).toBe(200);
    expect(verifyCalls()).toHaveLength(1);
    const polls = await scheduled(t, "runEbayNudge");
    expect(polls.map((p) => p.args[0])).toEqual([expect.objectContaining({ ownerId: OWNER })]);
    expect(await sales(t)).toEqual(before);
    expect(noticeLine()).toMatchObject({
      outcome: "accepted",
      topic: SHIPPED,
      reason: "no_seller",
      shape: { data: { itemMarkedShipped: "object" }, itemMarkedShipped: { orderId: "string", carrier: "string" } },
    });
    for (const line of lines) for (const v of [EBAY_USER, "slabking", ORDER_ID, OWNER]) expect(line).not.toContain(v);
  });

  test("the flat shape is matched on its orderId too", async () => {
    switchOn();
    const t = newTest();
    await seedSeller(t);
    await seedSale(t);
    expect((await post(t, shippedNotice({}, { flat: true }))).status).toBe(200);
    expect(verifyCalls()).toHaveLength(1);
    expect(await nudges(t)).toBe(1);
    expect(noticeLine()).toMatchObject({ outcome: "accepted", reason: "no_seller", shape: { itemMarkedShipped: "missing" } });
  });

  test("an order NB does not hold, or holds only for another marketplace, is no_owner with no verify", async () => {
    switchOn();
    const t = newTest();
    await seedSeller(t);
    await seedSale(t, { platform: "bsc" });
    await seedSale(t, { orderId: "11-11111-11111" });
    expect((await post(t, shippedNotice({}))).status).toBe(200);
    expect(calls).toEqual([]);
    expect(await nudges(t)).toBe(0);
    expect(noticeLine()).toMatchObject({ outcome: "no_owner", reason: "no_seller" });
  });

  test("a buyer's notice (another seller's id) is not looked up by its order", async () => {
    switchOn();
    const t = newTest();
    await seedSeller(t);
    await seedSale(t);
    expect((await post(t, shippedNotice({ publicUserId: "another-seller" }))).status).toBe(200);
    expect(calls).toEqual([]);
    expect(await nudges(t)).toBe(0);
    expect(noticeLine()).toMatchObject({ outcome: "no_owner" });
    expect(noticeLine()).not.toHaveProperty("reason");
  });

  test("an invalid signature is 412 and nothing is nudged", async () => {
    switchOn();
    const t = newTest();
    await seedSeller(t);
    await seedSale(t);
    verifyAnswer = () => json({ valid: false });
    expect((await post(t, shippedNotice({}))).status).toBe(412);
    expect(await nudges(t)).toBe(0);
  });

  test("with the switch off the order is not looked up", async () => {
    const t = newTest();
    await seedSeller(t);
    await seedSale(t);
    expect((await post(t, shippedNotice({}))).status).toBe(200);
    expect(calls).toEqual([]);
    expect(await nudges(t)).toBe(0);
    expect(noticeLine()).toMatchObject({ outcome: "switched_off", reason: "no_seller" });
  });

  test("an order notice with no user id is not looked up by its order", async () => {
    const t = newTest();
    await seedSeller(t);
    await seedSale(t);
    const body = JSON.parse(notice({ userId: undefined }));
    body.notification.data.orderId = ORDER_ID;
    expect((await post(t, JSON.stringify(body))).status).toBe(200);
    expect(calls).toEqual([]);
    expect(await nudges(t)).toBe(0);
    expect(noticeLine()).toMatchObject({ outcome: "not_an_order", reason: "no_seller" });
  });

  test.each([
    ["last inside the cap", ORDER_ID_PROFILES_READ, "accepted", 1],
    ["first beyond the cap", ORDER_ID_PROFILES_READ + 1, "no_owner", 0],
  ])("a holder that is the %s (profile %i) is %s", async (_label, position, outcome, polls) => {
    switchOn();
    const t = newTest();
    // The read walks profiles by eBay user id, so zero-padded ids fix the positions.
    const id = (n: number) => `seller-${String(n).padStart(4, "0")}`;
    await t.run(async (ctx) => {
      for (let n = 1; n < position; n += 1) {
        await ctx.db.insert("userProfiles", {
          userId: `filler_${n}`,
          marketplaceAccountIds: { ebayUserId: id(n) },
          siteCredentials: [],
        } as never);
      }
    });
    await seedSeller(t, { ebayUserId: id(position) });
    await seedSale(t);
    expect((await post(t, shippedNotice({}))).status).toBe(200);
    expect(await nudges(t)).toBe(polls);
    expect(noticeLine()).toMatchObject({ outcome });
  });

  test("two owners holding the order are each nudged once", async () => {
    switchOn();
    const t = newTest();
    const other = "collector_other_002";
    await seedSeller(t);
    await seedSeller(t, { owner: other, ebayUserId: "other-seller" });
    await seedSale(t);
    await seedSale(t, { ownerId: other });
    expect((await post(t, shippedNotice({}))).status).toBe(200);
    const polls = await scheduled(t, "runEbayNudge");
    expect(polls.map((p) => (p.args[0] as { ownerId: string }).ownerId).sort()).toEqual([OWNER, other].sort());
  });

  test("an owner who disconnected eBay is no_owner, though the sale remains", async () => {
    switchOn();
    const t = newTest();
    await seedSeller(t);
    await seedSale(t);
    await t.run(async (ctx) => {
      const [profile] = await ctx.db.query("userProfiles").collect();
      await ctx.db.patch(profile._id, { marketplaceAccountIds: {} });
    });
    expect((await post(t, shippedNotice({}))).status).toBe(200);
    expect(calls).toEqual([]);
    expect(await nudges(t)).toBe(0);
    expect(noticeLine()).toMatchObject({ outcome: "no_owner" });
  });
});

describe("the shipped subscription", () => {
  const ensure = (t: T) => t.action(internal.ebayOrderNotices.ensureOrderNotices, { ownerId: OWNER });

  test("a stamped seller gets both topics, order first", async () => {
    switchOn();
    const t = newTest();
    await seedSeller(t);
    await stamp(t);
    expect(await ensure(t)).toBe("subscribed");
    expect(topicsCreated()).toEqual(["ORDER_CONFIRMATION", SHIPPED]);
    expect(topicOutcomes()).toEqual(["ORDER_CONFIRMATION:subscribed", `${SHIPPED}:subscribed`]);
  });

  test.each([
    ["the old consent", true, false],
    ["the switch off", false, true],
  ])("with %s only the order topic is asked for", async (_label, on, stamped) => {
    if (on) switchOn();
    const t = newTest();
    await seedSeller(t);
    if (stamped) await stamp(t);
    expect(await ensure(t)).toBe("subscribed");
    expect(topicsCreated()).toEqual(["ORDER_CONFIRMATION"]);
  });

  test("an existing shipped one for another destination is replaced, leaving the order one", async () => {
    switchOn();
    const t = newTest();
    await seedSeller(t);
    await stamp(t);
    ebay.list = () =>
      json({ subscriptions: [subscription(), subscription({ subscriptionId: "sub-2", topicId: SHIPPED, destinationId: "old" })] });
    expect(await ensure(t)).toBe("already");
    expect(events).toContain("delete-subscription:sub-2");
    expect(events).not.toContain("delete-subscription:sub-1");
    expect(topicsCreated()).toEqual([SHIPPED]);
  });

  test.each([
    ["a 403", () => refusal(403, 195011), "needs_consent"],
    ["a 500", () => refusal(500), "failed"],
    ["a 401", () => refusal(401), "failed"],
    ["a network error", () => { throw new TypeError("down"); }, "failed"],
  ])("%s on the shipped topic never changes the order result or the sign-in", async (_label, answer, outcome) => {
    switchOn();
    const t = newTest();
    await seedSeller(t);
    await stamp(t);
    ebay.create = (topic) => (topic === SHIPPED ? answer() : new Response(null, { status: 201 }));
    expect(await ensure(t)).toBe("subscribed");
    expect(topicOutcomes()).toEqual(["ORDER_CONFIRMATION:subscribed", `${SHIPPED}:${outcome}`]);
    expect((await credential(t))?.needsReauth).toBeUndefined();
  });

  test("a disconnect drops both, and the stamp with them", async () => {
    const t = newTest();
    await seedSeller(t);
    await stamp(t);
    // Whatever the switch says now.
    ebay.list = () =>
      json({ subscriptions: [subscription(), subscription({ subscriptionId: "sub-2", topicId: SHIPPED })] });
    expect(await t.action(internal.credentials.disconnectEbayAndWithdraw, { userId: OWNER })).toEqual({ ok: true, notEnded: 0 });
    expect(events).toEqual([
      "list-subscriptions",
      "delete-subscription:sub-1",
      "delete-subscription:sub-2",
      "forget-session",
    ]);
    expect(await settingsRow(t)).toBeNull();
  });
});

describe("the reconnect that grants shipped notices", () => {
  test("is offered only to a healthy, unstamped connection while the switch is on", async () => {
    const t = newTest();
    await seedSeller(t);
    expect((await status(t)).needsShippedReconnect).toBe(false);
    expect((await begin(t)).refused).toMatch(/Disconnect eBay first/);
    switchOn();
    expect((await status(t)).needsShippedReconnect).toBe(true);
    await stamp(t);
    expect((await status(t)).needsShippedReconnect).toBe(false);
    expect((await begin(t)).refused).toMatch(/Disconnect eBay first/);
  });

  test("is not offered to a sign-in that needs renewing, or a seller conflict", async () => {
    switchOn();
    const t = newTest();
    await seedSeller(t, { credential: { needsReauth: true } });
    expect((await status(t)).needsShippedReconnect).toBe(false);
    const other = newTest();
    await seedSeller(other);
    await other.run(async (ctx) => {
      const state = await ctx.db.query("marketplaceListingStates").first();
      await ctx.db.patch(state!._id, { dormant: "sellerConflict" });
    });
    expect((await status(other)).needsShippedReconnect).toBe(false);
    expect((await begin(other)).refused).toMatch(/Disconnect eBay first/);
  });

  test("as the same account, with no listings, stamps the connection and subscribes", async () => {
    switchOn();
    const t = newTest();
    await seedSeller(t);
    const attempt = await begin(t);
    expect(attempt.scopes).toContain(SHIPPING_SCOPE);
    expect((await complete(t, attempt.state)).ok).toBe(true);
    expect(connectCalls()[0].json).toMatchObject({ expectEbayUserId: EBAY_USER });
    expect((await settingsRow(t))?.shippedConsent).toBe(NOW);
    expect((await settingsRow(t))?.connectAsksShipped).toBeUndefined();
    expect((await status(t)).needsShippedReconnect).toBe(false);
    expect(await scheduled(t, "ensureOrderNotices")).toHaveLength(1);
  });

  const connectedAt = async (t: T, at: number) =>
    t.run(async (ctx) => {
      const row = await ctx.db.query("ebaySellerSettings").first();
      if (row) await ctx.db.patch(row._id, { connectedAt: at });
      else await ctx.db.insert("ebaySellerSettings", { ownerId: OWNER, connectedAt: at, lastUpdated: at });
    });
  const EARLIER = NOW - 30 * 24 * 60 * 60 * 1000;

  test("over a working sign-in keeps when the connection started", async () => {
    switchOn();
    const t = newTest();
    await seedSeller(t);
    await connectedAt(t, EARLIER);
    const attempt = await begin(t);
    expect((await complete(t, attempt.state)).ok).toBe(true);
    expect((await settingsRow(t))?.connectedAt).toBe(EARLIER);
    expect((await status(t)).since).toBe(EARLIER);
  });

  test.each([
    ["a sign-in that had run out", { credential: { needsReauth: true } }],
    ["no saved sign-in", { credential: null }],
    ["another account than the last one", { credential: null, ebayUserId: "someoneElse1" }],
  ])("a connect over %s starts the connection now", async (_label, seller) => {
    const t = newTest();
    await seedSeller(t, { ...seller, listing: false });
    await connectedAt(t, EARLIER);
    const attempt = await begin(t);
    expect((await complete(t, attempt.state)).ok).toBe(true);
    expect((await settingsRow(t))?.connectedAt).toBe(NOW);
  });

  test("another account is told it is a different one, and nothing changed", async () => {
    switchOn();
    const t = newTest();
    await seedSeller(t);
    connectAnswer = () => json({ error_class: "account_mismatch" }, 409);
    const attempt = await begin(t);
    expect(await complete(t, attempt.state)).toEqual({
      ok: false,
      error:
        "That's a different eBay account, so nothing changed. Sign in to eBay with the account you connected here, then try again.",
    });
  });

  // The service's own check let the other seller through: NB's record is the backstop.
  test("another account stored by the service over a working sign-in with no listings is refused and its session discarded", async () => {
    switchOn();
    const t = newTest();
    await seedSeller(t, { listing: false });
    await connectedAt(t, EARLIER);
    connectAnswer = () => json({ username: "other", ebayUserId: "someoneElse1", environment: "sandbox", expiresAt: 1 });
    const attempt = await begin(t);
    expect(await complete(t, attempt.state)).toEqual({
      ok: false,
      error:
        "That's a different eBay account, so nothing changed. Sign in to eBay with the account you connected here, then try again.",
    });
    const profile = await t.run(async (ctx) => ctx.db.query("userProfiles").first());
    expect(profile?.marketplaceAccountIds?.ebayUserId).toBe(EBAY_USER);
    expect((await settingsRow(t))?.connectedAt).toBe(EARLIER);
    expect((await settingsRow(t))?.shippedConsent).toBeUndefined();
    // The service holds the other seller's session by now, so NB deletes it and forgets the sign-in.
    expect(events).toContain("forget-session");
    expect(await credential(t)).toBeNull();
  });

  test.each([
    ["another account", () => json({ error_class: "account_mismatch" }, 409)],
    ["eBay refusing the consent", () => json({ error_class: "consent_refused" }, 401)],
    ["a service fault", () => json({ error_class: "internal" }, 500)],
    ["an unreadable answer", () => new Response("nope", { status: 200 })],
  ])("%s is refused and the existing connection stays working", async (_label, answer) => {
    switchOn();
    const t = newTest();
    await seedSeller(t);
    const before = await credential(t);
    connectAnswer = answer;
    const attempt = await begin(t);
    expect((await complete(t, attempt.state)).ok).toBe(false);
    expect(connectCalls()[0].json).toMatchObject({ expectEbayUserId: EBAY_USER });
    expect(events).not.toContain("forget-session");
    expect(await credential(t)).toMatchObject({ site: before!.site, hasCredentials: true });
    expect((await credential(t))?.needsReauth).toBeUndefined();
    expect((await settingsRow(t))?.shippedConsent).toBeUndefined();
    expect((await status(t)).needsShippedReconnect).toBe(true);
  });

  test("a cancelled one changes nothing", async () => {
    switchOn();
    const t = newTest();
    await seedSeller(t);
    const before = await credential(t);
    await begin(t);
    expect(calls).toEqual([]);
    expect(await credential(t)).toEqual(before);
    expect((await status(t)).status).toBe("connected");
    expect((await status(t)).needsShippedReconnect).toBe(true);
  });

  test("the stamp follows what the attempt asked for, not the switch at the return", async () => {
    const t = newTest();
    // Begun with the switch off (not connected), returned with it on.
    const without = await begin(t);
    expect(without.scopes).not.toContain(SHIPPING_SCOPE);
    switchOn();
    expect((await complete(t, without.state)).ok).toBe(true);
    expect((await settingsRow(t))?.shippedConsent).toBeUndefined();
    // Begun with it on, returned with it off.
    const asked = await begin(t);
    vi.stubEnv("EBAY_SHIPPED_NOTICES", "");
    expect((await complete(t, asked.state)).ok).toBe(true);
    expect((await settingsRow(t))?.shippedConsent).toBe(NOW);
  });

  test("a later connect without the scope clears the stamp", async () => {
    const t = newTest();
    await seedSeller(t, { credential: { needsReauth: true } });
    await stamp(t);
    const attempt = await begin(t);
    expect((await complete(t, attempt.state)).ok).toBe(true);
    expect((await settingsRow(t))?.shippedConsent).toBeUndefined();
  });
});
