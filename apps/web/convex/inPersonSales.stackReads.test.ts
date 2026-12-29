/**
 * NEO-831 — the buyer's `stack` is a subscribed, public query, so what it reads
 * is a budget (CLAUDE.md, "A subscribed query stays small"). A dealer holding
 * many slabs of one card is realistic: every slab sticker resolves through the
 * owner's lines of that card. Two things keep that small and neither may move
 * an answer:
 *
 *   - the per-(owner, card) work (lines, boxes, variant price, photo) is read
 *     once per `stack` call (`StickerMemo`), not once per sticker;
 *   - a slab sticker's own group (grader + cert) filters the lines BEFORE the
 *     box read, so it reads only its own line's box.
 *
 * The answers pinned here are the same with and without the memo; the read
 * count is pinned by bisecting convex-test's `documentsRead` cap.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { resolveSticker, resolveStickerToken, StickerMemo } from "./lib/saleStickerResolve";
import {
  addCopy,
  NOW,
  OTHER_SELLER,
  SELLER,
  SELLER_USERNAME,
  seedInPersonWorld,
  stickerFor,
  type InPersonWorld,
} from "../lib/testing/in-person-world";

const modules = (
  import.meta as unknown as { glob: (pattern: string) => Record<string, () => Promise<unknown>> }
).glob("./**/*.*s");

const SLABS = 25;
const RAW_LINES = 5;
const CONDITIONS = ["Mint", "Near Mint", "Excellent", "Very Good", "Good"] as const;

/**
 * One card held as `SLABS` PSA slabs (each its own line, spread over three
 * boxes, one in person) plus `RAW_LINES` raw lines and a binder line: 31 lines.
 * Returns one sticker token per slab and one for the raw group.
 */
async function slabWorld() {
  // The cap is read when each transaction starts, so it is lifted while the world is seeded
  // and lowered to the number under test just before the one `stack` run.
  const limits = { documentsRead: 1_000_000 };
  const t = convexTest({ schema, modules, transactionLimits: limits });
  const w = await seedInPersonWorld(t);
  const homes = [w.box, w.box2, w.table];
  const slabCopies: Id<"collectionCopies">[] = [];
  for (let i = 0; i < SLABS; i++) {
    slabCopies.push(
      await addCopy(w, w.cardA, {
        homeId: homes[i % homes.length],
        grading: { grader: "PSA", grade: "10", cert: `cert${i}` },
        minPriceCents: 1000 + i * 100,
      }),
    );
  }
  const rawCopies: Id<"collectionCopies">[] = [];
  for (let i = 0; i < RAW_LINES; i++) {
    rawCopies.push(
      await addCopy(w, w.cardA, { homeId: homes[i % homes.length], condition: CONDITIONS[i], minPriceCents: 300 + i * 50 }),
    );
  }
  await addCopy(w, w.cardA, { homeId: w.binder, condition: "Poor", minPriceCents: 9900 });
  const slabTokens: string[] = [];
  for (const copyId of slabCopies) slabTokens.push(await stickerFor(w, copyId));
  const rawToken = await stickerFor(w, rawCopies[0]);
  return { w, limits, slabCopies, rawCopies, slabTokens, rawToken };
}

/** A live front photo on a line, the way a saved photo reads. */
async function photo(w: InPersonWorld, copyId: Id<"collectionCopies">, token: string) {
  await w.t.run(async (ctx) => {
    await ctx.db.insert("collectionCopyPhotos", {
      ownerId: SELLER,
      copyId,
      side: "front",
      token,
      contentType: "image/jpeg",
      imageBytes: 1,
      thumbBytes: 1,
      status: "live",
      since: NOW,
    });
    await ctx.db.patch(copyId, { hasPhotos: true });
  });
}

