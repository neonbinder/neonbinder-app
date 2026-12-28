/**
 * NEO-831 — `saleStickers.mint`: the owner's price-sticker tokens, and the
 * live resolve (`lib/saleStickerResolve`) every scan reads.
 *
 * Idempotent and never rewritten; a raw sticker groups every condition in
 * every box and no binder copy; a slab sticker is its grader and cert, so it
 * survives a move and a delete + re-add and stops when the cert is edited; no
 * price, no cert and an own card are refused; no public profile mints nothing.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { resolveStickerToken } from "./lib/saleStickerResolve";
import { STICKER_TOKEN_RE } from "./lib/inPersonSales";

const modules = (
  import.meta as unknown as { glob: (pattern: string) => Record<string, () => Promise<unknown>> }
).glob("./**/*.*s");

const OWNER = "seller_stickers_001";
const OTHER = "seller_stickers_002";
const NOW = 1_700_000_000_000;

const makeT = () => convexTest(schema, modules);
type T = ReturnType<typeof makeT>;

async function setup(t: T = makeT()) {
  const seed = await t.run(async (ctx) => {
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
    const year = await row("year", "1989", sport);
    const set = await row("setName", "Upper Deck", year);
    const variant = await row("variantType", "Base", set);
    const card = (n: string) =>
      ctx.db.insert("cardChecklist", {
        selectorOptionId: variant,
        cardNumber: n,
        cardName: `Player ${n}`,
        listingTitle: `Card ${n}`,
        sportId: sport,
        platformData: {},
        sortOrder: 0,
        lastUpdated: NOW,
      } as never);
    const container = (ownerId: string, kind: "box" | "binder", name: string, listed?: boolean) =>
      ctx.db.insert("collectionContainers", {
        ownerId,
        kind,
        name,
        ...(listed === false ? { listedOnMarketplaces: false } : {}),
        lastUpdated: NOW,
      } as never);
    return {
      sport,
      set,
      variant,
      cardA: await card("1"),
      cardB: await card("2"),
      box: await container(OWNER, "box", "Box A"),
      box2: await container(OWNER, "box", "Box B"),
      inPersonBox: await container(OWNER, "box", "Table", false),
      binder: await container(OWNER, "binder", "Binder"),
      otherBox: await container(OTHER, "box", "Their box"),
    };
  });
  await t.run((ctx) =>
    ctx.db.insert("publicProfiles", { userId: OWNER, username: "slugger", createdAt: NOW, updatedAt: NOW } as never),
  );
  return { t, me: t.withIdentity({ subject: OWNER }), ...seed };
}
type S = Awaited<ReturnType<typeof setup>>;

type CopyOver = {
  ownerId?: string;
  cardId?: Id<"cardChecklist"> | Id<"privateCards">;
  homeId?: Id<"collectionContainers">;
  quantity?: number;
  condition?: string;
  grading?: { grader: "PSA" | "BGS" | "SGC" | "CGC" | "TAG"; grade: string; cert?: string };
  minPriceCents?: number;
  acquiredOn?: string;
  serialNumber?: string;
};

function addCopy(s: S, over: CopyOver & { homeId: Id<"collectionContainers"> }) {
  return s.t.run((ctx) =>
    ctx.db.insert("collectionCopies", {
      ownerId: OWNER,
      cardId: s.cardA,
      variantId: s.variant,
      setId: s.set,
      quantity: 1,
      lastUpdated: NOW,
      ...over,
    } as never),
  );
}

const stickers = (t: T) => t.run((ctx) => ctx.db.query("saleStickers").collect());

const mint = (s: S, copyIds: Id<"collectionCopies">[]) => s.me.mutation(api.saleStickers.mint, { copyIds });
function minted(out: { stickers: unknown[] }, i = 0) {
  const row = out.stickers[i] as { token?: string; refusal?: string };
  if (row.token === undefined) throw new Error(`sticker ${i} was refused: ${row.refusal}`);
  return row as {
    copyId: Id<"collectionCopies">;
    token: string;
    dollars: number;
    caption: string;
    quantity: number;
    label: unknown;
  };
}
const resolve = (s: S, token: string) => s.t.run((ctx) => resolveStickerToken(ctx, token));

