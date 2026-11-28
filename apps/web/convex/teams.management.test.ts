/**
 * NEO-253 (audit) — the rename collision guard on `teams.saveTeamFields`.
 *
 * `savePlayerFields` and `saveLeagueFields` have always refused a rename onto
 * an existing (normalized name, sport) key with `NAME_TAKEN:<id>`. The team
 * side rewrote `nameNormalized` with no guard at all, which was survivable
 * while only an exact re-typing could collide.
 *
 * Folding diacritics ended that. "Montreal Expos" renamed to "Montréal Expos"
 * beside an existing "Montréal Expos" now keys identically — and correcting a
 * franchise's spelling is the single most likely edit anybody makes on that
 * page, so the fold turned a theoretical collision into the expected one. Two
 * rows sharing a key can never be told apart again by any lookup:
 * `by_name_normalized_and_sport_id` reads take `.first()`, so half the sync
 * results land on one row and half on the other, silently.
 *
 * Fixtures are raw `ctx.db.insert` rows, per the minimal-fixture convention in
 * `players.management.test.ts`, whose shape this file mirrors deliberately —
 * the two guards are the same guard and should read the same way.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { Id } from "./_generated/dataModel";
import { normalizeTeamName } from "./teams";
// NEO-236: fixtures derive their identity fields the same way every writer
// does, so a row inserted here is keyed on the COMPOSED full name — the thing
// the guard under test actually compares.
import { teamRowFields } from "./lib/teamRow";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN_IDENTITY = {
  subject: "user_team_admin",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|user_team_admin",
  role: "admin",
};

type T = ReturnType<typeof convexTest>;

async function seedSport(t: T, value = "Baseball"): Promise<Id<"selectorOptions">> {
  return t.run(async (ctx) =>
    ctx.db.insert("selectorOptions", {
      level: "sport",
      value,
      sportConfig: { skuCode: value.slice(0, 2).toUpperCase(), league: "MLB" },
      platformData: {},
      children: [],
      lastUpdated: Date.now(),
    }),
  );
}

async function insertTeam(
  t: T,
  opts: {
    name: string;
    location?: string;
    sportId: Id<"selectorOptions">;
  },
): Promise<Id<"teams">> {
  return t.run(async (ctx) =>
    ctx.db.insert("teams", {
      ...teamRowFields({ name: opts.name, location: opts.location }),
      sportId: opts.sportId,
      lastUpdated: Date.now(),
    }),
  );
}

async function getTeam(t: T, id: Id<"teams">) {
  return t.run(async (ctx) => ctx.db.get(id));
}

/** The rejection's message, or a failure if the call unexpectedly resolved. */
async function rejectionMessage(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("expected the call to reject, but it resolved");
}

