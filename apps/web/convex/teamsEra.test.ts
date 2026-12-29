/**
 * NEO-254 — two Winnipeg Jets, and every path that has to tell them apart.
 *
 * ## The lineage bug
 *
 * The Jets that played 1972-1996 became the Phoenix Coyotes and then Utah. The
 * Jets that started in 2011 are the old Atlanta Thrashers under a revived name.
 * Different franchises, different players, different cards — and under the
 * NEO-236 identity key `(nameNormalized, sportId)` they folded into ONE row, so
 * a 1985 card and a 2015 card both pointed at whichever row the index happened
 * to return first. Jason, at the hockey checkpoint: "lets fix the lineage issue
 * now … when we are done loading, all of the data is correct."
 *
 * Identity is now `(nameNormalized, sportId, yearsActive.from)`.
 *
 * ## What this file pins
 *
 * The name still does the FINDING; the era does the TELLING APART. Every
 * surface that turns a team name into a team id has to narrow by a year, and
 * every one that fails to narrow has to ask a human rather than pick. Those two
 * halves are the whole ticket, and each test below is one path through them.
 *
 * The `.first()` shape this replaces is the thing to watch for in review: it
 * reads as correct, it type-checks, and it silently binds a card to the wrong
 * franchise. `convex/teams.dedupPin.test.ts` greps for its return.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { normalizeTeamName } from "./teams";
import { insertTestCard } from "../lib/testing/card-row";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin", role: "admin" };
const SIGNED_IN = { subject: "user" };

type T = ReturnType<typeof convexTest>;

const JETS = "Winnipeg Jets";

/**
 * A sport, a year row under it and a set under that — the shape
 * `findSetYearForSelectorOption` walks. The set is what a commit is about, and
 * its year is the evidence every narrowing here runs on.
 */
async function seedSportWithSet(
  t: T,
  year: string,
): Promise<{ sportId: Id<"selectorOptions">; setId: Id<"selectorOptions"> }> {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Hockey",
      platformData: {},
      children: [],
      lastUpdated: 1,
    });
    const yearId = await ctx.db.insert("selectorOptions", {
      level: "year",
      value: year,
      parentId: sportId,
      platformData: {},
      children: [],
      lastUpdated: 1,
    });
    const setId = await ctx.db.insert("selectorOptions", {
      level: "setName",
      value: `${year} O-Pee-Chee`,
      parentId: yearId,
      platformData: {},
      children: [],
      lastUpdated: 1,
    });
    return { sportId, setId };
  });
}

/** Both Jets rows, in lineage order. */
async function seedBothJets(
  t: T,
  sportId: Id<"selectorOptions">,
): Promise<{ old: Id<"teams">; revived: Id<"teams"> }> {
  return t.run(async (ctx) => {
    const old = await ctx.db.insert("teams", {
      name: "Jets",
      location: "Winnipeg",
      nameNormalized: normalizeTeamName(JETS),
      sportId,
      yearsActive: { from: 1972, to: 1996 },
      lastUpdated: 1,
    });
    const revived = await ctx.db.insert("teams", {
      name: "Jets",
      location: "Winnipeg",
      nameNormalized: normalizeTeamName(JETS),
      sportId,
      yearsActive: { from: 2011 },
      lastUpdated: 1,
    });
    return { old, revived };
  });
}

// ---------------------------------------------------------------------------
// The identity itself
// ---------------------------------------------------------------------------

describe("a sport may hold two teams under one name", () => {
  test("both rows coexist, and the index returns both", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSportWithSet(t, "1985");
    const { old, revived } = await seedBothJets(t, sportId);

    const rows = await t.run(async (ctx) =>
      ctx.db
        .query("teams")
        .withIndex("by_name_normalized_and_sport_id", (q) =>
          q.eq("nameNormalized", normalizeTeamName(JETS)).eq("sportId", sportId),
        )
        .collect(),
    );
    expect(rows.map((r) => r._id).sort()).toEqual([old, revived].sort());
  });

  test("the eras are offered as a choice, oldest first", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSportWithSet(t, "1985");
    const { old, revived } = await seedBothJets(t, sportId);

    const eras = await t
      .withIdentity(SIGNED_IN)
      .query(api.teams.erasByNameAndSport, { name: JETS, sportId });

    expect(eras.map((e) => [e._id, e.label])).toEqual([
      [old, "Winnipeg Jets · 1972–1996"],
      [revived, "Winnipeg Jets · 2011–present"],
    ]);
  });
});

