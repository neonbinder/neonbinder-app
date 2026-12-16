/**
 * NEO-831 — the catalog side of the sticker caption: born with the card
 * (`addCustomCard`), rebuilt by the walk's rebuild (`rebuildListingText`) and
 * never a retitle, typed through `updateCard` (refused blank or over 20, never
 * a control character), returned by the strict `getCardChecklist` validator,
 * and the pink `captionOverLimit` item (blue is a note on the field, never an
 * item).
 */
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { deriveCardAttention, parallelBuildHold } from "./features/cardAttention";
import { newStoredCardReadCache } from "./storedCardTitle";
import { rebuildListingText } from "./tidyListingText";
import { captionLevel } from "./lib/stickerCaption";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import { addPlayer, printCard, seedTidyWorld, stampGeneratedTitle } from "../lib/testing/tidy-world";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin_neo831_caption", role: "admin" };
type T = ReturnType<typeof convexTest>;
const live: T[] = [];
const newT = () => {
  const t = convexTest(schema, modules);
  live.push(t);
  return t;
};
afterEach(async () => {
  for (const t of live.splice(0)) await cancelScheduled(t);
});

const get = (t: T, id: Id<"cardChecklist">) => t.run((ctx) => ctx.db.get(id));

async function sotoCard(t: T, extra: Record<string, unknown> = {}) {
  return t.run(async (ctx) => {
    const w = await seedTidyWorld(ctx);
    const soto = await addPlayer(ctx, w, "Juan Soto");
    const id = await printCard(ctx, w, {
      number: "52",
      pendingPlayerNames: [],
      extra: { playerIds: [soto], playerLinks: [{ playerId: soto, nameOnCard: "Juan Soto" }], ...extra },
    });
    return { w, id, soto };
  });
}

describe("the caption is born with the card", () => {
  test("addCustomCard writes the generated caption", async () => {
    const t = newT();
    const leafId = await t.run(async (ctx) => (await seedTidyWorld(ctx)).base);
    const id = await t.withIdentity(ADMIN).mutation(api.selectorOptions.addCustomCard, {
      selectorOptionId: leafId,
      cardNumber: "38",
      cardName: "Checklist",
    });
    const card = (await get(t, id))!;
    expect(card.stickerCaption).toBeTruthy();
    expect(captionLevel(card.stickerCaption!)).not.toBe("fix");
    expect(card.stickerCaption).toContain("38");
  });

  // NEO-855 (Jason, 2026-12-16): "There should be no difference between varaints."
  test.each(["Promo", "Mail-In", "Insert", "Parallel"])(
    "a card on a row under a %s type is captioned with the row's name, the same for every type",
    async (type) => {
      const t = newT();
      const { typeId, rowId } = await t.run(async (ctx) => {
        const set = (await ctx.db.get((await seedTidyWorld(ctx)).base))!.parentId!;
        const option = (level: "variantType" | "insert", value: string, parentId: Id<"selectorOptions">) =>
          ctx.db.insert("selectorOptions", { level, value, parentId, platformData: {}, children: [], lastUpdated: 1 });
        const typeId = await option("variantType", type, set);
        return { typeId, rowId: await option("insert", "Stars", typeId) };
      });
      const add = (selectorOptionId: Id<"selectorOptions">) =>
        t.withIdentity(ADMIN).mutation(api.selectorOptions.addCustomCard, { selectorOptionId, cardNumber: "7", cardName: "Cy" });
      expect((await get(t, await add(rowId)))!.stickerCaption).toBe("Star #7 Cy");
      // A card sitting directly on a type with no row of its own says the type.
      if (type === "Promo" || type === "Mail-In") {
        expect((await get(t, await add(typeId)))!.stickerCaption).toBe(`${type} #7 Cy`);
      }
    },
  );
});

describe("rebuildListingText", () => {
  test("writes the caption into the patch and is never a retitle", async () => {
    const t = newT();
    const { id } = await sotoCard(t);
    await t.run((ctx) => stampGeneratedTitle(ctx, id));
    const card = (await get(t, id))!;
    const patch: Partial<Doc<"cardChecklist">> = {};
    const res = await t.run((ctx) => rebuildListingText(ctx, card, patch, newStoredCardReadCache()));
    expect(res.titleChanged).toBe(false);
    expect(patch.stickerCaption).toBe("Chrome #52 Soto");
    expect(patch.listingTitle).toBeUndefined();
  });

  test("leaves a caption the call already sets, and a card that already has it", async () => {
    const t = newT();
    const { id } = await sotoCard(t, { stickerCaption: "Chrome #52 Soto" });
    const card = (await get(t, id))!;
    const same: Partial<Doc<"cardChecklist">> = {};
    await t.run((ctx) => rebuildListingText(ctx, card, same, newStoredCardReadCache()));
    expect("stickerCaption" in same).toBe(false);
    const typed: Partial<Doc<"cardChecklist">> = { stickerCaption: "Typed" };
    await t.run((ctx) => rebuildListingText(ctx, card, typed, newStoredCardReadCache()));
    expect(typed.stickerCaption).toBe("Typed");
  });
});

