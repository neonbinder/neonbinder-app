/**
 * NEO-415 — the eBay half of the listing drainer (`listingDrainEbay.ts`)
 * against a fake eBay.
 *
 * `fetch` is stubbed with an in-memory seller account (inventory items,
 * offers, published listings, a media store, the card category's aspects), so
 * the assertions are on what NB actually sent and what eBay would then hold.
 * The credentials layer is mocked at the two identity-less token entry
 * points. Photos come from an injected `fetchPhoto`. No test reaches a live
 * server.
 *
 * convex-test mints ids in its own format, which the real Convex id checks
 * (`convexIdCodec.tableNumberOf`) refuse, so that one check is relaxed here;
 * `lib/ebayListing.test.ts` pins the real SKU codec.
 */
import { convexTest } from "convex-test";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { drainOwnerImpl, type DrainCtx, type DrainReport } from "./listingDrain";
import { EBAY_SETUP_INCOMPLETE_ERROR } from "./listingDrain";
import { scheduleOverRecheck } from "./listingOutbox";
import { MAX_COPY_PHOTO_BYTES } from "./copyPhotos";
import {
  EBAY_CARD_REJECTED,
  EBAY_OBSERVED_REFUSALS,
  EBAY_PUBLISH_OUTAGE_FAILURES,
  EBAY_PUBLISH_SYSTEM_ERROR,
  MAX_EBAY_PUBLISH_RECREATES_PER_VARIANT,
  EBAY_PUBLISH_CONCURRENCY,
  EBAY_STEP_SAYS,
  inPool,
  recordStuck,
} from "./listingDrainEbay";
import { EBAY_SANDBOX_TEST_PICTURE_URL } from "./lib/ebayEnv";
import { EBAY_MAILER_PACKAGE } from "./lib/ebayListing";
import { EBAY_PUBLISH_RETRY_PAUSE_MS } from "./adapters/ebaySeller";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import { withoutRandomDigits } from "../lib/testing/without-random-digits";
import { addedWithPrice } from "../lib/testing/common-prices";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const creds = vi.hoisted(() => ({
  token: "tok-1" as string | null,
  refreshed: true,
  refreshedToken: "tok-2",
  tokenCalls: 0,
  refreshCalls: 0,
}));

vi.mock("./credentials", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./credentials")>();
  const { internalAction } = await import("./_generated/server");
  const { v } = await import("convex/values");
  return {
    ...actual,
    getSiteTokenForUser: internalAction({
      args: { site: v.string(), userId: v.string() },
      returns: v.any(),
      handler: async () => {
        creds.tokenCalls += 1;
        if (creds.refreshCalls > 0) return { token: creds.refreshedToken };
        return creds.token === null ? null : { token: creds.token };
      },
    }),
    refreshSiteTokenForUser: internalAction({
      args: { site: v.string(), userId: v.string() },
      returns: v.any(),
      handler: async () => {
        creds.refreshCalls += 1;
        return { refreshed: creds.refreshed };
      },
    }),
  };
});

// Warm the mocked module once, before any test runs. The adapters import
// "./credentials" and convex-test's function loader imports it too, and when
// those two first imports overlap (a BSC and a SportLots side fetched together)
// vitest builds the async factory twice, and one importer can fall through to
// the REAL module, so the adapter reads a real token and the sync ends in
// "error". Vitest's own mocker says this does not work for concurrent imports.
// Awaiting it here caches the mocked module before anything can race.
await import("./credentials");

vi.mock("./lib/convexIdCodec", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/convexIdCodec")>();
  return { ...actual, tableNumberOf: (id: string) => (/^\d+[A-Za-z]+$/.test(id) ? 1 : null) };
});

// The sale apply reads a SKU's card id from a lowercase shape, which convex-test ids
// are not; `lib/ebayListing.test.ts` pins the real one.
vi.mock("./lib/ebayListing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/ebayListing")>();
  const read = (sku: string | null | undefined, shape: RegExp) => {
    const m = typeof sku === "string" ? shape.exec(sku) : null;
    return m ? { id: m[1], conditionCode: m[2] as "NM" | "EX" | "VG" | "PR" } : null;
  };
  return {
    ...actual,
    parseEbaySku: (sku: string | null | undefined) => {
      const m = read(sku, /^NB[24]-([0-9A-Za-z]+)-(NM|EX|VG|PR)$/);
      return m ? { cardId: m.id, conditionCode: m.conditionCode } : null;
    },
    ebaySkuCondition: (sku: string | null | undefined) =>
      read(sku, /^NB[234]-([0-9A-Za-z]+)-(NM|EX|VG|PR)$/)?.conditionCode ?? null,
  };
});

const OWNER = "collector_ebay_001";
const OTHER = "collector_ebay_002";
const ME = { subject: OWNER };
const NOW = 1_700_000_000_000;
/**
 * The hosts the fake answers on: those of the eBay the env names. The suite
 * runs as production (where photos upload); the sandbox tests switch it.
 */
const ebayHosts = (): string[] =>
  process.env.EBAY_ENVIRONMENT === "sandbox"
    ? ["https://api.sandbox.ebay.com", "https://apim.sandbox.ebay.com"]
    : ["https://api.ebay.com", "https://apim.ebay.com"];

// ── A fake eBay seller ───────────────────────────────────────────────────────

interface Call {
  method: string;
  path: string;
  query: URLSearchParams;
  json: any;
  auth: string;
}

interface Offer {
  offerId: string;
  sku: string;
  status: "UNPUBLISHED" | "PUBLISHED";
  listingId?: string;
  /** What a published offer's `listing.listingStatus` reads; `ACTIVE` unless set, omitted when null. */
  listingStatus?: string | null;
  body: any;
}

class FakeEbay {
  calls: Call[] = [];
  items = new Map<string, any>();
  offers = new Map<string, Offer>();
  media = 0;
  seq = 0;
  required: string[] = ["Sport", "Card Number"];
  rejectItemSkus = new Set<string>();
  /** SKUs whose price and quantity update is refused (NEO-979). */
  rejectQuantitySkus = new Set<string>();
  /** The error a rejected item's entry carries. */
  itemRejection: Record<string, unknown> = { errorId: 25709, message: "RAW-EBAY-TEXT" };
  /** Answers every call 401 while > 0. */
  unauthorized = 0;
  onItems?: (skus: string[]) => Promise<void>;
  /** Awaited inside each publish call (the offer id): holds publishes open to measure how many run at once. */
  publishGate?: (offerId: string) => Promise<void>;
  publishing = 0;
  maxPublishing = 0;
  /** Answers every offer update 400 with this error id (eBay's 25604 on a draft it will not take), while set. */
  updateRefusal: number | null = null;
  /** The status a DELETE of an offer gets: 204 deletes it, 404 means it was already gone, anything else refuses and keeps it. */
  deleteStatus = 204;
  /** Refuses every offer withdrawal while set. */
  withdrawRefused = false;
  /** Refuses every new offer (an entry answered 400 with this error id) while set. */
  createRefusal: number | null = null;
  /** Answers every read of an offer by SKU with this status (and an eBay error body) while set. */
  offerReadStatus: number | null = null;

  fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url));
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const call: Call = {
      method: init?.method ?? "GET",
      path: u.pathname,
      query: u.searchParams,
      json: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      auth: headers.Authorization ?? "",
    };
    this.calls.push(call);
    if (!ebayHosts().includes(u.origin)) throw new Error(`unexpected host ${u.origin}`);
    if (init?.redirect !== "error") throw new Error("an eBay call must refuse redirects");
    if (this.unauthorized > 0) {
      this.unauthorized -= 1;
      return new Response("", { status: 401 });
    }
    const json = (body: unknown, status = 200) => Response.json(body, { status });
    const p = call.path;
    if (p.endsWith("/get_item_aspects_for_category")) {
      return json({
        aspects: [
          ...this.required.map((n) => ({ localizedAspectName: n, aspectConstraint: { aspectRequired: true } })),
          { localizedAspectName: "Era", aspectConstraint: {} },
        ],
      });
    }
    if (p === "/commerce/media/v1_beta/image/create_image_from_file") {
      this.media += 1;
      return json({ imageUrl: `https://i.ebayimg.com/m${this.media}.jpg`, expirationDate: "2099-01-01T00:00:00.000Z" }, 201);
    }
    if (p === "/sell/inventory/v1/bulk_create_or_replace_inventory_item") {
      const reqs = call.json.requests as any[];
      await this.onItems?.(reqs.map((r) => r.sku));
      // eBay answers the whole call 400 when every entry failed.
      const allRejected = reqs.every((r) => this.rejectItemSkus.has(r.sku));
      return json(
        {
          responses: reqs.map((r) => {
            if (this.rejectItemSkus.has(r.sku)) {
              return { sku: r.sku, statusCode: 400, errors: [this.itemRejection] };
            }
            this.items.set(r.sku, r);
            return { sku: r.sku, statusCode: 200 };
          }),
        },
        allRejected ? 400 : 200,
      );
    }
    if (p === "/sell/inventory/v1/bulk_create_offer") {
      return json({
        responses: (call.json.requests as any[]).map((r) => {
          if (this.createRefusal !== null) {
            return { sku: r.sku, statusCode: 400, errors: [{ errorId: this.createRefusal, message: "RAW-EBAY-TEXT" }] };
          }
          if ([...this.offers.values()].some((o) => o.sku === r.sku)) {
            return { sku: r.sku, statusCode: 400, errors: [{ errorId: 25002 }] };
          }
          const offerId = `O${++this.seq}`;
          this.offers.set(offerId, { offerId, sku: r.sku, status: "UNPUBLISHED", body: r });
          return { sku: r.sku, offerId, statusCode: 201 };
        }),
      });
    }
    const pub = /^\/sell\/inventory\/v1\/offer\/([^/]+)\/publish$/.exec(p);
    if (pub && call.method === "POST") {
      this.publishing += 1;
      this.maxPublishing = Math.max(this.maxPublishing, this.publishing);
      try {
        await this.publishGate?.(decodeURIComponent(pub[1]));
      } finally {
        this.publishing -= 1;
      }
      const offer = this.offers.get(decodeURIComponent(pub[1]));
      if (!offer) return json({ errors: [{ errorId: 25713 }] }, 404);
      offer.status = "PUBLISHED";
      offer.listingId ??= `L${++this.seq}`;
      return json({ listingId: offer.listingId, warnings: [] });
    }
    if (p === "/sell/inventory/v1/bulk_update_price_quantity") {
      return json({
        responses: (call.json.requests as any[]).map((r) => {
          if (this.rejectQuantitySkus.has(r.sku)) return { sku: r.sku, statusCode: 400, errors: [{ errorId: 25001 }] };
          const offer = this.offers.get(r.offers[0].offerId);
          if (offer) {
            offer.body = {
              ...offer.body,
              availableQuantity: r.offers[0].availableQuantity,
              pricingSummary: { price: r.offers[0].price },
            };
          }
          return { sku: r.sku, statusCode: 200 };
        }),
      });
    }
    if (p === "/sell/inventory/v1/offer" && call.method === "GET") {
      if (this.offerReadStatus !== null) {
        return json({ errors: [{ errorId: 25001, message: "RAW-READ-TEXT" }] }, this.offerReadStatus);
      }
      const sku = u.searchParams.get("sku");
      const found = [...this.offers.values()].filter((o) => o.sku === sku);
      return json(
        {
          offers: found.map((o) => ({
            offerId: o.offerId,
            sku: o.sku,
            status: o.status,
            listing: o.listingId
              ? { listingId: o.listingId, ...(o.listingStatus === null ? {} : { listingStatus: o.listingStatus ?? "ACTIVE" }) }
              : undefined,
          })),
        },
      );
    }
    const put = /^\/sell\/inventory\/v1\/offer\/([^/]+)$/.exec(p);
    if (put && call.method === "DELETE") {
      const id = decodeURIComponent(put[1]);
      if (this.deleteStatus === 204 || this.deleteStatus === 404) {
        this.offers.delete(id);
        return this.deleteStatus === 204 ? new Response(null, { status: 204 }) : json({ errors: [{ errorId: 25713 }] }, 404);
      }
      return json({ errors: [{ errorId: 25001, message: "RAW-DELETE-TEXT" }] }, this.deleteStatus);
    }
    if (put && call.method === "PUT") {
      if (this.updateRefusal !== null) {
        return json({ errors: [{ errorId: this.updateRefusal, message: "RAW-EBAY-TEXT" }] }, 400);
      }
      const offer = this.offers.get(decodeURIComponent(put[1]));
      if (!offer) return json({ errors: [{ errorId: 25713 }] }, 404);
      offer.body = { ...offer.body, ...call.json };
      return new Response(null, { status: 204 });
    }
    const wd = /^\/sell\/inventory\/v1\/offer\/([^/]+)\/withdraw$/.exec(p);
    if (wd) {
      if (this.withdrawRefused) return json({ errors: [{ errorId: 25001, message: "RAW-WITHDRAW-TEXT" }] }, 400);
      const offer = this.offers.get(wd[1]);
      if (!offer) return json({ errors: [{ errorId: 25713 }] }, 404);
      offer.status = "UNPUBLISHED";
      const ended = offer.listingId;
      // eBay ends the listing: publishing the offer again makes a new one.
      delete offer.listingId;
      return json({ listingId: ended });
    }
    throw new Error(`unexpected eBay call ${call.method} ${p}`);
  }) as typeof fetch;

  to(path: string) {
    return this.calls.filter((c) => c.path === path);
  }
  /** Every single-offer publish call, in the order sent. */
  publishes() {
    return this.calls.filter((c) => c.method === "POST" && /^\/sell\/inventory\/v1\/offer\/[^/]+\/publish$/.test(c.path));
  }
  writes() {
    return this.calls.filter((c) => c.method !== "GET");
  }
  /** Every single-offer DELETE, in the order sent. */
  deletes() {
    return this.calls.filter((c) => c.method === "DELETE");
  }
  offerFor(sku: string) {
    return [...this.offers.values()].find((o) => o.sku === sku);
  }
}

// ── Seeding ──────────────────────────────────────────────────────────────────

type T = ReturnType<typeof convexTest>;

async function seedVariant(t: T, opts: { name?: string; cards: Array<{ number: string }> }) {
  return t.run(async (ctx) => {
    const row = async (level: "sport" | "year" | "setName" | "variantType", value: string, parentId?: Id<"selectorOptions">) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        platformData: {},
        isCustom: false,
        children: [],
        ...(parentId ? { parentId } : {}),
        lastUpdated: NOW,
      } as never);
    const sport = await row("sport", "Baseball");
    const year = await row("year", "2021", sport);
    const set = await row("setName", opts.name ?? "Topps", year);
    const variant = await row("variantType", "Base", set);
    const cardIds: Array<Id<"cardChecklist">> = [];
    let i = 0;
    for (const c of opts.cards) {
      cardIds.push(
        await ctx.db.insert("cardChecklist", {
          selectorOptionId: variant,
          cardNumber: c.number,
          cardName: `Player ${c.number}`,
          listingTitle: `2021 Topps #${c.number}`,
          sportId: sport,
          platformData: {},
          isCustom: false,
          sortOrder: i++,
          lastUpdated: NOW,
        } as never),
      );
    }
    return { sportId: sport, variantId: variant, setId: set, cardIds };
  });
}

const COMPLETE_SETTINGS = {
  fulfillmentPolicyUnder20Id: "FP-ESE",
  fulfillmentPolicy20PlusId: "FP-TRACKED",
  paymentPolicyId: "PP-1",
  returnPolicyId: "RP-1",
  merchantLocationKey: "neonbinder-main",
  location: { postalCode: "53703", city: "Madison", stateOrProvince: "WI" },
};

async function setup(opts: { settings?: Record<string, unknown> | null } = {}) {
  const t = convexTest(schema, modules);
  const me = t.withIdentity(ME);
  await me.mutation(api.collectionContainers.ensureSystem, {});
  const box = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Box A" })).containerId;
  const inPerson = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "In person" })).containerId;
  await me.mutation(api.collectionContainers.setContainerListed, { containerId: inPerson, listed: false });
  await t.run(async (ctx) => {
    await ctx.db.insert("userProfiles", {
      userId: OWNER,
      marketplaceAccountIds: { ebayUserId: "EB-1" },
      siteCredentials: [{ site: "ebay", hasCredentials: true }],
    } as never);
    if (opts.settings !== null) {
      await ctx.db.insert("ebaySellerSettings", {
        ownerId: OWNER,
        ...COMPLETE_SETTINGS,
        ...(opts.settings ?? {}),
        lastUpdated: NOW,
      } as never);
    }
  });
  return { t, me, box, inPerson };
}
type S = Awaited<ReturnType<typeof setup>>;

async function listOnEbay(s: S, extra: Record<string, unknown> = {}) {
  await s.t.run(async (ctx) => {
    await ctx.db.insert("marketplaceListingStates", {
      ownerId: OWNER,
      platform: "ebay",
      listingStartedAt: NOW,
      lastUpdated: NOW,
      ...extra,
    });
  });
}

// NEO-844: a card goes into a box only with the owner's common price in place at
// the add; it is taken back after, so the copy is read as the test built it.
const add = (s: S, cardId: Id<"cardChecklist">, details: Record<string, unknown>) =>
  addedWithPrice(s.t, OWNER, [cardId], () =>
    s.me.mutation(api.collection.addLineItem, { cardId, details: { quantity: 1, ...details } as never }),
  );

/** Adds a copy and gives it a live front photo. */
async function addWithPhoto(s: S, cardId: Id<"cardChecklist">, details: Record<string, unknown>, token = `tok${cardId}`) {
  const r = await add(s, cardId, details);
  await s.t.run(async (ctx) => {
    await ctx.db.patch(r.copyId as Id<"collectionCopies">, { hasPhotos: true });
    await ctx.db.insert("collectionCopyPhotos", {
      ownerId: OWNER,
      copyId: r.copyId as Id<"collectionCopies">,
      side: "front",
      token,
      contentType: "image/jpeg",
      imageBytes: 1000,
      thumbBytes: 100,
      status: "live",
      since: NOW,
    });
  });
  return r;
}

async function queue(s: S, rows: Array<{ cardId: Id<"cardChecklist">; variantId: Id<"selectorOptions">; seq?: number }>) {
  return s.t.run(async (ctx) => {
    const ids: Array<Id<"listingOutbox">> = [];
    for (const r of rows) {
      const existing = await ctx.db
        .query("listingOutbox")
        .withIndex("by_owner_platform_card", (q) => q.eq("ownerId", OWNER).eq("platform", "ebay").eq("cardId", r.cardId))
        .unique();
      if (existing) {
        await ctx.db.patch(existing._id, { seq: r.seq ?? existing.seq, variantId: r.variantId });
        ids.push(existing._id);
      } else {
        ids.push(
          await ctx.db.insert("listingOutbox", {
            ownerId: OWNER,
            platform: "ebay",
            cardId: r.cardId,
            variantId: r.variantId,
            seq: r.seq ?? 1,
            changedAt: NOW,
          }),
        );
      }
    }
    return ids;
  });
}

const outbox = (s: S) => s.t.run(async (ctx) => await ctx.db.query("listingOutbox").collect());
const links = (s: S) => s.t.run(async (ctx) => await ctx.db.query("marketplaceListingLinks").collect());
const linkOf = async (s: S, cardId: Id<"cardChecklist">, code: string) =>
  (await links(s)).find((l) => l.cardId === cardId && l.conditionCode === code) ?? null;
const record = (s: S, variantId: Id<"selectorOptions">) =>
  s.t.run(async (ctx) =>
    ctx.db
      .query("marketplaceListingSyncs")
      .withIndex("by_owner_variant_platform", (q) => q.eq("ownerId", OWNER).eq("variantId", variantId).eq("platform", "ebay"))
      .unique(),
  );
const state = (s: S) =>
  s.t.run(async (ctx) =>
    ctx.db
      .query("marketplaceListingStates")
      .withIndex("by_owner_platform", (q) => q.eq("ownerId", OWNER).eq("platform", "ebay"))
      .unique(),
  );

function stubCtx(t: T): DrainCtx {
  return {
    runQuery: ((ref: never, args: never) => (t.query as (r: unknown, a: unknown) => Promise<unknown>)(ref, args)) as DrainCtx["runQuery"],
    runMutation: ((ref: never, args: never) => (t.mutation as (r: unknown, a: unknown) => Promise<unknown>)(ref, args)) as DrainCtx["runMutation"],
    runAction: ((ref: never, args: never) => (t.action as (r: unknown, a: unknown) => Promise<unknown>)(ref, args)) as DrainCtx["runAction"],
  };
}

let photoFetches: string[] = [];
const fetchPhoto = async (key: string): Promise<ArrayBuffer | null> => {
  photoFetches.push(key);
  return new ArrayBuffer(8);
};

/**
 * The wait before a busy publish's one retry: returns at once (no real
 * second), counting the waits and the time each asked for. A test that needs
 * the wait held open replaces `pause`.
 */
let pauses: number[] = [];
let pause = async (ms: number): Promise<void> => {
  pauses.push(ms);
};

const drain = (s: S, extra: { fullVariantIds?: Array<Id<"selectorOptions">> } = {}): Promise<DrainReport> =>
  drainOwnerImpl(stubCtx(s.t), { ownerId: OWNER, platform: "ebay", ...extra }, { fetchPhoto, pause: (ms) => pause(ms) });

let ebay: FakeEbay;

beforeEach(() => {
  creds.token = "tok-1";
  creds.refreshed = true;
  creds.tokenCalls = 0;
  creds.refreshCalls = 0;
  photoFetches = [];
  pauses = [];
  pause = async (ms: number): Promise<void> => {
    pauses.push(ms);
  };
  ebay = new FakeEbay();
  vi.stubEnv("EBAY_CLIENT_ID", "cid");
  vi.stubEnv("EBAY_RU_NAME", "ru");
  vi.stubEnv("EBAY_ENVIRONMENT", "production");
  vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "");
  vi.stubGlobal("fetch", ebay.fetch);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** One listed card: a Near Mint copy at `priceCents` with a photo, queued. */
async function oneCard(s: S, priceCents = 500, over: Record<string, unknown> = {}) {
  const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
  const copy = await addWithPhoto(s, v.cardIds[0], { homeId: s.box, condition: "Near Mint", minPriceCents: priceCents, ...over });
  await listOnEbay(s);
  await queue(s, [{ cardId: v.cardIds[0], variantId: v.variantId }]);
  return { v, card: v.cardIds[0], copy };
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe("eBay drain: the first sync", () => {
  test("creates the item, the offer and publishes; links the listing and counts it", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s, 500);

    const report = await drain(s);

    expect(report).toMatchObject({ claimed: true, stoppedFor: "done" });
    const sku = `NB2-${card}-NM`;
    const item = ebay.items.get(sku);
    expect(item).toMatchObject({
      sku,
      locale: "en_US",
      condition: "USED_VERY_GOOD",
      conditionDescriptors: [{ name: "40001", values: ["400010"] }],
      availability: { shipToLocationAvailability: { quantity: 1 } },
    });
    expect(item.product.title).toBe("2021 Topps #1");
    expect(item.product.imageUrls).toEqual(["https://i.ebayimg.com/m1.jpg"]);
    expect(item.product.aspects).toMatchObject({ Sport: ["Baseball"], "Card Number": ["1"], Graded: ["No"] });
    const offer = ebay.offerFor(sku);
    expect(offer?.status).toBe("PUBLISHED");
    expect(offer?.body).toMatchObject({
      availableQuantity: 1,
      categoryId: "261328",
      listingDuration: "GTC",
      merchantLocationKey: "neonbinder-main",
      pricingSummary: { price: { value: "5.00", currency: "USD" } },
      listingPolicies: {
        fulfillmentPolicyId: "FP-ESE",
        paymentPolicyId: "PP-1",
        returnPolicyId: "RP-1",
        bestOfferTerms: { bestOfferEnabled: true },
      },
    });
    const link = await linkOf(s, card, "NM");
    expect(link).toMatchObject({
      sku,
      status: "live",
      offerId: offer?.offerId,
      listingId: offer?.listingId,
      pushed: { quantity: 1, priceCents: 500, fulfillmentPolicyId: "FP-ESE" },
    });
    expect(await record(s, v.variantId)).toMatchObject({
      status: "idle",
      counts: { listed: 1, pushed: 1, zeroed: 0, skipped: 0 },
      problems: [],
    });
    expect(await outbox(s)).toHaveLength(0);
    expect((await state(s))?.platformAccountId).toBe("EB-1");
    expect((await state(s))?.drainLeaseToken).toBeUndefined();
    expect(ebay.calls.every((c) => c.auth === "Bearer tok-1")).toBe(true);
  });

  test("the price picks the shipping slot: $19.99 uses under-$20, $20.00 uses $20-and-up", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }, { number: "2" }, { number: "3" }] });
    await addWithPhoto(s, v.cardIds[0], { homeId: s.box, condition: "Near Mint", minPriceCents: 1999 });
    await addWithPhoto(s, v.cardIds[1], { homeId: s.box, condition: "Near Mint", minPriceCents: 2000 });
    await addWithPhoto(s, v.cardIds[2], { homeId: s.box, condition: "Near Mint", minPriceCents: 2001 });
    await listOnEbay(s);
    await queue(s, v.cardIds.map((cardId) => ({ cardId, variantId: v.variantId })));

    await drain(s);

    const slot = (i: number) => ebay.offerFor(`NB2-${v.cardIds[i]}-NM`)?.body.listingPolicies.fulfillmentPolicyId;
    expect([slot(0), slot(1), slot(2)]).toEqual(["FP-ESE", "FP-TRACKED", "FP-TRACKED"]);
  });

  test("the package follows the slot: a 1 oz letter under $20, a 6 oz padded mailer at $20.00 and up", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }, { number: "2" }] });
    await addWithPhoto(s, v.cardIds[0], { homeId: s.box, condition: "Near Mint", minPriceCents: 1999 });
    await addWithPhoto(s, v.cardIds[1], { homeId: s.box, condition: "Near Mint", minPriceCents: 2000 });
    await listOnEbay(s);
    await queue(s, v.cardIds.map((cardId) => ({ cardId, variantId: v.variantId })));

    await drain(s);

    const pkg = (i: number) => ebay.items.get(`NB2-${v.cardIds[i]}-NM`).packageWeightAndSize;
    // No card weight saved: the letter weighs the default 1 oz, 6 x 4 x 1 in.
    expect(pkg(0)).toEqual({
      packageType: "LETTER",
      weight: { value: 1, unit: "OUNCE" },
      dimensions: { length: 6, width: 4, height: 1, unit: "INCH" },
    });
    expect(pkg(1)).toMatchObject({ packageType: "PACKAGE_THICK_ENVELOPE", weight: { value: 6, unit: "OUNCE" } });
    // Calculated shipping wants dimensions on every item.
    for (const i of [0, 1]) {
      expect(pkg(i).dimensions).toMatchObject({ unit: "INCH", length: expect.any(Number), width: expect.any(Number), height: expect.any(Number) });
    }
  });

  test("the letter weighs the collector's card weight; the $20+ mailer stays 6 oz whatever it says", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      const row = await ctx.db.query("ebaySellerSettings").unique();
      await ctx.db.patch(row!._id, { cardWeightOz: 3 });
    });
    const v = await seedVariant(s.t, { cards: [{ number: "1" }, { number: "2" }] });
    await addWithPhoto(s, v.cardIds[0], { homeId: s.box, condition: "Near Mint", minPriceCents: 1999 });
    await addWithPhoto(s, v.cardIds[1], { homeId: s.box, condition: "Near Mint", minPriceCents: 2000 });
    await listOnEbay(s);
    await queue(s, v.cardIds.map((cardId) => ({ cardId, variantId: v.variantId })));

    await drain(s);

    const pkg = (i: number) => ebay.items.get(`NB2-${v.cardIds[i]}-NM`).packageWeightAndSize;
    expect(pkg(0)).toMatchObject({ packageType: "LETTER", weight: { value: 3, unit: "OUNCE" } });
    expect(pkg(1)).toMatchObject({ packageType: "PACKAGE_THICK_ENVELOPE", weight: { value: 6, unit: "OUNCE" } });
  });

  test("a card thicker than 20pt under $20 is stored at 3 oz with a 35pt aspect; at $20+ and at 20pt nothing changes (NEO-773)", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }, { number: "2" }, { number: "3" }] });
    await s.t.run(async (ctx) => {
      await ctx.db.patch(v.cardIds[0], { features: { cardThickness: "35" } });
      await ctx.db.patch(v.cardIds[1], { features: { cardThickness: "35" } });
      await ctx.db.patch(v.cardIds[2], { features: { cardThickness: "20" } });
    });
    await addWithPhoto(s, v.cardIds[0], { homeId: s.box, condition: "Near Mint", minPriceCents: 1999 });
    await addWithPhoto(s, v.cardIds[1], { homeId: s.box, condition: "Near Mint", minPriceCents: 2000 });
    await addWithPhoto(s, v.cardIds[2], { homeId: s.box, condition: "Near Mint", minPriceCents: 1999 });
    await listOnEbay(s);
    await queue(s, v.cardIds.map((cardId) => ({ cardId, variantId: v.variantId })));

    await drain(s);

    const item = (i: number) => ebay.items.get(`NB2-${v.cardIds[i]}-NM`);
    expect(item(0).packageWeightAndSize).toMatchObject({ packageType: "LETTER", weight: { value: 3, unit: "OUNCE" } });
    expect(item(0).product.aspects["Card Thickness"]).toEqual(["35pt"]);
    expect(item(1).packageWeightAndSize).toMatchObject({ packageType: "PACKAGE_THICK_ENVELOPE", weight: { value: 6, unit: "OUNCE" } });
    expect(item(2).packageWeightAndSize).toMatchObject({ packageType: "LETTER", weight: { value: 1, unit: "OUNCE" } });
    expect(item(2).product.aspects["Card Thickness"]).toEqual(["20pt"]);
  });

  test("a floor under $0.99 lists at $0.99", async () => {
    const s = await setup();
    const { card } = await oneCard(s, 10);
    await drain(s);
    expect(ebay.offerFor(`NB2-${card}-NM`)?.body.pricingSummary.price.value).toBe("0.99");
  });

  test("copies fold by condition bucket: Mint + Near Mint is one NM listing, Good is a separate VG listing", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    const card = v.cardIds[0];
    await addWithPhoto(s, card, { homeId: s.box, condition: "Mint", minPriceCents: 300, acquiredOn: "2026-01-01" }, "tokA");
    await addWithPhoto(s, card, { homeId: s.box, condition: "Near Mint", minPriceCents: 800, quantity: 2, acquiredOn: "2026-02-01" }, "tokB");
    await addWithPhoto(s, card, { homeId: s.box, condition: "Good", minPriceCents: 100 }, "tokC");
    await listOnEbay(s);
    await queue(s, [{ cardId: card, variantId: v.variantId }]);

    await drain(s);

    expect(ebay.items.get(`NB2-${card}-NM`).availability.shipToLocationAvailability.quantity).toBe(3);
    expect(ebay.offerFor(`NB2-${card}-NM`)?.body.pricingSummary.price.value).toBe("8.00");
    expect(ebay.items.get(`NB2-${card}-VG`).conditionDescriptors[0].values).toEqual(["400012"]);
    expect(ebay.items.get(`NB2-${card}-VG`).availability.shipToLocationAvailability.quantity).toBe(1);
    expect((await record(s, v.variantId))?.counts).toMatchObject({ listed: 2, pushed: 2 });
  });

  test("a copy in an in-person box never lists", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    await addWithPhoto(s, v.cardIds[0], { homeId: s.inPerson, condition: "Near Mint", minPriceCents: 500 });
    await listOnEbay(s);
    await queue(s, [{ cardId: v.cardIds[0], variantId: v.variantId }]);
    await drain(s);
    expect(ebay.writes()).toEqual([]);
    expect(await links(s)).toEqual([]);
    expect(await outbox(s)).toHaveLength(0);
  });

  test("more than 25 listings go to eBay in chunks of 25, and each offer is published on its own", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: Array.from({ length: 26 }, (_, i) => ({ number: String(i + 1) })) });
    for (const cardId of v.cardIds) await addWithPhoto(s, cardId, { homeId: s.box, condition: "Near Mint", minPriceCents: 500 });
    await listOnEbay(s);
    await queue(s, v.cardIds.map((cardId) => ({ cardId, variantId: v.variantId })));

    await drain(s);

    const sizes = (path: string) => ebay.to(path).map((c) => c.json.requests.length);
    expect(sizes("/sell/inventory/v1/bulk_create_or_replace_inventory_item")).toEqual([25, 1]);
    expect(sizes("/sell/inventory/v1/bulk_create_offer")).toEqual([25, 1]);
    expect(ebay.publishes()).toHaveLength(26);
    expect(ebay.maxPublishing).toBeLessThanOrEqual(EBAY_PUBLISH_CONCURRENCY);
    expect((await record(s, v.variantId))?.counts).toMatchObject({ listed: 26, pushed: 26 });
  });
});

describe("eBay drain: only what changed is sent", () => {
  test("a second run with nothing changed sends no write", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await drain(s);
    ebay.calls = [];
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);

    await drain(s);

    expect(ebay.writes()).toEqual([]);
    expect(await record(s, v.variantId)).toMatchObject({ status: "idle", counts: { listed: 1, pushed: 0, zeroed: 0 } });
    expect(await outbox(s)).toHaveLength(0);
  });

  test("a count change sends price and quantity only", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await drain(s);
    ebay.calls = [];
    await addWithPhoto(s, card, { homeId: s.box, condition: "Near Mint", minPriceCents: 500, quantity: 2 }, "tokX");
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);

    await drain(s);

    expect(ebay.writes().map((c) => c.path)).toEqual(["/sell/inventory/v1/bulk_update_price_quantity"]);
    expect(ebay.offerFor(`NB2-${card}-NM`)?.body.availableQuantity).toBe(3);
    expect((await linkOf(s, card, "NM"))?.pushed?.quantity).toBe(3);
  });

  test("a price crossing $20 swaps the offer's shipping policy and resends the item at the mailer weight", async () => {
    const s = await setup();
    const { v, card, copy } = await oneCard(s, 1999);
    await drain(s);
    const sku = `NB2-${card}-NM`;
    expect(ebay.items.get(sku).packageWeightAndSize.weight).toEqual({ value: 1, unit: "OUNCE" });
    ebay.calls = [];
    await s.t.run(async (ctx) => {
      await ctx.db.patch(copy.copyId as Id<"collectionCopies">, { minPriceCents: 2000 });
    });
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);

    await drain(s);

    const paths = ebay.writes().map((c) => `${c.method} ${c.path}`);
    expect(paths).toEqual([
      "POST /sell/inventory/v1/bulk_create_or_replace_inventory_item",
      `PUT /sell/inventory/v1/offer/${ebay.offerFor(sku)?.offerId}`,
    ]);
    expect(ebay.to("/commerce/media/v1_beta/image/create_image_from_file")).toHaveLength(0);
    expect(ebay.items.get(sku).packageWeightAndSize).toMatchObject({ packageType: "PACKAGE_THICK_ENVELOPE", weight: { value: 6, unit: "OUNCE" } });
    expect(ebay.offerFor(sku)?.body.listingPolicies.fulfillmentPolicyId).toBe("FP-TRACKED");
    expect((await linkOf(s, card, "NM"))?.pushed).toMatchObject({ priceCents: 2000, fulfillmentPolicyId: "FP-TRACKED" });
  });

  test("a price falling back under $20 returns the item to the 1 oz letter and the envelope policy", async () => {
    const s = await setup();
    const { v, card, copy } = await oneCard(s, 2500);
    await drain(s);
    const sku = `NB2-${card}-NM`;
    expect(ebay.items.get(sku).packageWeightAndSize.weight).toEqual({ value: 6, unit: "OUNCE" });
    await s.t.run(async (ctx) => {
      await ctx.db.patch(copy.copyId as Id<"collectionCopies">, { minPriceCents: 1500 });
    });
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);

    await drain(s);

    expect(ebay.items.get(sku).packageWeightAndSize).toMatchObject({ packageType: "LETTER", weight: { value: 1, unit: "OUNCE" } });
    expect(ebay.offerFor(sku)?.body.listingPolicies.fulfillmentPolicyId).toBe("FP-ESE");
  });

  test("a price change inside one slot keeps the package, so the item is not resent", async () => {
    const s = await setup();
    const { v, card, copy } = await oneCard(s, 2500);
    await drain(s);
    ebay.calls = [];
    await s.t.run(async (ctx) => {
      await ctx.db.patch(copy.copyId as Id<"collectionCopies">, { minPriceCents: 3000 });
    });
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);

    await drain(s);

    expect(ebay.writes().map((c) => c.path)).toEqual(["/sell/inventory/v1/bulk_update_price_quantity"]);
  });

  test("a changed card weight resends a live card under $20 at the new weight; nothing else is sent", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s, 1999);
    await drain(s);
    const sku = `NB2-${card}-NM`;
    expect(ebay.items.get(sku).packageWeightAndSize.weight).toEqual({ value: 1, unit: "OUNCE" });
    const before = (await linkOf(s, card, "NM"))?.pushed?.contentHash;
    ebay.calls = [];
    await s.t.run(async (ctx) => {
      const row = await ctx.db.query("ebaySellerSettings").unique();
      await ctx.db.patch(row!._id, { cardWeightOz: 3 });
    });
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);

    await drain(s);

    expect(ebay.to("/sell/inventory/v1/bulk_create_or_replace_inventory_item")).toHaveLength(1);
    expect(ebay.to("/commerce/media/v1_beta/image/create_image_from_file")).toHaveLength(0);
    expect(ebay.items.get(sku).packageWeightAndSize).toMatchObject({ packageType: "LETTER", weight: { value: 3, unit: "OUNCE" } });
    // The fingerprint covers the package, so the next run with the same weight sends nothing.
    const after = (await linkOf(s, card, "NM"))?.pushed?.contentHash;
    expect(after).not.toBe(before);
    ebay.calls = [];
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 3 }]);
    await drain(s);
    expect(ebay.writes()).toEqual([]);
  });

  // NEO-798: eBay refused PADDED_BAGS, so the $20+ package became
  // PACKAGE_THICK_ENVELOPE. The package is in the fingerprint, so an item
  // pushed under the old package must be resent. The "old" push is made by
  // briefly putting the old type on the shared mailer constant.
  test("a $20+ card pushed with the old PADDED_BAGS package is resent with PACKAGE_THICK_ENVELOPE (NEO-798)", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s, 2500);
    const sku = `NB2-${card}-NM`;
    const current = EBAY_MAILER_PACKAGE.packageType;
    EBAY_MAILER_PACKAGE.packageType = "PADDED_BAGS";
    try {
      await drain(s);
    } finally {
      EBAY_MAILER_PACKAGE.packageType = current;
    }
    expect(ebay.items.get(sku).packageWeightAndSize.packageType).toBe("PADDED_BAGS");
    const oldHash = (await linkOf(s, card, "NM"))?.pushed?.contentHash;
    ebay.calls = [];
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);

    await drain(s);

    expect(ebay.to("/sell/inventory/v1/bulk_create_or_replace_inventory_item")).toHaveLength(1);
    expect(ebay.items.get(sku).packageWeightAndSize).toMatchObject({ packageType: "PACKAGE_THICK_ENVELOPE", weight: { value: 6, unit: "OUNCE" } });
    expect((await linkOf(s, card, "NM"))?.pushed?.contentHash).not.toBe(oldHash);
  });

  test("a $20+ card already pushed with PACKAGE_THICK_ENVELOPE is not resent (NEO-798)", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s, 2500);
    await drain(s);
    expect(ebay.items.get(`NB2-${card}-NM`).packageWeightAndSize.packageType).toBe("PACKAGE_THICK_ENVELOPE");
    ebay.calls = [];
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);

    await drain(s);

    expect(ebay.writes()).toEqual([]);
  });

  test("a changed card weight sends nothing for a card at $20 and up (its mailer does not change)", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s, 2500);
    await drain(s);
    ebay.calls = [];
    await s.t.run(async (ctx) => {
      const row = await ctx.db.query("ebaySellerSettings").unique();
      await ctx.db.patch(row!._id, { cardWeightOz: 2 });
    });
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);

    await drain(s);

    expect(ebay.writes()).toEqual([]);
  });

  test("a Best Offer change replaces the offer's terms", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await drain(s);
    ebay.calls = [];
    await s.t.run(async (ctx) => {
      const row = await ctx.db.query("ebaySellerSettings").unique();
      await ctx.db.patch(row!._id, { bestOffer: false });
    });
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);
    await drain(s);
    expect(ebay.offerFor(`NB2-${card}-NM`)?.body.listingPolicies.bestOfferTerms).toEqual({ bestOfferEnabled: false });
  });

  test("changed listing text resends the item (and the photo is reused, not uploaded again)", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await drain(s);
    ebay.calls = [];
    await s.t.run(async (ctx) => {
      await ctx.db.patch(card, { listingTitle: "New title" });
    });
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);

    await drain(s);

    expect(ebay.to("/sell/inventory/v1/bulk_create_or_replace_inventory_item")).toHaveLength(1);
    expect(ebay.to("/commerce/media/v1_beta/image/create_image_from_file")).toHaveLength(0);
    expect(ebay.items.get(`NB2-${card}-NM`).product.title).toBe("New title");
  });
});

