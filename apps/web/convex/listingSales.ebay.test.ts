/**
 * NEO-415 — the eBay order poll (`listingSales.ts`, `pollEbaySteps` and
 * `applyEbayLine`): a sale on eBay lowers the collector's box copies exactly
 * once, guarded by NB's own link row for the SKU; a cancelled or refunded
 * order lowers nothing; an order is stored without buyer data; the cursor
 * moves only past a complete read; a sale re-queues every platform.
 *
 * `fetch` is stubbed with eBay's getOrders. The credentials layer is mocked
 * at the identity-less token entry points. No test reaches a live server.
 * convex-test ids carry no Convex checksum, so the SKU parser is relaxed here
 * (`lib/ebayListing.test.ts` pins the real one).
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import {
  EBAY_FLOOR_LEGACY_CUTOFF_MS,
  EBAY_OTHER_ORDERS_FLOOR_MS,
  INITIAL_CURSOR_GRACE_MS,
  MAX_HISTORY_PAGES,
  ORDER_READ_VERSION,
  ebayOrdersFloor,
  pollOwnerImpl,
  projectEbayOrderForRecord,
  type PollCtx,
} from "./listingSales";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import { addedWithPrice } from "../lib/testing/common-prices";
import { MAX_SHIP_GROUP } from "./lib/saleGroups";
import { copyPhotoObjectKey } from "./copyPhotos";
import { LISTED_TITLE_MAX, ordersModifiedSinceFilter, projectEbayOrder } from "./lib/ebayListing";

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

// Warm the mocked module once, before any test runs. The adapters import
// "./credentials" and convex-test's function loader imports it too, and when
// those two first imports overlap (a BSC and a SportLots side fetched together)
// vitest builds the async factory twice, and one importer can fall through to
// the REAL module, so the adapter reads a real token and the sync ends in
// "error". Vitest's own mocker says this does not work for concurrent imports.
// Awaiting it here caches the mocked module before anything can race.
await import("./credentials");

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

const OWNER = "collector_ebaysales_001";
const ME = { subject: OWNER };
const NOW = 1_700_000_000_000;
const ISO = (ms: number) => new Date(ms).toISOString();

type T = ReturnType<typeof convexTest>;

async function setup(opts: { bsc?: boolean } = {}) {
  const t = convexTest(schema, modules);
  const me = t.withIdentity(ME);
  await me.mutation(api.collectionContainers.ensureSystem, {});
  const box = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Box A" })).containerId;
  const box2 = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Box B" })).containerId;
  const inPerson = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "In person" })).containerId;
  await me.mutation(api.collectionContainers.setContainerListed, { containerId: inPerson, listed: false });
  const binder = (await me.mutation(api.collectionContainers.create, { kind: "binder", name: "Binder" })).containerId;
  const { cardId, otherCardId } = await t.run(async (ctx) => {
    const row = (level: string, value: string, parentId?: Id<"selectorOptions">) =>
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
    const set = await row("setName", "Topps", year);
    const variant = await row("variantType", "Base", set);
    const card = (n: string, bscRef?: string) =>
      ctx.db.insert("cardChecklist", {
        selectorOptionId: variant,
        cardNumber: n,
        cardName: `Player ${n}`,
        listingTitle: `Card ${n}`,
        sportId: sport,
        platformData: bscRef ? { bsc: { ref: bscRef, src: "b0" } } : {},
        sortOrder: 0,
        lastUpdated: NOW,
      } as never);
    return { cardId: await card("1", opts.bsc ? "bsc-1" : undefined), otherCardId: await card("2") };
  });
  return { t, me, box, box2, inPerson, binder, cardId, otherCardId };
}
type S = Awaited<ReturnType<typeof setup>>;

/** Starts listing on eBay (after the copies are added, so the add gate does not apply). */
async function startEbay(s: S, extra: { bsc?: boolean; readVersion?: number | null } = {}) {
  // NEO-520: a row already read under the current version (no catch-up rewind), unless a test says otherwise.
  const readVersion = extra.readVersion === undefined ? ORDER_READ_VERSION.ebay : extra.readVersion;
  await s.t.run(async (ctx) => {
    await ctx.db.insert("marketplaceListingStates", {
      ownerId: OWNER,
      platform: "ebay",
      listingStartedAt: NOW,
      lastUpdated: NOW,
      ...(readVersion !== null ? { orderReadVersion: readVersion } : {}),
    });
    if (extra.bsc) {
      await ctx.db.insert("marketplaceListingStates", { ownerId: OWNER, platform: "bsc", listingStartedAt: NOW, lastUpdated: NOW });
    }
    await ctx.db.insert("userProfiles", {
      userId: OWNER,
      siteCredentials: [
        { site: "ebay", hasCredentials: true },
        ...(extra.bsc ? [{ site: "buysportscards", hasCredentials: true }] : []),
      ],
    } as never);
  });
}

// NEO-844: a card goes into a box only with the owner's common price in place at
// the add; it is taken back after, so the copy is read as the test built it.
const add = (s: S, cardId: Id<"cardChecklist">, details: Record<string, unknown>) =>
  addedWithPrice(s.t, OWNER, [cardId], () =>
    s.me.mutation(api.collection.addLineItem, { cardId, details: { quantity: 1, ...details } as never }),
  );

const copies = (s: S, cardId: Id<"cardChecklist"> = s.cardId) =>
  s.t.run(async (ctx) =>
    (await ctx.db.query("collectionCopies").collect())
      .filter((r) => r.cardId === cardId)
      .map((r) => ({ homeId: r.homeId, quantity: r.quantity, condition: r.condition })),
  );
const totalQty = async (s: S, cardId?: Id<"cardChecklist">) => (await copies(s, cardId)).reduce((n, c) => n + c.quantity, 0);

/** NB's link row for a listing the collector has live. */
async function link(
  s: S,
  cardId: Id<"cardChecklist">,
  code: string,
  listingId: string | null = "L1",
  sku?: string,
  previousListingIds?: string[],
) {
  await s.t.run(async (ctx) => {
    await ctx.db.insert("marketplaceListingLinks", {
      ownerId: OWNER,
      platform: "ebay",
      cardId,
      conditionCode: code,
      sku: sku ?? `NB2-${cardId}-${code}`,
      offerId: "O1",
      ...(listingId !== null ? { listingId } : {}),
      status: "live",
      ...(previousListingIds ? { previousListingIds } : {}),
      lastUpdated: NOW,
    });
  });
}

interface RawOrder {
  orderId: string;
  lines: Array<{ legacyItemId: string; sku?: string; quantity?: number; cost?: string; title?: string }>;
  payment?: string;
  fulfillment?: string;
  cancel?: string;
  created?: number;
  modified?: number;
  /** NEO-810 — how many `fulfillmentHrefs` eBay lists (absolute URLs, as eBay's are). */
  hrefs?: number;
}
function raw(o: RawOrder) {
  return {
    orderId: o.orderId,
    creationDate: ISO(o.created ?? NOW + 1000),
    lastModifiedDate: ISO(o.modified ?? o.created ?? NOW + 1000),
    orderPaymentStatus: o.payment ?? "PAID",
    orderFulfillmentStatus: o.fulfillment ?? "NOT_STARTED",
    ...(o.cancel ? { cancelStatus: { cancelState: o.cancel } } : {}),
    ...(o.hrefs
      ? {
          fulfillmentHrefs: Array.from(
            { length: o.hrefs },
            (_, i) => `https://elsewhere.invalid/sell/fulfillment/v1/order/${o.orderId}/shipping_fulfillment/F${i + 1}`,
          ),
        }
      : {}),
    pricingSummary: { priceSubtotal: { value: "10.00" }, deliveryCost: { value: "1.00" }, total: { value: "11.00" } },
    buyer: { username: "buyer-handle-123" },
    fulfillmentStartInstructions: [{ shippingStep: { shipTo: { fullName: "Hidden Buyer", contactAddress: { addressLine1: "1 Private Rd" } } } }],
    lineItems: o.lines.map((l) => ({
      legacyItemId: l.legacyItemId,
      ...(l.sku !== undefined ? { sku: l.sku } : {}),
      ...(l.title !== undefined ? { title: l.title } : {}),
      quantity: l.quantity ?? 1,
      lineItemCost: { value: l.cost ?? "10.00" },
    })),
  };
}

let requests: Array<{ filter: string | null; offset: string | null; limit: string | null; auth: string }> = [];
let pages: unknown[][] = [[]];
let failPage: number | null = null;
/** When > 0 every page claims another follows. */
let alwaysMore = false;
/** NEO-810 — `shipping_fulfillment` answers by order id, every host+path the poll asked, and a switch to fail them. */
let fulfillments: Record<string, unknown> = {};
let fulfillmentCalls: string[] = [];
let failFulfillment: number | null = null;
/** A 200 whose body is not JSON (eBay's answer is unreadable). */
let garbledFulfillment = false;

function stubOrders() {
  vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url));
    const ful = /^\/sell\/fulfillment\/v1\/order\/([^/]+)\/shipping_fulfillment$/.exec(u.pathname);
    if (ful) {
      fulfillmentCalls.push(`${u.host}${u.pathname}`);
      if (failFulfillment !== null) return new Response("{}", { status: failFulfillment });
      if (garbledFulfillment) return new Response("<html>not json</html>", { status: 200 });
      const body = fulfillments[decodeURIComponent(ful[1])];
      return body === undefined ? new Response("{}", { status: 404 }) : Response.json(body);
    }
    if (u.pathname !== "/sell/fulfillment/v1/order") throw new Error(`unexpected ${u.pathname}`);
    const offset = Number(u.searchParams.get("offset"));
    requests.push({
      filter: u.searchParams.get("filter"),
      offset: u.searchParams.get("offset"),
      limit: u.searchParams.get("limit"),
      auth: ((init?.headers ?? {}) as Record<string, string>).Authorization,
    });
    const index = offset / 100;
    if (failPage === index) return new Response("{}", { status: 500 });
    const orders = pages[index] ?? (alwaysMore ? [] : []);
    const more = alwaysMore || index < pages.length - 1;
    return Response.json({ orders, ...(more ? { next: "https://next" } : {}), total: 1 });
  }) as typeof fetch);
}

function stubCtx(t: T): PollCtx {
  return {
    runQuery: ((ref: never, args: never) => (t.query as (r: unknown, a: unknown) => Promise<unknown>)(ref, args)) as PollCtx["runQuery"],
    runMutation: ((ref: never, args: never) => (t.mutation as (r: unknown, a: unknown) => Promise<unknown>)(ref, args)) as PollCtx["runMutation"],
    runAction: ((ref: never, args: never) => (t.action as (r: unknown, a: unknown) => Promise<unknown>)(ref, args)) as PollCtx["runAction"],
  };
}
const poll = (s: S) => pollOwnerImpl(stubCtx(s.t), { ownerId: OWNER, platform: "ebay" });
const sales = (s: S) => s.t.run(async (ctx) => await ctx.db.query("marketplaceSales").collect());
const state = (s: S) =>
  s.t.run(async (ctx) =>
    ctx.db
      .query("marketplaceListingStates")
      .withIndex("by_owner_platform", (q) => q.eq("ownerId", OWNER).eq("platform", "ebay"))
      .unique(),
  );

