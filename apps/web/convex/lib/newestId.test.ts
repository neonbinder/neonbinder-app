/**
 * NEO-817 — `takeNewestIds`: the newest id wins, one test per condition of the
 * rule, over a real `playerSourceIds` slot (and `replacePlayerSourceId`'s
 * refusals). Invented names and ids only.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../schema";
import type { Doc, Id } from "../_generated/dataModel";
import { normalizePlayerName } from "../players";
import { takeNewestIds, sourceIdAccess, tiedIdsOf, type NewestIdInput } from "./newestId";
import {
  linkPlayerSourceId,
  replacePlayerSourceId,
  sourceIdsOfPlayer,
  unlinkPlayerSourceId,
} from "./playerSourceIds";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("../**/*.*s");

type T = ReturnType<typeof convexTest>;
type Stints = NonNullable<Doc<"players">["teamYears"]>;

const S = 2026;
const OLD = "7770001";
const NEW = "7770002";
const SLOT = "espnAthleteId" as const;
const NAME = "Zed Quillfeather";

async function world() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Basketball",
      platformData: {},
      children: [],
      lastUpdated: 1,
    });
    const otherSportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Football",
      platformData: {},
      children: [],
      lastUpdated: 1,
    });
    const team = (name: string) =>
      ctx.db.insert("teams", { name, nameNormalized: name.toLowerCase(), sportId, lastUpdated: 1 });
    return { sportId, otherSportId, hawks: await team("Lanterns"), wings: await team("Sparks") };
  });
  return { t, ...ids };
}

async function seed(
  t: T,
  sportId: Id<"selectorOptions">,
  name: string,
  extra: { held?: string; birthYear?: number; teamYears?: Stints } = {},
) {
  return t.run(async (ctx) => {
    const id = await ctx.db.insert("players", {
      name,
      nameNormalized: normalizePlayerName(name),
      sportId,
      ...(extra.birthYear !== undefined ? { birthYear: extra.birthYear } : {}),
      ...(extra.teamYears ? { teamYears: extra.teamYears } : {}),
      lastUpdated: 1,
    });
    if (extra.held !== undefined) await linkPlayerSourceId(ctx, id, SLOT, extra.held);
    return id;
  });
}

const held = (t: T, id: Id<"players">) =>
  t.run(async (ctx) => (await sourceIdsOfPlayer(ctx, id))[SLOT]);

const run = (t: T, input: Partial<NewestIdInput> & Pick<NewestIdInput, "sportId" | "teamId">) =>
  t.run(async (ctx) => [
    ...(await takeNewestIds(ctx, {
      write: true,
      fetchedIds: [NEW],
      access: sourceIdAccess(SLOT),
      people: [{ key: NEW, name: NAME }],
      season: S,
      ...input,
    })),
  ]);

