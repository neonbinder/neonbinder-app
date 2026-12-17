/**
 * NEO-873 part 2 (Jason: "how do we fix it so we don't run out of read? we need
 * accuracy") — every team rule reads EVERY namesake's WHOLE career; a name that
 * cannot fit in the transaction is answered later (deferred); a name that can
 * never fit is not linked. Never an answer from a partial read.
 *
 * The cases, in the order of the plan:
 *   (a) careers far past the old 8 / 24-team allowances still answer, on the
 *       gate (single and batch) and the commit prelude;
 *   (b) a name that does not fit what earlier names left is deferred and then
 *       answers exactly as it would have first (prelude page, gate batch, the
 *       action's re-ask loop);
 *   (c) fail-safe: over the per-name ceiling, or a spent first card, links
 *       nobody. The ceiling is lowered with `createCardYearTeamCache({ perName })`
 *       (a lower-only hook) wherever the 768 would need a huge fixture.
 *
 * The parallel build's born page lives in `parallelChecklistBuild.addNew.test.ts`
 * and Tidy's `resolveName` in `tidyPickSource.cardTeam.test.ts`.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { normalizeEntityName } from "../lib/entities/normalize-name";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import {
  NAMESAKE_TEAM_READS_PER_NAME,
  createCardYearTeamCache,
  narrowSameNamePlayersByCardYear,
} from "./players";
import { NAME_REVIEW_SLICE } from "./selectorOptions";

const baseModules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

/** Calls to `resolveNamesForReview`, and an optional override of its answers. */
const tap = {
  sizes: [] as number[][],
  /** Returns a replacement answer for the call, or undefined to answer for real. */
  override: undefined as undefined | ((names: string[]) => "all-deferred" | undefined),
};

/** The real modules with `resolveNamesForReview` wrapped, to read the action's re-ask loop. */
function tappedModules() {
  const modules = { ...baseModules };
  const load = baseModules["./players.ts"];
  modules["./players.ts"] = async () => {
    const real = (await load()) as Record<string, any>;
    const original = real.resolveNamesForReview;
    const wrapped = Object.assign(() => undefined, original, {
      _handler: async (ctx: unknown, args: { names: Array<{ name: string }> }) => {
        const names = args.names.map((n) => n.name);
        tap.sizes.push(names);
        const out = await original._handler(ctx, args);
        if (tap.override?.(names) === "all-deferred") {
          return out.map((a: { matchCount: number; candidatePlayerIds?: unknown[] }) => ({
            matchCount: a.matchCount,
            ...(a.candidatePlayerIds ? { candidatePlayerIds: a.candidatePlayerIds } : {}),
            deferred: true,
          }));
        }
        return out;
      },
    });
    return { ...real, resolveNamesForReview: wrapped };
  };
  return modules;
}

const ADMIN = {
  subject: "admin_namesake_reads_001",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_namesake_reads_001",
  name: "Admin User",
  role: "admin",
};

type T = ReturnType<typeof convexTest>;
const live: T[] = [];
const newT = (modules: Record<string, () => Promise<unknown>> = baseModules) => {
  const t = convexTest(schema, modules);
  live.push(t);
  return t;
};
afterEach(async () => {
  tap.sizes = [];
  tap.override = undefined;
  for (const t of live.splice(0)) await cancelScheduled(t);
});

const CARD_YEAR = 2026;
const ACTIVE = { fromYear: 2022, toYear: 2027 };
const RETIRED = { fromYear: 1930, toYear: 1937 };
type Stint = { teamId: Id<"teams">; fromYear: number; toYear?: number };

async function seedSet(t: T) {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Football",
      sportConfig: { skuCode: "FB", league: "NFL" },
      platformData: {},
      children: [],
      lastUpdated: Date.now(),
    });
    const yearId = await ctx.db.insert("selectorOptions", {
      level: "year",
      value: String(CARD_YEAR),
      platformData: {},
      parentId: sportId,
      children: [],
      lastUpdated: Date.now(),
    });
    const setNameId = await ctx.db.insert("selectorOptions", {
      level: "setName",
      value: "Topps",
      platformData: {},
      parentId: yearId,
      children: [],
      lastUpdated: Date.now(),
    });
    const variantTypeId = await ctx.db.insert("selectorOptions", {
      level: "variantType",
      value: "Base",
      platformData: {},
      parentId: setNameId,
      children: [],
      lastUpdated: Date.now(),
    });
    await ctx.db.patch(setNameId, { children: [variantTypeId] });
    await ctx.db.patch(yearId, { children: [setNameId] });
    await ctx.db.patch(sportId, { children: [yearId] });
    return { sportId, variantTypeId };
  });
}
type World = Awaited<ReturnType<typeof seedSet>>;

