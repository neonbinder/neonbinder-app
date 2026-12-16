/**
 * NEO-848 — `splitPlayer`, the armed repair that takes named CFBD ids (with
 * their stints and aliases) off one player and gives them to new players.
 * Every refusal is pinned to leave the database exactly as it was, and a dry
 * run writes nothing. Names, ids and teams are invented.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { addPlayer, addTeam, printCard, seedTidyWorld } from "../lib/testing/tidy-world";
import { linkPlayerSourceId } from "./lib/playerSourceIds";
import { syncPlayerAliases } from "./players";
import { generateListingDescription } from "./features/generateListing";
import { listingInputsForStoredCard } from "./storedCardTitle";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

beforeEach(() => {
  vi.stubEnv("ALLOW_BULK_LOAD", "true");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const A = "9101001";
const B = "9101002";
const C = "9101003";
const D = "9101004";

async function world(opts: { nfl?: boolean; twinFirst?: boolean; facts?: boolean; coach?: boolean } = {}) {
  const t = convexTest(schema, modules);
  const w = await t.run(async (ctx) => {
    const base = await seedTidyWorld(ctx, { sportValue: "Football" });
    const plinth = await addTeam(ctx, base, "Northern", "Plinth");
    const mesa = await addTeam(ctx, base, "Pemberly", "Mesa");
    const atl = await addTeam(ctx, base, "Fixture", "Falcons");
    const hockey = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Hockey",
      platformData: {},
      children: [],
      lastUpdated: 1,
    });
    const rink = await addTeam(ctx, { sport: hockey }, "Ice", "Rink");
    // A same-name player created BEFORE the original, so a name-taken lookup finds him first.
    if (opts.twinFirst) await addPlayer(ctx, base, "Alder Vance", [], { birthYear: 1990 });
    const stints = opts.nfl
      ? [
          { teamId: plinth, fromYear: 2018, toYear: 2021 },
          { teamId: atl, fromYear: 2024, toYear: 2025 },
        ]
      : [
          { teamId: plinth, fromYear: 2021, toYear: 2023 },
          { teamId: mesa, fromYear: 2024, toYear: 2025 },
          { teamId: mesa, fromYear: 2026, toYear: 2026, role: "manager" as const },
          // NEO-858: a coach stint rides with the manager stint on the original.
          ...(opts.coach ? [{ teamId: atl, fromYear: 2027, toYear: 2027, role: "coach" as const }] : []),
        ];
    const player = await addPlayer(ctx, base, "Alder Vance", stints, {
      aliases: ["A. Vance", "Vance Jr"],
      ...(opts.nfl
        ? {
            birthDate: "1999-03-14",
            birthYear: 1999,
            // Facts a pro move cannot split; set only when a test asks.
            ...(opts.facts ? { isHallOfFame: false, country: "Fixtureland" } : {}),
          }
        : {}),
    });
    await syncPlayerAliases(ctx, { playerId: player, aliases: ["A. Vance", "Vance Jr"] });
    for (const id of opts.nfl ? [A, B] : [A, B, C, D]) {
      await linkPlayerSourceId(ctx, player, "cfbdAthleteId", id);
    }
    if (opts.nfl) {
      await linkPlayerSourceId(ctx, player, "gsisId", "00-0099001");
      await linkPlayerSourceId(ctx, player, "espnAthleteId", A);
    }
    return { ...base, plinth, mesa, atl, rink, hockey, player };
  });
  return { t, ...w };
}
type World = Awaited<ReturnType<typeof world>>;

/** The default plan: B and its 2022-2023 years go to a new man of the same name. */
function plan(w: World, over: Record<string, unknown> = {}) {
  return {
    confirm: "BULK_LOAD" as const,
    apply: true,
    playerId: w.player,
    expect: {
      name: "Alder Vance",
      cfbdIds: [A, B, C, D],
      teamYears: [
        { teamId: w.plinth, fromYear: 2021, toYear: 2023 },
        { teamId: w.mesa, fromYear: 2024, toYear: 2025 },
        { teamId: w.mesa, fromYear: 2026, toYear: 2026, role: "manager" },
      ],
      aliases: ["Vance Jr", "A. Vance"],
    },
    keep: {
      name: "Alder Vance",
      aliases: ["A. Vance"],
      teamYears: [
        { teamId: w.plinth, fromYear: 2021, toYear: 2022 },
        { teamId: w.mesa, fromYear: 2024, toYear: 2025 },
        { teamId: w.mesa, fromYear: 2026, toYear: 2026, role: "manager" },
      ],
    },
    people: [
      {
        name: "Alder Vance",
        aliases: ["Vance Jr"],
        cfbdIds: [B],
        teamYears: [{ teamId: w.plinth, fromYear: 2022, toYear: 2023 }],
      },
    ],
    ...over,
  };
}
const run = (w: World, over: Record<string, unknown> = {}) =>
  w.t.mutation(internal.playerSplit.splitPlayer, plan(w, over) as never);

/** Every table a split could touch, whole. */
const snapshot = (w: World) =>
  w.t.run(async (ctx) => ({
    players: await ctx.db.query("players").collect(),
    playerAliases: await ctx.db.query("playerAliases").collect(),
    playerSports: await ctx.db.query("playerSports").collect(),
    playerSourceIds: await ctx.db.query("playerSourceIds").collect(),
    cards: await ctx.db.query("cardChecklist").collect(),
    cardPlayerLinks: await ctx.db.query("cardPlayerLinks").collect(),
    cardSecondaryPlayerLinks: await ctx.db.query("cardSecondaryPlayerLinks").collect(),
    suggestions: await ctx.db.query("mlbSyncSuggestions").collect(),
  }));

const idsOf = (w: World, playerId: Id<"players">) =>
  w.t.run(async (ctx) =>
    (
      await ctx.db
        .query("playerSourceIds")
        .withIndex("by_player_and_slot", (q) => q.eq("playerId", playerId))
        .collect()
    )
      .map((r) => `${r.slot}:${r.value}`)
      .sort(),
  );
const playerSportKeys = (w: World, playerId: Id<"players">) =>
  w.t.run(async (ctx) =>
    (
      await ctx.db
        .query("playerSports")
        .withIndex("by_player_id", (q) => q.eq("playerId", playerId))
        .collect()
    )
      .map((r) => r.nameNormalized)
      .sort(),
  );
