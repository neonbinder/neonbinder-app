/**
 * NEO-749 — the MySlabs drain against a fake MySlabs seller API: the first
 * list, only what changed is sent (PUT only when `pushed` differs), relisting
 * after an end or a sale, adoption after a crash, a throttle, a slab pending
 * payment left alone, a live slab whose card NB can no longer list (no price,
 * under the minimum, no photo) taken down and every other hold leaving it
 * alone (NEO-973), the withdraw at zero, the owner's minimum counted into the finish, and the seller binding.
 * Nothing reaches MySlabs: `fetch` is the fake, tokens come from a stubbed
 * credentials module.
 */
import { convexTest } from "convex-test";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { drainOwnerImpl, type DrainCtx, type DrainReport } from "./listingDrain";
import { MYSLABS_CARD_REJECTED, MYSLABS_STEP_SAYS, recordStuck } from "./listingDrainMyslabs";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import { myslabsSkuOwnerPart } from "./lib/myslabsListing";
import { addedWithPrice } from "../lib/testing/common-prices";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const creds = vi.hoisted(() => ({ token: "tok-1" as string | null, refreshCalls: 0 }));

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
      handler: async () => {
        creds.refreshCalls += 1;
        return { refreshed: false };
      },
    }),
  };
});
await import("./credentials");

vi.mock("./lib/convexIdCodec", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/convexIdCodec")>();
  return { ...actual, tableNumberOf: (id: string) => (/^\d+[A-Za-z]+$/.test(id) ? 1 : null) };
});

const OWNER = "collector_myslabs_drain_001";
const ME = { subject: OWNER };
const NOW = 1_700_000_000_000;
const ACCOUNT_KEY = "b".repeat(64);
const API = "https://myslabs.com/api/v2";

// ── A fake MySlabs seller ────────────────────────────────────────────────────

interface Call {
  method: string;
  path: string;
  query: URLSearchParams;
  json: Record<string, unknown> | undefined;
}

interface FakeSlab {
  id: number;
  body: Record<string, unknown>;
  forSale: boolean;
  sold: boolean;
  /** Set once the buyer has paid; a sold slab without one awaits payment. */
  soldDate?: string;
}

class FakeMyslabs {
  slabs = new Map<number, FakeSlab>();
  calls: Call[] = [];
  nextId = 1000;
  /** An account in vacation mode: `GET /my/slabs` for-sale answers `[]` whatever is live (NEO-774 saw it; NEO-819: MySlabs named the cause). */
  forSaleListEmpty = false;
  /** Answers handed out before the fake's own, matched by `method path-suffix`. */
  faults: Array<{ match: string; status?: number; body?: unknown; networkAfterCreate?: boolean; network?: boolean }> = [];

  callsTo = (method: string, path: RegExp | string = /./): Call[] =>
    this.calls.filter((c) => c.method === method && (typeof path === "string" ? c.path === path : path.test(c.path)));

  fail(match: string, status: number, body: unknown = { detail: "no" }): void {
    this.faults.push({ match, status, body });
  }

  /** A POST that makes the slab and then loses the answer (a crash between create and record). */
  loseNextCreateAnswer(): void {
    this.faults.push({ match: "POST /slabs", networkAfterCreate: true });
  }

  /** A call that never reaches MySlabs: the connection fails and nothing is made. */
  failNetwork(match: string): void {
    this.faults.push({ match, network: true });
  }

  private view(s: FakeSlab): Record<string, unknown> {
    return {
      id: s.id,
      title: s.body.title,
      for_sale: s.forSale,
      sold: s.sold,
      status: s.sold ? "Sold" : s.forSale ? "Buy It Now" : "Draft",
      sold_date: s.soldDate ?? null,
      price: Number(s.body.price),
      shipping_cost: Number(s.body.shipping_cost),
      allow_offer: s.body.allow_offer,
      external_id: s.body.external_id,
    };
  }

  private respond(status: number, body: unknown): Response {
    return new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }

  fetch = (async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const u = new URL(String(url));
    const method = init?.method ?? "GET";
    const path = u.pathname.replace(/^\/api\/v2/, "");
    const json = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    this.calls.push({ method, path, query: u.searchParams, json });
    const key = `${method} ${path.replace(/\/\d+$/, "/{id}")}`;
    const faultAt = this.faults.findIndex((f) => f.match === key || f.match === `${method} ${path}`);
    if (faultAt >= 0) {
      const fault = this.faults.splice(faultAt, 1)[0];
      if (fault.network) throw new Error("ECONNRESET");
      if (fault.networkAfterCreate && json) {
        this.create(json);
        throw new Error("ECONNRESET");
      }
      return this.respond(fault.status ?? 500, fault.body);
    }
    if (method === "POST" && path === "/slabs") {
      if (!json) return this.respond(400, { detail: "no body" });
      return this.respond(201, this.view(this.create(json)));
    }
    if (method === "GET" && path === "/my/slabs") {
      const status = u.searchParams.get("status");
      const query = u.searchParams.get("query");
      const page = Number(u.searchParams.get("page") ?? "1");
      const count = Number(u.searchParams.get("page_count") ?? "50");
      let rows = [...this.slabs.values()].sort((a, b) => a.id - b.id);
      rows = rows.filter((s) => (status === "sold" ? s.sold : s.forSale && !s.sold));
      if (status !== "sold" && this.forSaleListEmpty) rows = [];
      // MySlabs' `query` searches titles only, so a SKU finds nothing.
      if (query) rows = rows.filter((s) => String(s.body.title ?? "").includes(query));
      return this.respond(200, rows.slice((page - 1) * count, page * count).map((s) => this.view(s)));
    }
    const m = /^\/slabs\/(\d+)$/.exec(path);
    if (m) {
      const slab = this.slabs.get(Number(m[1]));
      if (!slab) return this.respond(404, { detail: "Not found" });
      if (method === "GET") return this.respond(200, this.view(slab));
      if (method === "PUT") {
        if (slab.sold) return this.respond(403, { detail: "sold" });
        slab.body = { ...json };
        return this.respond(200, this.view(slab));
      }
      if (method === "DELETE") {
        if (slab.sold) return this.respond(403, { detail: "sold" });
        this.slabs.delete(slab.id);
        return this.respond(204, undefined);
      }
    }
    return this.respond(404, { detail: "unknown" });
  }) as typeof fetch;

  private create(body: Record<string, unknown>): FakeSlab {
    this.nextId += 1;
    const slab: FakeSlab = { id: this.nextId, body: { ...body }, forSale: body.for_sale !== false, sold: false };
    this.slabs.set(slab.id, slab);
    return slab;
  }

  /** The one slab with this SKU, if any. */
  bySku(sku: string): FakeSlab | undefined {
    return [...this.slabs.values()].find((s) => s.body.external_id === sku);
  }
}

// ── Seeding ──────────────────────────────────────────────────────────────────

type T = ReturnType<typeof convexTest>;

async function seedVariant(t: T, opts: { sport?: string; season?: string; cards: Array<{ number: string; title?: string }> }) {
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
    const sport = await row("sport", opts.sport ?? "Baseball");
    const year = await row("year", opts.season ?? "2021", sport);
    const set = await row("setName", "Topps", year);
    const variant = await row("variantType", "Base", set);
    const cardIds: Array<Id<"cardChecklist">> = [];
    let i = 0;
    for (const c of opts.cards) {
      cardIds.push(
        await ctx.db.insert("cardChecklist", {
          selectorOptionId: variant,
          cardNumber: c.number,
          cardName: `Player ${c.number}`,
          listingTitle: c.title ?? `2021 Topps #${c.number}`,
          features: { season: opts.season ?? "2021" },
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

async function setup(opts: { settings?: Record<string, unknown> | null; accountKey?: string | null } = {}) {
  const t = convexTest(schema, modules);
  const me = t.withIdentity(ME);
  await me.mutation(api.collectionContainers.ensureSystem, {});
  const box = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Box A" })).containerId;
  await t.run(async (ctx) => {
    await ctx.db.insert("userProfiles", {
      userId: OWNER,
      ...(opts.accountKey === null ? {} : { marketplaceAccountIds: { myslabsAccountKey: opts.accountKey ?? ACCOUNT_KEY } }),
      siteCredentials: [{ site: "myslabs", hasCredentials: true }],
    } as never);
    if (opts.settings) {
      await ctx.db.insert("myslabsSellerSettings", { ownerId: OWNER, ...opts.settings, lastUpdated: NOW } as never);
    }
    await ctx.db.insert("marketplaceListingStates", {
      ownerId: OWNER,
      platform: "myslabs",
      listingStartedAt: NOW,
      lastUpdated: NOW,
    });
  });
  return { t, me, box };
}
type S = Awaited<ReturnType<typeof setup>>;

let tokenSeq = 0;
/** 32 hex characters, unique per photo. */
const nextToken = () => {
  tokenSeq += 1;
  return tokenSeq.toString(16).padStart(32, "0");
};

// NEO-844: a card goes into a box only with the owner's common price in place at
// the add; it is taken back after, so the copy is read as the test built it.
const add = (s: S, cardId: Id<"cardChecklist">, details: Record<string, unknown>) =>
  addedWithPrice(s.t, OWNER, [cardId], () =>
    s.me.mutation(api.collection.addLineItem, { cardId, details: { quantity: 1, ...details } as never }),
  );

/** Adds a copy and gives it a live front photo. */
async function addWithPhoto(s: S, cardId: Id<"cardChecklist">, details: Record<string, unknown>, token = nextToken()) {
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
  return { ...r, token };
}

async function queue(s: S, rows: Array<{ cardId: Id<"cardChecklist">; variantId: Id<"selectorOptions"> }>) {
  return s.t.run(async (ctx) => {
    for (const r of rows) {
      const existing = await ctx.db
        .query("listingOutbox")
        .withIndex("by_owner_platform_card", (q) => q.eq("ownerId", OWNER).eq("platform", "myslabs").eq("cardId", r.cardId))
        .unique();
      if (existing) await ctx.db.patch(existing._id, { seq: existing.seq + 1, variantId: r.variantId });
      else
        await ctx.db.insert("listingOutbox", {
          ownerId: OWNER,
          platform: "myslabs",
          cardId: r.cardId,
          variantId: r.variantId,
          seq: 1,
          changedAt: NOW,
        });
    }
  });
}

const outbox = (s: S) => s.t.run(async (ctx) => await ctx.db.query("listingOutbox").collect());
const links = (s: S) => s.t.run(async (ctx) => await ctx.db.query("myslabsListingLinks").collect());
const linkFor = async (s: S, cardId: Id<"cardChecklist">, key: string) =>
  (await links(s)).find((l) => l.cardId === cardId && l.listingKey === key) ?? null;
const record = (s: S, variantId: Id<"selectorOptions">) =>
  s.t.run(async (ctx) =>
    ctx.db
      .query("marketplaceListingSyncs")
      .withIndex("by_owner_variant_platform", (q) => q.eq("ownerId", OWNER).eq("variantId", variantId).eq("platform", "myslabs"))
      .unique(),
  );
const state = (s: S) =>
  s.t.run(async (ctx) =>
    ctx.db
      .query("marketplaceListingStates")
      .withIndex("by_owner_platform", (q) => q.eq("ownerId", OWNER).eq("platform", "myslabs"))
      .unique(),
  );

function stubCtx(t: T): DrainCtx {
  return {
    runQuery: ((ref: never, args: never) => (t.query as (r: unknown, a: unknown) => Promise<unknown>)(ref, args)) as DrainCtx["runQuery"],
    runMutation: ((ref: never, args: never) => (t.mutation as (r: unknown, a: unknown) => Promise<unknown>)(ref, args)) as DrainCtx["runMutation"],
    runAction: ((ref: never, args: never) => (t.action as (r: unknown, a: unknown) => Promise<unknown>)(ref, args)) as DrainCtx["runAction"],
  };
}

const drain = (s: S, extra: { fullVariantIds?: Array<Id<"selectorOptions">> } = {}): Promise<DrainReport> =>
  drainOwnerImpl(stubCtx(s.t), { ownerId: OWNER, platform: "myslabs", ...extra }, {});

let myslabs: FakeMyslabs;

beforeEach(() => {
  creds.token = "tok-1";
  creds.refreshCalls = 0;
  myslabs = new FakeMyslabs();
  vi.stubEnv("MYSLABS_ENVIRONMENT", "production");
  vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "");
  vi.stubEnv("CONVEX_SITE_URL", "https://example.convex.site");
  vi.stubGlobal("fetch", myslabs.fetch);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** One listed card: a Near Mint copy at `priceCents` with a photo, queued. */
async function oneCard(s: S, priceCents = 2500, over: Record<string, unknown> = {}) {
  const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
  const copy = await addWithPhoto(s, v.cardIds[0], { homeId: s.box, condition: "Near Mint", minPriceCents: priceCents, ...over });
  await queue(s, [{ cardId: v.cardIds[0], variantId: v.variantId }]);
  return { v, card: v.cardIds[0], copy };
}
/**
 * NB holds a live slab on this account, on a card of another variant (a link row only: the
 * variant under test is untouched). With the fake's list in vacation mode this is a live slab
 * NB cannot see on the list (NEO-819); the card's own `posting` link already makes an empty
 * list unreliable.
 */
async function liveSlabElsewhere(s: S) {
  const other = await seedVariant(s.t, { cards: [{ number: "90" }] });
  await s.t.run(async (ctx) => {
    await ctx.db.insert("myslabsListingLinks", {
      ownerId: OWNER,
      cardId: other.cardIds[0],
      listingKey: "R-A",
      target: { kind: "raw", condition: "A" },
      sku: `NB3-${OWNER_PART}-${other.cardIds[0]}-R-A`,
      slabId: "9001",
      status: "live",
      lastUpdated: NOW,
    } as never);
  });
}
/**
 * A slab on the account that is not NB's (made on MySlabs by hand): a for-sale list that is not empty,
 * so it is believed (an empty list is the account's vacation mode as far as NB can tell, NEO-819).
 */
function otherSlabOnMyslabs(): void {
  myslabs.slabs.set(1, {
    id: 1,
    body: { title: "Made by hand", price: "1.00", shipping_cost: "0.00", allow_offer: false, external_id: "by-hand-1" },
    forSale: true,
    sold: false,
  });
}
const OWNER_PART = await myslabsSkuOwnerPart(OWNER);
const skuOf = (card: string, key: string) => `NB3-${OWNER_PART}-${card}-${key}`;

// ── Tests ───────────────────────────────────────────────────────────────────

describe("MySlabs drain: the first list", () => {
  test("POSTs one raw slab with NB's own values and records the link, then clears the queue", async () => {
    const s = await setup();
    const { v, card, copy } = await oneCard(s);
    const report = await drain(s);
    expect(report).toMatchObject({ claimed: true, stoppedFor: "done", variants: [{ variantId: v.variantId, result: "ok" }] });

    const posts = myslabs.callsTo("POST", "/slabs");
    expect(posts).toHaveLength(1);
    expect(posts[0].json).toMatchObject({
      title: "2021 Topps #1",
      price: "25.00",
      shipping_cost: "0.00",
      allow_offer: true,
      minimum_offer: "17.00",
      year: 2021,
      category: "BASEBALL",
      publish_type: "RAW_CARD_SINGLE",
      condition: "MYSLABS_A",
      external_id: skuOf(card, "R-A"),
      slab_image_1: `https://example.convex.site/copy-photo/${copy.token}/image`,
    });

    const link = await linkFor(s, card, "R-A");
    expect(link).toMatchObject({ status: "live", sku: skuOf(card, "R-A"), target: { kind: "raw", condition: "A" } });
    expect(link?.slabId).toBe(String(myslabs.bySku(skuOf(card, "R-A"))?.id));
    expect(link?.pushed).toMatchObject({ priceCents: 2500, shippingCents: 0, allowOffer: true, minimumOfferCents: 1700 });
    expect(await outbox(s)).toEqual([]);
    expect(await record(s, v.variantId)).toMatchObject({ status: "idle", counts: { listed: 1, pushed: 1, zeroed: 0 } });
  });

  test("the seller binding is recorded on the state, and an account that lists from another owner stops the drain", async () => {
    const s = await setup();
    await oneCard(s);
    await s.t.run(async (ctx) => {
      await ctx.db.insert("marketplaceListingStates", {
        ownerId: "someone_else",
        platform: "myslabs",
        platformAccountId: ACCOUNT_KEY,
        listingStartedAt: NOW,
        lastUpdated: NOW,
      });
    });
    const report = await drain(s);
    expect(report.stoppedFor).toBe("sellerConflict");
    expect(myslabs.calls).toEqual([]);
  });

  test("an owner with no stored account key is stopped before any call", async () => {
    const s = await setup({ accountKey: null });
    const { v } = await oneCard(s);
    await drain(s);
    expect(myslabs.callsTo("POST")).toEqual([]);
    expect(await record(s, v.variantId)).toMatchObject({ status: "error" });
  });

  test("a graded copy lists as SLABBED_CARD with BECKETT for BGS, and its title ends with grader and grade", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "7" }] });
    await addWithPhoto(s, v.cardIds[0], { homeId: s.box, grading: { grader: "BGS", grade: "9.5", cert: "C123" }, minPriceCents: 9900 });
    await queue(s, [{ cardId: v.cardIds[0], variantId: v.variantId }]);
    await drain(s);
    const sku = skuOf(v.cardIds[0], "G-BGS-9.5-C123");
    expect(myslabs.bySku(sku)?.body).toMatchObject({
      publish_type: "SLABBED_CARD",
      card_type: "BECKETT",
      grade: 9.5,
      title: "2021 Topps #7 BGS 9.5",
      price: "99.00",
    });
    expect(myslabs.bySku(sku)?.body).not.toHaveProperty("condition");
  });

  test("a slab without its own price is not listed, never takes the common price, and is not reported (NEO-803)", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "7" }] });
    await addWithPhoto(s, v.cardIds[0], { homeId: s.box, grading: { grader: "PSA", grade: "10" } });
    await s.t.run(async (ctx) => {
      await ctx.db.insert("variantCommonPrices", { ownerId: OWNER, variantId: v.variantId, priceCents: 5000, lastUpdated: NOW });
    });
    await queue(s, [{ cardId: v.cardIds[0], variantId: v.variantId }]);
    await drain(s);
    expect(myslabs.callsTo("POST")).toEqual([]);
    const rec = await record(s, v.variantId);
    expect(rec?.problems).toEqual([]);
    expect(rec?.counts?.skipped).toBe(0);
  });

  test("a raw card with only the common price is not listed at it and is not reported (NEO-803)", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "7" }] });
    // The box's listing gate wants a price at add time, so the common price goes in first.
    await s.t.run(async (ctx) => {
      await ctx.db.insert("variantCommonPrices", { ownerId: OWNER, variantId: v.variantId, priceCents: 5000, lastUpdated: NOW });
    });
    await addWithPhoto(s, v.cardIds[0], { homeId: s.box, condition: "Near Mint" });
    await queue(s, [{ cardId: v.cardIds[0], variantId: v.variantId }]);
    await drain(s);
    expect(myslabs.callsTo("POST")).toEqual([]);
    const rec = await record(s, v.variantId);
    expect(rec?.problems).toEqual([]);
    expect(rec?.counts?.skipped).toBe(0);
  });

  test("TAG is listed with card_type OTHER (NEO-761)", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "7" }] });
    await addWithPhoto(s, v.cardIds[0], { homeId: s.box, grading: { grader: "TAG", grade: "10" }, minPriceCents: 9000 });
    await queue(s, [{ cardId: v.cardIds[0], variantId: v.variantId }]);
    await drain(s);
    expect(myslabs.callsTo("POST")).toHaveLength(1);
    expect(myslabs.callsTo("POST")[0].json).toMatchObject({ publish_type: "SLABBED_CARD", card_type: "OTHER", grade: 10 });
    expect((await record(s, v.variantId))?.problems ?? []).toEqual([]);
  });

  test("NEO-978: a signed card with no autograph type lists: MySlabs has no field for the type", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    await s.t.run((ctx) => ctx.db.patch(v.cardIds[0], { attributes: ["AU"], features: { season: "2024", autographed: "None" } }));
    await addWithPhoto(s, v.cardIds[0], { homeId: s.box, grading: { grader: "PSA", grade: "10" }, minPriceCents: 9000 });
    await queue(s, [{ cardId: v.cardIds[0], variantId: v.variantId }]);
    await drain(s);
    expect(myslabs.callsTo("POST")).toHaveLength(1);
    expect((await record(s, v.variantId))?.problems ?? []).toEqual([]);
  });

  test("a title over 150 characters is titleTooLong and nothing is sent", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1", title: "x".repeat(145) }] });
    await addWithPhoto(s, v.cardIds[0], { homeId: s.box, grading: { grader: "PSA", grade: "10" }, minPriceCents: 9000 });
    await queue(s, [{ cardId: v.cardIds[0], variantId: v.variantId }]);
    await drain(s);
    expect(myslabs.callsTo("POST")).toEqual([]);
    expect((await record(s, v.variantId))?.problems).toEqual([expect.objectContaining({ reason: "titleTooLong" })]);
  });

  test("a card with no photo is held noPhoto", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    await add(s, v.cardIds[0], { homeId: s.box, condition: "Near Mint", minPriceCents: 2500 });
    await queue(s, [{ cardId: v.cardIds[0], variantId: v.variantId }]);
    await drain(s);
    expect(myslabs.callsTo("POST")).toEqual([]);
    expect((await record(s, v.variantId))?.problems).toEqual([expect.objectContaining({ reason: "noPhoto" })]);
    // NEO-973: a shared slab's hold names no copy.
    expect((await record(s, v.variantId))?.problems[0]).not.toHaveProperty("copyId");
  });

  test("a price under the owner's minimum is not listed and only counted", async () => {
    const s = await setup({ settings: { minimumCents: 1000 } });
    const v = await seedVariant(s.t, { cards: [{ number: "1" }, { number: "2" }, { number: "3" }] });
    await addWithPhoto(s, v.cardIds[0], { homeId: s.box, condition: "Near Mint", minPriceCents: 500 });
    await addWithPhoto(s, v.cardIds[1], { homeId: s.box, condition: "Near Mint", minPriceCents: 999 });
    await addWithPhoto(s, v.cardIds[2], { homeId: s.box, condition: "Near Mint", minPriceCents: 1000 });
    await queue(s, v.cardIds.map((cardId) => ({ cardId, variantId: v.variantId })));
    await drain(s);
    expect(myslabs.callsTo("POST")).toHaveLength(1);
    const rec = await record(s, v.variantId);
    expect(rec).toMatchObject({ status: "idle", belowMinimum: 2 });
    expect(rec?.problems ?? []).toEqual([]);
    expect(rec?.counts).toMatchObject({ listed: 1, pushed: 1 });
  });

  test("the owner's settings ride on the slab: offers off, shipping amount", async () => {
    const s = await setup({ settings: { allowOffers: false, shippingCents: 450 } });
    const { card } = await oneCard(s);
    await drain(s);
    const body = myslabs.bySku(skuOf(card, "R-A"))?.body;
    expect(body).toMatchObject({ allow_offer: false, shipping_cost: "4.50" });
    expect(body).not.toHaveProperty("minimum_offer");
    expect((await linkFor(s, card, "R-A"))?.pushed).not.toHaveProperty("minimumOfferCents");
  });

  test("the owner's minimum offer percent sets minimum_offer on the POST", async () => {
    const s = await setup({ settings: { minimumOfferPercent: 85 } });
    const { card } = await oneCard(s);
    await drain(s);
    expect(myslabs.bySku(skuOf(card, "R-A"))?.body).toMatchObject({ allow_offer: true, minimum_offer: "21.00" });
    expect((await linkFor(s, card, "R-A"))?.pushed?.minimumOfferCents).toBe(2100);
  });

  test("a sport MySlabs has no category for is OTHER", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { sport: "Pokemon", season: "1999", cards: [{ number: "1" }] });
    await addWithPhoto(s, v.cardIds[0], { homeId: s.box, condition: "Mint", minPriceCents: 2500 });
    await queue(s, [{ cardId: v.cardIds[0], variantId: v.variantId }]);
    await drain(s);
    expect(myslabs.bySku(skuOf(v.cardIds[0], "R-A"))?.body).toMatchObject({ category: "OTHER", year: 1999 });
  });

  test("identical raw copies in one condition are ONE listing", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    await addWithPhoto(s, v.cardIds[0], { homeId: s.box, condition: "Near Mint", minPriceCents: 2500 });
    await addWithPhoto(s, v.cardIds[0], { homeId: s.box, condition: "Mint", minPriceCents: 2600, quantity: 2 });
    await queue(s, [{ cardId: v.cardIds[0], variantId: v.variantId }]);
    await drain(s);
    expect(myslabs.callsTo("POST")).toHaveLength(1);
    expect(myslabs.slabs.size).toBe(1);
  });
});

