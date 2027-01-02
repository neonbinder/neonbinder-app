/**
 * NEO-780 — `setsToBuild`: the sets, from the admin's oldest year through the
 * current one (NEO-1159), that carry a BSC id whose Base has no linked probed
 * card. Live, admin only.
 */
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { insertTestCard } from "../lib/testing/card-row";
import {
  SETS_TO_BUILD_CAP,
  SET_SEARCH_LIMIT,
  setNoBaseProbeBudgetForTest,
  setWalkBudgetForTest,
} from "./setsToBuild";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const makeT = () => convexTest(schema, modules);
type T = ReturnType<typeof makeT>;

const ADMIN = { subject: "admin", role: "admin" };
const SIGNED_IN = { subject: "user" };
const NOW = 1_700_000_000_000;
const THIS_YEAR = new Date().getUTCFullYear();

type Level = "sport" | "year" | "manufacturer" | "setName" | "variantType" | "insert" | "parallel";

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

    const out = await asAdmin(t).action(api.setsToBuild.setsToBuild, {});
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
      years: { oldest: THIS_YEAR, newest: THIS_YEAR, options: [THIS_YEAR] },
    });
  });

  test("an empty Base whose set card count is unknown is listed", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId } = await seedSet(t, brand, "Chrome", { cards: [] });

    const out = await asAdmin(t).action(api.setsToBuild.setsToBuild, {});
    expect(out.sets.map((s) => s.setId)).toEqual([setId]);
  });

  test("an empty Base in a set with cards elsewhere is listed", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId } = await seedSet(t, brand, "Chrome", { cards: [], subtreeCardCount: 40 });

    const out = await asAdmin(t).action(api.setsToBuild.setsToBuild, {});
    expect(out.sets.map((s) => s.setId)).toEqual([setId]);
  });

  test("a linked set with no Base type yet is listed", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId } = await seedSet(t, brand, "Fresh", { cards: null, subtreeCardCount: 0 });

    const out = await asAdmin(t).action(api.setsToBuild.setsToBuild, {});
    expect(out.sets.map((s) => s.setId)).toEqual([setId]);
  });

  test("a set with several Base rows has no single Base and is not listed", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId } = await seedSet(t, brand, "Twice", { cards: [] });
    await row(t, "variantType", "Bases", setId);

    const out = await asAdmin(t).action(api.setsToBuild.setsToBuild, {});
    expect(out.sets).toEqual([]);
  });

  test("a linked set whose probed Base card has no BSC link is listed", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId } = await seedSet(t, brand, "Series One", {
      cards: [{ number: "1" }, { number: "2", bsc: "c2" }],
    });

    const out = await asAdmin(t).action(api.setsToBuild.setsToBuild, {});
    expect(out.sets.map((s) => s.setId)).toEqual([setId]);
  });

  test("a set with cards and an unlinked Base card, which the wizard would link, is listed (NEO-779)", async () => {
    const t = makeT();
    const { year, brand } = await world(t);
    const { setId, baseId } = await seedSet(t, brand, "Series One", {
      cards: [{ number: "1" }, { number: "2" }],
    });
    await makeWizardLinkable(t, year, setId, baseId!, 2);

    const out = await asAdmin(t).action(api.setsToBuild.setsToBuild, {});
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

    const out = await asAdmin(t).action(api.setsToBuild.setsToBuild, {});
    expect(out.sets.map((s) => s.setId)).toEqual([setId]);
  });

  test("a set with cards and several Base rows is not listed", async () => {
    const t = makeT();
    const { year, brand } = await world(t);
    const { setId, baseId } = await seedSet(t, brand, "Twice", { cards: [{ number: "1" }] });
    await makeWizardLinkable(t, year, setId, baseId!, 1);
    await row(t, "variantType", "Bases", setId);

    const out = await asAdmin(t).action(api.setsToBuild.setsToBuild, {});
    expect(out.sets).toEqual([]);
  });

  test("a linked set whose probed Base card is BSC-linked is not listed", async () => {
    const t = makeT();
    const { brand } = await world(t);
    await seedSet(t, brand, "Series One", {
      cards: [{ number: "1", bsc: "c1" }, { number: "2" }],
    });

    const out = await asAdmin(t).action(api.setsToBuild.setsToBuild, {});
    expect(out).toEqual({ sets: [], total: 0, capped: false, truncated: false, sports: expect.any(Array), years: expect.any(Object) });
  });

  test("a set with no BSC id is not listed, even with an empty Base", async () => {
    const t = makeT();
    const { brand } = await world(t);
    await seedSet(t, brand, "No Id", { bsc: null, cards: [] });

    const out = await asAdmin(t).action(api.setsToBuild.setsToBuild, {});
    expect(out.sets).toEqual([]);
  });

  test("a previous-year set is not listed", async () => {
    const t = makeT();
    const { sport } = await world(t);
    const lastYear = await row(t, "year", String(THIS_YEAR - 1), sport);
    const brand = await row(t, "manufacturer", "Topps", lastYear);
    await seedSet(t, brand, "Old", { cards: [] });

    const out = await asAdmin(t).action(api.setsToBuild.setsToBuild, {});
    expect(out.sets).toEqual([]);
  });

  test("a season-shaped year row ('YYYY-YY') counts as its first year", async () => {
    const t = makeT();
    const sport = await row(t, "sport", "Hockey", undefined, "hockey-bsc");
    const year = await row(t, "year", `${THIS_YEAR}-${String((THIS_YEAR + 1) % 100).padStart(2, "0")}`, sport);
    const brand = await row(t, "manufacturer", "Upper Deck", year);
    const { setId } = await seedSet(t, brand, "Series 1", { cards: [] });

    const out = await asAdmin(t).action(api.setsToBuild.setsToBuild, {});
    expect(out.sets.map((s) => [s.setId, s.sportLabel])).toEqual([[setId, "Hockey"]]);
  });

  test("a sport without a BSC id is not listed", async () => {
    const t = makeT();
    const { brand } = await world(t, null);
    await seedSet(t, brand, "Chrome", { cards: [] });

    const out = await asAdmin(t).action(api.setsToBuild.setsToBuild, {});
    expect(out.sets).toEqual([]);
  });

  test("lists newest set first across sports, empty and with-cards Bases together", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const a = await seedSet(t, brand, "A", { cards: [{ number: "1" }] });
    const b = await seedSet(t, brand, "B", { cards: [] });
    const c = await seedSet(t, brand, "C", { cards: [{ number: "1" }] });

    const out = await asAdmin(t).action(api.setsToBuild.setsToBuild, {});
    expect(out.sets.map((s) => s.setId)).toEqual([c.setId, b.setId, a.setId]);
    expect(out.total).toBe(3);
  });

  test("a set leaves the list once its first card is linked (live, nothing stored)", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { baseId } = await seedSet(t, brand, "Chrome", { cards: [{ number: "1" }] });
    expect((await asAdmin(t).action(api.setsToBuild.setsToBuild, {})).total).toBe(1);

    await t.run(async (ctx) => {
      const card = await ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", baseId!))
        .first();
      await ctx.db.patch(card!._id, { platformData: { bsc: { ref: "c1" } } });
    });
    expect((await asAdmin(t).action(api.setsToBuild.setsToBuild, {})).total).toBe(0);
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

    const out = await asAdmin(t).action(api.setsToBuild.setsToBuild, {});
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
    const out = await asAdmin(t).action(api.setsToBuild.setsToBuild, {});
    expect(out.sets).toHaveLength(SETS_TO_BUILD_CAP);
    expect(out.capped).toBe(false);
    expect(out.truncated).toBe(false);
  });
});