describe("saveTeamFields refuses a rename onto an existing key (NEO-253)", () => {
  test("an ACCENT-ONLY rename collides — the case the fold created", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const keep = await insertTeam(t, { name: "Montréal Expos", sportId });
    const editing = await insertTeam(t, { name: "Montreal Expos", sportId });

    const message = await rejectionMessage(
      t.withIdentity(ADMIN_IDENTITY).mutation(api.teams.saveTeamFields, {
        id: editing,
        name: "Montréal Expos",
      }),
    );

    expect(message).toBe(`NAME_TAKEN:${keep}`);
    // An id and nothing else — the message reaches Sentry and the browser
    // console, and the name the operator typed is the only other thing they
    // could learn from it. Same convention `savePlayerFields` set.
    expect(message).not.toContain("Montr");

    // Nothing was written on the rejected path — the operator's row still
    // carries its own name and its own key.
    const after = await getTeam(t, editing);
    expect(after?.name).toBe("Montreal Expos");
    expect(after?.nameNormalized).toBe(normalizeTeamName("Montreal Expos"));
  });

  test("a plain rename onto an existing name collides too", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const keep = await insertTeam(t, { name: "New York Yankees", sportId });
    const editing = await insertTeam(t, { name: "New York Yankess", sportId });

    const message = await rejectionMessage(
      t.withIdentity(ADMIN_IDENTITY).mutation(api.teams.saveTeamFields, {
        id: editing,
        name: "New York Yankees",
      }),
    );
    expect(message).toBe(`NAME_TAKEN:${keep}`);
  });

  test("re-saving a team under its own name and location is not a collision", async () => {
    // The check is unconditional — it does not skip when the key is unchanged
    // — so the row finding ITSELF has to be allowed through, or Save would be
    // permanently refused on every team in the product.
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const teamId = await insertTeam(t, {
      name: "Cubs",
      location: "Chicago",
      sportId,
    });

    await expect(
      t.withIdentity(ADMIN_IDENTITY).mutation(api.teams.saveTeamFields, {
        id: teamId,
        name: "Cubs",
        location: "Chicago",
      }),
    ).resolves.toBeNull();

    const after = await getTeam(t, teamId);
    expect(after?.location).toBe("Chicago");
    expect(after?.nameNormalized).toBe(normalizeTeamName("Chicago Cubs"));
  });

  test("a rename onto a SPLIT row's composed name collides (NEO-236 + NEO-253)", async () => {
    // The two halves of the merge meeting: the row being edited stores a whole
    // name, the row it collides with stores Location + Name, and the accents
    // sit in the location. Nothing about this pair matches on `name` alone —
    // it is a collision only because the key is composed AND folded.
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const keep = await insertTeam(t, {
      name: "Expos",
      location: "Montréal",
      sportId,
    });
    const editing = await insertTeam(t, { name: "Ottawa Expos", sportId });

    const message = await rejectionMessage(
      t.withIdentity(ADMIN_IDENTITY).mutation(api.teams.saveTeamFields, {
        id: editing,
        name: "Montreal Expos",
      }),
    );
    expect(message).toBe(`NAME_TAKEN:${keep}`);

    const after = await getTeam(t, editing);
    expect(after?.name).toBe("Ottawa Expos");
  });

  test("adding the accents to the ONLY row carrying that name is allowed", async () => {
    // The whole point of the edit. A guard that refused this would make the
    // fold a reason an operator cannot correct a spelling — the opposite of
    // what NEO-253 is for.
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const teamId = await insertTeam(t, { name: "Montreal Expos", sportId });

    await expect(
      t.withIdentity(ADMIN_IDENTITY).mutation(api.teams.saveTeamFields, {
        id: teamId,
        name: "Montréal Expos",
      }),
    ).resolves.toBeNull();

    const after = await getTeam(t, teamId);
    expect(after?.name).toBe("Montréal Expos");
    expect(after?.nameNormalized).toBe("expos montreal");
  });

  test("the same name under another sport is not a collision", async () => {
    const t = convexTest(schema, modules);
    const baseball = await seedSport(t, "Baseball");
    const basketball = await seedSport(t, "Basketball");
    await insertTeam(t, { name: "Chicago Bulls", sportId: basketball });
    const editing = await insertTeam(t, { name: "Chicago Cubs", sportId: baseball });

    await expect(
      t.withIdentity(ADMIN_IDENTITY).mutation(api.teams.saveTeamFields, {
        id: editing,
        name: "Chicago Bulls",
      }),
    ).resolves.toBeNull();
  });
});

