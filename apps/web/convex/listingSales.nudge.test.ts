/**
 * NEO-1118 — an eBay order notice asks for one seller's existing poll to run
 * now (`listingSales.requestEbayNudge` / `runEbayNudge`): the same poll under
 * the same lease, with the cursor held, so the 15-minute cron reads the window
 * again and is otherwise untouched.
 *
 * `fetch` is stubbed with eBay's getOrders, honouring the modified-since
 * filter. The credentials layer is mocked at the identity-less token entry
 * points. No test reaches a live server. Timers are faked, so a scheduled run
 * happens only when a test advances to it.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import {
  EBAY_NUDGE_DELAY_MS,
  EBAY_NUDGE_GIVE_UP_MS,
  EBAY_NUDGE_RETRY_MS,
  EBAY_NUDGE_SECOND_LOOK_MS,
  EBAY_NUDGE_SPACING_MS,
  MAX_HISTORY_PAGES,
  POLL_LEASE_MS,
} from "./listingSales";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

vi.mock("./credentials", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./credentials")>();
  const { internalAction } = await import("./_generated/server");
  const { v } = await import("convex/values");
  return {
    ...actual,
    getSiteTokenForUser: internalAction({
      args: { site: v.string(), userId: v.string() },
      returns: v.any(),
      handler: async () => ({ token: "tok-1" }),
    }),
    refreshSiteTokenForUser: internalAction({
      args: { site: v.string(), userId: v.string() },
      returns: v.any(),
      handler: async () => ({ refreshed: false }),
    }),
  };
});

// Warm the mocked module once, before any test runs (see listingSales.ebay.test.ts).
await import("./credentials");

const OWNER = "collector_ebaynudge_001";
// After the real clock, so convex-test's strictly increasing `_creationTime`
// follows the faked one.
const NOW = Date.UTC(2028, 0, 1);
const ISO = (ms: number) => new Date(ms).toISOString();

type T = ReturnType<typeof convexTest>;

/** An order with no NB line: stored, lowers nothing, queues no drain. */
const raw = (orderId: string, modified: number) => ({
  orderId,
  creationDate: ISO(modified),
  lastModifiedDate: ISO(modified),
  orderPaymentStatus: "PAID",
  orderFulfillmentStatus: "NOT_STARTED",
  pricingSummary: { total: { value: "11.00" } },
  lineItems: [{ legacyItemId: `item-${orderId}`, quantity: 1, lineItemCost: { value: "10.00" } }],
});

/** What eBay lists right now. */
let listed: ReturnType<typeof raw>[] = [];
let reads: string[] = [];
let alwaysMore = false;
/** When set, eBay answers every read with this status. */
let failStatus: number | null = null;
/** Runs inside a poll's read of eBay. */
let duringRead: (() => Promise<void>) | null = null;
let logged: string[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  listed = [];
  reads = [];
  alwaysMore = false;
  failStatus = null;
  duringRead = null;
  logged = [];
  vi.stubEnv("EBAY_CLIENT_ID", "cid");
  vi.stubEnv("EBAY_RU_NAME", "ru");
  vi.stubEnv("EBAY_ENVIRONMENT", "sandbox");
  vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "");
  vi.spyOn(console, "log").mockImplementation((line: unknown) => void logged.push(String(line)));
  vi.stubGlobal("fetch", (async (url: string | URL | Request) => {
    const u = new URL(String(url));
    if (u.pathname !== "/sell/fulfillment/v1/order") throw new Error(`unexpected ${u.pathname}`);
    const filter = u.searchParams.get("filter") ?? "";
    reads.push(filter);
    const hook = duringRead;
    duringRead = null;
    await hook?.();
    if (failStatus !== null) return Response.json({}, { status: failStatus });
    const since = Date.parse(/lastmodifieddate:\[(.+)\.\.\]/.exec(filter)![1]);
    const orders = listed.filter((o) => Date.parse(o.lastModifiedDate) >= since);
    return Response.json({ orders, ...(alwaysMore ? { next: "https://next" } : {}), total: orders.length });
  }) as typeof fetch);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

interface SeedOptions {
  state?: Record<string, unknown>;
  credential?: Record<string, unknown>;
}

async function seed(opts: SeedOptions = {}): Promise<T> {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    await ctx.db.insert("marketplaceListingStates", {
      ownerId: OWNER,
      platform: "ebay",
      listingStartedAt: NOW,
      lastUpdated: NOW,
      orderCursorAt: NOW,
      orderReadVersion: 3,
      ...opts.state,
    });
    await ctx.db.insert("userProfiles", {
      userId: OWNER,
      siteCredentials: [{ site: "ebay", hasCredentials: true, ...opts.credential }],
    } as never);
  });
  return t;
}

