/**
 * NEO-800 — `publicTracking.packingList`, the buyer's one anonymous read of the
 * cards in an order linked to their label. Pins what a holder of the token AND
 * an order number can learn (an allowlist, key by key and value by value), that
 * every miss is the same `null` with nothing logged, and the line rules ported
 * from the Pick List's `toSaleLines`: NB's card unless the line is unmatched,
 * has no card or its card is gone, then the sale's own words.
 */
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { MAX_PACKING_LINES } from "./publicTracking";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const SELLER = "user_packing_seller_c4d1";
const OTHER = "user_packing_other_9e2b";
const TOKEN = "Pk3_-Lm5Nq7Rs9Tu1Vw2Xy";
const OTHER_TOKEN = "Zy3_-Lm5Nq7Rs9Tu1Vw2Pk";
const NOW = 1_700_000_000_000;

type SaleItem = Doc<"marketplaceSales">["items"][number];

afterEach(() => {
  vi.restoreAllMocks();
});

async function setup() {
  const t = convexTest(schema, modules);
  const fx = await seedCollectionCatalog(t);

  const label = (userId: string, scanPageToken: string, shipment: string) =>
    t.run(async (ctx) =>
      ctx.db.insert("labelPurchases", {
        userId,
        easypostShipmentId: shipment,
        trackingCode: "9400pack000000000000000",
        costCents: 78,
        weightOz: 1,
        toAddress: {
          name: "Packing Recipient Name",
          line1: "9 Packing Way",
          city: "Olympia",
          state: "WA",
          postalCode: "98501",
          country: "US",
        },
        labelUrl: "https://easypost-files.invalid/pack.png",
        purchasedAt: NOW,
        scanPageToken,
      }),
    );
  const labelId = await label(SELLER, TOKEN, "shp_pack_1");
  const otherLabelId = await label(SELLER, OTHER_TOKEN, "shp_pack_2");

  const sale = (
    orderNo: string,
    items: SaleItem[],
    extra: Partial<Doc<"marketplaceSales">> = {},
  ) =>
    t.run(async (ctx) =>
      ctx.db.insert("marketplaceSales", {
        ownerId: SELLER,
        platform: "bsc",
        orderId: `order-id-secret-${orderNo}`,
        orderNo,
        orderDate: NOW,
        status: "SHIPPED",
        totals: { subtotalCents: 7777, totalCents: 8888 },
        items,
        firstSeenAt: NOW,
        lastUpdated: NOW,
        labelPurchaseId: labelId,
        ...extra,
      }),
    );
  const applied = (over: Partial<SaleItem> = {}): SaleItem => ({
    platformCardId: "bsc-platform-card-secret",
    cardId: fx.gooden1,
    condition: "near_mint",
    quantity: 2,
    priceCents: 4321,
    sellerSku: "NB1-sku-secret",
    applied: true,
    appliedAt: 1,
    ...over,
  });
  const packing = (order: string, token = TOKEN) =>
    t.query(api.publicTracking.packingList, { token, order });
  /** A card id that parses but whose row is gone. */
  const goneCard = () =>
    t.run(async (ctx) => {
      const { _id, _creationTime, ...rest } = (await ctx.db.get(fx.gooden1))!;
      const id = await ctx.db.insert("cardChecklist", rest);
      await ctx.db.delete(id);
      return id;
    });
  return { t, fx, labelId, otherLabelId, sale, applied, packing, goneCard };
}

