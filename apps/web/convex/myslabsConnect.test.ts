/**
 * NEO-749 — a collector's MySlabs connection and settings (`myslabsConnect.ts`):
 * every public function refuses an anonymous caller, `connectionState` (the
 * defaults, the webhook URL shown to its owner only, no secret in any return),
 * the three settings (validation, no-op repeats, a re-queue on each change),
 * `saveKey` and Disconnect's order (slabs come down before the session is
 * forgotten, the webhook token goes, the settings stay).
 *
 * `fetch` is stubbed for both the browser service and a small in-memory MySlabs
 * seller account. Nothing leaves the test.
 */
import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { __resetContractCache } from "./credentials";
import { MYSLABS_MINIMUM_OFFER_REFUSED, MYSLABS_MINIMUM_REFUSED, MYSLABS_SHIPPING_REFUSED } from "./myslabsConnect";
import { drainScheduled } from "../lib/testing/drain-scheduled";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const OWNER = "collector_myslabs_001";
const STRANGER = "collector_myslabs_002";
const ME = { subject: OWNER, issuer: "https://clerk.test" };
const YOU = { subject: STRANGER, issuer: "https://clerk.test" };
const NOW = 1_700_000_000_000;
const BROWSER = "http://localhost:9999";
const SITE = "https://example.convex.site";
const PASTED = "cGFzdGVkLWlkOnBhc3RlZC1zZWNyZXQ=";
const ACCOUNT_KEY = "b".repeat(64);
const BEARER = "bearer-secret-xyz";

function res(body: unknown, status = 200): Response {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** The browser service and one MySlabs seller account. */
class World {
  /** Every call that matters, in order: browser routes and MySlabs deletes. */
  events: string[] = [];
  /** Headers each MySlabs delete carried. */
  deleteHeaders: Array<Record<string, string>> = [];
  /** MySlabs' answer to a delete, by slab id (default 204). */
  slabStatus = new Map<string, number>();
  failBrowserDelete = false;
  connectAnswer: () => Response = () => res({ accountKey: ACCOUNT_KEY, expiresAt: Date.now() + 86_400_000 });

  fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url));
    const method = init?.method ?? "GET";
    if (u.origin === BROWSER) {
      if (u.pathname === "/health") return res({ status: "ok", contractVersion: 3 });
      if (u.pathname === "/myslabs/connect") {
        this.events.push("connect");
        return this.connectAnswer();
      }
      if (u.pathname === "/myslabs/refresh") return res({ token: BEARER, expiresAt: Date.now() + 86_400_000 });
      if (method === "GET" && /^\/credentials\/[^/]+\/token$/.test(u.pathname)) {
        return res({ token: BEARER, expiresAt: Date.now() + 3_600_000 });
      }
      if (method === "DELETE" && u.pathname.startsWith("/credentials/")) {
        this.events.push("forget-session");
        return new Response(null, { status: this.failBrowserDelete ? 500 : 204 });
      }
      throw new Error(`unexpected browser call ${method} ${u.pathname}`);
    }
    if (u.origin === "https://myslabs.com" && method === "DELETE") {
      const id = u.pathname.split("/").pop() ?? "";
      this.events.push(`withdraw-${id}`);
      this.deleteHeaders.push(Object.fromEntries(new Headers(init?.headers).entries()));
      expect(u.searchParams.get("reject_pending_offers")).toBe("true");
      return new Response(null, { status: this.slabStatus.get(id) ?? 204 });
    }
    throw new Error(`unexpected call ${method} ${String(url)}`);
  }) as typeof fetch;
}

let world: World;
let logged: string[];

