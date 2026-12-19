/**
 * NEO-907 (H5) - the shared roster writer's three hockey options, each off by
 * default:
 *  - `CoachSource.idBridge` (D4): a coach record's NHL player id finds the
 *    player he is;
 *  - `ApplyRosterRowsArgs.draft` (D6): a row with no stint, for a draft pick;
 *  - `SourceCoachEntry.run` (D5): a whole run of seasons as one stint, joined to
 *    the career the way production joins adjacent stints.
 * Invented names and ids only. The writers run in `t.run` with the source
 * descriptions the nightly will hand them.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import type { Doc, Id } from "../_generated/dataModel";
import { normalizePlayerName } from "../players";
import schema from "../schema";
import { normalizeTeamName } from "../teams";
import { decideNhlCoachBridge, NHL_COACH_SLOT, NHL_PLAYER_SLOT, planHockeyPlayerLinks } from "./hockeySync/identity";
import { planHockeyPerson } from "./hockeySync/people";
import { HOCKEY_SYNC_SPORT, hockeySportId } from "./hockeySync/sportRow";
import { linkPlayerSourceId } from "./playerSourceIds";
import type { PlayerSourceSlot } from "./sourceSlots";
import {
  applyCoachRows,
  applyRosterRows,
  classifyCoachRun,
  type ApplyCoachRowsArgs,
  type ApplyRosterRowsArgs,
  type CoachSource,
  type RosterSource,
  type SourceCoachEntry,
  type SourceRosterRow,
} from "./sourceRosterWrites";

const modules = (
  import.meta as unknown as { glob: (pattern: string) => Record<string, () => Promise<unknown>> }
).glob("../**/*.*s");

type T = ReturnType<typeof convexTest>;
type Stint = NonNullable<Doc<"players">["teamYears"]>[number];
const S = 2026;
const COACH = "Corwin Ashbell";
const MANAGER = "manager" as const;

/** A moment after every seed: a player made since the run began is one the loader never adopts by name. */
const nightStart = async () => {
  await new Promise((resolve) => setTimeout(resolve, 3));
  return Date.now();
};

const rosterSource = (): RosterSource => ({
  sport: HOCKEY_SYNC_SPORT,
  sportId: hockeySportId,
  syncSource: "nhl",
  rosterSlot: NHL_PLAYER_SLOT,
  teamSlot: "nhlTeamId",
  bridgeSlots: [],
  planLinks: (results, shared) => planHockeyPlayerLinks(NHL_PLAYER_SLOT, results, shared),
  planPerson: planHockeyPerson("nhl"),
});
const coachSource = (bridge: boolean): CoachSource => ({
  sport: HOCKEY_SYNC_SPORT,
  sportId: hockeySportId,
  syncSource: "nhl",
  coachSlot: NHL_COACH_SLOT,
  planLinks: (results, shared) => planHockeyPlayerLinks(NHL_COACH_SLOT, results, shared),
  ...(bridge ? { idBridge: { holderSlot: NHL_PLAYER_SLOT, decide: decideNhlCoachBridge } } : {}),
});

async function world() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const sport = (value: string) =>
      ctx.db.insert("selectorOptions", { level: "sport", value, platformData: {}, children: [], lastUpdated: 1 });
    const sportId = await sport("Hockey");
    const otherSportId = await sport("Baseball");
    const major = await ctx.db.insert("leagues", {
      name: "Invented Pros", nameNormalized: "invented pros", sportId, level: "major", lastUpdated: 1,
    });
    const team = (name: string, nhlTeamId: string) =>
      ctx.db.insert("teams", {
        name, nameNormalized: normalizeTeamName(name), sportId, leagueId: major, externalIds: { nhlTeamId }, lastUpdated: 1,
      });
    return {
      sportId,
      otherSportId,
      foxes: await team("Harbor Foxes", "21"),
      wrens: await team("Prairie Wrens", "22"),
    };
  });
  return { t, ...ids };
}

