/**
 * NEO-852 — a team row's ordered `titleShortNames`: what `teams.saveTeamFields`
 * stores, what it refuses, and what a save never touches. The list is for
 * listing titles only: it is not an alias (`teamAliases` is never written from
 * it) and saving it rewrites no stored title and schedules no title work.
 *
 * The title builder's use of the list is in
 * `features/generateListing.teamShortNames.test.ts`; the split it rides on in
 * `titleSplitOfTeam` block at the end of this file.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { MAX_TEAM_SHORT_NAMES, MAX_TEAM_SHORT_NAME_LENGTH, normalizeTeamShortNames } from "./teams";
import { teamRowFields } from "./lib/teamRow";
import { SHORT_NAMES_REFUSAL_PREFIX } from "../lib/teams/team-short-names";
import { titleSplitOfTeam } from "./lib/teamTitleSplit";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import { addPlayer, printCard, seedTidyWorld, stampGeneratedTitle } from "../lib/testing/tidy-world";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = {
  subject: "user_neo852_admin",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|user_neo852_admin",
  role: "admin",
};
const MEMBER = {
  subject: "user_neo852_member",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|user_neo852_member",
};

type T = ReturnType<typeof convexTest>;
const live: T[] = [];
const newT = () => {
  const t = convexTest(schema, modules);
  live.push(t);
  return t;
};
afterEach(async () => {
  for (const t of live.splice(0)) await cancelScheduled(t);
});

const FULL = "Hokkaido Nippon-Ham Fighters";

async function seedTeam(
  t: T,
  opts: { name?: string; location?: string; titleShortNames?: string[] } = {},
): Promise<Id<"teams">> {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      platformData: {},
      children: [],
      lastUpdated: 1,
    });
    return ctx.db.insert("teams", {
      ...teamRowFields({ name: opts.name ?? FULL, location: opts.location }),
      sportId,
      ...(opts.titleShortNames ? { titleShortNames: opts.titleShortNames } : {}),
      lastUpdated: 1,
    });
  });
}

const save = (t: T, id: Id<"teams">, args: { titleShortNames?: string[]; name?: string; location?: string | null }) =>
  t.withIdentity(ADMIN).mutation(api.teams.saveTeamFields, { id, ...args });
const rowOf = (t: T, id: Id<"teams">) => t.run((ctx) => ctx.db.get(id));
const listOf = async (t: T, id: Id<"teams">) => (await rowOf(t, id))?.titleShortNames;

async function rejection(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("expected the call to reject, but it resolved");
}

describe("normalizeTeamShortNames", () => {
  test("trims, collapses inner spaces, drops blanks, keeps the operator's order", () => {
    expect(
      normalizeTeamShortNames(["  Nippon-Ham   Fighters ", "", "   ", "Fighters"], FULL),
    ).toEqual(["Nippon-Ham Fighters", "Fighters"]);
  });

  test("drops repeats, case-insensitively, keeping the first spelling", () => {
    expect(normalizeTeamShortNames(["Fighters", "FIGHTERS", "fighters ", "Nippon-Ham Fighters"], FULL)).toEqual([
      "Fighters",
      "Nippon-Ham Fighters",
    ]);
  });

  test("drops the team's own full name, case-insensitively and across spaces", () => {
    expect(normalizeTeamShortNames(["hokkaido  nippon-ham fighters", "Fighters"], FULL)).toEqual(["Fighters"]);
  });

  test("does not sort words: a reordered name is its own short name", () => {
    expect(normalizeTeamShortNames(["Fighters Nippon-Ham"], "Nippon-Ham Fighters")).toEqual(["Fighters Nippon-Ham"]);
  });

  test(`${MAX_TEAM_SHORT_NAMES} names and ${MAX_TEAM_SHORT_NAME_LENGTH} characters are the limits, both allowed`, () => {
    const eight = Array.from({ length: MAX_TEAM_SHORT_NAMES }, (_, i) => `N${i}`);
    expect(normalizeTeamShortNames(eight, FULL)).toEqual(eight);
    const long = "x".repeat(MAX_TEAM_SHORT_NAME_LENGTH);
    expect(normalizeTeamShortNames([long], FULL)).toEqual([long]);
  });
});

describe("saveTeamFields stores the list", () => {
  test("a save stores the cleaned list in the operator's order", async () => {
    const t = newT();
    const id = await seedTeam(t);
    await save(t, id, { titleShortNames: ["  Nippon-Ham  Fighters", "", "Fighters", "fighters", FULL] });
    expect(await listOf(t, id)).toEqual(["Nippon-Ham Fighters", "Fighters"]);
  });

  test("a later save replaces the list, order included", async () => {
    const t = newT();
    const id = await seedTeam(t, { titleShortNames: ["Nippon-Ham Fighters", "Fighters"] });
    await save(t, id, { titleShortNames: ["Fighters", "Nippon-Ham Fighters"] });
    expect(await listOf(t, id)).toEqual(["Fighters", "Nippon-Ham Fighters"]);
  });

  test("a save that omits the field leaves the list alone", async () => {
    const t = newT();
    const id = await seedTeam(t, { titleShortNames: ["Fighters"] });
    await save(t, id, { location: "Sapporo" });
    expect(await listOf(t, id)).toEqual(["Fighters"]);
  });

  test("an empty array clears the field entirely", async () => {
    const t = newT();
    const id = await seedTeam(t, { titleShortNames: ["Fighters"] });
    await save(t, id, { titleShortNames: [] });
    const row = await rowOf(t, id);
    expect(row).not.toBeNull();
    expect("titleShortNames" in row!).toBe(false);
  });

  test("a list that cleans to nothing clears it too", async () => {
    const t = newT();
    const id = await seedTeam(t, { titleShortNames: ["Fighters"] });
    await save(t, id, { titleShortNames: ["  ", FULL] });
    expect(await listOf(t, id)).toBeUndefined();
  });

  test("a team that never had a list does not gain an empty one", async () => {
    const t = newT();
    const id = await seedTeam(t);
    await save(t, id, { titleShortNames: [] });
    expect("titleShortNames" in (await rowOf(t, id))!).toBe(false);
  });
});

describe("saveTeamFields refuses a list that is too big, without echoing it", () => {
  test("nine names are refused, and the row keeps what it had", async () => {
    const t = newT();
    const id = await seedTeam(t, { titleShortNames: ["Fighters"] });
    const names = Array.from({ length: MAX_TEAM_SHORT_NAMES + 1 }, (_, i) => `Secretname${i}`);
    const message = await rejection(save(t, id, { titleShortNames: names }));
    expect(message).toContain(String(MAX_TEAM_SHORT_NAMES));
    expect(message).not.toContain("Secretname");
    expect(await listOf(t, id)).toEqual(["Fighters"]);
  });

  test("a name over 80 characters is refused, and nothing is echoed", async () => {
    const t = newT();
    const id = await seedTeam(t, { titleShortNames: ["Fighters"] });
    const long = `Hidden${"y".repeat(MAX_TEAM_SHORT_NAME_LENGTH)}`;
    const message = await rejection(save(t, id, { titleShortNames: ["Okay", long] }));
    expect(message).toContain(String(MAX_TEAM_SHORT_NAME_LENGTH));
    expect(message).not.toContain("Hidden");
    expect(message).not.toContain("Okay");
    expect(await listOf(t, id)).toEqual(["Fighters"]);
  });

  test("a refused list rejects the whole save: other fields in it are not written either", async () => {
    const t = newT();
    const id = await seedTeam(t);
    await rejection(save(t, id, { titleShortNames: Array.from({ length: 9 }, (_, i) => `n${i}`), location: "Sapporo" }));
    expect((await rowOf(t, id))!.location).toBeUndefined();
  });
});

describe("a refused list carries the SHORT_NAMES: prefix and never echoes a value", () => {
  test("nine names: the message leads with the prefix the panel strips", async () => {
    const t = newT();
    const id = await seedTeam(t);
    const names = Array.from({ length: MAX_TEAM_SHORT_NAMES + 1 }, (_, i) => `n${i}`);
    const message = await rejection(save(t, id, { titleShortNames: names }));
    expect(message).toContain(SHORT_NAMES_REFUSAL_PREFIX);
  });

  test.each([
    ["a zero-width space alone", "\u200B"],
    ["a right-to-left override and text", "Secret\u202Etext"],
    ["a C0 control", "Secret\u0001text"],
    ["a next-line character", "Secret\u0085text"],
  ])("%s is refused, the row is unchanged, and nothing is echoed", async (_label, bad) => {
    const t = newT();
    const id = await seedTeam(t, { titleShortNames: ["Fighters"] });
    const message = await rejection(save(t, id, { titleShortNames: ["Okay", bad] }));
    expect(message).toContain(SHORT_NAMES_REFUSAL_PREFIX);
    expect(message).toContain("invisible characters");
    expect(message).not.toContain("Secret");
    expect(message).not.toContain("Okay");
    expect(await listOf(t, id)).toEqual(["Fighters"]);
  });

  test("the function refuses each of those directly", () => {
    for (const bad of ["\u200B", "x\u202Ey", "x\u0001y"]) {
      expect(() => normalizeTeamShortNames([bad], FULL)).toThrow();
    }
  });

  test("a tab or a line break between words is whitespace, collapsed to one space", () => {
    expect(normalizeTeamShortNames(["Nippon-Ham\t \nFighters"], FULL)).toEqual(["Nippon-Ham Fighters"]);
  });
});

describe("the limit counts names, not entries", () => {
  test(`${MAX_TEAM_SHORT_NAMES} real names among blanks and repeats save`, async () => {
    const t = newT();
    const id = await seedTeam(t);
    const real = Array.from({ length: MAX_TEAM_SHORT_NAMES }, (_, i) => `Name ${i}`);
    const noisy = ["", ...real.flatMap((n) => [n, "", n.toUpperCase(), "  "]), FULL];
    expect(noisy.length).toBeGreaterThan(MAX_TEAM_SHORT_NAMES);
    await save(t, id, { titleShortNames: noisy });
    expect(await listOf(t, id)).toEqual(real);
  });

  test("nine real names are still refused after the blanks are dropped", () => {
    const nine = Array.from({ length: MAX_TEAM_SHORT_NAMES + 1 }, (_, i) => `Name ${i}`);
    expect(() => normalizeTeamShortNames(["", ...nine, ""], FULL)).toThrow(/limit is 8/);
  });

  test("a runaway raw list is refused before it is walked", async () => {
    const t = newT();
    const id = await seedTeam(t, { titleShortNames: ["Fighters"] });
    const message = await rejection(save(t, id, { titleShortNames: Array.from({ length: 1000 }, () => "") }));
    expect(message).toContain(SHORT_NAMES_REFUSAL_PREFIX);
    expect(await listOf(t, id)).toEqual(["Fighters"]);
  });
});

describe("a rename keeps the list honest against the new full name", () => {
  test("a location change drops an entry that now equals the full name; the rest stay in order", async () => {
    const t = newT();
    const id = await seedTeam(t, {
      name: "Giants",
      titleShortNames: ["Tokyo Giants", "Yomiuri", "Giants"],
    });
    await save(t, id, { location: "Tokyo" });
    expect(await listOf(t, id)).toEqual(["Yomiuri", "Giants"]);
  });

  test("a name change does the same", async () => {
    const t = newT();
    const id = await seedTeam(t, { name: "Giants", location: "Tokyo", titleShortNames: ["Yomiuri Giants", "Giants"] });
    await save(t, id, { name: "Yomiuri Giants", location: null });
    expect(await listOf(t, id)).toEqual(["Giants"]);
  });

  test("a rename that leaves no entry equal to the full name leaves the list as stored", async () => {
    const t = newT();
    const id = await seedTeam(t, { name: "Giants", titleShortNames: ["Yomiuri", "G"] });
    await save(t, id, { location: "Tokyo" });
    expect(await listOf(t, id)).toEqual(["Yomiuri", "G"]);
  });

  test("a rename that empties the list clears the field", async () => {
    const t = newT();
    const id = await seedTeam(t, { name: "Giants", titleShortNames: ["Tokyo Giants"] });
    await save(t, id, { location: "Tokyo" });
    expect(await listOf(t, id)).toBeUndefined();
  });

  test("a list sent with a rename is checked against the name this save leaves", async () => {
    const t = newT();
    const id = await seedTeam(t, { name: "Giants" });
    await save(t, id, { location: "Tokyo", titleShortNames: ["Tokyo Giants", "Giants"] });
    expect(await listOf(t, id)).toEqual(["Giants"]);
  });
});

describe("saving the list rewrites nothing else", () => {
  test("a linked card's listingTitle and the teamAliases table are unchanged, and no work is scheduled", async () => {
    const t = newT();
    const { teamId, cardId, stamped } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const bo = await addPlayer(ctx, w, "Bo Jackson");
      const cardId = await printCard(ctx, w, {
        number: "1",
        extra: { playerIds: [bo], playerLinks: [{ playerId: bo, nameOnCard: "Bo Jackson" }], teamOnCardIds: [w.padres] },
      });
      return { teamId: w.padres, cardId, stamped: await stampGeneratedTitle(ctx, cardId) };
    });
    const aliasesBefore = await t.run((ctx) => ctx.db.query("teamAliases").collect());
    const scheduledBefore = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());

    await save(t, teamId, { titleShortNames: ["Pads", "Padres"] });

    expect(await listOf(t, teamId)).toEqual(["Pads", "Padres"]);
    const card = (await t.run((ctx) => ctx.db.get(cardId)))!;
    expect(card.listingTitle).toBe(stamped);
    expect(await t.run((ctx) => ctx.db.query("teamAliases").collect())).toEqual(aliasesBefore);
    const scheduledAfter = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(scheduledAfter.map((s) => s.name)).toEqual(scheduledBefore.map((s) => s.name));
  });

  test("the list is not an alias: the team row's aliases are untouched and no index row appears", async () => {
    const t = newT();
    const id = await seedTeam(t, { name: "Giants" });
    await save(t, id, { titleShortNames: ["Yomiuri", "G"] });
    expect((await rowOf(t, id))!.aliases).toBeUndefined();
    expect(await t.run((ctx) => ctx.db.query("teamAliases").collect())).toEqual([]);
  });
});

describe("who may save the list", () => {
  test("a signed-in non-admin is refused and the list is unchanged", async () => {
    const t = newT();
    const id = await seedTeam(t, { titleShortNames: ["Fighters"] });
    await expect(
      t.withIdentity(MEMBER).mutation(api.teams.saveTeamFields, { id, titleShortNames: ["Other"] }),
    ).rejects.toThrow(/admin access required/i);
    expect(await listOf(t, id)).toEqual(["Fighters"]);
  });

  test("a signed-out caller is refused too", async () => {
    const t = newT();
    const id = await seedTeam(t);
    await expect(
      t.mutation(api.teams.saveTeamFields, { id, titleShortNames: ["Other"] }),
    ).rejects.toThrow();
    expect(await listOf(t, id)).toBeUndefined();
  });
});

describe("the returns validators accept the field", () => {
  test("teams.get returns a row carrying titleShortNames", async () => {
    const t = newT();
    const id = await seedTeam(t, { titleShortNames: ["Nippon-Ham Fighters", "Fighters"] });
    const row = await t.withIdentity(MEMBER).query(api.teams.get, { id });
    expect(row?.titleShortNames).toEqual(["Nippon-Ham Fighters", "Fighters"]);
  });

  test("the management list and getManyByIds do too", async () => {
    const t = newT();
    const id = await seedTeam(t, { titleShortNames: ["Fighters"] });
    const list = await t.withIdentity(ADMIN).query(api.teams.listForManagement, {} as never);
    expect(list.teams.find((x) => x._id === id)?.titleShortNames).toEqual(["Fighters"]);
    const many = await t.withIdentity(MEMBER).query(api.teams.getManyByIds, { ids: [id] });
    expect(many[0].titleShortNames).toEqual(["Fighters"]);
  });
});

describe("titleSplitOfTeam", () => {
  const league = (college: boolean) => ({
    get: async () => ({ level: college ? "college" : "major" }) as never,
  });
  const LIST = ["Nippon-Ham Fighters", "Fighters"];

  test("a split team with a list carries it, in order", async () => {
    const split = await titleSplitOfTeam(
      { db: league(false) },
      { location: "Hokkaido", name: "Nippon-Ham Fighters", titleShortNames: LIST },
    );
    expect(split).toEqual({ location: "Hokkaido", name: "Nippon-Ham Fighters", titleShortNames: LIST });
  });

  test("a split team without a list is exactly what it was", async () => {
    const split = await titleSplitOfTeam(
      { db: league(false) },
      { location: "New York", name: "Yankees" },
    );
    expect(split).toEqual({ location: "New York", name: "Yankees" });
    expect("titleShortNames" in split!).toBe(false);
  });

  test("an empty list is no list", async () => {
    const split = await titleSplitOfTeam(
      { db: league(false) },
      { location: "New York", name: "Yankees", titleShortNames: [] },
    );
    expect(split).toEqual({ location: "New York", name: "Yankees" });
    const unsplit = await titleSplitOfTeam({ db: league(false) }, { name: "Yomiuri Giants", titleShortNames: [] });
    expect(unsplit).toBeUndefined();
  });

  test("an unsplit team with a list gets the blank-location form, never an absent location", async () => {
    const split = await titleSplitOfTeam({ db: league(false) }, { name: "Yomiuri Giants", titleShortNames: ["Giants"] });
    expect(split).toEqual({ location: "", name: "Yomiuri Giants", titleShortNames: ["Giants"] });
    expect(split!.location).toBe("");
  });

  test("an unsplit team with a list does not read its league", async () => {
    let reads = 0;
    const db = { get: async () => { reads++; return { level: "college" } as never; } };
    await titleSplitOfTeam(
      { db },
      { name: "Yomiuri Giants", leagueId: "lg1" as never, titleShortNames: ["Giants"] },
    );
    expect(reads).toBe(0);
  });

  test("an unsplit team with no list is undefined and reads nothing", async () => {
    let reads = 0;
    const db = { get: async () => { reads++; return { level: "college" } as never; } };
    expect(await titleSplitOfTeam({ db }, { name: "Yomiuri Giants", leagueId: "lg1" as never })).toBeUndefined();
    expect(reads).toBe(0);
  });

  test("a blank-named unsplit team with a list has no split", async () => {
    expect(await titleSplitOfTeam({ db: league(false) }, { name: "  ", titleShortNames: ["G"] })).toBeUndefined();
  });

  test("a college team with a list is still college, and carries the list", async () => {
    const split = await titleSplitOfTeam(
      { db: league(true) },
      { location: "Michigan", name: "Wolverines", leagueId: "lg1" as never, titleShortNames: ["UM"] },
    );
    expect(split).toEqual({ location: "Michigan", name: "Wolverines", college: true, titleShortNames: ["UM"] });
  });

  test("a college team without a list is as it was", async () => {
    const split = await titleSplitOfTeam(
      { db: league(true) },
      { location: "Michigan", name: "Wolverines", leagueId: "lg1" as never },
    );
    expect(split).toEqual({ location: "Michigan", name: "Wolverines", college: true });
  });

  test("the split holds its own copy of the list", async () => {
    const source = ["Giants"];
    const split = await titleSplitOfTeam({ db: league(false) }, { name: "Yomiuri Giants", titleShortNames: source });
    expect(split!.titleShortNames).toEqual(source);
    expect(split!.titleShortNames).not.toBe(source);
  });
});
