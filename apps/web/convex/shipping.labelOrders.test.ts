/**
 * NEO-800 — the orders a label ships (`shipping.ts`): the picker's read, Label
 * History's read, `setLabelOrders` and the purchase-time `linkOrdersAtPurchase`.
 * One field on the sale (`labelPurchaseId`) makes "an order sits on at most one
 * label" true by construction; these pin that nothing links an order of
 * someone else's or to someone else's label, that a refusal writes nothing,
 * and that the order poll's re-read keeps the link.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { MAX_ORDERS_PER_LABEL, RECENT_ORDERS_FOR_LABELS } from "./shipping";
import { recordOrderCore, type ProjectedOrder } from "./listingSales";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const ME = "user_labelorders_aaaa1111";
const THEM = "user_labelorders_bbbb2222";
const NOW = 1_700_000_000_000;

function setup() {
  const t = convexTest(schema, modules);
  const me = t.withIdentity({ subject: ME });
  const label = (userId: string, recipient: string, purchasedAt = NOW) =>
    t.run(async (ctx) =>
      ctx.db.insert("labelPurchases", {
        userId,
        easypostShipmentId: `shp_${recipient}`,
        trackingCode: `code-${recipient}`,
        costCents: 78,
        weightOz: 1,
        toAddress: { name: recipient, line1: "1 Way", city: "Austin", state: "TX", postalCode: "78701", country: "US" },
        labelUrl: "https://easypost-files.invalid/l.png",
        purchasedAt,
      }),
    );
  const sale = (
    ownerId: string,
    orderNo: string,
    orderDate: number,
    extra: Partial<Doc<"marketplaceSales">> = {},
  ) =>
    t.run(async (ctx) =>
      ctx.db.insert("marketplaceSales", {
        ownerId,
        platform: "bsc",
        orderId: `id-${ownerId}-${orderNo}`,
        orderNo,
        orderDate,
        status: "READY_TO_SHIP",
        totals: {},
        items: [
          { platformCardId: "a", condition: "near_mint", quantity: 1, priceCents: 1, applied: false },
          { platformCardId: "b", condition: "near_mint", quantity: 5, priceCents: 1, applied: false },
        ],
        firstSeenAt: orderDate,
        lastUpdated: orderDate,
        ...extra,
      }),
    );
  const link = (saleId: Id<"marketplaceSales">) => t.run(async (ctx) => (await ctx.db.get(saleId))?.labelPurchaseId ?? null);
  return { t, me, label, sale, link };
}

describe("recentOrdersForLabels", () => {
  test("an anonymous caller gets nothing", async () => {
    const { t, sale } = setup();
    await sale(ME, "1", NOW);
    expect(await t.query(api.shipping.recentOrdersForLabels, {})).toEqual([]);
  });

  test("the caller's newest orders, any status, with no buyer, items or money", async () => {
    const { me, sale } = setup();
    const old = await sale(ME, "OLD", NOW - 5000, { status: "SHIPPED" });
    const fresh = await sale(ME, "NEW", NOW, { platform: "ebay" });
    await sale(THEM, "THEIRS", NOW + 1);

    const out = await me.query(api.shipping.recentOrdersForLabels, {});

    expect(out).toEqual([
      // Two lines of 1 and 5 copies: six copies. An eBay line with no NB card is an item, never a card.
      { saleId: fresh, orderNo: "NEW", venue: "eBay", orderDate: NOW, itemCount: 6, unit: "item", onLabel: null },
      { saleId: old, orderNo: "OLD", venue: "BSC", orderDate: NOW - 5000, itemCount: 6, unit: "card", onLabel: null },
    ]);
    expect(Object.keys(out[0]).sort()).toEqual(["itemCount", "onLabel", "orderDate", "orderNo", "saleId", "unit", "venue"]);
  });

  test("itemCount is the copies (sum of quantities) and unit follows SalesTab's unitOf", async () => {
    const { t, me, sale } = setup();
    const fx = await seedCollectionCatalog(t);
    const item = (quantity: number, withCard: boolean) => ({
      platformCardId: "x", condition: "near_mint" as const, quantity, priceCents: 1, applied: true,
      ...(withCard ? { cardId: fx.gooden1 } : {}),
    });
    await sale(ME, "BSC-NOCARD", NOW - 1, { items: [item(3, false)] });
    await sale(ME, "EBAY-CARDS", NOW - 2, { platform: "ebay", items: [item(2, true), item(4, true)] });
    await sale(ME, "EBAY-MIXED", NOW - 3, { platform: "ebay", items: [item(1, true), item(1, false)] });
    await sale(ME, "SLAB", NOW - 4, { platform: "myslabs", items: [item(1, false)] });
    await sale(ME, "SLAB-CARD", NOW - 5, { platform: "myslabs", items: [item(1, true)] });

    const out = await me.query(api.shipping.recentOrdersForLabels, {});

    expect(out.map((o) => [o.orderNo, o.itemCount, o.unit])).toEqual([
      ["BSC-NOCARD", 3, "card"],
      ["EBAY-CARDS", 6, "card"],
      ["EBAY-MIXED", 2, "item"],
      ["SLAB", 1, "item"],
      ["SLAB-CARD", 1, "card"],
    ]);
  });

  test("onLabel says this label, another label's recipient, or none", async () => {
    const { me, label, sale } = setup();
    const mine = await label(ME, "Mine Buyer");
    const other = await label(ME, "Other Buyer");
    await sale(ME, "ON-THIS", NOW, { labelPurchaseId: mine });
    await sale(ME, "ON-OTHER", NOW - 1, { labelPurchaseId: other });
    await sale(ME, "ON-NONE", NOW - 2);

    const forMine = await me.query(api.shipping.recentOrdersForLabels, { purchaseId: mine });
    expect(forMine.map((o) => [o.orderNo, o.onLabel])).toEqual([
      ["ON-THIS", "this"],
      ["ON-OTHER", { recipient: "Other Buyer" }],
      ["ON-NONE", null],
    ]);

    // With no label named (the Print Shipping picker), a linked order is "taken".
    const none = await me.query(api.shipping.recentOrdersForLabels, {});
    expect(none.map((o) => o.onLabel)).toEqual([{ recipient: "Mine Buyer" }, { recipient: "Other Buyer" }, null]);
  });

  test("another owner's label never gives up its recipient", async () => {
    const { me, label, sale } = setup();
    const theirs = await label(THEM, "Their Buyer");
    // A link that should never exist (a bad write): the name must still not leak.
    await sale(ME, "STRAY", NOW, { labelPurchaseId: theirs });

    const out = await me.query(api.shipping.recentOrdersForLabels, {});

    expect(out[0].onLabel).toEqual({ recipient: "" });
    expect(JSON.stringify(out)).not.toContain("Their Buyer");
  });

  test("at most the 50 newest", async () => {
    const { me, sale } = setup();
    for (let i = 0; i < RECENT_ORDERS_FOR_LABELS + 5; i += 1) await sale(ME, `N${i}`, NOW + i);

    const out = await me.query(api.shipping.recentOrdersForLabels, {});

    expect(out).toHaveLength(RECENT_ORDERS_FOR_LABELS);
    expect(out[0].orderNo).toBe(`N${RECENT_ORDERS_FOR_LABELS + 4}`);
  });
});

describe("listMyLabelOrders", () => {
  test("an anonymous caller gets nothing", async () => {
    const { t } = setup();
    expect(await t.query(api.shipping.listMyLabelOrders, {})).toEqual([]);
  });

  test("one entry per history label, in listMyLabelPurchases' order, with its orders newest first", async () => {
    const { me, label, sale } = setup();
    const first = await label(ME, "First", NOW);
    const second = await label(ME, "Second", NOW + 1);
    const bare = await label(ME, "Bare", NOW + 2);
    const a = await sale(ME, "A", NOW, { labelPurchaseId: first });
    const b = await sale(ME, "B", NOW + 10, { labelPurchaseId: first });
    const c = await sale(ME, "C", NOW, { labelPurchaseId: second });
    // Another owner's label and order are not in the answer.
    const theirLabel = await label(THEM, "Theirs");
    await sale(THEM, "T", NOW, { labelPurchaseId: theirLabel });

    const out = await me.query(api.shipping.listMyLabelOrders, {});
    const purchases = await me.query(api.shipping.listMyLabelPurchases, {});

    expect(out.map((e) => e.purchaseId)).toEqual(purchases.map((p) => p._id));
    const byLabel = new Map(out.map((e) => [e.purchaseId, e.orders]));
    expect(byLabel.get(first)?.map((o) => [o.saleId, o.orderNo])).toEqual([[b, "B"], [a, "A"]]);
    expect(byLabel.get(second)?.map((o) => o.saleId)).toEqual([c]);
    expect(byLabel.get(bare)).toEqual([]);
    expect(Object.keys(byLabel.get(first)![0]).sort()).toEqual(["itemCount", "orderDate", "orderNo", "saleId", "unit", "venue"]);
  });

  test("a sale of another owner linked to my label is left out", async () => {
    const { me, label, sale } = setup();
    const mine = await label(ME, "Mine");
    await sale(THEM, "STRAY", NOW, { labelPurchaseId: mine });

    const out = await me.query(api.shipping.listMyLabelOrders, {});

    expect(out[0].orders).toEqual([]);
  });
});

describe("setLabelOrders", () => {
  test("an anonymous caller is refused", async () => {
    const { t, label } = setup();
    const mine = await label(ME, "Mine");
    await expect(t.mutation(api.shipping.setLabelOrders, { purchaseId: mine, saleIds: [] })).rejects.toThrow(
      /Not authenticated/,
    );
  });

  test("links the orders, and replaces the whole set: the ones left out come off", async () => {
    const { me, label, sale, link } = setup();
    const mine = await label(ME, "Mine");
    const a = await sale(ME, "A", NOW);
    const b = await sale(ME, "B", NOW);
    const c = await sale(ME, "C", NOW);

    await me.mutation(api.shipping.setLabelOrders, { purchaseId: mine, saleIds: [a, b] });
    expect([await link(a), await link(b), await link(c)]).toEqual([mine, mine, null]);

    await me.mutation(api.shipping.setLabelOrders, { purchaseId: mine, saleIds: [b, c, c] });
    expect([await link(a), await link(b), await link(c)]).toEqual([null, mine, mine]);

    await me.mutation(api.shipping.setLabelOrders, { purchaseId: mine, saleIds: [] });
    expect([await link(a), await link(b), await link(c)]).toEqual([null, null, null]);
  });

  test("an order that is already on this label stays and a repeat changes nothing", async () => {
    const { me, label, sale, link } = setup();
    const mine = await label(ME, "Mine");
    const a = await sale(ME, "A", NOW);
    await me.mutation(api.shipping.setLabelOrders, { purchaseId: mine, saleIds: [a] });
    await me.mutation(api.shipping.setLabelOrders, { purchaseId: mine, saleIds: [a] });
    expect(await link(a)).toBe(mine);
  });

  test("a label that is not the caller's is not found, and nothing is written", async () => {
    const { me, label, sale, link } = setup();
    const theirs = await label(THEM, "Theirs");
    const a = await sale(ME, "A", NOW);

    await expect(me.mutation(api.shipping.setLabelOrders, { purchaseId: theirs, saleIds: [a] })).rejects.toThrow(
      /couldn't find that label/,
    );
    expect(await link(a)).toBeNull();
  });

  test("a gone label reads as not found, the same words", async () => {
    const { t, me, label, sale } = setup();
    const gone = await label(ME, "Gone");
    await t.run(async (ctx) => ctx.db.delete(gone));
    const a = await sale(ME, "A", NOW);

    await expect(me.mutation(api.shipping.setLabelOrders, { purchaseId: gone, saleIds: [a] })).rejects.toThrow(
      /couldn't find that label/,
    );
  });

  test("an order that is not the caller's is not found, and the valid ones in the call are not linked either", async () => {
    const { me, label, sale, link } = setup();
    const mine = await label(ME, "Mine");
    const a = await sale(ME, "A", NOW);
    const theirs = await sale(THEM, "T", NOW);

    await expect(
      me.mutation(api.shipping.setLabelOrders, { purchaseId: mine, saleIds: [a, theirs] }),
    ).rejects.toThrow(/couldn't find one of those orders/);
    expect(await link(a)).toBeNull();
    expect(await link(theirs)).toBeNull();
  });

  test("an order on another label is refused, and that label keeps it", async () => {
    const { me, label, sale, link } = setup();
    const mine = await label(ME, "Mine");
    const other = await label(ME, "Other");
    const a = await sale(ME, "A", NOW, { labelPurchaseId: other });
    const b = await sale(ME, "B", NOW);

    await expect(me.mutation(api.shipping.setLabelOrders, { purchaseId: mine, saleIds: [b, a] })).rejects.toThrow(
      /already on another label/,
    );
    expect(await link(a)).toBe(other);
    expect(await link(b)).toBeNull();

    // Taken off there first, it links here.
    await me.mutation(api.shipping.setLabelOrders, { purchaseId: other, saleIds: [] });
    await me.mutation(api.shipping.setLabelOrders, { purchaseId: mine, saleIds: [a] });
    expect(await link(a)).toBe(mine);
  });

  test("more than 20 orders is refused, and exactly 20 links", async () => {
    const { me, label, sale, link } = setup();
    const mine = await label(ME, "Mine");
    const ids: Array<Id<"marketplaceSales">> = [];
    for (let i = 0; i < MAX_ORDERS_PER_LABEL + 1; i += 1) ids.push(await sale(ME, `O${i}`, NOW + i));

    await expect(
      me.mutation(api.shipping.setLabelOrders, { purchaseId: mine, saleIds: ids }),
    ).rejects.toThrow(/up to 20 orders/);
    expect(await link(ids[0])).toBeNull();

    await me.mutation(api.shipping.setLabelOrders, { purchaseId: mine, saleIds: ids.slice(0, MAX_ORDERS_PER_LABEL) });
    expect(await link(ids[MAX_ORDERS_PER_LABEL - 1])).toBe(mine);
  });

  test("a list of more than twice the cap is refused before anything is read, even when it is all duplicates", async () => {
    const { me, label, sale, link } = setup();
    const mine = await label(ME, "Mine");
    const one = await sale(ME, "ONE", NOW);

    await expect(
      me.mutation(api.shipping.setLabelOrders, {
        purchaseId: mine,
        saleIds: Array.from({ length: MAX_ORDERS_PER_LABEL * 2 + 1 }, () => one),
      }),
    ).rejects.toThrow(/up to 20 orders/);
    expect(await link(one)).toBeNull();

    // Duplicates inside the allowance still collapse to one order.
    await me.mutation(api.shipping.setLabelOrders, {
      purchaseId: mine,
      saleIds: Array.from({ length: MAX_ORDERS_PER_LABEL * 2 }, () => one),
    });
    expect(await link(one)).toBe(mine);
  });

  test("a set of another owner's order that was linked here is never touched when replacing", async () => {
    const { me, label, sale, link } = setup();
    const mine = await label(ME, "Mine");
    const stray = await sale(THEM, "STRAY", NOW, { labelPurchaseId: mine });
    const a = await sale(ME, "A", NOW);

    await me.mutation(api.shipping.setLabelOrders, { purchaseId: mine, saleIds: [a] });

    expect(await link(stray)).toBe(mine);
  });
});

describe("linkOrdersAtPurchase", () => {
  test("links under the owner it is given: the same core as setLabelOrders", async () => {
    const { t, label, sale, link } = setup();
    const mine = await label(ME, "Mine");
    const a = await sale(ME, "A", NOW);

    await t.mutation(internal.shipping.linkOrdersAtPurchase, { userId: ME, purchaseId: mine, saleIds: [a] });

    expect(await link(a)).toBe(mine);
  });

  test("refuses another owner's label, another owner's order and an order already taken", async () => {
    const { t, label, sale, link } = setup();
    const mine = await label(ME, "Mine");
    const other = await label(ME, "Other");
    const theirLabel = await label(THEM, "Theirs");
    const a = await sale(ME, "A", NOW);
    const theirs = await sale(THEM, "T", NOW);
    const taken = await sale(ME, "TAKEN", NOW, { labelPurchaseId: other });

    await expect(
      t.mutation(internal.shipping.linkOrdersAtPurchase, { userId: ME, purchaseId: theirLabel, saleIds: [a] }),
    ).rejects.toThrow(/couldn't find that label/);
    await expect(
      t.mutation(internal.shipping.linkOrdersAtPurchase, { userId: ME, purchaseId: mine, saleIds: [theirs] }),
    ).rejects.toThrow(/couldn't find one of those orders/);
    await expect(
      t.mutation(internal.shipping.linkOrdersAtPurchase, { userId: ME, purchaseId: mine, saleIds: [a, taken] }),
    ).rejects.toThrow(/already on another label/);
    expect(await link(a)).toBeNull();
    expect(await link(theirs)).toBeNull();
    expect(await link(taken)).toBe(other);
  });
});

describe("recordLabelPurchase", () => {
  test("returns the new label's id", async () => {
    const { t } = setup();
    const id = await t.mutation(internal.shipping.recordLabelPurchase, {
      userId: ME,
      easypostShipmentId: "shp_ret_1",
      trackingCode: "code-ret-1",
      costCents: 78,
      weightOz: 1,
      toAddress: { name: "Ret", line1: "1 Way", city: "Austin", state: "TX", postalCode: "78701", country: "US" },
      labelUrl: "https://easypost-files.invalid/r.png",
    });
    const row = await t.run(async (ctx) => ctx.db.get(id));
    expect(row?.easypostShipmentId).toBe("shp_ret_1");
  });
});

describe("the order poll's re-read keeps the label link", () => {
  test("recordOrderCore patches and never replaces, so labelPurchaseId survives", async () => {
    const { t, label } = setup();
    const mine = await label(ME, "Mine");
    const order: ProjectedOrder = {
      orderId: "poll-1",
      orderNo: "P-1",
      orderDate: NOW,
      status: "READY_TO_SHIP",
      totals: { subtotalCents: 100 },
      items: [{ platformCardId: "x", condition: "near_mint", quantity: 1, priceCents: 100, graded: false }],
    };
    const first = await t.run(async (ctx) =>
      recordOrderCore(ctx, { ownerId: ME, platform: "bsc", order }, { skipPollGate: true }),
    );
    await t.run(async (ctx) => ctx.db.patch(first.saleId!, { labelPurchaseId: mine }));

    // The marketplace's next read: the status moved on and a line changed.
    await t.run(async (ctx) =>
      recordOrderCore(
        ctx,
        { ownerId: ME, platform: "bsc", order: { ...order, status: "SHIPPED", items: [{ ...order.items[0], priceCents: 150 }] } },
        { skipPollGate: true },
      ),
    );

    const row = await t.run(async (ctx) => ctx.db.get(first.saleId!));
    expect(row?.status).toBe("SHIPPED");
    expect(row?.labelPurchaseId).toBe(mine);
    expect(row?.items[0].priceCents).toBe(150);
  });
});