describe("setsToBuild: past the bounded read width (NEO-845)", () => {
  test("more than 16 sets across two brands list exactly the unlinked and no-Base ones, newest first", async () => {
    const t = makeT();
    const { year, brand: topps } = await world(t);
    const panini = await row(t, "manufacturer", "Panini", year);
    const COUNT = 21;
    // Kinds cycle: 0 Base-linked (not listed), 1 Base-unlinked, 2 no Base.
    const listed: { setId: Id<"selectorOptions">; label: string }[] = [];
    for (let i = 0; i < COUNT; i++) {
      const [brand, brandName] = i % 2 === 0 ? [topps, "Topps"] : [panini, "Panini"];
      const kind = i % 3;
      const name = `Set ${i}`;
      const { setId } =
        kind === 0
          ? await seedSet(t, brand, name, { cards: [{ number: "1", bsc: "ref-1" }] })
          : kind === 1
            ? await seedSet(t, brand, name, { cards: [{ number: "1" }] })
            : await seedSet(t, brand, name, { cards: null });
      if (kind !== 0) listed.push({ setId, label: `${THIS_YEAR} ${brandName} ${name}` });
    }

    const out = await asAdmin(t).action(api.setsToBuild.setsToBuild, {});
    expect(out.sets).toEqual(
      listed.reverse().map(({ setId, label }) => ({ setId, label, sportLabel: "Baseball" })),
    );
    expect(out.sets).toHaveLength(14);
    expect(out.total).toBe(14);
    expect(out.capped).toBe(false);
    expect(out.truncated).toBe(false);
  });
});

describe("setsToBuild: a year that cannot be read (NEO-1159)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // Convex's own per-query read limit, set low, fails the year with many sets.
  test("the other years keep their rows and the answer says truncated", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const t = convexTest({ schema, modules, transactionLimits: { documentsRead: 30 } }) as unknown as T;
    const sport = await row(t, "sport", "Baseball", undefined, "baseball-bsc");
    const seeded: Record<string, Id<"selectorOptions">> = {};
    for (const [value, count] of [["2026", 1], ["2027", 40]] as const) {
      const year = await row(t, "year", value, sport);
      const brand = await row(t, "manufacturer", "Topps", year);
      for (let i = 0; i < count; i++) {
        seeded[value] = (await seedSet(t, brand, `${value} ${i}`, { cards: [] })).setId;
      }
    }
    await storeOldest(t, 2026);
    pinClock();

    const out = await readList(t);
    expect(setIds(out)).toEqual([seeded["2026"]]);
    expect(out).toMatchObject({ total: 1, capped: false, truncated: true });
    expect(out.years.options).toEqual([2027, 2026]);
    // The year and the error's name, nothing else.
    expect(warn.mock.calls).toEqual([
      [JSON.stringify({ msg: "sets_to_build_year_failed", year: 2027, error: "Error" })],
    ]);
  });

  test("with no row left to list, an unread year fails the read: it never reads as nothing to build", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const t = convexTest({ schema, modules, transactionLimits: { documentsRead: 30 } }) as unknown as T;
    const sport = await row(t, "sport", "Baseball", undefined, "baseball-bsc");
    await row(t, "year", "2027", sport);
    const year = await row(t, "year", "2026", sport);
    const brand = await row(t, "manufacturer", "Topps", year);
    for (let i = 0; i < 40; i++) await seedSet(t, brand, `2026 ${i}`, { cards: [] });
    await storeOldest(t, 2026);
    pinClock();
    await expect(readList(t)).rejects.toThrow(/limit/);
  });

  test("a failed plan read still fails the list", async () => {
    const t = convexTest({ schema, modules, transactionLimits: { documentsRead: 1 } }) as unknown as T;
    const sport = await row(t, "sport", "Baseball", undefined, "baseball-bsc");
    await row(t, "year", String(THIS_YEAR), sport);
    await expect(readList(t)).rejects.toThrow(/limit/);
  });
});

describe("setsToBuild: a year row that is no year (NEO-1159)", () => {
  afterEach(() => vi.useRealTimers());

  test("\"198\", \"0198\", \"-20000\" and \"20260\" are ignored; \"2026-27\" still counts", async () => {
    const t = makeT();
    const { sets } = await sportWithYears(t, ["198", "0198", "-20000", "20260", "2026-27", "2027"]);
    await storeOldest(t, 2026);
    pinClock();
    const out = await readList(t);
    expect(setIds(out)).toEqual([sets["2027"], sets["2026-27"]]);
    expect(out.years.options).toEqual([2027, 2026]);
    expect(out.truncated).toBe(false);
    await expect(asAdmin(t).mutation(api.setsToBuild.setOldestYear, { year: 198 })).rejects.toThrow(
      /no year that old/,
    );
  });
});

describe("setsToBuild: access", () => {
  test.each([
    ["no identity", undefined, /Not authenticated/],
    ["a signed-in non-admin", SIGNED_IN, /Admin access required/],
  ])("refuses %s", async (_who, identity, message) => {
    const t = makeT();
    const { sport, brand } = await world(t);
    await seedSet(t, brand, "Chrome", { cards: [] });
    const caller = identity ? t.withIdentity(identity) : t;
    await expect(caller.action(api.setsToBuild.setsToBuild, {})).rejects.toThrow(message);
    // The same refusal with the sport filter set (NEO-791).
    await expect(caller.action(api.setsToBuild.setsToBuild, { sportId: sport })).rejects.toThrow(message);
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
    const at = await asAdmin(atBound).action(api.setsToBuild.setsToBuild, {});
    expect(at).toEqual({ sets: [], total: 0, capped: false, truncated: false, sports: expect.any(Array), years: expect.any(Object) });

    const over = makeT();
    await fill(over, limit + 1);
    const out = await asAdmin(over).action(api.setsToBuild.setsToBuild, {});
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
    const out = await asAdmin(t).action(api.setsToBuild.setsToBuild, {});
    expect(out.sets.map((s) => s.setId)).toEqual([setId]);
  });

  test("first-inserted card linked, second unlinked: not listed", async () => {
    const t = makeT();
    const { brand } = await world(t);
    await seedSet(t, brand, "Chrome", {
      cards: [{ number: "1", bsc: "c1" }, { number: "2" }],
    });
    const out = await asAdmin(t).action(api.setsToBuild.setsToBuild, {});
    expect(out).toEqual({ sets: [], total: 0, capped: false, truncated: false, sports: expect.any(Array), years: expect.any(Object) });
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

    const out = await asAdmin(t).action(api.setsToBuild.setsToBuild, {});
    expect(out.sets.map((s) => s.setId)).toEqual([sets[year]]);
  });
});