async function seedPlayer(
  t: T,
  sportId: Id<"selectorOptions">,
  extra: { name?: string; teamYears?: Stint[]; slots?: Array<[PlayerSourceSlot, string]>; birthDate?: string; birthYear?: number } = {},
) {
  return t.run(async (ctx) => {
    const { name = COACH, slots = [], ...rest } = extra;
    const id = await ctx.db.insert("players", {
      name, nameNormalized: normalizePlayerName(name), sportId, ...rest, lastUpdated: 1,
    });
    for (const [slot, value] of slots) await linkPlayerSourceId(ctx, id, slot, value);
    return id;
  });
}

const coaches = async (
  t: T,
  source: CoachSource,
  teamId: Id<"teams">,
  entries: SourceCoachEntry[],
  over: Partial<ApplyCoachRowsArgs> = {},
) =>
  nightStart().then((loadStartedAt) =>
    t.run(async (ctx) =>
      applyCoachRows(ctx, source, { plan: false, season: S, teamId, teamCode: "21", loadStartedAt, entries, ...over }),
    ),
  );
const roster = async (t: T, args: Omit<ApplyRosterRowsArgs, "loadStartedAt" | "season" | "plan"> & Partial<ApplyRosterRowsArgs>) =>
  nightStart().then((loadStartedAt) =>
    t.run(async (ctx) =>
      applyRosterRows(ctx, rosterSource(), { plan: false, season: S, loadStartedAt, ...args } as ApplyRosterRowsArgs),
    ),
  );

const snapshot = (t: T) =>
  t.run(async (ctx) => ({
    players: await ctx.db.query("players").collect(),
    sourceIds: await ctx.db.query("playerSourceIds").collect(),
    questions: await ctx.db.query("mlbSyncSuggestions").collect(),
  }));
const heldBy = async (t: T, id: Id<"players">) =>
  (await snapshot(t)).sourceIds.filter((r) => r.playerId === id).map((r) => [r.slot, r.value]).sort();

const coach = (over: Partial<SourceCoachEntry> = {}): SourceCoachEntry => ({
  key: "5001",
  name: COACH,
  bridgeId: "8999001",
  ...over,
});

// ---------------------------------------------------------------------------
// D4: the coach id bridge
// ---------------------------------------------------------------------------