const get = (w: World, id: Id<"players">) => w.t.run(async (ctx) => ctx.db.get(id));
const aliasKeys = (w: World, playerId: Id<"players">) =>
  w.t.run(async (ctx) =>
    (
      await ctx.db
        .query("playerAliases")
        .withIndex("by_player_id", (q) => q.eq("playerId", playerId))
        .collect()
    )
      .map((r) => r.aliasNormalized)
      .sort(),
  );

describe("splitPlayer: two people at one school", () => {
  test("an overlapping season goes to both; the new man is a new row of the same name with his own id, alias and stints", async () => {
    const w = await world();
    const out = await run(w);
    expect(out.status).toBe("applied");
    expect(out.reasons).toEqual([]);
    const newId = out.people[0].playerId as Id<"players">;
    expect(newId).toBeDefined();
    expect(newId).not.toBe(w.player);

    const original = (await get(w, w.player)) as Doc<"players">;
    const born = (await get(w, newId)) as Doc<"players">;
    // Two rows, one name key.
    expect(original.nameNormalized).toBe(born.nameNormalized);
    expect(born.name).toBe("Alder Vance");
    expect(born.sportId).toBe(original.sportId);

    expect(await idsOf(w, w.player)).toEqual([`cfbdAthleteId:${A}`, `cfbdAthleteId:${C}`, `cfbdAthleteId:${D}`]);
    expect(await idsOf(w, newId)).toEqual([`cfbdAthleteId:${B}`]);
    expect(original.aliases).toEqual(["A. Vance"]);
    expect(born.aliases).toEqual(["Vance Jr"]);
    expect(await aliasKeys(w, w.player)).toEqual(["a vance"]);
    expect(await aliasKeys(w, newId)).toEqual(["jr vance"]);
    expect(original.teamYears).toEqual([
      { teamId: w.plinth, fromYear: 2021, toYear: 2022 },
      { teamId: w.mesa, fromYear: 2024, toYear: 2025 },
      { teamId: w.mesa, fromYear: 2026, toYear: 2026, role: "manager" },
    ]);
    expect(born.teamYears).toEqual([{ teamId: w.plinth, fromYear: 2022, toYear: 2023 }]);

    // The return reads the same as the rows.
    expect(out.original?.before.cfbdAthleteIds).toEqual([A, B, C, D]);
    expect(out.original?.after?.cfbdAthleteIds).toEqual([A, C, D]);
    expect(out.people[0]).toMatchObject({ name: "Alder Vance", cfbdAthleteIds: [B], aliases: ["Vance Jr"] });
  });

  test("a coach stint stays on the original through a split (NEO-858)", async () => {
    const w = await world({ coach: true });
    const coach = { teamId: w.atl, fromYear: 2027, toYear: 2027, role: "coach" as const };
    const base = plan(w);
    const withCoach = {
      expect: { ...base.expect, teamYears: [...base.expect.teamYears, coach] },
      keep: { ...base.keep, teamYears: [...base.keep.teamYears, coach] },
    };
    const out = await run(w, withCoach);
    expect(out.status).toBe("applied");
    expect(((await get(w, w.player)) as Doc<"players">).teamYears).toContainEqual(coach);

    // A plan that moves it off the original is refused, as for a manager stint.
    const w2 = await world({ coach: true });
    const base2 = plan(w2);
    const refused = await run(w2, {
      expect: { ...base2.expect, teamYears: [...base2.expect.teamYears, { ...coach, teamId: w2.atl }] },
      keep: base2.keep,
    });
    expect(refused.status).toBe("refused");
    expect(refused.reasons.join(" | ")).toMatch(/manager and coach stints must stay/);
  });

  test("the original is renamed through the rename path when the plan renames him", async () => {
    const w = await world();
    await w.t.run(async (ctx) => {
      await ctx.db.insert("playerSports", { playerId: w.player, sportId: w.hockey, nameNormalized: "alder vance" });
    });
    const out = await run(w, {
      keep: { ...plan(w).keep, name: "Alder J. Vance", aliases: ["A. Vance", "Alder Vance"] },
    });
    expect(out.status).toBe("applied");
    const original = (await get(w, w.player)) as Doc<"players">;
    expect(original.name).toBe("Alder J. Vance");
    expect(original.nameNormalized).toBe("alder j vance");
    expect(await playerSportKeys(w, w.player)).toEqual(["alder j vance"]);
    expect(original.aliases).toEqual(["A. Vance", "Alder Vance"]);
    // One alias row per sport the player is indexed under (home + the hockey row).
    expect(await aliasKeys(w, w.player)).toEqual(["a vance", "a vance", "alder vance", "alder vance"]);
  });
});

describe("splitPlayer: renaming the original", () => {
  test.each([
    ["an empty name", ""],
    ["a whitespace name", "   \t "],
  ])("%s is refused and nothing changes", async (_label, name) => {
    const w = await world();
    const before = await snapshot(w);
    const out = await run(w, { keep: { ...plan(w).keep, name } });
    expect(out.status).toBe("refused");
    expect(out.reasons).toEqual(["The original's new name is empty."]);
    expect(await snapshot(w)).toEqual(before);
  });

  test("a name of only punctuation, which normalizes to nothing, is refused", async () => {
    const w = await world();
    const before = await snapshot(w);
    const out = await run(w, { keep: { ...plan(w).keep, name: "..." } });
    expect(out.status).toBe("refused");
    expect(out.reasons).toEqual(["The original's new name is empty."]);
    expect(await snapshot(w)).toEqual(before);
  });

  test("a name over the limit is refused with its length, and the limit itself is accepted", async () => {
    const w = await world();
    const before = await snapshot(w);
    const tooLong = "Alder " + "V".repeat(115);
    expect(tooLong.length).toBe(121);
    const out = await run(w, { keep: { ...plan(w).keep, name: tooLong } });
    expect(out.status).toBe("refused");
    expect(out.reasons).toEqual(["The original's new name is 121 characters; the limit is 120."]);
    expect(await snapshot(w)).toEqual(before);

    const atLimit = "Alder " + "V".repeat(114);
    expect(atLimit.length).toBe(120);
    const ok = await run(w, { keep: { ...plan(w).keep, name: atLimit } });
    expect(ok.status).toBe("applied");
  });

  test("a case-only rename applies, keeps the name key and is not refused as taken", async () => {
    // A same-name neighbour, first in the name index: were the taken check to run, it would find him.
    const w = await world({ twinFirst: true });
    await w.t.run(async (ctx) => {
      await ctx.db.insert("playerSports", { playerId: w.player, sportId: w.hockey, nameNormalized: "alder vance" });
    });
    const out = await run(w, { keep: { ...plan(w).keep, name: "ALDER VANCE" } });
    expect(out.status).toBe("applied");
    expect(out.reasons).toEqual([]);
    const original = (await get(w, w.player)) as Doc<"players">;
    expect(original.name).toBe("ALDER VANCE");
    expect(original.nameNormalized).toBe("alder vance");
    expect(await playerSportKeys(w, w.player)).toEqual(["alder vance"]);
  });
});

