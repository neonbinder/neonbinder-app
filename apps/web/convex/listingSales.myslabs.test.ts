/**
 * NEO-749 — MySlabs sales (`listingSales.ts`: `recordMyslabsSlab`,
 * `applyMyslabsLine`, `pollMyslabsSteps`; `myslabsWebhook.checkSlab`): a slab
 * sale lowers the ONE copy the slab stood for, exactly once, routed only by NB's
 * own SKU and the link row's slab id; a sale awaiting payment lowers nothing; a
 * non-payment puts the slab back; no buyer data is ever stored.
 *
 * `fetch` is a small fake MySlabs seller (its sold list, `GET /slabs/{id}`),
 * with a buyer payment on every paid slab so a stored row that carried it
 * would show. Tokens come from a stubbed credentials module. No test reaches
 * a live server.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import {
  MAX_OPEN_ORDER_REFRESH,
  MYSLABS_TRACKING_READS_PER_POLL,
  MYSLABS_TRACKING_WINDOW_MS,
  pollOwnerImpl,
  type PollCtx,
} from "./listingSales";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import { addedWithPrice } from "../lib/testing/common-prices";
import { myslabsSkuOwnerPart } from "./lib/myslabsListing";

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
await import("./credentials");

vi.mock("./lib/convexIdCodec", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/convexIdCodec")>();
  return { ...actual, tableNumberOf: (id: string) => (/^\d+[A-Za-z]+$/.test(id) ? 1 : null) };
});

const OWNER = "collector_myslabs_sales_001";
const ME = { subject: OWNER };
const NOW = 1_700_000_000_000;
const BUYER_NAME = "Jane Q. Buyer";
const BUYER_EMAIL = "jane.buyer@example.com";

type T = ReturnType<typeof convexTest>;

// ── A fake MySlabs seller ────────────────────────────────────────────────────

interface FakeSlab {
  id: number;
  title: string;
  externalId: string | null;
  forSale: boolean;
  sold: boolean;
  soldDate: string | null;
  price: number;
  /** NEO-810 — `payment.tracking_number`, set once the seller ships. */
  trackingNumber?: string | null;
  /** Left out of the seller's lists; only a read of the slab itself shows it. */
  unlisted?: boolean;
}

class FakeMyslabs {
  slabs = new Map<number, FakeSlab>();
  calls: string[] = [];
  failList: number | null = null;

  add(slab: Partial<FakeSlab> & { id: number }): FakeSlab {
    const full: FakeSlab = {
      title: "2021 Topps #1",
      externalId: null,
      forSale: true,
      sold: false,
      soldDate: null,
      price: 25,
      ...slab,
    };
    this.slabs.set(full.id, full);
    return full;
  }
  pending(id: number): void {
    Object.assign(this.slabs.get(id) as FakeSlab, { sold: true, forSale: false, soldDate: null });
  }
  paid(id: number, at: number): void {
    Object.assign(this.slabs.get(id) as FakeSlab, { sold: true, forSale: false, soldDate: new Date(at).toISOString() });
  }
  nonPayment(id: number): void {
    Object.assign(this.slabs.get(id) as FakeSlab, { sold: false, forSale: true, soldDate: null });
  }
  callsTo = (re: RegExp): string[] => this.calls.filter((c) => re.test(c));

  private view(s: FakeSlab): Record<string, unknown> {
    return {
      id: s.id,
      title: s.title,
      external_id: s.externalId,
      for_sale: s.forSale,
      sold: s.sold,
      sold_date: s.soldDate,
      status: s.soldDate ? "Sold BIN" : s.sold ? "Payment Pending" : "Buy It Now",
      price: s.price,
      shipping_cost: 0,
      allow_offer: true,
      // What a real paid slab carries: it must never reach a stored row.
      payment: s.soldDate
        ? {
            buyer: BUYER_NAME,
            buyer_email: BUYER_EMAIL,
            buyer_shipping_address: { line1: "1 Main St" },
            ...(s.trackingNumber !== undefined ? { tracking_number: s.trackingNumber } : {}),
          }
        : null,
    };
  }
  private respond(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }
  fetch = (async (url: string | URL | Request): Promise<Response> => {
    const u = new URL(String(url));
    const path = u.pathname.replace(/^\/api\/v2/, "");
    this.calls.push(`GET ${path}${u.search}`);
    if (path === "/my/slabs") {
      if (this.failList !== null) return this.respond(this.failList, { detail: "no" });
      const page = Number(u.searchParams.get("page") ?? "1");
      const count = Number(u.searchParams.get("page_count") ?? "50");
      // Newest payment first; a sale still awaiting payment has no date and sorts last.
      const rows = [...this.slabs.values()]
        .filter((s) => !s.unlisted)
        .filter((s) => (u.searchParams.get("status") === "sold" ? s.sold : s.forSale && !s.sold))
        .sort((a, b) => (b.soldDate ? Date.parse(b.soldDate) : 0) - (a.soldDate ? Date.parse(a.soldDate) : 0));
      return this.respond(200, rows.slice((page - 1) * count, page * count).map((s) => this.view(s)));
    }
    const m = /^\/slabs\/(\d+)$/.exec(path);
    if (m) {
      const slab = this.slabs.get(Number(m[1]));
      return slab ? this.respond(200, this.view(slab)) : this.respond(404, { detail: "Not found" });
    }
    return this.respond(404, { detail: "unknown" });
  }) as typeof fetch;
}

let myslabs: FakeMyslabs;

// ── Seeding ──────────────────────────────────────────────────────────────────

async function setup(opts: { stateCreatedAtOffset?: number } = {}) {
  const t = convexTest(schema, modules);
  const me = t.withIdentity(ME);
  await me.mutation(api.collectionContainers.ensureSystem, {});
  const box = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Box A" })).containerId;
  const inPerson = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "In person" })).containerId;
  await me.mutation(api.collectionContainers.setContainerListed, { containerId: inPerson, listed: false });
  const seeded = await t.run(async (ctx) => {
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
    const card = (n: string) =>
      ctx.db.insert("cardChecklist", {
        selectorOptionId: variant,
        cardNumber: n,
        cardName: `Player ${n}`,
        listingTitle: `2021 Topps #${n}`,
        features: { season: "2021" },
        sportId: sport,
        platformData: {},
        isCustom: false,
        sortOrder: 0,
        lastUpdated: NOW,
      } as never);
    await ctx.db.insert("userProfiles", {
      userId: OWNER,
      marketplaceAccountIds: { myslabsAccountKey: "b".repeat(64) },
      siteCredentials: [{ site: "myslabs", hasCredentials: true }],
    } as never);
    await ctx.db.insert("marketplaceListingStates", {
      ownerId: OWNER,
      platform: "myslabs",
      listingStartedAt: NOW,
      lastUpdated: NOW,
    });
    return { cardId: await card("1"), otherCardId: await card("2"), variantId: variant };
  });
  void opts;
  return { t, me, box, inPerson, ...seeded };
}
type S = Awaited<ReturnType<typeof setup>>;