beforeEach(() => {
  world = new World();
  logged = [];
  __resetContractCache();
  vi.stubGlobal("fetch", world.fetch);
  vi.stubEnv("NEONBINDER_BROWSER_URL", BROWSER);
  vi.stubEnv("CONVEX_SITE_URL", SITE);
  vi.stubEnv("MYSLABS_ENVIRONMENT", "production");
  vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "");
  vi.stubEnv("TESTING_RESET_SECRET", "");
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((line: unknown) => {
      logged.push(String(line));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

type T = ReturnType<typeof convexTest>;

async function setup(opts: { settings?: Record<string, unknown> | null; connected?: boolean } = {}) {
  const t = convexTest(schema, modules);
  const me = t.withIdentity(ME);
  const you = t.withIdentity(YOU);
  await t.run(async (ctx) => {
    await ctx.db.insert("userProfiles", {
      userId: OWNER,
      marketplaceAccountIds: opts.connected === false ? {} : { myslabsAccountKey: ACCOUNT_KEY },
      siteCredentials: opts.connected === false ? [] : [{ site: "myslabs", hasCredentials: true }],
    } as never);
    if (opts.settings !== null && opts.settings !== undefined) {
      await ctx.db.insert("myslabsSellerSettings", { ownerId: OWNER, lastUpdated: NOW, ...opts.settings } as never);
    }
  });
  return { t, me, you };
}
type S = Awaited<ReturnType<typeof setup>>;

const settingsRow = (s: S) => s.t.run(async (ctx) => await ctx.db.query("myslabsSellerSettings").first());
const scheduledNames = (t: T) =>
  t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).map((f) => f.name));

async function startListing(s: S) {
  await s.t.run(async (ctx) => {
    await ctx.db.insert("marketplaceListingStates", { ownerId: OWNER, platform: "myslabs", listingStartedAt: NOW, lastUpdated: NOW });
  });
}

async function seedLinks(
  s: S,
  rows: Array<{ listingKey: string; status: "live" | "pending" | "ended" | "sold" | "posting"; slabId?: string }>,
): Promise<Id<"myslabsListingLinks">[]> {
  return await s.t.run(async (ctx) => {
    const sel = await ctx.db.insert("selectorOptions", { level: "sport", value: "x", platformData: {}, isCustom: false, children: [], lastUpdated: 0 } as never);
    const card = await ctx.db.insert("cardChecklist", {
      selectorOptionId: sel, cardNumber: "1", cardName: "P", listingTitle: "t", sportId: sel, platformData: {}, isCustom: false, sortOrder: 0, lastUpdated: 0,
    } as never);
    const ids: Id<"myslabsListingLinks">[] = [];
    for (const r of rows) {
      ids.push(
        await ctx.db.insert("myslabsListingLinks", {
          ownerId: OWNER,
          cardId: card,
          listingKey: r.listingKey,
          target: { kind: "raw", condition: "A" },
          sku: `NB3-${card}-${r.listingKey}`,
          ...(r.slabId !== undefined ? { slabId: r.slabId } : {}),
          status: r.status,
          lastUpdated: 0,
        }),
      );
    }
    return ids;
  });
}

const linkStatuses = (s: S) =>
  s.t.run(async (ctx) => (await ctx.db.query("myslabsListingLinks").collect()).map((r) => `${r.listingKey}:${r.status}`).sort());

// ── Authentication ───────────────────────────────────────────────────────────

describe("every public function needs a signed-in caller", () => {
  test("anonymous callers are refused and nothing is written or sent", async () => {
    const t = convexTest(schema, modules);
    const attempts: Array<() => Promise<unknown>> = [
      () => t.query(api.myslabsConnect.connectionState, {}),
      () => t.mutation(api.myslabsConnect.setMinimum, { cents: 2000 }),
      () => t.mutation(api.myslabsConnect.setOffers, { on: false }),
      () => t.mutation(api.myslabsConnect.setShipping, { cents: 100 }),
      () => t.action(api.myslabsConnect.saveKey, { key: PASTED }),
      () => t.action(api.myslabsConnect.disconnect, {}),
    ];
    for (const attempt of attempts) await expect(attempt()).rejects.toThrow(/Not authenticated/);
    expect(await t.run(async (ctx) => ctx.db.query("myslabsSellerSettings").collect())).toEqual([]);
    expect(world.events).toEqual([]);
  });
});

// ── connectionState ──────────────────────────────────────────────────────────

describe("connectionState", () => {
  test("a collector who never connected sees the defaults: $10 minimum, offers on, $0 shipping, no webhook URL", async () => {
    const s = await setup({ connected: false });
    expect(await s.me.query(api.myslabsConnect.connectionState, {})).toEqual({
      configured: true,
      paused: false,
      connected: false,
      needsReauth: false,
      sellerConflict: false,
      settings: { minimumCents: 1000, allowOffers: true, shippingCents: 0, minimumOfferPercent: 70 },
      testMode: false,
      webhookUrl: null,
    });
  });

  test("reads the stored settings", async () => {
    const s = await setup({ settings: { minimumCents: 2500, allowOffers: false, shippingCents: 450, minimumOfferPercent: 55 } });
    const state = await s.me.query(api.myslabsConnect.connectionState, {});
    expect(state.connected).toBe(true);
    expect(state.settings).toEqual({ minimumCents: 2500, allowOffers: false, shippingCents: 450, minimumOfferPercent: 55 });
  });

  test("an unconfigured deployment says so", async () => {
    vi.stubEnv("MYSLABS_ENVIRONMENT", "");
    const s = await setup({ connected: false });
    const state = await s.me.query(api.myslabsConnect.connectionState, {});
    expect(state.configured).toBe(false);
    expect(state.testMode).toBe(false);
  });

  test("paused and needs-a-new-key are reported", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      const p = await ctx.db.query("userProfiles").first();
      await ctx.db.patch(p!._id, { siteCredentials: [{ site: "myslabs", hasCredentials: true, needsReauth: true }] });
    });
    expect((await s.me.query(api.myslabsConnect.connectionState, {})).needsReauth).toBe(true);
    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "myslabs");
    expect((await s.me.query(api.myslabsConnect.connectionState, {})).paused).toBe(true);
  });

  test("the webhook URL is the site URL plus the owner's token, and only the owner sees it", async () => {
    const token = "T".repeat(43);
    const s = await setup({ settings: { webhookToken: token } });
    expect((await s.me.query(api.myslabsConnect.connectionState, {})).webhookUrl).toBe(`${SITE}/webhooks/myslabs/${token}`);
    // Another signed-in collector reads their own (empty) state: never this token.
    const theirs = await s.you.query(api.myslabsConnect.connectionState, {});
    expect(theirs.webhookUrl).toBeNull();
    expect(JSON.stringify(theirs)).not.toContain(token);
  });

  test("a trailing slash on the site URL does not double up", async () => {
    vi.stubEnv("CONVEX_SITE_URL", `${SITE}/`);
    const token = "U".repeat(43);
    const s = await setup({ settings: { webhookToken: token } });
    expect((await s.me.query(api.myslabsConnect.connectionState, {})).webhookUrl).toBe(`${SITE}/webhooks/myslabs/${token}`);
  });

  test("no site URL means no webhook URL, never a half-built one", async () => {
    vi.stubEnv("CONVEX_SITE_URL", "");
    const s = await setup({ settings: { webhookToken: "V".repeat(43) } });
    expect((await s.me.query(api.myslabsConnect.connectionState, {})).webhookUrl).toBeNull();
  });

  test("a test deployment wired to the fake MySlabs says testMode", async () => {
    vi.stubEnv("MYSLABS_ENVIRONMENT", "fake");
    vi.stubEnv("TESTING_RESET_SECRET", "armed");
    vi.stubEnv("NEONBINDER_BSC_API_BASE", "https://neonbinder-fake-bsc-0000-uc.a.run.app");
    vi.stubEnv("NEONBINDER_FAKE_BSC_KEY", "caller-key");
    const s = await setup({ connected: false });
    const state = await s.me.query(api.myslabsConnect.connectionState, {});
    expect(state.configured).toBe(true);
    expect(state.testMode).toBe(true);
  });

  test("the answer carries no key, secret, token or account key", async () => {
    const s = await setup({ settings: { webhookToken: "W".repeat(43) } });
    const body = JSON.stringify(await s.me.query(api.myslabsConnect.connectionState, {}));
    expect(body).not.toContain(ACCOUNT_KEY);
    expect(body).not.toContain(PASTED);
    expect(body).not.toContain(BEARER);
    expect(Object.keys(JSON.parse(body)).sort()).toEqual([
      "configured",
      "connected",
      "needsReauth",
      "paused",
      "sellerConflict",
      "settings",
      "testMode",
      "webhookUrl",
    ]);
  });
});

