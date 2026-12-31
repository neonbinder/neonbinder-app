/**
 * NEO-743 / NEO-915 — the card-tag vocabulary's functions (convex/attributeTags.ts):
 * save / add / forget / list, the bounds they hold, the retitle of the open
 * card and the scheduled pages over its leaf, the rows written before NEO-915
 * (named, dropped, chip), and the readers that put the table into a title
 * (cards born with a tag, a stored card regenerated).
 *
 * The admin gate of the public functions is pinned in
 * `publicFunctionAuth.test.ts`.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { cancelScheduled, drainScheduled } from "../lib/testing/drain-scheduled";
import { addPlayer, printCard, seedTidyWorld, stampGeneratedTitle, WORLD_NOW } from "../lib/testing/tidy-world";
import { listingInputsForStoredCard, newStoredCardReadCache } from "./storedCardTitle";
import { assessListingTitle, generateListingDescription } from "./features/generateListing";
import { MAX_ATTRIBUTE_TAGS, unknownTagTokens } from "./lib/attributeTags";
import { STARTING_TAGS, STARTING_TAG_TOKENS } from "../lib/cards/staff-code-tokens";
import { cardFeatures } from "./lib/catalogView";
import { FactReader } from "./binderRules";
import { ruleMatches, type StoredRule } from "../lib/collection/binder-rule";
import { loadNameTags, loadTagMap } from "./lib/attributeTagStore";
import { RETITLE_TAG_PAGE_SIZE } from "./attributeTags";
import { nameTagSetOf } from "../lib/cards/staff-code-tokens";
import { parsePublishedChecklist } from "@/lib/testing/checklist-parse-starting-tags";
import { checkPublishedChecklist } from "./lib/publishedChecklistCheck";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_tags_admin", role: "admin" };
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
const card = (t: T, id: Id<"cardChecklist">) => t.run((ctx) => ctx.db.get(id));
const rows = (t: T) => t.run((ctx) => ctx.db.query("attributeTags").collect());

type World = Awaited<ReturnType<typeof setup>>;

/** A leaf of cards: some with the chip, some without; a second leaf with one. */
async function setup(t: T) {
  return t.run(async (ctx) => {
    const w = await seedTidyWorld(ctx);
    const bo = await addPlayer(ctx, w, "Bo Jackson");
    const mk = (n: string, attributes: string[], leaf = w.base) =>
      printCard(ctx, w, {
        leaf,
        number: n,
        extra: {
          playerIds: [bo],
          playerLinks: [{ playerId: bo, nameOnCard: "Bo Jackson" }],
          teamOnCardIds: [w.padres],
          ...(attributes.length > 0 ? { attributes } : {}),
        },
      });
    const open = await mk("1", ["XYZ"]);
    const generated = await mk("2", ["xyz"]);
    const typed = await mk("3", ["XYZ"]);
    const plain = await mk("4", []);
    const elsewhere = await mk("5", ["XYZ"], w.insert);
    // The text the builder wrote for each, with no vocabulary yet.
    const stamp = async (id: Id<"cardChecklist">) => {
      const stored = (await ctx.db.get(id))!;
      const { inputs } = await listingInputsForStoredCard(ctx as never, stored, newStoredCardReadCache());
      await ctx.db.patch(id, {
        listingTitle: assessListingTitle(inputs).title,
        listingDescription: generateListingDescription(inputs),
      });
    };
    for (const id of [open, generated, typed, plain, elsewhere]) await stamp(id);
    await ctx.db.patch(typed, { listingTitle: "Hand typed title XYZ", listingDescription: "Hand typed description" });
    return { w, open, generated, typed, plain, elsewhere };
  });
}

const define = (t: T, s: World, args: { token?: string; name?: string; cardId?: Id<"cardChecklist"> | null } = {}) =>
  admin(t).mutation(api.attributeTags.save, {
    token: args.token ?? "xyz",
    name: args.name ?? "Cross Zone",
    ...(args.cardId === null ? {} : { cardId: args.cardId ?? s.open }),
  });
/** A tag with neither chip nor name: left out of listings (what drop used to say). */
const drop = (t: T, args: { token: string; cardId?: Id<"cardChecklist"> }) =>
  admin(t).mutation(api.attributeTags.save, args);

describe("save / forget / list", () => {
  test("define stores the token trimmed and upper-cased with the name trimmed and its one full stop stripped", async () => {
    const t = newT();
    const out = await admin(t).mutation(api.attributeTags.save, { token: "  xyz ", name: "  Cross Zone. " });
    expect(out).toEqual({ token: "XYZ", openCardRetitled: false, scheduled: false });
    const [row] = await rows(t);
    expect(row).toMatchObject({ token: "XYZ", meaning: { kind: "tag", name: "Cross Zone" } });
    expect(typeof row.lastUpdated).toBe("number");
  });

  test("a second save of the token patches the row; neither field leaves it out; forget removes it", async () => {
    const t = newT();
    await admin(t).mutation(api.attributeTags.save, { token: "XYZ", name: "Cross Zone" });
    await admin(t).mutation(api.attributeTags.save, { token: "xyz", name: "Crossed" });
    expect(await rows(t)).toHaveLength(1);
    expect((await rows(t))[0].meaning).toEqual({ kind: "tag", name: "Crossed" });
    // Neither field: the tag is left out of listings.
    await drop(t, { token: "XYZ" });
    expect(await rows(t)).toHaveLength(1);
    expect((await rows(t))[0].meaning).toEqual({ kind: "tag" });
    await admin(t).mutation(api.attributeTags.save, { token: "XYZ", name: "Back" });
    expect((await rows(t))[0].meaning).toEqual({ kind: "tag", name: "Back" });
    expect(await admin(t).mutation(api.attributeTags.forget, { token: " xyz" })).toEqual({ removed: true });
    expect(await rows(t)).toHaveLength(0);
    expect(await admin(t).mutation(api.attributeTags.forget, { token: "XYZ" })).toEqual({ removed: false });
  });

  test("forget of a token no row could hold removes nothing and does not throw (S3)", async () => {
    const t = newT();
    await admin(t).mutation(api.attributeTags.save, { token: "XYZ", name: "Cross Zone" });
    for (const bad of ["", "   ", "X".repeat(33), "A\nB"]) {
      expect(await admin(t).mutation(api.attributeTags.forget, { token: bad }), JSON.stringify(bad)).toEqual({
        removed: false,
      });
    }
    expect(await rows(t)).toHaveLength(1);
  });

  test("list answers every row in token order, with its meaning and when it was written", async () => {
    const t = newT();
    await drop(t, { token: "ZZZ" });
    await admin(t).mutation(api.attributeTags.save, { token: "AAA", name: "First" });
    const list = await admin(t).query(api.attributeTags.list, {});
    // The starting tags (NEO-915) are in force beside the two rows.
    expect(list.map((r) => r.token)).toEqual([...STARTING_TAG_TOKENS, "AAA", "ZZZ"].sort());
    expect(list.find((r) => r.token === "AAA")!.meaning).toEqual({ name: "First" });
    expect(list.find((r) => r.token === "ZZZ")!.meaning).toEqual({});
  });

  test.each(["RC", "au", "MGR", "FY", "unmatched-1", "SN25", "1/1"])(
    "refuses %s: the code table wins",
    async (token) => {
      const t = newT();
      await expect(admin(t).mutation(api.attributeTags.save, { token, name: "Mine" })).rejects.toThrow(
        /already knows/,
      );
      await expect(drop(t, { token })).rejects.toThrow(/already knows/);
      expect(await rows(t)).toHaveLength(0);
    },
  );

  test.each(["TC", "ll", "CO", "1st"])("%s is a starting tag, not a code chip: it can be edited", async (token) => {
    const t = newT();
    await admin(t).mutation(api.attributeTags.save, { token, chip: "Q", name: "Edited" });
    expect(await rows(t)).toMatchObject([{ token: token.toUpperCase(), meaning: { kind: "tag", chip: "Q", name: "Edited" } }]);
  });

  test("holds the bounds: token 1-32, name trimmed 1-40, chip 1-4, no control characters, no brackets", async () => {
    const t = newT();
    const tryDefine = (token: string, name: string) =>
      admin(t).mutation(api.attributeTags.save, { token, name });
    await expect(tryDefine("   ", "Name")).rejects.toThrow();
    await expect(tryDefine("x".repeat(33), "Name")).rejects.toThrow();
    await expect(tryDefine("a\nb", "Name")).rejects.toThrow();
    // A lone full stop is a name that strips to nothing; a blank field is no name at all.
    await expect(tryDefine("XYZ", ".")).rejects.toThrow();
    await expect(tryDefine("XYZ", "x".repeat(41))).rejects.toThrow();
    await expect(tryDefine("XYZ", "Two\nLines")).rejects.toThrow();
    await expect(tryDefine("XYZ", "Name (X)")).rejects.toThrow();
    await expect(drop(t, { token: "" })).rejects.toThrow();
    for (const chip of ["ABCDE", "a(b", "a>b", "a\nb", "SP", "AUTO"]) {
      await expect(
        admin(t).mutation(api.attributeTags.save, { token: "XYZ", chip }),
        JSON.stringify(chip),
      ).rejects.toThrow();
    }
    expect(await rows(t)).toHaveLength(0);
    await tryDefine("x".repeat(32), "n".repeat(40));
    expect(await rows(t)).toHaveLength(1);
  });

  test("past the cap a new token is refused; an existing one still changes", async () => {
    const t = newT();
    await t.run(async (ctx) => {
      // The starting tags are in force too (NEO-915): the cap counts them.
      for (let i = 0; i < MAX_ATTRIBUTE_TAGS - STARTING_TAGS.length; i += 1) {
        await ctx.db.insert("attributeTags", {
          token: `T${String(i).padStart(4, "0")}`,
          meaning: { kind: "dropped" },
          lastUpdated: WORLD_NOW,
        });
      }
    });
    await expect(drop(t, { token: "ONE-TOO-MANY" })).rejects.toThrow(
      /already \d+ tags/,
    );
    await expect(admin(t).mutation(api.attributeTags.add, { token: "ONE-TOO-MANY" })).rejects.toThrow(
      /already \d+ tags/,
    );
    await admin(t).mutation(api.attributeTags.save, { token: "T0007", name: "Seven" });
    expect(await rows(t)).toHaveLength(MAX_ATTRIBUTE_TAGS - STARTING_TAGS.length);
    await admin(t).mutation(api.attributeTags.forget, { token: "T0001" });
    await drop(t, { token: "ONE-TOO-MANY" });
    expect(await rows(t)).toHaveLength(MAX_ATTRIBUTE_TAGS - STARTING_TAGS.length);
    // Forgetting a starting tag hides it, so it frees a slot too.
    await admin(t).mutation(api.attributeTags.forget, { token: "HC" });
    await admin(t).mutation(api.attributeTags.add, { token: "ONE-MORE" });
  });

  test("a card that is gone is refused before anything is written", async () => {
    const t = newT();
    const s = await setup(t);
    const gone = await t.run(async (ctx) => {
      const id = await printCard(ctx, s.w, { number: "99" });
      await ctx.db.delete(id);
      return id;
    });
    await expect(define(t, s, { cardId: gone })).rejects.toThrow(/gone/);
    expect(await rows(t)).toHaveLength(0);
  });
});