beforeEach(() => {
  requests = [];
  pages = [[]];
  failPage = null;
  alwaysMore = false;
  fulfillments = {};
  fulfillmentCalls = [];
  garbledFulfillment = false;
  failFulfillment = null;
  vi.stubEnv("EBAY_CLIENT_ID", "cid");
  vi.stubEnv("EBAY_RU_NAME", "ru");
  vi.stubEnv("EBAY_ENVIRONMENT", "sandbox");
  vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "");
  stubOrders();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const SKU = (s: S, code = "NM", cardId: Id<"cardChecklist"> = s.cardId) => `NB2-${cardId}-${code}`;

const F = EBAY_OTHER_ORDERS_FLOOR_MS;
const CUTOFF = EBAY_FLOOR_LEGACY_CUTOFF_MS;
const DAY = 24 * 60 * 60 * 1000;
/** A moment before the legacy cutoff: a row made then is a legacy row (floor F). */
const LEGACY_NOW = F + DAY;
/**
 * Freezes `Date` for a describe block, so the state rows its tests make are
 * created at `at` whatever day the suite runs (the floor depends on it).
 */
function clockAt(at: number) {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at);
  });
  afterEach(() => {
    vi.useRealTimers();
  });
}
describe("an eBay sale lowers NB's copies", () => {
  clockAt(LEGACY_NOW);
  test("a paid order lowers the oldest matching box copy once, stores unit price and the bucket, and no buyer data", async () => {
    const s = await setup();
    await add(s, s.cardId, { homeId: s.box2, condition: "Near Mint", acquiredOn: "2026-03-01" });
    await add(s, s.cardId, { homeId: s.box, condition: "Mint", quantity: 2, acquiredOn: "2026-01-01" });
    await add(s, s.cardId, { homeId: s.binder, condition: "Near Mint", acquiredOn: "2025-01-01" });
    await startEbay(s);
    await link(s, s.cardId, "NM");
    pages = [[raw({ orderId: "ORD-1", lines: [{ legacyItemId: "L1", sku: SKU(s), quantity: 2, cost: "30.00" }] })]];

    const report = await poll(s);

    expect(report).toMatchObject({ ordersRead: 1, ordersStored: 1, linesApplied: 1, error: null });
    expect(requests[0]).toMatchObject({ limit: "100", offset: "0", auth: "Bearer tok-1" });
    // Oldest (Mint x2 in Box A) goes first; the binder copy is never for sale.
    expect(await copies(s)).toEqual(
      expect.arrayContaining([
        { homeId: s.box2, quantity: 1, condition: "Near Mint" },
        { homeId: s.binder, quantity: 1, condition: "Near Mint" },
      ]),
    );
    expect(await totalQty(s)).toBe(2);
    const [stored] = await sales(s);
    expect(stored).toMatchObject({ platform: "ebay", orderId: "ORD-1", orderNo: "ORD-1", status: "NOT_STARTED" });
    expect(stored.totals).toEqual({ subtotalCents: 1000, shippingCents: 100, totalCents: 1100 });
    expect(stored.items).toEqual([
      expect.objectContaining({ platformCardId: "L1", condition: "NM", quantity: 2, priceCents: 1500, applied: true, cardId: s.cardId }),
    ]);
    const json = JSON.stringify(stored);
    for (const pii of ["buyer-handle-123", "Hidden Buyer", "1 Private Rd"]) expect(json).not.toContain(pii);
  });

  test("polling the same order again lowers nothing more", async () => {
    const s = await setup();
    await add(s, s.cardId, { homeId: s.box, condition: "Near Mint", quantity: 3 });
    await startEbay(s);
    await link(s, s.cardId, "NM");
    pages = [[raw({ orderId: "ORD-1", lines: [{ legacyItemId: "L1", sku: SKU(s) }] })]];
    await poll(s);
    await poll(s);
    await poll(s);
    expect(await totalQty(s)).toBe(2);
    expect(await sales(s)).toHaveLength(1);
  });

  test("the bucket decides which NB conditions come off: a Very Good bucket sale takes a Good copy, never a Near Mint one", async () => {
    const s = await setup();
    await add(s, s.cardId, { homeId: s.box, condition: "Near Mint" });
    await add(s, s.cardId, { homeId: s.box, condition: "Good" });
    await startEbay(s);
    await link(s, s.cardId, "VG");
    pages = [[raw({ orderId: "ORD-1", lines: [{ legacyItemId: "L1", sku: SKU(s, "VG") }] })]];
    await poll(s);
    expect(await copies(s)).toEqual([{ homeId: s.box, quantity: 1, condition: "Near Mint" }]);
  });

  test("a sale beyond what NB holds lowers what it can and records oversold with the shortfall", async () => {
    const s = await setup();
    await add(s, s.cardId, { homeId: s.box, condition: "Near Mint" });
    await startEbay(s);
    await link(s, s.cardId, "NM");
    pages = [[raw({ orderId: "ORD-1", lines: [{ legacyItemId: "L1", sku: SKU(s), quantity: 3 }] })]];
    await poll(s);
    expect(await totalQty(s)).toBe(0);
    const [stored] = await sales(s);
    expect(stored.items[0]).toMatchObject({ applied: true, problem: "oversold", shortBy: 2 });
  });

  test("a card whose only copy sits in an in-person box, a binder, or is graded is oversold, and nothing is touched", async () => {
    const s = await setup();
    await add(s, s.cardId, { homeId: s.inPerson, condition: "Near Mint" });
    await add(s, s.cardId, { homeId: s.binder, condition: "Near Mint" });
    await add(s, s.cardId, { homeId: s.box, condition: "Near Mint" });
    await s.t.run(async (ctx) => {
      const row = (await ctx.db.query("collectionCopies").collect()).find((c) => c.homeId === s.box)!;
      await ctx.db.patch(row._id, { grading: { grader: "PSA", grade: "9" } } as never);
    });
    await startEbay(s);
    await link(s, s.cardId, "NM");
    pages = [[raw({ orderId: "ORD-1", lines: [{ legacyItemId: "L1", sku: SKU(s) }] })]];
    await poll(s);
    expect(await totalQty(s)).toBe(3);
    expect((await sales(s))[0].items[0]).toMatchObject({ problem: "oversold", shortBy: 1 });
  });
});

describe("the exactly-one guard", () => {
  clockAt(LEGACY_NOW);
  async function oneListed() {
    const s = await setup();
    await add(s, s.cardId, { homeId: s.box, condition: "Near Mint", quantity: 2 });
    await startEbay(s);
    return s;
  }

  test("a line whose eBay item id is not the one NB's link row holds is refused, lowering nothing", async () => {
    const s = await oneListed();
    await link(s, s.cardId, "NM", "L1");
    pages = [[raw({ orderId: "ORD-1", lines: [{ legacyItemId: "SOMEONE-ELSES", sku: SKU(s) }] })]];
    await poll(s);
    expect(await totalQty(s)).toBe(2);
    expect((await sales(s))[0].items[0]).toMatchObject({ applied: false, problem: "linkMismatch", cardId: s.cardId });
  });

  test("a late sale on the listing a republish replaced still routes; an id the link never held does not", async () => {
    const s = await oneListed();
    await link(s, s.cardId, "NM", "L-NEW", undefined, ["L-OLD"]);
    pages = [
      [
        raw({ orderId: "LATE", lines: [{ legacyItemId: "L-OLD", sku: SKU(s) }] }),
        raw({ orderId: "STRANGER", lines: [{ legacyItemId: "L-NEVER", sku: SKU(s) }] }),
      ],
    ];
    await poll(s);
    expect(await totalQty(s)).toBe(1);
    const byOrder = new Map((await sales(s)).map((x) => [x.orderId, x]));
    expect(byOrder.get("LATE")?.items[0]).toMatchObject({ applied: true });
    expect(byOrder.get("STRANGER")?.items[0]).toMatchObject({ applied: false, problem: "linkMismatch" });
  });

  test("a SKU with no link row is refused", async () => {
    const s = await oneListed();
    pages = [[raw({ orderId: "ORD-1", lines: [{ legacyItemId: "L1", sku: SKU(s) }] })]];
    await poll(s);
    expect(await totalQty(s)).toBe(2);
    expect((await sales(s))[0].items[0].problem).toBe("linkMismatch");
  });

  test("a link row with no listing id (never published) never matches", async () => {
    const s = await oneListed();
    await link(s, s.cardId, "NM", null);
    pages = [[raw({ orderId: "ORD-1", lines: [{ legacyItemId: "L1", sku: SKU(s) }] })]];
    await poll(s);
    expect(await totalQty(s)).toBe(2);
  });

  test("a link row that points at a different card than the SKU names is refused", async () => {
    const s = await oneListed();
    await link(s, s.otherCardId, "NM", "L1", SKU(s));
    pages = [[raw({ orderId: "ORD-1", lines: [{ legacyItemId: "L1", sku: SKU(s) }] })]];
    await poll(s);
    expect(await totalQty(s)).toBe(2);
    expect((await sales(s))[0].items[0].problem).toBe("linkMismatch");
  });

  test("a SKU naming a card that no longer exists is unmatched", async () => {
    const s = await oneListed();
    await link(s, s.otherCardId, "NM", "L1");
    await s.t.run(async (ctx) => {
      await ctx.db.delete(s.otherCardId);
    });
    pages = [[raw({ orderId: "ORD-1", lines: [{ legacyItemId: "L1", sku: SKU(s, "NM", s.otherCardId) }] })]];
    await poll(s);
    expect((await sales(s))[0].items[0]).toMatchObject({ applied: false, problem: "unmatched" });
  });

  test("a line whose SKU is not NB's is stored and refused as unmatched; a mixed order lowers only NB's line; a no-SKU line is stored too", async () => {
    const s = await oneListed();
    await link(s, s.cardId, "NM");
    const created = EBAY_OTHER_ORDERS_FLOOR_MS + 1000;
    pages = [
      [
        raw({ orderId: "FOREIGN", created, lines: [{ legacyItemId: "X1", sku: "MY-OWN-SKU", title: "Vintage lot" }, { legacyItemId: "X2" }] }),
        raw({ orderId: "MIXED", created, lines: [{ legacyItemId: "X1", sku: "MY-OWN-SKU" }, { legacyItemId: "L1", sku: SKU(s) }] }),
      ],
    ];
    const report = await poll(s);
    expect(report).toMatchObject({ ordersRead: 2, ordersStored: 2, linesApplied: 1 });
    const byOrder = new Map((await sales(s)).map((x) => [x.orderId, x]));
    expect(byOrder.get("FOREIGN")!.items).toEqual([
      expect.objectContaining({ platformCardId: "X1", condition: "", sellerSku: "MY-OWN-SKU", applied: false, problem: "unmatched", listed: { title: "Vintage lot" } }),
      expect.objectContaining({ platformCardId: "X2", condition: "", applied: false, problem: "unmatched" }),
    ]);
    expect(byOrder.get("FOREIGN")!.items[1].sellerSku).toBeUndefined();
    expect(byOrder.get("FOREIGN")!.items[1].cardId).toBeUndefined();
    const mixed = byOrder.get("MIXED")!.items;
    expect(mixed[0]).toMatchObject({ applied: false, problem: "unmatched" });
    expect(mixed[1]).toMatchObject({ applied: true, cardId: s.cardId });
    expect(await totalQty(s)).toBe(1);
  });

  test("two link rows for one SKU refuse the line instead of failing the poll", async () => {
    const s = await oneListed();
    await link(s, s.cardId, "NM", "L1");
    await link(s, s.cardId, "NM", "L1", SKU(s));
    pages = [[raw({ orderId: "ORD-1", lines: [{ legacyItemId: "L1", sku: SKU(s) }] })]];
    const report = await poll(s);
    expect(report.error).toBeNull();
    expect(await totalQty(s)).toBe(2);
    expect((await sales(s))[0].items[0].problem).toBe("linkMismatch");
  });
});

describe("cancelled, refunded and unpaid orders", () => {
  clockAt(LEGACY_NOW);
  async function listed() {
    const s = await setup();
    await add(s, s.cardId, { homeId: s.box, condition: "Near Mint", quantity: 2 });
    await startEbay(s);
    await link(s, s.cardId, "NM");
    return s;
  }
  const line = (s: S) => [{ legacyItemId: "L1", sku: SKU(s) }];

  test.each([
    ["cancelled", { cancel: "CANCELED" }, "CANCELED"],
    ["fully refunded", { payment: "FULLY_REFUNDED" }, "FULLY_REFUNDED"],
  ])("an order %s is stored but lowers nothing", async (_label, over, status) => {
    const s = await listed();
    pages = [[raw({ orderId: "ORD-1", lines: line(s), ...over })]];
    await poll(s);
    expect(await totalQty(s)).toBe(2);
    expect((await sales(s))[0]).toMatchObject({ status });
    expect((await sales(s))[0].items[0].applied).toBe(false);
  });

  test("an unpaid order waits; once it is paid the same order lowers the copy", async () => {
    const s = await listed();
    pages = [[raw({ orderId: "ORD-1", lines: line(s), payment: "PENDING" })]];
    await poll(s);
    expect(await totalQty(s)).toBe(2);
    pages = [[raw({ orderId: "ORD-1", lines: line(s), payment: "PAID", modified: NOW + 5000 })]];
    await poll(s);
    expect(await totalQty(s)).toBe(1);
    expect(await sales(s)).toHaveLength(1);
  });

  test("a partial refund leaves the sale standing", async () => {
    const s = await listed();
    pages = [[raw({ orderId: "ORD-1", lines: line(s), payment: "PARTIALLY_REFUNDED" })]];
    await poll(s);
    expect(await totalQty(s)).toBe(1);
  });

  test("an order cancelled after it was applied does not put the copy back", async () => {
    const s = await listed();
    pages = [[raw({ orderId: "ORD-1", lines: line(s) })]];
    await poll(s);
    pages = [[raw({ orderId: "ORD-1", lines: line(s), cancel: "CANCELED", modified: NOW + 9000 })]];
    await poll(s);
    expect(await totalQty(s)).toBe(1);
    expect((await sales(s))[0].status).toBe("CANCELED");
    expect((await sales(s))[0].items[0].applied).toBe(true);
  });
});