// ── Settings ─────────────────────────────────────────────────────────────────

describe("setMinimum", () => {
  test("writes the amount; repeating the same value writes nothing; repeating the default writes nothing", async () => {
    const s = await setup({ settings: {} });
    await s.me.mutation(api.myslabsConnect.setMinimum, { cents: 1000 });
    expect((await settingsRow(s))?.minimumCents).toBeUndefined();
    await s.me.mutation(api.myslabsConnect.setMinimum, { cents: 2500 });
    expect((await settingsRow(s))?.minimumCents).toBe(2500);
    const stamp = (await settingsRow(s))?.lastUpdated;
    await s.me.mutation(api.myslabsConnect.setMinimum, { cents: 2500 });
    expect((await settingsRow(s))?.lastUpdated).toBe(stamp);
    await s.me.mutation(api.myslabsConnect.setMinimum, { cents: 0 });
    expect((await s.me.query(api.myslabsConnect.connectionState, {})).settings.minimumCents).toBe(0);
    await drainScheduled(s.t);
  });

  test("makes the owner's row when there is none yet", async () => {
    const s = await setup({ settings: null });
    await s.me.mutation(api.myslabsConnect.setMinimum, { cents: 1500 });
    expect(await settingsRow(s)).toMatchObject({ ownerId: OWNER, minimumCents: 1500 });
  });

  test.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 2])(
    "refuses %s with NB's sentence and writes nothing",
    async (cents) => {
      const s = await setup({ settings: {} });
      const before = await settingsRow(s);
      const refusal = await s.me.mutation(api.myslabsConnect.setMinimum, { cents }).catch((e: unknown) => e);
      expect(refusal).toBeInstanceOf(ConvexError);
      expect((refusal as ConvexError<string>).data).toBe(MYSLABS_MINIMUM_REFUSED);
      expect(await settingsRow(s)).toEqual(before);
    },
  );

  test("a change re-queues the owner's listed cards when they list on MySlabs", async () => {
    const s = await setup({ settings: {} });
    await startListing(s);
    await s.me.mutation(api.myslabsConnect.setMinimum, { cents: 3000 });
    expect((await scheduledNames(s.t)).some((n) => n.includes("startListingWalk"))).toBe(true);
    await drainScheduled(s.t);
  });
});