describe("erasByNameAndSport marks a row that only answers to the name (NEO-602)", () => {
  test("an alias holder is viaAlias; a row called the name is not", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSportWithSet(t, "1985");
    const { old } = await seedBothJets(t, sportId);
    // A team that answers to "Oakland Athletics" without being called it.
    const holder = await t.run(async (ctx) => {
      const id = await ctx.db.insert("teams", {
        name: "Athletics",
        nameNormalized: normalizeTeamName("Athletics"),
        sportId,
        yearsActive: { from: 2025 },
        aliases: ["Oakland Athletics"],
        lastUpdated: 1,
      });
      await ctx.db.insert("teamAliases", {
        teamId: id,
        sportId,
        aliasNormalized: normalizeTeamName("Oakland Athletics"),
      });
      return id;
    });

    const asUser = t.withIdentity(SIGNED_IN);
    const viaAlias = await asUser.query(api.teams.erasByNameAndSport, {
      name: "Oakland Athletics",
      sportId,
    });
    expect(viaAlias.map((e) => [e._id, e.viaAlias])).toEqual([[holder, true]]);

    const own = await asUser.query(api.teams.erasByNameAndSport, { name: JETS, sportId });
    expect(own.some((e) => e._id === old)).toBe(true);
    expect(own.every((e) => e.viaAlias === undefined)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Card → team resolution
// ---------------------------------------------------------------------------

describe("a card's team name resolves by the set's year", () => {
  test.each([
    ["1985", "old" as const],
    ["2015", "revived" as const],
  ])("a %s set means the %s Jets", async (year, which) => {
    const t = convexTest(schema, modules);
    const { sportId, setId } = await seedSportWithSet(t, year);
    const jets = await seedBothJets(t, sportId);

    const setYear = await t.query(
      internal.selectorOptions.findSetYearForSelectorOptionQuery,
      { selectorOptionId: setId },
    );
    expect(setYear).toBe(Number(year));

    const resolved = await t.query(internal.teams.findByFullNameInternal, {
      name: JETS,
      sportId,
      setYear: setYear ?? undefined,
    });
    expect(resolved).toBe(jets[which]);
  });

  test("with NO set year, neither wins — the name goes to a human", async () => {
    // The rule the whole design rests on: the year is the evidence, and with no
    // evidence the answer is a person. Returning either row here would be the
    // original defect with extra steps.
    const t = convexTest(schema, modules);
    const { sportId } = await seedSportWithSet(t, "1985");
    await seedBothJets(t, sportId);

    await expect(
      t.query(internal.teams.findByFullNameInternal, { name: JETS, sportId }),
    ).resolves.toBeNull();
  });

  test("a year covered by NEITHER era is also a human's problem", async () => {
    // 2005: the first Jets had folded, the second had not started. Nothing on
    // file is right, and picking the nearest would be a guess.
    const t = convexTest(schema, modules);
    const { sportId } = await seedSportWithSet(t, "2005");
    await seedBothJets(t, sportId);

    await expect(
      t.query(internal.teams.findByFullNameInternal, {
        name: JETS,
        sportId,
        setYear: 2005,
      }),
    ).resolves.toBeNull();
  });

  test("an UNDATED third row keeps every year ambiguous", async () => {
    // Unknown is not absent. A row nobody has dated could be either franchise,
    // so it survives every filter and keeps the answer a question.
    const t = convexTest(schema, modules);
    const { sportId } = await seedSportWithSet(t, "1985");
    await seedBothJets(t, sportId);
    await t.run(async (ctx) =>
      ctx.db.insert("teams", {
        name: "Jets",
        location: "Winnipeg",
        nameNormalized: normalizeTeamName(JETS),
        sportId,
        lastUpdated: 1,
      }),
    );

    await expect(
      t.query(internal.teams.findByFullNameInternal, {
        name: JETS,
        sportId,
        setYear: 1985,
      }),
    ).resolves.toBeNull();
  });

  test("a lone UNDATED row is still the row, whatever the year", async () => {
    // Unknown years cannot contradict anything, so an undated row answers for
    // every set. This is the pre-existing behaviour, and it must not start
    // costing an operator a decision.
    const t = convexTest(schema, modules);
    const { sportId } = await seedSportWithSet(t, "1985");
    const only = await t.run(async (ctx) =>
      ctx.db.insert("teams", {
        name: "Oilers",
        location: "Edmonton",
        nameNormalized: normalizeTeamName("Edmonton Oilers"),
        sportId,
        lastUpdated: 1,
      }),
    );

    for (const setYear of [undefined, 1985, 1800]) {
      await expect(
        t.query(internal.teams.findByFullNameInternal, {
          name: "Edmonton Oilers",
          sportId,
          ...(setYear !== undefined ? { setYear } : {}),
        }),
      ).resolves.toBe(only);
    }
  });

  test("a lone DATED row never answers for a year BEFORE its era began", async () => {
    // NEO-307 retitle: "only the years it covers" stopped being true for card
    // callers, which may now link a lone row for a year AFTER its era (a retro
    // card). What holds in every mode is the future: no card or stint can
    // show a team that did not exist yet.
    /*
     * The subtler half of the rule, and the one with no second row to make the
     * mistake visible.
     *
     * A single row dated 2011- is positive evidence that a 1985 card does NOT
     * mean it. Linking anyway is the same wrong answer the two-Jets case
     * produces, just quieter: the operator sees a card filed under a franchise
     * that did not exist, with nothing anywhere saying so. So the year rules it
     * out exactly as it would rule out one of several rivals — we hold a
     * Winnipeg Jets, it is not this one, and a human decides whether the other
     * era needs creating.
     */
    const t = convexTest(schema, modules);
    const { sportId } = await seedSportWithSet(t, "1985");
    const revived = await t.run(async (ctx) =>
      ctx.db.insert("teams", {
        name: "Jets",
        location: "Winnipeg",
        nameNormalized: normalizeTeamName(JETS),
        sportId,
        yearsActive: { from: 2011 },
        lastUpdated: 1,
      }),
    );

    // Inside its era: the row.
    await expect(
      t.query(internal.teams.findByFullNameInternal, {
        name: JETS,
        sportId,
        setYear: 2015,
      }),
    ).resolves.toBe(revived);

    // Outside it: not an answer.
    await expect(
      t.query(internal.teams.findByFullNameInternal, {
        name: JETS,
        sportId,
        setYear: 1985,
      }),
    ).resolves.toBeNull();

    // …and with no year at all it still answers, because nothing contradicts
    // it. No evidence is not counter-evidence.
    await expect(
      t.query(internal.teams.findByFullNameInternal, { name: JETS, sportId }),
    ).resolves.toBe(revived);
  });
});

// ---------------------------------------------------------------------------
// The picker
// ---------------------------------------------------------------------------

describe("teams.findOrCreate — finding an era, and making one", () => {
  test("an overlapping era is FOUND, not duplicated", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSportWithSet(t, "1985");
    const { old } = await seedBothJets(t, sportId);

    const found = await t.withIdentity(ADMIN).mutation(api.teams.findOrCreate, {
      name: "Jets",
      location: "Winnipeg",
      sportId,
      yearsActive: { from: 1980, to: 1990 },
    });
    expect(found).toBe(old);
    expect(await t.run(async (ctx) => ctx.db.query("teams").collect())).toHaveLength(2);
  });

  test("a new era is refused first, and the refusal NAMES the others", async () => {
    // Creating a second row under an existing name is real and necessary — and
    // it is also exactly what a typo looks like. The refusal is the
    // confirmation prompt.
    const t = convexTest(schema, modules);
    const { sportId } = await seedSportWithSet(t, "1985");
    await t.run(async (ctx) =>
      ctx.db.insert("teams", {
        name: "Jets",
        location: "Winnipeg",
        nameNormalized: normalizeTeamName(JETS),
        sportId,
        yearsActive: { from: 1972, to: 1996 },
        lastUpdated: 1,
      }),
    );

    await expect(
      t.withIdentity(ADMIN).mutation(api.teams.findOrCreate, {
        name: "Jets",
        location: "Winnipeg",
        sportId,
        yearsActive: { from: 2011 },
      }),
    ).rejects.toThrow(/1972–1996/);
    expect(await t.run(async (ctx) => ctx.db.query("teams").collect())).toHaveLength(1);
  });

  test("…a REAL same-name row is TEAM_ERA_EXISTS with its era, never the alias refusal (NEO-602)", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSportWithSet(t, "1985");
    await t.run(async (ctx) =>
      ctx.db.insert("teams", {
        name: "Jets",
        location: "Winnipeg",
        nameNormalized: normalizeTeamName(JETS),
        sportId,
        yearsActive: { from: 1972, to: 1996 },
        lastUpdated: 1,
      }),
    );

    const data = await t
      .withIdentity(ADMIN)
      .mutation(api.teams.findOrCreate, {
        name: "Jets",
        location: "Winnipeg",
        sportId,
        yearsActive: { from: 2011 },
      })
      .then(
        () => null,
        (e: unknown) => (e as { data?: unknown }).data,
      );
    expect(data).toEqual({
      code: "TEAM_ERA_EXISTS",
      eras: [{ id: expect.any(String), years: "1972–1996" }],
    });
  });

  test("…and goes through once the operator confirms the era", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSportWithSet(t, "1985");
    await t.run(async (ctx) =>
      ctx.db.insert("teams", {
        name: "Jets",
        location: "Winnipeg",
        nameNormalized: normalizeTeamName(JETS),
        sportId,
        yearsActive: { from: 1972, to: 1996 },
        lastUpdated: 1,
      }),
    );

    const created = await t.withIdentity(ADMIN).mutation(api.teams.findOrCreate, {
      name: "Jets",
      location: "Winnipeg",
      sportId,
      yearsActive: { from: 2011 },
      newEra: true,
    });

    const rows = await t.run(async (ctx) => ctx.db.query("teams").collect());
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r._id === created)?.yearsActive).toEqual({ from: 2011 });
  });

  test("with no years at all the old find-or-create behaviour is unchanged", async () => {
    // An undated side counts as overlapping, so a caller that knows no years
    // still finds the single row it always did and cannot fork beside it.
    const t = convexTest(schema, modules);
    const { sportId } = await seedSportWithSet(t, "1985");
    const first = await t
      .withIdentity(ADMIN)
      .mutation(api.teams.findOrCreate, { name: "Oilers", location: "Edmonton", sportId });
    const second = await t
      .withIdentity(ADMIN)
      .mutation(api.teams.findOrCreate, { name: "Oilers", location: "Edmonton", sportId });
    expect(second).toBe(first);
  });
});