describe("paging and the cursor", () => {
  clockAt(LEGACY_NOW);
  async function listed() {
    const s = await setup();
    await add(s, s.cardId, { homeId: s.box, condition: "Near Mint", quantity: 10 });
    await startEbay(s);
    await link(s, s.cardId, "NM");
    return s;
  }
  const order = (s: S, id: string, modified: number) => raw({ orderId: id, modified, created: modified - 10, lines: [{ legacyItemId: "L1", sku: SKU(s) }] });

  test("asks for orders modified since the cursor, reads every page, and moves the cursor to the newest modification", async () => {
    const s = await listed();
    const created = Math.floor((await state(s))!._creationTime);
    const cursor = (await state(s))!._creationTime - INITIAL_CURSOR_GRACE_MS;
    pages = [[order(s, "A", created + 100)], [order(s, "B", created + 900)], [order(s, "C", created + 500)]];
    const report = await poll(s);
    expect(requests.map((r) => r.offset)).toEqual(["0", "100", "200"]);
    expect(requests[0].filter).toBe(ordersModifiedSinceFilter(cursor));
    expect(report.ordersStored).toBe(3);
    expect(await totalQty(s)).toBe(7);
    expect((await state(s))?.orderCursorAt).toBe(created + 900);
    expect((await state(s))?.lastPollError).toBeUndefined();

    // The next poll filters from the new cursor.
    requests = [];
    await poll(s);
    expect(requests[0].filter).toBe(ordersModifiedSinceFilter(created + 900));
  });

  test("a page that fails keeps the cursor where it was, reports the error, and keeps what page one applied", async () => {
    const s = await listed();
    const before = (await state(s))?.orderCursorAt;
    pages = [[order(s, "A", NOW + 100)], [order(s, "B", NOW + 200)]];
    failPage = 1;
    const report = await poll(s);
    // eBay's 500 is said in NB's words; the status lives in the structured log only.
    expect(report.error).toBe("eBay's not answering right now. Try again in a bit.");
    expect((await state(s))?.orderCursorAt).toBe(before);
    expect((await state(s))?.lastPollError).toBeTypeOf("string");
    expect(await totalQty(s)).toBe(9);
    // Retry succeeds; order A is not lowered twice.
    failPage = null;
    await poll(s);
    expect(await totalQty(s)).toBe(8);
  });

  test("a read that never ends within the page limit does not move the cursor", async () => {
    const s = await listed();
    const before = (await state(s))?.orderCursorAt;
    pages = [[order(s, "A", NOW + 100)]];
    alwaysMore = true;
    await poll(s);
    expect(requests).toHaveLength(MAX_HISTORY_PAGES);
    expect((await state(s))?.orderCursorAt).toBe(before);
  });

  test("an order eBay sends malformed is skipped with a note while the rest apply", async () => {
    const s = await listed();
    pages = [[{ orderId: 5, nonsense: true }, order(s, "OK", NOW + 100)]];
    const report = await poll(s);
    expect(report.error).toMatch(/couldn't be read/);
    expect(report.ordersStored).toBe(1);
    expect(await totalQty(s)).toBe(9);
  });

  test("an unconnected eBay (no token) fails the poll with a sentence and no write", async () => {
    const s = await listed();
    await s.t.run(async (ctx) => {
      const p = await ctx.db.query("userProfiles").first();
      await ctx.db.patch(p!._id, { siteCredentials: [] } as never);
    });
    const report = await poll(s);
    expect(report).toMatchObject({ ordersRead: 0 });
    expect(requests).toEqual([]);
  });

  test("a deployment not wired to eBay polls nothing", async () => {
    vi.stubEnv("EBAY_CLIENT_ID", "");
    const s = await listed();
    pages = [[order(s, "A", NOW + 100)]];
    const report = await poll(s);
    expect(report.ordersStored).toBe(0);
    expect(requests).toEqual([]);
  });
});

describe("a sale re-queues every platform", () => {
  clockAt(LEGACY_NOW);
  test("lowering a copy on eBay queues the card for eBay and for BuySportsCards", async () => {
    const s = await setup({ bsc: true });
    await add(s, s.cardId, { homeId: s.box, condition: "Near Mint", quantity: 2 });
    await startEbay(s, { bsc: true });
    await link(s, s.cardId, "NM");
    pages = [[raw({ orderId: "ORD-1", lines: [{ legacyItemId: "L1", sku: SKU(s) }] })]];

    await poll(s);

    const rows = await s.t.run(async (ctx) => await ctx.db.query("listingOutbox").collect());
    expect(rows.filter((r) => r.cardId === s.cardId).map((r) => r.platform).sort()).toEqual(["bsc", "ebay"]);
    await drainScheduled(s.t);
  });

  test("a card with no BSC id is queued for eBay only (eBay carries every catalog card)", async () => {
    const s = await setup({ bsc: false });
    await add(s, s.cardId, { homeId: s.box, condition: "Near Mint", quantity: 2 });
    await startEbay(s, { bsc: true });
    await link(s, s.cardId, "NM");
    pages = [[raw({ orderId: "ORD-1", lines: [{ legacyItemId: "L1", sku: SKU(s) }] })]];
    await poll(s);
    const rows = await s.t.run(async (ctx) => await ctx.db.query("listingOutbox").collect());
    expect(rows.map((r) => r.platform)).toEqual(["ebay"]);
    await drainScheduled(s.t);
  });
});

describe("the cron fan-out", () => {
  clockAt(LEGACY_NOW);
  test("pollAll schedules an eBay owner's poll when eBay is wired, and none when it is not or is paused", async () => {
    const s = await setup();
    await startEbay(s);
    const scheduledPolls = async () =>
      (await s.t.run(async (ctx) => await ctx.db.system.query("_scheduled_functions").collect())).filter(
        (f) => f.name.includes("pollOwner") && f.state.kind === "pending",
      ).length;

    vi.stubEnv("EBAY_ENVIRONMENT", "");
    expect(await s.t.mutation(internal.listingSales.pollAll, {})).toEqual({ scheduled: 0, skipped: 0 });
    vi.stubEnv("EBAY_ENVIRONMENT", "sandbox");
    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "ebay");
    expect(await s.t.mutation(internal.listingSales.pollAll, {})).toEqual({ scheduled: 0, skipped: 0 });
    expect(await scheduledPolls()).toBe(0);

    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "");
    expect(await s.t.mutation(internal.listingSales.pollAll, {})).toEqual({ scheduled: 1, skipped: 0 });
    await drainScheduled(s.t);
  });
});

// ── NEO-520: every eBay line is stored; non-NB lines are refused as unmatched ──

const OTHER = (n = 1, title?: string) => ({ legacyItemId: `X${n}`, sku: `MY-OWN-${n}`, ...(title !== undefined ? { title } : {}) });
const projected = (o: RawOrder) => {
  const p = projectEbayOrder(raw(o));
  if (!p) throw new Error("fixture order did not project");
  return p;
};

describe("the floor and the read version (NEO-520)", () => {
  test("the NEO-520 floor is 2026-11-11 00:00 US Central", () => {
    expect(EBAY_OTHER_ORDERS_FLOOR_MS).toBe(Date.UTC(2026, 10, 11, 6, 0, 0));
  });

  test("the legacy cutoff is 2026-11-13 00:00 US Central", () => {
    expect(EBAY_FLOOR_LEGACY_CUTOFF_MS).toBe(Date.UTC(2026, 10, 13, 6, 0, 0));
  });

  test("a row made before the cutoff has the fixed 11/11 floor, whenever it was made; a later row's floor is its own creation", () => {
    // Legacy rows: Jason's date, never the row's own creation (no Math.min).
    expect(ebayOrdersFloor(F - 30 * DAY)).toBe(F);
    expect(ebayOrdersFloor(F)).toBe(F);
    expect(ebayOrdersFloor(F + DAY)).toBe(F);
    expect(ebayOrdersFloor(CUTOFF - 1)).toBe(F);
    // Later rows: never read before their own connection.
    expect(ebayOrdersFloor(CUTOFF)).toBe(CUTOFF);
    expect(ebayOrdersFloor(CUTOFF + 5 * DAY)).toBe(CUTOFF + 5 * DAY);
  });

  test("eBay's order read is version 3 and BuySportsCards' stays at 1", () => {
    expect(ORDER_READ_VERSION).toEqual({ bsc: 1, ebay: 3, myslabs: 1 });
  });
});

describe("projectEbayOrderForRecord (NEO-520)", () => {
  const NB = { legacyItemId: "L1", sku: "NB2-abc-NM", title: "NB's own listing title" };

  test("an NB-SKU line keeps its bucket, SKU and unit price and carries the title; a foreign line stores an empty condition", () => {
    const out = projectEbayOrderForRecord(
      projected({ orderId: "O", created: F + 1, lines: [{ ...NB, quantity: 2, cost: "9.00" }, { ...OTHER(1, "Vintage lot"), quantity: 3, cost: "6.00" }] }),
      { otherOrdersFrom: F },
    );
    expect(out?.items).toEqual([
      { platformCardId: "L1", condition: "NM", quantity: 2, priceCents: 450, sellerSku: "NB2-abc-NM", graded: false, listed: { title: "NB's own listing title" } },
      { platformCardId: "X1", condition: "", quantity: 3, priceCents: 200, sellerSku: "MY-OWN-1", graded: false, listed: { title: "Vintage lot" } },
    ]);
  });

  test("a distinct copy's NB3 SKU is an NB line: its bucket, SKU and unit price are kept (NEO-979)", () => {
    const out = projectEbayOrderForRecord(
      projected({ orderId: "O", created: F - 400 * DAY, lines: [{ legacyItemId: "L7", sku: "NB3-abc-VG", cost: "9.00" }] }),
      { otherOrdersFrom: F },
    );
    expect(out?.items).toEqual([
      expect.objectContaining({ platformCardId: "L7", condition: "VG", priceCents: 900, sellerSku: "NB3-abc-VG" }),
    ]);
  });

  test("a line eBay sent with no SKU and no title stores neither sellerSku nor listed", () => {
    const out = projectEbayOrderForRecord(projected({ orderId: "O", created: F + 1, lines: [{ legacyItemId: "X9" }] }), { otherOrdersFrom: F });
    expect(out?.items).toEqual([{ platformCardId: "X9", condition: "", quantity: 1, priceCents: 1000, graded: false }]);
    expect("sellerSku" in out!.items[0]).toBe(false);
    expect("listed" in out!.items[0]).toBe(false);
  });

  test("an order with no readable line is null", () => {
    const empty = { ...projected({ orderId: "O", created: F + 1, lines: [OTHER()] }), lines: [] };
    expect(projectEbayOrderForRecord(empty, { otherOrdersFrom: null })).toBeNull();
  });

  test("an order of foreign lines placed before the floor is dropped; one millisecond later or exactly at it is kept", () => {
    const at = (created: number) => projectEbayOrderForRecord(projected({ orderId: "O", created, lines: [OTHER()] }), { otherOrdersFrom: F });
    expect(at(F - 1)).toBeNull();
    expect(at(F)).not.toBeNull();
    expect(at(F + 1)).not.toBeNull();
  });

  test("an order with an NB line is kept whatever its date, even years before the floor", () => {
    const old = projectEbayOrderForRecord(projected({ orderId: "O", created: F - 400 * DAY, lines: [OTHER(), NB] }), { otherOrdersFrom: F });
    expect(old?.items).toHaveLength(2);
  });

  test("no floor (null) keeps a foreign-only order of any date", () => {
    expect(projectEbayOrderForRecord(projected({ orderId: "O", created: 0 + DAY, lines: [OTHER()] }), { otherOrdersFrom: null })).not.toBeNull();
  });

  test("the floor reads the order's creation date, not its last modification", () => {
    const o = projected({ orderId: "O", created: F - DAY, modified: F + DAY, lines: [OTHER()] });
    expect(projectEbayOrderForRecord(o, { otherOrdersFrom: F })).toBeNull();
  });

  test("a SKU that only looks like NB's (not parseable) is a foreign line, and a title shaped like an NB SKU changes nothing", () => {
    const out = projectEbayOrderForRecord(
      projected({ orderId: "O", created: F + 1, lines: [{ legacyItemId: "X1", sku: "NB2-abc-ZZ", title: "NB2-abc-NM" }] }),
      { otherOrdersFrom: F },
    );
    expect(out?.items[0]).toMatchObject({ condition: "", listed: { title: "NB2-abc-NM" } });
    // Foreign only, so the floor still applies.
    expect(
      projectEbayOrderForRecord(projected({ orderId: "O", created: F - 1, lines: [{ legacyItemId: "X1", sku: "NB2-abc-ZZ", title: "NB2-abc-NM" }] }), { otherOrdersFrom: F }),
    ).toBeNull();
  });

  test("a title past the bound is not stored (dropped at the projection) while the line is", () => {
    const out = projectEbayOrderForRecord(
      projected({ orderId: "O", created: F + 1, lines: [OTHER(1, "t".repeat(LISTED_TITLE_MAX + 1))] }),
      { otherOrdersFrom: F },
    );
    expect(out?.items).toHaveLength(1);
    expect(out?.items[0].listed).toBeUndefined();
  });
});

