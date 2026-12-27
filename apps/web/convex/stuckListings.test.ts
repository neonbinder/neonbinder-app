/**
 * NEO-982 — the stuck-listing reads and writes (`stuckListings.ts`) over link
 * rows seeded as the drains leave them, and every other writer that takes a
 * flag off. What sets a flag is in `listingDrainEbay.test.ts` and
 * `listingDrainMyslabs.test.ts`.
 */
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { buildMyslabsSku, myslabsSkuOwnerPart } from "./lib/myslabsListing";
import schema from "./schema";
import { mine } from "./stuckListings";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const OWNER = "collector_stuck_001";
const OTHER = "collector_stuck_002";
const NOW = 1_700_000_000_000;

afterEach(() => {
  vi.unstubAllEnvs();
});

async function setup() {
  const t = convexTest(schema, modules);
  const me = t.withIdentity({ subject: OWNER });
  const them = t.withIdentity({ subject: OTHER });
  const { variantId, cardId } = await t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", { level: "sport", value: "Baseball", platformData: {}, lastUpdated: NOW });
    const variantId = await ctx.db.insert("selectorOptions", {
      level: "variantType",
      value: "Base",
      parentId: sportId,
      platformData: {},
      lastUpdated: NOW,
    });
    const cardId = await ctx.db.insert("cardChecklist", {
      selectorOptionId: variantId,
      cardNumber: "1",
      cardName: "Player 1",
      listingTitle: "2021 Topps #1",
      sportId,
      platformData: {},
      sortOrder: 0,
      lastUpdated: NOW,
    } as never);
    return { variantId, cardId };
  });
  return { t, me, them, variantId, cardId };
}
type S = Awaited<ReturnType<typeof setup>>;

type Stuck = { kind: "up" | "over"; at: number; quantity?: number; reason?: string };

const pushed = {
  quantity: 3,
  priceCents: 500,
  fulfillmentPolicyId: "F",
  paymentPolicyId: "P",
  returnPolicyId: "R",
  bestOffer: false,
  contentHash: "h",
};

let skuSeq = 0;
function ebayLink(s: S, over: { stuck?: Stuck; status?: "live" | "ended" | "draft"; ownerId?: string; listingId?: string } = {}) {
  skuSeq += 1;
  return s.t.run((ctx) =>
    ctx.db.insert("marketplaceListingLinks", {
      ownerId: over.ownerId ?? OWNER,
      platform: "ebay",
      cardId: s.cardId,
      conditionCode: "NM",
      sku: `NB2-${skuSeq}-NM`,
      offerId: "O1",
      listingId: over.listingId ?? "110123456789",
      status: over.status ?? "live",
      pushed,
      ...(over.stuck ? { stuck: over.stuck } : {}),
      lastPushedAt: NOW,
      lastUpdated: NOW,
    }),
  );
}

function myslabsLink(s: S, over: { stuck?: Stuck; status?: "live" | "ended" | "pending"; ownerId?: string; slabId?: string; sku?: string } = {}) {
  skuSeq += 1;
  return s.t.run((ctx) =>
    ctx.db.insert("myslabsListingLinks", {
      ownerId: over.ownerId ?? OWNER,
      cardId: s.cardId,
      listingKey: `R-A-${skuSeq}`,
      target: { kind: "raw", condition: "A" },
      sku: over.sku ?? `NB3-${skuSeq}`,
      slabId: over.slabId ?? "8675309",
      status: over.status ?? "live",
      ...(over.stuck ? { stuck: over.stuck } : {}),
      lastPushedAt: NOW,
      lastUpdated: NOW,
    }),
  );
}

const get = <T extends "marketplaceListingLinks" | "myslabsListingLinks">(s: S, id: Id<T>) => s.t.run((ctx) => ctx.db.get(id));

function listingState(s: S, platform: "ebay" | "myslabs", over: Record<string, unknown> = {}) {
  return s.t.run((ctx) =>
    ctx.db.insert("marketplaceListingStates", { ownerId: OWNER, platform, listingStartedAt: NOW, lastUpdated: NOW, ...over }),
  );
}

function syncRecord(s: S, platform: "ebay" | "myslabs") {
  return s.t.run((ctx) =>
    ctx.db.insert("marketplaceListingSyncs", {
      ownerId: OWNER,
      variantId: s.variantId,
      platform,
      status: "idle",
      counts: { listed: 1, pushed: 0, zeroed: 0, skipped: 1 },
      problems: [
        { cardId: s.cardId, reason: "rejected", detail: "no", stillUp: true },
        { cardId: s.cardId, reason: "noPhoto" },
      ],
      problemsTotal: 2,
      conditionsPushed: [],
      lastUpdated: NOW,
    }),
  );
}