describe("stack: the memo and the early group filter move no answer", () => {
  test("a stack answers the same as each sticker resolved alone, misses and duplicates included", async () => {
    const { w, slabCopies, slabTokens, rawToken } = await slabWorld();
    // Another card, a line that is gone, a photo on one slab and on a raw line.
    const bToken = await stickerFor(w, await addCopy(w, w.cardB, { homeId: w.table, quantity: 2, minPriceCents: 700 }));
    await photo(w, slabCopies[3], "photoslab3");
    const goneCopy = slabCopies[7];
    await w.t.run((ctx) => ctx.db.delete(goneCopy));

    const tokens = [slabTokens[0], slabTokens[3], rawToken, bToken, slabTokens[0], "Zz9_-Yy8Xx7W", "nope", slabTokens[7], slabTokens[24]];
    const rows = await w.t.query(api.inPersonSales.stack, { username: SELLER_USERNAME, tokens });

    // The reference: every token resolved alone (its own memo), then shaped like a stack row.
    const alone = await w.t.run(async (ctx) => {
      const out: Record<string, unknown> = {};
      for (const token of new Set(tokens)) {
        const r = await resolveStickerToken(ctx, token);
        out[token] =
          r === null
            ? null
            : {
                kept: r.kept.map((k) => k._id),
                quantity: r.quantity,
                priceCents: r.priceCents,
                front: r.frontPhoto ?? null,
              };
      }
      return out;
    });
    for (let i = 0; i < tokens.length; i++) {
      const row = rows[i];
      expect(row.token).toBe(tokens[i]);
      const ref = alone[tokens[i]] as { quantity: number; priceCents: number | null; front: { thumbUrl: string } | null } | null | undefined;
      if (ref === null || ref === undefined || ref.priceCents === null) {
        expect(row.state).toBe("gone");
      } else {
        expect(row).toMatchObject({ state: "card", dollars: ref.priceCents / 100, available: ref.quantity });
        if (ref.front !== null) expect(row).toMatchObject({ thumbUrl: ref.front.thumbUrl });
        else expect(row).not.toHaveProperty("thumbUrl");
      }
    }
    // Spot values: slab 0 is one line at $10, slab 3 carries its photo, the deleted slab and junk are gone.
    expect(rows[0]).toMatchObject({ state: "card", dollars: 10, available: 1 });
    expect(rows[1]).toMatchObject({ state: "card", dollars: 13, available: 1 });
    expect(rows[1]).toHaveProperty("thumbUrl");
    expect(rows[2]).toMatchObject({ state: "card", available: RAW_LINES });
    expect(rows[3]).toMatchObject({ state: "card", dollars: 7, available: 2 });
    expect(rows[4]).toEqual(rows[0]);
    expect(rows[5]).toEqual({ token: "Zz9_-Yy8Xx7W", state: "gone" });
    expect(rows[7]).toEqual({ token: slabTokens[7], state: "gone" });
    expect(rows[8]).toMatchObject({ state: "card", dollars: 34 });
  });

  test("resolveSticker with one shared memo equals resolveSticker with none, for every sticker", async () => {
    const { w, slabCopies, slabTokens, rawToken } = await slabWorld();
    await photo(w, slabCopies[0], "photoslab0");
    await photo(w, slabCopies[1], "photoslab1");
    const tokens = [rawToken, ...slabTokens];
    const [shared, fresh] = await w.t.run(async (ctx) => {
      const memo = new StickerMemo();
      const a: unknown[] = [];
      const b: unknown[] = [];
      for (const token of tokens) {
        const sticker = (await ctx.db
          .query("saleStickers")
          .withIndex("by_token", (q) => q.eq("token", token))
          .first())!;
        a.push(await resolveSticker(ctx, sticker, memo));
        b.push(await resolveSticker(ctx, sticker));
      }
      return [a, b];
    });
    expect(shared).toEqual(fresh);
    // Not vacuous: the raw group holds its five lines in lowering order, a slab its one.
    const raw = shared[0] as { kept: unknown[]; quantity: number };
    expect(raw.kept).toHaveLength(RAW_LINES);
    expect(raw.quantity).toBe(RAW_LINES);
    expect((shared[1] as { kept: unknown[]; frontPhoto?: unknown }).kept).toHaveLength(1);
    expect((shared[1] as { frontPhoto?: unknown }).frontPhoto).toBeDefined();
  });
});

