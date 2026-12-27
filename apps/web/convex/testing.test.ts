// Unit tests for the `resetMyTestState` action (NEO-552: was a mutation). Verifies caller-scoped
// deletes across publicProfiles / userProfiles / prizePool and (NEO-358) the
// caller's collection tables, the auth gate
// (must be signed in), and the production fail-closed gate (it throws
// unless TESTING_RESET_SECRET is present on the deployment).

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema, { MATCH_REFERENCE_TIER } from "./schema";
import type { Id } from "./_generated/dataModel";
import { __resetContractCache } from "./credentials";
import { RESET_COPIES_PER_BATCH, SEED_BSC_SELLER_CONFLICT_REASON, TEST_USAGE_SNAPSHOT } from "./testing";
import { EBAY_NO_SHIPPING_SERVICE_REFUSAL } from "../lib/marketplace/listing-copy";
import { insertTestCard } from "../lib/testing/card-row";
import { cancelScheduled, drainScheduled } from "../lib/testing/drain-scheduled";
import { VISIT_GAP_MS } from "./dashboard";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { priceEveryVariant } from "../lib/testing/common-prices";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const USER_A = "user_aaaabbbbcccc";
const USER_B = "user_ddddeeeeffff";

beforeEach(() => {
  // Enabling flag — present on dev/preview, absent on prod.
  process.env.TESTING_RESET_SECRET = "test-enabled";
});

afterEach(() => {
  delete process.env.TESTING_RESET_SECRET;
});

async function seedUser(
  t: ReturnType<typeof convexTest>,
  userId: string,
): Promise<void> {
  await t.run(async (ctx) => {
    await ctx.db.insert("publicProfiles", {
      userId,
      username: userId,
      createdAt: 0,
      updatedAt: 0,
    });
    await ctx.db.insert("userProfiles", {
      userId,
      // NEO-96: preferences.defaultSport was dropped (zero readers).
      preferences: { defaultYear: 2024 },
    });
    await ctx.db.insert("prizePool", {
      userId,
      prizeName: "test-prize",
      percentage: 10,
      createdAt: 0,
      updatedAt: 0,
    });
    // NEO-358: one copy in a Main binder, and one set being built. The
    // catalog rows they point at are shared reference data the reset never
    // touches.
    // NEO-363 — a card cannot exist without a sport above it.
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: `Sport ${userId}`,
      platformData: {},
      lastUpdated: 0,
    });
    const setId = await ctx.db.insert("selectorOptions", {
      level: "setName",
      value: `Set ${userId}`,
      parentId: sportId,
      platformData: {},
      lastUpdated: 0,
    });
    const variantId = await ctx.db.insert("selectorOptions", {
      level: "variantType",
      value: "Base",
      parentId: setId,
      platformData: {},
      lastUpdated: 0,
    });
    const cardId = await insertTestCard(ctx, {
      selectorOptionId: variantId,
      cardNumber: "1",
      cardName: "Card",
      platformData: {},
      sortOrder: 0,
      lastUpdated: 0,
    });
    const homeId = await ctx.db.insert("collectionContainers", {
      ownerId: userId,
      kind: "binder",
      system: "main",
      name: "Main",
      lastUpdated: 0,
    });
    await ctx.db.insert("collectionCopies", {
      ownerId: userId,
      cardId,
      variantId,
      setId,
      homeId,
      quantity: 1,
      lastUpdated: 0,
    });
    // NEO-401 — a smart binder's stored fits, drained with its container.
    await ctx.db.insert("collectionBinderFits", {
      ownerId: userId,
      binderId: homeId,
      cardId,
      variantId,
      order: 0,
      generation: 1,
    });
    await ctx.db.insert("collectionBinderFitsState", {
      ownerId: userId,
      binderId: homeId,
      computedAt: 0,
      supported: true,
      complete: true,
      count: 1,
    });
    await ctx.db.insert("collectionBuildingSets", {
      ownerId: userId,
      setId,
      lastUpdated: 0,
    });
    await ctx.db.insert("variantCommonPrices", {
      ownerId: userId,
      variantId,
      priceCents: 25,
      lastUpdated: 0,
    });
    // NEO-370 — one row in each listing table.
    await ctx.db.insert("listingOutbox", {
      ownerId: userId,
      platform: "bsc",
      cardId,
      variantId,
      seq: 1,
      changedAt: 0,
    });
    await ctx.db.insert("marketplaceListingSyncs", {
      ownerId: userId,
      variantId,
      platform: "bsc",
      status: "idle",
      problems: [],
      conditionsPushed: ["near_mint"],
      // NEO-415: the run's steps ride on the row, so the row's delete clears them.
      progress: { runStartedAt: 0, steps: [{ kind: "read", condition: "Near Mint", status: "done", finishedAt: 0 }] },
      lastUpdated: 0,
    });
    await ctx.db.insert("marketplaceListingStates", {
      ownerId: userId,
      platform: "bsc",
      lastUpdated: 0,
    });
    // NEO-759 — the stored listed total.
    await ctx.db.insert("marketplaceListedTotals", {
      ownerId: userId,
      platform: "bsc",
      listed: 3,
      lastUpdated: 0,
    });
    // NEO-536 / NEO-720 — a report of that set: a sync request, counted with
    // the requests (not the listing tables).
    await ctx.db.insert("requests", {
      ownerId: userId,
      kind: "sync",
      state: "open",
      label: "Set",
      openedAt: 0,
      activityAt: 0,
      messageCount: 0,
      collectorUnread: false,
      crewUnread: false,
      subject: { variantId, platform: "bsc" },
      detail: { cards: [{ cardId, reason: "noLink" }], heldBack: 1 },
      lastUpdated: 0,
    });
    await ctx.db.insert("marketplaceSales", {
      ownerId: userId,
      platform: "bsc",
      orderId: `order-${userId}`,
      orderNo: "1001",
      orderDate: 0,
      status: "READY_TO_SHIP",
      totals: { totalCents: 25 },
      items: [
        {
          platformCardId: "bsc-card-1",
          cardId,
          condition: "near_mint",
          quantity: 1,
          priceCents: 25,
          applied: false,
        },
      ],
      firstSeenAt: 0,
      lastUpdated: 0,
    });
  });
}

async function countRows(
  t: ReturnType<typeof convexTest>,
  userId: string,
): Promise<{
  publicProfiles: number;
  userProfiles: number;
  prizePool: number;
  collectionCopies: number;
  collectionContainers: number;
  collectionBuildingSets: number;
  variantCommonPrices: number;
  binderFits: number;
  listing: number;
}> {
  return t.run(async (ctx) => {
    const pp = (await ctx.db.query("publicProfiles").collect()).filter(
      (r) => r.userId === userId,
    );
    const up = (await ctx.db.query("userProfiles").collect()).filter(
      (r) => r.userId === userId,
    );
    const pz = (await ctx.db.query("prizePool").collect()).filter(
      (r) => r.userId === userId,
    );
    const cc = (await ctx.db.query("collectionCopies").collect()).filter(
      (r) => r.ownerId === userId,
    );
    const ct = (await ctx.db.query("collectionContainers").collect()).filter(
      (r) => r.ownerId === userId,
    );
    const bs = (await ctx.db.query("collectionBuildingSets").collect()).filter(
      (r) => r.ownerId === userId,
    );
    const vp = (await ctx.db.query("variantCommonPrices").collect()).filter(
      (r) => r.ownerId === userId,
    );
    const bf =
      (await ctx.db.query("collectionBinderFits").collect()).filter((r) => r.ownerId === userId).length +
      (await ctx.db.query("collectionBinderFitsState").collect()).filter((r) => r.ownerId === userId).length;
    let listing = 0;
    for (const table of [
      "listingOutbox",
      "marketplaceListingSyncs",
      "marketplaceListingStates",
      "marketplaceListedTotals",
      "marketplaceSales",
    ] as const) {
      listing += (await ctx.db.query(table).collect()).filter((r) => r.ownerId === userId).length;
    }
    const requests = (await ctx.db.query("requests").collect()).filter((r) => r.ownerId === userId).length;
    return {
      publicProfiles: pp.length,
      userProfiles: up.length,
      prizePool: pz.length,
      collectionCopies: cc.length,
      collectionContainers: ct.length,
      collectionBuildingSets: bs.length,
      variantCommonPrices: vp.length,
      binderFits: bf,
      listing,
      requests,
    };
  });
}

describe("resetMyTestState", () => {
  test("deletes the caller's own rows across every per-user table", async () => {
    const t = convexTest(schema, modules);
    await seedUser(t, USER_A);

    const result = await t
      .withIdentity({ subject: USER_A })
      .action(api.testing.resetMyTestState, {});

    expect(result).toEqual({
      publicProfiles: 1,
      userProfiles: 1,
      prizePool: 1,
      collectionCopies: 1,
      collectionWants: 0,
      cardRequests: 1,
      collectionContainers: 1,
      collectionBuildingSets: 1,
      variantCommonPrices: 1,
      marketplaceListing: 5,
      fakeBscNamespaceReset: false,
    });
    expect(await countRows(t, USER_A)).toEqual({
      publicProfiles: 0,
      // NEO-976: the reset answers "no" to sharing photos, on a fresh row.
      userProfiles: 1,
      prizePool: 0,
      collectionCopies: 0,
      collectionContainers: 0,
      collectionBuildingSets: 0,
      variantCommonPrices: 0,
      binderFits: 0,
      listing: 0,
      requests: 0,
    });
  });

  test("leaves other users' rows untouched", async () => {
    const t = convexTest(schema, modules);
    await seedUser(t, USER_A);
    await seedUser(t, USER_B);

    await t
      .withIdentity({ subject: USER_A })
      .action(api.testing.resetMyTestState, {});

    expect(await countRows(t, USER_A)).toEqual({
      publicProfiles: 0,
      // NEO-976: the reset answers "no" to sharing photos, on a fresh row.
      userProfiles: 1,
      prizePool: 0,
      collectionCopies: 0,
      collectionContainers: 0,
      collectionBuildingSets: 0,
      variantCommonPrices: 0,
      binderFits: 0,
      listing: 0,
      requests: 0,
    });
    expect(await countRows(t, USER_B)).toEqual({
      publicProfiles: 1,
      userProfiles: 1,
      prizePool: 1,
      collectionCopies: 1,
      collectionContainers: 1,
      collectionBuildingSets: 1,
      variantCommonPrices: 1,
      binderFits: 2,
      listing: 5,
      requests: 1,
    });
  });

  test("NEO-831: deletes the caller's sale stickers, counts them with the listing rows without moving the result's shape, and leaves another user's", async () => {
    const t = convexTest(schema, modules);
    await seedUser(t, USER_A);
    await seedUser(t, USER_B);
    await t.run(async (ctx) => {
      const card = await ctx.db.query("cardChecklist").first();
      if (!card) throw new Error("seedUser made no card");
      await ctx.db.insert("saleStickers", { ownerId: USER_A, token: "AAAAAAAAAAAA", cardId: card._id });
      await ctx.db.insert("saleStickers", {
        ownerId: USER_A,
        token: "BBBBBBBBBBBB",
        cardId: card._id,
        grader: "PSA",
        cert: "123",
      });
      await ctx.db.insert("saleStickers", { ownerId: USER_B, token: "CCCCCCCCCCCC", cardId: card._id });
    });

    const result = await t.withIdentity({ subject: USER_A }).action(api.testing.resetMyTestState, {});

    // The five NB listing rows from `seedUser` plus the caller's two stickers.
    expect(result.marketplaceListing).toBe(7);
    expect(Object.keys(result).sort()).toEqual(
      [
        "publicProfiles",
        "userProfiles",
        "prizePool",
        "collectionCopies",
        "collectionWants",
        "cardRequests",
        "collectionContainers",
        "collectionBuildingSets",
        "variantCommonPrices",
        "marketplaceListing",
        "fakeBscNamespaceReset",
      ].sort(),
    );
    const left = await t.run(async (ctx) => (await ctx.db.query("saleStickers").collect()).map((r) => r.ownerId));
    expect(left).toEqual([USER_B]);
  });

  test("NEO-831: deletes the caller's sticker captions, counts them with the listing rows, and leaves another user's", async () => {
    const t = convexTest(schema, modules);
    await seedUser(t, USER_A);
    await seedUser(t, USER_B);
    await t.run(async (ctx) => {
      const card = await ctx.db.query("cardChecklist").first();
      if (!card) throw new Error("seedUser made no card");
      await ctx.db.insert("stickerCaptions", { ownerId: USER_A, cardId: card._id, caption: "Gold /50", lastUpdated: 1 });
      await ctx.db.insert("stickerCaptions", { ownerId: USER_B, cardId: card._id, caption: "Gold /25", lastUpdated: 1 });
    });

    const result = await t.withIdentity({ subject: USER_A }).action(api.testing.resetMyTestState, {});

    // The five NB listing rows from `seedUser` plus the caller's one caption.
    expect(result.marketplaceListing).toBe(6);
    const left = await t.run(async (ctx) => (await ctx.db.query("stickerCaptions").collect()).map((r) => r.ownerId));
    expect(left).toEqual([USER_B]);
  });

  test("NEO-939: deletes the caller's reference scans and leaves another user's", async () => {
    const t = convexTest(schema, modules);
    await seedUser(t, USER_A);
    await seedUser(t, USER_B);
    await t.run(async (ctx) => {
      const copies = await ctx.db.query("collectionCopies").collect();
      for (const ownerId of [USER_A, USER_B]) {
        const copy = copies.find((c) => c.ownerId === ownerId);
        if (!copy?.variantId) throw new Error("seedUser made no copy");
        const photoId = await ctx.db.insert("collectionCopyPhotos", {
          ownerId,
          copyId: copy._id,
          side: "front",
          token: `reference-${ownerId}`,
          contentType: "image/jpeg",
          imageBytes: 1,
          thumbBytes: 1,
          status: "live",
          since: 0,
        });
        // Only its id is needed, and a live row would send the reset to R2.
        await ctx.db.delete(photoId);
        await ctx.db.insert("matchReferences", {
          checklistId: copy.variantId,
          cardId: copy.cardId as Id<"cardChecklist">,
          copyId: copy._id,
          photoId,
          ownerId,
          tier: MATCH_REFERENCE_TIER.collector,
        });
      }
    });

    await t.withIdentity({ subject: USER_A }).action(api.testing.resetMyTestState, {});

    const left = await t.run(async (ctx) => (await ctx.db.query("matchReferences").collect()).map((r) => r.ownerId));
    expect(left).toEqual([USER_B]);
  });

  test("NEO-749: deletes the caller's MySlabs slab links and settings, counts them with the listing rows, and leaves another user's", async () => {
    const t = convexTest(schema, modules);
    await seedUser(t, USER_A);
    await seedUser(t, USER_B);
    await t.run(async (ctx) => {
      const card = await ctx.db.query("cardChecklist").first();
      if (!card) throw new Error("seedUser made no card");
      for (const ownerId of [USER_A, USER_B]) {
        await ctx.db.insert("myslabsListingLinks", {
          ownerId,
          cardId: card._id,
          listingKey: "R-A",
          target: { kind: "raw", condition: "A" },
          sku: `NB3-${card._id}-R-A`,
          status: "posting",
          lastUpdated: 0,
        });
        await ctx.db.insert("myslabsSellerSettings", { ownerId, webhookToken: "t".repeat(43), lastUpdated: 0 });
      }
    });

    const result = await t.withIdentity({ subject: USER_A }).action(api.testing.resetMyTestState, {});

    // The five NB listing rows from `seedUser` (the listed total included) plus the slab link and the settings.
    expect(result.marketplaceListing).toBe(7);
    const left = await t.run(async (ctx) => ({
      links: (await ctx.db.query("myslabsListingLinks").collect()).map((r) => r.ownerId),
      settings: (await ctx.db.query("myslabsSellerSettings").collect()).map((r) => r.ownerId),
    }));
    expect(left).toEqual({ links: [USER_B], settings: [USER_B] });
  });

  // NEO-815 — an account left holding thousands of copies (a spec that seeded
  // a 5,001-line box and died before its clean-up) must still reset.
  test.each([
    ["a count that leaves a partial last batch", 2 * RESET_COPIES_PER_BATCH + 3],
    ["an exact multiple of the batch", 2 * RESET_COPIES_PER_BATCH],
  ])("NEO-815: resets an account with more copies than one transaction can read (%s), in batches", async (_label, total) => {
    // A batch reads each copy and then deletes it (2 reads a copy), so 2.5 batches
    // of reads fit a batch but not one transaction over the whole account.
    const t = convexTest({ schema, modules, transactionLimits: { documentsRead: RESET_COPIES_PER_BATCH * 2.5 } });
    await seedUser(t, USER_A);
    await seedUser(t, USER_B);
    await t.run(async (ctx) => {
      const [a, b] = await Promise.all([USER_A, USER_B].map((id) =>
        ctx.db.query("collectionCopies").withIndex("by_owner_and_card", (q) => q.eq("ownerId", id)).first(),
      ));
      if (!a || !b) throw new Error("seedUser made no copy");
      // seedUser wrote one copy each; add the rest of A's (B keeps its one).
      for (let i = 1; i < total; i++) {
        const { _id, _creationTime, ...copy } = a;
        void _id;
        void _creationTime;
        await ctx.db.insert("collectionCopies", copy);
      }
    });

    const result = await t.withIdentity({ subject: USER_A }).action(api.testing.resetMyTestState, {});

    expect(result.collectionCopies).toBe(total);
    // The rest of the reset still ran, with the same counts as a small account.
    expect(result.collectionContainers).toBe(1);
    expect(result.publicProfiles).toBe(1);
    expect(result.marketplaceListing).toBe(5);
    expect((await countRows(t, USER_A)).collectionCopies).toBe(0);
    expect((await countRows(t, USER_A)).collectionContainers).toBe(0);
    // Another user's copy stays.
    expect((await countRows(t, USER_B)).collectionCopies).toBe(1);
  });

  test("zero-count happy path when the caller has no rows", async () => {
    const t = convexTest(schema, modules);

    const result = await t
      .withIdentity({ subject: USER_A })
      .action(api.testing.resetMyTestState, {});

    expect(result).toEqual({
      publicProfiles: 0,
      userProfiles: 0,
      prizePool: 0,
      collectionCopies: 0,
      collectionWants: 0,
      cardRequests: 0,
      collectionContainers: 0,
      collectionBuildingSets: 0,
      variantCommonPrices: 0,
      marketplaceListing: 0,
      fakeBscNamespaceReset: false,
    });
  });

  test("throws when the caller is not authenticated", async () => {
    const t = convexTest(schema, modules);
    await seedUser(t, USER_A);

    await expect(
      t.action(api.testing.resetMyTestState, {}),
    ).rejects.toThrow(/Not authenticated/);

    // Existing rows must be untouched.
    expect(await countRows(t, USER_A)).toEqual({
      publicProfiles: 1,
      userProfiles: 1,
      prizePool: 1,
      collectionCopies: 1,
      collectionContainers: 1,
      collectionBuildingSets: 1,
      variantCommonPrices: 1,
      binderFits: 2,
      listing: 5,
      requests: 1,
    });
  });

  test("throws (fails closed) when TESTING_RESET_SECRET is unset", async () => {
    delete process.env.TESTING_RESET_SECRET;
    const t = convexTest(schema, modules);
    await seedUser(t, USER_A);

    await expect(
      t
        .withIdentity({ subject: USER_A })
        .action(api.testing.resetMyTestState, {}),
    ).rejects.toThrow(/not enabled/);

    expect(await countRows(t, USER_A)).toEqual({
      publicProfiles: 1,
      userProfiles: 1,
      prizePool: 1,
      collectionCopies: 1,
      collectionContainers: 1,
      collectionBuildingSets: 1,
      variantCommonPrices: 1,
      binderFits: 2,
      listing: 5,
      requests: 1,
    });
  });
});