describe("takeNewestIds: the rule", () => {
  test("every condition holds: the id is swapped on the same player and nothing else changes", async () => {
    const { t, sportId, hawks } = await world();
    const mine = await seed(t, sportId, NAME, {
      held: OLD,
      birthYear: 1970,
      teamYears: [{ teamId: hawks, fromYear: S, toYear: S, role: "coach" }],
    });
    const before = await t.run((ctx) => ctx.db.get(mine));
    expect(await run(t, { sportId, teamId: hawks, role: "coach", people: [{ key: NEW, name: NAME, birthYear: 1970 }] })).toEqual([NEW]);
    expect(await held(t, mine)).toBe(NEW);
    expect(await t.run((ctx) => ctx.db.get(mine))).toEqual(before);
    expect(await t.run((ctx) => ctx.db.query("playerSourceIds").collect())).toHaveLength(1);
  });

  test("a plan decides the same and writes nothing", async () => {
    const { t, sportId, hawks } = await world();
    const mine = await seed(t, sportId, NAME, { held: OLD, teamYears: [{ teamId: hawks, fromYear: S, toYear: S }] });
    expect(await run(t, { sportId, teamId: hawks, write: false })).toEqual([NEW]);
    expect(await held(t, mine)).toBe(OLD);
  });

  test("1: no list, or no team, and nothing is read or swapped", async () => {
    const { t, sportId, hawks } = await world();
    const mine = await seed(t, sportId, NAME, { held: OLD, teamYears: [{ teamId: hawks, fromYear: S, toYear: S }] });
    expect(await run(t, { sportId, teamId: hawks, fetchedIds: undefined })).toEqual([]);
    expect(await run(t, { sportId, teamId: null })).toEqual([]);
    expect(await held(t, mine)).toBe(OLD);
  });

  test("2: a live player already holds the incoming id", async () => {
    const { t, sportId, hawks } = await world();
    const mine = await seed(t, sportId, NAME, { held: OLD, teamYears: [{ teamId: hawks, fromYear: S, toYear: S }] });
    await seed(t, sportId, "Other Person", { held: NEW });
    expect(await run(t, { sportId, teamId: hawks })).toEqual([]);
    expect(await held(t, mine)).toBe(OLD);
  });

  test("3: two namesakes, none, another sport; an alias counts as the name", async () => {
    const { t, sportId, otherSportId, hawks } = await world();
    const years: Stints = [{ teamId: hawks, fromYear: S, toYear: S }];
    const mine = await seed(t, sportId, NAME, { held: OLD, teamYears: years });
    const twin = await seed(t, sportId, NAME);
    expect(await run(t, { sportId, teamId: hawks })).toEqual([]);
    await t.run((ctx) => ctx.db.delete(twin));
    // Another sport's namesake is not a candidate.
    await seed(t, otherSportId, NAME, { held: "7770099" });
    expect(await run(t, { sportId, teamId: hawks })).toEqual([NEW]);
    expect(await held(t, mine)).toBe(NEW);

    // The row's name is his alias, not his name: still one player.
    await t.run(async (ctx) => {
      await ctx.db.patch(mine, { name: "Zachary Quillfeather", nameNormalized: normalizePlayerName("Zachary Quillfeather") });
      await ctx.db.insert("playerAliases", { playerId: mine, sportId, aliasNormalized: normalizePlayerName(NAME) });
    });
    expect(await run(t, { sportId, teamId: hawks, people: [{ key: "7770003", name: NAME }], fetchedIds: ["7770003"] })).toEqual(["7770003"]);
    expect(await held(t, mine)).toBe("7770003");
    // No namesake at all.
    expect(await run(t, { sportId, teamId: hawks, people: [{ key: "7770004", name: "Nobody Atall" }], fetchedIds: ["7770004"] })).toEqual([]);
  });

  test("4: a player who holds no id in the slot is not swapped (he is linked by the normal path)", async () => {
    const { t, sportId, hawks } = await world();
    const mine = await seed(t, sportId, NAME, { teamYears: [{ teamId: hawks, fromYear: S, toYear: S }] });
    expect(await run(t, { sportId, teamId: hawks })).toEqual([]);
    expect(await held(t, mine)).toBeNull();
  });

  test("5: birth years block only when both are known and differ", async () => {
    for (const [stored, incoming, swaps] of [
      [1970, 1971, false],
      [1970, 1970, true],
      [undefined, 1971, true],
      [1970, undefined, true],
    ] as const) {
      const { t, sportId, hawks } = await world();
      const mine = await seed(t, sportId, NAME, {
        held: OLD,
        ...(stored !== undefined ? { birthYear: stored } : {}),
        teamYears: [{ teamId: hawks, fromYear: S, toYear: S }],
      });
      const out = await run(t, {
        sportId,
        teamId: hawks,
        people: [{ key: NEW, name: NAME, ...(incoming !== undefined ? { birthYear: incoming } : {}) }],
      });
      expect(out).toEqual(swaps ? [NEW] : []);
      expect(await held(t, mine)).toBe(swaps ? NEW : OLD);
    }
  });

  describe("6: a stint on this team, in this role, covering the season", () => {
    const cases: Array<[string, (c: { a: Id<"teams">; b: Id<"teams"> }) => Stints, boolean]> = [
      ["dated and covering", (c) => [{ teamId: c.a, fromYear: S - 3, toYear: S + 1 }], true],
      ["open", (c) => [{ teamId: c.a, fromYear: S - 3 }], true],
      ["undated", (c) => [{ teamId: c.a }], true],
      ["a season earlier", (c) => [{ teamId: c.a, fromYear: S - 3, toYear: S - 1 }], false],
      ["another team", (c) => [{ teamId: c.b, fromYear: S, toYear: S }], false],
      ["another role", (c) => [{ teamId: c.a, fromYear: S, toYear: S, role: "manager" }], false],
      ["no stints", () => [], false],
    ];
    for (const [label, years, swaps] of cases) {
      test(`${label}: ${swaps ? "swaps" : "asks"}`, async () => {
        const { t, sportId, hawks, wings } = await world();
        const mine = await seed(t, sportId, NAME, { held: OLD, teamYears: years({ a: hawks, b: wings }) });
        const out = await run(t, { sportId, teamId: hawks });
        expect(out).toEqual(swaps ? [NEW] : []);
        expect(await held(t, mine)).toBe(swaps ? NEW : OLD);
      });
    }

    test("a coach stint is judged in the coach role, and a playing stint is not one", async () => {
      const { t, sportId, hawks } = await world();
      const mine = await seed(t, sportId, NAME, { held: OLD, teamYears: [{ teamId: hawks, fromYear: S, toYear: S }] });
      expect(await run(t, { sportId, teamId: hawks, role: "coach" })).toEqual([]);
      await t.run((ctx) => ctx.db.patch(mine, { teamYears: [{ teamId: hawks, role: "coach" }] }));
      expect(await run(t, { sportId, teamId: hawks, role: "coach" })).toEqual([NEW]);
    });

    test("a two-year season span reads a {L-1, L} stint as covering, and {L-1, L-1} as not", async () => {
      const { t, sportId, hawks } = await world();
      const mine = await seed(t, sportId, NAME, { held: OLD, teamYears: [{ teamId: hawks, fromYear: S - 1, toYear: S - 1, role: "coach" }] });
      expect(await run(t, { sportId, teamId: hawks, role: "coach", span: 1 })).toEqual([]);
      await t.run((ctx) => ctx.db.patch(mine, { teamYears: [{ teamId: hawks, fromYear: S - 1, toYear: S, role: "coach" }] }));
      expect(await run(t, { sportId, teamId: hawks, role: "coach", span: 1 })).toEqual([NEW]);
    });
  });

  test("7: his held id on the team's list the same night asks, whatever the order or type of list", async () => {
    const { t, sportId, hawks } = await world();
    const mine = await seed(t, sportId, NAME, { held: OLD, teamYears: [{ teamId: hawks, fromYear: S, toYear: S }] });
    for (const list of [[NEW, OLD], [OLD, NEW], new Set([OLD])]) {
      expect(await run(t, { sportId, teamId: hawks, fetchedIds: list })).toEqual([]);
    }
    expect(await held(t, mine)).toBe(OLD);
  });

  test("8: a bridge id held by another player blocks; held by the same man does not", async () => {
    const { t, sportId, hawks } = await world();
    const mine = await seed(t, sportId, NAME, { held: OLD, teamYears: [{ teamId: hawks, fromYear: S, toYear: S }] });
    const person = [{ key: NEW, name: NAME, bridgeId: "00-0091234" }];
    const stranger = await seed(t, sportId, "Other Person");
    await t.run((ctx) => linkPlayerSourceId(ctx, stranger, "gsisId", "00-0091234"));
    expect(await run(t, { sportId, teamId: hawks, people: person, bridgeSlots: ["gsisId"] })).toEqual([]);
    await t.run(async (ctx) => {
      await unlinkPlayerSourceId(ctx, stranger, "gsisId");
      await linkPlayerSourceId(ctx, mine, "gsisId", "00-0091234");
    });
    expect(await run(t, { sportId, teamId: hawks, people: person, bridgeSlots: ["gsisId"] })).toEqual([NEW]);
  });

  test("9: two rows that would take one player: neither swaps; with the second gone, the first does", async () => {
    const { t, sportId, hawks } = await world();
    const mine = await seed(t, sportId, NAME, { held: OLD, teamYears: [{ teamId: hawks, fromYear: S, toYear: S }] });
    const two = [
      { key: NEW, name: NAME },
      { key: "7770003", name: NAME },
    ];
    expect(await run(t, { sportId, teamId: hawks, people: two, fetchedIds: [NEW, "7770003"] })).toEqual([]);
    expect(await held(t, mine)).toBe(OLD);
    expect(await run(t, { sportId, teamId: hawks, people: [two[0]], fetchedIds: [NEW, "7770003"] })).toEqual([NEW]);
  });

  test("9b: an id on the team's tie list is never swapped in; the same id off the list is", async () => {
    const { t, sportId, hawks } = await world();
    const mine = await seed(t, sportId, NAME, { held: OLD, teamYears: [{ teamId: hawks, fromYear: S, toYear: S }] });
    for (const tiedIds of [[NEW, "7770003"], new Set([NEW])]) {
      expect(await run(t, { sportId, teamId: hawks, tiedIds })).toEqual([]);
    }
    expect(await held(t, mine)).toBe(OLD);
    expect(await run(t, { sportId, teamId: hawks, tiedIds: ["7770003"] })).toEqual([NEW]);
  });

  test("10: a namesake the loader drops as too young at the season is not swapped onto (NEO-725)", async () => {
    const { t, sportId, hawks } = await world();
    const mine = await seed(t, sportId, NAME, {
      held: OLD,
      birthYear: S - 14,
      teamYears: [{ teamId: hawks, fromYear: S, toYear: S }],
    });
    expect(await run(t, { sportId, teamId: hawks, ageSeason: S })).toEqual([]);
    expect(await held(t, mine)).toBe(OLD);
    // Born exactly 15 years before the season stays; a writer that gives no age season is not filtered.
    await t.run((ctx) => ctx.db.patch(mine, { birthYear: S - 15 }));
    expect(await run(t, { sportId, teamId: hawks, ageSeason: S })).toEqual([NEW]);
    await t.run(async (ctx) => {
      await ctx.db.patch(mine, { birthYear: S - 14 });
      await replacePlayerSourceId(ctx, mine, SLOT, NEW, OLD);
    });
    expect(await run(t, { sportId, teamId: hawks })).toEqual([NEW]);
  });

  test("the same row twice is one row", async () => {
    const { t, sportId, hawks } = await world();
    const mine = await seed(t, sportId, NAME, { held: OLD, teamYears: [{ teamId: hawks, fromYear: S, toYear: S }] });
    const row = { key: NEW, name: NAME };
    expect(await run(t, { sportId, teamId: hawks, people: [row, row] })).toEqual([NEW]);
    expect(await held(t, mine)).toBe(NEW);
  });

  test("a name the loader refuses is skipped, not thrown", async () => {
    const { t, sportId, hawks } = await world();
    await seed(t, sportId, NAME, { held: OLD, teamYears: [{ teamId: hawks, fromYear: S, toYear: S }] });
    expect(await run(t, { sportId, teamId: hawks, people: [{ key: NEW, name: "   " }] })).toEqual([]);
  });

  test("the old id on a different team the same night does not block (Jason named only the same team)", async () => {
    const { t, sportId, hawks } = await world();
    const mine = await seed(t, sportId, NAME, { held: OLD, teamYears: [{ teamId: hawks, fromYear: S, toYear: S }] });
    // `fetchedIds` is this team's list: the old id is on another team's, which is not passed.
    expect(await run(t, { sportId, teamId: hawks, fetchedIds: [NEW] })).toEqual([NEW]);
    expect(await held(t, mine)).toBe(NEW);
  });

  test("a many-value slot is a programming error", () => {
    expect(() => sourceIdAccess("cfbdAthleteId")).toThrow(/single-value/);
  });
});

