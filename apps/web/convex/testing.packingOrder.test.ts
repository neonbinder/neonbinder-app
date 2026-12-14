/**
 * NEO-800 — the packing list spec's two seeds: the `label-packing` selector of
 * `testing.seedMyTestCredentials` (a label "Packing Fixture Buyer" with a buyer
 * link) and `testing.seedMyTestPackingOrder` (a SHIPPED BSC order naming cards
 * of the reference seed's 2024 Topps Chrome by number, exactly-one guarded,
 * plus optional described lines). Both fail closed without
 * `TESTING_RESET_SECRET`, write only the caller's rows and call out to nothing.
 * The chain the spec drives is pinned end to end: seed both, link the order to
 * the label as the seller does, read the buyer's packing list.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { TEST_SALE_ORDER_PREFIX } from "./lib/testSeedMarks";
import { SCAN_FIXTURE_LOGO_URL } from "./testing";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const USER_A = "user_packseed_aaaa";
const USER_B = "user_packseed_bbbb";

beforeEach(() => {
  vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
  vi.stubGlobal("fetch", (async (url: string | URL | Request) => {
    throw new Error(`the packing seeds must not fetch ${String(url)}`);
  }) as typeof fetch);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const sales = (t: ReturnType<typeof convexTest>, ownerId: string) =>
  t.run(async (ctx) =>
    ctx.db.query("marketplaceSales").withIndex("by_owner_date", (q) => q.eq("ownerId", ownerId)).collect(),
  );
const labels = (t: ReturnType<typeof convexTest>, userId: string) =>
  t.run(async (ctx) => ctx.db.query("labelPurchases").withIndex("by_user", (q) => q.eq("userId", userId)).collect());

describe("label-packing", () => {
  test("files one label for 'Packing Fixture Buyer' with a buyer link, no scans and no order, idempotently", async () => {
    const t = convexTest(schema, modules);
    const caller = t.withIdentity({ subject: USER_A });

    const result = await caller.action(api.testing.seedMyTestCredentials, { sites: ["label-packing"] });
    expect(result.seeded).toEqual([{ site: "label-packing", stored: true }]);
    const first = await labels(t, USER_A);
    expect(first).toHaveLength(1);
    expect(first[0].toAddress.name).toBe("Packing Fixture Buyer");
    expect(first[0].easypostShipmentId).toBe("shp_e2escanfixture0000000000000005");
    expect(first[0].scanPageToken).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(first[0].trackingStatus).toBe("pre_transit");
    expect(first[0].scans ?? []).toHaveLength(0);
    expect(await sales(t, USER_A)).toHaveLength(0);

    await caller.action(api.testing.seedMyTestCredentials, { sites: ["label-packing"] });
    const again = await labels(t, USER_A);
    expect(again).toHaveLength(1);
    expect(again[0]._id).toEqual(first[0]._id);
    expect(again[0].scanPageToken).toBe(first[0].scanPageToken);
  });

  test("rides beside the other scan selectors without filing their rows, and they file none of it", async () => {
    const t = convexTest(schema, modules);
    const caller = t.withIdentity({ subject: USER_A });

    await caller.action(api.testing.seedMyTestCredentials, { sites: ["label-scans-empty"] });
    expect((await labels(t, USER_A)).map((l) => l.toAddress.name)).toEqual(["Scan Fixture Empty Buyer"]);

    await caller.action(api.testing.seedMyTestCredentials, { sites: ["label-scans-empty", "label-packing"] });
    expect((await labels(t, USER_A)).map((l) => l.toAddress.name).sort()).toEqual([
      "Packing Fixture Buyer",
      "Scan Fixture Empty Buyer",
    ]);
  });

  test("is another user's own: the other account's seed files its own row", async () => {
    const t = convexTest(schema, modules);
    await t.withIdentity({ subject: USER_A }).action(api.testing.seedMyTestCredentials, { sites: ["label-packing"] });
    await t.withIdentity({ subject: USER_B }).action(api.testing.seedMyTestCredentials, { sites: ["label-packing"] });
    expect(await labels(t, USER_A)).toHaveLength(1);
    expect(await labels(t, USER_B)).toHaveLength(1);
  });
});

const profiles = (t: ReturnType<typeof convexTest>, userId: string) =>
  t.run(async (ctx) => ctx.db.query("publicProfiles").withIndex("by_user", (q) => q.eq("userId", userId)).collect());

describe("the scan fixture's shop logo (NEO-810)", () => {
  test("label-logo files the profile with the fixed data:image/png, and no label row", async () => {
    const t = convexTest(schema, modules);
    const caller = t.withIdentity({ subject: USER_A });
    const result = await caller.action(api.testing.seedMyTestCredentials, { sites: ["label-logo"] });
    expect(result.seeded).toEqual([{ site: "label-logo", stored: true }]);
    const [profile] = await profiles(t, USER_A);
    expect(profile.displayName).toBe("Dugout Card Shop");
    expect(profile.photoUrl).toBe(SCAN_FIXTURE_LOGO_URL);
    expect(profile.photoUrl).toMatch(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/);
    expect(profile.photoUrl!.length).toBeLessThan(300);
    expect(await labels(t, USER_A)).toHaveLength(0);
  });

  test("every other option sets the photo explicitly: label-scans and label-packing clear a logo the profile carries", async () => {
    for (const selector of ["label-scans", "label-packing", "label-scans-empty", "label-scans-problem"]) {
      const t = convexTest(schema, modules);
      const caller = t.withIdentity({ subject: USER_A });
      await caller.action(api.testing.seedMyTestCredentials, { sites: ["label-logo"] });
      expect((await profiles(t, USER_A))[0].photoUrl).toBe(SCAN_FIXTURE_LOGO_URL);
      await caller.action(api.testing.seedMyTestCredentials, { sites: [selector] });
      const after = await profiles(t, USER_A);
      expect(after).toHaveLength(1);
      expect(after[0].photoUrl).toBeUndefined();
    }
  });

  test("every option clears a QR logo a previous run left on the profile", async () => {
    for (const selector of ["label-logo", "label-scans", "label-packing"]) {
      const t = convexTest(schema, modules);
      const caller = t.withIdentity({ subject: USER_A });
      await caller.action(api.testing.seedMyTestCredentials, { sites: ["label-scans"] });
      await t.run(async (ctx) => {
        const [row] = await ctx.db.query("publicProfiles").withIndex("by_user", (q) => q.eq("userId", USER_A)).collect();
        await ctx.db.patch(row._id, { qrLogoUrl: "https://blob.test/leftover-qr.png" });
      });
      await caller.action(api.testing.seedMyTestCredentials, { sites: [selector] });
      const after = await profiles(t, USER_A);
      expect(after).toHaveLength(1);
      expect(after[0].qrLogoUrl).toBeUndefined();
    }
  });

  test("a fresh profile from label-scans carries no photo, and label-logo after it sets one on the same row", async () => {
    const t = convexTest(schema, modules);
    const caller = t.withIdentity({ subject: USER_A });
    await caller.action(api.testing.seedMyTestCredentials, { sites: ["label-packing"] });
    const [fresh] = await profiles(t, USER_A);
    expect(fresh.photoUrl).toBeUndefined();
    await caller.action(api.testing.seedMyTestCredentials, { sites: ["label-logo"] });
    const [after] = await profiles(t, USER_A);
    expect(after._id).toBe(fresh._id);
    expect(after.photoUrl).toBe(SCAN_FIXTURE_LOGO_URL);
  });

  test("is another user's own, and fails closed without the enabling flag", async () => {
    const t = convexTest(schema, modules);
    await t.withIdentity({ subject: USER_A }).action(api.testing.seedMyTestCredentials, { sites: ["label-logo"] });
    await t.withIdentity({ subject: USER_B }).action(api.testing.seedMyTestCredentials, { sites: ["label-scans"] });
    expect((await profiles(t, USER_A))[0].photoUrl).toBe(SCAN_FIXTURE_LOGO_URL);
    expect((await profiles(t, USER_B))[0].photoUrl).toBeUndefined();
    vi.stubEnv("TESTING_RESET_SECRET", "");
    await expect(t.withIdentity({ subject: USER_A }).action(api.testing.seedMyTestCredentials, { sites: ["label-logo"] })).rejects.toThrow();
  });
});

describe("seedMyTestPackingOrder", () => {
  test("NEO-810: mints the order's own buyer-page token on the direct insert, and takes one optional shipment", async () => {
    const t = convexTest(schema, modules);
    await seedCollectionCatalog(t);
    const caller = t.withIdentity({ subject: USER_A });
    const out = await caller.mutation(api.testing.seedMyTestPackingOrder, {
      orderNo: "PK-SHIP",
      cards: [{ cardNumber: "2", quantity: 1 }],
      shipment: { trackingNumber: "1Z999AA10123456784", shippedAt: 1_800_000_000_000 },
    });
    await caller.mutation(api.testing.seedMyTestPackingOrder, { orderNo: "PK-PLAIN", cards: [{ cardNumber: "2", quantity: 1 }] });
    const rows = await sales(t, USER_A);
    const shipped = rows.find((r) => r._id === out.saleId)!;
    const plain = rows.find((r) => r._id !== out.saleId)!;
    expect(shipped.shipments).toEqual([{ trackingNumber: "1Z999AA10123456784", shippedAt: 1_800_000_000_000 }]);
    expect(shipped.trackPageToken).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(plain.shipments).toBeUndefined();
    expect(plain.trackPageToken).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(plain.trackPageToken).not.toBe(shipped.trackPageToken);
    // A repeat of the orderNo changes nothing and never rewrites the token.
    await caller.mutation(api.testing.seedMyTestPackingOrder, { orderNo: "PK-SHIP", cards: [{ cardNumber: "2", quantity: 1 }] });
    expect((await sales(t, USER_A)).find((r) => r._id === out.saleId)!.trackPageToken).toBe(shipped.trackPageToken);
  });

  test("NEO-810: a shipment whose number is not 8-40 letters and digits is refused, writing nothing", async () => {
    const t = convexTest(schema, modules);
    await seedCollectionCatalog(t);
    await expect(
      t.withIdentity({ subject: USER_A }).mutation(api.testing.seedMyTestPackingOrder, {
        orderNo: "PK-BAD",
        cards: [{ cardNumber: "2", quantity: 1 }],
        shipment: { trackingNumber: "short" },
      }),
    ).rejects.toThrow(/8-40 letters and digits/);
    expect(await sales(t, USER_A)).toHaveLength(0);
  });

  test("fails closed without the enabling flag, and for an anonymous caller, writing nothing", async () => {
    const t = convexTest(schema, modules);
    await seedCollectionCatalog(t);
    await expect(
      t.mutation(api.testing.seedMyTestPackingOrder, { orderNo: "PK1", cards: [{ cardNumber: "2", quantity: 1 }] }),
    ).rejects.toThrow(/Not authenticated/);
    vi.stubEnv("TESTING_RESET_SECRET", "");
    await expect(
      t
        .withIdentity({ subject: USER_A })
        .mutation(api.testing.seedMyTestPackingOrder, { orderNo: "PK1", cards: [{ cardNumber: "2", quantity: 1 }] }),
    ).rejects.toThrow(/not enabled on this deployment/);
    expect(await sales(t, USER_A)).toHaveLength(0);
  });

  test("writes a SHIPPED, applied order of Base and Insert cards by number, plus described lines", async () => {
    const t = convexTest(schema, modules);
    const fx = await seedCollectionCatalog(t);
    const caller = t.withIdentity({ subject: USER_A });

    const out = await caller.mutation(api.testing.seedMyTestPackingOrder, {
      orderNo: "PK1",
      cards: [
        { cardNumber: "2", quantity: 2 },
        { cardNumber: "FS-1", quantity: 1, insert: "Future Stars" },
      ],
      listedLines: [{ cardNumber: "208", players: "Described Player" }, { players: "No Number" }],
    });

    expect(out.lines).toBe(4);
    const [sale] = await sales(t, USER_A);
    expect(sale._id).toBe(out.saleId);
    expect(sale).toMatchObject({
      platform: "bsc",
      orderId: `${TEST_SALE_ORDER_PREFIX}PK1`,
      orderNo: "PK1",
      status: "SHIPPED",
    });
    expect(sale.labelPurchaseId).toBeUndefined();
    expect(sale.pullOpen).toBeUndefined();
    expect(sale.items.map((i) => [i.cardId ?? null, i.quantity, i.applied])).toEqual([
      [fx.strawberry2, 2, true],
      [fx.futureStar, 1, true],
      [null, 1, false],
      [null, 1, false],
    ]);
    expect(sale.items[2].listed).toEqual({
      year: "2024",
      setName: "2024 Topps Chrome",
      players: "Described Player",
      cardNo: "208",
      variant: "Base",
    });
    expect(sale.items[3].listed).toEqual({
      year: "2024",
      setName: "2024 Topps Chrome",
      players: "No Number",
      variant: "Base",
    });
  });

  test("a repeat of the same orderNo changes nothing; another user's seed is their own", async () => {
    const t = convexTest(schema, modules);
    await seedCollectionCatalog(t);
    const args = { orderNo: "PK1", cards: [{ cardNumber: "2", quantity: 1 }] };

    const first = await t.withIdentity({ subject: USER_A }).mutation(api.testing.seedMyTestPackingOrder, args);
    const again = await t.withIdentity({ subject: USER_A }).mutation(api.testing.seedMyTestPackingOrder, {
      orderNo: "PK1",
      cards: [{ cardNumber: "2", quantity: 5 }],
    });
    expect(again).toEqual(first);
    expect(await sales(t, USER_A)).toHaveLength(1);
    expect((await sales(t, USER_A))[0].items[0].quantity).toBe(1);

    await t.withIdentity({ subject: USER_B }).mutation(api.testing.seedMyTestPackingOrder, args);
    expect(await sales(t, USER_B)).toHaveLength(1);
    expect(await sales(t, USER_A)).toHaveLength(1);
  });

  test("refuses, writing nothing, a card number that is not exactly one on the Base, an unknown insert and a bad quantity", async () => {
    const t = convexTest(schema, modules);
    await seedCollectionCatalog(t);
    const caller = t.withIdentity({ subject: USER_A });
    const seed = (cards: Array<{ cardNumber: string; quantity: number; insert?: string }>) =>
      caller.mutation(api.testing.seedMyTestPackingOrder, { orderNo: "PK1", cards });

    // "1" is on the Base twice (Gooden and his Sliding variation): not exactly one.
    await expect(seed([{ cardNumber: "1", quantity: 1 }])).rejects.toThrow(/Expected one card #1 on Base, found 2/);
    await expect(seed([{ cardNumber: "999", quantity: 1 }])).rejects.toThrow(/found 0/);
    await expect(seed([{ cardNumber: "FS-1", quantity: 1, insert: "No Such Insert" }])).rejects.toThrow(
      /Expected one No Such Insert row/,
    );
    await expect(seed([{ cardNumber: "2", quantity: 0 }])).rejects.toThrow(/quantity must be 1-10/);
    await expect(
      caller.mutation(api.testing.seedMyTestPackingOrder, { orderNo: "bad order", cards: [{ cardNumber: "2", quantity: 1 }] }),
    ).rejects.toThrow(/one token/);
    await expect(caller.mutation(api.testing.seedMyTestPackingOrder, { orderNo: "PK1" })).rejects.toThrow(/at least one line/);
    expect(await sales(t, USER_A)).toHaveLength(0);
  });

  test("refuses when the seed's set is not exactly one", async () => {
    const t = convexTest(schema, modules);
    const caller = t.withIdentity({ subject: USER_A });
    // No catalog at all.
    await expect(
      caller.mutation(api.testing.seedMyTestPackingOrder, { orderNo: "PK1", cards: [{ cardNumber: "2", quantity: 1 }] }),
    ).rejects.toThrow(/Expected exactly one 2024 Topps Chrome, found 0/);
  });

  describe("heldCards (NEO-816): a card the caller holds, wherever it sits", () => {
    const hold = async (t: ReturnType<typeof convexTest>, subject: string, cardId: Id<"cardChecklist">) => {
      const me = t.withIdentity({ subject });
      await me.mutation(api.collectionContainers.ensureSystem, {});
      await me.mutation(api.collection.addLineItem, { cardId, details: { quantity: 1 } });
    };

    test("writes one applied line per held card: a parallel, after the number-keyed cards and before the described ones", async () => {
      const t = convexTest(schema, modules);
      const fx = await seedCollectionCatalog(t);
      await hold(t, USER_A, fx.gold1);
      await hold(t, USER_A, fx.gooden1Sliding);
      const caller = t.withIdentity({ subject: USER_A });

      const out = await caller.mutation(api.testing.seedMyTestPackingOrder, {
        orderNo: "PK1",
        cards: [{ cardNumber: "2", quantity: 1 }],
        heldCards: [
          { cardId: fx.gold1, quantity: 2 },
          { cardId: fx.gooden1Sliding, quantity: 1 },
        ],
        listedLines: [{ players: "Described Player" }],
      });

      expect(out.lines).toBe(4);
      const [sale] = await sales(t, USER_A);
      expect(sale).toMatchObject({ status: "SHIPPED", orderNo: "PK1" });
      expect(sale.items.map((i) => [i.cardId ?? null, i.quantity, i.applied, i.platformCardId])).toEqual([
        [fx.strawberry2, 1, true, "nb-test-packing-card-1"],
        [fx.gold1, 2, true, "nb-test-packing-held-1"],
        [fx.gooden1Sliding, 1, true, "nb-test-packing-held-2"],
        [null, 1, false, "nb-test-packing-listed-1"],
      ]);
      expect(sale.items[1].from).toBeUndefined();
    });

    test("an order of held cards alone reads nothing of the reference seed's set", async () => {
      const t = convexTest(schema, modules);
      const fx = await seedCollectionCatalog(t);
      await hold(t, USER_A, fx.gold1);
      // Take the reference set away: the held path never looks for it.
      await t.run(async (ctx) => {
        await ctx.db.patch(fx.setId, { value: "Hand Made" });
      });
      const out = await t
        .withIdentity({ subject: USER_A })
        .mutation(api.testing.seedMyTestPackingOrder, { orderNo: "PK1", heldCards: [{ cardId: fx.gold1, quantity: 1 }] });
      expect(out.lines).toBe(1);
      expect((await sales(t, USER_A))[0].items[0].cardId).toBe(fx.gold1);
    });

    test("refuses, writing nothing, a card only another user holds, an unheld card and a malformed id", async () => {
      const t = convexTest(schema, modules);
      const fx = await seedCollectionCatalog(t);
      await hold(t, USER_B, fx.gold1);
      const caller = t.withIdentity({ subject: USER_A });
      const seed = (heldCards: Array<{ cardId: string; quantity: number }>) =>
        caller.mutation(api.testing.seedMyTestPackingOrder, { orderNo: "PK1", heldCards });

      await expect(seed([{ cardId: fx.gold1, quantity: 1 }])).rejects.toThrow(/not a card the caller holds/);
      await expect(seed([{ cardId: fx.strawberry2, quantity: 1 }])).rejects.toThrow(/not a card the caller holds/);
      await expect(seed([{ cardId: "not-an-id", quantity: 1 }])).rejects.toThrow(/not a card the caller holds/);
      await hold(t, USER_A, fx.gold1);
      await expect(seed([{ cardId: fx.gold1, quantity: 0 }])).rejects.toThrow(/quantity must be 1-10/);
      expect(await sales(t, USER_A)).toHaveLength(0);
      expect(await sales(t, USER_B)).toHaveLength(0);
    });

    test("a repeat of the same orderNo changes nothing, held cards included", async () => {
      const t = convexTest(schema, modules);
      const fx = await seedCollectionCatalog(t);
      await hold(t, USER_A, fx.gold1);
      const caller = t.withIdentity({ subject: USER_A });
      const first = await caller.mutation(api.testing.seedMyTestPackingOrder, {
        orderNo: "PK1",
        heldCards: [{ cardId: fx.gold1, quantity: 1 }],
      });
      const again = await caller.mutation(api.testing.seedMyTestPackingOrder, {
        orderNo: "PK1",
        heldCards: [{ cardId: fx.gold1, quantity: 5 }],
      });
      expect(again).toEqual(first);
      expect((await sales(t, USER_A))[0].items[0].quantity).toBe(1);
    });

    test("the number-keyed path is unchanged when no held card is given", async () => {
      const t = convexTest(schema, modules);
      const fx = await seedCollectionCatalog(t);
      const out = await t.withIdentity({ subject: USER_A }).mutation(api.testing.seedMyTestPackingOrder, {
        orderNo: "PK1",
        cards: [{ cardNumber: "FS-1", quantity: 1, insert: "Future Stars" }],
      });
      expect(out.lines).toBe(1);
      expect((await sales(t, USER_A))[0].items.map((i) => i.cardId)).toEqual([fx.futureStar]);
    });
  });

  test("the chain the spec drives: seed both, link as the seller, read the buyer's list", async () => {
    const t = convexTest(schema, modules);
    await seedCollectionCatalog(t);
    const caller = t.withIdentity({ subject: USER_A });
    await caller.action(api.testing.seedMyTestCredentials, { sites: ["label-packing"] });
    const { saleId } = await caller.mutation(api.testing.seedMyTestPackingOrder, {
      orderNo: "PK1",
      cards: [{ cardNumber: "2", quantity: 3 }],
      listedLines: [{ cardNumber: "208", players: "Described Player" }],
    });
    const [label] = await labels(t, USER_A);

    // The picker offers the shipped order, free.
    const offered = await caller.query(api.shipping.recentOrdersForLabels, { purchaseId: label._id });
    expect(offered.map((o) => [o.saleId, o.orderNo, o.onLabel])).toEqual([[saleId, "PK1", null]]);

    await caller.mutation(api.shipping.setLabelOrders, { purchaseId: label._id, saleIds: [saleId] });

    // A stranger with the link and the order number reads the cards.
    const list = await t.query(api.publicTracking.packingList, { token: label.scanPageToken!, order: "pk1" });
    expect(list?.orderNo).toBe("PK1");
    expect(list?.lines).toHaveLength(2);
    expect(list?.lines[0]).toMatchObject({ quantity: 3, card: { cardNumber: "2", season: "2024", setName: "Topps Chrome" } });
    expect(list?.lines[1]).toEqual({
      quantity: 1,
      listed: { year: "2024", setName: "2024 Topps Chrome", players: "Described Player", cardNo: "208", variant: "Base" },
    });
  });
});
