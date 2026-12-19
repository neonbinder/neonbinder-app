/**
 * NEO-743 — the card-tag vocabulary's functions (convex/attributeTags.ts):
 * define / drop / mapToChip / forget / list, the bounds they hold, the retitle of the open
 * card and the scheduled pages over its leaf, and the readers that put the
 * table into a title (cards born with a tag, a stored card regenerated).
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
import { STARTING_TAGS } from "../lib/cards/staff-code-tokens";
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
  admin(t).mutation(api.attributeTags.define, {
    token: args.token ?? "xyz",
    name: args.name ?? "Cross Zone",
    ...(args.cardId === null ? {} : { cardId: args.cardId ?? s.open }),
  });

describe("define / drop / forget / list", () => {
  test("define stores the token trimmed and upper-cased with the name trimmed and its one full stop stripped", async () => {
    const t = newT();
    const out = await admin(t).mutation(api.attributeTags.define, { token: "  xyz ", name: "  Cross Zone. " });
    expect(out).toEqual({ token: "XYZ", openCardRetitled: false, scheduled: false });
    const [row] = await rows(t);
    expect(row).toMatchObject({ token: "XYZ", meaning: { kind: "named", name: "Cross Zone" } });
    expect(typeof row.lastUpdated).toBe("number");
  });

  test("a second define of the token patches the row; drop switches it; forget removes it", async () => {
    const t = newT();
    await admin(t).mutation(api.attributeTags.define, { token: "XYZ", name: "Cross Zone" });
    await admin(t).mutation(api.attributeTags.define, { token: "xyz", name: "Crossed" });
    expect(await rows(t)).toHaveLength(1);
    expect((await rows(t))[0].meaning).toEqual({ kind: "named", name: "Crossed" });
    await admin(t).mutation(api.attributeTags.drop, { token: "XYZ" });
    expect(await rows(t)).toHaveLength(1);
    expect((await rows(t))[0].meaning).toEqual({ kind: "dropped" });
    await admin(t).mutation(api.attributeTags.define, { token: "XYZ", name: "Back" });
    expect((await rows(t))[0].meaning).toEqual({ kind: "named", name: "Back" });
    expect(await admin(t).mutation(api.attributeTags.forget, { token: " xyz" })).toEqual({ removed: true });
    expect(await rows(t)).toHaveLength(0);
    expect(await admin(t).mutation(api.attributeTags.forget, { token: "XYZ" })).toEqual({ removed: false });
  });

  test("forget of a token no row could hold removes nothing and does not throw (S3)", async () => {
    const t = newT();
    await admin(t).mutation(api.attributeTags.define, { token: "XYZ", name: "Cross Zone" });
    for (const bad of ["", "   ", "X".repeat(33), "A\nB"]) {
      expect(await admin(t).mutation(api.attributeTags.forget, { token: bad }), JSON.stringify(bad)).toEqual({
        removed: false,
      });
    }
    expect(await rows(t)).toHaveLength(1);
  });

  test("list answers every row in token order, with its meaning and when it was written", async () => {
    const t = newT();
    await admin(t).mutation(api.attributeTags.drop, { token: "ZZZ" });
    await admin(t).mutation(api.attributeTags.define, { token: "AAA", name: "First" });
    const list = await admin(t).query(api.attributeTags.list, {});
    // The starting tags (NEO-915) are in force beside the two rows.
    expect(list.map((r) => r.token)).toEqual([...STARTING_TAGS, "AAA", "ZZZ"].sort());
    expect(list.find((r) => r.token === "AAA")!.meaning).toEqual({ kind: "named", name: "First" });
    expect(list.find((r) => r.token === "ZZZ")!.meaning).toEqual({ kind: "dropped" });
  });

  test.each(["RC", "tc", "LL", "MGR", "FY", "unmatched-1", "SN25", "1/1"])(
    "refuses %s: the code table wins",
    async (token) => {
      const t = newT();
      await expect(admin(t).mutation(api.attributeTags.define, { token, name: "Mine" })).rejects.toThrow(
        /already knows/,
      );
      await expect(admin(t).mutation(api.attributeTags.drop, { token })).rejects.toThrow(/already knows/);
      expect(await rows(t)).toHaveLength(0);
    },
  );

  test("holds the bounds: token 1-32, name trimmed 1-40, no control characters, no brackets", async () => {
    const t = newT();
    const tryDefine = (token: string, name: string) =>
      admin(t).mutation(api.attributeTags.define, { token, name });
    await expect(tryDefine("   ", "Name")).rejects.toThrow();
    await expect(tryDefine("x".repeat(33), "Name")).rejects.toThrow();
    await expect(tryDefine("a\nb", "Name")).rejects.toThrow();
    await expect(tryDefine("XYZ", "   ")).rejects.toThrow();
    await expect(tryDefine("XYZ", ".")).rejects.toThrow();
    await expect(tryDefine("XYZ", "x".repeat(41))).rejects.toThrow();
    await expect(tryDefine("XYZ", "Two\nLines")).rejects.toThrow();
    await expect(tryDefine("XYZ", "Name (X)")).rejects.toThrow();
    await expect(admin(t).mutation(api.attributeTags.drop, { token: "" })).rejects.toThrow();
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
    await expect(admin(t).mutation(api.attributeTags.drop, { token: "ONE-TOO-MANY" })).rejects.toThrow(
      /already \d+ tags/,
    );
    await expect(admin(t).mutation(api.attributeTags.add, { token: "ONE-TOO-MANY" })).rejects.toThrow(
      /already \d+ tags/,
    );
    await admin(t).mutation(api.attributeTags.define, { token: "T0007", name: "Seven" });
    expect(await rows(t)).toHaveLength(MAX_ATTRIBUTE_TAGS - STARTING_TAGS.length);
    await admin(t).mutation(api.attributeTags.forget, { token: "T0001" });
    await admin(t).mutation(api.attributeTags.drop, { token: "ONE-TOO-MANY" });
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
    await admin(t).mutation(api.attributeTags.drop, { token: "XYZ", cardId: s.open });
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
    await admin(t).mutation(api.attributeTags.drop, { token: "XYZ", cardId: s.open });
    await drainScheduled(t);
    const generated = (await card(t, s.generated))!;
    expect(generated.listingDescription).not.toContain("XYZ");
    expect(generated.listingTitle).not.toContain("XYZ");
  });

  test("two quick saves leave one live chain: the older page ends, the newer one decides", async () => {
    const t = newT();
    const s = await setup(t);
    await define(t, s);
    await admin(t).mutation(api.attributeTags.drop, { token: "XYZ", cardId: s.open });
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
    await admin(t).mutation(api.attributeTags.define, { token: "XYZ", name: "Cross Zone" });
    await admin(t).mutation(api.attributeTags.drop, { token: "OTHER" });
    expect((await inputsOf(t, s.open)).attributeTags).toEqual([
      { token: "XYZ", meaning: { kind: "named", name: "Cross Zone" } },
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
    await admin(t).mutation(api.attributeTags.drop, { token: "ZZZ" });
    await admin(t).mutation(api.attributeTags.define, { token: "AAA", name: "First" });
    const map = await t.run((ctx) => loadTagMap(ctx));
    expect(map.map((e) => e.token)).toEqual([...STARTING_TAGS, "AAA", "ZZZ"].sort());
  });

  test("a hand-added card is born with the tag already out of its title and named in its description", async () => {
    const t = newT();
    const s = await setup(t);
    await admin(t).mutation(api.attributeTags.define, { token: "XYZ", name: "Cross Zone" });
    await admin(t).mutation(api.attributeTags.drop, { token: "QQQ" });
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
// NEO-743 (Jason, 2026-12-07: "Yes, offer chips too") — a tag mapped to a chip
// ---------------------------------------------------------------------------

describe("mapToChip: a tag that is one of NB's chips", () => {
  const mapToChip = (t: T, s: World, args: { token?: string; chip?: string; cardId?: Id<"cardChecklist"> | null } = {}) =>
    admin(t).mutation(api.attributeTags.mapToChip, {
      token: args.token ?? "xyz",
      chip: args.chip ?? "CO",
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

  test("stores {kind: chip} with the chip upper-cased and the token normalised", async () => {
    const t = newT();
    const s = await setup(t);
    const out = await mapToChip(t, s, { token: "  hc ", chip: " co ", cardId: null });
    expect(out).toEqual({ token: "HC", openCardRetitled: false, scheduled: false });
    expect(await rows(t)).toMatchObject([{ token: "HC", meaning: { kind: "chip", chip: "CO" } }]);
    // The stored row wins over the starting tag's overlay (NEO-915).
    const list = await admin(t).query(api.attributeTags.list, {});
    expect(list.find((r) => r.token === "HC")!.meaning).toEqual({ kind: "chip", chip: "CO" });
  });

  test.each(["AU", "SP", "SSP", "RELIC", "NUM", "MGR", "FY", "VAR", "ZZZ", "", "  ", "UNMATCHED-BSC"])(
    "refuses %j as a chip: only the card-type chips and RC are offered",
    async (chip) => {
      const t = newT();
      const s = await setup(t);
      await expect(mapToChip(t, s, { chip })).rejects.toThrow(/card-type chip/);
      expect(await rows(t)).toHaveLength(0);
    },
  );

  test("refuses a chip argument past 16 characters before normalising it, with the same message", async () => {
    const t = newT();
    const s = await setup(t);
    const huge = " ".repeat(40) + "co";
    await expect(mapToChip(t, s, { chip: huge })).rejects.toThrow(
      "Pick one of NeonBinder's card-type chips or Rookie Card for that tag.",
    );
    await expect(mapToChip(t, s, { chip: "C".repeat(5000) })).rejects.toThrow(/card-type chip/);
    expect(await rows(t)).toHaveLength(0);
    // Padding inside the bound is still trimmed.
    await mapToChip(t, s, { chip: " ".repeat(7) + "co" + " ".repeat(7), cardId: null });
    expect((await rows(t))[0].meaning).toEqual({ kind: "chip", chip: "CO" });
  });

  test.each(["TC", "CL", "LL", "AS", "HL", "RB", "PS", "AW", "CO", "DP", "IR", "PB", "1st", "RC", "rc"])(
    "accepts the chip %s",
    async (chip) => {
      const t = newT();
      const s = await setup(t);
      await mapToChip(t, s, { chip, cardId: null });
      expect((await rows(t))[0].meaning).toEqual({ kind: "chip", chip: chip.toUpperCase() });
    },
  );

  test("holds the same bounds as define and drop: code tokens, token length, the cap, a gone card", async () => {
    const t = newT();
    const s = await setup(t);
    for (const token of ["RC", "tc", "MGR", "unmatched-1", "SN25", "1/1"]) {
      await expect(mapToChip(t, s, { token }), token).rejects.toThrow(/already knows/);
    }
    for (const token of ["", "   ", "x".repeat(33), "a\nb"]) {
      await expect(mapToChip(t, s, { token }), JSON.stringify(token)).rejects.toThrow();
    }
    expect(await rows(t)).toHaveLength(0);
    const gone = await t.run(async (ctx) => {
      const id = await printCard(ctx, s.w, { number: "98" });
      await ctx.db.delete(id);
      return id;
    });
    await expect(mapToChip(t, s, { cardId: gone })).rejects.toThrow(/gone/);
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
    await expect(mapToChip(t, s, { token: "ONE-TOO-MANY", cardId: null })).rejects.toThrow(/already \d+ tags/);
    await mapToChip(t, s, { token: "T0007", cardId: null });
    expect(await rows(t)).toHaveLength(MAX_ATTRIBUTE_TAGS - STARTING_TAGS.length);
  });

  test("one row per token: it switches between named, dropped and chip, and the same chip again writes nothing", async () => {
    const t = newT();
    const s = await setup(t);
    await define(t, s, { cardId: null });
    expect((await rows(t))[0].meaning).toEqual({ kind: "named", name: "Cross Zone" });
    await mapToChip(t, s, { cardId: null });
    expect(await rows(t)).toHaveLength(1);
    expect((await rows(t))[0].meaning).toEqual({ kind: "chip", chip: "CO" });
    const [row] = await rows(t);
    const again = await mapToChip(t, s);
    expect(again.scheduled).toBe(false);
    expect((await rows(t))[0]).toEqual(row);
    await mapToChip(t, s, { chip: "TC", cardId: null });
    expect((await rows(t))[0].meaning).toEqual({ kind: "chip", chip: "TC" });
    await admin(t).mutation(api.attributeTags.drop, { token: "XYZ" });
    expect((await rows(t))[0].meaning).toEqual({ kind: "dropped" });
    await mapToChip(t, s, { cardId: null });
    await define(t, s, { cardId: null, name: "Back" });
    expect(await rows(t)).toHaveLength(1);
    expect((await rows(t))[0].meaning).toEqual({ kind: "named", name: "Back" });
  });

  test("the open card is rebuilt now to the text a card stored with the chip has", async () => {
    const t = newT();
    const s = await setup(t);
    const expected = await textWithChipStored(t, s.open, "CO");
    expect(expected.description).toContain("Coach (CO).");
    expect(expected.title).not.toMatch(/XYZ|\bCO\b/);
    const before = (await card(t, s.open))!;
    expect(before.listingDescription).toContain("Attribute: XYZ.");
    const out = await mapToChip(t, s);
    expect(out).toEqual({ token: "XYZ", openCardRetitled: true, scheduled: true });
    const after = (await card(t, s.open))!;
    expect(after.listingTitle).toBe(expected.title);
    expect(after.listingDescription).toBe(expected.description);
    // The stored chips are the record: the card still carries the tag.
    expect(after.attributes).toEqual(["XYZ"]);
  });

  test("a tag mapped to RC rebuilds the open card to the text a stored RC card has (ROO, NEO-743)", async () => {
    const t = newT();
    const s = await setup(t);
    const expected = await textWithChipStored(t, s.open, "RC");
    expect(expected.description).toContain("Rookie Card (RC).");
    expect(expected.title).toMatch(/\bRC\b/);
    const out = await mapToChip(t, s, { chip: "rc" });
    expect(out).toEqual({ token: "XYZ", openCardRetitled: true, scheduled: true });
    const after = (await card(t, s.open))!;
    expect(after.listingTitle).toBe(expected.title);
    expect(after.listingDescription).toBe(expected.description);
    expect(after.listingDescription).not.toContain("XYZ");
    // The stored chips are the record: the card still carries the tag.
    expect(after.attributes).toEqual(["XYZ"]);
  });

  test("the pages rebuild the leaf's generated cards, leave a hand edit and other leaves alone", async () => {
    const t = newT();
    const s = await setup(t);
    const was = {
      plain: (await card(t, s.plain))!,
      elsewhere: (await card(t, s.elsewhere))!,
      typed: (await card(t, s.typed))!,
    };
    await mapToChip(t, s);
    await drainScheduled(t);
    const generated = (await card(t, s.generated))!;
    expect(generated.listingTitle).not.toContain("xyz");
    expect(generated.listingDescription).toContain("Coach (CO).");
    expect(generated.listingDescription).not.toContain("Attribute:");
    expect(await card(t, s.typed)).toEqual(was.typed);
    expect(await card(t, s.plain)).toEqual(was.plain);
    expect(await card(t, s.elsewhere)).toEqual(was.elsewhere);
  });

  test("a page reads the card as it was BEFORE: chip to named and chip to dropped reach a chip-mapped card", async () => {
    const t = newT();
    const s = await setup(t);
    await mapToChip(t, s);
    await drainScheduled(t);
    expect((await card(t, s.generated))!.listingDescription).toContain("Coach (CO).");
    await define(t, s);
    await drainScheduled(t);
    const named = (await card(t, s.generated))!;
    expect(named.listingDescription).toContain("Cross Zone (XYZ).");
    expect(named.listingDescription).not.toContain("Coach (CO).");
    await mapToChip(t, s);
    await drainScheduled(t);
    expect((await card(t, s.generated))!.listingDescription).toContain("Coach (CO).");
    await admin(t).mutation(api.attributeTags.drop, { token: "XYZ", cardId: s.open });
    await drainScheduled(t);
    const dropped = (await card(t, s.generated))!;
    expect(dropped.listingDescription).not.toContain("Coach");
    expect(dropped.listingDescription).not.toContain("XYZ");
  });

  test("a card stored with CO and the tag both reads one CO, and the forget returns the tag to unknown", async () => {
    const t = newT();
    const s = await setup(t);
    await t.run((ctx) => ctx.db.patch(s.open, { attributes: ["CO", "XYZ"] }));
    await mapToChip(t, s);
    const after = (await card(t, s.open))!;
    expect(after.listingDescription!.match(/Coach \(CO\)\./g)).toHaveLength(1);
    await admin(t).mutation(api.attributeTags.forget, { token: "XYZ" });
    const map = await t.run((ctx) => loadTagMap(ctx));
    expect(unknownTagTokens(["CO", "XYZ"], map)).toEqual(["XYZ"]);
  });

  test("a mapped tag is not unknown; one with no row, and one mapped to nothing real, still is", async () => {
    const t = newT();
    const s = await setup(t);
    await mapToChip(t, s, { cardId: null });
    const map = await t.run((ctx) => loadTagMap(ctx));
    expect(unknownTagTokens(["xyz", "OTHER"], map)).toEqual(["OTHER"]);
    // A hand-written row naming a chip the vocabulary does not offer reads as no row.
    await t.run((ctx) =>
      ctx.db.insert("attributeTags", { token: "BAD", meaning: { kind: "chip", chip: "AU" }, lastUpdated: WORLD_NOW }),
    );
    const withBad = await t.run((ctx) => loadTagMap(ctx));
    expect(withBad.map((e) => e.token)).toEqual([...STARTING_TAGS, "XYZ"].sort());
    expect(unknownTagTokens(["BAD"], withBad)).toEqual(["BAD"]);
  });

  test("the collection side reads the mapped tag as the chip: the catalog feature and a smart-binder CO rule", async () => {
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
    await mapToChip(t, s, { cardId: null });
    expect(await read()).toEqual({ catalog: ["CO"], viaCard: ["CO"], matches: true });
    await admin(t).mutation(api.attributeTags.drop, { token: "XYZ" });
    expect(await read()).toEqual({ catalog: [], viaCard: [], matches: false });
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
});

// ---------------------------------------------------------------------------
// NEO-915: staff codes are tags. The starting tags are an overlay in the one
// reader, `add` puts a tag on the list, and forgetting a starting tag keeps its
// row (hidden) so it stays gone.
// ---------------------------------------------------------------------------

describe("the starting tags (NEO-915)", () => {
  const STARTING = [...STARTING_TAGS].sort();

  test("an empty table lists every starting tag as left out of listings, with no row stored", async () => {
    const t = newT();
    const list = await admin(t).query(api.attributeTags.list, {});
    expect(list.map((r) => r.token)).toEqual(STARTING);
    expect(list.every((r) => r.meaning.kind === "dropped" && r.lastUpdated === 0)).toBe(true);
    expect(await rows(t)).toHaveLength(0);
  });

  test("the name reader holds the starting tags, and MGR and CO whatever the list says", async () => {
    const t = newT();
    const set = new Set(await t.run(async (ctx) => [...(await loadNameTags(ctx))]));
    for (const token of [...STARTING_TAGS, "MGR", "CO"]) expect(set.has(token), token).toBe(true);
    await admin(t).mutation(api.attributeTags.forget, { token: "HC" });
    await admin(t).mutation(api.attributeTags.add, { token: "trainr" });
    const after = new Set(await t.run(async (ctx) => [...(await loadNameTags(ctx))]));
    expect(after.has("HC")).toBe(false);
    expect(after.has("TRAINR")).toBe(true);
    expect(after.has("MGR") && after.has("CO")).toBe(true);
    // The internal read the actions use answers the same tokens.
    const tokens = await t.query(internal.attributeTags.nameTagTokens, {});
    expect(tokens).toContain("TRAINR");
    expect(tokens).not.toContain("HC");
  });

  test("a stored row wins over the overlay", async () => {
    const t = newT();
    await admin(t).mutation(api.attributeTags.define, { token: "HC", name: "Head Coach" });
    const list = await admin(t).query(api.attributeTags.list, {});
    expect(list.filter((r) => r.token === "HC")).toHaveLength(1);
    expect(list.find((r) => r.token === "HC")!.meaning).toEqual({ kind: "named", name: "Head Coach" });
    expect(list.find((r) => r.token === "PC")!.meaning).toEqual({ kind: "dropped" });
    expect(await rows(t)).toHaveLength(1);
  });

  test("saving the meaning a starting tag already has writes nothing", async () => {
    const t = newT();
    await admin(t).mutation(api.attributeTags.drop, { token: "HC" });
    expect(await rows(t)).toHaveLength(0);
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
    expect(list.find((r) => r.token === "HC")!.meaning).toEqual({ kind: "dropped" });
  });

  test("saving a meaning on a forgotten starting tag brings it back with that meaning", async () => {
    const t = newT();
    await admin(t).mutation(api.attributeTags.forget, { token: "HC" });
    await admin(t).mutation(api.attributeTags.define, { token: "HC", name: "Head Coach" });
    const stored = await rows(t);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ token: "HC", meaning: { kind: "named", name: "Head Coach" } });
    expect(stored[0].forgotten).toBeUndefined();
  });

  test("forgetting an ordinary tag deletes its row, and a starting tag with a meaning goes hidden, not back to the overlay", async () => {
    const t = newT();
    await admin(t).mutation(api.attributeTags.define, { token: "XYZ", name: "Cross Zone" });
    await admin(t).mutation(api.attributeTags.define, { token: "PC", name: "Pitching Coach" });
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
    for (const token of STARTING_TAGS) await admin(t).mutation(api.attributeTags.forget, { token });
    // Seventeen hidden rows on top of the full list: in force is MAX - 17, so there is room.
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
    expect(await rows(t)).toMatchObject([{ token: "TRAINR", meaning: { kind: "dropped" } }]);
    const list = await admin(t).query(api.attributeTags.list, {});
    expect(list.find((r) => r.token === "TRAINR")!.meaning).toEqual({ kind: "dropped" });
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
    await admin(t).mutation(api.attributeTags.define, { token: "XYZ", name: "Cross Zone" });
    await expect(admin(t).mutation(api.attributeTags.add, { token: "XYZ" })).rejects.toThrow(/already on the list/);
    expect(await rows(t)).toHaveLength(2);
  });

  test.each(["MGR", "CO", "LL", "rc", "FY", "unmatched-1", "1/1"])(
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

    await admin(t).mutation(api.attributeTags.define, { token: "HC", name: "Head Coach" });
    const named = await textOf(t, withHc);
    expect(named.title).not.toContain("HC");
    expect(named.description).toContain("Head Coach (HC).");
  });

  test("the retitle page reads a starting tag's old meaning as dropped, so a card with it is rebuilt when it is named", async () => {
    const t = newT();
    const id = await cardWith(t, ["HC"]);
    const stamped = await textOf(t, id);
    await t.run((ctx) => ctx.db.patch(id, { listingTitle: stamped.title, listingDescription: stamped.description }));
    await admin(t).mutation(api.attributeTags.define, {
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

    await admin(t).mutation(api.attributeTags.define, { token: "XYZ", name: "Cross Zone", cardId: open });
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

  test("500 live rows beside 17 hidden starting-tag rows still list and map the last token", async () => {
    const t = newT();
    await t.run(async (ctx) => {
      for (let i = 0; i < MAX_ATTRIBUTE_TAGS; i += 1) {
        await ctx.db.insert("attributeTags", liveRow(`T${String(i).padStart(4, "0")}`));
      }
      for (const token of STARTING_TAGS) {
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
      // In force: these plus the 17 starting tags = one short of the cap.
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
    // The code-table row claims nothing: SP is not a tag chip.
    expect(parsed.rows[0].chips).toBeUndefined();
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
