/**
 * NEO-743 — the card-tag vocabulary's functions (convex/attributeTags.ts):
 * define / drop / forget / list, the bounds they hold, the retitle of the open
 * card and the scheduled pages over its leaf, and the readers that put the
 * table into a title (cards born with a tag, a stored card regenerated).
 *
 * The admin gate of the four public functions is pinned in
 * `publicFunctionAuth.test.ts`.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { cancelScheduled, drainScheduled } from "../lib/testing/drain-scheduled";
import { addPlayer, printCard, seedTidyWorld, WORLD_NOW } from "../lib/testing/tidy-world";
import { listingInputsForStoredCard, newStoredCardReadCache } from "./storedCardTitle";
import { assessListingTitle, generateListingDescription } from "./features/generateListing";
import { MAX_ATTRIBUTE_TAGS } from "./lib/attributeTags";
import { loadTagMap } from "./lib/attributeTagStore";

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
    expect(list.map((r) => r.token)).toEqual(["AAA", "ZZZ"]);
    expect(list[0].meaning).toEqual({ kind: "named", name: "First" });
    expect(list[1].meaning).toEqual({ kind: "dropped" });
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
      for (let i = 0; i < MAX_ATTRIBUTE_TAGS; i += 1) {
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
    await admin(t).mutation(api.attributeTags.define, { token: "T0007", name: "Seven" });
    expect(await rows(t)).toHaveLength(MAX_ATTRIBUTE_TAGS);
    await admin(t).mutation(api.attributeTags.forget, { token: "T0001" });
    await admin(t).mutation(api.attributeTags.drop, { token: "ONE-TOO-MANY" });
    expect(await rows(t)).toHaveLength(MAX_ATTRIBUTE_TAGS);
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
    expect(map.map((e) => e.token)).toEqual(["AAA", "ZZZ"]);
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
