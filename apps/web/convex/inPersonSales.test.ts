/**
 * NEO-831 — in-person sales, the buyer's side and the lifecycle: `stickerOwner`,
 * `stack`, `cartStatus`, `record` (the anonymous checkout), `pending`,
 * `cancel` and `expire`. The confirm is `inPersonSales.confirm.test.ts`; the
 * strict `returns` readers are `inPersonSales.returns.test.ts`.
 */
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { MAX_COPIES_PER_CART, MAX_OPEN_PENDING, ORDER_NO_RE, PENDING_TTL_MS } from "./lib/inPersonSales";
import {
  addCopy,
  cartId,
  confirmSale,
  NOW,
  OTHER_SELLER,
  OTHER_USERNAME,
  SELLER,
  SELLER_USERNAME,
  seedInPersonWorld,
  stickerFor,
  type InPersonWorld,
} from "../lib/testing/in-person-world";

const modules = (
  import.meta as unknown as { glob: (pattern: string) => Record<string, () => Promise<unknown>> }
).glob("./**/*.*s");

const world = async (limits?: { documentsRead: number }) => {
  const t = limits ? convexTest({ schema, modules, transactionLimits: limits }) : convexTest(schema, modules);
  return await seedInPersonWorld(t);
};

afterEach(() => {
  vi.useRealTimers();
});

const sales = (w: InPersonWorld) => w.t.run((ctx) => ctx.db.query("marketplaceSales").collect());

type Line = { token: string; quantity: number };
const record = (
  w: InPersonWorld,
  over: { lines: Line[]; cart?: number; username?: string; method?: "cash" | "venmo" | "paypal_ff" | "paypal_gs" | "cashapp"; expected: number; agreed?: number },
) =>
  w.t.mutation(api.inPersonSales.record, {
    username: over.username ?? SELLER_USERNAME,
    cartId: cartId(over.cart ?? 1),
    lines: over.lines,
    method: over.method ?? "cash",
    expectedListCents: over.expected,
    ...(over.agreed !== undefined ? { agreedCents: over.agreed } : {}),
  });

/** A seeded sticker: card A (or B), `quantity` copies at `priceCents`. */
async function stickered(w: InPersonWorld, opts: { card?: "cardA" | "cardB" | "cardC"; quantity?: number; priceCents?: number; home?: "box" | "table" } = {}) {
  const copyId = await addCopy(w, w[opts.card ?? "cardA"], {
    homeId: w[opts.home ?? "box"],
    quantity: opts.quantity ?? 1,
    minPriceCents: opts.priceCents ?? 500,
  });
  return await stickerFor(w, copyId);
}

describe("stickerOwner", () => {
  test("the owner's current username; a rename keeps an old sticker working; every miss is null", async () => {
    const w = await world();
    const token = await stickered(w);
    expect(await w.t.query(api.inPersonSales.stickerOwner, { token })).toEqual({ username: SELLER_USERNAME });

    await w.t.run(async (ctx) => {
      const row = await ctx.db
        .query("publicProfiles")
        .withIndex("by_user", (q) => q.eq("userId", SELLER))
        .first();
      await ctx.db.patch(row!._id, { username: "renamed" });
    });
    expect(await w.t.query(api.inPersonSales.stickerOwner, { token })).toEqual({ username: "renamed" });

    expect(await w.t.query(api.inPersonSales.stickerOwner, { token: "Zz9_-Yy8Xx7W" })).toBeNull();
    expect(await w.t.query(api.inPersonSales.stickerOwner, { token: "short" })).toBeNull();
    expect(await w.t.query(api.inPersonSales.stickerOwner, { token: "" })).toBeNull();
  });
});

