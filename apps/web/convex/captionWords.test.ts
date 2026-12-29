/**
 * NEO-856 — the sticker caption word table (convex/captionWords.ts): the list,
 * the two savers and remove with every refusal they say, the starting rows,
 * and the readers that put the table, and a player's own short caption name
 * (`players.shortCaptionName`), into a stored card's caption.
 *
 * The admin gate of the public functions is pinned in
 * `publicFunctionAuth.test.ts`; a player's short caption name saves in
 * `players.shortCaptionName.test.ts` and merges in `playerMerge.test.ts`; the
 * reset's drain in `resetSetBuilderData.test.ts`.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import { addPlayer, printCard, seedTidyWorld } from "../lib/testing/tidy-world";
import { captionWordsForStoredCard, listingInputsForStoredCard, newStoredCardReadCache } from "./storedCardTitle";
import { rebuildListingText } from "./tidyListingText";
import { stickerCaptionOf } from "./stickerCaptions";
import { planCaption } from "./backfillStickerCaptions";
import { stickerCaptionFor } from "./lib/stickerCaption";
import { MAX_CAPTION_WORDS } from "./lib/captionWords";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_caption_admin", role: "admin" };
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
const admin = (t: T) => t.withIdentity(ADMIN);
const rows = (t: T) => t.run((ctx) => ctx.db.query("captionWords").collect());
const refusal = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return (e as { data?: string }).data ?? String(e);
  }
  throw new Error("expected a refusal");
};

describe("the savers", () => {
  test("an abbreviation and a droppable word are listed, each list by name", async () => {
    const t = newT();
    await admin(t).mutation(api.captionWords.saveAbbreviation, { name: "Diamond Kings", short: "DK" });
    await admin(t).mutation(api.captionWords.saveAbbreviation, { name: "Chrome Refractor", short: "CR" });
    await admin(t).mutation(api.captionWords.saveDroppable, { name: "Refractors" });
    await admin(t).mutation(api.captionWords.saveDroppable, { name: "Dual" });

    const list = await admin(t).query(api.captionWords.list, {});
    expect(list.abbreviations.map((r) => [r.name, r.short])).toEqual([
      ["Chrome Refractor", "CR"],
      ["Diamond Kings", "DK"],
    ]);
    expect(list.droppable.map((r) => r.name)).toEqual(["Dual", "Refractors"]);
    expect(list).not.toHaveProperty("players");
    // The key is the name as a caption reads it.
    expect((await rows(t)).map((r) => r.key).sort()).toEqual(["chrome refractor", "diamond king", "dual", "refractor"]);
  });

  test("an edit with an id changes that row and keeps one row", async () => {
    const t = newT();
    await admin(t).mutation(api.captionWords.saveAbbreviation, { name: "Diamond King", short: "DK" });
    const [row] = await rows(t);
    await admin(t).mutation(api.captionWords.saveAbbreviation, { id: row._id, name: "Diamond Kings", short: "DKs" });
    const after = await rows(t);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ name: "Diamond Kings", short: "DKs", key: "diamond king" });
    // Saved again unchanged (the same key held by itself) is not a clash.
    await admin(t).mutation(api.captionWords.saveAbbreviation, { id: row._id, name: "Diamond Kings", short: "DKs" });
  });

  test.each([
    ["a blank name", { name: "   ", short: "DK" }, "The name can't be blank."],
    ["a name with a control character", { name: "Diamond\u0007King", short: "DK" }, "The name can't hold line breaks or control characters."],
    ["a name over 60", { name: "x".repeat(61), short: "DK" }, "The name is at most 60 characters."],
    ["a blank short text", { name: "Diamond King", short: " " }, "The short text can't be blank."],
    ["a short text with a line break", { name: "Diamond King", short: "D\nK" }, "The short text can't hold line breaks or control characters."],
    ["a short text over 15", { name: "x".repeat(40), short: "y".repeat(16) }, "The short text is at most 15 characters."],
    ["a short text not shorter than the name", { name: "Gold", short: "Gold" }, `"Gold" isn't shorter than "Gold", so it wouldn't shorten anything.`],
  ])("saveAbbreviation refuses %s", async (_label, args, message) => {
    const t = newT();
    expect(await refusal(admin(t).mutation(api.captionWords.saveAbbreviation, args))).toBe(message);
    expect(await rows(t)).toEqual([]);
  });

  test("a name another abbreviation already holds is refused, naming it (singular or plural, any case)", async () => {
    const t = newT();
    await admin(t).mutation(api.captionWords.saveAbbreviation, { name: "Diamond King", short: "DK" });
    expect(await refusal(admin(t).mutation(api.captionWords.saveAbbreviation, { name: "DIAMOND KINGS", short: "D" }))).toBe(
      'There is already an abbreviation for "Diamond King".',
    );
    // Editing another row onto the held key is refused too.
    await admin(t).mutation(api.captionWords.saveAbbreviation, { name: "Gold Standard", short: "GS" });
    const gold = (await rows(t)).find((r) => r.key === "gold standard")!;
    expect(
      await refusal(admin(t).mutation(api.captionWords.saveAbbreviation, { id: gold._id, name: "Diamond King", short: "DK" })),
    ).toContain("There is already an abbreviation");
    expect(await rows(t)).toHaveLength(2);
  });

  test("a droppable word is one word, and a word a row holds is refused", async () => {
    const t = newT();
    expect(await refusal(admin(t).mutation(api.captionWords.saveDroppable, { name: "Dual Refractor" }))).toBe(
      "A droppable word is one word, with no spaces.",
    );
    expect(await refusal(admin(t).mutation(api.captionWords.saveDroppable, { name: " " }))).toBe("The word can't be blank.");
    await admin(t).mutation(api.captionWords.saveDroppable, { name: "Dual" });
    expect(await refusal(admin(t).mutation(api.captionWords.saveDroppable, { name: "duals" }))).toBe(
      'There is already a droppable word for "Dual".',
    );
  });

  test("an id of another kind, or a row that is gone, is refused", async () => {
    const t = newT();
    await admin(t).mutation(api.captionWords.saveDroppable, { name: "Dual" });
    const [droppable] = await rows(t);
    expect(
      await refusal(admin(t).mutation(api.captionWords.saveAbbreviation, { id: droppable._id, name: "Diamond King", short: "DK" })),
    ).toBe("That word is in a different list. Refresh and try again.");
    await admin(t).mutation(api.captionWords.remove, { id: droppable._id });
    expect(await rows(t)).toEqual([]);
    expect(await refusal(admin(t).mutation(api.captionWords.saveDroppable, { id: droppable._id, name: "Dual" }))).toBe(
      "That word is gone. Refresh and try again.",
    );
    // Removing a row that is already gone is a no-op, not an error.
    await admin(t).mutation(api.captionWords.remove, { id: droppable._id });
  });

  test("the table holds at most 200 rows; an edit past it still works", async () => {
    const t = newT();
    await t.run(async (ctx) => {
      for (let i = 0; i < MAX_CAPTION_WORDS; i++) {
        await ctx.db.insert("captionWords", { kind: "droppable", key: `word${i}`, name: `word${i}`, lastUpdated: 1 });
      }
    });
    expect(await refusal(admin(t).mutation(api.captionWords.saveDroppable, { name: "extra" }))).toBe(
      "There are already 200 caption words. Remove one before adding another.",
    );
    const [first] = await rows(t);
    await admin(t).mutation(api.captionWords.saveDroppable, { id: first._id, name: "renamed" });
    expect(await rows(t)).toHaveLength(MAX_CAPTION_WORDS);
  });
});

describe("seedStartingRows", () => {
  const seed = (t: T) => t.mutation(internal.captionWords.seedStartingRows, {});

  test("adds Diamond King, Dual and Refractor", async () => {
    const t = newT();
    const out = await seed(t);
    expect(out.added).toEqual(["abbreviation Diamond King -> DK", "droppable Dual", "droppable Refractor"]);
    expect(out.skipped).toEqual([]);
    const list = await admin(t).query(api.captionWords.list, {});
    expect(list.abbreviations.map((r) => r.short)).toEqual(["DK"]);
    expect(list.droppable.map((r) => r.name)).toEqual(["Dual", "Refractor"]);
  });

  test("a second run adds nothing and says what it skipped", async () => {
    const t = newT();
    await seed(t);
    const again = await seed(t);
    expect(again.added).toEqual([]);
    expect(again.skipped).toHaveLength(3);
    expect(await rows(t)).toHaveLength(3);
  });

  test("a row an admin already holds under another short text is kept", async () => {
    const t = newT();
    await admin(t).mutation(api.captionWords.saveAbbreviation, { name: "Diamond Kings", short: "DKs" });
    const out = await seed(t);
    expect(out.skipped).toContain("abbreviation Diamond King -> DK (already there)");
    expect((await rows(t)).find((r) => r.kind === "abbreviation")!.short).toBe("DKs");
  });
});

describe("a stored card reads the table", () => {
  async function world(t: T, shortCaptionName?: string) {
    return await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const real = await addPlayer(ctx, w, "Pete Crow-Armstrong", undefined, shortCaptionName ? { shortCaptionName } : {});
      const namesake = await addPlayer(ctx, w, "Pete Crow-Armstrong");
      // NEO-1056: long enough that the level and number don't fit 20 once the name goes, so the
      // fallbacks run and the short caption name is tried.
      const diamond = await ctx.db.insert("selectorOptions", {
        level: "insert",
        value: "Diamond Kings Premium",
        parentId: w.insert,
        platformData: {},
        children: [],
        lastUpdated: 1,
      });
      const mk = (number: string, playerId: Id<"players">, leaf = w.base) =>
        printCard(ctx, w, {
          leaf,
          number,
          extra: {
            playerIds: [playerId],
            playerLinks: [{ playerId, nameOnCard: "Pete Crow-Armstrong" }],
          },
        });
      const cardOf = await mk("RVA-27", real, diamond);
      const namesakeCard = await mk("RVA-27", namesake, diamond);
      return { real, namesake, diamond, cardOf, namesakeCard };
    });
  }
  const captionOf = (t: T, id: Id<"cardChecklist">) =>
    t.run(async (ctx) => {
      const card = (await ctx.db.get(id))!;
      const cache = newStoredCardReadCache();
      const { inputs } = await listingInputsForStoredCard(ctx, card, cache);
      return stickerCaptionFor(inputs, await captionWordsForStoredCard(ctx, card, cache));
    });

  test("an empty table changes nothing", async () => {
    const t = newT();
    const w = await world(t);
    const empty = await captionOf(t, w.cardOf);
    expect(empty).toBe(await captionOf(t, w.namesakeCard));
    // No name fits, so the set comes back beside the number (NEO-1056).
    expect(empty).toBe("Chrome #RVA-27");
  });

  test("the player's short caption name is found by the player id: a namesake with none is never shortened", async () => {
    const t = newT();
    const w = await world(t, "PCA");
    expect(await captionOf(t, w.cardOf)).toBe("#RVA-27 PCA");
    expect(await captionOf(t, w.namesakeCard)).toBe("Chrome #RVA-27");
  });

  test("a name the card's other player carries too is never shortened, even when that player has no short name", async () => {
    const t = newT();
    const { b, card } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const a = await addPlayer(ctx, w, "Kenneth Griffey", undefined, { shortCaptionName: "KG" });
      const b = await addPlayer(ctx, w, "Ken Griffey");
      // Player A is printed "Ken Griffey" on this card: the same text as player B's NB name.
      const card = await printCard(ctx, w, {
        leaf: w.base,
        number: "1",
        extra: {
          playerIds: [a, b],
          playerLinks: [{ playerId: a, nameOnCard: "Ken Griffey" }],
        },
      });
      return { b, card };
    });
    const shortNames = await t.run(async (ctx) => {
      const c = (await ctx.db.get(card))!;
      return [...(await captionWordsForStoredCard(ctx, c, newStoredCardReadCache())).playerShortNames];
    });
    expect(b).toBeDefined();
    expect(shortNames).toEqual([["Kenneth Griffey", "KG"]]);
  });

  test("every stored-card caption writer reads the player's short caption name: the dealer's sticker, its grade and the backfill", async () => {
    const t = newT();
    const w = await world(t, "PCA");
    await t.run(async (ctx) => {
      const card = (await ctx.db.get(w.cardOf))!;
      // A card with no stored caption prints the one generated from it today.
      expect(card.stickerCaption).toBeUndefined();
      expect((await stickerCaptionOf(ctx, "dealer", card)).caption).toBe("#RVA-27 PCA");
      expect((await planCaption(ctx, card, newStoredCardReadCache())).next).toBe("#RVA-27 PCA");
      // The namesake's card, with no short name, is never shortened.
      const other = (await ctx.db.get(w.namesakeCard))!;
      expect((await planCaption(ctx, other, newStoredCardReadCache())).next).toBe("Chrome #RVA-27");
    });
    const dealer = t.withIdentity({ subject: "dealer" });
    expect(await dealer.query(api.stickerCaptions.forCard, { cardId: w.cardOf })).toMatchObject({
      caption: "#RVA-27 PCA",
      override: false,
    });
  });

  test("a rebuild of the listing text writes the caption with the short caption name", async () => {
    const t = newT();
    const w = await world(t, "PCA");
    const patch = await t.run(async (ctx) => {
      const card = (await ctx.db.get(w.cardOf))!;
      const out: Partial<Doc<"cardChecklist">> = {};
      await rebuildListingText(ctx, card, out, newStoredCardReadCache());
      return out;
    });
    expect(patch.stickerCaption).toBe("#RVA-27 PCA");
  });

  test("a player is read once per cache: the caption reuses the read the card's inputs made", async () => {
    const t = newT();
    const w = await world(t, "PCA");
    const reads = await t.run(async (ctx) => {
      const card = (await ctx.db.get(w.cardOf))!;
      const seen: string[] = [];
      const counting = {
        db: {
          get: (id: Id<"players">) => {
            seen.push(id as string);
            return ctx.db.get(id);
          },
          query: ctx.db.query.bind(ctx.db),
        },
      } as unknown as typeof ctx;
      const cache = newStoredCardReadCache();
      await listingInputsForStoredCard(counting, card, cache);
      await captionWordsForStoredCard(counting, card, cache);
      return seen.filter((id) => id === (w.real as string)).length;
    });
    expect(reads).toBe(1);
  });

  test("the table's abbreviation reaches the rebuilt caption", async () => {
    const t = newT();
    const w = await world(t);
    await admin(t).mutation(api.captionWords.saveAbbreviation, { name: "Diamond Kings", short: "DK" });
    const patch = await t.run(async (ctx) => {
      const card = (await ctx.db.get(w.cardOf))!;
      const out: Partial<Doc<"cardChecklist">> = {};
      await rebuildListingText(ctx, card, out, newStoredCardReadCache());
      return out;
    });
    expect(patch.stickerCaption).toContain("DK");
    expect(patch.stickerCaption).not.toContain("Diamond");
  });
});
