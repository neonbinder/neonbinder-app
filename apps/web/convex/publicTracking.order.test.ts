/**
 * NEO-810 — `publicTracking.scanPage` on an order's own token
 * (`marketplaceSales.trackPageToken`). Pins the allowlist of the order answer,
 * that every miss is still the same `null`, that an order on a label of the
 * same owner carries that label's scans (and never its token), that a label of
 * another owner reads as no label, and that the label branch is unchanged.
 */
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const SELLER = "user_order_seller_71aa";
const OTHER = "user_order_other_88bb";
const ORDER_TOKEN = "Od3_-Lm5Nq7Rs9Tu1Vw2Xy";
const LABEL_TOKEN = "Lb3_-Lm5Nq7Rs9Tu1Vw2Xy";
const NOW = 1_700_000_000_000;
const HOUR = 3_600_000;

type SaleItem = Doc<"marketplaceSales">["items"][number];

afterEach(() => vi.restoreAllMocks());

const item = (over: Partial<SaleItem> = {}): SaleItem => ({
  platformCardId: "bsc-platform-card-secret",
  condition: "near_mint",
  quantity: 1,
  priceCents: 4321,
  sellerSku: "NB1-sku-secret",
  applied: false,
  listed: { year: "2024", setName: "Topps Chrome", players: "Dwight Gooden", cardNo: "1" },
  ...over,
});

function setup() {
  const t = convexTest(schema, modules);
  const label = (userId: string, fields: Record<string, unknown> = {}) =>
    t.run(async (ctx) =>
      ctx.db.insert("labelPurchases", {
        userId,
        easypostShipmentId: `shp_${Math.random().toString(36).slice(2)}`,
        trackingCode: "9400order000000000000000",
        costCents: 78,
        weightOz: 1,
        toAddress: {
          name: "Order Recipient Name",
          line1: "9 Order Way",
          city: "Olympia",
          state: "WA",
          postalCode: "98501",
          country: "US",
        },
        labelUrl: "https://easypost-files.invalid/order.png",
        purchasedAt: NOW,
        trackingStatus: "in_transit",
        scans: [
          { at: NOW - HOUR, status: "in_transit", message: "Destination MMP Processing", city: "TACOMA", state: "WA", zip: "98409", country: "US" },
        ],
        scanPageToken: LABEL_TOKEN,
        ...fields,
      }),
    );
  const sale = (extra: Partial<Doc<"marketplaceSales">> = {}) =>
    t.run(async (ctx) =>
      ctx.db.insert("marketplaceSales", {
        ownerId: SELLER,
        platform: "bsc",
        orderId: "order-id-secret-77",
        orderNo: "ORD-77",
        orderDate: NOW - 5 * HOUR,
        status: "PAID",
        totals: { subtotalCents: 7777, totalCents: 8888 },
        items: [item()],
        firstSeenAt: NOW,
        lastUpdated: NOW,
        trackPageToken: ORDER_TOKEN,
        ...extra,
      }),
    );
  const profile = (userId: string, fields: Record<string, unknown> = {}) =>
    t.run(async (ctx) =>
      ctx.db.insert("publicProfiles", {
        userId,
        username: "order-seller",
        displayName: "Order Seller Cards",
        photoUrl: "https://img.invalid/logo.png",
        createdAt: NOW,
        updatedAt: NOW,
        ...fields,
      }),
    );
  const read = (token: string) => t.query(api.publicTracking.scanPage, { token });
  return { t, label, sale, profile, read };
}

