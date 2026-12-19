/**
 * NEO-835 (D2, D4, D6, D7) - what college basketball asks of the shared college
 * roster path (`applyCollegeRows`) and the shared coach path: two-year stints,
 * a caller's own decision on who a new id is, and the gender guard. Invented
 * names and ids only.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import schema from "../schema";
import { normalizePlayerName } from "../players";
import { normalizeTeamName } from "../teams";
import {
  collegeBasketballCoachSource,
  collegeBasketballRosterSource,
  type CollegeBasketballLeague,
} from "./basketballSync/collegeRosterSource";
import { linkPlayerSourceId } from "./playerSourceIds";
import { applyCollegeRows, type CollegeRow } from "./sourceCollegeWrites";
import { applyCoachRows, type SourceChunkResult } from "./sourceRosterWrites";
import type { PlayerSourceSlot } from "./sourceSlots";

const modules = (
  import.meta as unknown as { glob: (pattern: string) => Record<string, () => Promise<unknown>> }
).glob("../**/*.*s");

type T = ReturnType<typeof convexTest>;
type Stint = NonNullable<Doc<"players">["teamYears"]>[number];

/** The season's label: 2026-27, written {2026, 2027}. */
const L = 2027;
const NAME = "Dexter Quillfeather";

/** A moment after every seed: a player made since the run began is one the loader never adopts by name. */
const nightStart = async () => {
  await new Promise((resolve) => setTimeout(resolve, 3));
  return Date.now();
};

async function world() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport", value: "Basketball", platformData: {}, children: [], lastUpdated: 1,
    });
    const league = (name: string, level: "college" | "major") =>
      ctx.db.insert("leagues", { name, nameNormalized: name.toLowerCase(), sportId, level, lastUpdated: 1 });
    const college = await league("Invented Conference", "college");
    const major = await league("Invented Pros", "major");
    const team = (name: string, leagueId: Id<"leagues">, externalIds: Doc<"teams">["externalIds"]) =>
      ctx.db.insert("teams", {
        name, nameNormalized: normalizeTeamName(name), sportId, leagueId, externalIds, lastUpdated: 1,
      });
    return {
      sportId,
      ravens: await team("Hollow State Ravens", college, { espnCollegeBasketballTeamId: "9001" }),
      otters: await team("Brightwater Otters", college, { espnCollegeBasketballTeamId: "9002" }),
      foxes: await team("Harbor Foxes", major, { espnNbaTeamId: "9001" }),
      wrens: await team("Prairie Wrens", major, { espnWnbaTeamId: "9001" }),
    };
  });
  return { t, ...ids };
}

async function seedPlayer(
  t: T,
  sportId: Id<"selectorOptions">,
  extra: { name?: string; teamYears?: Stint[]; slots?: Array<[PlayerSourceSlot, string]>; birthYear?: number } = {},
) {
  return t.run(async (ctx) => {
    const name = extra.name ?? NAME;
    const id = await ctx.db.insert("players", {
      name,
      nameNormalized: normalizePlayerName(name),
      sportId,
      ...(extra.teamYears ? { teamYears: extra.teamYears } : {}),
      ...(extra.birthYear !== undefined ? { birthYear: extra.birthYear } : {}),
      lastUpdated: 1,
    });
    for (const [slot, value] of extra.slots ?? []) await linkPlayerSourceId(ctx, id, slot, value);
    return id;
  });
}

type Roster = {
  rows: CollegeRow[];
  teamId: Id<"teams">;
  league?: CollegeBasketballLeague;
  teamCode?: string;
  creates?: boolean;
  season?: number;
  nightShared?: Id<"players">[];
  plannedKeys?: string[];
};

/** Run inside one transaction; a plan is rolled back, as `planOrApply` does. */
async function chunk(t: T, plan: boolean, run: (ctx: MutationCtx, loadStartedAt: number) => Promise<SourceChunkResult>) {
  const loadStartedAt = await nightStart();
  let out: SourceChunkResult | undefined;
  const rollBack = new Error("plan");
  try {
    await t.run(async (ctx) => {
      out = await run(ctx as unknown as MutationCtx, loadStartedAt);
      if (plan) throw rollBack;
    });
  } catch (e) {
    if (out === undefined || !plan) throw e;
  }
  return out as SourceChunkResult;
}