describe("MySlabs drain: only what changed is sent", () => {
  test("a second run with nothing changed sends nothing", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await drain(s);
    myslabs.calls = [];
    await queue(s, [{ cardId: card, variantId: v.variantId }]);
    await drain(s);
    expect(myslabs.calls.filter((c) => c.method !== "GET")).toEqual([]);
    expect(await record(s, v.variantId)).toMatchObject({ status: "idle", counts: { listed: 1, pushed: 0 } });
  });

  test("a price change is one full PUT of the slab, and an unchanged run after it sends nothing", async () => {
    const s = await setup();
    const { v, card, copy } = await oneCard(s);
    await drain(s);
    const slabId = (await linkFor(s, card, "R-A"))?.slabId as string;
    await s.t.run(async (ctx) => {
      await ctx.db.patch(copy.copyId as Id<"collectionCopies">, { minPriceCents: 3100 });
    });
    myslabs.calls = [];
    await queue(s, [{ cardId: card, variantId: v.variantId }]);
    await drain(s);
    const puts = myslabs.callsTo("PUT", `/slabs/${slabId}`);
    expect(puts).toHaveLength(1);
    expect(puts[0].json).toMatchObject({ price: "31.00", title: "2021 Topps #1", external_id: skuOf(card, "R-A") });
    expect(puts[0].json).not.toHaveProperty("card_type");
    expect(myslabs.callsTo("POST")).toEqual([]);
    expect((await linkFor(s, card, "R-A"))?.pushed?.priceCents).toBe(3100);
    myslabs.calls = [];
    await queue(s, [{ cardId: card, variantId: v.variantId }]);
    await drain(s);
    expect(myslabs.calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  test("a changed owner setting (shipping) reaches the live slab by PUT", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await drain(s);
    await s.t.run(async (ctx) => {
      await ctx.db.insert("myslabsSellerSettings", { ownerId: OWNER, shippingCents: 300, lastUpdated: NOW } as never);
    });
    myslabs.calls = [];
    await queue(s, [{ cardId: card, variantId: v.variantId }]);
    await drain(s);
    expect(myslabs.callsTo("PUT")).toHaveLength(1);
    expect(myslabs.bySku(skuOf(card, "R-A"))?.body.shipping_cost).toBe("3.00");
  });

  test("a changed minimum offer percent reaches the live slab by one PUT, then an unchanged run sends nothing", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await drain(s);
    expect(myslabs.bySku(skuOf(card, "R-A"))?.body.minimum_offer).toBe("17.00");
    await s.t.run(async (ctx) => {
      await ctx.db.insert("myslabsSellerSettings", { ownerId: OWNER, minimumOfferPercent: 50, lastUpdated: NOW } as never);
    });
    myslabs.calls = [];
    await queue(s, [{ cardId: card, variantId: v.variantId }]);
    await drain(s);
    const puts = myslabs.callsTo("PUT");
    expect(puts).toHaveLength(1);
    expect(puts[0].json).toMatchObject({ minimum_offer: "12.00", allow_offer: true });
    expect(myslabs.callsTo("POST")).toEqual([]);
    expect((await linkFor(s, card, "R-A"))?.pushed?.minimumOfferCents).toBe(1200);
    myslabs.calls = [];
    await queue(s, [{ cardId: card, variantId: v.variantId }]);
    await drain(s);
    expect(myslabs.calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  test("a live slab pushed before the minimum offer existed (no minimumOfferCents on the link) is PUT once with offers on", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await drain(s);
    await s.t.run(async (ctx) => {
      const link = await ctx.db.query("myslabsListingLinks").first();
      const { minimumOfferCents: _dropped, ...rest } = link!.pushed!;
      await ctx.db.patch(link!._id, { pushed: rest });
    });
    myslabs.calls = [];
    await queue(s, [{ cardId: card, variantId: v.variantId }]);
    await drain(s);
    expect(myslabs.callsTo("PUT")).toHaveLength(1);
    expect((await linkFor(s, card, "R-A"))?.pushed?.minimumOfferCents).toBe(1700);
  });

  test("a graded PUT carries card_type", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "7" }] });
    const copy = await addWithPhoto(s, v.cardIds[0], { homeId: s.box, grading: { grader: "PSA", grade: "10", cert: "99" }, minPriceCents: 9000 });
    await queue(s, [{ cardId: v.cardIds[0], variantId: v.variantId }]);
    await drain(s);
    await s.t.run(async (ctx) => {
      await ctx.db.patch(copy.copyId as Id<"collectionCopies">, { minPriceCents: 9500 });
    });
    myslabs.calls = [];
    await queue(s, [{ cardId: v.cardIds[0], variantId: v.variantId }]);
    await drain(s);
    expect(myslabs.callsTo("PUT")[0].json).toMatchObject({ card_type: "PSA", grade: 10, price: "95.00" });
  });
});

describe("MySlabs drain: withdraw, relist, and what is never touched", () => {
  const withdrawn = async (s: S, card: Id<"cardChecklist">, variantId: Id<"selectorOptions">, copyId: string) => {
    await s.t.run(async (ctx) => {
      await ctx.db.delete(copyId as Id<"collectionCopies">);
    });
    await queue(s, [{ cardId: card, variantId }]);
  };

  test("count 0 DELETEs the slab (offers rejected) and the link goes ended", async () => {
    const s = await setup();
    const { v, card, copy } = await oneCard(s);
    await drain(s);
    const slabId = (await linkFor(s, card, "R-A"))?.slabId as string;
    myslabs.calls = [];
    await withdrawn(s, card, v.variantId, copy.copyId as string);
    await drain(s);
    const dels = myslabs.callsTo("DELETE", `/slabs/${slabId}`);
    expect(dels).toHaveLength(1);
    expect(dels[0].query.get("reject_pending_offers")).toBe("true");
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "ended" });
    expect(myslabs.slabs.size).toBe(0);
    expect(await record(s, v.variantId)).toMatchObject({ status: "idle", counts: { listed: 0, zeroed: 1 } });
  });

  test("stock back after an end is a new POST on the same key, and the old slab id is remembered", async () => {
    const s = await setup();
    const { v, card, copy } = await oneCard(s);
    await drain(s);
    const first = (await linkFor(s, card, "R-A"))?.slabId as string;
    await withdrawn(s, card, v.variantId, copy.copyId as string);
    await drain(s);
    await addWithPhoto(s, card, { homeId: s.box, condition: "Near Mint", minPriceCents: 2500 });
    await queue(s, [{ cardId: card, variantId: v.variantId }]);
    await drain(s);
    const link = await linkFor(s, card, "R-A");
    expect(link).toMatchObject({ status: "live" });
    expect(link?.slabId).not.toBe(first);
    expect(link?.previousSlabIds).toEqual([first]);
    expect((await links(s)).filter((l) => l.cardId === card)).toHaveLength(1);
    expect(myslabs.slabs.size).toBe(1);
  });

  test("a slab that sold (link sold) is relisted as a fresh POST when stock returns", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await drain(s);
    const first = (await linkFor(s, card, "R-A"))?.slabId as string;
    await s.t.run(async (ctx) => {
      const row = (await ctx.db.query("myslabsListingLinks").collect())[0];
      await ctx.db.patch(row._id, { status: "sold" });
    });
    await queue(s, [{ cardId: card, variantId: v.variantId }]);
    await drain(s);
    const link = await linkFor(s, card, "R-A");
    expect(link).toMatchObject({ status: "live" });
    expect(link?.slabId).not.toBe(first);
    expect(link?.previousSlabIds).toEqual([first]);
  });

  test("a pending slab is never PUT or DELETEd, however NB's data moves", async () => {
    const s = await setup();
    const { v, card, copy } = await oneCard(s);
    await drain(s);
    await s.t.run(async (ctx) => {
      const row = (await ctx.db.query("myslabsListingLinks").collect())[0];
      await ctx.db.patch(row._id, { status: "pending" });
      await ctx.db.patch(copy.copyId as Id<"collectionCopies">, { minPriceCents: 4000 });
    });
    myslabs.calls = [];
    await queue(s, [{ cardId: card, variantId: v.variantId }]);
    await drain(s);
    expect(myslabs.calls.filter((c) => c.method !== "GET")).toEqual([]);
    await withdrawn(s, card, v.variantId, copy.copyId as string);
    await drain(s);
    expect(myslabs.calls.filter((c) => c.method !== "GET")).toEqual([]);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "pending" });
  });

  test("a DELETE refused 403 (sold or being paid for) leaves the link pending, never retried as a failure", async () => {
    const s = await setup();
    const { v, card, copy } = await oneCard(s);
    await drain(s);
    await withdrawn(s, card, v.variantId, copy.copyId as string);
    myslabs.fail("DELETE /slabs/{id}", 403, { detail: "sold" });
    await drain(s);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "pending" });
    expect(await record(s, v.variantId)).toMatchObject({ status: "idle" });
  });

  test("a DELETE refused 400 is that card's rejection with MySlabs' own sanitised line and a full stop", async () => {
    const s = await setup();
    const { v, card, copy } = await oneCard(s);
    await drain(s);
    await withdrawn(s, card, v.variantId, copy.copyId as string);
    myslabs.fail("DELETE /slabs/{id}", 400, { detail: "slab cannot be removed", title: ["bad"] });
    await drain(s);
    const rec = await record(s, v.variantId);
    expect(rec?.problems).toEqual([{ cardId: card, reason: "rejected", detail: "slab cannot be removed.", stillUp: true }]);
    expect(JSON.stringify(rec)).not.toContain("bad");
  });

  test("a DELETE refused 400 with no readable body keeps the withdraw step's own sentence", async () => {
    const s = await setup();
    const { v, card, copy } = await oneCard(s);
    await drain(s);
    await withdrawn(s, card, v.variantId, copy.copyId as string);
    myslabs.fail("DELETE /slabs/{id}", 400, {});
    await drain(s);
    const rec = await record(s, v.variantId);
    expect(rec?.problems).toEqual([{ cardId: card, reason: "rejected", detail: MYSLABS_CARD_REJECTED.withdraw, stillUp: true }]);
  });
});