describe("splitPlayer: three people", () => {
  test("three new people each take their ids, stints and aliases; the original keeps one id", async () => {
    const w = await world();
    const out = await run(w, {
      keep: {
        name: "Alder Vance",
        aliases: [],
        teamYears: [
          { teamId: w.plinth, fromYear: 2021, toYear: 2021 },
          { teamId: w.mesa, fromYear: 2026, toYear: 2026, role: "manager" },
        ],
      },
      expect: { ...plan(w).expect, cfbdIds: [A, B, C, D] },
      people: [
        { name: "Alder Vance", aliases: ["Vance Jr"], cfbdIds: [B], teamYears: [{ teamId: w.plinth, fromYear: 2022, toYear: 2022 }] },
        { name: "Alden Vance", aliases: [], cfbdIds: [C, D], teamYears: [{ teamId: w.plinth, fromYear: 2023, toYear: 2023 }] },
        { name: "Elder Vance", aliases: ["A. Vance"], cfbdIds: [], teamYears: [{ teamId: w.mesa, fromYear: 2024, toYear: 2025 }] },
      ],
    });
    // The third entry has no id: refused, nothing written.
    expect(out.status).toBe("refused");
    expect(out.reasons).toEqual(["Person 3 has no CFBD id."]);

    const w2 = await world();
    const ok = await run(w2, {
      keep: {
        name: "Alder Vance",
        aliases: [],
        teamYears: [
          { teamId: w2.plinth, fromYear: 2021, toYear: 2021 },
          { teamId: w2.mesa, fromYear: 2026, toYear: 2026, role: "manager" },
        ],
      },
      people: [
        { name: "Alder Vance", aliases: ["Vance Jr"], cfbdIds: [B], teamYears: [{ teamId: w2.plinth, fromYear: 2022, toYear: 2022 }] },
        { name: "Alden Vance", aliases: [], cfbdIds: [C], teamYears: [{ teamId: w2.plinth, fromYear: 2023, toYear: 2023 }] },
        { name: "Elder Vance", aliases: ["A. Vance"], cfbdIds: [D], teamYears: [{ teamId: w2.mesa, fromYear: 2024, toYear: 2025 }] },
      ],
    });
    expect(ok.status).toBe("applied");
    expect(ok.people.map((p) => p.name)).toEqual(["Alder Vance", "Alden Vance", "Elder Vance"]);
    expect(await idsOf(w2, w2.player)).toEqual([`cfbdAthleteId:${A}`]);
    const ids = ok.people.map((p) => p.playerId as Id<"players">);
    expect(new Set([w2.player, ...ids]).size).toBe(4);
    expect(await idsOf(w2, ids[0])).toEqual([`cfbdAthleteId:${B}`]);
    expect(await idsOf(w2, ids[1])).toEqual([`cfbdAthleteId:${C}`]);
    expect(await idsOf(w2, ids[2])).toEqual([`cfbdAthleteId:${D}`]);
    expect(((await get(w2, ids[2])) as Doc<"players">).aliases).toEqual(["A. Vance"]);
    expect(((await get(w2, ids[1])) as Doc<"players">).teamYears).toEqual([
      { teamId: w2.plinth, fromYear: 2023, toYear: 2023 },
    ]);
  });

  test("a person may take several ids", async () => {
    const w = await world();
    const out = await run(w, {
      keep: { ...plan(w).keep, teamYears: plan(w).keep.teamYears },
      people: [{ ...plan(w).people[0], cfbdIds: [B, C, D] }],
    });
    expect(out.status).toBe("applied");
    expect(await idsOf(w, out.people[0].playerId as Id<"players">)).toEqual([
      `cfbdAthleteId:${B}`,
      `cfbdAthleteId:${C}`,
      `cfbdAthleteId:${D}`,
    ]);
    expect(await idsOf(w, w.player)).toEqual([`cfbdAthleteId:${A}`]);
  });
});

describe("splitPlayer: an NFL player whose own id stays", () => {
  test("a college namesake's id moves; the NFL ids, birth fields, pro stints and the rest stay", async () => {
    const w = await world({ nfl: true, facts: true });
    const nflPlan = {
      expect: {
        name: "Alder Vance",
        cfbdIds: [A, B],
        teamYears: [
          { teamId: w.plinth, fromYear: 2018, toYear: 2021 },
          { teamId: w.atl, fromYear: 2024, toYear: 2025 },
        ],
        aliases: ["A. Vance", "Vance Jr"],
        gsisId: "00-0099001",
        espnAthleteId: A,
        birthDate: "1999-03-14",
        birthYear: 1999,
      },
      keep: {
        name: "Alder Vance",
        aliases: ["A. Vance"],
        teamYears: [{ teamId: w.atl, fromYear: 2024, toYear: 2025 }],
      },
      people: [
        { name: "Alder Vance", aliases: ["Vance Jr"], cfbdIds: [B], teamYears: [{ teamId: w.plinth, fromYear: 2018, toYear: 2021 }] },
      ],
    };
    // His own id (the espn value) cannot move without `pro`.
    const stuck = await run(w, { ...nflPlan, people: [{ ...nflPlan.people[0], cfbdIds: [A] }] });
    expect(stuck.status).toBe("refused");
    expect(stuck.reasons).toEqual([`CFBD id ${A} is the player's own ESPN id; it stays with him.`]);

    const out = await run(w, nflPlan);
    expect(out.status).toBe("applied");
    const original = (await get(w, w.player)) as Doc<"players">;
    expect(await idsOf(w, w.player)).toEqual([`cfbdAthleteId:${A}`, "espnAthleteId:" + A, "gsisId:00-0099001"].sort());
    expect(original.birthDate).toBe("1999-03-14");
    expect(original.birthYear).toBe(1999);
    expect(original.country).toBe("Fixtureland");
    expect(original.isHallOfFame).toBe(false);
    expect(original.teamYears).toEqual([{ teamId: w.atl, fromYear: 2024, toYear: 2025 }]);
    const born = (await get(w, out.people[0].playerId as Id<"players">)) as Doc<"players">;
    expect(await idsOf(w, born._id)).toEqual([`cfbdAthleteId:${B}`]);
    expect(born.birthDate).toBeUndefined();
    expect(born.country).toBeUndefined();
  });
});