const roster = (t: T, r: Roster, plan = false) =>
  chunk(t, plan, (ctx, loadStartedAt) =>
    applyCollegeRows(ctx, collegeBasketballRosterSource(r.league ?? "mcbb"), {
      plan,
      season: r.season ?? L,
      teamId: r.teamId,
      teamCode: r.teamCode ?? "9001",
      creates: r.creates ?? true,
      loadStartedAt,
      rows: r.rows,
      nightShared: r.nightShared,
      plannedKeys: r.plannedKeys,
    }),
  );

/** The plan, then the apply; the two must count the same. */
async function night(t: T, r: Roster) {
  const before = await snapshot(t);
  const plan = await roster(t, r, true);
  expect(await snapshot(t)).toEqual(before);
  const apply = await roster(t, r);
  expect(apply.counts).toEqual(plan.counts);
  expect(apply.consumed).toBe(plan.consumed);
  return plan;
}

const snapshot = (t: T) =>
  t.run(async (ctx) => ({
    players: await ctx.db.query("players").collect(),
    sourceIds: await ctx.db.query("playerSourceIds").collect(),
    questions: await ctx.db.query("mlbSyncSuggestions").collect(),
  }));
const player = (t: T, id: Id<"players">) => t.run(async (ctx) => (await ctx.db.get(id))!);
const stintsOf = async (t: T, id: Id<"players">) => (await player(t, id)).teamYears ?? [];
const idsIn = (t: T, slot: PlayerSourceSlot) =>
  t.run(async (ctx) =>
    (await ctx.db.query("playerSourceIds").collect()).filter((r) => r.slot === slot).map((r) => [r.playerId, r.value]),
  );

const linked = (playerId: Id<"players">) => ({ kind: "linked", playerId }) as const;
const create = { kind: "create" } as const;

describe("a new person the caller says to create", () => {
  test("is created beside a same-name player, with no question; a rerun writes nothing", async () => {
    const { t, sportId, ravens, otters } = await world();
    const namesake = await seedPlayer(t, sportId, { teamYears: [{ teamId: otters, fromYear: 2010, toYear: 2012 }] });
    const rows: CollegeRow[] = [{ key: "5001", name: NAME, birthDate: "2007-03-04", decision: create }];
    const plan = await night(t, { teamId: ravens, rows });
    expect(plan.createdKeys).toEqual(["5001"]);
    expect(plan.counts).toMatchObject({ playersCreated: 1, stintsAdded: 1 });

    const { players, questions } = await snapshot(t);
    expect(questions).toEqual([]);
    expect(players).toHaveLength(2);
    const made = players.find((p) => p._id !== namesake)!;
    expect(made).toMatchObject({
      name: NAME,
      birthDate: "2007-03-04",
      birthYear: 2007,
      teamYears: [{ teamId: ravens, fromYear: L - 1, toYear: L }],
    });
    expect(await idsIn(t, "espnMcbbAthleteId")).toEqual([[made._id, "5001"]]);

    const after = await snapshot(t);
    // The next night NB holds the id, so the caller has nothing to decide; a stale decision is not read.
    await night(t, { teamId: ravens, rows: [{ key: "5001", name: NAME }] });
    await night(t, { teamId: ravens, rows });
    expect(await snapshot(t)).toEqual(after);
  });

  test("is not created for a team that creates no one, and is counted", async () => {
    const { t, ravens } = await world();
    const out = await night(t, { teamId: ravens, creates: false, rows: [{ key: "5001", name: NAME, decision: create }] });
    expect(out.counts).toMatchObject({ skippedNotD1: 1 });
    expect((await snapshot(t)).players).toEqual([]);
  });

  test("a plan's later chunk counts a person an earlier one creates, and creates him once", async () => {
    const { t, otters } = await world();
    const out = await roster(
      t,
      { teamId: otters, teamCode: "9002", plannedKeys: ["5001"], rows: [{ key: "5001", name: NAME, decision: create }] },
      true,
    );
    expect(out.createdKeys).toEqual([]);
    expect(out.counts).toEqual({ stintsAdded: 1 });
  });
});