// ---------------------------------------------------------------------------
// NEO-791 — the sport filter and the no-Base listing rule.
// ---------------------------------------------------------------------------

type Counted = { cardCount?: number; subtreeCardCount?: number };

/** A row with card counts, patched on after the insert (the `row` helper takes only a subtree count). */
async function countedRow(
  t: T,
  level: "variantType" | "insert" | "parallel",
  value: string,
  parentId: Id<"selectorOptions">,
  counts: Counted,
) {
  const id = await row(t, level, value, parentId);
  await t.run(async (ctx) => ctx.db.patch(id, counts));
  return id;
}

async function cardsOn(t: T, rowId: Id<"selectorOptions">, specs: CardSpec[]) {
  await t.run(async (ctx) => {
    for (const [i, card] of specs.entries()) {
      await insertTestCard(ctx, {
        selectorOptionId: rowId,
        cardNumber: card.number,
        cardName: `Player ${card.number}`,
        platformData: card.bsc ? { bsc: { ref: card.bsc } } : {},
        sortOrder: i,
        lastUpdated: NOW,
      });
    }
  });
}

/** A BSC set with NO Base: one Inserts type holding the given inserts. */
async function noBaseSet(t: T, brandId: Id<"selectorOptions">, name: string) {
  const setId = await row(t, "setName", name, brandId, `bsc-${name}`);
  const typeId = await countedRow(t, "variantType", "Inserts", setId, {});
  return { setId, typeId };
}

describe("setsToBuild: sport filter (NEO-791)", () => {
  const list = (t: T, sportId?: string) =>
    asAdmin(t).action(api.setsToBuild.setsToBuild, sportId === undefined ? {} : { sportId });

  async function twoSports(t: T) {
    const base = await world(t);
    const hockey = await row(t, "sport", "Hockey", undefined, "hockey-bsc");
    const hYear = await row(t, "year", String(THIS_YEAR), hockey);
    const hBrand = await row(t, "manufacturer", "Upper Deck", hYear);
    return { ...base, hockey, hBrand };
  }

  test("lists only the chosen sport's sets, and `sports` still names every BSC sport", async () => {
    const t = makeT();
    const w = await twoSports(t);
    const bb = await seedSet(t, w.brand, "Chrome", { cards: [] });
    const hk = await seedSet(t, w.hBrand, "Series 1", { cards: [] });

    const out = await list(t, w.hockey);
    expect(out.sets.map((s) => s.setId)).toEqual([hk.setId]);
    expect(out.total).toBe(1);
    expect(out.sports).toEqual([
      { sportId: w.sport, label: "Baseball" },
      { sportId: w.hockey, label: "Hockey" },
    ]);
    expect((await list(t, w.sport)).sets.map((s) => s.setId)).toEqual([bb.setId]);
  });

  test("no sportId lists every sport", async () => {
    const t = makeT();
    const w = await twoSports(t);
    await seedSet(t, w.brand, "Chrome", { cards: [] });
    await seedSet(t, w.hBrand, "Series 1", { cards: [] });
    expect((await list(t)).total).toBe(2);
  });

  test("the sport filter applies before the cap: 51 newer sets of one sport do not hide the other sport's older set", async () => {
    const t = makeT();
    const w = await twoSports(t);
    const older = await seedSet(t, w.hBrand, "Old Hockey", { cards: [] });
    for (let i = 0; i < SETS_TO_BUILD_CAP + 1; i++) {
      await seedSet(t, w.brand, `Set ${i}`, { cards: [] });
    }

    const all = await list(t);
    expect(all.capped).toBe(true);
    expect(all.sets.map((s) => s.setId)).not.toContain(older.setId);

    const hockey = await list(t, w.hockey);
    expect(hockey.sets.map((s) => s.setId)).toEqual([older.setId]);
    expect(hockey.total).toBe(1);
    expect(hockey.capped).toBe(false);
  });

  test("a sport with more than the cap is capped on its own count", async () => {
    const t = makeT();
    const w = await twoSports(t);
    await seedSet(t, w.hBrand, "Hockey", { cards: [] });
    for (let i = 0; i < SETS_TO_BUILD_CAP + 2; i++) {
      await seedSet(t, w.brand, `Set ${i}`, { cards: [] });
    }
    const out = await list(t, w.sport);
    expect(out.sets).toHaveLength(SETS_TO_BUILD_CAP);
    expect(out.total).toBe(SETS_TO_BUILD_CAP + 2);
    expect(out.capped).toBe(true);
  });

  test("an id that names no row, a row that is not a sport and a sport with no BSC id all list nothing", async () => {
    const t = makeT();
    const w = await twoSports(t);
    const noBsc = await row(t, "sport", "Golf");
    await seedSet(t, w.brand, "Chrome", { cards: [] });

    for (const id of ["not-an-id", w.year, w.brand, noBsc]) {
      const out = await list(t, id);
      expect(out.sets).toEqual([]);
      expect(out.total).toBe(0);
    }
    // The select still gets its options on an unknown id.
    expect((await list(t, "not-an-id")).sports.map((s) => s.label)).toEqual(["Baseball", "Hockey"]);
  });

  test("`sports` holds BSC-carrying sports only, A to Z", async () => {
    const t = makeT();
    await row(t, "sport", "Soccer", undefined, "s");
    await row(t, "sport", "basketball", undefined, "b");
    await row(t, "sport", "Golf");
    await row(t, "sport", "Baseball", undefined, "bb");
    const out = await list(t);
    expect(out.sports.map((s) => s.label)).toEqual(["Baseball", "basketball", "Soccer"]);
  });
});

