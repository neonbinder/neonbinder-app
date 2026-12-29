/**
 * NEO-956 — the armed bulk loader learns ESPN's soccer slots.
 *
 * Players: `espnSoccerAthleteId` (men), `espnWomensSoccerAthleteId` (women),
 * player side table, one id per person. Teams: `espnSoccerTeamId`
 * (`teams.externalIds`, text), one slot for men's and women's clubs, which are
 * separate rows. A team list in it is tested against the soccer world.
 * `candidateDrop` names the gender a row is NOT.
 *
 * As in `bulkLoad.basketballSlots.test.ts`, a missed team slot is text too and
 * typecheck cannot see it: each place it belongs has a case here.
 *
 * Invented names and ids only.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { soccerStintsFitCareer, type CandidateDrop, type ReadStintTeamFacts } from "./bulkLoad";
import { normalizeTeamName } from "./teams";
import { normalizeLeagueName } from "./leagues";
import { normalizePlayerName } from "./players";
import type { PlayerSourceSlot } from "./lib/sourceSlots";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const CONFIRM = "BULK_LOAD" as const;
const SPORT = "Soccer";
const NAME = "Alex Quillfeather";
const BORN = 2001;
const SEASON = { fromYear: 2026, toYear: 2026 };
type T = ReturnType<typeof convexTest>;

afterEach(() => vi.unstubAllEnvs());

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function epoch(): Promise<number> {
  await sleep(5);
  const e = Date.now();
  await sleep(5);
  return e;
}

async function seedTeam(
  t: T,
  sportId: Id<"selectorOptions">,
  parts: {
    location?: string;
    name: string;
    years?: { from: number; to?: number };
    leagueId?: Id<"leagues">;
    espnId?: string;
  },
) {
  const full = parts.location ? `${parts.location} ${parts.name}` : parts.name;
  return t.run(async (ctx) =>
    ctx.db.insert("teams", {
      name: parts.name,
      ...(parts.location ? { location: parts.location } : {}),
      nameNormalized: normalizeTeamName(full),
      sportId,
      ...(parts.years ? { yearsActive: parts.years } : {}),
      ...(parts.leagueId ? { leagueId: parts.leagueId } : {}),
      ...(parts.espnId ? { externalIds: { espnSoccerTeamId: parts.espnId } } : {}),
      lastUpdated: 1_700_000_000_000,
    }),
  );
}

async function world() {
  const t = convexTest(schema, modules);
  vi.stubEnv("ALLOW_BULK_LOAD", "true");
  const sportId = await t.run(async (ctx) =>
    ctx.db.insert("selectorOptions", {
      level: "sport",
      value: SPORT,
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    }),
  );
  const league = (name: string, level: "major" | "minor") =>
    t.run(async (ctx) =>
      ctx.db.insert("leagues", {
        name,
        nameNormalized: normalizeLeagueName(name),
        sportId,
        level,
        lastUpdated: 1_700_000_000_000,
      }),
    );
  const menLeague = await league("Invented Premier Division", "major");
  const womenLeague = await league("Invented Women's Super Division", "major");
  const lowerLeague = await league("Invented Second Division", "minor");
  const men = await seedTeam(t, sportId, { location: "Hollow", name: "Ravens", leagueId: menLeague, espnId: "9400001" });
  const men2 = await seedTeam(t, sportId, { location: "Stonehollow", name: "Marlins", leagueId: menLeague, espnId: "9400002" });
  const women = await seedTeam(t, sportId, { location: "Hollow", name: "Ravens Women", leagueId: womenLeague, espnId: "9400011" });
  const unlinked = await seedTeam(t, sportId, { location: "Brightwater", name: "Otters", leagueId: menLeague });
  const lower = await seedTeam(t, sportId, { location: "Sunridge", name: "Comets", leagueId: lowerLeague });
  return { t, sportId, menLeague, womenLeague, men, men2, women, unlinked, lower };
}

/** A player, with side-table slots attached the way the owner module stores them. */
async function seedPlayer(
  t: T,
  sportId: Id<"selectorOptions">,
  extra: {
    name?: string;
    birthYear?: number | null;
    slots?: Partial<Record<PlayerSourceSlot, string>>;
    teams?: Id<"teams">[];
  } = {},
) {
  const name = extra.name ?? NAME;
  return t.run(async (ctx) => {
    const id = await ctx.db.insert("players", {
      name,
      nameNormalized: normalizePlayerName(name),
      sportId,
      ...(extra.birthYear === null ? {} : { birthYear: extra.birthYear ?? BORN }),
      ...(extra.teams ? { teamYears: extra.teams.map((teamId) => ({ teamId, fromYear: 2024, toYear: 2025 })) } : {}),
      lastUpdated: 1_700_000_000_000,
    });
    for (const [slot, value] of Object.entries(extra.slots ?? {})) {
      await ctx.db.insert("playerSourceIds", { playerId: id, slot: slot as PlayerSourceSlot, value });
    }
    return id;
  });
}