describe("the open card and the leaf's other cards", () => {
  test("define rebuilds the open card now: the tag leaves the title, the description names it", async () => {
    const t = newT();
    const s = await setup(t);
    const before = (await card(t, s.open))!;
    expect(before.listingTitle).toContain("XYZ");
    expect(before.listingDescription).toContain("Attribute: XYZ.");
    const out = await define(t, s);
    expect(out).toEqual({ token: "XYZ", openCardRetitled: true, scheduled: true });
    const after = (await card(t, s.open))!;
    expect(after.listingTitle).not.toContain("XYZ");
    expect(after.listingDescription).toContain("Cross Zone (XYZ).");
    expect(after.listingDescription).not.toContain("Attribute: XYZ.");
    // The others wait for the scheduled page.
    expect((await card(t, s.generated))!.listingTitle).toContain("xyz");
  });

  test("drop rebuilds the open card: no tag in the title, no line in the description", async () => {
    const t = newT();
    const s = await setup(t);
    await drop(t, { token: "XYZ", cardId: s.open });
    const after = (await card(t, s.open))!;
    expect(after.listingTitle).not.toContain("XYZ");
    expect(after.listingDescription).not.toContain("XYZ");
  });

  test("the pages rebuild the leaf's generated cards, leave a hand edit, a card without the tag and other leaves alone", async () => {
    const t = newT();
    const s = await setup(t);
    const was = {
      plain: (await card(t, s.plain))!,
      elsewhere: (await card(t, s.elsewhere))!,
      typed: (await card(t, s.typed))!,
    };
    await define(t, s);
    await drainScheduled(t);
    const generated = (await card(t, s.generated))!;
    expect(generated.listingTitle).not.toContain("XYZ");
    expect(generated.listingDescription).toContain("Cross Zone (XYZ).");
    // A hand-typed title and description stay as typed.
    const typed = (await card(t, s.typed))!;
    expect(typed.listingTitle).toBe(was.typed.listingTitle);
    expect(typed.listingDescription).toBe(was.typed.listingDescription);
    // No tag: untouched. Another checklist: regenerates on demand, not here.
    expect(await card(t, s.plain)).toEqual(was.plain);
    expect(await card(t, s.elsewhere)).toEqual(was.elsewhere);
  });

  test("a page rebuilds from the card as it read BEFORE: a switch from named to dropped reaches a named card", async () => {
    const t = newT();
    const s = await setup(t);
    await define(t, s);
    await drainScheduled(t);
    expect((await card(t, s.generated))!.listingDescription).toContain("Cross Zone (XYZ).");
    await drop(t, { token: "XYZ", cardId: s.open });
    await drainScheduled(t);
    const generated = (await card(t, s.generated))!;
    expect(generated.listingDescription).not.toContain("XYZ");
    expect(generated.listingTitle).not.toContain("XYZ");
  });

  test("two quick saves leave one live chain: the older page ends, the newer one decides", async () => {
    const t = newT();
    const s = await setup(t);
    await define(t, s);
    await drop(t, { token: "XYZ", cardId: s.open });
    await drainScheduled(t);
    const generated = (await card(t, s.generated))!;
    expect(generated.listingDescription).not.toContain("XYZ");
    const run = await t.mutation(internal.attributeTags.retitleTagPage, {
      leafId: s.w.base,
      token: "XYZ",
      runId: 1,
      cursor: null,
    });
    expect(run).toEqual({ retitled: 0, done: true });
  });

  test("the retitle page rebuilds a generated card's title but leaves its stored sticker caption untouched", async () => {
    const t = newT();
    const s = await setup(t);
    // A caption that differs from what the generator would write now, so a
    // rebuild that kept it in the patch would overwrite it.
    await t.run((ctx) => ctx.db.patch(s.generated, { stickerCaption: "Stored Caption Kept" }));
    await define(t, s);
    await drainScheduled(t);
    const after = (await card(t, s.generated))!;
    expect(after.listingTitle).not.toContain("xyz");
    expect(after.stickerCaption).toBe("Stored Caption Kept");
  });

  test("a forget ends a chain that has not run yet, and rewrites no stored text", async () => {
    const t = newT();
    const s = await setup(t);
    const was = (await card(t, s.generated))!;
    await define(t, s);
    const openAfter = (await card(t, s.open))!;
    await admin(t).mutation(api.attributeTags.forget, { token: "XYZ" });
    await drainScheduled(t);
    expect(await card(t, s.generated)).toEqual(was);
    expect(await card(t, s.open)).toEqual(openAfter);
  });

  test("defining the same meaning again rewrites no row and schedules nothing", async () => {
    const t = newT();
    const s = await setup(t);
    await define(t, s);
    const [row] = await rows(t);
    const again = await define(t, s);
    expect(again.scheduled).toBe(false);
    expect((await rows(t))[0]).toEqual(row);
  });

  test("without a cardId nothing stored is rewritten", async () => {
    const t = newT();
    const s = await setup(t);
    const was = (await card(t, s.open))!;
    expect(await define(t, s, { cardId: null })).toEqual({ token: "XYZ", openCardRetitled: false, scheduled: false });
    await drainScheduled(t);
    expect(await card(t, s.open)).toEqual(was);
  });
});