describe("MySlabs drain: a crash between create and record", () => {
  test("the lost POST answer leaves a `posting` link; the next run finds the slab by SKU and adopts it, never a second POST", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    myslabs.loseNextCreateAnswer();
    const first = await drain(s);
    expect(first.variants[0].result).toBe("error");
    const sku = skuOf(card, "R-A");
    expect(myslabs.slabs.size).toBe(1);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "posting" });
    // The queued row survives for the retry.
    expect(await outbox(s)).toHaveLength(1);

    myslabs.calls = [];
    await drain(s);
    expect(myslabs.callsTo("POST")).toEqual([]);
    expect(myslabs.slabs.size).toBe(1);
    const link = await linkFor(s, card, "R-A");
    expect(link).toMatchObject({ status: "live", slabId: String(myslabs.bySku(sku)?.id) });
    expect(link?.pushed).toBeDefined();
    // Adopted, then brought to NB's values with one PUT.
    expect(myslabs.callsTo("PUT")).toHaveLength(1);
    expect(await outbox(s)).toEqual([]);
    expect(await record(s, v.variantId)).toMatchObject({ status: "idle" });
  });

  test("the scan never adopts another NB owner's slab on a shared account: the same card and key under a different owner's SKU is left alone, and this owner's own slab is posted (NEO-819)", async () => {
    const s = await setup();
    const { card } = await oneCard(s);
    myslabs.loseNextCreateAnswer();
    await drain(s);
    const mine = myslabs.bySku(skuOf(card, "R-A")) as FakeSlab;
    // That slab is really another owner's: same card, same key, their own owner part.
    const theirs = `NB3-${(await myslabsSkuOwnerPart("collector_someone_else")).replace(/^./, (c) => (c === "f" ? "e" : "f"))}-${card}-R-A`;
    mine.body.external_id = theirs;
    expect(myslabs.bySku(skuOf(card, "R-A"))).toBeUndefined();

    myslabs.calls = [];
    await drain(s);
    // The list answered and does not carry this owner's SKU: absent, so the card is posted. The other owner's slab is untouched.
    expect(myslabs.callsTo("POST")).toHaveLength(1);
    expect(myslabs.slabs.size).toBe(2);
    expect(myslabs.bySku(theirs)?.id).toBe(mine.id);
    expect(myslabs.callsTo("PUT").every((c) => !c.path.endsWith(`/${mine.id}`))).toBe(true);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "live", slabId: String(myslabs.bySku(skuOf(card, "R-A"))?.id) });
  });

  test("a `posting` link whose SKU is on neither list is posted: no hold, the run ends ok, the sold list was read too (NEO-819)", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    otherSlabOnMyslabs();
    myslabs.fail("POST /slabs", 503);
    await drain(s);
    expect(myslabs.slabs.size).toBe(1);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "posting" });
    myslabs.calls = [];
    const report = await drain(s);
    expect(report.variants[0].result).toBe("ok");
    expect(myslabs.callsTo("POST")).toHaveLength(1);
    expect(myslabs.slabs.size).toBe(2);
    // Each list is asked by the SKU search first, then read; the for-sale list, then the sold list (which could prove a sale), then the POST.
    const lists = myslabs.calls.filter((c) => c.path === "/my/slabs");
    expect(lists.map((c) => `${c.query.get("status")}${c.query.has("query") ? "?" : ""}`)).toEqual(["for-sale?", "for-sale", "sold?", "sold"]);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "live", slabId: String(myslabs.bySku(skuOf(card, "R-A"))?.id) });
    expect(await record(s, v.variantId)).toMatchObject({ status: "idle", problems: [], counts: { skipped: 0 } });
    expect(await outbox(s)).toEqual([]);
  });

  test("a lost create whose slab is past page 1 of a long for-sale list is found on page 2 and adopted, never doubled (NEO-819)", async () => {
    const s = await setup();
    const { card } = await oneCard(s);
    myslabs.loseNextCreateAnswer();
    await drain(s);
    // Sixty older slabs of the account (not NB's): the SKU is on the second page.
    for (let i = 1; i <= 60; i += 1) {
      myslabs.slabs.set(i, { id: i, body: { title: `Other ${i}`, price: "1.00", shipping_cost: "0.00", allow_offer: false, external_id: `other-${i}` }, forSale: true, sold: false });
    }
    myslabs.calls = [];
    await drain(s);
    expect(myslabs.callsTo("POST")).toEqual([]);
    expect(myslabs.slabs.size).toBe(61);
    const pages = myslabs.calls.filter((c) => c.path === "/my/slabs" && c.query.get("status") === "for-sale").map((c) => c.query.get("page"));
    // The SKU search (page 1), then the scan's pages 1 and 2.
    expect(pages).toEqual(["1", "1", "2"]);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "live", slabId: String(myslabs.bySku(skuOf(card, "R-A"))?.id) });
  });

  test("MySlabs' for-sale list answering empty while NB holds a live slab (vacation mode): the sold list is read, the lost create is held, never doubled, and the live slab is untouched (NEO-819)", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await liveSlabElsewhere(s);
    myslabs.forSaleListEmpty = true;
    myslabs.loseNextCreateAnswer();
    await drain(s);
    expect(myslabs.slabs.size).toBe(1);
    myslabs.calls = [];
    const report = await drain(s);
    expect(report.variants[0].result).toBe("ok");
    expect(myslabs.callsTo("POST")).toEqual([]);
    expect(myslabs.callsTo("PUT")).toEqual([]);
    expect(myslabs.callsTo("DELETE")).toEqual([]);
    expect(myslabs.slabs.size).toBe(1);
    // The sold list is read after an unreliable for-sale list too: a sale in the crash window shows there.
    expect(myslabs.calls.some((c) => c.path === "/my/slabs" && c.query.get("status") === "sold")).toBe(true);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "posting" });
    expect(await record(s, v.variantId)).toMatchObject({ problems: [{ cardId: card, reason: "mayBeListed" }], problemsTotal: 1 });
  });

  test("vacation mode with only the card's own lost create (its `posting` link may be a live slab) is held too, never posted again (NEO-819, Jason 2026-12-13)", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    myslabs.forSaleListEmpty = true;
    myslabs.fail("POST /slabs", 503);
    await drain(s);
    myslabs.calls = [];
    await drain(s);
    expect(myslabs.callsTo("POST")).toEqual([]);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "posting" });
    expect((await record(s, v.variantId))?.problems).toEqual([{ cardId: card, reason: "mayBeListed" }]);
  });

  test("vacation mode, and the lost create's slab sold in the crash window: the sold list finds it, linked pending and handed to the sale path, no hold, no second POST (NEO-819)", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await liveSlabElsewhere(s);
    myslabs.loseNextCreateAnswer();
    await drain(s);
    const slab = myslabs.bySku(skuOf(card, "R-A")) as FakeSlab;
    slab.sold = true;
    slab.forSale = false;
    myslabs.forSaleListEmpty = true;
    myslabs.calls = [];
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const report = await drain(s);
      expect(report.variants[0].result).toBe("ok");
      expect(myslabs.callsTo("POST")).toEqual([]);
      expect(myslabs.slabs.size).toBe(1);
      expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "pending", slabId: String(slab.id) });
      expect((await record(s, v.variantId))?.problems ?? []).toEqual([]);
      const scheduled = (await s.t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect())).filter((f) =>
        f.name.includes("checkSlab"),
      );
      expect(scheduled.map((f) => f.args[0])).toEqual([{ ownerId: OWNER, slabId: String(slab.id) }]);
    } finally {
      await cancelScheduled(s.t);
      vi.useRealTimers();
    }
  });

  test("a slab that sold in the crash window is on the SOLD list, not the for-sale one: linked pending, a re-read asked, never a second POST", async () => {
    const s = await setup();
    const { card } = await oneCard(s);
    myslabs.loseNextCreateAnswer();
    await drain(s);
    const sku = skuOf(card, "R-A");
    const slab = myslabs.bySku(sku) as FakeSlab;
    // The collector's buyer committed before NB heard the POST's answer.
    slab.sold = true;
    slab.forSale = false;
    myslabs.calls = [];
    // The asked-for re-read is held (scheduled, never run).
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const report = await drain(s);
      expect(report.variants[0].result).toBe("ok");
      expect(myslabs.callsTo("POST")).toEqual([]);
      expect(myslabs.slabs.size).toBe(1);
      expect(myslabs.calls.some((c) => c.path === "/my/slabs" && c.query.get("status") === "sold")).toBe(true);
      const link = await linkFor(s, card, "R-A");
      expect(link).toMatchObject({ status: "pending", slabId: String(slab.id) });
      expect(link?.checkRequestedAt).toBeTypeOf("number");
      const scheduled = (await s.t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect())).filter((f) =>
        f.name.includes("checkSlab"),
      );
      expect(scheduled.map((f) => f.args[0])).toEqual([{ ownerId: OWNER, slabId: String(slab.id) }]);
      expect(await outbox(s)).toEqual([]);
      // A later run leaves the pending slab alone (no PUT, no DELETE, no POST).
      myslabs.calls = [];
      await queue(s, [{ cardId: card, variantId: (await s.t.run(async (ctx) => (await ctx.db.get(card))?.selectorOptionId)) as Id<"selectorOptions"> }]);
      await drain(s);
      expect(myslabs.callsTo("POST")).toEqual([]);
      expect(myslabs.callsTo("PUT")).toEqual([]);
      expect(myslabs.callsTo("DELETE")).toEqual([]);
      expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "pending" });
    } finally {
      await cancelScheduled(s.t);
      vi.useRealTimers();
    }
  });

  test("the sold-list look failing leaves the card queued and posts nothing", async () => {
    const s = await setup();
    const { card } = await oneCard(s);
    myslabs.loseNextCreateAnswer();
    await drain(s);
    // The slab is on neither list now: the for-sale list answers without the SKU (absent); the sold list is what fails.
    myslabs.slabs.clear();
    myslabs.calls = [];
    const original = myslabs.fetch;
    vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
      if (new URL(String(url)).searchParams.get("status") === "sold") return new Response("{}", { status: 500 });
      return original(url, init);
    }) as typeof fetch);
    const report = await drain(s);
    expect(report.variants[0].result).toBe("error");
    expect(myslabs.callsTo("POST")).toEqual([]);
    expect(await outbox(s)).toHaveLength(1);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "posting" });
  });

  test("a scan that cannot finish never posts: the SKU look failing leaves the card queued", async () => {
    const s = await setup();
    const { card } = await oneCard(s);
    myslabs.loseNextCreateAnswer();
    await drain(s);
    myslabs.calls = [];
    myslabs.fail("GET /my/slabs", 500);
    await drain(s);
    expect(myslabs.callsTo("POST")).toEqual([]);
    expect(await outbox(s)).toHaveLength(1);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "posting" });
  });

  test("a posting link whose card has nothing left to list: the slab, if it was made, comes down", async () => {
    const s = await setup();
    const { v, card, copy } = await oneCard(s);
    myslabs.loseNextCreateAnswer();
    await drain(s);
    await s.t.run(async (ctx) => {
      await ctx.db.delete(copy.copyId as Id<"collectionCopies">);
    });
    await queue(s, [{ cardId: card, variantId: v.variantId }]);
    await drain(s);
    expect(myslabs.slabs.size).toBe(0);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "ended" });
  });

  test("a posting link whose card has nothing left to list and whose SKU is not on the for-sale list is ended: no slab was made (NEO-819)", async () => {
    const s = await setup();
    const { v, card, copy } = await oneCard(s);
    otherSlabOnMyslabs();
    myslabs.fail("POST /slabs", 503);
    await drain(s);
    await s.t.run(async (ctx) => {
      await ctx.db.delete(copy.copyId as Id<"collectionCopies">);
    });
    await queue(s, [{ cardId: card, variantId: v.variantId }]);
    myslabs.calls = [];
    const report = await drain(s);
    expect(report.variants[0].result).toBe("ok");
    expect(myslabs.callsTo("DELETE")).toEqual([]);
    expect(myslabs.callsTo("POST")).toEqual([]);
    // The SKU search, then the scan: only the for-sale list (a withdraw never reads the sold one).
    const lists = myslabs.calls.filter((c) => c.path === "/my/slabs");
    expect(lists.map((c) => `${c.query.get("status")}${c.query.has("query") ? "?" : ""}`)).toEqual(["for-sale?", "for-sale"]);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "ended" });
    expect((await record(s, v.variantId))?.problems).toEqual([]);
  });
});

describe("ownerHasLiveOrPostingMyslabsSlab: when an empty for-sale list is not believed (NEO-819)", () => {
  const ask = (s: S, ownerId = OWNER) => s.t.query(internal.listingDrainMyslabs.ownerHasLiveOrPostingMyslabsSlab, { ownerId });
  async function link(s: S, over: { ownerId?: string; status: "live" | "posting" | "pending" | "ended" | "sold"; slabId?: string }) {
    const other = await seedVariant(s.t, { cards: [{ number: "7" }] });
    await s.t.run(async (ctx) => {
      await ctx.db.insert("myslabsListingLinks", {
        ownerId: over.ownerId ?? OWNER,
        cardId: other.cardIds[0],
        listingKey: "R-A",
        target: { kind: "raw", condition: "A" },
        sku: `NB3-x-${other.cardIds[0]}-R-A`,
        ...(over.slabId !== undefined ? { slabId: over.slabId } : {}),
        status: over.status,
        lastUpdated: NOW,
      } as never);
    });
  }

  test("no links: false, so an empty list is believed", async () => {
    const s = await setup();
    expect(await ask(s)).toBe(false);
  });

  test("a live link without a slab id: false", async () => {
    const s = await setup();
    await link(s, { status: "live" });
    expect(await ask(s)).toBe(false);
  });

  test("a live link with a slab id: true", async () => {
    const s = await setup();
    await link(s, { status: "live", slabId: "9001" });
    expect(await ask(s)).toBe(true);
  });

  test("a posting link (a create whose answer may have been lost): true", async () => {
    const s = await setup();
    await link(s, { status: "posting" });
    expect(await ask(s)).toBe(true);
  });

  test("a link that is ended, sold or pending is not live: false", async () => {
    const s = await setup();
    await link(s, { status: "ended", slabId: "1" });
    await link(s, { status: "sold", slabId: "2" });
    await link(s, { status: "pending", slabId: "3" });
    expect(await ask(s)).toBe(false);
  });

  test("another owner's live or posting link never counts", async () => {
    const s = await setup();
    await link(s, { ownerId: "collector_someone_else", status: "live", slabId: "77" });
    await link(s, { ownerId: "collector_someone_else", status: "posting" });
    expect(await ask(s)).toBe(false);
  });
});