const player = (t: T, id: Id<"players">) => t.run(async (ctx) => ctx.db.get(id));
const team = (t: T, id: Id<"teams">) => t.run(async (ctx) => ctx.db.get(id));
const allPlayers = (t: T) => t.run(async (ctx) => ctx.db.query("players").collect());
const sourceRows = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.query("playerSourceIds").collect())
      .map((r) => ({ playerId: r.playerId, slot: r.slot, value: r.value }))
      .sort((a, b) => `${a.slot}${a.value}`.localeCompare(`${b.slot}${b.value}`)),
  );
/** Every document the loader could touch, to show a rerun wrote nothing. */
const snapshot = (t: T) =>
  t.run(async (ctx) => ({
    players: await ctx.db.query("players").collect(),
    teams: await ctx.db.query("teams").collect(),
    ids: await ctx.db.query("playerSourceIds").collect(),
  }));

type PlayerIn = {
  key: string;
  name: string;
  birthYear?: number;
  sourceId?: { slot: PlayerSourceSlot; value: string };
  sourceTeamIds?: { slot: "espnSoccerTeamId"; values: string[] };
  candidateDrop?: CandidateDrop;
  stints?: Array<{ teamId: Id<"teams">; fromYear: number; toYear: number }>;
};
const callArgs = (loadStartedAt: number, rows: PlayerIn[]) => ({
  confirm: CONFIRM,
  sport: SPORT,
  loadStartedAt,
  players: rows.map((r) => ({ ...r, stints: r.stints ?? [] })),
});
const players = async (t: T, rows: PlayerIn[]) =>
  t.mutation(internal.bulkLoad.upsertPlayers, callArgs(await epoch(), rows));
const previewPlayers = async (t: T, rows: PlayerIn[]) =>
  t.query(internal.bulkLoad.previewPlayers, callArgs(await epoch(), rows));

type TeamIn = {
  key: string;
  location?: string;
  name: string;
  yearsActive?: { from: number; to?: number };
  sourceId?: { slot: "espnSoccerTeamId"; value: string };
  aliases?: string[];
  league?: string;
  decision?: { create: true };
};
const teamArgs = (rows: TeamIn[]) => ({ confirm: CONFIRM, sport: SPORT, teams: rows });
const teams = (t: T, rows: TeamIn[]) => t.mutation(internal.bulkLoad.upsertTeams, teamArgs(rows));

const menId = (value: string) => ({ slot: "espnSoccerAthleteId" as const, value });
const womenId = (value: string) => ({ slot: "espnWomensSoccerAthleteId" as const, value });
const clubs = (...values: string[]) => ({ slot: "espnSoccerTeamId" as const, values });
const clubId = (value: string) => ({ slot: "espnSoccerTeamId" as const, value });