describe("eBay drain: League (NEO-569)", () => {
  /** A league in the card's sport; with `onCard`, the card carries it. */
  async function addLeague(
    s: S,
    sportId: Id<"selectorOptions">,
    league: { name: string; abbreviation?: string },
    onCard?: Id<"cardChecklist">,
  ) {
    return s.t.run(async (ctx) => {
      const leagueId = await ctx.db.insert("leagues", {
        ...league,
        nameNormalized: league.name.toLowerCase(),
        sportId,
        level: "major",
        lastUpdated: NOW,
      });
      if (onCard) await ctx.db.patch(onCard, { leagueId });
      return leagueId;
    });
  }

  test("the card's league goes up as the League aspect: the abbreviation, else the name", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await addLeague(s, v.sportId, { name: "Major League Baseball", abbreviation: "MLB" }, card);
    await drain(s);
    expect(ebay.items.get(`NB2-${card}-NM`).product.aspects.League).toEqual(["MLB"]);
    expect((await record(s, v.variantId))?.problems).toEqual([]);
  });

  test("a league with no abbreviation goes by its name", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await addLeague(s, v.sportId, { name: "Pacific Coast League" }, card);
    await drain(s);
    expect(ebay.items.get(`NB2-${card}-NM`).product.aspects.League).toEqual(["Pacific Coast League"]);
  });

  test("no league on the card while its sport has leagues: held back noLeague, nothing sent", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await addLeague(s, v.sportId, { name: "Major League Baseball", abbreviation: "MLB" });
    await drain(s);
    const rec = await record(s, v.variantId);
    expect(rec?.problems).toEqual([{ cardId: card, reason: "noLeague" }]);
    expect(rec?.counts).toMatchObject({ pushed: 0, skipped: 1 });
    expect(ebay.writes()).toEqual([]);
  });

  /** NEO-792: stamp the card's sport as teamless (the operator's flag, never its name). */
  async function flagSport(s: S, sportId: Id<"selectorOptions">) {
    await s.t.run((ctx) => ctx.db.patch(sportId, { teamlessSport: { setAt: NOW, setByUserId: "sport-owner" } }));
  }

  test("a flagged (teamless) sport with leagues and a card with no league lists, without a League aspect", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await addLeague(s, v.sportId, { name: "Association of Tennis Professionals", abbreviation: "ATP" });
    await flagSport(s, v.sportId);
    await drain(s);
    expect(ebay.items.get(`NB2-${card}-NM`).product.aspects.League).toBeUndefined();
    expect((await linkOf(s, card, "NM"))?.status).toBe("live");
    expect((await record(s, v.variantId))?.problems).toEqual([]);
  });

  test("a flagged (teamless) sport still sends the League aspect when the card has a league", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await addLeague(s, v.sportId, { name: "Association of Tennis Professionals", abbreviation: "ATP" }, card);
    await flagSport(s, v.sportId);
    await drain(s);
    expect(ebay.items.get(`NB2-${card}-NM`).product.aspects.League).toEqual(["ATP"]);
    expect((await record(s, v.variantId))?.problems).toEqual([]);
  });

  test("an unflagged sport whose value is Tennis is still held noLeague: the flag decides, never the name", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await s.t.run((ctx) => ctx.db.patch(v.sportId, { value: "Tennis" }));
    await addLeague(s, v.sportId, { name: "Association of Tennis Professionals", abbreviation: "ATP" });
    await drain(s);
    expect((await record(s, v.variantId))?.problems).toEqual([{ cardId: card, reason: "noLeague" }]);
    expect(ebay.writes()).toEqual([]);
  });

  test("a new listing held noLeague is created with the League aspect once the card gets a league, and the problem clears", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    const leagueId = await addLeague(s, v.sportId, { name: "Major League Baseball", abbreviation: "MLB" });
    await drain(s);
    expect((await record(s, v.variantId))?.problems).toEqual([{ cardId: card, reason: "noLeague" }]);
    expect(ebay.writes()).toEqual([]);
    expect(await linkOf(s, card, "NM")).toBeFalsy();

    await s.t.run((ctx) => ctx.db.patch(card, { leagueId }));
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);
    await drain(s);

    expect(ebay.items.get(`NB2-${card}-NM`).product.aspects.League).toEqual(["MLB"]);
    expect((await linkOf(s, card, "NM"))?.status).toBe("live");
    expect((await record(s, v.variantId))?.problems).toEqual([]);
  });

  test("noLeague comes before a missing required aspect: one reason per card", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await addLeague(s, v.sportId, { name: "Major League Baseball", abbreviation: "MLB" });
    ebay.required = ["Sport", "League", "Team"];
    await drain(s);
    expect((await record(s, v.variantId))?.problems).toEqual([{ cardId: card, reason: "noLeague" }]);
  });

  test("noLeague comes before titleTooLong: a new listing with both is held noLeague only, nothing sent", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await addLeague(s, v.sportId, { name: "Major League Baseball", abbreviation: "MLB" });
    const longTitle = "t".repeat(78) + " /5 x";
    expect(longTitle.length).toBeGreaterThan(80);
    await s.t.run(async (ctx) => {
      await ctx.db.patch(card, { listingTitle: longTitle });
    });
    await drain(s);
    expect((await record(s, v.variantId))?.problems).toEqual([{ cardId: card, reason: "noLeague" }]);
    expect(ebay.writes()).toEqual([]);
  });

  test("a live listing is never held noLeague: with a too-long title and no league it is held titleTooLong, nothing cut or sent", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await addLeague(s, v.sportId, { name: "Major League Baseball", abbreviation: "MLB" }, card);
    await drain(s);
    const before = ebay.items.get(`NB2-${card}-NM`).product.title;
    ebay.calls = [];
    const longTitle = "t".repeat(78) + " /5 x";
    await s.t.run(async (ctx) => {
      await ctx.db.patch(card, { listingTitle: longTitle, leagueId: undefined });
    });
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);
    await drain(s);
    expect((await record(s, v.variantId))?.problems).toEqual([
      expect.objectContaining({ cardId: card, reason: "titleTooLong" }),
    ]);
    expect(ebay.writes()).toEqual([]);
    expect(ebay.items.get(`NB2-${card}-NM`).product.title).toBe(before);
    expect((await linkOf(s, card, "NM"))?.status).toBe("live");
  });

  test("NEO-978: a signed card with no type is held noAutographType, new or live; answered, it lists", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    const setType = (attributes: string[], autographed: string) =>
      s.t.run((ctx) => ctx.db.patch(card, { attributes, features: { autographed } }));
    await setType(["AU"], "None");
    await drain(s);
    expect((await record(s, v.variantId))?.problems).toEqual([{ cardId: card, reason: "noAutographType" }]);
    expect(ebay.writes()).toEqual([]);

    await setType(["AU"], "On Card");
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);
    await drain(s);
    expect((await record(s, v.variantId))?.problems).toEqual([]);
    expect((await linkOf(s, card, "NM"))?.status).toBe("live");

    ebay.calls = [];
    await setType(["AU"], "None");
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 3 }]);
    await drain(s);
    expect((await record(s, v.variantId))?.problems).toEqual([{ cardId: card, reason: "noAutographType" }]);
    expect(ebay.writes()).toEqual([]);
    expect((await linkOf(s, card, "NM"))?.status).toBe("live");
  });

  test("a sport with no leagues at all lists without the aspect, as before", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await drain(s);
    expect(ebay.items.get(`NB2-${card}-NM`).product.aspects.League).toBeUndefined();
    expect((await record(s, v.variantId))?.problems).toEqual([]);
  });

  test("S2: a live listing whose card has no league is not held: price and quantity still go out, the item is not re-sent", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await drain(s);
    const sku = `NB2-${card}-NM`;
    expect((await linkOf(s, card, "NM"))?.status).toBe("live");
    const hashBefore = (await linkOf(s, card, "NM"))?.pushed?.contentHash;
    ebay.calls = [];
    await addLeague(s, v.sportId, { name: "Major League Baseball", abbreviation: "MLB" });
    await addWithPhoto(s, card, { homeId: s.box, condition: "Near Mint", minPriceCents: 500, quantity: 2 }, "tokL");
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);

    await drain(s);

    expect(ebay.writes().map((c) => c.path)).toEqual(["/sell/inventory/v1/bulk_update_price_quantity"]);
    expect(ebay.offerFor(sku)?.body.availableQuantity).toBe(3);
    expect(ebay.items.get(sku).product.aspects.League).toBeUndefined();
    expect((await linkOf(s, card, "NM"))?.status).toBe("live");
    expect((await linkOf(s, card, "NM"))?.pushed).toMatchObject({ quantity: 3, contentHash: hashBefore });
    expect((await record(s, v.variantId))?.problems).toEqual([]);
  });

  test("S2: a live listing whose card has no league and nothing changed sends nothing", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await drain(s);
    ebay.calls = [];
    await addLeague(s, v.sportId, { name: "Major League Baseball", abbreviation: "MLB" });
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);

    await drain(s);

    expect(ebay.writes()).toEqual([]);
    expect((await linkOf(s, card, "NM"))?.status).toBe("live");
  });

  test("a league set on a live listing's card re-sends the item once (the content changed), then nothing", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await drain(s);
    ebay.calls = [];
    await addLeague(s, v.sportId, { name: "Major League Baseball", abbreviation: "MLB" }, card);
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);

    await drain(s);

    expect(ebay.writes().map((c) => c.path)).toEqual(["/sell/inventory/v1/bulk_create_or_replace_inventory_item"]);
    expect(ebay.items.get(`NB2-${card}-NM`).product.aspects.League).toEqual(["MLB"]);

    ebay.calls = [];
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 3 }]);
    await drain(s);
    expect(ebay.writes()).toEqual([]);
  });
});

describe("eBay drain: withdraw at zero and republish", () => {
  test("a count that goes to 0 withdraws the offer and the link goes ended; stock returning publishes again", async () => {
    const s = await setup();
    const { v, card, copy } = await oneCard(s);
    await drain(s);
    const offerId = ebay.offerFor(`NB2-${card}-NM`)!.offerId;
    ebay.calls = [];
    await s.t.run(async (ctx) => {
      await ctx.db.delete(copy.copyId as Id<"collectionCopies">);
    });
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);

    await drain(s);

    expect(ebay.writes().map((c) => c.path)).toEqual([`/sell/inventory/v1/offer/${offerId}/withdraw`]);
    expect(await linkOf(s, card, "NM")).toMatchObject({ status: "ended", offerId, pushed: { quantity: 0 } });
    expect(await record(s, v.variantId)).toMatchObject({ counts: { listed: 0, pushed: 1, zeroed: 1 } });

    // Stock returns.
    ebay.calls = [];
    await addWithPhoto(s, card, { homeId: s.box, condition: "Near Mint", minPriceCents: 500 }, "tokBack");
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 3 }]);
    await drain(s);

    const paths = ebay.writes().map((c) => `${c.method} ${c.path}`);
    expect(paths).toContain(`POST /sell/inventory/v1/offer/${offerId}/publish`);
    expect(paths).toContain(`PUT /sell/inventory/v1/offer/${offerId}`);
    expect(paths).not.toContain("POST /sell/inventory/v1/bulk_create_offer");
    expect(ebay.offerFor(`NB2-${card}-NM`)?.status).toBe("PUBLISHED");
    expect(await linkOf(s, card, "NM")).toMatchObject({ status: "live", offerId, pushed: { quantity: 1 } });
  });

  test("a republish gets a new listing id and the link remembers the one it replaced, so a late sale on it still routes", async () => {
    const s = await setup();
    const { v, card, copy } = await oneCard(s);
    await drain(s);
    const first = (await linkOf(s, card, "NM"))!.listingId;
    await s.t.run(async (ctx) => {
      await ctx.db.delete(copy.copyId as Id<"collectionCopies">);
    });
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);
    await drain(s);
    await addWithPhoto(s, card, { homeId: s.box, condition: "Near Mint", minPriceCents: 500 }, "tokAgain");
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 3 }]);
    await drain(s);

    const link = await linkOf(s, card, "NM");
    expect(link?.status).toBe("live");
    expect(link?.listingId).toBeTypeOf("string");
    expect(link?.listingId).not.toBe(first);
    expect(link?.previousListingIds).toEqual([first]);
  });

  test("an unlisted box (copy now in-person) withdraws a live listing", async () => {
    const s = await setup();
    const { v, card, copy } = await oneCard(s);
    await drain(s);
    await s.t.run(async (ctx) => {
      await ctx.db.patch(copy.copyId as Id<"collectionCopies">, { homeId: s.inPerson });
    });
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);
    await drain(s);
    expect((await linkOf(s, card, "NM"))?.status).toBe("ended");
  });

  test("a 404 on withdraw (eBay already ended it) still counts as zeroed", async () => {
    const s = await setup();
    const { v, card, copy } = await oneCard(s);
    await drain(s);
    ebay.offers.clear();
    await s.t.run(async (ctx) => {
      await ctx.db.delete(copy.copyId as Id<"collectionCopies">);
    });
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);
    await drain(s);
    expect((await linkOf(s, card, "NM"))?.status).toBe("ended");
    expect((await record(s, v.variantId))?.counts.zeroed).toBe(1);
  });
});

describe("eBay drain: held-back cards", () => {
  async function holdFixture() {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }, { number: "2" }, { number: "3" }, { number: "4" }, { number: "5" }] });
    const [graded, noCond, noPrice, noPhoto, ok] = v.cardIds;
    await addWithPhoto(s, graded, { homeId: s.box, condition: "Near Mint", minPriceCents: 500 }, "t1");
    await s.t.run(async (ctx) => {
      const row = (await ctx.db.query("collectionCopies").collect()).find((c) => c.cardId === graded)!;
      await ctx.db.patch(row._id, { grading: { grader: "PSA", grade: "9" } } as never);
    });
    await addWithPhoto(s, noCond, { homeId: s.box, minPriceCents: 500 }, "t2");
    await s.t.run(async (ctx) => {
      const row = (await ctx.db.query("collectionCopies").collect()).find((c) => c.cardId === noCond)!;
      await ctx.db.patch(row._id, { condition: undefined });
    });
    await addWithPhoto(s, noPrice, { homeId: s.box, condition: "Near Mint", minPriceCents: 500 }, "t3");
    await s.t.run(async (ctx) => {
      const row = (await ctx.db.query("collectionCopies").collect()).find((c) => c.cardId === noPrice)!;
      await ctx.db.patch(row._id, { minPriceCents: undefined });
    });
    await add(s, noPhoto, { homeId: s.box, condition: "Near Mint", minPriceCents: 500 });
    await addWithPhoto(s, ok, { homeId: s.box, condition: "Near Mint", minPriceCents: 500 }, "t5");
    await listOnEbay(s);
    await queue(s, v.cardIds.map((cardId) => ({ cardId, variantId: v.variantId })));
    return { s, v, graded, noCond, noPrice, noPhoto, ok };
  }

  test("graded, noCondition, noPrice and noPhoto are held back with a reason; the ready card lists", async () => {
    const { s, v, graded, noCond, noPrice, noPhoto, ok } = await holdFixture();
    await drain(s);
    const rec = await record(s, v.variantId);
    const reasons = new Map(rec!.problems.map((p) => [p.cardId, p.reason]));
    expect(reasons.get(graded)).toBe("graded");
    expect(reasons.get(noCond)).toBe("noCondition");
    expect(reasons.get(noPrice)).toBe("noPrice");
    expect(reasons.get(noPhoto)).toBe("noPhoto");
    expect(reasons.has(ok)).toBe(false);
    expect(rec?.counts).toMatchObject({ listed: 1, pushed: 1, skipped: 4 });
    expect([...ebay.items.keys()]).toEqual([`NB2-${ok}-NM`]);
  });

  test("a required aspect NB cannot fill holds the card back, naming the aspect", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    ebay.required = ["Sport", "Team"];
    await drain(s);
    const rec = await record(s, v.variantId);
    expect(rec?.problems).toEqual([expect.objectContaining({ cardId: card, reason: "missingAspect", detail: "Team" })]);
    expect(ebay.writes()).toEqual([]);
  });

  test("NEO-427: the oldest copy with photos supplies them when the oldest copy has none", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    const card = v.cardIds[0];
    const details = { homeId: s.box, condition: "Near Mint", minPriceCents: 500 };
    await add(s, card, { ...details, acquiredOn: "2020-01-01" });
    await addWithPhoto(s, card, { ...details, acquiredOn: "2021-01-01" }, "tmiddle");
    await addWithPhoto(s, card, { ...details, acquiredOn: "2022-01-01" }, "tnewest");
    await listOnEbay(s);
    await queue(s, [{ cardId: card, variantId: v.variantId }]);

    await drain(s);

    expect((await record(s, v.variantId))?.problems).toEqual([]);
    expect(ebay.items.has(`NB2-${card}-NM`)).toBe(true);
    expect(photoFetches).toEqual(["copy-photos/tmiddle/image.jpg"]);
  });

  test("NEO-427: a group held noPhoto is one where no copy has a photo", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    const card = v.cardIds[0];
    const details = { homeId: s.box, minPriceCents: 500 };
    await add(s, card, { ...details, condition: "Near Mint", acquiredOn: "2020-01-01" });
    await add(s, card, { ...details, condition: "Near Mint", acquiredOn: "2021-01-01" });
    // The photo is on a copy in another condition, so it is another listing's.
    await addWithPhoto(s, card, { ...details, condition: "Good" }, "tgood");
    await listOnEbay(s);
    await queue(s, [{ cardId: card, variantId: v.variantId }]);

    await drain(s);

    expect((await record(s, v.variantId))?.problems).toEqual([
      expect.objectContaining({ cardId: card, reason: "noPhoto" }),
    ]);
    // NEO-973: a shared listing's hold names no copy.
    expect((await record(s, v.variantId))?.problems[0]).not.toHaveProperty("copyId");
    expect(ebay.items.has(`NB2-${card}-NM`)).toBe(false);
    expect(photoFetches).toEqual(["copy-photos/tgood/image.jpg"]);
  });

  test("NEO-535: a title over eBay's 80 is held back titleTooLong (never a rejection), never cut; the other card still lists", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }, { number: "2" }] });
    const [long, ok] = v.cardIds;
    const longTitle = "2024 Topps Chrome Update All-Star Game Dual Autographs Gold Refractor Ohtani & Trout /50";
    expect(longTitle.length).toBeGreaterThan(80);
    await s.t.run(async (ctx) => {
      await ctx.db.patch(long, { listingTitle: longTitle });
    });
    for (const [card, token] of [[long, "tl"], [ok, "to"]] as const) {
      await addWithPhoto(s, card, { homeId: s.box, condition: "Near Mint", minPriceCents: 500 }, token);
    }
    await listOnEbay(s);
    await queue(s, v.cardIds.map((cardId) => ({ cardId, variantId: v.variantId })));

    await drain(s);

    const rec = await record(s, v.variantId);
    expect(rec?.problems).toEqual([
      expect.objectContaining({ cardId: long, reason: "titleTooLong" }),
    ]);
    // NB's own hold carries no detail: the web's titleTooLong sentence says it all.
    expect(rec?.problems[0]).not.toHaveProperty("detail");
    expect(rec?.counts).toMatchObject({ listed: 1, pushed: 1, skipped: 1 });
    expect([...ebay.items.keys()]).toEqual([`NB2-${ok}-NM`]);
    // Nothing about the long card went to eBay: no picture, no item, no offer.
    expect(JSON.stringify(ebay.calls)).not.toContain(String(long));
    expect(photoFetches).toEqual(["copy-photos/to/image.jpg"]);
    expect((await linkOf(s, long, "NM"))?.status ?? null).not.toBe("live");
    // The stored title is untouched.
    expect(await s.t.run(async (ctx) => (await ctx.db.get(long))?.listingTitle)).toBe(longTitle);
  });

  test("NEO-535: a title of exactly 80 goes to eBay whole", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    const title = "2026 Leaf Metal 1991 Gold Prospects Autographs Prismatic Silver Aiva Arquette /5";
    expect(title).toHaveLength(80);
    await s.t.run(async (ctx) => {
      await ctx.db.patch(card, { listingTitle: title });
    });

    await drain(s);

    expect((await record(s, v.variantId))?.problems).toEqual([]);
    expect(ebay.items.get(`NB2-${card}-NM`).product.title).toBe(title);
  });

  test("NEO-535: a live card whose title grows past 80 keeps its listing as it is and says why", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await drain(s);
    const before = ebay.items.get(`NB2-${card}-NM`).product.title;
    ebay.calls = [];
    await s.t.run(async (ctx) => {
      await ctx.db.patch(card, { listingTitle: `${"t".repeat(78)} /5` });
    });
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);

    await drain(s);

    expect(ebay.writes()).toEqual([]);
    expect(ebay.items.get(`NB2-${card}-NM`).product.title).toBe(before);
    expect((await linkOf(s, card, "NM"))?.status).toBe("live");
    expect((await record(s, v.variantId))?.problems).toEqual([
      expect.objectContaining({ cardId: card, reason: "titleTooLong" }),
    ]);
  });

  test("a card whose photo is oversized is held back noPhoto", async () => {
    const s = await setup();
    const { v } = await oneCard(s);
    await s.t.run(async (ctx) => {
      const photo = (await ctx.db.query("collectionCopyPhotos").collect())[0];
      await ctx.db.patch(photo._id, { imageBytes: 10 * 1024 * 1024 });
    });
    await drain(s);
    expect((await record(s, v.variantId))?.problems[0]).toMatchObject({ reason: "noPhoto" });
    expect(ebay.writes()).toEqual([]);
  });
});

describe("eBay drain: the setup gate and configuration", () => {
  test("incomplete settings refuse the claim, send nothing, keep the queue, and mark the variant", async () => {
    const s = await setup({ settings: { fulfillmentPolicy20PlusId: undefined } });
    const { v } = await oneCard(s);

    const report = await drain(s);

    expect(report).toMatchObject({ claimed: false, stoppedFor: "setupIncomplete" });
    expect(ebay.calls).toEqual([]);
    expect(await outbox(s)).toHaveLength(1);
    expect(await record(s, v.variantId)).toMatchObject({
      status: "error",
      lastError: EBAY_SETUP_INCOMPLETE_ERROR,
      problems: [{ reason: "setupIncomplete" }],
    });
  });

  test("no settings row at all is also setupIncomplete", async () => {
    const s = await setup({ settings: null });
    await oneCard(s);
    expect(await drain(s)).toMatchObject({ claimed: false, stoppedFor: "setupIncomplete" });
    expect(ebay.calls).toEqual([]);
  });

  test("a deployment not wired to eBay drains nothing and stays quiet", async () => {
    vi.stubEnv("EBAY_CLIENT_ID", "");
    const s = await setup();
    await oneCard(s);
    const report = await drain(s);
    expect(report.claimed).toBe(false);
    expect(ebay.calls).toEqual([]);
    expect(await outbox(s)).toHaveLength(1);
  });

  test("the public drain action dispatches an eBay owner to the eBay drain", async () => {
    const s = await setup({ settings: null });
    await oneCard(s);
    await s.t.action(internal.listingDrain.drainOwner, { ownerId: OWNER, platform: "ebay" });
    expect((await outbox(s)).length).toBe(1);
    await drainScheduled(s.t);
    expect(ebay.calls).toEqual([]);
  });

  test("no eBay token stops the drain and keeps the queue", async () => {
    const s = await setup();
    await oneCard(s);
    creds.token = null;
    const report = await drain(s);
    expect(report.stoppedFor).toBe("noToken");
    expect(await outbox(s)).toHaveLength(1);
  });

  test("the sentences that send a seller to their eBay settings name Profile → Credentials → eBay", async () => {
    const s = await setup();
    const { v } = await oneCard(s);
    creds.token = null;
    await drain(s);
    expect((await record(s, v.variantId))?.lastError).toBe(
      "NeonBinder couldn't reach your eBay account. Connect eBay again in Profile → Credentials → eBay.",
    );
    ebay.unauthorized = 99;
    creds.token = "tok-1";
    await drain(s);
    expect((await record(s, v.variantId))?.lastError).toBe(
      "eBay signed NeonBinder out. Connect eBay again in Profile → Credentials → eBay.",
    );
    expect(EBAY_SETUP_INCOMPLETE_ERROR).toBe(
      "Finish your eBay setup (shipping, payment, returns and ship-from) in Profile → Credentials → eBay, and these cards go up.",
    );
    expect(EBAY_STEP_SAYS.offers.refused).toBe(
      "eBay turned down this set's prices and policies. Check your shipping, payment and returns picks in Profile → Credentials → eBay, then press Sync.",
    );
    expect(EBAY_CARD_REJECTED.offers).toBe(
      "Its price or your eBay shipping, payment and returns picks didn't pass. Check them in Profile → Credentials → eBay, then press Sync.",
    );
    // NEO-801: eBay never said "selling limit", so neither fallback does.
    expect(EBAY_STEP_SAYS.publish.refused).toBe("eBay wouldn't put this set's listings live.");
    expect(EBAY_CARD_REJECTED.publish).toBe("It didn't go live.");
    const all = [...Object.values(EBAY_STEP_SAYS).flatMap((x) => [x.refused, x.busy]), ...Object.values(EBAY_CARD_REJECTED)];
    expect(all.filter((line) => line.includes("selling limit"))).toEqual([]);
    expect(all.filter((line) => line.includes("Profile") && !line.includes("Profile → Credentials → eBay"))).toEqual([]);
    // A card's detail is stored capped at 160 characters: every one fits whole.
    expect(Object.values(EBAY_CARD_REJECTED).every((line) => line.length <= 160)).toBe(true);
  });

  test("a seller account NB cannot name sends them to Credentials → eBay", async () => {
    const s = await setup();
    const { v } = await oneCard(s);
    await s.t.run(async (ctx) => {
      const profile = await ctx.db.query("userProfiles").first();
      await ctx.db.patch(profile!._id, { marketplaceAccountIds: {} } as never);
    });
    await drain(s);
    expect((await record(s, v.variantId))?.lastError).toBe(
      "NeonBinder doesn't know which eBay account this is. Connect eBay again in Profile → Credentials → eBay.",
    );
  });

  test("a paused eBay stops the drain before any call", async () => {
    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "ebay");
    const s = await setup();
    await oneCard(s);
    const report = await drain(s);
    expect(report).toMatchObject({ claimed: true, stoppedFor: "paused" });
    expect(ebay.calls).toEqual([]);
    expect(await outbox(s)).toHaveLength(1);
  });

  test("a second 401 after a refresh signs the drain out and keeps the queue", async () => {
    const s = await setup();
    await oneCard(s);
    ebay.unauthorized = 99;
    const report = await drain(s);
    expect(report.stoppedFor).toBe("signedOut");
    expect(creds.refreshCalls).toBe(1);
    expect(await outbox(s)).toHaveLength(1);
    expect(await links(s)).toEqual([]);
  });

  test("another NB owner holding the same eBay account stops this one", async () => {
    const s = await setup();
    await oneCard(s);
    await s.t.run(async (ctx) => {
      await ctx.db.insert("marketplaceListingStates", {
        ownerId: OTHER,
        platform: "ebay",
        listingStartedAt: NOW,
        platformAccountId: "EB-1",
        lastUpdated: NOW,
      });
    });
    const report = await drain(s);
    expect(report.stoppedFor).toBe("sellerConflict");
    expect(ebay.writes()).toEqual([]);
    expect((await state(s))?.dormant).toBe("sellerConflict");
  });
});

describe("eBay drain: eBay's answers", () => {
  test("an item eBay refuses is rejected with eBay's own line (its error id only in the log), and the other card still lists", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }, { number: "2" }] });
    await addWithPhoto(s, v.cardIds[0], { homeId: s.box, condition: "Near Mint", minPriceCents: 500 }, "a");
    await addWithPhoto(s, v.cardIds[1], { homeId: s.box, condition: "Near Mint", minPriceCents: 500 }, "b");
    await listOnEbay(s);
    await queue(s, v.cardIds.map((cardId) => ({ cardId, variantId: v.variantId })));
    ebay.rejectItemSkus.add(`NB2-${v.cardIds[0]}-NM`);

    const logs = vi.spyOn(console, "log");
    await drain(s);

    const rec = await record(s, v.variantId);
    expect(rec?.problems).toEqual([{ cardId: v.cardIds[0], reason: "rejected", detail: "RAW-EBAY-TEXT." }]);
    expect(withoutRandomDigits(JSON.stringify(rec))).not.toContain("25709");
    // eBay's id goes to the structured log line, with the step it hit.
    const rejected = logs.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("ebay_listing_rejected"));
    expect(rejected.map((l) => JSON.parse(l))).toEqual([
      {
        msg: "ebay_listing_rejected",
        platform: "ebay",
        operation: "items",
        errorIds: [25709],
        errors: [{ errorId: 25709, message: "RAW-EBAY-TEXT" }],
      },
    ]);
    logs.mockRestore();
    expect(await linkOf(s, v.cardIds[0], "NM")).toBeNull();
    expect((await linkOf(s, v.cardIds[1], "NM"))?.status).toBe("live");
    expect(rec?.counts).toMatchObject({ listed: 1, skipped: 1 });
  });

  test("a bulk item call eBay answers 400 logs each entry's message and parameters, and the record keeps only eBay's message line", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    const sku = `NB2-${card}-NM`;
    ebay.rejectItemSkus.add(sku);
    ebay.itemRejection = {
      errorId: 25717,
      domain: "API_INVENTORY",
      category: "REQUEST",
      message: "RAW-EBAY-TEXT about an aspect",
      longMessage: "RAW-EBAY-LONG the value of Card Number is too long",
      parameters: [
        { name: "aspectName", value: "Card Number" },
        { name: "field", value: "product.aspects.Card Number" },
      ],
    };

    const logs = vi.spyOn(console, "log");
    await drain(s);

    const rejected = logs.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("ebay_listing_rejected"));
    logs.mockRestore();
    expect(rejected.map((l) => JSON.parse(l))).toEqual([
      {
        msg: "ebay_listing_rejected",
        platform: "ebay",
        operation: "items",
        errorIds: [25717],
        errors: [
          {
            errorId: 25717,
            message: "RAW-EBAY-TEXT about an aspect",
            longMessage: "RAW-EBAY-LONG the value of Card Number is too long",
            parameters: [
              { name: "aspectName", value: "Card Number" },
              { name: "field", value: "product.aspects.Card Number" },
            ],
          },
        ],
      },
    ]);
    const rec = await record(s, v.variantId);
    // The first entry's message, finished as a sentence: never the long message, parameters or ids.
    expect(rec?.problems).toEqual([{ cardId: card, reason: "rejected", detail: "RAW-EBAY-TEXT about an aspect." }]);
    expect(JSON.stringify(rec)).not.toContain("RAW-EBAY-LONG");
    expect(JSON.stringify(rec)).not.toContain("aspectName");
    expect(JSON.stringify(rec)).not.toContain("Card Number");
    expect(withoutRandomDigits(JSON.stringify(rec))).not.toContain("25717");
  });

  test("an offer eBay already holds for the SKU (25002) is adopted and brought to NB's values", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s, 700);
    const sku = `NB2-${card}-NM`;
    ebay.offers.set("OLD", { offerId: "OLD", sku, status: "UNPUBLISHED", body: { pricingSummary: { price: { value: "1.00" } } } });

    await drain(s);

    expect(ebay.offers.size).toBe(1);
    expect(ebay.offers.get("OLD")).toMatchObject({ status: "PUBLISHED" });
    expect(ebay.offers.get("OLD")?.body.pricingSummary.price.value).toBe("7.00");
    expect(await linkOf(s, card, "NM")).toMatchObject({ offerId: "OLD", status: "live" });
    expect((await record(s, v.variantId))?.problems).toEqual([]);
  });

  test("an adopted offer that is already published is not published again", async () => {
    const s = await setup();
    const { card } = await oneCard(s, 700);
    const sku = `NB2-${card}-NM`;
    ebay.offers.set("OLD", { offerId: "OLD", sku, status: "PUBLISHED", listingId: "LIVE9", body: {} });
    await drain(s);
    expect(ebay.publishes()).toHaveLength(0);
    expect(await linkOf(s, card, "NM")).toMatchObject({ offerId: "OLD", listingId: "LIVE9", status: "live" });
  });

  /** Twelve cards in one variant, each with a photo, listed and queued. */
  async function twelveCards(s: S) {
    const v = await seedVariant(s.t, { cards: Array.from({ length: 12 }, (_, i) => ({ number: String(i + 1) })) });
    for (const cardId of v.cardIds) await addWithPhoto(s, cardId, { homeId: s.box, condition: "Near Mint", minPriceCents: 500 });
    await listOnEbay(s);
    await queue(s, v.cardIds.map((cardId) => ({ cardId, variantId: v.variantId })));
    return v;
  }

  test("offers are published side by side, never more than EBAY_PUBLISH_CONCURRENCY at once", async () => {
    const s = await setup();
    const v = await twelveCards(s);
    ebay.publishGate = () => new Promise((r) => setTimeout(r, 10));
    await drain(s);
    expect(EBAY_PUBLISH_CONCURRENCY).toBe(10);
    expect(ebay.publishes()).toHaveLength(12);
    // All ten start before any answers: wall clock is the slowest publish, not their sum.
    expect(ebay.maxPublishing).toBe(EBAY_PUBLISH_CONCURRENCY);
    for (const cardId of v.cardIds) expect(await linkOf(s, cardId, "NM")).toMatchObject({ status: "live", listingId: expect.any(String) });
    expect((await record(s, v.variantId))?.counts).toMatchObject({ listed: 12, pushed: 12 });
  });

  test("eBay refusing one offer's publish rejects that card only; the others go live", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }, { number: "2" }] });
    for (const cardId of v.cardIds) await addWithPhoto(s, cardId, { homeId: s.box, condition: "Near Mint", minPriceCents: 500 });
    await listOnEbay(s);
    await queue(s, v.cardIds.map((cardId) => ({ cardId, variantId: v.variantId })));
    const [refused, fine] = v.cardIds;
    const real = ebay.fetch;
    vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
      const m = /\/offer\/([^/]+)\/publish$/.exec(new URL(String(url)).pathname);
      if (m && ebay.offers.get(decodeURIComponent(m[1]))?.sku === `NB2-${refused}-NM`) {
        return Response.json({ errors: [{ errorId: 25007, message: "RAW-EBAY-TEXT" }] }, { status: 400 });
      }
      return real(url, init);
    }) as typeof fetch);
    const logs = vi.spyOn(console, "log");
    await drain(s);
    const rejected = logs.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("ebay_listing_rejected"));
    logs.mockRestore();
    expect(rejected).toHaveLength(1);
    expect(JSON.parse(rejected[0])).toMatchObject({ operation: "publish", errorIds: [25007] });
    expect(await linkOf(s, refused, "NM")).toMatchObject({ status: "draft" });
    expect(await linkOf(s, fine, "NM")).toMatchObject({ status: "live", listingId: expect.any(String) });
    const rec = await record(s, v.variantId);
    expect(rec?.status).not.toBe("error");
    // 25007 on publish is a refusal eBay has been seen to return: NB's sentence, not eBay's text.
    expect(rec?.problems).toEqual([
      expect.objectContaining({ cardId: refused, reason: "rejected", detail: EBAY_OBSERVED_REFUSALS.publish?.[25007] }),
    ]);
    expect(JSON.stringify(rec)).not.toContain("RAW-EBAY-TEXT");
  });

  test("a publish that fails outright starts no further publish and stops the run once those in flight are back", async () => {
    const s = await setup();
    const v = await twelveCards(s);
    ebay.publishGate = () => new Promise((r) => setTimeout(r, 10));
    const real = ebay.fetch;
    let publishCalls = 0;
    let busyOffer: string | null = null;
    vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
      const m = /\/offer\/([^/]+)\/publish$/.exec(new URL(String(url)).pathname);
      if (m) {
        publishCalls += 1;
        busyOffer ??= m[1];
        // eBay stays busy for this offer: its one retry fails too.
        if (m[1] === busyOffer) return Response.json({ errors: [{ errorId: 1 }] }, { status: 429 });
      }
      return real(url, init);
    }) as typeof fetch);
    await drain(s);
    // The first ten started together, plus the busy one's single retry; none started after it failed.
    expect(publishCalls).toBe(EBAY_PUBLISH_CONCURRENCY + 1);
    expect(pauses).toHaveLength(1);
    expect((await record(s, v.variantId))?.lastError).toBe(EBAY_STEP_SAYS.publish.busy);
    expect(await stepsOf(s, v.variantId)).toEqual(["check: done", "photos: done", "items: done", "offers: done", "publish: failed"]);
  });

  test("NEO-433: a run no longer holding the drain starts no publish", async () => {
    const s = await setup();
    const { v } = await oneCard(s, 500);
    const real = ebay.fetch;
    vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
      const res = await real(url, init);
      if (new URL(String(url)).pathname.endsWith("/bulk_create_offer")) {
        await s.t.run(async (ctx) => {
          const st = await ctx.db.query("marketplaceListingStates").first();
          await ctx.db.patch(st!._id, { drainRunDeadAt: Date.now() });
        });
      }
      return res;
    }) as typeof fetch);

    const report = await drain(s);

    expect(report.stoppedFor).toBe("listingOff");
    expect(ebay.publishes()).toHaveLength(0);
    expect(ebay.offers.size).toBe(1);
    expect(await outbox(s)).toHaveLength(1);
    expect((await record(s, v.variantId))?.status).toBe("error");
  });

  test("a publish that fails outright still records every listing that went live before the run stopped", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }, { number: "2" }, { number: "3" }] });
    for (const cardId of v.cardIds) await addWithPhoto(s, cardId, { homeId: s.box, condition: "Near Mint", minPriceCents: 500 });
    await listOnEbay(s);
    await queue(s, v.cardIds.map((cardId) => ({ cardId, variantId: v.variantId })));
    // The other two are still in flight when the first one fails.
    ebay.publishGate = () => new Promise((r) => setTimeout(r, 10));
    const real = ebay.fetch;
    let failedOffer: string | null = null;
    vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
      const m = /\/offer\/([^/]+)\/publish$/.exec(new URL(String(url)).pathname);
      if (m) failedOffer ??= decodeURIComponent(m[1]);
      // Busy for that one offer, its retry included.
      if (m && decodeURIComponent(m[1]) === failedOffer) {
        return Response.json({ errors: [{ errorId: 1 }] }, { status: 429 });
      }
      return real(url, init);
    }) as typeof fetch);

    await drain(s);

    expect((await record(s, v.variantId))?.lastError).toBe(EBAY_STEP_SAYS.publish.busy);
    const failedSku = ebay.offers.get(failedOffer as unknown as string)?.sku;
    let live = 0;
    for (const cardId of v.cardIds) {
      const link = await linkOf(s, cardId, "NM");
      const offer = ebay.offerFor(`NB2-${cardId}-NM`);
      if (offer?.sku === failedSku) {
        expect(link).toMatchObject({ status: "draft" });
        expect(link?.listingId).toBeUndefined();
      } else {
        // Live on eBay, and NB knows it: the listing id is linked now, not on the next run.
        expect(offer?.status).toBe("PUBLISHED");
        expect(link).toMatchObject({ status: "live", listingId: offer?.listingId, pushed: { quantity: 1, priceCents: 500 } });
        live += 1;
      }
    }
    expect(live).toBe(2);
  });

  test("a publish eBay refuses leaves the offer linked as a draft and reports it", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    const real = ebay.fetch;
    vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
      if (new URL(String(url)).pathname.endsWith("/publish")) {
        return Response.json({ errors: [{ errorId: 25007 }] }, { status: 400 });
      }
      return real(url, init);
    }) as typeof fetch);

    const logs = vi.spyOn(console, "log");
    await drain(s);

    // The log line names the offer's fulfillment policy (a 25007 is about that policy).
    const rejected = logs.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("ebay_listing_rejected"));
    logs.mockRestore();
    expect(rejected.map((l) => JSON.parse(l))).toEqual([
      { msg: "ebay_listing_rejected", platform: "ebay", operation: "publish", errorIds: [25007], fulfillmentPolicyId: "FP-ESE" },
    ]);
    expect(await linkOf(s, card, "NM")).toMatchObject({ status: "draft" });
    expect((await linkOf(s, card, "NM"))?.listingId).toBeUndefined();
    expect((await record(s, v.variantId))?.problems[0]).toMatchObject({
      reason: "rejected",
      detail: EBAY_OBSERVED_REFUSALS.publish?.[25007],
    });
    expect((await record(s, v.variantId))?.counts.listed).toBe(0);
  });
});