describe("setsToBuild: a set with no Base (NEO-791)", () => {
  const listed = async (t: T) =>
    (await asAdmin(t).action(api.setsToBuild.setsToBuild, {})).sets.map((s) => s.setId);

  test("a no-Base set whose insert holds only unlinked cards is listed", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId, typeId } = await noBaseSet(t, brand, "Chrome");
    const insert = await countedRow(t, "insert", "Aces", typeId, { cardCount: 2, subtreeCardCount: 2 });
    await cardsOn(t, insert, [{ number: "1" }, { number: "2" }]);
    expect(await listed(t)).toEqual([setId]);
  });

  test("a no-Base set whose first insert card carries a BSC ref is not listed", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { typeId } = await noBaseSet(t, brand, "Chrome");
    const insert = await countedRow(t, "insert", "Aces", typeId, { cardCount: 1, subtreeCardCount: 1 });
    await cardsOn(t, insert, [{ number: "1", bsc: "c1" }]);
    expect(await listed(t)).toEqual([]);
  });

  test("a no-Base set with no cards anywhere is listed", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId, typeId } = await noBaseSet(t, brand, "Chrome");
    await countedRow(t, "insert", "Aces", typeId, { cardCount: 0, subtreeCardCount: 0 });
    expect(await listed(t)).toEqual([setId]);
  });

  test("empty inserts are skipped: the probe reaches the first insert that holds cards", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { typeId } = await noBaseSet(t, brand, "Chrome");
    await countedRow(t, "insert", "Empty", typeId, { cardCount: 0, subtreeCardCount: 0 });
    const full = await countedRow(t, "insert", "Full", typeId, { cardCount: 1, subtreeCardCount: 1 });
    await cardsOn(t, full, [{ number: "1", bsc: "c1" }]);
    expect(await listed(t)).toEqual([]);
  });

  test("a type with a zero subtree count is not read", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const setId = await row(t, "setName", "Chrome", brand, "bsc-Chrome");
    const typeId = await countedRow(t, "variantType", "Inserts", setId, { subtreeCardCount: 0 });
    // A stale linked card under a type that claims zero: the count is trusted, the card is never read.
    const insert = await countedRow(t, "insert", "Aces", typeId, { cardCount: 1, subtreeCardCount: 1 });
    await cardsOn(t, insert, [{ number: "1", bsc: "c1" }]);
    expect(await listed(t)).toEqual([setId]);
  });

  test("an insert with no cards of its own probes its first parallel that holds cards", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { typeId } = await noBaseSet(t, brand, "Chrome");
    const insert = await countedRow(t, "insert", "Aces", typeId, { cardCount: 0, subtreeCardCount: 2 });
    await countedRow(t, "parallel", "Empty", insert, { cardCount: 0, subtreeCardCount: 0 });
    const gold = await countedRow(t, "parallel", "Gold", insert, { cardCount: 1, subtreeCardCount: 1 });
    await cardsOn(t, gold, [{ number: "1", bsc: "c1" }]);
    expect(await listed(t)).toEqual([]);
  });

  test("a parallel holding only unlinked cards leaves the set listed", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId, typeId } = await noBaseSet(t, brand, "Chrome");
    const insert = await countedRow(t, "insert", "Aces", typeId, { cardCount: 0, subtreeCardCount: 1 });
    const gold = await countedRow(t, "parallel", "Gold", insert, { cardCount: 1, subtreeCardCount: 1 });
    await cardsOn(t, gold, [{ number: "1" }]);
    expect(await listed(t)).toEqual([setId]);
  });

  test("only the probed card counts: a linked second card does not unlist the set", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId, typeId } = await noBaseSet(t, brand, "Chrome");
    const insert = await countedRow(t, "insert", "Aces", typeId, { cardCount: 2, subtreeCardCount: 2 });
    await cardsOn(t, insert, [{ number: "1" }, { number: "2", bsc: "c2" }]);
    expect(await listed(t)).toEqual([setId]);
  });

  test("a no-Base set with a linked card in a later variant type is judged by the first type with cards", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId, typeId } = await noBaseSet(t, brand, "Chrome");
    const first = await countedRow(t, "insert", "Aces", typeId, { cardCount: 1, subtreeCardCount: 1 });
    await cardsOn(t, first, [{ number: "1" }]);
    const parallels = await countedRow(t, "variantType", "Parallels", setId, {});
    const second = await countedRow(t, "insert", "Gold Wave", parallels, { cardCount: 1, subtreeCardCount: 1 });
    await cardsOn(t, second, [{ number: "1", bsc: "c1" }]);
    // The probe stops at the first card it finds; it does not scan every type.
    expect(await listed(t)).toEqual([setId]);
  });

  test("several Bases stay unlisted, with or without cards", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId } = await seedSet(t, brand, "Twice", { cards: [] });
    await row(t, "variantType", "Bases", setId);
    expect(await listed(t)).toEqual([]);
  });
});

// The no-Base probe's bounds (NEO-791): per-level caps (private in setsToBuild.ts,
// mirrored here) and one read budget shared by every candidate of a year's query.
// A probe a cap or the budget stops finds no card, so its set stays listed and
// `truncated` says the total is a floor.
describe("setsToBuild: the no-Base probe is bounded (NEO-791)", () => {
  const PROBE = { inserts: 200, parallels: 50 };
  const read = (t: T) => asAdmin(t).action(api.setsToBuild.setsToBuild, {});
  afterEach(() => setNoBaseProbeBudgetForTest());

  /** A no-Base set whose Inserts type holds `n` card-less inserts: the probe reads n rows and no cards. */
  async function emptyInsertsSet(t: T, brand: Id<"selectorOptions">, name: string, n: number) {
    const { setId, typeId } = await noBaseSet(t, brand, name);
    await insertMany(t, n, (i) => ({ level: "insert", value: `Insert ${i}`, parentId: typeId }));
    return setId;
  }

  test("insert cap: one over is truncated and the set stays listed, exactly at it is not", async () => {
    const at = makeT();
    const atSet = await emptyInsertsSet(at, (await world(at)).brand, "Chrome", PROBE.inserts);
    const atOut = await read(at);
    expect(atOut.sets.map((s) => s.setId)).toEqual([atSet]);
    expect(atOut.truncated).toBe(false);

    const over = makeT();
    const overSet = await emptyInsertsSet(over, (await world(over)).brand, "Chrome", PROBE.inserts + 1);
    const overOut = await read(over);
    expect(overOut.sets.map((s) => s.setId)).toEqual([overSet]);
    expect(overOut.truncated).toBe(true);
  });

  test("parallel cap: one over is truncated and the set stays listed, exactly at it is not", async () => {
    for (const [n, truncated] of [[PROBE.parallels, false], [PROBE.parallels + 1, true]] as const) {
      const t = makeT();
      const { brand } = await world(t);
      const { setId, typeId } = await noBaseSet(t, brand, "Chrome");
      const insert = await countedRow(t, "insert", "Aces", typeId, { cardCount: 0, subtreeCardCount: n });
      await insertMany(t, n, (i) => ({ level: "parallel", value: `Parallel ${i}`, parentId: insert }));
      const out = await read(t);
      expect(out.sets.map((s) => s.setId)).toEqual([setId]);
      expect(out.truncated).toBe(truncated);
    }
  });

  test("shared budget: candidates together reading exactly the budget are not truncated; one row more is", async () => {
    // A small budget through the test seam; the per-set read still sits below
    // the insert cap, so only the shared budget can cut a probe short.
    const perSet = 10;
    const full = 3;
    setNoBaseProbeBudgetForTest(full * perSet);

    const t = makeT();
    const { brand } = await world(t);
    for (let i = 0; i < full; i++) await emptyInsertsSet(t, brand, `Set ${i}`, perSet);
    const atOut = await read(t);
    expect(atOut.total).toBe(full);
    expect(atOut.truncated).toBe(false);

    // One more candidate with a single insert: the budget is spent, so its probe cannot read.
    await emptyInsertsSet(t, brand, "Last", 1);
    const overOut = await read(t);
    expect(overOut.total).toBe(full + 1);
    expect(overOut.truncated).toBe(true);

    // A spent budget leaves every remaining no-Base set listed, even one whose
    // linked card sits behind it (the probe never sees it).
    const { setId, typeId } = await noBaseSet(t, brand, "Linked");
    const insert = await countedRow(t, "insert", "Aces", typeId, { cardCount: 1, subtreeCardCount: 1 });
    await cardsOn(t, insert, [{ number: "1", bsc: "c1" }]);
    const last = await read(t);
    expect(last.truncated).toBe(true);
    expect(last.sets.map((x) => x.setId)).toContain(setId);
  });

  test("the budget is spent in candidate order: the earlier no-Base set is probed, the later one is cut off", async () => {
    // Each probe here costs 1 insert row + 1 card; a budget of 3 pays for the
    // first set (2) and leaves 1, which the second set's insert row takes, so
    // its card read is refused. Probed the other way round, the first set
    // would be the one left listed.
    setNoBaseProbeBudgetForTest(3);
    const t = makeT();
    const { brand } = await world(t);
    const linked = async (name: string) => {
      const { setId, typeId } = await noBaseSet(t, brand, name);
      const insert = await countedRow(t, "insert", "Aces", typeId, { cardCount: 1, subtreeCardCount: 1 });
      await cardsOn(t, insert, [{ number: "1", bsc: `c-${name}` }]);
      return setId;
    };
    const first = await linked("First");
    const second = await linked("Second");
    const out = await read(t);
    expect(out.sets.map((s) => s.setId)).toEqual([second]);
    expect(out.sets.map((s) => s.setId)).not.toContain(first);
    expect(out.total).toBe(1);
    expect(out.truncated).toBe(true);
  });
});