// ---------------------------------------------------------------------------
// Team Management's save
// ---------------------------------------------------------------------------

describe("saveTeamFields collides only on an overlapping era", () => {
  test("renaming onto a same-name row with a DISJOINT era is allowed", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSportWithSet(t, "1985");
    await t.run(async (ctx) =>
      ctx.db.insert("teams", {
        name: "Jets",
        location: "Winnipeg",
        nameNormalized: normalizeTeamName(JETS),
        sportId,
        yearsActive: { from: 1972, to: 1996 },
        lastUpdated: 1,
      }),
    );
    // The 2011 franchise, still filed under its Atlanta name.
    const thrashers = await t.run(async (ctx) =>
      ctx.db.insert("teams", {
        name: "Thrashers",
        location: "Atlanta",
        nameNormalized: normalizeTeamName("Atlanta Thrashers"),
        sportId,
        yearsActive: { from: 2011 },
        lastUpdated: 1,
      }),
    );

    await t.withIdentity(ADMIN).mutation(api.teams.saveTeamFields, {
      id: thrashers,
      name: "Jets",
      location: "Winnipeg",
    });

    const row = await t.run(async (ctx) => ctx.db.get(thrashers));
    expect(row?.name).toBe("Jets");
    expect(row?.location).toBe("Winnipeg");
  });

  test("renaming onto an OVERLAPPING era is still refused", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSportWithSet(t, "1985");
    const old = await t.run(async (ctx) =>
      ctx.db.insert("teams", {
        name: "Jets",
        location: "Winnipeg",
        nameNormalized: normalizeTeamName(JETS),
        sportId,
        yearsActive: { from: 1972, to: 1996 },
        lastUpdated: 1,
      }),
    );
    const other = await t.run(async (ctx) =>
      ctx.db.insert("teams", {
        name: "Thrashers",
        location: "Atlanta",
        nameNormalized: normalizeTeamName("Atlanta Thrashers"),
        sportId,
        yearsActive: { from: 1990, to: 2000 },
        lastUpdated: 1,
      }),
    );

    await expect(
      t.withIdentity(ADMIN).mutation(api.teams.saveTeamFields, {
        id: other,
        name: "Jets",
        location: "Winnipeg",
      }),
    ).rejects.toThrow(`NAME_TAKEN:${old}`);
  });

  test("WIDENING an era back over its neighbour is refused too", async () => {
    // The gap this closes: without checking the years edit, an operator could
    // separate the two Jets by narrowing one era and then silently re-merge
    // them by widening it again, with no refusal anywhere.
    const t = convexTest(schema, modules);
    const { sportId } = await seedSportWithSet(t, "1985");
    const { old, revived } = await seedBothJets(t, sportId);

    await expect(
      t.withIdentity(ADMIN).mutation(api.teams.saveTeamFields, {
        id: revived,
        yearsActive: { from: 1990 },
      }),
    ).rejects.toThrow(`NAME_TAKEN:${old}`);

    const row = await t.run(async (ctx) => ctx.db.get(revived));
    expect(row?.yearsActive).toEqual({ from: 2011 });
  });

  test("an ordinary years edit that stays clear of the neighbour is fine", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSportWithSet(t, "1985");
    const { revived } = await seedBothJets(t, sportId);

    await t.withIdentity(ADMIN).mutation(api.teams.saveTeamFields, {
      id: revived,
      // NEO-602 (S2): a real year — the writers refuse one past next year.
      yearsActive: { from: 2011, to: 2025 },
    });
    const row = await t.run(async (ctx) => ctx.db.get(revived));
    expect(row?.yearsActive).toEqual({ from: 2011, to: 2025 });
  });
});