describe("saveTeamFields sets or clears the MLB id (NEO-689)", () => {
  const MEMBER = {
    subject: "user_team_member",
    issuer: "https://clerk.example.com",
    tokenIdentifier: "clerk|user_team_member",
  };

  async function seedWithIds(t: T) {
    const sportId = await seedSport(t);
    const id = await insertTeam(t, { name: "Padres", location: "San Diego", sportId });
    await t.run(async (ctx) =>
      ctx.db.patch(id, { externalIds: { wikidataId: "Q650850", espnId: "25" } }),
    );
    return { sportId, id };
  }
  const externalIdsOf = async (t: T, id: Id<"teams">) => (await getTeam(t, id))?.externalIds;

  test("sets the MLB id, keeping the other ids and fields", async () => {
    const t = convexTest(schema, modules);
    const { id } = await seedWithIds(t);
    const before = await getTeam(t, id);

    await t.withIdentity(ADMIN_IDENTITY).mutation(api.teams.saveTeamFields, { id, mlbamId: 135 });

    const after = await getTeam(t, id);
    expect(after?.externalIds).toEqual({ wikidataId: "Q650850", espnId: "25", mlbamId: 135 });
    expect(after?.name).toBe(before?.name);
    expect(after?.location).toBe(before?.location);
    expect(after?.nameNormalized).toBe(before?.nameNormalized);
  });

  test("null clears the MLB id and keeps the other ids", async () => {
    const t = convexTest(schema, modules);
    const { id } = await seedWithIds(t);
    await t.withIdentity(ADMIN_IDENTITY).mutation(api.teams.saveTeamFields, { id, mlbamId: 135 });

    await t.withIdentity(ADMIN_IDENTITY).mutation(api.teams.saveTeamFields, { id, mlbamId: null });

    expect(await externalIdsOf(t, id)).toEqual({ wikidataId: "Q650850", espnId: "25" });
  });

  test("clearing the only id drops the whole container", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const id = await insertTeam(t, { name: "Padres", sportId });
    await t.withIdentity(ADMIN_IDENTITY).mutation(api.teams.saveTeamFields, { id, mlbamId: 135 });

    await t.withIdentity(ADMIN_IDENTITY).mutation(api.teams.saveTeamFields, { id, mlbamId: null });

    expect(await externalIdsOf(t, id)).toBeUndefined();
  });

  test("omitting it leaves a stored MLB id alone", async () => {
    const t = convexTest(schema, modules);
    const { id } = await seedWithIds(t);
    await t.withIdentity(ADMIN_IDENTITY).mutation(api.teams.saveTeamFields, { id, mlbamId: 135 });

    await t
      .withIdentity(ADMIN_IDENTITY)
      .mutation(api.teams.saveTeamFields, { id, location: "SD" });

    expect(await externalIdsOf(t, id)).toEqual({
      wikidataId: "Q650850",
      espnId: "25",
      mlbamId: 135,
    });
  });

  test("sets the MLB id together with another field in one call", async () => {
    const t = convexTest(schema, modules);
    const { id } = await seedWithIds(t);

    await t
      .withIdentity(ADMIN_IDENTITY)
      .mutation(api.teams.saveTeamFields, { id, location: "SD", mlbamId: 135 });

    const after = await getTeam(t, id);
    expect(after?.location).toBe("SD");
    expect(after?.externalIds).toEqual({ wikidataId: "Q650850", espnId: "25", mlbamId: 135 });
  });

  test("a refused rename in the same call writes no MLB id", async () => {
    const t = convexTest(schema, modules);
    const { sportId, id } = await seedWithIds(t);
    await insertTeam(t, { name: "Giants", location: "San Francisco", sportId });

    await expect(
      t.withIdentity(ADMIN_IDENTITY).mutation(api.teams.saveTeamFields, {
        id,
        name: "Giants",
        location: "San Francisco",
        mlbamId: 135,
      }),
    ).rejects.toThrow(/NAME_TAKEN/);

    expect(await externalIdsOf(t, id)).toEqual({ wikidataId: "Q650850", espnId: "25" });
  });

  test("refuses an id that is not a positive whole number, without echoing it", async () => {
    const t = convexTest(schema, modules);
    const { id } = await seedWithIds(t);

    for (const bad of [0, -5, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 2]) {
      const message = await rejectionMessage(
        t.withIdentity(ADMIN_IDENTITY).mutation(api.teams.saveTeamFields, { id, mlbamId: bad }),
      );
      expect(message).toMatch(/MLB id is not a positive whole number/);
      expect(message).not.toContain(String(bad));
    }
    expect(await externalIdsOf(t, id)).toEqual({ wikidataId: "Q650850", espnId: "25" });
  });

  test("two teams of one sport may hold the same MLB id (era rows of one club)", async () => {
    const t = convexTest(schema, modules);
    const { sportId, id } = await seedWithIds(t);
    const earlier = await insertTeam(t, { name: "Padres", location: "San Diego", sportId });
    await t.run(async (ctx) => ctx.db.patch(earlier, { yearsActive: { from: 1969, to: 1990 } }));
    await t
      .withIdentity(ADMIN_IDENTITY)
      .mutation(api.teams.saveTeamFields, { id: earlier, mlbamId: 135 });

    await t.withIdentity(ADMIN_IDENTITY).mutation(api.teams.saveTeamFields, { id, mlbamId: 135 });

    expect((await externalIdsOf(t, id))?.mlbamId).toBe(135);
    expect((await externalIdsOf(t, earlier))?.mlbamId).toBe(135);
  });

  test("refuses a signed-in non-admin and writes nothing", async () => {
    const t = convexTest(schema, modules);
    const { id } = await seedWithIds(t);

    await expect(
      t.withIdentity(MEMBER).mutation(api.teams.saveTeamFields, { id, mlbamId: 135 }),
    ).rejects.toThrow(/admin access required/i);
    expect(await externalIdsOf(t, id)).toEqual({ wikidataId: "Q650850", espnId: "25" });
  });
});