const state = (t: T) => t.run(async (ctx) => (await ctx.db.query("marketplaceListingStates").first())!);
const setState = (t: T, patch: Record<string, unknown>) =>
  t.run(async (ctx) => {
    const row = await ctx.db.query("marketplaceListingStates").first();
    await ctx.db.patch(row!._id, patch);
  });
const holdLease = (t: T, expiresAt = Date.now() + 60 * 60 * 1000) =>
  setState(t, { pollLeaseToken: "cron", pollLeaseExpiresAt: expiresAt });
const freeLease = (t: T) => setState(t, { pollLeaseToken: undefined, pollLeaseExpiresAt: undefined });
const orderIds = (t: T) =>
  t.run(async (ctx) => (await ctx.db.query("marketplaceSales").collect()).map((s) => s.orderId).sort());
const request = (t: T) => t.mutation(internal.listingSales.requestEbayNudge, { ownerId: OWNER });
const pending = (t: T) => t.query(internal.listingSales.ebayNudgePending, { ownerId: OWNER, now: Date.now() });
const scheduled = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter(
      (f) => f.name.includes("runEbayNudge") && f.state.kind === "pending",
    ),
  );
const outcomes = () =>
  logged
    .map((l) => JSON.parse(l) as { msg: string; outcome?: string })
    .filter((l) => l.msg === "listing_sales_nudge")
    .map((l) => l.outcome);

/** Moves the clock and lets whatever came due finish. */
async function advance(t: T, ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  await t.finishInProgressScheduledFunctions();
}

describe("requestEbayNudge", () => {
  test("many notices at once schedule one poll", async () => {
    const t = await seed();
    const results = await Promise.all(Array.from({ length: 8 }, () => request(t)));
    expect(results.filter((r) => r === "scheduled")).toHaveLength(1);
    expect(results.filter((r) => r === "pending")).toHaveLength(7);
    expect(await scheduled(t)).toHaveLength(1);
    expect((await state(t)).pollNudgeAt).toBe(NOW + EBAY_NUDGE_DELAY_MS);

    await advance(t, EBAY_NUDGE_DELAY_MS);
    expect(reads).toHaveLength(1);
  });

  test("a notice after the window schedules again", async () => {
    const t = await seed();
    expect(await request(t)).toBe("scheduled");
    expect(await pending(t)).toBe(true);
    await advance(t, EBAY_NUDGE_DELAY_MS);
    expect(await pending(t)).toBe(false);
    expect(await request(t)).toBe("scheduled");
    await advance(t, EBAY_NUDGE_SPACING_MS);
    expect(reads).toHaveLength(2);
  });

  test("a notice in the gap after a nudge runs at the end of the gap, and later ones share it", async () => {
    const t = await seed();
    await request(t);
    await advance(t, EBAY_NUDGE_DELAY_MS);
    expect(await request(t)).toBe("scheduled");
    expect((await state(t)).pollNudgeAt).toBe(NOW + EBAY_NUDGE_DELAY_MS + EBAY_NUDGE_SPACING_MS);
    await advance(t, 1_000);
    expect(await request(t)).toBe("pending");
    expect(await scheduled(t)).toHaveLength(2); // that run, and the first one's second look

    await advance(t, EBAY_NUDGE_SPACING_MS - 1_001);
    expect(reads).toHaveLength(1);
    await advance(t, 1);
    expect(reads).toHaveLength(2);
  });

  test("a notice long after the last nudge waits only the usual delay", async () => {
    const t = await seed();
    await request(t);
    await advance(t, EBAY_NUDGE_DELAY_MS);
    await advance(t, EBAY_NUDGE_SECOND_LOOK_MS);
    expect(await request(t)).toBe("scheduled");
    expect((await state(t)).pollNudgeAt).toBe(Date.now() + EBAY_NUDGE_DELAY_MS);
  });

  test("nothing is pending for an owner never nudged, or with no listing state", async () => {
    const t = await seed();
    expect(await pending(t)).toBe(false);
    expect(
      await t.query(internal.listingSales.ebayNudgePending, { ownerId: "someone_else", now: Date.now() }),
    ).toBe(false);
    expect(await t.mutation(internal.listingSales.requestEbayNudge, { ownerId: "someone_else" })).toBe("skipped");
  });

  test.each<[string, SeedOptions]>([
    ["whose sign-in needs renewing", { credential: { needsReauth: true } }],
    ["whose sign-in needs renewing, the hourly try being due", { credential: { needsReauth: true }, state: { reauthPollAt: NOW - 2 * 60 * 60 * 1000 } }],
    ["with no saved sign-in", { credential: { hasCredentials: false } }],
    ["who is dormant", { state: { dormant: "noCredentials" } }],
    ["who is not listing", { state: { listingStartedAt: undefined } }],
    ["held off by the test marker", { state: { testListingOff: true } }],
    ["who was told to wait", { state: { throttledUntil: NOW + 60_000 } }],
  ])("skips an owner %s", async (_name, opts) => {
    const t = await seed(opts);
    expect(await request(t)).toBe("skipped");
    expect(await scheduled(t)).toHaveLength(0);
    expect((await state(t)).pollNudgeAt).toBeUndefined();
  });

  test.each([
    ["eBay is paused", "NEONBINDER_PAUSED_PLATFORMS", "ebay"],
    ["this deployment is not wired to eBay", "EBAY_CLIENT_ID", ""],
  ])("skips when %s", async (_name, key, value) => {
    const t = await seed();
    vi.stubEnv(key, value);
    expect(await request(t)).toBe("skipped");
    expect(await scheduled(t)).toHaveLength(0);
  });
});