describe("MySlabs drain: a lost create is held, then released by the collector (NEO-774)", () => {
  /** A card whose create failed once and was then held: link `posting`, hold `mayBeListed` on the variant's record. */
  async function heldCard(s: S) {
    const { v, card, copy } = await oneCard(s);
    // NEO-819: only an empty for-sale list while NB holds a live slab is not believed.
    await liveSlabElsewhere(s);
    myslabs.forSaleListEmpty = true;
    myslabs.fail("POST /slabs", 503);
    await drain(s);
    await drain(s);
    return { v, card, copy };
  }
  const release = (s: S, cardId: Id<"cardChecklist">) => s.me.mutation(api.listingDrainMyslabs.releaseMyslabsPosting, { cardId });

  test("a posting link whose card has nothing left to list, on an empty for-sale list while NB holds a live slab, is held, never marked ended", async () => {
    const s = await setup();
    const { v, card, copy } = await oneCard(s);
    await liveSlabElsewhere(s);
    myslabs.forSaleListEmpty = true;
    myslabs.fail("POST /slabs", 503);
    await drain(s);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "posting" });
    await s.t.run(async (ctx) => {
      await ctx.db.delete(copy.copyId as Id<"collectionCopies">);
    });
    await queue(s, [{ cardId: card, variantId: v.variantId }]);
    myslabs.calls = [];
    const report = await drain(s);
    expect(report.variants[0].result).toBe("ok");
    expect(myslabs.callsTo("DELETE")).toEqual([]);
    expect(myslabs.callsTo("POST")).toEqual([]);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "posting" });
    expect(await record(s, v.variantId)).toMatchObject({ problems: [{ cardId: card, reason: "mayBeListed" }] });
  });

  test("releasing a held card ends its posting link, clears the hold, queues the card, and the next run lists it once", async () => {
    const s = await setup();
    const { v, card } = await heldCard(s);
    expect((await record(s, v.variantId))?.problems).toEqual([{ cardId: card, reason: "mayBeListed" }]);
    expect(await outbox(s)).toEqual([]);

    expect(await release(s, card)).toEqual({ ok: true });
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "ended" });
    const rec = await record(s, v.variantId);
    expect(rec?.problems).toEqual([]);
    expect(rec?.problemsTotal).toBe(0);
    expect(rec?.counts?.skipped).toBe(0);
    expect(await outbox(s)).toHaveLength(1);

    myslabs.calls = [];
    await drain(s);
    expect(myslabs.callsTo("POST")).toHaveLength(1);
    expect(myslabs.slabs.size).toBe(1);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "live" });

    // Pressed again (a double click, a stale panel): nothing is held, nothing moves.
    expect(await release(s, card)).toMatchObject({ ok: false });
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "live" });
  });

  test("another owner, or nobody signed in, releases nothing", async () => {
    const s = await setup();
    const { v, card } = await heldCard(s);
    const stranger = s.t.withIdentity({ subject: "collector_someone_else" });
    expect(await stranger.mutation(api.listingDrainMyslabs.releaseMyslabsPosting, { cardId: card })).toMatchObject({ ok: false });
    expect(await s.t.mutation(api.listingDrainMyslabs.releaseMyslabsPosting, { cardId: card })).toMatchObject({ ok: false });
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "posting" });
    expect((await record(s, v.variantId))?.problems).toEqual([{ cardId: card, reason: "mayBeListed" }]);
    expect(await outbox(s)).toEqual([]);
  });

  test("a live link is never released, held or not", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    await drain(s);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "live" });
    // Even with a stale hold on the record.
    await s.t.run(async (ctx) => {
      const rec = await ctx.db.query("marketplaceListingSyncs").first();
      await ctx.db.patch(rec!._id, { problems: [{ cardId: card, reason: "mayBeListed" }] });
    });
    expect(await release(s, card)).toMatchObject({ ok: false });
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "live" });
    expect((await record(s, v.variantId))?.problems).toEqual([{ cardId: card, reason: "mayBeListed" }]);
  });

  test("a link carrying a slab id is never released: that slab is known", async () => {
    const s = await setup();
    const { card } = await heldCard(s);
    await s.t.run(async (ctx) => {
      const link = (await ctx.db.query("myslabsListingLinks").collect()).find((l) => l.cardId === card);
      await ctx.db.patch(link!._id, { slabId: "42" });
    });
    expect(await release(s, card)).toMatchObject({ ok: false });
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "posting", slabId: "42" });
  });

  test("a posting link the drain has not held (a create still unanswered) is not released", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    myslabs.fail("POST /slabs", 503);
    await drain(s);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "posting" });
    expect((await record(s, v.variantId))?.problems).toEqual([]);
    expect(await release(s, card)).toMatchObject({ ok: false });
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "posting" });
  });

  test("releasing one card leaves another held card of the variant held", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }, { number: "2" }] });
    for (const cardId of v.cardIds) await addWithPhoto(s, cardId, { homeId: s.box, condition: "Near Mint", minPriceCents: 2500 });
    await queue(s, v.cardIds.map((cardId) => ({ cardId, variantId: v.variantId })));
    await liveSlabElsewhere(s);
    myslabs.forSaleListEmpty = true;
    // A failed create ends the run, so each card takes its own run to lose its answer and one more to be held.
    myslabs.fail("POST /slabs", 503);
    myslabs.fail("POST /slabs", 503);
    await drain(s);
    await drain(s);
    await drain(s);
    expect((await record(s, v.variantId))?.problems.map((p) => p.reason)).toEqual(["mayBeListed", "mayBeListed"]);
    expect(await release(s, v.cardIds[0])).toEqual({ ok: true });
    expect(await record(s, v.variantId)).toMatchObject({ problems: [{ cardId: v.cardIds[1], reason: "mayBeListed" }], problemsTotal: 1 });
    expect(await linkFor(s, v.cardIds[1], "R-A")).toMatchObject({ status: "posting" });
  });

  const holdLease = (s: S, expiresAt: number) =>
    s.t.run(async (ctx) => {
      const st = await ctx.db.query("marketplaceListingStates").first();
      await ctx.db.patch(st!._id, { drainLeaseToken: "run-1", drainLeaseExpiresAt: expiresAt });
    });

  test("while the owner's drain lease is held a release is refused and writes nothing, even past the lease's expiry", async () => {
    const s = await setup();
    const { v, card } = await heldCard(s);
    const refused = { ok: false, error: "A sync is running. Try again in a moment." };
    for (const expiresAt of [Date.now() + 60_000, Date.now() - 1]) {
      await holdLease(s, expiresAt);
      expect(await release(s, card)).toEqual(refused);
      expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "posting" });
      expect((await record(s, v.variantId))?.problems).toEqual([{ cardId: card, reason: "mayBeListed" }]);
      expect(await outbox(s)).toEqual([]);
    }
  });

  test("a dead run (drainRunDeadAt set) does not block a release", async () => {
    const s = await setup();
    const { card } = await heldCard(s);
    await holdLease(s, Date.now() + 60_000);
    await s.t.run(async (ctx) => {
      const st = await ctx.db.query("marketplaceListingStates").first();
      await ctx.db.patch(st!._id, { drainRunDeadAt: Date.now() - 1000 });
    });
    expect(await release(s, card)).toEqual({ ok: true });
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "ended" });
    expect(await outbox(s)).toHaveLength(1);
  });

  test("no lease token allows a release", async () => {
    const s = await setup();
    const { card } = await heldCard(s);
    expect(await release(s, card)).toEqual({ ok: true });
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "ended" });
    expect(await outbox(s)).toHaveLength(1);
  });

  test("releasing a card whose only problem is the hold drops skipped by one, from the stored count", async () => {
    const s = await setup();
    const { v, card } = await heldCard(s);
    await s.t.run(async (ctx) => {
      const rec = await ctx.db.query("marketplaceListingSyncs").first();
      // Other cards past the stored cap are counted in skipped but not in the list.
      await ctx.db.patch(rec!._id, { counts: { ...rec!.counts!, skipped: 7 } });
    });
    expect(await release(s, card)).toEqual({ ok: true });
    expect(await record(s, v.variantId)).toMatchObject({ problems: [], counts: { skipped: 6 } });
  });

  test("releasing a card that has another problem keeps it counted as skipped", async () => {
    const s = await setup();
    const { v, card } = await heldCard(s);
    await s.t.run(async (ctx) => {
      const rec = await ctx.db.query("marketplaceListingSyncs").first();
      await ctx.db.patch(rec!._id, {
        problems: [...rec!.problems, { cardId: card, reason: "noPhoto" }],
        problemsTotal: 2,
        counts: { ...rec!.counts!, skipped: 1 },
      });
    });
    expect(await release(s, card)).toEqual({ ok: true });
    expect(await record(s, v.variantId)).toMatchObject({
      problems: [{ cardId: card, reason: "noPhoto" }],
      problemsTotal: 1,
      counts: { skipped: 1 },
    });
  });

  test("a card deleted from the catalog whose slab is not found, on an empty for-sale list while NB holds a live slab, is held, its link stays posting, and its row is not re-queued", async () => {
    const s = await setup();
    const { v, card, copy } = await oneCard(s);
    await liveSlabElsewhere(s);
    myslabs.forSaleListEmpty = true;
    myslabs.fail("POST /slabs", 503);
    await drain(s);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "posting" });
    await s.t.run(async (ctx) => {
      await ctx.db.delete(copy.copyId as Id<"collectionCopies">);
      await ctx.db.delete(card);
    });
    await queue(s, [{ cardId: card, variantId: v.variantId }]);
    myslabs.calls = [];
    await drain(s);
    expect(myslabs.callsTo("DELETE")).toEqual([]);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "posting" });
    expect(await outbox(s)).toEqual([]);
  });
});

describe("MySlabs drain: MySlabs' answers", () => {
  test("a 429 parks the owner until the time MySlabs named, schedules the drain for then and stops", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    try {
      const s = await setup();
      const { v } = await oneCard(s);
      myslabs.fail("POST /slabs", 429, { detail: "Request was throttled. Expected available in 120 seconds." });
      const report = await drain(s);
      expect(report.stoppedFor).toBe("throttled");
      const st = await state(s);
      expect(st?.throttledUntil).toBe(NOW + 120_000 + 1000);
      expect(st?.drainLeaseToken).toBeUndefined();
      expect(await record(s, v.variantId)).toMatchObject({ status: "error" });
      // The queue is kept and the next claim refuses until the time passes.
      expect(await outbox(s)).toHaveLength(1);
      myslabs.calls = [];
      expect(await drain(s)).toMatchObject({ claimed: false, stoppedFor: "throttled" });
      expect(myslabs.calls).toEqual([]);
      vi.setSystemTime(NOW + 121_001);
      expect(await drain(s)).toMatchObject({ claimed: true, stoppedFor: "done" });
      // NEO-774: MySlabs answered the 429, so the create is not lost; the link was ended and the run posts after the wait.
      expect(myslabs.slabs.size).toBe(1);
      expect(myslabs.callsTo("POST")).toHaveLength(1);
      expect((await record(s, v.variantId))?.problems).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a 429 with no readable wait parks for 15 minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    try {
      const s = await setup();
      await oneCard(s);
      myslabs.fail("POST /slabs", 429, "slow down");
      await drain(s);
      expect((await state(s))?.throttledUntil).toBe(NOW + 15 * 60_000 + 1000);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a 400 on one card is that card's rejection with MySlabs' own line; the others still go up", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }, { number: "2" }] });
    for (const cardId of v.cardIds) await addWithPhoto(s, cardId, { homeId: s.box, condition: "Near Mint", minPriceCents: 2500 });
    await queue(s, v.cardIds.map((cardId) => ({ cardId, variantId: v.variantId })));
    myslabs.fail("POST /slabs", 400, { detail: "price is invalid", title: ["bad"] });
    await drain(s);
    expect(myslabs.slabs.size).toBe(1);
    const rec = await record(s, v.variantId);
    expect(rec?.problems).toEqual([{ cardId: v.cardIds[0], reason: "rejected", detail: "price is invalid." }]);
    // Only the one sanitised line: the other field's text never rides along.
    expect(JSON.stringify(rec)).not.toContain("bad");
    // The refused card has no link left posting.
    expect(await linkFor(s, v.cardIds[0], "R-A")).toMatchObject({ status: "ended" });
  });

  test("a 400 on a create is not a lost create: the posting intent is ended and the next run posts once, never holding the card (NEO-774)", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    myslabs.fail("POST /slabs", 400, { detail: "price is invalid" });
    await drain(s);
    expect(myslabs.slabs.size).toBe(0);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "ended" });
    myslabs.calls = [];
    // The refusal sits on the card's row; queue the card again as a Sync would.
    await queue(s, [{ cardId: card, variantId: v.variantId }]);
    await drain(s);
    expect(myslabs.callsTo("POST")).toHaveLength(1);
    expect(myslabs.slabs.size).toBe(1);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "live" });
    expect((await record(s, v.variantId))?.problems).toEqual([]);
  });

  test("a 403 on a create (not a seller) ends the posting intent too", async () => {
    const s = await setup();
    const { card } = await oneCard(s);
    myslabs.fail("POST /slabs", 403, { detail: "Must have a seller account to create a slab" });
    expect((await drain(s)).stoppedFor).toBe("notSeller");
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "ended" });
  });

  test("a refusal with no readable body keeps the step's own sentence", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    await addWithPhoto(s, v.cardIds[0], { homeId: s.box, condition: "Near Mint", minPriceCents: 2500 });
    await queue(s, [{ cardId: v.cardIds[0], variantId: v.variantId }]);
    myslabs.fail("POST /slabs", 400, {});
    await drain(s);
    const rec = await record(s, v.variantId);
    expect(rec?.problems).toEqual([{ cardId: v.cardIds[0], reason: "rejected", detail: MYSLABS_CARD_REJECTED.publish }]);
  });

  test("a long refusal reason is capped at the stored detail's limit, ending in an ellipsis", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    await addWithPhoto(s, v.cardIds[0], { homeId: s.box, condition: "Near Mint", minPriceCents: 2500 });
    await queue(s, [{ cardId: v.cardIds[0], variantId: v.variantId }]);
    myslabs.fail("POST /slabs", 400, { detail: "word ".repeat(60) });
    await drain(s);
    const detail = (await record(s, v.variantId))?.problems[0]?.detail as string;
    expect(detail).toHaveLength(160);
    expect(detail.endsWith("…")).toBe(true);
  });

  test("a URL in the refusal reason is stored trimmed of its query and credentials", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    await addWithPhoto(s, v.cardIds[0], { homeId: s.box, condition: "Near Mint", minPriceCents: 2500 });
    await queue(s, [{ cardId: v.cardIds[0], variantId: v.variantId }]);
    myslabs.fail("POST /slabs", 400, { detail: "Could not fetch https://cdn.example.com/a/b.jpg?sig=SECRET&x=1 now" });
    await drain(s);
    const detail = (await record(s, v.variantId))?.problems[0]?.detail as string;
    expect(detail).toBe("Could not fetch https://cdn.example.com/a/b.jpg now.");
    expect(detail).not.toContain("SECRET");
  });

  test("a 403 on the first POST is notSeller: the drain stops and says so in NB's words", async () => {
    const s = await setup();
    const { v } = await oneCard(s);
    myslabs.fail("POST /slabs", 403, { detail: "Must have a seller account to create a slab" });
    const report = await drain(s);
    expect(report.stoppedFor).toBe("notSeller");
    const rec = await record(s, v.variantId);
    expect(rec?.status).toBe("error");
    expect(JSON.stringify(rec)).not.toContain("Must have");
    expect(await outbox(s)).toHaveLength(1);
  });

  test("a 401 on a create ends the posting intent: MySlabs answered, so the card is not held mayBeListed (NEO-774)", async () => {
    const s = await setup();
    const { v, card } = await oneCard(s);
    myslabs.fail("POST /slabs", 401, { detail: "nope" });
    const report = await drain(s);
    expect(report.stoppedFor).toBe("signedOut");
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "ended" });
    expect((await record(s, v.variantId))?.problems ?? []).toEqual([]);
  });

  for (const [name, fault] of [
    ["a network failure", (): void => myslabs.failNetwork("POST /slabs")],
    ["an unreadable answer", (): void => myslabs.fail("POST /slabs", 201, "not a slab")],
  ] as const) {
    test(`${name} on a create leaves the link posting; the next run finds it on neither list and posts once, no hold (NEO-819)`, async () => {
      const s = await setup();
      const { v, card } = await oneCard(s);
      otherSlabOnMyslabs();
      fault();
      await drain(s);
      expect(myslabs.slabs.size).toBe(1);
      expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "posting" });
      myslabs.calls = [];
      await drain(s);
      expect(myslabs.callsTo("POST")).toHaveLength(1);
      expect(myslabs.slabs.size).toBe(2);
      expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "live" });
      expect((await record(s, v.variantId))?.problems).toEqual([]);
    });

    test(`${name} on a create, then an empty for-sale list while NB holds a live slab: held mayBeListed, never POSTed again (NEO-774)`, async () => {
      const s = await setup();
      const { v, card } = await oneCard(s);
      await liveSlabElsewhere(s);
      myslabs.forSaleListEmpty = true;
      fault();
      await drain(s);
      myslabs.calls = [];
      await drain(s);
      expect(myslabs.callsTo("POST")).toEqual([]);
      expect(myslabs.slabs.size).toBe(0);
      expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "posting" });
      expect((await record(s, v.variantId))?.problems).toEqual([{ cardId: card, reason: "mayBeListed" }]);
    });
  }

  test("a 500 on a POST is busy: the variant errors with the step's sentence and the queue stays", async () => {
    const s = await setup();
    const { v } = await oneCard(s);
    myslabs.fail("POST /slabs", 500);
    await drain(s);
    expect(await record(s, v.variantId)).toMatchObject({ status: "error", lastError: MYSLABS_STEP_SAYS.publish.busy });
    expect(await outbox(s)).toHaveLength(1);
  });

  test("a 401 that cannot be refreshed signs the drain out", async () => {
    const s = await setup();
    await oneCard(s);
    myslabs.fail("POST /slabs", 401, { detail: "nope" });
    const report = await drain(s);
    expect(report.stoppedFor).toBe("signedOut");
    expect(creds.refreshCalls).toBe(1);
  });

  test("no token reads as noToken and nothing is sent", async () => {
    const s = await setup();
    await oneCard(s);
    creds.token = null;
    const report = await drain(s);
    expect(report.stoppedFor).toBe("noToken");
    expect(myslabs.calls).toEqual([]);
  });

  test("a PUT refused 403 (the slab is sold or being paid for) is that card's rejection, the link stays live", async () => {
    const s = await setup();
    const { v, card, copy } = await oneCard(s);
    await drain(s);
    await s.t.run(async (ctx) => {
      await ctx.db.patch(copy.copyId as Id<"collectionCopies">, { minPriceCents: 4000 });
    });
    await queue(s, [{ cardId: card, variantId: v.variantId }]);
    myslabs.fail("PUT /slabs/{id}", 403, { detail: "sold" });
    await drain(s);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "live" });
    expect((await record(s, v.variantId))?.problems).toEqual([
      { cardId: card, reason: "rejected", detail: "sold." },
    ]);
  });
});