// NEO-844: a card goes into a box only with the owner's common price in place at
// the add; it is taken back after, so the copy is read as the test built it.
const add = (s: S, cardId: Id<"cardChecklist">, details: Record<string, unknown>) =>
  addedWithPrice(s.t, OWNER, [cardId], () =>
    s.me.mutation(api.collection.addLineItem, { cardId, details: { quantity: 1, ...details } as never }),
  );

/** A raw copy (price and condition, so the listing gate passes). */
const addRaw = (s: S, cardId: Id<"cardChecklist">, condition: string, homeId = s.box, quantity = 1) =>
  add(s, cardId, { homeId, condition, minPriceCents: 2500, quantity });

const addGraded = (s: S, cardId: Id<"cardChecklist">, grading: { grader: string; grade: string; cert?: string }) =>
  add(s, cardId, { homeId: s.box, grading, minPriceCents: 9900 });

const copies = (s: S, cardId: Id<"cardChecklist">) =>
  s.t.run(async (ctx) =>
    (await ctx.db.query("collectionCopies").collect())
      .filter((r) => r.cardId === cardId)
      .map((r) => ({ id: r._id, quantity: r.quantity, condition: r.condition, grading: r.grading, homeId: r.homeId })),
  );
const totalQty = async (s: S, cardId: Id<"cardChecklist">) => (await copies(s, cardId)).reduce((n, c) => n + c.quantity, 0);

type LinkInit = {
  cardId: Id<"cardChecklist">;
  key: string;
  target:
    | { kind: "raw"; condition: "A" | "B" | "C" | "D" | "E" }
    | { kind: "graded"; grader: "PSA" | "BGS" | "SGC" | "CGC" | "TAG"; grade: string; cert?: string };
  slabId?: string;
  status?: "posting" | "live" | "pending" | "ended" | "sold";
  previousSlabIds?: string[];
};

const OWNER_PART = await myslabsSkuOwnerPart(OWNER);
const skuOf = (cardId: string, key: string) => `NB3-${OWNER_PART}-${cardId}-${key}`;

async function link(s: S, init: LinkInit): Promise<string> {
  const sku = skuOf(init.cardId, init.key);
  await s.t.run(async (ctx) => {
    await ctx.db.insert("myslabsListingLinks", {
      ownerId: OWNER,
      cardId: init.cardId,
      listingKey: init.key,
      target: init.target,
      sku,
      ...(init.slabId !== undefined ? { slabId: init.slabId } : {}),
      ...(init.previousSlabIds ? { previousSlabIds: init.previousSlabIds } : {}),
      status: init.status ?? "live",
      lastUpdated: NOW,
    });
  });
  return sku;
}

const linkRow = (s: S, cardId: Id<"cardChecklist">, key: string) =>
  s.t.run(async (ctx) => (await ctx.db.query("myslabsListingLinks").collect()).find((l) => l.cardId === cardId && l.listingKey === key) ?? null);
const sales = (s: S) => s.t.run(async (ctx) => await ctx.db.query("marketplaceSales").collect());
const outbox = (s: S) => s.t.run(async (ctx) => await ctx.db.query("listingOutbox").collect());
const clearOutbox = (s: S) =>
  s.t.run(async (ctx) => {
    for (const r of await ctx.db.query("listingOutbox").collect()) await ctx.db.delete(r._id);
  });
const stateRow = (s: S) =>
  s.t.run(async (ctx) =>
    ctx.db
      .query("marketplaceListingStates")
      .withIndex("by_owner_platform", (q) => q.eq("ownerId", OWNER).eq("platform", "myslabs"))
      .unique(),
  );

/** One raw NB listing: a Near Mint copy, a live link at `slabId`, the slab on the fake. */
async function liveRaw(s: S, opts: { slabId?: number; cardId?: Id<"cardChecklist">; condition?: string; code?: "A" | "B" | "C" | "D" | "E" } = {}) {
  const cardId = opts.cardId ?? s.cardId;
  const slabId = opts.slabId ?? 5001;
  const code = opts.code ?? "A";
  await addRaw(s, cardId, opts.condition ?? "Near Mint");
  const sku = await link(s, { cardId, key: `R-${code}`, target: { kind: "raw", condition: code }, slabId: String(slabId) });
  myslabs.add({ id: slabId, externalId: sku });
  await clearOutbox(s);
  return { cardId, slabId, sku, key: `R-${code}` };
}

function stubCtx(t: T): PollCtx {
  return {
    runQuery: ((ref: never, args: never) => (t.query as (r: unknown, a: unknown) => Promise<unknown>)(ref, args)) as PollCtx["runQuery"],
    runMutation: ((ref: never, args: never) => (t.mutation as (r: unknown, a: unknown) => Promise<unknown>)(ref, args)) as PollCtx["runMutation"],
    runAction: ((ref: never, args: never) => (t.action as (r: unknown, a: unknown) => Promise<unknown>)(ref, args)) as PollCtx["runAction"],
  };
}
const poll = (s: S) => pollOwnerImpl(stubCtx(s.t), { ownerId: OWNER, platform: "myslabs" });
const check = (s: S, slabId: number) => s.t.action(internal.myslabsWebhook.checkSlab, { ownerId: OWNER, slabId: String(slabId) });

let cleanup: T | null = null;