describe("a stored eBay order that NB didn't list (NEO-520)", () => {
  clockAt(LEGACY_NOW);
  async function stocked() {
    const s = await setup();
    await add(s, s.cardId, { homeId: s.box, condition: "Near Mint", quantity: 3 });
    await startEbay(s);
    await link(s, s.cardId, "NM");
    return s;
  }

  test("a paid foreign-only order is stored with eBay's title, refused as unmatched, lowers nothing and is on the Pick List", async () => {
    const s = await stocked();
    pages = [[raw({ orderId: "ORD-X", created: F + 1000, lines: [OTHER(1, "Binder of 1990 commons")] })]];

    const report = await poll(s);

    expect(report).toMatchObject({ ordersRead: 1, ordersStored: 1, linesApplied: 0, error: null });
    expect(await totalQty(s)).toBe(3);
    const [stored] = await sales(s);
    expect(stored.items).toEqual([
      expect.objectContaining({ platformCardId: "X1", sellerSku: "MY-OWN-1", applied: false, problem: "unmatched", listed: { title: "Binder of 1990 commons" } }),
    ]);
    expect(stored.pullOpen).toBe(true);
    const open = await s.me.query(api.pickList.open, {});
    expect(open.lines).toHaveLength(1);
    expect(open.lines[0]).toMatchObject({ cantFind: "unmatched", orderNo: "ORD-X", listed: { title: "Binder of 1990 commons" }, from: [] });
    expect(open.lines[0].cardId).toBeUndefined();
  });

  test("the public sale (listSales) carries the title on a line with no card, and none on an NB line", async () => {
    const s = await stocked();
    pages = [[raw({ orderId: "ORD-M", created: F + 1000, lines: [OTHER(1, "Foreign thing"), { legacyItemId: "L1", sku: SKU(s), title: "NB card title" }] })]];
    await poll(s);
    const page = await s.me.query(api.listingSync.listSales, { paginationOpts: { numItems: 10, cursor: null } } as never);
    const [sale] = (page as { page: Array<{ items: Array<{ title?: string; cardId?: string; problem?: string }> }> }).page;
    expect(sale.items[0]).toMatchObject({ title: "Foreign thing", problem: "unmatched" });
    expect(sale.items[0].cardId).toBeUndefined();
    expect(sale.items[1]).toMatchObject({ cardId: s.cardId, title: "NB card title" });
  });

  test("a mixed paid order lowers the oldest NB copy once and leaves the foreign line unmatched", async () => {
    const s = await stocked();
    pages = [[raw({ orderId: "ORD-M", created: F + 1000, lines: [OTHER(1, "Foreign"), { legacyItemId: "L1", sku: SKU(s), title: "Mine" }] })]];
    await poll(s);
    expect(await totalQty(s)).toBe(2);
    const [stored] = await sales(s);
    expect(stored.items.map((i) => [i.applied, i.problem])).toEqual([[false, "unmatched"], [true, undefined]]);
  });

  test("re-polling the same order keeps the title and a pulledAt the seller set, and applies nothing twice", async () => {
    const s = await stocked();
    const order = () => raw({ orderId: "ORD-M", created: F + 1000, modified: F + 2000, lines: [OTHER(1, "Foreign"), { legacyItemId: "L1", sku: SKU(s) }] });
    pages = [[order()]];
    await poll(s);
    const open = await s.me.query(api.pickList.open, {});
    const foreign = open.lines.find((l) => l.cantFind === "unmatched")!;
    await s.me.mutation(api.pickList.setPulled, { ids: [foreign.id], pulled: true });
    const before = (await sales(s))[0];
    expect(before.items[0].pulledAt).toBeTypeOf("number");

    // A re-read: force the catch-up and bump the order's modification so it is not skipped.
    await s.t.run(async (ctx) => {
      const st = (await ctx.db.query("marketplaceListingStates").collect())[0];
      await ctx.db.patch(st._id, { orderReadVersion: 1 } as never);
    });
    pages = [[{ ...order(), lastModifiedDate: ISO(F + 5000) }]];
    await poll(s);
    await poll(s);

    expect(await sales(s)).toHaveLength(1);
    const after = (await sales(s))[0];
    expect(after.items[0]).toMatchObject({ listed: { title: "Foreign" }, problem: "unmatched", pulledAt: before.items[0].pulledAt });
    expect(after.items[1]).toMatchObject({ applied: true });
    expect(await totalQty(s)).toBe(2);
  });

  test("a foreign line on a cancelled order is stored but not refused, and an unpaid one waits", async () => {
    const s = await stocked();
    pages = [
      [
        raw({ orderId: "CAN", created: F + 1000, cancel: "CANCELED", lines: [OTHER(1, "Foreign")] }),
        raw({ orderId: "UNPAID", created: F + 1000, payment: "PENDING", lines: [OTHER(2, "Foreign two")] }),
      ],
    ];
    await poll(s);
    const byOrder = new Map((await sales(s)).map((x) => [x.orderId, x]));
    expect(byOrder.get("CAN")!.items[0].problem).toBeUndefined();
    expect(byOrder.get("UNPAID")!.items[0].problem).toBeUndefined();
    expect(byOrder.get("CAN")!.items[0].applied).toBe(false);
    expect(await totalQty(s)).toBe(3);
  });

  test("a link mismatch on an NB-SKU line is unchanged by the widening", async () => {
    const s = await stocked();
    pages = [[raw({ orderId: "ORD-1", created: F + 1000, lines: [{ legacyItemId: "SOMEONE-ELSES", sku: SKU(s) }, OTHER(1, "Foreign")] })]];
    await poll(s);
    const [stored] = await sales(s);
    expect(stored.items[0]).toMatchObject({ problem: "linkMismatch", cardId: s.cardId });
    expect(stored.items[1]).toMatchObject({ problem: "unmatched" });
    expect(await totalQty(s)).toBe(3);
  });

  test("an order of foreign lines placed before the floor is read but not stored; the poll still moves on", async () => {
    const s = await stocked();
    pages = [[raw({ orderId: "OLD", created: F - DAY, modified: F + 1000, lines: [OTHER(1, "Old sale")] })]];
    const report = await poll(s);
    expect(report).toMatchObject({ ordersRead: 1, ordersStored: 0, error: null });
    expect(await sales(s)).toEqual([]);
  });

  test("an order whose every line is unreadable is skipped with a note when it is in the floor; before the floor it is silent", async () => {
    const s = await stocked();
    const bad = { legacyItemId: "X1", quantity: 0 };
    pages = [[raw({ orderId: "BAD", created: F + 1000, lines: [bad] })]];
    const report = await poll(s);
    expect(await sales(s)).toEqual([]);
    expect(report.error).toMatch(/1 line\(s\) NeonBinder can't read/);

    pages = [[raw({ orderId: "BAD-OLD", created: F - DAY, lines: [bad] })]];
    const quiet = await poll(s);
    expect(quiet.error).toBeNull();
  });

  test("an order with some unreadable lines stores the rest and notes the others", async () => {
    const s = await stocked();
    pages = [[raw({ orderId: "PART", created: F + 1000, lines: [{ legacyItemId: "X1", quantity: 0 }, OTHER(2, "Readable")] })]];
    const report = await poll(s);
    expect(report.error).toMatch(/can't read; the rest were applied/);
    expect((await sales(s))[0].items).toHaveLength(1);
  });

  test("an order with a buyer and ship-to still stores none of it alongside the title", async () => {
    const s = await stocked();
    pages = [[raw({ orderId: "PII", created: F + 1000, lines: [OTHER(1, "Foreign")] })]];
    await poll(s);
    const json = JSON.stringify(await sales(s));
    for (const pii of ["buyer-handle-123", "Hidden Buyer", "1 Private Rd"]) expect(json).not.toContain(pii);
  });
});

describe("the stored title is re-checked at the store (NEO-520)", () => {
  clockAt(LEGACY_NOW);
  const record = (s: S, title: string) =>
    s.t.mutation(internal.listingSales.recordOrder, {
      ownerId: OWNER,
      platform: "ebay",
      order: {
        orderId: "DIRECT",
        orderNo: "DIRECT",
        orderDate: F + 1,
        status: "NOT_STARTED",
        totals: {},
        items: [{ platformCardId: "X1", condition: "", quantity: 1, priceCents: 100, graded: false, listed: { title } }],
      },
    } as never);

  test("a caller other than the projection gets the same bound: kept at the limit, dropped one past it", async () => {
    const s = await setup();
    await startEbay(s);
    await record(s, "t".repeat(LISTED_TITLE_MAX));
    expect((await sales(s))[0].items[0].listed?.title).toHaveLength(LISTED_TITLE_MAX);
    const s2 = await setup();
    await startEbay(s2);
    await record(s2, "t".repeat(LISTED_TITLE_MAX + 1));
    expect((await sales(s2))[0].items[0].listed).toBeUndefined();
  });
});

describe("an order stored before NEO-520 and read again with its other lines (NEO-520)", () => {
  clockAt(LEGACY_NOW);
  async function stockedWithNbOnlyOrder() {
    const s = await setup();
    await add(s, s.cardId, { homeId: s.box, condition: "Near Mint", quantity: 3 });
    await startEbay(s, { readVersion: null });
    await link(s, s.cardId, "NM");
    // The old read: only the NB line of ORD-MIX was stored and applied.
    pages = [[raw({ orderId: "ORD-MIX", created: F + 1000, lines: [{ legacyItemId: "L1", sku: SKU(s) }] })]];
    // Run the old behaviour by hand: the rewind is switched off for this first poll.
    await s.t.run(async (ctx) => {
      const st = (await ctx.db.query("marketplaceListingStates").collect())[0];
      await ctx.db.patch(st._id, { orderReadVersion: ORDER_READ_VERSION.ebay });
    });
    await poll(s);
    expect(await totalQty(s)).toBe(2);
    await s.t.run(async (ctx) => {
      const st = (await ctx.db.query("marketplaceListingStates").collect())[0];
      await ctx.db.patch(st._id, { orderReadVersion: undefined } as never);
    });
    return s;
  }

  test("the foreign line is added in front of the NB line, and the NB line is not lowered a second time", async () => {
    const s = await stockedWithNbOnlyOrder();
    pages = [
      [
        raw({
          orderId: "ORD-MIX",
          created: F + 1000,
          modified: F + 9000,
          lines: [OTHER(1, "Foreign first"), { legacyItemId: "L1", sku: SKU(s) }],
        }),
      ],
    ];
    await poll(s);
    expect(await totalQty(s)).toBe(2);
    const all = await sales(s);
    expect(all).toHaveLength(1);
    const byKey = all[0].items.map((i) => [i.platformCardId, i.applied, i.problem]);
    expect(byKey).toEqual(expect.arrayContaining([["X1", false, "unmatched"], ["L1", true, undefined]]));
    expect(all[0].items).toHaveLength(2);
  });

  test("two identical foreign lines in one order both survive as separate lines", async () => {
    const s = await setup();
    await startEbay(s);
    pages = [[raw({ orderId: "DUP", created: F + 1000, lines: [OTHER(1, "Same"), OTHER(1, "Same")] })]];
    await poll(s);
    expect((await sales(s))[0].items).toHaveLength(2);
    await poll(s);
    expect(await sales(s)).toHaveLength(1);
    expect((await sales(s))[0].items).toHaveLength(2);
    const open = await s.me.query(api.pickList.open, {});
    expect(new Set(open.lines.map((l) => l.id)).size).toBe(2);
  });
});

describe("the one-time catch-up rewind (NEO-520)", () => {
  clockAt(LEGACY_NOW);
  const stateRow = async (s: S) => (await state(s))!;
  /** A listing eBay seller whose cursor sits well past the floor. */
  async function behind(readVersion: number | null) {
    const s = await setup();
    await add(s, s.cardId, { homeId: s.box, condition: "Near Mint", quantity: 3 });
    await startEbay(s, { readVersion });
    await link(s, s.cardId, "NM");
    const floor = ebayOrdersFloor((await stateRow(s))._creationTime);
    const cursor = floor + 3 * DAY;
    const id = (await stateRow(s))._id;
    await s.t.run(async (ctx) => {
      await ctx.db.patch(id, { orderCursorAt: cursor });
    });
    return { s, floor, cursor };
  }

  test("a state row with no read version is rewound once: the first request starts at the floor, not the cursor", async () => {
    const { s, floor } = await behind(null);
    await poll(s);
    expect(requests[0].filter).toBe(ordersModifiedSinceFilter(floor));
  });

  test("a complete read stamps version 2 and moves the cursor; the next poll starts at the cursor", async () => {
    const { s, floor } = await behind(null);
    pages = [[raw({ orderId: "A", created: floor + DAY, modified: floor + 4 * DAY, lines: [OTHER(1, "Missed sale")] })]];
    await poll(s);
    expect((await stateRow(s)).orderReadVersion).toBe(ORDER_READ_VERSION.ebay);
    expect((await stateRow(s)).orderCursorAt).toBe(floor + 4 * DAY);
    requests = [];
    await poll(s);
    expect(requests[0].filter).toBe(ordersModifiedSinceFilter(floor + 4 * DAY));
  });

  test("the rewind picks up an order the old read skipped, and it is stored once", async () => {
    const { s, floor } = await behind(null);
    pages = [[raw({ orderId: "MISSED", created: floor + DAY, modified: floor + DAY, lines: [OTHER(1, "Missed sale")] })]];
    const report = await poll(s);
    expect(report.ordersStored).toBe(1);
    await poll(s);
    expect(await sales(s)).toHaveLength(1);
  });

  test("a row at the current version is not rewound", async () => {
    const { s, cursor } = await behind(ORDER_READ_VERSION.ebay);
    await poll(s);
    expect(requests[0].filter).toBe(ordersModifiedSinceFilter(cursor));
  });

  test("a cursor already earlier than the floor is never moved forward by the rewind", async () => {
    const { s, floor } = await behind(null);
    const earlier = floor - 10 * DAY;
    const id = (await stateRow(s))._id;
    await s.t.run(async (ctx) => {
      await ctx.db.patch(id, { orderCursorAt: earlier });
    });
    await poll(s);
    expect(requests[0].filter).toBe(ordersModifiedSinceFilter(earlier));
  });

  test("a failed page keeps the old version and cursor, so the next poll rewinds again", async () => {
    const { s, floor, cursor } = await behind(null);
    pages = [[raw({ orderId: "A", created: floor + DAY, lines: [OTHER(1, "x")] })], [raw({ orderId: "B", created: floor + DAY, lines: [OTHER(2, "y")] })]];
    failPage = 1;
    await poll(s);
    expect((await stateRow(s)).orderReadVersion).toBeUndefined();
    expect((await stateRow(s)).orderCursorAt).toBe(cursor);
    failPage = null;
    requests = [];
    await poll(s);
    expect(requests[0].filter).toBe(ordersModifiedSinceFilter(floor));
    expect((await stateRow(s)).orderReadVersion).toBe(ORDER_READ_VERSION.ebay);
  });

  test("a catch-up that never ends within the page limit stamps the version, keeps the stored cursor and says so; the next poll starts at the stored cursor", async () => {
    const { s, floor, cursor } = await behind(null);
    pages = [[raw({ orderId: "A", created: floor + DAY, modified: floor + 4 * DAY, lines: [OTHER(1, "x")] })]];
    alwaysMore = true;
    const report = await poll(s);
    expect(requests).toHaveLength(MAX_HISTORY_PAGES);
    expect(requests[0].filter).toBe(ordersModifiedSinceFilter(floor));
    // What it did read is kept.
    expect((await sales(s)).map((x) => x.orderId)).toEqual(["A"]);
    expect(report.error).toBe("Older eBay orders were too many to read back; NeonBinder shows them from now on.");
    expect((await stateRow(s)).lastPollError).toBe(report.error);
    expect((await stateRow(s)).orderReadVersion).toBe(ORDER_READ_VERSION.ebay);
    expect((await stateRow(s)).orderCursorAt).toBe(cursor);

    requests = [];
    alwaysMore = false;
    pages = [[]];
    await poll(s);
    expect(requests[0].filter).toBe(ordersModifiedSinceFilter(cursor));
    expect((await stateRow(s)).orderCursorAt).toBe(cursor);
  });

  test("an exhausted catch-up keeps an order's own note in front of its own", async () => {
    const { s, floor } = await behind(null);
    pages = [[raw({ orderId: "PART", created: floor + DAY, lines: [{ legacyItemId: "X1", quantity: 0 }, OTHER(2, "Readable")] })]];
    alwaysMore = true;
    const report = await poll(s);
    expect(report.error).toMatch(/^Order PART has 1 line\(s\) NeonBinder can't read; the rest were applied\. Older eBay orders were too many/);
    expect((await stateRow(s)).orderReadVersion).toBe(ORDER_READ_VERSION.ebay);
  });

  test("a read at the current version that never ends within the page limit stamps nothing and keeps the cursor", async () => {
    const { s, cursor } = await behind(ORDER_READ_VERSION.ebay);
    alwaysMore = true;
    const report = await poll(s);
    expect(report.error).toBeNull();
    expect((await stateRow(s)).orderCursorAt).toBe(cursor);
  });

  test("a failed first page stamps nothing, so the next poll rewinds again", async () => {
    const { s, floor, cursor } = await behind(null);
    failPage = 0;
    await poll(s);
    expect((await stateRow(s)).orderReadVersion).toBeUndefined();
    expect((await stateRow(s)).orderCursorAt).toBe(cursor);
    failPage = null;
    requests = [];
    await poll(s);
    expect(requests[0].filter).toBe(ordersModifiedSinceFilter(floor));
  });

  test("an old order modified after the floor, holding only foreign lines, is not stored by the catch-up", async () => {
    const { s, floor } = await behind(null);
    pages = [
      [
        raw({ orderId: "OLD-FOREIGN", created: floor - 20 * DAY, modified: floor + DAY, lines: [OTHER(1, "Old")] }),
        raw({ orderId: "OLD-NB", created: floor - 20 * DAY, modified: floor + DAY, lines: [{ legacyItemId: "L1", sku: SKU(s) }] }),
      ],
    ];
    await poll(s);
    expect((await sales(s)).map((x) => x.orderId)).toEqual(["OLD-NB"]);
  });

  test("a legacy row made weeks before 11/11 stores eBay's other orders from 11/11 on, not from its own creation", async () => {
    vi.setSystemTime(F - 30 * DAY);
    const s = await setup();
    await add(s, s.cardId, { homeId: s.box, condition: "Near Mint", quantity: 1 });
    await startEbay(s, { readVersion: null });
    const created = (await stateRow(s))._creationTime;
    expect(created).toBeLessThan(F);
    const input = await s.t.query(internal.listingSales.pollInput, { ownerId: OWNER, platform: "ebay" });
    expect(input).toMatchObject({ otherOrdersFrom: F, rewound: true });
    pages = [
      [
        raw({ orderId: "AFTER-ROW", created: created + DAY, modified: F + DAY, lines: [OTHER(1, "a")] }),
        raw({ orderId: "JUST-BEFORE", created: F - 1, modified: F + DAY, lines: [OTHER(2, "b")] }),
        raw({ orderId: "AT-FLOOR", created: F, modified: F + DAY, lines: [OTHER(3, "c")] }),
        raw({ orderId: "AFTER-FLOOR", created: F + DAY, modified: F + DAY, lines: [OTHER(4, "d")] }),
      ],
    ];
    await poll(s);
    expect((await sales(s)).map((x) => x.orderId).sort()).toEqual(["AFTER-FLOOR", "AT-FLOOR"]);
  });

  test("a row made after the cutoff never stores an order placed before its own start, rewound or not", async () => {
    vi.setSystemTime(CUTOFF + 5 * DAY);
    const s = await setup();
    await add(s, s.cardId, { homeId: s.box, condition: "Near Mint", quantity: 3 });
    await startEbay(s, { readVersion: null });
    await link(s, s.cardId, "NM");
    const created = (await stateRow(s))._creationTime;
    expect(created).toBeGreaterThanOrEqual(CUTOFF);
    const input = await s.t.query(internal.listingSales.pollInput, { ownerId: OWNER, platform: "ebay" });
    expect(input?.otherOrdersFrom).toBe(created);
    pages = [
      [
        // Placed between 11/11 and the row's start: a legacy row would keep it.
        raw({ orderId: "AFTER-1111", created: F + DAY, modified: created + 1000, lines: [OTHER(1, "a")] }),
        // eBay dates are whole milliseconds; `_creationTime` may carry a fraction.
        raw({ orderId: "JUST-BEFORE", created: Math.floor(created) - 1, modified: created + 1000, lines: [OTHER(2, "b")] }),
        raw({ orderId: "AT-START", created: Math.ceil(created), modified: created + 1000, lines: [OTHER(3, "c")] }),
        // An NB line is NB's sale whatever its date.
        raw({ orderId: "NB-OLD", created: created - DAY, modified: created + 1000, lines: [{ legacyItemId: "L1", sku: SKU(s) }] }),
      ],
    ];
    await poll(s);
    expect((await sales(s)).map((x) => x.orderId).sort()).toEqual(["AT-START", "NB-OLD"]);
  });

  test("the floor is the same before and after the version stamp, for a legacy row and a later one", async () => {
    for (const at of [LEGACY_NOW, CUTOFF + DAY]) {
      vi.setSystemTime(at);
      const s = await setup();
      await startEbay(s, { readVersion: null });
      const before = await s.t.query(internal.listingSales.pollInput, { ownerId: OWNER, platform: "ebay" });
      expect(before?.rewound).toBe(true);
      await poll(s);
      expect((await stateRow(s)).orderReadVersion).toBe(ORDER_READ_VERSION.ebay);
      // Time moves on; the row's floor does not.
      vi.setSystemTime(at + 30 * DAY);
      const after = await s.t.query(internal.listingSales.pollInput, { ownerId: OWNER, platform: "ebay" });
      expect(after?.rewound).toBe(false);
      expect(after?.otherOrdersFrom).toBe(before?.otherOrdersFrom);
      expect(after?.otherOrdersFrom).toBe(at === LEGACY_NOW ? F : (await stateRow(s))._creationTime);
    }
  });

  test("a stored foreign order whose status changes later is still read and updated after the stamp", async () => {
    const { s, floor } = await behind(null);
    const order = (payment: string, modified: number) =>
      raw({ orderId: "LATER", created: floor + DAY, modified, payment, lines: [OTHER(1, "Foreign")] });
    pages = [[order("PENDING", floor + 4 * DAY)]];
    await poll(s);
    expect((await stateRow(s)).orderReadVersion).toBe(ORDER_READ_VERSION.ebay);
    pages = [[order("PAID", floor + 5 * DAY)]];
    await poll(s);
    const [stored] = await sales(s);
    expect(stored.items[0]).toMatchObject({ problem: "unmatched" });
  });

  test("BuySportsCards is never rewound: it reports version 1 and no floor", async () => {
    const s = await setup({ bsc: true });
    await startEbay(s, { bsc: true });
    const input = await s.t.query(internal.listingSales.pollInput, { ownerId: OWNER, platform: "bsc" });
    expect(input).toMatchObject({ readVersion: 1, otherOrdersFrom: null, rewound: false });
    const bscState = await s.t.run(async (ctx) =>
      (await ctx.db.query("marketplaceListingStates").collect()).find((r) => r.platform === "bsc"),
    );
    expect(input!.cursorAt).toBe(bscState!._creationTime - INITIAL_CURSOR_GRACE_MS);
  });

  test("finishPoll stamps a version whenever it is passed, with or without a cursor, never lowers one, and never moves the cursor back", async () => {
    const s = await setup();
    await startEbay(s, { readVersion: 2 });
    await s.t.mutation(internal.listingSales.finishPoll, { ownerId: OWNER, platform: "ebay", cursorAt: NOW + 5000 });
    // No cursor: the version is stamped and the cursor stays.
    await s.t.mutation(internal.listingSales.finishPoll, { ownerId: OWNER, platform: "ebay", readVersion: 4 });
    expect((await stateRow(s)).orderReadVersion).toBe(4);
    expect((await stateRow(s)).orderCursorAt).toBe(NOW + 5000);
    await s.t.mutation(internal.listingSales.finishPoll, { ownerId: OWNER, platform: "ebay", cursorAt: NOW, readVersion: 1 });
    expect((await stateRow(s)).orderReadVersion).toBe(4);
    expect((await stateRow(s)).orderCursorAt).toBe(NOW + 5000);
    await s.t.mutation(internal.listingSales.finishPoll, { ownerId: OWNER, platform: "ebay", cursorAt: NOW + 6000, readVersion: 5 });
    expect((await stateRow(s)).orderReadVersion).toBe(5);
    // Not passed: nothing stamped.
    await s.t.mutation(internal.listingSales.finishPoll, { ownerId: OWNER, platform: "ebay", cursorAt: NOW + 7000 });
    expect((await stateRow(s)).orderReadVersion).toBe(5);
  });
});

describe("a new state row is stamped with the current read version at insert (NEO-520)", () => {
  // A legacy-era row: unstamped, it would rewind to F, well before its
  // creation less the grace, so the first filter tells the two apart.
  clockAt(LEGACY_NOW);

  /** No boxes, so the walk a real save schedules finds nothing to queue. */
  async function bare(profile: Record<string, unknown> = {}) {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      await ctx.db.insert("userProfiles", { userId: OWNER, siteCredentials: [], ...profile } as never);
    });
    return t;
  }
  /** The product's own save of an eBay sign-in (`credentials` → `listingSync.setUpListing`). */
  const save = (t: T, listing: "save" | "testOff" = "save") =>
    t.mutation(internal.userProfile.updateSiteCredentialStatus, {
      userId: OWNER,
      site: "ebay",
      hasCredentials: true,
      needsReauth: false,
      listing,
    });
  const row = (t: T) =>
    t.run(async (ctx) =>
      ctx.db
        .query("marketplaceListingStates")
        .withIndex("by_owner_platform", (q) => q.eq("ownerId", OWNER).eq("platform", "ebay"))
        .unique(),
    );

  test("a row made by a real save is stamped, and its first poll reads from its creation less the grace, not the floor", async () => {
    const t = await bare();
    await save(t);
    const made = (await row(t))!;
    expect(made.listingStartedAt).toBeTypeOf("number");
    expect(made.orderReadVersion).toBe(ORDER_READ_VERSION.ebay);
    expect(ebayOrdersFloor(made._creationTime)).toBe(F);

    const input = await t.query(internal.listingSales.pollInput, { ownerId: OWNER, platform: "ebay" });
    expect(input).toMatchObject({ rewound: false, otherOrdersFrom: F });
    await pollOwnerImpl(stubCtx(t), { ownerId: OWNER, platform: "ebay" });
    expect(requests[0].filter).toBe(ordersModifiedSinceFilter(made._creationTime - INITIAL_CURSOR_GRACE_MS));
    expect(requests[0].filter).not.toBe(ordersModifiedSinceFilter(F));
  });

  test("a row the E2E marker makes is stamped", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    const t = await bare();
    await save(t, "testOff");
    expect(await row(t)).toMatchObject({ testListingOff: true, orderReadVersion: ORDER_READ_VERSION.ebay });
  });

  test("a row made dormant on a seller conflict is stamped", async () => {
    const t = await bare({ marketplaceAccountIds: { ebayUserId: "EB-1" } });
    await t.run(async (ctx) => {
      await ctx.db.insert("marketplaceListingStates", {
        ownerId: "another-collector",
        platform: "ebay",
        listingStartedAt: NOW,
        platformAccountId: "EB-1",
        lastUpdated: NOW,
      });
    });
    await save(t);
    expect(await row(t)).toMatchObject({ dormant: "sellerConflict", orderReadVersion: ORDER_READ_VERSION.ebay });
  });
});