// ── NEO-415: one retry when eBay answers a publish busy (5xx or 429) ────────

/**
 * Answers each publish through `answer(sku, nth)` (nth = that offer's 1-based
 * publish count): a status gets an error body, null goes to the fake eBay.
 * Returns the SKUs published, in the order sent.
 */
function publishAnswers(answer: (sku: string, nth: number) => number | null): string[] {
  const order: string[] = [];
  const counts = new Map<string, number>();
  const real = ebay.fetch;
  vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
    const m = /\/offer\/([^/]+)\/publish$/.exec(new URL(String(url)).pathname);
    if (m) {
      const sku = ebay.offers.get(decodeURIComponent(m[1]))?.sku ?? "?";
      const nth = (counts.get(sku) ?? 0) + 1;
      counts.set(sku, nth);
      order.push(sku);
      const status = answer(sku, nth);
      if (status !== null) return Response.json({ errors: [{ errorId: 25001, message: "RAW-EBAY-TEXT" }] }, { status });
    }
    return real(url, init);
  }) as typeof fetch);
  return order;
}

const publishCallLines = (log: { mock: { calls: unknown[][] } }) =>
  log.mock.calls
    .map((c) => String(c[0]))
    .filter((l) => l.startsWith("{"))
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .filter((l) => l.operation === "publishOffer");

describe("eBay drain: a busy publish is tried once more", () => {
  test.each([500, 429])("eBay busy (%i) then fine: the one retry goes live and the run carries on", async (status) => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    const order = publishAnswers((_sku, nth) => (nth === 1 ? status : null));
    const log = vi.spyOn(console, "log");

    await drain(s);

    const lines = publishCallLines(log);
    log.mockRestore();
    expect(order).toHaveLength(2);
    expect(pauses).toEqual([EBAY_PUBLISH_RETRY_PAUSE_MS]);
    expect(await linkOf(s, card, "NM")).toMatchObject({ status: "live", listingId: expect.any(String) });
    const rec = await record(s, v.variantId);
    expect(rec?.lastError).toBeUndefined();
    expect(rec?.counts).toMatchObject({ listed: 1, pushed: 1 });
    expect(await stepsOf(s, v.variantId)).toEqual(["check: done", "photos: done", "items: done", "offers: done", "publish: done"]);
    // Each try has its own call line; the retry's says so. eBay's text stays out of the call lines.
    const calls = lines.filter((l) => l.msg === "ebay_seller_call");
    expect(calls).toEqual([
      expect.objectContaining({ outcome: "http_error", httpStatus: status }),
      expect.objectContaining({ outcome: "ok", httpStatus: 200, attempt: 2 }),
    ]);
    expect(calls[0]).not.toHaveProperty("attempt");
    expect(lines.filter((l) => l.msg === "ebay_seller_error")).toEqual([expect.objectContaining({ httpStatus: status, errorIds: [25001] })]);
  });

  test("eBay busy (429) twice: the run stops as eBay busy, as before", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    const order = publishAnswers(() => 429);
    const log = vi.spyOn(console, "log");

    await drain(s);

    const errors = publishCallLines(log).filter((l) => l.msg === "ebay_seller_error");
    log.mockRestore();
    expect(order).toHaveLength(2);
    expect(pauses).toHaveLength(1);
    expect(errors).toEqual([
      expect.not.objectContaining({ attempt: expect.anything() }),
      expect.objectContaining({ httpStatus: 429, attempt: 2 }),
    ]);
    expect((await record(s, v.variantId))?.lastError).toBe(EBAY_STEP_SAYS.publish.busy);
    expect(await stepsOf(s, v.variantId)).toEqual(["check: done", "photos: done", "items: done", "offers: done", "publish: failed"]);
    expect(await linkOf(s, card, "NM")).toMatchObject({ status: "draft" });
  });

  test("eBay refusing the offer (400) is not retried: that card is rejected", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    const order = publishAnswers(() => 400);
    await drain(s);
    expect(order).toHaveLength(1);
    expect(pauses).toEqual([]);
    expect(await linkOf(s, card, "NM")).toMatchObject({ status: "draft" });
    expect((await record(s, v.variantId))?.problems[0]).toMatchObject({ reason: "rejected", detail: "RAW-EBAY-TEXT." });
  });

  test("eBay refusing the seller (403) is not retried: the run stops", async () => {
    const s = await setup();
    const { v } = await oneCard(s);
    const order = publishAnswers(() => 403);
    await drain(s);
    expect(order).toHaveLength(1);
    expect(pauses).toEqual([]);
    expect((await record(s, v.variantId))?.lastError).toBe(EBAY_STEP_SAYS.publish.refused);
    expect(await stepsOf(s, v.variantId)).toEqual(["check: done", "photos: done", "items: done", "offers: done", "publish: failed"]);
  });

  test("a retry waiting out its pause counts as in flight: another publish stopping the run still records the retry's listing", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }, { number: "2" }] });
    for (const cardId of v.cardIds) await addWithPhoto(s, cardId, { homeId: s.box, condition: "Near Mint", minPriceCents: 500 });
    await listOnEbay(s);
    await queue(s, v.cardIds.map((cardId) => ({ cardId, variantId: v.variantId })));
    const [retried, stopper] = v.cardIds;
    const retriedSku = `NB2-${retried}-NM`;
    let stopperAnswered!: () => void;
    const stopperBack = new Promise<void>((r) => (stopperAnswered = r));
    const order = publishAnswers((sku, nth) => {
      if (sku === retriedSku) return nth === 1 ? 503 : null;
      stopperAnswered();
      return 403;
    });
    // Hold the retry until the other publish has failed outright and halted the pool.
    pause = async (ms) => {
      pauses.push(ms);
      await stopperBack;
      await new Promise((r) => setTimeout(r, 5));
    };

    await drain(s);

    expect(order).toEqual([retriedSku, `NB2-${stopper}-NM`, retriedSku]);
    expect((await record(s, v.variantId))?.lastError).toBe(EBAY_STEP_SAYS.publish.refused);
    // Live on eBay through the retry, and linked in this run: no lost link.
    const offer = ebay.offerFor(retriedSku);
    expect(offer?.status).toBe("PUBLISHED");
    expect(await linkOf(s, retried, "NM")).toMatchObject({ status: "live", listingId: offer?.listingId });
    expect(await linkOf(s, stopper, "NM")).toMatchObject({ status: "draft" });
  });
});

// ── NEO-1177: a publish eBay answers with a server error ─────────────────────

/** Publishes of the offers `stuck` names answer `status` with `errorId`; the rest go to the fake eBay. */
function stuckPublishes(stuck: (offerId: string) => boolean, status = 500, errorId = 25001) {
  const real = ebay.fetch;
  vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
    const m = /\/offer\/([^/]+)\/publish$/.exec(new URL(String(url)).pathname);
    if (m && stuck(decodeURIComponent(m[1]))) {
      ebay.calls.push({ method: "POST", path: new URL(String(url)).pathname, query: new URLSearchParams(), json: undefined, auth: "" });
      return Response.json({ errors: [{ errorId, message: "RAW-EBAY-TEXT" }] }, { status });
    }
    return real(url, init);
  }) as typeof fetch);
}

const recreateLines = (log: { mock: { calls: unknown[][] } }) =>
  log.mock.calls
    .map((c) => String(c[0]))
    .filter((l) => l.includes("ebay_offer_recreated"))
    .map((l) => JSON.parse(l) as Record<string, unknown>);

async function cardsListed(s: S, n: number) {
  const v = await seedVariant(s.t, { cards: Array.from({ length: n }, (_, i) => ({ number: String(i + 1) })) });
  await listOnEbay(s);
  const copies = [];
  for (const cardId of v.cardIds) {
    copies.push(await addWithPhoto(s, cardId, { homeId: s.box, condition: "Near Mint", minPriceCents: 500 }, `first${cardId}`));
  }
  await queue(s, v.cardIds.map((cardId) => ({ cardId, variantId: v.variantId })));
  return { v, copies };
}

/**
 * `n` cards listed, then each listing ended by selling out (eBay still holds the
 * offer, its listing ENDED) and a copy added back, queued again.
 */
async function soldOut(s: S, n: number) {
  const { v, copies } = await cardsListed(s, n);
  await drain(s);
  const old: Array<{ cardId: Id<"cardChecklist">; sku: string; offerId: string; listingId: string }> = [];
  for (const [i, cardId] of v.cardIds.entries()) {
    const link = (await linkOf(s, cardId, "NM"))!;
    old.push({ cardId, sku: link.sku, offerId: link.offerId!, listingId: link.listingId! });
    ebay.offers.get(link.offerId!)!.listingStatus = "ENDED";
    await s.t.run(async (ctx) => {
      await ctx.db.patch(link._id, { status: "ended", pushed: { ...link.pushed!, quantity: 0 } });
      await ctx.db.delete(copies[i].copyId as Id<"collectionCopies">);
    });
    await addWithPhoto(s, cardId, { homeId: s.box, condition: "Near Mint", minPriceCents: 500 }, `back${cardId}`);
  }
  await queue(s, v.cardIds.map((cardId) => ({ cardId, variantId: v.variantId, seq: 9 })));
  ebay.calls = [];
  const oldOffers = new Set(old.map((o) => o.offerId));
  return { v, old, oldOffers };
}

const systemError = (cardId: Id<"cardChecklist">) =>
  expect.objectContaining({ cardId, reason: "rejected", detail: EBAY_PUBLISH_SYSTEM_ERROR });

/** Answers every read of an offer by SKU through `answer` (null: the fake eBay's own answer). */
function offerReads(answer: (sku: string) => Promise<Response | null>) {
  const inner = globalThis.fetch;
  vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url));
    if (u.pathname === "/sell/inventory/v1/offer" && (init?.method ?? "GET") === "GET") {
      const said = await answer(u.searchParams.get("sku") ?? "");
      if (said) return said;
    }
    return inner(url, init);
  }) as typeof fetch);
}

/** Answers the calls `answer` names (null: on to the fetch stubbed before it). */
function answering(answer: (path: string, method: string) => Response | Error | null) {
  const inner = globalThis.fetch;
  vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
    const said = answer(new URL(String(url)).pathname, init?.method ?? "GET");
    if (said instanceof Response) return said;
    if (said) throw said;
    return inner(url, init);
  }) as typeof fetch);
}

const ebayError = (status: number) => Response.json({ errors: [{ errorId: 1 }] }, { status });
const timedOut = () => new DOMException("slow", "TimeoutError");

describe("eBay drain: a publish server error holds only its card (NEO-1177)", () => {
  test("one of several 500s: the others go live, withdrawals run, the run ends ok, the card is named and stays queued", async () => {
    const s = await setup();
    const { v, copies } = await cardsListed(s, 1);
    const [first] = v.cardIds;
    await drain(s);
    const more = await s.t.run(async (ctx) => {
      const one = (await ctx.db.get(first))!;
      const ids: Array<Id<"cardChecklist">> = [];
      for (const n of ["2", "3"]) {
        const { _id: _a, _creationTime: _b, ...rest } = one;
        ids.push(await ctx.db.insert("cardChecklist", { ...rest, cardNumber: n, cardName: `Player ${n}`, listingTitle: `2021 Topps #${n}` }));
      }
      return ids;
    });
    const [held, fine] = more;
    for (const cardId of more) await addWithPhoto(s, cardId, { homeId: s.box, condition: "Near Mint", minPriceCents: 500 });
    await s.t.run(async (ctx) => {
      await ctx.db.delete(copies[0].copyId as Id<"collectionCopies">);
    });
    await queue(s, [first, ...more].map((cardId) => ({ cardId, variantId: v.variantId, seq: 5 })));
    publishAnswers((sku) => (sku === `NB2-${held}-NM` ? 500 : null));

    await drain(s);

    expect(await linkOf(s, fine, "NM")).toMatchObject({ status: "live", listingId: expect.any(String) });
    expect(await linkOf(s, first, "NM")).toMatchObject({ status: "ended" });
    const link = await linkOf(s, held, "NM");
    expect(link).toMatchObject({ status: "draft", offerId: expect.any(String) });
    // A first offer, made by this run: never deleted.
    expect(ebay.deletes()).toEqual([]);
    const rec = await record(s, v.variantId);
    expect(rec?.status).toBe("idle");
    expect(rec?.lastError).toBeUndefined();
    expect(rec?.problems).toEqual([systemError(held)]);
    expect(rec?.counts).toMatchObject({ listed: 1, skipped: 1 });
    expect(EBAY_PUBLISH_SYSTEM_ERROR.length).toBeLessThanOrEqual(160);
    expect((await outbox(s)).map((r) => r.cardId)).toEqual([held]);

    // Every notice names the card.
    const alerts = await s.me.query(api.dashboard.syncAlerts, {});
    expect(alerts.sets).toEqual([
      expect.objectContaining({ failed: false, cards: [{ cardId: held, reason: "rejected", detail: EBAY_PUBLISH_SYSTEM_ERROR }] }),
    ]);
    const status = await s.me.query(api.listingSync.syncStatus, {});
    const set = status.platforms.find((p) => p.platform === "ebay")!.sets[0];
    expect(set.errors).toEqual([expect.objectContaining({ cardId: held, cardNo: "2", cardLabel: expect.stringContaining("Player 2") })]);
    const sent = await s.me.mutation(api.syncReports.report, { variantId: v.variantId, platform: "ebay" });
    const request = await s.t.run(async (ctx) => await ctx.db.get(sent.id));
    expect(request).toMatchObject({ detail: { cards: [{ cardId: held, reason: "rejected", detail: EBAY_PUBLISH_SYSTEM_ERROR }] } });

    // The next run, eBay well again, puts it live and clears the row.
    vi.stubGlobal("fetch", ebay.fetch);
    await drain(s);
    expect(await linkOf(s, held, "NM")).toMatchObject({ status: "live" });
    expect(await outbox(s)).toEqual([]);
    expect((await record(s, v.variantId))?.problems).toEqual([]);
  });

  test("a held card with no queued row (a Sync press) is queued for the next run", async () => {
    const s = await setup();
    const { v } = await cardsListed(s, 1);
    await s.t.run(async (ctx) => {
      for (const row of await ctx.db.query("listingOutbox").collect()) await ctx.db.delete(row._id);
    });
    publishAnswers(() => 503);

    await drain(s, { fullVariantIds: [v.variantId] });

    expect((await outbox(s)).map((r) => r.cardId)).toEqual(v.cardIds);
    expect((await record(s, v.variantId))?.status).toBe("idle");
  });

  test("two failures with nothing landed still hold only those cards", async () => {
    const s = await setup();
    const { v } = await cardsListed(s, EBAY_PUBLISH_OUTAGE_FAILURES - 1);
    publishAnswers(() => 500);

    await drain(s);

    expect((await record(s, v.variantId))?.status).toBe("idle");
    expect((await record(s, v.variantId))?.problems).toHaveLength(2);
    expect(await outbox(s)).toHaveLength(2);
  });

  test("three failures and nothing landed is eBay down: the run stops, naming each card, and they stay queued", async () => {
    const s = await setup();
    const { v } = await cardsListed(s, EBAY_PUBLISH_OUTAGE_FAILURES);
    publishAnswers(() => 500);

    await drain(s);

    const rec = await record(s, v.variantId);
    expect(rec?.status).toBe("error");
    expect(rec?.lastError).toBe(EBAY_STEP_SAYS.publish.busy);
    expect(rec?.problems).toEqual(v.cardIds.map((cardId) => systemError(cardId)));
    expect(await stepsOf(s, v.variantId)).toEqual(["check: done", "photos: done", "items: done", "offers: done", "publish: failed"]);
    expect(await outbox(s)).toHaveLength(3);
    expect(ebay.deletes()).toEqual([]);
    const alerts = await s.me.query(api.dashboard.syncAlerts, {});
    expect(alerts.sets[0]).toMatchObject({ failed: true, message: EBAY_STEP_SAYS.publish.busy });
    expect(alerts.sets[0].cards.map((c) => c.cardId).sort()).toEqual([...v.cardIds].sort());
    const set = (await s.me.query(api.listingSync.syncStatus, {})).platforms.find((p) => p.platform === "ebay")!.sets[0];
    expect(set.errors?.map((e) => e.cardNo).sort()).toEqual(["1", "2", "3"]);
  });

  test.each(["429", "timeout", "network"])("%s still stops the run, and names no card", async (how) => {
    const s = await setup();
    const { v } = await cardsListed(s, 1);
    const real = ebay.fetch;
    vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
      if (new URL(String(url)).pathname.endsWith("/publish")) {
        if (how === "429") return Response.json({ errors: [{ errorId: 1 }] }, { status: 429 });
        if (how === "timeout") throw new DOMException("slow", "TimeoutError");
        throw new TypeError("fetch failed");
      }
      return real(url, init);
    }) as typeof fetch);

    await drain(s);

    const rec = await record(s, v.variantId);
    expect(rec?.status).toBe("error");
    expect(rec?.problems).toEqual([]);
    expect(await outbox(s)).toHaveLength(1);
  });

  test("one lands and four answer 500 with another error id: all are tried, four held, the run ends ok", async () => {
    const s = await setup();
    const { v } = await cardsListed(s, 5);
    const fine = `NB2-${v.cardIds[4]}-NM`;
    const order = publishAnswers(() => null);
    const inner = globalThis.fetch;
    vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
      const m = /\/offer\/([^/]+)\/publish$/.exec(new URL(String(url)).pathname);
      if (m && ebay.offers.get(decodeURIComponent(m[1]))?.sku !== fine) {
        order.push(ebay.offers.get(decodeURIComponent(m[1]))!.sku);
        return Response.json({ errors: [{ errorId: 2003 }] }, { status: 500 });
      }
      return inner(url, init);
    }) as typeof fetch);

    await drain(s);

    expect(new Set(order)).toEqual(new Set(v.cardIds.map((id) => `NB2-${id}-NM`)));
    expect((await record(s, v.variantId))?.status).toBe("idle");
    expect((await record(s, v.variantId))?.problems).toHaveLength(4);
    expect(await outbox(s)).toHaveLength(4);
  });
});

describe("eBay drain: a sold-out listing's offer is made again (NEO-1177)", () => {
  test("500 25001: the offer is deleted, made again and published; the old listing id is kept", async () => {
    const s = await setup();
    const { v, old, oldOffers } = await soldOut(s, 1);
    const [{ cardId, offerId, listingId, sku }] = old;
    stuckPublishes((id) => oldOffers.has(id));
    const log = vi.spyOn(console, "log");

    await drain(s);

    const lines = recreateLines(log);
    log.mockRestore();
    expect(ebay.deletes().map((c) => c.path)).toEqual([`/sell/inventory/v1/offer/${offerId}`]);
    const offer = ebay.offerFor(sku)!;
    expect(offer.offerId).not.toBe(offerId);
    const link = await linkOf(s, cardId, "NM");
    expect(link).toMatchObject({ status: "live", offerId: offer.offerId, listingId: offer.listingId, pushed: { quantity: 1 } });
    expect(link?.listingId).not.toBe(listingId);
    expect(link?.previousListingIds).toEqual([listingId]);
    const rec = await record(s, v.variantId);
    expect(rec?.status).toBe("idle");
    expect(rec?.problems).toEqual([]);
    expect(rec?.counts).toMatchObject({ listed: 1 });
    expect(await outbox(s)).toEqual([]);
    expect(lines).toEqual([
      {
        msg: "ebay_offer_recreated",
        platform: "ebay",
        outcome: "recreated",
        cause: 25001,
        offers: [{ status: "PUBLISHED", listingStatus: "ENDED" }],
        errorIds: [],
      },
    ]);
  });

  test("several sold out at once all recover: they are not read as eBay down", async () => {
    const s = await setup();
    const { v, old, oldOffers } = await soldOut(s, 5);
    stuckPublishes((id) => oldOffers.has(id));

    await drain(s);

    expect((await record(s, v.variantId))?.status).toBe("idle");
    expect(ebay.deletes()).toHaveLength(5);
    for (const o of old) {
      expect(await linkOf(s, o.cardId, "NM")).toMatchObject({ status: "live", previousListingIds: [o.listingId] });
    }
    expect(await outbox(s)).toEqual([]);
  });

  test("one run makes at most MAX_EBAY_PUBLISH_RECREATES_PER_VARIANT again; the rest are held for the next", async () => {
    const s = await setup();
    const { v, oldOffers } = await soldOut(s, MAX_EBAY_PUBLISH_RECREATES_PER_VARIANT + 2);
    stuckPublishes((id) => oldOffers.has(id));

    await drain(s);

    expect(ebay.deletes()).toHaveLength(MAX_EBAY_PUBLISH_RECREATES_PER_VARIANT);
    expect((await record(s, v.variantId))?.status).toBe("idle");
    expect((await record(s, v.variantId))?.problems).toHaveLength(2);
    expect(await outbox(s)).toHaveLength(2);
    await drain(s);
    expect(await outbox(s)).toEqual([]);
    expect((await record(s, v.variantId))?.counts).toMatchObject({ listed: 12 });
  });

  test.each(["ACTIVE", "OUT_OF_STOCK", "INACTIVE"])("eBay shows a listing %s: nothing is deleted, the card is held", async (up) => {
    const s = await setup();
    const { v, old, oldOffers } = await soldOut(s, 1);
    const [{ cardId, offerId, listingId }] = old;
    ebay.offers.get(offerId)!.listingStatus = up;
    stuckPublishes((id) => oldOffers.has(id));
    const log = vi.spyOn(console, "log");

    await drain(s);

    const lines = recreateLines(log);
    log.mockRestore();
    expect(lines).toEqual([expect.objectContaining({ outcome: "listing_up", offers: [{ status: "PUBLISHED", listingStatus: up }] })]);
    expect(ebay.deletes()).toEqual([]);
    expect(await linkOf(s, cardId, "NM")).toMatchObject({ status: "ended", offerId, listingId });
    expect((await record(s, v.variantId))?.problems).toEqual([systemError(cardId)]);
    expect((await record(s, v.variantId))?.status).toBe("idle");
    expect(await outbox(s)).toHaveLength(1);
  });

  test("a read that fails deletes nothing", async () => {
    const s = await setup();
    const { v, old, oldOffers } = await soldOut(s, 1);
    ebay.offerReadStatus = 500;
    stuckPublishes((id) => oldOffers.has(id));

    await drain(s);

    expect(ebay.deletes()).toEqual([]);
    expect(await linkOf(s, old[0].cardId, "NM")).toMatchObject({ status: "ended", offerId: old[0].offerId });
    expect((await record(s, v.variantId))?.problems).toEqual([systemError(old[0].cardId)]);
    expect(await outbox(s)).toHaveLength(1);
  });

  test("a delete eBay refuses leaves the link as it was", async () => {
    const s = await setup();
    const { v, old, oldOffers } = await soldOut(s, 1);
    const [{ cardId, offerId, listingId }] = old;
    ebay.deleteStatus = 400;
    stuckPublishes((id) => oldOffers.has(id));

    await drain(s);

    expect(await linkOf(s, cardId, "NM")).toMatchObject({ status: "ended", offerId, listingId });
    expect((await record(s, v.variantId))?.problems).toEqual([systemError(cardId)]);
    expect(await outbox(s)).toHaveLength(1);
  });

  /** A sold-out listing whose recovery delete eBay answered 500: no offer id on the link, the offer still on eBay. */
  async function deleteAnswered500(s: S) {
    const built = await soldOut(s, 1);
    ebay.deleteStatus = 500;
    stuckPublishes((id) => built.oldOffers.has(id));
    await drain(s);
    const [{ cardId, listingId }] = built.old;
    const link = await linkOf(s, cardId, "NM");
    expect(link?.offerId).toBeUndefined();
    expect(link).toMatchObject({ status: "ended", listingId });
    return built;
  }

  test("a delete answered 500 may have happened: the ended listing is never taken as live, and the next run recovers", async () => {
    const s = await setup();
    const { v, old } = await deleteAnswered500(s);
    const [{ cardId, offerId, listingId }] = old;
    // The offer was in fact still there, published, its listing ENDED.
    expect(ebay.offers.get(offerId)).toMatchObject({ status: "PUBLISHED", listingStatus: "ENDED" });
    ebay.deleteStatus = 204;
    ebay.calls = [];

    await drain(s);

    expect(ebay.publishes()[0].path).toBe(`/sell/inventory/v1/offer/${offerId}/publish`);
    const link = await linkOf(s, cardId, "NM");
    expect(link).toMatchObject({ status: "live", previousListingIds: [listingId] });
    expect(link?.listingId).not.toBe(listingId);
    expect(link?.offerId).not.toBe(offerId);
    expect(await outbox(s)).toEqual([]);
    expect((await record(s, v.variantId))?.problems).toEqual([]);
  });

  test("an adopted ended listing is not live while its publish keeps failing, and both listing ids are kept", async () => {
    const s = await setup();
    const { v, old } = await deleteAnswered500(s);
    const [{ cardId, offerId, listingId }] = old;
    // eBay names another ended listing on the offer than the link stored.
    ebay.offers.get(offerId)!.listingId = "L-OTHER";

    await drain(s);

    const link = await linkOf(s, cardId, "NM");
    expect(link).toMatchObject({ status: "draft", listingId: "L-OTHER", previousListingIds: [listingId] });
    expect((await record(s, v.variantId))?.problems).toEqual([systemError(cardId)]);
    expect((await record(s, v.variantId))?.counts).toMatchObject({ listed: 0 });
    expect(await outbox(s)).toHaveLength(1);
  });

  test("a read that does not name the link's offer deletes nothing", async () => {
    const s = await setup();
    const { v, old, oldOffers } = await soldOut(s, 1);
    const [{ cardId, offerId }] = old;
    stuckPublishes((id) => oldOffers.has(id));
    offerReads(async (sku) =>
      Response.json({
        offers: [{ offerId: "ANOTHER", sku, status: "PUBLISHED", listing: { listingId: "L-X", listingStatus: "ENDED" } }],
      }),
    );
    const log = vi.spyOn(console, "log");

    await drain(s);

    const lines = recreateLines(log);
    log.mockRestore();
    expect(lines).toEqual([expect.objectContaining({ outcome: "offer_mismatch" })]);
    expect(JSON.stringify(lines)).not.toContain("ANOTHER");
    expect(ebay.deletes()).toEqual([]);
    expect(await linkOf(s, cardId, "NM")).toMatchObject({ status: "ended", offerId });
    expect((await record(s, v.variantId))?.problems).toEqual([systemError(cardId)]);
  });

  test.each(["a 404", "an empty list"])("%s: eBay holds no offer, so one is made without a delete", async (how) => {
    const s = await setup();
    const { v, old, oldOffers } = await soldOut(s, 1);
    const [{ cardId, offerId, listingId }] = old;
    stuckPublishes((id) => oldOffers.has(id));
    offerReads(async () => {
      ebay.offers.delete(offerId);
      return how === "a 404" ? Response.json({ errors: [{ errorId: 25713 }] }, { status: 404 }) : Response.json({ offers: [] });
    });

    await drain(s);

    expect(ebay.deletes()).toEqual([]);
    const link = await linkOf(s, cardId, "NM");
    expect(link).toMatchObject({ status: "live", previousListingIds: [listingId] });
    expect(link?.offerId).not.toBe(offerId);
    expect((await record(s, v.variantId))?.problems).toEqual([]);
  });

  test("the link's offer id changed under the run: nothing is deleted", async () => {
    const s = await setup();
    const { old, oldOffers } = await soldOut(s, 1);
    const [{ cardId }] = old;
    stuckPublishes((id) => oldOffers.has(id));
    offerReads(async () => {
      const link = (await linkOf(s, cardId, "NM"))!;
      await s.t.run(async (ctx) => await ctx.db.patch(link._id, { offerId: "CHANGED" }));
      return null;
    });
    const log = vi.spyOn(console, "log");

    await drain(s);

    const lines = recreateLines(log);
    log.mockRestore();
    expect(lines).toEqual([expect.objectContaining({ outcome: "not_cleared" })]);
    expect(ebay.deletes()).toEqual([]);
    expect(await linkOf(s, cardId, "NM")).toMatchObject({ offerId: "CHANGED" });
    expect(await outbox(s)).toHaveLength(1);
  });

  const loseDrain = (s: S) =>
    s.t.run(async (ctx) => {
      const st = await ctx.db.query("marketplaceListingStates").first();
      await ctx.db.patch(st!._id, { drainRunDeadAt: Date.now() });
    });

  test("the drain lost before the fresh offer's publish: it is recorded and not published", async () => {
    const s = await setup();
    const { v, old, oldOffers } = await soldOut(s, 1);
    const [{ cardId, offerId, listingId }] = old;
    stuckPublishes((id) => oldOffers.has(id));
    const inner = globalThis.fetch;
    vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
      const res = await inner(url, init);
      if (new URL(String(url)).pathname.endsWith("/bulk_create_offer")) await loseDrain(s);
      return res;
    }) as typeof fetch);

    const report = await drain(s);

    expect(report.stoppedFor).toBe("listingOff");
    // The first publish and its retry only: none for the fresh offer.
    expect(ebay.publishes()).toHaveLength(2);
    const link = await linkOf(s, cardId, "NM");
    expect(link).toMatchObject({ status: "ended", listingId });
    expect(link?.offerId).toBe(ebay.offerFor(old[0].sku)?.offerId);
    expect(link?.offerId).not.toBe(offerId);
    expect((await record(s, v.variantId))?.problems).toEqual([systemError(cardId)]);
    expect(await outbox(s)).toHaveLength(1);
  });

  test("the drain lost between publish rounds starts no further publish", async () => {
    const s = await setup();
    const { old, oldOffers } = await soldOut(s, 20);
    stuckPublishes((id) => oldOffers.has(id));
    const inner = globalThis.fetch;
    let fresh = 0;
    vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
      const res = await inner(url, init);
      const m = /\/offer\/([^/]+)\/publish$/.exec(new URL(String(url)).pathname);
      // The last recovery the run may make: the round after it finds the drain gone.
      if (m && !oldOffers.has(m[1]) && ++fresh === MAX_EBAY_PUBLISH_RECREATES_PER_VARIANT) await loseDrain(s);
      return res;
    }) as typeof fetch);

    const report = await drain(s);

    expect(report.stoppedFor).toBe("listingOff");
    const tried = new Set(ebay.publishes().map((c) => c.path));
    // The first round stopped short of all twenty, and the second never started.
    expect(tried.size).toBeLessThan(old.length + MAX_EBAY_PUBLISH_RECREATES_PER_VARIANT);
    expect(fresh).toBe(MAX_EBAY_PUBLISH_RECREATES_PER_VARIANT);
    expect(await outbox(s)).toHaveLength(old.length);
  });

  test("a try that deletes nothing still counts toward the run's bound", async () => {
    const s = await setup();
    const { old, oldOffers } = await soldOut(s, MAX_EBAY_PUBLISH_RECREATES_PER_VARIANT + 2);
    for (const o of old) ebay.offers.get(o.offerId)!.listingStatus = "OUT_OF_STOCK";
    stuckPublishes((id) => oldOffers.has(id));

    await drain(s);

    expect(ebay.to("/sell/inventory/v1/offer")).toHaveLength(MAX_EBAY_PUBLISH_RECREATES_PER_VARIANT);
    expect(ebay.deletes()).toEqual([]);
  });

  test.each(["429", "a timeout"])("the recovery read answering %s stops the run: nothing deleted, the card queued", async (how) => {
    const s = await setup();
    const { v, old, oldOffers } = await soldOut(s, 1);
    stuckPublishes((id) => oldOffers.has(id));
    answering((path, method) =>
      path === "/sell/inventory/v1/offer" && method === "GET" ? (how === "429" ? ebayError(429) : timedOut()) : null,
    );

    await drain(s);

    expect((await record(s, v.variantId))?.status).toBe("error");
    expect(ebay.deletes()).toEqual([]);
    expect(await linkOf(s, old[0].cardId, "NM")).toMatchObject({ offerId: old[0].offerId, listingId: old[0].listingId });
    expect(await outbox(s)).toHaveLength(1);
  });

  test.each([
    ["a timeout", false],
    ["a network failure", false],
    ["429", true],
    ["signed out", true],
  ])("the recovery delete ending in %s stops the run; the offer id is kept: %s", async (how, kept) => {
    const s = await setup();
    const { v, old, oldOffers } = await soldOut(s, 1);
    const [{ cardId, offerId, listingId }] = old;
    stuckPublishes((id) => oldOffers.has(id));
    answering((_path, method) => {
      if (method !== "DELETE") return null;
      if (how === "a timeout") return timedOut();
      if (how === "a network failure") return new TypeError("fetch failed");
      return ebayError(how === "429" ? 429 : 401);
    });

    const report = await drain(s);

    if (how === "signed out") expect(report.stoppedFor).toBe("signedOut");
    expect((await record(s, v.variantId))?.status).toBe("error");
    const link = await linkOf(s, cardId, "NM");
    expect(link?.offerId).toBe(kept ? offerId : undefined);
    expect(link).toMatchObject({ status: "ended", listingId });
    expect(ebay.to("/sell/inventory/v1/bulk_create_offer")).toEqual([]);
    expect(await outbox(s)).toHaveLength(1);
  });

  test.each([
    [500, "idle"],
    [429, "error"],
  ])("the whole create call answering %i in recovery leaves the run %s", async (status, ended) => {
    const s = await setup();
    const { v, old, oldOffers } = await soldOut(s, 1);
    const [{ cardId, listingId }] = old;
    stuckPublishes((id) => oldOffers.has(id));
    answering((path) => (path.endsWith("/bulk_create_offer") ? ebayError(status) : null));

    await drain(s);

    expect((await record(s, v.variantId))?.status).toBe(ended);
    expect((await record(s, v.variantId))?.problems).toEqual([systemError(cardId)]);
    const link = await linkOf(s, cardId, "NM");
    expect(link?.offerId).toBeUndefined();
    expect(link).toMatchObject({ status: "ended", listingId });
    expect(await outbox(s)).toHaveLength(1);
  });

  test.each(["429", "a timeout"])("the fresh offer's publish answering %s stops the run, both ids kept", async (how) => {
    const s = await setup();
    const { v, old, oldOffers } = await soldOut(s, 1);
    const [{ cardId, sku, offerId, listingId }] = old;
    stuckPublishes((id) => oldOffers.has(id));
    answering((path) => {
      const m = /\/offer\/([^/]+)\/publish$/.exec(path);
      if (!m || oldOffers.has(m[1])) return null;
      return how === "429" ? ebayError(429) : timedOut();
    });

    await drain(s);

    expect((await record(s, v.variantId))?.status).toBe("error");
    const link = await linkOf(s, cardId, "NM");
    expect(link?.offerId).toBe(ebay.offerFor(sku)?.offerId);
    expect(link?.offerId).not.toBe(offerId);
    expect(link).toMatchObject({ status: "ended", listingId });
    expect(await outbox(s)).toHaveLength(1);
  });

  test("setEbayLinkOffer touches only the offer id, for the run holding the drain", async () => {
    const s = await setup();
    const { card } = await oneCard(s);
    await drain(s);
    const before = (await linkOf(s, card, "NM"))!;
    await s.t.run(async (ctx) => {
      const st = await ctx.db.query("marketplaceListingStates").first();
      await ctx.db.patch(st!._id, { drainLeaseToken: "mine" });
    });
    const set = (args: { expected: string | null; offerId: string | null; leaseToken?: string; ownerId?: string }) =>
      s.t.mutation(internal.listingDrainEbay.setEbayLinkOffer, {
        ownerId: OWNER,
        leaseToken: "mine",
        sku: before.sku,
        ...args,
      });
    const clear = { expected: before.offerId!, offerId: null };

    // A live link keeps its offer id.
    expect(await set(clear)).toBe(false);
    await s.t.run(async (ctx) => await ctx.db.patch(before._id, { status: "ended", previousListingIds: ["L0"] }));
    expect(await set({ ...clear, leaseToken: "someone-else" })).toBe(false);
    expect(await set({ ...clear, ownerId: OTHER })).toBe(false);
    expect(await set({ ...clear, expected: "not-it" })).toBe(false);
    expect((await linkOf(s, card, "NM"))?.offerId).toBe(before.offerId);

    expect(await set(clear)).toBe(true);
    const cleared = await linkOf(s, card, "NM");
    expect(cleared?.offerId).toBeUndefined();
    expect(cleared).toMatchObject({ status: "ended", listingId: before.listingId, previousListingIds: ["L0"] });

    // Restored only while still empty.
    expect(await set({ expected: null, offerId: before.offerId! })).toBe(true);
    expect(await set({ expected: null, offerId: "late" })).toBe(false);
    expect((await linkOf(s, card, "NM"))?.offerId).toBe(before.offerId);
  });

  test("a run lost right after the delete leaves no offer id, and the next run makes the offer", async () => {
    const s = await setup();
    const { v, old, oldOffers } = await soldOut(s, 1);
    const [{ cardId, listingId }] = old;
    stuckPublishes((id) => oldOffers.has(id));
    const inner = globalThis.fetch;
    let dead = false;
    vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
      if (dead) throw new TypeError("run lost");
      const res = await inner(url, init);
      if (init?.method === "DELETE") dead = true;
      return res;
    }) as typeof fetch);
    const ctx = stubCtx(s.t);
    const write = ctx.runMutation;
    ctx.runMutation = ((ref: never, args: never) =>
      dead ? Promise.reject(new Error("run lost")) : write(ref, args)) as DrainCtx["runMutation"];

    await expect(
      drainOwnerImpl(ctx, { ownerId: OWNER, platform: "ebay" }, { fetchPhoto, pause: (ms) => pause(ms) }),
    ).rejects.toThrow("run lost");

    const lost = await linkOf(s, cardId, "NM");
    expect(lost?.offerId).toBeUndefined();
    expect(lost).toMatchObject({ status: "ended", listingId });

    // The lost run's leases run out.
    dead = false;
    await s.t.run(async (c) => {
      const st = (await c.db.query("marketplaceListingStates").first())!;
      await c.db.patch(st._id, { drainLeaseToken: undefined, drainLeaseExpiresAt: undefined, drainLeaseFor: undefined });
      for (const r of await c.db.query("marketplaceListingSyncs").collect()) {
        await c.db.patch(r._id, { status: "idle", leaseToken: undefined, leaseExpiresAt: undefined });
      }
    });
    await drain(s);

    expect(await linkOf(s, cardId, "NM")).toMatchObject({ status: "live", previousListingIds: [listingId] });
    expect(await outbox(s)).toEqual([]);
    expect((await record(s, v.variantId))?.problems).toEqual([]);
  });

  test("the create failing after the delete keeps the listing id, and the next run makes the offer", async () => {
    const s = await setup();
    const { v, old, oldOffers } = await soldOut(s, 1);
    const [{ cardId, listingId }] = old;
    ebay.createRefusal = 25709;
    stuckPublishes((id) => oldOffers.has(id));

    await drain(s);

    let link = await linkOf(s, cardId, "NM");
    expect(link?.offerId).toBeUndefined();
    expect(link).toMatchObject({ status: "ended", listingId });
    expect((await record(s, v.variantId))?.problems).toEqual([systemError(cardId)]);
    expect(await outbox(s)).toHaveLength(1);

    ebay.createRefusal = null;
    await drain(s);

    link = await linkOf(s, cardId, "NM");
    expect(link).toMatchObject({ status: "live", previousListingIds: [listingId] });
    expect(await outbox(s)).toEqual([]);
  });

  test("the fresh offer's publish failing too: once per run, the card held, the old listing id kept", async () => {
    const s = await setup();
    const { v, old } = await soldOut(s, 1);
    const [{ cardId, offerId, listingId }] = old;
    stuckPublishes(() => true);

    await drain(s);

    expect(ebay.deletes()).toHaveLength(1);
    const link = await linkOf(s, cardId, "NM");
    expect(link).toMatchObject({ status: "ended", listingId });
    expect(link?.offerId).toBeTypeOf("string");
    expect(link?.offerId).not.toBe(offerId);
    expect((await record(s, v.variantId))?.status).toBe("idle");
    expect((await record(s, v.variantId))?.problems).toEqual([systemError(cardId)]);
    expect(await outbox(s)).toHaveLength(1);
  });

  test("eBay down for existing offers: three are tried, then the run stops", async () => {
    const s = await setup();
    const { v } = await soldOut(s, 6);
    stuckPublishes(() => true);

    await drain(s);

    expect(ebay.deletes()).toHaveLength(EBAY_PUBLISH_OUTAGE_FAILURES);
    expect((await record(s, v.variantId))?.lastError).toBe(EBAY_STEP_SAYS.publish.busy);
    expect((await record(s, v.variantId))?.problems).toHaveLength(6);
    expect(await outbox(s)).toHaveLength(6);
  });

  test("the fresh offer eBay refuses says why and stays queued", async () => {
    const s = await setup();
    const { v, old, oldOffers } = await soldOut(s, 1);
    const real = ebay.fetch;
    vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
      const m = /\/offer\/([^/]+)\/publish$/.exec(new URL(String(url)).pathname);
      if (m) {
        const first = oldOffers.has(decodeURIComponent(m[1]));
        return Response.json({ errors: [{ errorId: first ? 25001 : 25007 }] }, { status: first ? 500 : 400 });
      }
      return real(url, init);
    }) as typeof fetch);

    await drain(s);

    expect((await record(s, v.variantId))?.problems).toEqual([
      expect.objectContaining({ cardId: old[0].cardId, detail: EBAY_OBSERVED_REFUSALS.publish?.[25007] }),
    ]);
    expect(await outbox(s)).toHaveLength(1);
  });

  test("the drain lost before the delete: nothing is deleted and the card is named", async () => {
    const s = await setup();
    const { v, old, oldOffers } = await soldOut(s, 1);
    stuckPublishes((id) => oldOffers.has(id));
    const stuck = globalThis.fetch;
    vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
      const res = await stuck(url, init);
      const u = new URL(String(url));
      if (u.pathname === "/sell/inventory/v1/offer" && (init?.method ?? "GET") === "GET") {
        await s.t.run(async (ctx) => {
          const st = await ctx.db.query("marketplaceListingStates").first();
          await ctx.db.patch(st!._id, { drainRunDeadAt: Date.now() });
        });
      }
      return res;
    }) as typeof fetch);

    const report = await drain(s);

    expect(report.stoppedFor).toBe("listingOff");
    expect(ebay.deletes()).toEqual([]);
    expect((await record(s, v.variantId))?.problems).toEqual([systemError(old[0].cardId)]);
    expect(await outbox(s)).toHaveLength(1);
  });

  test("another 5xx error id is held, never recreated", async () => {
    const s = await setup();
    const { old, oldOffers } = await soldOut(s, 1);
    stuckPublishes((id) => oldOffers.has(id), 500, 25002);

    await drain(s);

    expect(ebay.deletes()).toEqual([]);
    expect(ebay.to("/sell/inventory/v1/offer")).toEqual([]);
    expect(await linkOf(s, old[0].cardId, "NM")).toMatchObject({ status: "ended", offerId: old[0].offerId });
  });

  test("an offer made by this run is never recreated", async () => {
    const s = await setup();
    await cardsListed(s, 1);
    stuckPublishes(() => true);

    await drain(s);

    expect(ebay.deletes()).toEqual([]);
    expect(ebay.to("/sell/inventory/v1/offer")).toEqual([]);
  });
});

