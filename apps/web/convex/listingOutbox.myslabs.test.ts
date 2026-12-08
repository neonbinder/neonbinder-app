/**
 * NEO-749 (B1) — MySlabs is a known listing platform that is NOT yet
 * reachable: wired through the outbox, the drain gate, the poll and the
 * status screens, with every platform branch answering for MySlabs itself,
 * never BuySportsCards' or eBay's. Nothing here builds a MySlabs listing.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import {
  LISTING_CREDENTIAL_SITE,
  LISTING_PLATFORMS,
  carriesPlatformRef,
  enqueueListingCards,
  kickOwnerDrains,
  listingCredentialOf,
  platformOnStatusScreens,
  platformReachable,
  pushesCountsNow,
  sellerAccountHolder,
} from "./listingOutbox";
import { drainOwnerImpl, type DrainCtx } from "./listingDrain";
import { drainMyslabsOwnerImpl } from "./listingDrainMyslabs";
import {
  ORDER_READ_VERSION,
  awaitingShipment,
  isFinalOrderStatus,
  pollOwnerImpl,
  saleDisposition,
  type PollCtx,
} from "./listingSales";
import { orderOnPickList, orderShipped } from "./lib/pickLines";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "collector_myslabs_001" };
const OTHER = "collector_myslabs_002";
const NOW = 1_700_000_000_000;
const KEY = "a".repeat(64);

beforeEach(() => {
  vi.stubEnv("CONVEX_SITE_URL", "https://example.convex.site");
  vi.stubEnv("MYSLABS_ENVIRONMENT", "production");
  vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "");
  vi.stubEnv("TESTING_RESET_SECRET", "");
});
afterEach(() => vi.unstubAllEnvs());

async function setup() {
  const t = convexTest(schema, modules);
  const fx = await seedCollectionCatalog(t);
  return { t, fx, me: t.withIdentity(ME) };
}
type S = Awaited<ReturnType<typeof setup>>;

async function startMyslabs(s: S, over: { throttledUntil?: number; owner?: string; accountKey?: string } = {}) {
  const ownerId = over.owner ?? ME.subject;
  await s.t.run(async (ctx) => {
    await ctx.db.insert("marketplaceListingStates", {
      ownerId,
      platform: "myslabs",
      listingStartedAt: NOW,
      ...(over.throttledUntil !== undefined ? { throttledUntil: over.throttledUntil } : {}),
      ...(over.accountKey !== undefined ? { platformAccountId: over.accountKey } : {}),
      lastUpdated: NOW,
    });
    await ctx.db.insert("userProfiles", {
      userId: ownerId,
      siteCredentials: [{ site: "myslabs", hasCredentials: true }],
      marketplaceAccountIds: { myslabsAccountKey: over.accountKey ?? KEY },
    } as never);
  });
}
/** Patches the owner's MySlabs state row. (Never call `stateOf` inside a `t.run`: it opens its own.) */
async function patchState(s: S, patch: { drainScheduledAt?: number; drainRequested?: boolean }) {
  await s.t.run(async (ctx) => {
    const row = await ctx.db
      .query("marketplaceListingStates")
      .withIndex("by_owner_platform", (q) => q.eq("ownerId", ME.subject).eq("platform", "myslabs"))
      .unique();
    if (row) await ctx.db.patch(row._id, patch);
  });
}
const stateOf = (s: S, ownerId = ME.subject) =>
  s.t.run(async (ctx) =>
    ctx.db
      .query("marketplaceListingStates")
      .withIndex("by_owner_platform", (q) => q.eq("ownerId", ownerId).eq("platform", "myslabs"))
      .unique(),
  );

