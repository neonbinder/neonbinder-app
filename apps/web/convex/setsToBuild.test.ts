/**
 * NEO-780 — `setsToBuild`: this year's sets that carry a BSC id whose Base has
 * no linked probed card. Live, nothing stored, admin only.
 */
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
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
  subtreeCardCount?: number,
): Promise<Id<"selectorOptions">> {
  return t.run(async (ctx) =>
    ctx.db.insert("selectorOptions", {
      level,
      value,
      parentId,
      platformData: bsc ? { bsc: { b0: bsc } } : {},
      ...(subtreeCardCount === undefined ? {} : { subtreeCardCount }),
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
  opts: { bsc?: string | null; cards?: CardSpec[] | null; subtreeCardCount?: number } = {},
) {
  const bsc = opts.bsc === null ? undefined : (opts.bsc ?? `bsc-${name}`);
  const setId = await row(t, "setName", name, brandId, bsc, opts.subtreeCardCount);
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

/**
 * Gives a seeded set (`seedSet` with Base cards) the shape of a set the wizard links (NEO-779):
 * BSC ids on the year (the sport and set already carry one), and the card counts the wizard reads.
 */
async function makeWizardLinkable(
  t: T,
  year: Id<"selectorOptions">,
  setId: Id<"selectorOptions">,
  baseId: Id<"selectorOptions">,
  cardCount: number,
) {
  await t.run(async (ctx) => {
    await ctx.db.patch(year, { platformData: { bsc: { b0: "year-bsc" } } });
    await ctx.db.patch(setId, { subtreeCardCount: cardCount });
    await ctx.db.patch(baseId, { cardCount, subtreeCardCount: cardCount });
  });
}

const asAdmin = (t: T) => t.withIdentity(ADMIN);

describe("setsToBuild: which sets are listed", () => {
  test("a linked set with an empty Base and a zero card count is listed, with no door on the row", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId } = await seedSet(t, brand, "Chrome", { cards: [], subtreeCardCount: 0 });

    const out = await asAdmin(t).query(api.setsToBuild.setsToBuild, {});
    expect(out).toEqual({
      sets: [
        {
          setId,
          label: `${THIS_YEAR} Topps Chrome`,
          sportLabel: "Baseball",
        },
      ],
      total: 1,
      capped: false,
      truncated: false,
      sports: expect.any(Array),
    });
  });

  test("an empty Base whose set card count is unknown is listed", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId } = await seedSet(t, brand, "Chrome", { cards: [] });

    const out = await asAdmin(t).query(api.setsToBuild.setsToBuild, {});
    expect(out.sets.map((s) => s.setId)).toEqual([setId]);
  });

  test("an empty Base in a set with cards elsewhere is listed", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId } = await seedSet(t, brand, "Chrome", { cards: [], subtreeCardCount: 40 });

    const out = await asAdmin(t).query(api.setsToBuild.setsToBuild, {});
    expect(out.sets.map((s) => s.setId)).toEqual([setId]);
  });

  test("a linked set with no Base type yet is listed", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId } = await seedSet(t, brand, "Fresh", { cards: null, subtreeCardCount: 0 });

    const out = await asAdmin(t).query(api.setsToBuild.setsToBuild, {});
    expect(out.sets.map((s) => s.setId)).toEqual([setId]);
  });

  test("a set with several Base rows has no single Base and is not listed", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId } = await seedSet(t, brand, "Twice", { cards: [] });
    await row(t, "variantType", "Bases", setId);

    const out = await asAdmin(t).query(api.setsToBuild.setsToBuild, {});
    expect(out.sets).toEqual([]);
  });

  test("a linked set whose probed Base card has no BSC link is listed", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId } = await seedSet(t, brand, "Series One", {
      cards: [{ number: "1" }, { number: "2", bsc: "c2" }],
    });

    const out = await asAdmin(t).query(api.setsToBuild.setsToBuild, {});
    expect(out.sets.map((s) => s.setId)).toEqual([setId]);
  });

  test("a set with cards and an unlinked Base card, which the wizard would link, is listed (NEO-779)", async () => {
    const t = makeT();
    const { year, brand } = await world(t);
    const { setId, baseId } = await seedSet(t, brand, "Series One", {
      cards: [{ number: "1" }, { number: "2" }],
    });
    await makeWizardLinkable(t, year, setId, baseId!, 2);

    const out = await asAdmin(t).query(api.setsToBuild.setsToBuild, {});
    expect(out.sets.map((s) => s.setId)).toEqual([setId]);
  });

  test("a set with cards the wizard cannot link on any side is listed", async () => {
    const t = makeT();
    const { brand } = await world(t);
    // The year row carries no BSC id, so the set does not resolve at set level: nothing to link.
    const { setId, baseId } = await seedSet(t, brand, "Series One", {
      cards: [{ number: "1" }, { number: "2" }],
    });
    await t.run(async (ctx) => {
      await ctx.db.patch(setId, { subtreeCardCount: 2 });
      await ctx.db.patch(baseId!, { cardCount: 2, subtreeCardCount: 2 });
    });

    const out = await asAdmin(t).query(api.setsToBuild.setsToBuild, {});
    expect(out.sets.map((s) => s.setId)).toEqual([setId]);
  });

  test("a set with cards and several Base rows is not listed", async () => {
    const t = makeT();
    const { year, brand } = await world(t);
    const { setId, baseId } = await seedSet(t, brand, "Twice", { cards: [{ number: "1" }] });
    await makeWizardLinkable(t, year, setId, baseId!, 1);
    await row(t, "variantType", "Bases", setId);

    const out = await asAdmin(t).query(api.setsToBuild.setsToBuild, {});
    expect(out.sets).toEqual([]);
  });

  test("a linked set whose probed Base card is BSC-linked is not listed", async () => {
    const t = makeT();
    const { brand } = await world(t);
    await seedSet(t, brand, "Series One", {
      cards: [{ number: "1", bsc: "c1" }, { number: "2" }],
    });

    const out = await asAdmin(t).query(api.setsToBuild.setsToBuild, {});
    expect(out).toEqual({ sets: [], total: 0, capped: false, truncated: false, sports: expect.any(Array) });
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

describe("setsToBuildDoor: which door one set shows", () => {
  const door = (t: T, setId: Id<"selectorOptions">) =>
    asAdmin(t).query(api.setsToBuild.setsToBuildDoor, { setId });

  test("an empty single Base with a zero card count is setUp", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId } = await seedSet(t, brand, "Chrome", { cards: [], subtreeCardCount: 0 });
    expect(await door(t, setId)).toBe("setUp");
  });

  test("a set with cards the wizard can link on a side is setUp (NEO-779)", async () => {
    const t = makeT();
    const { year, brand } = await world(t);
    const { setId, baseId } = await seedSet(t, brand, "Series One", {
      cards: [{ number: "1" }, { number: "2" }],
    });
    await makeWizardLinkable(t, year, setId, baseId!, 2);
    expect(await door(t, setId)).toBe("setUp");
  });

  test("a set with cards the wizard cannot link on any side is sync", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId, baseId } = await seedSet(t, brand, "Series One", {
      cards: [{ number: "1" }, { number: "2" }],
    });
    await t.run(async (ctx) => {
      await ctx.db.patch(setId, { subtreeCardCount: 2 });
      await ctx.db.patch(baseId!, { cardCount: 2, subtreeCardCount: 2 });
    });
    expect(await door(t, setId)).toBe("sync");
  });

  test("an empty Base whose set card count is unknown is sync", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId } = await seedSet(t, brand, "Chrome", { cards: [] });
    expect(await door(t, setId)).toBe("sync");
  });

  test("a set with no Base type yet is sync", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId } = await seedSet(t, brand, "Chrome", { cards: null });
    expect(await door(t, setId)).toBe("sync");
  });

  test("a set with several Base rows is sync", async () => {
    const t = makeT();
    const { year, brand } = await world(t);
    const { setId, baseId } = await seedSet(t, brand, "Twice", { cards: [{ number: "1" }] });
    await makeWizardLinkable(t, year, setId, baseId!, 1);
    await row(t, "variantType", "Bases", setId);
    expect(await door(t, setId)).toBe("sync");
  });

  test("an id that is not a set is sync", async () => {
    const t = makeT();
    const { brand, sport } = await world(t);
    const { baseId } = await seedSet(t, brand, "Chrome", { cards: [], subtreeCardCount: 0 });
    expect(await door(t, baseId!)).toBe("sync");
    expect(await door(t, sport)).toBe("sync");
  });

  test.each([
    ["no identity", undefined, /Not authenticated/],
    ["a signed-in non-admin", SIGNED_IN, /Admin access required/],
  ])("refuses %s", async (_who, identity, message) => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId } = await seedSet(t, brand, "Chrome", { cards: [], subtreeCardCount: 0 });
    const caller = identity ? t.withIdentity(identity) : t;
    await expect(caller.query(api.setsToBuild.setsToBuildDoor, { setId })).rejects.toThrow(message);
  });
});