describe("eBay drain: the outbox rows", () => {
  test("a row whose seq moved during the push survives; the others are cleared", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }, { number: "2" }] });
    await addWithPhoto(s, v.cardIds[0], { homeId: s.box, condition: "Near Mint", minPriceCents: 500 }, "a");
    await addWithPhoto(s, v.cardIds[1], { homeId: s.box, condition: "Near Mint", minPriceCents: 500 }, "b");
    await listOnEbay(s);
    const [row1, row2] = await queue(s, v.cardIds.map((cardId) => ({ cardId, variantId: v.variantId })));
    ebay.onItems = async () => {
      await s.t.run(async (ctx) => {
        await ctx.db.patch(row2, { seq: 2 });
      });
    };

    await drain(s);

    const left = await outbox(s);
    expect(left.map((r) => r._id)).toEqual([row2]);
    expect(left.some((r) => r._id === row1)).toBe(false);
  });

  test("a deleted card's row is cleared and a re-homed card's row follows it to its new variant", async () => {
    const s = await setup();
    const a = await seedVariant(s.t, { cards: [{ number: "1" }, { number: "2" }, { number: "3" }] });
    const b = await seedVariant(s.t, { name: "Other", cards: [] });
    await listOnEbay(s);
    const [, movedRow, goneRow] = await queue(s, a.cardIds.map((cardId) => ({ cardId, variantId: a.variantId })));
    await s.t.run(async (ctx) => {
      await ctx.db.patch(a.cardIds[1], { selectorOptionId: b.variantId });
      await ctx.db.delete(a.cardIds[2]);
    });

    await drain(s);

    // The deleted card's row is gone; the moved card's row was re-pointed to
    // B and settled there by the same run (B has no stock for it).
    expect(await outbox(s)).toEqual([]);
    expect(await record(s, b.variantId)).not.toBeNull();
    expect(movedRow).not.toBe(goneRow);
    expect(ebay.calls).toEqual([]);
  });

  test("a re-homed card's live listing is not withdrawn by its old variant's run", async () => {
    const s = await setup();
    const a = await seedVariant(s.t, { cards: [{ number: "1" }] });
    const b = await seedVariant(s.t, { name: "Other", cards: [] });
    const copy = await addWithPhoto(s, a.cardIds[0], { homeId: s.box, condition: "Near Mint", minPriceCents: 500 });
    await listOnEbay(s);
    await queue(s, [{ cardId: a.cardIds[0], variantId: a.variantId }]);
    await drain(s);
    ebay.calls = [];
    // The card is re-homed to variant B; its copy no longer sits under A.
    await s.t.run(async (ctx) => {
      await ctx.db.patch(a.cardIds[0], { selectorOptionId: b.variantId });
      await ctx.db.patch(copy.copyId as Id<"collectionCopies">, { variantId: b.variantId, setId: b.setId } as never);
    });
    await queue(s, [{ cardId: a.cardIds[0], variantId: a.variantId, seq: 2 }]);

    await drain(s);

    expect(ebay.calls.filter((c) => c.path.endsWith("/withdraw"))).toEqual([]);
    expect((await linkOf(s, a.cardIds[0], "NM"))?.status).toBe("live");
  });

  test("a link row whose card was deleted stays put and does not break the run", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }, { number: "2" }] });
    await addWithPhoto(s, v.cardIds[0], { homeId: s.box, condition: "Near Mint", minPriceCents: 500 });
    await listOnEbay(s);
    await s.t.run(async (ctx) => {
      await ctx.db.insert("marketplaceListingLinks", {
        ownerId: OWNER,
        platform: "ebay",
        cardId: v.cardIds[1],
        conditionCode: "NM",
        sku: `NB2-${v.cardIds[1]}-NM`,
        offerId: "ZZ",
        listingId: "LZ",
        status: "live",
        lastUpdated: NOW,
      });
      await ctx.db.delete(v.cardIds[1]);
    });
    await queue(s, [{ cardId: v.cardIds[0], variantId: v.variantId }]);

    const report = await drain(s, { fullVariantIds: [v.variantId] });

    expect(report.stoppedFor).toBe("done");
    expect(await links(s)).toHaveLength(2);
    expect((await linkOf(s, v.cardIds[0], "NM"))?.status).toBe("live");
    expect(ebay.calls.filter((c) => c.path.endsWith("/withdraw"))).toEqual([]);
  });

  test("a full read finds a live listing for a card that has no queued row and withdraws it when its stock is gone", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }, { number: "2" }] });
    await addWithPhoto(s, v.cardIds[0], { homeId: s.box, condition: "Near Mint", minPriceCents: 500 });
    await listOnEbay(s);
    await s.t.run(async (ctx) => {
      await ctx.db.insert("marketplaceListingLinks", {
        ownerId: OWNER,
        platform: "ebay",
        cardId: v.cardIds[1],
        conditionCode: "NM",
        sku: `NB2-${v.cardIds[1]}-NM`,
        offerId: "OZ",
        listingId: "LZ",
        status: "live",
        lastUpdated: NOW,
      });
    });
    ebay.offers.set("OZ", { offerId: "OZ", sku: `NB2-${v.cardIds[1]}-NM`, status: "PUBLISHED", listingId: "LZ", body: {} });

    await drain(s, { fullVariantIds: [v.variantId] });

    expect((await linkOf(s, v.cardIds[1], "NM"))?.status).toBe("ended");
    expect(ebay.offers.get("OZ")?.status).toBe("UNPUBLISHED");
  });
});

describe("eBay drain: a card or variant that left the catalog", () => {
  test("a deleted card's queued row takes its live listing down, records it ended and clears the row", async () => {
    const s = await setup();
    const { v, card, copy } = await oneCard(s);
    await drain(s);
    const offerId = ebay.offerFor(`NB2-${card}-NM`)!.offerId;
    ebay.calls = [];
    // A card a collector holds a copy of cannot be deleted, so the copy goes first.
    await s.t.run(async (ctx) => {
      await ctx.db.delete(copy.copyId as Id<"collectionCopies">);
      await ctx.db.delete(card);
    });
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);

    await drain(s);

    expect(ebay.writes().map((c) => c.path)).toEqual([`/sell/inventory/v1/offer/${offerId}/withdraw`]);
    expect((await linkOf(s, card, "NM"))?.status).toBe("ended");
    expect(await outbox(s)).toEqual([]);
  });

  test("if eBay will not end a deleted card's listing, its row stays queued for the next run and the link stays live", async () => {
    const s = await setup();
    const { v, card, copy } = await oneCard(s);
    await drain(s);
    await s.t.run(async (ctx) => {
      await ctx.db.delete(copy.copyId as Id<"collectionCopies">);
      await ctx.db.delete(card);
    });
    const [rowId] = await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);
    const real = ebay.fetch;
    vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) =>
      String(url).endsWith("/withdraw") ? Response.json({ errors: [{ errorId: 1 }] }, { status: 500 }) : real(url, init)) as typeof fetch);

    await drain(s);

    expect((await outbox(s)).map((r) => r._id)).toEqual([rowId]);
    expect((await linkOf(s, card, "NM"))?.status).toBe("live");
  });

  test("a deleted variant's queued cards have their live listings taken down", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await drain(s);
    ebay.calls = [];
    await s.t.run(async (ctx) => {
      await ctx.db.delete(v.variantId);
    });
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);

    await drain(s);

    expect(ebay.calls.filter((c) => c.path.endsWith("/withdraw"))).toHaveLength(1);
    expect((await linkOf(s, card, "NM"))?.status).toBe("ended");
  });
});

// ── NEO-415: the run's steps on the sync record, and the step's own words ──

/** A record's ledger, compact: "kind: status". */
const stepsOf = async (s: S, variantId: Id<"selectorOptions">): Promise<string[] | null> => {
  const rec = await record(s, variantId);
  return rec?.progress?.steps.map((x) => `${x.kind}: ${x.status}`) ?? null;
};

/** Answers one eBay path with `status` (an error body carrying `errorId`), every other call as the fake does. */
function failPath(suffix: string, status: number, errorId = 25001) {
  const real = ebay.fetch;
  vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
    if (new URL(String(url)).pathname.endsWith(suffix)) {
      return Response.json({ errors: [{ errorId, message: "RAW-EBAY-TEXT" }] }, { status });
    }
    return real(url, init);
  }) as typeof fetch);
}

describe("eBay drain: the run's steps (NEO-415)", () => {
  test("a first listing ticks off photos, items, offers and publish in order, one at a time", async () => {
    const s = await setup();
    const { v } = await oneCard(s);
    const seen: Array<string[] | null> = [];
    ebay.onItems = async () => {
      seen.push(await stepsOf(s, v.variantId));
    };

    await drain(s);

    // While the items went up: the compare and photos done, items working, the rest waiting.
    expect(seen).toEqual([["check: done", "photos: done", "items: working", "offers: waiting", "publish: waiting"]]);
    const rec = await record(s, v.variantId);
    expect(rec?.progress?.steps.map((x) => `${x.kind}: ${x.status}`)).toEqual([
      "check: done",
      "photos: done",
      "items: done",
      "offers: done",
      "publish: done",
    ]);
    expect(rec?.progress?.steps.every((x) => typeof x.finishedAt === "number" && x.condition === undefined)).toBe(true);
    expect(rec?.progress?.runStartedAt).toBe(rec?.lastRunAt);
  });

  test("a live card's price and quantity update goes out before a new card is published, and the ledger reads offers then publish", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }, { number: "2" }] });
    const [live, fresh] = v.cardIds;
    await addWithPhoto(s, live, { homeId: s.box, condition: "Near Mint", minPriceCents: 500 });
    await listOnEbay(s);
    await queue(s, [{ cardId: live, variantId: v.variantId }]);
    await drain(s);
    // The live card's count changes and a new card arrives, in one run.
    await addWithPhoto(s, live, { homeId: s.box, condition: "Near Mint", minPriceCents: 500, quantity: 2 }, "tokLive2");
    await addWithPhoto(s, fresh, { homeId: s.box, condition: "Near Mint", minPriceCents: 500 });
    await queue(s, [
      { cardId: live, variantId: v.variantId, seq: 2 },
      { cardId: fresh, variantId: v.variantId },
    ]);
    ebay.calls = [];

    await drain(s);

    const order = ebay.writes().map((c) => c.path);
    const update = order.indexOf("/sell/inventory/v1/bulk_update_price_quantity");
    const publish = order.findIndex((path) => path.endsWith("/publish"));
    expect(update).toBeGreaterThanOrEqual(0);
    expect(publish).toBeGreaterThan(update);
    expect(ebay.offerFor(`NB2-${live}-NM`)?.body.availableQuantity).toBe(3);
    expect(ebay.offerFor(`NB2-${fresh}-NM`)?.status).toBe("PUBLISHED");
    const steps = await stepsOf(s, v.variantId);
    expect(steps).toEqual(["check: done", "photos: done", "items: done", "offers: done", "publish: done"]);
  });

  test("only the steps the run takes: a count change is one offers step; a count at 0 is one withdraw step", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await drain(s);
    await addWithPhoto(s, card, { homeId: s.box, condition: "Near Mint", minPriceCents: 500, quantity: 2 }, "tokX");
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);
    await drain(s);
    expect(await stepsOf(s, v.variantId)).toEqual(["check: done", "offers: done"]);

    await s.t.run(async (ctx) => {
      const copies = await ctx.db.query("collectionCopies").collect();
      for (const c of copies) await ctx.db.delete(c._id);
    });
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 3 }]);
    await drain(s);
    expect(await stepsOf(s, v.variantId)).toEqual(["check: done", "withdraw: done"]);
  });

  test("nothing to send ends on the compare step alone and replaces the last run's steps", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await drain(s);
    expect(await stepsOf(s, v.variantId)).toHaveLength(5);
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);
    await drain(s);
    expect(await stepsOf(s, v.variantId)).toEqual(["check: done"]);
    const rec = await record(s, v.variantId);
    expect(rec?.status).toBe("idle");
    expect(rec?.lastError).toBeUndefined();
    expect(rec?.progress?.steps.every((x) => typeof x.finishedAt === "number")).toBe(true);
    expect(rec?.counts?.pushed).toBe(0);
  });

  test("a first run where no card is priced and none is live ends on the compare step alone", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await s.t.run(async (ctx) => {
      const copies = await ctx.db.query("collectionCopies").collect();
      for (const c of copies) await ctx.db.patch(c._id, { minPriceCents: undefined });
    });

    await drain(s);

    expect(await stepsOf(s, v.variantId)).toEqual(["check: done"]);
    expect((await record(s, v.variantId))?.problems).toEqual([expect.objectContaining({ cardId: card, reason: "noPrice" })]);
    const rec = await record(s, v.variantId);
    expect(rec?.status).toBe("idle");
    expect(rec?.lastError).toBeUndefined();
    expect(rec?.counts?.pushed).toBe(0);
    expect(ebay.writes()).toHaveLength(0);
  });

  test("NB's 25007 sentence is the one Jason set (NEO-762), and it fits the stored detail whole", () => {
    const sentence = EBAY_OBSERVED_REFUSALS.publish?.[25007] as string;
    expect(sentence).toBe(
      "No shipping service on the shipping policy this listing uses. Check your shipping policies in Profile → Credentials → eBay, then press Sync.",
    );
    // Stored at most 160 characters: a cut would drop the end of the instruction.
    expect(sentence.length).toBeLessThanOrEqual(160);
    // It no longer opens with the marketplace's name (the line reads "eBay turned this one down. Reason: ...").
    expect(sentence).not.toMatch(/^eBay/);
  });

  test("25007 is NB's sentence only on publish: refusing an item with 25007 shows eBay's own line", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    ebay.rejectItemSkus.add(`NB2-${card}-NM`);
    ebay.itemRejection = { errorId: 25007, message: "RAW-EBAY-TEXT" };

    await drain(s);

    const rec = await record(s, v.variantId);
    expect(rec?.problems).toEqual([{ cardId: card, reason: "rejected", detail: "RAW-EBAY-TEXT." }]);
    expect(JSON.stringify(rec)).not.toContain(EBAY_OBSERVED_REFUSALS.publish?.[25007] as string);
  });

  test("eBay refusing the items marks that step failed, drops the later steps, and says so in NB words", async () => {
    const s = await setup();
    const { v } = await oneCard(s);
    failPath("/bulk_create_or_replace_inventory_item", 400, 25709);

    await drain(s);

    const rec = await record(s, v.variantId);
    expect(rec?.status).toBe("error");
    expect(rec?.lastError).toBe(EBAY_STEP_SAYS.items.refused);
    expect(await stepsOf(s, v.variantId)).toEqual(["check: done", "photos: done", "items: failed"]);
    const json = JSON.stringify(rec);
    expect(withoutRandomDigits(json)).not.toContain("25709");
    expect(json).not.toContain("RAW-EBAY-TEXT");
    expect(json).not.toContain("turned that one down");
  });

  test("eBay busy on the publish names the publish step and the way forward", async () => {
    const s = await setup();
    const { v } = await oneCard(s);
    failPath("/publish", 429);

    await drain(s);

    expect((await record(s, v.variantId))?.lastError).toBe(EBAY_STEP_SAYS.publish.busy);
    expect(await stepsOf(s, v.variantId)).toEqual(["check: done", "photos: done", "items: done", "offers: done", "publish: failed"]);
  });

  test("eBay refusing the offers says which step and what to check", async () => {
    const s = await setup();
    const { v } = await oneCard(s);
    failPath("/bulk_create_offer", 400);
    await drain(s);
    expect((await record(s, v.variantId))?.lastError).toBe(EBAY_STEP_SAYS.offers.refused);
    expect(await stepsOf(s, v.variantId)).toEqual(["check: done", "photos: done", "items: done", "offers: failed"]);
  });

  test("eBay refusing the category read (before any listing step) says so in NB words and fails the compare step", async () => {
    const s = await setup();
    const { v } = await oneCard(s);
    failPath("/get_item_aspects_for_category", 400);
    await drain(s);
    expect((await record(s, v.variantId))?.lastError).toBe(EBAY_STEP_SAYS.aspects.refused);
    expect(await stepsOf(s, v.variantId)).toEqual(["check: failed"]);
  });

  test("a withdraw eBay refuses: the step finishes (the run goes on), the card shows eBay's line", async () => {
    const s = await setup();
    const { v, card, copy } = await oneCard(s);
    await drain(s);
    await s.t.run(async (ctx) => {
      await ctx.db.patch(copy.copyId as Id<"collectionCopies">, { homeId: s.inPerson });
    });
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);
    failPath("/withdraw", 400, 25013);
    await drain(s);
    const rec = await record(s, v.variantId);
    expect(rec?.problems).toEqual([expect.objectContaining({ reason: "rejected", detail: "RAW-EBAY-TEXT." })]);
    expect(withoutRandomDigits(JSON.stringify(rec))).not.toContain("25013");
    expect(await stepsOf(s, v.variantId)).toEqual(["check: done", "withdraw: done"]);
  });

  test("an unfinished-setup mark clears the last run's steps (no run happened)", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await drain(s);
    expect(await stepsOf(s, v.variantId)).toHaveLength(5);
    await s.t.run(async (ctx) => {
      const row = await ctx.db.query("ebaySellerSettings").first();
      await ctx.db.patch(row!._id, { paymentPolicyId: undefined });
    });
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);
    await drain(s);
    expect(await record(s, v.variantId)).toMatchObject({ lastError: EBAY_SETUP_INCOMPLETE_ERROR });
    expect(await stepsOf(s, v.variantId)).toBeNull();
  });
});

// ── Photo uploads eBay will not take ─────────────────────────────────────────

const MEDIA_CREATE = "/commerce/media/v1_beta/image/create_image_from_file";

/**
 * Answers the next uploads from `answers` (a status and eBay error id each;
 * `null` lets the fake take it), then the fake answers as usual. Counts every
 * upload attempt in `uploads`.
 */
function mediaAnswers(answers: Array<{ status: number; errorId: number } | null>) {
  const real = ebay.fetch;
  const seen = { uploads: 0 };
  vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
    if (new URL(String(url)).pathname === MEDIA_CREATE) {
      seen.uploads += 1;
      const next = answers.shift();
      if (next) {
        ebay.calls.push({ method: "POST", path: MEDIA_CREATE, query: new URLSearchParams(), json: undefined, auth: "" });
        return Response.json(
          { errors: [{ errorId: next.errorId, domain: "API_MEDIA", category: "APPLICATION", message: "RAW-EBAY-TEXT" }] },
          { status: next.status },
        );
      }
    }
    return real(url, init);
  }) as typeof fetch);
  return seen;
}

/** Two listed cards with photos, queued. */
async function twoCards(s: S) {
  const v = await seedVariant(s.t, { cards: [{ number: "1" }, { number: "2" }] });
  for (const cardId of v.cardIds) {
    await addWithPhoto(s, cardId, { homeId: s.box, condition: "Near Mint", minPriceCents: 500 });
  }
  await listOnEbay(s);
  await queue(s, v.cardIds.map((cardId) => ({ cardId, variantId: v.variantId })));
  return v;
}

describe("eBay drain: photo uploads eBay will not take", () => {
  test("eBay's upload failing (500, its 190000) stops the uploads, fails the photos step in NB words and keeps every card queued", async () => {
    const s = await setup();
    const v = await twoCards(s);
    const media = mediaAnswers([{ status: 500, errorId: 190000 }, { status: 500, errorId: 190000 }]);

    const report = await drain(s);

    // One upload, then no more this run: eBay is not hammered card by card.
    expect(media.uploads).toBe(1);
    expect(ebay.writes().filter((c) => c.path !== MEDIA_CREATE)).toEqual([]);
    expect(report.variants).toEqual([{ variantId: v.variantId, result: "error" }]);
    const rec = await record(s, v.variantId);
    expect(rec?.status).toBe("error");
    expect(rec?.lastError).toBe(EBAY_STEP_SAYS.photos.busy);
    expect(await stepsOf(s, v.variantId)).toEqual(["check: done", "photos: failed"]);
    const json = JSON.stringify(rec);
    expect(withoutRandomDigits(json)).not.toContain("190000");
    expect(json).not.toContain("RAW-EBAY-TEXT");
    // Not lost: both cards wait for the next run.
    expect((await outbox(s)).map((r) => r.cardId).sort()).toEqual([...v.cardIds].sort());
    expect(await links(s)).toEqual([]);
  });

  test("the next run, with eBay's upload back, lists the cards the failed run kept queued", async () => {
    const s = await setup();
    const v = await twoCards(s);
    mediaAnswers([{ status: 500, errorId: 190000 }]);
    await drain(s);

    await drain(s);

    for (const cardId of v.cardIds) {
      expect(ebay.offerFor(`NB2-${cardId}-NM`)?.status).toBe("PUBLISHED");
    }
    const rec = await record(s, v.variantId);
    expect(rec).toMatchObject({ status: "idle", counts: { listed: 2, pushed: 2, zeroed: 0, skipped: 0 } });
    expect(rec?.lastError).toBeUndefined();
    expect(await stepsOf(s, v.variantId)).toEqual(["check: done", "photos: done", "items: done", "offers: done", "publish: done"]);
    expect(await outbox(s)).toHaveLength(0);
  });

  test("an upload that fails after another landed: the first card lists, the second stays queued, the run says photos", async () => {
    const s = await setup();
    const v = await twoCards(s);
    const media = mediaAnswers([null, { status: 503, errorId: 190000 }]);

    await drain(s);

    expect(media.uploads).toBe(2);
    const published = v.cardIds.filter((cardId) => ebay.offerFor(`NB2-${cardId}-NM`)?.status === "PUBLISHED");
    expect(published).toHaveLength(1);
    const waiting = v.cardIds.filter((cardId) => !published.includes(cardId));
    expect((await outbox(s)).map((r) => r.cardId)).toEqual(waiting);
    expect(await linkOf(s, published[0], "NM")).toMatchObject({ status: "live" });
    const rec = await record(s, v.variantId);
    expect(rec?.status).toBe("error");
    expect(rec?.lastError).toBe(EBAY_STEP_SAYS.photos.busy);
    expect(rec?.conditionsPushed).toEqual(["NM"]);
    expect(await stepsOf(s, v.variantId)).toEqual(["check: done", "photos: failed", "items: done", "offers: done", "publish: done"]);
  });

  test("a picture eBay refuses (400) is that card's problem with eBay's line; the other card lists and the run is ok", async () => {
    const s = await setup();
    const v = await twoCards(s);
    const media = mediaAnswers([{ status: 400, errorId: 190203 }]);

    await drain(s);

    expect(media.uploads).toBe(2);
    const rec = await record(s, v.variantId);
    expect(rec?.status).toBe("idle");
    expect(rec?.problems).toEqual([expect.objectContaining({ reason: "rejected", detail: "RAW-EBAY-TEXT." })]);
    const refusedCard = rec?.problems[0].cardId;
    const other = v.cardIds.find((cardId) => cardId !== refusedCard);
    expect(ebay.offerFor(`NB2-${other}-NM`)?.status).toBe("PUBLISHED");
    expect(ebay.offerFor(`NB2-${refusedCard}-NM`)).toBeUndefined();
    expect(withoutRandomDigits(JSON.stringify(rec))).not.toContain("190203");
    expect(await stepsOf(s, v.variantId)).toEqual(["check: done", "photos: done", "items: done", "offers: done", "publish: done"]);
    // A refused picture is not retried every run: its row clears with the rest.
    expect(await outbox(s)).toHaveLength(0);
  });
});

describe("eBay drain: a photo NB cannot fetch", () => {
  /** One card whose copy has a front and a back photo, listed-ready and queued. */
  async function frontAndBack(s: S) {
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    const card = v.cardIds[0];
    const r = await addWithPhoto(s, card, { homeId: s.box, condition: "Near Mint", minPriceCents: 500 }, "tfront");
    await s.t.run(async (ctx) => {
      await ctx.db.insert("collectionCopyPhotos", {
        ownerId: OWNER,
        copyId: r.copyId as Id<"collectionCopies">,
        side: "back",
        token: "tback",
        contentType: "image/jpeg",
        imageBytes: 1000,
        thumbBytes: 100,
        status: "live",
        since: NOW,
      });
    });
    await listOnEbay(s);
    await queue(s, [{ cardId: card, variantId: v.variantId }]);
    return { v, card };
  }

  test.each([
    ["is not there (null)", async () => null],
    [
      "throws",
      async () => {
        throw new Error("R2 down");
      },
    ],
  ] as const)(
    "a second photo that %s uploads nothing for it, lists nothing and keeps the card queued",
    async (_name, failing) => {
      const s = await setup();
      const { v, card } = await frontAndBack(s);
      const media = mediaAnswers([]);
      const asked: string[] = [];

      await drainOwnerImpl(
        stubCtx(s.t),
        { ownerId: OWNER, platform: "ebay" },
        {
          fetchPhoto: async (key) => {
            asked.push(key);
            return key.includes("tback") ? await failing() : new ArrayBuffer(8);
          },
          pause: (ms) => pause(ms),
        },
      );

      // The front went up; the back was asked for once and never uploaded.
      expect(asked).toEqual(["copy-photos/tfront/image.jpg", "copy-photos/tback/image.jpg"]);
      expect(media.uploads).toBe(1);
      expect(ebay.items.has(`NB2-${card}-NM`)).toBe(false);
      expect(ebay.writes().filter((c) => c.path !== MEDIA_CREATE)).toEqual([]);
      expect(await linkOf(s, card, "NM")).toBeNull();
      // Not lost: the card waits for the next run, and no problem is put on it.
      expect((await outbox(s)).map((r) => r.cardId)).toEqual([card]);
      expect((await record(s, v.variantId))?.problems).toEqual([]);
    },
  );
});

describe("eBay drain: the sandbox has no picture upload", () => {
  // eBay's Media API reference, Input on createImageFromFile and
  // createImageFromUrl: "This method is not supported in Sandbox environment."
  // Yet the sandbox refuses an item with no picture (errorId 25717), so each
  // item carries NB's fixed sandbox test picture instead.

  test("on the sandbox nothing is uploaded: no photos step, items carry NB's test picture, nothing is stored as one", async () => {
    vi.stubEnv("EBAY_ENVIRONMENT", "sandbox");
    const s = await setup();
    const { v, card } = await oneCard(s, 500);
    const media = mediaAnswers([]);

    const report = await drain(s);

    expect(report).toMatchObject({ claimed: true, stoppedFor: "done" });
    expect(media.uploads).toBe(0);
    expect(ebay.to(MEDIA_CREATE)).toHaveLength(0);
    expect(photoFetches).toEqual([]);
    const sku = `NB2-${card}-NM`;
    expect(ebay.items.get(sku)?.product.imageUrls).toEqual([EBAY_SANDBOX_TEST_PICTURE_URL]);
    expect(ebay.offerFor(sku)?.status).toBe("PUBLISHED");
    const link = await linkOf(s, card, "NM");
    expect(link).toMatchObject({ sku, status: "live" });
    expect(link?.images ?? []).toEqual([]);
    expect(await stepsOf(s, v.variantId)).toEqual(["check: done", "items: done", "offers: done", "publish: done"]);
    expect(await record(s, v.variantId)).toMatchObject({ status: "idle", counts: { listed: 1, pushed: 1, zeroed: 0, skipped: 0 } });
    expect(await outbox(s)).toHaveLength(0);
  });

  test("on the sandbox a card whose copy has no photo is still held back noPhoto; the card with one lists", async () => {
    vi.stubEnv("EBAY_ENVIRONMENT", "sandbox");
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }, { number: "2" }] });
    const [noPhoto, ok] = v.cardIds;
    await add(s, noPhoto, { homeId: s.box, condition: "Near Mint", minPriceCents: 500 });
    await addWithPhoto(s, ok, { homeId: s.box, condition: "Near Mint", minPriceCents: 500 });
    await listOnEbay(s);
    await queue(s, v.cardIds.map((cardId) => ({ cardId, variantId: v.variantId })));

    await drain(s);

    const rec = await record(s, v.variantId);
    expect(rec?.problems).toEqual([expect.objectContaining({ cardId: noPhoto, reason: "noPhoto" })]);
    expect([...ebay.items.keys()]).toEqual([`NB2-${ok}-NM`]);
    expect(ebay.items.get(`NB2-${ok}-NM`)?.product.imageUrls).toEqual([EBAY_SANDBOX_TEST_PICTURE_URL]);
    expect(ebay.to(MEDIA_CREATE)).toHaveLength(0);
  });

  test("on the sandbox a second run with nothing changed sends no write (the test picture never moves the fingerprint)", async () => {
    vi.stubEnv("EBAY_ENVIRONMENT", "sandbox");
    const s = await setup();
    const { v, card } = await oneCard(s);
    await drain(s);
    ebay.calls = [];
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);

    await drain(s);

    expect(ebay.writes()).toEqual([]);
    expect(await record(s, v.variantId)).toMatchObject({ status: "idle", counts: { listed: 1, pushed: 0, zeroed: 0 } });
    expect(await outbox(s)).toHaveLength(0);
  });

  test("on the sandbox a changed photo still resends the item, with the same test picture and no upload", async () => {
    vi.stubEnv("EBAY_ENVIRONMENT", "sandbox");
    const s = await setup();
    const { v, card } = await oneCard(s);
    await drain(s);
    ebay.calls = [];
    await s.t.run(async (ctx) => {
      const photo = (await ctx.db.query("collectionCopyPhotos").collect())[0];
      await ctx.db.patch(photo._id, { token: "tokRetaken" });
    });
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);

    await drain(s);

    expect(ebay.to("/sell/inventory/v1/bulk_create_or_replace_inventory_item")).toHaveLength(1);
    expect(ebay.to(MEDIA_CREATE)).toHaveLength(0);
    expect(ebay.items.get(`NB2-${card}-NM`)?.product.imageUrls).toEqual([EBAY_SANDBOX_TEST_PICTURE_URL]);
  });

  test("on production the same card's photo is uploaded and its picture sent and stored", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s, 500);

    await drain(s);

    expect(ebay.to(MEDIA_CREATE)).toHaveLength(1);
    expect(photoFetches).toHaveLength(1);
    const sku = `NB2-${card}-NM`;
    expect(ebay.items.get(sku)?.product.imageUrls).toEqual(["https://i.ebayimg.com/m1.jpg"]);
    expect((await linkOf(s, card, "NM"))?.images).toEqual([
      expect.objectContaining({ url: "https://i.ebayimg.com/m1.jpg" }),
    ]);
    expect(await stepsOf(s, v.variantId)).toEqual(["check: done", "photos: done", "items: done", "offers: done", "publish: done"]);
  });

  test("NEO-481: on production a live card's edited photo (a new token) is uploaded again and its item resent with it", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s, 500);
    await drain(s);
    const sku = `NB2-${card}-NM`;
    expect(ebay.items.get(sku)?.product.imageUrls).toEqual(["https://i.ebayimg.com/m1.jpg"]);
    ebay.calls = [];
    photoFetches = [];
    // A rotate or crop commits the copy's photo under a new token; the queue
    // row carries refreshPhotos, which eBay does not need: the token is enough.
    await s.t.run(async (ctx) => {
      const photo = (await ctx.db.query("collectionCopyPhotos").collect())[0];
      await ctx.db.patch(photo._id, { token: "tokEdited" });
    });
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);
    await s.t.run(async (ctx) => {
      const row = (await ctx.db.query("listingOutbox").collect())[0];
      await ctx.db.patch(row._id, { refreshPhotos: true });
    });

    await drain(s);

    expect(photoFetches).toEqual(["copy-photos/tokEdited/image.jpg"]);
    expect(ebay.to(MEDIA_CREATE)).toHaveLength(1);
    expect(ebay.to("/sell/inventory/v1/bulk_create_or_replace_inventory_item")).toHaveLength(1);
    expect(ebay.items.get(sku)?.product.imageUrls).toEqual(["https://i.ebayimg.com/m2.jpg"]);
    expect((await linkOf(s, card, "NM"))?.images).toEqual([
      expect.objectContaining({ url: "https://i.ebayimg.com/m2.jpg", photoToken: "copy-photos/tokEdited/image.jpg" }),
    ]);
    expect(await outbox(s)).toEqual([]);
  });
});