describe("the coach id bridge (D4)", () => {
  test("a coach who also played is the one player, with both roles and both ids; a rerun writes nothing", async () => {
    const { t, sportId, foxes, wrens } = await world();
    const played: Stint = { teamId: wrens, fromYear: 1995, toYear: 2002 };
    const id = await seedPlayer(t, sportId, { teamYears: [played], slots: [[NHL_PLAYER_SLOT, "8999001"]], birthDate: "1972-03-04" });
    expect(await coaches(t, coachSource(true), foxes, [coach()])).toMatchObject({
      counts: { stintsAdded: 1 },
      consumed: 1,
    });
    const after = await snapshot(t);
    expect(after.players).toHaveLength(1);
    expect(after.questions).toEqual([]);
    expect(after.players[0].teamYears).toEqual(
      expect.arrayContaining([played, { teamId: foxes, fromYear: S, toYear: S, role: MANAGER }]),
    );
    expect(after.players[0].teamYears).toHaveLength(2);
    expect(await heldBy(t, id)).toEqual([[NHL_COACH_SLOT, "5001"], [NHL_PLAYER_SLOT, "8999001"]]);
    expect(await coaches(t, coachSource(true), foxes, [coach()])).toMatchObject({ counts: {}, consumed: 1 });
    expect(await snapshot(t)).toEqual(after);
  });

  test("off: the same coach beside a same-name player is the ordinary name question, nothing linked", async () => {
    const { t, sportId, foxes } = await world();
    const id = await seedPlayer(t, sportId, { slots: [[NHL_PLAYER_SLOT, "8999001"]] });
    await coaches(t, coachSource(false), foxes, [coach()]);
    const after = await snapshot(t);
    expect(after.players).toHaveLength(1);
    expect(after.questions).toMatchObject([{ kind: "playerIdentity", targetId: id, sourceId: { slot: NHL_COACH_SLOT, value: "5001" } }]);
    expect(await heldBy(t, id)).toEqual([[NHL_PLAYER_SLOT, "8999001"]]);
  });

  test("off: an entry's bridge id is not read, so a coach with another name is created beside the player", async () => {
    const { t, sportId, foxes } = await world();
    await seedPlayer(t, sportId, { name: "Tobias Fennimore", slots: [[NHL_PLAYER_SLOT, "8999001"]] });
    await coaches(t, coachSource(false), foxes, [coach()]);
    expect((await snapshot(t)).players).toHaveLength(2);
  });

  test("an alias of the player agrees with the coach's name", async () => {
    const { t, sportId, foxes } = await world();
    const id = await seedPlayer(t, sportId, {
      name: "Cory Ashbell", slots: [[NHL_PLAYER_SLOT, "8999001"]],
    });
    await t.run(async (ctx) => ctx.db.patch(id, { aliases: [COACH] }));
    await coaches(t, coachSource(true), foxes, [coach()]);
    const after = await snapshot(t);
    expect(after.players).toHaveLength(1);
    expect(await heldBy(t, id)).toContainEqual([NHL_COACH_SLOT, "5001"]);
  });

  test("a holder whose name disagrees is a question on him, and nothing is written", async () => {
    const { t, sportId, foxes } = await world();
    const id = await seedPlayer(t, sportId, { name: "Tobias Fennimore", slots: [[NHL_PLAYER_SLOT, "8999001"]] });
    const before = (await snapshot(t)).players;
    const out = await coaches(t, coachSource(true), foxes, [coach({ birthDate: "1970-02-03" })]);
    expect(out.counts).toMatchObject({ suggestionsRaised: 1 });
    const after = await snapshot(t);
    expect(after.players).toEqual(before);
    expect(after.sourceIds).toHaveLength(1);
    expect(after.questions).toMatchObject([
      {
        kind: "playerIdentity", targetId: id, reason: "nameTie", syncSource: "nhl", season: S, source: "manager",
        sourceId: { slot: NHL_COACH_SLOT, value: "5001" }, mlbName: COACH, mlbBirthDate: "1970-02-03", rosterTeamId: foxes,
      },
    ]);
  });

  test("two holders of the player id are a question on the lowest, the other listed, never a pick", async () => {
    const { t, sportId, foxes } = await world();
    const first = await seedPlayer(t, sportId, { slots: [[NHL_PLAYER_SLOT, "8999001"]] });
    const second = await seedPlayer(t, sportId);
    // The writer never gives one id to two players, so a second holder is built by hand.
    await t.run(async (ctx) => ctx.db.insert("playerSourceIds", { playerId: second, slot: NHL_PLAYER_SLOT, value: "8999001" }));
    await coaches(t, coachSource(true), foxes, [coach()]);
    const after = await snapshot(t);
    expect(after.players).toHaveLength(2);
    expect(after.questions).toHaveLength(1);
    const [lowest, other] = [first, second].sort();
    expect(after.questions[0]).toMatchObject({ reason: "nameTie", targetId: lowest, otherPlayerIds: [other] });
    expect(after.sourceIds.filter((r) => r.slot === NHL_COACH_SLOT)).toEqual([]);
  });

  test("a holder outside hockey is a question keyed by the player id he holds, whatever his name", async () => {
    const { t, otherSportId, foxes } = await world();
    const id = await seedPlayer(t, otherSportId, { slots: [[NHL_PLAYER_SLOT, "8999001"]] });
    const before = (await snapshot(t)).players;
    await coaches(t, coachSource(true), foxes, [coach()]);
    const after = await snapshot(t);
    expect(after.players).toEqual(before);
    expect(after.questions).toMatchObject([
      {
        kind: "playerIdentity", targetId: id, reason: "holderOutsideSport", syncSource: "nhl", source: "manager",
        sourceId: { slot: NHL_PLAYER_SLOT, value: "8999001" }, rosterTeamId: foxes,
      },
    ]);
    expect(after.sourceIds.filter((r) => r.slot === NHL_COACH_SLOT)).toEqual([]);
  });

  test("no player id on the record, or nobody holding it, leaves him to the ordinary rules: created", async () => {
    const { t, foxes } = await world();
    await coaches(t, coachSource(true), foxes, [coach({ bridgeId: null }), coach({ key: "5002", name: "Rowan Pettibone", bridgeId: "8999002" }), coach({ key: "5003", name: "Maple Thistlewood", bridgeId: undefined })]);
    const after = await snapshot(t);
    expect(after.players.map((p) => p.name).sort()).toEqual(["Corwin Ashbell", "Maple Thistlewood", "Rowan Pettibone"]);
    expect(after.questions).toEqual([]);
    expect(after.sourceIds.map((r) => r.slot)).toEqual([NHL_COACH_SLOT, NHL_COACH_SLOT, NHL_COACH_SLOT]);
  });

  test("a coach NB already holds by his own id is not bridged: the player id is never read", async () => {
    const { t, sportId, foxes } = await world();
    const mine = await seedPlayer(t, sportId, { slots: [[NHL_COACH_SLOT, "5001"]] });
    await seedPlayer(t, sportId, { name: "Tobias Fennimore", slots: [[NHL_PLAYER_SLOT, "8999001"]] });
    await coaches(t, coachSource(true), foxes, [coach()]);
    const after = await snapshot(t);
    expect(after.questions).toEqual([]);
    expect(after.players.find((p) => p._id === mine)?.teamYears).toEqual([{ teamId: foxes, fromYear: S, toYear: S, role: MANAGER }]);
  });

  test("a bridged coach whose manager stint already holds the season still gets his id attached, and a season next to it extends it", async () => {
    const { t, sportId, foxes } = await world();
    const id = await seedPlayer(t, sportId, {
      slots: [[NHL_PLAYER_SLOT, "8999001"]],
      teamYears: [{ teamId: foxes, fromYear: 2020, toYear: S - 1, role: MANAGER }],
    });
    expect(await coaches(t, coachSource(true), foxes, [coach()])).toMatchObject({ counts: { stintsExtended: 1 } });
    expect((await snapshot(t)).players[0].teamYears).toEqual([{ teamId: foxes, fromYear: 2020, toYear: S, role: MANAGER }]);
    expect(await heldBy(t, id)).toContainEqual([NHL_COACH_SLOT, "5001"]);

    const other = await world();
    const held = await seedPlayer(other.t, other.sportId, {
      slots: [[NHL_PLAYER_SLOT, "8999001"]],
      teamYears: [{ teamId: other.foxes, fromYear: 2020, toYear: S, role: MANAGER }],
    });
    expect(await coaches(other.t, coachSource(true), other.foxes, [coach()])).toMatchObject({ counts: {} });
    expect(await heldBy(other.t, held)).toContainEqual([NHL_COACH_SLOT, "5001"]);
  });

  test("plan and apply agree, and a plan writes no player", async () => {
    const seed = async () => {
      const w = await world();
      await seedPlayer(w.t, w.sportId, { slots: [[NHL_PLAYER_SLOT, "8999001"]] });
      await seedPlayer(w.t, w.otherSportId, { name: "Rowan Pettibone", slots: [[NHL_PLAYER_SLOT, "8999002"]] });
      return w;
    };
    const entries = [
      coach(),
      coach({ key: "5002", name: "Rowan Pettibone", bridgeId: "8999002" }),
      coach({ key: "5003", name: "Maple Thistlewood", bridgeId: "8999003" }),
    ];
    const a = await seed();
    const before = await snapshot(a.t);
    const plan = await coaches(a.t, coachSource(true), a.foxes, entries, { plan: true });
    const planned = await snapshot(a.t);
    expect(planned.players).toEqual(before.players);
    expect(planned.sourceIds).toEqual(before.sourceIds);
    const b = await seed();
    const apply = await coaches(b.t, coachSource(true), b.foxes, entries);
    expect(apply.counts).toEqual(plan.counts);
    expect(apply.consumed).toBe(plan.consumed);
    expect(plan).toMatchObject({ createdKeys: ["5003"], askedKeys: ["5002"] });
    expect(apply.counts).toMatchObject({ stintsAdded: 2, playersCreated: 1, suggestionsRaised: 1 });
  });
});