describe("setsToBuild: the cap", () => {
  test("returns at most SETS_TO_BUILD_CAP sets, newest first, with the true total and capped, not truncated", async () => {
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
    expect(out.truncated).toBe(false);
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
    expect(out.truncated).toBe(false);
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

// The walk's bounds (private in setsToBuild.ts, mirrored here). A walk that hits
// one stops reading, so the list may be short: `truncated` says so even when fewer
// than SETS_TO_BUILD_CAP sets are listed.
const WALK_BOUNDS = { sports: 100, yearsPerSport: 200, brandsPerYear: 500, setsPerBrand: 1000 };

async function insertMany(
  t: T,
  count: number,
  make: (i: number) => { level: Level; value: string; parentId?: Id<"selectorOptions"> },
) {
  await t.run(async (ctx) => {
    for (let i = 0; i < count; i++) {
      await ctx.db.insert("selectorOptions", {
        ...make(i),
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
    }
  });
}

describe("setsToBuild: truncated when a walk bound stops the read", () => {
  // Filler rows carry no BSC id, so nothing is listed: `truncated` is the only
  // flag that can be set.
  test.each([
    {
      bound: "MAX_SPORTS",
      fill: async (t: T, n: number) => {
        await world(t);
        await insertMany(t, n - 1, (i) => ({ level: "sport", value: `Sport ${i}` }));
      },
      limit: WALK_BOUNDS.sports,
    },
    {
      bound: "MAX_YEARS_PER_SPORT",
      fill: async (t: T, n: number) => {
        const { sport } = await world(t);
        await insertMany(t, n - 1, (i) => ({ level: "year", value: `${1900 + i}`, parentId: sport }));
      },
      limit: WALK_BOUNDS.yearsPerSport,
    },
    {
      bound: "MAX_BRANDS_PER_YEAR",
      fill: async (t: T, n: number) => {
        const { year } = await world(t);
        await insertMany(t, n - 1, (i) => ({ level: "manufacturer", value: `Brand ${i}`, parentId: year }));
      },
      limit: WALK_BOUNDS.brandsPerYear,
    },
    {
      bound: "MAX_SETS_PER_BRAND",
      fill: async (t: T, n: number) => {
        const { brand } = await world(t);
        await insertMany(t, n, (i) => ({ level: "setName", value: `Set ${i}`, parentId: brand }));
      },
      limit: WALK_BOUNDS.setsPerBrand,
    },
  ])("$bound: one over the bound is truncated, exactly at it is not", async ({ fill, limit }) => {
    // The sports, years and brands cases seed `world` (one row each) plus n-1
    // fillers, so n rows sit at that level; sets seed n set rows.
    const atBound = makeT();
    await fill(atBound, limit);
    const at = await asAdmin(atBound).query(api.setsToBuild.setsToBuild, {});
    expect(at).toEqual({ sets: [], total: 0, capped: false, truncated: false, sports: expect.any(Array) });

    const over = makeT();
    await fill(over, limit + 1);
    const out = await asAdmin(over).query(api.setsToBuild.setsToBuild, {});
    expect(out.sets).toEqual([]);
    expect(out.total).toBe(0);
    expect(out.truncated).toBe(true);
    expect(out.capped).toBe(false);
  });
});

describe("setsToBuild: a Base with two cards probes the index-first one", () => {
  // Jason, 2026-12-10: "any one card" from the Base is enough; the probe is
  // whichever card `by_selector_option` returns first (insertion order).
  test("first-inserted card unlinked, second linked: listed", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId } = await seedSet(t, brand, "Chrome", {
      cards: [{ number: "1" }, { number: "2", bsc: "c2" }],
    });
    const out = await asAdmin(t).query(api.setsToBuild.setsToBuild, {});
    expect(out.sets.map((s) => s.setId)).toEqual([setId]);
  });

  test("first-inserted card linked, second unlinked: not listed", async () => {
    const t = makeT();
    const { brand } = await world(t);
    await seedSet(t, brand, "Chrome", {
      cards: [{ number: "1", bsc: "c1" }, { number: "2" }],
    });
    const out = await asAdmin(t).query(api.setsToBuild.setsToBuild, {});
    expect(out).toEqual({ sets: [], total: 0, capped: false, truncated: false, sports: expect.any(Array) });
  });
});

describe("setsToBuild: the year boundary is UTC", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  async function twoYears(t: T) {
    const sport = await row(t, "sport", "Baseball", undefined, "baseball-bsc");
    const out: Record<string, Id<"selectorOptions">> = {};
    for (const y of ["2026", "2027"]) {
      const year = await row(t, "year", y, sport);
      const brand = await row(t, "manufacturer", "Topps", year);
      out[y] = (await seedSet(t, brand, `Set ${y}`, { cards: [] })).setId;
    }
    return out;
  }

  test.each([
    ["2026-12-31T23:59:59Z", "2026"],
    ["2027-01-01T00:00:00Z", "2027"],
  ])("at %s only the %s sets are listed", async (instant, year) => {
    const t = makeT();
    const sets = await twoYears(t);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(instant));

    const out = await asAdmin(t).query(api.setsToBuild.setsToBuild, {});
    expect(out.sets.map((s) => s.setId)).toEqual([sets[year]]);
  });
});