const outbox = (s: S) => s.t.run((ctx) => ctx.db.query("listingOutbox").collect());

describe("mine and forCard", () => {
  test("the caller's live stuck listings, oldest first, with the counts, the reason and a link", async () => {
    const s = await setup();
    const over = await ebayLink(s, { stuck: { kind: "over", at: 20, quantity: 1, reason: "Nope." } });
    const up = await myslabsLink(s, { stuck: { kind: "up", at: 10 } });
    await ebayLink(s);
    await ebayLink(s, { status: "ended", stuck: { kind: "up", at: 1 } });
    await myslabsLink(s, { status: "pending", stuck: { kind: "up", at: 2 } });
    await ebayLink(s, { ownerId: OTHER, stuck: { kind: "up", at: 3 } });

    const expected = [
      {
        platform: "myslabs",
        linkId: up,
        kind: "up",
        cardId: s.cardId,
        title: "2021 Topps #1",
        url: "https://myslabs.com/slab/view/8675309/",
        urlIsListing: true,
      },
      {
        platform: "ebay",
        linkId: over,
        kind: "over",
        cardId: s.cardId,
        title: "2021 Topps #1",
        wanted: 1,
        reason: "Nope.",
        url: "https://www.ebay.com/itm/110123456789",
        urlIsListing: true,
      },
    ];
    expect(await s.me.query(api.stuckListings.mine, {})).toEqual({ items: expected, more: false });
    expect(await s.me.query(api.stuckListings.forCard, { cardId: s.cardId })).toEqual(expected);
    expect((await s.them.query(api.stuckListings.mine, {})).items).toHaveLength(1);
  });

  test("twenty, oldest first across both sites, and `more` past that", async () => {
    const s = await setup();
    for (let i = 0; i < 12; i++) await ebayLink(s, { stuck: { kind: "up", at: 100 + i * 2 } });
    for (let i = 0; i < 8; i++) await myslabsLink(s, { stuck: { kind: "up", at: 101 + i * 2 } });
    expect((await s.me.query(api.stuckListings.mine, {})).more).toBe(false);
    await myslabsLink(s, { stuck: { kind: "up", at: 900 } });
    const out = await s.me.query(api.stuckListings.mine, {});
    expect(out.more).toBe(true);
    expect(out.items).toHaveLength(20);
    expect(out.items.slice(0, 4).map((i) => i.platform)).toEqual(["ebay", "myslabs", "ebay", "myslabs"]);
  });

  test("only the twenty shown cost a card read", async () => {
    const s = await setup();
    for (let i = 0; i < 25; i++) {
      const cardId = await s.t.run(async (ctx) => {
        const { _id, _creationTime, ...card } = (await ctx.db.get(s.cardId))!;
        return await ctx.db.insert("cardChecklist", card);
      });
      await ebayLink({ ...s, cardId }, { stuck: { kind: "up", at: 100 + i } });
    }
    const read: string[] = [];
    const handler = (mine as unknown as { _handler: (ctx: unknown, args: object) => Promise<{ items: unknown[]; more: boolean }> })
      ._handler;

    const out = await s.me.run(async (ctx) => {
      const db = new Proxy(ctx.db, {
        get(target, prop) {
          if (prop === "get") {
            return async (id: Id<"cardChecklist">) => {
              read.push(id);
              return await target.get(id);
            };
          }
          const value = Reflect.get(target, prop) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      return await handler({ ...ctx, db }, {});
    });

    expect(out).toMatchObject({ more: true });
    expect(out.items).toHaveLength(20);
    expect(read).toHaveLength(20);
  });

  test("a card gone from the catalog stays listed, with no card and no title", async () => {
    const s = await setup();
    const id = await ebayLink(s, { stuck: { kind: "up", at: 10 } });
    await s.t.run((ctx) => ctx.db.delete(s.cardId));
    expect((await s.me.query(api.stuckListings.mine, {})).items).toEqual([
      expect.objectContaining({ linkId: id, cardId: null, title: null }),
    ]);
  });

  test("an over listing of a card that's gone reads as one to take down, with no count", async () => {
    const s = await setup();
    const id = await ebayLink(s, { stuck: { kind: "over", at: 10, quantity: 1, reason: "Nope." } });
    await s.t.run((ctx) => ctx.db.delete(s.cardId));
    const expected = [
      {
        platform: "ebay",
        linkId: id,
        kind: "up",
        cardId: null,
        title: null,
        reason: "Nope.",
        url: "https://www.ebay.com/itm/110123456789",
        urlIsListing: true,
      },
    ];
    expect((await s.me.query(api.stuckListings.mine, {})).items).toEqual(expected);
    expect(await s.me.query(api.stuckListings.forCard, { cardId: s.cardId })).toEqual(expected);
  });

  test("the link follows the deployment's eBay; an id eBay did not mint goes to the site", async () => {
    vi.stubEnv("EBAY_ENVIRONMENT", "sandbox");
    vi.stubEnv("EBAY_CLIENT_ID", "c");
    vi.stubEnv("EBAY_RU_NAME", "r");
    const s = await setup();
    await ebayLink(s, { stuck: { kind: "up", at: 1 } });
    await ebayLink(s, { stuck: { kind: "up", at: 2 }, listingId: "../x" });
    expect((await s.me.query(api.stuckListings.mine, {})).items.map((i) => [i.url, i.urlIsListing])).toEqual([
      ["https://www.sandbox.ebay.com/itm/110123456789", true],
      ["https://www.sandbox.ebay.com", false],
    ]);
  });

  test("a slab with no id goes to MySlabs' front page, and says it is not the listing", async () => {
    const s = await setup();
    const id = await myslabsLink(s, { stuck: { kind: "up", at: 1 } });
    await s.t.run((ctx) => ctx.db.patch(id, { slabId: undefined }));
    expect((await s.me.query(api.stuckListings.forCard, { cardId: s.cardId }))[0]).toMatchObject({
      url: "https://myslabs.com",
      urlIsListing: false,
    });
  });
});

describe("markFixed", () => {
  test("eBay up: ended at 0, the card's stuck line leaves the record, the card is queued; twice writes once", async () => {
    const s = await setup();
    await listingState(s, "ebay");
    const record = await syncRecord(s, "ebay");
    const id = await ebayLink(s, { stuck: { kind: "up", at: 10 } });

    expect(await s.me.mutation(api.stuckListings.markFixed, { platform: "ebay", linkId: id })).toEqual({ ok: true });

    const row = await get(s, id);
    expect(row).toMatchObject({ status: "ended", pushed: { quantity: 0 }, lastPushedAt: NOW });
    expect(row?.stuck).toBeUndefined();
    expect(await s.t.run((ctx) => ctx.db.get(record))).toMatchObject({
      problems: [{ cardId: s.cardId, reason: "noPhoto" }],
      problemsTotal: 1,
      counts: { skipped: 1 },
    });
    const queued = await outbox(s);
    expect(queued).toEqual([expect.objectContaining({ platform: "ebay", cardId: s.cardId, seq: 1 })]);

    expect(await s.me.mutation(api.stuckListings.markFixed, { platform: "ebay", linkId: id })).toEqual({ ok: true });
    expect(await outbox(s)).toEqual(queued);
    expect(await get(s, id)).toEqual(row);
  });

  test("eBay over: stays live at what NB asked for", async () => {
    const s = await setup();
    const id = await ebayLink(s, { stuck: { kind: "over", at: 10, quantity: 1 } });
    await s.me.mutation(api.stuckListings.markFixed, { platform: "ebay", linkId: id });
    expect(await get(s, id)).toMatchObject({ status: "live", pushed: { quantity: 1 } });
  });

  test("MySlabs up: ended, its slab id kept so a late sale still routes", async () => {
    const s = await setup();
    const id = await myslabsLink(s, { stuck: { kind: "up", at: 10 } });
    await s.me.mutation(api.stuckListings.markFixed, { platform: "myslabs", linkId: id });
    expect(await get(s, id)).toMatchObject({ status: "ended", slabId: "8675309" });
  });

  test("refused while a sync runs, allowed once that run is known dead; nothing written while refused", async () => {
    const s = await setup();
    const state = await listingState(s, "ebay", { drainLeaseToken: "lease" });
    const id = await ebayLink(s, { stuck: { kind: "up", at: 10 } });

    expect(await s.me.mutation(api.stuckListings.markFixed, { platform: "ebay", linkId: id })).toEqual({
      ok: false,
      error: "A sync is running. Try again in a moment.",
    });
    expect(await get(s, id)).toMatchObject({ status: "live", stuck: { kind: "up" } });

    await s.t.run((ctx) => ctx.db.patch(state, { drainRunDeadAt: NOW }));
    expect(await s.me.mutation(api.stuckListings.markFixed, { platform: "ebay", linkId: id })).toEqual({ ok: true });
  });

  test("another seller's listing, and an id that is no listing, are refused and untouched", async () => {
    const s = await setup();
    const id = await ebayLink(s, { stuck: { kind: "up", at: 10 } });
    const refused = { ok: false, error: "NeonBinder can't find that listing." };
    expect(await s.them.mutation(api.stuckListings.markFixed, { platform: "ebay", linkId: id })).toEqual(refused);
    expect(await s.me.mutation(api.stuckListings.markFixed, { platform: "myslabs", linkId: id })).toEqual(refused);
    expect(await s.me.mutation(api.stuckListings.markFixed, { platform: "ebay", linkId: "nonsense" })).toEqual(refused);
    expect(await get(s, id)).toMatchObject({ status: "live", stuck: { kind: "up" } });
  });

  test("works with the site disconnected, and queues nothing", async () => {
    const s = await setup();
    const id = await ebayLink(s, { stuck: { kind: "up", at: 10 } });
    expect(await s.me.mutation(api.stuckListings.markFixed, { platform: "ebay", linkId: id })).toEqual({ ok: true });
    expect(await outbox(s)).toEqual([]);
  });

  test("an over listing of a card that's gone is taken down: ended at 0, nothing queued", async () => {
    const s = await setup();
    await listingState(s, "ebay");
    const id = await ebayLink(s, { stuck: { kind: "over", at: 10, quantity: 1 } });
    await s.t.run((ctx) => ctx.db.delete(s.cardId));
    expect(await s.me.mutation(api.stuckListings.markFixed, { platform: "ebay", linkId: id })).toEqual({ ok: true });
    const row = await get(s, id);
    expect(row).toMatchObject({ status: "ended", pushed: { quantity: 0 } });
    expect(row?.stuck).toBeUndefined();
    expect(await outbox(s)).toEqual([]);
  });

  test("works for a card gone from the catalog", async () => {
    const s = await setup();
    await listingState(s, "myslabs");
    const id = await myslabsLink(s, { stuck: { kind: "up", at: 10 } });
    await s.t.run((ctx) => ctx.db.delete(s.cardId));
    expect(await s.me.mutation(api.stuckListings.markFixed, { platform: "myslabs", linkId: id })).toEqual({ ok: true });
    expect(await get(s, id)).toMatchObject({ status: "ended" });
    expect(await outbox(s)).toEqual([]);
  });
});

describe("record", () => {
  test("writes only `stuck`, only on the owner's live rows, and nothing when unchanged", async () => {
    const s = await setup();
    const id = await ebayLink(s);
    const ended = await ebayLink(s, { status: "ended" });
    const theirs = await ebayLink(s, { ownerId: OTHER });
    const write = (set: Array<{ linkId: string; reason?: string }>, clear: string[] = []) =>
      s.t.mutation(internal.stuckListings.record, {
        ownerId: OWNER,
        platform: "ebay",
        set: set.map((x) => ({ kind: "up" as const, ...x })),
        clear,
      });

    await write([{ linkId: id }, { linkId: ended }, { linkId: theirs }]);
    const row = await get(s, id);
    expect(row).toMatchObject({ stuck: { kind: "up" }, lastPushedAt: NOW, lastUpdated: NOW });
    expect((await get(s, ended))?.stuck).toBeUndefined();
    expect((await get(s, theirs))?.stuck).toBeUndefined();

    await write([{ linkId: id }]);
    expect(await get(s, id)).toEqual(row);

    await write([{ linkId: id, reason: "Now why." }]);
    expect((await get(s, id))?.stuck).toEqual({ kind: "up", at: row?.stuck?.at, reason: "Now why." });

    await write([], [id]);
    expect((await get(s, id))?.stuck).toBeUndefined();
  });
});

describe("the other writers that take a flag off", () => {
  test("Disconnect's take-downs", async () => {
    const s = await setup();
    const e = await ebayLink(s, { stuck: { kind: "up", at: 10 } });
    const m = await myslabsLink(s, { stuck: { kind: "up", at: 10 } });
    const sku = (await get(s, e))!.sku;
    await s.t.mutation(internal.ebayConnect.markEbayLinksEnded, { ownerId: OWNER, skus: [sku] });
    await s.t.mutation(internal.myslabsConnect.markMyslabsLinksEnded, { ownerId: OWNER, linkIds: [m] });
    expect((await get(s, e))?.stuck).toBeUndefined();
    expect((await get(s, m))?.stuck).toBeUndefined();
  });

  test("a buyer paying on the slab (MySlabs says pending)", async () => {
    const s = await setup();
    await listingState(s, "myslabs");
    const sku = buildMyslabsSku(await myslabsSkuOwnerPart(OWNER), s.cardId, "R-A")!;
    const m = await myslabsLink(s, { stuck: { kind: "up", at: 10 }, sku });
    const slab = { id: "8675309", externalId: sku, title: null, state: "pending" as const, priceCents: 2500, shippingCents: null, soldAtMs: null };
    await s.t.mutation(internal.listingSales.recordMyslabsSlab, { ownerId: OWNER, slab });
    const row = await get(s, m);
    expect(row?.status).toBe("pending");
    expect(row?.stuck).toBeUndefined();
  });
});
