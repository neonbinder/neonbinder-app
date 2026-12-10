/**
 * NEO-780 — `setsToBuild`: this year's sets that carry a BSC id whose Base has
 * no linked probed card. Live, nothing stored, admin only.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { insertTestCard } from "../lib/testing/card-row";
import { SETS_TO_BUILD_CAP } from "./setsToBuild";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const makeT = () => convexTest(schema, modules);
type T = ReturnType<typeof makeT>;

const ADMIN = { subject: "admin", role: "admin" };
const SIGNED_IN = { subject: "user" };
const NOW = 1_700_000_000_000;
const THIS_YEAR = new Date().getUTCFullYear();

type Level = "sport" | "year" | "manufacturer" | "setName" | "variantType";

async function row(
  t: T,
  level: Level,
  value: string,
  parentId?: Id<"selectorOptions">,
  bsc?: string,
): Promise<Id<"selectorOptions">> {
  return t.run(async (ctx) =>
    ctx.db.insert("selectorOptions", {
      level,
      value,
      parentId,
      platformData: bsc ? { bsc: { b0: bsc } } : {},
      children: [],
      lastUpdated: NOW,
    }),
  );
}

type CardSpec = { number: string; bsc?: string };

/** A set under `brandId` with a Base holding `cards` (undefined: no Base type at all). */
async function seedSet(
  t: T,
  brandId: Id<"selectorOptions">,
  name: string,
  opts: { bsc?: string | null; cards?: CardSpec[] | null } = {},
) {
  const bsc = opts.bsc === null ? undefined : (opts.bsc ?? `bsc-${name}`);
  const setId = await row(t, "setName", name, brandId, bsc);
  if (opts.cards === null) return { setId };
  const baseId = await row(t, "variantType", "Base", setId);
  await t.run(async (ctx) => {
    for (const [i, card] of (opts.cards ?? []).entries()) {
      await insertTestCard(ctx, {
        selectorOptionId: baseId,
        cardNumber: card.number,
        cardName: `Player ${card.number}`,
        platformData: card.bsc ? { bsc: { ref: card.bsc } } : {},
        sortOrder: i,
        lastUpdated: NOW,
      });
    }
  });
  return { setId, baseId };
}

async function world(t: T, sportBsc: string | null = "baseball-bsc") {
  const sport = await row(t, "sport", "Baseball", undefined, sportBsc ?? undefined);
  const year = await row(t, "year", String(THIS_YEAR), sport);
  const brand = await row(t, "manufacturer", "Topps", year);
  return { sport, year, brand };
}

const asAdmin = (t: T) => t.withIdentity(ADMIN);