describe("shipping fulfilments (NEO-810)", () => {
  clockAt(LEGACY_NOW);
  async function listed() {
    const s = await setup();
    await add(s, s.cardId, { homeId: s.box, condition: "Near Mint", quantity: 10 });
    await startEbay(s);
    await link(s, s.cardId, "NM");
    return s;
  }
  const lines = (s: S) => [{ legacyItemId: "L1", sku: SKU(s) }];
  const ful = (...entries: Array<Record<string, unknown>>) => ({ fulfillments: entries, total: entries.length });
  const one = { fulfillmentId: "F1", shipmentTrackingNumber: "9400111899223197428490", shippingCarrierCode: "USPS", shippedDate: "2026-12-10T15:30:00.000Z" };

  test("an order with no fulfillmentHrefs costs no call, and stores no shipments", async () => {
    const s = await listed();
    pages = [[raw({ orderId: "ORD-1", lines: lines(s) })]];
    await poll(s);
    expect(fulfillmentCalls).toEqual([]);
    expect((await sales(s))[0].shipments).toBeUndefined();
  });

  test("an order that lists more fulfilments than NB holds is read: number, carrier case-folded and date are stored, nothing else", async () => {
    const s = await listed();
    fulfillments["ORD-1"] = ful(one, {
      fulfillmentId: "F2",
      shipmentTrackingNumber: "1Z999AA10123456784",
      shippingCarrierCode: "Ups",
      shippedDate: "2026-12-11T10:00:00Z",
      shipTo: { fullName: "Hidden Buyer" },
    });
    pages = [[raw({ orderId: "ORD-1", lines: lines(s), hrefs: 2 })]];
    await poll(s);
    expect(fulfillmentCalls).toHaveLength(1);
    expect((await sales(s))[0].shipments).toEqual([
      { trackingNumber: "9400111899223197428490", carrier: "usps", shippedAt: Date.parse("2026-12-10T15:30:00.000Z") },
      { trackingNumber: "1Z999AA10123456784", carrier: "ups", shippedAt: Date.parse("2026-12-11T10:00:00Z") },
    ]);
    expect(JSON.stringify(await sales(s))).not.toContain("Hidden Buyer");
  });

  test("the URL is built from the order id on the configured eBay host, never from a fulfillmentHrefs entry", async () => {
    const s = await listed();
    fulfillments["ORD-1"] = ful(one);
    pages = [[raw({ orderId: "ORD-1", lines: lines(s), hrefs: 1 })]];
    await poll(s);
    expect(fulfillmentCalls).toEqual(["api.sandbox.ebay.com/sell/fulfillment/v1/order/ORD-1/shipping_fulfillment"]);
    expect(fulfillmentCalls.join()).not.toContain("elsewhere.invalid");
  });

  test("an unknown carrier code is stored as other; none at all stores no carrier", async () => {
    const s = await listed();
    fulfillments["ORD-1"] = ful(
      { ...one, shippingCarrierCode: "ONTRAC" },
      { fulfillmentId: "F2", shipmentTrackingNumber: "ABCDEFGH12" },
    );
    pages = [[raw({ orderId: "ORD-1", lines: lines(s), hrefs: 2 })]];
    await poll(s);
    const [sale] = await sales(s);
    expect(sale.shipments?.[0].carrier).toBe("other");
    expect(sale.shipments?.[1]).toEqual({ trackingNumber: "ABCDEFGH12" });
  });

  test("read defensively: a missing number or a bad one drops that fulfilment; a missing body field never throws", async () => {
    const s = await listed();
    fulfillments["ORD-1"] = ful({ fulfillmentId: "F1" }, { ...one, shipmentTrackingNumber: "short" }, { ...one, shipmentTrackingNumber: 123456789012 });
    pages = [[raw({ orderId: "ORD-1", lines: lines(s), hrefs: 3 })]];
    const report = await poll(s);
    expect(report.error).toBeNull();
    expect((await sales(s))[0].shipments).toBeUndefined();
    // A body that is not the documented shape at all.
    fulfillments["ORD-2"] = { nonsense: true };
    pages = [[raw({ orderId: "ORD-2", lines: lines(s), hrefs: 1 })]];
    expect((await poll(s)).error).toBeNull();
  });

  test("at most 5 shipments are stored", async () => {
    const s = await listed();
    fulfillments["ORD-1"] = ful(...Array.from({ length: 8 }, (_, i) => ({ ...one, fulfillmentId: `F${i}`, shipmentTrackingNumber: `TRACK00000${i}` })));
    pages = [[raw({ orderId: "ORD-1", lines: lines(s), hrefs: 8 })]];
    await poll(s);
    expect((await sales(s))[0].shipments).toHaveLength(5);
  });

  test("no call when the stored shipments already cover the hrefs; one more href reads again and replaces them", async () => {
    const s = await listed();
    fulfillments["ORD-1"] = ful(one);
    pages = [[raw({ orderId: "ORD-1", lines: lines(s), hrefs: 1 })]];
    await poll(s);
    expect(fulfillmentCalls).toHaveLength(1);
    // The order is modified for another reason: same single href, nothing to read.
    pages = [[raw({ orderId: "ORD-1", lines: lines(s), hrefs: 1, modified: NOW + 50_000 })]];
    await poll(s);
    expect(fulfillmentCalls).toHaveLength(1);
    // A second package: hrefs 2 > stored 1.
    fulfillments["ORD-1"] = ful(one, { ...one, fulfillmentId: "F2", shipmentTrackingNumber: "ABCDEFGH12" });
    pages = [[raw({ orderId: "ORD-1", lines: lines(s), hrefs: 2, modified: NOW + 60_000 })]];
    await poll(s);
    expect(fulfillmentCalls).toHaveLength(2);
    expect((await sales(s))[0].shipments?.map((x) => x.trackingNumber)).toEqual(["9400111899223197428490", "ABCDEFGH12"]);
  });

  test("a failed fulfilment read holds the cursor, still stores the order, and the next poll reads it again", async () => {
    const s = await listed();
    const before = (await state(s))?.orderCursorAt;
    const base = Math.floor((await state(s))!._creationTime);
    fulfillments["ORD-1"] = ful(one);
    failFulfillment = 500;
    pages = [[raw({ orderId: "ORD-1", lines: lines(s), hrefs: 1, modified: base + 100 })]];
    const report = await poll(s);
    expect(report.error).toBeTruthy();
    expect((await state(s))?.orderCursorAt).toBe(before);
    expect((await sales(s))[0].shipments).toBeUndefined();
    expect(report.ordersStored).toBe(1);
    failFulfillment = null;
    const again = await poll(s);
    expect(again.error).toBeNull();
    expect(fulfillmentCalls.length).toBeGreaterThan(1);
    expect((await sales(s))[0].shipments).toHaveLength(1);
    expect((await state(s))?.orderCursorAt).toBe(base + 100);
  });

  test("an order eBay permanently refuses (a 4xx other than 429, or an unreadable body) is stored without shipments, noted, and does not hold the cursor", async () => {
    for (const refusal of [400, 403, "garbled"] as const) {
      const s = await listed();
      const base = Math.floor((await state(s))!._creationTime);
      fulfillments["ORD-1"] = ful(one);
      if (refusal === "garbled") garbledFulfillment = true;
      else failFulfillment = refusal;
      pages = [[raw({ orderId: "ORD-1", lines: lines(s), hrefs: 1, modified: base + 300 })]];
      const report = await poll(s);
      expect(report.error).toContain("tracking couldn't be read");
      expect(report.ordersStored).toBe(1);
      expect((await sales(s))[0].shipments).toBeUndefined();
      expect((await state(s))?.orderCursorAt).toBe(base + 300);
      failFulfillment = null;
      garbledFulfillment = false;
    }
  });

  test("a 429 holds the cursor like a 5xx does", async () => {
    const s = await listed();
    const before = (await state(s))?.orderCursorAt;
    const base = Math.floor((await state(s))!._creationTime);
    failFulfillment = 429;
    pages = [[raw({ orderId: "ORD-1", lines: lines(s), hrefs: 1, modified: base + 100 })]];
    const report = await poll(s);
    expect(report.error).toBeTruthy();
    expect(report.error).not.toContain("tracking couldn't be read");
    expect((await state(s))?.orderCursorAt).toBe(before);
  });

  test("a failed read never stamps a catch-up as exhausted", async () => {
    const s = await setup();
    await add(s, s.cardId, { homeId: s.box, condition: "Near Mint", quantity: 10 });
    await startEbay(s, { readVersion: null });
    await link(s, s.cardId, "NM");
    failFulfillment = 500;
    pages = [[raw({ orderId: "ORD-1", lines: lines(s), hrefs: 1 })]];
    alwaysMore = true;
    const report = await poll(s);
    expect(report.error).toBeTruthy();
    expect((await state(s))?.orderReadVersion).toBeUndefined();
    expect((await state(s))?.orderCursorAt).toBeUndefined();
    // Control: with no failure the same read is stamped (the catch-up ran out of pages).
    failFulfillment = null;
    fulfillments["ORD-1"] = ful(one);
    await poll(s);
    expect((await state(s))?.orderReadVersion).toBe(ORDER_READ_VERSION.ebay);
  });

  test("a 404 reads as no shipments and does not hold the cursor", async () => {
    const s = await listed();
    const base = Math.floor((await state(s))!._creationTime);
    pages = [[raw({ orderId: "ORD-1", lines: lines(s), hrefs: 1, modified: base + 200 })]];
    const report = await poll(s);
    expect(report.error).toBeNull();
    expect((await state(s))?.orderCursorAt).toBe(base + 200);
  });

  test("a re-read without shipments keeps the stored ones; the order's token is minted once", async () => {
    const s = await listed();
    fulfillments["ORD-1"] = ful(one);
    pages = [[raw({ orderId: "ORD-1", lines: lines(s), hrefs: 1 })]];
    await poll(s);
    const first = (await sales(s))[0];
    expect(first.trackPageToken).toMatch(/^[A-Za-z0-9_-]{22}$/);
    pages = [[raw({ orderId: "ORD-1", lines: lines(s), fulfillment: "FULFILLED", modified: NOW + 70_000 })]];
    await poll(s);
    const after = (await sales(s))[0];
    expect(after.shipments).toEqual(first.shipments);
    expect(after.trackPageToken).toBe(first.trackPageToken);
  });
});