describe("inPool", () => {
  test("runs every item with at most `limit` in flight, starting them in order", async () => {
    let inFlight = 0;
    let most = 0;
    const started: number[] = [];
    await inPool(
      Array.from({ length: 7 }, (_, i) => i),
      3,
      async (i) => {
        started.push(i);
        inFlight += 1;
        most = Math.max(most, inFlight);
        await new Promise((r) => setTimeout(r, 1));
        inFlight -= 1;
      },
    );
    expect(started).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(most).toBe(3);
  });

  test("starts nothing once halted; an empty list or a zero limit is fine", async () => {
    const started: number[] = [];
    let halt = false;
    await inPool(
      [0, 1, 2, 3, 4],
      2,
      async (i) => {
        started.push(i);
        if (i === 1) halt = true;
      },
      () => halt,
    );
    expect(started).toEqual([0, 1]);
    await inPool([], 10, async () => {
      throw new Error("never");
    });
    const one: number[] = [];
    await inPool([9], 0, async (i) => void one.push(i));
    expect(one).toEqual([9]);
  });
});

// ── NEO-801: a draft offer eBay will not update (25604) is deleted and made again ──

describe("eBay drain: a stuck draft offer is recreated (NEO-801)", () => {
  const STUCK = 25604;

  /** A card whose first publish eBay refused: a draft link on offer O1. Returns with a clean fake, queued again. */
  async function draftCard(s: S, priceCents = 500) {
    const { v, card, copy } = await oneCard(s, priceCents);
    publishAnswers(() => 400);
    await drain(s);
    vi.stubGlobal("fetch", ebay.fetch);
    const link = await linkOf(s, card, "NM");
    expect(link).toMatchObject({ status: "draft" });
    expect(link?.offerId).toBeTypeOf("string");
    ebay.calls = [];
    let seq = 2;
    const again = async () => {
      await queue(s, [{ cardId: card, variantId: v.variantId, seq: seq++ }]);
    };
    await again();
    return { v, card, copy, oldOffer: link!.offerId as string, sku: `NB2-${card}-NM`, again };
  }
  const sentLines = () => ebay.writes().map((c) => `${c.method} ${c.path}`);

  test("a draft refused 25604 is deleted once, made again, published, and the link goes live on the NEW offer id", async () => {
    const s = await setup();
    const { v, card, oldOffer, sku } = await draftCard(s);
    ebay.updateRefusal = STUCK;

    await drain(s);

    expect(ebay.deletes().map((c) => c.path)).toEqual([`/sell/inventory/v1/offer/${oldOffer}`]);
    const offer = ebay.offerFor(sku)!;
    expect(offer.offerId).not.toBe(oldOffer);
    expect(offer.status).toBe("PUBLISHED");
    expect(ebay.publishes().map((c) => c.path)).toEqual([`/sell/inventory/v1/offer/${offer.offerId}/publish`]);
    expect(ebay.to("/sell/inventory/v1/bulk_create_offer")).toHaveLength(1);
    expect(await linkOf(s, card, "NM")).toMatchObject({ status: "live", offerId: offer.offerId, listingId: offer.listingId });
    const rec = await record(s, v.variantId);
    expect(rec?.problems ?? []).toEqual([]);
    expect(rec?.counts).toMatchObject({ listed: 1 });
    // The offer is read right before the delete.
    expect(
      ebay.calls
        .filter((c) => c.path.startsWith("/sell/inventory/v1/offer") && !c.path.endsWith("/publish"))
        .map((c) => `${c.method} ${c.path}`.replace(/O\d+/g, "O")),
    ).toEqual(["PUT /sell/inventory/v1/offer/O", "GET /sell/inventory/v1/offer", "DELETE /sell/inventory/v1/offer/O"]);
    // The order: update refused, delete, create, publish.
    expect(sentLines().map((l) => l.replace(/O\d+/g, "O"))).toEqual([
      "POST /sell/inventory/v1/bulk_create_or_replace_inventory_item",
      "PUT /sell/inventory/v1/offer/O",
      "DELETE /sell/inventory/v1/offer/O",
      "POST /sell/inventory/v1/bulk_create_offer",
      "POST /sell/inventory/v1/offer/O/publish",
    ]);
  });

  test("the fresh offer is built from the card's current values", async () => {
    const s = await setup();
    const { card, copy, sku, again } = await draftCard(s);
    await s.t.run(async (ctx) => {
      await ctx.db.patch(copy.copyId as Id<"collectionCopies">, { minPriceCents: 777 });
    });
    await again();
    ebay.updateRefusal = STUCK;

    await drain(s);

    expect(ebay.offerFor(sku)?.body.pricingSummary.price.value).toBe("7.77");
    expect((await linkOf(s, card, "NM"))?.pushed?.priceCents).toBe(777);
  });

  test("a live link refused 25604 is rejected as before: no DELETE, the offer and link stay", async () => {
    const s = await setup();
    const { v, card, copy } = await oneCard(s, 1999);
    await drain(s);
    const before = await linkOf(s, card, "NM");
    expect(before).toMatchObject({ status: "live" });
    // Crossing $20 swaps the shipping policy: a live listing takes the offer-replace path.
    await s.t.run(async (ctx) => {
      await ctx.db.patch(copy.copyId as Id<"collectionCopies">, { minPriceCents: 2000 });
    });
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);
    ebay.calls = [];
    ebay.updateRefusal = STUCK;

    await drain(s);

    expect(ebay.deletes()).toEqual([]);
    expect(ebay.to("/sell/inventory/v1/bulk_create_offer")).toEqual([]);
    expect(await linkOf(s, card, "NM")).toMatchObject({ status: "live", offerId: before!.offerId, listingId: before!.listingId });
    expect((await record(s, v.variantId))?.problems).toEqual([
      expect.objectContaining({ cardId: card, reason: "rejected", detail: "RAW-EBAY-TEXT." }),
    ]);
  });

  test("an ended link refused 25604 gets no DELETE", async () => {
    const s = await setup();
    const { v, card, copy } = await oneCard(s);
    await drain(s);
    const offerId = (await linkOf(s, card, "NM"))!.offerId;
    await s.t.run(async (ctx) => {
      await ctx.db.delete(copy.copyId as Id<"collectionCopies">);
    });
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 2 }]);
    await drain(s);
    expect(await linkOf(s, card, "NM")).toMatchObject({ status: "ended", offerId });
    await addWithPhoto(s, card, { homeId: s.box, condition: "Near Mint", minPriceCents: 500 }, "tokBack");
    await queue(s, [{ cardId: card, variantId: v.variantId, seq: 3 }]);
    ebay.calls = [];
    ebay.updateRefusal = STUCK;

    await drain(s);

    expect(ebay.deletes()).toEqual([]);
    expect(ebay.to("/sell/inventory/v1/bulk_create_offer")).toEqual([]);
    expect(await linkOf(s, card, "NM")).toMatchObject({ status: "ended", offerId });
    expect((await record(s, v.variantId))?.problems).toEqual([expect.objectContaining({ cardId: card, reason: "rejected" })]);
  });

  test("a draft refused for another reason (25709) gets no DELETE and shows eBay's text", async () => {
    const s = await setup();
    const { v, card, oldOffer } = await draftCard(s);
    ebay.updateRefusal = 25709;

    await drain(s);

    expect(ebay.deletes()).toEqual([]);
    expect(await linkOf(s, card, "NM")).toMatchObject({ status: "draft", offerId: oldOffer });
    expect((await record(s, v.variantId))?.problems).toEqual([
      expect.objectContaining({ cardId: card, reason: "rejected", detail: "RAW-EBAY-TEXT." }),
    ]);
  });

  test("a draft link whose offer eBay holds as PUBLISHED with a listing id, refused 25604, gets no DELETE and the card is rejected", async () => {
    const s = await setup();
    const { v, card, oldOffer, sku } = await draftCard(s);
    const held = ebay.offers.get(oldOffer)!;
    held.status = "PUBLISHED";
    held.listingId = "L-LIVE";
    ebay.updateRefusal = STUCK;

    await drain(s);

    expect(ebay.deletes()).toEqual([]);
    expect(ebay.to("/sell/inventory/v1/bulk_create_offer")).toEqual([]);
    expect(ebay.publishes()).toEqual([]);
    expect(ebay.offerFor(sku)?.offerId).toBe(oldOffer);
    expect(await linkOf(s, card, "NM")).toMatchObject({ status: "draft", offerId: oldOffer });
    expect((await record(s, v.variantId))?.problems).toEqual([
      expect.objectContaining({ cardId: card, reason: "rejected", detail: "RAW-EBAY-TEXT." }),
    ]);
  });

  test("an offer eBay holds with no status gets no DELETE and the card is rejected", async () => {
    const s = await setup();
    const { v, card, oldOffer, sku } = await draftCard(s);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (ebay.offers.get(oldOffer) as any).status = undefined;
    ebay.updateRefusal = STUCK;

    await drain(s);

    expect(ebay.deletes()).toEqual([]);
    expect(ebay.to("/sell/inventory/v1/bulk_create_offer")).toEqual([]);
    expect(ebay.offerFor(sku)?.offerId).toBe(oldOffer);
    expect(await linkOf(s, card, "NM")).toMatchObject({ status: "draft", offerId: oldOffer });
    expect((await record(s, v.variantId))?.problems).toEqual([
      expect.objectContaining({ cardId: card, reason: "rejected", detail: "RAW-EBAY-TEXT." }),
    ]);
  });

  test("an offer read that fails gives no DELETE and rejects the card with the update's refusal", async () => {
    const s = await setup();
    const { v, card, oldOffer, sku } = await draftCard(s);
    ebay.updateRefusal = STUCK;
    ebay.offerReadStatus = 400;

    await drain(s);

    expect(ebay.deletes()).toEqual([]);
    expect(ebay.to("/sell/inventory/v1/bulk_create_offer")).toEqual([]);
    expect(ebay.offerFor(sku)?.offerId).toBe(oldOffer);
    expect(await linkOf(s, card, "NM")).toMatchObject({ status: "draft", offerId: oldOffer });
    expect((await record(s, v.variantId))?.problems).toEqual([
      expect.objectContaining({ cardId: card, reason: "rejected", detail: "RAW-EBAY-TEXT." }),
    ]);
  });

  test("an offer eBay no longer holds for the SKU (the read finds none) gives no DELETE", async () => {
    const s = await setup();
    const { card, oldOffer, sku } = await draftCard(s);
    ebay.offers.get(oldOffer)!.sku = "OTHER-SKU";
    ebay.updateRefusal = STUCK;

    await drain(s);

    expect(ebay.deletes()).toEqual([]);
    expect(ebay.offerFor(sku)).toBeUndefined();
    expect(await linkOf(s, card, "NM")).toMatchObject({ status: "draft", offerId: oldOffer });
  });

  test("a delete eBay refuses (400) rejects the card with the delete's text, makes no new offer, and keeps the old offer id", async () => {
    const s = await setup();
    const { v, card, oldOffer, sku } = await draftCard(s);
    ebay.updateRefusal = STUCK;
    ebay.deleteStatus = 400;

    await drain(s);

    expect(ebay.deletes()).toHaveLength(1);
    expect(ebay.to("/sell/inventory/v1/bulk_create_offer")).toEqual([]);
    expect(ebay.publishes()).toEqual([]);
    expect(ebay.offerFor(sku)?.offerId).toBe(oldOffer);
    expect(await linkOf(s, card, "NM")).toMatchObject({ status: "draft", offerId: oldOffer });
    expect((await record(s, v.variantId))?.problems).toEqual([
      expect.objectContaining({ cardId: card, reason: "rejected", detail: "RAW-DELETE-TEXT." }),
    ]);
  });

  test("a delete eBay answers 404 (the offer is already gone) still recreates", async () => {
    const s = await setup();
    const { card, oldOffer, sku } = await draftCard(s);
    ebay.updateRefusal = STUCK;
    ebay.deleteStatus = 404;

    await drain(s);

    const offer = ebay.offerFor(sku)!;
    expect(offer.offerId).not.toBe(oldOffer);
    expect(offer.status).toBe("PUBLISHED");
    expect(await linkOf(s, card, "NM")).toMatchObject({ status: "live", offerId: offer.offerId });
  });

  test("a fresh offer eBay refuses shows eBay's own text; the link is a draft with the offer id cleared; the next run creates without a DELETE", async () => {
    const s = await setup();
    const { v, card, sku, again } = await draftCard(s);
    ebay.updateRefusal = STUCK;
    ebay.createRefusal = 25709;

    await drain(s);

    expect(ebay.deletes()).toHaveLength(1);
    expect(ebay.publishes()).toEqual([]);
    const link = await linkOf(s, card, "NM");
    expect(link).toMatchObject({ status: "draft" });
    expect(link?.offerId).toBeUndefined();
    expect((await record(s, v.variantId))?.problems).toEqual([
      expect.objectContaining({ cardId: card, reason: "rejected", detail: "RAW-EBAY-TEXT." }),
    ]);

    ebay.createRefusal = null;
    ebay.updateRefusal = null;
    ebay.calls = [];
    await again();
    await drain(s);

    expect(ebay.deletes()).toEqual([]);
    expect(ebay.offerFor(sku)?.status).toBe("PUBLISHED");
    expect(await linkOf(s, card, "NM")).toMatchObject({ status: "live", offerId: ebay.offerFor(sku)?.offerId });
  });

  test("a fresh offer whose publish eBay refuses leaves the link a draft on the NEW offer id with eBay's text", async () => {
    const s = await setup();
    const { v, card, oldOffer, sku } = await draftCard(s);
    ebay.updateRefusal = STUCK;
    publishAnswers(() => 400);

    await drain(s);

    expect(ebay.deletes()).toHaveLength(1);
    const offer = ebay.offerFor(sku)!;
    expect(offer.offerId).not.toBe(oldOffer);
    expect(offer.status).toBe("UNPUBLISHED");
    expect(await linkOf(s, card, "NM")).toMatchObject({ status: "draft", offerId: offer.offerId });
    expect((await record(s, v.variantId))?.problems).toEqual([
      expect.objectContaining({ cardId: card, reason: "rejected", detail: "RAW-EBAY-TEXT." }),
    ]);
  });

  test("a delete that stops the run (eBay signs NeonBinder out, 401) stops it and keeps the old offer id on the link", async () => {
    const s = await setup();
    const { v, card, oldOffer } = await draftCard(s);
    ebay.updateRefusal = STUCK;
    ebay.deleteStatus = 401; // still 401 after the token refresh: eBay signed NeonBinder out

    await drain(s);

    // The 401 is retried once after a token refresh, the same DELETE; then the run stops.
    expect(new Set(ebay.deletes().map((c) => c.path)).size).toBe(1);
    expect(ebay.deletes().length).toBeLessThanOrEqual(2);
    expect(ebay.to("/sell/inventory/v1/bulk_create_offer")).toEqual([]);
    expect(await linkOf(s, card, "NM")).toMatchObject({ status: "draft", offerId: oldOffer });
    expect((await record(s, v.variantId))?.status).toBe("error");
    expect((await record(s, v.variantId))?.lastError).toBeTypeOf("string");
  });

  test.each([
    [400, true],
    [500, false],
  ])("a 25604 delete answered %i: the offer id is kept only on a clear refusal", async (status, kept) => {
    const s = await setup();
    const { card, oldOffer } = await draftCard(s);
    ebay.updateRefusal = STUCK;
    ebay.deleteStatus = status;

    await drain(s);

    expect((await linkOf(s, card, "NM"))?.offerId).toBe(kept ? oldOffer : undefined);
  });

  test("the link's offer id changed under the run: no delete, the card rejected and still queued", async () => {
    const s = await setup();
    const { v, card } = await draftCard(s);
    ebay.updateRefusal = STUCK;
    offerReads(async () => {
      const link = (await linkOf(s, card, "NM"))!;
      await s.t.run(async (ctx) => await ctx.db.patch(link._id, { offerId: "CHANGED" }));
      return null;
    });

    await drain(s);

    expect(ebay.deletes()).toEqual([]);
    expect(await linkOf(s, card, "NM")).toMatchObject({ offerId: "CHANGED" });
    expect((await record(s, v.variantId))?.problems).toEqual([expect.objectContaining({ cardId: card, reason: "rejected" })]);
    expect(await outbox(s)).toHaveLength(1);
  });

  test("once per card per run: a persistent 25604 deletes each card's offer once, and the run does not loop", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }, { number: "2" }] });
    for (const cardId of v.cardIds) await addWithPhoto(s, cardId, { homeId: s.box, condition: "Near Mint", minPriceCents: 500 });
    await listOnEbay(s);
    const rows = v.cardIds.map((cardId) => ({ cardId, variantId: v.variantId }));
    await queue(s, rows);
    publishAnswers(() => 400);
    await drain(s);
    vi.stubGlobal("fetch", ebay.fetch);
    ebay.calls = [];
    await queue(s, rows.map((r) => ({ ...r, seq: 2 })));
    ebay.updateRefusal = STUCK;
    // The fresh offers' publish is refused too, so each card ends a draft on its new offer.
    publishAnswers(() => 400);

    await drain(s);

    expect(ebay.deletes()).toHaveLength(2);
    expect(new Set(ebay.deletes().map((c) => c.path)).size).toBe(2);
    expect(ebay.calls.filter((c) => c.method === "PUT")).toHaveLength(2);
    expect(ebay.to("/sell/inventory/v1/bulk_create_offer")).toHaveLength(2);
  });
});

// NEO-973 — the photos stay with the binder line when copies move to a box, so
// the boxed ones use them. Take the photo off and the listing is held; remove
// the line and the boxed copy takes its photos.
describe("eBay drain: boxed copies use a binder copy's photos (NEO-973)", () => {
  test("3 with photos in a binder, 2 moved to a box: lists 2 with those photos; without the binder photo, held and withdrawn", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    const card = v.cardIds[0];
    const binder = (await s.me.mutation(api.collectionContainers.create, { kind: "binder", name: "PC" })).containerId;
    const stack = await addWithPhoto(s, card, { homeId: binder, condition: "Near Mint", minPriceCents: 500, quantity: 3 }, "tbinder");
    await listOnEbay(s);
    await addedWithPrice(s.t, OWNER, [card], () =>
      s.me.mutation(api.collection.moveCopy, { copyId: stack.copyId as Id<"collectionCopies">, toHomeId: s.box, quantity: 2 }),
    );

    await drain(s);

    expect((await record(s, v.variantId))?.problems).toEqual([]);
    expect(photoFetches).toEqual(["copy-photos/tbinder/image.jpg"]);
    expect(ebay.offerFor(`NB2-${card}-NM`)?.status).toBe("PUBLISHED");
    expect(await linkOf(s, card, "NM")).toMatchObject({ status: "live", pushed: { quantity: 2 } });

    ebay.calls = [];
    // NEO-973: that photo was the listing's last, so the removal is confirmed.
    await s.me.mutation(api.copyPhotos.remove, {
      copyId: stack.copyId as Id<"collectionCopies">,
      side: "front",
      takeDown: ["ebay"],
    });
    expect(await outbox(s)).toHaveLength(1);

    await drain(s);

    expect(ebay.writes().map((c) => c.path)).toEqual([expect.stringMatching(/\/withdraw$/)]);
    expect((await linkOf(s, card, "NM"))?.status).toBe("ended");
    expect((await record(s, v.variantId))?.problems).toEqual([expect.objectContaining({ cardId: card, reason: "noPhoto" })]);
  });

  // Jason: one serial numbered photo is never used for a different listing.
  test("a serial-numbered binder copy lends nothing: the boxed copy is held for a photo", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    const card = v.cardIds[0];
    const binder = (await s.me.mutation(api.collectionContainers.create, { kind: "binder", name: "PC" })).containerId;
    await addWithPhoto(s, card, { homeId: binder, condition: "Near Mint", serialNumber: "12/99" }, "tserial");
    await add(s, card, { homeId: s.box, condition: "Near Mint", minPriceCents: 500 });
    await listOnEbay(s);
    await queue(s, [{ cardId: card, variantId: v.variantId }]);

    await drain(s);

    expect(photoFetches).toEqual([]);
    expect(ebay.writes()).toEqual([]);
    expect((await record(s, v.variantId))?.problems).toEqual([expect.objectContaining({ cardId: card, reason: "noPhoto" })]);
  });

  test("the binder line removed: the box takes its photos, so the listing stays live and no photo is sent again", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    const card = v.cardIds[0];
    const binder = (await s.me.mutation(api.collectionContainers.create, { kind: "binder", name: "PC" })).containerId;
    const stack = await addWithPhoto(s, card, { homeId: binder, condition: "Near Mint", minPriceCents: 500, quantity: 3 }, "tbinder");
    await listOnEbay(s);
    await addedWithPrice(s.t, OWNER, [card], () =>
      s.me.mutation(api.collection.moveCopy, { copyId: stack.copyId as Id<"collectionCopies">, toHomeId: s.box, quantity: 2 }),
    );

    await drain(s);

    expect((await record(s, v.variantId))?.problems).toEqual([]);
    expect(photoFetches).toEqual(["copy-photos/tbinder/image.jpg"]);
    expect(ebay.offerFor(`NB2-${card}-NM`)?.status).toBe("PUBLISHED");
    expect(await linkOf(s, card, "NM")).toMatchObject({ status: "live", pushed: { quantity: 2 } });

    ebay.calls = [];
    photoFetches = [];
    await s.me.mutation(api.collection.removeCopy, { copyId: stack.copyId as Id<"collectionCopies"> });
    expect(await outbox(s)).toHaveLength(1);

    await drain(s);

    expect(photoFetches).toEqual([]);
    expect((await linkOf(s, card, "NM"))?.status).toBe("live");
    expect((await record(s, v.variantId))?.problems).toEqual([]);
  });
});

// NEO-973 — Jason: "yes take it down if nobody is there to confirm". A live
// listing whose card NB can no longer list at all (no price, no copy with a
// photo) is withdrawn; every other hold keeps it.
describe("eBay drain: a card NB can no longer list is taken down (NEO-973)", () => {
  /** A live listing, its calls forgotten. */
  async function live() {
    const s = await setup();
    const one = await oneCard(s);
    await drain(s);
    const link = (await linkOf(s, one.card, "NM"))!;
    ebay.calls = [];
    return { s, ...one, copyId: one.copy.copyId as Id<"collectionCopies">, offerId: link.offerId!, listingId: link.listingId! };
  }
  type L = Awaited<ReturnType<typeof live>>;
  const requeue = (l: L, seq: number) => queue(l.s, [{ cardId: l.card, variantId: l.v.variantId, seq }]);
  const withdraws = () => ebay.calls.filter((c) => c.path.endsWith("/withdraw"));

  const losePrice = (l: L) => l.s.t.run((ctx) => ctx.db.patch(l.copyId, { minPriceCents: undefined }));
  const addPrice = (l: L) => l.s.t.run((ctx) => ctx.db.patch(l.copyId, { minPriceCents: 500 }));
  const losePhoto = (l: L) =>
    l.s.t.run(async (ctx) => {
      for (const p of await ctx.db.query("collectionCopyPhotos").collect()) await ctx.db.delete(p._id);
      await ctx.db.patch(l.copyId, { hasPhotos: undefined });
    });
  const addPhoto = (l: L, token = "tokNew") =>
    l.s.t.run(async (ctx) => {
      await ctx.db.patch(l.copyId, { hasPhotos: true });
      await ctx.db.insert("collectionCopyPhotos", {
        ownerId: OWNER,
        copyId: l.copyId,
        side: "front",
        token,
        contentType: "image/jpeg",
        imageBytes: 1000,
        thumbBytes: 100,
        status: "live",
        since: NOW,
      });
    });

  test.each([
    ["noPrice", losePrice, addPrice],
    ["noPhoto", losePhoto, addPhoto],
  ] as const)(
    "%s: withdrawn once, the status still says why, and it lists again under a new number once fixed",
    async (reason, lose, fix) => {
      const l = await live();
      await lose(l);
      await requeue(l, 2);

      await drain(l.s);

      expect(ebay.writes().map((c) => c.path)).toEqual([`/sell/inventory/v1/offer/${l.offerId}/withdraw`]);
      expect(await linkOf(l.s, l.card, "NM")).toMatchObject({ status: "ended", offerId: l.offerId, pushed: { quantity: 0 } });
      expect(await record(l.s, l.v.variantId)).toMatchObject({ counts: { listed: 0, zeroed: 1, skipped: 1 } });
      expect((await record(l.s, l.v.variantId))?.problems).toEqual([{ cardId: l.card, reason }]);

      // A second pass, queued or a full read, withdraws nothing and still says why.
      ebay.calls = [];
      await requeue(l, 3);
      await drain(l.s);
      await drain(l.s, { fullVariantIds: [l.v.variantId] });
      expect(ebay.writes()).toEqual([]);
      expect((await record(l.s, l.v.variantId))?.problems).toEqual([{ cardId: l.card, reason }]);

      await fix(l);
      await requeue(l, 4);
      await drain(l.s);

      const link = await linkOf(l.s, l.card, "NM");
      expect(link).toMatchObject({ status: "live", offerId: l.offerId, previousListingIds: [l.listingId] });
      expect(link?.listingId).not.toBe(l.listingId);
      expect((await record(l.s, l.v.variantId))?.problems).toEqual([]);
    },
  );

  test("the unattended case: a sale takes the only priced copy, and the listing comes down", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    const card = v.cardIds[0];
    const details = { homeId: s.box, condition: "Near Mint" };
    await addWithPhoto(s, card, { ...details, minPriceCents: 500, acquiredOn: "2020-01-01" });
    const unpriced = await add(s, card, { ...details, minPriceCents: 500, acquiredOn: "2021-01-01" });
    await s.t.run((ctx) => ctx.db.patch(unpriced.copyId as Id<"collectionCopies">, { minPriceCents: undefined }));
    await listOnEbay(s);
    await queue(s, [{ cardId: card, variantId: v.variantId }]);
    await drain(s);
    const link = (await linkOf(s, card, "NM"))!;
    expect(link).toMatchObject({ status: "live", pushed: { quantity: 2 } });
    ebay.calls = [];

    const recorded = await s.t.mutation(internal.listingSales.recordOrder, {
      ownerId: OWNER,
      platform: "ebay",
      order: {
        orderId: "order-1",
        orderNo: "order-1",
        orderDate: NOW + 1000,
        status: "NOT_STARTED",
        totals: {},
        items: [
          { platformCardId: link.listingId!, condition: "NM", quantity: 1, priceCents: 500, sellerSku: link.sku, graded: false },
        ],
      },
    });
    await s.t.mutation(internal.listingSales.applySaleItems, {
      ownerId: OWNER,
      saleId: recorded.saleId!,
      indexes: recorded.toApply,
    });
    await drain(s);

    expect(withdraws()).toHaveLength(1);
    expect(await linkOf(s, card, "NM")).toMatchObject({ status: "ended" });
    expect((await record(s, v.variantId))?.problems).toEqual([{ cardId: card, reason: "noPrice" }]);
  });

  test.each([
    ["the photo row is gone though the copy says it has one", async (l: L) => {
      await l.s.t.run(async (ctx) => {
        for (const p of await ctx.db.query("collectionCopyPhotos").collect()) await ctx.db.delete(p._id);
      });
    }, "noPhoto"],
    ["the photo is too large to send", async (l: L) => {
      await l.s.t.run(async (ctx) => {
        for (const p of await ctx.db.query("collectionCopyPhotos").collect()) {
          await ctx.db.patch(p._id, { imageBytes: 100_000_000 });
        }
      });
    }, "noPhoto"],
    ["eBay wants an aspect NB cannot fill", async () => {
      ebay.required = ["Sport", "Team"];
    }, "missingAspect"],
    ["the title is too long", async (l: L) => {
      await l.s.t.run((ctx) => ctx.db.patch(l.card, { listingTitle: "t".repeat(81) }));
    }, "titleTooLong"],
  ] as const)("never withdrawn: %s", async (_why, arrange, reason) => {
    const l = await live();
    await arrange(l);
    await requeue(l, 2);

    await drain(l.s);

    expect(withdraws()).toEqual([]);
    expect((await linkOf(l.s, l.card, "NM"))?.status).toBe("live");
    expect((await record(l.s, l.v.variantId))?.problems).toEqual([expect.objectContaining({ cardId: l.card, reason })]);
  });

  test("never withdrawn: a changed photo NB cannot fetch this run", async () => {
    const l = await live();
    await losePhoto(l);
    await addPhoto(l, "tokUnfetchable");
    await requeue(l, 2);

    await drainOwnerImpl(stubCtx(l.s.t), { ownerId: OWNER, platform: "ebay" }, { fetchPhoto: async () => null, pause });

    expect(withdraws()).toEqual([]);
    expect((await linkOf(l.s, l.card, "NM"))?.status).toBe("live");
  });

  test.each([
    ["eBay is paused", async () => {
      vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "ebay");
    }],
    ["there is no sign-in", async () => {
      creds.token = null;
    }],
    ["the eBay settings are not complete", async (l: L) => {
      await l.s.t.run(async (ctx) => {
        for (const row of await ctx.db.query("ebaySellerSettings").collect()) await ctx.db.delete(row._id);
      });
    }],
  ] as const)("never withdrawn while %s: the listing and the queued row wait", async (_why, arrange) => {
    const l = await live();
    await losePrice(l);
    await arrange(l);
    await requeue(l, 2);

    await drain(l.s);

    expect(withdraws()).toEqual([]);
    expect((await linkOf(l.s, l.card, "NM"))?.status).toBe("live");
    expect(await outbox(l.s)).toHaveLength(1);
  });

  /** Drains, running `change` once at the run's first "still held?" ask: after the plan, before the withdraw. */
  async function drainWith(l: Pick<L, "s">, change: () => Promise<unknown>) {
    const base = stubCtx(l.s.t);
    let ran = false;
    const ctx: DrainCtx = {
      ...base,
      runQuery: (async (ref: never, args: never) => {
        if (!ran && getFunctionName(ref) === getFunctionName(internal.listingDrain.drainHeld)) {
          ran = true;
          await change();
        }
        return await (base.runQuery as (r: unknown, a: unknown) => Promise<unknown>)(ref, args);
      }) as DrainCtx["runQuery"],
    };
    await drainOwnerImpl(ctx, { ownerId: OWNER, platform: "ebay" }, { fetchPhoto, pause });
    expect(ran).toBe(true);
  }

  test.each([
    ["a price added", losePrice, addPrice],
    ["a photo added", losePhoto, addPhoto],
    ["a common price set", losePrice, (l: L) =>
      l.s.t.run((ctx) =>
        ctx.db.insert("variantCommonPrices", {
          ownerId: OWNER,
          variantId: l.v.variantId,
          priceCents: 700,
          lastUpdated: NOW,
        } as never),
      )],
  ] as const)("%s between the plan and the withdraw leaves the listing up", async (_why, lose, change) => {
    const l = await live();
    await lose(l);
    await requeue(l, 2);

    await drainWith(l, () => change(l));

    expect(withdraws()).toEqual([]);
    expect(await linkOf(l.s, l.card, "NM")).toMatchObject({ status: "live", listingId: l.listingId });
    expect(await record(l.s, l.v.variantId)).toMatchObject({ counts: { listed: 1, zeroed: 0 } });
  });

  // Stock that went to 0 is withdrawn as planned, with no second read.
  test("three live, all sold, one added mid-run: all withdrawn, and that one lists again on the next run", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }, { number: "2" }, { number: "3" }] });
    const details = { homeId: s.box, condition: "Near Mint", minPriceCents: 500 };
    const copies = [];
    for (const card of v.cardIds) copies.push(await addWithPhoto(s, card, details));
    await listOnEbay(s);
    await queue(s, v.cardIds.map((cardId) => ({ cardId, variantId: v.variantId })));
    await drain(s);
    const first = (await linkOf(s, v.cardIds[0], "NM"))!;
    for (const copy of copies) {
      await s.me.mutation(api.collection.removeCopy, { copyId: copy.copyId as Id<"collectionCopies"> });
    }
    ebay.calls = [];

    await drainWith({ s }, () => addWithPhoto(s, v.cardIds[0], details, "tokBack"));

    expect(withdraws()).toHaveLength(3);
    expect((await links(s)).map((l) => l.status)).toEqual(["ended", "ended", "ended"]);

    await drain(s);

    const again = (await linkOf(s, v.cardIds[0], "NM"))!;
    expect(again).toMatchObject({ status: "live", previousListingIds: [first.listingId] });
    expect((await linkOf(s, v.cardIds[1], "NM"))?.status).toBe("ended");
  });
});

// ── NEO-979: 1/1s and serial-numbered copies list one by one ─────────────────