describe("MySlabs drain: the lease and the claim", () => {
  test("a drain with nothing queued claims, walks nothing and releases", async () => {
    const s = await setup();
    expect(await drain(s)).toEqual({ claimed: true, variants: [], stoppedFor: "done" });
    expect((await state(s))?.drainLeaseToken).toBeUndefined();
    expect(myslabs.calls).toEqual([]);
  });

  test("a credential flagged needsReauth (a discard that failed) is never worked: no claim, no token, no call, the queue stays", async () => {
    const s = await setup();
    await oneCard(s);
    await s.t.run(async (ctx) => {
      const p = await ctx.db.query("userProfiles").withIndex("by_user", (q) => q.eq("userId", OWNER)).unique();
      await ctx.db.patch(p!._id, { siteCredentials: [{ site: "myslabs", hasCredentials: true, needsReauth: true, needsReauthSince: 5 }] } as never);
    });
    const report = await drain(s);
    expect(report).toMatchObject({ claimed: false, stoppedFor: "needsReauth" });
    expect(myslabs.calls).toEqual([]);
    expect(creds.refreshCalls).toBe(0);
    expect((await outbox(s)).length).toBe(1);
    expect((await state(s))?.drainLeaseToken).toBeUndefined();
  });

  test("the lease is released even when a run ends in an error", async () => {
    const s = await setup();
    await oneCard(s);
    myslabs.fail("POST /slabs", 500);
    await drain(s);
    expect((await state(s))?.drainLeaseToken).toBeUndefined();
  });

  test("another owner's links are never read or written", async () => {
    const s = await setup();
    const { card } = await oneCard(s);
    await s.t.run(async (ctx) => {
      await ctx.db.insert("myslabsListingLinks", {
        ownerId: "other_owner",
        cardId: card,
        listingKey: "R-A",
        target: { kind: "raw", condition: "A" },
        sku: skuOf(card, "R-A"),
        status: "live",
        slabId: "42",
        lastUpdated: NOW,
      } as never);
    });
    await drain(s);
    expect(myslabs.callsTo("POST")).toHaveLength(1);
    const mine = (await links(s)).filter((l) => l.ownerId === OWNER);
    expect(mine).toHaveLength(1);
  });
});

describe("MySlabs drain: NB's own words", () => {
  test("no step sentence or card rejection carries a marketplace word or a status", () => {
    const all = [...Object.values(MYSLABS_STEP_SAYS).flatMap((x) => [x.refused, x.busy]), ...Object.values(MYSLABS_CARD_REJECTED)];
    for (const text of all) {
      expect(text).not.toMatch(/\b[45]\d\d\b|HTTP|throttl|external_id|slab_image/i);
      expect(text.length).toBeLessThanOrEqual(300);
    }
  });
});

// NEO-973 — the photos stay with the binder line when copies move to a box, so
// the boxed ones use them. Take the photo off and the slab is held; remove the
// line and the boxed copy takes its photos.
describe("MySlabs drain: boxed copies use a binder copy's photos (NEO-973)", () => {
  test("3 with photos in a binder, 2 moved to a box: one slab with those photos; without the binder photo, held and taken down", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    const card = v.cardIds[0];
    const binder = (await s.me.mutation(api.collectionContainers.create, { kind: "binder", name: "PC" })).containerId;
    const stack = await addWithPhoto(s, card, { homeId: binder, condition: "Near Mint", minPriceCents: 2500, quantity: 3 });
    await addedWithPrice(s.t, OWNER, [card], () =>
      s.me.mutation(api.collection.moveCopy, { copyId: stack.copyId as Id<"collectionCopies">, toHomeId: s.box, quantity: 2 }),
    );

    await drain(s);

    expect((await record(s, v.variantId))?.problems).toEqual([]);
    expect(myslabs.callsTo("POST", "/slabs")).toHaveLength(1);
    expect(myslabs.bySku(skuOf(card, "R-A"))?.body.slab_image_1).toBe(
      `https://example.convex.site/copy-photo/${stack.token}/image`,
    );
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "live" });

    myslabs.calls = [];
    // NEO-973: that photo was the listing's last, so the removal is confirmed.
    await s.me.mutation(api.copyPhotos.remove, {
      copyId: stack.copyId as Id<"collectionCopies">,
      side: "front",
      takeDown: ["myslabs"],
    });
    expect(await outbox(s)).toHaveLength(1);

    await drain(s);

    expect(myslabs.callsTo("DELETE")).toHaveLength(1);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "ended" });
    expect((await record(s, v.variantId))?.problems).toEqual([expect.objectContaining({ cardId: card, reason: "noPhoto" })]);
  });

  test("the binder line removed: the box takes its photos, so the slab stays up and nothing is re-sent", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    const card = v.cardIds[0];
    const binder = (await s.me.mutation(api.collectionContainers.create, { kind: "binder", name: "PC" })).containerId;
    const stack = await addWithPhoto(s, card, { homeId: binder, condition: "Near Mint", minPriceCents: 2500, quantity: 3 });
    await addedWithPrice(s.t, OWNER, [card], () =>
      s.me.mutation(api.collection.moveCopy, { copyId: stack.copyId as Id<"collectionCopies">, toHomeId: s.box, quantity: 2 }),
    );

    await drain(s);

    expect((await record(s, v.variantId))?.problems).toEqual([]);
    expect(myslabs.callsTo("POST", "/slabs")).toHaveLength(1);
    expect(myslabs.bySku(skuOf(card, "R-A"))?.body.slab_image_1).toBe(
      `https://example.convex.site/copy-photo/${stack.token}/image`,
    );
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "live" });

    myslabs.calls = [];
    await s.me.mutation(api.collection.removeCopy, { copyId: stack.copyId as Id<"collectionCopies"> });
    expect(await outbox(s)).toHaveLength(1);

    await drain(s);

    expect(myslabs.calls.filter((c) => c.method !== "GET")).toEqual([]);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "live" });
    expect((await record(s, v.variantId))?.problems).toEqual([]);
  });
});

// NEO-973 — Jason: "yes take it down if nobody is there to confirm". A live
// slab whose card NB can no longer list at all (no price of its own, under the
// minimum, no copy with a photo) is taken down; every other hold keeps it.
describe("MySlabs drain: a card NB can no longer list is taken down (NEO-973)", () => {
  /** A live slab, its calls forgotten. */
  async function live() {
    const s = await setup();
    const one = await oneCard(s);
    await drain(s);
    const slabId = (await linkFor(s, one.card, "R-A"))!.slabId as string;
    myslabs.calls = [];
    return { s, ...one, copyId: one.copy.copyId as Id<"collectionCopies">, slabId };
  }
  type L = Awaited<ReturnType<typeof live>>;
  const requeue = (l: L) => queue(l.s, [{ cardId: l.card, variantId: l.v.variantId }]);
  const writes = () => myslabs.calls.filter((c) => c.method !== "GET");

  const setPrice = (cents: number | undefined) => (l: L) =>
    l.s.t.run((ctx) => ctx.db.patch(l.copyId, { minPriceCents: cents }));
  const losePhoto = (l: L) =>
    l.s.t.run(async (ctx) => {
      for (const p of await ctx.db.query("collectionCopyPhotos").collect()) await ctx.db.delete(p._id);
      await ctx.db.patch(l.copyId, { hasPhotos: undefined });
    });
  const addPhoto = (l: L) =>
    l.s.t.run(async (ctx) => {
      await ctx.db.patch(l.copyId, { hasPhotos: true });
      await ctx.db.insert("collectionCopyPhotos", {
        ownerId: OWNER,
        copyId: l.copyId,
        side: "front",
        token: nextToken(),
        contentType: "image/jpeg",
        imageBytes: 1000,
        thumbBytes: 100,
        status: "live",
        since: NOW,
      });
    });

  test.each([
    ["no price of its own (never reported, NEO-803)", setPrice(undefined), setPrice(2500), [], {}],
    ["a price under the minimum", setPrice(400), setPrice(2500), [], { belowMinimum: 1 }],
    ["no copy with a photo", losePhoto, addPhoto, ["noPhoto"], {}],
  ] as const)(
    "%s: the slab is taken down once, and a new one is posted once fixed",
    async (_why, lose, fix, reasons, counted) => {
      const l = await live();
      await lose(l);
      await requeue(l);

      await drain(l.s);

      expect(writes().map((c) => `${c.method} ${c.path}`)).toEqual([`DELETE /slabs/${l.slabId}`]);
      expect(await linkFor(l.s, l.card, "R-A")).toMatchObject({ status: "ended" });
      expect(await record(l.s, l.v.variantId)).toMatchObject({ counts: { listed: 0, zeroed: 1 }, ...counted });
      expect((await record(l.s, l.v.variantId))?.problems.map((p) => p.reason)).toEqual(reasons);

      myslabs.calls = [];
      await requeue(l);
      await drain(l.s);
      await drain(l.s, { fullVariantIds: [l.v.variantId] });
      expect(writes()).toEqual([]);
      expect((await record(l.s, l.v.variantId))?.problems.map((p) => p.reason)).toEqual(reasons);

      await fix(l);
      await requeue(l);
      await drain(l.s);

      expect(myslabs.callsTo("POST", "/slabs")).toHaveLength(1);
      const link = await linkFor(l.s, l.card, "R-A");
      expect(link).toMatchObject({ status: "live", previousSlabIds: [l.slabId] });
      expect(link?.slabId).not.toBe(l.slabId);
    },
  );

  test("a minimum raised over the price takes the slab down", async () => {
    const l = await live();
    await l.s.t.run(async (ctx) => {
      await ctx.db.insert("myslabsSellerSettings", { ownerId: OWNER, minimumCents: 3000, lastUpdated: NOW } as never);
    });
    await requeue(l);
    await drain(l.s);
    expect(myslabs.callsTo("DELETE")).toHaveLength(1);
    expect(await linkFor(l.s, l.card, "R-A")).toMatchObject({ status: "ended" });
  });

  test.each([
    ["the photo row is gone though the copy says it has one", async (l: L) => {
      await l.s.t.run(async (ctx) => {
        for (const p of await ctx.db.query("collectionCopyPhotos").collect()) await ctx.db.delete(p._id);
      });
    }, "noPhoto"],
    ["the card has no year", async (l: L) => {
      await l.s.t.run((ctx) => ctx.db.patch(l.card, { features: {} }));
    }, "missingAspect"],
    ["the title is too long", async (l: L) => {
      await l.s.t.run((ctx) => ctx.db.patch(l.card, { listingTitle: "t".repeat(151) }));
    }, "titleTooLong"],
  ] as const)("never taken down: %s", async (_why, arrange, reason) => {
    const l = await live();
    await arrange(l);
    await requeue(l);

    await drain(l.s);

    expect(writes()).toEqual([]);
    expect(await linkFor(l.s, l.card, "R-A")).toMatchObject({ status: "live" });
    expect((await record(l.s, l.v.variantId))?.problems).toEqual([expect.objectContaining({ cardId: l.card, reason })]);
  });

  test.each(["pending", "posting"] as const)("never taken down: a %s slab of a card with no price", async (status) => {
    const l = await live();
    await l.s.t.run(async (ctx) => {
      const row = (await ctx.db.query("myslabsListingLinks").collect())[0];
      await ctx.db.patch(row._id, { status, ...(status === "posting" ? { slabId: undefined } : {}) });
    });
    await setPrice(undefined)(l);
    await requeue(l);

    await drain(l.s);

    expect(myslabs.calls).toEqual([]);
    expect(await linkFor(l.s, l.card, "R-A")).toMatchObject({ status });
  });

  test.each([
    ["MySlabs is paused", async () => {
      vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "myslabs");
    }],
    ["there is no sign-in", async () => {
      creds.token = null;
    }],
    ["MySlabs throttles the DELETE", async () => {
      myslabs.fail("DELETE /slabs/{id}", 429, { detail: "slow down" });
    }],
  ] as const)("still live, and still queued, while %s", async (_why, arrange) => {
    const l = await live();
    await setPrice(undefined)(l);
    await arrange();
    await requeue(l);

    await drain(l.s);

    expect(myslabs.slabs.has(Number(l.slabId))).toBe(true);
    expect(await linkFor(l.s, l.card, "R-A")).toMatchObject({ status: "live" });
    expect(await outbox(l.s)).toHaveLength(1);
  });

  /** Drains, running `change` once at the run's first "still held?" ask: after the plan, before the DELETE. */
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
    await drainOwnerImpl(ctx, { ownerId: OWNER, platform: "myslabs" }, {});
    expect(ran).toBe(true);
  }

  test.each([
    ["a price added", setPrice(undefined), setPrice(2500)],
    ["a price raised over the minimum", setPrice(400), setPrice(2500)],
    ["a photo added", losePhoto, addPhoto],
    ["a lower minimum", setPrice(400), (l: L) =>
      l.s.t.run((ctx) =>
        ctx.db.insert("myslabsSellerSettings", { ownerId: OWNER, minimumCents: 300, lastUpdated: NOW } as never),
      )],
  ] as const)("%s between the plan and the DELETE leaves the slab up", async (_why, lose, change) => {
    const l = await live();
    await lose(l);
    await requeue(l);

    await drainWith(l, () => change(l));

    expect(myslabs.callsTo("DELETE")).toEqual([]);
    expect(await linkFor(l.s, l.card, "R-A")).toMatchObject({ status: "live", slabId: l.slabId });
    expect(await record(l.s, l.v.variantId)).toMatchObject({ counts: { listed: 1, zeroed: 0 } });
  });

  // Stock that went to 0 is taken down as planned, with no second read.
  test("three live, all sold, one added mid-run: all taken down, and that one is posted again on the next run", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }, { number: "2" }, { number: "3" }] });
    const details = { homeId: s.box, condition: "Near Mint", minPriceCents: 2500 };
    const copies = [];
    for (const card of v.cardIds) copies.push(await addWithPhoto(s, card, details));
    await queue(s, v.cardIds.map((cardId) => ({ cardId, variantId: v.variantId })));
    await drain(s);
    const first = (await linkFor(s, v.cardIds[0], "R-A"))!.slabId as string;
    for (const copy of copies) {
      await s.me.mutation(api.collection.removeCopy, { copyId: copy.copyId as Id<"collectionCopies"> });
    }
    myslabs.calls = [];

    await drainWith({ s }, () => addWithPhoto(s, v.cardIds[0], details));

    expect(myslabs.callsTo("DELETE")).toHaveLength(3);
    expect((await links(s)).map((l) => l.status)).toEqual(["ended", "ended", "ended"]);

    await drain(s);

    expect(await linkFor(s, v.cardIds[0], "R-A")).toMatchObject({ status: "live", previousSlabIds: [first] });
    expect((await linkFor(s, v.cardIds[1], "R-A"))?.status).toBe("ended");
  });
});