describe("MySlabs as a listing platform", () => {
  test("is listed last and signs in under site myslabs", () => {
    expect([...LISTING_PLATFORMS]).toEqual(["bsc", "ebay", "myslabs"]);
    expect(LISTING_CREDENTIAL_SITE.myslabs).toBe("myslabs");
  });

  test("is reachable only when wired and not paused; the other platforms ignore its wiring", () => {
    expect(platformReachable("myslabs")).toBe(true);
    vi.stubEnv("MYSLABS_ENVIRONMENT", "");
    expect(platformReachable("myslabs")).toBe(false);
    expect(platformReachable("bsc")).toBe(true);
    vi.stubEnv("MYSLABS_ENVIRONMENT", "production");
    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "myslabs");
    expect(platformReachable("myslabs")).toBe(false);
    expect(platformReachable("bsc")).toBe(true);
  });

  test("an unwired MySlabs row does not push counts now, a wired one does", () => {
    const row = { platform: "myslabs" as const, listingStartedAt: NOW, dormant: undefined, testListingOff: undefined };
    expect(pushesCountsNow(row)).toBe(true);
    vi.stubEnv("MYSLABS_ENVIRONMENT", "");
    expect(pushesCountsNow(row)).toBe(false);
  });

  test("a platform stays on the status screens, MySlabs only once wired", () => {
    expect(platformOnStatusScreens("bsc")).toBe(true);
    expect(platformOnStatusScreens("ebay")).toBe(true);
    expect(platformOnStatusScreens("myslabs")).toBe(true);
    vi.stubEnv("MYSLABS_ENVIRONMENT", "");
    expect(platformOnStatusScreens("myslabs")).toBe(false);
    expect(platformOnStatusScreens("bsc")).toBe(true);
    expect(platformOnStatusScreens("ebay")).toBe(true);
  });

  test("carries every catalog card, with no marketplace id (NB keys its own SKU)", () => {
    expect(carriesPlatformRef({ platformData: {} }, "myslabs")).toBe(true);
    expect(carriesPlatformRef({ platformData: {} }, "bsc")).toBe(false);
  });

  test("an owner listing on BSC and MySlabs is queued for both; a bare card only for MySlabs", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      for (const platform of ["bsc", "myslabs"] as const) {
        await ctx.db.insert("marketplaceListingStates", { ownerId: ME.subject, platform, listingStartedAt: NOW, lastUpdated: NOW });
      }
      await ctx.db.patch(s.fx.gooden1, { platformData: {} });
      await enqueueListingCards(ctx as never, { ownerId: ME.subject, cardIds: [s.fx.gooden1, s.fx.strawberry2] });
    });
    const rows = await s.t.run(async (ctx) => await ctx.db.query("listingOutbox").collect());
    const of = (id: string) => rows.filter((r) => r.cardId === id).map((r) => r.platform).sort();
    expect(of(s.fx.gooden1)).toEqual(["myslabs"]);
    expect(of(s.fx.strawberry2)).toEqual(["bsc", "myslabs"]);
  });

  test("a kick on an unwired deployment keeps the MySlabs queue and schedules no drain", async () => {
    const s = await setup();
    await startMyslabs(s);
    await s.t.run(async (ctx) => {
      await enqueueListingCards(ctx as never, { ownerId: ME.subject, cardIds: [s.fx.gooden1] });
    });
    vi.stubEnv("MYSLABS_ENVIRONMENT", "");
    const kicks = await s.t.run(async (ctx) => await kickOwnerDrains(ctx as never, ME.subject));
    expect(kicks).toEqual(["notListing"]);
    expect(await s.t.run(async (ctx) => await ctx.db.query("listingOutbox").collect())).toHaveLength(1);
    const scheduled = await s.t.run(async (ctx) => await ctx.db.system.query("_scheduled_functions").collect());
    expect(scheduled.filter((f) => f.name.includes("drainOwner"))).toEqual([]);
  });
});