beforeEach(() => {
  myslabs = new FakeMyslabs();
  cleanup = null;
  vi.stubEnv("MYSLABS_ENVIRONMENT", "production");
  vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "");
  vi.stubEnv("CONVEX_SITE_URL", "https://example.convex.site");
  vi.stubGlobal("fetch", myslabs.fetch);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  // Scheduled work (a drain kicked by a sale, the debounced check) is held, never run.
  vi.useFakeTimers({ toFake: ["setTimeout"] });
});
afterEach(async () => {
  if (cleanup) await cancelScheduled(cleanup);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
const own = (s: S): S => {
  cleanup = s.t;
  return s;
};

// ── Tests ───────────────────────────────────────────────────────────────────

describe("MySlabs sale: awaiting payment", () => {
  test("a pending sale is stored as PAYMENT_PENDING, lowers nothing, and puts the link on `pending`", async () => {
    const s = own(await setup());
    const { cardId, slabId, sku } = await liveRaw(s);
    myslabs.pending(slabId);
    await check(s, slabId);

    const [sale] = await sales(s);
    expect(sale).toMatchObject({ platform: "myslabs", orderId: String(slabId), orderNo: String(slabId), status: "PAYMENT_PENDING" });
    expect(sale.items).toHaveLength(1);
    expect(sale.items[0]).toMatchObject({ platformCardId: String(slabId), sellerSku: sku, quantity: 1, priceCents: 2500, applied: false });
    expect(sale.items[0].from).toBeUndefined();
    expect(await totalQty(s, cardId)).toBe(1);
    expect(await linkRow(s, cardId, "R-A")).toMatchObject({ status: "pending", slabId: String(slabId) });
    // Awaiting payment is not on the Pick List.
    expect(sale.pullOpen).toBeUndefined();
  });

  test("NON_PAYMENT: the stored sale becomes NON_PAYMENT, nothing was lowered, the link is live again and its card queued", async () => {
    const s = own(await setup());
    const { cardId, slabId } = await liveRaw(s);
    myslabs.pending(slabId);
    await check(s, slabId);
    expect(await linkRow(s, cardId, "R-A")).toMatchObject({ status: "pending" });

    myslabs.nonPayment(slabId);
    await check(s, slabId);
    const [sale] = await sales(s);
    expect(sale.status).toBe("NON_PAYMENT");
    expect(sale.items[0].applied).toBe(false);
    expect(await totalQty(s, cardId)).toBe(1);
    expect(await linkRow(s, cardId, "R-A")).toMatchObject({ status: "live", slabId: String(slabId) });
    expect((await outbox(s)).map((r) => r.cardId)).toEqual([cardId]);
  });

  test("a slab that is for sale and was never pending stores nothing", async () => {
    const s = own(await setup());
    const { slabId } = await liveRaw(s);
    await check(s, slabId);
    expect(await sales(s)).toEqual([]);
  });

  test("a pending sale stays pending on a re-check, and the drain-held link is untouched by a repeat", async () => {
    const s = own(await setup());
    const { cardId, slabId } = await liveRaw(s);
    myslabs.pending(slabId);
    await check(s, slabId);
    await check(s, slabId);
    expect(await sales(s)).toHaveLength(1);
    expect(await linkRow(s, cardId, "R-A")).toMatchObject({ status: "pending" });
  });
});

describe("MySlabs sale: paid", () => {
  test("paid is applied once: the copy is lowered, the link is `sold` with the old slab id remembered, the card queued", async () => {
    const s = own(await setup());
    const { cardId, slabId } = await liveRaw(s);
    await addRaw(s, cardId, "Near Mint"); // a second copy: a new slab can go up
    await clearOutbox(s);
    expect(await totalQty(s, cardId)).toBe(2);
    myslabs.paid(slabId, Date.now() + 1000);

    await check(s, slabId);
    expect(await totalQty(s, cardId)).toBe(1);
    const [sale] = await sales(s);
    expect(sale.status).toBe("PAID");
    expect(sale.items[0]).toMatchObject({ applied: true, cardId, condition: "Near Mint" });
    expect(sale.items[0].from).toHaveLength(1);
    expect(sale.pullOpen).toBe(true);
    const row = await linkRow(s, cardId, "R-A");
    expect(row).toMatchObject({ status: "sold", previousSlabIds: [String(slabId)] });
    expect(row?.slabId).toBeUndefined();
    expect((await outbox(s)).map((r) => r.cardId)).toEqual([cardId]);
  });

  test("NEO-982: a slab that sells loses its stuck flag", async () => {
    const s = own(await setup());
    const { cardId, slabId } = await liveRaw(s);
    const link = (await linkRow(s, cardId, "R-A"))!;
    await s.t.run(async (ctx) => {
      await ctx.db.patch(link._id, { stuck: { kind: "up", at: 1 } });
    });
    myslabs.paid(slabId, Date.now() + 1000);

    await check(s, slabId);

    const row = await linkRow(s, cardId, "R-A");
    expect(row?.status).toBe("sold");
    expect(row?.stuck).toBeUndefined();
  });

  test("NEO-982: after the seller marks it fixed, a late paid sale on that slab still routes: sold, and the copy drops once", async () => {
    const s = own(await setup());
    const { cardId, slabId } = await liveRaw(s);
    await addRaw(s, cardId, "Near Mint");
    await clearOutbox(s);
    const link = (await linkRow(s, cardId, "R-A"))!;
    await s.t.run(async (ctx) => {
      await ctx.db.patch(link._id, { stuck: { kind: "up", at: 1 } });
    });
    expect(await s.me.mutation(api.stuckListings.markFixed, { platform: "myslabs", linkId: link._id })).toEqual({ ok: true });
    expect(await linkRow(s, cardId, "R-A")).toMatchObject({ status: "ended", slabId: String(slabId) });
    myslabs.paid(slabId, Date.now() + 1000);

    await check(s, slabId);
    await check(s, slabId);
    await poll(s);

    expect(await totalQty(s, cardId)).toBe(1);
    expect(await sales(s)).toHaveLength(1);
    expect(await linkRow(s, cardId, "R-A")).toMatchObject({ status: "sold", previousSlabIds: [String(slabId)] });
  });

  test("twice delivered (the check twice, then the poll): the copy is lowered exactly once", async () => {
    const s = own(await setup());
    const { cardId, slabId } = await liveRaw(s);
    await addRaw(s, cardId, "Near Mint");
    myslabs.paid(slabId, Date.now() + 1000);

    await Promise.all([check(s, slabId), check(s, slabId)]);
    await check(s, slabId);
    const report = await poll(s);
    expect(report.error).toBeNull();
    expect(await totalQty(s, cardId)).toBe(1);
    expect(await sales(s)).toHaveLength(1);
    expect((await sales(s))[0].items).toHaveLength(1);
  });

  test("pending, then paid: applied when it is paid, not before", async () => {
    const s = own(await setup());
    const { cardId, slabId } = await liveRaw(s);
    myslabs.pending(slabId);
    await check(s, slabId);
    expect(await totalQty(s, cardId)).toBe(1);
    myslabs.paid(slabId, Date.now() + 1000);
    await check(s, slabId);
    expect(await totalQty(s, cardId)).toBe(0);
    const sold = await sales(s);
    expect(sold).toHaveLength(1);
    expect(sold[0]).toMatchObject({ status: "PAID" });
    expect(sold[0].items).toHaveLength(1);
    expect(await linkRow(s, cardId, "R-A")).toMatchObject({ status: "sold" });
  });

  test("a raw sale lowers a copy in the SKU's condition code, in a listed box only, oldest first", async () => {
    const s = own(await setup());
    const { cardId, slabId } = await liveRaw(s, { condition: "Mint" });
    await addRaw(s, cardId, "Excellent"); // another code: untouched
    await addRaw(s, cardId, "Near Mint", s.inPerson); // an in-person box: untouched
    myslabs.paid(slabId, Date.now() + 1000);
    await check(s, slabId);
    const left = await copies(s, cardId);
    expect(left.map((c) => c.condition).sort()).toEqual(["Excellent", "Near Mint"]);
    // The stored line says what was lowered (code A holds Mint and Near Mint).
    expect((await sales(s))[0].items[0].condition).toBe("Mint");
  });

  test("a graded sale lowers the copy with that grader, grade and cert; its line reads 'PSA 10' and carries grading", async () => {
    const s = own(await setup());
    await addGraded(s, s.cardId, { grader: "PSA", grade: "10", cert: "C1" });
    await addGraded(s, s.cardId, { grader: "PSA", grade: "10", cert: "C2" });
    await addGraded(s, s.cardId, { grader: "PSA", grade: "9" });
    await addRaw(s, s.cardId, "Near Mint");
    const sku = await link(s, {
      cardId: s.cardId,
      key: "G-PSA-10-C1",
      target: { kind: "graded", grader: "PSA", grade: "10", cert: "C1" },
      slabId: "7001",
    });
    myslabs.add({ id: 7001, externalId: sku, price: 150 });
    myslabs.paid(7001, Date.now() + 1000);
    await check(s, 7001);

    const left = await copies(s, s.cardId);
    expect(left.map((c) => c.grading?.cert ?? c.condition).sort()).toEqual(["C2", "Near Mint", undefined].sort());
    expect(left).toHaveLength(3);
    const [sale] = await sales(s);
    expect(sale.items[0]).toMatchObject({ condition: "PSA 10", applied: true, priceCents: 15000 });
    expect(sale.items[0].from?.[0]).toMatchObject({ grading: { grader: "PSA", grade: "10", cert: "C1" } });
    expect(sale.items[0].from?.[0].condition).toBeUndefined();
    expect(await linkRow(s, s.cardId, "G-PSA-10-C1")).toMatchObject({ status: "sold", previousSlabIds: ["7001"] });
  });

  test("a sale with no copy left to lower is applied as oversold, never lowering another copy", async () => {
    const s = own(await setup());
    const { cardId, slabId } = await liveRaw(s);
    await s.t.run(async (ctx) => {
      for (const c of await ctx.db.query("collectionCopies").collect()) await ctx.db.delete(c._id);
    });
    myslabs.paid(slabId, Date.now() + 1000);
    await check(s, slabId);
    const [sale] = await sales(s);
    expect(sale.items[0]).toMatchObject({ applied: true, problem: "oversold", shortBy: 1 });
    expect(await linkRow(s, cardId, "R-A")).toMatchObject({ status: "sold" });
  });

  test("a late sale on a slab the link replaced still routes (previousSlabIds), lowers once, and leaves the newer slab's link alone", async () => {
    const s = own(await setup());
    const { cardId } = await liveRaw(s, { slabId: 5002 });
    await s.t.run(async (ctx) => {
      const row = (await ctx.db.query("myslabsListingLinks").collect())[0];
      await ctx.db.patch(row._id, { previousSlabIds: ["5001"] });
    });
    myslabs.add({ id: 5001, externalId: skuOf(cardId, "R-A") });
    myslabs.paid(5001, Date.now() + 1000);
    await check(s, 5001);
    // The link is not the slab's (requestCheck is not asked), but the poll reads the sold list by SKU.
    await poll(s);
    expect(await totalQty(s, cardId)).toBe(0);
    expect(await linkRow(s, cardId, "R-A")).toMatchObject({ status: "live", slabId: "5002", previousSlabIds: ["5001"] });
  });

  test("no buyer data is stored anywhere: not in the sale, the link, or the log", async () => {
    const s = own(await setup());
    const { slabId } = await liveRaw(s);
    myslabs.paid(slabId, Date.now() + 1000);
    await check(s, slabId);
    const dump = JSON.stringify({ sales: await sales(s), links: await s.t.run(async (ctx) => await ctx.db.query("myslabsListingLinks").collect()) });
    for (const secret of [BUYER_NAME, BUYER_EMAIL, "1 Main St", "buyer"]) expect(dump).not.toContain(secret);
    const logged = JSON.stringify(vi.mocked(console.log).mock.calls);
    for (const secret of [BUYER_NAME, BUYER_EMAIL, "1 Main St"]) expect(logged).not.toContain(secret);
  });
});

describe("MySlabs sale: the guards", () => {
  test("a slab with no NB SKU is never matched by name or title: stored as unmatched when paid after the row began, lowers nothing", async () => {
    const s = own(await setup());
    await addRaw(s, s.cardId, "Near Mint");
    myslabs.add({ id: 9001, externalId: "my-own-sku", title: "2021 Topps #1" });
    myslabs.paid(9001, Date.now() + 1000);
    await check(s, 9001);
    const [sale] = await sales(s);
    expect(sale.items[0]).toMatchObject({ problem: "unmatched", applied: false, condition: "", listed: { title: "2021 Topps #1" } });
    expect(sale.items[0].sellerSku).toBeUndefined();
    expect(await totalQty(s, s.cardId)).toBe(1);
  });

  test("another NB owner's SKU (same card and key) on the shared account is not this owner's: stored as unmatched, lowers nothing, touches no link", async () => {
    const s = own(await setup());
    const { cardId } = await liveRaw(s, { slabId: 5001 });
    const theirs = skuOf(cardId, "R-A").replace(`NB3-${OWNER_PART}-`, `NB3-${OWNER_PART[0] === "f" ? "e" : "f"}${OWNER_PART.slice(1)}-`);
    expect(theirs).not.toBe(skuOf(cardId, "R-A"));
    myslabs.add({ id: 7001, externalId: theirs });
    myslabs.paid(7001, Date.now() + 1000);
    await check(s, 7001);
    const [sale] = await sales(s);
    expect(sale.items[0]).toMatchObject({ problem: "unmatched", applied: false, condition: "" });
    expect(await totalQty(s, cardId)).toBe(1);
    expect(await linkRow(s, cardId, "R-A")).toMatchObject({ status: "live", slabId: "5001" });
  });

  test("a slab nobody at NB listed that was paid before the state row began is not stored (the seller's older history is not imported)", async () => {
    const s = own(await setup());
    myslabs.add({ id: 9002, externalId: null });
    myslabs.paid(9002, Date.now() - 24 * 60 * 60 * 1000);
    await check(s, 9002);
    expect(await sales(s)).toEqual([]);
  });

  test("NB's SKU on a slab whose id is not the link's: refused linkMismatch, nothing lowered", async () => {
    const s = own(await setup());
    const { cardId } = await liveRaw(s, { slabId: 5001 });
    const sku = skuOf(cardId, "R-A");
    myslabs.add({ id: 5999, externalId: sku });
    myslabs.paid(5999, Date.now() + 1000);
    await check(s, 5999);
    const [sale] = await sales(s);
    expect(sale.items[0]).toMatchObject({ problem: "linkMismatch", applied: false });
    expect(await totalQty(s, cardId)).toBe(1);
    expect(await linkRow(s, cardId, "R-A")).toMatchObject({ status: "live", slabId: "5001" });
  });

  test("an NB-shaped SKU with no link row at all: refused linkMismatch (the card exists, the listing is not NB's record)", async () => {
    const s = own(await setup());
    await addRaw(s, s.cardId, "Near Mint");
    myslabs.add({ id: 5003, externalId: skuOf(s.cardId, "R-A") });
    myslabs.paid(5003, Date.now() + 1000);
    await check(s, 5003);
    expect((await sales(s))[0].items[0]).toMatchObject({ problem: "linkMismatch", applied: false });
    expect(await totalQty(s, s.cardId)).toBe(1);
  });

  test("two link rows for one SKU refuse the line instead of picking one", async () => {
    const s = own(await setup());
    const { cardId, slabId } = await liveRaw(s);
    await link(s, { cardId, key: "R-A", target: { kind: "raw", condition: "A" }, slabId: String(slabId) });
    myslabs.paid(slabId, Date.now() + 1000);
    await check(s, slabId);
    expect((await sales(s))[0].items[0]).toMatchObject({ problem: "linkMismatch", applied: false });
    expect(await totalQty(s, cardId)).toBe(1);
  });

  test("another owner's link for the same SKU shape is never read", async () => {
    const s = own(await setup());
    const { cardId } = await liveRaw(s, { slabId: 5001 });
    await s.t.run(async (ctx) => {
      const mine = (await ctx.db.query("myslabsListingLinks").collect())[0];
      await ctx.db.patch(mine._id, { ownerId: "someone_else" });
    });
    myslabs.paid(5001, Date.now() + 1000);
    await check(s, 5001);
    expect((await sales(s))[0].items[0]).toMatchObject({ problem: "linkMismatch", applied: false });
    expect(await totalQty(s, cardId)).toBe(1);
  });

  test("an owner who stopped listing stands down: nothing is stored or lowered", async () => {
    const s = own(await setup());
    const { cardId, slabId } = await liveRaw(s);
    await s.t.run(async (ctx) => {
      const st = (await ctx.db.query("marketplaceListingStates").collect())[0];
      await ctx.db.patch(st._id, { listingStartedAt: undefined, dormant: "noCredentials" });
    });
    myslabs.paid(slabId, Date.now() + 1000);
    await check(s, slabId);
    expect(await sales(s)).toEqual([]);
    expect(await totalQty(s, cardId)).toBe(1);
  });
});

describe("MySlabs sale: the poll backstop", () => {
  test("reads the sold list newest payment first, applies a sale the webhook never delivered, and moves the cursor to its date", async () => {
    const s = own(await setup());
    const { cardId, slabId } = await liveRaw(s);
    const paidAt = Date.now() + 5000;
    myslabs.paid(slabId, paidAt);
    const report = await poll(s);
    expect(report).toMatchObject({ error: null, ordersStored: 1, linesApplied: 1 });
    expect(await totalQty(s, cardId)).toBe(0);
    expect(myslabs.callsTo(/my\/slabs/)[0]).toContain("status=sold");
    expect(myslabs.callsTo(/my\/slabs/)[0]).toContain("sort=completion_date_desc");
    expect((await stateRow(s))?.orderCursorAt).toBe(paidAt);
  });

  test("stops at the first payment older than the cursor (a settled sale is not read again)", async () => {
    const s = own(await setup());
    const { slabId } = await liveRaw(s);
    const state = await stateRow(s);
    await s.t.run(async (ctx) => {
      await ctx.db.patch((state as NonNullable<typeof state>)._id, { orderCursorAt: Date.now() + 10_000 });
    });
    myslabs.paid(slabId, Date.now() + 1000); // older than the cursor
    const report = await poll(s);
    expect(report.ordersStored).toBe(0);
    expect(await sales(s)).toEqual([]);
  });

  test("re-checks a stored pending sale (up to MAX_OPEN_ORDER_REFRESH) that the sold list did not show", async () => {
    const s = own(await setup());
    const { cardId, slabId } = await liveRaw(s);
    myslabs.pending(slabId);
    await check(s, slabId);
    // The seller's list stops showing it (a non-payment), and the poll finds out by reading the slab.
    myslabs.nonPayment(slabId);
    const report = await poll(s);
    expect(report.error).toBeNull();
    expect(myslabs.callsTo(new RegExp(`/slabs/${slabId}$`)).length).toBeGreaterThan(0);
    expect((await sales(s))[0].status).toBe("NON_PAYMENT");
    expect(await linkRow(s, cardId, "R-A")).toMatchObject({ status: "live" });
    expect(MAX_OPEN_ORDER_REFRESH).toBeGreaterThan(0);
  });

  test("a failed sold-list read keeps the cursor where it was and says so", async () => {
    const s = own(await setup());
    await liveRaw(s);
    myslabs.failList = 500;
    const report = await poll(s);
    expect(report.error).toBeTruthy();
    expect((await stateRow(s))?.orderCursorAt).toBeUndefined();
  });

  test("a throttled owner is refused: no call to MySlabs, and the tick skips them", async () => {
    const s = own(await setup());
    const { slabId } = await liveRaw(s);
    myslabs.paid(slabId, Date.now() + 1000);
    const st = await stateRow(s);
    await s.t.run(async (ctx) => {
      await ctx.db.patch((st as NonNullable<typeof st>)._id, { throttledUntil: Date.now() + 10 * 60 * 1000 });
    });
    const report = await poll(s);
    expect(report).toMatchObject({ ordersRead: 0, error: null });
    expect(myslabs.calls).toEqual([]);

    expect(await s.t.mutation(internal.listingSales.pollAll, {})).toEqual({ scheduled: 0, skipped: 1 });
    const scheduled = await s.t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(scheduled.filter((f) => f.name.includes("pollOwner"))).toEqual([]);

    // Control: once the wait is over the same owner is polled.
    await s.t.run(async (ctx) => {
      await ctx.db.patch((st as NonNullable<typeof st>)._id, { throttledUntil: Date.now() - 1000 });
    });
    expect(await s.t.mutation(internal.listingSales.pollAll, {})).toEqual({ scheduled: 1, skipped: 0 });
    const after = await s.t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(after.filter((f) => f.name.includes("pollOwner"))).toHaveLength(1);
    const report2 = await poll(s);
    expect(report2.ordersRead).toBeGreaterThan(0);
  });
});

// ── NEO-810: tracking numbers ───────────────────────────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000;

/** A stored, applied PAID MySlabs sale, as an earlier poll left it. */
async function storedPaid(
  s: S,
  slabId: number,
  opts: { ageDays: number; lastUpdated: number; shipments?: Array<{ trackingNumber: string }> },
) {
  const orderDate = Date.now() - opts.ageDays * DAY_MS;
  await s.t.run(async (ctx) => {
    await ctx.db.insert("marketplaceSales", {
      ownerId: OWNER,
      platform: "myslabs",
      orderId: String(slabId),
      orderNo: String(slabId),
      orderDate,
      status: "PAID",
      totals: { subtotalCents: 2500 },
      items: [{ platformCardId: String(slabId), condition: "", quantity: 1, priceCents: 2500, applied: true }],
      firstSeenAt: orderDate,
      lastUpdated: opts.lastUpdated,
      ...(opts.shipments ? { shipments: opts.shipments } : {}),
    });
  });
  // The seller's list must not show it (an old payment ends the read first).
  myslabs.add({ id: slabId, forSale: false, sold: true, soldDate: new Date(orderDate).toISOString() });
}
const saleOf = (s: S, slabId: number) =>
  s.t.run(async (ctx) => (await ctx.db.query("marketplaceSales").collect()).find((r) => r.orderId === String(slabId)) ?? null);
const slabReads = () => myslabs.callsTo(/\/slabs\/\d+$/).map((c) => Number(/(\d+)$/.exec(c)?.[1]));
/** The cursor is "now", so the sold list ends at the first (older) payment. */
async function cursorNow(s: S) {
  const st = await stateRow(s);
  await s.t.run(async (ctx) => {
    await ctx.db.patch((st as NonNullable<typeof st>)._id, { orderCursorAt: Date.now() });
  });
}

describe("MySlabs tracking (NEO-810)", () => {
  test("a paid slab's payment.tracking_number is stored as one shipment: no carrier, no date, no buyer", async () => {
    const s = own(await setup());
    const { slabId } = await liveRaw(s);
    myslabs.paid(slabId, Date.now() + 1000);
    (myslabs.slabs.get(slabId) as FakeSlab).trackingNumber = "9400111899223197428490";
    await poll(s);
    const [sale] = await sales(s);
    expect(sale.shipments).toEqual([{ trackingNumber: "9400111899223197428490" }]);
    const text = JSON.stringify(sale);
    for (const leak of [BUYER_NAME, BUYER_EMAIL, "1 Main St"]) expect(text).not.toContain(leak);
  });

  test("a tracking number outside 8-40 letters and digits is dropped; a null one is no shipment", async () => {
    const s = own(await setup());
    const { slabId } = await liveRaw(s);
    myslabs.paid(slabId, Date.now() + 1000);
    for (const bad of ["1234567", "has a space 1234", "x".repeat(41), null]) {
      (myslabs.slabs.get(slabId) as FakeSlab).trackingNumber = bad;
      await check(s, slabId);
      expect((await sales(s))[0].shipments).toBeUndefined();
    }
  });

  test("a read without tracking never wipes the stored numbers", async () => {
    const s = own(await setup());
    const { slabId } = await liveRaw(s);
    myslabs.paid(slabId, Date.now() + 1000);
    (myslabs.slabs.get(slabId) as FakeSlab).trackingNumber = "9400111899223197428490";
    await check(s, slabId);
    (myslabs.slabs.get(slabId) as FakeSlab).trackingNumber = undefined;
    await check(s, slabId);
    expect((await sales(s))[0].shipments).toEqual([{ trackingNumber: "9400111899223197428490" }]);
  });

  test("a paid sale with no shipment, under 14 days old, is read again and picks up the number the seller added", async () => {
    const s = own(await setup());
    await storedPaid(s, 7001, { ageDays: 3, lastUpdated: 1 });
    await cursorNow(s);
    await poll(s);
    expect(slabReads()).toEqual([7001]);
    expect((await saleOf(s, 7001))?.shipments).toBeUndefined();
    (myslabs.slabs.get(7001) as FakeSlab).trackingNumber = "1Z999AA10123456784";
    await poll(s);
    expect((await saleOf(s, 7001))?.shipments).toEqual([{ trackingNumber: "1Z999AA10123456784" }]);
    // Now it holds a shipment: no further read.
    myslabs.calls.length = 0;
    await poll(s);
    expect(slabReads()).toEqual([]);
  });

  test("a re-read that no longer reports paid leaves the stored PAID sale untouched", async () => {
    const s = own(await setup());
    await storedPaid(s, 7201, { ageDays: 3, lastUpdated: 1 });
    await cursorNow(s);
    // The seller's lists no longer show it; the slab itself now reads as awaiting payment.
    myslabs.pending(7201);
    (myslabs.slabs.get(7201) as FakeSlab).unlisted = true;
    await poll(s);
    // Control: the slab was read.
    expect(slabReads()).toEqual([7201]);
    expect(await saleOf(s, 7201)).toMatchObject({ status: "PAID", lastUpdated: 1 });
  });

  test("the window is 14 days: a sale 15 days old, or one that holds a shipment, is never read again", async () => {
    const s = own(await setup());
    await storedPaid(s, 7101, { ageDays: 15, lastUpdated: 1 });
    await storedPaid(s, 7102, { ageDays: 13, lastUpdated: 2 });
    await storedPaid(s, 7103, { ageDays: 1, lastUpdated: 3, shipments: [{ trackingNumber: "ABCDEFGH12" }] });
    await cursorNow(s);
    await poll(s);
    expect(slabReads()).toEqual([7102]);
  });

  test("at most 5 sales are read per poll, the stalest (oldest lastUpdated) first, and the rest wait their turn", async () => {
    const s = own(await setup());
    expect(MYSLABS_TRACKING_READS_PER_POLL).toBe(5);
    expect(MYSLABS_TRACKING_WINDOW_MS).toBe(14 * DAY_MS);
    // Seven eligible sales; lastUpdated 1..7 (7701 stalest). Stored newest-date first.
    for (let i = 7; i >= 1; i -= 1) await storedPaid(s, 7700 + i, { ageDays: 2, lastUpdated: i });
    await cursorNow(s);
    await poll(s);
    expect(slabReads().sort()).toEqual([7701, 7702, 7703, 7704, 7705]);
    // Each read re-wrote its row, so the two left behind are now the stalest.
    myslabs.calls.length = 0;
    await poll(s);
    const second = slabReads();
    expect(second).toHaveLength(5);
    expect(second.slice(0, 2).sort()).toEqual([7706, 7707]);
  });

  test("a failed read of one of them holds the cursor", async () => {
    const s = own(await setup());
    await storedPaid(s, 7801, { ageDays: 1, lastUpdated: 1 });
    await cursorNow(s);
    const before = (await stateRow(s))?.orderCursorAt;
    const realFetch = myslabs.fetch;
    vi.stubGlobal("fetch", (async (url: string | URL | Request) =>
      /\/slabs\/7801$/.test(String(url)) ? new Response("{}", { status: 500 }) : realFetch(url)) as typeof fetch);
    const report = await poll(s);
    expect(report.error).toBeTruthy();
    expect((await stateRow(s))?.orderCursorAt).toBe(before);
  });

  test("the order's own token is minted once, at insert, and never rewritten by a re-read", async () => {
    const s = own(await setup());
    const { slabId } = await liveRaw(s);
    myslabs.paid(slabId, Date.now() + 1000);
    await check(s, slabId);
    const first = (await sales(s))[0].trackPageToken;
    expect(first).toMatch(/^[A-Za-z0-9_-]{22}$/);
    (myslabs.slabs.get(slabId) as FakeSlab).trackingNumber = "9400111899223197428490";
    await check(s, slabId);
    await check(s, slabId);
    expect((await sales(s))[0].trackPageToken).toBe(first);
  });
});

describe("MySlabs sale of a distinct copy's slab (NEO-979)", () => {
  /** A serial copy and an ordinary one; a live slab of its own for `key`, owned by the serial copy when told. */
  async function distinct(opts: { key: (copyId: string) => string; owned: boolean }) {
    const s = own(await setup());
    const cardId = s.cardId;
    const serial = await add(s, cardId, { homeId: s.box, condition: "Near Mint", minPriceCents: 2500, serialNumber: "12/50" });
    await addRaw(s, cardId, "Near Mint");
    const key = opts.key(serial.copyId as string);
    const sku = await link(s, { cardId, key, target: { kind: "raw", condition: "A" }, slabId: "5001" });
    if (opts.owned) {
      await s.t.run(async (ctx) => {
        const row = (await ctx.db.query("myslabsListingLinks").collect())[0];
        await ctx.db.patch(row._id, { copyId: serial.copyId as Id<"collectionCopies"> });
      });
    }
    myslabs.add({ id: 5001, externalId: sku });
    await clearOutbox(s);
    return { s, cardId, serialId: serial.copyId as string, key };
  }

  test("an owned slab keyed R-A-<copyId> lowers that copy when it is paid", async () => {
    const { s, cardId, serialId, key } = await distinct({ key: (id) => `R-A-${id}`, owned: true });
    myslabs.paid(5001, Date.now() + 1000);
    await check(s, 5001);

    const [sale] = await sales(s);
    expect(sale.items[0].problem).toBeUndefined();
    expect(sale.items[0]).toMatchObject({ applied: true, cardId });
    expect((await copies(s, cardId)).map((c) => c.id)).not.toContain(serialId);
    expect(await totalQty(s, cardId)).toBe(1);
    expect(await linkRow(s, cardId, key)).toMatchObject({ status: "sold" });
  });

  test("the ordinary copies' second slab, R-A-S, lowers an ordinary copy when it is paid", async () => {
    const { s, cardId, serialId } = await distinct({ key: () => "R-A-S", owned: false });
    myslabs.paid(5001, Date.now() + 1000);
    await check(s, 5001);

    const [sale] = await sales(s);
    expect(sale.items[0].problem).toBeUndefined();
    expect((await copies(s, cardId)).map((c) => c.id)).toEqual([serialId]);
  });

  test("an owned R-A slab takes its copy although an older ordinary one exists", async () => {
    const { s, cardId, serialId } = await distinct({ key: () => "R-A", owned: true });
    myslabs.paid(5001, Date.now() + 1000);
    await check(s, 5001);
    expect((await copies(s, cardId)).map((c) => c.id)).not.toContain(serialId);
    expect(await totalQty(s, cardId)).toBe(1);
  });

  test("an owned slab whose copy is gone is oversold and takes no other copy", async () => {
    const { s, cardId, serialId } = await distinct({ key: () => "R-A", owned: true });
    await s.t.run(async (ctx) => {
      await ctx.db.delete(serialId as Id<"collectionCopies">);
    });
    myslabs.paid(5001, Date.now() + 1000);
    await check(s, 5001);
    expect(await totalQty(s, cardId)).toBe(1);
    expect((await sales(s))[0].items[0]).toMatchObject({ applied: true, problem: "oversold", shortBy: 1 });
  });

  const photograph = (s: Awaited<ReturnType<typeof distinct>>["s"], copyId: string) =>
    s.t.run(async (ctx) => {
      await ctx.db.insert("collectionCopyPhotos", {
        ownerId: ME.subject,
        copyId: copyId as Id<"collectionCopies">,
        side: "front",
        token: "a".repeat(32),
        contentType: "image/jpeg",
        imageBytes: 1,
        thumbBytes: 1,
        status: "live",
        since: Date.now(),
      });
    });

  test("an unowned R-A slab shows the photographed serial copy that has no slab of its own, and takes it", async () => {
    const { s, cardId, serialId } = await distinct({ key: () => "R-A", owned: false });
    await photograph(s, serialId);
    myslabs.paid(5001, Date.now() + 1000);
    await check(s, 5001);
    expect((await copies(s, cardId)).map((c) => c.id)).not.toContain(serialId);
    expect(await totalQty(s, cardId)).toBe(1);
  });

  /** A second photographed copy: the ordinary one, acquired on `acquiredOn`; the serial one too, on `serialOn`. */
  async function bothPhotographed(
    s: Awaited<ReturnType<typeof distinct>>["s"],
    serialId: string,
    dates: { serial: string; ordinary: string },
  ) {
    await photograph(s, serialId);
    const ordinaryId = await s.t.run(async (ctx) => {
      const ordinary = (await ctx.db.query("collectionCopies").collect()).find((c) => c._id !== serialId)!;
      await ctx.db.patch(serialId as Id<"collectionCopies">, { acquiredOn: dates.serial });
      await ctx.db.patch(ordinary._id, { acquiredOn: dates.ordinary });
      return ordinary._id as string;
    });
    await photograph(s, ordinaryId);
    return ordinaryId;
  }

  test.each([
    ["the serial copy", { serial: "2020-01-01", ordinary: "2026-01-01" }],
    ["the ordinary copy", { serial: "2026-01-01", ordinary: "2020-01-01" }],
  ])("a slab pushed before whose photos it carried was recorded takes the oldest photographed copy: %s", async (who, dates) => {
    const { s, cardId, serialId } = await distinct({ key: () => "R-A", owned: false });
    const ordinaryId = await bothPhotographed(s, serialId, dates);
    myslabs.paid(5001, Date.now() + 1000);
    await check(s, 5001);
    expect((await copies(s, cardId)).map((c) => c.id)).toEqual([who === "the serial copy" ? ordinaryId : serialId]);
  });

  const sentWith = (s: Awaited<ReturnType<typeof distinct>>["s"], copyId: string) =>
    s.t.run(async (ctx) => {
      const row = (await ctx.db.query("myslabsListingLinks").collect())[0];
      await ctx.db.patch(row._id, { photoCopyId: copyId as Id<"collectionCopies"> });
    });

  test("an unowned R-A slab takes the copy whose photos were sent, over an older photographed one", async () => {
    const { s, cardId, serialId } = await distinct({ key: () => "R-A", owned: false });
    const ordinaryId = await bothPhotographed(s, serialId, { serial: "2026-01-01", ordinary: "2020-01-01" });
    await sentWith(s, serialId);
    myslabs.paid(5001, Date.now() + 1000);
    await check(s, 5001);
    expect((await copies(s, cardId)).map((c) => c.id)).toEqual([ordinaryId]);
  });

  test("the R-A-S slab takes the copy whose photos were sent, although a serial was typed on it just before", async () => {
    const { s, cardId, serialId } = await distinct({ key: () => "R-A-S", owned: false });
    await sentWith(s, serialId);
    myslabs.paid(5001, Date.now() + 1000);
    await check(s, 5001);
    expect((await copies(s, cardId)).map((c) => c.id)).not.toContain(serialId);
    expect(await totalQty(s, cardId)).toBe(1);
  });

  test("a late sale on a replaced slab does not go by the current slab's photos", async () => {
    const { s, cardId, serialId } = await distinct({ key: () => "R-A", owned: false });
    // Two serial copies; the current slab carries the newer one's photos.
    const newerId = await s.t.run(async (ctx) => {
      const other = (await ctx.db.query("collectionCopies").collect()).find((c) => c._id !== serialId)!;
      await ctx.db.patch(serialId as Id<"collectionCopies">, { acquiredOn: "2020-01-01" });
      await ctx.db.patch(other._id, { serialNumber: "13/50", acquiredOn: "2026-01-01" });
      return other._id as string;
    });
    await photograph(s, serialId);
    await photograph(s, newerId);
    await sentWith(s, newerId);
    await s.t.run(async (ctx) => {
      const row = (await ctx.db.query("myslabsListingLinks").collect())[0];
      await ctx.db.patch(row._id, { slabId: "5002", previousSlabIds: ["5001"] });
    });

    myslabs.paid(5001, Date.now() + 1000);
    await check(s, 5001);

    expect((await copies(s, cardId)).map((c) => c.id)).toEqual([newerId]);
  });

  test("an unowned R-A slab leaves a serial copy with its own slab alone", async () => {
    const { s, cardId, serialId } = await distinct({ key: () => "R-A", owned: false });
    await photograph(s, serialId);
    await link(s, { cardId, key: `R-A-${serialId}`, target: { kind: "raw", condition: "A" }, slabId: "5002" });
    await s.t.run(async (ctx) => {
      const row = (await ctx.db.query("myslabsListingLinks").collect()).find((l) => l.listingKey !== "R-A")!;
      await ctx.db.patch(row._id, { copyId: serialId as Id<"collectionCopies"> });
    });
    myslabs.paid(5001, Date.now() + 1000);
    await check(s, 5001);
    expect((await copies(s, cardId)).map((c) => c.id)).toEqual([serialId]);
  });

  test("the ordinary copies' R-A-S slab takes no distinct copy: it is oversold when none is left", async () => {
    const { s, cardId, serialId } = await distinct({ key: () => "R-A-S", owned: false });
    await s.t.run(async (ctx) => {
      for (const c of await ctx.db.query("collectionCopies").collect()) if (c._id !== serialId) await ctx.db.delete(c._id);
    });
    myslabs.paid(5001, Date.now() + 1000);
    await check(s, 5001);
    expect((await copies(s, cardId)).map((c) => c.id)).toEqual([serialId]);
    expect((await sales(s))[0].items[0]).toMatchObject({ applied: true, problem: "oversold", shortBy: 1 });
  });

  test("an unowned R-A slab leaves the unpictured serial copy alone while an ordinary one exists", async () => {
    const { s, cardId, serialId } = await distinct({ key: () => "R-A", owned: false });
    myslabs.paid(5001, Date.now() + 1000);
    await check(s, 5001);
    expect((await copies(s, cardId)).map((c) => c.id)).toEqual([serialId]);
  });
});