// ── NEO-979: 1/1s and serial-numbered copies list one by one ─────────────────

describe("MySlabs drain: distinct copies list on their own (NEO-979)", () => {
  async function cardWith(printRun?: number) {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    const card = v.cardIds[0];
    if (printRun !== undefined) await patchCard(s, card, { printRun });
    return { s, v, card };
  }
  const patchCard = (s: S, card: Id<"cardChecklist">, patch: Record<string, unknown>) =>
    s.t.run(async (ctx) => {
      await ctx.db.patch(card, patch as never);
    });
  const nm = (s: S, over: Record<string, unknown> = {}) => ({ homeId: s.box, condition: "Near Mint", minPriceCents: 2500, ...over });
  type Seeded = Awaited<ReturnType<typeof seedVariant>>;
  async function sync(s: S, v: Seeded, card: Id<"cardChecklist">) {
    await queue(s, [{ cardId: card, variantId: v.variantId }]);
    await drain(s);
  }
  const slabTitle = (key: string, card: string) => myslabs.bySku(skuOf(card, key))?.body.title;
  const writes = () => myslabs.calls.filter((c) => c.method !== "GET");

  test("the link records whose photos each POST and PUT sent", async () => {
    const { s, v, card } = await cardWith();
    const older = await addWithPhoto(s, card, nm(s, { acquiredOn: "2025-01-01", notes: "a" }));
    const newer = await addWithPhoto(s, card, nm(s, { acquiredOn: "2026-01-01", notes: "b" }));
    await sync(s, v, card);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ photoCopyId: older.copyId });
    await s.t.run(async (ctx) => {
      await ctx.db.delete(older.copyId as Id<"collectionCopies">);
    });

    await sync(s, v, card);

    expect(myslabs.callsTo("PUT")).toHaveLength(1);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ photoCopyId: newer.copyId });
  });

  test("NEO-973: a 1/1 with no photo of its own is held noPhoto, naming its copy", async () => {
    const { s, v, card } = await cardWith(1);
    await addWithPhoto(s, card, nm(s, { listingLabel: "silver" }));
    const bare = await add(s, card, nm(s, { listingLabel: "gold" }));

    await sync(s, v, card);

    expect((await record(s, v.variantId))?.problems).toEqual([
      expect.objectContaining({ reason: "noPhoto", cardId: card, copyId: bare.copyId }),
    ]);
  });

  test("NEO-973: a 1/1 marked as pictured with no picture to send is held noPhoto, naming its copy", async () => {
    const { s, v, card } = await cardWith(1);
    const ghost = await add(s, card, nm(s));
    await s.t.run(async (ctx) => {
      await ctx.db.patch(ghost.copyId as Id<"collectionCopies">, { hasPhotos: true });
    });

    await sync(s, v, card);

    expect((await record(s, v.variantId))?.problems).toEqual([
      expect.objectContaining({ reason: "noPhoto", cardId: card, copyId: ghost.copyId }),
    ]);
  });

  test("identical 1/1s on one line are reported only when the slab would go up", async () => {
    const { s, v, card } = await cardWith(1);
    const a = await addWithPhoto(s, card, nm(s, { quantity: 2 }));
    await sync(s, v, card);
    expect((await record(s, v.variantId))?.problems).toEqual([
      expect.objectContaining({ reason: "sharedTitle", copyId: a.copyId, detail: "stackedOneOfOne" }),
    ]);
    await s.t.run(async (ctx) => {
      await ctx.db.patch(a.copyId as Id<"collectionCopies">, { minPriceCents: undefined });
    });

    await sync(s, v, card);

    expect((await record(s, v.variantId))?.problems).toEqual([]);
  });

  test("two 1/1 copies are two slabs keyed by copy, titled by their own words", async () => {
    const { s, v, card } = await cardWith(1);
    const a = await addWithPhoto(s, card, nm(s, { listingLabel: "silver", minPriceCents: 3000 }));
    const b = await addWithPhoto(s, card, nm(s, { listingLabel: "gold", minPriceCents: 4000 }));

    await sync(s, v, card);

    expect(myslabs.slabs.size).toBe(2);
    expect(slabTitle(`R-A-${a.copyId}`, card)).toBe("2021 Topps #1 silver");
    expect(slabTitle(`R-A-${b.copyId}`, card)).toBe("2021 Topps #1 gold");
    expect(myslabs.bySku(skuOf(card, `R-A-${b.copyId}`))?.body.price).toBe("40.00");
    expect(await linkFor(s, card, `R-A-${a.copyId}`)).toMatchObject({ copyId: a.copyId, status: "live" });
  });

  test("a second run with nothing changed sends nothing", async () => {
    const { s, v, card } = await cardWith(1);
    await addWithPhoto(s, card, nm(s, { listingLabel: "silver" }));
    await addWithPhoto(s, card, nm(s, { listingLabel: "gold" }));
    await sync(s, v, card);
    myslabs.calls = [];
    await sync(s, v, card);
    expect(writes()).toEqual([]);
  });

  test("of two same-titled copies the older by acquisition lists and the other is held sharedTitle", async () => {
    const { s, v, card } = await cardWith(1);
    // Added first, acquired last.
    await addWithPhoto(s, card, nm(s, { acquiredOn: "2026-02-01" }));
    const older = await addWithPhoto(s, card, nm(s, { acquiredOn: "2024-02-01" }));

    await sync(s, v, card);

    expect([...myslabs.slabs.values()].map((x) => x.body.external_id)).toEqual([skuOf(card, `R-A-${older.copyId}`)]);
    expect((await record(s, v.variantId))?.problems).toEqual([expect.objectContaining({ reason: "sharedTitle" })]);
  });

  test("a live slab held for its price still owns its title", async () => {
    const { s, v, card } = await cardWith(1);
    const first = await addWithPhoto(s, card, nm(s));
    await sync(s, v, card);
    await s.t.run(async (ctx) => {
      await ctx.db.patch(first.copyId as Id<"collectionCopies">, { minPriceCents: undefined });
    });
    await addWithPhoto(s, card, nm(s));
    myslabs.calls = [];

    await sync(s, v, card);

    expect(myslabs.slabs.size).toBe(1);
  });

  describe("the upgrade: one live R-A slab for two copies that are now 1/1s", () => {
    async function upgraded() {
      const { s, v, card } = await cardWith();
      const older = await addWithPhoto(s, card, nm(s, { acquiredOn: "2025-01-01", listingLabel: "silver" }));
      const newer = await addWithPhoto(s, card, nm(s, { acquiredOn: "2026-01-01", listingLabel: "gold" }));
      await sync(s, v, card);
      expect(myslabs.slabs.size).toBe(1);
      const slabId = (await linkFor(s, card, "R-A"))!.slabId;
      await patchCard(s, card, { printRun: 1 });
      myslabs.calls = [];
      await sync(s, v, card);
      return { s, v, card, older, newer, slabId };
    }

    test("revises the same slab for the oldest copy and posts one for the other; nothing is deleted", async () => {
      const { s, card, older, newer, slabId } = await upgraded();
      expect(myslabs.callsTo("DELETE")).toEqual([]);
      expect(await linkFor(s, card, "R-A")).toMatchObject({ copyId: older.copyId, slabId, status: "live" });
      expect(slabTitle("R-A", card)).toBe("2021 Topps #1 silver");
      expect(slabTitle(`R-A-${newer.copyId}`, card)).toBe("2021 Topps #1 gold");
      expect(myslabs.slabs.size).toBe(2);
    });

    test("the slab is recorded as that copy's even when MySlabs refuses the revision, with its push time left", async () => {
      const { s, v, card } = await cardWith();
      const older = await addWithPhoto(s, card, nm(s, { acquiredOn: "2025-01-01", listingLabel: "silver" }));
      await addWithPhoto(s, card, nm(s, { acquiredOn: "2026-01-01", listingLabel: "gold" }));
      await sync(s, v, card);
      const before = (await linkFor(s, card, "R-A"))!;
      await s.t.run(async (ctx) => {
        await ctx.db.patch(before._id, { lastPushedAt: 1234 });
      });
      await patchCard(s, card, { printRun: 1 });
      myslabs.fail(`PUT /slabs/${before.slabId}`, 400, { detail: "no" });

      await sync(s, v, card);

      expect(myslabs.callsTo("PUT")).toHaveLength(1);
      expect(await linkFor(s, card, "R-A")).toMatchObject({ copyId: older.copyId, status: "live", lastPushedAt: 1234 });
    });

    test("and a re-run sends nothing", async () => {
      const { s, v, card } = await upgraded();
      myslabs.calls = [];
      await sync(s, v, card);
      expect(writes()).toEqual([]);
    });

    test("an ordinary copy added afterwards goes to R-A-S and leaves R-A with its owner", async () => {
      const { s, v, card, older, slabId } = await upgraded();
      await s.t.run(async (ctx) => {
        for (const c of await ctx.db.query("collectionCopies").collect()) await ctx.db.patch(c._id, { serialNumber: "1/1" });
      });
      await patchCard(s, card, { printRun: undefined });
      await addWithPhoto(s, card, nm(s));
      myslabs.calls = [];

      await sync(s, v, card);

      expect(myslabs.callsTo("DELETE")).toEqual([]);
      expect(myslabs.bySku(skuOf(card, "R-A-S"))).toBeDefined();
      expect(await linkFor(s, card, "R-A")).toMatchObject({ copyId: older.copyId, slabId });
      expect((await linkFor(s, card, "R-A-S"))?.copyId).toBeUndefined();
      myslabs.calls = [];
      await sync(s, v, card);
      expect(writes()).toEqual([]);
    });
  });

  test("a pending R-A slab is handed to a copy but never touched", async () => {
    const { s, v, card } = await cardWith();
    const a = await addWithPhoto(s, card, nm(s, { listingLabel: "silver" }));
    await sync(s, v, card);
    await s.t.run(async (ctx) => {
      const row = (await ctx.db.query("myslabsListingLinks").collect())[0];
      await ctx.db.patch(row._id, { status: "pending" });
    });
    await patchCard(s, card, { printRun: 1 });
    myslabs.calls = [];

    await sync(s, v, card);

    expect(writes()).toEqual([]);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ copyId: a.copyId, status: "pending" });
  });

  test("when the ordinary copies are gone, a distinct copy's own live slab is not deleted to take over R-A", async () => {
    const { s, v, card } = await cardWith(50);
    const d = await addWithPhoto(s, card, nm(s, { serialNumber: "12/50" }));
    const plain = await addWithPhoto(s, card, nm(s));
    await sync(s, v, card);
    const own = skuOf(card, `R-A-${d.copyId}`);
    const slabId = myslabs.bySku(own)?.id;
    expect(slabId).toBeDefined();
    await s.t.run(async (ctx) => {
      await ctx.db.delete(plain.copyId as Id<"collectionCopies">);
    });

    await sync(s, v, card);

    expect(myslabs.bySku(own)?.id).toBe(slabId);
    expect(myslabs.slabs.size).toBe(1);
  });
});

// NEO-973 + NEO-979: a slab showing a borrowed photo belongs to the ordinary
// copies that borrowed it, never to a distinct copy.
describe("MySlabs drain: a slab showing a borrowed photo stays the ordinary copies'", () => {
  const nm = (s: S, over: Record<string, unknown> = {}) => ({ homeId: s.box, condition: "Near Mint", minPriceCents: 2500, ...over });
  const writes = () => myslabs.calls.filter((c) => c.method !== "GET");

  /** A boxed copy with no photo of its own, listed with a binder copy's. */
  async function borrowed() {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    const card = v.cardIds[0];
    await s.t.run(async (ctx) => {
      await ctx.db.patch(card, { printRun: 50 } as never);
    });
    const binder = (await s.me.mutation(api.collectionContainers.create, { kind: "binder", name: "PC" })).containerId;
    const lender = await addWithPhoto(s, card, { homeId: binder, condition: "Near Mint", minPriceCents: 2500 });
    const plain = await add(s, card, nm(s));
    const sync = async () => {
      await queue(s, [{ cardId: card, variantId: v.variantId }]);
      await drain(s);
    };
    await sync();
    const slabId = (await linkFor(s, card, "R-A"))!.slabId as string;
    expect(await linkFor(s, card, "R-A")).toMatchObject({ photoCopyId: lender.copyId });
    myslabs.calls = [];
    return { s, v, card, plain, lender, slabId, sync };
  }

  test("an unpriced serial copy beside it: the slab stays up, and a second run sends nothing", async () => {
    const { s, card, slabId, sync } = await borrowed();
    await addWithPhoto(s, card, nm(s, { serialNumber: "12/50", minPriceCents: undefined }));

    await sync();

    expect(writes()).toEqual([]);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "live", slabId });
    expect((await linkFor(s, card, "R-A"))?.copyId).toBeUndefined();
    await sync();
    expect(writes()).toEqual([]);
  });

  test("a priced serial copy added later lists by itself and leaves the slab alone", async () => {
    const { s, card, slabId, sync } = await borrowed();
    const serial = await addWithPhoto(s, card, nm(s, { serialNumber: "12/50" }));

    await sync();

    expect(writes().map((c) => `${c.method} ${c.path}`)).toEqual(["POST /slabs"]);
    expect(myslabs.bySku(skuOf(card, `R-A-${serial.copyId}`))).toBeDefined();
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "live", slabId });
  });

  test("sold and awaiting payment, it is still theirs: not reposted, and the sale takes their copy", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const { s, card, plain, slabId, sync } = await borrowed();
    const slab = myslabs.slabs.get(Number(slabId))!;
    Object.assign(slab, { sold: true, forSale: false });
    const check = () => s.t.action(internal.myslabsWebhook.checkSlab, { ownerId: OWNER, slabId });
    await check();
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "pending" });
    const serial = await addWithPhoto(s, card, nm(s, { serialNumber: "12/50" }));
    myslabs.calls = [];

    await sync();

    // Only the serial copy goes up: the pending slab is the ordinary copy's.
    expect(writes().map((c) => c.json?.external_id)).toEqual([skuOf(card, `R-A-${serial.copyId}`)]);
    expect((await linkFor(s, card, "R-A"))?.copyId).toBeUndefined();

    slab.soldDate = new Date(Date.now() + 1000).toISOString();
    await check();

    const left = await s.t.run(async (ctx) =>
      (await ctx.db.query("collectionCopies").collect()).filter((r) => r.homeId === s.box).map((r) => r._id),
    );
    expect(left).toEqual([serial.copyId]);
    expect(left).not.toContain(plain.copyId);
    await cancelScheduled(s.t);
    vi.useRealTimers();
  });

  test("a serial typed on the copy listed under R-A-S: the old slab comes down before the new one is posted", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    const card = v.cardIds[0];
    await s.t.run(async (ctx) => {
      await ctx.db.patch(card, { printRun: 50 } as never);
    });
    const sync = async () => {
      await queue(s, [{ cardId: card, variantId: v.variantId }]);
      await drain(s);
    };
    // The first serial copy takes the card's R-A slab, so the plain one lists under R-A-S.
    const first = await addWithPhoto(s, card, nm(s, { notes: "a" }));
    await sync();
    await s.t.run(async (ctx) => {
      await ctx.db.patch(first.copyId as Id<"collectionCopies">, { serialNumber: "1/50" });
    });
    await sync();
    const plain = await addWithPhoto(s, card, nm(s, { notes: "b" }));
    await sync();
    const oldSlab = (await linkFor(s, card, "R-A-S"))!.slabId as string;
    await s.t.run(async (ctx) => {
      await ctx.db.patch(plain.copyId as Id<"collectionCopies">, { serialNumber: "2/50" });
    });
    myslabs.calls = [];
    myslabs.fail("DELETE /slabs/{id}", 400);

    await sync();

    expect(writes().map((c) => `${c.method} ${c.path}`)).toEqual([`DELETE /slabs/${oldSlab}`]);
    expect(await linkFor(s, card, "R-A-S")).toMatchObject({ status: "live" });

    myslabs.calls = [];
    await sync();

    expect(writes().map((c) => `${c.method} ${c.path}`)).toEqual([`DELETE /slabs/${oldSlab}`, "POST /slabs"]);
    expect(myslabs.bySku(skuOf(card, `R-A-${plain.copyId}`))).toBeDefined();
  });

  test("a refused take-down on a run with no queued row queues the card, so the waiting copy still goes up", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    const card = v.cardIds[0];
    const a = await addWithPhoto(s, card, nm(s, { acquiredOn: "2025-01-01", notes: "a" }));
    await queue(s, [{ cardId: card, variantId: v.variantId }]);
    await drain(s);
    const b = await addWithPhoto(s, card, nm(s, { acquiredOn: "2026-01-01", notes: "b" }));
    await s.t.run(async (ctx) => {
      await ctx.db.patch(card, { printRun: 1 } as never);
      await ctx.db.patch(a.copyId as Id<"collectionCopies">, { minPriceCents: undefined });
      for (const row of await ctx.db.query("listingOutbox").collect()) await ctx.db.delete(row._id);
    });
    myslabs.calls = [];
    myslabs.fail("DELETE /slabs/{id}", 400);

    // A Sync press: the whole variant is read, nothing is queued.
    await drain(s, { fullVariantIds: [v.variantId] });

    expect(writes().map((c) => c.method)).toEqual(["DELETE"]);
    expect((await outbox(s)).map((r) => r.cardId)).toEqual([card]);

    await drain(s);

    expect(myslabs.bySku(skuOf(card, `R-A-${b.copyId}`))).toBeDefined();
    expect(await outbox(s)).toEqual([]);
  });

  test("NEO-973: a slab that comes down for its photo frees its title for another copy", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    const card = v.cardIds[0];
    await s.t.run(async (ctx) => {
      await ctx.db.patch(card, { printRun: 1 } as never);
    });
    const sync = async () => {
      await queue(s, [{ cardId: card, variantId: v.variantId }]);
      await drain(s);
    };
    const first = await addWithPhoto(s, card, nm(s));
    await sync();
    await s.t.run(async (ctx) => {
      await ctx.db.patch(first.copyId as Id<"collectionCopies">, { hasPhotos: undefined });
      for (const p of await ctx.db.query("collectionCopyPhotos").collect()) {
        if (p.copyId === first.copyId) await ctx.db.delete(p._id);
      }
    });
    const second = await addWithPhoto(s, card, nm(s, { notes: "the other slide" }));

    await sync();

    expect([...myslabs.slabs.values()].map((x) => x.body.external_id)).toEqual([skuOf(card, `R-A-${second.copyId}`)]);
    expect(await linkFor(s, card, `R-A-${first.copyId}`)).toMatchObject({ status: "ended" });
    expect((await record(s, v.variantId))?.problems).toEqual([expect.objectContaining({ reason: "noPhoto", cardId: card })]);
  });
});

