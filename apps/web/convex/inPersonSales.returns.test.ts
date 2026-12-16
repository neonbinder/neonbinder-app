/**
 * NEO-831 — an in-person row reaching the strict `returns` validators. A
 * mismatch throws at RUNTIME ("extra field" / a literal that is not a member)
 * and typecheck does not see it, so every reader of `marketplaceSales` that
 * the seller opens runs here with a PENDING and a PAID in-person sale stored
 * beside a BSC one: the Sales screen (`listingSync.listSales`), Out the Door
 * (`dashboard.sales`), the Pick List (`pickList.open`), the label picker and
 * Label History (`shipping`), and the refusals (`orderSticker.forSale`,
 * `shipping.setLabelOrders`, `pickList.setPulled`).
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { saleLineKeys } from "./lib/pickLines";

const modules = (
  import.meta as unknown as { glob: (pattern: string) => Record<string, () => Promise<unknown>> }
).glob("./**/*.*s");

const ME = "user_inperson_returns_001";
const THEM = "user_inperson_returns_002";
const NOW = 1_700_000_000_000;

async function setup() {
  const t = convexTest(schema, modules);
  const me = t.withIdentity({ subject: ME });
  const sale = (ownerId: string, orderNo: string, orderDate: number, extra: Partial<Doc<"marketplaceSales">>) =>
    t.run((ctx) =>
      ctx.db.insert("marketplaceSales", {
        ownerId,
        platform: "inPerson",
        orderId: `cart-${orderNo}`.padEnd(22, "x"),
        orderNo,
        orderDate,
        status: "PENDING",
        totals: { subtotalCents: 1500, totalCents: 1500 },
        items: [{ platformCardId: "Aa0_-Bb1Cc2D", condition: "", quantity: 3, priceCents: 500, applied: false }],
        inPerson: { method: "venmo", listCents: 1500, expiresAt: Date.now() + 60_000 },
        firstSeenAt: orderDate,
        lastUpdated: orderDate,
        ...extra,
      }),
    );
  const pending = await sale(ME, "PEND01", NOW + 2, {});
  const paid = await sale(ME, "PAID01", NOW + 1, {
    status: "PAID",
    inPerson: { method: "cash", listCents: 1500 },
    items: [{ platformCardId: "Aa0_-Bb1Cc2D", condition: "Near Mint", quantity: 3, priceCents: 500, applied: true, problem: "oversold", shortBy: 1 }],
  });
  const bsc = await sale(ME, "BSC01", NOW, {
    platform: "bsc",
    orderId: "bsc-1",
    status: "READY_TO_SHIP",
    inPerson: undefined,
    totals: { subtotalCents: 100 },
    items: [{ platformCardId: "a", condition: "near_mint", quantity: 1, priceCents: 100, applied: false }],
  });
  const label = await t.run((ctx) =>
    ctx.db.insert("labelPurchases", {
      userId: ME,
      easypostShipmentId: "shp_1",
      trackingCode: "code-1",
      costCents: 78,
      weightOz: 1,
      toAddress: { name: "Pat", line1: "1 Way", city: "Austin", state: "TX", postalCode: "78701", country: "US" },
      labelUrl: "https://easypost-files.invalid/l.png",
      purchasedAt: NOW,
    }),
  );
  return { t, me, sale, pending, paid, bsc, label };
}