describe("a nudged poll holds the cursor", () => {
  test("stores the order, stamps the poll, and leaves the cursor and read version alone", async () => {
    // A row behind the current read version: an ordinary complete read would stamp it.
    const t = await seed({ state: { orderReadVersion: undefined } });
    listed = [raw("B", NOW + 2000)];
    await request(t);
    await advance(t, EBAY_NUDGE_DELAY_MS);

    expect(await orderIds(t)).toEqual(["B"]);
    const after = await state(t);
    expect(after.orderCursorAt).toBe(NOW);
    expect(after.orderReadVersion).toBeUndefined();
    expect(after.lastPolledAt).toBe(NOW + EBAY_NUDGE_DELAY_MS);
    expect(after.pollLeaseToken).toBeUndefined();
  });

  test("a catch-up that runs out of pages is not stamped by a nudged poll", async () => {
    const t = await seed({ state: { orderReadVersion: undefined } });
    alwaysMore = true;
    await request(t);
    await advance(t, EBAY_NUDGE_DELAY_MS);
    expect(reads).toHaveLength(MAX_HISTORY_PAGES);
    expect((await state(t)).orderReadVersion).toBeUndefined();
  });

  test("an order eBay lists late, behind a newer one, is stored by the next cron poll, which moves the cursor", async () => {
    const t = await seed();
    listed = [raw("B", NOW + 2000)];
    await request(t);
    await advance(t, EBAY_NUDGE_DELAY_MS);
    await advance(t, EBAY_NUDGE_SECOND_LOOK_MS);
    expect(await orderIds(t)).toEqual(["B"]);

    listed = [raw("A", NOW + 1000), raw("B", NOW + 2000)];
    await t.action(internal.listingSales.pollOwner, { ownerId: OWNER, platform: "ebay" });

    expect(await orderIds(t)).toEqual(["A", "B"]);
    expect(reads.at(-1)).toBe(`lastmodifieddate:[${ISO(NOW)}..]`);
    expect((await state(t)).orderCursorAt).toBe(NOW + 2000);
  });
});