describe("MySlabs drain: a slab comes down before its copy is posted under another key (NEO-973)", () => {
  const nm = (s: S, over: Record<string, unknown> = {}) => ({ homeId: s.box, condition: "Near Mint", minPriceCents: 2500, ...over });
  const sent = () => myslabs.calls.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.path}`);
  const posted = () => myslabs.callsTo("POST").map((c) => c.json?.external_id);

  async function cardsWith(printRun?: number, count = 1) {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: Array.from({ length: count }, (_, i) => ({ number: String(i + 1) })) });
    if (printRun !== undefined) {
      await s.t.run(async (ctx) => {
        for (const id of v.cardIds) await ctx.db.patch(id, { printRun } as never);
      });
    }
    const card = v.cardIds[0];
    const sync = async () => {
      await queue(s, [{ cardId: card, variantId: v.variantId }]);
      await drain(s);
    };
    return { s, v, card, sync };
  }
  const patch = (s: S, copyId: string, change: Record<string, unknown>) =>
    s.t.run(async (ctx) => {
      await ctx.db.patch(copyId as Id<"collectionCopies">, change as never);
    });
  const slabOf = async (s: S, copyId: string) => (await links(s)).find((l) => l.copyId === copyId)!.slabId as string;
  const refuseNextDelete = () => {
    myslabs.calls = [];
    myslabs.fail("DELETE /slabs/{id}", 400);
  };

  test.each([
    ["1/50", 50, { serialNumber: "1/50" }, { serialNumber: "2/50" }],
    ["lone 1/1", 1, { listingLabel: "silver" }, { listingLabel: "gold" }],
  ] as const)("a listed %s regraded is posted only after its old slab is gone", async (_name, run, its, others) => {
    const { s, card, sync } = await cardsWith(run);
    const x = await addWithPhoto(s, card, nm(s, its));
    await sync();
    const old = await slabOf(s, x.copyId);
    await patch(s, x.copyId, { condition: "Excellent" });
    const other = await addWithPhoto(s, card, nm(s, others));
    refuseNextDelete();

    await sync();

    expect(sent()).toContain(`DELETE /slabs/${old}`);
    expect(posted()).toEqual([skuOf(card, `R-A-${other.copyId}`)]);

    myslabs.calls = [];
    await sync();

    expect(sent()).toEqual([`DELETE /slabs/${old}`, "POST /slabs"]);
    expect(posted()).toEqual([skuOf(card, `R-B-${x.copyId}`)]);
  });

  test("so is a slab no copy owns, beside a card's new copy slabs", async () => {
    const { s, card, sync } = await cardsWith();
    const x = await addWithPhoto(s, card, nm(s));
    await sync();
    const old = (await linkFor(s, card, "R-A"))!.slabId as string;
    await s.t.run(async (ctx) => {
      await ctx.db.patch(card, { printRun: 1 } as never);
    });
    await patch(s, x.copyId, { condition: "Excellent" });
    await addWithPhoto(s, card, nm(s, { condition: undefined, grading: { grader: "PSA", grade: "10" } }));
    refuseNextDelete();

    await sync();

    expect(sent()).toContain(`DELETE /slabs/${old}`);
    expect(posted()).toEqual([skuOf(card, "G-PSA-10")]);

    myslabs.calls = [];
    await sync();

    expect(sent()).toEqual([`DELETE /slabs/${old}`, "POST /slabs"]);
    expect(posted()).toEqual([skuOf(card, `R-B-${x.copyId}`)]);
  });

  test.each([
    ["its serial cleared", { serialNumber: undefined }, "R-A"],
    ["graded", { condition: undefined, grading: { grader: "PSA", grade: "10" } }, "G-PSA-10"],
  ] as const)("a listed 1/50 with %s joins a shared key only after its own slab is gone", async (_name, change, key) => {
    const { s, card, sync } = await cardsWith(50);
    const x = await addWithPhoto(s, card, nm(s, { serialNumber: "1/50" }));
    await sync();
    const old = await slabOf(s, x.copyId);
    await patch(s, x.copyId, change);
    await addWithPhoto(s, card, nm(s, { condition: "Excellent" }));
    refuseNextDelete();

    await sync();

    expect(posted()).toEqual([skuOf(card, "R-B")]);

    myslabs.calls = [];
    await sync();

    expect(sent()).toEqual([`DELETE /slabs/${old}`, "POST /slabs"]);
    expect(posted()).toEqual([skuOf(card, key)]);
  });

  test("and under R-A-S, when the copy whose serial is cleared had taken over R-A", async () => {
    const { s, card, sync } = await cardsWith(50);
    const x = await addWithPhoto(s, card, nm(s));
    await sync();
    const old = (await linkFor(s, card, "R-A"))!.slabId as string;
    await patch(s, x.copyId, { serialNumber: "1/50" });
    await sync();
    expect(await linkFor(s, card, "R-A")).toMatchObject({ copyId: x.copyId });
    await patch(s, x.copyId, { serialNumber: undefined });
    refuseNextDelete();

    await sync();

    expect(sent()).toEqual([`DELETE /slabs/${old}`]);

    myslabs.calls = [];
    await sync();

    expect(sent()).toEqual([`DELETE /slabs/${old}`, "POST /slabs"]);
    expect(posted()).toEqual([skuOf(card, "R-A-S")]);
  });

  test("a create whose answer was lost: the copy waits until that slab is found and taken down", async () => {
    const { s, card, sync } = await cardsWith(50);
    const x = await addWithPhoto(s, card, nm(s, { serialNumber: "1/50" }));
    myslabs.loseNextCreateAnswer();
    await sync();
    expect(await linkFor(s, card, `R-A-${x.copyId}`)).toMatchObject({ status: "posting" });
    const [made] = [...myslabs.slabs.keys()];
    await patch(s, x.copyId, { condition: "Excellent" });
    myslabs.forSaleListEmpty = true;
    myslabs.calls = [];

    await sync();

    expect(sent()).toEqual([]);

    myslabs.forSaleListEmpty = false;
    await sync();

    expect(sent()).toEqual([`DELETE /slabs/${made}`, "POST /slabs"]);
    expect(posted()).toEqual([skuOf(card, `R-B-${x.copyId}`)]);
  });

  test("a copy moved to another card keeps the old card queued until its slab there is gone", async () => {
    const { s, v, card, sync } = await cardsWith(50, 2);
    const to = v.cardIds[1];
    const x = await addWithPhoto(s, card, nm(s, { serialNumber: "1/50" }));
    await sync();
    const old = await slabOf(s, x.copyId);
    await patch(s, x.copyId, { cardId: to });
    await queue(s, [{ cardId: card, variantId: v.variantId }, { cardId: to, variantId: v.variantId }]);
    refuseNextDelete();

    await drain(s);

    expect(sent()).toEqual([`DELETE /slabs/${old}`]);

    myslabs.calls = [];
    await drain(s);

    expect(sent()).toEqual([`DELETE /slabs/${old}`, "POST /slabs"]);
    expect(posted()).toEqual([skuOf(to, `R-A-${x.copyId}`)]);
  });

  describe("a graded slab whose take-down keeps being refused holds only the card that was in it", () => {
    async function graded() {
      const { s, v, card, sync } = await cardsWith(50);
      const g = await addWithPhoto(
        s,
        card,
        nm(s, { condition: undefined, grading: { grader: "PSA", grade: "10" }, serialNumber: "1/50" }),
      );
      await sync();
      const old = (await linkFor(s, card, "G-PSA-10"))!.slabId as string;
      const refusedSync = async () => {
        refuseNextDelete();
        await sync();
      };
      return { s, v, card, sync, g, old, refusedSync };
    }

    test("removed: another numbered copy of the card is posted", async () => {
      const { s, card, g, old, refusedSync } = await graded();
      await s.t.run(async (ctx) => {
        await ctx.db.delete(g.copyId as Id<"collectionCopies">);
      });
      const e = await addWithPhoto(s, card, nm(s, { serialNumber: "2/50" }));

      await refusedSync();

      expect(sent()).toContain(`DELETE /slabs/${old}`);
      expect(posted()).toEqual([skuOf(card, `R-A-${e.copyId}`)]);
    });

    test("taken out of its slab, on a link that records no photo copy: the card's numbered copies wait", async () => {
      const { s, card, sync, g, old, refusedSync } = await graded();
      await s.t.run(async (ctx) => {
        const link = (await ctx.db.query("myslabsListingLinks").collect()).find((l) => l.listingKey === "G-PSA-10")!;
        await ctx.db.patch(link._id, { photoCopyId: undefined });
      });
      await patch(s, g.copyId, { grading: undefined, condition: "Near Mint" });
      const e = await addWithPhoto(s, card, nm(s, { serialNumber: "2/50" }));

      await refusedSync();

      expect(sent()).toEqual([`DELETE /slabs/${old}`]);

      myslabs.calls = [];
      await sync();

      expect(sent()).toEqual([`DELETE /slabs/${old}`, "POST /slabs", "POST /slabs"]);
      expect(posted().sort()).toEqual([skuOf(card, `R-A-${g.copyId}`), skuOf(card, `R-A-${e.copyId}`)].sort());
    });

    test("taken out of its slab: that card waits for the slab to come down, another does not", async () => {
      const { s, card, sync, g, old, refusedSync } = await graded();
      await patch(s, g.copyId, { grading: undefined, condition: "Near Mint" });
      const e = await addWithPhoto(s, card, nm(s, { serialNumber: "2/50" }));

      await refusedSync();
      expect(posted()).toEqual([skuOf(card, `R-A-${e.copyId}`)]);
      await refusedSync();
      expect(sent()).toEqual([`DELETE /slabs/${old}`]);

      myslabs.calls = [];
      await sync();

      expect(sent()).toEqual([`DELETE /slabs/${old}`, "POST /slabs"]);
      expect(posted()).toEqual([skuOf(card, `R-A-${g.copyId}`)]);
    });
  });

  test("on a Sync press, a copy moved to another card queues both, so it is not posted unseen", async () => {
    const { s, v, card, sync } = await cardsWith(50, 2);
    const to = v.cardIds[1];
    const x = await addWithPhoto(s, card, nm(s, { serialNumber: "1/50" }));
    await sync();
    const old = await slabOf(s, x.copyId);
    await patch(s, x.copyId, { cardId: to });
    await s.t.run(async (ctx) => {
      for (const row of await ctx.db.query("listingOutbox").collect()) await ctx.db.delete(row._id);
    });
    refuseNextDelete();

    await drain(s, { fullVariantIds: [v.variantId] });

    expect((await outbox(s)).map((r) => r.cardId).sort()).toEqual([card, to].sort());
    refuseNextDelete();
    await drain(s);
    expect(sent()).toEqual([`DELETE /slabs/${old}`]);

    myslabs.calls = [];
    await drain(s);

    expect(sent()).toEqual([`DELETE /slabs/${old}`, "POST /slabs"]);
    expect(posted()).toEqual([skuOf(to, `R-A-${x.copyId}`)]);
  });

  test("a pictured boxed copy that gets a serial keeps the slab while its plain twin borrows from a binder copy", async () => {
    const { s, card, sync } = await cardsWith(50);
    const binder = (await s.me.mutation(api.collectionContainers.create, { kind: "binder", name: "PC" })).containerId;
    await addWithPhoto(s, card, nm(s, { homeId: binder }));
    const a = await addWithPhoto(s, card, nm(s, { notes: "a" }));
    await add(s, card, nm(s, { notes: "b" }));
    await sync();
    const slabId = (await linkFor(s, card, "R-A"))!.slabId;
    expect(await linkFor(s, card, "R-A")).toMatchObject({ photoCopyId: a.copyId });
    await patch(s, a.copyId, { serialNumber: "12/50" });
    myslabs.calls = [];

    await sync();

    expect(await linkFor(s, card, "R-A")).toMatchObject({ copyId: a.copyId, slabId, status: "live" });
    expect(posted()).toEqual([skuOf(card, "R-A-S")]);
  });

  test("a card left waiting with no queued row is queued for MySlabs only", async () => {
    const { s, v, card, sync } = await cardsWith(50);
    await s.t.run(async (ctx) => {
      for (const platform of ["bsc", "ebay"] as const) {
        await ctx.db.insert("marketplaceListingStates", { ownerId: OWNER, platform, listingStartedAt: NOW, lastUpdated: NOW });
      }
      await ctx.db.patch(card, { platformData: { bsc: { ref: "bsc-1", src: "b0" } } } as never);
    });
    const x = await addWithPhoto(s, card, nm(s, { serialNumber: "1/50" }));
    await sync();
    await patch(s, x.copyId, { condition: "Excellent" });
    await s.t.run(async (ctx) => {
      for (const row of await ctx.db.query("listingOutbox").collect()) await ctx.db.delete(row._id);
    });
    refuseNextDelete();

    await drain(s, { fullVariantIds: [v.variantId] });

    expect((await outbox(s)).map((r) => [r.cardId, r.platform])).toEqual([[card, "myslabs"]]);
  });
});

// NEO-973's take-down beside NEO-979's own listings.
describe("MySlabs drain: a card slab a copy took over comes down, or stays, under its own key", () => {
  async function handedOver() {
    const s = await setup();
    const one = await oneCard(s);
    await drain(s);
    const slabId = (await linkFor(s, one.card, "R-A"))!.slabId as string;
    const copyId = one.copy.copyId as Id<"collectionCopies">;
    await s.t.run(async (ctx) => {
      await ctx.db.patch(one.card, { printRun: 1 } as never);
      for (const p of await ctx.db.query("collectionCopyPhotos").collect()) await ctx.db.delete(p._id);
      await ctx.db.patch(copyId, { hasPhotos: undefined });
    });
    await queue(s, [{ cardId: one.card, variantId: one.v.variantId }]);
    myslabs.calls = [];
    return { s, ...one, copyId, slabId };
  }
  const writes = () => myslabs.calls.filter((c) => c.method !== "GET");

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
    await drainOwnerImpl(ctx, { ownerId: OWNER, platform: "myslabs" }, {});
    expect(ran).toBe(true);
  }

  test("with no photo it is taken down once", async () => {
    const { s, card, slabId } = await handedOver();

    await drain(s);

    expect(writes().map((c) => `${c.method} ${c.path}`)).toEqual([`DELETE /slabs/${slabId}`]);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "ended" });
  });

  test("the photo back before the take-down keeps it up: the recheck reads the card key", async () => {
    const { s, card, copyId, slabId } = await handedOver();

    await drainWith(s, () =>
      s.t.run(async (ctx) => {
        await ctx.db.patch(copyId, { hasPhotos: true });
        await ctx.db.insert("collectionCopyPhotos", {
          ownerId: OWNER,
          copyId,
          side: "front",
          token: nextToken(),
          contentType: "image/jpeg",
          imageBytes: 1000,
          thumbBytes: 100,
          status: "live",
          since: NOW,
        });
      }),
    );

    expect(writes().filter((c) => c.method === "DELETE")).toEqual([]);
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "live", slabId });
  });
});

// ── NEO-982: a slab MySlabs would not take down holds back the new post ───────

describe("MySlabs drain: nothing is posted beside a slab of the same copy (NEO-982)", () => {
  const nm = (s: S, over: Record<string, unknown> = {}) => ({ homeId: s.box, condition: "Near Mint", minPriceCents: 2500, ...over });
  const sent = () => myslabs.calls.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.path}`);
  const posted = () => myslabs.callsTo("POST").map((c) => c.json?.external_id);

  async function oneCardOf(printRun?: number) {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    const card = v.cardIds[0];
    if (printRun !== undefined) {
      await s.t.run(async (ctx) => {
        await ctx.db.patch(card, { printRun } as never);
      });
    }
    const sync = async () => {
      await queue(s, [{ cardId: card, variantId: v.variantId }]);
      await drain(s);
    };
    return { s, v, card, sync };
  }
  const refuseNextDelete = () => {
    myslabs.calls = [];
    myslabs.fail("DELETE /slabs/{id}", 400);
  };

  test.each([
    ["that records whose photo it shows", false],
    ["from before it recorded one", true],
  ])("case 4: a graded slab %s, its copy since raw, comes down before the raw post", async (_name, forget) => {
    const { s, card, sync } = await oneCardOf();
    const x = await addWithPhoto(s, card, nm(s, { condition: undefined, grading: { grader: "PSA", grade: "10" } }));
    await sync();
    const link = (await linkFor(s, card, "G-PSA-10"))!;
    expect(link.copyId).toBeUndefined();
    expect(link.photoCopyId).toBe(x.copyId);
    const old = link.slabId as string;
    await s.t.run(async (ctx) => {
      await ctx.db.patch(x.copyId as Id<"collectionCopies">, { grading: undefined, condition: "Near Mint" });
      if (forget) await ctx.db.patch(link._id, { photoCopyId: undefined });
    });
    refuseNextDelete();

    await sync();

    expect(sent()).toContain(`DELETE /slabs/${old}`);
    expect(posted()).toEqual([]);
    expect((await outbox(s)).map((r) => r.cardId)).toEqual([card]);

    myslabs.calls = [];
    await sync();

    expect(sent()).toEqual([`DELETE /slabs/${old}`, "POST /slabs"]);
    expect(posted()).toEqual([skuOf(card, "R-A")]);
  });

  /** A listed 1/50 whose copy is replaced by a new line (an Undo gives it a new id) showing `token`. */
  async function replacedCopy(token: (old: string) => string) {
    const { s, v, card, sync } = await oneCardOf(50);
    const x = await addWithPhoto(s, card, nm(s, { serialNumber: "1/50" }));
    await sync();
    const link = (await links(s)).find((l) => l.copyId === x.copyId)!;
    await s.t.run(async (ctx) => {
      await ctx.db.delete(x.copyId as Id<"collectionCopies">);
      for (const p of await ctx.db.query("collectionCopyPhotos").collect()) await ctx.db.delete(p._id);
    });
    const y = await addWithPhoto(s, card, nm(s, { serialNumber: "1/50" }), token(x.token));
    return { s, v, card, sync, link, y };
  }

  test.each([
    ["that records its photos", false],
    ["from before it recorded them", true],
  ])("case 5: a slab %s, its copy gone, comes down before a post showing the same photos", async (_name, forget) => {
    const { s, card, sync, link, y } = await replacedCopy((old) => old);
    if (forget) {
      await s.t.run(async (ctx) => {
        await ctx.db.patch(link._id, { photoTokens: undefined } as never);
      });
    }
    refuseNextDelete();

    await sync();

    expect(sent()).toContain(`DELETE /slabs/${link.slabId}`);
    expect(posted()).toEqual([]);
    expect((await outbox(s)).map((r) => r.cardId)).toEqual([card]);

    myslabs.calls = [];
    await sync();

    expect(sent()).toEqual([`DELETE /slabs/${link.slabId}`, "POST /slabs"]);
    expect(posted()).toEqual([skuOf(card, `R-A-${y.copyId}`)]);
  });
});