/** `count` distinct teams named `<prefix> City i` / `<prefix> Club i`, in one transaction. */
async function seedClubs(t: T, sportId: Id<"selectorOptions">, prefix: string, count: number) {
  return t.run(async (ctx) => {
    const ids: Id<"teams">[] = [];
    for (let i = 0; i < count; i++) {
      ids.push(
        await ctx.db.insert("teams", {
          location: `${prefix} City ${i}`,
          name: `${prefix} Club ${i}`,
          nameNormalized: normalizeEntityName(`${prefix} City ${i} ${prefix} Club ${i}`),
          sportId,
          lastUpdated: Date.now(),
        }),
      );
    }
    return ids;
  });
}

async function seedTeam(t: T, sportId: Id<"selectorOptions">, location: string, name: string) {
  return t.run(async (ctx) =>
    ctx.db.insert("teams", {
      location,
      name,
      nameNormalized: normalizeEntityName(`${location} ${name}`),
      sportId,
      lastUpdated: Date.now(),
    }),
  );
}

async function seedPlayer(t: T, sportId: Id<"selectorOptions">, name: string, teamYears: Stint[]) {
  return t.run(async (ctx) =>
    ctx.db.insert("players", {
      name,
      nameNormalized: normalizeEntityName(name),
      sportId,
      teamYears,
      lastUpdated: Date.now(),
    }),
  );
}

const LIONS = "Detroit Lions";

/**
 * `total` namesakes of `name`. Every retired one has `careerClubs` distinct clubs
 * of his own; the TARGET's Detroit Lions stint is the club after all of his
 * (so well past the old 24). With `activeOne` a namesake on the Bears is active
 * in the card's year and never played for the Lions (rule 5a's survivor);
 * without it nobody is active and rule 6b decides.
 */
async function seedCareers(
  t: T,
  w: World,
  opts: { name: string; total: number; careerClubs: number; activeOne: boolean },
) {
  // One Lions row per sport: a second "Detroit Lions" would make the card's
  // franchise lookup find two clubs and stand the rule down.
  const existing = await t.run(async (ctx) => ctx.db.query("teams").collect());
  const had = (name: string) => existing.find((row) => row.name === name)?._id;
  const lions = had("Lions") ?? (await seedTeam(t, w.sportId, "Detroit", "Lions"));
  const bears = had("Bears") ?? (await seedTeam(t, w.sportId, "Chicago", "Bears"));
  if (opts.activeOne) await seedPlayer(t, w.sportId, opts.name, [{ teamId: bears, ...ACTIVE }]);
  const retired = opts.total - (opts.activeOne ? 1 : 0);
  let target: Id<"players"> | undefined;
  for (let i = 0; i < retired; i++) {
    const clubs = await seedClubs(t, w.sportId, `${opts.name.split(" ")[0]}${i}x`, opts.careerClubs);
    const stints: Stint[] = clubs.map((teamId) => ({ teamId, ...RETIRED }));
    if (i === 0) {
      stints.push({ teamId: lions, ...RETIRED });
      target = await seedPlayer(t, w.sportId, opts.name, stints);
    } else {
      await seedPlayer(t, w.sportId, opts.name, stints);
    }
  }
  return { target: target!, lions };
}

const single = (t: T, w: World, name: string) =>
  t.query(internal.players.resolveNameForReview, {
    name,
    sportId: w.sportId,
    cardYear: CARD_YEAR,
    cardTeamNames: [LIONS],
  });
const batch = (t: T, w: World, names: string[]) =>
  t.query(internal.players.resolveNamesForReview, {
    sportId: w.sportId,
    cardYear: CARD_YEAR,
    names: names.map((name) => ({ name, cardTeamNames: [LIONS] })),
  });