describe("a notice while a poll is running", () => {
  test("a notice during a nudged poll gets a poll of its own, started after it", async () => {
    const t = await seed();
    const during: string[] = [];
    duringRead = async () => {
      during.push(await request(t));
    };
    await request(t);
    await advance(t, EBAY_NUDGE_DELAY_MS);
    expect(during).toEqual(["scheduled"]);
    expect(reads).toHaveLength(1);

    await advance(t, EBAY_NUDGE_SPACING_MS);
    expect(reads).toHaveLength(2);
  });

  test("a held lease puts the nudge off; it polls once the lease is free", async () => {
    const t = await seed();
    await holdLease(t);
    await request(t);
    await advance(t, EBAY_NUDGE_DELAY_MS);
    expect(reads).toHaveLength(0);
    expect(outcomes()).toEqual(["deferred"]);
    expect((await state(t)).pollNudgeAt).toBe(NOW + EBAY_NUDGE_DELAY_MS + EBAY_NUDGE_RETRY_MS);
    expect((await state(t)).pollLeaseToken).toBe("cron");
    expect(await request(t)).toBe("pending");
    expect(await scheduled(t)).toHaveLength(1);

    await freeLease(t);
    await advance(t, EBAY_NUDGE_RETRY_MS);
    expect(reads).toHaveLength(1);
    expect(outcomes()).toEqual(["deferred", "polled"]);
  });

  test("a lease left by a poll that died is waited out", async () => {
    const t = await seed();
    await holdLease(t, NOW + POLL_LEASE_MS);
    await request(t);
    await advance(t, EBAY_NUDGE_DELAY_MS);
    for (let waited = 0; waited < EBAY_NUDGE_GIVE_UP_MS; waited += EBAY_NUDGE_RETRY_MS) {
      await advance(t, EBAY_NUDGE_RETRY_MS);
    }
    expect(reads).toHaveLength(1);
    expect(outcomes().at(-1)).toBe("polled");
  });

  test("gives up once the lease has been held for the whole limit", async () => {
    const t = await seed();
    await holdLease(t);
    await request(t);
    await advance(t, EBAY_NUDGE_DELAY_MS);
    const retries = EBAY_NUDGE_GIVE_UP_MS / EBAY_NUDGE_RETRY_MS;
    for (let i = 0; i < retries; i += 1) await advance(t, EBAY_NUDGE_RETRY_MS);

    expect(outcomes()).toEqual([...Array<string>(retries).fill("deferred"), "gave_up"]);
    expect(await scheduled(t)).toHaveLength(0);
    expect(await pending(t)).toBe(false);
    expect(reads).toHaveLength(0);
    expect((await state(t)).pollLeaseToken).toBe("cron");
  });
});

const holdDrain = (t: T, expiresAt = Date.now() + 60 * 60 * 1000) =>
  setState(t, { drainLeaseToken: "sync", drainLeaseExpiresAt: expiresAt });
const freeDrain = (t: T) => setState(t, { drainLeaseToken: undefined, drainLeaseExpiresAt: undefined });

describe("a notice while the eBay sync is running", () => {
  test("the nudge is put off like a held lease, and polls once the sync has released", async () => {
    const t = await seed();
    await holdDrain(t);
    await request(t);
    await advance(t, EBAY_NUDGE_DELAY_MS);
    expect(reads).toHaveLength(0);
    expect(outcomes()).toEqual(["deferred"]);
    expect((await state(t)).pollNudgeAt).toBe(NOW + EBAY_NUDGE_DELAY_MS + EBAY_NUDGE_RETRY_MS);
    expect((await state(t)).pollLeaseToken).toBeUndefined();

    await freeDrain(t);
    await advance(t, EBAY_NUDGE_RETRY_MS);
    expect(reads).toHaveLength(1);
    expect(outcomes()).toEqual(["deferred", "polled"]);
  });

  test("a sync lease that ran out does not hold it", async () => {
    const t = await seed();
    await holdDrain(t, NOW + 1_000);
    await request(t);
    await advance(t, EBAY_NUDGE_DELAY_MS);
    expect(outcomes()).toEqual(["polled"]);
  });

  test("gives up once a sync has run for the whole limit", async () => {
    const t = await seed();
    await holdDrain(t);
    await request(t);
    await advance(t, EBAY_NUDGE_DELAY_MS);
    const retries = EBAY_NUDGE_GIVE_UP_MS / EBAY_NUDGE_RETRY_MS;
    for (let i = 0; i < retries; i += 1) await advance(t, EBAY_NUDGE_RETRY_MS);
    expect(outcomes()).toEqual([...Array<string>(retries).fill("deferred"), "gave_up"]);
    expect(reads).toHaveLength(0);
    expect(await scheduled(t)).toHaveLength(0);
  });

  test("the cron's poll runs all the same", async () => {
    const t = await seed();
    await holdDrain(t);
    await t.action(internal.listingSales.pollOwner, { ownerId: OWNER, platform: "ebay" });
    expect(reads).toHaveLength(1);
  });
});