// ---------------------------------------------------------------------------
// D6: a draftee row
// ---------------------------------------------------------------------------

describe("a draftee row (D6)", () => {
  const pick = (over: Partial<SourceRosterRow> = {}): SourceRosterRow => ({
    key: "8999010", fullName: "Zed Quillfeather", birthDate: "2008-05-06", ...over,
  });
  const drafts = (t: T, rows: SourceRosterRow[], over: Partial<ApplyRosterRowsArgs> = {}) =>
    roster(t, { draft: true, rows, ...over } as never);

  test("a pick NB holds nobody for is created with his birth date and no stint; a rerun writes nothing", async () => {
    const { t } = await world();
    expect(await drafts(t, [pick()])).toMatchObject({ counts: { playersCreated: 1 }, consumed: 1 });
    const after = await snapshot(t);
    expect(after.players).toHaveLength(1);
    expect(after.players[0]).toMatchObject({ name: "Zed Quillfeather", birthDate: "2008-05-06" });
    expect(after.players[0].teamYears ?? []).toEqual([]);
    expect(after.sourceIds).toMatchObject([{ slot: NHL_PLAYER_SLOT, value: "8999010" }]);
    expect(after.questions).toEqual([]);
    const again = await drafts(t, [pick()]);
    expect(again.counts).toEqual({});
    expect(await snapshot(t)).toEqual(after);
  });

  test("the plan counts what the apply does, no stint among it", async () => {
    const { t } = await world();
    const plan = await drafts(t, [pick()], { plan: true });
    expect(plan).toMatchObject({ counts: { playersCreated: 1 }, createdKeys: ["8999010"] });
    expect(plan.counts.stintsAdded).toBeUndefined();
    expect((await snapshot(t)).players).toEqual([]);
    expect((await drafts(t, [pick()])).counts).toEqual(plan.counts);
  });

  test("a later chunk of a plan sees him as already planned, and still adds no stint", async () => {
    const { t, foxes } = await world();
    const planned = await drafts(t, [pick()], { plan: true, plannedKeys: ["8999010"] });
    expect(planned.counts).toEqual({});
    // The same key on a roster row (a stint) counts one.
    const rostered = await roster(t, { teamId: foxes, teamCode: "21", rows: [pick()], plan: true, plannedKeys: ["8999010"] });
    expect(rostered.counts).toEqual({ stintsAdded: 1 });
  });

  test("a same-name player with a major-league stint is a question without a team, never an adopt", async () => {
    const { t, sportId, foxes } = await world();
    const vet = await seedPlayer(t, sportId, {
      name: "Zed Quillfeather", birthYear: 2008, teamYears: [{ teamId: foxes, fromYear: 2018, toYear: 2020 }],
    });
    const out = await drafts(t, [pick()]);
    expect(out.counts).toMatchObject({ suggestionsRaised: 1, held: 1 });
    const after = await snapshot(t);
    expect(after.players).toHaveLength(1);
    expect(after.sourceIds).toEqual([]);
    expect(after.questions).toHaveLength(1);
    const q = after.questions[0];
    expect(q).toMatchObject({
      kind: "playerIdentity", targetId: vet, syncSource: "nhl", source: "draft", sourceId: { slot: NHL_PLAYER_SLOT, value: "8999010" },
    });
    expect("rosterTeamId" in q ? q.rosterTeamId : undefined).toBeUndefined();
  });

  test("a pick NB already holds by his id keeps his career, and his missing birth date is filled", async () => {
    const { t, sportId, foxes } = await world();
    const career: Stint[] = [{ teamId: foxes, fromYear: 2024, toYear: 2025 }];
    const id = await seedPlayer(t, sportId, { name: "Zed Quillfeather", slots: [[NHL_PLAYER_SLOT, "8999010"]], teamYears: career });
    const out = await drafts(t, [pick()]);
    expect(out.counts).toMatchObject({ birthDatesFilled: 1 });
    expect(out.counts.stintsAdded).toBeUndefined();
    expect(out.counts.stintsExtended).toBeUndefined();
    const after = await snapshot(t);
    expect(after.players).toHaveLength(1);
    expect(after.players[0]).toMatchObject({ _id: id, birthDate: "2008-05-06", teamYears: career });
    expect((await drafts(t, [pick()])).counts).toEqual({});
  });

  test("off: the same row with a team adds the season to the player NB holds", async () => {
    const { t, sportId, foxes } = await world();
    await seedPlayer(t, sportId, { name: "Zed Quillfeather", slots: [[NHL_PLAYER_SLOT, "8999010"]] });
    const out = await roster(t, { teamId: foxes, teamCode: "21", rows: [pick()] });
    expect(out.counts).toMatchObject({ stintsAdded: 1 });
    expect((await snapshot(t)).players[0].teamYears).toEqual([{ teamId: foxes, fromYear: S, toYear: S }]);
  });
});