describe("the MySlabs seller account", () => {
  test("listingCredentialOf reads the account key as the seller id; BSC and eBay read their own", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      await ctx.db.insert("userProfiles", {
        userId: ME.subject,
        marketplaceAccountIds: { bscSellerId: "bsc-seller", ebayUserId: "EB-7", myslabsAccountKey: KEY },
        siteCredentials: [{ site: "myslabs", hasCredentials: true }],
      } as never);
    });
    const of = async (platform: "bsc" | "ebay" | "myslabs") =>
      await s.t.run(async (ctx) => await listingCredentialOf(ctx, ME.subject, platform));
    expect(await of("myslabs")).toEqual({ hasCredentials: true, needsReauth: false, sellerId: KEY });
    expect((await of("bsc")).sellerId).toBe("bsc-seller");
    expect((await of("ebay")).sellerId).toBe("EB-7");
  });

  test("no account key reads as no seller id, never another platform's", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      await ctx.db.insert("userProfiles", {
        userId: ME.subject,
        marketplaceAccountIds: { bscSellerId: "bsc-seller", ebayUserId: "EB-7" },
      } as never);
    });
    const cred = await s.t.run(async (ctx) => await listingCredentialOf(ctx, ME.subject, "myslabs"));
    expect(cred.sellerId).toBeNull();
  });

  test("one NB owner per MySlabs account: another owner's listing row holds it, a stopped one does not", async () => {
    const s = await setup();
    await startMyslabs(s, { owner: OTHER, accountKey: KEY });
    const holder = await s.t.run(async (ctx) => await sellerAccountHolder(ctx, "myslabs", KEY, ME.subject));
    expect(holder?.ownerId).toBe(OTHER);
    // The same key is no conflict on another platform.
    expect(await s.t.run(async (ctx) => await sellerAccountHolder(ctx, "ebay", KEY, ME.subject))).toBeNull();
    await s.t.run(async (ctx) => {
      const row = await ctx.db
        .query("marketplaceListingStates")
        .withIndex("by_owner_platform", (q) => q.eq("ownerId", OTHER).eq("platform", "myslabs"))
        .unique();
      if (row) await ctx.db.patch(row._id, { listingStartedAt: undefined });
    });
    expect(await s.t.run(async (ctx) => await sellerAccountHolder(ctx, "myslabs", KEY, ME.subject))).toBeNull();
  });

  test("the conflict is enforced on a testing deployment too (the fake gives each namespace its own key)", async () => {
    const s = await setup();
    await startMyslabs(s, { owner: OTHER, accountKey: KEY });
    vi.stubEnv("TESTING_RESET_SECRET", "armed");
    const holder = await s.t.run(async (ctx) => await sellerAccountHolder(ctx, "myslabs", KEY, ME.subject));
    expect(holder?.ownerId).toBe(OTHER);
  });

  test("setMarketplaceAccountIdInternal stores a MySlabs account key on its own field", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      await ctx.db.insert("userProfiles", { userId: ME.subject, marketplaceAccountIds: { bscSellerId: "bsc-seller" } });
    });
    await s.t.mutation(internal.userProfile.setMarketplaceAccountIdInternal, {
      userId: ME.subject,
      site: "myslabs",
      accountId: KEY,
    });
    const profile = await s.t.run(async (ctx) =>
      ctx.db.query("userProfiles").withIndex("by_user", (q) => q.eq("userId", ME.subject)).unique(),
    );
    expect(profile?.marketplaceAccountIds).toEqual({ bscSellerId: "bsc-seller", myslabsAccountKey: KEY });
    // The profile read still validates with the new field stored, and never ships it.
    const read = await s.me.query(api.userProfile.getUserProfile, {});
    expect(read?.marketplaceAccountIds).toEqual({ bscSellerId: "bsc-seller" });
    expect(JSON.stringify(read)).not.toContain(KEY);
  });
});