describe("every reader puts the table into the text", () => {
  async function inputsOf(t: T, id: Id<"cardChecklist">) {
    return t.run(async (ctx) => {
      const stored = (await ctx.db.get(id))!;
      return (await listingInputsForStoredCard(ctx as never, stored, newStoredCardReadCache())).inputs;
    });
  }

  test("a stored card's inputs carry the vocabulary for its own tag chips only", async () => {
    const t = newT();
    const s = await setup(t);
    expect((await inputsOf(t, s.open)).attributeTags).toBeUndefined();
    await admin(t).mutation(api.attributeTags.save, { token: "XYZ", name: "Cross Zone" });
    await drop(t, { token: "OTHER" });
    expect((await inputsOf(t, s.open)).attributeTags).toEqual([
      { token: "XYZ", meaning: { name: "Cross Zone" } },
    ]);
    expect((await inputsOf(t, s.plain)).attributeTags).toBeUndefined();
  });

  test("a card with no chip outside the code table reads the table not at all", async () => {
    const t = newT();
    const s = await setup(t);
    const reads = await t.run(async (ctx) => {
      let n = 0;
      const db = new Proxy(ctx.db, {
        get(target, prop, receiver) {
          if (prop === "query") {
            return (table: string) => {
              if (table === "attributeTags") n += 1;
              return (target as never as { query: (t: string) => unknown }).query(table);
            };
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      const stored = (await ctx.db.get(s.plain))!;
      await listingInputsForStoredCard({ db } as never, stored, newStoredCardReadCache());
      const tagged = (await ctx.db.get(s.open))!;
      const cache = newStoredCardReadCache();
      await listingInputsForStoredCard({ db } as never, tagged, cache);
      await listingInputsForStoredCard({ db } as never, tagged, cache);
      return n;
    });
    // One read for the tagged card, shared through the cache; none for the plain one.
    expect(reads).toBe(1);
  });

  test("loadTagMap is a bounded range read in token order", async () => {
    const t = newT();
    await drop(t, { token: "ZZZ" });
    await admin(t).mutation(api.attributeTags.save, { token: "AAA", name: "First" });
    const map = await t.run((ctx) => loadTagMap(ctx));
    expect(map.map((e) => e.token)).toEqual([...STARTING_TAG_TOKENS, "AAA", "ZZZ"].sort());
  });

  test("a hand-added card is born with the tag already out of its title and named in its description", async () => {
    const t = newT();
    const s = await setup(t);
    await admin(t).mutation(api.attributeTags.save, { token: "XYZ", name: "Cross Zone" });
    await drop(t, { token: "QQQ" });
    const id = await admin(t).mutation(api.selectorOptions.addCustomCard, {
      selectorOptionId: s.w.base,
      cardNumber: "77",
      cardName: "Somebody",
      attributes: ["XYZ", "QQQ", "Foo"],
    });
    const born = (await card(t, id))!;
    expect(born.listingTitle).not.toContain("XYZ");
    expect(born.listingTitle).not.toContain("QQQ");
    expect(born.listingTitle).toContain("Foo");
    expect(born.listingDescription).toContain("Cross Zone (XYZ).");
    expect(born.listingDescription).toContain("Attribute: Foo.");
    expect(born.listingDescription).not.toContain("QQQ");
  });
});

// ---------------------------------------------------------------------------
// NEO-915 (Jason: "If a tag has a chip then we show it in the attributes under
// that chip... free text maxing at say 4 characters. These can duplicate") — a
// tag's chip, with or without a name
// ---------------------------------------------------------------------------

describe("save with a chip: a tag's chip and name together", () => {
  const saveTag = (
    t: T,
    s: World,
    args: { token?: string; chip?: string; name?: string; cardId?: Id<"cardChecklist"> | null } = {},
  ) =>
    admin(t).mutation(api.attributeTags.save, {
      token: args.token ?? "xyz",
      ...(args.chip !== undefined ? { chip: args.chip } : {}),
      ...(args.name !== undefined ? { name: args.name } : {}),
      ...(args.cardId === null ? {} : { cardId: args.cardId ?? s.open }),
    });

  /** What a card stored with the CHIP (not the tag) titles and describes as. */
  async function textWithChipStored(t: T, id: Id<"cardChecklist">, chip: string) {
    return t.run(async (ctx) => {
      const stored = (await ctx.db.get(id))!;
      const { inputs } = await listingInputsForStoredCard(
        ctx as never,
        { ...stored, attributes: [chip] },
        newStoredCardReadCache(),
      );
      return {
        title: assessListingTitle(inputs).title,
        description: generateListingDescription(inputs),
      };
    });
  }

  test("stores the chip trimmed and as typed, the token normalised, and the list says so", async () => {
    const t = newT();
    const s = await setup(t);
    const out = await saveTag(t, s, { token: "  hc ", chip: " Co ", cardId: null });
    expect(out).toEqual({ token: "HC", openCardRetitled: false, scheduled: false });
    expect(await rows(t)).toMatchObject([{ token: "HC", meaning: { kind: "tag", chip: "Co" } }]);
    // The stored row wins over the starting tag's overlay.
    const list = await admin(t).query(api.attributeTags.list, {});
    expect(list.find((r) => r.token === "HC")!.meaning).toEqual({ chip: "Co" });
  });

  test("a chip and a name are one row; a blank field is no field", async () => {
    const t = newT();
    const s = await setup(t);
    await saveTag(t, s, { chip: "XY", name: "Cross Zone.", cardId: null });
    expect((await rows(t))[0].meaning).toEqual({ kind: "tag", chip: "XY", name: "Cross Zone" });
    await saveTag(t, s, { chip: "   ", name: "", cardId: null });
    expect(await rows(t)).toHaveLength(1);
    expect((await rows(t))[0].meaning).toEqual({ kind: "tag" });
    await saveTag(t, s, { chip: "XY", name: "   ", cardId: null });
    expect((await rows(t))[0].meaning).toEqual({ kind: "tag", chip: "XY" });
  });

  test("refuses a chip over 4 characters, brackets, angle brackets and control characters", async () => {
    const t = newT();
    const s = await setup(t);
    for (const chip of ["ABCDE", "a(b", "a)", "[a]", "a<b", "a>b", "a\nb", "a\u0000", "x".repeat(5000)]) {
      await expect(saveTag(t, s, { chip }), JSON.stringify(chip)).rejects.toThrow();
    }
    await expect(saveTag(t, s, { chip: "ABCDE" })).rejects.toThrow("A chip is at most 4 characters.");
    expect(await rows(t)).toHaveLength(0);
  });

  test.each(["SP", "sp", "AU", "AUTO", "auto", "#'d", "NUM", "MGR", "SSP", "VAR", "ERR", "UER", "EXCH", "FY", "SN"])(
    "refuses the built-in chip %s with the chip as typed in the message",
    async (chip) => {
      const t = newT();
      const s = await setup(t);
      await expect(saveTag(t, s, { chip })).rejects.toThrow(
        `NeonBinder already uses ${chip} for its own chip. Pick different letters.`,
      );
      expect(await rows(t)).toHaveLength(0);
    },
  );

  test.each(["TC", "CL", "LL", "AS", "HL", "RB", "PS", "AW", "CO", "DP", "IR", "PB", "1st", "1ST", "HC", "ll", "RC", "rc"])(
    "accepts the chip %s, duplicates of another tag's chip included",
    async (chip) => {
      const t = newT();
      const s = await setup(t);
      await saveTag(t, s, { chip, cardId: null });
      expect((await rows(t))[0].meaning).toEqual({ kind: "tag", chip });
    },
  );

  test("two tags may share one chip", async () => {
    const t = newT();
    const s = await setup(t);
    await saveTag(t, s, { token: "ONE", chip: "LL", cardId: null });
    await saveTag(t, s, { token: "TWO", chip: "LL", name: "League Leaders", cardId: null });
    const list = await admin(t).query(api.attributeTags.list, {});
    expect(list.filter((r) => r.meaning.chip === "LL").map((r) => r.token)).toEqual(["LL", "ONE", "TWO"]);
  });

  test("holds the same bounds as the name: code tokens, token length, the cap, a gone card", async () => {
    const t = newT();
    const s = await setup(t);
    for (const token of ["RC", "au", "MGR", "unmatched-1", "SN25", "1/1"]) {
      await expect(saveTag(t, s, { token, chip: "Q" }), token).rejects.toThrow(/already knows/);
    }
    for (const token of ["", "   ", "x".repeat(33), "a\nb"]) {
      await expect(saveTag(t, s, { token, chip: "Q" }), JSON.stringify(token)).rejects.toThrow();
    }
    expect(await rows(t)).toHaveLength(0);
    const gone = await t.run(async (ctx) => {
      const id = await printCard(ctx, s.w, { number: "98" });
      await ctx.db.delete(id);
      return id;
    });
    await expect(saveTag(t, s, { chip: "Q", cardId: gone })).rejects.toThrow(/gone/);
    await t.run(async (ctx) => {
      // The starting tags are in force too (NEO-915): the cap counts them.
      for (let i = 0; i < MAX_ATTRIBUTE_TAGS - STARTING_TAGS.length; i += 1) {
        await ctx.db.insert("attributeTags", {
          token: `T${String(i).padStart(4, "0")}`,
          meaning: { kind: "dropped" },
          lastUpdated: WORLD_NOW,
        });
      }
    });
    await expect(saveTag(t, s, { token: "ONE-TOO-MANY", chip: "Q", cardId: null })).rejects.toThrow(
      /already \d+ tags/,
    );
    await saveTag(t, s, { token: "T0007", chip: "Q", cardId: null });
    expect(await rows(t)).toHaveLength(MAX_ATTRIBUTE_TAGS - STARTING_TAGS.length);
  });

  test("one row per token: it switches between name, chip, both and neither, and the same meaning again writes nothing", async () => {
    const t = newT();
    const s = await setup(t);
    await define(t, s, { cardId: null });
    expect((await rows(t))[0].meaning).toEqual({ kind: "tag", name: "Cross Zone" });
    await saveTag(t, s, { chip: "XY", name: "Cross Zone", cardId: null });
    expect(await rows(t)).toHaveLength(1);
    expect((await rows(t))[0].meaning).toEqual({ kind: "tag", chip: "XY", name: "Cross Zone" });
    const [row] = await rows(t);
    const again = await saveTag(t, s, { chip: "XY", name: "Cross Zone" });
    expect(again.scheduled).toBe(false);
    expect((await rows(t))[0]).toEqual(row);
    await saveTag(t, s, { chip: "ZZ", cardId: null });
    expect((await rows(t))[0].meaning).toEqual({ kind: "tag", chip: "ZZ" });
    await drop(t, { token: "XYZ" });
    expect((await rows(t))[0].meaning).toEqual({ kind: "tag" });
    expect(await rows(t)).toHaveLength(1);
  });

  test("a tag with the chip RC rebuilds the open card to the text a stored RC card has (ROO, NEO-743)", async () => {
    const t = newT();
    const s = await setup(t);
    const expected = await textWithChipStored(t, s.open, "RC");
    expect(expected.description).toContain("Rookie Card (RC).");
    expect(expected.title).toMatch(/\bRC\b/);
    const out = await saveTag(t, s, { chip: "rc" });
    expect(out).toEqual({ token: "XYZ", openCardRetitled: true, scheduled: true });
    const after = (await card(t, s.open))!;
    expect(after.listingTitle).toBe(expected.title);
    expect(after.listingDescription).toBe(expected.description);
    expect(after.listingDescription).not.toContain("XYZ");
    // The stored chips are the record: the card still carries the tag.
    expect(after.attributes).toEqual(["XYZ"]);
  });

  test("a chip that is not RC leaves the card its tag: the stored token is kept, never swapped for the chip", async () => {
    const t = newT();
    const s = await setup(t);
    await saveTag(t, s, { chip: "CO", name: "Coach", cardId: null });
    const map = await t.run((ctx) => loadTagMap(ctx));
    expect(unknownTagTokens(["XYZ", "CO"], map)).toEqual([]);
    const inputs = await t.run(async (ctx) => {
      const stored = (await ctx.db.get(s.open))!;
      return (await listingInputsForStoredCard(ctx as never, stored, newStoredCardReadCache())).inputs;
    });
    expect(inputs.otherAttributes).toEqual(["XYZ"]);
    expect(inputs.attributeTags).toEqual([{ token: "XYZ", meaning: { chip: "CO", name: "Coach" } }]);
  });

  test("a forget returns the tag to unknown", async () => {
    const t = newT();
    const s = await setup(t);
    await saveTag(t, s, { chip: "CO", cardId: null });
    await admin(t).mutation(api.attributeTags.forget, { token: "XYZ" });
    const map = await t.run((ctx) => loadTagMap(ctx));
    // CO is a starting tag, so only the forgotten one is unknown again.
    expect(unknownTagTokens(["CO", "XYZ"], map)).toEqual(["XYZ"]);
  });

  test("the collection side reads a tag whose chip is CO as a CO card: the catalog feature and a smart-binder CO rule", async () => {
    const t = newT();
    const s = await setup(t);
    const coRule: StoredRule = {
      version: 1,
      match: "all",
      terms: [{ test: { kind: "feature", feature: "CO" } }],
    };
    const read = () =>
      t.run(async (ctx) => {
        const stored = (await ctx.db.get(s.open))!;
        const reader = new FactReader(ctx as never);
        const facts = await reader.facts(stored, { cameos: false });
        return {
          catalog: cardFeatures(stored, await reader.catalog.tagsFor(stored)),
          viaCard: (await reader.catalog.card(stored)).features,
          matches: ruleMatches(coRule, facts),
        };
      });
    expect(await read()).toEqual({ catalog: [], viaCard: [], matches: false });
    await saveTag(t, s, { chip: "CO", cardId: null });
    expect(await read()).toEqual({ catalog: ["CO"], viaCard: ["CO"], matches: true });
    await drop(t, { token: "XYZ" });
    expect(await read()).toEqual({ catalog: [], viaCard: [], matches: false });
  });

  test("a card of the fixed 13 matches its binder rule whatever its tag's chip is edited to", async () => {
    const t = newT();
    const s = await setup(t);
    await t.run((ctx) => ctx.db.patch(s.open, { attributes: ["LL"] }));
    const llRule: StoredRule = {
      version: 1,
      match: "all",
      terms: [{ test: { kind: "feature", feature: "LL" } }],
    };
    const matches = () =>
      t.run(async (ctx) => {
        const stored = (await ctx.db.get(s.open))!;
        const reader = new FactReader(ctx as never);
        return ruleMatches(llRule, await reader.facts(stored, { cameos: false }));
      });
    expect(await matches()).toBe(true);
    await saveTag(t, s, { token: "LL", chip: "LEAD", name: "League Leaders", cardId: null });
    expect(await matches()).toBe(true);
  });

  test("a card with no tag outside the code table reads the vocabulary not at all, on the collection side too", async () => {
    const t = newT();
    const s = await setup(t);
    const reads = await t.run(async (ctx) => {
      let n = 0;
      const db = new Proxy(ctx.db, {
        get(target, prop, receiver) {
          if (prop === "query") {
            return (table: string) => {
              if (table === "attributeTags") n += 1;
              return (target as never as { query: (t: string) => unknown }).query(table);
            };
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      const reader = new FactReader({ db } as never);
      await reader.catalog.tagsFor((await ctx.db.get(s.plain))!);
      const none = n;
      const tagged = (await ctx.db.get(s.open))!;
      await reader.catalog.tagsFor(tagged);
      await reader.catalog.tagsFor(tagged);
      return { none, shared: n };
    });
    expect(reads).toEqual({ none: 0, shared: 1 });
  });

  test("a card with a card-type chip (LL) costs one cached read: those are tags now", async () => {
    const t = newT();
    const s = await setup(t);
    await t.run((ctx) => ctx.db.patch(s.open, { attributes: ["LL"] }));
    const reads = await t.run(async (ctx) => {
      let n = 0;
      const db = new Proxy(ctx.db, {
        get(target, prop, receiver) {
          if (prop === "query") {
            return (table: string) => {
              if (table === "attributeTags") n += 1;
              return (target as never as { query: (t: string) => unknown }).query(table);
            };
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      const cache = newStoredCardReadCache();
      const tagged = (await ctx.db.get(s.open))!;
      await listingInputsForStoredCard({ db } as never, tagged, cache);
      await listingInputsForStoredCard({ db } as never, tagged, cache);
      return n;
    });
    expect(reads).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// NEO-915: production holds rows of every kind. Each must read correctly, and a
// job scheduled before the deploy must still validate.
// ---------------------------------------------------------------------------

describe("rows written before NEO-915 (named, dropped, chip) read as {chip?, name?}", () => {
  const seedOld = (t: T) =>
    t.run(async (ctx) => {
      const at = WORLD_NOW;
      await ctx.db.insert("attributeTags", { token: "ZNAMED", meaning: { kind: "named", name: "Head Coach" }, lastUpdated: at });
      await ctx.db.insert("attributeTags", { token: "ZDROP", meaning: { kind: "dropped" }, lastUpdated: at });
      await ctx.db.insert("attributeTags", { token: "ZCHIP", meaning: { kind: "chip", chip: "CO" }, lastUpdated: at });
      await ctx.db.insert("attributeTags", { token: "ZOLDRC", meaning: { kind: "chip", chip: "RC" }, lastUpdated: at });
      await ctx.db.insert("attributeTags", { token: "ZNEW", meaning: { kind: "tag", chip: "ZN", name: "New" }, lastUpdated: at });
      // A starting tag the old code could define (HC) and its old alias.
      await ctx.db.insert("attributeTags", { token: "HC", meaning: { kind: "chip", chip: "1ST" }, lastUpdated: at });
    });

  test("the list and the map give every row as {chip?, name?}, with no kind on the wire", async () => {
    const t = newT();
    await seedOld(t);
    const list = await admin(t).query(api.attributeTags.list, {});
    const meaning = (token: string) => list.find((r) => r.token === token)!.meaning;
    expect(meaning("ZNAMED")).toEqual({ name: "Head Coach" });
    expect(meaning("ZDROP")).toEqual({});
    expect(meaning("ZCHIP")).toEqual({ chip: "CO", name: "Coach" });
    expect(meaning("ZOLDRC")).toEqual({ chip: "RC" });
    expect(meaning("ZNEW")).toEqual({ chip: "ZN", name: "New" });
    expect(meaning("HC")).toEqual({ chip: "1st", name: "First Card" });
    const map = await t.run((ctx) => loadTagMap(ctx));
    expect(map.find((e) => e.token === "ZCHIP")!.meaning).toEqual({ chip: "CO", name: "Coach" });
  });

  test("an old alias to RC still makes the card a rookie; an old chip alias keeps its stored token", async () => {
    const t = newT();
    await seedOld(t);
    const map = await t.run((ctx) => loadTagMap(ctx));
    expect(unknownTagTokens(["ZNAMED", "ZDROP", "ZCHIP", "ZOLDRC", "ZNEW", "ZNOPE"], map)).toEqual(["ZNOPE"]);
    const inputs = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const id = await printCard(ctx, w, { number: "1", extra: { attributes: ["ZOLDRC", "ZCHIP"] } });
      const stored = (await ctx.db.get(id))!;
      return (await listingInputsForStoredCard(ctx as never, stored, newStoredCardReadCache())).inputs;
    });
    expect(inputs.isRookie).toBe(true);
    expect(inputs.otherAttributes).toEqual(["ZCHIP"]);
  });

  test("saving over an old row of the same meaning writes nothing; a different one writes the tag kind", async () => {
    const t = newT();
    await seedOld(t);
    const stored = async () => (await rows(t)).find((r) => r.token === "ZCHIP")!;
    const was = await stored();
    const same = await admin(t).mutation(api.attributeTags.save, { token: "ZCHIP", chip: "CO", name: "Coach" });
    expect(same.scheduled).toBe(false);
    expect(await stored()).toEqual(was);
    await admin(t).mutation(api.attributeTags.save, { token: "ZCHIP", chip: "CO" });
    expect((await stored()).meaning).toEqual({ kind: "tag", chip: "CO" });
  });

  test("forget removes an old row of any kind", async () => {
    const t = newT();
    await seedOld(t);
    for (const token of ["ZNAMED", "ZDROP", "ZCHIP", "ZOLDRC"]) {
      expect(await admin(t).mutation(api.attributeTags.forget, { token })).toEqual({ removed: true });
    }
    expect((await rows(t)).map((r) => r.token).sort()).toEqual(["HC", "ZNEW"]);
  });

  test("a retitle job scheduled before the deploy still validates, whatever kind its oldMeaning is", async () => {
    const t = newT();
    const s = await setup(t);
    for (const oldMeaning of [
      { kind: "named" as const, name: "Cross Zone" },
      { kind: "dropped" as const },
      { kind: "chip" as const, chip: "CO" },
      { kind: "tag" as const, chip: "XY", name: "Cross Zone" },
      { kind: "tag" as const },
    ]) {
      expect(
        await t.mutation(internal.attributeTags.retitleTagPage, {
          leafId: s.w.base,
          token: "XYZ",
          oldMeaning,
          // No row: the chain ends at once, after the args validated.
          runId: 1,
          cursor: null,
        }),
      ).toEqual({ retitled: 0, done: true });
    }
  });

  test("a job whose oldMeaning is an old `named` rebuilds a card built under that name", async () => {
    const t = newT();
    const s = await setup(t);
    await define(t, s);
    await drainScheduled(t);
    expect((await card(t, s.generated))!.listingDescription).toContain("Cross Zone (XYZ).");
    // A later save by hand (as if the admin renamed it): the job that save left carries the old kind.
    const [row] = await rows(t);
    await t.run((ctx) => ctx.db.patch(row._id, { meaning: { kind: "tag", name: "Renamed" }, lastUpdated: 999 }));
    const run = await t.mutation(internal.attributeTags.retitleTagPage, {
      leafId: s.w.base,
      token: "XYZ",
      oldMeaning: { kind: "named", name: "Cross Zone" },
      runId: 999,
      cursor: null,
      openCardId: s.open,
    });
    // A name is not in the title, so no title moved; the description did.
    expect(run.done).toBe(true);
    const generated = (await card(t, s.generated))!;
    expect(generated.listingDescription).toContain("Renamed (XYZ).");
    expect(generated.listingDescription).not.toContain("Cross Zone");
  });
});

// ---------------------------------------------------------------------------
// NEO-915: staff codes are tags. The starting tags are an overlay in the one
// reader, `add` puts a tag on the list, and forgetting a starting tag keeps its
// row (hidden) so it stays gone.
// ---------------------------------------------------------------------------

describe("the starting tags (NEO-915)", () => {
  const STARTING = [...STARTING_TAG_TOKENS].sort();

  test("an empty table lists every starting tag as its record, with no row stored", async () => {
    const t = newT();
    const list = await admin(t).query(api.attributeTags.list, {});
    expect(list.map((r) => r.token)).toEqual(STARTING);
    expect(list).toHaveLength(30);
    // The 17 staff codes have neither chip nor name: left out of listings.
    for (const tag of STARTING_TAGS.slice(0, 17)) {
      expect(list.find((r) => r.token === tag.token)!.meaning, tag.token).toEqual({});
    }
    // The 13 card types have both, with today's words (1ST prints "1st").
    expect(list.find((r) => r.token === "LL")!.meaning).toEqual({ chip: "LL", name: "League Leaders" });
    expect(list.find((r) => r.token === "1ST")!.meaning).toEqual({ chip: "1st", name: "First Card" });
    expect(list.find((r) => r.token === "CO")!.meaning).toEqual({ chip: "CO", name: "Coach" });
    expect(list.every((r) => r.lastUpdated === 0)).toBe(true);
    expect(await rows(t)).toHaveLength(0);
  });

  test("the name set holds the starting tags (1ST too, for the chip reader; the end-of-name reader skips it) and MGR whatever the list says", async () => {
    const t = newT();
    const set = new Set(await t.run(async (ctx) => [...(await loadNameTags(ctx))]));
    for (const token of [...STARTING_TAG_TOKENS, "MGR"]) {
      expect(set.has(token), token).toBe(true);
    }
    await admin(t).mutation(api.attributeTags.forget, { token: "HC" });
    await admin(t).mutation(api.attributeTags.add, { token: "trainr" });
    const after = new Set(await t.run(async (ctx) => [...(await loadNameTags(ctx))]));
    expect(after.has("HC")).toBe(false);
    expect(after.has("TRAINR")).toBe(true);
    expect(after.has("MGR")).toBe(true);
    // CO is a starting tag now, not always read: forgetting it takes it off the list.
    await admin(t).mutation(api.attributeTags.forget, { token: "CO" });
    expect(new Set(await t.run(async (ctx) => [...(await loadNameTags(ctx))])).has("CO")).toBe(false);
    // The internal read the actions use answers the same tokens.
    const tokens = await t.query(internal.attributeTags.nameTagTokens, {});
    expect(tokens).toContain("TRAINR");
    expect(tokens).not.toContain("HC");
  });

  test("a stored row wins over the overlay", async () => {
    const t = newT();
    await admin(t).mutation(api.attributeTags.save, { token: "HC", name: "Head Coach" });
    const list = await admin(t).query(api.attributeTags.list, {});
    expect(list.filter((r) => r.token === "HC")).toHaveLength(1);
    expect(list.find((r) => r.token === "HC")!.meaning).toEqual({ name: "Head Coach" });
    expect(list.find((r) => r.token === "PC")!.meaning).toEqual({});
    expect(await rows(t)).toHaveLength(1);
  });

  test("editing a card-type starting tag writes a row that wins; the others keep their record", async () => {
    const t = newT();
    await admin(t).mutation(api.attributeTags.save, { token: "ll", chip: "LEAD", name: "League Leader" });
    expect(await rows(t)).toMatchObject([{ token: "LL", meaning: { kind: "tag", chip: "LEAD", name: "League Leader" } }]);
    const list = await admin(t).query(api.attributeTags.list, {});
    expect(list.find((r) => r.token === "LL")!.meaning).toEqual({ chip: "LEAD", name: "League Leader" });
    expect(list.find((r) => r.token === "CL")!.meaning).toEqual({ chip: "CL", name: "Checklist" });
    // Clearing both leaves the tag out of listings, and it stays on the list.
    await admin(t).mutation(api.attributeTags.save, { token: "LL" });
    expect((await admin(t).query(api.attributeTags.list, {})).find((r) => r.token === "LL")!.meaning).toEqual({});
  });

  test("saving the meaning a starting tag already has writes nothing", async () => {
    const t = newT();
    await drop(t, { token: "HC" });
    await admin(t).mutation(api.attributeTags.save, { token: "LL", chip: "LL", name: "League Leaders" });
    await admin(t).mutation(api.attributeTags.save, { token: "1st", chip: "1st", name: "First Card" });
    expect(await rows(t)).toHaveLength(0);
  });

  test("forgetting a card-type starting tag hides it, and it does not come back", async () => {
    const t = newT();
    expect(await admin(t).mutation(api.attributeTags.forget, { token: "ll" })).toEqual({ removed: true });
    expect(await rows(t)).toMatchObject([{ token: "LL", forgotten: true }]);
    expect((await admin(t).query(api.attributeTags.list, {})).map((r) => r.token)).not.toContain("LL");
    const map = await t.run((ctx) => loadTagMap(ctx));
    // Forgotten: Tidy Up asks about LL again.
    expect(unknownTagTokens(["LL", "CL"], map)).toEqual(["LL"]);
  });

  test("forgetting a starting tag keeps a hidden row; forgetting it again says nothing was removed", async () => {
    const t = newT();
    expect(await admin(t).mutation(api.attributeTags.forget, { token: "hc" })).toEqual({ removed: true });
    const stored = await rows(t);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ token: "HC", forgotten: true });
    const list = await admin(t).query(api.attributeTags.list, {});
    expect(list.map((r) => r.token)).not.toContain("HC");
    expect(await admin(t).mutation(api.attributeTags.forget, { token: "HC" })).toEqual({ removed: false });
  });

  test("a forgotten starting tag comes back by add, which clears the flag on the same row", async () => {
    const t = newT();
    await admin(t).mutation(api.attributeTags.forget, { token: "HC" });
    expect(await admin(t).mutation(api.attributeTags.add, { token: "HC" })).toEqual({ token: "HC" });
    const stored = await rows(t);
    expect(stored).toHaveLength(1);
    expect(stored[0].forgotten).toBeUndefined();
    const list = await admin(t).query(api.attributeTags.list, {});
    // Added again: left out (neither chip nor name), as a new tag is.
    expect(list.find((r) => r.token === "HC")!.meaning).toEqual({});
  });

  test("saving a meaning on a forgotten starting tag brings it back with that meaning", async () => {
    const t = newT();
    await admin(t).mutation(api.attributeTags.forget, { token: "HC" });
    await admin(t).mutation(api.attributeTags.save, { token: "HC", name: "Head Coach" });
    const stored = await rows(t);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ token: "HC", meaning: { kind: "tag", name: "Head Coach" } });
    expect(stored[0].forgotten).toBeUndefined();
  });

  test("forgetting an ordinary tag deletes its row, and a starting tag with a meaning goes hidden, not back to the overlay", async () => {
    const t = newT();
    await admin(t).mutation(api.attributeTags.save, { token: "XYZ", name: "Cross Zone" });
    await admin(t).mutation(api.attributeTags.save, { token: "PC", name: "Pitching Coach" });
    await admin(t).mutation(api.attributeTags.forget, { token: "XYZ" });
    await admin(t).mutation(api.attributeTags.forget, { token: "PC" });
    expect((await rows(t)).map((r) => r.token)).toEqual(["PC"]);
    expect((await rows(t))[0].forgotten).toBe(true);
    const list = await admin(t).query(api.attributeTags.list, {});
    expect(list.map((r) => r.token)).not.toContain("PC");
    expect(list.map((r) => r.token)).not.toContain("XYZ");
  });

  test("a hidden row does not count against the cap, and the range read still reaches every live tag", async () => {
    const t = newT();
    await t.run(async (ctx) => {
      for (let i = 0; i < MAX_ATTRIBUTE_TAGS - STARTING_TAGS.length; i += 1) {
        await ctx.db.insert("attributeTags", {
          token: `T${String(i).padStart(4, "0")}`,
          meaning: { kind: "dropped" },
          lastUpdated: WORLD_NOW,
        });
      }
    });
    for (const token of STARTING_TAG_TOKENS) await admin(t).mutation(api.attributeTags.forget, { token });
    // Thirty hidden rows on top of the full list: in force is MAX - 30, so there is room.
    const list = await admin(t).query(api.attributeTags.list, {});
    expect(list).toHaveLength(MAX_ATTRIBUTE_TAGS - STARTING_TAGS.length);
    await admin(t).mutation(api.attributeTags.add, { token: "ROOMY" });
    const after = await t.run((ctx) => loadTagMap(ctx));
    expect(after.map((e) => e.token)).toContain("ROOMY");
    expect(after.map((e) => e.token)).toContain("T0000");
  });
});

describe("add (NEO-915)", () => {
  test("puts a tag on the list as left out of listings, upper-cased and trimmed", async () => {
    const t = newT();
    expect(await admin(t).mutation(api.attributeTags.add, { token: "  trainr " })).toEqual({ token: "TRAINR" });
    expect(await rows(t)).toMatchObject([{ token: "TRAINR", meaning: { kind: "tag" } }]);
    const list = await admin(t).query(api.attributeTags.list, {});
    expect(list.find((r) => r.token === "TRAINR")!.meaning).toEqual({});
  });

  test("refuses a tag already on the list, a starting tag included", async () => {
    const t = newT();
    await admin(t).mutation(api.attributeTags.add, { token: "TRAINR" });
    await expect(admin(t).mutation(api.attributeTags.add, { token: "trainr" })).rejects.toThrow(
      "TRAINR is already on the list.",
    );
    await expect(admin(t).mutation(api.attributeTags.add, { token: "HC" })).rejects.toThrow(
      "HC is already on the list.",
    );
    await admin(t).mutation(api.attributeTags.save, { token: "XYZ", name: "Cross Zone" });
    await expect(admin(t).mutation(api.attributeTags.add, { token: "XYZ" })).rejects.toThrow(/already on the list/);
    expect(await rows(t)).toHaveLength(2);
  });

  test.each(["CO", "LL", "1st"])("refuses %s: it is a starting tag, already on the list", async (token) => {
    const t = newT();
    await expect(admin(t).mutation(api.attributeTags.add, { token })).rejects.toThrow(/is already on the list/);
    expect(await rows(t)).toHaveLength(0);
  });

  test.each(["MGR", "rc", "FY", "unmatched-1", "1/1"])(
    "refuses %s: NeonBinder already knows it",
    async (token) => {
      const t = newT();
      await expect(admin(t).mutation(api.attributeTags.add, { token })).rejects.toThrow(
        "NeonBinder already knows that tag, so it can't be added.",
      );
      expect(await rows(t)).toHaveLength(0);
    },
  );

  test.each(["", "   ", "X".repeat(33), "A\nB"])("refuses %j and stores nothing", async (token) => {
    const t = newT();
    await expect(admin(t).mutation(api.attributeTags.add, { token })).rejects.toThrow();
    expect(await rows(t)).toHaveLength(0);
  });

  test("refuses a caller who is not an admin, and writes nothing", async () => {
    const t = newT();
    await expect(t.mutation(api.attributeTags.add, { token: "TRAINR" })).rejects.toThrow();
    await expect(
      t.withIdentity({ subject: "user_tags_member" }).mutation(api.attributeTags.add, { token: "TRAINR" }),
    ).rejects.toThrow();
    expect(await rows(t)).toHaveLength(0);
  });
});

describe("a starting tag in Tidy Up and in a title (NEO-915)", () => {
  /** A stored card carrying `attributes`, and what the builder reads from it now. */
  async function cardWith(t: T, attributes: string[]) {
    return t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const bo = await addPlayer(ctx, w, "Bo Jackson");
      return printCard(ctx, w, {
        number: "1",
        extra: {
          playerIds: [bo],
          playerLinks: [{ playerId: bo, nameOnCard: "Bo Jackson" }],
          teamOnCardIds: [w.padres],
          ...(attributes.length > 0 ? { attributes } : {}),
        },
      });
    });
  }
  const textOf = (t: T, id: Id<"cardChecklist">) =>
    t.run(async (ctx) => {
      const stored = (await ctx.db.get(id))!;
      const { inputs } = await listingInputsForStoredCard(ctx as never, stored, newStoredCardReadCache());
      return { title: assessListingTitle(inputs).title, description: generateListingDescription(inputs) };
    });

  test("Tidy Up has no question for a starting tag, and still asks about one it does not know", async () => {
    const t = newT();
    const map = await t.run((ctx) => loadTagMap(ctx));
    expect(unknownTagTokens(["HC", "PC", "MP", "N", "XYZ"], map)).toEqual(["XYZ"]);
    await admin(t).mutation(api.attributeTags.forget, { token: "HC" });
    const after = await t.run((ctx) => loadTagMap(ctx));
    // Forgotten: Tidy Up asks again, as the Tags page promises.
    expect(unknownTagTokens(["HC", "PC"], after)).toEqual(["HC"]);
  });

  test("a dropped starting tag leaves the title as it was; forgetting it puts the tag in the title; naming it names it in the description", async () => {
    const t = newT();
    const without = await cardWith(t, []);
    const withHc = await cardWith(t, ["HC"]);
    const plain = await textOf(t, without);
    const dropped = await textOf(t, withHc);
    expect(dropped.title).toBe(plain.title);
    expect(dropped.description).toBe(plain.description);

    await admin(t).mutation(api.attributeTags.forget, { token: "HC" });
    expect((await textOf(t, withHc)).title).toContain("HC");

    await admin(t).mutation(api.attributeTags.save, { token: "HC", name: "Head Coach" });
    const named = await textOf(t, withHc);
    expect(named.title).not.toContain("HC");
    expect(named.description).toContain("Head Coach (HC).");
  });

  test("the retitle page reads a staff code's old meaning as left out, so a card with it is rebuilt when it is named", async () => {
    const t = newT();
    const id = await cardWith(t, ["HC"]);
    const stamped = await textOf(t, id);
    await t.run((ctx) => ctx.db.patch(id, { listingTitle: stamped.title, listingDescription: stamped.description }));
    await admin(t).mutation(api.attributeTags.save, {
      token: "HC",
      name: "Head Coach",
      cardId: id,
    });
    await drainScheduled(t);
    expect((await card(t, id))!.listingDescription).toContain("Head Coach (HC).");
  });
});

describe("the tag list at its bounds, and a row the code table now owns (NEO-915)", () => {
  const liveRow = (token: string) => ({ token, meaning: { kind: "dropped" as const }, lastUpdated: WORLD_NOW });

  test("a chain that is part-way through the leaf stops when the tag is forgotten, leaving the later pages' text alone", async () => {
    const t = newT();
    const { w, open } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const open = await printCard(ctx, w, { number: "0", extra: { attributes: ["XYZ"] } });
      for (let n = 1; n <= RETITLE_TAG_PAGE_SIZE + 5; n += 1) {
        const id = await printCard(ctx, w, { number: String(n), extra: { attributes: ["XYZ"] } });
        await stampGeneratedTitle(ctx, id);
      }
      return { w, open };
    });
    const withTag = async () =>
      (await t.run((ctx) => ctx.db.query("cardChecklist").collect())).filter(
        (c) => c._id !== open && (c.listingTitle ?? "").includes("XYZ"),
      ).length;
    expect(await withTag()).toBe(RETITLE_TAG_PAGE_SIZE + 5);

    await admin(t).mutation(api.attributeTags.save, { token: "XYZ", name: "Cross Zone", cardId: open });
    const row = (await rows(t)).find((r) => r.token === "XYZ")!;
    // The first page runs by hand: the leaf is longer than a page, so it schedules the next.
    const first = await t.mutation(internal.attributeTags.retitleTagPage, {
      leafId: w.base,
      token: "XYZ",
      runId: row.lastUpdated,
      cursor: null,
      openCardId: open,
    });
    expect(first.done).toBe(false);
    expect(first.retitled).toBeGreaterThan(0);
    const afterFirst = await withTag();
    expect(afterFirst).toBeGreaterThan(0);

    await admin(t).mutation(api.attributeTags.forget, { token: "XYZ" });
    await drainScheduled(t);
    // Not one more card was rebuilt once the tag was forgotten.
    expect(await withTag()).toBe(afterFirst);
  });

  test("500 live rows beside 30 hidden starting-tag rows still list and map the last token", async () => {
    const t = newT();
    await t.run(async (ctx) => {
      for (let i = 0; i < MAX_ATTRIBUTE_TAGS; i += 1) {
        await ctx.db.insert("attributeTags", liveRow(`T${String(i).padStart(4, "0")}`));
      }
      for (const token of STARTING_TAG_TOKENS) {
        await ctx.db.insert("attributeTags", { ...liveRow(token), forgotten: true });
      }
    });
    const list = await admin(t).query(api.attributeTags.list, {});
    expect(list).toHaveLength(MAX_ATTRIBUTE_TAGS);
    expect(list.map((r) => r.token)).toContain("T0499");
    expect((await t.run((ctx) => loadTagMap(ctx))).map((e) => e.token)).toContain("T0499");
    expect(await t.query(internal.attributeTags.nameTagTokens, {})).toContain("T0499");
  });

  test("the five-hundredth tag is accepted and the five-hundred-and-first is refused", async () => {
    const t = newT();
    await t.run(async (ctx) => {
      // In force: these plus the 30 starting tags = one short of the cap.
      for (let i = 0; i < MAX_ATTRIBUTE_TAGS - STARTING_TAGS.length - 1; i += 1) {
        await ctx.db.insert("attributeTags", liveRow(`T${String(i).padStart(4, "0")}`));
      }
    });
    expect(await admin(t).query(api.attributeTags.list, {})).toHaveLength(MAX_ATTRIBUTE_TAGS - 1);
    await admin(t).mutation(api.attributeTags.add, { token: "LAST-ONE" });
    expect(await admin(t).query(api.attributeTags.list, {})).toHaveLength(MAX_ATTRIBUTE_TAGS);
    await expect(admin(t).mutation(api.attributeTags.add, { token: "ONE-TOO-MANY" })).rejects.toThrow(
      /already \d+ tags/,
    );
  });

  test("a stored row whose token the code table owns is out of the list, the map and the name tokens, and refuses no checklist", async () => {
    const t = newT();
    await t.run(async (ctx) => {
      // Written before MGR and SP were code chips; nothing here can write one now.
      await ctx.db.insert("attributeTags", { ...liveRow("MGR"), meaning: { kind: "named", name: "Manager" } });
      await ctx.db.insert("attributeTags", liveRow("SP"));
      await ctx.db.insert("attributeTags", liveRow("ZZTOP"));
    });
    const list = (await admin(t).query(api.attributeTags.list, {})).map((r) => r.token);
    expect(list).toContain("ZZTOP");
    expect(list).not.toContain("MGR");
    expect(list).not.toContain("SP");
    const map = (await t.run((ctx) => loadTagMap(ctx))).map((e) => e.token);
    expect(map).toContain("ZZTOP");
    expect(map).not.toContain("MGR");
    expect(map).not.toContain("SP");
    const tokens = await t.query(internal.attributeTags.nameTagTokens, {});
    expect(tokens).toContain("ZZTOP");
    expect(tokens).not.toContain("MGR");
    expect(tokens).not.toContain("SP");

    // The parser reads the same tokens, so what it claims the upload accepts.
    const nameTags = nameTagSetOf(tokens);
    const parsed = parsePublishedChecklist("1 Pat Smith SP\n2 Pat Jones ZZTOP\n3 Pete Rose MGR", { nameTags });
    expect(parsed.rows.map((r) => r.players).slice(1)).toEqual([["Pat Jones"], ["Pete Rose"]]);
    expect(parsed.rows[1].chips).toEqual(["ZZTOP"]);
    // The code-table row is out of the list, but SP is a code letter a name
    // prints, so it is claimed all the same (NEO-1109).
    expect(parsed.rows[0].chips).toEqual(["SP"]);
    expect(() =>
      checkPublishedChecklist({
        rows: parsed.rows.map(({ number, players, teams, chips, manager }) => ({
          number,
          players,
          teams,
          ...(chips ? { chips } : {}),
          ...(manager ? { manager } : {}),
        })),
      }),
    ).not.toThrow();
  });
});

describe("a chip's life on a tag that is not a starting tag (NEO-915)", () => {
  type Snap = { title: string | undefined; description: string | undefined; attributes: string[] | undefined };
  const snap = async (t: T, id: Id<"cardChecklist">): Promise<Snap> => {
    const c = (await card(t, id))!;
    return { title: c.listingTitle, description: c.listingDescription, attributes: c.attributes };
  };
  const save = async (t: T, s: World, args: { chip?: string; name?: string }) => {
    await admin(t).mutation(api.attributeTags.save, {
      token: "xyz",
      ...(args.chip !== undefined ? { chip: args.chip } : {}),
      ...(args.name !== undefined ? { name: args.name } : {}),
      cardId: s.open,
    });
    await drainScheduled(t);
  };
  /** The four saves in turn, each with the three kinds of card and the tag row after it. */
  async function walk() {
    const t = newT();
    const s = await setup(t);
    const hand = await snap(t, s.typed);
    const steps: Array<{
      open: Snap;
      generated: Snap;
      typed: Snap;
      row: unknown;
    }> = [];
    const record = async () =>
      steps.push({
        open: await snap(t, s.open),
        generated: await snap(t, s.generated),
        typed: await snap(t, s.typed),
        row: (await rows(t)).map((r) => ({ token: r.token, meaning: r.meaning })),
      });
    await save(t, s, { chip: "QQ" });
    await record();
    await save(t, s, { chip: "ZZ" });
    await record();
    await save(t, s, { name: "Cross Zone" });
    await record();
    await save(t, s, {});
    await record();
    return { t, s, hand, steps };
  }
  const tail = (title: string | undefined) => title?.split(" ").slice(-1)[0];

  test("the open card follows each save: chip in the title, name in the description, neither left out", async () => {
    const { steps } = await walk();
    const [saved, edited, nameOnly, neither] = steps;
    expect(saved.row).toEqual([{ token: "XYZ", meaning: { kind: "tag", chip: "QQ" } }]);
    expect(tail(saved.open.title)).toBe("QQ");
    expect(saved.open.description).not.toContain("Attribute:");
    expect(saved.open.description).not.toContain("XYZ");

    expect(edited.row).toEqual([{ token: "XYZ", meaning: { kind: "tag", chip: "ZZ" } }]);
    expect(tail(edited.open.title)).toBe("ZZ");
    expect(edited.open.title).not.toContain("QQ");

    expect(nameOnly.row).toEqual([{ token: "XYZ", meaning: { kind: "tag", name: "Cross Zone" } }]);
    expect(nameOnly.open.title).not.toMatch(/\b(QQ|ZZ|XYZ)\b/);
    expect(nameOnly.open.description).toContain("Cross Zone (XYZ).");

    expect(neither.row).toEqual([{ token: "XYZ", meaning: { kind: "tag" } }]);
    expect(neither.open.title).not.toMatch(/\b(QQ|ZZ|XYZ)\b/);
    expect(neither.open.description).not.toContain("XYZ");
    expect(neither.open.description).not.toContain("Cross Zone");
    // The card's own token is kept through all of it.
    for (const step of steps) expect(step.open.attributes).toEqual(["XYZ"]);
  });

  test("another card NB wrote follows the open card through every save", async () => {
    const { steps } = await walk();
    const [saved, edited, nameOnly, neither] = steps;
    expect(tail(saved.generated.title)).toBe("QQ");
    expect(saved.generated.description).not.toContain("Attribute:");
    expect(tail(edited.generated.title)).toBe("ZZ");
    expect(nameOnly.generated.title).not.toMatch(/\b(QQ|ZZ|XYZ)\b/);
    expect(nameOnly.generated.description).toContain("Cross Zone (XYZ).");
    expect(neither.generated.title).not.toMatch(/\b(QQ|ZZ|XYZ)\b/);
    expect(neither.generated.description).not.toMatch(/XYZ|Cross Zone/i);
    // Its own token is kept as written.
    for (const step of steps) expect(step.generated.attributes).toEqual(["xyz"]);
  });

  test("a hand-edited card is never touched by any of them", async () => {
    const { hand, steps } = await walk();
    expect(hand).toEqual({
      title: "Hand typed title XYZ",
      description: "Hand typed description",
      attributes: ["XYZ"],
    });
    for (const step of steps) expect(step.typed).toEqual(hand);
  });
});