describe("setOffers", () => {
  test("turning offers off and on writes the setting; repeating the same value writes nothing", async () => {
    const s = await setup({ settings: {} });
    await s.me.mutation(api.myslabsConnect.setOffers, { on: true });
    expect((await settingsRow(s))?.allowOffers).toBeUndefined();
    await s.me.mutation(api.myslabsConnect.setOffers, { on: false });
    expect((await settingsRow(s))?.allowOffers).toBe(false);
    const stamp = (await settingsRow(s))?.lastUpdated;
    await s.me.mutation(api.myslabsConnect.setOffers, { on: false });
    expect((await settingsRow(s))?.lastUpdated).toBe(stamp);
    await s.me.mutation(api.myslabsConnect.setOffers, { on: true });
    expect((await s.me.query(api.myslabsConnect.connectionState, {})).settings.allowOffers).toBe(true);
    await drainScheduled(s.t);
  });

  test("a change re-queues the owner's listed cards when they list on MySlabs", async () => {
    const s = await setup({ settings: {} });
    await startListing(s);
    await s.me.mutation(api.myslabsConnect.setOffers, { on: false });
    expect((await scheduledNames(s.t)).some((n) => n.includes("startListingWalk"))).toBe(true);
    await drainScheduled(s.t);
  });
});

describe("setShipping", () => {
  test("writes the amount; repeating the same value writes nothing", async () => {
    const s = await setup({ settings: {} });
    await s.me.mutation(api.myslabsConnect.setShipping, { cents: 0 });
    expect((await settingsRow(s))?.shippingCents).toBeUndefined();
    await s.me.mutation(api.myslabsConnect.setShipping, { cents: 399 });
    expect((await settingsRow(s))?.shippingCents).toBe(399);
    const stamp = (await settingsRow(s))?.lastUpdated;
    await s.me.mutation(api.myslabsConnect.setShipping, { cents: 399 });
    expect((await settingsRow(s))?.lastUpdated).toBe(stamp);
    await drainScheduled(s.t);
  });

  test.each([-5, 0.5, Number.NaN, Number.POSITIVE_INFINITY])("refuses %s with NB's sentence and writes nothing", async (cents) => {
    const s = await setup({ settings: {} });
    const before = await settingsRow(s);
    const refusal = await s.me.mutation(api.myslabsConnect.setShipping, { cents }).catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(ConvexError);
    expect((refusal as ConvexError<string>).data).toBe(MYSLABS_SHIPPING_REFUSED);
    expect(await settingsRow(s)).toEqual(before);
  });

  test("a change re-queues the owner's listed cards when they list on MySlabs", async () => {
    const s = await setup({ settings: {} });
    await startListing(s);
    await s.me.mutation(api.myslabsConnect.setShipping, { cents: 500 });
    expect((await scheduledNames(s.t)).some((n) => n.includes("startListingWalk"))).toBe(true);
    await drainScheduled(s.t);
  });

  test("a collector who does not list on MySlabs queues nothing", async () => {
    const s = await setup({ settings: {} });
    await s.me.mutation(api.myslabsConnect.setShipping, { cents: 500 });
    expect((await scheduledNames(s.t)).some((n) => n.includes("startListingWalk"))).toBe(false);
  });

  test("a change only touches the caller's own row", async () => {
    const s = await setup({ settings: { shippingCents: 100 } });
    await s.you.mutation(api.myslabsConnect.setShipping, { cents: 900 });
    expect((await settingsRow(s))?.shippingCents).toBe(100);
    await drainScheduled(s.t);
  });
});

describe("setMinimumOffer", () => {
  test("writes the percent; repeating the same value (the default included) writes nothing", async () => {
    const s = await setup({ settings: {} });
    await s.me.mutation(api.myslabsConnect.setMinimumOffer, { percent: 70 });
    expect((await settingsRow(s))?.minimumOfferPercent).toBeUndefined();
    await s.me.mutation(api.myslabsConnect.setMinimumOffer, { percent: 85 });
    expect((await settingsRow(s))?.minimumOfferPercent).toBe(85);
    expect((await s.me.query(api.myslabsConnect.connectionState, {})).settings.minimumOfferPercent).toBe(85);
    const stamp = (await settingsRow(s))?.lastUpdated;
    await s.me.mutation(api.myslabsConnect.setMinimumOffer, { percent: 85 });
    expect((await settingsRow(s))?.lastUpdated).toBe(stamp);
    await drainScheduled(s.t);
  });

  test.each([0, -5, 101, 70.5, Number.NaN, Number.POSITIVE_INFINITY])("refuses %s with NB's sentence and writes nothing", async (percent) => {
    const s = await setup({ settings: {} });
    const before = await settingsRow(s);
    const refusal = await s.me.mutation(api.myslabsConnect.setMinimumOffer, { percent }).catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(ConvexError);
    expect((refusal as ConvexError<string>).data).toBe(MYSLABS_MINIMUM_OFFER_REFUSED);
    expect(await settingsRow(s)).toEqual(before);
  });

  test("a change re-queues the owner's listed cards when they list on MySlabs", async () => {
    const s = await setup({ settings: {} });
    await startListing(s);
    await s.me.mutation(api.myslabsConnect.setMinimumOffer, { percent: 50 });
    expect((await scheduledNames(s.t)).some((n) => n.includes("startListingWalk"))).toBe(true);
    await drainScheduled(s.t);
  });

  test("a collector who does not list on MySlabs queues nothing", async () => {
    const s = await setup({ settings: {} });
    await s.me.mutation(api.myslabsConnect.setMinimumOffer, { percent: 50 });
    expect((await scheduledNames(s.t)).some((n) => n.includes("startListingWalk"))).toBe(false);
  });

  test("a change only touches the caller's own row", async () => {
    const s = await setup({ settings: { minimumOfferPercent: 60 } });
    await s.you.mutation(api.myslabsConnect.setMinimumOffer, { percent: 90 });
    expect((await settingsRow(s))?.minimumOfferPercent).toBe(60);
    await drainScheduled(s.t);
  });
});