// ---------------------------------------------------------------------------
// D5: a whole run of seasons
// ---------------------------------------------------------------------------

describe("classifyCoachRun", () => {
  const team = "teamA" as Id<"teams">;
  const other = "teamB" as Id<"teams">;
  const run = (fromYear: number, toYear: number) => ({ teamId: team, fromYear, toYear, role: MANAGER });
  const mgr = (fromYear: number, toYear?: number, teamId = team): Stint => ({
    teamId, fromYear, ...(toYear !== undefined ? { toYear } : {}), role: MANAGER,
  });
  const joined = (career: Stint[], r: ReturnType<typeof run>) => {
    const out = classifyCoachRun(career, r);
    return out.kind === "join" ? out.career : out;
  };

  test("a run on a career with nothing of his on that team is new", () => {
    expect(classifyCoachRun([], run(2000, 2008))).toEqual({ kind: "new" });
    expect(classifyCoachRun([mgr(1980, 1990)], run(2000, 2008))).toEqual({ kind: "new" });
    expect(classifyCoachRun([mgr(1990, 1997)], run(2000, 2008))).toEqual({ kind: "new" });
  });

  test("another team, and a playing stint on this team, are not his manager stint", () => {
    expect(classifyCoachRun([mgr(2000, 2008, other), { teamId: team, fromYear: 2000, toYear: 2008 }], run(2000, 2008))).toEqual({ kind: "new" });
  });

  test("a run that meets a stint extends it, from either side, and bridges two", () => {
    expect(joined([mgr(1990, 1999)], run(2000, 2008))).toEqual([mgr(1990, 2008)]);
    expect(joined([mgr(2009, 2012)], run(2000, 2008))).toEqual([mgr(2000, 2012)]);
    expect(joined([mgr(1990, 1999), mgr(2009)], run(2000, 2008))).toEqual([mgr(1990)]);
    expect(joined([mgr(1990, 1999), mgr(2009, 2012)], run(2000, 2008))).toEqual([mgr(1990, 2012)]);
  });

  test("a run that overlaps a stint widens it; one that sits inside it is already there", () => {
    expect(joined([mgr(2000, 2003)], run(2000, 2008))).toEqual([mgr(2000, 2008)]);
    expect(joined([mgr(2005, 2012)], run(2000, 2008))).toEqual([mgr(2000, 2012)]);
    expect(classifyCoachRun([mgr(1999, 2010)], run(2000, 2008))).toEqual({ kind: "present" });
    expect(classifyCoachRun([mgr(2000, 2008)], run(2000, 2008))).toEqual({ kind: "present" });
    expect(classifyCoachRun([mgr(1999)], run(2000, 2008))).toEqual({ kind: "present" });
  });

  test("an open stint stays open, and what is stored is never shortened or re-dated", () => {
    expect(joined([mgr(2005)], run(2000, 2008))).toEqual([mgr(2000)]);
    expect(joined([mgr(1990, 2020), mgr(2022)], run(2019, 2030))).toEqual([mgr(1990)]);
    const cover = [mgr(2001, 2003), mgr(2004, 2007)];
    expect(classifyCoachRun(cover, run(2002, 2006))).toEqual({ kind: "present" });
    for (const [career, r] of [
      [[mgr(2000, 2003)], run(2001, 2002)],
      [[mgr(2000, 2003)], run(2002, 2009)],
      [[mgr(2005, 2009)], run(1999, 2006)],
    ] as const) {
      const out = joined([...career], r);
      if (Array.isArray(out)) {
        for (const s of career) {
          expect(out.some((o) => o.fromYear! <= s.fromYear! && (o.toYear === undefined || o.toYear >= s.toYear!))).toBe(true);
        }
      }
    }
  });

  test("an undated manager stint of that team is the same stint, as production reads it", () => {
    expect(classifyCoachRun([{ teamId: team, role: MANAGER }], run(2000, 2008))).toEqual({ kind: "present" });
  });

  test("a stint with a year between is not met", () => {
    expect(classifyCoachRun([mgr(1990, 1998)], run(2000, 2008))).toEqual({ kind: "new" });
    expect(classifyCoachRun([mgr(2010, 2012)], run(2000, 2008))).toEqual({ kind: "new" });
  });

  test("other stints and their order are kept; the input is not changed", () => {
    const career: Stint[] = [{ teamId: other, fromYear: 1980, toYear: 1985 }, mgr(1990, 1999), mgr(2009, 2012)];
    const copy = JSON.parse(JSON.stringify(career));
    expect(joined(career, run(2000, 2008))).toEqual([{ teamId: other, fromYear: 1980, toYear: 1985 }, mgr(1990, 2012)]);
    expect(career).toEqual(copy);
  });
});