describe("a nudge asks again whether the owner may be polled", () => {
  const setCredential = (t: T, credential: Record<string, unknown>) =>
    t.run(async (ctx) => {
      const profile = await ctx.db.query("userProfiles").first();
      await ctx.db.patch(profile!._id, {
        siteCredentials: [{ site: "ebay", hasCredentials: true, ...credential }],
      } as never);
    });

  test.each<[string, (t: T) => Promise<unknown>]>([
    ["throttled", (t) => setState(t, { throttledUntil: Date.now() + 60 * 60 * 1000 })],
    ["eBay paused", async () => vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "ebay")],
    ["a sign-in that needs renewing", (t) => setCredential(t, { needsReauth: true })],
    ["no longer listing", (t) => setState(t, { listingStartedAt: undefined })],
  ])("put off, then %s: nothing is read and nothing more is scheduled", async (_name, arm) => {
    const t = await seed();
    await holdLease(t);
    await request(t);
    await advance(t, EBAY_NUDGE_DELAY_MS);
    await freeLease(t);
    await arm(t);
    await advance(t, EBAY_NUDGE_RETRY_MS);
    expect(outcomes()).toEqual(["deferred", "skipped"]);
    expect(reads).toHaveLength(0);
    expect(await scheduled(t)).toHaveLength(0);
  });
});

test("an eBay failure leaves the cursor and read version alone and still schedules the second look", async () => {
  const t = await seed({ state: { orderReadVersion: undefined } });
  failStatus = 500;
  await request(t);
  await advance(t, EBAY_NUDGE_DELAY_MS);
  expect(reads).toHaveLength(1);
  const after = await state(t);
  expect(after.orderCursorAt).toBe(NOW);
  expect(after.orderReadVersion).toBeUndefined();
  const next = await scheduled(t);
  expect(next).toHaveLength(1);
  expect(next[0].args[0]).toMatchObject({ secondLook: true });
});

describe("the second look", () => {
  test("its own due time, a moment ahead of the clock, is not another nudge", async () => {
    const t = await seed({ state: { pollNudgeAt: NOW + 50 } });
    await t.action(internal.listingSales.runEbayNudge, {
      ownerId: OWNER,
      dueAt: NOW + 50,
      firstDueAt: NOW + 50,
      secondLook: true,
    });
    expect(outcomes()).toEqual(["polled"]);
    expect(reads).toHaveLength(1);
  });

  test("runs once, a minute after the first, and no more", async () => {
    const t = await seed();
    await request(t);
    await advance(t, EBAY_NUDGE_DELAY_MS);
    await advance(t, EBAY_NUDGE_SECOND_LOOK_MS - 1);
    expect(reads).toHaveLength(1);
    await advance(t, 1);
    expect(reads).toHaveLength(2);
    expect(await scheduled(t)).toHaveLength(0);
    await advance(t, 10 * EBAY_NUDGE_SECOND_LOOK_MS);
    expect(reads).toHaveLength(2);
    expect(outcomes()).toEqual(["polled", "polled"]);
    expect((await state(t)).orderCursorAt).toBe(NOW);
  });

  test("is skipped when a newer nudge is pending", async () => {
    const t = await seed();
    await request(t);
    await advance(t, EBAY_NUDGE_DELAY_MS);
    // Two seconds before the second look is due.
    await advance(t, EBAY_NUDGE_SECOND_LOOK_MS - 2_000);
    expect(await request(t)).toBe("scheduled");
    await advance(t, 2_000);
    expect(outcomes()).toEqual(["polled", "covered"]);
    expect(reads).toHaveLength(1);

    await advance(t, EBAY_NUDGE_DELAY_MS - 2_000);
    await advance(t, EBAY_NUDGE_SECOND_LOOK_MS);
    expect(outcomes()).toEqual(["polled", "covered", "polled", "polled"]);
  });

  test("put off by a held lease, it still looks", async () => {
    const t = await seed();
    await request(t);
    await advance(t, EBAY_NUDGE_DELAY_MS);
    await holdLease(t);
    await advance(t, EBAY_NUDGE_SECOND_LOOK_MS);
    expect(outcomes()).toEqual(["polled", "deferred"]);
    await freeLease(t);
    await advance(t, EBAY_NUDGE_RETRY_MS);
    expect(outcomes()).toEqual(["polled", "deferred", "polled"]);
    expect(await scheduled(t)).toHaveLength(0);
  });
});

test("the nudge's log line names no owner and no order", async () => {
  const t = await seed();
  listed = [raw("ORDER-SECRET", NOW + 2000)];
  await request(t);
  await advance(t, EBAY_NUDGE_DELAY_MS);
  const line = logged.find((l) => l.includes("listing_sales_nudge"))!;
  expect(Object.keys(JSON.parse(line)).sort()).toEqual(["durationMs", "msg", "operation", "outcome", "platform"]);
  expect(logged.join("\n")).not.toContain(OWNER);
  expect(logged.join("\n")).not.toContain("ORDER-SECRET");
});