/** Each career at the school before the season, and after it. `T` stands for the school. */
const CAREERS: Array<[string, Array<Omit<Stint, "teamId">>, Array<Omit<Stint, "teamId">>]> = [
  ["nothing yet", [], [{ fromYear: 2026, toYear: 2027 }]],
  ["the season before", [{ fromYear: 2025, toYear: 2026 }], [{ fromYear: 2025, toYear: 2027 }]],
  ["a later season", [{ fromYear: 2027, toYear: 2028 }], [{ fromYear: 2026, toYear: 2028 }]],
  [
    "a season on each side",
    [{ fromYear: 2025, toYear: 2026 }, { fromYear: 2027, toYear: 2028 }],
    [{ fromYear: 2025, toYear: 2028 }],
  ],
  ["this season", [{ fromYear: 2024, toYear: 2027 }], [{ fromYear: 2024, toYear: 2027 }]],
  ["an undated stint", [{}], [{ fromYear: 2026, toYear: 2027 }]],
  [
    "a season two years back",
    [{ fromYear: 2024, toYear: 2025 }],
    [{ fromYear: 2024, toYear: 2025 }, { fromYear: 2026, toYear: 2027 }],
  ],
  [
    "a manager stint",
    [{ fromYear: 2025, toYear: 2026, role: "manager" }],
    [{ fromYear: 2025, toYear: 2026, role: "manager" }, { fromYear: 2026, toYear: 2027 }],
  ],
];

describe("the season on a player NB holds, as {L-1, L}", () => {
  const at = (teamId: Id<"teams">, stints: Array<Omit<Stint, "teamId">>) => stints.map((s) => ({ teamId, ...s }));

  test.each(CAREERS)("found by his id: %s", async (_, before, after) => {
    const { t, sportId, ravens } = await world();
    const id = await seedPlayer(t, sportId, { slots: [["espnMcbbAthleteId", "5001"]], teamYears: at(ravens, before) });
    const rows = [{ key: "5001", name: NAME, birthDate: "2007-03-04" }];
    await night(t, { teamId: ravens, creates: false, rows });
    expect(await stintsOf(t, id)).toEqual(at(ravens, after));
    expect((await player(t, id)).birthDate).toBeUndefined();
    const settled = await snapshot(t);
    expect((await night(t, { teamId: ravens, rows })).counts).toEqual({});
    expect(await snapshot(t)).toEqual(settled);
  });

  test.each(CAREERS)("linked this night by the caller: %s", async (_, before, after) => {
    const { t, sportId, ravens } = await world();
    const id = await seedPlayer(t, sportId, { slots: [["espnMcbbAthleteId", "4001"]], teamYears: at(ravens, before) });
    const out = await night(t, { teamId: ravens, rows: [{ key: "5001", name: NAME, decision: linked(id) }] });
    expect(out.createdKeys).toEqual([]);
    expect(await stintsOf(t, id)).toEqual(at(ravens, after));
    // He keeps the id he had and takes the second one.
    expect(await idsIn(t, "espnMcbbAthleteId")).toEqual([[id, "4001"], [id, "5001"]]);
    const settled = await snapshot(t);
    await night(t, { teamId: ravens, rows: [{ key: "5001", name: NAME }] });
    expect(await snapshot(t)).toEqual(settled);
  });

  test.each(CAREERS)("linked to a player with a pro id, who gets the years only: %s", async (_, before, after) => {
    const { t, sportId, ravens } = await world();
    const id = await seedPlayer(t, sportId, {
      birthYear: 1990,
      slots: [["espnNbaAthleteId", "3001"]],
      teamYears: at(ravens, before),
    });
    const r = { teamId: ravens, rows: [{ key: "5001", name: NAME, birthDate: "2007-03-04", decision: linked(id) }] };
    await night(t, r);
    expect(await stintsOf(t, id)).toEqual(at(ravens, after));
    expect(await idsIn(t, "espnMcbbAthleteId")).toEqual([]);
    expect(await idsIn(t, "espnNbaAthleteId")).toEqual([[id, "3001"]]);
    expect(await player(t, id)).toMatchObject({ birthYear: 1990 });
    const settled = await snapshot(t);
    // Nothing on him says the id was seen, so the caller decides him again: still nothing to write.
    expect((await night(t, r)).counts).toEqual({});
    expect(await snapshot(t)).toEqual(settled);
  });

  test("the women's league keeps its own slots", async () => {
    const { t, sportId, ravens } = await world();
    const pro = await seedPlayer(t, sportId, { slots: [["espnWnbaAthleteId", "3001"]] });
    const amateur = await seedPlayer(t, sportId, { name: "Marla Thistlewood", slots: [["espnNbaCoachId", "7"]] });
    await night(t, {
      league: "wcbb",
      teamId: ravens,
      rows: [
        { key: "5001", name: NAME, decision: linked(pro) },
        { key: "5002", name: "Marla Thistlewood", decision: linked(amateur) },
      ],
    });
    expect(await idsIn(t, "espnWcbbAthleteId")).toEqual([[amateur, "5002"]]);
    expect(await stintsOf(t, pro)).toEqual([{ teamId: ravens, fromYear: L - 1, toYear: L }]);
  });
});