describe("publicTracking.scanPage, an order's token", () => {
  test("an order with no label answers exactly the allowlist", async () => {
    const { sale, profile, read } = setup();
    await sale();
    await profile(SELLER);

    const result = await read(ORDER_TOKEN);

    expect(result).not.toBeNull();
    expect(Object.keys(result!).sort()).toEqual(["order", "scans", "seller"]);
    expect(result!.scans).toEqual([]);
    expect(result!.seller).toEqual({ name: "Order Seller Cards", photoUrl: "https://img.invalid/logo.png" });
    expect(Object.keys(result!.order!).sort()).toEqual(
      ["lines", "more", "orderDate", "orderNo", "shipState"].sort(),
    );
    expect(result!.order).not.toHaveProperty("platform");
    expect(result!.order).toMatchObject({
      orderNo: "ORD-77",
      orderDate: NOW - 5 * HOUR,
      shipState: "preparing",
      more: 0,
    });
    expect(result!.order!.lines).toEqual([
      { quantity: 1, listed: { year: "2024", setName: "Topps Chrome", players: "Dwight Gooden", cardNo: "1" } },
    ]);
  });

  test("NEO-816: a typed Display Name rides the order's variant words; a row with none carries no key", async () => {
    const { t, sale, profile, read } = setup();
    const fx = await seedCollectionCatalog(t);
    await t.run((ctx) => ctx.db.patch(fx.futureStarsId, { metadata: { displayName: "Stars" } }));
    const line = (cardId: Id<"cardChecklist">) => item({ cardId, applied: true, listed: undefined });
    await sale({ items: [line(fx.futureStar), line(fx.gooden1)] });
    await profile(SELLER);

    const result = await read(ORDER_TOKEN);

    const [insert, base] = result!.order!.lines.map((l) => l.card!.variant);
    expect(insert).toMatchObject({ level: "insert", name: "Future Stars", displayName: "Stars" });
    expect(Object.keys(base)).not.toContain("displayName");
    expect(Object.keys(base)).not.toContain("insertDisplayName");
  });

  test("no id, marketplace value, price, owner or token reaches the answer", async () => {
    const { sale, profile, read } = setup();
    await sale({ shipments: [{ trackingNumber: "9400111899223197428490", shippedAt: NOW }] });
    await profile(SELLER);

    const text = JSON.stringify(await read(ORDER_TOKEN));

    for (const secret of [
      "order-id-secret-77",
      "bsc-platform-card-secret",
      "NB1-sku-secret",
      SELLER,
      "4321",
      "7777",
      "8888",
      "PAID",
      ORDER_TOKEN,
      "_id",
    ]) {
      expect(text).not.toContain(secret);
    }
    // No marketplace value: neither the key nor the platform word comes back.
    expect(text).not.toContain('"platform"');
    expect(text).not.toContain('"bsc"');
    expect(Object.keys((JSON.parse(text) as { order: object }).order)).not.toContain("platform");
  });

  test("every miss is still the same null: bad shape, unknown, empty, a token on neither table", async () => {
    const { sale, label, read } = setup();
    await sale();
    await label(SELLER);

    for (const token of ["", "short", `${ORDER_TOKEN}x`, "Zz9_-Yy8Xx7Ww6Vv5Uu4Tt"]) {
      await expect(read(token)).resolves.toBeNull();
    }
  });

  test("a sale with no token is never found by an empty or missing one", async () => {
    const { sale, read } = setup();
    await sale({ trackPageToken: undefined });
    await expect(read("")).resolves.toBeNull();
    await expect(read("undefined")).resolves.toBeNull();
  });

  test("it never logs", async () => {
    const { sale, read } = setup();
    await sale();
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    await read(ORDER_TOKEN);
    await read("Zz9_-Yy8Xx7Ww6Vv5Uu4Tt");
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  describe("ship state", () => {
    test.each<[string, Partial<Doc<"marketplaceSales">>, string]>([
      ["a BSC order that is paid", { platform: "bsc", status: "PAID" }, "preparing"],
      ["a BSC order marked SHIPPED", { platform: "bsc", status: "SHIPPED" }, "shipped"],
      ["a BSC order marked CANCELLED", { platform: "bsc", status: "CANCELLED" }, "cancelled"],
      ["an eBay order FULFILLED", { platform: "ebay", status: "FULFILLED" }, "shipped"],
      [
        "an eBay order partly refunded and fulfilled, with a shipment",
        { platform: "ebay", status: "PARTIALLY_REFUNDED_FULFILLED", shipments: [{ trackingNumber: "9400111899223197428490" }] },
        "shipped",
      ],
      [
        "a paid order with a reported shipment",
        { platform: "myslabs", status: "PAID", shipments: [{ trackingNumber: "1234567890" }] },
        "shipped",
      ],
    ])("%s reads %s", async (_name, over, expected) => {
      const { sale, read } = setup();
      await sale(over);
      const result = await read(ORDER_TOKEN);
      expect(result!.order!.shipState).toBe(expected);
    });
  });

  describe("tracking", () => {
    test("a stored carrier wins; the date and number are carried", async () => {
      const { sale, read } = setup();
      await sale({
        status: "SHIPPED",
        shipments: [{ trackingNumber: "1234567890", carrier: "fedex", shippedAt: NOW - HOUR }],
      });
      const order = (await read(ORDER_TOKEN))!.order!;
      expect(order.shippedAt).toBe(NOW - HOUR);
      expect(order.tracking).toEqual({ number: "1234567890", carrier: "fedex" });
    });

    test("no stored carrier: the carrier is guessed from the number, and never stored", async () => {
      const { t, sale, read } = setup();
      const id = await sale({ status: "SHIPPED", shipments: [{ trackingNumber: "9400111899223197428490" }] });
      const order = (await read(ORDER_TOKEN))!.order!;
      expect(order.tracking).toEqual({ number: "9400111899223197428490", carrier: "usps" });
      expect(order.shippedAt).toBeUndefined();
      const stored = await t.run(async (ctx) => ctx.db.get(id));
      expect(stored!.shipments![0].carrier).toBeUndefined();
    });

    test("a stored `other` carrier is never guessed over", async () => {
      const { sale, read } = setup();
      await sale({
        status: "SHIPPED",
        shipments: [{ trackingNumber: "1Z999AA10123456784", carrier: "other" }],
      });
      const order = (await read(ORDER_TOKEN))!.order!;
      expect(order.tracking).toEqual({ number: "1Z999AA10123456784" });
    });

    test("an unrecognised number carries the number and no carrier", async () => {
      const { sale, read } = setup();
      await sale({ status: "SHIPPED", shipments: [{ trackingNumber: "ABCDEFGH12" }] });
      const order = (await read(ORDER_TOKEN))!.order!;
      expect(order.tracking).toEqual({ number: "ABCDEFGH12" });
    });

    test("an order with no shipment has no tracking and no shippedAt keys", async () => {
      const { sale, read } = setup();
      await sale();
      const order = (await read(ORDER_TOKEN))!.order!;
      expect("tracking" in order).toBe(false);
      expect("shippedAt" in order).toBe(false);
    });
  });

  describe("an order on a label", () => {
    test("carries the label's status, purchase date and scans, never its token", async () => {
      const { sale, label, profile, read } = setup();
      const labelId = await label(SELLER);
      await sale({ labelPurchaseId: labelId });
      await profile(SELLER);

      const result = await read(ORDER_TOKEN);

      expect(Object.keys(result!).sort()).toEqual(["order", "purchasedAt", "scans", "seller", "status"]);
      expect(result!.status).toBe("in_transit");
      expect(result!.purchasedAt).toBe(NOW);
      expect(result!.scans).toEqual([
        { at: NOW - HOUR, message: "Destination MMP Processing", city: "TACOMA", state: "WA" },
      ]);
      const text = JSON.stringify(result);
      for (const secret of [LABEL_TOKEN, "98409", "98501", "Order Recipient Name", "9400order000000000000000"]) {
        expect(text).not.toContain(secret);
      }
    });

    test("a label of another owner is dropped: the order reads as having no label", async () => {
      const { sale, label, read } = setup();
      const foreign = await label(OTHER, { scanPageToken: "Fo3_-Lm5Nq7Rs9Tu1Vw2Xy" });
      await sale({ labelPurchaseId: foreign });

      const result = await read(ORDER_TOKEN);

      expect(result).not.toBeNull();
      expect(Object.keys(result!).sort()).toEqual(["order", "scans"]);
      expect(result!.scans).toEqual([]);
      expect(JSON.stringify(result)).not.toContain("Destination MMP");
    });

    test("a label that is gone reads as no label", async () => {
      const { t, sale, label, read } = setup();
      const labelId = await label(SELLER);
      await sale({ labelPurchaseId: labelId as Id<"labelPurchases"> });
      await t.run(async (ctx) => ctx.db.delete(labelId));

      const result = await read(ORDER_TOKEN);

      expect(Object.keys(result!).sort()).toEqual(["order", "scans"]);
    });

    test("the order page shows only its own order, not the label's other orders", async () => {
      const { sale, label, read } = setup();
      const labelId = await label(SELLER);
      await sale({ labelPurchaseId: labelId });
      await sale({
        labelPurchaseId: labelId,
        trackPageToken: "Ot3_-Lm5Nq7Rs9Tu1Vw2Xy",
        orderNo: "ORD-OTHER",
        orderId: "order-id-other",
        items: [item({ listed: { title: "Someone else's card" } })],
      });

      const result = await read(ORDER_TOKEN);

      expect(result!.order!.orderNo).toBe("ORD-77");
      expect(JSON.stringify(result)).not.toContain("Someone else's card");
    });
  });

  describe("eBay orders on one tracking number (NEO-903)", () => {
    const TRACK = "9400111899223197428490";
    const KEY = TRACK;
    const ebay = (extra: Partial<Doc<"marketplaceSales">>): Partial<Doc<"marketplaceSales">> => ({
      platform: "ebay",
      shipments: [{ trackingNumber: TRACK }],
      shipGroupKey: KEY,
      ...extra,
    });

    test("the page carries every member's lines and the other order numbers, never the key", async () => {
      const { sale, read } = setup();
      await sale(ebay({}));
      await sale(
        ebay({
          trackPageToken: "Ot3_-Lm5Nq7Rs9Tu1Vw2Xy",
          orderNo: "ORD-TWIN",
          orderId: "order-id-twin",
          orderDate: NOW - 4 * HOUR,
          items: [item({ listed: { title: "Twin order card" } })],
        }),
      );

      const result = await read(ORDER_TOKEN);

      expect(result!.order!.orderNo).toBe("ORD-77");
      expect(result!.order!.groupOrderNos).toEqual(["ORD-TWIN", "ORD-77"]);
      expect(result!.order!.lines).toHaveLength(2);
      expect(JSON.stringify(result!.order!.lines)).toContain("Twin order card");
      expect(JSON.stringify(result)).not.toContain("shipGroupKey");
      // The twin's own page shows the same lines and names this order.
      const twin = await read("Ot3_-Lm5Nq7Rs9Tu1Vw2Xy");
      expect(twin!.order!.orderNo).toBe("ORD-TWIN");
      // The same list, newest first, from either sticker (the heading reads like Sales).
      expect(twin!.order!.groupOrderNos).toEqual(["ORD-TWIN", "ORD-77"]);
      expect(twin!.order!.lines).toHaveLength(2);
    });

    test("orders 25 and 50 days after the first split: the pair reads the same from each sticker, the later one is alone", async () => {
      const { sale, read } = setup();
      const DAY = 24 * HOUR;
      await sale(ebay({ orderDate: NOW - 50 * DAY }));
      await sale(
        ebay({ trackPageToken: "Ot6_-Lm5Nq7Rs9Tu1Vw2Xy", orderNo: "ORD-MID", orderId: "order-id-mid", orderDate: NOW - 25 * DAY }),
      );
      await sale(
        ebay({ trackPageToken: "Ot7_-Lm5Nq7Rs9Tu1Vw2Xy", orderNo: "ORD-NEW", orderId: "order-id-new", orderDate: NOW }),
      );
      for (const token of [ORDER_TOKEN, "Ot6_-Lm5Nq7Rs9Tu1Vw2Xy"]) {
        expect((await read(token))!.order!.groupOrderNos).toEqual(["ORD-MID", "ORD-77"]);
      }
      expect((await read("Ot7_-Lm5Nq7Rs9Tu1Vw2Xy"))!.order!.groupOrderNos).toBeUndefined();
    });

    test("orders more than 30 days apart on one number are not combined", async () => {
      const { sale, read } = setup();
      await sale(ebay({}));
      await sale(
        ebay({
          trackPageToken: "Ot8_-Lm5Nq7Rs9Tu1Vw2Xy",
          orderNo: "ORD-OLD",
          orderId: "order-id-old",
          orderDate: NOW - 5 * HOUR - 31 * 24 * HOUR,
          items: [item({ listed: { title: "Last month's card" } })],
        }),
      );
      const result = await read(ORDER_TOKEN);
      expect(result!.order!.groupOrderNos).toBeUndefined();
      expect(result!.order!.lines).toHaveLength(1);
      expect(JSON.stringify(result)).not.toContain("Last month's card");
      expect((await read("Ot8_-Lm5Nq7Rs9Tu1Vw2Xy"))!.order!.groupOrderNos).toBeUndefined();
    });

    test("an order alone on its number has no groupOrderNos key", async () => {
      const { sale, read } = setup();
      await sale(ebay({}));
      expect(Object.keys((await read(ORDER_TOKEN))!.order!)).not.toContain("groupOrderNos");
    });

    test("another owner's order on the same number is never read in", async () => {
      const { sale, read } = setup();
      await sale(ebay({}));
      await sale(
        ebay({
          ownerId: OTHER,
          trackPageToken: "Ot4_-Lm5Nq7Rs9Tu1Vw2Xy",
          orderNo: "ORD-STRANGER",
          orderId: "order-id-stranger",
          items: [item({ listed: { title: "Stranger's card" } })],
        }),
      );

      const result = await read(ORDER_TOKEN);

      expect(result!.order!.groupOrderNos).toBeUndefined();
      expect(result!.order!.lines).toHaveLength(1);
      expect(JSON.stringify(result)).not.toContain("Stranger");
    });

    test("another marketplace's order on the same number is never folded in", async () => {
      const { sale, read } = setup();
      await sale(ebay({}));
      await sale({ platform: "bsc", shipGroupKey: KEY, orderNo: "ORD-BSC", orderId: "bsc-id", trackPageToken: "Ot5_-Lm5Nq7Rs9Tu1Vw2Xy" });
      expect((await read(ORDER_TOKEN))!.order!.groupOrderNos).toBeUndefined();
    });
  });

  test("the label's own token still answers the label shape, with no order key", async () => {
    const { sale, label, read } = setup();
    const labelId = await label(SELLER);
    await sale({ labelPurchaseId: labelId });

    const result = await read(LABEL_TOKEN);

    expect(Object.keys(result!).sort()).toEqual(["purchasedAt", "scans", "status"]);
    expect("order" in result!).toBe(false);
  });

  test("a token on both tables answers the label first", async () => {
    const { sale, label, read } = setup();
    await label(SELLER);
    await sale({ trackPageToken: LABEL_TOKEN });

    const result = await read(LABEL_TOKEN);

    expect("order" in result!).toBe(false);
  });
});