describe("eBay orders sharing a tracking number (NEO-903)", () => {
  clockAt(LEGACY_NOW);
  const TRACK = "9400111899223197428490";
  const ship = (trackingNumber: string) => [{ trackingNumber }];
  const order = (orderId: string, orderDate: number, extra: Record<string, unknown> = {}) => ({
    orderId,
    orderNo: orderId,
    orderDate,
    status: "FULFILLED",
    totals: { totalCents: 100 },
    items: [{ platformCardId: `X-${orderId}`, condition: "", quantity: 1, priceCents: 100, graded: false, listed: { title: `Card of ${orderId}` } }],
    ...extra,
  });
  const record = (s: S, o: ReturnType<typeof order>, platform: "ebay" | "bsc" = "ebay") =>
    s.t.mutation(internal.listingSales.recordOrder, { ownerId: OWNER, platform, order: o } as never);
  const listSales = (s: S, numItems = 20, cursor: string | null = null) =>
    s.me.query(api.listingSync.listSales, { paginationOpts: { numItems, cursor } } as never) as Promise<{
      page: Array<{
        orderNo: string;
        amount?: { totalCents?: number; refundedCents?: number };
        combined?: { orders: Array<{ orderNo: string; amount?: unknown }> };
        shipGroupKey?: string;
      }>;
      isDone: boolean;
      continueCursor: string;
    }>;
  const ebaySetup = async () => {
    const s = await setup();
    await startEbay(s);
    return s;
  };

  test("the key is the first shipment's number upper-cased; none without a shipment; kept by a read that carries none; moved by one that does", async () => {
    const s = await ebaySetup();
    await record(s, order("A", F + 1));
    expect((await sales(s))[0].shipGroupKey).toBeUndefined();
    await record(s, order("A", F + 1, { shipments: [...ship("abcdefgh12"), ...ship("ZZZZZZZZ99")] }));
    expect((await sales(s))[0].shipGroupKey).toBe("ABCDEFGH12");
    await record(s, order("A", F + 1));
    expect((await sales(s))[0].shipGroupKey).toBe("ABCDEFGH12");
    await record(s, order("A", F + 1, { shipments: ship("QRSTUVWX34") }));
    expect((await sales(s))[0].shipGroupKey).toBe("QRSTUVWX34");
    // A row stored with shipments and no key (before the read version moved) is keyed by any later read.
    await s.t.run(async (ctx) => {
      const [row] = await ctx.db.query("marketplaceSales").collect();
      await ctx.db.patch(row._id, { shipGroupKey: undefined });
    });
    await record(s, order("A", F + 1));
    expect((await sales(s))[0].shipGroupKey).toBe("QRSTUVWX34");
  });

  test("another platform's order never carries a key, shipments or not", async () => {
    const s = await setup({ bsc: true });
    await startEbay(s, { bsc: true });
    await record(s, order("B1", F + 1, { shipments: ship(TRACK) }), "bsc");
    const rows = await sales(s);
    expect(rows).toHaveLength(1);
    expect(rows[0].platform).toBe("bsc");
    expect(rows[0].shipGroupKey).toBeUndefined();
  });

  test("two orders on one number list as one entry: head is the newest, total is the sum less the refunds, nothing else is listed", async () => {
    const s = await ebaySetup();
    await record(s, order("OLD", F + 1000, { totals: { totalCents: 253 }, shipments: ship(TRACK) }));
    await record(s, order("NEW", F + 2000, { totals: { totalCents: 424, refundedCents: 98 }, shipments: ship(TRACK.toLowerCase()) }));
    const out = await listSales(s);
    expect(out.page.map((o) => o.orderNo)).toEqual(["NEW"]);
    expect(out.page[0].amount).toEqual({ totalCents: 579, refundedCents: 98 });
    expect(out.page[0].combined?.orders.map((o) => o.orderNo)).toEqual(["NEW", "OLD"]);
    expect(JSON.stringify(out)).not.toContain("shipGroupKey");
    expect(JSON.stringify(out)).not.toContain(TRACK);
  });

  test("a member with no total leaves the combined total out, the refunds still counted", async () => {
    const s = await ebaySetup();
    await record(s, order("OLD", F + 1000, { totals: {}, shipments: ship(TRACK) }));
    await record(s, order("NEW", F + 2000, { totals: { totalCents: 424, refundedCents: 98 }, shipments: ship(TRACK) }));
    const [head] = (await listSales(s)).page;
    expect(head.amount).toEqual({ refundedCents: 98 });
  });

  test("an order alone on its number lists as today, with its own amount net of its refunds", async () => {
    const s = await ebaySetup();
    await record(s, order("ONE", F + 1000, { totals: { totalCents: 424, refundedCents: 98 }, shipments: ship(TRACK) }));
    const [only] = (await listSales(s)).page;
    expect(only.combined).toBeUndefined();
    expect(only.amount).toEqual({ totalCents: 326, refundedCents: 98 });
  });

  test("a page of one over a two-order group: one combined entry, no duplicate, and the cursor advances", async () => {
    const s = await ebaySetup();
    await record(s, order("OLD", F + 1000, { shipments: ship(TRACK) }));
    await record(s, order("NEW", F + 2000, { shipments: ship(TRACK) }));
    const first = await listSales(s, 1);
    expect(first.page.map((o) => o.orderNo)).toEqual(["NEW"]);
    expect(first.page[0].combined?.orders).toHaveLength(2);
    const second = await listSales(s, 1, first.continueCursor);
    expect(second.page).toEqual([]);
    expect(second.isDone).toBe(true);
  });

  test("the older member on a later page is dropped, so the group lists once across pages", async () => {
    const s = await ebaySetup();
    await record(s, order("OLD", F + 1000, { shipments: ship(TRACK) }));
    await record(s, order("MID", F + 1500));
    await record(s, order("NEW", F + 2000, { shipments: ship(TRACK) }));
    const first = await listSales(s, 2);
    const second = await listSales(s, 2, first.continueCursor);
    expect([...first.page, ...second.page].map((o) => o.orderNo)).toEqual(["NEW", "MID"]);
  });

  test("orders more than 30 days apart on one number list separately; orders 25 and 50 days after the first split in two (any page size)", async () => {
    const DAY = 24 * 60 * 60 * 1000;
    const apart = await ebaySetup();
    await record(apart, order("OLD", F + 1000, { shipments: ship(TRACK) }));
    await record(apart, order("NEW", F + 1000 + 31 * DAY, { shipments: ship(TRACK) }));
    const out = await listSales(apart, 20);
    expect(out.page.map((o) => o.orderNo)).toEqual(["NEW", "OLD"]);
    expect(out.page.every((o) => o.combined === undefined)).toBe(true);

    const chain = await ebaySetup();
    await record(chain, order("C0", F + 1000, { shipments: ship(TRACK) }));
    await record(chain, order("C1", F + 1000 + 25 * DAY, { shipments: ship(TRACK) }));
    await record(chain, order("C2", F + 1000 + 50 * DAY, { shipments: ship(TRACK) }));
    for (const numItems of [1, 2, 20]) {
      const seen: string[] = [];
      let cursor: string | null = null;
      for (let i = 0; i < 6; i++) {
        const page = await listSales(chain, numItems, cursor);
        for (const o of page.page) {
          seen.push(o.orderNo);
          expect(o.combined?.orders.map((m) => m.orderNo)).toEqual(o.orderNo === "C1" ? ["C1", "C0"] : undefined);
        }
        if (page.isDone) break;
        cursor = page.continueCursor;
      }
      expect(seen).toEqual(["C2", "C1"]);
    }
  });

  test("a gap splits one number into two groups, each listed once", async () => {
    const DAY = 24 * 60 * 60 * 1000;
    const s = await ebaySetup();
    await record(s, order("A", F + 1000, { shipments: ship(TRACK) }));
    await record(s, order("B", F + 1000 + 5 * DAY, { shipments: ship(TRACK) }));
    await record(s, order("C", F + 1000 + 100 * DAY, { shipments: ship(TRACK) }));
    await record(s, order("D", F + 1000 + 105 * DAY, { shipments: ship(TRACK) }));
    const out = await listSales(s, 20);
    expect(out.page.map((o) => o.orderNo)).toEqual(["D", "B"]);
    expect(out.page.map((o) => o.combined?.orders.map((m) => m.orderNo))).toEqual([["D", "C"], ["B", "A"]]);
  });

  test("a group past the cap is shown as separate orders", async () => {
    const s = await ebaySetup();
    for (let i = 0; i < MAX_SHIP_GROUP + 1; i++) await record(s, order(`O${i}`, F + 1000 + i, { shipments: ship(TRACK) }));
    const out = await listSales(s, 50);
    expect(out.page).toHaveLength(MAX_SHIP_GROUP + 1);
    expect(out.page.every((o) => o.combined === undefined)).toBe(true);
  });

  test("another owner's order on the same number is never folded in", async () => {
    const s = await ebaySetup();
    await record(s, order("MINE", F + 2000, { shipments: ship(TRACK) }));
    await s.t.run((ctx) =>
      ctx.db.insert("marketplaceSales", {
        ownerId: "someone-else",
        platform: "ebay",
        orderId: "THEIRS",
        orderNo: "THEIRS",
        orderDate: F + 1000,
        status: "FULFILLED",
        totals: { totalCents: 999 },
        items: [],
        shipments: ship(TRACK),
        shipGroupKey: TRACK,
        firstSeenAt: F,
        lastUpdated: F,
      }),
    );
    const out = await listSales(s);
    expect(out.page.map((o) => o.orderNo)).toEqual(["MINE"]);
    expect(out.page[0].combined).toBeUndefined();
    expect(JSON.stringify(out)).not.toContain("THEIRS");
  });
});