// ---------------------------------------------------------------------------
// The "did you mean?" prompt
// ---------------------------------------------------------------------------

describe("teams.nearMatches offers every era, labelled", () => {
  test("both Jets come back, each with its years", async () => {
    // Two identical "Winnipeg Jets" entries in a duplicate-warning list are
    // worse than useless — and they would give the panel two byte-identical
    // accessible names.
    const t = convexTest(schema, modules);
    const { sportId } = await seedSportWithSet(t, "1985");
    await seedBothJets(t, sportId);

    const matches = await t
      .withIdentity(ADMIN)
      .query(api.teams.nearMatches, { name: JETS, sportId });

    const exact = matches.filter((m) => m.confidence === "exact");
    // BOTH rows, where `.first()` used to offer one of them at random.
    expect(exact).toHaveLength(2);
    // `name` stays bare so `rankTeamCandidates` still scores it as exact; the
    // era rides alongside so the panel can build a unique label from it.
    expect(exact.map((m) => m.name)).toEqual(["Winnipeg Jets", "Winnipeg Jets"]);
    expect(exact.map((m) => m.yearsActive).sort((a, b) => a!.from - b!.from)).toEqual([
      { from: 1972, to: 1996 },
      { from: 2011 },
    ]);
  });

  test("a caller that lists more than five rows can ask for all of them (the review step's count matches its list)", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSportWithSet(t, "1985");
    await t.run(async (ctx) => {
      for (let era = 0; era < 7; era += 1) {
        await ctx.db.insert("teams", {
          name: "Jets",
          location: "Winnipeg",
          nameNormalized: normalizeTeamName(JETS),
          sportId,
          yearsActive: { from: 1900 + era * 10, to: 1905 + era * 10 },
          lastUpdated: 1,
        });
      }
    });
    const asAdmin = t.withIdentity(ADMIN);

    // The default is five; asking for seven returns all seven.
    expect(await asAdmin.query(api.teams.nearMatches, { name: JETS, sportId })).toHaveLength(5);
    expect(
      await asAdmin.query(api.teams.nearMatches, { name: JETS, sportId, limit: 7 }),
    ).toHaveLength(7);
  });
});

// ---------------------------------------------------------------------------
// End to end: the operator creates the second era, and a 1985 card finds it
// ---------------------------------------------------------------------------


// ---------------------------------------------------------------------------
// The gaps the review named
// ---------------------------------------------------------------------------

describe("findOrCreate refuses a mess rather than adding to it", () => {
  test("two OVERLAPPING same-name rows: refused, with their eras named", async () => {
    // Two rows sharing a name and an era means the data is already wrong. The
    // picker cannot rule between them and must not mint a third; the operator
    // is sent to the one screen that can sort it out.
    const t = convexTest(schema, modules);
    const { sportId } = await seedSportWithSet(t, "1985");
    for (const yearsActive of [{ from: 1972, to: 1996 }, { from: 1990 }]) {
      await t.run(async (ctx) =>
        ctx.db.insert("teams", {
          name: "Jets",
          location: "Winnipeg",
          nameNormalized: normalizeTeamName(JETS),
          sportId,
          yearsActive,
          lastUpdated: 1,
        }),
      );
    }

    await expect(
      t.withIdentity(ADMIN).mutation(api.teams.findOrCreate, {
        name: "Jets",
        location: "Winnipeg",
        sportId,
        yearsActive: { from: 1993, to: 1995 },
      }),
    ).rejects.toThrow(/Team Management/);
    expect(await t.run(async (ctx) => ctx.db.query("teams").collect())).toHaveLength(2);
  });

  test("newEra with NO years beside an undated row returns the existing row", async () => {
    /*
     * `newEra` is a confirmation, not an override.
     *
     * With no years the incoming team overlaps everything — an undated side is
     * unknown, and unknown cannot be ruled out — so the collision check finds
     * the existing row and returns it BEFORE `newEra` is ever consulted. That
     * ordering is deliberate: creating a second era requires saying when it
     * played, which is the right bar for a decision that permanently splits a
     * name, and it stops `newEra: true` becoming a way to mint duplicates that
     * nothing can later tell apart.
     */
    const t = convexTest(schema, modules);
    const { sportId } = await seedSportWithSet(t, "1985");
    const undated = await t.run(async (ctx) =>
      ctx.db.insert("teams", {
        name: "Jets",
        location: "Winnipeg",
        nameNormalized: normalizeTeamName(JETS),
        sportId,
        lastUpdated: 1,
      }),
    );

    const found = await t.withIdentity(ADMIN).mutation(api.teams.findOrCreate, {
      name: "Jets",
      location: "Winnipeg",
      sportId,
      newEra: true,
    });
    expect(found).toBe(undated);
    expect(await t.run(async (ctx) => ctx.db.query("teams").collect())).toHaveLength(1);
  });
});