describe("settings before a key is saved", () => {
  test("a collector with no key and no listing state sets all four: rows written, nothing queued, and they are there when the key connects", async () => {
    const s = await setup({ settings: null, connected: false });
    expect(await s.t.run(async (ctx) => await ctx.db.query("marketplaceListingStates").first())).toBeNull();

    await s.me.mutation(api.myslabsConnect.setMinimum, { cents: 2500 });
    await s.me.mutation(api.myslabsConnect.setOffers, { on: false });
    await s.me.mutation(api.myslabsConnect.setShipping, { cents: 399 });
    await s.me.mutation(api.myslabsConnect.setMinimumOffer, { percent: 60 });

    expect(await settingsRow(s)).toMatchObject({
      ownerId: OWNER,
      minimumCents: 2500,
      allowOffers: false,
      shippingCents: 399,
      minimumOfferPercent: 60,
    });
    const state = await s.me.query(api.myslabsConnect.connectionState, {});
    expect(state.connected).toBe(false);
    expect(state.webhookUrl).toBeNull();
    expect(state.settings).toEqual({ minimumCents: 2500, allowOffers: false, shippingCents: 399, minimumOfferPercent: 60 });
    // No listing state means nothing to re-queue: no walk, no drain.
    expect(await scheduledNames(s.t)).toEqual([]);
    expect(await s.t.run(async (ctx) => await ctx.db.query("marketplaceListingStates").first())).toBeNull();
    // The webhook token is not minted by a settings save: that waits for the connect.
    expect((await settingsRow(s))?.webhookToken).toBeUndefined();

    // Connecting keeps what was set.
    await s.t.mutation(internal.myslabsConnect.recordMyslabsConnection, { ownerId: OWNER, accountKey: ACCOUNT_KEY });
    expect(await settingsRow(s)).toMatchObject({ minimumCents: 2500, allowOffers: false, shippingCents: 399 });
    expect((await settingsRow(s))?.webhookToken).toBeTruthy();
    await drainScheduled(s.t);
  });

  test("a collector with no profile row yet can set them too", async () => {
    const t = convexTest(schema, modules);
    const me = t.withIdentity(ME);
    await me.mutation(api.myslabsConnect.setMinimum, { cents: 1500 });
    await me.mutation(api.myslabsConnect.setOffers, { on: false });
    await me.mutation(api.myslabsConnect.setShipping, { cents: 100 });
    expect(await me.query(api.myslabsConnect.connectionState, {})).toMatchObject({
      connected: false,
      settings: { minimumCents: 1500, allowOffers: false, shippingCents: 100 },
    });
    expect((await scheduledNames(t)).length).toBe(0);
  });
});

// ── saveKey ──────────────────────────────────────────────────────────────────