describe("tiedIdsOf", () => {
  test("two different ids with one normalised name are tied; one id listed twice is not", () => {
    expect(
      tiedIdsOf([
        { id: "a1", name: "Zed Quillfeather" },
        { id: "a2", name: "zed  quillfeather" },
        { id: "a3", name: "Other Person" },
      ]).sort(),
    ).toEqual(["a1", "a2"]);
    expect(
      tiedIdsOf([
        { id: "a1", name: "Zed Quillfeather" },
        { id: "a1", name: "Zed Quillfeather" },
      ]),
    ).toEqual([]);
  });

  test("a name the loader refuses is no name; three ids on one name are all tied", () => {
    expect(tiedIdsOf([{ id: "a1", name: "   " }, { id: "a2", name: "   " }])).toEqual([]);
    expect(
      tiedIdsOf([
        { id: "a1", name: "Zed Quillfeather" },
        { id: "a2", name: "Zed Quillfeather" },
        { id: "a3", name: "Zed Quillfeather" },
      ]).sort(),
    ).toEqual(["a1", "a2", "a3"]);
  });
});

describe("replacePlayerSourceId", () => {
  const replace = (t: T, id: Id<"players">, from: string, to: string, slot: "espnAthleteId" | "cfbdAthleteId" = SLOT) =>
    t.run((ctx) => replacePlayerSourceId(ctx, id, slot, from, to));

  test("replaces the one value, in place, with no second row", async () => {
    const { t, sportId } = await world();
    const mine = await seed(t, sportId, NAME, { held: OLD });
    const [row] = await t.run((ctx) => ctx.db.query("playerSourceIds").collect());
    expect(await replace(t, mine, OLD, NEW)).toBe("replaced");
    expect(await t.run((ctx) => ctx.db.query("playerSourceIds").collect())).toEqual([{ ...row, value: NEW }]);
  });

  test("refuses an invalid value, the same value, a many-value slot, a player not holding `from`, a live other holder", async () => {
    const { t, sportId } = await world();
    const mine = await seed(t, sportId, NAME, { held: OLD });
    const other = await seed(t, sportId, "Other Person", { held: NEW });
    expect(await replace(t, mine, OLD, "not-an-id")).toBe("invalid");
    expect(await replace(t, mine, OLD, OLD)).toBe("invalid");
    expect(await replace(t, mine, "7770009", "7770010")).toBe("notHeld");
    expect(await replace(t, other, OLD, "7770010")).toBe("notHeld");
    expect(await replace(t, mine, OLD, NEW)).toBe("heldByOther");
    await t.run((ctx) => linkPlayerSourceId(ctx, mine, "cfbdAthleteId", "7770020"));
    expect(await replace(t, mine, "7770020", "7770021", "cfbdAthleteId")).toBe("manyValueSlot");
    expect(await held(t, mine)).toBe(OLD);
    expect(await held(t, other)).toBe(NEW);
  });

  test("a dangling row holding `to` does not block: its player is gone", async () => {
    const { t, sportId } = await world();
    const mine = await seed(t, sportId, NAME, { held: OLD });
    const gone = await seed(t, sportId, "Gone Person", { held: NEW });
    await t.run((ctx) => ctx.db.delete(gone));
    expect(await replace(t, mine, OLD, NEW)).toBe("replaced");
    expect(await t.run((ctx) => ctx.db.query("playerSourceIds").collect())).toHaveLength(1);
  });
});