describe("MySlabs drain: flagging a slab that may sell twice (NEO-982)", () => {
  const withdrawn = async (s: S, card: Id<"cardChecklist">, variantId: Id<"selectorOptions">, copyId: string) => {
    await s.t.run(async (ctx) => {
      await ctx.db.delete(copyId as Id<"collectionCopies">);
    });
    await queue(s, [{ cardId: card, variantId }]);
  };
  /** One card listed once from a Near Mint copy, the copy then gone so the slab must come down. */
  async function listedThenGone() {
    const s = await setup();
    const { v, card, copy } = await oneCard(s);
    await drain(s);
    const link = async () => (await linkFor(s, card, "R-A"))!;
    const slabId = (await link()).slabId as string;
    await withdrawn(s, card, v.variantId, copy.copyId as string);
    const sync = async () => {
      await queue(s, [{ cardId: card, variantId: v.variantId }]);
      await drain(s);
    };
    const problems = async () => (await record(s, v.variantId))?.problems ?? [];
    return { s, v, card, slabId, link, sync, problems };
  }

  test("a take-down refused 400 is flagged up with MySlabs' line, and unflagged when it lands", async () => {
    const { link, sync, problems } = await listedThenGone();
    myslabs.fail("DELETE /slabs/{id}", 400, { detail: "slab cannot be removed" });
    await sync();

    expect(await link()).toMatchObject({ status: "live", stuck: { kind: "up", reason: "slab cannot be removed." } });
    expect(await problems()).toEqual([expect.objectContaining({ stillUp: true })]);
    const at = (await link()).stuck?.at;

    myslabs.fail("DELETE /slabs/{id}", 400, { detail: "slab cannot be removed" });
    await sync();
    expect((await link()).stuck?.at).toBe(at);

    await sync();
    expect(await link()).toMatchObject({ status: "ended" });
    expect((await link()).stuck).toBeUndefined();
  });

  test.each([401, 429, 500, 503])("a take-down answered %i flags nothing", async (status) => {
    const { link, sync } = await listedThenGone();
    myslabs.fail("DELETE /slabs/{id}", status);

    await sync();

    expect((await link()).stuck).toBeUndefined();
  });

  test("a 403 stays pending and is not flagged; a 404 is already down", async () => {
    for (const [status, then] of [[403, "pending"], [404, "ended"]] as const) {
      const { link, sync, problems } = await listedThenGone();
      myslabs.fail("DELETE /slabs/{id}", status);

      await sync();

      expect(await link()).toMatchObject({ status: then });
      expect((await link()).stuck).toBeUndefined();
      expect((await problems()).filter((p) => p.stillUp)).toEqual([]);
    }
  });

  test("a take-down that never reaches MySlabs flags nothing", async () => {
    const { link, sync } = await listedThenGone();
    myslabs.failNetwork("DELETE /slabs/{id}");

    await sync();

    expect(await link()).toMatchObject({ status: "live" });
    expect((await link()).stuck).toBeUndefined();
  });

  test("a gone variant's slab that will not come down is flagged", async () => {
    const { s, v, link, sync } = await listedThenGone();
    await s.t.run(async (ctx) => {
      await ctx.db.delete(v.variantId);
    });
    myslabs.fail("DELETE /slabs/{id}", 400);

    await sync();

    expect((await link()).stuck?.kind).toBe("up");
  });

  test("case 5 with new photos holds nothing back (flag only): the new copy posts and the old slab is flagged", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    const card = v.cardIds[0];
    await s.t.run(async (ctx) => {
      await ctx.db.patch(card, { printRun: 50 } as never);
    });
    const details = { homeId: s.box, condition: "Near Mint", minPriceCents: 2500, serialNumber: "1/50" };
    const x = await addWithPhoto(s, card, details);
    await queue(s, [{ cardId: card, variantId: v.variantId }]);
    await drain(s);
    await s.t.run(async (ctx) => {
      await ctx.db.delete(x.copyId as Id<"collectionCopies">);
    });
    const y = await addWithPhoto(s, card, details);
    myslabs.fail("DELETE /slabs/{id}", 400);

    await queue(s, [{ cardId: card, variantId: v.variantId }]);
    await drain(s);

    const all = await links(s);
    expect(all.find((l) => l.copyId === y.copyId)?.status).toBe("live");
    expect(all.find((l) => l.copyId === x.copyId)?.stuck?.kind).toBe("up");
  });

  test("the flag goes with no send once NB wants the slab again", async () => {
    const { s, card, link, sync } = await listedThenGone();
    myslabs.fail("DELETE /slabs/{id}", 400);
    await sync();
    expect((await link()).stuck?.kind).toBe("up");

    await addWithPhoto(s, card, { homeId: s.box, condition: "Near Mint", minPriceCents: 2500 });
    await sync();

    expect((await link()).stuck).toBeUndefined();
    expect(await link()).toMatchObject({ status: "live" });
  });

  test("after the seller marks it fixed, a full sync neither flags it again nor posts it, and its slab id stays", async () => {
    const { s, v, slabId, link, sync, problems } = await listedThenGone();
    myslabs.fail("DELETE /slabs/{id}", 400);
    await sync();

    expect(await s.me.mutation(api.stuckListings.markFixed, { platform: "myslabs", linkId: (await link())._id })).toEqual({ ok: true });
    expect(await link()).toMatchObject({ status: "ended", slabId });
    expect(await problems()).toEqual([]);

    myslabs.calls = [];
    await sync();
    await drain(s, { fullVariantIds: [v.variantId] });

    expect(myslabs.calls.filter((c) => c.method !== "GET")).toEqual([]);
    expect((await link()).stuck).toBeUndefined();
  });
});

describe("MySlabs drain: a moved copy, the photos a slab shows, and the flag writes (NEO-982)", () => {
  const sent = () => myslabs.calls.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.path}`);

  test("case 6: a copy moved to another variant, the take-down refused: the new card posts, the old slab is flagged", async () => {
    const s = await setup();
    const { v, card, copy } = await oneCard(s);
    await drain(s);
    const old = (await linkFor(s, card, "R-A"))!.slabId as string;
    const to = await s.t.run(async (ctx) => {
      const variantId = await ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Parallel",
        parentId: v.setId,
        platformData: {},
        isCustom: false,
        children: [],
        lastUpdated: NOW,
      } as never);
      const toCard = await ctx.db.insert("cardChecklist", {
        selectorOptionId: variantId,
        cardNumber: "1",
        cardName: "Player 1",
        listingTitle: "2021 Topps #1 Gold",
        features: { season: "2021" },
        sportId: v.sportId,
        platformData: {},
        isCustom: false,
        sortOrder: 0,
        lastUpdated: NOW,
      } as never);
      return { variantId, card: toCard };
    });
    await addedWithPrice(s.t, OWNER, [to.card], () =>
      s.me.mutation(api.copyVersion.changeVersion, { copyId: copy.copyId as Id<"collectionCopies">, cardId: to.card }),
    );
    myslabs.calls = [];
    myslabs.fail("DELETE /slabs/{id}", 400);

    await queue(s, [
      { cardId: card, variantId: v.variantId },
      { cardId: to.card, variantId: to.variantId },
    ]);
    await drain(s);

    expect(sent()).toContain(`DELETE /slabs/${old}`);
    expect(await linkFor(s, to.card, "R-A")).toMatchObject({ status: "live" });
    expect(await linkFor(s, card, "R-A")).toMatchObject({ status: "live", slabId: old, stuck: { kind: "up" } });
  });

  test("case 5: the photos alone name the slab: a restored copy at a new price and title still waits for it", async () => {
    const s = await setup();
    const v = await seedVariant(s.t, { cards: [{ number: "1" }] });
    const card = v.cardIds[0];
    await s.t.run(async (ctx) => {
      await ctx.db.patch(card, { printRun: 50 } as never);
    });
    const sync = async () => {
      await queue(s, [{ cardId: card, variantId: v.variantId }]);
      await drain(s);
    };
    const details = { homeId: s.box, condition: "Near Mint", minPriceCents: 2500, serialNumber: "1/50" };
    const x = await addWithPhoto(s, card, details);
    await sync();
    const first = (await links(s))[0];
    expect(first.photoTokens).toEqual([x.token]);

    // Retaken: the slab is PUT, and the link records the new photo.
    const retaken = nextToken();
    await s.t.run(async (ctx) => {
      for (const p of await ctx.db.query("collectionCopyPhotos").collect()) await ctx.db.patch(p._id, { token: retaken });
    });
    myslabs.calls = [];
    await sync();
    expect(sent()).toEqual([`PUT /slabs/${first.slabId}`]);
    expect((await links(s))[0].photoTokens).toEqual([retaken]);

    const { removed } = await s.me.mutation(api.collection.removeCopy, {
      copyId: x.copyId as Id<"collectionCopies">,
      takeDown: ["myslabs"],
    });
    const back = await addedWithPrice(s.t, OWNER, [card], () =>
      s.me.mutation(api.collection.restoreCopy, {
        cardId: removed.cardId,
        details: { ...removed.details, minPriceCents: 3100 },
        photoIds: removed.photoIds,
        takeDown: ["myslabs"],
      }),
    );
    expect(back.copyId).not.toBe(x.copyId);
    // The price is not part of the content fingerprint, so the title moves too:
    // only the recorded photo token now ties the post to the old slab.
    await s.t.run(async (ctx) => {
      await ctx.db.patch(card, { listingTitle: "2021 Topps #1 retitled" } as never);
    });
    myslabs.calls = [];
    myslabs.fail("DELETE /slabs/{id}", 400);

    await sync();

    expect(sent()).toEqual([`DELETE /slabs/${first.slabId}`]);

    myslabs.calls = [];
    await sync();

    expect(sent()).toEqual([`DELETE /slabs/${first.slabId}`, "POST /slabs"]);
  });

  test("flags are written 100 links a call", async () => {
    const sizes: number[][] = [];
    const ctx = {
      runMutation: async (_ref: unknown, args: { set: unknown[]; clear: unknown[] }) => {
        sizes.push([args.set.length, args.clear.length]);
        return null;
      },
    } as unknown as DrainCtx;

    await recordStuck(
      ctx,
      OWNER,
      Array.from({ length: 101 }, (_, i) => ({ linkId: `s${i}`, kind: "up" as const })),
      Array.from({ length: 205 }, (_, i) => `c${i}`),
    );

    expect(sizes).toEqual([
      [100, 100],
      [1, 100],
      [0, 5],
    ]);
  });
});