describe("splitPlayer: the same name on both", () => {
  test("another player of the name neither blocks nor redirects the create", async () => {
    const w = await world();
    await w.t.run(async (ctx) => {
      await addPlayer(ctx, w, "Alder Vance", [], { birthYear: 1990 });
    });
    const before = await w.t.run(async (ctx) => (await ctx.db.query("players").collect()).length);
    const out = await run(w);
    expect(out.status).toBe("applied");
    const names = await w.t.run(async (ctx) =>
      (await ctx.db.query("players").collect()).filter((p) => p.name === "Alder Vance").map((p) => p._id),
    );
    expect(names).toHaveLength(3);
    expect(await w.t.run(async (ctx) => (await ctx.db.query("players").collect()).length)).toBe(before + 1);
    expect(names).toContain(out.people[0].playerId);
  });
});

describe("splitPlayer: dry run and rerun", () => {
  test("a dry run writes nothing and says what would happen", async () => {
    const w = await world();
    const before = await snapshot(w);
    const out = await run(w, { apply: false });
    expect(await snapshot(w)).toEqual(before);
    expect(out.status).toBe("dryRun");
    expect(out.reasons).toEqual([]);
    expect(out.cards).toBe(0);
    expect(out.original?.before.cfbdAthleteIds).toEqual([A, B, C, D]);
    expect(out.original?.after?.cfbdAthleteIds).toEqual([A, C, D]);
    expect(out.people).toHaveLength(1);
    expect(out.people[0].playerId).toBeUndefined();
    expect(out.people[0].cfbdAthleteIds).toEqual([B]);
  });

  test("rerunning an applied plan refuses and makes no second copy", async () => {
    const w = await world();
    await run(w);
    const after = await snapshot(w);
    const again = await run(w);
    expect(again.status).toBe("refused");
    expect(again.reasons).toContain("The player's CFBD ids are not what the plan expects.");
    expect(await snapshot(w)).toEqual(after);
  });

  test("an unarmed deployment throws and writes nothing", async () => {
    const w = await world();
    vi.stubEnv("ALLOW_BULK_LOAD", "");
    const before = await snapshot(w);
    await expect(run(w)).rejects.toThrow(/not armed/);
    expect(await snapshot(w)).toEqual(before);
  });
});