describe("saveTeamFields — clearing an era", () => {
  test("clearing years beside a DATED same-name row is refused", async () => {
    // Clearing makes the row undated, and an undated row overlaps everything —
    // so it collides with the sibling era it was separated from. Refusing is
    // the same rule as widening, reached from the other direction: an operator
    // must not be able to re-merge two franchises by emptying a box.
    const t = convexTest(schema, modules);
    const { sportId } = await seedSportWithSet(t, "1985");
    const { old, revived } = await seedBothJets(t, sportId);

    await expect(
      t.withIdentity(ADMIN).mutation(api.teams.saveTeamFields, {
        id: revived,
        yearsActive: null,
      }),
    ).rejects.toThrow(`NAME_TAKEN:${old}`);
    expect(
      await t.run(async (ctx) => (await ctx.db.get(revived))?.yearsActive),
    ).toEqual({ from: 2011 });
  });

  test("clearing years on a row with NO same-name sibling is fine", async () => {
    // The permission this keeps: an era is optional, and a lone row may lose
    // one without ceremony.
    const t = convexTest(schema, modules);
    const { sportId } = await seedSportWithSet(t, "1985");
    const lone = await t.run(async (ctx) =>
      ctx.db.insert("teams", {
        name: "Oilers",
        location: "Edmonton",
        nameNormalized: normalizeTeamName("Edmonton Oilers"),
        sportId,
        yearsActive: { from: 1972 },
        lastUpdated: 1,
      }),
    );

    await t
      .withIdentity(ADMIN)
      .mutation(api.teams.saveTeamFields, { id: lone, yearsActive: null });
    // `t.run`'s return crosses the Convex value boundary, where an absent
    // optional arrives as `null` rather than `undefined`.
    expect(
      await t.run(async (ctx) => (await ctx.db.get(lone))?.yearsActive ?? null),
    ).toBeNull();
  });
});