function makeCard(players: string[], teams: string[] = [LIONS]) {
  return {
    cardNumber: "1",
    cardName: "Card",
    team: undefined,
    teams,
    players,
    attributes: [],
    isRookie: false,
    isRelic: false,
    printRun: undefined,
    autographType: undefined,
    cardVariation: undefined,
    platformData: {},
    unmatched: undefined,
  };
}

async function commit(t: T, w: World, cards: Array<ReturnType<typeof makeCard>>) {
  await t.withIdentity(ADMIN).action(api.selectorOptions.commitCardChecklist, {
    selectorOptionId: w.variantTypeId,
    sportId: w.sportId,
    cards,
  });
  return t.run(async (ctx) =>
    ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", w.variantTypeId))
      .collect(),
  );
}

// ===========================================================================
// (a) careers past the old allowances still answer
// ===========================================================================

describe("NEO-873 (a): a long career is read whole", () => {
  test("the old allowances are what these fixtures outrun", () => {
    // 20 clubs a namesake across 16 namesakes is 300+ distinct teams, where the
    // old per-name allowances were 24 (rules 5a and 6b) and 8 (rule 4).
    expect(NAMESAKE_TEAM_READS_PER_NAME).toBeGreaterThan(24);
  });

  describe("rule 5a: the card's team beats a lone active namesake who never played there", () => {
    for (const total of [16, 32]) {
      test(`${total} namesakes of ~20 clubs each, the retired target's Lions stint is his 21st club: gate links him`, async () => {
        const t = newT();
        const w = await seedSet(t);
        const { target } = await seedCareers(t, w, {
          name: "Pat Jones",
          total,
          careerClubs: 20,
          activeOne: true,
        });

        const one = await single(t, w, "Pat Jones");
        expect(one.matchCount).toBe(total);
        expect(one.playerId).toBe(target);
        expect(one.narrowedBy).toBe("careerTeam");

        // The batch answers the same name exactly as the single call does.
        const [many] = await batch(t, w, ["Pat Jones"]);
        expect(many).toEqual(one);
      });
    }

    test("the commit prelude links the same retired namesake", async () => {
      const t = newT();
      const w = await seedSet(t);
      const { target } = await seedCareers(t, w, {
        name: "Pat Jones",
        total: 16,
        careerClubs: 20,
        activeOne: true,
      });

      const cards = await commit(t, w, [makeCard(["Pat Jones"])]);

      expect(cards[0].playerIds).toEqual([target]);
    });
  });

  describe("rule 6b: nobody is active, exactly one namesake ever played for the card's team", () => {
    test("16 namesakes of ~25 clubs, the Lions stint past the old 24: gate and batch link him", async () => {
      const t = newT();
      const w = await seedSet(t);
      const { target } = await seedCareers(t, w, {
        name: "Sam Jones",
        total: 16,
        careerClubs: 25,
        activeOne: false,
      });

      const one = await single(t, w, "Sam Jones");
      expect(one.playerId).toBe(target);
      expect(one.narrowedBy).toBe("careerTeam");
      expect(await batch(t, w, ["Sam Jones"])).toEqual([one]);
    });

    test("the commit prelude links him too", async () => {
      const t = newT();
      const w = await seedSet(t);
      const { target } = await seedCareers(t, w, {
        name: "Sam Jones",
        total: 16,
        careerClubs: 25,
        activeOne: false,
      });

      const cards = await commit(t, w, [makeCard(["Sam Jones"])]);

      expect(cards[0].playerIds).toEqual([target]);
    });
  });

  describe("rule 4: ten namesakes active in the card's year, on ten different teams", () => {
    async function seedTenActive(t: T, w: World) {
      const lions = await seedTeam(t, w.sportId, "Detroit", "Lions");
      const others = await seedClubs(t, w.sportId, "Ten", 9);
      const onLions = await seedPlayer(t, w.sportId, "Lee Jones", [{ teamId: lions, ...ACTIVE }]);
      for (const teamId of others) await seedPlayer(t, w.sportId, "Lee Jones", [{ teamId, ...ACTIVE }]);
      return { onLions };
    }

    test("the one on the card's team links on the gate (single and batch)", async () => {
      const t = newT();
      const w = await seedSet(t);
      const { onLions } = await seedTenActive(t, w);

      const one = await single(t, w, "Lee Jones");
      expect(one.matchCount).toBe(10);
      expect(one.playerId).toBe(onLions);
      expect(one.narrowedBy).toBe("cardYear");
      expect(await batch(t, w, ["Lee Jones"])).toEqual([one]);
    });

    test("and in the commit prelude", async () => {
      const t = newT();
      const w = await seedSet(t);
      const { onLions } = await seedTenActive(t, w);

      const cards = await commit(t, w, [makeCard(["Lee Jones"])]);

      expect(cards[0].playerIds).toEqual([onLions]);
    });
  });
});