describe("splitPlayer: every refusal leaves the database unchanged", () => {
  type Over = (w: World) => Record<string, unknown>;
  const refusals: Array<[string, Over, RegExp]> = [
    ["the name differs", (w) => ({ expect: { ...plan(w).expect, name: "Alder Vane" } }), /name is not what the plan expects/],
    ["the CFBD ids differ", (w) => ({ expect: { ...plan(w).expect, cfbdIds: [A, B, C] } }), /CFBD ids are not what/],
    ["a stint differs", (w) => ({
      expect: { ...plan(w).expect, teamYears: plan(w).expect.teamYears.slice(1) },
    }), /stints are not what/],
    ["the aliases differ", (w) => ({ expect: { ...plan(w).expect, aliases: ["A. Vance"] } }), /aliases are not what/],
    ["an id is not held by him", (w) => ({ people: [{ ...plan(w).people[0], cfbdIds: ["9999999"] }] }), /is not held by this player/],
    ["an id appears twice", (w) => ({
      people: [
        { ...plan(w).people[0], cfbdIds: [B, B] },
      ],
    }), /listed more than once/],
    ["an id is on two people", (w) => ({
      people: [
        { ...plan(w).people[0], cfbdIds: [B] },
        { name: "Alden Vance", aliases: [], cfbdIds: [B], teamYears: [] },
      ],
    }), /listed more than once/],
    ["the original would keep no id", (w) => ({
      people: [{ ...plan(w).people[0], cfbdIds: [A, B, C, D] }],
    }), /left with no CFBD id/],
    ["four people", (w) => ({
      people: [B, C, D, "9101005"].map((id) => ({ name: "Alder Vance", aliases: [], cfbdIds: [id], teamYears: [] })),
    }), /needs 1 to 3 new people/],
    ["no people", () => ({ people: [] }), /needs 1 to 3 new people/],
    ["years would be lost", (w) => ({
      people: [{ ...plan(w).people[0], teamYears: [] }],
    }), /Years would be lost/],
    ["years would be invented", (w) => ({
      people: [{ ...plan(w).people[0], teamYears: [{ teamId: w.plinth, fromYear: 2022, toYear: 2024 }] }],
    }), /Years would be invented/],
    ["a manager stint moves off the original", (w) => ({
      keep: { ...plan(w).keep, teamYears: plan(w).keep.teamYears.slice(0, 2) },
    }), /manager and coach stints must stay/],
  ];

  test.each(refusals)("%s", async (_name, over, error) => {
    const w = await world();
    const before = await snapshot(w);
    const out = await run(w, over(w));
    expect(out.status).toBe("refused");
    expect(out.reasons.join(" | ")).toMatch(error);
    expect(out.people).toEqual([]);
    expect(await snapshot(w)).toEqual(before);
  });

  test("the original's new name is another player's", async () => {
    const w = await world();
    const other = await w.t.run(async (ctx) => addPlayer(ctx, w, "Alder J. Vance"));
    const before = await snapshot(w);
    const out = await run(w, { keep: { ...plan(w).keep, name: "Alder J. Vance" } });
    expect(out.status).toBe("refused");
    expect(out.reasons).toEqual([`Another player already holds the original's new name (${other}).`]);
    expect(await snapshot(w)).toEqual(before);
  });

  test("a new man cannot take a stint at a team of the original's other sport", async () => {
    const w = await world();
    await w.t.run(async (ctx) => {
      await ctx.db.insert("playerSports", {
        playerId: w.player,
        sportId: w.hockey,
        nameNormalized: "alder vance",
      });
      const p = (await ctx.db.get(w.player)) as Doc<"players">;
      await ctx.db.patch(w.player, {
        teamYears: [...(p.teamYears ?? []), { teamId: w.rink, fromYear: 2020, toYear: 2020 }],
      });
    });
    const expectWith = {
      ...plan(w).expect,
      teamYears: [...plan(w).expect.teamYears, { teamId: w.rink, fromYear: 2020, toYear: 2020 }],
    };
    const before = await snapshot(w);
    const moved = await run(w, {
      expect: expectWith,
      people: [
        {
          ...plan(w).people[0],
          teamYears: [...plan(w).people[0].teamYears, { teamId: w.rink, fromYear: 2020, toYear: 2020 }],
        },
      ],
    });
    expect(moved.status).toBe("refused");
    expect(moved.reasons).toEqual([
      `Person 1 cannot hold a stint at team ${w.rink}: it is not in the player's own sport.`,
    ]);
    expect(await snapshot(w)).toEqual(before);
    // Kept on the original it is fine: his other sport's stint is his.
    const kept = await run(w, {
      expect: expectWith,
      keep: { ...plan(w).keep, teamYears: [...plan(w).keep.teamYears, { teamId: w.rink, fromYear: 2020, toYear: 2020 }] },
    });
    expect(kept.status).toBe("applied");
  });

  test("the player is missing", async () => {
    const w = await world();
    await w.t.run(async (ctx) => ctx.db.delete(w.player));
    const before = await snapshot(w);
    const out = await run(w);
    expect(out.status).toBe("refused");
    expect(out.reasons).toEqual(["That player does not exist."]);
    expect(await snapshot(w)).toEqual(before);
  });

  test("a stint names a team that does not exist", async () => {
    const w = await world();
    await w.t.run(async (ctx) => ctx.db.delete(w.mesa));
    const before = await snapshot(w);
    const out = await run(w);
    expect(out.status).toBe("refused");
    expect(out.reasons).toEqual([`Team ${w.mesa} does not exist.`]);
    expect(await snapshot(w)).toEqual(before);
  });

  test("a stint names a team outside his sport", async () => {
    const w = await world();
    await w.t.run(async (ctx) => {
      const p = (await ctx.db.get(w.player)) as Doc<"players">;
      await ctx.db.patch(w.player, {
        teamYears: [...(p.teamYears ?? []), { teamId: w.rink, fromYear: 2020, toYear: 2020 }],
      });
    });
    const out = await run(w);
    expect(out.status).toBe("refused");
    expect(out.reasons.join(" ")).toContain(`Team ${w.rink} is outside the player's sport.`);
  });

  test("undated stints compare as undated", async () => {
    const w = await world();
    await w.t.run(async (ctx) => {
      const p = (await ctx.db.get(w.player)) as Doc<"players">;
      await ctx.db.patch(w.player, { teamYears: [...(p.teamYears ?? []), { teamId: w.plinth }] });
    });
    const expectWith = { ...plan(w).expect, teamYears: [...plan(w).expect.teamYears, { teamId: w.plinth }] };
    // The undated stint is nobody's: refused.
    const lost = await run(w, { expect: expectWith });
    expect(lost.status).toBe("refused");
    expect(lost.reasons).toEqual([`Years would be lost: team ${w.plinth}: undated.`]);
    // It stays on the original: applied.
    const ok = await run(w, {
      expect: expectWith,
      keep: { ...plan(w).keep, teamYears: [...plan(w).keep.teamYears, { teamId: w.plinth }] },
    });
    expect(ok.status).toBe("applied");
  });

  test("a closed stint joined to the open one after it equals the open stint; a lost open end is refused", async () => {
    const w = await world();
    await w.t.run(async (ctx) => {
      await ctx.db.patch(w.player, { teamYears: [{ teamId: w.plinth, fromYear: 2024 }] });
    });
    const base = {
      expect: { ...plan(w).expect, teamYears: [{ teamId: w.plinth, fromYear: 2024 }] },
      keep: { ...plan(w).keep, teamYears: [{ teamId: w.plinth, fromYear: 2024, toYear: 2026 }] },
    };
    const lost = await run(w, {
      ...base,
      people: [{ ...plan(w).people[0], teamYears: [{ teamId: w.plinth, fromYear: 2026, toYear: 2026 }] }],
    });
    expect(lost.status).toBe("refused");
    expect(lost.reasons).toEqual([`Years would be lost: team ${w.plinth}: 2027 on.`]);
    const ok = await run(w, {
      ...base,
      people: [{ ...plan(w).people[0], teamYears: [{ teamId: w.plinth, fromYear: 2026 }] }],
    });
    expect(ok.status).toBe("applied");
    expect(((await get(w, ok.people[0].playerId as Id<"players">)) as Doc<"players">).teamYears).toEqual([
      { teamId: w.plinth, fromYear: 2026 },
    ]);
  });
});

describe("splitPlayer: cards", () => {
  async function withCards(w: World) {
    return w.t.run(async (ctx) => {
      const one = await printCard(ctx, w, { number: "1" });
      const two = await printCard(ctx, w, { number: "2" });
      await ctx.db.insert("cardPlayerLinks", { cardChecklistId: one, playerId: w.player, sportId: w.sport });
      await ctx.db.insert("cardSecondaryPlayerLinks", { cardChecklistId: two, playerId: w.player, sportId: w.sport });
      return { one, two };
    });
  }

  test("a count that matches goes ahead, and the cards stay on the original untouched", async () => {
    const w = await world();
    await withCards(w);
    const cardsBefore = await w.t.run(async (ctx) => ({
      cards: await ctx.db.query("cardChecklist").collect(),
      links: await ctx.db.query("cardPlayerLinks").collect(),
      cameos: await ctx.db.query("cardSecondaryPlayerLinks").collect(),
    }));
    const out = await run(w, { expect: { ...plan(w).expect, cards: 2 } });
    expect(out.status).toBe("applied");
    expect(out.cards).toBe(2);
    const cardsAfter = await w.t.run(async (ctx) => ({
      cards: await ctx.db.query("cardChecklist").collect(),
      links: await ctx.db.query("cardPlayerLinks").collect(),
      cameos: await ctx.db.query("cardSecondaryPlayerLinks").collect(),
    }));
    expect(cardsAfter).toEqual(cardsBefore);
    expect(cardsAfter.links[0].playerId).toBe(w.player);
  });

  test("a count that differs is refused with the actual count, and nothing changes", async () => {
    const w = await world();
    await withCards(w);
    const before = await snapshot(w);
    const out = await run(w, { expect: { ...plan(w).expect, cards: 1 } });
    expect(out.status).toBe("refused");
    expect(out.cards).toBe(2);
    expect(out.reasons[0]).toMatch(/2 card rows point at this player; the plan expects 1/);
    expect(await snapshot(w)).toEqual(before);
    // An absent count means 0.
    const none = await run(w);
    expect(none.status).toBe("refused");
    expect(none.cards).toBe(2);
    expect(none.reasons[0]).toMatch(/the plan expects 0/);
    expect(await snapshot(w)).toEqual(before);
  });
});