describe("setsToBuildDoor: a set with no Base (NEO-791)", () => {
  const door = (t: T, setId: Id<"selectorOptions">) =>
    asAdmin(t).query(api.setsToBuild.setsToBuildDoor, { setId });

  test("a no-Base set with a type and a zero card count is setUp", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId } = await noBaseSet(t, brand, "Chrome");
    await t.run(async (ctx) => ctx.db.patch(setId, { subtreeCardCount: 0 }));
    expect(await door(t, setId)).toBe("setUp");
  });

  test("a no-Base set that holds cards is sync", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId } = await noBaseSet(t, brand, "Chrome");
    await t.run(async (ctx) => ctx.db.patch(setId, { subtreeCardCount: 4 }));
    expect(await door(t, setId)).toBe("sync");
  });

  test("a set with no variant type at all is sync even at zero cards", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId } = await seedSet(t, brand, "Bare", { cards: null, subtreeCardCount: 0 });
    expect(await door(t, setId)).toBe("sync");
  });
});

// ---------------------------------------------------------------------------
// NEO-1159 — the admin's oldest year. Every test here pins the clock to 2027.
// ---------------------------------------------------------------------------

function pinClock(instant = "2027-06-15T12:00:00Z") {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(instant));
}

/** A BSC sport with one unbuilt set in each of `years`, oldest inserted first. */
async function sportWithYears(t: T, years: string[], name = "Baseball") {
  const sport = await row(t, "sport", name, undefined, `${name}-bsc`);
  const sets: Record<string, Id<"selectorOptions">> = {};
  for (const value of years) {
    const year = await row(t, "year", value, sport);
    const brand = await row(t, "manufacturer", "Topps", year);
    sets[value] = (await seedSet(t, brand, `${name} ${value}`, { cards: [] })).setId;
  }
  return { sport, sets };
}

const storeOldest = (t: T, oldestYear: number) =>
  t.run(async (ctx) =>
    ctx.db.insert("setsToBuildSettings", { oldestYear, updatedAt: NOW, updatedBy: "admin" }),
  );

const storedRows = (t: T) => t.run(async (ctx) => ctx.db.query("setsToBuildSettings").collect());
const readList = (t: T, sportId?: string) =>
  asAdmin(t).action(api.setsToBuild.setsToBuild, sportId === undefined ? {} : { sportId });
const setIds = (out: { sets: { setId: Id<"selectorOptions"> }[] }) => out.sets.map((s) => s.setId);

describe("setsToBuild: the oldest year (NEO-1159)", () => {
  afterEach(() => vi.useRealTimers());

  test("with none stored, only the current year is listed", async () => {
    const t = makeT();
    const { sets } = await sportWithYears(t, ["2025", "2026", "2027", "2028"]);
    pinClock();
    const out = await readList(t);
    expect(setIds(out)).toEqual([sets["2027"]]);
    expect(out.years).toEqual({ oldest: 2027, newest: 2027, options: [2027, 2026, 2025] });
  });

  test("with 2026 stored in 2027, both years are listed, and no year outside them", async () => {
    const t = makeT();
    const { sets } = await sportWithYears(t, ["2025", "2026", "2027", "2028"]);
    await storeOldest(t, 2026);
    pinClock();
    const out = await readList(t);
    expect(setIds(out)).toEqual([sets["2027"], sets["2026"]]);
    expect(out.total).toBe(2);
    expect(out.truncated).toBe(false);
    expect(out.years).toEqual({ oldest: 2026, newest: 2027, options: [2027, 2026, 2025] });
  });

  test("newest-created first across years, whatever order the years were walked in", async () => {
    const t = makeT();
    // 2027's set is created BEFORE 2026's.
    const { sets } = await sportWithYears(t, ["2027", "2026"]);
    await storeOldest(t, 2026);
    pinClock();
    expect(setIds(await readList(t))).toEqual([sets["2026"], sets["2027"]]);
  });

  test("a stored year after the current one reads as the current year", async () => {
    const t = makeT();
    const { sets } = await sportWithYears(t, ["2026", "2027"]);
    await storeOldest(t, 2030);
    pinClock();
    const out = await readList(t);
    expect(setIds(out)).toEqual([sets["2027"]]);
    expect(out.years.oldest).toBe(2027);
  });

  test("a split season counts as its first year", async () => {
    const t = makeT();
    const { sets } = await sportWithYears(t, ["2025-26", "2026-27"], "Hockey");
    await storeOldest(t, 2026);
    pinClock();
    expect(setIds(await readList(t))).toEqual([sets["2026-27"]]);
    await asAdmin(t).mutation(api.setsToBuild.setOldestYear, { year: 2025 });
    expect(setIds(await readList(t))).toEqual([sets["2026-27"], sets["2025-26"]]);
  });

  test("the options are the same with the Sport filter on", async () => {
    const t = makeT();
    const baseball = await sportWithYears(t, ["2027"]);
    const hockey = await sportWithYears(t, ["2019", "2027"], "Hockey");
    // A sport without a BSC id does not widen them.
    const plain = await row(t, "sport", "Golf");
    await row(t, "year", "1990", plain);
    pinClock();
    const all = await readList(t);
    expect(all.years.options).toEqual([2027, 2026, 2025, 2024, 2023, 2022, 2021, 2020, 2019]);
    expect((await readList(t, baseball.sport)).years).toEqual(all.years);
    expect((await readList(t, hockey.sport)).years).toEqual(all.years);
    expect((await readList(t, "not-an-id")).years).toEqual(all.years);
  });

  test("a stored year older than every year row stays on offer", async () => {
    const t = makeT();
    await sportWithYears(t, ["2026"]);
    await storeOldest(t, 2024);
    pinClock();
    expect((await readList(t)).years.options).toEqual([2027, 2026, 2025, 2024]);
  });
});