describe("claimDrain on MySlabs", () => {
  const claim = (s: S, token = "lease-1") =>
    s.t.mutation(internal.listingDrain.claimDrain, { ownerId: ME.subject, platform: "myslabs", leaseToken: token });

  test("claims a wired, connected, unthrottled owner", async () => {
    const s = await setup();
    await startMyslabs(s);
    expect(await claim(s)).toEqual({ claimed: true });
    expect((await stateOf(s))?.drainLeaseToken).toBe("lease-1");
  });

  test("an unwired deployment drains nothing, and drops the latch", async () => {
    const s = await setup();
    await startMyslabs(s);
    await patchState(s, { drainScheduledAt: NOW, drainRequested: true });
    vi.stubEnv("MYSLABS_ENVIRONMENT", "");
    expect(await claim(s)).toEqual({ claimed: false, reason: "off" });
    const row = await stateOf(s);
    expect(row?.drainLeaseToken).toBeUndefined();
    expect(row?.drainScheduledAt).toBeUndefined();
    expect(row?.drainRequested).toBeUndefined();
  });

  test("refuses until throttledUntil, dropping the latch and taking no lease", async () => {
    const s = await setup();
    await startMyslabs(s, { throttledUntil: Date.now() + 10 * 60_000 });
    await patchState(s, { drainScheduledAt: NOW, drainRequested: true });
    expect(await claim(s)).toEqual({ claimed: false, reason: "throttled" });
    const row = await stateOf(s);
    expect(row?.drainLeaseToken).toBeUndefined();
    expect(row?.drainScheduledAt).toBeUndefined();
    expect(row?.drainRequested).toBeUndefined();
    // The stamp itself is left for the platform's own clock to pass.
    expect(row?.throttledUntil).toBeGreaterThan(Date.now());
  });

  test("a throttle in the past is just old: the claim goes through", async () => {
    const s = await setup();
    await startMyslabs(s, { throttledUntil: Date.now() - 1000 });
    expect(await claim(s)).toEqual({ claimed: true });
  });

  test("a saved key that needs renewing is refused as needsReauth, before any throttle word", async () => {
    const s = await setup();
    await startMyslabs(s, { throttledUntil: Date.now() + 60_000 });
    await s.t.run(async (ctx) => {
      const profile = await ctx.db.query("userProfiles").first();
      if (profile) await ctx.db.patch(profile._id, { siteCredentials: [{ site: "myslabs", hasCredentials: true, needsReauth: true }] });
    });
    expect(await claim(s)).toEqual({ claimed: false, reason: "needsReauth" });
  });
});

describe("the MySlabs drain entry", () => {
  /** A ctx that runs against the test database. */
  const ctxOf = (s: S): DrainCtx => ({
    runQuery: ((ref: never, args: never) => (s.t.query as (r: unknown, a: unknown) => Promise<unknown>)(ref, args)) as DrainCtx["runQuery"],
    runMutation: ((ref: never, args: never) => (s.t.mutation as (r: unknown, a: unknown) => Promise<unknown>)(ref, args)) as DrainCtx["runMutation"],
    runAction: (() => {
      throw new Error("a drain with nothing to claim must not call out");
    }) as DrainCtx["runAction"],
  });

  test("drainOwnerImpl dispatches MySlabs to its own walk: the claim is MySlabs', never BSC's or eBay's", async () => {
    const s = await setup();
    await startMyslabs(s);
    const report = await drainOwnerImpl(ctxOf(s), { ownerId: ME.subject, platform: "myslabs" });
    // Claimed, nothing queued: it walks no variant and finishes.
    expect(report).toEqual({ claimed: true, variants: [], stoppedFor: "done" });
    expect(await drainMyslabsOwnerImpl(ctxOf(s), { ownerId: ME.subject, platform: "myslabs" })).toEqual(report);
  });

  test("an unwired deployment claims nothing, and makes no call to MySlabs", async () => {
    const s = await setup();
    await startMyslabs(s);
    vi.stubEnv("MYSLABS_ENVIRONMENT", "");
    expect(await drainOwnerImpl(ctxOf(s), { ownerId: ME.subject, platform: "myslabs" })).toEqual({
      claimed: false,
      variants: [],
      stoppedFor: "notClaimed",
    });
  });

  test("a throttled owner claims nothing and says why", async () => {
    const s = await setup();
    await startMyslabs(s, { throttledUntil: Date.now() + 60_000 });
    expect(await drainOwnerImpl(ctxOf(s), { ownerId: ME.subject, platform: "myslabs" })).toEqual({
      claimed: false,
      variants: [],
      stoppedFor: "throttled",
    });
  });
});

