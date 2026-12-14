/**
 * NEO-815 — a sale (`listingSales.lowerCopies`, through the real apply) keeps
 * the box's section rows and row totals equal to a recount, whether it lowers
 * a stack or takes a whole line, and across two boxes. Fixtures copy
 * `listingSales.pickList.test.ts` (same mocks, same setup). No test reaches a
 * live server.
 */
import { convexTest } from "convex-test";
import { describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { buildListingSku } from "./lib/listingSku";
import type { ProjectedOrder } from "./listingSales";
import { priceEveryVariant } from "../lib/testing/common-prices";
import { expectSectionsMatchRecount, sectionsTruth } from "./collectionBoxSections.test-helpers";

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

/** See `listingDrain.test.ts`: convex-test ids carry no Convex checksum. */
vi.mock("./lib/listingSku", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/listingSku")>();
  const byCode = new Map(Object.entries(actual.BSC_CONDITION_SKU_CODE).map(([c, code]) => [code, c]));
  return {
    ...actual,
    buildListingSku: (p: { cardId: string; bscCondition: keyof typeof actual.BSC_CONDITION_SKU_CODE; boxId: string }) =>
      `NB1-${p.cardId}-${actual.BSC_CONDITION_SKU_CODE[p.bscCondition]}-${p.boxId}`,
    parseListingSku: (sku: string | null | undefined) => {
      const m = typeof sku === "string" ? /^NB1-([0-9A-Za-z]+)-([A-Z]{2,5})-([0-9A-Za-z]+)$/.exec(sku) : null;
      const bscCondition = m ? byCode.get(m[2]) : undefined;
      return m && bscCondition ? { cardId: m[1], bscCondition, boxId: m[3] } : null;
    },
  };
});

const OWNER = "collector_picklist_001";
const ME = { subject: OWNER };
const NOW = 1_700_000_000_000;

async function setup() {
  const t = convexTest(schema, modules);
  const me = t.withIdentity(ME);
  await me.mutation(api.collectionContainers.ensureSystem, {});
  const box = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Box A" })).containerId;
  const box2 = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Box B" })).containerId;
  const binder = (await me.mutation(api.collectionContainers.create, { kind: "binder", name: "Binder" })).containerId;
  const { cardId, otherCardId } = await t.run(async (ctx) => {
    const row = (level: string, value: string, parentId?: Id<"selectorOptions">) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        platformData: { bsc: { b0: `slug-${value}` } },
        isCustom: false,
        children: [],
        ...(parentId ? { parentId } : {}),
        lastUpdated: NOW,
      } as never);
    const sport = await row("sport", "Football");
    const year = await row("year", "2021", sport);
    const set = await row("setName", "Score", year);
    const variant = await row("variantType", "Base", set);
    const card = (n: string, ref: string) =>
      ctx.db.insert("cardChecklist", {
        selectorOptionId: variant,
        cardNumber: n,
        cardName: `Player ${n}`,
        listingTitle: `Card ${n}`,
        sportId: sport,
        platformData: { bsc: { ref, src: "b0" } },
        sortOrder: 0,
        lastUpdated: NOW,
      } as never);
    return { cardId: await card("TB2", "bsc-1"), otherCardId: await card("TB10", "bsc-2") };
  });
  await t.run(async (ctx) => {
    await ctx.db.insert("marketplaceListingStates", {
      ownerId: OWNER,
      platform: "bsc",
      listingStartedAt: NOW,
      lastUpdated: NOW,
    });
    await ctx.db.insert("userProfiles", {
      userId: OWNER,
      siteCredentials: [{ site: "buysportscards", hasCredentials: true }],
    } as never);
  });
  await priceEveryVariant(t, OWNER);
  return { t, me, box, box2, binder, cardId, otherCardId };
}
type S = Awaited<ReturnType<typeof setup>>;

const add = async (s: S, cardId: Id<"cardChecklist">, details: Record<string, unknown>) =>
  (
    await s.me.mutation(api.collection.addLineItem, {
      cardId,
      details: { quantity: 1, ...details } as never,
      keepsOwnLine: true,
    })
  ).copyId as Id<"collectionCopies">;

const skuOf = (s: S, cardId: Id<"cardChecklist"> = s.cardId, boxId: Id<"collectionContainers"> = s.box) =>
  buildListingSku({ cardId, bscCondition: "near_mint", boxId });

type Line = Partial<ProjectedOrder["items"][number]>;
function order(s: S, over: Partial<ProjectedOrder> & { lines?: Line[] } = {}): ProjectedOrder {
  const { lines, ...rest } = over;
  return {
    orderId: "order-1",
    orderNo: "NO-1",
    orderDate: NOW + 1000,
    status: "READY_TO_SHIP",
    totals: { subtotalCents: 50 },
    items: (lines ?? [{}]).map((l) => ({
      platformCardId: "bsc-1",
      condition: "near_mint",
      quantity: 1,
      priceCents: 25,
      sellerSku: skuOf(s),
      graded: false,
      ...l,
    })),
    ...rest,
  };
}

async function record(s: S, o: ProjectedOrder) {
  const r = await s.t.mutation(internal.listingSales.recordOrder, { ownerId: OWNER, platform: "bsc", order: o });
  if (r.saleId === null) throw new Error("listing is off");
  if (r.toApply.length > 0) {
    await s.t.mutation(internal.listingSales.applySaleItems, { ownerId: OWNER, saleId: r.saleId, indexes: r.toApply });
  }
  return { saleId: r.saleId, toApply: r.toApply };
}


const match = (s: S) => expectSectionsMatchRecount(s.t, OWNER);

describe("a sale keeps the box's sections equal to a recount", () => {
  test("lowering a stack, then taking the last copy of a line, in two boxes", async () => {
    const s = await setup();
    await add(s, s.cardId, { homeId: s.box, condition: "Near Mint", quantity: 3, slot: 2 });
    await add(s, s.cardId, { homeId: s.box2, condition: "Near Mint", quantity: 1, slot: 1 });
    await add(s, s.otherCardId, { homeId: s.box, condition: "Near Mint", slot: 2 });
    await match(s);
    // Two sold: two off the oldest stack (3 -> 1).
    await record(s, order(s, { orderId: "order-1", lines: [{ quantity: 2 }] }));
    await match(s);
    expect(Object.values((await sectionsTruth(s.t, OWNER, s.box)).stored)).toEqual([{ lines: 2, copies: 2 }]);
    // Two more: the rest of that line and the whole line in the other box.
    await record(s, order(s, { orderId: "order-2", orderNo: "NO-2", lines: [{ quantity: 2 }] }));
    await match(s);
    expect((await sectionsTruth(s.t, OWNER, s.box2)).stored).toEqual({});
    expect(Object.values((await sectionsTruth(s.t, OWNER, s.box)).stored)).toEqual([{ lines: 1, copies: 1 }]);
  });
});