describe("a person the caller cannot decide", () => {
  test("is one question on the candidates, asked once; nobody is created", async () => {
    const { t, sportId, ravens } = await world();
    const a = await seedPlayer(t, sportId);
    const b = await seedPlayer(t, sportId);
    const rows: CollegeRow[] = [
      { key: "5001", name: NAME, birthDate: "2007-03-04", decision: { kind: "undecided", candidates: [a, b] } },
    ];
    const plan = await night(t, { teamId: ravens, rows });
    expect(plan.askedKeys).toEqual(["5001"]);
    const { players, questions, sourceIds } = await snapshot(t);
    expect(players).toHaveLength(2);
    expect(sourceIds).toEqual([]);
    expect(questions).toHaveLength(1);
    const [target, other] = [a, b].sort((x, y) => String(x).localeCompare(String(y)));
    expect(questions[0]).toMatchObject({
      kind: "playerIdentity",
      reason: "nameTie",
      syncSource: "hooprCollege",
      season: L,
      sourceId: { slot: "espnMcbbAthleteId", value: "5001" },
      mlbName: NAME,
      mlbBirthDate: "2007-03-04",
      targetId: target,
      otherPlayerIds: [other],
      rosterTeamId: ravens,
    });
    const asked = await snapshot(t);
    expect((await night(t, { teamId: ravens, rows })).counts).toEqual({});
    expect(await snapshot(t)).toEqual(asked);
  });

  test("a decision that has gone stale writes nothing: the player was renamed, left the sport or is gone", async () => {
    const { t, sportId, ravens } = await world();
    const renamed = await seedPlayer(t, sportId, { name: "Marla Thistlewood" });
    const gone = await seedPlayer(t, sportId);
    const football = await t.run((ctx) =>
      ctx.db.insert("selectorOptions", { level: "sport", value: "Football", platformData: {}, children: [], lastUpdated: 1 }),
    );
    const elsewhere = await seedPlayer(t, football);
    await t.run((ctx) => ctx.db.delete(gone));
    const before = await snapshot(t);
    const out = await night(t, {
      teamId: ravens,
      rows: [renamed, gone, elsewhere].map((id, i) => ({ key: `500${i + 1}`, name: NAME, decision: linked(id) })),
    });
    expect(out.counts).toEqual({ held: 3 });
    expect(await snapshot(t)).toEqual(before);
  });
});

describe("two new ids that reach one player", () => {
  test("in one call: neither is linked and each is a question on him, asked once", async () => {
    const { t, sportId, ravens } = await world();
    const id = await seedPlayer(t, sportId);
    const r = {
      teamId: ravens,
      rows: ["5001", "5002"].map((key) => ({ key, name: NAME, decision: linked(id) })),
    };
    const plan = await night(t, r);
    expect(plan.targets).toEqual([{ playerId: id, key: "5001" }, { playerId: id, key: "5002" }]);
    const { players, sourceIds, questions } = await snapshot(t);
    expect(players[0].teamYears).toBeUndefined();
    expect(sourceIds).toEqual([]);
    expect(questions.map((q) => [q.targetId, q.kind === "playerIdentity" && q.sourceId?.value])).toEqual([
      [id, "5001"],
      [id, "5002"],
    ]);
    const asked = await snapshot(t);
    await night(t, r);
    expect(await snapshot(t)).toEqual(asked);
  });

  test("on two teams: the night's shared list stops each one the same way", async () => {
    const { t, sportId, ravens } = await world();
    const id = await seedPlayer(t, sportId);
    await roster(t, { teamId: ravens, nightShared: [id], rows: [{ key: "5001", name: NAME, decision: linked(id) }] });
    const { players, sourceIds, questions } = await snapshot(t);
    expect(players[0].teamYears).toBeUndefined();
    expect(sourceIds).toEqual([]);
    expect(questions).toHaveLength(1);
  });

  test("beside an id he already holds on the same roster: his own row is written, the new id is asked about", async () => {
    const { t, sportId, ravens } = await world();
    const id = await seedPlayer(t, sportId, { slots: [["espnMcbbAthleteId", "4001"]] });
    await night(t, {
      teamId: ravens,
      rows: [{ key: "4001", name: NAME }, { key: "5001", name: NAME, decision: linked(id) }],
    });
    expect(await stintsOf(t, id)).toEqual([{ teamId: ravens, fromYear: L - 1, toYear: L }]);
    expect(await idsIn(t, "espnMcbbAthleteId")).toEqual([[id, "4001"]]);
    expect((await snapshot(t)).questions).toHaveLength(1);
  });
});