describe("eBay drain: distinct copies list on their own (NEO-979)", () => {
  type Seeded = Awaited<ReturnType<typeof seedVariant>>;
  /** One card, NM copies, listed. `printRun` 1 makes every raw copy distinct. */
  async function cardWith(printRun?: number) {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    const card = v.cardIds[0];
    if (printRun !== undefined) await patchCard(s, card, { printRun });
    await listOnEbay(s);
    return { s, v, card };
  }
  const patchCard = (s: S, card: Id<"cardChecklist">, patch: Record<string, unknown>) =>
    s.t.run(async (ctx) => {
      await ctx.db.patch(card, patch as never);
    });
  const nm = (s: S, over: Record<string, unknown> = {}) => ({
    homeId: s.box,
    condition: "Near Mint",
    minPriceCents: 500,
    ...over,
  });
  let seq = 1;
  async function sync(s: S, v: Seeded, card: Id<"cardChecklist">) {
    seq += 1;
    await queue(s, [{ cardId: card, variantId: v.variantId, seq }]);
    await drain(s);
  }
  const copyLink = async (s: S, sku: string) => (await links(s)).find((l) => l.sku === sku) ?? null;
  const published = () =>
    [...ebay.offers.values()].filter((o) => o.status === "PUBLISHED").map((o) => o.sku).sort();
  const quantityOf = (sku: string) => ebay.offerFor(sku)?.body.availableQuantity;
  const withdraws = () => ebay.calls.filter((c) => c.path.endsWith("/withdraw"));

  test("two 1/1 copies are two listings of one, each with its own title, price and photos", async () => {
    const { s, v, card } = await cardWith(1);
    const a = await addWithPhoto(s, card, nm(s, { minPriceCents: 700, listingLabel: "silver" }), "tokA");
    const b = await addWithPhoto(s, card, nm(s, { minPriceCents: 900, listingLabel: "gold" }), "tokB");

    await sync(s, v, card);

    const skuA = `NB3-${a.copyId}-NM`;
    const skuB = `NB3-${b.copyId}-NM`;
    expect(published()).toEqual([skuA, skuB].sort());
    expect(quantityOf(skuA)).toBe(1);
    expect(ebay.items.get(skuA).product.title).toBe("2021 Topps #1 silver");
    expect(ebay.items.get(skuB).product.title).toBe("2021 Topps #1 gold");
    expect(ebay.offerFor(skuB)?.body.pricingSummary.price.value).toBe("9.00");
    expect(await copyLink(s, skuA)).toMatchObject({ copyId: a.copyId, status: "live" });
    expect((await copyLink(s, skuA))?.images?.map((i) => i.photoToken).join()).toContain("tokA");
    expect((await copyLink(s, skuB))?.images?.map((i) => i.photoToken).join()).toContain("tokB");
  });

  test("a second run with nothing changed sends no write", async () => {
    const { s, v, card } = await cardWith(1);
    await addWithPhoto(s, card, nm(s, { listingLabel: "silver" }), "tokA");
    await addWithPhoto(s, card, nm(s, { listingLabel: "gold" }), "tokB");
    await sync(s, v, card);
    ebay.calls = [];

    await sync(s, v, card);

    expect(ebay.writes()).toEqual([]);
  });

  test("a serial-numbered copy lists alone under its serial while the ordinary copies share NB2", async () => {
    const { s, v, card } = await cardWith(50);
    await patchCard(s, card, { listingTitle: "2021 Topps #1 /50" });
    const d = await addWithPhoto(s, card, nm(s, { serialNumber: "12/50" }), "tokD");
    await addWithPhoto(s, card, nm(s, { quantity: 2 }), "tokP");

    await sync(s, v, card);

    expect(published()).toEqual([`NB2-${card}-NM`, `NB3-${d.copyId}-NM`].sort());
    expect(quantityOf(`NB2-${card}-NM`)).toBe(2);
    expect(quantityOf(`NB3-${d.copyId}-NM`)).toBe(1);
    expect(ebay.items.get(`NB3-${d.copyId}-NM`).product.title).toBe("2021 Topps #1 12/50");
  });

  test("a distinct copy with no photo of its own is held, although another copy of the card has one", async () => {
    const { s, v, card } = await cardWith(1);
    await addWithPhoto(s, card, nm(s, { listingLabel: "silver" }), "tokA");
    const bare = await add(s, card, nm(s, { listingLabel: "gold" }));

    await sync(s, v, card);

    expect(ebay.items.has(`NB3-${bare.copyId}-NM`)).toBe(false);
    // NEO-973: the server names the held copy, so the panel opens it and not the pictured one.
    expect((await record(s, v.variantId))?.problems).toEqual([
      expect.objectContaining({ reason: "noPhoto", cardId: card, copyId: bare.copyId }),
    ]);
  });

  test("NEO-973: two 1/1 copies with no photo are two holds, each naming its own copy", async () => {
    const { s, v, card } = await cardWith(1);
    const a = await add(s, card, nm(s, { listingLabel: "silver" }));
    const b = await add(s, card, nm(s, { listingLabel: "gold" }));

    await sync(s, v, card);

    const problems = (await record(s, v.variantId))?.problems ?? [];
    expect(problems.map((p) => [p.reason, p.copyId])).toEqual([
      ["noPhoto", a.copyId],
      ["noPhoto", b.copyId],
    ]);
  });

  test("NEO-973: a 1/1 with no price is held noPrice, naming its copy", async () => {
    const { s, v, card } = await cardWith(1);
    await addWithPhoto(s, card, nm(s, { listingLabel: "silver" }), "tokA");
    const bare = await addWithPhoto(s, card, nm(s, { listingLabel: "gold" }), "tokB");
    await s.t.run(async (ctx) => {
      await ctx.db.patch(bare.copyId as Id<"collectionCopies">, { minPriceCents: undefined });
    });

    await sync(s, v, card);

    expect((await record(s, v.variantId))?.problems).toEqual([
      expect.objectContaining({ reason: "noPrice", cardId: card, copyId: bare.copyId }),
    ]);
  });

  test("NEO-973: a 1/1 whose photo cannot be sent is held noPhoto, naming its copy", async () => {
    const { s, v, card } = await cardWith(1);
    const big = await addWithPhoto(s, card, nm(s, { listingLabel: "silver" }), "tokA");
    await s.t.run(async (ctx) => {
      const photo = (await ctx.db.query("collectionCopyPhotos").collect())[0];
      await ctx.db.patch(photo._id, { imageBytes: 10 * 1024 * 1024 });
    });

    await sync(s, v, card);

    expect((await record(s, v.variantId))?.problems).toEqual([
      expect.objectContaining({ reason: "noPhoto", cardId: card, copyId: big.copyId }),
    ]);
  });

  test("two copies with the same title: the older lists, the other is held sharedTitle until it has words of its own", async () => {
    const { s, v, card } = await cardWith(1);
    const newer = await addWithPhoto(s, card, nm(s, { acquiredOn: "2026-02-01" }), "tokB");
    const older = await addWithPhoto(s, card, nm(s, { acquiredOn: "2025-02-01" }), "tokA");

    await sync(s, v, card);

    expect(published()).toEqual([`NB3-${older.copyId}-NM`]);
    // NEO-979: the server names the held copy.
    expect((await record(s, v.variantId))?.problems).toEqual([
      expect.objectContaining({ reason: "sharedTitle", cardId: card, copyId: newer.copyId }),
    ]);

    await s.t.run(async (ctx) => {
      await ctx.db.patch(newer.copyId as Id<"collectionCopies">, { listingLabel: "gold" });
    });
    await sync(s, v, card);
    expect(published()).toEqual([`NB3-${older.copyId}-NM`, `NB3-${newer.copyId}-NM`].sort());
    expect((await record(s, v.variantId))?.problems).toEqual([]);
  });

  test("a live listing that loses its photo still owns its title: a second copy with the same words does not list", async () => {
    const { s, v, card } = await cardWith(1);
    const first = await addWithPhoto(s, card, nm(s), "tokA");
    await sync(s, v, card);
    expect(published()).toEqual([`NB3-${first.copyId}-NM`]);
    // Its photo can't be sent: the listing is held (noPhoto) and stays up. (A
    // photo removed altogether takes it down, NEO-973: the next test.)
    await s.t.run(async (ctx) => {
      for (const p of await ctx.db.query("collectionCopyPhotos").collect()) {
        if (p.copyId === first.copyId) await ctx.db.patch(p._id, { imageBytes: MAX_COPY_PHOTO_BYTES + 1 });
      }
    });
    // Its own note, so it is its own line and not one more of the first.
    const second = await addWithPhoto(s, card, nm(s, { notes: "the other slide" }), "tokB");

    await sync(s, v, card);

    expect(published()).toEqual([`NB3-${first.copyId}-NM`]);
    expect(ebay.items.has(`NB3-${second.copyId}-NM`)).toBe(false);
  });

  test("NEO-973: a listing that comes down for its photo frees its title for another copy", async () => {
    const { s, v, card } = await cardWith(1);
    const first = await addWithPhoto(s, card, nm(s), "tokA");
    await sync(s, v, card);
    await s.t.run(async (ctx) => {
      await ctx.db.patch(first.copyId as Id<"collectionCopies">, { hasPhotos: undefined });
      for (const p of await ctx.db.query("collectionCopyPhotos").collect()) {
        if (p.copyId === first.copyId) await ctx.db.delete(p._id);
      }
    });
    const second = await addWithPhoto(s, card, nm(s, { notes: "the other slide" }), "tokB");

    await sync(s, v, card);

    expect(published()).toEqual([`NB3-${second.copyId}-NM`]);
    expect((await copyLink(s, `NB3-${first.copyId}-NM`))?.status).toBe("ended");
    expect((await record(s, v.variantId))?.problems).toEqual([
      expect.objectContaining({ reason: "noPhoto", cardId: card }),
    ]);
  });

  test("a title over 80 with the label is held titleTooLong, never cut", async () => {
    const { s, v, card } = await cardWith(1);
    await patchCard(s, card, { listingTitle: `2021 Topps ${"Long ".repeat(10)}#1` });
    await addWithPhoto(s, card, nm(s, { listingLabel: "y".repeat(40) }), "tokA");

    await sync(s, v, card);

    expect(published()).toEqual([]);
    expect((await record(s, v.variantId))?.problems).toEqual([expect.objectContaining({ reason: "titleTooLong" })]);
  });

  test("changing a copy's label revises only that copy's listing", async () => {
    const { s, v, card } = await cardWith(1);
    const a = await addWithPhoto(s, card, nm(s, { listingLabel: "silver" }), "tokA");
    await addWithPhoto(s, card, nm(s, { listingLabel: "gold" }), "tokB");
    await sync(s, v, card);
    ebay.calls = [];
    await s.t.run(async (ctx) => {
      await ctx.db.patch(a.copyId as Id<"collectionCopies">, { listingLabel: "red" });
    });

    await sync(s, v, card);

    const sent = ebay.to("/sell/inventory/v1/bulk_create_or_replace_inventory_item");
    expect(sent.flatMap((c) => c.json.requests.map((r: { sku: string }) => r.sku))).toEqual([`NB3-${a.copyId}-NM`]);
    expect(ebay.items.get(`NB3-${a.copyId}-NM`).product.title).toBe("2021 Topps #1 red");
  });

  test("a distinct copy that leaves the box takes only its own listing down", async () => {
    const { s, v, card } = await cardWith(1);
    const a = await addWithPhoto(s, card, nm(s, { listingLabel: "silver" }), "tokA");
    const b = await addWithPhoto(s, card, nm(s, { listingLabel: "gold" }), "tokB");
    await sync(s, v, card);
    await s.t.run(async (ctx) => {
      await ctx.db.delete(a.copyId as Id<"collectionCopies">);
    });

    await sync(s, v, card);

    expect(published()).toEqual([`NB3-${b.copyId}-NM`]);
    expect(await copyLink(s, `NB3-${a.copyId}-NM`)).toMatchObject({ status: "ended" });
  });

  describe("the upgrade: a live NB2 made for two copies that are now 1/1s", () => {
    /** Before NEO-979: ordinary copies, one NB2 with quantity 2 showing only the newer copy's photo. */
    async function upgraded(labels: [string, string] = ["silver", "gold"]) {
      const { s, v, card } = await cardWith();
      const older = await add(s, card, nm(s, { acquiredOn: "2025-01-01", listingLabel: labels[0] }));
      const newer = await addWithPhoto(s, card, nm(s, { acquiredOn: "2026-01-01", listingLabel: labels[1] }), "tokNewer");
      await sync(s, v, card);
      const sku = `NB2-${card}-NM`;
      expect(quantityOf(sku)).toBe(2);
      const listingId = ebay.offerFor(sku)?.listingId;
      // The older copy gets its own photo and the card becomes a 1/1.
      await s.t.run(async (ctx) => {
        await ctx.db.patch(older.copyId as Id<"collectionCopies">, { hasPhotos: true });
        await ctx.db.insert("collectionCopyPhotos", {
          ownerId: OWNER,
          copyId: older.copyId as Id<"collectionCopies">,
          side: "front",
          token: "tokOlder",
          contentType: "image/jpeg",
          imageBytes: 1000,
          thumbBytes: 100,
          status: "live",
          since: NOW,
        });
        await ctx.db.patch(card, { printRun: 1 } as never);
      });
      ebay.calls = [];
      await sync(s, v, card);
      return { s, v, card, older, newer, sku, listingId };
    }

    test("keeps the listing, at quantity 1, for the copy whose photo it carries, and lists the other", async () => {
      const { s, older, newer, sku, listingId } = await upgraded();
      expect(withdraws()).toEqual([]);
      expect(ebay.offerFor(sku)?.listingId).toBe(listingId);
      expect(quantityOf(sku)).toBe(1);
      expect(await copyLink(s, sku)).toMatchObject({ copyId: newer.copyId, status: "live", listingId });
      expect(published()).toEqual([sku, `NB3-${older.copyId}-NM`].sort());
      expect(ebay.items.get(sku).product.title).toBe("2021 Topps #1 gold");
      expect(ebay.items.get(`NB3-${older.copyId}-NM`).product.title).toBe("2021 Topps #1 silver");
      expect((await links(s)).map((l) => l.sku).sort()).toEqual([sku, `NB3-${older.copyId}-NM`].sort());
    });

    test("the listing is recorded as that copy's even when eBay refuses the revision", async () => {
      const { s, v, card } = await cardWith();
      const only = await addWithPhoto(s, card, nm(s, { listingLabel: "silver" }), "tokA");
      await sync(s, v, card);
      const sku = `NB2-${card}-NM`;
      await patchCard(s, card, { printRun: 1 });
      ebay.rejectItemSkus = new Set([sku]);
      const pushedAt = (await copyLink(s, sku))?.lastPushedAt;

      await sync(s, v, card);

      // The claim says whose it is and nothing else (no status or push time).
      expect(await copyLink(s, sku)).toMatchObject({ copyId: only.copyId, status: "live", lastPushedAt: pushedAt });
    });

    test("and a re-run sends nothing", async () => {
      const { s, v, card } = await upgraded();
      ebay.calls = [];
      await sync(s, v, card);
      expect(ebay.writes()).toEqual([]);
    });

    test("an ordinary copy added afterwards lists under NB4 and leaves NB2 with its owner", async () => {
      const { s, v, card, newer, sku } = await upgraded();
      // A graded or serial copy would be distinct; printRun back to unset makes this one ordinary.
      await patchCard(s, card, { printRun: undefined });
      await s.t.run(async (ctx) => {
        for (const c of await ctx.db.query("collectionCopies").collect()) {
          await ctx.db.patch(c._id, { serialNumber: "1/1" });
        }
      });
      await addWithPhoto(s, card, nm(s), "tokPlain");
      ebay.calls = [];

      await sync(s, v, card);

      const shared = `NB4-${card}-NM`;
      expect(published()).toContain(shared);
      expect(quantityOf(shared)).toBe(1);
      expect(withdraws()).toEqual([]);
      expect(await copyLink(s, sku)).toMatchObject({ copyId: newer.copyId });
      expect((await copyLink(s, shared))?.copyId).toBeUndefined();
      ebay.calls = [];
      await sync(s, v, card);
      expect(ebay.writes()).toEqual([]);
    });

    test("without words to tell them apart the live listing keeps the title and the other is held", async () => {
      const { s, v, sku } = await upgraded(["same", "same"]);
      expect(published()).toEqual([sku]);
      expect((await record(s, v.variantId))?.problems).toEqual([expect.objectContaining({ reason: "sharedTitle" })]);
    });
  });

  test("when the ordinary copies are gone, a distinct copy's own live listing is not ended to take over NB2", async () => {
    const { s, v, card } = await cardWith(50);
    const d = await addWithPhoto(s, card, nm(s, { serialNumber: "12/50" }), "tokD");
    const plain = await addWithPhoto(s, card, nm(s), "tokP");
    await sync(s, v, card);
    const own = `NB3-${d.copyId}-NM`;
    const listingId = ebay.offerFor(own)?.listingId;
    expect(listingId).toBeDefined();
    await s.t.run(async (ctx) => {
      await ctx.db.delete(plain.copyId as Id<"collectionCopies">);
    });
    ebay.calls = [];

    await sync(s, v, card);

    // The copy's listing stays as it is; the ordinary listing, with nothing left, comes down.
    expect(ebay.offerFor(own)?.listingId).toBe(listingId);
    expect(published()).toEqual([own]);
    expect((await copyLink(s, `NB2-${card}-NM`))?.copyId).toBeUndefined();
  });

  test("a stamped listing whose line still has a copy is offered one again after a sale", async () => {
    const { s, v, card } = await cardWith(1);
    const d = await addWithPhoto(s, card, nm(s, { quantity: 2 }), "tokD");
    await sync(s, v, card);
    const sku = `NB3-${d.copyId}-NM`;
    // What the sale apply leaves: the line at 1, the link remembering nothing left on eBay.
    await s.t.run(async (ctx) => {
      await ctx.db.patch(d.copyId as Id<"collectionCopies">, { quantity: 1 });
      const row = (await ctx.db.query("marketplaceListingLinks").collect())[0];
      await ctx.db.patch(row._id, { pushed: { ...row.pushed!, quantity: 0 } });
    });
    ebay.calls = [];

    await sync(s, v, card);

    expect(ebay.to("/sell/inventory/v1/bulk_update_price_quantity")).toHaveLength(1);
    expect((await copyLink(s, sku))?.pushed?.quantity).toBe(1);
  });

  test("a lone numbered copy keeps the card's title and description exactly", async () => {
    const { s, v, card } = await cardWith(50);
    await patchCard(s, card, { listingTitle: "2021 Topps #1 /50", listingDescription: "From the case." });
    const d = await addWithPhoto(s, card, nm(s, { serialNumber: "12/50", listingLabel: undefined }), "tokD");

    await sync(s, v, card);

    const sku = `NB3-${d.copyId}-NM`;
    expect(ebay.items.get(sku).product.title).toBe("2021 Topps #1 /50");
    expect(ebay.items.get(sku).product.description).toContain("From the case.");
  });

  test("a label never goes into the description", async () => {
    const { s, v, card } = await cardWith(1);
    await patchCard(s, card, { listingDescription: "From the case." });
    const a = await addWithPhoto(s, card, nm(s, { listingLabel: "silver" }), "tokA");

    await sync(s, v, card);

    const item = ebay.items.get(`NB3-${a.copyId}-NM`);
    expect(item.product.title).toBe("2021 Topps #1 silver");
    expect(item.product.description).not.toContain("silver");
  });

  test("identical 1/1s on one line list one, and the rest are reported against that copy", async () => {
    const { s, v, card } = await cardWith(1);
    const a = await addWithPhoto(s, card, nm(s, { quantity: 2 }), "tokA");

    await sync(s, v, card);

    expect(published()).toEqual([`NB3-${a.copyId}-NM`]);
    expect((await record(s, v.variantId))?.problems).toEqual([
      expect.objectContaining({ reason: "sharedTitle", copyId: a.copyId, detail: "stackedOneOfOne" }),
    ]);
  });

  test("every card's links are read, past one read's worth of cards", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: Array.from({ length: 20 }, (_, i) => ({ number: String(i + 1) })) });
    await listOnEbay(s);
    for (const card of v.cardIds) await addWithPhoto(s, card, nm(s), `tok${card}`);
    await queue(s, v.cardIds.map((cardId) => ({ cardId, variantId: v.variantId })));
    await drain(s);
    expect(published()).toHaveLength(20);
    await s.t.run(async (ctx) => {
      for (const c of await ctx.db.query("collectionCopies").collect()) await ctx.db.delete(c._id);
    });
    await queue(s, v.cardIds.map((cardId) => ({ cardId, variantId: v.variantId, seq: 2 })));

    await drain(s);

    expect(published()).toEqual([]);
    const read = await s.t.query(internal.listingDrainEbay.ebayLinksForCards, { ownerId: OWNER, cardIds: v.cardIds });
    // One read covers 16 cards: 500 links each stays inside what a query may return.
    expect(read).toHaveLength(16);
  });

  describe("ordinary copies with no photo do not keep a listing that shows another copy", () => {
    test("the pictured distinct copy takes it at quantity 1 and the ordinary copy waits for a photo", async () => {
      const { s, v, card } = await cardWith(50);
      const a = await addWithPhoto(s, card, nm(s, { notes: "a" }), "tokA");
      await add(s, card, nm(s, { notes: "b" }));
      await sync(s, v, card);
      const sku = `NB2-${card}-NM`;
      expect(quantityOf(sku)).toBe(2);
      await s.t.run(async (ctx) => {
        await ctx.db.patch(a.copyId as Id<"collectionCopies">, { serialNumber: "12/50" });
      });

      await sync(s, v, card);

      expect(published()).toEqual([sku]);
      expect(quantityOf(sku)).toBe(1);
      expect(await copyLink(s, sku)).toMatchObject({ copyId: a.copyId });
      expect((await record(s, v.variantId))?.problems).toEqual([expect.objectContaining({ reason: "noPhoto" })]);
    });
  });

  describe("with no ordinary copy left, a listing goes only to a copy its pictures show", () => {
    /** A live NB2 of two ordinary copies showing the older one's photo. */
    async function twoOrdinary() {
      const { s, v, card } = await cardWith(50);
      const shown = await addWithPhoto(s, card, nm(s, { acquiredOn: "2025-01-01", notes: "a" }), "tokShown");
      const other = await addWithPhoto(s, card, nm(s, { acquiredOn: "2026-01-01", notes: "b" }), "tokOther");
      await sync(s, v, card);
      return { s, v, card, shown, other, sku: `NB2-${card}-NM` };
    }

    test("the listing that showed a gone copy is withdrawn and the other lists under its own SKU", async () => {
      const { s, v, card, shown, other, sku } = await twoOrdinary();
      await s.t.run(async (ctx) => {
        await ctx.db.delete(shown.copyId as Id<"collectionCopies">);
        await ctx.db.patch(other.copyId as Id<"collectionCopies">, { serialNumber: "12/50" });
      });

      await sync(s, v, card);

      expect(published()).toEqual([`NB3-${other.copyId}-NM`]);
      expect(await copyLink(s, sku)).toMatchObject({ status: "ended" });
      expect((await copyLink(s, sku))?.copyId).toBeUndefined();
    });

    test("a listing with no stored pictures still goes to the copy that is left", async () => {
      const { s, v, card, shown, other, sku } = await twoOrdinary();
      await s.t.run(async (ctx) => {
        const row = (await ctx.db.query("marketplaceListingLinks").collect())[0];
        await ctx.db.patch(row._id, { images: undefined });
        await ctx.db.delete(shown.copyId as Id<"collectionCopies">);
        await ctx.db.patch(other.copyId as Id<"collectionCopies">, { serialNumber: "12/50" });
      });

      await sync(s, v, card);

      expect(published()).toEqual([sku]);
      expect(await copyLink(s, sku)).toMatchObject({ copyId: other.copyId });
    });
  });

  test("the ordinary copies' new listing waits too while the card's listing still offers more than NB holds", async () => {
    const { s, v, card } = await cardWith();
    const older = await addWithPhoto(s, card, nm(s, { acquiredOn: "2025-01-01", listingLabel: "silver" }), "tokOlder");
    await addWithPhoto(s, card, nm(s, { acquiredOn: "2026-01-01", listingLabel: "gold" }), "tokNewer");
    await sync(s, v, card);
    const sku = `NB2-${card}-NM`;
    await patchCard(s, card, { printRun: 1 });
    ebay.rejectItemSkus = new Set([sku]);
    ebay.rejectQuantitySkus = new Set([sku]);
    await sync(s, v, card);
    expect(await copyLink(s, sku)).toMatchObject({ copyId: older.copyId, pushed: { quantity: 2 } });
    // Its copy keeps the card's listing; a new ordinary copy would list under NB4.
    await s.t.run(async (ctx) => {
      for (const c of await ctx.db.query("collectionCopies").collect()) await ctx.db.patch(c._id, { serialNumber: "1/1" });
    });
    await patchCard(s, card, { printRun: undefined });
    await addWithPhoto(s, card, nm(s), "tokPlain");

    await sync(s, v, card);

    expect(published()).toEqual([sku]);

    ebay.rejectItemSkus = new Set();
    ebay.rejectQuantitySkus = new Set();
    await sync(s, v, card);
    expect(published()).toContain(`NB4-${card}-NM`);
    expect(quantityOf(sku)).toBe(1);
  });

  describe("a listing showing a borrowed photo stays the ordinary copies'", () => {
    /** A boxed copy with no photo of its own, listed with a binder copy's. */
    async function borrowed(stored: "with" | "without") {
      const { s, v, card } = await cardWith(50);
      const binder = (await s.me.mutation(api.collectionContainers.create, { kind: "binder", name: "PC" })).containerId;
      await addWithPhoto(s, card, nm(s, { homeId: binder }), "tokLender");
      await add(s, card, nm(s));
      await sync(s, v, card);
      const sku = `NB2-${card}-NM`;
      expect(published()).toEqual([sku]);
      if (stored === "without") {
        await s.t.run(async (ctx) => {
          const row = (await ctx.db.query("marketplaceListingLinks").collect())[0];
          await ctx.db.patch(row._id, { images: undefined });
        });
      }
      ebay.calls = [];
      return { s, v, card, sku };
    }

    test.each(["with", "without"] as const)(
      "%s stored pictures: an unpriced serial copy takes nothing, and a second run sends nothing",
      async (stored) => {
        const { s, v, card, sku } = await borrowed(stored);
        await addWithPhoto(s, card, nm(s, { serialNumber: "12/50", minPriceCents: undefined }), "tokD");

        await sync(s, v, card);

        expect(ebay.writes()).toEqual([]);
        expect((await copyLink(s, sku))?.copyId).toBeUndefined();
        await sync(s, v, card);
        expect(ebay.writes()).toEqual([]);
      },
    );

    test.each(["with", "without"] as const)(
      "%s stored pictures: a priced serial copy added later lists by itself and leaves the listing alone",
      async (stored) => {
        const { s, v, card, sku } = await borrowed(stored);
        const d = await addWithPhoto(s, card, nm(s, { serialNumber: "12/50" }), "tokD");

        await sync(s, v, card);

        const sent = ebay.to("/sell/inventory/v1/bulk_create_or_replace_inventory_item");
        expect(sent.flatMap((c) => c.json.requests.map((r: { sku: string }) => r.sku))).toEqual([`NB3-${d.copyId}-NM`]);
        expect(published()).toEqual([sku, `NB3-${d.copyId}-NM`].sort());
        expect((await copyLink(s, sku))?.copyId).toBeUndefined();
      },
    );
  });

  describe("a card listing offering more than NB holds comes down before the other copy goes up", () => {
    /** A live NB2 of two ordinary copies showing the older one's photo; the card becomes a 1/1 and that copy loses its price. */
    async function overOffered() {
      const { s, v, card } = await cardWith();
      const a = await addWithPhoto(s, card, nm(s, { acquiredOn: "2025-01-01", listingLabel: "silver" }), "tokA");
      const b = await addWithPhoto(s, card, nm(s, { acquiredOn: "2026-01-01", listingLabel: "gold" }), "tokB");
      await sync(s, v, card);
      const sku = `NB2-${card}-NM`;
      expect(quantityOf(sku)).toBe(2);
      await patchCard(s, card, { printRun: 1 });
      await s.t.run(async (ctx) => {
        await ctx.db.patch(a.copyId as Id<"collectionCopies">, { minPriceCents: undefined });
      });
      ebay.calls = [];
      return { s, v, card, a, b, sku, other: `NB3-${b.copyId}-NM` };
    }

    test("refused twice, the other copy is never published beside it; withdrawn, it is", async () => {
      const { s, v, card, sku, other } = await overOffered();
      ebay.withdrawRefused = true;

      await sync(s, v, card);
      await sync(s, v, card);

      expect(published()).toEqual([sku]);
      expect(withdraws()).toHaveLength(2);

      ebay.withdrawRefused = false;
      await sync(s, v, card);

      expect(published()).toEqual([other]);
    });

    test.each([
      ["down", "UNPUBLISHED", true],
      ["still active", "ACTIVE", false],
    ] as const)("refused and read back as %s: whether the other copy goes up in the same run", async (_name, read, up) => {
      const { s, v, card, sku, other } = await overOffered();
      const offer = ebay.offerFor(sku)!;
      if (read === "UNPUBLISHED") {
        // eBay already ended it: its read shows the offer unpublished, with no listing.
        offer.status = "UNPUBLISHED";
        delete offer.listingId;
      } else offer.listingStatus = read;
      ebay.withdrawRefused = true;

      await sync(s, v, card);

      expect(withdraws()).toHaveLength(1);
      expect(published()).toEqual(up ? [other] : [sku]);
      expect((await copyLink(s, sku))?.status).toBe(up ? "ended" : "live");
      expect((await copyLink(s, sku))?.stuck?.kind).toBe(up ? undefined : "up");
    });

    test("a run that stops between saying whose it is and withdrawing it does the same", async () => {
      const { s, v, card, a, sku, other } = await overOffered();
      await queue(s, [{ cardId: card, variantId: v.variantId, seq: 99 }]);
      // Listing switched off at the run's first check: claimed, nothing sent.
      const base = stubCtx(s.t);
      await drainOwnerImpl(
        {
          ...base,
          runQuery: (async (ref: never, args: never) =>
            getFunctionName(ref) === getFunctionName(internal.listingDrain.drainHeld)
              ? false
              : await (base.runQuery as (r: unknown, a: unknown) => Promise<unknown>)(ref, args)) as DrainCtx["runQuery"],
        },
        { ownerId: OWNER, platform: "ebay" },
        { fetchPhoto, pause: (ms) => pause(ms) },
      );
      expect(await copyLink(s, sku)).toMatchObject({ copyId: a.copyId, status: "live" });
      expect(published()).toEqual([sku]);
      ebay.withdrawRefused = true;

      await sync(s, v, card);

      expect(published()).toEqual([sku]);
      ebay.withdrawRefused = false;
      await sync(s, v, card);
      expect(published()).toEqual([other]);
    });

    test("so does a listing in another condition that none of the copies are in now", async () => {
      const { s, v, card } = await cardWith();
      const a = await addWithPhoto(s, card, nm(s, { condition: "Excellent", acquiredOn: "2025-01-01", listingLabel: "silver" }), "tokA");
      const b = await addWithPhoto(s, card, nm(s, { condition: "Excellent", acquiredOn: "2026-01-01", listingLabel: "gold" }), "tokB");
      await sync(s, v, card);
      const sku = `NB2-${card}-EX`;
      expect(quantityOf(sku)).toBe(2);
      await patchCard(s, card, { printRun: 1 });
      await s.t.run(async (ctx) => {
        for (const id of [a.copyId, b.copyId]) {
          await ctx.db.patch(id as Id<"collectionCopies">, { condition: "Near Mint" });
        }
      });
      ebay.withdrawRefused = true;

      await sync(s, v, card);

      expect(published()).toEqual([sku]);
      ebay.withdrawRefused = false;
      await sync(s, v, card);
      expect(published()).toEqual([`NB3-${a.copyId}-NM`, `NB3-${b.copyId}-NM`].sort());
    });

    test("a refused withdrawal on a run with no queued row queues the card, so the waiting copy still goes up", async () => {
      const { s, v, card, other } = await overOffered();
      await s.t.run(async (ctx) => {
        for (const row of await ctx.db.query("listingOutbox").collect()) await ctx.db.delete(row._id);
      });
      ebay.withdrawRefused = true;

      // A Sync press: the whole variant is read, nothing is queued.
      await drain(s, { fullVariantIds: [v.variantId] });

      expect((await outbox(s)).map((r) => r.cardId)).toEqual([card]);
      ebay.withdrawRefused = false;
      await drain(s);
      expect(published()).toEqual([other]);
      expect(await outbox(s)).toEqual([]);
    });
  });

  describe("a stuck listing that may offer any copy holds the whole card (NEO-973)", () => {
    test("one no copy owns: a numbered copy added in another condition waits", async () => {
      const { s, v, card } = await cardWith(50);
      const plain = await addWithPhoto(s, card, nm(s, { condition: "Excellent" }), "tokP");
      await sync(s, v, card);
      const sku = `NB2-${card}-EX`;
      expect((await copyLink(s, sku))?.copyId).toBeUndefined();
      await s.t.run(async (ctx) => {
        await ctx.db.delete(plain.copyId as Id<"collectionCopies">);
      });
      const d = await addWithPhoto(s, card, nm(s, { serialNumber: "1/50" }), "tokD");
      ebay.withdrawRefused = true;

      await sync(s, v, card);
      await sync(s, v, card);

      expect(published()).toEqual([sku]);
      ebay.withdrawRefused = false;
      await sync(s, v, card);
      expect(published()).toEqual([`NB3-${d.copyId}-NM`]);
    });

    test("one a copy owns that still offers two: the other 1/1 waits", async () => {
      const { s, v, card } = await cardWith();
      const a = await addWithPhoto(s, card, nm(s, { acquiredOn: "2025-01-01", listingLabel: "silver" }), "tokA");
      const b = await addWithPhoto(s, card, nm(s, { acquiredOn: "2026-01-01", listingLabel: "gold" }), "tokB");
      await sync(s, v, card);
      const sku = `NB2-${card}-NM`;
      await patchCard(s, card, { printRun: 1 });
      ebay.rejectItemSkus = new Set([sku]);
      ebay.rejectQuantitySkus = new Set([sku]);
      await sync(s, v, card);
      expect(await copyLink(s, sku)).toMatchObject({ copyId: a.copyId, pushed: { quantity: 2 } });
      await s.t.run(async (ctx) => {
        await ctx.db.delete(a.copyId as Id<"collectionCopies">);
      });
      ebay.rejectItemSkus = new Set();
      ebay.rejectQuantitySkus = new Set();
      ebay.withdrawRefused = true;

      await sync(s, v, card);
      await sync(s, v, card);

      expect(published()).toEqual([sku]);
      ebay.withdrawRefused = false;
      await sync(s, v, card);
      expect(published()).toEqual([`NB3-${b.copyId}-NM`]);
    });

    test("one a copy owns that still offers two, its copy moved to another card in a new condition: it waits there too", async () => {
      const s = await setup();
      const v = await seedVariant(s.t, { cards: [{ number: "1" }, { number: "2" }] });
      const [from, to] = v.cardIds;
      await listOnEbay(s);
      const a = await addWithPhoto(s, from, nm(s, { acquiredOn: "2025-01-01", listingLabel: "silver" }), "tokA");
      const b = await addWithPhoto(s, from, nm(s, { acquiredOn: "2026-01-01", listingLabel: "gold" }), "tokB");
      await sync(s, v, from);
      const sku = `NB2-${from}-NM`;
      await patchCard(s, from, { printRun: 1 });
      ebay.rejectItemSkus = new Set([sku]);
      ebay.rejectQuantitySkus = new Set([sku]);
      await sync(s, v, from);
      expect(await copyLink(s, sku)).toMatchObject({ copyId: a.copyId, pushed: { quantity: 2 } });
      await s.t.run(async (ctx) => {
        await ctx.db.delete(b.copyId as Id<"collectionCopies">);
        await ctx.db.patch(a.copyId as Id<"collectionCopies">, { cardId: to, condition: "Excellent" });
        for (const row of await ctx.db.query("listingOutbox").collect()) await ctx.db.delete(row._id);
      });
      ebay.rejectItemSkus = new Set();
      ebay.rejectQuantitySkus = new Set();
      ebay.withdrawRefused = true;

      await drain(s, { fullVariantIds: [v.variantId] });

      expect(published()).toEqual([sku]);
      expect((await outbox(s)).map((r) => r.cardId).sort()).toEqual([from, to].sort());
      await drain(s);
      expect(published()).toEqual([sku]);
      ebay.withdrawRefused = false;
      await drain(s);
      expect(published()).toEqual([`NB2-${to}-EX`]);
    });
  });

  describe("a refused withdrawal holds back only what the stuck listing offers (NEO-973)", () => {
    /** A 1/50 live under its own NB3; eBay refuses every withdrawal from here on. */
    async function lone() {
      const { s, v, card } = await cardWith(50);
      const d = await addWithPhoto(s, card, nm(s, { serialNumber: "1/50" }), "tokD");
      await sync(s, v, card);
      const sku = `NB3-${d.copyId}-NM`;
      expect(published()).toEqual([sku]);
      ebay.withdrawRefused = true;
      return { s, v, card, d: d.copyId as Id<"collectionCopies">, sku };
    }

    test.each(["removed", "moved to a binder"] as const)("a listed 1/50 %s: the other copies still publish", async (how) => {
      const { s, v, card, d, sku } = await lone();
      const binder = (await s.me.mutation(api.collectionContainers.create, { kind: "binder", name: "PC" })).containerId;
      await s.t.run(async (ctx) => {
        if (how === "removed") await ctx.db.delete(d);
        else await ctx.db.patch(d, { homeId: binder });
      });
      const e = await addWithPhoto(s, card, nm(s, { serialNumber: "2/50" }), "tokE");
      await addWithPhoto(s, card, nm(s, { condition: "Excellent" }), "tokP");

      await sync(s, v, card);

      expect(withdraws()).toHaveLength(1);
      expect(published()).toEqual([sku, `NB2-${card}-EX`, `NB3-${e.copyId}-NM`].sort());
    });

    test("the serial cleared on the only numbered copy: NB2 waits for its NB3 to come down", async () => {
      const { s, v, card, d, sku } = await lone();
      await s.t.run(async (ctx) => {
        await ctx.db.patch(d, { serialNumber: undefined });
      });

      await sync(s, v, card);

      expect(published()).toEqual([sku]);
      ebay.withdrawRefused = false;
      await sync(s, v, card);
      expect(published()).toEqual([`NB2-${card}-NM`]);
    });

    test("so does NB4, when the copy whose serial is cleared had taken over NB2", async () => {
      const { s, v, card } = await cardWith(50);
      const x = await addWithPhoto(s, card, nm(s), "tokX");
      await sync(s, v, card);
      const sku = `NB2-${card}-NM`;
      const id = x.copyId as Id<"collectionCopies">;
      await s.t.run(async (ctx) => {
        await ctx.db.patch(id, { serialNumber: "1/50" });
      });
      await sync(s, v, card);
      expect(await copyLink(s, sku)).toMatchObject({ copyId: x.copyId });
      ebay.withdrawRefused = true;
      await s.t.run(async (ctx) => {
        await ctx.db.patch(id, { serialNumber: undefined });
      });

      await sync(s, v, card);

      expect(published()).toEqual([sku]);
      ebay.withdrawRefused = false;
      await sync(s, v, card);
      expect(published()).toEqual([`NB4-${card}-NM`]);
    });

    test("a copy eBay can no longer list is offered by no other listing, so it holds nothing back", async () => {
      const { s, v, card, d, sku } = await lone();
      await s.t.run(async (ctx) => {
        await ctx.db.patch(d, { condition: undefined, grading: { grader: "PSA", grade: "10" } });
      });
      await addWithPhoto(s, card, nm(s, { condition: "Excellent" }), "tokP");

      await sync(s, v, card);

      expect(published()).toEqual([sku, `NB2-${card}-EX`].sort());
    });

    test("a listing that does not offer too much holds nothing back", async () => {
      const { s, v, card, d, sku } = await lone();
      await s.t.run(async (ctx) => {
        await ctx.db.patch(d, { minPriceCents: undefined });
      });
      const e = await addWithPhoto(s, card, nm(s, { serialNumber: "2/50" }), "tokE");

      await sync(s, v, card);

      expect(withdraws()).toHaveLength(1);
      expect(published()).toEqual([sku, `NB3-${e.copyId}-NM`].sort());
    });

    test("a 1/50 whose condition changed waits for its old listing, and a new 2/50 does not", async () => {
      const { s, v, card, d, sku } = await lone();
      await s.t.run(async (ctx) => {
        await ctx.db.patch(d, { condition: "Excellent" });
        // Retaken since it was listed: only the copy itself says they are the same.
        for (const p of await ctx.db.query("collectionCopyPhotos").collect()) await ctx.db.patch(p._id, { token: "tokD2" });
      });
      const e = await addWithPhoto(s, card, nm(s, { serialNumber: "2/50" }), "tokE");

      await sync(s, v, card);
      await sync(s, v, card);

      expect(withdraws()).toHaveLength(2);
      expect(published()).toEqual([sku, `NB3-${e.copyId}-NM`].sort());
      ebay.withdrawRefused = false;
      await sync(s, v, card);
      expect(published()).toEqual([`NB3-${d}-EX`, `NB3-${e.copyId}-NM`].sort());
    });

    test("a 1/50 whose serial was cleared waits for its old listing, and a new 2/50 does not", async () => {
      const { s, v, card, d, sku } = await lone();
      await s.t.run(async (ctx) => {
        await ctx.db.patch(d, { serialNumber: undefined });
      });
      const e = await addWithPhoto(s, card, nm(s, { serialNumber: "2/50" }), "tokE");

      await sync(s, v, card);
      await sync(s, v, card);

      expect(withdraws()).toHaveLength(2);
      expect(published()).toEqual([sku, `NB3-${e.copyId}-NM`].sort());
      ebay.withdrawRefused = false;
      await sync(s, v, card);
      expect(published()).toEqual([`NB2-${card}-NM`, `NB3-${e.copyId}-NM`].sort());
    });

    test("a shared listing showing another copy's photo waits too, when the stuck copy folds into it", async () => {
      const { s, v, card, d, sku } = await lone();
      await s.t.run(async (ctx) => {
        await ctx.db.patch(d, { serialNumber: undefined });
      });
      await addWithPhoto(s, card, nm(s, { acquiredOn: "2020-01-01" }), "tokOlder");

      await sync(s, v, card);
      await sync(s, v, card);

      expect(published()).toEqual([sku]);
      ebay.withdrawRefused = false;
      await sync(s, v, card);
      expect(published()).toEqual([`NB2-${card}-NM`]);
      expect(await tokens(s, `NB2-${card}-NM`)).toEqual(["copy-photos/tokOlder/image.jpg"]);
    });

    test("a 1/50 whose serial was cleared holds its own card and condition only", async () => {
      const s = await setup();
      const v = await seedVariant(s.t, { cards: [{ number: "1" }, { number: "2" }] });
      const [card, other] = v.cardIds;
      for (const id of v.cardIds) await patchCard(s, id, { printRun: 50 });
      await listOnEbay(s);
      const x = await addWithPhoto(s, card, nm(s, { serialNumber: "1/50" }), "tokD");
      await sync(s, v, card);
      const sku = `NB3-${x.copyId}-NM`;
      ebay.withdrawRefused = true;
      await s.t.run(async (ctx) => {
        await ctx.db.patch(x.copyId as Id<"collectionCopies">, { serialNumber: undefined });
      });
      await addWithPhoto(s, card, nm(s, { condition: "Excellent" }), "tokP");
      await addWithPhoto(s, other, nm(s), "tokQ");

      await queue(s, v.cardIds.map((cardId) => ({ cardId, variantId: v.variantId, seq: ++seq })));
      await drain(s);

      expect(withdraws()).toHaveLength(1);
      expect(published()).toEqual([sku, `NB2-${card}-EX`, `NB2-${other}-NM`].sort());
    });

    test("a 1/50 whose condition changed holds no shared listing there", async () => {
      const { s, v, card, d, sku } = await lone();
      await s.t.run(async (ctx) => {
        await ctx.db.patch(d, { condition: "Excellent" });
      });
      await addWithPhoto(s, card, nm(s, { condition: "Excellent" }), "tokP");

      await sync(s, v, card);

      expect(withdraws()).toHaveLength(1);
      expect(published()).toEqual([sku, `NB2-${card}-EX`].sort());
    });

    const tokens = async (s: S, sku: string) => (await copyLink(s, sku))?.images?.map((i) => i.photoToken);

    test("moved to another card in a new condition, on a Sync press: it waits while the old listing stays up", async () => {
      const s = await setup();
      const v = await seedVariant(s.t, { cards: [{ number: "1" }, { number: "2" }] });
      const [from, to] = v.cardIds;
      for (const id of v.cardIds) await patchCard(s, id, { printRun: 50 });
      await listOnEbay(s);
      const x = await addWithPhoto(s, from, nm(s, { serialNumber: "1/50" }), "tokD");
      await sync(s, v, from);
      const d = x.copyId as Id<"collectionCopies">;
      const sku = `NB3-${d}-NM`;
      await s.t.run(async (ctx) => {
        await ctx.db.patch(d, { cardId: to, condition: "Excellent" });
        for (const row of await ctx.db.query("listingOutbox").collect()) await ctx.db.delete(row._id);
      });
      ebay.withdrawRefused = true;

      await drain(s, { fullVariantIds: [v.variantId] });

      expect((await outbox(s)).map((r) => r.cardId).sort()).toEqual([from, to].sort());
      await drain(s);
      expect(published()).toEqual([sku]);
      ebay.withdrawRefused = false;
      await drain(s);
      expect(published()).toEqual([`NB3-${d}-EX`]);
      expect(await outbox(s)).toEqual([]);
    });

    test("removed and put back (a new line, the same pictures): it is not published beside its old listing", async () => {
      const { s, v, card, d, sku } = await lone();
      const { removed } = await s.me.mutation(api.collection.removeCopy, { copyId: d, takeDown: ["ebay"] });
      const back = await addedWithPrice(s.t, OWNER, [card], () =>
        s.me.mutation(api.collection.restoreCopy, {
          cardId: removed.cardId,
          details: removed.details,
          photoIds: removed.photoIds,
          takeDown: ["ebay"],
        }),
      );
      expect(back.copyId).not.toBe(d);

      await sync(s, v, card);

      expect(published()).toEqual([sku]);
      ebay.withdrawRefused = false;
      await sync(s, v, card);
      expect(published()).toEqual([`NB3-${back.copyId}-NM`]);
    });
  });

  test("a pictured boxed copy that gets a serial keeps the listing while its plain twin borrows from a binder copy", async () => {
    const { s, v, card } = await cardWith(50);
    const binder = (await s.me.mutation(api.collectionContainers.create, { kind: "binder", name: "PC" })).containerId;
    await addWithPhoto(s, card, nm(s, { homeId: binder }), "tokLender");
    const a = await addWithPhoto(s, card, nm(s, { notes: "a" }), "tokA");
    await add(s, card, nm(s, { notes: "b" }));
    await sync(s, v, card);
    const sku = `NB2-${card}-NM`;
    expect(await copyLink(s, sku)).toMatchObject({ photoCopyId: a.copyId, pushed: { quantity: 2 } });
    await s.t.run(async (ctx) => {
      await ctx.db.patch(a.copyId as Id<"collectionCopies">, { serialNumber: "12/50" });
    });

    await sync(s, v, card);

    expect(await copyLink(s, sku)).toMatchObject({ copyId: a.copyId, status: "live" });
    expect(published()).toEqual([sku, `NB4-${card}-NM`].sort());
  });

  test("a card left waiting with no queued row is queued for eBay only", async () => {
    const { s, v, card } = await cardWith(50);
    await s.t.run(async (ctx) => {
      for (const platform of ["bsc", "myslabs"] as const) {
        await ctx.db.insert("marketplaceListingStates", { ownerId: OWNER, platform, listingStartedAt: NOW, lastUpdated: NOW });
      }
      await ctx.db.patch(card, { platformData: { bsc: { ref: "bsc-1", src: "b0" } } } as never);
    });
    const d = await addWithPhoto(s, card, nm(s, { serialNumber: "1/50" }), "tokD");
    await sync(s, v, card);
    await s.t.run(async (ctx) => {
      await ctx.db.patch(d.copyId as Id<"collectionCopies">, { serialNumber: undefined });
      for (const row of await ctx.db.query("listingOutbox").collect()) await ctx.db.delete(row._id);
    });
    ebay.withdrawRefused = true;

    await drain(s, { fullVariantIds: [v.variantId] });

    expect((await outbox(s)).map((r) => [r.cardId, r.platform])).toEqual([[card, "ebay"]]);
  });

  describe("a listing handed to one copy while it cannot be revised", () => {
    /** A live NB2 at quantity 2, then both copies become 1/1s. */
    async function handover(over: { title?: string; labels?: [string, string] } = {}) {
      const { s, v, card } = await cardWith();
      const [first, second] = over.labels ?? ["silver", "gold"];
      const older = await addWithPhoto(s, card, nm(s, { acquiredOn: "2025-01-01", listingLabel: first }), "tokOlder");
      const newer = await addWithPhoto(s, card, nm(s, { acquiredOn: "2026-01-01", listingLabel: second }), "tokNewer");
      await sync(s, v, card);
      const sku = `NB2-${card}-NM`;
      expect(quantityOf(sku)).toBe(2);
      await patchCard(s, card, { printRun: 1, ...(over.title ? { listingTitle: over.title } : {}) });
      ebay.calls = [];
      return { s, v, card, older, newer, sku, other: `NB3-${newer.copyId}-NM` };
    }

    test("a refused revision still sends the quantity down before the other copy goes up", async () => {
      const { s, v, card, sku, other } = await handover();
      ebay.rejectItemSkus = new Set([sku]);

      await sync(s, v, card);

      expect(quantityOf(sku)).toBe(1);
      expect((await copyLink(s, sku))?.pushed?.quantity).toBe(1);
      expect(published()).toEqual([sku, other].sort());
      const order = ebay.calls.map((c) => c.path);
      expect(order.indexOf("/sell/inventory/v1/bulk_update_price_quantity")).toBeLessThan(
        order.findIndex((p) => p.endsWith("/publish")),
      );
    });

    test("NEO-982: the reduction landing leaves nothing flagged over the refused revision", async () => {
      const { s, v, card, sku } = await handover();
      ebay.rejectItemSkus = new Set([sku]);

      await sync(s, v, card);

      expect((await copyLink(s, sku))?.stuck).toBeUndefined();
      expect(((await record(s, v.variantId))?.problems ?? []).filter((p) => p.stillUp)).toEqual([]);
    });

    test("NEO-982: on a split card a refused reduction is flagged over, then unflagged when it lands", async () => {
      const { s, v, card, sku } = await handover();
      ebay.rejectItemSkus = new Set([sku]);
      ebay.rejectQuantitySkus = new Set([sku]);

      await sync(s, v, card);

      expect((await copyLink(s, sku))?.stuck).toMatchObject({ kind: "over", quantity: 1 });
      expect((await record(s, v.variantId))?.problems.filter((p) => p.stillUp).length).toBeGreaterThan(0);

      ebay.rejectItemSkus = new Set();
      ebay.rejectQuantitySkus = new Set();
      await sync(s, v, card);

      expect((await copyLink(s, sku))?.stuck).toBeUndefined();
    });

    test("a held listing is brought down too, at its own price", async () => {
      const { s, v, card, sku, other } = await handover({
        title: `2021 Topps ${"Long ".repeat(9)}#1`,
        labels: ["y".repeat(40), "gold"],
      });

      await sync(s, v, card);

      expect(quantityOf(sku)).toBe(1);
      expect(ebay.offerFor(sku)?.body.pricingSummary.price.value).toBe("5.00");
      expect(published()).toEqual([sku, other].sort());
      expect((await record(s, v.variantId))?.problems).toEqual([expect.objectContaining({ reason: "titleTooLong" })]);
    });

    test("while the reduction is refused the other copy is not published, then is once it lands", async () => {
      const { s, v, card, sku, other } = await handover();
      ebay.rejectItemSkus = new Set([sku]);
      ebay.rejectQuantitySkus = new Set([sku]);

      await sync(s, v, card);

      expect(published()).toEqual([sku]);
      expect((await copyLink(s, sku))?.pushed?.quantity).toBe(2);
      expect(await outbox(s)).toHaveLength(1);

      ebay.rejectItemSkus = new Set();
      ebay.rejectQuantitySkus = new Set();
      await sync(s, v, card);

      expect(quantityOf(sku)).toBe(1);
      expect(published()).toEqual([sku, other].sort());
    });
  });

  describe("a card of ordinary copies only, held or refused: left as it is", () => {
    /** A live NB2 at quantity 2, then one of the two ordinary copies goes. */
    async function oneGone() {
      const { s, v, card } = await cardWith();
      const first = await addWithPhoto(s, card, nm(s, { notes: "a" }), "tokA");
      await addWithPhoto(s, card, nm(s, { notes: "b" }), "tokB");
      await sync(s, v, card);
      const sku = `NB2-${card}-NM`;
      expect(quantityOf(sku)).toBe(2);
      await s.t.run(async (ctx) => {
        await ctx.db.delete(first.copyId as Id<"collectionCopies">);
      });
      ebay.calls = [];
      return { s, v, card, sku };
    }
    const quantitySends = () => ebay.calls.filter((c) => c.path === "/sell/inventory/v1/bulk_update_price_quantity");

    test("a held listing sends nothing", async () => {
      const { s, v, card, sku } = await oneGone();
      await patchCard(s, card, { listingTitle: `2021 Topps ${"Long ".repeat(15)}#1` });

      await sync(s, v, card);

      expect(quantitySends()).toEqual([]);
      expect(quantityOf(sku)).toBe(2);
      expect((await copyLink(s, sku))?.pushed?.quantity).toBe(2);
      expect((await record(s, v.variantId))?.problems).toEqual([expect.objectContaining({ reason: "titleTooLong" })]);
    });

    test("a refused revision is not followed by a quantity send", async () => {
      const { s, v, card, sku } = await oneGone();
      await patchCard(s, card, { listingTitle: "2021 Topps #1 new" });
      ebay.rejectItemSkus = new Set([sku]);

      await sync(s, v, card);

      expect(quantitySends()).toEqual([]);
      expect((await copyLink(s, sku))?.pushed?.quantity).toBe(2);
      expect((await record(s, v.variantId))?.problems).toEqual([expect.objectContaining({ reason: "rejected" })]);
    });
  });

  /** One eBay order for one unit of `sku`, read and applied. */
  async function sellOne(s: S, orderId: string, sku: string) {
    const order = {
      orderId,
      orderNo: orderId,
      orderDate: Date.now(),
      status: "NOT_STARTED",
      totals: {},
      items: [
        { platformCardId: ebay.offerFor(sku)!.listingId!, condition: "NM", quantity: 1, priceCents: 500, sellerSku: sku, graded: false },
      ],
    };
    const stored = await s.t.mutation(internal.listingSales.recordOrder, { ownerId: OWNER, platform: "ebay", order });
    const applied = await s.t.mutation(internal.listingSales.applySaleItems, {
      ownerId: OWNER,
      saleId: stored.saleId!,
      indexes: stored.toApply,
    });
    expect(applied).toEqual({ applied: 1, lowered: 1 });
  }

  describe("a sale the poll has not read yet (NEO-979)", () => {
    test("a price edit re-sends the old count, and the sale still brings eBay down to what NB holds", async () => {
      const { s, v, card } = await cardWith(50);
      const plain = await addWithPhoto(s, card, nm(s, { quantity: 3 }), "tokPlain");
      await addWithPhoto(s, card, nm(s, { serialNumber: "12/50" }), "tokSerial");
      await sync(s, v, card);
      const sku = `NB2-${card}-NM`;
      expect(quantityOf(sku)).toBe(3);
      // One sells on eBay; before the poll reads it, a price edit sends NB's 3 again.
      await s.t.run(async (ctx) => {
        await ctx.db.patch(plain.copyId as Id<"collectionCopies">, { minPriceCents: 900 });
      });
      await sync(s, v, card);
      expect(quantityOf(sku)).toBe(3);

      vi.useFakeTimers({ toFake: ["setTimeout"] });
      await sellOne(s, "ORD-1", sku);
      vi.clearAllTimers();
      vi.useRealTimers();

      await sync(s, v, card);

      expect(quantityOf(sku)).toBe(2);
      expect((await copyLink(s, sku))?.pushed?.quantity).toBe(2);
    });
  });

  // Which copy's photos the listing carries: the link says, or (a link pushed
  // before it did) the photo row behind the stored picture.
  const PATHS = ["the link names it", "a link from before it did"] as const;
  async function asMadeBy(s: S, path: (typeof PATHS)[number]) {
    if (path === PATHS[0]) return;
    await s.t.run(async (ctx) => {
      for (const l of await ctx.db.query("marketplaceListingLinks").collect()) {
        await ctx.db.patch(l._id, { photoCopyId: undefined });
      }
    });
  }

  describe.each(PATHS)("one distinct copy behind a listing of one (NEO-979): %s", (path) => {
    /** A live NB2 of one ordinary copy, which then turns out to be a 1/1. */
    async function lone() {
      const { s, v, card } = await cardWith();
      const only = await addWithPhoto(s, card, nm(s), "tokA");
      await sync(s, v, card);
      const sku = `NB2-${card}-NM`;
      const listingId = ebay.offerFor(sku)?.listingId;
      expect((await copyLink(s, sku))?.photoCopyId).toBe(only.copyId);
      await asMadeBy(s, path);
      await patchCard(s, card, { printRun: 1 });
      ebay.calls = [];
      return { s, v, card, only, sku, listingId };
    }

    test.each([
      // A retake keeps the old row for an hour; after that no row is left.
      ["its old row still there", false],
      ["its old row gone", true],
    ])("with its front photo retaken (%s) it is revised, not listed again", async (_, swept) => {
      const { s, v, card, only, sku, listingId } = await lone();
      await s.t.run(async (ctx) => {
        const { _id, _creationTime, ...photo } = (await ctx.db.query("collectionCopyPhotos").collect())[0];
        await ctx.db.insert("collectionCopyPhotos", { ...photo, token: "tokRetaken" });
        if (swept) await ctx.db.delete(_id);
        else await ctx.db.patch(_id, { status: "replaced" });
      });

      await sync(s, v, card);

      expect(withdraws()).toEqual([]);
      expect(published()).toEqual([sku]);
      expect(ebay.offerFor(sku)?.listingId).toBe(listingId);
      expect(await copyLink(s, sku)).toMatchObject({ copyId: only.copyId, status: "live", listingId });
    });

    test("with its photo removed the listing is the copy's, and comes down (NEO-973)", async () => {
      const { s, v, card, only, sku } = await lone();
      await s.t.run(async (ctx) => {
        const photo = (await ctx.db.query("collectionCopyPhotos").collect())[0];
        await ctx.db.delete(photo._id);
        await ctx.db.patch(only.copyId as Id<"collectionCopies">, { hasPhotos: undefined });
      });

      await sync(s, v, card);

      expect(withdraws()).toHaveLength(1);
      expect(published()).toEqual([]);
      expect(await copyLink(s, sku)).toMatchObject({ copyId: only.copyId, status: "ended" });
      expect((await record(s, v.variantId))?.problems).toEqual([expect.objectContaining({ reason: "noPhoto" })]);
    });
  });

  describe.each(PATHS)("a listing showing another copy is not the last copy's (NEO-979): %s", (path) => {
    const gone = (s: S, copyId: Id<"collectionCopies">) =>
      s.t.run(async (ctx) => {
        await ctx.db.delete(copyId);
      });

    /** O ($5) live on NB2 at one. */
    async function ordinaryLive() {
      const { s, v, card } = await cardWith(50);
      const o = await addWithPhoto(s, card, nm(s), "tokO");
      await sync(s, v, card);
      return { s, v, card, o: o.copyId as Id<"collectionCopies">, sku: `NB2-${card}-NM` };
    }

    test("a 12/50 with no photo does not take it when the pictured copy leaves", async () => {
      const { s, v, card, o, sku } = await ordinaryLive();
      await add(s, card, nm(s, { serialNumber: "12/50", minPriceCents: 9000 }));
      await sync(s, v, card);
      await gone(s, o);
      await asMadeBy(s, path);

      await sync(s, v, card);

      expect(published()).toEqual([]);
      const row = await copyLink(s, sku);
      expect(row).toMatchObject({ status: "ended" });
      expect(row?.copyId).toBeUndefined();
    });

    test("nor does a photographed one whose revision eBay would refuse", async () => {
      const { s, v, card, o, sku } = await ordinaryLive();
      const d = await addWithPhoto(s, card, nm(s, { serialNumber: "12/50", minPriceCents: 9000 }), "tokD");
      await gone(s, o);
      await asMadeBy(s, path);
      ebay.rejectItemSkus = new Set([sku]);

      await sync(s, v, card);

      expect(published()).toEqual([`NB3-${d.copyId}-NM`]);
      const row = await copyLink(s, sku);
      expect(row).toMatchObject({ status: "ended" });
      expect(row?.copyId).toBeUndefined();
    });

    /** The listing's sale takes `ordinary` and leaves the 12/50. */
    async function sellsTheOrdinaryCopy(s: S, sku: string, ordinary: Id<"collectionCopies">, serial: Id<"collectionCopies">) {
      expect((await copyLink(s, sku))?.copyId).toBeUndefined();
      expect(published()).toEqual([sku, `NB3-${serial}-NM`].sort());
      vi.useFakeTimers({ toFake: ["setTimeout"] });
      await sellOne(s, "ORD-1", sku);
      vi.clearAllTimers();
      vi.useRealTimers();
      const left = await s.t.run(async (ctx) => (await ctx.db.query("collectionCopies").collect()).map((c) => c._id));
      expect(left).not.toContain(ordinary);
      expect(left).toEqual([serial]);
    }

    test("nor while an unphotographed ordinary copy still stands behind it", async () => {
      const { s, v, card, o, sku } = await ordinaryLive();
      await add(s, card, nm(s));
      await sync(s, v, card);
      expect(quantityOf(sku)).toBe(2);
      const d = await addWithPhoto(s, card, nm(s, { serialNumber: "12/50", minPriceCents: 9000 }), "tokD");
      await gone(s, o);
      await asMadeBy(s, path);

      await sync(s, v, card);

      // NEO-973: the ordinary copy left has no photo, so NB2 comes down. It is
      // still nobody's: the 12/50 lists by itself.
      expect(published()).toEqual([`NB3-${d.copyId}-NM`]);
      const row = await copyLink(s, sku);
      expect(row).toMatchObject({ status: "ended" });
      expect(row?.copyId).toBeUndefined();
    });

    // NEO-973: a listing left with no photo comes down on the next run, so these
    // sales are the ones that arrive before it.
    test("a sale before that run takes the unphotographed ordinary copy", async () => {
      const { s, v, card, o, sku } = await ordinaryLive();
      const o2 = (await add(s, card, nm(s))).copyId as Id<"collectionCopies">;
      const d = await addWithPhoto(s, card, nm(s, { serialNumber: "12/50", minPriceCents: 9000 }), "tokD");
      await sync(s, v, card);
      await gone(s, o);
      await asMadeBy(s, path);

      await sellsTheOrdinaryCopy(s, sku, o2, d.copyId as Id<"collectionCopies">);
    });

    test("nor when the only ordinary copy has its photo removed", async () => {
      const { s, v, card, o, sku } = await ordinaryLive();
      const d = await addWithPhoto(s, card, nm(s, { serialNumber: "12/50", minPriceCents: 9000 }), "tokD");
      await sync(s, v, card);
      await s.t.run(async (ctx) => {
        const photo = (await ctx.db.query("collectionCopyPhotos").collect()).find((p) => p.copyId === o)!;
        await ctx.db.delete(photo._id);
        await ctx.db.patch(o, { hasPhotos: undefined });
      });
      await asMadeBy(s, path);

      await sellsTheOrdinaryCopy(s, sku, o, d.copyId as Id<"collectionCopies">);
    });

    test("two ordinary copies sold as two lines before one run leave it to nobody", async () => {
      const { s, v, card } = await cardWith(50);
      await addWithPhoto(s, card, nm(s, { acquiredOn: "2025-01-01", notes: "a" }), "tokFirst");
      await addWithPhoto(s, card, nm(s, { acquiredOn: "2026-01-01", notes: "b" }), "tokSecond");
      await add(s, card, nm(s, { serialNumber: "12/50", minPriceCents: 9000 }));
      await sync(s, v, card);
      const sku = `NB2-${card}-NM`;
      expect(quantityOf(sku)).toBe(2);
      await asMadeBy(s, path);

      vi.useFakeTimers({ toFake: ["setTimeout"] });
      for (const orderId of ["ORD-1", "ORD-2"]) await sellOne(s, orderId, sku);
      vi.clearAllTimers();
      vi.useRealTimers();
      expect((await copyLink(s, sku))?.pushed?.quantity).toBe(1);

      await sync(s, v, card);

      const row = await copyLink(s, sku);
      expect(row).toMatchObject({ status: "ended" });
      expect(row?.copyId).toBeUndefined();
    });
  });

  describe("a card listing that must come down comes down before the copy goes up (NEO-979)", () => {
    /** A live NB2 showing a copy that is gone; the one left lists by itself. */
    async function replaced(cards = 1) {
      const s = await setup();
      const v = await seedVariant(s.t, { cards: Array.from({ length: cards }, (_, i) => ({ number: String(i + 1) })) });
      const card = v.cardIds[0];
      await patchCard(s, card, { printRun: 50 });
      await listOnEbay(s);
      const shown = await addWithPhoto(s, card, nm(s, { acquiredOn: "2025-01-01", notes: "a" }), "tokShown");
      const other = await addWithPhoto(s, card, nm(s, { acquiredOn: "2026-01-01", notes: "b" }), "tokOther");
      await sync(s, v, card);
      await s.t.run(async (ctx) => {
        await ctx.db.delete(shown.copyId as Id<"collectionCopies">);
        await ctx.db.patch(other.copyId as Id<"collectionCopies">, { serialNumber: "12/50" });
      });
      return { s, v, card, sku: `NB2-${card}-NM`, own: `NB3-${other.copyId}-NM` };
    }

    test("while eBay refuses the withdraw the copy is not published and the card stays queued", async () => {
      const { s, v, card, sku, own } = await replaced();
      const real = ebay.fetch;
      vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) =>
        String(url).endsWith("/withdraw") ? Response.json({ errors: [{ errorId: 25001 }] }, { status: 400 }) : real(url, init)) as typeof fetch);

      await sync(s, v, card);

      expect(published()).toEqual([sku]);
      expect((await outbox(s)).map((r) => r.cardId)).toEqual([card]);
      expect((await record(s, v.variantId))?.problems).toEqual([expect.objectContaining({ reason: "rejected" })]);

      vi.stubGlobal("fetch", real);
      await sync(s, v, card);
      expect(published()).toEqual([own]);
      expect(await outbox(s)).toEqual([]);
    });

    test("eBay busy on another card's publish never leaves both live", async () => {
      const { s, v, card, sku } = await replaced(2);
      const second = v.cardIds[1];
      await addWithPhoto(s, second, nm(s), "tokSecond");
      const real = ebay.fetch;
      vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
        const m = /\/offer\/([^/]+)\/publish$/.exec(new URL(String(url)).pathname);
        if (m && ebay.offers.get(m[1])?.sku === `NB2-${second}-NM`) {
          return Response.json({ errors: [{ errorId: 1 }] }, { status: 429 });
        }
        return real(url, init);
      }) as typeof fetch);

      await queue(s, [{ cardId: second, variantId: v.variantId }]);
      await sync(s, v, card);

      expect((await record(s, v.variantId))?.lastError).toBe(EBAY_STEP_SAYS.publish.busy);
      expect(published()).not.toContain(sku);
      expect((await copyLink(s, sku))?.status).toBe("ended");
    });
  });

  describe("Change version: a copy's listing goes with it", () => {
    type S = Awaited<ReturnType<typeof setup>>;
    /** A live 1/1 listing on card A, then the copy is moved to card B of another checklist in the set. */
    async function moved(printRun?: number) {
      const { s, v, card } = await cardWith(1);
      const a = await addWithPhoto(s, card, nm(s, { listingLabel: "silver" }), "tokA");
      await sync(s, v, card);
      const sku = `NB3-${a.copyId}-NM`;
      const listingId = ebay.offerFor(sku)?.listingId;
      const to = await otherVersion(s, v, printRun);
      await addedWithPrice(s.t, OWNER, [to.card], () =>
        s.me.mutation(api.copyVersion.changeVersion, { copyId: a.copyId as Id<"collectionCopies">, cardId: to.card }),
      );
      await s.t.run(async (ctx) => {
        for (const row of await ctx.db.query("listingOutbox").collect()) await ctx.db.delete(row._id);
      });
      ebay.calls = [];
      const oldRun = () => sync(s, v, card);
      const newRun = () => sync(s, { ...v, variantId: to.variantId }, to.card);
      return { s, a, sku, listingId, to, oldRun, newRun };
    }
    const otherVersion = (s: S, v: Seeded, printRun?: number) =>
      s.t.run(async (ctx) => {
        const variantId = await ctx.db.insert("selectorOptions", {
          level: "variantType",
          value: "Parallel",
          parentId: v.setId,
          platformData: {},
          isCustom: false,
          children: [],
          lastUpdated: NOW,
        } as never);
        const card = await ctx.db.insert("cardChecklist", {
          selectorOptionId: variantId,
          cardNumber: "1",
          cardName: "Player 1",
          listingTitle: "2021 Topps #1 Gold",
          sportId: v.sportId,
          platformData: {},
          isCustom: false,
          sortOrder: 0,
          lastUpdated: NOW,
          ...(printRun ? { printRun } : {}),
        } as never);
        return { variantId, card };
      });

    test.each(["the new card's run first", "the old card's run first"])(
      "keeps the listing and revises it, never withdrawing it (%s)",
      async (order) => {
        const { s, sku, listingId, to, oldRun, newRun } = await moved(1);

        for (const run of order === "the new card's run first" ? [newRun, oldRun] : [oldRun, newRun]) await run();

        expect(withdraws()).toEqual([]);
        expect(published()).toEqual([sku]);
        expect(ebay.offerFor(sku)?.listingId).toBe(listingId);
        expect(ebay.items.get(sku).product.title).toBe("2021 Topps #1 Gold silver");
        expect(await copyLink(s, sku)).toMatchObject({ cardId: to.card, status: "live" });
      },
    );

    const removeCopy = (s: S, copyId: string) =>
      s.t.run(async (ctx) => {
        await ctx.db.delete(copyId as Id<"collectionCopies">);
      });

    test("the old card's run files the kept listing under the new card, so a copy gone before that run is withdrawn", async () => {
      const { s, a, sku, to, oldRun, newRun } = await moved(1);
      await oldRun();
      expect(await copyLink(s, sku)).toMatchObject({ cardId: to.card, status: "live" });
      await removeCopy(s, a.copyId);

      await newRun();

      expect(published()).toEqual([]);
      expect(await copyLink(s, sku)).toMatchObject({ status: "ended" });
    });

    test("a refused revision still files the listing under the new card, so it is withdrawn from there", async () => {
      const { s, a, sku, to, newRun } = await moved(1);
      ebay.rejectItemSkus = new Set([sku]);
      await newRun();
      expect((await record(s, to.variantId))?.problems).toEqual([expect.objectContaining({ reason: "rejected" })]);
      expect(await copyLink(s, sku)).toMatchObject({ cardId: to.card, status: "live" });
      ebay.rejectItemSkus = new Set();
      await removeCopy(s, a.copyId);

      await newRun();

      expect(published()).toEqual([]);
    });

    test("a listing held titleTooLong on the new card is filed there, so it is withdrawn from there", async () => {
      const { s, a, sku, to, newRun } = await moved(1);
      await patchCard(s, to.card, { listingTitle: `2021 Topps ${"Long ".repeat(15)}#1` });
      await newRun();
      expect((await record(s, to.variantId))?.problems).toEqual([expect.objectContaining({ reason: "titleTooLong" })]);
      expect(await copyLink(s, sku)).toMatchObject({ cardId: to.card, status: "live" });
      await removeCopy(s, a.copyId);

      await newRun();

      expect(published()).toEqual([]);
    });

    test("a condition change after the old card's run leaves exactly one live listing", async () => {
      const { s, a, oldRun, newRun } = await moved(1);
      await oldRun();
      await s.t.run(async (ctx) => {
        await ctx.db.patch(a.copyId as Id<"collectionCopies">, { condition: "Excellent" });
      });

      await newRun();

      expect(published()).toEqual([`NB3-${a.copyId}-EX`]);
    });

    test("a copy gone before the new card's first run is withdrawn", async () => {
      const { s, a, oldRun, newRun } = await moved(1);
      await removeCopy(s, a.copyId);

      await newRun();
      await oldRun();

      expect(published()).toEqual([]);
    });

    test("on a card where it no longer lists by itself, the old card's run withdraws it", async () => {
      const { sku, oldRun } = await moved();

      await oldRun();

      expect(published()).not.toContain(sku);
      expect(withdraws()).toHaveLength(1);
    });
  });
});