describe("the version-3 catch-up repairs a stored v2-era refunded order (NEO-903)", () => {
  clockAt(LEGACY_NOW);
  const TRACK = "9400111899223197428490";
  const ful = { fulfillments: [{ fulfillmentId: "F1", shipmentTrackingNumber: TRACK, shippingCarrierCode: "USPS" }], total: 1 };

  test("status, ship group key and refunded total are filled; nothing already applied or pulled is touched or re-applied", async () => {
    const s = await setup();
    await add(s, s.cardId, { homeId: s.box, condition: "Near Mint", quantity: 10 });
    await startEbay(s);
    await link(s, s.cardId, "NM");
    const lines = [{ legacyItemId: "L1", sku: SKU(s) }];

    // The v2 read: partly refunded, not yet fulfilled; the shipment is held.
    fulfillments["ORD-1"] = ful;
    pages = [[raw({ orderId: "ORD-1", lines, payment: "PARTIALLY_REFUNDED", hrefs: 1 })]];
    await poll(s);
    expect(await totalQty(s)).toBe(9);
    // Make the stored row what v2 left: no key, no refunded total, a line the seller already pulled.
    await s.t.run(async (ctx) => {
      const [row] = await ctx.db.query("marketplaceSales").collect();
      const { refundedCents: _r, ...totals } = row.totals;
      await ctx.db.patch(row._id, {
        shipGroupKey: undefined,
        totals,
        items: row.items.map((i) => ({ ...i, pulledAt: 4242 })),
      });
      const st = (await ctx.db.query("marketplaceListingStates").collect())[0];
      await ctx.db.patch(st._id, { orderReadVersion: 2 } as never);
    });
    const before = (await sales(s))[0];
    expect(before).toMatchObject({ status: "PARTIALLY_REFUNDED" });
    expect(before.shipGroupKey).toBeUndefined();
    expect(before.shipments).toHaveLength(1);
    const callsBefore = fulfillmentCalls.length;

    // The catch-up read: eBay now says fulfilled, still one fulfilment, and a 98 cent refund.
    pages = [
      [
        {
          ...raw({ orderId: "ORD-1", lines, payment: "PARTIALLY_REFUNDED", fulfillment: "FULFILLED", hrefs: 1, modified: NOW + 90_000 }),
          paymentSummary: { refunds: [{ refundId: "R1", refundStatus: "REFUNDED", amount: { value: "0.98" } }] },
        },
      ],
    ];
    await poll(s);

    const after = (await sales(s))[0];
    expect(await sales(s)).toHaveLength(1);
    expect(after.status).toBe("PARTIALLY_REFUNDED_FULFILLED");
    expect(after.shipGroupKey).toBe(TRACK);
    expect(after.totals.refundedCents).toBe(98);
    expect(after.shipments).toEqual(before.shipments);
    expect(fulfillmentCalls).toHaveLength(callsBefore);
    expect(after.items).toHaveLength(before.items.length);
    expect(after.items[0]).toMatchObject({ applied: true, pulledAt: 4242, cardId: before.items[0].cardId });
    expect(after.items[0].from).toEqual(before.items[0].from);
    expect(await totalQty(s)).toBe(9);
  });
});