describe("stack", () => {
  test("a card row carries display fields and the live whole-dollar price, never an id or cents", async () => {
    const w = await world();
    const token = await stickered(w, { quantity: 3, priceCents: 249 });
    const [row] = await w.t.query(api.inPersonSales.stack, { username: SELLER_USERNAME, tokens: [token] });
    expect(row).toEqual({
      token,
      state: "card",
      card: {
        cardNumber: "1",
        players: [],
        features: [],
        printRun: null,
        cardVariation: null,
        set: { season: "1989", name: "Upper Deck" },
        variant: { kind: "base", name: null, insertName: null, displayName: null, insertDisplayName: null },
      },
      dollars: 2,
      available: 3,
    });
    // Nothing in the answer names an id: not the card's, a copy's or a box's.
    const text = JSON.stringify(row);
    for (const id of [w.cardA, w.box, w.set, w.variant]) expect(text).not.toContain(id);
  });

  test("the price is live: a card stickered at $5 and now priced $2.99 shows $3", async () => {
    const w = await world();
    const copyId = await addCopy(w, w.cardA, { homeId: w.box, minPriceCents: 500 });
    const token = await stickerFor(w, copyId);
    await w.t.run((ctx) => ctx.db.patch(copyId, { minPriceCents: 299 }));
    const [row] = await w.t.query(api.inPersonSales.stack, { username: SELLER_USERNAME, tokens: [token] });
    expect(row).toMatchObject({ state: "card", dollars: 3 });
  });

  test("works whatever forSalePrivate says (D8)", async () => {
    const w = await world();
    const token = await stickered(w);
    await w.t.run(async (ctx) => {
      const row = await ctx.db
        .query("publicProfiles")
        .withIndex("by_user", (q) => q.eq("userId", SELLER))
        .first();
      await ctx.db.patch(row!._id, { forSalePrivate: true });
    });
    const [row] = await w.t.query(api.inPersonSales.stack, { username: SELLER_USERNAME, tokens: [token] });
    expect(row.state).toBe("card");
  });

  test("another seller's token on this seller's URL is 'elsewhere' with that seller's username; every miss is 'gone'", async () => {
    const w = await world();
    const token = await stickered(w);
    const rows = await w.t.query(api.inPersonSales.stack, {
      username: OTHER_USERNAME,
      tokens: [token, "Zz9_-Yy8Xx7W", "nope"],
    });
    expect(rows).toEqual([
      { token, state: "elsewhere", username: SELLER_USERNAME },
      { token: "Zz9_-Yy8Xx7W", state: "gone" },
      { token: "nope", state: "gone" },
    ]);
    // An unknown URL username still answers per token (the old name of a renamed seller).
    const [old] = await w.t.query(api.inPersonSales.stack, { username: "oldname", tokens: [token] });
    expect(old).toEqual({ token, state: "elsewhere", username: SELLER_USERNAME });
  });

  test("a card whose last copy sold, or that has no price, is 'gone'", async () => {
    const w = await world();
    const copyId = await addCopy(w, w.cardA, { homeId: w.box, minPriceCents: 500 });
    const token = await stickerFor(w, copyId);
    await w.t.run((ctx) => ctx.db.patch(copyId, { minPriceCents: undefined }));
    await w.t.run(async (ctx) => {
      const prices = await ctx.db.query("variantCommonPrices").collect();
      for (const p of prices) await ctx.db.delete(p._id);
    });
    expect(await w.t.query(api.inPersonSales.stack, { username: SELLER_USERNAME, tokens: [token] })).toEqual([
      { token, state: "gone" },
    ]);
    await w.t.run((ctx) => ctx.db.delete(copyId));
    expect(await w.t.query(api.inPersonSales.stack, { username: SELLER_USERNAME, tokens: [token] })).toEqual([
      { token, state: "gone" },
    ]);
  });

  test("more than 25 tokens is refused", async () => {
    const w = await world();
    const tokens = Array.from({ length: 26 }, (_, i) => `Aa0_-Bb1Cc${String(i).padStart(2, "0")}`);
    await expect(w.t.query(api.inPersonSales.stack, { username: SELLER_USERNAME, tokens })).rejects.toThrow(/at most 25/);
  });

  test("a full stack of 25 stickers reads a few hundred documents, not thousands", async () => {
    // Measured by bisecting the cap: 25 stickers of two lines each (one set, no photos) read
    // 175 documents in the one `stack` run (pass at 180, fail at 170), about 7 a sticker. The
    // cap sits above that with room for a photo read or two, far below a wide read.
    const w = await world({ documentsRead: 400 });
    const tokens: string[] = [];
    for (let i = 0; i < 25; i++) {
      const card = await w.t.run((ctx) =>
        ctx.db.insert("cardChecklist", {
          selectorOptionId: w.variant,
          cardNumber: `S${i}`,
          cardName: `Player S${i}`,
          listingTitle: `Card S${i}`,
          sportId: w.sport,
          platformData: {},
          sortOrder: 0,
          lastUpdated: NOW,
        } as never),
      );
      for (const [home, condition] of [[w.box, "Near Mint"], [w.table, "Good"]] as const) {
        await addCopy(w, card, { homeId: home, condition, minPriceCents: 400 });
      }
      const firstCopy = (
        await w.t.run((ctx) =>
          ctx.db
            .query("collectionCopies")
            .withIndex("by_owner_and_card", (q) => q.eq("ownerId", SELLER).eq("cardId", card))
            .first(),
        )
      )!;
      tokens.push(await stickerFor(w, firstCopy._id));
    }
    const rows = await w.t.query(api.inPersonSales.stack, { username: SELLER_USERNAME, tokens });
    expect(rows.every((r) => r.state === "card")).toBe(true);
    expect(rows.map((r) => (r.state === "card" ? r.available : 0))).toEqual(Array(25).fill(2));
  });
});