describe("one memo across two sellers", () => {
  test("each seller's sticker of one card resolves from their own lines, homes and common price", async () => {
    const w = await seedInPersonWorld(convexTest({ schema, modules }));
    // Unpriced lines, so each sticker prices at its own seller's common price of the variant.
    await w.t.run(async (ctx) => {
      const theirs = await ctx.db
        .query("variantCommonPrices")
        .withIndex("by_owner_and_variant", (q) => q.eq("ownerId", OTHER_SELLER).eq("variantId", w.variant))
        .unique();
      await ctx.db.patch(theirs!._id, { priceCents: 900 });
    });
    const mine = await addCopy(w, w.cardA, { homeId: w.box });
    const theirCopy = (
      await w.them.mutation(api.collection.addLineItem, {
        cardId: w.cardA,
        details: { quantity: 1, condition: "Near Mint", homeId: w.theirBox },
      })
    ).copyId as Id<"collectionCopies">;
    const tokens = [
      await stickerFor(w, mine),
      ((await w.them.mutation(api.saleStickers.mint, { copyIds: [theirCopy] })).stickers[0] as { token: string }).token,
    ];
    // A stray line of theirs that points at my box, which is no box of theirs: it never counts.
    await w.t.run(async (ctx) => {
      const { _id, _creationTime, ...copy } = (await ctx.db.get(theirCopy))!;
      await ctx.db.insert("collectionCopies", { ...copy, homeId: w.box });
    });
    const [shared, fresh] = await w.t.run(async (ctx) => {
      const memo = new StickerMemo();
      const a = [];
      const b = [];
      for (const token of tokens) {
        const sticker = (await ctx.db
          .query("saleStickers")
          .withIndex("by_token", (q) => q.eq("token", token))
          .first())!;
        a.push(await resolveSticker(ctx, sticker, memo));
        b.push(await resolveSticker(ctx, sticker));
      }
      return [a, b];
    });
    expect(shared).toEqual(fresh);
    expect(shared.map((r) => [r?.ownerId, r?.quantity, r?.priceCents])).toEqual([
      [SELLER, 1, 300],
      [OTHER_SELLER, 1, 900],
    ]);
  });
});

describe("stack: reads for many stickers of one card", () => {
  // Measured by bisecting the cap on the 25-slab world (31 lines of one card, three boxes and a
  // binder, 25 stickers): the one `stack` run reads 66 documents now (passes at 66, fails at 65),
  // against 955 before the memo and the early group filter (25 x sticker + card + 31 lines + its
  // boxes + variant price). 25 stickers of 25 distinct cards read the same 180 as ever. The cap
  // sits above the measure with room for a photo read, far below the old read.
  const READ_CAP = 100;
  const TOO_TIGHT = 60;

  test("25 slab stickers of one card read the card's lines once: under a hundred documents", async () => {
    const { w, limits, slabTokens } = await slabWorld();
    limits.documentsRead = READ_CAP;
    const rows = await w.t.query(api.inPersonSales.stack, { username: SELLER_USERNAME, tokens: slabTokens });
    expect(rows.every((r) => r.state === "card")).toBe(true);
    expect(rows.map((r) => (r.state === "card" ? r.available : 0))).toEqual(Array(SLABS).fill(1));
  });

  test("the cap is not slack: the same stack fails at a lower cap", async () => {
    const { w, limits, slabTokens } = await slabWorld();
    limits.documentsRead = TOO_TIGHT;
    await expect(w.t.query(api.inPersonSales.stack, { username: SELLER_USERNAME, tokens: slabTokens })).rejects.toThrow();
  });
});