describe("the card-linking paths narrow by the set's year", () => {
  /**
   * `backfillTeamToOnCardIds` and `applyBscTeamResolution` both turn a team
   * STRING on a card into a team id. Both used `.first()`; both now ask about
   * the card's own set year, and both treat "several eras, none decisive" the
   * same way they already treated "no such team" — the string is kept, nothing
   * is linked, and an operator decides.
   */
  const seedCard = async (
    t: T,
    setId: Id<"selectorOptions">,
    team: string,
  ): Promise<Id<"cardChecklist">> =>
    t.run(async (ctx) =>
      insertTestCard(ctx, {
        selectorOptionId: setId,
        cardNumber: "1",
        cardName: "Dale Hawerchuk",
        // The legacy free-text field the backfill reads. `as never` bypasses
        // the schema validator, exactly as `teamBackfill.test.ts` does — only
        // pre-NEO-26 rows carry it, which is the point of a backfill.
        team,
        platformData: {},
        sortOrder: 1,
        lastUpdated: 1,
      } as never),
    );

  test("the backfill links a 1985 card to the 1985 era", async () => {
    const t = convexTest(schema, modules);
    const { sportId, setId } = await seedSportWithSet(t, "1985");
    const { old } = await seedBothJets(t, sportId);
    const cardId = await seedCard(t, setId, JETS);

    await t.mutation(internal.cardChecklist.backfillTeamToOnCardIds, {
      batchSize: 10,
    });

    const card = await t.run(async (ctx) => ctx.db.get(cardId));
    expect(card?.teamOnCardIds).toEqual([old]);
  });

  test("NEO-307: the backfill links a 2015 retro card to the lone 1972–1996 row", async () => {
    // A card can show a team's past: with only the original Jets held, a 2015
    // "Winnipeg Jets" card is a retro card of that row.
    const t = convexTest(schema, modules);
    const { sportId, setId } = await seedSportWithSet(t, "2015");
    const original = await t.run(async (ctx) =>
      ctx.db.insert("teams", {
        name: "Jets",
        location: "Winnipeg",
        nameNormalized: normalizeTeamName(JETS),
        sportId,
        yearsActive: { from: 1972, to: 1996 },
        lastUpdated: 1,
      }),
    );
    const cardId = await seedCard(t, setId, JETS);

    await t.mutation(internal.cardChecklist.backfillTeamToOnCardIds, {
      batchSize: 10,
    });

    const card = await t.run(async (ctx) => ctx.db.get(cardId));
    expect(card?.teamOnCardIds).toEqual([original]);
  });

  test("NEO-307: BSC's team string links a 2015 retro card to the lone 1972–1996 row", async () => {
    const t = convexTest(schema, modules);
    const { sportId, setId } = await seedSportWithSet(t, "2015");
    const original = await t.run(async (ctx) =>
      ctx.db.insert("teams", {
        name: "Jets",
        location: "Winnipeg",
        nameNormalized: normalizeTeamName(JETS),
        sportId,
        yearsActive: { from: 1972, to: 1996 },
        lastUpdated: 1,
      }),
    );
    const cardId = await t.run(async (ctx) =>
      insertTestCard(ctx, {
        selectorOptionId: setId,
        cardNumber: "1",
        cardName: "Dale Hawerchuk",
        platformData: {},
        sortOrder: 1,
        lastUpdated: 1,
      }),
    );

    const result = await t.mutation(internal.cardChecklist.applyBscTeamResolution, {
      cardChecklistId: cardId,
      rawTeamName: JETS,
      teamNames: [JETS],
    });

    expect(result).toEqual({ applied: true, unmatched: false });
    const card = await t.run(async (ctx) => ctx.db.get(cardId));
    expect(card?.teamOnCardIds).toEqual([original]);
  });

  test("…and leaves the string alone when the year cannot separate the eras", async () => {
    // No year row above this set, so there is no evidence — and the answer to
    // no evidence is a human, not the first row an index returned.
    const t = convexTest(schema, modules);
    const sportId = await t.run(async (ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Hockey",
        platformData: {},
        children: [],
        lastUpdated: 1,
      }),
    );
    const setId = await t.run(async (ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "setName",
        value: "O-Pee-Chee",
        parentId: sportId,
        platformData: {},
        children: [],
        lastUpdated: 1,
      }),
    );
    await seedBothJets(t, sportId);
    const cardId = await seedCard(t, setId, JETS);

    await t.mutation(internal.cardChecklist.backfillTeamToOnCardIds, {
      batchSize: 10,
    });

    const card = await t.run(async (ctx) => ctx.db.get(cardId));
    expect(card?.teamOnCardIds ?? null).toBeNull();
    // The evidence an operator needs is kept — clearing it would destroy the
    // only record of what the marketplace claimed.
    expect(card?.team).toBe(JETS);
  });
  describe("NEO-602: the backfill reads the card's own players when a name fits several eras", () => {
    const NAME = "Oakland Athletics";

    async function seedAthletics(t: T) {
      const { sportId, setId } = await seedSportWithSet(t, "2025");
      const { oakland, athletics } = await t.run(async (ctx) => {
        const oaklandId = await ctx.db.insert("teams", {
          location: "Oakland",
          name: "Athletics",
          nameNormalized: normalizeTeamName(NAME),
          sportId,
          yearsActive: { from: 1968, to: 2024 },
          lastUpdated: 1,
        });
        const athleticsId = await ctx.db.insert("teams", {
          name: "Athletics",
          nameNormalized: normalizeTeamName("Athletics"),
          sportId,
          yearsActive: { from: 2025 },
          aliases: [NAME],
          lastUpdated: 1,
        });
        await ctx.db.insert("teamAliases", {
          teamId: athleticsId,
          sportId,
          aliasNormalized: normalizeTeamName(NAME),
        });
        return { oakland: oaklandId, athletics: athleticsId };
      });
      return { sportId, setId, oakland, athletics };
    }

    const cardFor = (t: T, setId: Id<"selectorOptions">, playerIds: Array<Id<"players">>) =>
      t.run(async (ctx) =>
        insertTestCard(ctx, {
          selectorOptionId: setId,
          cardNumber: "1",
          cardName: "Card",
          team: NAME,
          platformData: {},
          sortOrder: 1,
          lastUpdated: 1,
          ...(playerIds.length > 0 ? { playerIds } : {}),
        } as never),
      );

    test("a Rickey Henderson card links Oakland", async () => {
      const t = convexTest(schema, modules);
      const w = await seedAthletics(t);
      const rickey = await t.run((ctx) =>
        ctx.db.insert("players", {
          name: "Rickey Henderson",
          nameNormalized: "henderson rickey",
          sportId: w.sportId,
          teamYears: [{ teamId: w.oakland, fromYear: 1979, toYear: 1984 }],
          lastUpdated: 1,
        }),
      );
      const cardId = await cardFor(t, w.setId, [rickey]);

      await t.mutation(internal.cardChecklist.backfillTeamToOnCardIds, { batchSize: 10 });

      expect((await t.run((ctx) => ctx.db.get(cardId)))?.teamOnCardIds).toEqual([w.oakland]);
    });

    test("a card with no players is left unmigrated, string kept: the alias-only year pick is not trusted", async () => {
      const t = convexTest(schema, modules);
      const w = await seedAthletics(t);
      const cardId = await cardFor(t, w.setId, []);

      const result = await t.mutation(internal.cardChecklist.backfillTeamToOnCardIds, {
        batchSize: 10,
      });

      expect(result.unmatched).toBe(1);
      const card = await t.run((ctx) => ctx.db.get(cardId));
      expect(card?.teamOnCardIds ?? null).toBeNull();
      expect((card as { team?: string } | null)?.team).toBe(NAME);
    });
  });
});

// ---------------------------------------------------------------------------
// NEO-991 — one name, two leagues
// ---------------------------------------------------------------------------

/**
 * A soccer set in one league (or none), and "Arsenal" in the men's and the
 * women's league, neither with years.
 */
async function seedTwoArsenals(t: T, setLeague: "men" | "women" | "none" = "women") {
  return t.run(async (ctx) => {
    const row = (
      level: "sport" | "year" | "setName" | "variantType",
      value: string,
      parentId?: Id<"selectorOptions">,
      extra: Record<string, unknown> = {},
    ) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        ...(parentId ? { parentId } : {}),
        platformData: {},
        children: [],
        lastUpdated: 1,
        ...extra,
      });
    const sportId = await row("sport", "Soccer");
    const league = (name: string) =>
      ctx.db.insert("leagues", {
        name,
        nameNormalized: name.toLowerCase(),
        sportId,
        level: "major",
        lastUpdated: 1,
      });
    const menLeague = await league("Premier League");
    const womenLeague = await league("Womens Super League");
    const year = await row("year", "2026", sportId);
    const setId = await row(
      "setName",
      "Chrome",
      year,
      setLeague === "none" ? {} : { leagueIds: [setLeague === "men" ? menLeague : womenLeague] },
    );
    const leaf = await row("variantType", "Base", setId);
    const club = (leagueId: Id<"leagues">) =>
      ctx.db.insert("teams", {
        name: "Arsenal",
        nameNormalized: normalizeTeamName("Arsenal"),
        sportId,
        leagueId,
        lastUpdated: 1,
      });
    const men = await club(menLeague);
    const women = await club(womenLeague);
    return { sportId, setId, leaf, men, women, menLeague, womenLeague };
  });
}
type TwoArsenals = Awaited<ReturnType<typeof seedTwoArsenals>>;