// ---------------------------------------------------------------------------
// seedMyTestCredentials — server-side marketplace credential seeding (NEO-29).
//
// Regression target: the seed must SELF-HEAL a stale stored username (it used
// to skip re-storing whenever ANY secret existed, so a stale secret from a
// prior run was never refreshed → SportLots "Not a valid Email Address"), while
// still SKIPPING (and preserving the warmed token) when the stored username is
// already correct (the token-storm protection).
//
// `getSiteCredentials` / `saveCredentials` reach the browser service only
// through `fetch`, so we point Convex at a loopback URL (skips OIDC via the
// credentials.ts LOOPBACK_HOSTS check) and stub `fetch` to fake the browser
// service's GET /metadata and POST /login/<site>. The seed env values are read
// from process.env (DEV_*); set them per-test.
//
// NEO-141: a re-store is no longer a cheap `PUT /credentials`. `saveCredentials`
// is connect-and-store now — it POSTs the transient username/password to the
// site's login route and the browser service persists only the resulting
// session (never the password). The stub records those login calls where it
// used to record PUTs.
// ---------------------------------------------------------------------------

const SL_USERNAME = "dev-sl@example.com";
const SL_PASSWORD = "sl-pass";
const BSC_USERNAME = "dev-bsc@example.com";
const BSC_PASSWORD = "bsc-pass";

type FetchStub = (
  url: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * NEO-143: every authenticated browser-service call pre-flights `GET /health`
 * for the contract version. Serve it centrally so these tests keep asserting on
 * the credential calls only.
 */
function stubFetch(handler: FetchStub) {
  vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).endsWith("/health")) {
      return jsonResponse({ status: "ok", environment: "test", contractVersion: 1 });
    }
    return handler(url, init);
  }) as FetchStub);
}

/**
 * Build a fetch stub for the browser credential endpoints. `metadata` controls
 * what GET /credentials/<key>/metadata returns: a 404 (no secret) or an object
 * with the currently-stored username. Every POST /login/<site> — the store path
 * since NEO-141 — is recorded in `puts` and answered as a successful login.
 */