describe("setsToBuild: which sets are listed", () => {
  test("a linked set with an empty Base is listed and hasBaseCards is false", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId } = await seedSet(t, brand, "Chrome", { cards: [] });

    const out = await asAdmin(t).query(api.setsToBuild.setsToBuild, {});
    expect(out).toEqual({
      sets: [
        {
          setId,
          label: `${THIS_YEAR} Topps Chrome`,
          sportLabel: "Baseball",
          hasBaseCards: false,
        },
      ],
      total: 1,
      capped: false,
    });
  });

  test("a linked set with no Base type yet is listed with hasBaseCards false", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId } = await seedSet(t, brand, "Fresh", { cards: null });

    const out = await asAdmin(t).query(api.setsToBuild.setsToBuild, {});
    expect(out.sets.map((s) => [s.setId, s.hasBaseCards])).toEqual([[setId, false]]);
  });

  test("a set with several Base rows has no single Base and is not listed", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId } = await seedSet(t, brand, "Twice", { cards: [] });
    await row(t, "variantType", "Bases", setId);

    const out = await asAdmin(t).query(api.setsToBuild.setsToBuild, {});
    expect(out.sets).toEqual([]);
  });

  test("a linked set whose probed Base card has no BSC link is listed with hasBaseCards true", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId } = await seedSet(t, brand, "Series One", {
      cards: [{ number: "1" }, { number: "2", bsc: "c2" }],
    });

    const out = await asAdmin(t).query(api.setsToBuild.setsToBuild, {});
    expect(out.sets.map((s) => [s.setId, s.hasBaseCards])).toEqual([[setId, true]]);
  });

  test("a linked set whose probed Base card is BSC-linked is not listed", async () => {
    const t = makeT();
    const { brand } = await world(t);
    await seedSet(t, brand, "Series One", {
      cards: [{ number: "1", bsc: "c1" }, { number: "2" }],
    });

    const out = await asAdmin(t).query(api.setsToBuild.setsToBuild, {});
    expect(out).toEqual({ sets: [], total: 0, capped: false });
  });

  test("a set with no BSC id is not listed, even with an empty Base", async () => {
    const t = makeT();
    const { brand } = await world(t);
    await seedSet(t, brand, "No Id", { bsc: null, cards: [] });

    const out = await asAdmin(t).query(api.setsToBuild.setsToBuild, {});
    expect(out.sets).toEqual([]);
  });

  test("a previous-year set is not listed", async () => {
    const t = makeT();
    const { sport } = await world(t);
    const lastYear = await row(t, "year", String(THIS_YEAR - 1), sport);
    const brand = await row(t, "manufacturer", "Topps", lastYear);
    await seedSet(t, brand, "Old", { cards: [] });

    const out = await asAdmin(t).query(api.setsToBuild.setsToBuild, {});
    expect(out.sets).toEqual([]);
  });

  test("a season-shaped year row ('YYYY-YY') counts as its first year", async () => {
    const t = makeT();
    const sport = await row(t, "sport", "Hockey", undefined, "hockey-bsc");
    const year = await row(t, "year", `${THIS_YEAR}-${String((THIS_YEAR + 1) % 100).padStart(2, "0")}`, sport);
    const brand = await row(t, "manufacturer", "Upper Deck", year);
    const { setId } = await seedSet(t, brand, "Series 1", { cards: [] });

    const out = await asAdmin(t).query(api.setsToBuild.setsToBuild, {});
    expect(out.sets.map((s) => [s.setId, s.sportLabel])).toEqual([[setId, "Hockey"]]);
  });

  test("a sport without a BSC id is not listed", async () => {
    const t = makeT();
    const { brand } = await world(t, null);
    await seedSet(t, brand, "Chrome", { cards: [] });

    const out = await asAdmin(t).query(api.setsToBuild.setsToBuild, {});
    expect(out.sets).toEqual([]);
  });

  test("lists newest set first across sports, empty and with-cards Bases together", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const a = await seedSet(t, brand, "A", { cards: [{ number: "1" }] });
    const b = await seedSet(t, brand, "B", { cards: [] });
    const c = await seedSet(t, brand, "C", { cards: [{ number: "1" }] });

    const out = await asAdmin(t).query(api.setsToBuild.setsToBuild, {});
    expect(out.sets.map((s) => s.setId)).toEqual([c.setId, b.setId, a.setId]);
    expect(out.total).toBe(3);
  });

  test("a set leaves the list once its first card is linked (live, nothing stored)", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { baseId } = await seedSet(t, brand, "Chrome", { cards: [{ number: "1" }] });
    expect((await asAdmin(t).query(api.setsToBuild.setsToBuild, {})).total).toBe(1);

    await t.run(async (ctx) => {
      const card = await ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", baseId!))
        .first();
      await ctx.db.patch(card!._id, { platformData: { bsc: { ref: "c1" } } });
    });
    expect((await asAdmin(t).query(api.setsToBuild.setsToBuild, {})).total).toBe(0);
  });
});

describe("setsToBuild: the cap", () => {
  test("returns at most SETS_TO_BUILD_CAP sets, newest first, with the true total and capped", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const ids: Id<"selectorOptions">[] = [];
    for (let i = 0; i < SETS_TO_BUILD_CAP + 3; i++) {
      ids.push((await seedSet(t, brand, `Set ${i}`, { cards: [] })).setId);
    }

    const out = await asAdmin(t).query(api.setsToBuild.setsToBuild, {});
    expect(out.sets).toHaveLength(SETS_TO_BUILD_CAP);
    expect(out.total).toBe(SETS_TO_BUILD_CAP + 3);
    expect(out.capped).toBe(true);
    expect(out.sets[0].setId).toBe(ids[ids.length - 1]);
  });

  test("exactly the cap is not capped", async () => {
    const t = makeT();
    const { brand } = await world(t);
    for (let i = 0; i < SETS_TO_BUILD_CAP; i++) {
      await seedSet(t, brand, `Set ${i}`, { cards: [] });
    }
    const out = await asAdmin(t).query(api.setsToBuild.setsToBuild, {});
    expect(out.sets).toHaveLength(SETS_TO_BUILD_CAP);
    expect(out.capped).toBe(false);
  });
});

describe("setsToBuild: access", () => {
  test.each([
    ["no identity", undefined, /Not authenticated/],
    ["a signed-in non-admin", SIGNED_IN, /Admin access required/],
  ])("refuses %s", async (_who, identity, message) => {
    const t = makeT();
    const { brand } = await world(t);
    await seedSet(t, brand, "Chrome", { cards: [] });
    const caller = identity ? t.withIdentity(identity) : t;
    await expect(caller.query(api.setsToBuild.setsToBuild, {})).rejects.toThrow(message);
  });
});