describe("an eBay sale of a distinct copy's listing (NEO-979)", () => {
  clockAt(LEGACY_NOW);

  type Copy = Id<"collectionCopies">;
  const rows = (s: S) => s.t.run(async (ctx) => await ctx.db.query("collectionCopies").collect());
  const ids = async (s: S) => (await rows(s)).map((r) => r._id).sort();
  const addId = async (s: S, over: Record<string, unknown>) =>
    (await add(s, s.cardId, { homeId: s.box, condition: "Near Mint", ...over })).copyId as Copy;
  const serialCopy = (s: S, over: Record<string, unknown> = {}) => addId(s, { serialNumber: "12/50", ...over });
  const copySku = (copyId: Copy) => `NB3-${copyId}-NM`;

  async function stamped(s: S, copyId: Copy, sku: string, extra: Record<string, unknown> = {}) {
    await link(s, s.cardId, "NM", "L1", sku);
    await s.t.run(async (ctx) => {
      const row = (await ctx.db.query("marketplaceListingLinks").collect()).find((l) => l.sku === sku)!;
      await ctx.db.patch(row._id, { copyId, ...extra });
    });
  }
  const sell = async (s: S, sku: string, quantity = 1, legacyItemId = "L1") => {
    pages = [[raw({ orderId: "ORD-1", lines: [{ legacyItemId, sku, quantity }] })]];
    await poll(s);
    return (await sales(s))[0].items[0];
  };

  test("a copy listing's sale lowers exactly that copy, not the older one beside it", async () => {
    const s = await setup();
    const plain = await addId(s, { acquiredOn: "2020-01-01" });
    const mine = await serialCopy(s, { acquiredOn: "2026-01-01" });
    await startEbay(s);
    await stamped(s, mine, copySku(mine));

    const item = await sell(s, copySku(mine));

    expect(item).toMatchObject({ applied: true, cardId: s.cardId });
    expect(item.problem).toBeUndefined();
    expect(await ids(s)).toEqual([plain]);
  });

  test("it takes that copy wherever it lives now and whatever was edited on it", async () => {
    const s = await setup();
    const mine = await serialCopy(s);
    await startEbay(s);
    await stamped(s, mine, copySku(mine));
    await s.t.run(async (ctx) => {
      await ctx.db.patch(mine, { homeId: s.binder, condition: "Poor", serialNumber: undefined });
    });

    const item = await sell(s, copySku(mine));

    expect(item.problem).toBeUndefined();
    expect(await ids(s)).toEqual([]);
  });

  test("a copy that is gone is oversold, and another copy of the card is never taken", async () => {
    const s = await setup();
    const mine = await serialCopy(s);
    const other = await serialCopy(s, { serialNumber: "13/50" });
    await startEbay(s);
    await stamped(s, mine, copySku(mine));
    await s.t.run(async (ctx) => {
      await ctx.db.delete(mine);
    });

    const item = await sell(s, copySku(mine));

    expect(item).toMatchObject({ applied: true, problem: "oversold", shortBy: 1 });
    expect(await ids(s)).toEqual([other]);
  });

  test("an NB2 listing stamped with a copy takes it, not the older ordinary copy", async () => {
    const s = await setup();
    const plain = await addId(s, { acquiredOn: "2020-01-01" });
    const mine = await serialCopy(s);
    await startEbay(s);
    await stamped(s, mine, SKU(s));
    await sell(s, SKU(s));
    expect(await ids(s)).toEqual([plain]);
  });

  test("the ordinary copies' NB4 listing takes an ordinary copy, never the serial one", async () => {
    const s = await setup();
    const mine = await serialCopy(s, { acquiredOn: "2020-01-01" });
    await addId(s, { acquiredOn: "2026-01-01" });
    await startEbay(s);
    await link(s, s.cardId, "NM", "L1", `NB4-${s.cardId}-NM`);
    await sell(s, `NB4-${s.cardId}-NM`);
    expect(await ids(s)).toEqual([mine]);
  });

  test("the NB4 listing never takes a distinct copy: with no ordinary one left it is oversold", async () => {
    const s = await setup();
    const mine = await serialCopy(s);
    await startEbay(s);
    await link(s, s.cardId, "NM", "L1", `NB4-${s.cardId}-NM`);
    const item = await sell(s, `NB4-${s.cardId}-NM`);
    expect(item).toMatchObject({ applied: true, problem: "oversold", shortBy: 1 });
    expect(await ids(s)).toEqual([mine]);
  });

  test("an unowned listing never takes a copy that has a listing of its own", async () => {
    const s = await setup();
    const mine = await serialCopy(s);
    await startEbay(s);
    await stamped(s, mine, copySku(mine), { listingId: "L9" });
    await link(s, s.cardId, "NM");

    const item = await sell(s, SKU(s));

    expect(item).toMatchObject({ applied: true, problem: "oversold", shortBy: 1 });
    expect(await ids(s)).toEqual([mine]);
  });

  test("a sale of two before the first sync takes the ordinary copy and the distinct one", async () => {
    const s = await setup();
    await addId(s, {});
    await serialCopy(s);
    await startEbay(s);
    await link(s, s.cardId, "NM");

    const item = await sell(s, SKU(s), 2);

    expect(item.problem).toBeUndefined();
    expect(await ids(s)).toEqual([]);
  });

  test("after Change version a copy listing's sale is recorded against the copy's card now", async () => {
    const s = await setup();
    const mine = await serialCopy(s);
    await startEbay(s);
    await stamped(s, mine, copySku(mine));
    await s.t.run(async (ctx) => {
      await ctx.db.patch(mine, { cardId: s.otherCardId });
    });

    const item = await sell(s, copySku(mine));

    expect(item).toMatchObject({ applied: true, cardId: s.otherCardId });
    expect(item.problem).toBeUndefined();
    expect(await ids(s)).toEqual([]);
    const row = await s.t.run(async (ctx) => (await ctx.db.query("marketplaceListingLinks").collect())[0]);
    expect(row.cardId).toBe(s.otherCardId);
  });

  /** A live photo on the copy, and that photo stored on the listing that sold. */
  async function shownOn(s: S, copyId: Copy, sku: string) {
    await s.t.run(async (ctx) => {
      await ctx.db.insert("collectionCopyPhotos", {
        ownerId: OWNER,
        copyId,
        side: "front",
        token: "e".repeat(32),
        contentType: "image/jpeg",
        imageBytes: 1,
        thumbBytes: 1,
        status: "live",
        since: NOW,
      });
      const row = (await ctx.db.query("marketplaceListingLinks").collect()).find((l) => l.sku === sku)!;
      await ctx.db.patch(row._id, {
        images: [{ url: "https://i.ebayimg.com/y.jpg", photoToken: copyPhotoObjectKey("e".repeat(32), "image", "image/jpeg") }],
      });
    });
  }

  test("the NB4 listing takes the copy it shows, although a serial was typed on it just before the sale", async () => {
    const s = await setup();
    const typed = await serialCopy(s, { acquiredOn: "2026-01-01" });
    const plain = await addId(s, { acquiredOn: "2020-01-01" });
    await startEbay(s);
    await link(s, s.cardId, "NM", "L1", `NB4-${s.cardId}-NM`);
    await shownOn(s, typed, `NB4-${s.cardId}-NM`);

    const item = await sell(s, `NB4-${s.cardId}-NM`);

    expect(item.problem).toBeUndefined();
    expect(await ids(s)).toEqual([plain]);
  });

  test("a sale on a card listing no copy owns lowers what NB remembers pushing, when copies list by themselves", async () => {
    const s = await setup();
    await addId(s, {});
    await serialCopy(s);
    await startEbay(s);
    await link(s, s.cardId, "NM");
    const pushed = {
      quantity: 2,
      priceCents: 500,
      fulfillmentPolicyId: "FP",
      paymentPolicyId: "PP",
      returnPolicyId: "RP",
      bestOffer: false,
      contentHash: "h",
    };
    await s.t.run(async (ctx) => {
      const row = (await ctx.db.query("marketplaceListingLinks").collect())[0];
      await ctx.db.patch(row._id, { pushed });
    });

    await sell(s, SKU(s));

    const row = await s.t.run(async (ctx) => (await ctx.db.query("marketplaceListingLinks").collect())[0]);
    expect(row.pushed?.quantity).toBe(1);
  });

  const pushedAt = (quantity: number) => ({
    quantity,
    priceCents: 500,
    fulfillmentPolicyId: "FP",
    paymentPolicyId: "PP",
    returnPolicyId: "RP",
    bestOffer: false,
    contentHash: "h",
  });

  test("a late sale on a replaced listing leaves the current listing's count alone", async () => {
    const s = await setup();
    await addId(s, {});
    await serialCopy(s);
    await startEbay(s);
    await link(s, s.cardId, "NM", "L2", SKU(s), ["L1"]);
    await s.t.run(async (ctx) => {
      const row = (await ctx.db.query("marketplaceListingLinks").collect())[0];
      await ctx.db.patch(row._id, { pushed: pushedAt(1) });
    });

    const item = await sell(s, SKU(s), 1, "L1");

    expect(item.applied).toBe(true);
    const row = await s.t.run(async (ctx) => (await ctx.db.query("marketplaceListingLinks").collect())[0]);
    expect(row.pushed?.quantity).toBe(1);
  });

  test("while an ordinary copy is left, an unowned listing's count is left as pushed", async () => {
    const s = await setup();
    await addId(s, { quantity: 3 });
    await serialCopy(s);
    await startEbay(s);
    await link(s, s.cardId, "NM");
    await s.t.run(async (ctx) => {
      const row = (await ctx.db.query("marketplaceListingLinks").collect())[0];
      await ctx.db.patch(row._id, { pushed: pushedAt(3) });
    });

    await sell(s, SKU(s));

    const row = await s.t.run(async (ctx) => (await ctx.db.query("marketplaceListingLinks").collect())[0]);
    expect(row.pushed?.quantity).toBe(3);
  });

  test("an unstamped card listing takes the distinct copy whose photo it carries", async () => {
    const s = await setup();
    await addId(s, { acquiredOn: "2020-01-01" });
    const pictured = await serialCopy(s, { acquiredOn: "2026-01-01" });
    await startEbay(s);
    await link(s, s.cardId, "NM");
    await s.t.run(async (ctx) => {
      await ctx.db.insert("collectionCopyPhotos", {
        ownerId: OWNER,
        copyId: pictured,
        side: "front",
        token: "f".repeat(32),
        contentType: "image/jpeg",
        imageBytes: 1,
        thumbBytes: 1,
        status: "live",
        since: NOW,
      });
      const row = (await ctx.db.query("marketplaceListingLinks").collect())[0];
      await ctx.db.patch(row._id, {
        images: [{ url: "https://i.ebayimg.com/x.jpg", photoToken: copyPhotoObjectKey("f".repeat(32), "image", "image/jpeg") }],
      });
    });

    await sell(s, SKU(s));

    expect(await ids(s)).not.toContain(pictured);
    expect(await ids(s)).toHaveLength(1);
  });

  test("an unstamped listing with an unpictured serial copy beside ordinary ones takes an ordinary one", async () => {
    const s = await setup();
    const mine = await serialCopy(s, { acquiredOn: "2020-01-01" });
    await addId(s, { acquiredOn: "2026-01-01" });
    await startEbay(s);
    await link(s, s.cardId, "NM");
    await sell(s, SKU(s));
    expect(await ids(s)).toEqual([mine]);
  });

  test("a late sale on the listing a republish replaced still reaches the copy", async () => {
    const s = await setup();
    const mine = await serialCopy(s);
    await startEbay(s);
    await stamped(s, mine, copySku(mine), { status: "ended", listingId: "L2", previousListingIds: ["L1"] });

    const item = await sell(s, copySku(mine), 1, "L1");

    expect(item.applied).toBe(true);
    expect(await ids(s)).toEqual([]);
  });

  test("a copy SKU on another listing id is refused and nothing is lowered", async () => {
    const s = await setup();
    const mine = await serialCopy(s);
    await startEbay(s);
    await stamped(s, mine, copySku(mine));
    const item = await sell(s, copySku(mine), 1, "L999");
    expect(item).toMatchObject({ applied: false, problem: "linkMismatch" });
    expect(await ids(s)).toEqual([mine]);
  });

  test("a copy SKU NB has no link for is unmatched", async () => {
    const s = await setup();
    const mine = await serialCopy(s);
    await startEbay(s);
    const item = await sell(s, copySku(mine));
    expect(item).toMatchObject({ applied: false, problem: "unmatched" });
    expect(await ids(s)).toEqual([mine]);
  });

  test("after a sale of a stamped listing whose line still has a copy, the link remembers what eBay has left", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      await ctx.db.patch(s.cardId, { printRun: 1 });
    });
    const mine = await addId(s, { quantity: 2 });
    await startEbay(s);
    const pushed = {
      quantity: 1,
      priceCents: 1000,
      fulfillmentPolicyId: "f",
      paymentPolicyId: "p",
      returnPolicyId: "r",
      bestOffer: true,
      contentHash: "h",
    };
    await stamped(s, mine, copySku(mine), { pushed });

    await sell(s, copySku(mine));

    expect((await rows(s)).map((r) => r.quantity)).toEqual([1]);
    const [row] = await s.t.run(async (ctx) => await ctx.db.query("marketplaceListingLinks").collect());
    expect(row.pushed).toMatchObject({ quantity: 0, priceCents: 1000 });
  });
});