describe("an in-person sale among the seller's sales", () => {
  test("Sales screen: listSales carries the in-person projection and never the cart id", async () => {
    const { me, pending, paid } = await setup();
    const out = await me.query(api.listingSync.listSales, { paginationOpts: { numItems: 20, cursor: null } });
    expect(out.page.map((s) => [s.orderNo, s.platform])).toEqual([
      ["PEND01", "inPerson"],
      ["PAID01", "inPerson"],
      ["BSC01", "bsc"],
    ]);
    const byId = new Map(out.page.map((s) => [s._id, s]));
    expect(byId.get(pending)?.inPerson).toEqual({ method: "venmo", listCents: 1500, pending: true, expiresAt: expect.any(Number), lastUpdated: expect.any(Number) });
    expect(byId.get(paid)?.inPerson).toEqual({ method: "cash", listCents: 1500, pending: false, lastUpdated: expect.any(Number) });
    expect(byId.get(paid)?.items[0]).toMatchObject({ problem: "oversold", shortBy: 1 });
    expect(out.page.find((s) => s.platform === "bsc")?.inPerson).toBeUndefined();
    expect(JSON.stringify(out)).not.toContain("cart-");
  });

  test("Sales screen: a waiting sale past its time is hidden even before the job deletes it", async () => {
    const { me, sale } = await setup();
    await sale(ME, "LAPSED", NOW + 9, { inPerson: { method: "cash", listCents: 1500, expiresAt: Date.now() - 1 } });
    const out = await me.query(api.listingSync.listSales, { paginationOpts: { numItems: 20, cursor: null } });
    expect(out.page.map((s) => s.orderNo)).not.toContain("LAPSED");
  });

  test("Out the Door: never lists one (nothing ships), but the seller counts as a dealer", async () => {
    const { t, me } = await setup();
    const out = await me.query(api.dashboard.sales, {});
    expect(out.dealer).toBe(true);
    expect(out.orders.map((o) => o.orderNo)).toEqual(["BSC01"]);
    // With only in-person sales stored, still a dealer, still nothing to ship.
    await t.run(async (ctx) => {
      const rows = await ctx.db.query("marketplaceSales").collect();
      for (const row of rows) if (row.platform === "bsc") await ctx.db.delete(row._id);
    });
    expect(await me.query(api.dashboard.sales, {})).toEqual({ dealer: true, orders: [], more: false });
  });

  test("Pick List: an in-person sale is never open, and setPulled refuses its id like a missing one", async () => {
    const { t, me, pending, paid, bsc } = await setup();
    const lineIdOf = async (saleId: Id<"marketplaceSales">) => {
      const row = await t.run((ctx) => ctx.db.get(saleId));
      return saleLineKeys(saleId, row!.items)[0];
    };
    // Control: a real line id of the seller's own BSC sale is accepted.
    expect(await me.mutation(api.pickList.setPulled, { ids: [await lineIdOf(bsc)], pulled: true })).toEqual({ updated: 1 });
    const open = await me.query(api.pickList.open, {});
    expect(JSON.stringify(open)).not.toContain("PAID01");
    expect(JSON.stringify(open)).not.toContain("PEND01");
    for (const saleId of [pending, paid]) {
      await expect(me.mutation(api.pickList.setPulled, { ids: [await lineIdOf(saleId)], pulled: true })).rejects.toThrow(/isn't on your Pick List/);
    }
  });

  test("label picker drops them; Label History reads one even if forced onto a label; linking is refused", async () => {
    const { t, me, label, pending, paid, bsc } = await setup();
    const picker = await me.query(api.shipping.recentOrdersForLabels, {});
    expect(picker.map((o) => o.orderNo)).toEqual(["BSC01"]);

    for (const saleId of [pending, paid]) {
      await expect(me.mutation(api.shipping.setLabelOrders, { purchaseId: label, saleIds: [saleId] })).rejects.toThrow(
        /couldn't find one of those orders/,
      );
    }
    await me.mutation(api.shipping.setLabelOrders, { purchaseId: label, saleIds: [bsc] });

    // Whatever got an in-person sale onto a label, History still answers (venue "In person").
    await t.run((ctx) => ctx.db.patch(paid, { labelPurchaseId: label }));
    const history = await me.query(api.shipping.listMyLabelOrders, {});
    const orders = history.find((h) => h.purchaseId === label)!.orders;
    expect(orders.find((o) => o.orderNo === "PAID01")).toMatchObject({ venue: "In person", itemCount: 3, unit: "card" });
  });

  test("order sticker: refused like a missing order, and no tracking token is minted", async () => {
    const { t, me, pending, paid } = await setup();
    for (const saleId of [pending, paid]) {
      await expect(me.mutation(api.orderSticker.forSale, { saleId })).rejects.toThrow("Order not found");
      const row = await t.run((ctx) => ctx.db.get(saleId as Id<"marketplaceSales">));
      expect(row?.trackPageToken).toBeUndefined();
    }
  });

  test("someone else's sales never reach the seller's readers", async () => {
    const { me, sale } = await setup();
    await sale(THEM, "THEIRS", NOW + 5, {});
    const out = await me.query(api.listingSync.listSales, { paginationOpts: { numItems: 20, cursor: null } });
    expect(out.page.map((s) => s.orderNo)).not.toContain("THEIRS");
  });
});