describe("a new id that comes with no decision", () => {
  test("a name alone never links: the one player of that name is asked about", async () => {
    const { t, sportId, ravens } = await world();
    const id = await seedPlayer(t, sportId, { birthYear: 2007, teamYears: [{ teamId: ravens, fromYear: 2025, toYear: 2026 }] });
    for (const birthDate of [undefined, "2007-03-04"]) {
      await night(t, { teamId: ravens, rows: [{ key: "5001", name: NAME, ...(birthDate ? { birthDate } : {}) }] });
    }
    expect((await snapshot(t)).questions).toHaveLength(1);
    expect(await stintsOf(t, id)).toEqual([{ teamId: ravens, fromYear: 2025, toYear: 2026 }]);
    expect(await idsIn(t, "espnMcbbAthleteId")).toEqual([]);
  });

  test.each([
    ["mcbb", "espnWcbbAthleteId"],
    ["mcbb", "espnWnbaAthleteId"],
    ["wcbb", "espnMcbbAthleteId"],
    ["wcbb", "espnNbaAthleteId"],
  ] as const)("a %s row never meets a same-name player at the school who holds an %s", async (league, slot) => {
    const { t, sportId, ravens } = await world();
    await seedPlayer(t, sportId, { slots: [[slot, "5001"]], teamYears: [{ teamId: ravens, fromYear: 2025, toYear: 2026 }] });
    const out = await night(t, { league, teamId: ravens, rows: [{ key: "5001", name: NAME }] });
    expect(out.counts).toMatchObject({ playersCreated: 1 });
    const { players, questions } = await snapshot(t);
    expect(players).toHaveLength(2);
    expect(questions).toEqual([]);
  });
});

describe("the description of each league", () => {
  test.each([
    ["mcbb", "espnMcbbAthleteId", "hooprCollege", "womensBasketball"],
    ["wcbb", "espnWcbbAthleteId", "wehoopCollege", "mensBasketball"],
  ] as const)("%s", (league, rosterSlot, syncSource, candidateDrop) => {
    const source = collegeBasketballRosterSource(league);
    expect(source).toMatchObject({
      rosterSlot, syncSource, span: 1,
      newPeople: { by: "decision", proSlots: ["espnNbaAthleteId", "espnWnbaAthleteId"] },
    });
    expect(source.twinAnchorSlot).toBeUndefined();
    const team = "team" as Id<"teams">;
    expect(source.loaderRow({ key: "5001", name: NAME }, "9001", team, L)).toEqual({
      key: "5001",
      name: NAME,
      sourceId: { slot: rosterSlot, value: "5001" },
      sourceTeamIds: { slot: "espnCollegeBasketballTeamId", values: ["9001"] },
      candidateDrop,
      stints: [{ teamId: team, fromYear: L - 1, toYear: L }],
    });
  });
});

describe("head coaches over a two-year season", () => {
  const coach = (t: T, teamId: Id<"teams">, season = L) =>
    chunk(t, false, (ctx, loadStartedAt) =>
      applyCoachRows(ctx, collegeBasketballCoachSource("wcbb"), {
        plan: false,
        season,
        teamId,
        teamCode: "9001",
        loadStartedAt,
        entries: [{ key: "801", name: "Odette Marrowby" }],
      }),
    );

  test("a new coach gets {L-1, L}, the next season extends it, an earlier one extends it back, a rerun adds nothing", async () => {
    const { t, ravens } = await world();
    await coach(t, ravens);
    const [[id]] = (await idsIn(t, "espnWcbbCoachId")) as Array<[Id<"players">, string]>;
    const one = (fromYear: number, toYear: number) => [{ teamId: ravens, fromYear, toYear, role: "manager" }];
    expect(await stintsOf(t, id)).toEqual(one(L - 1, L));
    await coach(t, ravens, L + 1);
    expect(await stintsOf(t, id)).toEqual(one(L - 1, L + 1));
    await coach(t, ravens, L - 1);
    expect(await stintsOf(t, id)).toEqual(one(L - 2, L + 1));
    const settled = await snapshot(t);
    expect((await coach(t, ravens)).counts).toEqual({});
    expect(await snapshot(t)).toEqual(settled);
  });
});