// NEO-973's borrowed photos and take-down beside NEO-979's own listings.
describe("eBay drain: distinct copies, borrowed photos and take-down together", () => {
  type Seeded = Awaited<ReturnType<typeof seedVariant>>;
  async function cardWith(printRun?: number) {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    const card = v.cardIds[0];
    if (printRun !== undefined) await patch(s, card, { printRun });
    await listOnEbay(s);
    const binder = (await s.me.mutation(api.collectionContainers.create, { kind: "binder", name: "Binder" })).containerId;
    return { s, v, card, binder };
  }
  const patch = (s: S, id: Id<"cardChecklist">, fields: Record<string, unknown>) =>
    s.t.run(async (ctx) => {
      await ctx.db.patch(id, fields as never);
    });
  const nm = (homeId: unknown, over: Record<string, unknown> = {}) => ({
    homeId,
    condition: "Near Mint",
    minPriceCents: 500,
    ...over,
  });
  let seq = 1;
  async function sync(s: S, v: Seeded, card: Id<"cardChecklist">) {
    seq += 1;
    await queue(s, [{ cardId: card, variantId: v.variantId, seq }]);
    await drain(s);
  }
  const published = () =>
    [...ebay.offers.values()].filter((o) => o.status === "PUBLISHED").map((o) => o.sku).sort();
  const withdraws = () => ebay.calls.filter((c) => c.path.endsWith("/withdraw"));
  const tokensOf = async (s: S, sku: string) =>
    (await links(s)).find((l) => l.sku === sku)?.images?.map((i) => i.photoToken);

  test("a 1/1 with no serial number never borrows a binder copy's photo", async () => {
    const { s, v, card, binder } = await cardWith(1);
    await addWithPhoto(s, card, nm(binder), "tokBinder");
    await add(s, card, nm(s.box));

    await sync(s, v, card);

    expect(published()).toEqual([]);
    expect((await record(s, v.variantId))?.problems).toEqual([expect.objectContaining({ reason: "noPhoto" })]);
  });

  test("the ordinary copy beside a numbered one borrows from the ordinary lender; each shows its own", async () => {
    const { s, v, card, binder } = await cardWith(50);
    await addWithPhoto(s, card, nm(binder, { serialNumber: "3/50" }), "tokSerialBinder");
    await addWithPhoto(s, card, nm(binder), "tokBinder");
    await add(s, card, nm(s.box));
    const d = await addWithPhoto(s, card, nm(s.box, { serialNumber: "12/50" }), "tokD");

    await sync(s, v, card);

    expect(published()).toEqual([`NB2-${card}-NM`, `NB3-${d.copyId}-NM`].sort());
    expect(await tokensOf(s, `NB2-${card}-NM`)).toEqual(["copy-photos/tokBinder/image.jpg"]);
    expect(await tokensOf(s, `NB3-${d.copyId}-NM`)).toEqual(["copy-photos/tokD/image.jpg"]);
  });

  /** A live NB2 of one copy that became a 1/1, then lost its photo. */
  async function handedOver() {
    const { s, v, card } = await cardWith();
    const only = await addWithPhoto(s, card, nm(s.box), "tokA");
    await sync(s, v, card);
    await patch(s, card, { printRun: 1 });
    await s.t.run(async (ctx) => {
      for (const p of await ctx.db.query("collectionCopyPhotos").collect()) await ctx.db.delete(p._id);
      await ctx.db.patch(only.copyId as Id<"collectionCopies">, { hasPhotos: undefined });
    });
    seq += 1;
    await queue(s, [{ cardId: card, variantId: v.variantId, seq }]);
    ebay.calls = [];
    return { s, v, card, only, sku: `NB2-${card}-NM` };
  }

  /** One run, running `change` after the plan and before the withdrawal. */
  async function drainWith(s: S, change: () => Promise<unknown>) {
    const base = stubCtx(s.t);
    let ran = false;
    const ctx: DrainCtx = {
      ...base,
      runQuery: (async (ref: never, args: never) => {
        if (!ran && getFunctionName(ref) === getFunctionName(internal.listingDrain.drainHeld)) {
          ran = true;
          await change();
        }
        return await (base.runQuery as (r: unknown, a: unknown) => Promise<unknown>)(ref, args);
      }) as DrainCtx["runQuery"],
    };
    await drainOwnerImpl(ctx, { ownerId: OWNER, platform: "ebay" }, { fetchPhoto, pause });
    expect(ran).toBe(true);
  }

  test("the recheck reads the card listing the copy took over, and keeps it once the photo is back", async () => {
    const { s, only, sku } = await handedOver();

    await drainWith(s, () =>
      s.t.run(async (ctx) => {
        await ctx.db.patch(only.copyId as Id<"collectionCopies">, { hasPhotos: true });
        await ctx.db.insert("collectionCopyPhotos", {
          ownerId: OWNER,
          copyId: only.copyId as Id<"collectionCopies">,
          side: "front",
          token: "tokBack",
          contentType: "image/jpeg",
          imageBytes: 1000,
          thumbBytes: 100,
          status: "live",
          since: NOW,
        });
      }),
    );

    expect(withdraws()).toEqual([]);
    expect(published()).toEqual([sku]);
  });

  test("another copy of the 1/1 arriving mid-run does not keep it: it is the first copy's", async () => {
    const { s, v, card, sku } = await handedOver();
    let second = "";

    await drainWith(s, async () => {
      second = (await addWithPhoto(s, card, nm(s.box, { notes: "the other" }), "tokB")).copyId;
    });

    expect(withdraws()).toHaveLength(1);
    expect((await links(s)).find((l) => l.sku === sku)?.status).toBe("ended");

    await sync(s, v, card);
    expect(published()).toEqual([`NB3-${second}-NM`]);
  });
});

// ── NEO-982: a listing eBay would not take down holds back the raise ──────────

describe("eBay drain: a shared listing is not raised past a copy still up by itself (NEO-982)", () => {
  /** One card /50: ordinary Near Mint copies in one listing, and one numbered copy in its own. */
  async function oneOfEach() {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    const card = v.cardIds[0];
    await s.t.run(async (ctx) => {
      await ctx.db.patch(card, { printRun: 50 } as never);
    });
    await listOnEbay(s);
    const nm = { homeId: s.box, condition: "Near Mint", minPriceCents: 500 };
    const plain = await addWithPhoto(s, card, nm, "tokPlain");
    const serial = await addWithPhoto(s, card, { ...nm, serialNumber: "1/50" }, "tokSerial");
    let seq = 1;
    const sync = async () => {
      seq += 1;
      await queue(s, [{ cardId: card, variantId: v.variantId, seq }]);
      await drain(s);
    };
    await sync();
    return { s, v, card, sync, plain, sku: `NB2-${card}-NM`, own: `NB3-${serial.copyId}-NM`, serial };
  }
  const quantityOf = (sku: string) => ebay.offerFor(sku)?.body.availableQuantity;
  const published = () =>
    [...ebay.offers.values()].filter((o) => o.status === "PUBLISHED").map((o) => o.sku).sort();
  /** The numbered copy loses its number, so it now belongs in the shared listing. */
  const clearSerial = (s: S, copyId: string) =>
    s.t.run(async (ctx) => {
      await ctx.db.patch(copyId as Id<"collectionCopies">, { serialNumber: undefined });
    });

  test("case 1: refused, the shared listing keeps its quantity and the card stays queued; then both land", async () => {
    const { s, card, sync, sku, own, serial } = await oneOfEach();
    expect(published()).toEqual([sku, own].sort());
    await clearSerial(s, serial.copyId);
    ebay.withdrawRefused = true;
    ebay.calls = [];

    await sync();

    expect(quantityOf(sku)).toBe(1);
    expect(ebay.to("/sell/inventory/v1/bulk_update_price_quantity")).toEqual([]);
    expect(published()).toEqual([sku, own].sort());
    expect((await outbox(s)).map((r) => r.cardId)).toEqual([card]);

    ebay.withdrawRefused = false;
    await sync();

    expect(published()).toEqual([sku]);
    expect(quantityOf(sku)).toBe(2);
    expect(await outbox(s)).toEqual([]);
  });

  test("case 1: copies added meanwhile still go up, less the one eBay still offers by itself", async () => {
    const { s, card, sync, sku, serial, plain } = await oneOfEach();
    await clearSerial(s, serial.copyId);
    await s.t.run(async (ctx) => {
      await ctx.db.patch(plain.copyId as Id<"collectionCopies">, { quantity: 3 });
    });
    ebay.withdrawRefused = true;

    await sync();

    expect(quantityOf(sku)).toBe(3);
    expect((await links(s)).find((l) => l.sku === sku)?.pushed?.quantity).toBe(3);
    expect((await outbox(s)).map((r) => r.cardId)).toEqual([card]);

    ebay.withdrawRefused = false;
    await sync();

    expect(quantityOf(sku)).toBe(4);
  });
});