const teamDoc = (t: T, id: Id<"teams">) => t.run((ctx) => ctx.db.get(id));

describe("NEO-991: saveTeamFields lets two leagues hold one name", () => {
  const save = (t: T, args: Record<string, unknown> & { id: Id<"teams"> }) =>
    t.withIdentity(ADMIN).mutation(api.teams.saveTeamFields, args);

  test.each([
    ["location", { location: "London" }],
    ["years", { yearsActive: { from: 1987 } }],
    ["name", { name: "Arsenal" }],
  ])("a %s edit saves with a twin in another league", async (_what, edit) => {
    const t = convexTest(schema, modules);
    const w = await seedTwoArsenals(t);

    await save(t, { id: w.women, ...edit });

    expect(await teamDoc(t, w.women)).toMatchObject(edit);
  });

  test("renaming a club onto a name held only in another league saves", async () => {
    const t = convexTest(schema, modules);
    const w = await seedTwoArsenals(t);
    await t.run((ctx) =>
      ctx.db.patch(w.women, { name: "Arsenal Ladies", nameNormalized: normalizeTeamName("Arsenal Ladies") }),
    );

    await save(t, { id: w.women, name: "Arsenal" });

    expect((await teamDoc(t, w.women))?.name).toBe("Arsenal");
  });

  test.each([
    ["location", { location: "London" }],
    ["years", { yearsActive: { from: 1987 } }],
  ])("a %s edit is refused when the twin is in the same league", async (_what, edit) => {
    const t = convexTest(schema, modules);
    const w = await seedTwoArsenals(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(w.women, { leagueId: w.menLeague });
      // A location that matches the edit, so both rows carry the same name after it.
      if ("location" in edit) {
        await ctx.db.patch(w.men, { location: "London", nameNormalized: normalizeTeamName("London Arsenal") });
      }
    });

    await expect(save(t, { id: w.women, ...edit })).rejects.toThrow(`NAME_TAKEN:${w.men}`);
  });

  test("moving a club into its twin's league is refused and nothing moves", async () => {
    const t = convexTest(schema, modules);
    const w = await seedTwoArsenals(t);

    await expect(save(t, { id: w.women, leagueId: w.menLeague })).rejects.toThrow(`NAME_TAKEN:${w.men}`);
    expect((await teamDoc(t, w.women))?.leagueId).toBe(w.womenLeague);
  });

  test("clearing the league of a club with a twin is refused and the league stays", async () => {
    const t = convexTest(schema, modules);
    const w = await seedTwoArsenals(t);

    await expect(save(t, { id: w.women, leagueId: null })).rejects.toThrow(`NAME_TAKEN:${w.men}`);
    expect((await teamDoc(t, w.women))?.leagueId).toBe(w.womenLeague);
  });

  test.each(["men", "women"] as const)(
    "an edit is refused while the %s's twin has no league",
    async (unleagued) => {
      const t = convexTest(schema, modules);
      const w = await seedTwoArsenals(t);
      await t.run((ctx) => ctx.db.patch(w[unleagued], { leagueId: undefined }));

      await expect(save(t, { id: w.women, yearsActive: { from: 1987 } })).rejects.toThrow(/NAME_TAKEN/);
    },
  );

  test("a league move away from every twin saves and leaves the name alone", async () => {
    const t = convexTest(schema, modules);
    const w = await seedTwoArsenals(t);
    const other = await t.run((ctx) =>
      ctx.db.insert("leagues", {
        name: "Second Division",
        nameNormalized: "division second",
        sportId: w.sportId,
        level: "minor",
        lastUpdated: 1,
      }),
    );

    await save(t, { id: w.women, leagueId: other });

    expect(await teamDoc(t, w.women)).toMatchObject({ name: "Arsenal", leagueId: other });
  });
});

describe("NEO-991: teams.findOrCreate with a twin in another league", () => {
  const findOrCreate = (t: T, args: Record<string, unknown> & { name: string; sportId: Id<"selectorOptions"> }) =>
    t.withIdentity(ADMIN).mutation(api.teams.findOrCreate, args);
  const count = (t: T) => t.run(async (ctx) => (await ctx.db.query("teams").collect()).length);

  test.each(["men", "women"] as const)("the %s's league picked returns that league's row", async (gender) => {
    const t = convexTest(schema, modules);
    const w = await seedTwoArsenals(t);

    const id = await findOrCreate(t, {
      name: "Arsenal",
      sportId: w.sportId,
      leagueId: gender === "men" ? w.menLeague : w.womenLeague,
    });

    expect(id).toBe(w[gender]);
    expect(await count(t)).toBe(2);
  });

  test("a league picked by name returns that league's row", async () => {
    const t = convexTest(schema, modules);
    const w = await seedTwoArsenals(t);

    const id = await findOrCreate(t, { name: "Arsenal", sportId: w.sportId, leagueName: "Womens Super League" });

    expect(id).toBe(w.women);
  });

  test("it asks, naming the other league, before creating beside that league's club", async () => {
    const t = convexTest(schema, modules);
    const w = await seedTwoArsenals(t);
    await t.run((ctx) => ctx.db.delete(w.women));
    const args = { name: "Arsenal", sportId: w.sportId, leagueId: w.womenLeague };

    await expect(findOrCreate(t, args)).rejects.toMatchObject({
      data: { code: "TEAM_ERA_EXISTS", eras: [{ id: w.men, league: "Premier League" }] },
    });
    expect(await count(t)).toBe(1);

    const created = await findOrCreate(t, { ...args, newEra: true });
    expect(created).not.toBe(w.men);
    expect((await teamDoc(t, created as Id<"teams">))?.leagueId).toBe(w.womenLeague);
  });

  test("no league picked, one row: it is returned as before", async () => {
    const t = convexTest(schema, modules);
    const w = await seedTwoArsenals(t);
    await t.run((ctx) => ctx.db.delete(w.women));

    expect(await findOrCreate(t, { name: "Arsenal", sportId: w.sportId })).toBe(w.men);
  });

  test("no league picked, two rows: it refuses rather than choose, whatever league a lookup suggests", async () => {
    const t = convexTest(schema, modules);
    const w = await seedTwoArsenals(t);

    for (const extra of [{}, { leagueId: null }, { enrichment: { league: "Womens Super League" } }]) {
      await expect(findOrCreate(t, { name: "Arsenal", sportId: w.sportId, ...extra })).rejects.toThrow(
        /already names 2 teams/,
      );
    }
    expect(await count(t)).toBe(2);
  });
});