describe("saleStickers.mint: raw stickers", () => {
  test("mints a well-formed token, the live whole-dollar price and the quantity held", async () => {
    const s = await setup();
    const c = await addCopy(s, { homeId: s.box, quantity: 3, condition: "Near Mint", minPriceCents: 250 });
    const out = await mint(s, [c]);
    expect(out.username).toBe("slugger");
    const m = minted(out);
    expect(m.token).toMatch(STICKER_TOKEN_RE);
    expect(m).toMatchObject({ copyId: c, dollars: 3, quantity: 3, label: "raw" });
  });

  test("$0.99 shows as $1 and $0.49 as $1 (D3)", async () => {
    const s = await setup();
    const a = await addCopy(s, { homeId: s.box, minPriceCents: 99 });
    const b = await addCopy(s, { homeId: s.box, cardId: s.cardB, minPriceCents: 49 });
    const out = await mint(s, [a, b]);
    expect(minted(out, 0).dollars).toBe(1);
    expect(minted(out, 1).dollars).toBe(1);
  });

  test("is idempotent: the same token every time, one row, never rewritten", async () => {
    const s = await setup();
    const c = await addCopy(s, { homeId: s.box, minPriceCents: 500 });
    const first = minted(await mint(s, [c]));
    const rowBefore = (await stickers(s.t))[0];
    // Reprice and move the copy: the sticker is the same sticker.
    await s.t.run(async (ctx) => ctx.db.patch(c, { minPriceCents: 1200, homeId: s.box2 }));
    const again = minted(await mint(s, [c]));
    expect(again.token).toBe(first.token);
    expect(again.dollars).toBe(12);
    const rows = await stickers(s.t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(rowBefore);
    expect(Object.keys(rows[0]).sort()).toEqual(["_creationTime", "_id", "cardId", "ownerId", "token"]);
  });

  test("two copies of one group return the same token", async () => {
    const s = await setup();
    const a = await addCopy(s, { homeId: s.box, condition: "Near Mint", minPriceCents: 300 });
    const b = await addCopy(s, { homeId: s.box2, condition: "Good", minPriceCents: 300 });
    const out = await mint(s, [a, b]);
    expect(minted(out, 0).token).toBe(minted(out, 1).token);
    expect(await stickers(s.t)).toHaveLength(1);
  });

  test("groups every condition in every box and no binder copy; price is the highest floor", async () => {
    const s = await setup();
    const a = await addCopy(s, { homeId: s.box, quantity: 2, condition: "Near Mint", minPriceCents: 250 });
    await addCopy(s, { homeId: s.box2, quantity: 1, condition: "Poor", minPriceCents: 499 });
    await addCopy(s, { homeId: s.inPersonBox, quantity: 4, minPriceCents: 100 });
    await addCopy(s, { homeId: s.binder, quantity: 9, condition: "Mint", minPriceCents: 9000 });
    const m = minted(await mint(s, [a]));
    expect(m.quantity).toBe(7);
    expect(m.dollars).toBe(5);
    const resolved = await resolve(s, m.token);
    expect(resolved?.kept.map((r) => r.homeId)).not.toContain(s.binder);
    // The in-person box is first in lowering order.
    expect(resolved?.kept[0].homeId).toBe(s.inPersonBox);
    expect(resolved?.quantity).toBe(7);
    expect(resolved?.priceCents).toBe(500);
  });

  test("a graded copy is never part of a raw sticker", async () => {
    const s = await setup();
    const raw = await addCopy(s, { homeId: s.box, minPriceCents: 300 });
    await addCopy(s, { homeId: s.box, grading: { grader: "PSA", grade: "10", cert: "12345678" }, minPriceCents: 9000 });
    const m = minted(await mint(s, [raw]));
    expect(m.quantity).toBe(1);
    expect(m.dollars).toBe(3);
  });

  test("the price falls back to the owner's common price for the copy's variant; a copy's own floor wins", async () => {
    const s = await setup();
    await s.t.run((ctx) =>
      ctx.db.insert("variantCommonPrices", { ownerId: OWNER, variantId: s.variant, priceCents: 799, lastUpdated: NOW }),
    );
    const common = await addCopy(s, { homeId: s.box });
    expect(minted(await mint(s, [common])).dollars).toBe(8);
    const own = await addCopy(s, { homeId: s.box, cardId: s.cardB, minPriceCents: 200 });
    expect(minted(await mint(s, [own])).dollars).toBe(2);
  });

  test("the price is live: repricing changes what a scan reads, not the token", async () => {
    const s = await setup();
    const c = await addCopy(s, { homeId: s.box, minPriceCents: 500 });
    const m = minted(await mint(s, [c]));
    expect((await resolve(s, m.token))?.priceCents).toBe(500);
    await s.t.run((ctx) => ctx.db.patch(c, { minPriceCents: 299 }));
    expect((await resolve(s, m.token))?.priceCents).toBe(300);
  });

  test("partly selling the group keeps it live; selling the last copy reads as a miss", async () => {
    const s = await setup();
    const c = await addCopy(s, { homeId: s.box, quantity: 2, minPriceCents: 500 });
    const { token } = minted(await mint(s, [c]));
    await s.t.run((ctx) => ctx.db.patch(c, { quantity: 1 }));
    expect((await resolve(s, token))?.quantity).toBe(1);
    await s.t.run((ctx) => ctx.db.delete(c));
    expect(await resolve(s, token)).toBeNull();
    // A copy added later (same card, same seller) makes the printed sticker work again.
    await addCopy(s, { homeId: s.box2, minPriceCents: 700 });
    expect((await resolve(s, token))?.priceCents).toBe(700);
  });

  test("a gone card, a malformed token and an unknown token are the same miss", async () => {
    const s = await setup();
    const c = await addCopy(s, { homeId: s.box, minPriceCents: 500 });
    const { token } = minted(await mint(s, [c]));
    await s.t.run((ctx) => ctx.db.delete(s.cardA));
    expect(await resolve(s, token)).toBeNull();
    expect(await resolve(s, "short")).toBeNull();
    expect(await resolve(s, "AAAAAAAAAAAA")).toBeNull();
  });

  test("another seller's copy of the card is never in the group", async () => {
    const s = await setup();
    const c = await addCopy(s, { homeId: s.box, minPriceCents: 500 });
    await addCopy(s, { homeId: s.otherBox, ownerId: OTHER, quantity: 5, minPriceCents: 9000 });
    const m = minted(await mint(s, [c]));
    expect(m.quantity).toBe(1);
    expect(m.dollars).toBe(5);
  });

  test("the first kept copy's own front photo, when it has one", async () => {
    const s = await setup();
    const c = await addCopy(s, { homeId: s.box, minPriceCents: 500 });
    const { token } = minted(await mint(s, [c]));
    expect((await resolve(s, token))?.frontPhoto).toBeUndefined();
    await s.t.run(async (ctx) => {
      await ctx.db.patch(c, { hasPhotos: true });
      await ctx.db.insert("collectionCopyPhotos", {
        ownerId: OWNER,
        copyId: c,
        side: "front",
        token: "photo-token-1",
        contentType: "image/jpeg",
        imageBytes: 1,
        thumbBytes: 1,
        status: "live",
        since: NOW,
      });
    });
    expect((await resolve(s, token))?.frontPhoto?.thumbUrl).toContain("/copy-photo/photo-token-1/thumb");
  });
});

describe("saleStickers.mint: slab stickers", () => {
  const slab = (cert: string, over: Partial<CopyOver> = {}): CopyOver => ({
    grading: { grader: "PSA", grade: "10", cert },
    minPriceCents: 4000,
    ...over,
  });

  test("a slab's sticker is its own, per cert, labelled with grader and cert", async () => {
    const s = await setup();
    const a = await addCopy(s, { homeId: s.box, ...slab("111") });
    const b = await addCopy(s, { homeId: s.box, ...slab("222") });
    const raw = await addCopy(s, { homeId: s.box, minPriceCents: 300 });
    const out = await mint(s, [a, b, raw]);
    expect(minted(out, 0).label).toEqual({ grader: "PSA", cert: "111" });
    expect(minted(out, 1).label).toEqual({ grader: "PSA", cert: "222" });
    expect(new Set([0, 1, 2].map((i) => minted(out, i).token)).size).toBe(3);
    expect(minted(out, 0)).toMatchObject({ dollars: 40, quantity: 1 });
  });

  test("a cert has a grader: the same number at another grader is another sticker", async () => {
    const s = await setup();
    const a = await addCopy(s, { homeId: s.box, ...slab("777") });
    const b = await addCopy(s, { homeId: s.box, ...slab("777", { grading: { grader: "BGS", grade: "9.5", cert: "777" } }) });
    const out = await mint(s, [a, b]);
    expect(minted(out, 0).token).not.toBe(minted(out, 1).token);
    expect((await resolve(s, minted(out, 0).token))?.quantity).toBe(1);
  });

  test("survives a move, and a delete followed by a re-add of the same cert", async () => {
    const s = await setup();
    const c = await addCopy(s, { homeId: s.box, ...slab("111") });
    const { token } = minted(await mint(s, [c]));
    await s.t.run((ctx) => ctx.db.patch(c, { homeId: s.box2 }));
    expect((await resolve(s, token))?.kept.map((r) => r._id)).toEqual([c]);
    await s.t.run((ctx) => ctx.db.delete(c));
    expect(await resolve(s, token)).toBeNull();
    const again = await addCopy(s, { homeId: s.inPersonBox, ...slab("111") });
    expect((await resolve(s, token))?.kept.map((r) => r._id)).toEqual([again]);
    // And the same sticker is what a new mint returns.
    expect(minted(await mint(s, [again])).token).toBe(token);
    expect(await stickers(s.t)).toHaveLength(1);
  });

  test("stops resolving after the cert is edited, and the edited cert gets its own sticker", async () => {
    const s = await setup();
    const c = await addCopy(s, { homeId: s.box, ...slab("111") });
    const { token } = minted(await mint(s, [c]));
    await s.t.run((ctx) => ctx.db.patch(c, { grading: { grader: "PSA", grade: "10", cert: "999" } }));
    expect(await resolve(s, token)).toBeNull();
    const reprint = minted(await mint(s, [c]));
    expect(reprint.token).not.toBe(token);
    expect((await resolve(s, reprint.token))?.quantity).toBe(1);
  });

  test("a slab with no cert gets no sticker, blank included (D7)", async () => {
    const s = await setup();
    const none = await addCopy(s, { homeId: s.box, grading: { grader: "PSA", grade: "9" }, minPriceCents: 500 });
    const blank = await addCopy(s, { homeId: s.box, grading: { grader: "PSA", grade: "9", cert: "   " }, minPriceCents: 500 });
    const out = await mint(s, [none, blank]);
    expect(out.stickers).toEqual([
      { copyId: none, refusal: "no_cert" },
      { copyId: blank, refusal: "no_cert" },
    ]);
    expect(await stickers(s.t)).toHaveLength(0);
  });
});

describe("saleStickers.mint: refusals", () => {
  test("no price is refused and mints nothing (D3)", async () => {
    const s = await setup();
    const c = await addCopy(s, { homeId: s.box });
    const out = await mint(s, [c]);
    expect(out.stickers).toEqual([{ copyId: c, refusal: "no_price" }]);
    expect(await stickers(s.t)).toHaveLength(0);
  });

  test("a group with a price on any copy prints; the others in it do not hold it back", async () => {
    const s = await setup();
    const priced = await addCopy(s, { homeId: s.box, minPriceCents: 300 });
    const unpriced = await addCopy(s, { homeId: s.box2 });
    const out = await mint(s, [unpriced, priced]);
    expect(minted(out, 0).token).toBe(minted(out, 1).token);
  });

  test("a copy in a binder is refused, and so is one that is not found or not the caller's", async () => {
    const s = await setup();
    const inBinder = await addCopy(s, { homeId: s.binder, minPriceCents: 300 });
    const theirs = await s.t.run((ctx) =>
      ctx.db.insert("collectionCopies", {
        ownerId: OTHER,
        cardId: s.cardA,
        variantId: s.variant,
        setId: s.set,
        homeId: s.otherBox,
        quantity: 1,
        minPriceCents: 300,
        serialNumber: "146/200",
        lastUpdated: NOW,
      } as never),
    );
    const gone = await addCopy(s, { homeId: s.box, minPriceCents: 300 });
    await s.t.run((ctx) => ctx.db.delete(gone));
    const out = await mint(s, [inBinder, theirs, gone]);
    expect(out.stickers).toEqual([
      { copyId: inBinder, refusal: "not_in_box" },
      { copyId: theirs, refusal: "not_found" },
      { copyId: gone, refusal: "not_found" },
    ]);
    expect(JSON.stringify(out), "another seller's serial number is never said").not.toContain("146/");
    expect(await stickers(s.t)).toHaveLength(0);
  });

  test("a copy of the collector's own card is refused", async () => {
    const s = await setup();
    const own = await s.t.run(async (ctx) => {
      const requestId = await ctx.db.insert("requests", {
        ownerId: OWNER,
        kind: "card",
        state: "open",
        label: "Mine",
        openedAt: 0,
        activityAt: 0,
        messageCount: 0,
        collectorUnread: false,
        crewUnread: false,
        subject: {},
        detail: {},
        lastUpdated: 0,
      } as never);
      const privateCardId = await ctx.db.insert("privateCards", {
        ownerId: OWNER,
        requestId,
        cardNumber: "77",
        player: "Nobody",
        lastUpdated: 0,
      });
      return await ctx.db.insert("collectionCopies", {
        ownerId: OWNER,
        cardId: privateCardId,
        homeId: s.box,
        quantity: 1,
        minPriceCents: 300,
        lastUpdated: NOW,
      } as never);
    });
    const out = await mint(s, [own]);
    expect(out.stickers).toEqual([{ copyId: own, refusal: "own_card" }]);
    expect(await stickers(s.t)).toHaveLength(0);
  });

  test("a seller with no public profile gets no sticker at all, and nothing is minted", async () => {
    const s = await setup();
    const c = await addCopy(s, { homeId: s.box, minPriceCents: 300 });
    await s.t.run(async (ctx) => {
      const profile = await ctx.db
        .query("publicProfiles")
        .withIndex("by_user", (q) => q.eq("userId", OWNER))
        .first();
      if (profile) await ctx.db.delete(profile._id);
    });
    const out = await mint(s, [c]);
    expect(out).toEqual({ username: null, stickers: [{ copyId: c, refusal: "no_profile" }] });
    expect(await stickers(s.t)).toHaveLength(0);
  });

  test("anonymous callers are refused, and so is a batch past 200", async () => {
    const s = await setup();
    const c = await addCopy(s, { homeId: s.box, minPriceCents: 300 });
    await expect(s.t.mutation(api.saleStickers.mint, { copyIds: [c] })).rejects.toThrow(/Not authenticated/);
    await expect(mint(s, Array.from({ length: 201 }, () => c))).rejects.toThrow(/at most 200/);
    expect(await stickers(s.t)).toHaveLength(0);
  });
});

describe("saleStickers.mint: the caption each sticker prints", () => {
  const setCaption = (s: S, cardId: Id<"cardChecklist">, caption: string) =>
    s.t.run((ctx) => ctx.db.patch(cardId, { stickerCaption: caption }));

  test("is the card's stored caption", async () => {
    const s = await setup();
    await setCaption(s, s.cardA, "#38 Griffey");
    const c = await addCopy(s, { homeId: s.box, minPriceCents: 300 });
    expect(minted(await mint(s, [c])).caption).toBe("#38 Griffey");
  });

  test("a mint of several cards with no stored caption reads the caption word table once", async () => {
    // The table holds ROWS documents. Each uncaptioned card builds its caption from the table, so a
    // reading per card costs ROWS per card; one reading for the batch costs ROWS once. Measured
    // with 5 cards and 40 rows: the shared reading passes at a cap of 80 (fails at 60); a per-card
    // reading is past 120, so CAP sits between with room each way.
    const ROWS = 40;
    const CAP = 120;
    const t = convexTest({ schema, modules, transactionLimits: { documentsRead: CAP } });
    const s = await setup(t);
    const extra = await t.run(async (ctx) => {
      const ids: Id<"cardChecklist">[] = [];
      for (const n of ["3", "4", "5"]) {
        ids.push(
          await ctx.db.insert("cardChecklist", {
            selectorOptionId: s.variant,
            cardNumber: n,
            cardName: `Player ${n}`,
            listingTitle: `Card ${n}`,
            sportId: s.sport,
            platformData: {},
            sortOrder: 0,
            lastUpdated: NOW,
          } as never),
        );
      }
      for (let i = 0; i < ROWS; i++) {
        await ctx.db.insert("captionWords", {
          kind: "abbreviation",
          key: `word ${i}`,
          name: `Word ${i}`,
          short: `W${i}`,
          lastUpdated: NOW,
        });
      }
      return ids;
    });
    const copies: Id<"collectionCopies">[] = [];
    for (const cardId of [s.cardA, s.cardB, ...extra]) {
      copies.push(await addCopy(s, { homeId: s.box, cardId, minPriceCents: 300 }));
    }
    const out = await mint(s, copies);
    expect(out.stickers.map((x) => (x as { refusal?: string }).refusal)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  test("is the dealer's override when they have one, and the card's again once it is cleared", async () => {
    const s = await setup();
    await setCaption(s, s.cardA, "#38 Griffey");
    const c = await addCopy(s, { homeId: s.box, minPriceCents: 300 });
    await s.me.mutation(api.stickerCaptions.set, { cardId: s.cardA, caption: "Gold /50" });
    expect(minted(await mint(s, [c])).caption).toBe("Gold /50");
    await s.me.mutation(api.stickerCaptions.set, { cardId: s.cardA, caption: "  " });
    expect(minted(await mint(s, [c])).caption).toBe("#38 Griffey");
  });

  test("another dealer's override never reaches this dealer's sticker", async () => {
    const s = await setup();
    await setCaption(s, s.cardA, "#38 Griffey");
    const c = await addCopy(s, { homeId: s.box, minPriceCents: 300 });
    await s.t.run((ctx) =>
      ctx.db.insert("stickerCaptions", { ownerId: OTHER, cardId: s.cardA, caption: "Theirs", lastUpdated: NOW }),
    );
    expect(minted(await mint(s, [c])).caption).toBe("#38 Griffey");
  });

  test("a card the backfill has not reached prints the caption generated from it today", async () => {
    const s = await setup();
    const c = await addCopy(s, { homeId: s.box, minPriceCents: 300 });
    const caption = minted(await mint(s, [c])).caption;
    expect(caption.length).toBeGreaterThan(0);
    expect(caption.length).toBeLessThanOrEqual(20);
  });

  test("a card whose caption is over 20 is refused caption_too_long and mints nothing", async () => {
    const s = await setup();
    await setCaption(s, s.cardA, "Dugout Collection Griffey");
    const c = await addCopy(s, { homeId: s.box, minPriceCents: 300 });
    const out = await mint(s, [c]);
    expect(out.stickers).toEqual([{ copyId: c, refusal: "caption_too_long" }]);
    expect(await stickers(s.t)).toHaveLength(0);
  });

  test("no_price comes first, and a dealer's override lets an over-long card print", async () => {
    const s = await setup();
    await setCaption(s, s.cardA, "Dugout Collection Griffey");
    const unpriced = await addCopy(s, { homeId: s.box });
    expect((await mint(s, [unpriced])).stickers).toEqual([{ copyId: unpriced, refusal: "no_price" }]);
    const priced = await addCopy(s, { homeId: s.box2, minPriceCents: 300 });
    await s.me.mutation(api.stickerCaptions.set, { cardId: s.cardA, caption: "Dugout Griffey" });
    expect(minted(await mint(s, [priced])).caption).toBe("Dugout Griffey");
  });

  describe("a copy with its own serial number (NEO-929)", () => {
    const numbered = (s: S, fields: { printRun?: number; stickerCaption?: string }) =>
      s.t.run((ctx) => ctx.db.patch(s.cardA, fields));
    const serial = (s: S, serialNumber: string) => addCopy(s, { homeId: s.box, minPriceCents: 300, serialNumber });

    test("prints it, and each copy of the card its own, on one token", async () => {
      const s = await setup();
      await numbered(s, { printRun: 200 });
      const plain = await addCopy(s, { homeId: s.box, minPriceCents: 300 });
      const out = await mint(s, [await serial(s, "146/200"), await serial(s, "9"), plain]);
      expect(minted(out, 0).caption).toMatch(/ 146\/200$/);
      expect(minted(out, 1).caption).toMatch(/ 9\/200$/);
      expect(minted(out, 2).caption).toMatch(/ \/200$/);
      expect(new Set([0, 1, 2].map((i) => minted(out, i).token)).size).toBe(1);
      expect(await stickers(s.t)).toHaveLength(1);
    });

    test("fills in a hand-edited caption's print run and changes nothing else in it", async () => {
      const s = await setup();
      await numbered(s, { printRun: 200, stickerCaption: "Junior /200" });
      expect(minted(await mint(s, [await serial(s, "146/200")])).caption).toBe("Junior 146/200");
      await numbered(s, { stickerCaption: "Junior" });
      expect(minted(await mint(s, [await serial(s, "147/200")])).caption).toBe("Junior");
    });

    test("a caption stored before NNO was skipped keeps its text, with the serial number filled in", async () => {
      const s = await setup();
      await s.t.run((ctx) => ctx.db.patch(s.cardA, { cardNumber: "NNO", printRun: 200, stickerCaption: "#NNO Trout /200" }));
      expect(minted(await mint(s, [await serial(s, "146/200")])).caption).toBe("#NNO Trout 146/200");
    });

    test("is filled in on a caption that is the last-resort #NNO", async () => {
      const s = await setup();
      // No piece but the number fits 20, so "#NNO /10" is what the generator makes today.
      const cardName = "Diamond Kings Checklist of Many Names";
      await s.t.run((ctx) => ctx.db.patch(s.cardA, { cardNumber: "NNO", cardName, printRun: 10 }));
      const plain = await addCopy(s, { homeId: s.box, minPriceCents: 300 });
      const out = await mint(s, [plain, await serial(s, "4/10")]);
      expect(minted(out, 0).caption).toBe("#NNO /10");
      expect(minted(out, 1).caption).toBe("#NNO 4/10");
    });

    test("is printed when the stored caption was made before the card had its print run", async () => {
      const s = await setup();
      const born = minted(await mint(s, [await addCopy(s, { homeId: s.box, minPriceCents: 300 })])).caption;
      await numbered(s, { printRun: 200, stickerCaption: born });
      expect(minted(await mint(s, [await serial(s, "146/200")])).caption).toMatch(/ 146\/200$/);
    });

    test("prints a full serial number on a card with no print run of its own", async () => {
      const s = await setup();
      expect(minted(await mint(s, [await serial(s, "146/200")])).caption).toMatch(/ 146\/200$/);
      expect(minted(await mint(s, [await serial(s, "146")])).caption).not.toContain("146");
    });

    // NEO-1056 — a stored caption the old drop order made is generated text, not a hand edit.
    test.each([
      ["with the print run", { cardNumber: "1234" }, "Daniels /200", "1234 Daniels 146/200"],
      // The old rule dropped the number here, today's keeps it ("#1234567 Ng PR 25812").
      ["without the print run", { cardNumber: "1234567", cardName: "Ng", unnumberedPrintRun: 25812 }, "Ng PR 25812", "Ng 146/200 PR 25812"],
    ])("an old-order caption made %s is made again with the serial number", async (_, card, stored, printed) => {
      const s = await setup();
      // A card name is said whole, so a short one.
      const cardName = "Daniels";
      await s.t.run((ctx) => ctx.db.patch(s.cardA, { cardName, ...card, printRun: 200, stickerCaption: stored }));
      expect(minted(await mint(s, [await serial(s, "146/200")])).caption).toBe(printed);
    });

    test("a hand edit one character off the old-order caption only has its print run filled in", async () => {
      const s = await setup();
      await s.t.run((ctx) =>
        ctx.db.patch(s.cardA, { cardNumber: "11", cardName: "Daniels", printRun: 200, stickerCaption: "Daniels! /200" }),
      );
      expect(minted(await mint(s, [await serial(s, "146/200")])).caption).toBe("Daniels! 146/200");
    });

    test("a number that can't sit beside the copy's serial number is left off that copy's sticker", async () => {
      const s = await setup();
      // "ABCDEFGHIJKLM /200" is 18; with "146/200" it is 21.
      await s.t.run((ctx) => ctx.db.patch(s.cardA, { cardNumber: "ABCDEFGHIJKLM", cardName: "Soto", printRun: 200 }));
      const plain = await addCopy(s, { homeId: s.box, minPriceCents: 300 });
      const out = await mint(s, [plain, await serial(s, "146/200")]);
      expect(minted(out, 0).caption).toBe("ABCDEFGHIJKLM /200");
      expect(minted(out, 1).caption).toBe("Soto 146/200");
    });

    test("a generated caption with no /N to fill gives way to the card's, which says the print run", async () => {
      const s = await setup();
      // An NNO insert, its print run typed after the caption was stored.
      await s.t.run(async (ctx) => {
        const variant = (await ctx.db.get(s.variant))!;
        const row = (level: string, value: string, parentId: Id<"selectorOptions">) =>
          ctx.db.insert("selectorOptions", {
            level,
            value,
            platformData: {},
            isCustom: false,
            children: [],
            parentId,
            lastUpdated: NOW,
          } as never);
        const inserts = await row("variantType", "Insert", variant.parentId!);
        const dugout = await row("insert", "Dugout Collection", inserts);
        await ctx.db.patch(s.cardA, { selectorOptionId: dugout, cardNumber: "NNO", cardName: "Crow-Armstrong" });
      });
      const born = minted(await mint(s, [await addCopy(s, { homeId: s.box, minPriceCents: 300 })])).caption;
      expect(born).toBe("Crow-Armstrong");
      await numbered(s, { printRun: 200, stickerCaption: born });
      // "Crow-Armstrong 146/200" is 22.
      expect(minted(await mint(s, [await serial(s, "146/200")])).caption).toBe("Crow-Armstrong /200");
    });

    test("leaves the caption alone when it would pass 20, and never refuses the sticker", async () => {
      const s = await setup();
      await numbered(s, { printRun: 200, stickerCaption: "Junior Griffey /200" });
      expect(minted(await mint(s, [await serial(s, "146/200")])).caption).toBe("Junior Griffey /200");
    });

    test("a dealer's own caption prints as typed", async () => {
      const s = await setup();
      await numbered(s, { printRun: 200 });
      const c = await serial(s, "146/200");
      await s.me.mutation(api.stickerCaptions.set, { cardId: s.cardA, caption: "Gold /200" });
      expect(minted(await mint(s, [c])).caption).toBe("Gold /200");
    });
  });

  test("a caption of exactly 20 prints", async () => {
    const s = await setup();
    await setCaption(s, s.cardA, "12345678901234567890");
    const c = await addCopy(s, { homeId: s.box, minPriceCents: 300 });
    expect(minted(await mint(s, [c])).caption).toBe("12345678901234567890");
  });
});

describe("saleStickers.mint: the minimum price to print (applyMinimum)", () => {
  const batch = (s: S, copyIds: Id<"collectionCopies">[]) =>
    s.me.mutation(api.saleStickers.mint, { copyIds, applyMinimum: true });

  test("a batch leaves out a card under the default 90 cents, by its live price before rounding", async () => {
    const s = await setup();
    const under = await addCopy(s, { homeId: s.box, minPriceCents: 89 });
    const at = await addCopy(s, { homeId: s.box, cardId: s.cardB, minPriceCents: 90 });
    const out = await batch(s, [under, at]);
    expect(out.minimumCents).toBe(90);
    expect(out.stickers[0]).toEqual({ copyId: under, refusal: "under_minimum" });
    expect(minted(out, 1)).toMatchObject({ copyId: at, dollars: 1 });
    // Only the card that printed minted a row.
    expect(await stickers(s.t)).toHaveLength(1);
  });

  test("the dealer's own minimum replaces the default, and 0 leaves nothing out", async () => {
    const s = await setup();
    const c = await addCopy(s, { homeId: s.box, minPriceCents: 250 });
    await s.me.mutation(api.userProfile.setMinStickerPrice, { cents: 300 });
    const out = await batch(s, [c]);
    expect(out.minimumCents).toBe(300);
    expect(out.stickers).toEqual([{ copyId: c, refusal: "under_minimum" }]);
    await s.me.mutation(api.userProfile.setMinStickerPrice, { cents: 0 });
    expect(minted(await batch(s, [c]))).toMatchObject({ copyId: c, dollars: 3 });
  });

  test("no price is still no_price, ahead of the minimum", async () => {
    const s = await setup();
    const c = await addCopy(s, { homeId: s.box });
    expect((await batch(s, [c])).stickers).toEqual([{ copyId: c, refusal: "no_price" }]);
  });

  test("a single print, which sends no applyMinimum, is not filtered and says no minimum", async () => {
    const s = await setup();
    const c = await addCopy(s, { homeId: s.box, minPriceCents: 40 });
    const out = await mint(s, [c]);
    expect(out.minimumCents).toBeUndefined();
    expect(minted(out)).toMatchObject({ copyId: c, dollars: 1 });
  });
});