describe("MySlabs sales words", () => {
  test("only a PAID MySlabs order is a sale (NEO-749 B3); a payment pending, a non-payment and any other word lower nothing and are never on the Pick List or to ship", () => {
    const open = [{ applied: true }] as never;
    expect(saleDisposition("myslabs", "PAID")).toBe("sale");
    expect(saleDisposition("myslabs", "NON_PAYMENT")).toBe("cancelled");
    for (const status of ["PAYMENT_PENDING", "SHIPPED", "READY_TO_SHIP", "FULFILLED", "SOLD", ""]) {
      expect(saleDisposition("myslabs", status)).toBe("unknown");
      expect(awaitingShipment("myslabs", status, open)).toBe(false);
      expect(orderOnPickList({ platform: "myslabs", status, items: open })).toBe(false);
    }
    // No status word makes a MySlabs order shipped: only its lines' Pulled marks do.
    for (const status of ["PAID", "NON_PAYMENT", "PAYMENT_PENDING", ""]) expect(orderShipped("myslabs", status, open)).toBe(false);
    expect(isFinalOrderStatus("PAID", "myslabs")).toBe(true);
    expect(isFinalOrderStatus("PAYMENT_PENDING", "myslabs")).toBe(false);
    expect(awaitingShipment("myslabs", "PAID", open)).toBe(true);
    expect(orderOnPickList({ platform: "myslabs", status: "PAID", items: open })).toBe(true);
  });

  test("a paid MySlabs order ships once every line is pulled (NEO-749): off the Pick List and out of Out the Door; one line unpulled holds it", () => {
    const pulled = { applied: true, pulledAt: 5 };
    const open = { applied: true };
    expect(awaitingShipment("myslabs", "PAID", [pulled] as never)).toBe(false);
    expect(orderOnPickList({ platform: "myslabs", status: "PAID", items: [pulled] as never })).toBe(false);
    expect(orderShipped("myslabs", "PAID", [pulled] as never)).toBe(true);
    expect(awaitingShipment("myslabs", "PAID", [pulled, open] as never)).toBe(true);
    expect(orderOnPickList({ platform: "myslabs", status: "PAID", items: [pulled, open] as never })).toBe(true);
    // A cancelled word is still not to ship, pulled or not.
    expect(awaitingShipment("myslabs", "NON_PAYMENT", [pulled] as never)).toBe(false);
  });

  test("BSC and eBay keep their own words", () => {
    expect(saleDisposition("bsc", "READY_TO_SHIP")).toBe("sale");
    expect(saleDisposition("ebay", "PAID")).toBe("sale");
    expect(orderShipped("bsc", "SHIPPED", [])).toBe(true);
    expect(orderShipped("ebay", "FULFILLED", [])).toBe(true);
    expect(orderShipped("bsc", "FULFILLED", [])).toBe(false);
  });

  test("its order read is version 1", () => {
    expect(ORDER_READ_VERSION.myslabs).toBe(1);
  });

  test("the poll for a MySlabs owner with no usable key ends with MySlabs' own sentence: stamped, nothing stored, no BSC session", async () => {
    const s = await setup();
    await startMyslabs(s);
    const ctx: PollCtx = {
      runQuery: ((ref: never, args: never) => (s.t.query as (r: unknown, a: unknown) => Promise<unknown>)(ref, args)) as PollCtx["runQuery"],
      runMutation: ((ref: never, args: never) => (s.t.mutation as (r: unknown, a: unknown) => Promise<unknown>)(ref, args)) as PollCtx["runMutation"],
      // Only the MySlabs token read is an action here; it fails, so the poll ends there.
      runAction: ((_ref: never) => {
        throw new Error("no token");
      }) as PollCtx["runAction"],
    };
    const report = await pollOwnerImpl(ctx, { ownerId: ME.subject, platform: "myslabs" });
    expect(report).toEqual({
      ordersRead: 0,
      ordersStored: 0,
      linesApplied: 0,
      cursorAt: null,
      error: "NeonBinder couldn't reach your MySlabs account. Add your MySlabs key again in Profile → Credentials → MySlabs.",
    });
    expect((await stateOf(s))?.lastPolledAt).toBeGreaterThan(0);
    expect(await s.t.run(async (c) => await c.db.query("marketplaceSales").collect())).toEqual([]);
  });
});