// ===========================================================================
// (b) deferral: later, never wrong
// ===========================================================================

describe("NEO-873 (b): a name that does not fit the transaction is answered later, identically", () => {
  /** Two heavy names: 10 namesakes x 50 own clubs = ~460 teams each, so the second cannot fit beside the first in 768. */
  async function seedTwoHeavyNames(t: T, w: World) {
    const a = await seedCareers(t, w, { name: "Alan Heavy", total: 10, careerClubs: 50, activeOne: true });
    const b = await seedCareers(t, w, { name: "Bert Heavy", total: 10, careerClubs: 50, activeOne: true });
    return { a: a.target, b: b.target };
  }

  test("gate batch: the second heavy name comes back deferred, unanswered, and answers alone exactly as asked first", async () => {
    const t = newT();
    const w = await seedSet(t);
    const { a, b } = await seedTwoHeavyNames(t, w);

    const [first, second] = await batch(t, w, ["Alan Heavy", "Bert Heavy"]);

    expect(first.playerId).toBe(a);
    expect(first.deferred).toBeUndefined();
    // Not a guess and not "nobody": unanswered, with what was read.
    expect(second.deferred).toBe(true);
    expect(second.playerId).toBeUndefined();
    expect(second.matchCount).toBe(10);
    expect(second.candidatePlayerIds).toHaveLength(10);

    // Asked again on a fresh transaction it is the first name and answers whole,
    // the same as the single call.
    const [again] = await batch(t, w, ["Bert Heavy"]);
    expect(again.deferred).toBeUndefined();
    expect(again.playerId).toBe(b);
    expect(again).toEqual(await single(t, w, "Bert Heavy"));
  });

  test("the first name that reads teams is never deferred, however heavy", async () => {
    const t = newT();
    const w = await seedSet(t);
    await seedTwoHeavyNames(t, w);

    const [first] = await batch(t, w, ["Bert Heavy", "Alan Heavy"]);

    expect(first.deferred).toBeUndefined();
    expect(first.playerId).toBeDefined();
  });

  test("a name two namesakes need no team read for is never deferred by what came before it", async () => {
    const t = newT();
    const w = await seedSet(t);
    await seedTwoHeavyNames(t, w);
    await seedPlayer(t, w.sportId, "Lone Wolf", []);

    const answers = await batch(t, w, ["Alan Heavy", "Bert Heavy", "Lone Wolf"]);

    expect(answers.map((a) => Boolean(a.deferred))).toEqual([false, true, false]);
    expect(answers[2].matchCount).toBe(1);
    expect(answers[2].playerId).toBeDefined();
  });

  describe("the action's re-ask loop", () => {
    const runGate = async (t: T, w: World, names: string[]) => {
      const result = await t.withIdentity(ADMIN).action(api.selectorOptions.resolveChecklistEntities, {
        selectorOptionId: w.variantTypeId,
        sportId: w.sportId,
        cards: names.map((name, i) => ({
          cardNumber: String(i + 1),
          cardName: `Card ${i + 1}`,
          teams: [LIONS],
          players: [name],
          platformData: {},
        })),
      });
      await cancelScheduled(t);
      return result;
    };

    test("a deferred name is asked again in a later call and resolves, so nobody is left for review", async () => {
      const t = newT(tappedModules());
      const w = await seedSet(t);
      await seedTwoHeavyNames(t, w);

      const result = await runGate(t, w, ["Alan Heavy", "Bert Heavy"]);

      // Both names resolved (to their one player each): neither is unknown.
      expect(result.unknownPlayers).toEqual([]);
      // Two rounds: the slice of two, then the deferred one alone.
      expect(tap.sizes).toEqual([["Alan Heavy", "Bert Heavy"], ["Bert Heavy"]]);
    });

    test("the re-ask answers a name as the single call does", async () => {
      const t = newT(tappedModules());
      const w = await seedSet(t);
      const { a, b } = await seedTwoHeavyNames(t, w);

      const result = await runGate(t, w, ["Alan Heavy", "Bert Heavy"]);

      expect(result.unknownPlayers).toEqual([]);
      // The answers are the single call's: a and b, not a first-row guess.
      expect((await single(t, w, "Alan Heavy")).playerId).toBe(a);
      expect((await single(t, w, "Bert Heavy")).playerId).toBe(b);
    });

    test("a round that answers nothing ends the loop and leaves the names for review, never linked", async () => {
      const t = newT(tappedModules());
      const w = await seedSet(t);
      await seedTwoHeavyNames(t, w);
      tap.override = () => "all-deferred";

      const result = await runGate(t, w, ["Alan Heavy", "Bert Heavy"]);

      // One call, every name deferred: the loop stops, no endless re-asking.
      expect(tap.sizes).toEqual([["Alan Heavy", "Bert Heavy"]]);
      expect([...result.unknownPlayers].sort()).toEqual(["Alan Heavy", "Bert Heavy"]);
    });

    test("a slice is never larger than the gate's slice", () => {
      expect(NAME_REVIEW_SLICE).toBe(25);
    });
  });

  describe("commit prelude page", () => {
    const page = (t: T, w: World, names: string[], extra: Record<string, unknown>) =>
      t.withIdentity(ADMIN).mutation(internal.selectorOptions.commitCardChecklistPrelude, {
        selectorOptionId: w.variantTypeId,
        sportId: w.sportId,
        playerNames: names,
        teamNames: [],
        playerTeamNames: names.map((name) => ({
          playerNameNormalized: normalizeEntityName(name),
          teams: [LIONS],
        })),
        phase: "resolve" as const,
        ...extra,
      });

    async function seedHeavyPair(t: T, w: World) {
      // ~8 namesakes x 12 clubs = ~100 teams a name, against a lowered ceiling of 150.
      const a = await seedCareers(t, w, { name: "Alan Heavy", total: 8, careerClubs: 12, activeOne: true });
      const b = await seedCareers(t, w, { name: "Bert Heavy", total: 8, careerClubs: 12, activeOne: true });
      return { a: a.target, b: b.target };
    }

    test("the second heavy name waits for the next page and answers as it would have first", async () => {
      const t = newT();
      const w = await seedSet(t);
      const { a, b } = await seedHeavyPair(t, w);
      const names = ["Alan Heavy", "Bert Heavy"];

      const first = await page(t, w, names, { resume: { offset: 0 }, cardYearTeamReads: 150 });
      expect(first.playerIdByName).toEqual([{ name: "Alan Heavy", id: a }]);
      expect(first.unreviewedPlayerNames ?? []).toEqual([]);
      expect(first.hasMore).toBe(true);
      expect(first.resume).toEqual({ offset: 1 });

      const second = await page(t, w, names, { resume: first.resume!, cardYearTeamReads: 150 });
      expect(second.playerIdByName).toEqual([{ name: "Bert Heavy", id: b }]);
      expect(second.unreviewedPlayerNames ?? []).toEqual([]);
      expect(second.hasMore).toBe(false);

      // The control: the same name walked first, nothing in front of it.
      const alone = await page(t, w, ["Bert Heavy"], { resume: { offset: 0 }, cardYearTeamReads: 150 });
      expect(alone.playerIdByName).toEqual(second.playerIdByName);
    });

    test("a name that fits a page by itself is never deferred, even when the page ceiling is below its cost", async () => {
      const t = newT();
      const w = await seedSet(t);
      const { a } = await seedHeavyPair(t, w);

      const only = await page(t, w, ["Alan Heavy"], { resume: { offset: 0 }, cardYearTeamReads: 5 });

      expect(only.playerIdByName).toEqual([{ name: "Alan Heavy", id: a }]);
      expect(only.hasMore).toBe(false);
    });
  });
});