describe("setOldestYear (NEO-1159)", () => {
  afterEach(() => vi.useRealTimers());

  const save = (t: T, year: number) => asAdmin(t).mutation(api.setsToBuild.setOldestYear, { year });

  test("upserts one row, stamped with who saved it", async () => {
    const t = makeT();
    await sportWithYears(t, ["2025"]);
    pinClock();
    await save(t, 2026);
    await save(t, 2025);
    expect(await storedRows(t)).toEqual([
      expect.objectContaining({ oldestYear: 2025, updatedBy: "admin", updatedAt: Date.now() }),
    ]);
    await save(t, 2027);
    expect((await storedRows(t)).map((r) => r.oldestYear)).toEqual([2027]);
  });

  test.each([
    ["after the current year", 2028, /after this year/],
    ["not a whole year", 2026.5, /whole year/],
    ["not a number", Number.NaN, /whole year/],
    ["infinite", Number.POSITIVE_INFINITY, /whole year/],
    ["before the earliest year offered", 2024, /no year that old/],
  ])("refuses a year %s and stores nothing", async (_why, year, message) => {
    const t = makeT();
    await sportWithYears(t, ["2025", "2027"]);
    pinClock();
    await expect(save(t, year)).rejects.toThrow(message);
    expect(await storedRows(t)).toEqual([]);
  });

  test("with no year rows at all, only the current year can be saved", async () => {
    const t = makeT();
    pinClock();
    await expect(save(t, 2026)).rejects.toThrow(/no year that old/);
    await save(t, 2027);
    expect((await storedRows(t)).map((r) => r.oldestYear)).toEqual([2027]);
  });

  test.each([
    ["no identity", undefined, /Not authenticated/],
    ["a signed-in non-admin", SIGNED_IN, /Admin access required/],
  ])("refuses %s", async (_who, identity, message) => {
    const t = makeT();
    await sportWithYears(t, ["2026"]);
    pinClock();
    const caller = identity ? t.withIdentity(identity) : t;
    await expect(caller.mutation(api.setsToBuild.setOldestYear, { year: 2026 })).rejects.toThrow(message);
    expect(await storedRows(t)).toEqual([]);
  });
});