describe("splitPlayer: the card cap", () => {
  /** `primary` + `cameo` link rows on the player, all to one card (the count is of rows). */
  async function manyCards(w: World, primary: number, cameo: number) {
    await w.t.run(async (ctx) => {
      const card = await printCard(ctx, w, { number: "1" });
      for (let i = 0; i < primary; i++) {
        await ctx.db.insert("cardPlayerLinks", { cardChecklistId: card, playerId: w.player, sportId: w.sport });
      }
      for (let i = 0; i < cameo; i++) {
        await ctx.db.insert("cardSecondaryPlayerLinks", { cardChecklistId: card, playerId: w.player, sportId: w.sport });
      }
    });
  }

  test("1,001 card rows, primary and cameo mixed, is refused with the count and nothing changes", async () => {
    const w = await world();
    await manyCards(w, 600, 401);
    const before = await snapshot(w);
    const out = await run(w, { expect: { ...plan(w).expect, cards: 1001 } });
    expect(out.status).toBe("refused");
    expect(out.cards).toBe(1001);
    expect(out.reasons).toEqual(["More than 1000 card rows point at this player; a split reads no more than that."]);
    expect(out.people).toEqual([]);
    expect(await snapshot(w)).toEqual(before);
  });

  test("exactly 1,000 card rows with a matching expect.cards applies", async () => {
    const w = await world();
    await manyCards(w, 600, 400);
    const out = await run(w, { expect: { ...plan(w).expect, cards: 1000 } });
    expect(out.status).toBe("applied");
    expect(out.cards).toBe(1000);
  });

  test("exactly 1,000 card rows with a different expect.cards is refused as a mismatch", async () => {
    const w = await world();
    await manyCards(w, 1000, 0);
    const out = await run(w, { expect: { ...plan(w).expect, cards: 999 } });
    expect(out.status).toBe("refused");
    expect(out.cards).toBe(1000);
    expect(out.reasons[0]).toMatch(/1000 card rows point at this player; the plan expects 999/);
  });
});

describe("splitPlayer: a failure after the original was written rolls everything back", () => {
  test("two people who land in another sport than the original's throw, and the original and both people are undone", async () => {
    const w = await world();
    // The player's home is a later "Football" row; the loader finds the first one.
    await w.t.run(async (ctx) => {
      const twin = await ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Football",
        platformData: {},
        children: [],
        lastUpdated: 1,
      });
      await ctx.db.patch(w.player, { sportId: twin });
      await ctx.db.insert("playerSports", { playerId: w.player, sportId: w.sport, nameNormalized: "alder vance" });
    });
    const before = await snapshot(w);
    await expect(
      run(w, {
        keep: { ...plan(w).keep, teamYears: plan(w).expect.teamYears },
        people: [
          { name: "Alder Vance", aliases: ["Vance Jr"], cfbdIds: [B], teamYears: [] },
          { name: "Alden Vance", aliases: [], cfbdIds: [C], teamYears: [] },
        ],
      }),
    ).rejects.toThrow(/landed in another sport\. Nothing was changed/);
    expect(await snapshot(w)).toEqual(before);
    expect(await idsOf(w, w.player)).toEqual([A, B, C, D].map((id) => `cfbdAthleteId:${id}`));
  });
});