describe("cartStatus", () => {
  test("gone before the tap, pending after it, paid once confirmed, gone when lapsed", async () => {
    const w = await world();
    const token = await stickered(w);
    const status = () => w.t.query(api.inPersonSales.cartStatus, { username: SELLER_USERNAME, cartId: cartId(1) });
    expect(await status()).toBe("gone");
    await record(w, { lines: [{ token, quantity: 1 }], expected: 500 });
    expect(await status()).toBe("pending");
    const [row] = await sales(w);
    await confirmSale(w, row._id);
    expect(await status()).toBe("paid");

    expect(await w.t.query(api.inPersonSales.cartStatus, { username: SELLER_USERNAME, cartId: "short" })).toBe("gone");
    expect(await w.t.query(api.inPersonSales.cartStatus, { username: "nobody", cartId: cartId(1) })).toBe("gone");
    // Another seller's page never shows this cart.
    expect(await w.t.query(api.inPersonSales.cartStatus, { username: OTHER_USERNAME, cartId: cartId(1) })).toBe("gone");
  });
});

describe("record: a buyer's tap", () => {
  test("records a PENDING in-person sale at the live whole-dollar prices; nothing about the buyer", async () => {
    const w = await world();
    const a = await stickered(w, { quantity: 3, priceCents: 250 });
    const b = await stickered(w, { card: "cardB", priceCents: 1000 });
    const out = await record(w, { lines: [{ token: a, quantity: 2 }, { token: b, quantity: 1 }], expected: 2 * 300 + 1000, method: "venmo" });
    expect(out.state).toBe("pending");
    // The server mints the code: six unambiguous characters, never the buyer's cart prefix.
    expect(out.orderNo).toMatch(ORDER_NO_RE);
    expect(out.orderNo).not.toBe(cartId(1).slice(0, 6).toUpperCase());

    const [row] = await sales(w);
    expect(row).toMatchObject({
      ownerId: SELLER,
      platform: "inPerson",
      orderId: cartId(1),
      status: "PENDING",
      totals: { subtotalCents: 1600, totalCents: 1600 },
      inPerson: { method: "venmo", listCents: 1600 },
    });
    expect(row.inPerson?.expiresAt).toBeGreaterThan(row.orderDate);
    expect(row.items).toEqual([
      { platformCardId: a, cardId: w.cardA, condition: "", quantity: 2, priceCents: 300, applied: false },
      { platformCardId: b, cardId: w.cardB, condition: "", quantity: 1, priceCents: 1000, applied: false },
    ]);
    // No tracking token, label or pull flag: nothing ships.
    expect(row.trackPageToken).toBeUndefined();
    expect(row.pullOpen).toBeUndefined();
    // The copies are untouched until the seller confirms (D1, D6: no hold, no lowering).
    const held = await w.t.run((ctx) => ctx.db.query("collectionCopies").collect());
    expect(held.reduce((n, c) => n + c.quantity, 0)).toBe(4);
  });

  test("an agreed total lower (an offer) or higher (extras) is spread over every copy and sums exactly", async () => {
    const w = await world();
    const a = await stickered(w, { quantity: 3, priceCents: 300 });
    const b = await stickered(w, { card: "cardB", priceCents: 700 });
    const lines = [{ token: a, quantity: 3 }, { token: b, quantity: 1 }];
    // List total 16.00, an offer of 10.01 (unit weights 3,3,3,7 of 16).
    await record(w, { lines, expected: 1600, agreed: 1001 });
    let [row] = await sales(w);
    expect(row.totals).toEqual({ subtotalCents: 1001, totalCents: 1001 });
    expect(row.inPerson?.listCents).toBe(1600);
    expect(row.items.reduce((n, i) => n + i.quantity * i.priceCents, 0)).toBe(1001);
    // A sticker is at most two lines (copies differ by a cent).
    expect(row.items.filter((i) => i.platformCardId === a).length).toBeLessThanOrEqual(2);

    // The same cart again, now higher than list (Q4: no upper bound).
    await record(w, { lines, expected: 1600, agreed: 2500 });
    [row] = await sales(w);
    expect(row.items.reduce((n, i) => n + i.quantity * i.priceCents, 0)).toBe(2500);
    expect(row.totals.totalCents).toBe(2500);
  });

  test("the same cart is the same sale: a method switch replaces the lines and method, keeps the date and expiry", async () => {
    const w = await world();
    const token = await stickered(w, { quantity: 2 });
    await record(w, { lines: [{ token, quantity: 1 }], expected: 500, method: "venmo" });
    const [before] = await sales(w);
    await record(w, { lines: [{ token, quantity: 2 }], expected: 1000, method: "paypal_ff" });
    const after = await sales(w);
    expect(after).toHaveLength(1);
    expect(after[0].orderDate).toBe(before.orderDate);
    expect(after[0].inPerson).toEqual({ method: "paypal_ff", listCents: 1000, expiresAt: before.inPerson!.expiresAt });
    expect(after[0].items).toMatchObject([{ quantity: 2, priceCents: 500 }]);
    expect(after[0].status).toBe("PENDING");
    // One expiry job per cart, not one per tap.
    const jobs = await w.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(jobs.filter((j) => j.name.includes("inPersonSales:expire"))).toHaveLength(1);
  });

  test("a PAID cart is returned as it is and nothing is written", async () => {
    const w = await world();
    const token = await stickered(w);
    await record(w, { lines: [{ token, quantity: 1 }], expected: 500 });
    const [row] = await sales(w);
    await confirmSale(w, row._id);
    const before = await sales(w);
    // Even a stack that no longer resolves (the copy sold) answers "paid".
    const out = await record(w, { lines: [{ token, quantity: 1 }], expected: 500, method: "venmo" });
    expect(out).toEqual({ state: "paid", orderNo: row.orderNo });
    expect(await sales(w)).toEqual(before);
  });

  test("re-draws an order number that matches a live waiting sale of this seller's", async () => {
    const w = await world();
    const token = await stickered(w, { quantity: 3 });
    // Draws: all-zero bytes ("AAAAAA") twice, then all-one bytes ("BBBBBB").
    let call = 0;
    const spy = vi.spyOn(crypto, "getRandomValues").mockImplementation(((arr: Uint8Array) => {
      if (arr.length === 6) arr.fill(call++ < 2 ? 0 : 1);
      return arr;
    }) as typeof crypto.getRandomValues);
    try {
      const first = await record(w, { lines: [{ token, quantity: 1 }], expected: 500, cart: 1 });
      const second = await record(w, { lines: [{ token, quantity: 1 }], expected: 500, cart: 2 });
      expect(first).toEqual({ state: "pending", orderNo: "AAAAAA" });
      expect(second).toEqual({ state: "pending", orderNo: "BBBBBB" });
    } finally {
      spy.mockRestore();
    }
  });

  test("refuses a price that changed since the buyer saw it, and more copies than the seller holds", async () => {
    const w = await world();
    const copyId = await addCopy(w, w.cardA, { homeId: w.box, quantity: 2, minPriceCents: 500 });
    const token = await stickerFor(w, copyId);
    await w.t.run((ctx) => ctx.db.patch(copyId, { minPriceCents: 700 }));
    expect(await record(w, { lines: [{ token, quantity: 1 }], expected: 500 })).toEqual({ state: "refused", reason: "prices_changed" });
    expect(await record(w, { lines: [{ token, quantity: 3 }], expected: 2100 })).toEqual({ state: "refused", reason: "prices_changed" });
    expect(await sales(w)).toEqual([]);
  });

  test("refuses unknown cards, another seller's token, a malformed cart, an empty stack and an unknown seller as gone", async () => {
    const w = await world();
    const mine = await stickered(w);
    const theirCopy = (
      await w.them.mutation(api.collection.addLineItem, {
        cardId: w.cardA,
        details: { quantity: 1, condition: "Near Mint", homeId: w.theirBox, minPriceCents: 400 } as never,
      })
    ).copyId;
    const theirs = (await w.them.mutation(api.saleStickers.mint, { copyIds: [theirCopy] })).stickers[0] as { token: string };

    const gone = { state: "refused", reason: "gone" };
    expect(await record(w, { lines: [{ token: "Zz9_-Yy8Xx7W", quantity: 1 }], expected: 500 })).toEqual(gone);
    expect(await record(w, { lines: [{ token: theirs.token, quantity: 1 }], expected: 400 })).toEqual(gone);
    expect(await record(w, { lines: [{ token: mine, quantity: 1 }], expected: 500, username: OTHER_USERNAME })).toEqual(gone);
    expect(await record(w, { lines: [{ token: mine, quantity: 1 }], expected: 500, username: "nobody" })).toEqual(gone);
    expect(await record(w, { lines: [], expected: 0 })).toEqual(gone);
    expect(await record(w, { lines: [{ token: "bad", quantity: 1 }], expected: 500 })).toEqual(gone);
    expect(await record(w, { lines: [{ token: mine, quantity: 0 }], expected: 0 })).toEqual(gone);
    expect(await record(w, { lines: [{ token: mine, quantity: 1.5 }], expected: 500 })).toEqual(gone);
    expect(
      await w.t.mutation(api.inPersonSales.record, {
        username: SELLER_USERNAME,
        cartId: "short",
        lines: [{ token: mine, quantity: 1 }],
        method: "cash",
        expectedListCents: 500,
      }),
    ).toEqual(gone);
    expect(await sales(w)).toEqual([]);
  });

  test("a stack over 25 stickers or 100 copies is too big, before anything is read", async () => {
    const w = await world();
    const many = Array.from({ length: 26 }, (_, i) => ({ token: `Aa0_-Bb1Cc${String(i).padStart(2, "0")}`, quantity: 1 }));
    expect(await record(w, { lines: many, expected: 0 })).toEqual({ state: "refused", reason: "too_big" });
    // The line count is bounded before the seller is even looked up: an unknown seller is still "too big", not "gone".
    const flood = Array.from({ length: MAX_COPIES_PER_CART + 1 }, () => ({ token: "bad", quantity: 1 }));
    expect(await record(w, { lines: flood, expected: 0, username: "nobodyhere" })).toEqual({ state: "refused", reason: "too_big" });
    const token = await stickered(w);
    expect(await record(w, { lines: [{ token, quantity: MAX_COPIES_PER_CART + 1 }], expected: 0 })).toEqual({
      state: "refused",
      reason: "too_big",
    });
    // A repeated token adds up.
    expect(
      await record(w, { lines: [{ token, quantity: 60 }, { token, quantity: 60 }], expected: 0 }),
    ).toEqual({ state: "refused", reason: "too_big" });
  });

  test("a method the seller has no handle for is refused; cash is always allowed", async () => {
    const w = await world();
    const token = await stickered(w);
    const lines = [{ token, quantity: 1 }];
    expect(await record(w, { lines, expected: 500, method: "cashapp" })).toEqual({ state: "refused", reason: "bad_method" });
    expect(await record(w, { lines, expected: 500, method: "paypal_gs" })).toEqual({ state: "refused", reason: "bad_method" });
    expect(await record(w, { lines, expected: 500, method: "venmo", cart: 2 })).toMatchObject({ state: "pending" });
    expect(await record(w, { lines, expected: 500, method: "paypal_ff", cart: 3 })).toMatchObject({ state: "pending" });
    expect(await record(w, { lines, expected: 500, method: "cash", cart: 4 })).toMatchObject({ state: "pending" });
  });

  test("a malformed agreed total throws; $1.00 is the least", async () => {
    const w = await world();
    const token = await stickered(w, { quantity: 2, priceCents: 500 });
    const lines = [{ token, quantity: 2 }];
    await expect(record(w, { lines, expected: 1000, agreed: 99 })).rejects.toThrow(/at least \$1\.00/);
    await expect(record(w, { lines, expected: 1000, agreed: 1000.5 })).rejects.toThrow(/whole number/);
    expect(await record(w, { lines, expected: 1000, agreed: 100 })).toMatchObject({ state: "pending" });
  });

  test("at most 20 sales wait on a seller; the 21st is refused, and a lapsed one does not count", async () => {
    const w = await world();
    const token = await stickered(w, { quantity: 5 });
    const lines = [{ token, quantity: 1 }];
    for (let i = 1; i <= MAX_OPEN_PENDING; i++) {
      expect(await record(w, { lines, expected: 500, cart: i })).toMatchObject({ state: "pending" });
    }
    expect(await record(w, { lines, expected: 500, cart: 99 })).toEqual({ state: "refused", reason: "too_many_waiting" });
    // A tap on a cart that is already waiting is an update, not a new sale: the cap does not refuse it.
    expect(await record(w, { lines, expected: 500, cart: 1, method: "venmo" })).toMatchObject({ state: "pending" });
    expect((await w.me.query(api.inPersonSales.pending, {})).count).toBe(MAX_OPEN_PENDING);

    // One lapses (its job has not run): it no longer holds a place.
    const [oldest] = await sales(w);
    await w.t.run((ctx) => ctx.db.patch(oldest._id, { inPerson: { ...oldest.inPerson!, expiresAt: Date.now() - 1 } }));
    expect(await record(w, { lines, expected: 500, cart: 99 })).toMatchObject({ state: "pending" });
  });

  test("the seller's own signed-in tap is PAID at once, applies, queues the takedown and bypasses the cap", async () => {
    const w = await world();
    const token = await stickered(w, { quantity: 30, priceCents: 500 });
    const lines = [{ token, quantity: 1 }];
    for (let i = 1; i <= MAX_OPEN_PENDING; i++) await record(w, { lines, expected: 500, cart: i });
    const out = await w.me.mutation(api.inPersonSales.record, {
      username: SELLER_USERNAME,
      cartId: cartId(50),
      lines,
      method: "cash",
      expectedListCents: 500,
    });
    expect(out).toMatchObject({ state: "paid" });
    const row = (await sales(w)).find((r) => r.orderId === cartId(50))!;
    expect(row.status).toBe("PAID");
    expect(row.inPerson?.expiresAt).toBeUndefined();
    expect(row.items[0]).toMatchObject({ applied: true, cardId: w.cardA });
    const copies = await w.t.run((ctx) => ctx.db.query("collectionCopies").collect());
    expect(copies.reduce((n, c) => n + c.quantity, 0)).toBe(29);
    const queued = await w.t.run((ctx) => ctx.db.query("listingOutbox").collect());
    expect(queued.map((r) => r.platform).sort()).toEqual(["bsc", "ebay"]);
  });

  test("another seller signed in is a buyer like any other: PENDING", async () => {
    const w = await world();
    const token = await stickered(w);
    const out = await w.them.mutation(api.inPersonSales.record, {
      username: SELLER_USERNAME,
      cartId: cartId(7),
      lines: [{ token, quantity: 1 }],
      method: "cash",
      expectedListCents: 500,
    });
    expect(out).toMatchObject({ state: "pending" });
    expect(OTHER_SELLER).not.toBe(SELLER);
  });
});