describe("a whole run of coached seasons (D5)", () => {
  const run = (fromYear: number, toYear: number) => ({ fromYear, toYear });

  test("2000-2008 over the 2004-05 lockout is one stint for a coach NB did not hold; a rerun writes nothing", async () => {
    const { t, foxes } = await world();
    const entries = [coach({ bridgeId: null, run: run(2000, 2008) })];
    expect(await coaches(t, coachSource(true), foxes, entries)).toMatchObject({ counts: { playersCreated: 1, stintsAdded: 1 } });
    const after = await snapshot(t);
    expect(after.players[0].teamYears).toEqual([{ teamId: foxes, fromYear: 2000, toYear: 2008, role: MANAGER }]);
    expect((await coaches(t, coachSource(true), foxes, entries)).counts).toEqual({});
    expect(await snapshot(t)).toEqual(after);
  });

  test("a coach NB holds by his id and who has no such stint gets the run added", async () => {
    const { t, sportId, foxes, wrens } = await world();
    const id = await seedPlayer(t, sportId, { slots: [[NHL_COACH_SLOT, "5001"]], teamYears: [{ teamId: wrens, fromYear: 1990, toYear: 1995, role: MANAGER }] });
    expect(await coaches(t, coachSource(true), foxes, [coach({ run: run(2000, 2008) })])).toMatchObject({ counts: { stintsAdded: 1 } });
    const after = await snapshot(t);
    expect(after.players.find((p) => p._id === id)?.teamYears).toHaveLength(2);
    expect(after.players).toHaveLength(1);
  });

  test.each([
    ["meets the end of a stint", [{ fromYear: 1995, toYear: 1999 }], [{ fromYear: 1995, toYear: 2008 }], { stintsExtended: 1 }],
    ["meets the start of a stint", [{ fromYear: 2009, toYear: 2012 }], [{ fromYear: 2000, toYear: 2012 }], { stintsExtended: 1 }],
    ["bridges two", [{ fromYear: 1995, toYear: 1999 }, { fromYear: 2009, toYear: 2012 }], [{ fromYear: 1995, toYear: 2012 }], { stintsExtended: 1 }],
    ["overlaps the end of a stint", [{ fromYear: 2000, toYear: 2003 }], [{ fromYear: 2000, toYear: 2008 }], { stintsExtended: 1 }],
    ["sits inside a stint", [{ fromYear: 1999, toYear: 2010 }], [{ fromYear: 1999, toYear: 2010 }], {}],
  ])("a run that %s", async (_, existing, wanted, counts) => {
    const { t, sportId, foxes } = await world();
    const id = await seedPlayer(t, sportId, {
      slots: [[NHL_COACH_SLOT, "5001"]],
      teamYears: existing.map((s) => ({ teamId: foxes, ...s, role: MANAGER })),
    });
    const entries = [coach({ run: run(2000, 2008) })];
    const plan = await coaches(t, coachSource(true), foxes, entries, { plan: true });
    const before = await snapshot(t);
    expect(before.players[0].teamYears).toEqual(existing.map((s) => ({ teamId: foxes, ...s, role: MANAGER })));
    const apply = await coaches(t, coachSource(true), foxes, entries);
    expect(apply.counts).toEqual(counts);
    expect(plan.counts).toEqual(counts);
    const after = await snapshot(t);
    expect(after.players.find((p) => p._id === id)?.teamYears).toEqual(wanted.map((s) => ({ teamId: foxes, ...s, role: MANAGER })));
    expect((await coaches(t, coachSource(true), foxes, entries)).counts).toEqual({});
    expect(await snapshot(t)).toEqual(after);
  });

  test("a bridged coach's run joins the career he has, and his id is attached", async () => {
    const { t, sportId, foxes, wrens } = await world();
    const played: Stint = { teamId: wrens, fromYear: 1995, toYear: 2002 };
    const id = await seedPlayer(t, sportId, {
      slots: [[NHL_PLAYER_SLOT, "8999001"]],
      teamYears: [played, { teamId: foxes, fromYear: 2000, toYear: 2003, role: MANAGER }],
    });
    expect(await coaches(t, coachSource(true), foxes, [coach({ run: run(2000, 2008) })])).toMatchObject({
      counts: { stintsExtended: 1 },
    });
    const after = await snapshot(t);
    expect(after.players).toHaveLength(1);
    expect(after.players[0].teamYears).toEqual(
      expect.arrayContaining([played, { teamId: foxes, fromYear: 2000, toYear: 2008, role: MANAGER }]),
    );
    expect(after.players[0].teamYears).toHaveLength(2);
    expect(await heldBy(t, id)).toContainEqual([NHL_COACH_SLOT, "5001"]);
    expect((await coaches(t, coachSource(true), foxes, [coach({ run: run(2000, 2008) })])).counts).toEqual({});
  });

  test("a run beside his playing years on the team asks once, naming the first year of the overlap", async () => {
    const { t, sportId, foxes } = await world();
    await seedPlayer(t, sportId, {
      slots: [[NHL_COACH_SLOT, "5001"]],
      teamYears: [{ teamId: foxes, fromYear: 2003, toYear: 2005 }],
    });
    await coaches(t, coachSource(true), foxes, [coach({ run: run(2000, 2008) })]);
    const { questions } = await snapshot(t);
    expect(questions).toMatchObject([{ kind: "managerPlayingOverlap", teamId: foxes, season: 2003 }]);
  });

  test("a run that is not whole years in order is held, never written", async () => {
    const { t, foxes } = await world();
    const out = await coaches(t, coachSource(true), foxes, [
      coach({ bridgeId: null, run: run(2008, 2000) }),
      coach({ key: "5002", name: "Rowan Pettibone", bridgeId: null, run: run(2000.5, 2008) }),
    ]);
    expect(out.counts).toEqual({ held: 2 });
    expect((await snapshot(t)).players).toEqual([]);
  });

  test("off: an entry with no run is the season stint, exactly as before", async () => {
    const { t, foxes } = await world();
    await coaches(t, coachSource(false), foxes, [coach({ bridgeId: null })]);
    expect((await snapshot(t)).players[0].teamYears).toEqual([{ teamId: foxes, fromYear: S, toYear: S, role: MANAGER }]);
  });
});