describe("eBay drain: flagging a listing that may sell twice (NEO-982)", () => {
  const WITHDRAW = "/withdraw";
  const PRICE_QTY = "/sell/inventory/v1/bulk_update_price_quantity";

  /** One card listed from `quantity` ordinary Near Mint copies (one line). */
  async function listed(quantity = 1) {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    const card = v.cardIds[0];
    await listOnEbay(s);
    const copy = await addWithPhoto(s, card, { homeId: s.box, condition: "Near Mint", minPriceCents: 500, quantity }, "tokA");
    let seq = 1;
    const sync = async () => {
      seq += 1;
      await queue(s, [{ cardId: card, variantId: v.variantId, seq }]);
      await drain(s);
    };
    await sync();
    const sku = `NB2-${card}-NM`;
    const link = async () => (await links(s)).find((l) => l.sku === sku)!;
    const setQuantity = (n: number) =>
      s.t.run(async (ctx) => {
        await ctx.db.patch(copy.copyId as Id<"collectionCopies">, { quantity: n });
      });
    const problems = async () => (await record(s, v.variantId))?.problems ?? [];
    return { s, v, card, copy, sync, sku, link, setQuantity, problems };
  }
  const realFetch = () => vi.stubGlobal("fetch", ebay.fetch);

  test.each([400, 403])("a take-down refused with a %i is flagged up, with eBay's line, and unflagged when it lands", async (status) => {
    const { sync, link, setQuantity, problems, s } = await listed();
    await setQuantity(0);
    failPath(WITHDRAW, status);

    await sync();

    const first = await link();
    expect(first).toMatchObject({ status: "live", stuck: { kind: "up", reason: "RAW-EBAY-TEXT." } });
    expect(await problems()).toEqual([expect.objectContaining({ reason: "rejected", stillUp: true })]);

    // A repeat keeps the first refusal's time and is not a push.
    vi.setSystemTime(Date.now() + 60_000);
    await sync();
    expect((await link()).stuck?.at).toBe(first.stuck?.at);
    expect((await link()).lastPushedAt).toBe(first.lastPushedAt);

    vi.stubGlobal("fetch", ebay.fetch);
    await sync();
    expect(await link()).toMatchObject({ status: "ended" });
    expect((await link()).stuck).toBeUndefined();
    expect(await outbox(s)).toEqual([]);
  });

  test.each([401, 404, 429, 500, 503])("a take-down answered %i flags nothing", async (status) => {
    const { sync, link, setQuantity, problems } = await listed();
    await setQuantity(0);
    failPath(WITHDRAW, status);

    await sync();

    expect((await link()).stuck).toBeUndefined();
    expect((await problems()).filter((p) => p.stillUp)).toEqual([]);
  });

  test("a take-down that times out flags nothing", async () => {
    const { sync, link, setQuantity } = await listed();
    await setQuantity(0);
    vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
      if (new URL(String(url)).pathname.endsWith(WITHDRAW)) throw new DOMException("slow", "TimeoutError");
      return ebay.fetch(url, init);
    }) as typeof fetch);

    await sync();

    expect(await link()).toMatchObject({ status: "live" });
    expect((await link()).stuck).toBeUndefined();
  });

  test("a refused quantity drop on an ordinary card is flagged over, and unflagged when it lands", async () => {
    const { sync, sku, link, setQuantity, problems } = await listed(2);
    await setQuantity(1);
    ebay.rejectQuantitySkus = new Set([sku]);

    await sync();

    expect(await link()).toMatchObject({ status: "live", pushed: { quantity: 2 }, stuck: { kind: "over", quantity: 1 } });
    expect(await problems()).toEqual([expect.objectContaining({ reason: "rejected", stillUp: true })]);

    ebay.rejectQuantitySkus = new Set();
    await sync();
    expect((await link()).pushed?.quantity).toBe(1);
    expect((await link()).stuck).toBeUndefined();
  });

  test("a quantity entry answered 500, or left out of the answer, flags nothing", async () => {
    for (const entry of [(sku: string) => [{ sku, statusCode: 500 }], () => []]) {
      const { sync, sku, link, setQuantity } = await listed(2);
      await setQuantity(1);
      vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
        if (new URL(String(url)).pathname === PRICE_QTY) return Response.json({ responses: entry(sku) });
        return ebay.fetch(url, init);
      }) as typeof fetch);

      await sync();

      expect((await link()).stuck).toBeUndefined();
      realFetch();
    }
  });

  test("a refused item on a live listing being lowered is flagged over", async () => {
    const { s, card, sync, sku, link, setQuantity, problems } = await listed(2);
    await setQuantity(1);
    await s.t.run(async (ctx) => {
      await ctx.db.patch(card, { listingTitle: "2021 Topps #1 new" } as never);
    });
    ebay.rejectItemSkus = new Set([sku]);

    await sync();

    expect(await link()).toMatchObject({ pushed: { quantity: 2 }, stuck: { kind: "over", quantity: 1 } });
    expect(await problems()).toEqual([expect.objectContaining({ reason: "rejected", stillUp: true })]);
  });

  test("a refused item on a listing not being lowered is not flagged", async () => {
    const { s, card, sync, sku, link, problems } = await listed(2);
    await s.t.run(async (ctx) => {
      await ctx.db.patch(card, { listingTitle: "2021 Topps #1 new" } as never);
    });
    ebay.rejectItemSkus = new Set([sku]);

    await sync();

    expect((await link()).stuck).toBeUndefined();
    expect((await problems()).filter((p) => p.stillUp)).toEqual([]);
  });

  test("the flag goes with no send once NB holds what eBay offers again", async () => {
    const { sync, sku, link, setQuantity } = await listed(2);
    await setQuantity(1);
    ebay.rejectQuantitySkus = new Set([sku]);
    await sync();
    expect((await link()).stuck?.kind).toBe("over");

    await setQuantity(2);
    ebay.calls = [];
    await sync();

    expect(ebay.writes()).toEqual([]);
    expect((await link()).stuck).toBeUndefined();
  });

  test("a card gone from the catalog whose take-down is refused is flagged", async () => {
    const { s, card, copy, sync, link } = await listed();
    // A card a collector holds a copy of cannot be deleted, so the copy goes first.
    await s.t.run(async (ctx) => {
      await ctx.db.delete(copy.copyId as Id<"collectionCopies">);
      await ctx.db.delete(card);
    });
    failPath(WITHDRAW, 400);

    await sync();

    expect((await link()).stuck?.kind).toBe("up");
  });

  test("a gone variant's listing that will not come down is flagged", async () => {
    const { s, v, sync, link } = await listed();
    await s.t.run(async (ctx) => {
      await ctx.db.delete(v.variantId);
    });
    failPath(WITHDRAW, 400);

    await sync();

    expect((await link()).stuck?.kind).toBe("up");
  });

  /** The reads of an offer by SKU. */
  const offerReads = () => ebay.calls.filter((c) => c.method === "GET" && c.path === "/sell/inventory/v1/offer");
  type Listed = Awaited<ReturnType<typeof listed>>;
  /** The last copy has sold and eBay refuses the take-down with the 400 its contract lists for an offer that is gone. */
  const soldOutRefused = async (
    arrange: (offer: Offer) => void,
    before: (l: Listed) => Promise<unknown> = async () => {},
  ) => {
    const l = await listed();
    await before(l);
    await l.setQuantity(0);
    arrange(ebay.offerFor(l.sku)!);
    failPath(WITHDRAW, 400, 25713);
    ebay.calls = [];
    await l.sync();
    return l;
  };
  const unpublish = (offer: Offer) => {
    offer.status = "UNPUBLISHED";
    delete offer.listingId;
  };
  /** The ways eBay shows the listing is down. */
  const DOWN: ReadonlyArray<[string, (offer: Offer) => void]> = [
    ["its listing ENDED", (o) => void (o.listingStatus = "ENDED")],
    ["its listing EBAY_ENDED", (o) => void (o.listingStatus = "EBAY_ENDED")],
    ["the offer unpublished", unpublish],
    ["no offer (an empty list)", () => ebay.offers.clear()],
    ["no offer (a 404)", () => void (ebay.offerReadStatus = 404)],
  ];
  /** The ways it does not: still a listing, unclear, or a read that fails. */
  const NOT_DOWN: ReadonlyArray<[string, (offer: Offer) => void]> = [
    ["its listing ACTIVE", (o) => void (o.listingStatus = "ACTIVE")],
    ["its listing OUT_OF_STOCK", (o) => void (o.listingStatus = "OUT_OF_STOCK")],
    ["its listing INACTIVE", (o) => void (o.listingStatus = "INACTIVE")],
    ["its listing NOT_LISTED", (o) => void (o.listingStatus = "NOT_LISTED")],
    ["published with no listing status", (o) => void (o.listingStatus = null)],
    ["the read answered 400", () => void (ebay.offerReadStatus = 400)],
    ["the read answered 429", () => void (ebay.offerReadStatus = 429)],
    ["the read answered 500", () => void (ebay.offerReadStatus = 500)],
  ];

  test.each(DOWN)("a refused take-down with %s is already ended: no flag, no problem", async (_name, arrange) => {
    const { s, v, link, problems } = await soldOutRefused(arrange);

    expect(await link()).toMatchObject({ status: "ended", pushed: { quantity: 0 } });
    expect((await link()).stuck).toBeUndefined();
    expect(await problems()).toEqual([]);
    expect((await record(s, v.variantId))?.counts).toMatchObject({ zeroed: 1, skipped: 0 });
    expect(await outbox(s)).toEqual([]);
    expect(offerReads()).toHaveLength(1);
  });

  test.each(NOT_DOWN)("a refused take-down with %s is flagged", async (_name, arrange) => {
    const { link, problems } = await soldOutRefused(arrange);

    expect(await link()).toMatchObject({ status: "live", stuck: { kind: "up" } });
    expect(await problems()).toEqual([expect.objectContaining({ stillUp: true })]);
    expect(offerReads()).toHaveLength(1);
  });

  // One listing: with no later call to meet the dead session, only the read back can stop the run.
  test.each([
    ["a variant's take-down", false],
    ["a gone variant's take-down", true],
  ])("%s refused and its read back answered 401: flagged, and the run stops signed out", async (_name, gone) => {
    const { s, v, link, setQuantity } = await listed();
    await setQuantity(0);
    if (gone) await s.t.run((ctx) => ctx.db.delete(v.variantId));
    ebay.withdrawRefused = true;
    ebay.offerReadStatus = 401; // still 401 after the token refresh: eBay signed NeonBinder out
    await queue(s, [{ cardId: v.cardIds[0], variantId: v.variantId, seq: 9 }]);

    const report = await drain(s);

    expect(report.stoppedFor).toBe("signedOut");
    expect(await link()).toMatchObject({ status: "live", stuck: { kind: "up" } });
    expect(await outbox(s)).toHaveLength(1);
    // A gone variant's record says it is gone, as when the take-down itself is signed out.
    const after = await record(s, v.variantId);
    expect(after?.lastError).toBe(
      gone
        ? "This variant is gone from NeonBinder."
        : "eBay signed NeonBinder out. Connect eBay again in Profile → Credentials → eBay.",
    );
    if (!gone) expect(after?.problems).toEqual([expect.objectContaining({ stillUp: true })]);
  });

  test("a refused take-down whose read times out is flagged", async () => {
    const { link, setQuantity, sync } = await listed();
    await setQuantity(0);
    vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith(WITHDRAW)) return Response.json({ errors: [{ errorId: 25713 }] }, { status: 400 });
      if (path === "/sell/inventory/v1/offer") throw new DOMException("slow", "TimeoutError");
      return ebay.fetch(url, init);
    }) as typeof fetch);

    await sync();

    expect(await link()).toMatchObject({ status: "live", stuck: { kind: "up" } });
  });

  test("a take-down that lands reads nothing back", async () => {
    const { link, setQuantity, sync } = await listed();
    await setQuantity(0);
    ebay.calls = [];

    await sync();

    expect((await link()).status).toBe("ended");
    expect(offerReads()).toEqual([]);
  });

  test.each([404, 500])("a take-down answered %i reads nothing back", async (status) => {
    const { setQuantity, sync } = await listed();
    await setQuantity(0);
    failPath(WITHDRAW, status);
    ebay.calls = [];

    await sync();

    expect(offerReads()).toEqual([]);
  });

  test.each([
    ["ENDED", "ended", undefined],
    ["ACTIVE", "live", "up"],
  ])("a gone variant's refused take-down reads the listing back: %s", async (listingStatus, status, stuck) => {
    const { s, v, sync, link } = await listed();
    await s.t.run(async (ctx) => {
      await ctx.db.delete(v.variantId);
    });
    ebay.offers.forEach((o) => (o.listingStatus = listingStatus));
    failPath(WITHDRAW, 400, 25713);
    ebay.calls = [];

    await sync();

    expect((await link()).status).toBe(status);
    expect((await link()).stuck?.kind).toBe(stuck);
    expect(offerReads()).toHaveLength(1);
    // Kept queued only while there is something left to take down.
    expect((await outbox(s)).length).toBe(stuck ? 1 : 0);
  });

  test("after the seller marks it fixed (taken down), a full sync neither flags it again nor relists it", async () => {
    const { s, v, sync, link, setQuantity, problems } = await listed();
    await setQuantity(0);
    failPath(WITHDRAW, 400);
    await sync();

    expect(await s.me.mutation(api.stuckListings.markFixed, { platform: "ebay", linkId: (await link())._id })).toEqual({ ok: true });
    expect(await link()).toMatchObject({ status: "ended", pushed: { quantity: 0 } });
    expect(await problems()).toEqual([]);
    expect((await record(s, v.variantId))?.counts?.skipped).toBe(0);

    realFetch();
    ebay.calls = [];
    await sync();
    await drain(s, { fullVariantIds: [v.variantId] });

    expect(ebay.writes()).toEqual([]);
    expect((await link()).stuck).toBeUndefined();
  });

  test("after the seller marks it fixed (lowered), a full sync sends nothing", async () => {
    const { s, v, sync, sku, link, setQuantity } = await listed(2);
    await setQuantity(1);
    ebay.rejectQuantitySkus = new Set([sku]);
    await sync();

    expect(await s.me.mutation(api.stuckListings.markFixed, { platform: "ebay", linkId: (await link())._id })).toEqual({ ok: true });
    expect(await link()).toMatchObject({ status: "live", pushed: { quantity: 1 } });
    expect(await outbox(s)).toHaveLength(1);

    ebay.calls = [];
    await sync();
    await drain(s, { fullVariantIds: [v.variantId] });

    expect(ebay.writes()).toEqual([]);
    expect((await link()).stuck).toBeUndefined();
  });

  test("a take-down refused at zero holds back nothing else: a new numbered copy still lists (flag only)", async () => {
    const { s, card, sync, sku, link } = await listed();
    await s.t.run(async (ctx) => {
      await ctx.db.patch(card, { printRun: 50 } as never);
    });
    const numbered = await addWithPhoto(s, card, { homeId: s.box, condition: "Near Mint", minPriceCents: 500, serialNumber: "1/50" }, "tokS");
    await sync();
    const own = `NB3-${numbered.copyId}-NM`;
    await s.t.run(async (ctx) => {
      await ctx.db.delete(numbered.copyId as Id<"collectionCopies">);
    });
    const next = await addWithPhoto(s, card, { homeId: s.box, condition: "Near Mint", minPriceCents: 500, serialNumber: "2/50" }, "tokT");
    failPath(WITHDRAW, 400);

    await sync();

    expect((await links(s)).find((l) => l.sku === own)?.stuck?.kind).toBe("up");
    expect((await links(s)).find((l) => l.sku === `NB3-${next.copyId}-NM`)?.status).toBe("live");
    expect((await link()).sku).toBe(sku);
    expect((await link()).stuck).toBeUndefined();
  });
});

describe("eBay drain: a whole bulk call refused, a held raise, a moved copy (NEO-982)", () => {
  const ITEMS = "/bulk_create_or_replace_inventory_item";
  const PRICE_QTY = "/bulk_update_price_quantity";
  const TITLE = "2021 Topps #1 new";

  /** One card listed from two ordinary Near Mint copies on one line. */
  async function listedTwo() {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    const card = v.cardIds[0];
    await listOnEbay(s);
    const copy = await addWithPhoto(s, card, { homeId: s.box, condition: "Near Mint", minPriceCents: 500, quantity: 2 }, "tokA");
    let seq = 1;
    const sync = async () => {
      seq += 1;
      await queue(s, [{ cardId: card, variantId: v.variantId, seq }]);
      await drain(s);
    };
    await sync();
    const link = async () => (await links(s)).find((l) => l.sku === `NB2-${card}-NM`)!;
    const lower = () =>
      s.t.run(async (ctx) => {
        await ctx.db.patch(copy.copyId as Id<"collectionCopies">, { quantity: 1 });
      });
    const retitle = () =>
      s.t.run(async (ctx) => {
        await ctx.db.patch(card, { listingTitle: TITLE } as never);
      });
    const stillUp = async () => ((await record(s, v.variantId))?.problems ?? []).filter((p) => p.stillUp);
    return { s, v, card, sync, link, lower, retitle, stillUp };
  }

  test.each([
    ["item", ITEMS, true],
    ["price and quantity", PRICE_QTY, false],
  ])("the whole bulk %s call refused 400 with no responses flags the listing being lowered over", async (_name, path, retitled) => {
    const { sync, link, lower, retitle } = await listedTwo();
    await lower();
    if (retitled) await retitle();
    failPath(path, 400);

    await sync();

    expect(await link()).toMatchObject({ status: "live", pushed: { quantity: 2 }, stuck: { kind: "over", quantity: 1 } });
  });

  test.each([
    ["item", ITEMS, true],
    ["price and quantity", PRICE_QTY, false],
  ])("the whole bulk %s call refused for one listing keeps eBay's line", async (_name, path, retitled) => {
    const { link, lower, retitle, sync } = await listedTwo();
    await lower();
    if (retitled) await retitle();
    // A 403 carries eBay's text to the drain (a whole bulk call's 400 does not).
    failPath(path, 403);

    await sync();

    expect((await link()).stuck?.reason).toBe("RAW-EBAY-TEXT.");
  });

  test.each([
    ["item", ITEMS, true],
    ["price and quantity", PRICE_QTY, false],
  ])("the whole bulk %s call refused for several listings keeps no reason", async (_name, path, retitled) => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }, { number: "2" }] });
    await listOnEbay(s);
    const nm = { homeId: s.box, condition: "Near Mint", minPriceCents: 500, quantity: 2 };
    const copies = [await addWithPhoto(s, v.cardIds[0], nm, "tokA"), await addWithPhoto(s, v.cardIds[1], nm, "tokB")];
    const sync = async (seq: number) => {
      await queue(s, v.cardIds.map((cardId) => ({ cardId, variantId: v.variantId, seq })));
      await drain(s);
    };
    await sync(1);
    await s.t.run(async (ctx) => {
      for (const copy of copies) await ctx.db.patch(copy.copyId as Id<"collectionCopies">, { quantity: 1 });
      if (retitled) for (const id of v.cardIds) await ctx.db.patch(id, { listingTitle: TITLE } as never);
    });
    failPath(path, 403);

    await sync(2);

    const flagged = (await links(s)).map((l) => l.stuck);
    expect(flagged).toEqual([
      { kind: "over", quantity: 1, at: expect.any(Number) },
      { kind: "over", quantity: 1, at: expect.any(Number) },
    ]);
  });

  test.each([
    ["item", ITEMS, true],
    ["price and quantity", PRICE_QTY, false],
  ])("the whole bulk %s call answered 500 flags nothing", async (_name, path, retitled) => {
    const { sync, link, lower, retitle } = await listedTwo();
    await lower();
    if (retitled) await retitle();
    failPath(path, 500);

    await sync();

    expect((await link()).stuck).toBeUndefined();
  });

  test("the whole item call refused flags nothing on a listing not being lowered", async () => {
    const { sync, link, retitle } = await listedTwo();
    await retitle();
    failPath(ITEMS, 400);

    await sync();

    expect((await link()).stuck).toBeUndefined();
  });

  /** A card /50 with two ordinary copies in one listing and a numbered one in its own, then too long a title and one ordinary copy fewer. */
  async function heldSplit() {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    const card = v.cardIds[0];
    await s.t.run(async (ctx) => {
      await ctx.db.patch(card, { printRun: 50 } as never);
    });
    await listOnEbay(s);
    const nm = { homeId: s.box, condition: "Near Mint", minPriceCents: 500 };
    const plain = await addWithPhoto(s, card, { ...nm, quantity: 2 }, "tokPlain");
    await addWithPhoto(s, card, { ...nm, serialNumber: "1/50" }, "tokSerial");
    let seq = 1;
    const sync = async () => {
      seq += 1;
      await queue(s, [{ cardId: card, variantId: v.variantId, seq }]);
      await drain(s);
    };
    await sync();
    await s.t.run(async (ctx) => {
      await ctx.db.patch(card, { listingTitle: `2021 Topps ${"Long ".repeat(15)}#1` } as never);
      await ctx.db.patch(plain.copyId as Id<"collectionCopies">, { quantity: 1 });
    });
    ebay.calls = [];
    const link = async () => (await links(s)).find((l) => l.sku === `NB2-${card}-NM`)!;
    return { sync, link };
  }

  test("the reduction of a held listing refused as a whole call flags it over", async () => {
    const { sync, link } = await heldSplit();
    failPath(PRICE_QTY, 400);

    await sync();

    expect(ebay.to("/sell/inventory/v1/bulk_create_or_replace_inventory_item")).toEqual([]);
    expect(await link()).toMatchObject({ pushed: { quantity: 2 }, stuck: { kind: "over", quantity: 1 } });
  });

  test("the reduction of a held listing answered 500 flags nothing", async () => {
    const { sync, link } = await heldSplit();
    failPath(PRICE_QTY, 500);

    await sync();

    expect((await link()).stuck).toBeUndefined();
  });

  test("a refused offer replace on a listing being lowered flags it over", async () => {
    const { sync, link, lower, retitle, stillUp } = await listedTwo();
    await lower();
    await retitle();
    ebay.updateRefusal = 25001;

    await sync();

    expect(await link()).toMatchObject({ pushed: { quantity: 2 }, stuck: { kind: "over", quantity: 1 } });
    expect(await stillUp()).toEqual([expect.objectContaining({ reason: "rejected" })]);
  });

  test("case 2: one copy of two moved to another card, the reduction refused: flagged over, and the new card is listed", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }, { number: "2" }] });
    const [a, b] = v.cardIds;
    await listOnEbay(s);
    const nm = { homeId: s.box, condition: "Near Mint", minPriceCents: 500 };
    await addWithPhoto(s, a, nm, "tokOne");
    const moving = await addWithPhoto(s, a, { ...nm, notes: "the other" }, "tokTwo");
    await queue(s, [{ cardId: a, variantId: v.variantId }]);
    await drain(s);
    expect(ebay.offerFor(`NB2-${a}-NM`)?.body.availableQuantity).toBe(2);
    await addedWithPrice(s.t, OWNER, [b], () =>
      s.me.mutation(api.copyVersion.changeVersion, { copyId: moving.copyId as Id<"collectionCopies">, cardId: b }),
    );
    ebay.rejectQuantitySkus = new Set([`NB2-${a}-NM`]);

    await queue(s, [
      { cardId: a, variantId: v.variantId, seq: 2 },
      { cardId: b, variantId: v.variantId, seq: 2 },
    ]);
    await drain(s);

    expect(await linkOf(s, a, "NM")).toMatchObject({ status: "live", stuck: { kind: "over", quantity: 1 } });
    expect((await record(s, v.variantId))?.problems).toEqual([expect.objectContaining({ cardId: a, stillUp: true })]);
    expect(await linkOf(s, b, "NM")).toMatchObject({ status: "live" });
    expect(ebay.offerFor(`NB2-${b}-NM`)?.status).toBe("PUBLISHED");
  });

  test("a raise held on a Sync press with no queued row queues the stuck listing's card, so the next run holds it too", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }, { number: "2" }] });
    const [a, b] = v.cardIds;
    await s.t.run(async (ctx) => {
      await ctx.db.patch(a, { printRun: 50 } as never);
    });
    await listOnEbay(s);
    const nm = { homeId: s.box, condition: "Near Mint", minPriceCents: 500 };
    const serial = await addWithPhoto(s, a, { ...nm, serialNumber: "1/50" }, "tokSerial");
    await addWithPhoto(s, b, nm, "tokPlain");
    await queue(s, [
      { cardId: a, variantId: v.variantId },
      { cardId: b, variantId: v.variantId },
    ]);
    await drain(s);
    const own = `NB3-${serial.copyId}-NM`;
    const shared = `NB2-${b}-NM`;
    const quantity = () => ebay.offerFor(shared)?.body.availableQuantity;
    expect(ebay.offerFor(own)?.status).toBe("PUBLISHED");
    await addedWithPrice(s.t, OWNER, [b], () =>
      s.me.mutation(api.copyVersion.changeVersion, { copyId: serial.copyId as Id<"collectionCopies">, cardId: b }),
    );
    await s.t.run(async (ctx) => {
      await ctx.db.patch(serial.copyId as Id<"collectionCopies">, { serialNumber: undefined });
      for (const row of await ctx.db.query("listingOutbox").collect()) await ctx.db.delete(row._id);
    });
    ebay.withdrawRefused = true;

    await drain(s, { fullVariantIds: [v.variantId] });

    expect(quantity()).toBe(1);
    expect((await outbox(s)).map((r) => r.cardId).sort()).toEqual([a, b].sort());

    // Still refused: the next run loads the old card's listing and holds again.
    await drain(s);
    expect(quantity()).toBe(1);
    expect(ebay.offerFor(own)?.status).toBe("PUBLISHED");

    ebay.withdrawRefused = false;
    await drain(s);
    expect(ebay.offerFor(own)?.status).toBe("UNPUBLISHED");
    expect(quantity()).toBe(2);
    expect(await outbox(s)).toEqual([]);
  });

  test("flags are written 100 links a call", async () => {
    const calls: Array<{ set: Array<{ linkId: string }>; clear: string[] }> = [];
    const ctx = {
      runMutation: async (_ref: unknown, args: { set: Array<{ linkId: string }>; clear: string[] }) => {
        calls.push(args);
        return null;
      },
    } as unknown as DrainCtx;
    const set = Array.from({ length: 250 }, (_, i) => ({ linkId: `s${i}`, kind: "up" as const }));
    const clear = Array.from({ length: 120 }, (_, i) => `c${i}`);

    await recordStuck(ctx, OWNER, set, clear);

    expect(calls.map((c) => [c.set.length, c.clear.length])).toEqual([
      [100, 100],
      [100, 20],
      [50, 0],
    ]);
    expect(calls.flatMap((c) => c.set)).toEqual(set);
    expect(calls.flatMap((c) => c.clear)).toEqual(clear);

    calls.length = 0;
    await recordStuck(ctx, OWNER, []);
    expect(calls).toEqual([]);
  });
});

describe("eBay: a \"too many\" flag goes once the seller's own copies match again (NEO-982)", () => {
  const NM_COPY = { condition: "Near Mint", minPriceCents: 500 } as const;

  /** Cards listed from ordinary copies on one line each, synced once. */
  async function listedCard(quantity: number) {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    const card = v.cardIds[0];
    await listOnEbay(s);
    const copy = await addWithPhoto(s, card, { homeId: s.box, ...NM_COPY, quantity }, "tokA");
    let seq = 1;
    const sync = async () => {
      seq += 1;
      await queue(s, [{ cardId: card, variantId: v.variantId, seq }]);
      await drain(s);
    };
    await sync();
    const sku = `NB2-${card}-NM`;
    const link = async () => (await links(s)).find((l) => l.sku === sku)!;
    const stillUp = async () => ((await record(s, v.variantId))?.problems ?? []).filter((p) => p.stillUp);
    return { s, v, card, copy, sync, sku, link, stillUp };
  }

  /** The seller's own write, then whatever it scheduled. */
  async function andSettle<R>(s: S, write: () => Promise<R>): Promise<R> {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const out = await write();
      await s.t.finishAllScheduledFunctions(vi.runAllTimers);
      return out;
    } finally {
      vi.useRealTimers();
    }
  }

  /** The seller sets one line's quantity (0: removes it), answering any take-down question yes. */
  const setLine = (
    s: S,
    cardId: Id<"cardChecklist">,
    copy: { copyId: unknown },
    quantity: number,
    details: Record<string, unknown> = NM_COPY,
  ) =>
    andSettle(s, () =>
      addedWithPrice(s.t, OWNER, [cardId], async () => {
        const copyId = copy.copyId as Id<"collectionCopies">;
        if (quantity === 0) await s.me.mutation(api.collection.removeCopy, { copyId, takeDown: ["ebay"] });
        else {
          await s.me.mutation(api.collection.updateCopy, {
            copyId,
            details: { ...details, quantity } as never,
            takeDown: ["ebay"],
          });
        }
      }),
    );

  const scheduled = (s: S) =>
    s.t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect()).filter((f) => f.name.includes("recheckOverListings")),
    );

  /** Offered `offered`, lowered to `to` and refused: flagged over. */
  async function flagged(offered: number, to: number) {
    const listed = await listedCard(offered);
    await setLine(listed.s, listed.card, listed.copy, to);
    ebay.rejectQuantitySkus = new Set([listed.sku]);
    await listed.sync();
    expect(await listed.link()).toMatchObject({ pushed: { quantity: offered }, stuck: { kind: "over", quantity: to } });
    expect(await listed.stillUp()).toHaveLength(1);
    ebay.calls = [];
    return listed;
  }

  test("counting back up to what eBay offers takes the flag and its stored line off, sending nothing", async () => {
    const { s, card, copy, link, stillUp } = await flagged(2, 1);

    await setLine(s, card, copy, 2);

    expect((await link()).stuck).toBeUndefined();
    expect(await link()).toMatchObject({ status: "live", pushed: { quantity: 2 } });
    expect(await stillUp()).toEqual([]);
    expect(await s.me.query(api.stuckListings.forCard, { cardId: card })).toEqual([]);
    expect(ebay.calls).toEqual([]);
    expect(await outbox(s)).toHaveLength(1);
  });

  test("more than eBay offers clears it too", async () => {
    const { s, card, copy, link } = await flagged(2, 1);
    await setLine(s, card, copy, 5);
    expect((await link()).stuck).toBeUndefined();
  });

  test("a count still short of what eBay offers keeps it, up or down", async () => {
    const { s, card, copy, link, stillUp } = await flagged(4, 2);

    await setLine(s, card, copy, 3);
    expect((await link()).stuck?.kind).toBe("over");
    await setLine(s, card, copy, 1);
    expect((await link()).stuck?.kind).toBe("over");
    expect(await stillUp()).toHaveLength(1);
  });

  test("a copy that does not count on eBay does not clear it: in-person box, graded, or its own distinct listing", async () => {
    const { s, card, link } = await flagged(2, 1);

    await andSettle(s, () => add(s, card, { homeId: s.inPerson, ...NM_COPY }));
    expect((await link()).stuck?.kind).toBe("over");

    await andSettle(s, () => add(s, card, { homeId: s.box, ...NM_COPY, grading: { grader: "PSA", grade: "9" } }));
    expect((await link()).stuck?.kind).toBe("over");

    // Two Near Mint copies boxed now, but the serialled one lists by itself: the shared listing still counts 1.
    await s.t.run(async (ctx) => {
      await ctx.db.patch(card, { printRun: 50 } as never);
    });
    await andSettle(s, () => add(s, card, { homeId: s.box, ...NM_COPY, serialNumber: "2/50" }));
    expect((await link()).stuck?.kind).toBe("over");
  });

  test("a count NB cannot list (no price) clears nothing", async () => {
    const { s, card, copy, link } = await flagged(2, 1);

    await setLine(s, card, copy, 2, { condition: "Near Mint" });

    expect((await link()).stuck?.kind).toBe("over");
  });

  test("an `up` flag is never touched, whatever the count", async () => {
    const { s, card, copy, sync, link } = await listedCard(1);
    await setLine(s, card, copy, 0);
    failPath("/withdraw", 400);
    await sync();
    expect((await link()).stuck?.kind).toBe("up");
    vi.stubGlobal("fetch", ebay.fetch);

    await andSettle(s, () => add(s, card, { homeId: s.box, ...NM_COPY, quantity: 3 }));

    expect((await link()).stuck?.kind).toBe("up");
    expect(await scheduled(s)).toEqual([]);
  });

  test("a copy write with nothing flagged over schedules no recount", async () => {
    const { s, card, copy } = await listedCard(2);
    await setLine(s, card, copy, 1);
    expect(await scheduled(s)).toEqual([]);
  });

  test("with a second listing of the card still over, its flag and the set's stored line stay", async () => {
    const { s, card, copy, sync, sku, link, stillUp } = await listedCard(2);
    const ex = { condition: "Excellent", minPriceCents: 500 };
    const exCopy = await andSettle(s, () => addWithPhoto(s, card, { homeId: s.box, ...ex, quantity: 2 }, "tokEx"));
    await sync();
    const exSku = `NB2-${card}-EX`;
    const exLink = async () => (await links(s)).find((l) => l.sku === exSku)!;
    await setLine(s, card, copy, 1);
    await setLine(s, card, exCopy, 1, ex);
    ebay.rejectQuantitySkus = new Set([sku, exSku]);
    await sync();
    expect((await link()).stuck?.kind).toBe("over");
    expect((await exLink()).stuck?.kind).toBe("over");
    const lines = (await stillUp()).length;
    expect(lines).toBeGreaterThan(0);

    await setLine(s, card, copy, 2);

    expect((await link()).stuck).toBeUndefined();
    expect((await exLink()).stuck?.kind).toBe("over");
    expect(await stillUp()).toHaveLength(lines);
  });

  const EX_COPY = { condition: "Excellent", minPriceCents: 500 } as const;

  /** The flag and the set's stored line are both still there. */
  async function keptWarning({ link, stillUp }: Pick<Awaited<ReturnType<typeof flagged>>, "link" | "stillUp">) {
    expect((await link()).stuck?.kind).toBe("over");
    expect((await stillUp()).length).toBeGreaterThan(0);
  }

  test("a copy whose condition changed, its old listing still live, keeps the flag", async () => {
    const listed = await flagged(2, 1);
    const { s, v, card, sync } = listed;
    const ex = await andSettle(s, () => addWithPhoto(s, card, { homeId: s.box, ...EX_COPY }, "tokEx"));
    await sync();
    const exSku = `NB2-${card}-EX`;
    const exLink = async () => (await links(s)).find((l) => l.sku === exSku)!;
    expect(await exLink()).toMatchObject({ status: "live", pushed: { quantity: 1 } });
    expect((await exLink()).stuck).toBeUndefined();
    expect((await record(s, v.variantId))?.problems.filter((p) => p.stillUp)).toHaveLength(1);

    await setLine(s, card, ex, 1, NM_COPY);

    await keptWarning(listed);
  });

  test("a numbered copy folded into the shared listing, its own listing still live, keeps the flag", async () => {
    const listed = await listedCard(2);
    const { s, card, copy, sync, sku, link, stillUp } = listed;
    await s.t.run(async (ctx) => {
      await ctx.db.patch(card, { printRun: 50 } as never);
    });
    const numbered = await andSettle(s, () =>
      addWithPhoto(s, card, { homeId: s.box, ...NM_COPY, serialNumber: "2/50" }, "tokSerial"),
    );
    await sync();
    const ownSku = `NB3-${numbered.copyId}-NM`;
    const ownLink = async () => (await links(s)).find((l) => l.sku === ownSku)!;
    expect(await ownLink()).toMatchObject({ status: "live", pushed: { quantity: 1 } });
    await setLine(s, card, copy, 1);
    ebay.rejectQuantitySkus = new Set([sku]);
    await sync();
    expect(await link()).toMatchObject({ pushed: { quantity: 2 }, stuck: { kind: "over", quantity: 1 } });
    expect((await ownLink()).stuck).toBeUndefined();
    expect((await stillUp()).length).toBeGreaterThan(0);

    // The serial number goes: the copy is an ordinary one now.
    await setLine(s, card, numbered, 1);

    await keptWarning(listed);
  });

  test("another live listing with no record of what it offers keeps the flag", async () => {
    const listed = await flagged(2, 1);
    const { s, card, copy } = listed;
    await s.t.run(async (ctx) => {
      await ctx.db.insert("marketplaceListingLinks", {
        ownerId: OWNER,
        platform: "ebay",
        cardId: card,
        conditionCode: "EX",
        sku: `NB2-${card}-EX`,
        status: "live",
        lastUpdated: NOW,
      });
    });

    await setLine(s, card, copy, 2);

    await keptWarning(listed);
  });

  test("a second live listing offering exactly what NB holds does not keep the warning up", async () => {
    const { s, card, copy, sync, link, stillUp } = await flagged(2, 1);
    await andSettle(s, () => addWithPhoto(s, card, { homeId: s.box, ...EX_COPY }, "tokEx"));
    await sync();
    const exLink = async () => (await links(s)).find((l) => l.sku === `NB2-${card}-EX`)!;
    const exBefore = await exLink();
    expect(exBefore).toMatchObject({ status: "live", pushed: { quantity: 1 } });
    expect(exBefore.stuck).toBeUndefined();
    expect(await stillUp()).toHaveLength(1);

    await setLine(s, card, copy, 2);

    expect((await link()).stuck).toBeUndefined();
    expect(await stillUp()).toEqual([]);
    expect(await s.me.query(api.stuckListings.forCard, { cardId: card })).toEqual([]);
    expect(await exLink()).toEqual(exBefore);
  });

  test("an ended listing that still records a quantity, with no copy behind it, does not keep the warning up", async () => {
    const { s, card, copy, link, stillUp } = await flagged(2, 1);
    const { pushed } = await link();
    const endedId = await s.t.run(async (ctx) => {
      return await ctx.db.insert("marketplaceListingLinks", {
        ownerId: OWNER,
        platform: "ebay",
        cardId: card,
        conditionCode: "EX",
        sku: `NB2-${card}-EX`,
        status: "ended",
        pushed: { ...pushed!, quantity: 1 },
        lastUpdated: NOW,
      });
    });
    const ended = () => s.t.run(async (ctx) => await ctx.db.get(endedId));
    const endedBefore = await ended();

    await setLine(s, card, copy, 2);

    expect((await link()).stuck).toBeUndefined();
    expect(await stillUp()).toEqual([]);
    expect(await ended()).toEqual(endedBefore);
  });

  test("a listing a numbered copy has claimed counts that copy only, not the ordinary ones", async () => {
    const listed = await listedCard(1);
    const { s, v, card, copy, sync, sku, link } = listed;
    const second = await andSettle(s, () => addWithPhoto(s, card, { homeId: s.box, ...NM_COPY }, "tokB"));
    await sync();
    expect(await link()).toMatchObject({ pushed: { quantity: 2 } });
    // Both turn out to be numbered, and eBay takes neither the revision nor the drop.
    await s.t.run(async (ctx) => {
      await ctx.db.patch(card, { printRun: 50 } as never);
      await ctx.db.patch(copy.copyId as Id<"collectionCopies">, { serialNumber: "1/50", listingLabel: "silver" });
      await ctx.db.patch(second.copyId as Id<"collectionCopies">, { serialNumber: "2/50", listingLabel: "gold" });
    });
    ebay.rejectItemSkus = new Set([sku]);
    ebay.rejectQuantitySkus = new Set([sku]);
    await sync();
    expect(await link()).toMatchObject({ pushed: { quantity: 2 }, stuck: { kind: "over", quantity: 1 } });
    expect([copy.copyId, second.copyId]).toContain((await link()).copyId);
    expect((await links(s)).filter((l) => l.status === "live").map((l) => l.sku)).toEqual([sku]);

    // Two ordinary copies now: they belong on a listing of their own, not on this one.
    await andSettle(s, () => addWithPhoto(s, card, { homeId: s.box, ...NM_COPY, quantity: 2 }, "tokC"));

    expect(await scheduled(s)).not.toEqual([]);
    expect((await link()).stuck?.kind).toBe("over");
    expect((await record(s, v.variantId))?.problems.filter((p) => p.stillUp).length).toBeGreaterThan(0);
  });

  test("more flagged cards in one write than one recount takes are all recounted", async () => {
    const s = await setup();
    const numbers = Array.from({ length: 30 }, (_, i) => ({ number: String(i + 1) }));
    const { cardIds } = await seedVariant(s.t, { cards: numbers });
    await listOnEbay(s);
    for (const card of cardIds) await addWithPhoto(s, card, { homeId: s.box, ...NM_COPY });
    await s.t.run(async (ctx) => {
      for (const card of cardIds) {
        await ctx.db.insert("marketplaceListingLinks", {
          ownerId: OWNER,
          platform: "ebay",
          cardId: card,
          conditionCode: "NM",
          sku: `NB2-${card}-NM`,
          status: "live",
          pushed: {
            quantity: 1,
            priceCents: 500,
            fulfillmentPolicyId: "FP-ESE",
            paymentPolicyId: "PP-1",
            returnPolicyId: "RP-1",
            bestOffer: false,
            contentHash: "h",
          },
          stuck: { kind: "over", quantity: 1, at: NOW },
          lastUpdated: NOW,
        });
      }
    });

    await andSettle(s, () => s.t.run(async (ctx) => await scheduleOverRecheck(ctx, OWNER, cardIds)));

    expect(await scheduled(s)).toHaveLength(2);
    expect((await links(s)).filter((l) => l.stuck !== undefined)).toEqual([]);
  });
});