describe("saveKey", () => {
  test("connects, mints the webhook URL once, and a second key keeps it", async () => {
    const s = await setup({ connected: false });
    expect(await s.me.action(api.myslabsConnect.saveKey, { key: PASTED })).toEqual({ ok: true });
    const first = await s.me.query(api.myslabsConnect.connectionState, {});
    expect(first.connected).toBe(true);
    expect(first.webhookUrl).toMatch(new RegExp(`^${SITE}/webhooks/myslabs/[A-Za-z0-9_-]{43}$`));
    expect(await s.me.action(api.myslabsConnect.saveKey, { key: "cmVwbGFjZWQ6a2V5" })).toEqual({ ok: true });
    expect((await s.me.query(api.myslabsConnect.connectionState, {})).webhookUrl).toBe(first.webhookUrl);
    await drainScheduled(s.t);
  });

  test("a key MySlabs refuses comes back as an NB sentence and stores nothing", async () => {
    const s = await setup({ connected: false });
    world.connectAnswer = () => res({ error_class: "invalid_client" }, 401);
    const answer = await s.me.action(api.myslabsConnect.saveKey, { key: PASTED });
    expect(answer).toMatchObject({ ok: false });
    expect((answer as { error: string }).error).toContain("didn't accept that key");
    expect((await s.me.query(api.myslabsConnect.connectionState, {})).connected).toBe(false);
    expect(await settingsRow(s)).toBeNull();
  });

  test("an account that is not an approved seller says so", async () => {
    const s = await setup({ connected: false });
    world.connectAnswer = () => res({ error_class: "not_seller" }, 403);
    expect(await s.me.action(api.myslabsConnect.saveKey, { key: PASTED })).toEqual({
      ok: false,
      error: "That key works, but MySlabs says the account isn't an approved seller yet.",
    });
  });

  test("a key for a different account while slabs are held answers the account-switch sentence and changes nothing", async () => {
    const s = await setup();
    await startListing(s);
    await seedLinks(s, [{ listingKey: "R-A", status: "live", slabId: "11" }]);
    const before = await settingsRow(s);
    world.connectAnswer = () => res({ error_class: "account_switch" }, 409);
    expect(await s.me.action(api.myslabsConnect.saveKey, { key: PASTED })).toEqual({
      ok: false,
      error: "That key is for a different MySlabs account. Disconnect first, then connect the new one.",
    });
    expect(await settingsRow(s)).toEqual(before);
    expect(await linkStatuses(s)).toEqual(["R-A:live"]);
    expect((await s.me.query(api.myslabsConnect.connectionState, {})).connected).toBe(true);
    expect(world.events).toEqual(["connect"]);
  });

  test("an unconfigured deployment and a paused MySlabs answer a sentence without a request", async () => {
    const s = await setup({ connected: false });
    vi.stubEnv("MYSLABS_ENVIRONMENT", "");
    expect(await s.me.action(api.myslabsConnect.saveKey, { key: PASTED })).toEqual({
      ok: false,
      error: "MySlabs isn't hooked up on this NeonBinder yet.",
    });
    vi.stubEnv("MYSLABS_ENVIRONMENT", "production");
    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "myslabs");
    expect(await s.me.action(api.myslabsConnect.saveKey, { key: PASTED })).toEqual({
      ok: false,
      error: "MySlabs is on pause for now. Check back soon.",
    });
    expect(world.events).toEqual([]);
  });

  test("an empty or oversized paste is refused with a sentence before anything is sent", async () => {
    const s = await setup({ connected: false });
    for (const key of ["", "   ", "x".repeat(1025)]) {
      expect(await s.me.action(api.myslabsConnect.saveKey, { key })).toMatchObject({ ok: false });
    }
    expect(world.events).toEqual([]);
  });

  test("a second collector on the same seller account is held back and sees it", async () => {
    const s = await setup({ connected: false });
    expect(await s.me.action(api.myslabsConnect.saveKey, { key: PASTED })).toEqual({ ok: true });
    expect(await s.you.action(api.myslabsConnect.saveKey, { key: PASTED })).toEqual({ ok: true });
    expect((await s.me.query(api.myslabsConnect.connectionState, {})).sellerConflict).toBe(false);
    expect((await s.you.query(api.myslabsConnect.connectionState, {})).sellerConflict).toBe(true);
    await drainScheduled(s.t);
  });

  test("the pasted key and the bearer appear in no return and no log line", async () => {
    const s = await setup({ connected: false });
    const answers = [
      await s.me.action(api.myslabsConnect.saveKey, { key: PASTED }),
      await s.me.query(api.myslabsConnect.connectionState, {}),
    ];
    world.connectAnswer = () => res({ error_class: "invalid_client" }, 401);
    answers.push(await s.me.action(api.myslabsConnect.saveKey, { key: PASTED }));
    await drainScheduled(s.t);
    const everything = JSON.stringify(answers) + logged.join("\n");
    expect(everything).not.toContain(PASTED);
    expect(everything).not.toContain(BEARER);
  });
});

// ── Disconnect ───────────────────────────────────────────────────────────────

