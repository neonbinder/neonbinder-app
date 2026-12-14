/**
 * NEO-831 — `stickerCaptions`: a dealer's own caption for a card's price sticker.
 *
 * Only a dealer holding a copy can set one; it is squashed to one line and
 * refused over 20 characters ("do not allow any saves over 20"); a blank save
 * deletes it so the card's caption shows again; and the reset paths drain it.
 */
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

// Rule 3 grades a card's own caption from the generator's live result; a test can pin that result.
const generated = vi.hoisted(() => ({ forced: null as null | { caption: string; level: "clean" | "check" | "fix" } }));
vi.mock("./lib/stickerCaption", async (importOriginal) => {
  const real = await importOriginal<typeof import("./lib/stickerCaption")>();
  return {
    ...real,
    stickerCaptionResult: (inputs: Parameters<typeof real.stickerCaptionResult>[0]) =>
      generated.forced ?? real.stickerCaptionResult(inputs),
  };
});

const modules = (
  import.meta as unknown as { glob: (pattern: string) => Record<string, () => Promise<unknown>> }
).glob("./**/*.*s");

const OWNER = "dealer_captions_001";
const OTHER = "dealer_captions_002";
const NOW = 1_700_000_000_000;

afterEach(() => {
  vi.unstubAllEnvs();
  generated.forced = null;
});

async function setup() {
  const t = convexTest(schema, modules);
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
    const card = await ctx.db.insert("cardChecklist", {
      selectorOptionId: variant,
      cardNumber: "1",
      cardName: "Player One",
      listingTitle: "Card 1",
      stickerCaption: "#1 One",
      sportId: sport,
      platformData: {},
      sortOrder: 0,
      lastUpdated: NOW,
    } as never);
    const box = await ctx.db.insert("collectionContainers", {
      ownerId: OWNER,
      kind: "box",
      name: "Box",
      lastUpdated: NOW,
    } as never);
    return { set, variant, card, box };
  });
  const hold = (ownerId = OWNER) =>
    t.run((ctx) =>
      ctx.db.insert("collectionCopies", {
        ownerId,
        cardId: seed.card,
        homeId: seed.box,
        variantId: seed.variant,
        setId: seed.set,
        quantity: 1,
        lastUpdated: NOW,
      } as never),
    );
  const rows = () => t.run((ctx) => ctx.db.query("stickerCaptions").collect());
  return { t, me: t.withIdentity({ subject: OWNER }), other: t.withIdentity({ subject: OTHER }), hold, rows, ...seed };
}

describe("stickerCaptions.set", () => {
  test("saves a caption for a card the dealer holds, squashed to one line, and forCard reads it as theirs", async () => {
    const s = await setup();
    await s.hold();
    await s.me.mutation(api.stickerCaptions.set, { cardId: s.card, caption: "  Gold \n /50 " });
    expect(await s.me.query(api.stickerCaptions.forCard, { cardId: s.card })).toEqual({
      caption: "Gold /50",
      override: true,
      level: "clean",
    });
    const [row] = await s.rows();
    expect(row).toMatchObject({ ownerId: OWNER, cardId: s.card, caption: "Gold /50" });
  });

  test("saving again patches the one row", async () => {
    const s = await setup();
    await s.hold();
    await s.me.mutation(api.stickerCaptions.set, { cardId: s.card, caption: "Gold /50" });
    await s.me.mutation(api.stickerCaptions.set, { cardId: s.card, caption: "Gold /25" });
    expect((await s.rows()).map((r) => r.caption)).toEqual(["Gold /25"]);
  });

  test("a caption of exactly 20 saves; 21 is refused with the limit and writes nothing", async () => {
    const s = await setup();
    await s.hold();
    await s.me.mutation(api.stickerCaptions.set, { cardId: s.card, caption: "12345678901234567890" });
    await expect(
      s.me.mutation(api.stickerCaptions.set, { cardId: s.card, caption: "123456789012345678901" }),
    ).rejects.toThrow("Caption is 21 characters; the limit is 20.");
    expect((await s.rows()).map((r) => r.caption)).toEqual(["12345678901234567890"]);
  });

  test("a blank caption clears the override, so the card's caption shows again", async () => {
    const s = await setup();
    await s.hold();
    await s.me.mutation(api.stickerCaptions.set, { cardId: s.card, caption: "Gold /50" });
    await s.me.mutation(api.stickerCaptions.set, { cardId: s.card, caption: "   " });
    expect(await s.rows()).toEqual([]);
    expect(await s.me.query(api.stickerCaptions.forCard, { cardId: s.card })).toEqual({
      caption: "#1 One",
      override: false,
      level: "clean",
    });
    // Clearing what is not there is fine.
    await s.me.mutation(api.stickerCaptions.set, { cardId: s.card, caption: "" });
  });

  test("a caption of only a hidden character is refused, not treated as blank", async () => {
    const s = await setup();
    await s.hold();
    await s.me.mutation(api.stickerCaptions.set, { cardId: s.card, caption: "Gold /50" });
    await expect(
      s.me.mutation(api.stickerCaptions.set, { cardId: s.card, caption: "​" }),
    ).rejects.toThrow(/no control or hidden characters/);
    expect((await s.rows()).map((r) => r.caption)).toEqual(["Gold /50"]);
  });

  test("a dealer who holds no copy cannot set one, and another dealer's copy does not count", async () => {
    const s = await setup();
    await expect(s.me.mutation(api.stickerCaptions.set, { cardId: s.card, caption: "Gold" })).rejects.toThrow(
      /Add this card to a box/,
    );
    await s.hold(OTHER);
    await expect(s.me.mutation(api.stickerCaptions.set, { cardId: s.card, caption: "Gold" })).rejects.toThrow(
      /Add this card to a box/,
    );
    expect(await s.rows()).toEqual([]);
  });

  test("an override is the dealer's own: another dealer reads the card's caption", async () => {
    const s = await setup();
    await s.hold();
    await s.hold(OTHER);
    await s.me.mutation(api.stickerCaptions.set, { cardId: s.card, caption: "Gold /50" });
    expect(await s.other.query(api.stickerCaptions.forCard, { cardId: s.card })).toEqual({
      caption: "#1 One",
      override: false,
      level: "clean",
    });
  });
});