describe("the belowMinimum summary", () => {
  async function recordFor(s: S, platform: "bsc" | "myslabs") {
    const variantId = s.fx.baseId;
    await s.t.run(async (ctx) => {
      await ctx.db.insert("marketplaceListingStates", { ownerId: ME.subject, platform, listingStartedAt: NOW, lastUpdated: NOW });
      await ctx.db.insert("marketplaceListingSyncs", {
        ownerId: ME.subject,
        variantId,
        platform,
        status: "running",
        leaseToken: "lease-x",
        leaseExpiresAt: NOW + 10 * 60_000,
        problems: [],
        conditionsPushed: [],
        lastUpdated: NOW,
      });
    });
    return variantId;
  }

  test("finishVariant stores the count on the sync record, at the top level; a later run without it clears it", async () => {
    const s = await setup();
    const variantId = await recordFor(s, "myslabs");
    const finish = (belowMinimum?: number) =>
      s.t.mutation(internal.listingDrain.finishVariant, {
        ownerId: ME.subject,
        platform: "myslabs",
        variantId,
        leaseToken: "lease-x",
        outcome: {
          kind: "ok",
          counts: { listed: 1, pushed: 1, zeroed: 0, skipped: 0 },
          ...(belowMinimum !== undefined ? { belowMinimum } : {}),
          problems: [],
          problemsTotal: 0,
          conditionsPushed: [],
        },
        clear: [],
        repoint: [],
      });
    expect((await finish(7)).recorded).toBe(true);
    const record = () => s.t.run(async (ctx) => await ctx.db.query("marketplaceListingSyncs").first());
    expect((await record())?.belowMinimum).toBe(7);
    expect((await record())?.counts).toEqual({ listed: 1, pushed: 1, zeroed: 0, skipped: 0 });
    // A fresh lease: the next run's finish replaces the summary.
    await s.t.run(async (ctx) => {
      const r = await ctx.db.query("marketplaceListingSyncs").first();
      if (r) await ctx.db.patch(r._id, { status: "running", leaseToken: "lease-x", leaseExpiresAt: NOW + 10 * 60_000 });
    });
    expect((await finish()).recorded).toBe(true);
    expect((await record())?.belowMinimum).toBeUndefined();
  });

  test("Sync status sums it over the platform's sets, and leaves it off a platform that has none", async () => {
    const s = await setup();
    await startMyslabs(s);
    await s.t.run(async (ctx) => {
      await ctx.db.insert("marketplaceListingStates", { ownerId: ME.subject, platform: "bsc", listingStartedAt: NOW, lastUpdated: NOW });
      for (const [variantId, belowMinimum] of [[s.fx.baseId, 3], [s.fx.insertsTypeId, 4]] as const) {
        await ctx.db.insert("marketplaceListingSyncs", {
          ownerId: ME.subject,
          variantId,
          platform: "myslabs",
          status: "idle",
          problems: [],
          conditionsPushed: [],
          belowMinimum,
          lastUpdated: NOW,
        });
      }
      await ctx.db.insert("marketplaceListingSyncs", {
        ownerId: ME.subject,
        variantId: s.fx.baseId,
        platform: "bsc",
        status: "idle",
        problems: [],
        conditionsPushed: [],
        lastUpdated: NOW,
      });
    });
    const status = await s.me.query(api.listingSync.syncStatus, {});
    const by = Object.fromEntries(status.platforms.map((p) => [p.platform, p]));
    expect(by.myslabs.belowMinimum).toBe(7);
    expect("belowMinimum" in by.bsc).toBe(false);
    expect("belowMinimum" in by.ebay).toBe(false);
  });

  test("Sync status leaves MySlabs out until the deployment is wired to it", async () => {
    const s = await setup();
    expect((await s.me.query(api.listingSync.syncStatus, {})).platforms.map((p) => p.platform)).toEqual(["bsc", "ebay", "myslabs"]);
    vi.stubEnv("MYSLABS_ENVIRONMENT", "");
    expect((await s.me.query(api.listingSync.syncStatus, {})).platforms.map((p) => p.platform)).toEqual(["bsc", "ebay"]);
  });
});