// Each calendar year is read by its own query (NEO-1159), so the walk budget and
// the no-Base probe budget are each per year. Sets in one year cost nothing to
// another.
describe("setsToBuild: one query per year (NEO-1159)", () => {
  afterEach(() => {
    setWalkBudgetForTest();
    setNoBaseProbeBudgetForTest();
    vi.useRealTimers();
  });

  /** Two years of one set each, the older year's set created first. */
  async function twoYears(t: T) {
    const out = await sportWithYears(t, ["2026", "2027"]);
    await storeOldest(t, 2026);
    pinClock();
    return out;
  }

  /** A BSC sport with a brand under each of `years`, the settings row at 2026 and the clock in 2027. */
  async function yearBrands(t: T, years = ["2026", "2027"]) {
    const sport = await row(t, "sport", "Baseball", undefined, "baseball-bsc");
    const brands: Record<string, Id<"selectorOptions">> = {};
    for (const value of years) {
      const year = await row(t, "year", value, sport);
      brands[value] = await row(t, "manufacturer", "Topps", year);
    }
    await storeOldest(t, 2026);
    pinClock();
    return brands;
  }

  const addSets = async (t: T, brand: Id<"selectorOptions">, name: string, count: number) => {
    const ids: Id<"selectorOptions">[] = [];
    for (let i = 0; i < count; i++) {
      ids.push((await seedSet(t, brand, `${name} ${i}`, { cards: [] })).setId);
    }
    return ids;
  };

  test("rows from two years merge newest-created first", async () => {
    const t = makeT();
    const brands = await yearBrands(t);
    const ids: Id<"selectorOptions">[] = [];
    for (const [i, year] of ["2026", "2027", "2027", "2026", "2027", "2026"].entries()) {
      ids.push(...(await addSets(t, brands[year], `Set ${i}`, 1)));
    }
    const out = await readList(t);
    expect(setIds(out)).toEqual([...ids].reverse());
    expect(out.sets[0]).toEqual({ setId: ids[5], label: "2026 Topps Set 5 0", sportLabel: "Baseball" });
    expect(out).toMatchObject({ total: 6, capped: false, truncated: false });
  });

  test("the cap and the total count across years: 30 and 30 list the newest 50 of 60", async () => {
    const t = makeT();
    const brands = await yearBrands(t);
    const older = await addSets(t, brands["2026"], "Old", 30);
    const newer = await addSets(t, brands["2027"], "New", 30);
    const out = await readList(t);
    expect(setIds(out)).toEqual([...older, ...newer].reverse().slice(0, SETS_TO_BUILD_CAP));
    expect(out).toMatchObject({ total: 60, capped: true, truncated: false });
  });

  test("a year holding more than the cap sends its newest and still counts every set", async () => {
    const t = makeT();
    const brands = await yearBrands(t);
    const newer = await addSets(t, brands["2027"], "New", SETS_TO_BUILD_CAP + 3);
    const older = await addSets(t, brands["2026"], "Old", 1);
    const out = await readList(t);
    expect(setIds(out)).toEqual([...newer, ...older].reverse().slice(0, SETS_TO_BUILD_CAP));
    expect(out).toMatchObject({ total: SETS_TO_BUILD_CAP + 4, capped: true });
  });

  // A year with one brand and one set costs four ranges: its year row, the brand,
  // and two for the set.
  test.each([
    [4, ["2027", "2026"], false],
    [3, [], true],
    [1, [], true],
    [0, [], true],
  ])("a budget of %i index ranges a year lists %j", async (ranges, years, truncated) => {
    const t = makeT();
    const { sets } = await twoYears(t);
    setWalkBudgetForTest(ranges);
    const out = await readList(t);
    expect(setIds(out)).toEqual(years.map((y) => sets[y]));
    expect(out.total).toBe(years.length);
    expect(out.truncated).toBe(truncated);
    // The select is not cut with the walk.
    expect(out.years.options).toEqual([2027, 2026]);
  });

  test.each([
    ["the newer", "2027", "2026"],
    ["the older", "2026", "2027"],
  ])("%s year over its budget does not cost the other its rows", async (_which, big, small) => {
    const t = makeT();
    const brands = await yearBrands(t);
    const bigIds = await addSets(t, brands[big], "Big", 3);
    const [smallId] = await addSets(t, brands[small], "Small", 1);
    // Enough for one set a year.
    setWalkBudgetForTest(4);
    const out = await readList(t);
    expect(setIds(out)).toEqual([smallId, bigIds[0]]);
    expect(out).toMatchObject({ total: 2, capped: false, truncated: true });
  });

  test("one year past a walk bound marks the whole answer", async () => {
    const t = makeT();
    const brands = await yearBrands(t);
    // One insert over the probe's cap, in 2026 only.
    const { setId, typeId } = await noBaseSet(t, brands["2026"], "Deep");
    await insertMany(t, 201, (i) => ({ level: "insert", value: `Insert ${i}`, parentId: typeId }));
    const [newer] = await addSets(t, brands["2027"], "New", 1);
    const out = await readList(t);
    expect(setIds(out)).toEqual([newer, setId]);
    expect(out).toMatchObject({ total: 2, truncated: true });
  });

  test("each year has its own no-Base probe budget", async () => {
    const t = makeT();
    const brands = await yearBrands(t);
    // Ten card-less inserts a set: one year's set spends the whole budget.
    setNoBaseProbeBudgetForTest(10);
    for (const year of ["2026", "2027"]) {
      const { typeId } = await noBaseSet(t, brands[year], `Deep ${year}`);
      await insertMany(t, 10, (i) => ({ level: "insert", value: `Insert ${i}`, parentId: typeId }));
    }
    expect(await readList(t)).toMatchObject({ total: 2, truncated: false });
  });

  test("a no-Base probe's reads come out of the same ranges", async () => {
    const t = makeT();
    const { brand } = await world(t);
    const { setId, typeId } = await noBaseSet(t, brand, "Linked");
    const insert = await countedRow(t, "insert", "Aces", typeId, { cardCount: 1, subtreeCardCount: 1 });
    await cardsOn(t, insert, [{ number: "1", bsc: "c1" }]);
    // The year row, the brand, the variant types, then the insert rows and one card.
    setWalkBudgetForTest(5);
    expect(await readList(t)).toMatchObject({ sets: [], truncated: false });
    setWalkBudgetForTest(4);
    const cut = await readList(t);
    expect(setIds(cut)).toEqual([setId]);
    expect(cut.truncated).toBe(true);
  });

  test("twenty years are all listed, whatever one year's budget", async () => {
    const t = makeT();
    const values = Array.from({ length: 20 }, (_, i) => String(2008 + i));
    const { sets } = await sportWithYears(t, values);
    await storeOldest(t, 2008);
    pinClock();
    // What one year needs, not what twenty need.
    setWalkBudgetForTest(4);
    const out = await readList(t);
    expect(setIds(out)).toEqual([...values].reverse().map((y) => sets[y]));
    expect(out).toMatchObject({ total: 20, truncated: false });
  });
});

// NEO-1142 — every set is reachable: a page is `SETS_TO_BUILD_CAP` rows, and
// `nextCursor` names the place the next one starts.
describe("setsToBuild: pages (NEO-1142)", () => {
  afterEach(() => vi.useRealTimers());

  const page = (t: T, args: { sportId?: string; cursor?: string } = {}) =>
    asAdmin(t).action(api.setsToBuild.setsToBuild, args);

  /** Every page from the first, following `nextCursor`. */
  async function allPages(t: T, args: { sportId?: string } = {}) {
    const pages = [await page(t, args)];
    while (pages[pages.length - 1].nextCursor !== undefined) {
      pages.push(await page(t, { ...args, cursor: pages[pages.length - 1].nextCursor }));
    }
    return pages;
  }

  /** `perYear` sets in each of 2026 and 2027, created alternately; ids oldest first. */
  async function twoYearsOfSets(t: T, perYear: number) {
    const sport = await row(t, "sport", "Baseball", undefined, "baseball-bsc");
    const brands: Id<"selectorOptions">[] = [];
    for (const value of ["2026", "2027"]) {
      brands.push(await row(t, "manufacturer", "Topps", await row(t, "year", value, sport)));
    }
    await storeOldest(t, 2026);
    pinClock();
    const ids: Id<"selectorOptions">[] = [];
    for (let i = 0; i < perYear * 2; i++) {
      ids.push((await seedSet(t, brands[i % 2], `Set ${i}`, { cards: [] })).setId);
    }
    return { sport, brands, ids };
  }

  const idsOf = (pages: { sets: { setId: Id<"selectorOptions"> }[] }[]) =>
    pages.flatMap((p) => p.sets.map((s) => s.setId));

  test("the pages hold every set once, newest first across years, with the same total", async () => {
    const t = makeT();
    const { ids } = await twoYearsOfSets(t, SETS_TO_BUILD_CAP + 1);

    const pages = await allPages(t);
    expect(pages.map((p) => p.sets.length)).toEqual([SETS_TO_BUILD_CAP, SETS_TO_BUILD_CAP, 2]);
    expect(idsOf(pages)).toEqual([...ids].reverse());
    expect(pages.map((p) => p.total)).toEqual([102, 102, 102]);
    expect(pages.map((p) => p.capped)).toEqual([true, true, false]);
    expect(pages.map((p) => typeof p.nextCursor)).toEqual(["string", "string", "undefined"]);
  });

  test("exactly one page of sets has no next cursor", async () => {
    const t = makeT();
    await twoYearsOfSets(t, SETS_TO_BUILD_CAP / 2);
    expect((await page(t)).nextCursor).toBeUndefined();
  });

  test("a set built between pages, the cursor's own included, repeats and skips nothing", async () => {
    const t = makeT();
    const { ids } = await twoYearsOfSets(t, SETS_TO_BUILD_CAP);
    const first = await page(t);

    // The last set of the first page and one not yet read leave the list.
    const built = [first.sets[first.sets.length - 1].setId, ids[10]];
    await t.run(async (ctx) => {
      for (const setId of built) await ctx.db.patch(setId, { platformData: {} });
    });

    const second = await page(t, { cursor: first.nextCursor });
    expect(second.sets.map((s) => s.setId)).toEqual(
      [...ids].reverse().slice(SETS_TO_BUILD_CAP).filter((id) => id !== ids[10]),
    );
    expect(second.total).toBe(SETS_TO_BUILD_CAP * 2 - 2);
    expect(second.nextCursor).toBeUndefined();
  });

  test("a sport's pages are its own", async () => {
    const t = makeT();
    const { sport, ids } = await twoYearsOfSets(t, SETS_TO_BUILD_CAP / 2 + 1);
    const other = await row(t, "sport", "Football", undefined, "football-bsc");
    const brand = await row(t, "manufacturer", "Topps", await row(t, "year", "2027", other));
    await seedSet(t, brand, "Gridiron", { cards: [] });

    const pages = await allPages(t, { sportId: sport });
    expect(idsOf(pages)).toEqual([...ids].reverse());
    expect(pages.map((p) => p.total)).toEqual([52, 52]);
  });

  test.each(["", "nonsense", "|abc", "12|", "x|abc"])(
    "a cursor that is none of ours (%j) is refused",
    async (cursor) => {
      const t = makeT();
      await world(t);
      await expect(page(t, { cursor })).rejects.toThrow("That page cursor isn't from this list.");
    },
  );
});