function makeCredentialFetch(opts: {
  metadata:
    | {
        username: string;
        /** Session state; the defaults describe a healthy long-lived session. */
        hasToken?: boolean;
        expiresAt?: number;
        hasRefreshToken?: boolean;
        refreshExpiresAt?: number;
      }
    | 404;
  puts: Array<{ url: string; method: string; body: unknown }>;
  /** NEO-482: the seller id the browser's login answer carries (BSC logins only read it best-effort). */
  sellerId?: string;
}): FetchStub {
  return async (url, init) => {
    const u = String(url);
    const method = init?.method ?? "GET";
    if (u.includes("/metadata")) {
      if (opts.metadata === 404) return jsonResponse({ error: "Credentials not found" }, 404);
      const meta = opts.metadata;
      return jsonResponse({
        username: meta.username,
        hasToken: meta.hasToken ?? true,
        expiresAt: meta.expiresAt ?? 1_900_000_000_000,
        ...(meta.hasRefreshToken !== undefined && {
          hasRefreshToken: meta.hasRefreshToken,
        }),
        ...(meta.refreshExpiresAt !== undefined && {
          refreshExpiresAt: meta.refreshExpiresAt,
        }),
      });
    }
    if (method === "POST" && u.includes("/login/")) {
      opts.puts.push({
        url: u,
        method,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return jsonResponse({
        success: true,
        message: "ok",
        ...(opts.sellerId ? { sellerId: opts.sellerId } : {}),
      });
    }
    // NEO-120: the EasyPost key store — the one credential write that survived
    // NEO-141, easypost-scoped. See services/browser/src/routes/easypost.ts.
    if (method === "PUT" && u.includes("/easypost/")) {
      opts.puts.push({
        url: u,
        method,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return jsonResponse({ success: true, message: "EasyPost key stored" });
    }
    throw new Error(`unexpected fetch: ${method} ${u}`);
  };
}

describe("markSiteNeedsReauth", () => {
  test("fails closed when TESTING_RESET_SECRET is unset (production)", async () => {
    const t = convexTest(schema, modules);
    delete process.env.TESTING_RESET_SECRET;
    await expect(
      t
        .withIdentity({ subject: USER_A })
        .mutation(api.testing.markSiteNeedsReauth, { site: "sportlots" }),
    ).rejects.toThrow(/not enabled/i);
  });

  test("flags only the caller's own entry, and only the named site", async () => {
    const t = convexTest(schema, modules);
    process.env.TESTING_RESET_SECRET = "enabled";
    await t.run(async (ctx) => {
      await ctx.db.insert("userProfiles", {
        userId: USER_A,
        siteCredentials: [
          { site: "sportlots", hasCredentials: true },
          { site: "buysportscards", hasCredentials: true },
        ],
      });
      // A second user who must be left untouched — the mutation takes no
      // userId, but pin that it cannot reach across accounts.
      await ctx.db.insert("userProfiles", {
        userId: "user_other",
        siteCredentials: [{ site: "sportlots", hasCredentials: true }],
      });
    });

    const result = await t
      .withIdentity({ subject: USER_A })
      .mutation(api.testing.markSiteNeedsReauth, { site: "sportlots" });
    expect(result).toEqual({ updated: true });

    await t.run(async (ctx) => {
      const mine = await ctx.db
        .query("userProfiles")
        .withIndex("by_user", (q) => q.eq("userId", USER_A))
        .first();
      const sl = mine?.siteCredentials?.find((c) => c.site === "sportlots");
      const bsc = mine?.siteCredentials?.find((c: { site: string }) => c.site === "buysportscards");
      expect(sl?.needsReauth).toBe(true);
      expect(typeof sl?.needsReauthSince).toBe("number");
      // hasCredentials survives: the account is still connected, the session
      // just died. The UI relies on this to render re-auth rather than "not
      // connected".
      expect(sl?.hasCredentials).toBe(true);
      expect(bsc?.needsReauth).toBeUndefined();

      const other = await ctx.db
        .query("userProfiles")
        .withIndex("by_user", (q) => q.eq("userId", "user_other"))
        .first();
      expect(other?.siteCredentials?.[0]?.needsReauth).toBeUndefined();
    });
    delete process.env.TESTING_RESET_SECRET;
  });

  test("is a no-op when the caller has no entry for that site", async () => {
    const t = convexTest(schema, modules);
    process.env.TESTING_RESET_SECRET = "enabled";
    const result = await t
      .withIdentity({ subject: USER_A })
      .mutation(api.testing.markSiteNeedsReauth, { site: "sportlots" });
    expect(result).toEqual({ updated: false });
    delete process.env.TESTING_RESET_SECRET;
  });
});

describe("seedMyTestCredentials", () => {
  beforeEach(() => {
    // Loopback browser URL → getIdTokenClient short-circuits (no OIDC / no GCP creds).
    process.env.NEONBINDER_BROWSER_URL = "http://localhost:9999";
    // NEO-143: the contract probe is cached at module scope; reset it so tests
    // cannot inherit a previous test's "healthy" result.
    __resetContractCache();
    process.env.DEV_SPORTLOTS_USERNAME = SL_USERNAME;
    process.env.DEV_SPORTLOTS_PASSWORD = SL_PASSWORD;
    process.env.DEV_BSC_USERNAME = BSC_USERNAME;
    process.env.DEV_BSC_PASSWORD = BSC_PASSWORD;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.NEONBINDER_BROWSER_URL;
    delete process.env.DEV_SPORTLOTS_USERNAME;
    delete process.env.DEV_SPORTLOTS_PASSWORD;
    delete process.env.DEV_BSC_USERNAME;
    delete process.env.DEV_BSC_PASSWORD;
    delete process.env.DEV_EASYPOST_API_KEY;
  });

  // NEO-120: seeding EasyPost is additive. Every test above asserts the exact
  // `seeded` array, so reporting on EasyPost when it is not configured would
  // change the result of seeding on every deployment that has no key — which is
  // why the action stays silent rather than pushing a "skipped" entry.
  test("adds nothing to the result when no EasyPost key is configured", async () => {
    const t = convexTest(schema, modules);
    const puts: Array<{ url: string; method: string; body: unknown }> = [];
    stubFetch(
      makeCredentialFetch({ metadata: { username: SL_USERNAME }, puts }),
    );

    const result = await t
      .withIdentity({ subject: USER_A })
      .action(api.testing.seedMyTestCredentials, { sites: ["sportlots"] });

    expect(result.seeded.some((s) => s.site === "easypost")).toBe(false);
  });

  test("stores the EasyPost key when one is configured", async () => {
    process.env.DEV_EASYPOST_API_KEY = "EZTK_test_key";
    const t = convexTest(schema, modules);
    const puts: Array<{ url: string; method: string; body: unknown }> = [];
    stubFetch(
      makeCredentialFetch({ metadata: { username: SL_USERNAME }, puts }),
    );

    const result = await t
      .withIdentity({ subject: USER_A })
      .action(api.testing.seedMyTestCredentials, { sites: ["sportlots"] });

    expect(result.seeded).toContainEqual({ site: "easypost", stored: true });

    // One secret per seller, keyed by Clerk user id — never a shared key. The
    // write goes to the easypost-scoped route (PUT /easypost/:key), the only
    // credential write NEO-141 left reachable over HTTP.
    const easypostPut = puts.find((p) => p.url.includes("/easypost/"));
    expect(easypostPut?.url).toContain(`/easypost/easypost-credentials-${USER_A}`);
    expect(easypostPut?.body).toEqual({ apiKey: "EZTK_test_key" });
  });

  // NEO-604: a failed EasyPost key store used to read "no reason reported" on
  // the seed page. The reason now carries the browser service's HTTP status.
  test("reports the HTTP status as the reason when the EasyPost key store fails", async () => {
    process.env.DEV_EASYPOST_API_KEY = "EZTK_test_key";
    const t = convexTest(schema, modules);
    const puts: Array<{ url: string; method: string; body: unknown }> = [];
    const credentialFetch = makeCredentialFetch({ metadata: { username: SL_USERNAME }, puts });
    stubFetch(async (url, init) =>
      init?.method === "PUT" && String(url).includes("/easypost/")
        ? jsonResponse({ error: "boom EZTK_test_key" }, 500)
        : credentialFetch(url, init),
    );

    const result = await t
      .withIdentity({ subject: USER_A })
      .action(api.testing.seedMyTestCredentials, { sites: ["sportlots"] });

    expect(result.seeded).toContainEqual({
      site: "easypost",
      stored: false,
      reason: "Failed to store EasyPost key (500)",
    });
    // Neither the key nor the response body leaks into the reason.
    expect(JSON.stringify(result)).not.toContain("EZTK_test_key");
    expect(JSON.stringify(result)).not.toContain("boom");
  });

  test("storeEasypostKeyForUser names the status on a non-OK answer", async () => {
    process.env.NEONBINDER_BROWSER_URL = "http://localhost:9999";
    const t = convexTest(schema, modules);
    stubFetch(async () => jsonResponse({ error: "nope" }, 403));

    const result = await t.action(internal.postage.storeEasypostKeyForUser, {
      userId: USER_A,
      apiKey: "EZTK_test_key",
    });

    expect(result).toEqual({ success: false, message: "Failed to store EasyPost key (403)" });
  });

  test("skips re-store (preserves token) when the stored username is already correct", async () => {
    const t = convexTest(schema, modules);
    const puts: Array<{ url: string; method: string; body: unknown }> = [];
    stubFetch(
      makeCredentialFetch({ metadata: { username: SL_USERNAME }, puts }),
    );

    const result = await t
      .withIdentity({ subject: USER_A })
      .action(api.testing.seedMyTestCredentials, { sites: ["sportlots"] });

    expect(result.seeded).toEqual([{ site: "sportlots", stored: true }]);
    expect(puts).toHaveLength(0); // no login → warmed session left intact
  });

  test("clears a stale needsReauth flag on the skip path (seeding must repair)", async () => {
    // Seeding is the suite's repair mechanism, so it has to actually repair.
    // `reauthPatch(undefined)` returns `{}`, so without an explicit
    // `needsReauth: false` the flag is STICKY here — a worker left flagged by
    // an interrupted run would stay flagged through every later seed, and the
    // re-auth card renders no "Test Credentials" button, so the util flows
    // would keep failing on that runner with no way to self-heal.
    const t = convexTest(schema, modules);
    const puts: Array<{ url: string; method: string; body: unknown }> = [];
    await t.run(async (ctx) => {
      await ctx.db.insert("userProfiles", {
        userId: USER_A,
        siteCredentials: [
          {
            site: "sportlots",
            hasCredentials: true,
            needsReauth: true,
            needsReauthSince: Date.now() - 1000,
          },
        ],
      });
    });
    stubFetch(
      makeCredentialFetch({ metadata: { username: SL_USERNAME }, puts }),
    );

    await t
      .withIdentity({ subject: USER_A })
      .action(api.testing.seedMyTestCredentials, { sites: ["sportlots"] });

    expect(puts).toHaveLength(0); // still the cheap skip path
    await t.run(async (ctx) => {
      const profile = await ctx.db
        .query("userProfiles")
        .withIndex("by_user", (q) => q.eq("userId", USER_A))
        .first();
      const entry = profile?.siteCredentials?.find((c) => c.site === "sportlots");
      expect(entry?.hasCredentials).toBe(true);
      expect(entry?.needsReauth ?? false).toBe(false);
    });
  });

  test("re-authenticates when the username is correct but the session has EXPIRED", async () => {
    // The idle-worker failure this guards (NEO-141). A BSC refresh token lives
    // 24h; a worker idle longer keeps a perfectly correct username but a dead
    // session. Matching on the username alone would skip the re-store, mint
    // nothing, and leave the first fetch to come back `reauth_required` — at
    // which point the panel renders the re-auth card, which deliberately does
    // NOT offer "Test Credentials", so every shared util flow would HANG on
    // its extendedWaitUntil for that label rather than fail fast.
    //
    // The seed is the only place that still holds a password, so it is the
    // only place that can mint a replacement.
    const t = convexTest(schema, modules);
    const puts: Array<{ url: string; method: string; body: unknown }> = [];
    stubFetch(
      makeCredentialFetch({
        metadata: {
          username: SL_USERNAME,
          hasToken: true,
          expiresAt: Date.now() - 60_000,
          hasRefreshToken: true,
          refreshExpiresAt: Date.now() - 60_000,
        },
        puts,
      }),
    );

    const result = await t
      .withIdentity({ subject: USER_A })
      .action(api.testing.seedMyTestCredentials, { sites: ["sportlots"] });

    expect(result.seeded).toEqual([{ site: "sportlots", stored: true }]);
    expect(puts).toHaveLength(1);
    expect(puts[0].url).toContain("/login/sportlots");
  });

  test("re-authenticates when the browser service reports no renewable session", async () => {
    // A revision predating NEO-141 omits `hasRefreshToken` entirely. Coercing
    // that to false costs one redundant sign-in and never skips wrongly, which
    // is the correct direction for an ambiguous signal.
    const t = convexTest(schema, modules);
    const puts: Array<{ url: string; method: string; body: unknown }> = [];
    stubFetch(
      makeCredentialFetch({
        metadata: { username: SL_USERNAME, hasToken: false },
        puts,
      }),
    );

    const result = await t
      .withIdentity({ subject: USER_A })
      .action(api.testing.seedMyTestCredentials, { sites: ["sportlots"] });

    expect(result.seeded).toEqual([{ site: "sportlots", stored: true }]);
    expect(puts).toHaveLength(1);
  });

  test("re-stores from env when the stored username is stale (self-heal)", async () => {
    const t = convexTest(schema, modules);
    const puts: Array<{ url: string; method: string; body: unknown }> = [];
    stubFetch(
      makeCredentialFetch({ metadata: { username: "old-stale@example.com" }, puts }),
    );

    const result = await t
      .withIdentity({ subject: USER_A })
      .action(api.testing.seedMyTestCredentials, { sites: ["sportlots"] });

    expect(result.seeded).toEqual([{ site: "sportlots", stored: true }]);
    expect(puts).toHaveLength(1);
    expect(puts[0].method).toBe("POST");
    expect(puts[0].url).toContain("/login/sportlots");
    // The password rides along transiently for this one login and is never
    // persisted (NEO-141) — the key identifies the secret to write the session to.
    expect(puts[0].body).toEqual({
      key: expect.stringContaining("sportlots-credentials-"),
      username: SL_USERNAME,
      password: SL_PASSWORD,
    });
  });

  test("stores from env when no secret exists yet (metadata 404)", async () => {
    const t = convexTest(schema, modules);
    const puts: Array<{ url: string; method: string; body: unknown }> = [];
    stubFetch(makeCredentialFetch({ metadata: 404, puts }));

    const result = await t
      .withIdentity({ subject: USER_A })
      .action(api.testing.seedMyTestCredentials, { sites: ["sportlots"] });

    expect(result.seeded).toEqual([{ site: "sportlots", stored: true }]);
    expect(puts).toHaveLength(1);
    expect(puts[0].body).toEqual({
      key: expect.stringContaining("sportlots-credentials-"),
      username: SL_USERNAME,
      password: SL_PASSWORD,
    });
  });

  test("treats benign casing/whitespace drift as a match (no needless re-store)", async () => {
    const t = convexTest(schema, modules);
    const puts: Array<{ url: string; method: string; body: unknown }> = [];
    stubFetch(
      makeCredentialFetch({ metadata: { username: `  ${SL_USERNAME.toUpperCase()} ` }, puts }),
    );

    const result = await t
      .withIdentity({ subject: USER_A })
      .action(api.testing.seedMyTestCredentials, { sites: ["sportlots"] });

    expect(result.seeded).toEqual([{ site: "sportlots", stored: true }]);
    expect(puts).toHaveLength(0); // normalized equal → skip, token preserved
  });

  test("skips the site (no browser calls) when its env creds are not configured", async () => {
    delete process.env.DEV_SPORTLOTS_USERNAME;
    const t = convexTest(schema, modules);
    let fetchCalled = false;
    stubFetch((async () => {
      fetchCalled = true;
      throw new Error("fetch must not be called when env creds are missing");
    }) as unknown as typeof fetch);

    const result = await t
      .withIdentity({ subject: USER_A })
      .action(api.testing.seedMyTestCredentials, { sites: ["sportlots"] });

    expect(result.seeded).toEqual([{ site: "sportlots", stored: false, skipped: true }]);
    expect(fetchCalled).toBe(false);
  });

  test("NEO-287 — a paused site is skipped first, before any credential read, and BSC still seeds", async () => {
    process.env.NEONBINDER_PAUSED_PLATFORMS = "sportlots";
    const t = convexTest(schema, modules);
    const puts: Array<{ url: string; method: string; body: unknown }> = [];
    // Any call for the PAUSED site is a bug; BSC's own metadata+login calls
    // are expected and answered normally via makeCredentialFetch.
    stubFetch(makeCredentialFetch({ metadata: 404, puts }));

    const result = await t
      .withIdentity({ subject: USER_A })
      .action(api.testing.seedMyTestCredentials, {
        sites: ["sportlots", "buysportscards"],
      });

    // The paused site: skipped, no read, no store.
    expect(result.seeded).toContainEqual({
      site: "sportlots",
      stored: false,
      skipped: true,
    });
    // BSC is unaffected by the pause and still seeds normally.
    expect(result.seeded).toContainEqual({ site: "buysportscards", stored: true });
    // Every recorded call belongs to BSC — nothing was ever asked FOR
    // sportlots, the paused site.
    expect(puts.every((p) => p.body && (p.body as { key: string }).key.includes("buysportscards"))).toBe(true);
    delete process.env.NEONBINDER_PAUSED_PLATFORMS;
  });

  test("NEO-287 — a paused site alone makes no browser-service call at all", async () => {
    process.env.NEONBINDER_PAUSED_PLATFORMS = "sportlots";
    const t = convexTest(schema, modules);
    let fetchCalled = false;
    stubFetch((async () => {
      fetchCalled = true;
      throw new Error("must not reach the browser service for a paused site");
    }) as unknown as typeof fetch);

    const result = await t
      .withIdentity({ subject: USER_A })
      .action(api.testing.seedMyTestCredentials, { sites: ["sportlots"] });

    expect(result.seeded).toEqual([
      { site: "sportlots", stored: false, skipped: true },
    ]);
    expect(fetchCalled).toBe(false);
    delete process.env.NEONBINDER_PAUSED_PLATFORMS;
  });

  test("BSC self-heals identically: skip when correct, re-store when stale", async () => {
    // correct → skip
    const tOk = convexTest(schema, modules);
    const putsOk: Array<{ url: string; method: string; body: unknown }> = [];
    stubFetch(
      makeCredentialFetch({ metadata: { username: BSC_USERNAME }, puts: putsOk }),
    );
    const okResult = await tOk
      .withIdentity({ subject: USER_A })
      .action(api.testing.seedMyTestCredentials, { sites: ["buysportscards"] });
    expect(okResult.seeded).toEqual([{ site: "buysportscards", stored: true }]);
    expect(putsOk).toHaveLength(0);

    // stale → re-store with BSC env creds
    vi.unstubAllGlobals();
    const tStale = convexTest(schema, modules);
    const putsStale: Array<{ url: string; method: string; body: unknown }> = [];
    stubFetch(
      makeCredentialFetch({ metadata: { username: "stale-bsc@example.com" }, puts: putsStale }),
    );
    const staleResult = await tStale
      .withIdentity({ subject: USER_B })
      .action(api.testing.seedMyTestCredentials, { sites: ["buysportscards"] });
    expect(staleResult.seeded).toEqual([{ site: "buysportscards", stored: true }]);
    expect(putsStale).toHaveLength(1);
    expect(putsStale[0].url).toContain("/login/bsc");
    expect(putsStale[0].body).toEqual({
      key: expect.stringContaining("buysportscards-credentials-"),
      username: BSC_USERNAME,
      password: BSC_PASSWORD,
    });
  });

  // NEO-294 — a failed store now says WHY. Every assertion above pins the exact
  // array on a PASSING path and none of them gained a `reason` key, which is the
  // other half of this contract: the field appears only on a failure, so the
  // "callers assert the exact array" rule the EasyPost comment relies on still
  // holds.
  test("NEO-294 — a failed store carries saveCredentials' own reason, verbatim", async () => {
    const t = convexTest(schema, modules);
    stubFetch((async (url, init) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      // No secret yet, so the seed goes on to the real store.
      if (u.includes("/metadata")) return jsonResponse({ error: "Credentials not found" }, 404);
      if (method === "POST" && u.includes("/login/bsc")) {
        // NEO-288's shape: the marketplace answered by turning US away. This is
        // the case the CI screenshot most needed to name — it looks identical to
        // a bad password from the outside and is not one.
        return jsonResponse({ error: "Authentication failed", error_class: "challenge" }, 403);
      }
      throw new Error(`unexpected fetch: ${method} ${u}`);
    }) as FetchStub);

    const result = await t
      .withIdentity({ subject: USER_A })
      .action(api.testing.seedMyTestCredentials, { sites: ["buysportscards"] });

    expect(result.seeded).toEqual([
      {
        site: "buysportscards",
        stored: false,
        reason:
          "BSC wouldn't let us in the door — that's on them, not your password. Nothing changed on your end. Give it another go in a bit.",
      },
    ]);
    // The reason is the per-site copy, not an echo of the request: no username,
    // password or session token may reach it (it lands in a public CI artifact).
    const reason = result.seeded[0].reason ?? "";
    expect(reason).not.toContain(BSC_USERNAME);
    expect(reason).not.toContain(BSC_PASSWORD);
  });

  test("NEO-294 — a refused credential reports the credentials wording, not the site-side one", async () => {
    const t = convexTest(schema, modules);
    stubFetch((async (url, init) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      if (u.includes("/metadata")) return jsonResponse({ error: "Credentials not found" }, 404);
      if (method === "POST" && u.includes("/login/sportlots")) {
        // `invalid_credentials` is the one class that IS about the password:
        // neither transient nor site-side, so saveCredentials rewrites the copy.
        return jsonResponse(
          { error: "Invalid credentials", error_class: "invalid_credentials" },
          401,
        );
      }
      throw new Error(`unexpected fetch: ${method} ${u}`);
    }) as FetchStub);

    const result = await t
      .withIdentity({ subject: USER_A })
      .action(api.testing.seedMyTestCredentials, { sites: ["sportlots"] });

    expect(result.seeded).toEqual([
      {
        site: "sportlots",
        stored: false,
        reason:
          "Could not sign in to SportLots. Nothing was saved — check your username and password and try again.",
      },
    ]);
  });

  test("NEO-294 — a SKIPPED site carries no reason (it is not a failure)", async () => {
    process.env.NEONBINDER_PAUSED_PLATFORMS = "sportlots";
    const t = convexTest(schema, modules);
    stubFetch((async (url, init) => {
      throw new Error(`unexpected fetch: ${init?.method ?? "GET"} ${String(url)}`);
    }) as FetchStub);

    const result = await t
      .withIdentity({ subject: USER_A })
      .action(api.testing.seedMyTestCredentials, { sites: ["sportlots"] });

    expect(result.seeded).toEqual([{ site: "sportlots", stored: false, skipped: true }]);
    delete process.env.NEONBINDER_PAUSED_PLATFORMS;
  });
});

// NEO-370 Revision 5 — the seed decides whether the seeded BSC sign-in LISTS.
// A saved sign-in is listing (counts pushed, sales polled), so the suite's
// accounts carry the E2E test marker (`testListingOff`) unless a spec asks
// for listing (`listing: true`, the seed page's `listing=on`). A real save
// through the product clears the marker.
describe("seedMyTestCredentials — the listing test marker", () => {
  beforeEach(() => {
    process.env.NEONBINDER_BROWSER_URL = "http://localhost:9999";
    __resetContractCache();
    process.env.DEV_BSC_USERNAME = BSC_USERNAME;
    process.env.DEV_BSC_PASSWORD = BSC_PASSWORD;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.NEONBINDER_BROWSER_URL;
    delete process.env.DEV_BSC_USERNAME;
    delete process.env.DEV_BSC_PASSWORD;
  });

  const bscState = (t: ReturnType<typeof convexTest>) =>
    t.run(async (ctx) =>
      (await ctx.db.query("marketplaceListingStates").collect()).filter((r) => r.ownerId === USER_A),
    );
  const seed = (t: ReturnType<typeof convexTest>, listing?: boolean) =>
    t
      .withIdentity({ subject: USER_A })
      .action(api.testing.seedMyTestCredentials, {
        sites: ["buysportscards"],
        ...(listing !== undefined ? { listing } : {}),
      });

  test.each([
    ["the skip path (stored session still good)", { username: BSC_USERNAME } as const],
    ["the store path (no secret yet)", 404 as const],
  ])("%s: by default the account is held off listing", async (_name, metadata) => {
    const t = convexTest(schema, modules);
    const puts: Array<{ url: string; method: string; body: unknown }> = [];
    stubFetch(makeCredentialFetch({ metadata, puts }));
    expect((await seed(t)).seeded).toEqual([{ site: "buysportscards", stored: true }]);
    const rows = await bscState(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ platform: "bsc", testListingOff: true });
    expect(rows[0].listingStartedAt).toBeUndefined();
    expect(
      (await t.withIdentity({ subject: USER_A }).query(api.listingSync.listingSettings, {})).bsc,
    ).toMatchObject({ connected: true, listing: false });
    // Nothing was set going: no walk, no drain.
    const scheduled = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(scheduled.filter((f) => /startListingWalk|drainOwner/.test(f.name))).toEqual([]);
  });

  test.each([
    ["the skip path (stored session still good)", { username: BSC_USERNAME } as const],
    ["the store path (no secret yet)", 404 as const],
  ])("%s: `listing: true` lists, and clears a marker an earlier seed set", async (_name, metadata) => {
    const t = convexTest(schema, modules);
    const puts: Array<{ url: string; method: string; body: unknown }> = [];
    stubFetch(makeCredentialFetch({ metadata: { username: BSC_USERNAME }, puts }));
    await seed(t);
    expect((await bscState(t))[0].testListingOff).toBe(true);
    vi.unstubAllGlobals();
    __resetContractCache();
    // NEO-483: a listing-on BSC seed is exactly one store, whatever the id.
    stubFetch(makeCredentialFetch({ metadata, puts, sellerId: "seller-482" }));
    expect((await seed(t, true)).seeded).toEqual([{ site: "buysportscards", stored: true }]);
    const [row] = await bscState(t);
    expect(row.testListingOff).toBeUndefined();
    expect(row.listingStartedAt).toBeTypeOf("number");
    expect(
      (await t.withIdentity({ subject: USER_A }).query(api.listingSync.listingSettings, {})).bsc,
    ).toMatchObject({ connected: true, listing: true });
    await drainScheduled(t);
  });

  test("a real save through the product (saveCredentials) clears the marker and starts listing", async () => {
    const t = convexTest(schema, modules);
    const puts: Array<{ url: string; method: string; body: unknown }> = [];
    stubFetch(makeCredentialFetch({ metadata: { username: BSC_USERNAME }, puts }));
    await seed(t);
    const result = await t
      .withIdentity({ subject: USER_A })
      .action(api.credentials.saveCredentials, { site: "buysportscards", username: "me@example.com", password: "pw" });
    expect(result.success).toBe(true);
    const [row] = await bscState(t);
    expect(row.testListingOff).toBeUndefined();
    expect(row.listingStartedAt).toBeTypeOf("number");
    await drainScheduled(t);
  });

  test("the internal store refuses where the testing flag is unset, and writes nothing", async () => {
    const t = convexTest(schema, modules);
    stubFetch(async () => {
      throw new Error("no fetch expected");
    });
    delete process.env.TESTING_RESET_SECRET;
    await expect(
      t.action(internal.credentials.storeTestCredentials, {
        userId: USER_A,
        site: "buysportscards",
        username: BSC_USERNAME,
        password: BSC_PASSWORD,
        listing: false,
      }),
    ).rejects.toThrow(/not enabled/);
    expect(await bscState(t)).toEqual([]);
  });
});

// NEO-483 — a listing-on BSC seed is exactly one store with listing on,
// whatever state the saved session is in. It no longer signs in until the login
// carries the seller id (NEO-482/NEO-489's loop is gone): a login that does not
// return the account still sets listing up, and the spaced background read
// (`bscSellerId`) arms for 30 s later; the drain holds the queue
// (`awaitingSeller`) until it lands. The seed makes no profile read of its own.
describe("seedMyTestCredentials — NEO-483 listing-on BSC seed is one store", () => {
  beforeEach(() => {
    process.env.NEONBINDER_BROWSER_URL = "http://localhost:9999";
    __resetContractCache();
    process.env.DEV_BSC_USERNAME = BSC_USERNAME;
    process.env.DEV_BSC_PASSWORD = BSC_PASSWORD;
    process.env.DEV_SPORTLOTS_USERNAME = SL_USERNAME;
    process.env.DEV_SPORTLOTS_PASSWORD = SL_PASSWORD;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete process.env.NEONBINDER_BROWSER_URL;
    delete process.env.DEV_BSC_USERNAME;
    delete process.env.DEV_BSC_PASSWORD;
    delete process.env.DEV_SPORTLOTS_USERNAME;
    delete process.env.DEV_SPORTLOTS_PASSWORD;
    delete process.env.NEONBINDER_PAUSED_PLATFORMS;
  });

  /** The flag-only branch of old: the stored session is correct and renewable. */
  const SIGNED_IN = { username: BSC_USERNAME } as const;
  const SELLER = "seller-482";

  /** What one browser-service login answers. */
  type LoginStep = { sellerId?: string } | { fail: string } | "http500" | "throw";

  /**
   * A browser-service stub that counts logins. Login N answers `steps[N]`
   * (the last step repeats). Any call to a BSC host is recorded in
   * `bscHosts`: the seed makes no marketplace profile read of its own.
   */
  function loginStub(opts: { metadata: { username: string } | 404; steps: LoginStep[] }) {
    const state = { logins: 0, loginUrls: [] as string[], bscHosts: [] as string[], loginBodies: [] as unknown[] };
    const fetchFn: FetchStub = async (url, init) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      if (u.includes("buysportscards.com")) {
        state.bscHosts.push(u);
        throw new Error(`unexpected BSC call: ${u}`);
      }
      if (u.includes("/metadata")) {
        if (opts.metadata === 404) return jsonResponse({ error: "Credentials not found" }, 404);
        return jsonResponse({ username: opts.metadata.username, hasToken: true, expiresAt: 1_900_000_000_000 });
      }
      if (method === "POST" && u.includes("/login/")) {
        const n = state.logins;
        state.logins += 1;
        state.loginUrls.push(u);
        state.loginBodies.push(init?.body ? JSON.parse(String(init.body)) : null);
        const step = opts.steps[Math.min(n, opts.steps.length - 1)];
        if (step === "throw") throw new TypeError("fetch failed");
        if (step === "http500") return jsonResponse({ error: "boom" }, 500);
        if ("fail" in step) return jsonResponse({ success: false, message: step.fail });
        return jsonResponse({ success: true, message: "ok", ...(step.sellerId ? { sellerId: step.sellerId } : {}) });
      }
      throw new Error(`unexpected fetch: ${method} ${u}`);
    };
    return { state, fetchFn };
  }

  const seed = (t: ReturnType<typeof convexTest>, listing?: boolean, sites = ["buysportscards"]) =>
    t.withIdentity({ subject: USER_A }).action(api.testing.seedMyTestCredentials, {
      sites,
      ...(listing !== undefined ? { listing } : {}),
    });

  const sellerIdOf = (t: ReturnType<typeof convexTest>) =>
    t.run(async (ctx) => {
      const profile = (await ctx.db.query("userProfiles").collect()).find((r) => r.userId === USER_A);
      return profile?.marketplaceAccountIds?.bscSellerId ?? null;
    });

  const bscCredentialEntry = (t: ReturnType<typeof convexTest>) =>
    t.run(async (ctx) => {
      const profile = (await ctx.db.query("userProfiles").collect()).find((r) => r.userId === USER_A);
      return profile?.siteCredentials?.find((c: { site: string }) => c.site === "buysportscards");
    });

  const preseedSellerId = (t: ReturnType<typeof convexTest>, accountId: string) =>
    t.mutation(internal.userProfile.setMarketplaceAccountIdInternal, {
      userId: USER_A,
      site: "buysportscards",
      accountId,
    });

  /** Spy on both console channels; `all()` is everything written to either. */
  function captureConsole() {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const all = () => [...log.mock.calls, ...error.mock.calls].map((args) => args.map(String).join(" "));
    const restore = () => {
      log.mockRestore();
      error.mockRestore();
    };
    return { all, restore };
  }

  /** The `startListingWalk` jobs scheduled so far (a listing run starting). */
  const listingWalks = (t: ReturnType<typeof convexTest>) =>
    t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect()).filter((job) =>
        job.name.includes("startListingWalk"),
      ),
    );

  /** The pending background seller-account reads. */
  const pendingFetchTicks = (t: ReturnType<typeof convexTest>) =>
    t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect()).filter(
        (job) => job.name.includes("fetchTick") && job.state.kind === "pending",
      ),
    );

  /** Settle the immediate work and drop the delayed read, as a test that ends must. */
  const settle = async (t: ReturnType<typeof convexTest>) => {
    await drainScheduled(t);
    await cancelScheduled(t);
  };

  /** Another NB owner who already lists from the BSC seller account `accountId`. */
  const otherOwnerListsFrom = (t: ReturnType<typeof convexTest>, accountId: string) =>
    t.run(async (ctx) => {
      await ctx.db.insert("marketplaceListingStates", {
        ownerId: USER_B,
        platform: "bsc",
        platformAccountId: accountId,
        listingStartedAt: Date.now() - 60_000,
        lastUpdated: Date.now() - 60_000,
      });
    });

  /** USER_A's BSC listing row. */
  const ownBscRow = (t: ReturnType<typeof convexTest>) =>
    t.run(async (ctx) =>
      ctx.db
        .query("marketplaceListingStates")
        .withIndex("by_owner_platform", (q) => q.eq("ownerId", USER_A).eq("platform", "bsc"))
        .first(),
    );

  test("the login returns the seller id: exactly one login, saved, listing on, no background read", async () => {
    const t = convexTest(schema, modules);
    const { state, fetchFn } = loginStub({ metadata: 404, steps: [{ sellerId: SELLER }] });
    stubFetch(fetchFn);

    expect((await seed(t, true)).seeded).toEqual([{ site: "buysportscards", stored: true }]);

    expect(state.logins).toBe(1);
    expect(await sellerIdOf(t)).toBe(SELLER);
    const row = await ownBscRow(t);
    expect(row?.testListingOff).toBeUndefined();
    expect(row?.listingStartedAt).toBeTypeOf("number");
    expect(row?.platformAccountId).toBe(SELLER);
    expect(row?.sellerIdFetch).toBeUndefined();
    expect(await listingWalks(t)).toHaveLength(1);
    expect(await pendingFetchTicks(t)).toEqual([]);
    expect((await bscCredentialEntry(t))?.hasCredentials).toBe(true);
    await settle(t);
  });

  test("the login returns no id: still exactly one login, stored true, listing on, the read armed for 30 s", async () => {
    const t = convexTest(schema, modules);
    const { state, fetchFn } = loginStub({ metadata: 404, steps: [{}] });
    stubFetch(fetchFn);
    const before = Date.now();

    expect((await seed(t, true)).seeded).toEqual([{ site: "buysportscards", stored: true }]);
    const after = Date.now();

    expect(state.logins).toBe(1);
    expect(await sellerIdOf(t)).toBeNull();
    const row = await ownBscRow(t);
    expect(row?.testListingOff).toBeUndefined();
    expect(row?.listingStartedAt).toBeTypeOf("number");
    expect(row?.sellerIdFetch).toBeDefined();
    const ticks = await pendingFetchTicks(t);
    expect(ticks).toHaveLength(1);
    expect(ticks[0].scheduledTime).toBeGreaterThanOrEqual(before + 30_000);
    expect(ticks[0].scheduledTime).toBeLessThanOrEqual(after + 30_000);
    expect((await bscCredentialEntry(t))?.hasCredentials).toBe(true);
    await settle(t);
  });

  test.each([
    ["a saved session still good", SIGNED_IN],
    ["no secret yet", 404 as const],
  ])("%s: the same one store with listing on, one login", async (_name, metadata) => {
    const t = convexTest(schema, modules);
    const { state, fetchFn } = loginStub({ metadata, steps: [{ sellerId: SELLER }] });
    stubFetch(fetchFn);

    expect((await seed(t, true)).seeded).toEqual([{ site: "buysportscards", stored: true }]);

    expect(state.logins).toBe(1);
    expect(state.loginUrls[0]).toContain("/login/bsc");
    expect(await sellerIdOf(t)).toBe(SELLER);
    await settle(t);
  });

  test("an earlier listing-off seed's marker is cleared by the listing-on seed", async () => {
    const t = convexTest(schema, modules);
    stubFetch(loginStub({ metadata: 404, steps: [{}] }).fetchFn);
    await seed(t);
    expect((await ownBscRow(t))?.testListingOff).toBe(true);
    vi.unstubAllGlobals();
    __resetContractCache();
    const { state, fetchFn } = loginStub({ metadata: SIGNED_IN, steps: [{}] });
    stubFetch(fetchFn);

    expect((await seed(t, true)).seeded).toEqual([{ site: "buysportscards", stored: true }]);

    expect(state.logins).toBe(1);
    const row = await ownBscRow(t);
    expect(row?.testListingOff).toBeUndefined();
    expect(row?.listingStartedAt).toBeTypeOf("number");
    await settle(t);
  });

  test("the id was already saved: one login, the id kept, no background read", async () => {
    const t = convexTest(schema, modules);
    await preseedSellerId(t, "seller-kept");
    const { state, fetchFn } = loginStub({ metadata: SIGNED_IN, steps: [{}] });
    stubFetch(fetchFn);

    expect((await seed(t, true)).seeded).toEqual([{ site: "buysportscards", stored: true }]);

    expect(state.logins).toBe(1);
    expect(await sellerIdOf(t)).toBe("seller-kept");
    expect((await ownBscRow(t))?.platformAccountId).toBe("seller-kept");
    expect(await pendingFetchTicks(t)).toEqual([]);
    await settle(t);
  });

  test("the login returns the id and another owner lists from it: stored false naming the conflict, no listing run", async () => {
    const t = convexTest(schema, modules);
    await otherOwnerListsFrom(t, SELLER);
    const { state, fetchFn } = loginStub({ metadata: 404, steps: [{ sellerId: SELLER }] });
    stubFetch(fetchFn);

    expect((await seed(t, true)).seeded).toEqual([
      { site: "buysportscards", stored: false, reason: SEED_BSC_SELLER_CONFLICT_REASON },
    ]);
    expect(SEED_BSC_SELLER_CONFLICT_REASON).toContain("sellerConflict");

    expect(state.logins).toBe(1);
    expect(await sellerIdOf(t)).toBe(SELLER);
    const row = await ownBscRow(t);
    expect(row?.dormant).toBe("sellerConflict");
    expect(row?.listingStartedAt).toBeUndefined();
    expect(await listingWalks(t)).toEqual([]);
    await settle(t);
  });

  test.each([
    ["saved session still good", SIGNED_IN],
    ["no secret yet", 404 as const],
  ])("id already saved (%s), another owner lists from it: stored false naming the conflict, no listing run", async (_name, metadata) => {
    const t = convexTest(schema, modules);
    await preseedSellerId(t, "seller-kept");
    await otherOwnerListsFrom(t, "seller-kept");
    const { state, fetchFn } = loginStub({ metadata, steps: [{}] });
    stubFetch(fetchFn);

    expect((await seed(t, true)).seeded).toEqual([
      { site: "buysportscards", stored: false, reason: SEED_BSC_SELLER_CONFLICT_REASON },
    ]);

    expect(state.logins).toBe(1);
    expect((await ownBscRow(t))?.dormant).toBe("sellerConflict");
    expect(await listingWalks(t)).toEqual([]);
    await settle(t);
  });

  test.each([
    ["a non-ok response", "http500" as const],
    ["a browser success:false", { fail: "BSC refused the sign-in." } as const],
    ["a thrown request", "throw" as const],
  ])("%s on the login: stored false with a reason, one login, no id, no background read", async (_name, step) => {
    const t = convexTest(schema, modules);
    const { state, fetchFn } = loginStub({ metadata: 404, steps: [step] });
    stubFetch(fetchFn);

    const [entry] = (await seed(t, true)).seeded;

    expect(entry.stored).toBe(false);
    expect(entry.reason).toBeTruthy();
    expect(state.logins).toBe(1);
    expect(await sellerIdOf(t)).toBeNull();
    expect(await pendingFetchTicks(t)).toEqual([]);
    await settle(t);
  });

  test("a success:false login's own message is the reason", async () => {
    const t = convexTest(schema, modules);
    const { fetchFn } = loginStub({ metadata: 404, steps: [{ fail: "BSC refused the sign-in." }] });
    stubFetch(fetchFn);
    // The same login, called straight, gives the message the seed must pass on.
    const direct = await t.action(internal.credentials.storeTestCredentials, {
      userId: USER_A,
      site: "buysportscards",
      username: BSC_USERNAME,
      password: BSC_PASSWORD,
      listing: true,
    });
    expect(direct.success).toBe(false);

    __resetContractCache();
    const [entry] = (await seed(t, true)).seeded;
    expect(entry).toEqual({ site: "buysportscards", stored: false, reason: direct.message });
    await settle(t);
  });

  test("storeTestCredentials itself throws: stored false with the message", async () => {
    // A throw out of the action (not a result): wrap its handler so the
    // seed's runAction rejects.
    const real = (await modules["./credentials.ts"]()) as Record<string, unknown>;
    const t = convexTest(schema, {
      ...modules,
      "./credentials.ts": async () => ({
        ...real,
        storeTestCredentials: Object.assign(() => undefined, real.storeTestCredentials as object, {
          _handler: async () => {
            throw new Error("store exploded");
          },
        }),
      }),
    });
    await preseedSellerId(t, "seller-kept");
    stubFetch(async () => {
      throw new Error("no fetch expected");
    });

    const [entry] = (await seed(t, true)).seeded;

    expect(entry.stored).toBe(false);
    expect(entry.reason).toContain("store exploded");
    expect(await sellerIdOf(t)).toBe("seller-kept");
  });

  test.each([
    ["listing off (flag-only)", SIGNED_IN, false],
    ["listing off (store)", 404 as const, false],
    ["listing unset (store)", 404 as const, undefined],
  ])("%s: no seller id read and no background read, even with a login that returns no id", async (_name, metadata, listing) => {
    const t = convexTest(schema, modules);
    const { state, fetchFn } = loginStub({ metadata, steps: [{}] });
    stubFetch(fetchFn);

    expect((await seed(t, listing)).seeded).toEqual([{ site: "buysportscards", stored: true }]);

    expect(state.logins).toBe(metadata === 404 ? 1 : 0);
    expect(state.bscHosts).toEqual([]);
    expect(await sellerIdOf(t)).toBeNull();
    expect(await pendingFetchTicks(t)).toEqual([]);
    await settle(t);
  });

  test("SportLots with listing on: one login at most, no seller id read", async () => {
    const t = convexTest(schema, modules);
    const { state, fetchFn } = loginStub({ metadata: 404, steps: [{}] });
    stubFetch(fetchFn);

    expect((await seed(t, true, ["sportlots"])).seeded).toEqual([{ site: "sportlots", stored: true }]);

    expect(state.logins).toBe(1);
    expect(state.loginUrls[0]).toContain("/login/sportlots");
    expect(await sellerIdOf(t)).toBeNull();
    expect(await pendingFetchTicks(t)).toEqual([]);
    await settle(t);
  });

  test("BSC paused: skipped first, no browser-service or BSC call, no id", async () => {
    process.env.NEONBINDER_PAUSED_PLATFORMS = "buysportscards";
    const t = convexTest(schema, modules);
    let fetchCalled = false;
    stubFetch(async (url, init) => {
      fetchCalled = true;
      throw new Error(`unexpected fetch: ${init?.method ?? "GET"} ${String(url)}`);
    });

    expect((await seed(t, true)).seeded).toEqual([{ site: "buysportscards", stored: false, skipped: true }]);

    expect(fetchCalled).toBe(false);
    expect(await sellerIdOf(t)).toBeNull();
  });

  test("the seed never calls a BSC host itself, on any path", async () => {
    for (const [metadata, steps] of [
      [404, [{}]],
      [SIGNED_IN, [{}]],
      [404, [{ sellerId: SELLER }]],
    ] as const) {
      const t = convexTest(schema, modules);
      __resetContractCache();
      const { state, fetchFn } = loginStub({ metadata, steps: [...steps] });
      stubFetch(fetchFn);
      await seed(t, true);
      expect(state.bscHosts).toEqual([]);
      await settle(t);
    }
  });

  test("no reason or console line carries the seller id, the password or a token", async () => {
    const SECRET_ID = "seller-secret-id-482";
    const cases: Array<[string, { username: string } | 404, LoginStep[]]> = [
      ["saved on the login", 404, [{ sellerId: SECRET_ID }]],
      ["no id on the login", 404, [{}]],
      ["login fails", 404, ["http500"]],
      ["login throws", 404, ["throw"]],
      ["success:false", SIGNED_IN, [{ fail: "BSC refused the sign-in." }]],
    ];
    for (const [, metadata, steps] of cases) {
      const t = convexTest(schema, modules);
      __resetContractCache();
      const { fetchFn } = loginStub({ metadata, steps });
      stubFetch(fetchFn);
      const con = captureConsole();

      const result = await seed(t, true);

      const haystack = [JSON.stringify(result), ...con.all()].join("\n");
      expect(haystack).not.toContain(SECRET_ID);
      expect(haystack).not.toContain(BSC_PASSWORD);
      expect(haystack).not.toMatch(/token/i);
      await settle(t);
      con.restore();
    }
  });

  test("the login request carries the dev password only in its body, and the seed result never does", async () => {
    const t = convexTest(schema, modules);
    const { state, fetchFn } = loginStub({ metadata: 404, steps: [{ sellerId: SELLER }] });
    stubFetch(fetchFn);

    const result = await seed(t, true);

    expect(state.loginBodies).toEqual([expect.objectContaining({ username: BSC_USERNAME, password: BSC_PASSWORD })]);
    expect(JSON.stringify(result)).not.toContain(BSC_PASSWORD);
    await settle(t);
  });

  test("fails closed when TESTING_RESET_SECRET is unset: throws, no login, nothing saved", async () => {
    const t = convexTest(schema, modules);
    const { state, fetchFn } = loginStub({ metadata: 404, steps: [{ sellerId: SELLER }] });
    stubFetch(fetchFn);
    delete process.env.TESTING_RESET_SECRET;

    await expect(seed(t, true)).rejects.toThrow(/not enabled/i);

    expect(state.logins).toBe(0);
    expect(await sellerIdOf(t)).toBeNull();
  });
});