describe("NEO-991: the card-linking paths take the set's league", () => {
  const seedCard = (t: T, leaf: Id<"selectorOptions">) =>
    t.run((ctx) =>
      insertTestCard(ctx, {
        selectorOptionId: leaf,
        cardNumber: "1",
        cardName: "Card",
        team: "Arsenal",
        platformData: {},
        sortOrder: 1,
        lastUpdated: 1,
      } as never),
    );
  const backfill = (t: T) => t.mutation(internal.cardChecklist.backfillTeamToOnCardIds, { batchSize: 10 });

  test.each(["men", "women"] as const)("the backfill links a %s's set card to that league's club", async (gender) => {
    const t = convexTest(schema, modules);
    const w = await seedTwoArsenals(t, gender);
    const cardId = await seedCard(t, w.leaf);

    await backfill(t);

    expect((await t.run((ctx) => ctx.db.get(cardId)))?.teamOnCardIds).toEqual([w[gender]]);
  });

  test("the backfill leaves a card on a set with no league unlinked, its string kept", async () => {
    const t = convexTest(schema, modules);
    const w = await seedTwoArsenals(t, "none");
    const cardId = await seedCard(t, w.leaf);

    await backfill(t);

    const card = (await t.run((ctx) => ctx.db.get(cardId))) as { teamOnCardIds?: unknown; team?: string } | null;
    expect(card?.teamOnCardIds ?? null).toBeNull();
    expect(card?.team).toBe("Arsenal");
  });

  /** 17 cards, one past what the players' stints are read for. */
  const commitSeventeen = async (t: T, w: TwoArsenals, printed: string) => {
    await t.withIdentity(ADMIN).action(api.selectorOptions.commitCardChecklist, {
      selectorOptionId: w.leaf,
      sportId: w.sportId,
      cards: Array.from({ length: 17 }, (_, i) => ({
        cardNumber: String(i + 1),
        cardName: `Card ${i + 1}`,
        teams: [printed],
        players: [],
        attributes: [],
        isRookie: false,
        isRelic: false,
        platformData: {},
      })) as never,
    });
    return t.run((ctx) =>
      ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", w.leaf))
        .collect(),
    );
  };

  test("a commit of 17 cards links every one to the set's league's club", async () => {
    const t = convexTest(schema, modules);
    const w = await seedTwoArsenals(t);

    const cards = await commitSeventeen(t, w, "Arsenal");

    expect(cards).toHaveLength(17);
    expect(cards.every((c) => c.teamOnCardIds?.length === 1 && c.teamOnCardIds[0] === w.women)).toBe(true);
  });

  test("a commit on a set with no league leaves the name waiting on every card", async () => {
    const t = convexTest(schema, modules);
    const w = await seedTwoArsenals(t, "none");

    const cards = await commitSeventeen(t, w, "Arsenal");

    expect(cards).toHaveLength(17);
    expect(cards.every((c) => !c.teamOnCardIds?.length && c.pendingTeamNames?.[0] === "Arsenal")).toBe(true);
  });

  test.each(["men", "women"] as const)(
    "a commit links a short name both clubs answer to, to the %s's set's club",
    async (gender) => {
      const t = convexTest(schema, modules);
      const w = await seedTwoArsenals(t, gender);
      await t.run(async (ctx) => {
        for (const teamId of [w.men, w.women]) {
          await ctx.db.patch(teamId, { aliases: ["Gunners"] });
          await ctx.db.insert("teamAliases", {
            teamId,
            sportId: w.sportId,
            aliasNormalized: normalizeTeamName("Gunners"),
          });
        }
      });

      const cards = await commitSeventeen(t, w, "Gunners");

      expect(cards.every((c) => c.teamOnCardIds?.[0] === w[gender])).toBe(true);
    },
  );

  test("a parallel build's new card takes the set's league's club", async () => {
    const t = convexTest(schema, modules);
    const w = await seedTwoArsenals(t);
    const { insert, parallel } = await t.run(async (ctx) => {
      const node = (level: "insert" | "parallel", value: string, parentId: Id<"selectorOptions">) =>
        ctx.db.insert("selectorOptions", {
          level,
          value,
          parentId,
          platformData: {},
          children: [],
          lastUpdated: 1,
        });
      const insertId = await node("insert", "Aces", w.leaf);
      return { insert: insertId, parallel: await node("parallel", "Aces Gold", insertId) };
    });

    const out = await t.mutation(internal.parallelChecklistBuild.insertNewParallelCardsPage, {
      parallelId: parallel,
      sourceId: insert,
      copies: [],
      born: [{ cardNumber: "7", cardName: "Card 7", players: [], teams: ["Arsenal"] }],
      remap: [],
    });

    expect(out.bornLabels).toEqual(["#7 Card 7"]);
    const [card] = await t.run((ctx) =>
      ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", parallel))
        .collect(),
    );
    expect(card.teamOnCardIds).toEqual([w.women]);
    expect(card.pendingTeamNames ?? []).toEqual([]);
  });
});