// NEO-1142 — find any set by name, built or not.
describe("setsToBuild.search (NEO-1142)", () => {
  const search = (t: T, query: string, sportId?: string) =>
    asAdmin(t).query(api.setsToBuild.search, { query, ...(sportId ? { sportId } : {}) });

  async function catalogue(t: T) {
    const baseball = await row(t, "sport", "Baseball", undefined, "baseball-bsc");
    const y2024 = await row(t, "year", "2024", baseball);
    const y2025 = await row(t, "year", "2025", baseball);
    const topps2024 = await row(t, "manufacturer", "Topps", y2024);
    const topps2025 = await row(t, "manufacturer", "Topps", y2025);
    // No marketplace ids anywhere under Football.
    const football = await row(t, "sport", "Football");
    const panini = await row(t, "manufacturer", "Panini", await row(t, "year", "2024", football));
    const built = await seedSet(t, topps2024, "Topps Chrome", {
      cards: [{ number: "1", bsc: "c1" }],
    });
    const unbuilt = await seedSet(t, topps2025, "Topps Chrome", { cards: [] });
    const unlinked = await seedSet(t, panini, "Chrome Prizm", {
      bsc: null,
      cards: [],
      subtreeCardCount: 0,
    });
    return { baseball, football, built: built.setId, unbuilt: unbuilt.setId, unlinked: unlinked.setId };
  }

  const found = (out: { sets: { setId: Id<"selectorOptions"> }[] }) =>
    out.sets.map((s) => s.setId).sort();

  test("finds built and unbuilt sets, with and without marketplace ids", async () => {
    const t = makeT();
    const c = await catalogue(t);
    const out = await search(t, "chrome");
    expect(found(out)).toEqual([c.built, c.unbuilt, c.unlinked].sort());
    expect(out.truncated).toBe(false);
    expect(out.sets.find((s) => s.setId === c.built)).toEqual({
      setId: c.built,
      label: "2024 Topps Topps Chrome",
      sportLabel: "Baseball",
    });
  });

  test("a year word, a brand or sport word and a sport id each narrow it", async () => {
    const t = makeT();
    const c = await catalogue(t);
    expect(found(await search(t, "2025 chrome"))).toEqual([c.unbuilt]);
    expect(found(await search(t, "panini chrome"))).toEqual([c.unlinked]);
    expect(found(await search(t, "chrome baseball"))).toEqual([c.built, c.unbuilt].sort());
    expect(found(await search(t, "chrome", c.football))).toEqual([c.unlinked]);
    expect(found(await search(t, "chrome", "nope"))).toEqual([]);
  });

  test("a year alone, a single letter and nothing at all find nothing", async () => {
    const t = makeT();
    await catalogue(t);
    for (const query of ["2024", "c", "", '""']) {
      expect(await search(t, query)).toEqual({ sets: [], truncated: false });
    }
  });

  test("more matches than the limit says truncated", async () => {
    const t = makeT();
    const { brand } = await world(t);
    for (let i = 0; i < SET_SEARCH_LIMIT; i++) {
      await seedSet(t, brand, `Chrome ${i}`, { cards: null });
    }
    expect(await search(t, "chrome")).toMatchObject({ truncated: false });
    await seedSet(t, brand, "Chrome Extra", { cards: null });
    const out = await search(t, "chrome");
    expect(out.sets).toHaveLength(SET_SEARCH_LIMIT);
    expect(out.truncated).toBe(true);
  });

  test("no marketplace id is in the answer", async () => {
    const t = makeT();
    await catalogue(t);
    expect(JSON.stringify(await search(t, "chrome"))).not.toContain("bsc");
  });

  test.each([
    ["anonymous", null, "Not authenticated"],
    ["a signed-in non-admin", SIGNED_IN, "Admin access required"],
  ])("refuses %s", async (_who, identity, message) => {
    const t = makeT();
    const caller = identity ? t.withIdentity(identity) : t;
    await expect(caller.query(api.setsToBuild.search, { query: "chrome" })).rejects.toThrow(message);
  });
});

// NEO-1138 — an empty Base the parallels pass over (`baseCountsForParallels`) is
// no Base here either: any one BSC-linked card under the set takes it off.
describe("setsToBuild: an empty Base beside built parallels (NEO-1138)", () => {
  const listed = async (t: T) =>
    (await asAdmin(t).action(api.setsToBuild.setsToBuild, {})).sets.map((s) => s.setId);

  /** A set with an empty Base and a Parallel type holding one built list. */
  async function emptyBaseSet(t: T, opts: { baseBsc?: string; cardBsc?: string } = {}) {
    const { brand } = await world(t);
    const setId = await row(t, "setName", "Colours", brand, "bsc-colours");
    await row(t, "variantType", "Base", setId, opts.baseBsc, 0);
    const typeId = await row(t, "variantType", "Parallels", setId, undefined, 1);
    const list = await countedRow(t, "insert", "Gold", typeId, { cardCount: 1, subtreeCardCount: 1 });
    await cardsOn(t, list, [{ number: "1", bsc: opts.cardBsc }]);
    return setId;
  }

  test("the set is off the list once a card under its parallels is linked", async () => {
    const t = makeT();
    await emptyBaseSet(t, { cardBsc: "c1" });
    expect(await listed(t)).toEqual([]);
  });

  test("with no linked card under it, the set stays listed", async () => {
    const t = makeT();
    const setId = await emptyBaseSet(t);
    expect(await listed(t)).toEqual([setId]);
  });

  test("an empty Base with a marketplace link is still the Base, so the set stays listed", async () => {
    const t = makeT();
    const setId = await emptyBaseSet(t, { baseBsc: "base-bsc", cardBsc: "c1" });
    expect(await listed(t)).toEqual([setId]);
  });
});