describe("stickerCaptions.forCard", () => {
  test("a card with no stored caption reads the one generated from it today", async () => {
    const s = await setup();
    await s.t.run((ctx) => ctx.db.patch(s.card, { stickerCaption: undefined }));
    const read = await s.me.query(api.stickerCaptions.forCard, { cardId: s.card });
    expect(read?.override).toBe(false);
    expect(read?.caption.length).toBeGreaterThan(0);
  });

  test("grades the caption it returns: clean to 15, blue 16 to 20, pink over 20", async () => {
    const s = await setup();
    await s.t.run((ctx) => ctx.db.patch(s.card, { stickerCaption: "1234567890123456" }));
    expect((await s.me.query(api.stickerCaptions.forCard, { cardId: s.card }))?.level).toBe("check");
    await s.t.run((ctx) => ctx.db.patch(s.card, { stickerCaption: "123456789012345678901" }));
    expect((await s.me.query(api.stickerCaptions.forCard, { cardId: s.card }))?.level).toBe("fix");
    await s.hold();
    await s.me.mutation(api.stickerCaptions.set, { cardId: s.card, caption: "12345678901234567890" });
    expect(await s.me.query(api.stickerCaptions.forCard, { cardId: s.card })).toMatchObject({
      override: true,
      level: "check",
    });
  });

  test("Rule 3: a stored caption that is still what the generator makes takes the generator's level, even at 15 or fewer", async () => {
    const s = await setup();
    generated.forced = { caption: "#1 One", level: "check" };
    expect(await s.me.query(api.stickerCaptions.forCard, { cardId: s.card })).toMatchObject({
      caption: "#1 One",
      override: false,
      level: "check",
    });
  });

  test("Rule 3: a hand-edited caption is graded by length only, and so is a dealer's own", async () => {
    const s = await setup();
    generated.forced = { caption: "#1 One", level: "check" };
    await s.t.run((ctx) => ctx.db.patch(s.card, { stickerCaption: "Gold /50" }));
    expect((await s.me.query(api.stickerCaptions.forCard, { cardId: s.card }))?.level).toBe("clean");
    await s.hold();
    await s.me.mutation(api.stickerCaptions.set, { cardId: s.card, caption: "#1 One" });
    expect((await s.me.query(api.stickerCaptions.forCard, { cardId: s.card }))?.level).toBe("clean");
  });

  test("a gone card reads null", async () => {
    const s = await setup();
    await s.t.run((ctx) => ctx.db.delete(s.card));
    expect(await s.me.query(api.stickerCaptions.forCard, { cardId: s.card })).toBeNull();
  });
});

describe("stickerCaptions: auth and reset", () => {
  test("an anonymous caller is refused and nothing is written", async () => {
    const s = await setup();
    await s.hold();
    await expect(s.t.query(api.stickerCaptions.forCard, { cardId: s.card })).rejects.toThrow(/Not authenticated/);
    await expect(s.t.mutation(api.stickerCaptions.set, { cardId: s.card, caption: "Gold" })).rejects.toThrow(
      /Not authenticated/,
    );
    expect(await s.rows()).toEqual([]);
  });

  test("the scoped reset's listing batch drains every dealer's captions", async () => {
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
    const s = await setup();
    await s.t.run(async (ctx) => {
      await ctx.db.insert("stickerCaptions", { ownerId: OWNER, cardId: s.card, caption: "A", lastUpdated: NOW });
      await ctx.db.insert("stickerCaptions", { ownerId: OTHER, cardId: s.card, caption: "B", lastUpdated: NOW });
    });
    const out = await s.t.mutation(internal.selectorOptions.resetMarketplaceListingBatch, {});
    expect(out.deleted).toBe(2);
    expect(await s.rows()).toEqual([]);
  });
});