describe("splitPlayer: the dry run refuses what the apply would fail on", () => {
  test("a sport with no name is refused", async () => {
    const w = await world();
    await w.t.run(async (ctx) => ctx.db.patch(w.sport, { value: "  " }));
    const before = await snapshot(w);
    for (const apply of [false, true]) {
      const out = await run(w, { apply });
      expect(out.status).toBe("refused");
      expect(out.reasons).toEqual(["The player's sport is missing."]);
    }
    expect(await snapshot(w)).toEqual(before);
  });

  test("an over-long or unusable person name or alias list is refused with the loader's words", async () => {
    const w = await world();
    const before = await snapshot(w);
    const long = await run(w, {
      apply: false,
      people: [{ ...plan(w).people[0], name: "Z".repeat(500) }],
    });
    expect(long.status).toBe("refused");
    expect(long.reasons.join(" | ")).toMatch(/Person 1's name is unusable: A player name for "Person 1" is 500 characters/);
    const blank = await run(w, { apply: false, people: [{ ...plan(w).people[0], name: "..." }] });
    expect(blank.status).toBe("refused");
    expect(blank.reasons.join(" | ")).toMatch(/Person 1's name is unusable/);
    const aliases = await run(w, {
      apply: false,
      people: [{ ...plan(w).people[0], aliases: ["V".repeat(500)] }],
    });
    expect(aliases.status).toBe("refused");
    expect(aliases.reasons.join(" | ")).toMatch(/Person 1's aliases are unusable/);
    expect(await snapshot(w)).toEqual(before);
  });

  test("a moved id that another player also holds is refused", async () => {
    const w = await world();
    await w.t.run(async (ctx) => {
      const other = await addPlayer(ctx, w, "Someone Else");
      // The index is not unique at the schema, so a second holder can exist.
      await ctx.db.insert("playerSourceIds", { playerId: other, slot: "cfbdAthleteId", value: B });
    });
    const before = await snapshot(w);
    const out = await run(w, { apply: false });
    expect(out.status).toBe("refused");
    expect(out.reasons).toEqual([`CFBD id ${B} is also held by another player.`]);
    expect(await snapshot(w)).toEqual(before);
  });

  test("names and aliases are projected the way the loader writes them: the dry run and the apply agree", async () => {
    const w = await world();
    const messy = {
      people: [{ ...plan(w).people[0], name: "  Alder   Vance ", aliases: ["Vance   Jr"] }],
    };
    const dry = await run(w, { ...messy, apply: false });
    expect(dry.status).toBe("dryRun");
    expect(dry.people[0]).toMatchObject({ name: "Alder Vance", aliases: ["Vance Jr"] });
    const done = await run(w, messy);
    expect(done.status).toBe("applied");
    const { playerId: _id, ...applied } = done.people[0];
    expect(applied).toEqual(dry.people[0]);
  });
});

describe("splitPlayer: aliases neither vanish nor appear", () => {
  test("an alias nobody keeps is refused as lost, an alias that was never his as added", async () => {
    const w = await world();
    const before = await snapshot(w);
    const lost = await run(w, { keep: { ...plan(w).keep, aliases: [] } });
    expect(lost.status).toBe("refused");
    expect(lost.reasons).toEqual(["Aliases would be lost: A. Vance."]);
    const added = await run(w, { people: [{ ...plan(w).people[0], aliases: ["Vance Jr", "Rowdy Vance"] }] });
    expect(added.status).toBe("refused");
    expect(added.reasons).toEqual(["Aliases would be added: Rowdy Vance."]);
    expect(await snapshot(w)).toEqual(before);
  });

  test("an alias moved to someone else, or spelled by its name key, is not lost", async () => {
    const w = await world();
    const out = await run(w, {
      keep: { ...plan(w).keep, aliases: ["a. vance"] },
      people: [{ ...plan(w).people[0], aliases: ["VANCE JR"] }],
    });
    expect(out.status).toBe("applied");
  });
});

describe("splitPlayer: the leaving man's stale questions", () => {
  const seedQuestions = (w: World) =>
    w.t.run(async (ctx) => {
      const base = { targetId: w.player, season: 2026, updatedAt: 1 };
      const rows = [
        { ...base, kind: "playerName", mlbName: "Alder Vane", syncSource: "cfbd" },
        { ...base, kind: "playerBirthDate", mlbBirthDate: "1999-03-15", syncSource: "cfbd" },
        { ...base, kind: "playerName", mlbName: "Alder Vane", syncSource: "nflverse" },
        { ...base, kind: "playerBirthDate", mlbBirthDate: "1999-03-15", syncSource: "nflverse" },
        { ...base, kind: "playerName", mlbName: "Alder Vane" },
        {
          ...base,
          kind: "playerIdentity",
          reason: "nameTie",
          mlbName: "Alder Vance",
          otherPlayerIds: [],
          syncSource: "cfbd",
          sourceId: { slot: "cfbdAthleteId", value: "9999999" },
        },
        // The birth-year question (no source, no date): it holds only while the year contradicts the date.
        { ...base, kind: "playerBirthDate" },
      ];
      for (const row of rows) await ctx.db.insert("mlbSyncSuggestions", row as never);
    });
  const left = (w: World) =>
    w.t.run(async (ctx) =>
      (await ctx.db.query("mlbSyncSuggestions").collect())
        .map((r) => `${r.kind}:${r.syncSource ?? "-"}${r.kind === "playerBirthDate" && r.mlbBirthDate === undefined ? ":undated" : ""}`)
        .sort(),
    );

  test("a split clears the original's cfbd name and birth-date questions, re-reads the birth-year one, and leaves the rest", async () => {
    const w = await world();
    await seedQuestions(w);
    const out = await run(w);
    expect(out.status).toBe("applied");
    expect(await left(w)).toEqual([
      "playerBirthDate:nflverse",
      "playerIdentity:cfbd",
      "playerName:-",
      "playerName:nflverse",
    ]);
  });

  test("a dry run and a refusal leave every question", async () => {
    const w = await world();
    await seedQuestions(w);
    const before = await left(w);
    await run(w, { apply: false });
    await run(w, { expect: { ...plan(w).expect, name: "Someone Else" } });
    expect(await left(w)).toEqual(before);
  });

  test("a birth-year question that still holds is re-raised, not left stale", async () => {
    const w = await world();
    await w.t.run(async (ctx) => ctx.db.patch(w.player, { birthDate: "1999-03-14", birthYear: 2000 }));
    const out = await run(w, {
      expect: { ...plan(w).expect, birthDate: "1999-03-14", birthYear: 2000 },
    });
    expect(out.status).toBe("applied");
    expect(await left(w)).toEqual(["playerBirthDate:-:undated"]);
  });
});

describe("splitPlayer: a rename follows the cards", () => {
  test("the original's generated card description takes the new name, as a player rename does", async () => {
    const w = await world();
    const cardId = await w.t.run(async (ctx) => {
      const id = await ctx.db.insert("cardChecklist", {
        selectorOptionId: w.base,
        cardNumber: "7",
        cardName: "Card #7",
        playerIds: [w.player],
        playerLinks: [{ playerId: w.player, nameOnCard: "Alder Vance" }],
        listingTitle: "Alder Vance card",
        sportId: w.sport,
        platformData: {},
        sortOrder: 7,
        lastUpdated: 0,
      } as never);
      await ctx.db.insert("cardPlayerLinks", { cardChecklistId: id, playerId: w.player, sportId: w.sport });
      const card = (await ctx.db.get(id))!;
      await ctx.db.patch(id, {
        listingDescription: generateListingDescription((await listingInputsForStoredCard(ctx, card)).inputs),
      });
      return id;
    });
    const was = await w.t.run(async (ctx) => (await ctx.db.get(cardId))?.listingDescription ?? "");
    expect(was).toContain("Alder Vance");
    const out = await run(w, {
      expect: { ...plan(w).expect, cards: 1 },
      keep: { ...plan(w).keep, name: "Alder J. Vance" },
    });
    expect(out.status).toBe("applied");
    const now = await w.t.run(async (ctx) => (await ctx.db.get(cardId))?.listingDescription ?? "");
    expect(now).toContain("Alder J. Vance");
  });
});

describe("splitPlayer: the NFL man moves out (pro)", () => {
  async function nflWorld() {
    const w = await world({ nfl: true });
    const cards = await w.t.run(async (ctx) => {
      const one = await printCard(ctx, w, { number: "1" });
      await ctx.db.insert("cardPlayerLinks", { cardChecklistId: one, playerId: w.player, sportId: w.sport });
      return one;
    });
    return { ...w, cards };
  }
  const proPlan = (w: Awaited<ReturnType<typeof nflWorld>>, over: Record<string, unknown> = {}) => ({
    expect: {
      name: "Alder Vance",
      cfbdIds: [A, B],
      teamYears: [
        { teamId: w.plinth, fromYear: 2018, toYear: 2021 },
        { teamId: w.atl, fromYear: 2024, toYear: 2025 },
      ],
      aliases: ["A. Vance", "Vance Jr"],
      cards: 1,
      gsisId: "00-0099001",
      espnAthleteId: A,
      birthDate: "1999-03-14",
      birthYear: 1999,
    },
    keep: {
      name: "Alder Vance",
      aliases: ["A. Vance", "Vance Jr"],
      teamYears: [{ teamId: w.plinth, fromYear: 2018, toYear: 2021 }],
    },
    people: [
      { name: "Alder Vance", aliases: [], cfbdIds: [A], pro: true, teamYears: [{ teamId: w.atl, fromYear: 2024, toYear: 2025 }] },
    ],
    ...over,
  });

  test("he takes his gsis and espn ids, birth fields and pro stints; the original keeps the cards and the rest", async () => {
    const w = await nflWorld();
    const out = await run(w, proPlan(w));
    expect(out.status).toBe("applied");
    const born = (await get(w, out.people[0].playerId as Id<"players">)) as Doc<"players">;
    expect(await idsOf(w, born._id)).toEqual([`cfbdAthleteId:${A}`, `espnAthleteId:${A}`, "gsisId:00-0099001"].sort());
    expect(born.birthDate).toBe("1999-03-14");
    expect(born.birthYear).toBe(1999);
    expect(born.teamYears).toEqual([{ teamId: w.atl, fromYear: 2024, toYear: 2025 }]);
    expect(born.country).toBeUndefined();

    const original = (await get(w, w.player)) as Doc<"players">;
    expect(await idsOf(w, w.player)).toEqual([`cfbdAthleteId:${B}`]);
    expect(original.birthDate).toBeUndefined();
    expect(original.birthYear).toBeUndefined();
    expect(original.teamYears).toEqual([{ teamId: w.plinth, fromYear: 2018, toYear: 2021 }]);
    // The card stays on the original.
    const links = await w.t.run(async (ctx) => ctx.db.query("cardPlayerLinks").collect());
    expect(links.map((l) => l.playerId)).toEqual([w.player]);
    expect(out.people[0]).toMatchObject({ gsisId: "00-0099001", espnAthleteId: A, birthDate: "1999-03-14", birthYear: 1999 });
    expect(out.original?.after).not.toHaveProperty("gsisId");
  });

  test("a dry run of a pro move writes nothing", async () => {
    const w = await nflWorld();
    const before = await snapshot(w);
    const out = await run(w, proPlan(w, { apply: false }));
    expect(out.status).toBe("dryRun");
    expect(out.people[0]).toMatchObject({ gsisId: "00-0099001", espnAthleteId: A, birthYear: 1999 });
    expect(await snapshot(w)).toEqual(before);
  });

  test("refused when the espn id is not in his entry", async () => {
    const w = await nflWorld();
    const before = await snapshot(w);
    const out = await run(
      w,
      proPlan(w, {
        people: [{ name: "Alder Vance", aliases: [], cfbdIds: [B], pro: true, teamYears: [{ teamId: w.atl, fromYear: 2024, toYear: 2025 }] }],
      }),
    );
    expect(out.status).toBe("refused");
    expect(out.reasons).toContain("A pro move must carry the CFBD id that is the original's ESPN id.");
    expect(await snapshot(w)).toEqual(before);
  });

  test("refused when the NFL ids or birth fields changed since the plan, or another slot is held", async () => {
    const w = await nflWorld();
    const before = await snapshot(w);
    const base = proPlan(w);
    const stale = await run(w, proPlan(w, { expect: { ...base.expect, gsisId: "00-0099002" } }));
    expect(stale.reasons).toEqual(["The player's NFL ids are not what the plan expects."]);
    const born = await run(w, proPlan(w, { expect: { ...base.expect, birthDate: "1999-03-15" } }));
    expect(born.reasons).toEqual(["The player's birth date or birth year is not what the plan expects."]);
    await w.t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, w.player, "npbPlayerId", "00012345");
    });
    const before2 = await snapshot(w);
    const other = await run(w, proPlan(w));
    expect(other.reasons).toEqual(["The original also holds npbPlayerId; a split is refused."]);
    expect(await snapshot(w)).toEqual(before2);
    expect(before2.playerSourceIds.length).toBe(before.playerSourceIds.length + 1);
  });
  test("a pro move on a player holding external ids is refused with that reason", async () => {
    const w = await nflWorld();
    await w.t.run(async (ctx) => ctx.db.patch(w.player, { externalIds: { wikidataId: "Q1" } }));
    const before = await snapshot(w);
    const out = await run(w, proPlan(w));
    expect(out.status).toBe("refused");
    expect(out.reasons).toEqual(["The original holds external ids; a split is refused."]);
    expect(await snapshot(w)).toEqual(before);
  });

  test("a pro move is refused, naming them, when hall of fame, country, league or career years are set", async () => {
    const w = await world({ nfl: true, facts: true });
    await w.t.run(async (ctx) => ctx.db.patch(w.player, { isHallOfFame: true, careerYears: { from: 2018, to: 2025 } }));
    const before = await snapshot(w);
    const out = await run(w, proPlan({ ...w, cards: undefined } as never));
    expect(out.status).toBe("refused");
    expect(out.reasons).toContain("A pro move is refused: the original has hall of fame, country, career years set.");
    expect(await snapshot(w)).toEqual(before);
  });

  test("a stored false hall of fame is not a fact a pro move would lose", async () => {
    const w = await world({ nfl: true, facts: true }); // stores isHallOfFame: false beside a country
    const out = await run(w, proPlan({ ...w, cards: undefined } as never));
    expect(out.reasons).toContain("A pro move is refused: the original has country set.");
  });

  test("a pro move clears the leaving man's nflverse and cfbd name and birth-date questions", async () => {
    const w = await nflWorld();
    await w.t.run(async (ctx) => {
      const base = { targetId: w.player, season: 2026, updatedAt: 1 };
      for (const syncSource of ["cfbd", "nflverse"]) {
        await ctx.db.insert("mlbSyncSuggestions", { ...base, kind: "playerName", mlbName: "Alder Vane", syncSource } as never);
        await ctx.db.insert("mlbSyncSuggestions", { ...base, kind: "playerBirthDate", mlbBirthDate: "1999-03-15", syncSource } as never);
      }
      await ctx.db.insert("mlbSyncSuggestions", { ...base, kind: "playerName", mlbName: "Alder Vane" } as never);
    });
    const out = await run(w, proPlan(w));
    expect(out.status).toBe("applied");
    const left = await w.t.run(async (ctx) => (await ctx.db.query("mlbSyncSuggestions").collect()).map((r) => `${r.kind}:${r.syncSource ?? "-"}`));
    expect(left).toEqual(["playerName:-"]);
  });

  test("two pro entries are refused", async () => {
    const w = await nflWorld();
    const before = await snapshot(w);
    const out = await run(
      w,
      proPlan(w, {
        people: [
          { name: "Alder Vance", aliases: [], cfbdIds: [A], pro: true, teamYears: [{ teamId: w.atl, fromYear: 2024, toYear: 2025 }] },
          { name: "Alder Vance", aliases: [], cfbdIds: [B], pro: true, teamYears: [] },
        ],
      }),
    );
    expect(out.status).toBe("refused");
    expect(out.reasons).toContain("Only one person can take the NFL ids.");
    expect(await snapshot(w)).toEqual(before);
  });
});