describe("publicTracking.packingList", () => {
  test("a card line is NB's own card data and nothing else", async () => {
    const { sale, applied, packing } = await setup();
    await sale("1234", [applied()]);

    const result = await packing("1234");

    expect(result).not.toBeNull();
    expect(Object.keys(result!).sort()).toEqual(["lines", "more", "orderNo"]);
    expect(result!.orderNo).toBe("1234");
    expect(result!.more).toBe(0);
    expect(result!.lines).toEqual([
      {
        quantity: 2,
        card: {
          season: "2024",
          setName: "Topps Chrome",
          cardNumber: "1",
          players: [{ name: "Dwight Gooden", nameOnCard: "Doc Gooden" }],
          cardName: "Doc Gooden",
          variant: { level: "variantType", kind: "base", name: "Base", insertName: null },
        },
      },
    ]);
    expect(Object.keys(result!.lines[0]).sort()).toEqual(["card", "quantity"]);
    expect(Object.keys(result!.lines[0].card!).sort()).toEqual([
      "cardName",
      "cardNumber",
      "players",
      "season",
      "setName",
      "variant",
    ]);
  });

  test("an insert's variant carries its own words, level and the type's kind; insertName is the insert row above (itself on an insert)", async () => {
    const { fx, sale, applied, packing } = await setup();
    await sale("INS-1", [applied({ cardId: fx.futureStar })]);

    const result = await packing("INS-1");

    expect(result!.lines[0].card!.cardNumber).toBe("FS-1");
    expect(result!.lines[0].card!.variant).toEqual({
      level: "insert",
      kind: "insert",
      name: "Future Stars",
      insertName: "Future Stars",
    });
  });

  test("NEO-816: a typed Display Name rides the variant words; a row with none carries no key", async () => {
    const { t, fx, sale, applied, packing } = await setup();
    await t.run((ctx) => ctx.db.patch(fx.futureStarsId, { metadata: { displayName: "Stars" } }));
    await sale("DN-1", [applied({ cardId: fx.futureStar }), applied({ cardId: fx.gooden1 })]);

    const result = await packing("DN-1");

    const [insert, base] = result!.lines.map((l) => l.card!.variant);
    expect(insert).toEqual({
      level: "insert",
      kind: "insert",
      name: "Future Stars",
      insertName: "Future Stars",
      displayName: "Stars",
    });
    expect(Object.keys(base).sort()).toEqual(["insertName", "kind", "level", "name"]);
  });

  test("NEO-816: a parallel under an insert carries the insert's Display Name when one was typed, else no key", async () => {
    const { t, fx, sale, applied, packing } = await setup();
    // A sub-parallel: a parallel row under Future Stars, with a card on it.
    const subCard = await t.run(async (ctx) => {
      const parallelId = await ctx.db.insert("selectorOptions", {
        level: "parallel",
        value: "Gold",
        platformData: {},
        platformLabels: {},
        isCustom: false,
        children: [],
        parentId: fx.futureStarsId,
        lastUpdated: NOW,
      } as never);
      const { _id, _creationTime, ...rest } = (await ctx.db.get(fx.futureStar))!;
      return ctx.db.insert("cardChecklist", { ...rest, selectorOptionId: parallelId });
    });
    await t.run((ctx) => ctx.db.patch(fx.futureStarsId, { metadata: { displayName: "Stars" } }));
    await sale("SUB-1", [applied({ cardId: subCard })]);

    const typed = (await packing("SUB-1"))!.lines[0].card!.variant;

    expect(typed).toMatchObject({ level: "parallel", name: "Gold", insertName: "Future Stars", insertDisplayName: "Stars" });
    expect(typed).not.toHaveProperty("displayName");

    await t.run((ctx) => ctx.db.patch(fx.futureStarsId, { metadata: {} }));
    const untyped = (await packing("SUB-1"))!.lines[0].card!.variant;
    expect(untyped).toMatchObject({ level: "parallel", insertName: "Future Stars" });
    expect(untyped).not.toHaveProperty("insertDisplayName");
  });

  test("no id, marketplace value, owner, status, price or marketplace residue reaches the answer", async () => {
    const { fx, labelId, sale, applied, packing } = await setup();
    const saleId = await sale("1234", [applied(), { ...applied(), cardId: undefined, applied: false, problem: "unmatched" }]);

    const text = JSON.stringify(await packing("1234"));

    for (const secret of [
      saleId as string,
      labelId as string,
      fx.gooden1 as string,
      fx.setId as string,
      fx.baseId as string,
      fx.goodenId as string,
      fx.metsId as string,
      SELLER,
      TOKEN,
      "order-id-secret",
      "bsc-platform-card-secret",
      "NB1-sku-secret",
      "SHIPPED",
      "bsc-ref-1",
      "bsc-slug",
      "SKU-1",
      "BSC Team",
      "Pending Team",
      "Pending Player",
      "platform-attr",
      "Packing Recipient Name",
      "9 Packing Way",
      "98501",
      "9400pack",
      "shp_pack_1",
      "easypost-files",
      "4321",
      "7777",
      "8888",
      "near_mint",
    ]) {
      expect(text, secret).not.toContain(secret);
    }
    for (const key of [
      "_id",
      "orderId",
      "platform",
      "ownerId",
      "status",
      "priceCents",
      "condition",
      "totals",
      "serialNumber",
      "teams",
      "features",
      "printRun",
      "listingTitle",
      "from",
      "applied",
    ]) {
      expect(text, key).not.toContain(`"${key}"`);
    }
  });

  test("the order number matches trimmed, without a leading #, whatever the case", async () => {
    const { sale, applied, packing } = await setup();
    await sale("Bsc-9z", [applied()]);

    for (const typed of ["Bsc-9z", "bsc-9Z", " #BSC-9Z ", "#bsc-9z"]) {
      const result = await packing(typed);
      expect(result?.orderNo, typed).toBe("Bsc-9z");
    }
  });

  test("every miss is the same null: bad token, unknown token, bad order, order not on this label, another owner's order", async () => {
    const { sale, applied, packing, otherLabelId } = await setup();
    await sale("1234", [applied()]);
    // The same number on an order that is on no label, one on the seller's other
    // label, and one of ANOTHER owner's that a bad write linked to this label.
    await sale("NOLABEL", [applied()], { labelPurchaseId: undefined });
    await sale("ELSEWHERE", [applied()], { labelPurchaseId: otherLabelId });
    await sale("THEIRS", [applied()], { ownerId: OTHER });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const misses = [
      await packing("1234", ""),
      await packing("1234", "short"),
      await packing("1234", "Qq3_-Lm5Nq7Rs9Tu1Vw2Xy"),
      await packing("1234", `${TOKEN}x`),
      await packing(""),
      await packing("   "),
      await packing("#"),
      await packing("9".repeat(65)),
      await packing("9999"),
      await packing("NOLABEL"),
      await packing("ELSEWHERE"),
      await packing("THEIRS"),
    ];

    for (const miss of misses) expect(miss).toBeNull();
    expect(log).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    // The order the token's label does hold still reads.
    expect(await packing("1234")).not.toBeNull();
    // ...and the other label's order is reachable only through ITS token.
    expect((await packing("ELSEWHERE", OTHER_TOKEN))?.orderNo).toBe("ELSEWHERE");
  });

  test("linked orders that share a number return the lines of both", async () => {
    const { fx, sale, applied, packing } = await setup();
    await sale("1234", [applied({ quantity: 1 })]);
    await sale("1234", [applied({ cardId: fx.strawberry2, quantity: 3 })], { platform: "ebay", orderId: "other-platform" });

    const result = await packing("1234");

    expect(result!.lines.map((l) => [l.card?.cardNumber, l.quantity])).toEqual([
      ["1", 1],
      ["2", 3],
    ]);
  });

  test("a line NB has no card for carries the sale's own words, without the sport fields", async () => {
    const { fx, sale, applied, packing, goneCard } = await setup();
    const listed = {
      sport: "Baseball",
      sportId: fx.sportId,
      year: "2024",
      setName: "Topps",
      players: "Dwight Gooden",
      cardNo: "99",
      variant: "Base",
      variantName: "Sliding",
      title: "2024 Topps Dwight Gooden",
    };
    await sale("1234", [
      // Unmatched (not applied), and its card id is not carried.
      { platformCardId: "x", cardId: fx.gooden1, condition: "near_mint", quantity: 1, priceCents: 5, applied: false, problem: "unmatched", listed },
      // Applied but with no card id.
      applied({ cardId: undefined, listed: { players: "No Card Id" } }),
      // Applied with a card id whose card row is gone.
      applied({ cardId: await goneCard(), listed: { setName: "Gone Card Set" } }),
      // Neither a card nor words.
      { platformCardId: "y", condition: "near_mint", quantity: 4, priceCents: 5, applied: false, problem: "unmatched" },
    ]);

    const result = await packing("1234");

    expect(result!.lines).toEqual([
      {
        quantity: 1,
        listed: {
          year: "2024",
          setName: "Topps",
          players: "Dwight Gooden",
          cardNo: "99",
          variant: "Base",
          variantName: "Sliding",
          title: "2024 Topps Dwight Gooden",
        },
      },
      { quantity: 2, listed: { players: "No Card Id" } },
      { quantity: 2, listed: { setName: "Gone Card Set" } },
      { quantity: 4 },
    ]);
    const text = JSON.stringify(result);
    expect(text).not.toContain(fx.sportId as string);
    expect(text).not.toContain('"sport"');
    expect(text).not.toContain('"sportId"');
  });

  test("a card with no set above it reads as a card that is gone", async () => {
    const { t, fx, sale, applied, packing } = await setup();
    // Orphan the Base row: its set no longer resolves.
    await t.run(async (ctx) => ctx.db.delete(fx.setId));
    await sale("1234", [applied({ listed: { setName: "Fallback Set" } })]);

    const result = await packing("1234");

    expect(result!.lines).toEqual([{ quantity: 2, listed: { setName: "Fallback Set" } }]);
  });

  test("the photo is the front of the copy sold (else its back), the owner's only", async () => {
    const { t, fx, sale, applied, packing } = await setup();
    const copyOf = (ownerId: string) =>
      t.run(async (ctx) => {
        const box = await ctx.db.insert("collectionContainers", { ownerId, kind: "box", name: "B", lastUpdated: 0 });
        return ctx.db.insert("collectionCopies", {
          ownerId, cardId: fx.gooden1, variantId: fx.baseId, setId: fx.setId, homeId: box,
          quantity: 1, condition: "Near Mint", hasPhotos: true, lastUpdated: 0,
        });
      });
    const photo = (ownerId: string, copyId: Id<"collectionCopies">, side: "front" | "back", token: string) =>
      t.run(async (ctx) =>
        ctx.db.insert("collectionCopyPhotos", {
          ownerId, copyId, side, token, contentType: "image/jpeg", imageBytes: 1, thumbBytes: 1, status: "live", since: 0,
        }),
      );
    const frontCopy = await copyOf(SELLER);
    await photo(SELLER, frontCopy, "back", "b".repeat(32));
    await photo(SELLER, frontCopy, "front", "f".repeat(32));
    const backOnlyCopy = await copyOf(SELLER);
    await photo(SELLER, backOnlyCopy, "back", "c".repeat(32));
    const bareCopy = await copyOf(SELLER);
    // A copy whose only photo is another owner's shows none.
    const foreignCopy = await copyOf(SELLER);
    await photo(OTHER, foreignCopy, "front", "d".repeat(32));
    const box = await t.run(async (ctx) => (await ctx.db.get(frontCopy))!.homeId);
    const fromOf = (copyId: Id<"collectionCopies">) => [{ homeId: box, copyId, quantity: 1 }];
    await sale("1234", [
      applied({ from: fromOf(frontCopy) }),
      applied({ from: fromOf(backOnlyCopy) }),
      applied({ from: fromOf(bareCopy) }),
      applied({ from: fromOf(foreignCopy) }),
      applied(),
    ]);

    const result = await packing("1234");

    expect(result!.lines[0].photo?.thumbUrl).toMatch(/\/copy-photo\/f{32}\/thumb$/);
    expect(result!.lines[0].photo?.imageUrl).toMatch(/\/copy-photo\/f{32}\/image$/);
    expect(Object.keys(result!.lines[0].photo!).sort()).toEqual(["imageUrl", "thumbUrl"]);
    expect(result!.lines[1].photo?.thumbUrl).toMatch(/\/copy-photo\/c{32}\/thumb$/);
    expect(result!.lines[2].photo).toBeUndefined();
    expect(result!.lines[3].photo).toBeUndefined();
    expect(result!.lines[4].photo).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain("d".repeat(32));
  });

  test("a listed line never carries a photo, even when the item names a copy", async () => {
    const { t, fx, sale, packing } = await setup();
    const copy = await t.run(async (ctx) => {
      const box = await ctx.db.insert("collectionContainers", { ownerId: SELLER, kind: "box", name: "B", lastUpdated: 0 });
      const id = await ctx.db.insert("collectionCopies", {
        ownerId: SELLER, cardId: fx.gooden1, variantId: fx.baseId, setId: fx.setId, homeId: box,
        quantity: 1, condition: "Near Mint", hasPhotos: true, lastUpdated: 0,
      });
      await ctx.db.insert("collectionCopyPhotos", {
        ownerId: SELLER, copyId: id, side: "front", token: "e".repeat(32), contentType: "image/jpeg",
        imageBytes: 1, thumbBytes: 1, status: "live", since: 0,
      });
      return { id, box };
    });
    await sale("1234", [
      {
        platformCardId: "z", condition: "near_mint", quantity: 1, priceCents: 5, applied: false, problem: "unmatched",
        listed: { players: "Somebody" }, from: [{ homeId: copy.box, copyId: copy.id, quantity: 1 }],
      },
    ]);

    const result = await packing("1234");

    expect(result!.lines).toEqual([{ quantity: 1, listed: { players: "Somebody" } }]);
  });

  test("lines keep the order's own order and are capped, the rest counted in more", async () => {
    const { sale, packing } = await setup();
    const lines: SaleItem[] = Array.from({ length: MAX_PACKING_LINES + 3 }, (_, i) => ({
      platformCardId: `p${i}`,
      condition: "near_mint",
      quantity: i + 1,
      priceCents: 1,
      applied: false,
      problem: "unmatched" as const,
      listed: { cardNo: String(i) },
    }));
    await sale("BIG", lines);

    const result = await packing("BIG");

    expect(result!.lines).toHaveLength(MAX_PACKING_LINES);
    expect(result!.more).toBe(3);
    expect(result!.lines[0]).toEqual({ quantity: 1, listed: { cardNo: "0" } });
    expect(result!.lines[MAX_PACKING_LINES - 1].quantity).toBe(MAX_PACKING_LINES);
  });

  test("a card sold from two or more copies is one line per copy, each with its own quantity and photo", async () => {
    const { t, fx, sale, applied, packing } = await setup();
    const copyOf = () =>
      t.run(async (ctx) => {
        const box = await ctx.db.insert("collectionContainers", { ownerId: SELLER, kind: "box", name: "B", lastUpdated: 0 });
        const id = await ctx.db.insert("collectionCopies", {
          ownerId: SELLER, cardId: fx.gooden1, variantId: fx.baseId, setId: fx.setId, homeId: box,
          quantity: 1, condition: "Near Mint", hasPhotos: true, lastUpdated: 0,
        });
        return { id, box };
      });
    const photo = (copyId: Id<"collectionCopies">, side: "front" | "back", token: string) =>
      t.run(async (ctx) =>
        ctx.db.insert("collectionCopyPhotos", {
          ownerId: SELLER, copyId, side, token, contentType: "image/jpeg", imageBytes: 1, thumbBytes: 1, status: "live", since: 0,
        }),
      );
    const a = await copyOf();
    const b = await copyOf();
    const c = await copyOf();
    await photo(a.id, "front", "a".repeat(32));
    await photo(b.id, "back", "b".repeat(32));
    await sale("SPLIT", [
      applied({
        quantity: 3,
        from: [
          { homeId: a.box, copyId: a.id, quantity: 2 },
          { homeId: b.box, copyId: b.id, quantity: 1 },
          { homeId: c.box, copyId: c.id, quantity: 4 },
        ],
      }),
      // One entry stays one line, carrying the item's quantity.
      applied({ quantity: 5, from: [{ homeId: a.box, copyId: a.id, quantity: 5 }] }),
    ]);

    const result = await packing("SPLIT");

    expect(result!.lines.map((line) => line.quantity)).toEqual([2, 1, 4, 5]);
    expect(result!.lines[0].photo?.thumbUrl).toMatch(/\/copy-photo\/a{32}\/thumb$/);
    expect(result!.lines[1].photo?.thumbUrl).toMatch(/\/copy-photo\/b{32}\/thumb$/);
    expect(result!.lines[2].photo).toBeUndefined();
    expect(result!.lines[3].photo?.thumbUrl).toMatch(/\/copy-photo\/a{32}\/thumb$/);
    expect(result!.lines.every((line) => line.card?.cardNumber === result!.lines[0].card?.cardNumber)).toBe(true);
    expect(result!.more).toBe(0);
  });

  test("every split line counts against the cap and more", async () => {
    const { t, fx, sale, applied, packing } = await setup();
    const home = await t.run(async (ctx) => {
      const box = await ctx.db.insert("collectionContainers", { ownerId: SELLER, kind: "box", name: "B", lastUpdated: 0 });
      const id = await ctx.db.insert("collectionCopies", {
        ownerId: SELLER, cardId: fx.gooden1, variantId: fx.baseId, setId: fx.setId, homeId: box,
        quantity: 1, condition: "Near Mint", hasPhotos: true, lastUpdated: 0,
      });
      return { id, box };
    });
    const entry = { homeId: home.box, copyId: home.id, quantity: 1 };
    const listed: SaleItem[] = Array.from({ length: MAX_PACKING_LINES - 1 }, (_, i) => ({
      platformCardId: `p${i}`, condition: "near_mint", quantity: 1, priceCents: 1, applied: false,
      problem: "unmatched" as const, listed: { cardNo: String(i) },
    }));
    await sale("SPLITCAP", [
      ...listed,
      applied({ quantity: 3, from: [entry, entry, entry] }),
      applied({ quantity: 2, from: [entry, entry] }),
      applied({ quantity: 1 }),
    ]);

    const result = await packing("SPLITCAP");

    expect(result!.lines).toHaveLength(MAX_PACKING_LINES);
    // 2 of the first split item, 2 of the second, 1 whole item.
    expect(result!.more).toBe(5);
  });

  test("an order with no lines is an empty list, not null", async () => {
    const { sale, packing } = await setup();
    await sale("EMPTY", []);

    expect(await packing("EMPTY")).toEqual({ orderNo: "EMPTY", lines: [], more: 0 });
  });
});