// NEO-121 — the scan-visibility fixture. It exists so an E2E flow can look at a
// purchase row that has USPS scans on it; the only organic route to one is a
// real purchase plus three days of USPS, neither of which a CI run has.
//
// What matters here is that it writes through the SAME two internal writers the
// product uses, that it is idempotent (a re-run must not accumulate rows on a
// worker account that is reused for the life of the deployment), that it is
// scoped to the caller, and that it is dead on production.
describe("seedMyTestCredentials — label-scans fixture", () => {
  beforeEach(() => {
    process.env.NEONBINDER_BROWSER_URL = "http://localhost:9999";
    __resetContractCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.NEONBINDER_BROWSER_URL;
    delete process.env.DEV_EASYPOST_API_KEY;
  });

  async function readFixtureRows(
    t: ReturnType<typeof convexTest>,
    userId: string,
  ) {
    return await t.run(async (ctx) => {
      const rows = await ctx.db.query("labelPurchases").collect();
      return rows.filter((row) => row.userId === userId);
    });
  }

  test("files one purchase with the four-scan history, and calls no marketplace", async () => {
    const t = convexTest(schema, modules);
    let fetchCalled = false;
    vi.stubGlobal("fetch", (async () => {
      fetchCalled = true;
      throw new Error("the scan fixture must not call out");
    }) as unknown as typeof fetch);

    const result = await t
      .withIdentity({ subject: USER_A })
      .action(api.testing.seedMyTestCredentials, { sites: ["label-scans"] });

    expect(result.seeded).toEqual([{ site: "label-scans", stored: true }]);
    // The selector is NOT a site: it must never fall through to the loop's
    // "no dev creds configured" skip branch, and it must not trigger a login.
    expect(fetchCalled).toBe(false);

    const rows = await readFixtureRows(t, USER_A);
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row.trackingCode).toHaveLength(31);
    expect(row.trackingStatus).toBe("out_for_delivery");
    expect(row.publicTrackingUrl).toMatch(/^https:\/\//);
    expect(row.scans?.map((scan: { message: string }) => scan.message)).toEqual([
      "Origin Processing Cancellation of Postage",
      "Origin Primary Processing",
      "Destination MMP Processing",
      "Delivery",
    ]);
    // Oldest → newest, and the newest is the one the row summarises.
    expect(row.scans?.at(-1)?.city).toBe("OLYMPIA");
    expect(row.lastScanAt).toBe(row.scans?.at(-1)?.at);
  });

  test("the fixture row carries a buyer scan page token (NEO-764)", async () => {
    const t = convexTest(schema, modules);
    vi.stubGlobal("fetch", (async () => {
      throw new Error("the scan fixture must not call out");
    }) as unknown as typeof fetch);

    await t
      .withIdentity({ subject: USER_A })
      .action(api.testing.seedMyTestCredentials, { sites: ["label-scans"] });

    const [row] = await readFixtureRows(t, USER_A);
    expect(row.scanPageToken).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  test("a fixture row filed before tokens existed gets one, and keeps it on the next seed (NEO-764)", async () => {
    const t = convexTest(schema, modules);
    vi.stubGlobal("fetch", (async () => {
      throw new Error("the scan fixture must not call out");
    }) as unknown as typeof fetch);

    const caller = t.withIdentity({ subject: USER_A });
    await caller.action(api.testing.seedMyTestCredentials, { sites: ["label-scans"] });
    const [seeded] = await readFixtureRows(t, USER_A);
    // Make it look like a row from before this shipped.
    await t.run(async (ctx) => ctx.db.patch(seeded._id, { scanPageToken: undefined }));
    expect((await readFixtureRows(t, USER_A))[0].scanPageToken).toBeUndefined();

    await caller.action(api.testing.seedMyTestCredentials, { sites: ["label-scans"] });
    const [filled] = await readFixtureRows(t, USER_A);
    expect(filled.scanPageToken).toMatch(/^[A-Za-z0-9_-]{22}$/);

    await caller.action(api.testing.seedMyTestCredentials, { sites: ["label-scans"] });
    expect((await readFixtureRows(t, USER_A))[0].scanPageToken).toBe(filled.scanPageToken);
  });

  test("label-scans-empty also files a second row: a buyer link, pre_transit, no scans (NEO-764)", async () => {
    const t = convexTest(schema, modules);
    let fetchCalled = false;
    vi.stubGlobal("fetch", (async () => {
      fetchCalled = true;
      throw new Error("the scan fixture must not call out");
    }) as unknown as typeof fetch);

    const caller = t.withIdentity({ subject: USER_A });
    const result = await caller.action(api.testing.seedMyTestCredentials, {
      sites: ["label-scans", "label-scans-empty"],
    });
    expect(result.seeded).toEqual([
      { site: "label-scans", stored: true },
      { site: "label-scans-empty", stored: true },
    ]);
    expect(fetchCalled).toBe(false);

    const rows = await readFixtureRows(t, USER_A);
    expect(rows).toHaveLength(2);
    const empty = rows.find((row) => row.toAddress.name === "Scan Fixture Empty Buyer");
    const full = rows.find((row) => row.toAddress.name === "Scan Fixture Buyer");
    expect(empty?.scanPageToken).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(empty?.trackingStatus).toBe("pre_transit");
    expect(empty?.scans ?? []).toHaveLength(0);
    expect(empty?.scanPageToken).not.toBe(full?.scanPageToken);
    expect(full?.scans).toHaveLength(4);

    // The buyer's page answers it: pre_transit and no scans.
    const page = await t.query(api.publicTracking.scanPage, { token: empty!.scanPageToken! });
    expect(page).toEqual({
      status: "pre_transit",
      purchasedAt: empty!.purchasedAt,
      seller: { name: "Dugout Card Shop" },
      scans: [],
    });
  });

  test("the scan fixtures give the test user a public store name once, and keep their own username (NEO-764)", async () => {
    const t = convexTest(schema, modules);
    vi.stubGlobal("fetch", (async () => {
      throw new Error("the scan fixture must not call out");
    }) as unknown as typeof fetch);
    const caller = t.withIdentity({ subject: USER_A });
    const profiles = () =>
      t.run(async (ctx) =>
        ctx.db.query("publicProfiles").withIndex("by_user", (q) => q.eq("userId", USER_A)).collect(),
      );

    await caller.action(api.testing.seedMyTestCredentials, { sites: ["label-scans", "label-scans-empty"] });
    await caller.action(api.testing.seedMyTestCredentials, { sites: ["label-scans"] });
    const made = await profiles();
    expect(made).toHaveLength(1);
    expect(made[0].displayName).toBe("Dugout Card Shop");
    expect(made[0].photoUrl).toBeUndefined();
    expect(made[0].username).toMatch(/^dugout-shop-[a-z0-9-]+$/);

    await t.run(async (ctx) => ctx.db.patch(made[0]._id, { username: "my-own-store", displayName: "Renamed" }));
    await caller.action(api.testing.seedMyTestCredentials, { sites: ["label-scans"] });
    const kept = await profiles();
    expect(kept).toHaveLength(1);
    expect(kept[0].username).toBe("my-own-store");
    expect(kept[0].displayName).toBe("Dugout Card Shop");
  });

  test("label-scans-empty alone files only the empty row, and a re-seed re-uses it (NEO-764)", async () => {
    const t = convexTest(schema, modules);
    vi.stubGlobal("fetch", (async () => {
      throw new Error("the scan fixture must not call out");
    }) as unknown as typeof fetch);

    const caller = t.withIdentity({ subject: USER_A });
    await caller.action(api.testing.seedMyTestCredentials, { sites: ["label-scans-empty"] });
    const first = await readFixtureRows(t, USER_A);
    expect(first).toHaveLength(1);
    expect(first[0].toAddress.name).toBe("Scan Fixture Empty Buyer");

    await caller.action(api.testing.seedMyTestCredentials, { sites: ["label-scans-empty"] });
    const again = await readFixtureRows(t, USER_A);
    expect(again).toHaveLength(1);
    expect(again[0]._id).toEqual(first[0]._id);
    expect(again[0].scanPageToken).toBe(first[0].scanPageToken);
  });

  test("label-scans-problem files a returned-to-sender row (two scans) and a failed row (none), each with a buyer link (NEO-764)", async () => {
    const t = convexTest(schema, modules);
    let fetchCalled = false;
    vi.stubGlobal("fetch", (async () => {
      fetchCalled = true;
      throw new Error("the scan fixture must not call out");
    }) as unknown as typeof fetch);

    const caller = t.withIdentity({ subject: USER_A });
    const result = await caller.action(api.testing.seedMyTestCredentials, {
      sites: ["label-scans", "label-scans-empty", "label-scans-problem"],
    });
    expect(result.seeded).toEqual([
      { site: "label-scans", stored: true },
      { site: "label-scans-empty", stored: true },
      { site: "label-scans-problem", stored: true },
    ]);
    expect(fetchCalled).toBe(false);

    const rows = await readFixtureRows(t, USER_A);
    expect(rows).toHaveLength(4);
    const byName = (name: string) => rows.find((row) => row.toAddress.name === name);
    const returned = byName("Scan Fixture Returned Buyer");
    const failed = byName("Scan Fixture Failed Buyer");

    expect(returned?.trackingStatus).toBe("return_to_sender");
    expect(returned?.scans?.map((scan: { message: string }) => scan.message)).toEqual([
      "Origin Processing Cancellation of Postage",
      "Return to Sender",
    ]);
    expect(returned?.scans?.[0]).toMatchObject({ city: "MADISON", state: "WI" });
    expect(returned?.lastScanAt).toBe(returned?.scans?.at(-1)?.at);
    expect(failed?.trackingStatus).toBe("failure");
    expect(failed?.scans ?? []).toHaveLength(0);

    // Four rows, four distinct buyer tokens, four distinct tracking codes.
    const tokens = rows.map((row) => row.scanPageToken);
    for (const token of tokens) expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(new Set(tokens).size).toBe(4);
    expect(new Set(rows.map((row) => row.trackingCode)).size).toBe(4);

    // The buyer's page answers each with its problem status.
    const returnedPage = await t.query(api.publicTracking.scanPage, { token: returned!.scanPageToken! });
    expect(returnedPage).toMatchObject({ status: "return_to_sender", seller: { name: "Dugout Card Shop" } });
    expect(returnedPage?.scans).toHaveLength(2);
    const failedPage = await t.query(api.publicTracking.scanPage, { token: failed!.scanPageToken! });
    expect(failedPage).toMatchObject({ status: "failure", scans: [] });
  });

  test("label-scans-problem alone files only the two problem rows, and a re-seed re-uses them (NEO-764)", async () => {
    const t = convexTest(schema, modules);
    vi.stubGlobal("fetch", (async () => {
      throw new Error("the scan fixture must not call out");
    }) as unknown as typeof fetch);

    const caller = t.withIdentity({ subject: USER_A });
    await caller.action(api.testing.seedMyTestCredentials, { sites: ["label-scans-problem"] });
    const first = await readFixtureRows(t, USER_A);
    expect(first.map((row) => row.toAddress.name).sort()).toEqual([
      "Scan Fixture Failed Buyer",
      "Scan Fixture Returned Buyer",
    ]);

    await caller.action(api.testing.seedMyTestCredentials, { sites: ["label-scans-problem"] });
    const again = await readFixtureRows(t, USER_A);
    expect(again).toHaveLength(2);
    for (const row of again) {
      const before = first.find((f) => f._id === row._id);
      expect(before).toBeDefined();
      expect(row.scanPageToken).toBe(before?.scanPageToken);
    }
    expect(again.find((row) => row.toAddress.name === "Scan Fixture Returned Buyer")?.scans).toHaveLength(2);
  });

  test("label-scans and label-scans-empty alone file no problem rows (NEO-764)", async () => {
    const t = convexTest(schema, modules);
    vi.stubGlobal("fetch", (async () => {
      throw new Error("the scan fixture must not call out");
    }) as unknown as typeof fetch);

    await t
      .withIdentity({ subject: USER_A })
      .action(api.testing.seedMyTestCredentials, { sites: ["label-scans", "label-scans-empty"] });
    const names = (await readFixtureRows(t, USER_A)).map((row) => row.toAddress.name).sort();
    expect(names).toEqual(["Scan Fixture Buyer", "Scan Fixture Empty Buyer"]);
  });

  test("label-scans alone files no empty row (NEO-764)", async () => {
    const t = convexTest(schema, modules);
    vi.stubGlobal("fetch", (async () => {
      throw new Error("the scan fixture must not call out");
    }) as unknown as typeof fetch);

    await t.withIdentity({ subject: USER_A }).action(api.testing.seedMyTestCredentials, { sites: ["label-scans"] });
    const rows = await readFixtureRows(t, USER_A);
    expect(rows.map((row) => row.toAddress.name)).toEqual(["Scan Fixture Buyer"]);
  });

  test("is idempotent: a second seed re-uses the row instead of filing another", async () => {
    const t = convexTest(schema, modules);
    vi.stubGlobal("fetch", (async () => {
      throw new Error("the scan fixture must not call out");
    }) as unknown as typeof fetch);

    const caller = t.withIdentity({ subject: USER_A });
    await caller.action(api.testing.seedMyTestCredentials, {
      sites: ["label-scans"],
    });
    const first = (await readFixtureRows(t, USER_A))[0];

    await caller.action(api.testing.seedMyTestCredentials, {
      sites: ["label-scans"],
    });
    const rows = await readFixtureRows(t, USER_A);

    expect(rows).toHaveLength(1);
    expect(rows[0]._id).toEqual(first._id);
    // Re-applied rather than no-op'd: the snapshot's `updatedAt` is `now`, so
    // it clears the monotonic guard every run and the scan times stay recent.
    expect(rows[0].trackerUpdatedAt).toBeGreaterThanOrEqual(
      first.trackerUpdatedAt ?? 0,
    );
    expect(rows[0].scans).toHaveLength(4);
  });

  test("seeds only the caller — one worker's fixture is not another's", async () => {
    const t = convexTest(schema, modules);
    vi.stubGlobal("fetch", (async () => {
      throw new Error("the scan fixture must not call out");
    }) as unknown as typeof fetch);

    await t
      .withIdentity({ subject: USER_A })
      .action(api.testing.seedMyTestCredentials, { sites: ["label-scans"] });
    await t
      .withIdentity({ subject: USER_B })
      .action(api.testing.seedMyTestCredentials, { sites: ["label-scans"] });

    // Two rows carrying the SAME synthetic shipment id, one per user — which is
    // exactly why the lookup filters on userId as well as the index.
    expect(await readFixtureRows(t, USER_A)).toHaveLength(1);
    expect(await readFixtureRows(t, USER_B)).toHaveLength(1);
  });

  test("is dead on production: no enabling flag, no row", async () => {
    delete process.env.TESTING_RESET_SECRET;
    const t = convexTest(schema, modules);

    await expect(
      t
        .withIdentity({ subject: USER_A })
        .action(api.testing.seedMyTestCredentials, { sites: ["label-scans"] }),
    ).rejects.toThrow(/not enabled on this deployment/);

    expect(await readFixtureRows(t, USER_A)).toHaveLength(0);
  });
});

describe("backdateMyDashboardVisit (NEO-464)", () => {
  test("fails closed when TESTING_RESET_SECRET is unset (production)", async () => {
    const t = convexTest(schema, modules);
    delete process.env.TESTING_RESET_SECRET;
    await expect(
      t.withIdentity({ subject: USER_A }).mutation(api.testing.backdateMyDashboardVisit, {}),
    ).rejects.toThrow(/not enabled/i);
  });

  test("refuses an anonymous caller", async () => {
    const t = convexTest(schema, modules);
    await expect(t.mutation(api.testing.backdateMyDashboardVisit, {})).rejects.toThrow(/Not authenticated/);
  });

  test("is a no-op before the caller's first open", async () => {
    const t = convexTest(schema, modules);
    const result = await t.withIdentity({ subject: USER_A }).mutation(api.testing.backdateMyDashboardVisit, {});
    expect(result).toEqual({ backdated: false });
  });

  test("moves only the caller's open back, so the next open starts a new visit from there", async () => {
    const t = convexTest(schema, modules);
    const me = t.withIdentity({ subject: USER_A });
    const other = t.withIdentity({ subject: USER_B });
    expect(await me.mutation(api.dashboard.markVisit, {})).toEqual({ sinceMs: null });
    await other.mutation(api.dashboard.markVisit, {});
    const visitOf = (userId: string) =>
      t.run(async (ctx) =>
        (
          await ctx.db
            .query("userProfiles")
            .withIndex("by_user", (q) => q.eq("userId", userId))
            .unique()
        )?.dashboardVisit,
      );
    const otherBefore = await visitOf(USER_B);

    const before = Date.now();
    expect(await me.mutation(api.testing.backdateMyDashboardVisit, {})).toEqual({ backdated: true });
    const moved = await visitOf(USER_A);
    expect(moved?.sinceAt).toBeUndefined();
    expect(moved!.seenAt).toBeLessThanOrEqual(before - VISIT_GAP_MS);

    // The next open is a new visit whose "new" starts at the moved open.
    expect(await me.mutation(api.dashboard.markVisit, {})).toEqual({ sinceMs: moved!.seenAt });
    // Another account's visit is untouched.
    expect(await visitOf(USER_B)).toEqual(otherBefore);
  });
});

describe("dashboard seeds: a test sale and test sync records (NEO-464)", () => {
  async function withBoxedCard() {
    const t = convexTest(schema, modules);
    const fx = await seedCollectionCatalog(t);
    await priceEveryVariant(t, USER_A); // NEO-844: a box takes a card only with its common price
    const me = t.withIdentity({ subject: USER_A });
    const box = await t.run((ctx) =>
      ctx.db.insert("collectionContainers", { ownerId: USER_A, kind: "box", name: "Show box", lastUpdated: 0 }),
    );
    await me.mutation(api.collection.addHave, { cardId: fx.gooden1, homeId: box });
    return { t, fx, me, other: t.withIdentity({ subject: USER_B }) };
  }
  const listing = (t: ReturnType<typeof convexTest>, platform: "bsc" | "ebay" | "myslabs") =>
    t.run((ctx) =>
      ctx.db.insert("marketplaceListingStates", { ownerId: USER_A, platform, listingStartedAt: 1, lastUpdated: 1 }),
    );

  test("fail closed when TESTING_RESET_SECRET is unset (production), and refuse an anonymous caller", async () => {
    const t = convexTest(schema, modules);
    await expect(t.mutation(api.testing.seedMyTestSale, {})).rejects.toThrow(/Not authenticated/);
    await expect(t.mutation(api.testing.seedMyTestSync, { pending: true, error: true })).rejects.toThrow(/Not authenticated/);
    await expect(t.mutation(api.testing.clearMyTestDashboardSeeds, {})).rejects.toThrow(/Not authenticated/);
    delete process.env.TESTING_RESET_SECRET;
    const me = t.withIdentity({ subject: USER_A });
    await expect(me.mutation(api.testing.seedMyTestSale, {})).rejects.toThrow(/not enabled/i);
    await expect(me.mutation(api.testing.seedMyTestSync, { pending: true, error: false })).rejects.toThrow(/not enabled/i);
    await expect(me.mutation(api.testing.clearMyTestDashboardSeeds, {})).rejects.toThrow(/not enabled/i);
  });

  test("a sale of the caller's boxed card waiting to ship: the sales section and Out the Door read it; the clear takes only it away", async () => {
    const { t, fx, me, other } = await withBoxedCard();
    // A real order stays.
    await t.run((ctx) =>
      ctx.db.insert("marketplaceSales", {
        ownerId: USER_A,
        platform: "ebay",
        orderId: "real-1",
        orderNo: "R-1",
        orderDate: 1,
        status: "FULFILLED",
        totals: {},
        items: [],
        firstSeenAt: 1,
        lastUpdated: 1,
      }),
    );
    const seeded = await me.mutation(api.testing.seedMyTestSale, {});
    expect(seeded).toMatchObject({ platform: "bsc", matched: true });
    const sales = await me.query(api.dashboard.sales, {});
    expect(sales.dealer).toBe(true);
    expect(sales.orders).toHaveLength(1);
    expect(sales.orders[0]).toMatchObject({ orderNo: seeded.orderNo, lines: [{ cardId: fx.gooden1, quantity: 1 }] });
    // Another collector sees nothing of it.
    expect((await other.query(api.dashboard.sales, {})).dealer).toBe(false);

    expect(await me.mutation(api.testing.clearMyTestDashboardSeeds, {})).toEqual({ sales: 1, queued: 0, records: 0 });
    const after = await me.query(api.dashboard.sales, {});
    expect(after.orders).toEqual([]);
    expect(after.dealer).toBe(true);
  });

  test("NEO-853: the sale is dated yesterday, or now when asked, so sales today counts only the second", async () => {
    const { me } = await withBoxedCard();
    const dayStartMs = new Date().setHours(0, 0, 0, 0);
    await me.mutation(api.testing.seedMyTestSale, {});
    expect(await me.query(api.dashboard.salesTotals, { dayStartMs })).toEqual({
      today: { cents: 0, orders: 0, more: false },
      week: { cents: 500, orders: 1, more: false },
    });
    await me.mutation(api.testing.seedMyTestSale, { soldToday: true });
    expect(await me.query(api.dashboard.salesTotals, { dayStartMs })).toEqual({
      today: { cents: 500, orders: 1, more: false },
      week: { cents: 1000, orders: 2, more: false },
    });
  });

  test("never on a platform NB polls for the caller; refused when NB polls them all", async () => {
    const { t, me } = await withBoxedCard();
    await listing(t, "bsc");
    expect((await me.mutation(api.testing.seedMyTestSale, {})).platform).toBe("ebay");
    await listing(t, "ebay");
    await expect(me.mutation(api.testing.seedMyTestSale, {})).rejects.toThrow(/every marketplace/);
  });

  test("NEO-749: on a deployment wired to MySlabs, the sale goes there when NB lists nowhere else, and the seeds cover it", async () => {
    vi.stubEnv("MYSLABS_ENVIRONMENT", "production");
    try {
      const { t, me } = await withBoxedCard();
      await listing(t, "bsc");
      await listing(t, "ebay");
      // MySlabs is the one platform NB does not poll for the caller: the sale is a paid MySlabs order.
      const sale = await me.mutation(api.testing.seedMyTestSale, {});
      expect(sale.platform).toBe("myslabs");
      const stored = await t.run((ctx) => ctx.db.query("marketplaceSales").collect());
      expect(stored.map((o) => [o.platform, o.status])).toEqual([["myslabs", "PAID"]]);
      await me.mutation(api.testing.clearMyTestDashboardSeeds, {});
      // Once NB lists there too, no platform is quiet.
      await listing(t, "myslabs");
      await expect(me.mutation(api.testing.seedMyTestSale, {})).rejects.toThrow(/every marketplace/);
      // The sync seed reports MySlabs beside the others, and the grader hold is written on MySlabs only.
      const held = await me.mutation(api.testing.seedMyTestSync, { pending: false, error: false, held: "graderNotTaken" });
      expect(held.platforms.map((p) => [p.platform, p.held])).toEqual([
        ["bsc", false],
        ["ebay", false],
        ["myslabs", true],
      ]);
      const records = await t.run((ctx) => ctx.db.query("marketplaceListingSyncs").collect());
      expect(records.map((r) => [r.platform, r.problems?.[0]?.reason])).toEqual([["myslabs", "graderNotTaken"]]);
      await me.mutation(api.testing.clearMyTestDashboardSeeds, {});
      expect(await t.run((ctx) => ctx.db.query("marketplaceListingSyncs").collect())).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test("NEO-749: noLeague is still eBay's alone when MySlabs is wired", async () => {
    vi.stubEnv("MYSLABS_ENVIRONMENT", "production");
    try {
      const { me } = await withBoxedCard();
      const held = await me.mutation(api.testing.seedMyTestSync, { pending: false, error: false, held: "noLeague" });
      expect(held.platforms.map((p) => [p.platform, p.held])).toEqual([
        ["bsc", false],
        ["ebay", true],
        ["myslabs", false],
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test("the sync seed never queues a card where NB lists the caller (a real sync would send it); the failed set still goes there", async () => {
    const { t, fx, me } = await withBoxedCard();
    await listing(t, "ebay");
    expect(await me.mutation(api.testing.seedMyTestSync, { pending: true, error: true })).toEqual({
      platforms: [
        { platform: "bsc", pending: true, error: true },
        {
          platform: "ebay",
          pending: false,
          error: true,
          note: "no queued card: NB lists this account here, so a real sync would pick it up",
        },
      ],
    });
    const queued = await t.run((ctx) =>
      ctx.db
        .query("listingOutbox")
        .withIndex("by_owner_platform_changed", (q) => q.eq("ownerId", USER_A).eq("platform", "ebay"))
        .collect(),
    );
    expect(queued).toEqual([]);
    // On the platform NB pushes, the record reads to the next real run exactly as no record: a full read.
    const records = await t.run((ctx) =>
      ctx.db
        .query("marketplaceListingSyncs")
        .withIndex("by_owner_variant_platform", (q) => q.eq("ownerId", USER_A).eq("variantId", fx.baseId))
        .collect(),
    );
    const byPlatform = Object.fromEntries(records.map((r) => [r.platform, r]));
    // No platform's record ever claims a success: were NB to start listing there, its first run is a full read too.
    expect(byPlatform.ebay.lastSuccessAt).toBeUndefined();
    expect(byPlatform.ebay.conditionsPushed).toEqual([]);
    expect(byPlatform.bsc.lastSuccessAt).toBeUndefined();
    expect(byPlatform.bsc.conditionsPushed).toEqual([]);

    // Listed everywhere: no card is queued anywhere, the failed sets still are.
    await me.mutation(api.testing.clearMyTestDashboardSeeds, {});
    await listing(t, "bsc");
    const all = await me.mutation(api.testing.seedMyTestSync, { pending: true, error: true });
    expect(all.platforms.map((p) => [p.platform, p.pending, p.error])).toEqual([
      ["bsc", false, true],
      ["ebay", false, true],
    ]);
  });

  test("with no card at all, the sale is a line NB could not tie to a card; the sync seed is refused", async () => {
    const t = convexTest(schema, modules);
    const me = t.withIdentity({ subject: USER_A });
    expect((await me.mutation(api.testing.seedMyTestSale, {})).matched).toBe(false);
    const sales = await me.query(api.dashboard.sales, {});
    expect(sales.orders[0].lines).toEqual([{ quantity: 1 }]);
    await expect(me.mutation(api.testing.seedMyTestSync, { pending: true, error: false })).rejects.toThrow(/Add a card to a box/);
  });

  test("a pending card and a failed set show in the dashboard's sync status; the clear removes only them", async () => {
    const { t, fx, me, other } = await withBoxedCard();
    // A real queued card stays.
    await t.run((ctx) =>
      ctx.db.insert("listingOutbox", { ownerId: USER_A, platform: "bsc", cardId: fx.gold1, variantId: fx.goldId, seq: 3, changedAt: 1 }),
    );
    expect(await me.mutation(api.testing.seedMyTestSync, { pending: true, error: true })).toEqual({
      platforms: [
        { platform: "bsc", pending: true, error: true },
        { platform: "ebay", pending: true, error: true },
      ],
    });
    const alerts = await me.query(api.dashboard.syncAlerts, {});
    expect(alerts.pending).toEqual([
      { platform: "bsc", cards: 2, more: false },
      { platform: "ebay", cards: 1, more: false },
    ]);
    expect(alerts.sets).toHaveLength(2);
    expect(alerts.sets.map((s) => s.platform).sort()).toEqual(["bsc", "ebay"]);
    for (const set of alerts.sets) {
      expect(set).toMatchObject({ variantId: fx.baseId, failed: true, heldBack: 1 });
      expect(set.cards).toEqual([{ cardId: fx.gooden1, reason: "noPrice", detail: "(Test) No price set." }]);
    }
    expect(await other.query(api.dashboard.syncAlerts, {})).toEqual({ pending: [], sets: [], more: false });

    // Seeding again rewrites its own records rather than stacking a second failure.
    await me.mutation(api.testing.seedMyTestSync, { pending: false, error: true });
    expect((await me.query(api.dashboard.syncAlerts, {})).sets).toHaveLength(2);

    expect(await me.mutation(api.testing.clearMyTestDashboardSeeds, {})).toEqual({ sales: 0, queued: 2, records: 2 });
    expect(await me.query(api.dashboard.syncAlerts, {})).toEqual({
      pending: [{ platform: "bsc", cards: 1, more: false }],
      sets: [],
      more: false,
    });
  });

  test("a seeded order is never handed to the order poll, even once NB polls that platform for the caller", async () => {
    const { t, me } = await withBoxedCard();
    const seeded = await me.mutation(api.testing.seedMyTestSale, {});
    expect(seeded.platform).toBe("bsc");
    // A real order waiting to ship, which the poll must still re-read.
    await t.run((ctx) =>
      ctx.db.insert("marketplaceSales", {
        ownerId: USER_A,
        platform: "bsc",
        orderId: "real-open-1",
        orderNo: "R-2",
        orderDate: 2,
        status: "READY_TO_SHIP",
        totals: {},
        items: [],
        firstSeenAt: 2,
        lastUpdated: 2,
      }),
    );
    // The caller starts listing on BuySportsCards: a saved sign-in and a started state, so the poll runs.
    await listing(t, "bsc");
    await t.run(async (ctx) => {
      const profile = await ctx.db
        .query("userProfiles")
        .withIndex("by_user", (q) => q.eq("userId", USER_A))
        .unique();
      const siteCredentials = [{ site: "buysportscards", hasCredentials: true }];
      if (profile) await ctx.db.patch(profile._id, { siteCredentials } as never);
      else await ctx.db.insert("userProfiles", { userId: USER_A, siteCredentials } as never);
    });
    const input = await t.query(internal.listingSales.pollInput, { ownerId: USER_A, platform: "bsc" });
    expect(input).not.toBeNull();
    expect(input!.stored.map((o) => o.orderId)).toEqual(["real-open-1"]);
    // The seeded order is still there for the dashboard (and the clear).
    expect((await me.query(api.dashboard.sales, {})).orders.map((o) => o.orderNo)).toContain(seeded.orderNo);
  });

  test("a seeded failed set a real sync has claimed is the drain's: the clear and a re-seed leave it alone", async () => {
    const { t, fx, me } = await withBoxedCard();
    await me.mutation(api.testing.seedMyTestSync, { pending: false, error: true });
    const recordOn = (platform: "bsc" | "ebay") =>
      t.run((ctx) =>
        ctx.db
          .query("marketplaceListingSyncs")
          .withIndex("by_owner_variant_platform", (q) =>
            q.eq("ownerId", USER_A).eq("variantId", fx.baseId).eq("platform", platform),
          )
          .unique(),
      );
    // A real run claims the BuySportsCards record as `listingDrain.claimVariant` does: running, leased, a fresh
    // ledger, and the seed's sentence still in `lastError`.
    const claimed = await recordOn("bsc");
    await t.run((ctx) =>
      ctx.db.patch(claimed!._id, {
        status: "running",
        leaseToken: "real-run",
        leaseExpiresAt: Date.now() + 60_000,
        progress: { runStartedAt: Date.now(), steps: [] },
      }),
    );
    // A real run on eBay died after pushing a condition: settled back to `error`, mark kept, ledger and push kept.
    const dead = await recordOn("ebay");
    await t.run((ctx) =>
      ctx.db.patch(dead!._id, { progress: { runStartedAt: Date.now(), steps: [] }, conditionsPushed: ["near_mint"] }),
    );
    const before = { bsc: await recordOn("bsc"), ebay: await recordOn("ebay") };

    expect(await me.mutation(api.testing.clearMyTestDashboardSeeds, {})).toEqual({ sales: 0, queued: 0, records: 0 });
    expect(await me.mutation(api.testing.seedMyTestSync, { pending: false, error: true })).toEqual({
      platforms: [
        { platform: "bsc", pending: false, error: false, note: "no failed set: a real sync has picked up the test record here" },
        { platform: "ebay", pending: false, error: false, note: "no failed set: a real sync has picked up the test record here" },
      ],
    });
    expect(await recordOn("bsc")).toEqual(before.bsc);
    expect(await recordOn("ebay")).toEqual(before.ebay);
  });

  test("the queued card needs a boxed copy: with only a binder copy, none is queued and the result says why", async () => {
    const t = convexTest(schema, modules);
    const fx = await seedCollectionCatalog(t);
    const me = t.withIdentity({ subject: USER_A });
    const binder = await t.run((ctx) =>
      ctx.db.insert("collectionContainers", { ownerId: USER_A, kind: "binder", name: "PC binder", lastUpdated: 0 }),
    );
    await me.mutation(api.collection.addHave, { cardId: fx.gooden1, homeId: binder });
    const note = "no queued card: your newest card is in a binder, and NB lists only boxed cards";
    expect(await me.mutation(api.testing.seedMyTestSync, { pending: true, error: true })).toEqual({
      platforms: [
        { platform: "bsc", pending: false, error: true, note },
        { platform: "ebay", pending: false, error: true, note },
      ],
    });
    const queued = await t.run((ctx) => ctx.db.query("listingOutbox").collect());
    expect(queued).toEqual([]);
  });

  test("a set with a real sync record is left alone", async () => {
    const { t, fx, me } = await withBoxedCard();
    await t.run((ctx) =>
      ctx.db.insert("marketplaceListingSyncs", {
        ownerId: USER_A,
        variantId: fx.baseId,
        platform: "bsc",
        status: "idle",
        problems: [],
        conditionsPushed: [],
        lastUpdated: 1,
      }),
    );
    // Only that platform is skipped, with a note; the other is still seeded.
    expect(await me.mutation(api.testing.seedMyTestSync, { pending: false, error: true })).toEqual({
      platforms: [
        { platform: "bsc", pending: false, error: false, note: "no failed set: that set already has a real sync record here" },
        { platform: "ebay", pending: false, error: true },
      ],
    });
    const real = await t.run((ctx) =>
      ctx.db
        .query("marketplaceListingSyncs")
        .withIndex("by_owner_variant_platform", (q) =>
          q.eq("ownerId", USER_A).eq("variantId", fx.baseId).eq("platform", "bsc"),
        )
        .unique(),
    );
    expect(real).toMatchObject({ status: "idle", problems: [] });
    expect(real?.lastError).toBeUndefined();
  });

  describe("NEO-536: a held set: the last sync went through but held the card back", () => {
    test("writes a marked idle record holding the card back for that reason; the dashboard lists it and it can be reported; the clear takes it away", async () => {
      const { t, fx, me } = await withBoxedCard();
      expect(await me.mutation(api.testing.seedMyTestSync, { pending: false, error: false, held: "rejected" })).toEqual({
        platforms: [
          { platform: "bsc", pending: false, error: false, held: true },
          { platform: "ebay", pending: false, error: false, held: true },
        ],
      });
      const record = await t.run((ctx) =>
        ctx.db
          .query("marketplaceListingSyncs")
          .withIndex("by_owner_variant_platform", (q) => q.eq("ownerId", USER_A).eq("variantId", fx.baseId).eq("platform", "bsc"))
          .unique(),
      );
      expect(record).toMatchObject({
        status: "idle",
        problems: [{ cardId: fx.gooden1, reason: "rejected", detail: "(Test) The marketplace turned this card down." }],
        problemsTotal: 1,
        conditionsPushed: [],
      });
      expect(record?.lastError?.startsWith("(Test) ")).toBe(true);
      expect(record?.lastSuccessAt).toBeUndefined();
      const alerts = await me.query(api.dashboard.syncAlerts, {});
      expect(alerts.sets.map((x) => [x.platform, x.failed, x.heldBack])).toEqual([
        ["bsc", false, 1],
        ["ebay", false, 1],
      ]);
      await expect(me.mutation(api.syncReports.report, { variantId: fx.baseId, platform: "bsc" })).resolves.toMatchObject({
        already: false,
      });
      expect(await me.mutation(api.testing.clearMyTestDashboardSeeds, {})).toEqual({ sales: 0, queued: 0, records: 2 });
    });

    test("NEO-535: a titleTooLong hold is seeded with no detail, as the real eBay sync records it, and can be reported", async () => {
      const { t, fx, me } = await withBoxedCard();
      await me.mutation(api.testing.seedMyTestSync, { pending: false, error: false, held: "titleTooLong" });
      const record = await t.run((ctx) =>
        ctx.db
          .query("marketplaceListingSyncs")
          .withIndex("by_owner_variant_platform", (q) => q.eq("ownerId", USER_A).eq("variantId", fx.baseId).eq("platform", "ebay"))
          .unique(),
      );
      expect(record?.problems).toEqual([{ cardId: fx.gooden1, reason: "titleTooLong" }]);
      await expect(me.mutation(api.syncReports.report, { variantId: fx.baseId, platform: "ebay" })).resolves.toMatchObject({
        already: false,
      });
    });

    test("a reason the collector fixes is seeded too (it just can't be reported)", async () => {
      const { fx, me } = await withBoxedCard();
      await me.mutation(api.testing.seedMyTestSync, { pending: false, error: false, held: "noPrice" });
      await expect(me.mutation(api.syncReports.report, { variantId: fx.baseId, platform: "ebay" })).rejects.toThrow(
        /needs the crew/,
      );
    });

    test("NEO-569: a noLeague held set is written on eBay only, and it can be reported there", async () => {
      const { t, fx, me } = await withBoxedCard();
      expect(await me.mutation(api.testing.seedMyTestSync, { pending: false, error: false, held: "noLeague" })).toEqual({
        platforms: [
          { platform: "bsc", pending: false, error: false, held: false, note: "no held set: only eBay holds a card back for its league" },
          { platform: "ebay", pending: false, error: false, held: true },
        ],
      });
      const records = await t.run((ctx) => ctx.db.query("marketplaceListingSyncs").collect());
      expect(records.map((r) => [r.platform, r.problems])).toEqual([["ebay", [{ cardId: fx.gooden1, reason: "noLeague" }]]]);
      await expect(me.mutation(api.syncReports.report, { variantId: fx.baseId, platform: "ebay" })).resolves.toMatchObject({
        already: false,
      });
    });

    test("NEO-762: a no-shipping-service refusal is the rejected card with eBay's sentence as its detail, on eBay only; the clear still finds it", async () => {
      const { t, fx, me } = await withBoxedCard();
      expect(
        await me.mutation(api.testing.seedMyTestSync, { pending: false, error: false, held: "rejected", noShippingService: true }),
      ).toEqual({
        platforms: [
          { platform: "bsc", pending: false, error: false, held: false, note: "no held set: only eBay refuses a card for its shipping service" },
          { platform: "ebay", pending: false, error: false, held: true },
        ],
      });
      const records = await t.run((ctx) => ctx.db.query("marketplaceListingSyncs").collect());
      expect(records.map((r) => [r.platform, r.problems])).toEqual([
        ["ebay", [{ cardId: fx.gooden1, reason: "rejected", detail: EBAY_NO_SHIPPING_SERVICE_REFUSAL }]],
      ]);
      expect(records[0].lastError?.startsWith("(Test) ")).toBe(true);
      expect(await me.mutation(api.testing.clearMyTestDashboardSeeds, {})).toEqual({ sales: 0, queued: 0, records: 1 });
      expect(await t.run((ctx) => ctx.db.query("marketplaceListingSyncs").collect())).toEqual([]);
    });

    test("NEO-762: noShippingService without a rejected hold is refused, and nothing is written", async () => {
      const { t, me } = await withBoxedCard();
      await expect(
        me.mutation(api.testing.seedMyTestSync, { pending: false, error: false, held: "noLink", noShippingService: true }),
      ).rejects.toThrow(/held: rejected/);
      expect(await t.run((ctx) => ctx.db.query("marketplaceListingSyncs").collect())).toEqual([]);
    });

    test("NEO-749: a graderNotTaken held set is MySlabs' hold: no seeded platform writes it, and nothing is written", async () => {
      const { t, me } = await withBoxedCard();
      expect(await me.mutation(api.testing.seedMyTestSync, { pending: false, error: false, held: "graderNotTaken" })).toEqual({
        platforms: [
          { platform: "bsc", pending: false, error: false, held: false, note: "no held set: only MySlabs holds a graded card back for its grader" },
          { platform: "ebay", pending: false, error: false, held: false, note: "no held set: only MySlabs holds a graded card back for its grader" },
        ],
      });
      expect(await t.run((ctx) => ctx.db.query("marketplaceListingSyncs").collect())).toEqual([]);
    });

    test("NEO-774: a mayBeListed held set is MySlabs' hold: no seeded platform writes it, and nothing is written", async () => {
      const { t, me } = await withBoxedCard();
      expect(await me.mutation(api.testing.seedMyTestSync, { pending: false, error: false, held: "mayBeListed" })).toEqual({
        platforms: [
          { platform: "bsc", pending: false, error: false, held: false, note: "no held set: only MySlabs holds a card back for a lost create" },
          { platform: "ebay", pending: false, error: false, held: false, note: "no held set: only MySlabs holds a card back for a lost create" },
        ],
      });
      expect(await t.run((ctx) => ctx.db.query("marketplaceListingSyncs").collect())).toEqual([]);
    });

    test("NEO-774: a held set lands on the newest boxed card whose set has no real record on the platform the seed writes to", async () => {
      vi.stubEnv("MYSLABS_ENVIRONMENT", "production");
      try {
        const { t, fx, me } = await withBoxedCard();
        const box = (await t.run((ctx) => ctx.db.query("collectionContainers").collect()))[0]._id;
        await me.mutation(api.collection.addHave, { cardId: fx.gold1, homeId: box });
        // gold1 (the Gold set) is the newer copy; gooden1 (Base) the older.
        await t.run(async (ctx) => {
          for (const copy of await ctx.db.query("collectionCopies").collect()) {
            await ctx.db.patch(copy._id, { lastUpdated: copy.cardId === fx.gold1 ? 2_000 : 1_000 });
          }
          // The newer card's set has a real MySlabs record (as an E2E run leaves).
          await ctx.db.insert("marketplaceListingSyncs", {
            ownerId: USER_A,
            variantId: fx.goldId,
            platform: "myslabs",
            status: "idle",
            problems: [],
            conditionsPushed: [],
            lastUpdated: 1,
          });
        });
        const held = await me.mutation(api.testing.seedMyTestSync, { pending: false, error: false, held: "mayBeListed" });
        expect(held.platforms.find((p) => p.platform === "myslabs")).toEqual({
          platform: "myslabs",
          pending: false,
          error: false,
          held: true,
        });
        const records = await t.run((ctx) => ctx.db.query("marketplaceListingSyncs").collect());
        const seeded = records.filter((r) => (r.lastError ?? "").startsWith("(Test) "));
        expect(seeded.map((r) => [r.platform, r.variantId, r.problems?.[0]?.cardId])).toEqual([
          ["myslabs", fx.baseId, fx.gooden1],
        ]);
        // The real record is untouched.
        expect(records.find((r) => r.variantId === fx.goldId)).toMatchObject({ status: "idle", problems: [] });

        // With every copy's set holding a real MySlabs record, the newest copy is named, with today's note.
        await me.mutation(api.testing.clearMyTestDashboardSeeds, {});
        await t.run((ctx) =>
          ctx.db.insert("marketplaceListingSyncs", {
            ownerId: USER_A,
            variantId: fx.baseId,
            platform: "myslabs",
            status: "idle",
            problems: [],
            conditionsPushed: [],
            lastUpdated: 1,
          }),
        );
        const fallback = await me.mutation(api.testing.seedMyTestSync, { pending: false, error: false, held: "mayBeListed" });
        expect(fallback.platforms.find((p) => p.platform === "myslabs")).toEqual({
          platform: "myslabs",
          pending: false,
          error: false,
          held: false,
          note: "no held set: that set already has a real sync record here",
        });
      } finally {
        vi.unstubAllEnvs();
      }
    });

    test("NEO-774: a seeded mayBeListed hold carries the posting link, so the collector can release it", async () => {
      vi.stubEnv("MYSLABS_ENVIRONMENT", "production");
      try {
        const { t, fx, me } = await withBoxedCard();
        const held = await me.mutation(api.testing.seedMyTestSync, { pending: false, error: false, held: "mayBeListed" });
        expect(held.platforms.find((p) => p.platform === "myslabs")).toMatchObject({ held: true });
        const links = await t.run((ctx) => ctx.db.query("myslabsListingLinks").collect());
        expect(links).toHaveLength(1);
        expect(links[0]).toMatchObject({ ownerId: USER_A, cardId: fx.gooden1, status: "posting", target: { kind: "raw" } });
        expect(links[0].slabId).toBeUndefined();
        expect(links[0].sku).toMatch(/^NB3-[0-9a-f]{8}-/);
        expect(await me.mutation(api.listingDrainMyslabs.releaseMyslabsPosting, { cardId: fx.gooden1 })).toEqual({ ok: true });
        expect(await t.run((ctx) => ctx.db.get(links[0]._id))).toMatchObject({ status: "ended" });
        // Pressed twice, the second finds nothing held.
        expect(await me.mutation(api.listingDrainMyslabs.releaseMyslabsPosting, { cardId: fx.gooden1 })).toMatchObject({ ok: false });
      } finally {
        vi.unstubAllEnvs();
      }
    });

    test("NEO-774: the clear removes the seeded link and leaves a real link alone; a real link also stops the seed", async () => {
      vi.stubEnv("MYSLABS_ENVIRONMENT", "production");
      try {
        const { t, fx, me } = await withBoxedCard();
        await me.mutation(api.testing.seedMyTestSync, { pending: false, error: false, held: "mayBeListed" });
        const seededLink = (await t.run((ctx) => ctx.db.query("myslabsListingLinks").collect()))[0];
        // A real link of the caller's, on another card, and one of another collector's.
        const realLink = {
          ownerId: USER_A,
          cardId: fx.gold1,
          listingKey: "R-A",
          target: { kind: "raw" as const, condition: "A" as const },
          sku: "NB3-00000000-real-R-A",
          status: "posting" as const,
          lastUpdated: 1,
        };
        const [real, theirs] = await t.run(async (ctx) => [
          await ctx.db.insert("myslabsListingLinks", realLink),
          await ctx.db.insert("myslabsListingLinks", { ...realLink, ownerId: "user_other" }),
        ]);
        await me.mutation(api.testing.clearMyTestDashboardSeeds, {});
        expect(await t.run((ctx) => ctx.db.get(seededLink._id))).toBeNull();
        expect(await t.run((ctx) => ctx.db.get(real))).not.toBeNull();
        expect(await t.run((ctx) => ctx.db.get(theirs))).not.toBeNull();
        expect(await t.run((ctx) => ctx.db.query("marketplaceListingSyncs").collect())).toEqual([]);

        // A real link on the card the seed would name: the seed writes no hold and does not touch it.
        const same = await t.run((ctx) =>
          ctx.db.insert("myslabsListingLinks", { ...realLink, cardId: fx.gooden1, listingKey: seededLink.listingKey, sku: seededLink.sku }),
        );
        const again = await me.mutation(api.testing.seedMyTestSync, { pending: false, error: false, held: "mayBeListed" });
        expect(again.platforms.find((p) => p.platform === "myslabs")).toMatchObject({
          held: false,
          note: "no held set: that card already has a real MySlabs link",
        });
        expect(await t.run((ctx) => ctx.db.get(same))).toMatchObject({ sku: seededLink.sku, status: "posting" });
        expect(await t.run((ctx) => ctx.db.query("marketplaceListingSyncs").collect())).toEqual([]);
        await me.mutation(api.testing.clearMyTestDashboardSeeds, {});
        expect(await t.run((ctx) => ctx.db.get(same))).not.toBeNull();
      } finally {
        vi.unstubAllEnvs();
      }
    });

    test("NEO-774: a seeded link the drain has written since (posting, live, posting again) is a real link: the clear and the seed leave it alone", async () => {
      vi.stubEnv("MYSLABS_ENVIRONMENT", "production");
      try {
        const { t, fx, me } = await withBoxedCard();
        await me.mutation(api.testing.seedMyTestSync, { pending: false, error: false, held: "mayBeListed" });
        const seeded = (await t.run((ctx) => ctx.db.query("myslabsListingLinks").collect()))[0];
        expect(await me.mutation(api.listingDrainMyslabs.releaseMyslabsPosting, { cardId: fx.gooden1 })).toEqual({ ok: true });
        const drainWrite = (status: "posting" | "live", slabId?: string) =>
          t.mutation(internal.listingDrainMyslabs.recordMyslabsLinks, {
            ownerId: USER_A,
            leaseToken: "drain",
            links: [
              {
                cardId: fx.gooden1,
                listingKey: seeded.listingKey,
                target: seeded.target,
                sku: seeded.sku,
                status,
                ...(slabId !== undefined ? { slabId } : {}),
              },
            ],
          });
        const stillThere = async () => {
          const again = await me.mutation(api.testing.seedMyTestSync, { pending: false, error: false, held: "mayBeListed" });
          expect(again.platforms.find((p) => p.platform === "myslabs")).toMatchObject({
            held: false,
            note: "no held set: that card already has a real MySlabs link",
          });
          await me.mutation(api.testing.clearMyTestDashboardSeeds, {});
          const row = await t.run((ctx) => ctx.db.get(seeded._id));
          expect(row).not.toBeNull();
          return row;
        };

        await drainWrite("posting");
        expect(await stillThere()).toMatchObject({ status: "posting", previousSlabIds: seeded.previousSlabIds });
        await drainWrite("live", "slab-1");
        expect(await stillThere()).toMatchObject({ status: "live", slabId: "slab-1" });
        await drainWrite("posting");
        expect(await stillThere()).toMatchObject({ status: "posting" });
      } finally {
        vi.unstubAllEnvs();
      }
    });

    test("asking for a held set with a failed or recovered one is refused, and nothing is written", async () => {
      const { t, me } = await withBoxedCard();
      await expect(me.mutation(api.testing.seedMyTestSync, { pending: false, error: true, held: "noLink" })).rejects.toThrow(
        /held set on its own/,
      );
      await expect(
        me.mutation(api.testing.seedMyTestSync, { pending: false, error: false, recovered: true, held: "noLink" }),
      ).rejects.toThrow(/held set on its own/);
      expect(await t.run((ctx) => ctx.db.query("marketplaceListingSyncs").collect())).toEqual([]);
    });
  });

  describe("a recovered set: a failure a later sync put right", () => {
    type Harness = Awaited<ReturnType<typeof withBoxedCard>>;
    const recordOn = (t: Harness["t"], variantId: Harness["fx"]["baseId"], platform: "bsc" | "ebay") =>
      t.run((ctx) =>
        ctx.db
          .query("marketplaceListingSyncs")
          .withIndex("by_owner_variant_platform", (q) => q.eq("ownerId", USER_A).eq("variantId", variantId).eq("platform", platform))
          .unique(),
      );

    test("replaces the failed seed on the same set, and the dashboard stops naming it; the waiting cards stay", async () => {
      const { t, fx, me, other } = await withBoxedCard();
      await me.mutation(api.testing.seedMyTestSync, { pending: true, error: true });
      expect((await me.query(api.dashboard.syncAlerts, {})).sets).toHaveLength(2);

      expect(await me.mutation(api.testing.seedMyTestSync, { pending: false, error: false, recovered: true })).toEqual({
        platforms: [
          { platform: "bsc", pending: false, error: false, recovered: true },
          { platform: "ebay", pending: false, error: false, recovered: true },
        ],
      });
      const alerts = await me.query(api.dashboard.syncAlerts, {});
      expect(alerts.sets).toEqual([]);
      expect(alerts.pending.map((p) => p.platform).sort()).toEqual(["bsc", "ebay"]);
      // One record per set and marketplace: the later clean run IS the record. Marked, idle, run time, no
      // success time (the next real run still reads in full), nothing held back.
      const record = await recordOn(t, fx.baseId, "ebay");
      expect(record).toMatchObject({ status: "idle", problems: [], problemsTotal: 0, conditionsPushed: [] });
      expect(record?.lastError?.startsWith("(Test) ")).toBe(true);
      expect(record?.lastSuccessAt).toBeUndefined();
      expect(record?.leaseToken).toBeUndefined();
      expect(record?.progress).toBeUndefined();
      expect(await other.query(api.dashboard.syncAlerts, {})).toEqual({ pending: [], sets: [], more: false });

      // The same clear takes it away, and the set stays absent.
      expect(await me.mutation(api.testing.clearMyTestDashboardSeeds, {})).toEqual({ sales: 0, queued: 2, records: 2 });
      expect(await recordOn(t, fx.baseId, "ebay")).toBeNull();
    });

    test("a failed seed replaces a recovered one: the set is back on the dashboard", async () => {
      const { me } = await withBoxedCard();
      await me.mutation(api.testing.seedMyTestSync, { pending: false, error: false, recovered: true });
      expect((await me.query(api.dashboard.syncAlerts, {})).sets).toEqual([]);
      await me.mutation(api.testing.seedMyTestSync, { pending: false, error: true });
      expect((await me.query(api.dashboard.syncAlerts, {})).sets).toHaveLength(2);
    });

    test("asking for both a failed and a recovered set is refused, and nothing is written", async () => {
      const { t, me } = await withBoxedCard();
      await expect(me.mutation(api.testing.seedMyTestSync, { pending: true, error: true, recovered: true })).rejects.toThrow(
        /failed set or a recovered one/,
      );
      expect(await t.run((ctx) => ctx.db.query("marketplaceListingSyncs").collect())).toEqual([]);
      expect(await t.run((ctx) => ctx.db.query("listingOutbox").collect())).toEqual([]);
    });

    test("never replaces a real record, or a seeded one a real run has claimed; the clear leaves a claimed one too", async () => {
      const { t, fx, me } = await withBoxedCard();
      // A real clean record on BuySportsCards.
      await t.run((ctx) =>
        ctx.db.insert("marketplaceListingSyncs", {
          ownerId: USER_A,
          variantId: fx.baseId,
          platform: "bsc",
          status: "idle",
          lastSuccessAt: 5,
          problems: [],
          conditionsPushed: [],
          lastUpdated: 1,
        }),
      );
      const real = await recordOn(t, fx.baseId, "bsc");
      expect(await me.mutation(api.testing.seedMyTestSync, { pending: false, error: false, recovered: true })).toEqual({
        platforms: [
          { platform: "bsc", pending: false, error: false, recovered: false, note: "no recovered set: that set already has a real sync record here" },
          { platform: "ebay", pending: false, error: false, recovered: true },
        ],
      });
      expect(await recordOn(t, fx.baseId, "bsc")).toEqual(real);

      // A real run claims the seeded recovered record on eBay (running, leased, a fresh ledger, the mark still on it).
      const seeded = await recordOn(t, fx.baseId, "ebay");
      await t.run((ctx) =>
        ctx.db.patch(seeded!._id, {
          status: "running",
          leaseToken: "real-run",
          leaseExpiresAt: Date.now() + 60_000,
          progress: { runStartedAt: Date.now(), steps: [] },
        }),
      );
      const claimed = await recordOn(t, fx.baseId, "ebay");
      expect(await me.mutation(api.testing.clearMyTestDashboardSeeds, {})).toEqual({ sales: 0, queued: 0, records: 0 });
      expect(await me.mutation(api.testing.seedMyTestSync, { pending: false, error: false, recovered: true })).toMatchObject({
        platforms: [
          { platform: "bsc", recovered: false },
          { platform: "ebay", recovered: false, note: "no recovered set: a real sync has picked up the test record here" },
        ],
      });
      expect(await recordOn(t, fx.baseId, "ebay")).toEqual(claimed);
    });

    test("a recovered idle record a real run finished (mark cleared) is a real record: not cleared, not replaced", async () => {
      const { t, fx, me } = await withBoxedCard();
      await me.mutation(api.testing.seedMyTestSync, { pending: false, error: false, recovered: true });
      const seeded = await recordOn(t, fx.baseId, "bsc");
      // What `listingDrain.finishVariant` leaves after an ok run: idle, `lastError` cleared, a success time and a ledger.
      await t.run((ctx) =>
        ctx.db.patch(seeded!._id, {
          lastError: undefined,
          lastSuccessAt: Date.now(),
          progress: { runStartedAt: Date.now(), steps: [] },
        }),
      );
      const finished = await recordOn(t, fx.baseId, "bsc");
      // Only the untouched seeded record on eBay goes; the finished one on BuySportsCards is the drain's.
      expect(await me.mutation(api.testing.clearMyTestDashboardSeeds, {})).toEqual({ sales: 0, queued: 0, records: 1 });
      expect(await recordOn(t, fx.baseId, "bsc")).toEqual(finished);
      expect(await recordOn(t, fx.baseId, "ebay")).toBeNull();
    });
  });
});

describe("seedMyTestUsageSnapshot (NEO-787)", () => {
  const ADMIN = { subject: USER_A, role: "admin" };
  const rows = (t: ReturnType<typeof convexTest>) => t.run((ctx) => ctx.db.query("usageSnapshots").collect());

  test("is refused without TESTING_RESET_SECRET (production), even for an admin, and writes nothing", async () => {
    delete process.env.TESTING_RESET_SECRET;
    const t = convexTest(schema, modules);
    await expect(t.withIdentity(ADMIN).mutation(api.testing.seedMyTestUsageSnapshot, { present: true })).rejects.toThrow(/not enabled/i);
    expect(await rows(t)).toEqual([]);
  });

  test("is refused to an anonymous caller and to a signed-in non-admin", async () => {
    const t = convexTest(schema, modules);
    await expect(t.mutation(api.testing.seedMyTestUsageSnapshot, { present: true })).rejects.toThrow(/Not authenticated/);
    await expect(
      t.withIdentity({ subject: USER_B }).mutation(api.testing.seedMyTestUsageSnapshot, { present: true }),
    ).rejects.toThrow(/Admin access required/);
    expect(await rows(t)).toEqual([]);
  });

  test("present: true writes the fixed counts, counted on a different day in UTC than in US Central", async () => {
    const t = convexTest(schema, modules);
    await t.withIdentity(ADMIN).mutation(api.testing.seedMyTestUsageSnapshot, { present: true });
    const [row, ...rest] = await rows(t);
    expect(rest).toEqual([]);
    expect(row).toMatchObject(TEST_USAGE_SNAPSHOT);
    expect(row.everyone.users).toEqual({ total: 7321, new7d: 12, partial: false, daily: [1, 0, 3, 2, 1, 4, 1] });
    expect(row.everyone.collection).toEqual({ total: 4412, new7d: 37, partial: false, daily: [5, 0, 12, 3, 8, 2, 7] });
    expect(row.everyone.inventory).toEqual({ total: 905, new7d: 11, partial: false, daily: [0, 2, 1, 0, 5, 3, 0] });
    expect(row.days).toEqual(["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08"]);
    // Each count is its days summed, and the days are the 7 Central dates ending the day before computedAt's.
    for (const view of [row.everyone, row.withoutAdmins]) {
      for (const stat of [view.users, view.collection, view.inventory]) {
        expect(stat.new7d).toBe(stat.daily?.reduce((a, b) => a + b, 0));
      }
    }
    expect(row.withoutAdmins.users.daily).toEqual([1, 0, 2, 2, 1, 3, 1]);
    expect(row.withoutAdmins.collection.daily).toEqual([4, 0, 10, 2, 6, 2, 6]);
    expect(row.withoutAdmins.inventory.daily).toEqual([0, 2, 1, 0, 3, 2, 0]);
    const day = (zone: string) =>
      new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric", month: "numeric", day: "numeric" }).format(row.computedAt);
    expect(day("UTC")).not.toBe(day("America/Chicago"));
  });

  test("keeps one row: seeding again, or over the nightly count, replaces it", async () => {
    const t = convexTest(schema, modules);
    const empty = { total: 0, new7d: 0, partial: false };
    const view = { users: empty, collection: empty, inventory: empty };
    await t.run(async (ctx) => {
      await ctx.db.insert("usageSnapshots", { computedAt: 1, everyone: view, withoutAdmins: view });
      await ctx.db.insert("usageSnapshots", { computedAt: 2, everyone: view, withoutAdmins: view });
    });
    const me = t.withIdentity(ADMIN);
    await me.mutation(api.testing.seedMyTestUsageSnapshot, { present: true });
    await me.mutation(api.testing.seedMyTestUsageSnapshot, { present: true });
    const all = await rows(t);
    expect(all).toHaveLength(1);
    expect(all[0].computedAt).toBe(TEST_USAGE_SNAPSHOT.computedAt);
  });

  test("present: false deletes the row, and is fine when there is none", async () => {
    const t = convexTest(schema, modules);
    const me = t.withIdentity(ADMIN);
    await me.mutation(api.testing.seedMyTestUsageSnapshot, { present: true });
    expect(await rows(t)).toHaveLength(1);
    expect(await me.mutation(api.testing.seedMyTestUsageSnapshot, { present: false })).toEqual({ present: false });
    expect(await rows(t)).toEqual([]);
    await me.mutation(api.testing.seedMyTestUsageSnapshot, { present: false });
    expect(await rows(t)).toEqual([]);
  });
});