/** A men's and a women's row, each naming the other gender. */
const GENDERS = {
  men: { drop: "womensSoccer", own: "espnSoccerAthleteId", other: "espnWomensSoccerAthleteId" },
  women: { drop: "mensSoccer", own: "espnWomensSoccerAthleteId", other: "espnSoccerAthleteId" },
} as const;
type Gender = keyof typeof GENDERS;
const BOTH: Gender[] = ["men", "women"];

const rowOf = (gender: Gender, over: Partial<PlayerIn> = {}): PlayerIn => ({
  key: gender,
  name: NAME,
  birthYear: BORN,
  sourceId: { slot: GENDERS[gender].own, value: "9500001" },
  candidateDrop: GENDERS[gender].drop,
  ...over,
});

// ---------------------------------------------------------------------------
// Players
// ---------------------------------------------------------------------------

describe("ESPN soccer player slots", () => {
  test("a create attaches each slot's id in the side table, never in externalIds", async () => {
    const { t } = await world();
    const out = await players(t, [
      { key: "m", name: "Zed Quillfeather", birthYear: 1999, sourceId: menId("9100001") },
      { key: "w", name: "Orin Vasquell", birthYear: 2000, sourceId: womenId("9100002") },
    ]);
    expect(out.results.map((r) => r.status)).toEqual(["created", "created"]);
    const [m, w] = out.results.map((r) => r.playerId!);
    expect((await player(t, m))?.externalIds).toBeUndefined();
    expect(await sourceRows(t)).toEqual([
      { playerId: m, slot: "espnSoccerAthleteId", value: "9100001" },
      { playerId: w, slot: "espnWomensSoccerAthleteId", value: "9100002" },
    ]);
  });

  test.each(BOTH)("a %s's row is matched by its slot first, under another spelling", async (gender) => {
    const { t, sportId } = await world();
    const slot = GENDERS[gender].own;
    const id = await seedPlayer(t, sportId, { slots: { [slot]: "9500001" } });
    const out = await players(t, [rowOf(gender, { name: "A. Quillfeather", birthYear: undefined })]);
    expect(out.results[0]).toMatchObject({
      playerId: id,
      status: "adopted",
      matchedBy: slot,
      birthYearCheck: slot,
    });
    expect(await allPlayers(t)).toHaveLength(1);
    expect(await sourceRows(t)).toHaveLength(1);
  });

  test.each(BOTH)("a %s's row adopted by name and birth year fills the slot", async (gender) => {
    const { t, sportId } = await world();
    const id = await seedPlayer(t, sportId);
    const out = await players(t, [rowOf(gender)]);
    expect(out.results[0]).toMatchObject({
      playerId: id,
      status: "adopted",
      matchedBy: "name",
      filled: [GENDERS[gender].own],
    });
    expect(await sourceRows(t)).toEqual([{ playerId: id, slot: GENDERS[gender].own, value: "9500001" }]);
  });

  test.each(BOTH)("a %s's row whose namesake holds another id of its own slot is reported, never relinked", async (gender) => {
    const { t, sportId } = await world();
    const slot = GENDERS[gender].own;
    const id = await seedPlayer(t, sportId, { slots: { [slot]: "9500009" } });
    const out = await players(t, [rowOf(gender)]);
    expect(out.results[0]).toMatchObject({
      playerId: null,
      status: "ambiguous",
      disagreements: [{ field: slot, nb: "9500009", mlb: "9500001" }],
    });
    expect(await sourceRows(t)).toEqual([{ playerId: id, slot, value: "9500009" }]);
  });

  test("a bad value is refused naming the row and the slot, not the value", async () => {
    const { t } = await world();
    for (const bad of ["0", "09100001", "9100001.0", " 91", ""]) {
      await expect(
        players(t, [{ key: "bad", name: "Padded", sourceId: womenId(bad) }]),
      ).rejects.toThrow(/The ESPN women's soccer athlete id for "bad" is not valid/);
      await expect(
        players(t, [{ key: "bad", name: "Padded", sourceId: menId(bad) }]),
      ).rejects.toThrow(/The ESPN men's soccer athlete id for "bad" is not valid/);
    }
    expect(await allPlayers(t)).toEqual([]);
  });

  test("a rerun of creates and adopts, each with a season stint, writes nothing", async () => {
    const { t, sportId, men, women } = await world();
    await seedPlayer(t, sportId);
    const rows = [
      rowOf("men", { stints: [{ teamId: men, ...SEASON }] }),
      rowOf("women", { name: "Orin Vasquell", stints: [{ teamId: women, ...SEASON }] }),
    ];
    const first = await players(t, rows);
    expect(first.results.map((r) => r.status)).toEqual(["adopted", "created"]);
    expect(first.results.map((r) => r.stints[0].outcome)).toEqual(["added", "added"]);
    const before = await snapshot(t);
    const again = await players(t, rows);
    expect(again.results.map((r) => r.playerId)).toEqual(first.results.map((r) => r.playerId));
    expect(again.results.map((r) => r.status)).toEqual(["adopted", "adopted"]);
    expect(again.results.map((r) => r.stints[0].outcome)).toEqual(["present", "present"]);
    expect(await snapshot(t)).toEqual(before);
  });
});

// ---------------------------------------------------------------------------
// Teams
// ---------------------------------------------------------------------------

describe("ESPN soccer team slot", () => {
  test("a create carries the text in its slot; a name adopt fills it where the row has none", async () => {
    const { t, unlinked } = await world();
    const out = await teams(t, [
      { key: "fill", location: "Brightwater", name: "Otters", sourceId: clubId("9400021") },
      { key: "new", location: "Newhollow", name: "Herons", sourceId: clubId("9400022") },
    ]);
    expect(out.results[0]).toMatchObject({
      id: unlinked,
      status: "adopted",
      matchedBy: "name",
      filled: ["espnSoccerTeamId"],
    });
    expect((await team(t, unlinked))?.externalIds).toEqual({ espnSoccerTeamId: "9400021" });
    expect(out.results[1].status).toBe("created");
    expect((await team(t, out.results[1].id!))?.externalIds).toEqual({ espnSoccerTeamId: "9400022" });
  });

  test("step 0: the id finds the era row by index, previewed and written; a rerun writes nothing", async () => {
    const { t, sportId } = await world();
    const era = (years: { from: number; to?: number }) =>
      seedTeam(t, sportId, { location: "Oldhollow", name: "Larks", years, espnId: "9400031" });
    await era({ from: 1950, to: 1999 });
    const now = await era({ from: 2000 });
    const rows: TeamIn[] = [
      { key: "a", location: "Oldhollow", name: "Larks", yearsActive: { from: 2000 }, sourceId: clubId("9400031") },
    ];
    const match = { id: now, matchedBy: "espnSoccerTeamId" };
    const preview = await t.query(internal.bulkLoad.previewTeams, teamArgs(rows));
    expect(preview.results[0]).toMatchObject({ ...match, status: "would-adopt" });
    const before = await snapshot(t);
    const out = await teams(t, rows);
    expect(out.results[0]).toMatchObject({ ...match, status: "adopted" });
    expect(await snapshot(t)).toEqual(before);
  });

  test("a different id on the row the name found holds the row; a bad id is refused", async () => {
    const { t, men } = await world();
    const out = await teams(t, [{ key: "a", location: "Hollow", name: "Ravens", sourceId: clubId("9400041") }]);
    expect(out.results[0]).toMatchObject({
      id: null,
      status: "ambiguous",
      disagreements: [{ field: "espnSoccerTeamId", nb: "9400001", mlb: "9400041" }],
    });
    expect((await team(t, men))?.externalIds).toEqual({ espnSoccerTeamId: "9400001" });
    for (const bad of ["0", "03", "3.0", ""]) {
      await expect(teams(t, [{ key: "t", name: "Bad", sourceId: clubId(bad) }])).rejects.toThrow(
        /The ESPN soccer team id for "t" is not valid/,
      );
    }
  });
});

// ---------------------------------------------------------------------------
// The soccer world fit
// ---------------------------------------------------------------------------

describe("sourceTeamIds in the soccer slot", () => {
  const menRow = (over: Partial<PlayerIn> = {}) => rowOf("men", { sourceTeamIds: clubs("9400001"), ...over });

  test("a namesake at a listed club is adopted and gains the id", async () => {
    const { t, sportId, men } = await world();
    const id = await seedPlayer(t, sportId, { teams: [men] });
    const out = await players(t, [menRow()]);
    expect(out.results[0]).toMatchObject({ playerId: id, status: "adopted", filled: ["espnSoccerAthleteId"] });
  });

  test("a namesake at another club, or at an unlinked one, does not fit", async () => {
    for (const where of ["men2", "unlinked"] as const) {
      const w = await world();
      const id = await seedPlayer(w.t, w.sportId, { teams: [w.men, w[where]] });
      const out = await players(w.t, [menRow()]);
      expect(out.results[0]).toMatchObject({ playerId: null, status: "ambiguous", candidates: [{ id }] });
    }
  });

  test("a lower-league stint neither blocks nor confirms", async () => {
    const { t, sportId, lower } = await world();
    const id = await seedPlayer(t, sportId, { teams: [lower] });
    const out = await players(t, [menRow()]);
    expect(out.results[0]).toMatchObject({ playerId: id, status: "adopted" });
  });

  test("a bad id in the list is refused", async () => {
    const { t } = await world();
    await expect(players(t, [menRow({ sourceTeamIds: clubs("9400001", "x") })])).rejects.toThrow(
      /The ESPN soccer team id for "men" is not valid/,
    );
  });

  test("the rule alone: every soccer-world stint must be on a listed club", () => {
    const at = (id?: string, over: Partial<ReadStintTeamFacts> = {}): ReadStintTeamFacts => ({
      inSport: true,
      leagueLevel: "major",
      hasParentClub: false,
      ...(id !== undefined ? { espnSoccerTeamId: id } : {}),
      ...over,
    });
    const career = new Set(["1", "2"]);
    expect(soccerStintsFitCareer([], career)).toBe(true);
    expect(soccerStintsFitCareer([at("1"), at("2"), null], career)).toBe(true);
    expect(soccerStintsFitCareer([at("1"), at("3")], career)).toBe(false);
    expect(soccerStintsFitCareer([at()], career)).toBe(false);
    expect(soccerStintsFitCareer([at("3", { inSport: false })], career)).toBe(true);
    expect(soccerStintsFitCareer([at("3", { leagueLevel: "minor" })], career)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The gender guard
// ---------------------------------------------------------------------------

describe.each(BOTH)("candidateDrop on a %s's row: the other gender is never its match", (gender) => {
  const g = GENDERS[gender];

  test("a same-name, same-year holder of the other slot is set aside, so the row creates", async () => {
    const { t, sportId } = await world();
    const holder = await seedPlayer(t, sportId, { slots: { [g.other]: "9500009" } });
    const out = await players(t, [rowOf(gender)]);
    expect(out.results[0].status).toBe("created");
    expect(out.results[0].playerId).not.toBe(holder);
    expect(await allPlayers(t)).toHaveLength(2);
  });

  test("an undated holder of the other slot is set aside too", async () => {
    const { t, sportId } = await world();
    await seedPlayer(t, sportId, { birthYear: null, slots: { [g.other]: "9500009" } });
    const out = await players(t, [rowOf(gender)]);
    expect(out.results[0].status).toBe("created");
  });

  test("a holder of both slots stays a candidate", async () => {
    const { t, sportId } = await world();
    const holder = await seedPlayer(t, sportId, { slots: { [g.own]: "9500001", [g.other]: "9500009" } });
    const out = await players(t, [rowOf(gender, { sourceId: undefined })]);
    expect(out.results[0]).toMatchObject({ playerId: holder, status: "adopted" });
  });

  // A player with no soccer slot yet has no gender the loader can read.
  test("a holder of neither slot stays a candidate: the birth year decides", async () => {
    const same = await world();
    const id = await seedPlayer(same.t, same.sportId);
    const adopted = await players(same.t, [rowOf(gender)]);
    expect(adopted.results[0]).toMatchObject({ playerId: id, status: "adopted" });

    const other = await world();
    await seedPlayer(other.t, other.sportId, { birthYear: 1990 });
    const created = await players(other.t, [rowOf(gender)]);
    expect(created.results[0]).toMatchObject({ status: "created" });

    const undated = await world();
    await seedPlayer(undated.t, undated.sportId, { birthYear: null });
    const held = await players(undated.t, [rowOf(gender)]);
    expect(held.results[0]).toMatchObject({ playerId: null, status: "held" });
  });
});

test("a women's row with a team list does not fit a slotless namesake on a men's club", async () => {
  const { t, sportId, men } = await world();
  const id = await seedPlayer(t, sportId, { teams: [men] });
  const out = await players(t, [rowOf("women", { sourceTeamIds: clubs("9400011") })]);
  expect(out.results[0]).toMatchObject({ playerId: null, status: "ambiguous", candidates: [{ id }] });
});

describe("a man and a woman of one name", () => {
  test.each([["men", "women"], ["women", "men"]] as const)(
    "%s loaded first, then %s: two people",
    async (first, second) => {
      const { t } = await world();
      const a = await players(t, [rowOf(first)]);
      const b = await players(t, [rowOf(second)]);
      expect(a.results[0].status).toBe("created");
      expect(b.results[0].status).toBe("created");
      expect(await allPlayers(t)).toHaveLength(2);
      const before = await snapshot(t);
      await players(t, [rowOf(first)]);
      await players(t, [rowOf(second)]);
      expect(await snapshot(t)).toEqual(before);
    },
  );

  test("in one call both are created, and the preview says so too", async () => {
    const { t } = await world();
    const rows = [rowOf("men"), rowOf("women")];
    const preview = await previewPlayers(t, rows);
    expect(preview.results.map((r) => r.status)).toEqual(["would-create", "would-create"]);
    expect(await allPlayers(t)).toEqual([]);
    const written = await players(t, rows);
    expect(written.results.map((r) => r.status)).toEqual(["created", "created"]);
    expect(await allPlayers(t)).toHaveLength(2);
  });

  test("two men of one name in one call are still a twin in the preview", async () => {
    const { t } = await world();
    const preview = await previewPlayers(t, [rowOf("men"), rowOf("men", { key: "men2", sourceId: menId("9500002") })]);
    expect(preview.results[1]).toMatchObject({ status: "ambiguous", reason: "created-this-run", twinOfKey: "men" });
  });
});

/**
 * NEO-991 — a women's club that shares a men's club's name and short name, in
 * its own league. The load sends `{ create: true }` on every women's row.
 */
describe("a women's club beside a men's club of the same name", () => {
  const women: TeamIn = {
    key: "w",
    location: "Port",
    name: "Ellery",
    aliases: ["Ellery"],
    league: "Invented Women's Super Division",
    sourceId: clubId("9400021"),
  };

  async function withMen(leagueOfMen: "men" | "none" = "men") {
    const w = await world();
    const menClub = await seedTeam(w.t, w.sportId, {
      location: "Port",
      name: "Ellery",
      ...(leagueOfMen === "men" ? { leagueId: w.menLeague } : {}),
      espnId: "9400003",
    });
    await w.t.run(async (ctx) => {
      await ctx.db.patch(menClub, { aliases: ["Ellery"] });
      await ctx.db.insert("teamAliases", {
        teamId: menClub,
        sportId: w.sportId,
        aliasNormalized: normalizeTeamName("Ellery"),
      });
    });
    return { ...w, menClub };
  }
  const everything = (t: T) =>
    t.run(async (ctx) => ({
      teams: await ctx.db.query("teams").collect(),
      aliases: await ctx.db.query("teamAliases").collect(),
    }));

  test("the women's row is created beside the men's with the shared short name", async () => {
    const { t, menClub } = await withMen();

    const out = await teams(t, [{ ...women, decision: { create: true } }]);

    const [result] = out.results;
    expect(result.status).toBe("created");
    expect(result.aliasesSkipped).toBeUndefined();
    expect(result.id).not.toBe(menClub);
    expect((await team(t, result.id!))?.aliases).toEqual(["Ellery"]);
    const aliasHolders = (await everything(t)).aliases.map((a) => a.teamId).sort();
    expect(aliasHolders).toEqual([menClub, result.id].sort());
  });

  test("a rerun without a decision adopts the women's row by its id and writes nothing", async () => {
    const { t } = await withMen();
    const first = await teams(t, [{ ...women, decision: { create: true } }]);
    const before = await everything(t);

    const again = await teams(t, [women]);

    expect(again.results[0]).toMatchObject({
      status: "adopted",
      id: first.results[0].id,
      matchedBy: "espnSoccerTeamId",
    });
    expect(await everything(t)).toEqual(before);
  });

  test("a rerun that still says create writes nothing", async () => {
    const { t } = await withMen();
    await teams(t, [{ ...women, decision: { create: true } }]);
    const before = await everything(t);

    const again = await teams(t, [{ ...women, decision: { create: true } }]);

    expect(again.results[0]).toMatchObject({ status: "ambiguous", id: null });
    expect(await everything(t)).toEqual(before);
  });

  test("a create whose own name the men's club holds as a short name is not held back", async () => {
    const { t, menClub } = await withMen();
    const out = await teams(t, [
      { ...women, location: undefined, name: "Ellery", aliases: undefined, decision: { create: true } },
    ]);

    expect(out.results[0].status).toBe("created");
    expect(out.results[0].id).not.toBe(menClub);
  });

  test("a men's club with no league still owns the short name", async () => {
    const { t } = await withMen("none");

    const out = await teams(t, [{ ...women, decision: { create: true } }]);

    expect(out.results[0].aliasesSkipped).toMatchObject([{ alias: "Ellery" }]);
    expect((await team(t, out.results[0].id!))?.aliases).toBeUndefined();
  });

  /** The women's row, answered "it is this team on file", which goes by another name. */
  const adoptOnto = (onFile: Id<"teams">): TeamIn => ({
    ...women,
    aliases: ["Northgate Ellery Ladies"],
    decision: { adopt: onFile },
  });

  test("an adopt takes the incoming name as an alias past the other league's holder", async () => {
    const { t, sportId, womenLeague, menClub } = await withMen();
    const onFile = await seedTeam(t, sportId, {
      location: "Northgate",
      name: "Ellery Ladies",
      leagueId: womenLeague,
    });

    const out = await teams(t, [adoptOnto(onFile)]);

    expect(out.results[0]).toMatchObject({ status: "adopted", id: onFile });
    expect(out.results[0].aliasesSkipped).toBeUndefined();
    expect((await team(t, onFile))?.aliases).toEqual(["Port Ellery"]);
    expect((await team(t, menClub))?.aliases).toEqual(["Ellery"]);
  });

  test("an adopt onto a row with no league is judged by the league it gains: the short name lands", async () => {
    const { t, sportId, womenLeague, menClub } = await withMen();
    const onFile = await seedTeam(t, sportId, { location: "Northgate", name: "Ellery Ladies" });

    const out = await teams(t, [
      { ...adoptOnto(onFile), aliases: ["Northgate Ellery Ladies", "Ellery"] },
    ]);

    expect(out.results[0]).toMatchObject({ status: "adopted", id: onFile });
    expect(out.results[0].aliasesSkipped).toBeUndefined();
    const adopted = await team(t, onFile);
    expect(adopted?.leagueId).toBe(womenLeague);
    expect(adopted?.aliases).toEqual(["Port Ellery", "Ellery"]);
    expect((await team(t, menClub))?.aliases).toEqual(["Ellery"]);
  });

  test("an adopt leaves the incoming name to a holder with no league", async () => {
    const { t, sportId, womenLeague, menClub } = await withMen("none");
    const onFile = await seedTeam(t, sportId, {
      location: "Northgate",
      name: "Ellery Ladies",
      leagueId: womenLeague,
    });

    const out = await teams(t, [adoptOnto(onFile)]);

    expect(out.results[0]).toMatchObject({ status: "adopted", id: onFile });
    expect(out.results[0].aliasesSkipped).toMatchObject([{ alias: "Port Ellery", id: menClub }]);
    expect((await team(t, onFile))?.aliases).toBeUndefined();
  });

  /**
   * The row on file is in the MEN's league and keeps it; the incoming row names
   * the women's. The men's club owns the short name inside that one league.
   */
  describe("an adopt onto a row that keeps another league", () => {
    const onFileInMen = async (parts: { espnId?: string } = {}) => {
      const w = await withMen();
      const onFile = await seedTeam(w.t, w.sportId, {
        location: "Northgate",
        name: "Ellery Ladies",
        leagueId: w.menLeague,
        ...parts,
      });
      return { ...w, onFile };
    };
    const incoming: TeamIn = { ...women, location: "Northgate", name: "Ellery Ladies" };

    test.each([
      ["id", { espnId: "9400021" }],
      ["name", {}],
    ] as const)("found by its %s, leaves the short name to that league's club", async (_by, parts) => {
      const { t, onFile, menClub } = await onFileInMen(parts);
      const before = await everything(t);

      const out = await teams(t, [incoming]);

      expect(out.results[0]).toMatchObject({
        status: "ambiguous",
        id: null,
        aliasOwnedBy: [{ alias: "Ellery", id: menClub }],
      });
      expect((await team(t, onFile))?.aliases).toBeUndefined();
      expect(await everything(t)).toEqual(before);
    });

    test("chosen by a decision, skips the short name", async () => {
      const { t, onFile, menClub } = await onFileInMen();

      const out = await teams(t, [{ ...incoming, decision: { adopt: onFile } }]);

      expect(out.results[0]).toMatchObject({ status: "adopted", id: onFile });
      expect(out.results[0].aliasesSkipped).toMatchObject([{ alias: "Ellery", id: menClub }]);
      expect((await team(t, onFile))?.aliases).toBeUndefined();
    });

    test("chosen by a decision, leaves the incoming name to that league's club", async () => {
      const { t, onFile, menClub } = await onFileInMen();

      const out = await teams(t, [adoptOnto(onFile)]);

      expect(out.results[0].aliasesSkipped).toMatchObject([{ alias: "Port Ellery", id: menClub }]);
      expect((await team(t, onFile))?.aliases).toBeUndefined();
    });
  });

  test("a row without a source id keeps the old alias refusal", async () => {
    const { t, sportId, womenLeague, menClub } = await withMen();
    const onFile = await seedTeam(t, sportId, { location: "Northgate", name: "Ellery Ladies", leagueId: womenLeague });
    const row: TeamIn = {
      key: "w",
      location: "Northgate",
      name: "Ellery Ladies",
      aliases: ["Ellery"],
      league: women.league,
    };
    const before = await everything(t);

    const out = await teams(t, [row]);

    expect(out.results[0]).toMatchObject({
      status: "ambiguous",
      id: null,
      aliasOwnedBy: [{ alias: "Ellery", id: menClub }],
    });
    expect(await everything(t)).toEqual(before);

    // Control: the same row with a source id adopts and takes the short name.
    const linked = await teams(t, [{ ...row, sourceId: clubId("9400022") }]);
    expect(linked.results[0]).toMatchObject({ status: "adopted", id: onFile });
    expect((await team(t, onFile))?.aliases).toEqual(["Ellery"]);
  });
});