describe("disconnect", () => {
  test("takes every live slab down BEFORE the session is forgotten, then clears the token and keeps the settings", async () => {
    const s = await setup({ settings: { webhookToken: "X".repeat(43), connectedAt: NOW, minimumCents: 2500, allowOffers: false, shippingCents: 300 } });
    await seedLinks(s, [
      { listingKey: "R-A", status: "live", slabId: "101" },
      { listingKey: "R-B", status: "live", slabId: "102" },
      { listingKey: "R-C", status: "pending", slabId: "103" },
      { listingKey: "R-D", status: "ended", slabId: "104" },
      { listingKey: "R-E", status: "posting" },
    ]);
    const answer = await s.me.action(api.myslabsConnect.disconnect, {});
    expect(answer).toEqual({ ok: true, notEnded: 0 });

    // Order: both withdrawals, then the session. A pending slab and an ended one are never sent.
    expect(world.events).toEqual(["withdraw-101", "withdraw-102", "forget-session"]);
    // The bearer rides in the Authorization header, to MySlabs only.
    expect(world.deleteHeaders[0].authorization).toBe(`Bearer ${BEARER}`);

    // The webhook token is gone; the three settings stay.
    const row = await settingsRow(s);
    expect(row?.webhookToken).toBeUndefined();
    expect(row?.connectedAt).toBeUndefined();
    expect(row).toMatchObject({ minimumCents: 2500, allowOffers: false, shippingCents: 300 });
    const state = await s.me.query(api.myslabsConnect.connectionState, {});
    expect(state.connected).toBe(false);
    expect(state.webhookUrl).toBeNull();
    expect(state.settings).toEqual({ minimumCents: 2500, allowOffers: false, shippingCents: 300, minimumOfferPercent: 70 });

    // The profile forgets the account key and the sign-in.
    const profile = await s.t.run(async (ctx) => ctx.db.query("userProfiles").first());
    expect(profile?.marketplaceAccountIds?.myslabsAccountKey).toBeUndefined();

    // Link rows: ended and posting ones are deleted; the payment-pending one is kept.
    expect(await linkStatuses(s)).toEqual(["R-C:pending"]);
    await drainScheduled(s.t);
  });

  /** The card the seeded links sit on, a second card in its set, and the set's MySlabs sync record naming both. */
  async function seedHold(s: S, problems: "holdOnly" | "holdAndOwn") {
    return await s.t.run(async (ctx) => {
      const link = (await ctx.db.query("myslabsListingLinks").first())!;
      const card = (await ctx.db.get(link.cardId))!;
      const other = await ctx.db.insert("cardChecklist", { ...(card as Record<string, unknown>), _id: undefined, _creationTime: undefined, cardNumber: "2" } as never);
      const record = await ctx.db.insert("marketplaceListingSyncs", {
        ownerId: OWNER,
        variantId: card.selectorOptionId,
        platform: "myslabs",
        status: "idle",
        counts: { listed: 3, pushed: 0, zeroed: 0, skipped: 2 },
        problems: [
          { cardId: link.cardId, reason: "mayBeListed" },
          ...(problems === "holdAndOwn" ? [{ cardId: link.cardId, reason: "noPrice" as const }] : []),
          { cardId: other, reason: "noPrice" },
        ],
        problemsTotal: problems === "holdAndOwn" ? 3 : 2,
        conditionsPushed: [],
        lastUpdated: 0,
      });
      return { record, card: link.cardId, other };
    });
  }

  test("a purged posting link takes its mayBeListed hold off the sync record and recounts (NEO-774)", async () => {
    const s = await setup({ settings: {} });
    await seedLinks(s, [{ listingKey: "R-A", status: "posting" }]);
    const held = await seedHold(s, "holdOnly");
    expect(await s.me.action(api.myslabsConnect.disconnect, {})).toEqual({ ok: true, notEnded: 0 });
    expect(await linkStatuses(s)).toEqual([]);
    expect(await s.t.run((ctx) => ctx.db.get(held.record))).toMatchObject({
      problems: [{ cardId: held.other, reason: "noPrice" }],
      problemsTotal: 1,
      counts: { skipped: 1 },
    });
    // The collector has nothing left to press.
    expect(await s.me.mutation(api.listingDrainMyslabs.releaseMyslabsPosting, { cardId: held.card })).toMatchObject({ ok: false });
    await drainScheduled(s.t);
  });

  test("a duplicate sync record for the set never fails Disconnect, and each drops the hold (NEO-774)", async () => {
    const s = await setup({ settings: {} });
    await seedLinks(s, [{ listingKey: "R-A", status: "posting" }]);
    const held = await seedHold(s, "holdOnly");
    const twin = await s.t.run(async (ctx) => {
      const { _id, _creationTime, ...rest } = (await ctx.db.get(held.record))!;
      return await ctx.db.insert("marketplaceListingSyncs", rest);
    });
    expect(await s.me.action(api.myslabsConnect.disconnect, {})).toEqual({ ok: true, notEnded: 0 });
    expect(await linkStatuses(s)).toEqual([]);
    for (const id of [held.record, twin]) {
      expect(await s.t.run((ctx) => ctx.db.get(id))).toMatchObject({
        problems: [{ cardId: held.other, reason: "noPrice" }],
        problemsTotal: 1,
      });
    }
    await drainScheduled(s.t);
  });

  test("the card stays counted skipped while another of its problems is still on the record (NEO-774)", async () => {
    const s = await setup({ settings: {} });
    await seedLinks(s, [{ listingKey: "R-A", status: "posting" }]);
    const held = await seedHold(s, "holdAndOwn");
    await s.me.action(api.myslabsConnect.disconnect, {});
    expect(await s.t.run((ctx) => ctx.db.get(held.record))).toMatchObject({
      problems: [
        { cardId: held.card, reason: "noPrice" },
        { cardId: held.other, reason: "noPrice" },
      ],
      problemsTotal: 2,
      counts: { skipped: 2 },
    });
    await drainScheduled(s.t);
  });

  test("a link Disconnect keeps (live) keeps its card's hold: only a purged posting link drops one (NEO-774)", async () => {
    const s = await setup({ settings: {} });
    await seedLinks(s, [{ listingKey: "R-A", status: "live", slabId: "701" }]);
    world.slabStatus.set("701", 500);
    const held = await seedHold(s, "holdOnly");
    await s.me.action(api.myslabsConnect.disconnect, {});
    expect(await linkStatuses(s)).toEqual(["R-A:live"]);
    expect((await s.t.run((ctx) => ctx.db.get(held.record)))?.problems).toHaveLength(2);
    await drainScheduled(s.t);
  });

  test("a connect to another account, which drops every kept row, drops a posting link's hold too (NEO-774)", async () => {
    const s = await setup({ settings: {} });
    await seedLinks(s, [{ listingKey: "R-A", status: "posting" }]);
    const held = await seedHold(s, "holdOnly");
    await s.t.mutation(internal.myslabsConnect.purgeMyslabsLinksPage, { ownerId: OWNER, cursor: null, dropHeld: true });
    expect(await linkStatuses(s)).toEqual([]);
    expect(await s.t.run((ctx) => ctx.db.get(held.record))).toMatchObject({ problemsTotal: 1, counts: { skipped: 1 } });
  });

  test("a slab MySlabs no longer has (404) counts as taken down", async () => {
    const s = await setup({ settings: { webhookToken: "Y".repeat(43) } });
    await seedLinks(s, [{ listingKey: "R-A", status: "live", slabId: "201" }]);
    world.slabStatus.set("201", 404);
    expect(await s.me.action(api.myslabsConnect.disconnect, {})).toEqual({ ok: true, notEnded: 0 });
    expect(await linkStatuses(s)).toEqual([]);
  });

  test("a slab MySlabs refuses to delete stays live, is counted, and its link row is kept", async () => {
    const s = await setup({ settings: { webhookToken: "Z".repeat(43) } });
    await seedLinks(s, [
      { listingKey: "R-A", status: "live", slabId: "301" },
      { listingKey: "R-B", status: "live", slabId: "302" },
    ]);
    world.slabStatus.set("302", 500);
    expect(await s.me.action(api.myslabsConnect.disconnect, {})).toEqual({ ok: true, notEnded: 1 });
    expect(await linkStatuses(s)).toEqual(["R-B:live"]);
    // The session still went: the collector ends the leftover on MySlabs.
    expect(world.events).toContain("forget-session");
  });

  test("a session that will not delete changes nothing more: the token and the account key stay", async () => {
    const s = await setup({ settings: { webhookToken: "Q".repeat(43), connectedAt: NOW } });
    await seedLinks(s, [{ listingKey: "R-A", status: "live", slabId: "401" }]);
    world.failBrowserDelete = true;
    expect(await s.me.action(api.myslabsConnect.disconnect, {})).toEqual({ ok: false, notEnded: 0 });
    expect(world.events).toEqual(["withdraw-401", "forget-session"]);
    expect((await settingsRow(s))?.webhookToken).toBe("Q".repeat(43));
    const profile = await s.t.run(async (ctx) => ctx.db.query("userProfiles").first());
    expect(profile?.marketplaceAccountIds?.myslabsAccountKey).toBe(ACCOUNT_KEY);
    expect((await s.me.query(api.myslabsConnect.connectionState, {})).connected).toBe(true);
    // The withdrawn slab is marked ended; nothing was deleted.
    expect(await linkStatuses(s)).toEqual(["R-A:ended"]);
  });

  test("it stops listing first: the queue is cleared and the listing row no longer pushes", async () => {
    const s = await setup({ settings: {} });
    await startListing(s);
    await s.me.action(api.myslabsConnect.disconnect, {});
    const state = await s.t.run(async (ctx) => ctx.db.query("marketplaceListingStates").first());
    expect(state?.listingStartedAt).toBeUndefined();
    await drainScheduled(s.t);
  });

  test("another collector's links are never taken down", async () => {
    const s = await setup({ settings: {} });
    await seedLinks(s, [{ listingKey: "R-A", status: "live", slabId: "501" }]);
    // The stranger disconnects: nothing of the owner's is touched.
    await s.you.action(api.myslabsConnect.disconnect, {});
    expect(world.events.filter((e) => e.startsWith("withdraw"))).toEqual([]);
    expect(await linkStatuses(s)).toEqual(["R-A:live"]);
    await drainScheduled(s.t);
  });

  test("the bearer never reaches a log line", async () => {
    const s = await setup({ settings: {} });
    await seedLinks(s, [{ listingKey: "R-A", status: "live", slabId: "601" }]);
    await s.me.action(api.myslabsConnect.disconnect, {});
    expect(logged.join("\n")).not.toContain(BEARER);
    expect(logged.join("\n")).not.toContain("601");
  });
});