describe("updateCard — stickerCaption", () => {
  test("keeps a typed caption (squashed), moves lastUpdated, and queues no retitle", async () => {
    const t = newT();
    const { id } = await sotoCard(t, { stickerCaption: "Chrome #52 Soto" });
    const before = (await get(t, id))!;
    await t.withIdentity(ADMIN).mutation(api.selectorOptions.updateCard, {
      id,
      stickerCaption: "  Soto   Gold  ",
    });
    const after = (await get(t, id))!;
    expect(after.stickerCaption).toBe("Soto Gold");
    expect(after.lastUpdated).toBeGreaterThan(before.lastUpdated);
    expect(after.listingTitle).toBe(before.listingTitle);
    const outbox = await t.run((ctx) => ctx.db.query("listingOutbox").collect());
    expect(outbox).toEqual([]);
  });

  test("refuses blank, over 20 and control characters, and writes nothing", async () => {
    const t = newT();
    const { id } = await sotoCard(t, { stickerCaption: "Chrome #52 Soto" });
    const attempt = async (stickerCaption: string) =>
      String(
        await t
          .withIdentity(ADMIN)
          .mutation(api.selectorOptions.updateCard, { id, stickerCaption })
          .then(
            () => "",
            (e: unknown) => (e as { data?: unknown }).data ?? e,
          ),
      );
    expect(await attempt("   ")).toContain("Caption can't be blank.");
    expect(await attempt("x".repeat(21))).toContain("Caption is 21 characters; the limit is 20.");
    expect(await attempt("a​b")).toContain("one line");
    expect((await get(t, id))!.stickerCaption).toBe("Chrome #52 Soto");
    // Exactly 20 is kept.
    await t.withIdentity(ADMIN).mutation(api.selectorOptions.updateCard, { id, stickerCaption: "y".repeat(20) });
    expect((await get(t, id))!.stickerCaption).toBe("y".repeat(20));
  });

  test("the walk's rebuild keeps the caption the call sets and rebuilds it otherwise", async () => {
    const t = newT();
    const { id } = await sotoCard(t, { stickerCaption: "Hand edited" });
    await t.withIdentity(ADMIN).mutation(api.selectorOptions.updateCard, {
      id,
      regenerateListing: true,
      stickerCaption: "Mine",
    });
    expect((await get(t, id))!.stickerCaption).toBe("Mine");
    await t.withIdentity(ADMIN).mutation(api.selectorOptions.updateCard, { id, regenerateListing: true });
    expect((await get(t, id))!.stickerCaption).toBe("Chrome #52 Soto");
  });
});

describe("getCardChecklist", () => {
  test("a row carrying a caption passes the strict returns validator", async () => {
    const t = newT();
    const { id, w } = await sotoCard(t, { stickerCaption: "Chrome #52 Soto" });
    const cards = await t.withIdentity(ADMIN).query(api.selectorOptions.getCardChecklist, {
      selectorOptionId: w.base,
    });
    expect(cards.find((c) => c._id === id)?.stickerCaption).toBe("Chrome #52 Soto");
  });
});

describe("captionOverLimit attention", () => {
  test("a stored caption over 20 is pink, joins the pink readers, and counts its length", () => {
    const row = { stickerCaption: "x".repeat(21), cardName: "Juan Soto", playerIds: ["p"], teamNoneConfirmedAt: 1 };
    const attention = deriveCardAttention(row);
    expect(attention.level).toBe("fix");
    expect(attention.items).toContainEqual({ level: "fix", kind: "captionOverLimit", length: 21 });
    expect(parallelBuildHold(row)).toBe("fix");
  });

  test("16 to 20 characters is a note on the field only: no item, no walk", () => {
    for (const length of [16, 20]) {
      const row = { stickerCaption: "x".repeat(length), cardName: "Juan Soto", playerIds: ["p"], teamNoneConfirmedAt: 1 };
      expect(deriveCardAttention(row)).toEqual({ level: "none", items: [] });
      expect(parallelBuildHold(row)).toBeNull();
    }
  });

  test("no caption raises nothing", () => {
    expect(
      deriveCardAttention({ cardName: "Juan Soto", playerIds: ["p"], teamNoneConfirmedAt: 1 }).items,
    ).toEqual([]);
  });
});