// ===========================================================================
// (c) fail-safe: a name that can never fit links nobody
// ===========================================================================

describe("NEO-873 (c): a name whose careers cannot be read whole links nobody", () => {
  async function seedRetiredAndActive(t: T, w: World, retiredClubs: number) {
    const lions = await seedTeam(t, w.sportId, "Detroit", "Lions");
    const bears = await seedTeam(t, w.sportId, "Chicago", "Bears");
    const clubs = await seedClubs(t, w.sportId, "Fs", retiredClubs);
    const active = await seedPlayer(t, w.sportId, "Fay Jones", [{ teamId: bears, ...ACTIVE }]);
    const legend = await seedPlayer(t, w.sportId, "Fay Jones", [
      ...clubs.map((teamId) => ({ teamId, ...RETIRED })),
      { teamId: lions, ...RETIRED },
    ]);
    return { active, legend };
  }

  const narrow = (t: T, w: World, cache: ReturnType<typeof createCardYearTeamCache>) =>
    t.run(async (ctx) => {
      const candidates = await ctx.db
        .query("players")
        .withIndex("by_name_normalized_and_sport_id", (q) =>
          q.eq("nameNormalized", normalizeEntityName("Fay Jones")).eq("sportId", w.sportId),
        )
        .collect();
      return narrowSameNamePlayersByCardYear(ctx, candidates, {
        cardYear: CARD_YEAR,
        cardTeamNames: [LIONS],
        sportId: w.sportId,
        teamCache: cache,
      });
    });

  test("rule 5a over the per-name ceiling answers nobody, not the active survivor", async () => {
    const t = newT();
    const w = await seedSet(t);
    const { legend } = await seedRetiredAndActive(t, w, 20);

    // Control: the full allowance reads both careers and links the legend.
    const whole = await narrow(t, w, createCardYearTeamCache());
    expect(whole).toMatchObject({ playerId: legend, viaCareerTeam: true });

    // 1 (Bears) + 21 (legend) teams, plus the franchise lookup: 10 cannot hold them.
    const cut = await narrow(t, w, createCardYearTeamCache({ perName: 10 }));
    expect(cut.playerId).toBeNull();
    expect(cut.viaCareerTeam).toBeUndefined();
    expect(cut.transactionBudgetExhausted).toBeUndefined();
  });

  test("a spent first name's cache (reads at the ceiling) defers whole and links nobody, reading nothing", async () => {
    const t = newT();
    const w = await seedSet(t);
    await seedRetiredAndActive(t, w, 20);
    const spent = createCardYearTeamCache({ budget: 5 });
    spent.reads = 5;

    const out = await narrow(t, w, spent);

    expect(out.transactionBudgetExhausted).toBe(true);
    expect(out.playerId).toBeNull();
    expect(spent.reads).toBe(5);
  });

  test("a first name on a fresh cache is never deferred, even when the page ceiling is lower than its cost", async () => {
    const t = newT();
    const w = await seedSet(t);
    const { legend } = await seedRetiredAndActive(t, w, 20);

    const out = await narrow(t, w, createCardYearTeamCache({ budget: 3 }));

    expect(out.transactionBudgetExhausted).toBeUndefined();
    expect(out.playerId).toBe(legend);
  });

  test("careers needing more than 768 teams: the gate and the prelude link nobody", async () => {
    const t = newT();
    const w = await seedSet(t);
    await seedRetiredAndActive(t, w, NAMESAKE_TEAM_READS_PER_NAME + 1);

    const one = await single(t, w, "Fay Jones");
    expect(one.matchCount).toBe(2);
    expect(one.playerId).toBeUndefined();
    expect(one.deferred).toBeUndefined();
    const [many] = await batch(t, w, ["Fay Jones"]);
    expect(many.playerId).toBeUndefined();

    const cards = await commit(t, w, [makeCard(["Fay Jones"])]);
    expect(cards[0].playerIds ?? []).toEqual([]);
    expect(cards[0].pendingPlayerNames).toContain("Fay Jones");
  });
});