describe("pending, cancel and expire", () => {
  test("pending counts the waiting sales; cancel ('Not paid') deletes a waiting one and leaves a PAID one", async () => {
    const w = await world();
    const token = await stickered(w, { quantity: 3 });
    const lines = [{ token, quantity: 1 }];
    await record(w, { lines, expected: 500, cart: 1 });
    await record(w, { lines, expected: 500, cart: 2 });
    expect((await w.me.query(api.inPersonSales.pending, {})).count).toBe(2);
    const [a, b] = await sales(w);

    expect(await w.me.mutation(api.inPersonSales.cancel, { saleId: a._id })).toEqual({ result: "cancelled" });
    expect(await sales(w)).toHaveLength(1);
    expect(await w.me.mutation(api.inPersonSales.cancel, { saleId: a._id })).toEqual({ result: "gone" });

    await confirmSale(w, b._id);
    expect(await w.me.mutation(api.inPersonSales.cancel, { saleId: b._id })).toEqual({ result: "already_paid" });
    expect((await w.me.query(api.inPersonSales.pending, {})).count).toBe(0);
    // Nothing was lowered by the cancel; the confirm took its one copy.
    const copies = await w.t.run((ctx) => ctx.db.query("collectionCopies").collect());
    expect(copies.reduce((n, c) => n + c.quantity, 0)).toBe(2);
  });

  test("confirm and cancel are the owner's: another seller reads 'gone' and nothing changes", async () => {
    const w = await world();
    const token = await stickered(w);
    await record(w, { lines: [{ token, quantity: 1 }], expected: 500 });
    const [row] = await sales(w);
    expect(await w.them.mutation(api.inPersonSales.cancel, { saleId: row._id })).toEqual({ result: "gone" });
    expect(await w.them.mutation(api.inPersonSales.confirm, { saleId: row._id, expectedLastUpdated: row.lastUpdated })).toMatchObject({ result: "gone" });
    expect((await sales(w))[0]).toEqual(row);
    expect((await w.them.query(api.inPersonSales.pending, {})).count).toBe(0);
  });

  test("expire deletes only a stale PENDING sale, tolerates a missing row and leaves a PAID or not-yet-due one", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const w = await world();
    const token = await stickered(w, { quantity: 4 });
    const lines = [{ token, quantity: 1 }];
    await record(w, { lines, expected: 500, cart: 1 });
    await record(w, { lines, expected: 500, cart: 2 });
    await record(w, { lines, expected: 500, cart: 3 });
    const [stale, paid, notYet] = await sales(w);
    await confirmSale(w, paid._id);

    // Just before the 24 hours are up: nothing goes.
    vi.setSystemTime(NOW + PENDING_TTL_MS - 1000);
    for (const row of [stale, paid, notYet]) await w.t.mutation(internal.inPersonSales.expire, { saleId: row._id });
    expect(await sales(w)).toHaveLength(3);

    // Past it: the waiting ones go; the confirmed one stays.
    vi.setSystemTime(NOW + PENDING_TTL_MS + 1000);
    for (const row of [stale, paid, notYet]) await w.t.mutation(internal.inPersonSales.expire, { saleId: row._id });
    const left = await sales(w);
    expect(left.map((r) => r._id)).toEqual([paid._id]);
    // Nothing was lowered by an expiry: only the confirmed sale took its copy.
    const copies = await w.t.run((ctx) => ctx.db.query("collectionCopies").collect());
    expect(copies.reduce((n, c) => n + c.quantity, 0)).toBe(3);
    // A second run, and a row a reset already deleted, are no-ops.
    await w.t.mutation(internal.inPersonSales.expire, { saleId: stale._id });
    await w.t.mutation(internal.inPersonSales.expire, { saleId: paid._id });
    expect(await sales(w)).toHaveLength(1);
  });

  test("a waiting sale past its time is hidden from every reader before the job runs, and a tap on it starts over", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const w = await world();
    const token = await stickered(w);
    const lines = [{ token, quantity: 1 }];
    await record(w, { lines, expected: 500 });
    vi.setSystemTime(NOW + PENDING_TTL_MS + 5);
    expect((await w.me.query(api.inPersonSales.pending, {})).count).toBe(0);
    expect(await w.t.query(api.inPersonSales.cartStatus, { username: SELLER_USERNAME, cartId: cartId(1) })).toBe("gone");
    expect(await confirmSale(w, (await sales(w))[0]._id)).toMatchObject({ result: "gone" });
    // The buyer taps again on the same cart: one sale, fresh clock.
    expect(await record(w, { lines, expected: 500, method: "venmo" })).toMatchObject({ state: "pending" });
    const after = await sales(w);
    expect(after).toHaveLength(1);
    expect(after[0].orderDate).toBe(NOW + PENDING_TTL_MS + 5);
  });

  test("the expiry job is scheduled 24 hours out at the first tap", async () => {
    const w = await world();
    const token = await stickered(w);
    const before = Date.now();
    await record(w, { lines: [{ token, quantity: 1 }], expected: 500 });
    const jobs = await w.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    const job = jobs.find((j) => j.name.includes("inPersonSales:expire"));
    expect(job).toBeDefined();
    expect(job!.scheduledTime).toBeGreaterThanOrEqual(before + PENDING_TTL_MS);
  });
});
