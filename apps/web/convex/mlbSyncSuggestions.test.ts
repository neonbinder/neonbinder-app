/**
 * NEO-677 — the suggestions owner module: the helpers the nightly sync calls,
 * the admin queries, and approve / dismiss for every kind.
 *
 * Every test asserts the rows left behind, not just a status: a status alone
 * stays green while the wrong field was written. Ids are invented (>= 900000).
 */
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";
import {
  clearSuggestion,
  raiseBirthYearEdit,
  upsertSuggestion,
  type MlbSyncSuggestionDraft,
} from "./mlbSyncSuggestions";
import { suggestionStillHolds } from "./lib/mlbSyncSuggestion";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin", role: "admin" };
const S = 2026;
type T = ReturnType<typeof convexTest>;

afterEach(() => vi.unstubAllEnvs());

async function seedSport(t: T) {
  return t.run(async (ctx) =>
    ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    }),
  );
}

async function seedLeague(t: T, sportId: Id<"selectorOptions">, name = "Major League Baseball") {
  return t.run(async (ctx) =>
    ctx.db.insert("leagues", {
      name,
      nameNormalized: name.toLowerCase(),
      sportId,
      level: "major",
      lastUpdated: 1_700_000_000_000,
    }),
  );
}

async function seedTeam(
  t: T,
  sportId: Id<"selectorOptions">,
  parts: {
    location?: string;
    name: string;
    years?: { from: number; to?: number };
    aliases?: string[];
    leagueId?: Id<"leagues">;
    mlbamId?: number;
    parentClubs?: Array<{ parentTeamId: Id<"teams">; fromYear: number; toYear?: number }>;
  },
) {
  const full = parts.location ? `${parts.location} ${parts.name}` : parts.name;
  return t.run(async (ctx) => {
    const id = await ctx.db.insert("teams", {
      name: parts.name,
      ...(parts.location ? { location: parts.location } : {}),
      nameNormalized: normalizeTeamName(full),
      sportId,
      ...(parts.years ? { yearsActive: parts.years } : {}),
      ...(parts.aliases ? { aliases: parts.aliases } : {}),
      ...(parts.leagueId ? { leagueId: parts.leagueId } : {}),
      ...(parts.mlbamId !== undefined ? { externalIds: { mlbamId: parts.mlbamId } } : {}),
      ...(parts.parentClubs ? { parentClubs: parts.parentClubs } : {}),
      lastUpdated: 1_700_000_000_000,
    });
    for (const alias of parts.aliases ?? []) {
      await ctx.db.insert("teamAliases", { teamId: id, sportId, aliasNormalized: normalizeTeamName(alias) });
    }
    return id;
  });
}

async function seedPlayer(
  t: T,
  sportId: Id<"selectorOptions">,
  name: string,
  extra: {
    birthYear?: number;
    birthDate?: string;
    mlbamId?: number;
    aliases?: string[];
    teamYears?: Array<{ teamId: Id<"teams">; fromYear?: number; toYear?: number; role?: "manager" | "coach" }>;
  } = {},
) {
  return t.run(async (ctx) =>
    ctx.db.insert("players", {
      name,
      nameNormalized: normalizePlayerName(name),
      sportId,
      ...(extra.birthYear !== undefined ? { birthYear: extra.birthYear } : {}),
      ...(extra.birthDate !== undefined ? { birthDate: extra.birthDate } : {}),
      ...(extra.mlbamId !== undefined ? { externalIds: { mlbamId: extra.mlbamId } } : {}),
      ...(extra.aliases ? { aliases: extra.aliases } : {}),
      ...(extra.teamYears ? { teamYears: extra.teamYears } : {}),
      lastUpdated: 1_700_000_000_000,
    }),
  );
}

const rowsOf = (t: T) => t.run(async (ctx) => ctx.db.query("mlbSyncSuggestions").collect());
const get = <TName extends "teams" | "players">(t: T, table: TName, id: Id<TName>) =>
  t.run(async (ctx) => ctx.db.get(id) as Promise<Doc<TName> | null>);

/** Insert through the owner's writer, inside a mutation context. */
const upsert = (t: T, draft: MlbSyncSuggestionDraft) =>
  t.run(async (ctx) => upsertSuggestion(ctx, draft));

async function suggestionIdFor(t: T, targetId: string, kind: string) {
  const rows = await rowsOf(t);
  const hit = rows.find((r) => r.targetId === targetId && r.kind === kind);
  if (!hit) throw new Error("no such suggestion row");
  return hit._id;
}

const identityDraft = (
  targetId: Id<"players">,
  over: Partial<Extract<MlbSyncSuggestionDraft, { kind: "playerIdentity" }>> = {},
): MlbSyncSuggestionDraft => ({
  kind: "playerIdentity",
  targetId,
  season: S,
  reason: "nameTie",
  mlbamId: 987654,
  mlbName: "Quill Ferrant",
  otherPlayerIds: [],
  ...over,
});

// ---------------------------------------------------------------------------

describe("upsertSuggestion", () => {
  test("inserts, then writes nothing for the same value, then updates in place", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const playerId = await seedPlayer(t, sportId, "Quill Ferrent");
    const draft: MlbSyncSuggestionDraft = {
      kind: "playerName",
      targetId: playerId,
      season: S,
      mlbName: "Quill Ferrant",
    };
    expect(await upsert(t, draft)).toBe("inserted");
    const [first] = await rowsOf(t);
    expect(await upsert(t, draft)).toBe("unchanged");
    const [again] = await rowsOf(t);
    expect(again).toEqual(first); // not even `updatedAt` moved: a rerun writes nothing
    expect(await upsert(t, { ...draft, mlbName: "Quill Ferrante" })).toBe("updated");
    const rows = await rowsOf(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]._id).toBe(first._id);
    expect(rows[0]).toMatchObject({ mlbName: "Quill Ferrante" });
  });

  test("a playerIdentity row is one per target and MLB id", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const playerId = await seedPlayer(t, sportId, "Quill Ferrant");
    expect(await upsert(t, identityDraft(playerId))).toBe("inserted");
    expect(await upsert(t, identityDraft(playerId, { mlbamId: 987655 }))).toBe("inserted");
    expect(await upsert(t, identityDraft(playerId))).toBe("unchanged");
    expect(await upsert(t, identityDraft(playerId, { mlbName: "Quill Ferrante" }))).toBe("updated");
    const rows = await rowsOf(t);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => (r.kind === "playerIdentity" ? r.mlbamId : 0)).sort()).toEqual([
      987654, 987655,
    ]);
  });

  test("a playerIdentity row is one per MLB person: a new raise replaces the older row wherever its target was", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const a = await seedPlayer(t, sportId, "Quill Ferrant");
    const b = await seedPlayer(t, sportId, "Quill Ferrante");
    expect(await upsert(t, identityDraft(a, { otherPlayerIds: [b] }))).toBe("inserted");
    // A later night: the candidates moved, so the lowest id is another player.
    // The question is the same person's, so the old row goes (not a new raise).
    expect(await upsert(t, identityDraft(b, { reason: "idHeldTwice", otherPlayerIds: [a] }))).toBe("updated");
    const rows = await rowsOf(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetId: b, reason: "idHeldTwice", mlbamId: 987654 });
    expect(await upsert(t, identityDraft(b, { reason: "idHeldTwice", otherPlayerIds: [a] }))).toBe("unchanged");
    // Residue: two rows for one person (written before this rule) collapse to one.
    await t.run(async (ctx) => {
      await ctx.db.insert("mlbSyncSuggestions", {
        ...(identityDraft(a) as Extract<MlbSyncSuggestionDraft, { kind: "playerIdentity" }>),
        updatedAt: 1,
      });
    });
    expect(await rowsOf(t)).toHaveLength(2);
    await upsert(t, identityDraft(b, { reason: "idHeldTwice", otherPlayerIds: [a] }));
    expect(await rowsOf(t)).toHaveLength(1);
  });

  test("refuses what is not fit to store and writes nothing", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const playerId = await seedPlayer(t, sportId, "Quill Ferrant");
    expect(
      await upsert(t, { kind: "playerName", targetId: playerId, season: S, mlbName: "   " }),
    ).toBe("invalid");
    expect(
      await upsert(t, {
        kind: "playerBirthDate",
        targetId: playerId,
        season: S,
        mlbBirthDate: "1990-02-30",
      }),
    ).toBe("invalid");
    expect(await rowsOf(t)).toEqual([]);
  });
});

describe("clearSuggestion", () => {
  test("deletes a target's rows of one kind; an MLB id narrows an identity clear", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const playerId = await seedPlayer(t, sportId, "Quill Ferrant");
    await upsert(t, identityDraft(playerId));
    await upsert(t, identityDraft(playerId, { mlbamId: 987655 }));
    await upsert(t, { kind: "playerName", targetId: playerId, season: S, mlbName: "Other Name" });

    expect(await t.run((ctx) => clearSuggestion(ctx, playerId, "playerIdentity", 987654))).toBe(1);
    expect(await t.run((ctx) => clearSuggestion(ctx, playerId, "playerIdentity", 111))).toBe(0);
    expect((await rowsOf(t)).map((r) => r.kind).sort()).toEqual(["playerIdentity", "playerName"]);
    expect(await t.run((ctx) => clearSuggestion(ctx, playerId, "playerIdentity"))).toBe(1);
    expect(await t.run((ctx) => clearSuggestion(ctx, playerId, "playerName"))).toBe(1);
    expect(await rowsOf(t)).toEqual([]);
  });
});

describe("sweepResolved", () => {
  test("a write: it refuses to run with the flag off (N3)", async () => {
    vi.stubEnv("MLB_SYNC_ENABLED", "");
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const resolved = await seedPlayer(t, sportId, "Quill Ferrant");
    await upsert(t, { kind: "playerName", targetId: resolved, season: S, mlbName: "Quill Ferrant" });
    await expect(t.mutation(internal.mlbSyncSuggestions.sweepResolved, {})).rejects.toThrow(
      /MLB_SYNC_ENABLED is not true/,
    );
    // Nothing was swept.
    expect(await rowsOf(t)).toHaveLength(1);
  });

  test("deletes resolved rows and keeps live ones, paging to the end", async () => {
    vi.stubEnv("MLB_SYNC_ENABLED", "true");
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const live = await seedPlayer(t, sportId, "Quill Ferrent");
    const resolved = await seedPlayer(t, sportId, "Quill Ferrant", { aliases: [] });
    const gone = await seedPlayer(t, sportId, "Vanished Person");
    const team = await seedTeam(t, sportId, { name: "Athletics" });
    await upsert(t, { kind: "playerName", targetId: live, season: S, mlbName: "Quill Ferrant" });
    await upsert(t, { kind: "playerName", targetId: resolved, season: S, mlbName: "Quill Ferrant" });
    await upsert(t, { kind: "playerName", targetId: gone, season: S, mlbName: "Vanished Persona" });
    await upsert(t, { kind: "teamName", targetId: team, season: S, mlbName: "Athletics" });
    await t.run(async (ctx) => ctx.db.delete(gone));

    let cleared = 0;
    let cursor: string | null = null;
    for (let i = 0; i < 5; i++) {
      const page: { cleared: number; isDone: boolean; continueCursor: string } = await t.mutation(
        internal.mlbSyncSuggestions.sweepResolved,
        { cursor },
      );
      cleared += page.cleared;
      if (page.isDone) break;
      cursor = page.continueCursor;
    }
    expect(cleared).toBe(3); // the player already named so, the missing target, the team that matches
    const left = await rowsOf(t);
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ kind: "playerName", targetId: live });
  });

  test("an identity row holds by its reason, read from the live holders", async () => {
    vi.stubEnv("MLB_SYNC_ENABLED", "true");
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const a = await seedPlayer(t, sportId, "Quill Ferrant");
    const b = await seedPlayer(t, sportId, "Quill Ferrante");
    const c = await seedPlayer(t, sportId, "Quill Ferrantes");
    // nameTie holds while nobody holds the id; idHeldTwice while two do.
    await upsert(t, identityDraft(a));
    await upsert(t, identityDraft(c, { reason: "idHeldTwice", mlbamId: 987655 }));
    await t.run(async (ctx) => {
      await ctx.db.patch(a, { externalIds: { mlbamId: 987654 } });
      await ctx.db.patch(b, { externalIds: { mlbamId: 987655 } });
      await ctx.db.patch(c, { externalIds: { mlbamId: 987655 } });
    });
    const page = await t.mutation(internal.mlbSyncSuggestions.sweepResolved, {});
    expect(page.cleared).toBe(1);
    const left = await rowsOf(t);
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ kind: "playerIdentity", reason: "idHeldTwice" });
  });
});

// ---------------------------------------------------------------------------

describe("teamName", () => {
  async function world(t: T) {
    const sportId = await seedSport(t);
    const leagueId = await seedLeague(t, sportId);
    const parentId = await seedTeam(t, sportId, { location: "Oakland", name: "Elders" });
    const team = await seedTeam(t, sportId, {
      location: "Oakland",
      name: "Athletics",
      years: { from: 1968 },
      leagueId,
      mlbamId: 900133,
      parentClubs: [{ parentTeamId: parentId, fromYear: 1990 }],
    });
    await upsert(t, {
      kind: "teamName",
      targetId: team,
      season: S,
      mlbLocation: "Las Vegas",
      mlbName: "Athletics",
    });
    return { sportId, leagueId, parentId, team };
  }

  test("approve creates the new era row, with the id and no parent club (P24), and ends the old era", async () => {
    const t = convexTest(schema, modules);
    const { team, leagueId } = await world(t);
    const id = await suggestionIdFor(t, team, "teamName");

    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: id });
    const teams = await t.run(async (ctx) => ctx.db.query("teams").collect());
    const created = teams.find((x) => x.location === "Las Vegas");
    // The new era's row comes back, for the screen's "Open {name}" link.
    expect(res).toEqual({ status: "approved", teamId: created?._id });
    expect(created).toMatchObject({
      name: "Athletics",
      yearsActive: { from: S },
      leagueId,
      externalIds: { mlbamId: 900133 },
    });
    // The nightly parent check fills the new era; the approval carries nothing over.
    expect(created).not.toHaveProperty("parentClubs");
    expect(await get(t, "teams", team)).toMatchObject({
      location: "Oakland",
      yearsActive: { from: 1968, to: S - 1 },
    });
    expect(await rowsOf(t)).toEqual([]);
  });

  test("approve is refused, writing nothing, when the old team has no Active from year (R3)", async () => {
    const t = convexTest(schema, modules);
    const { team } = await world(t);
    await t.run(async (ctx) => ctx.db.patch(team, { yearsActive: undefined }));
    const id = await suggestionIdFor(t, team, "teamName");
    await expect(
      t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: id }),
    ).rejects.toThrow("Fill in this team's Active from year first.");
    // No new era, the old one untouched, the question still open.
    expect(await t.run(async (ctx) => (await ctx.db.query("teams").collect()).length)).toBe(2);
    expect((await get(t, "teams", team))?.yearsActive).toBeUndefined();
    expect(await rowsOf(t)).toHaveLength(1);
    // Once the admin fills the year in, the same approve goes through.
    await t.run(async (ctx) => ctx.db.patch(team, { yearsActive: { from: 1968 } }));
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: id });
    expect(res.status).toBe("approved");
    expect(res.teamId).toBeDefined();
  });

  test("approve on a row that no longer holds is a no-op", async () => {
    const t = convexTest(schema, modules);
    const { team } = await world(t);
    const id = await suggestionIdFor(t, team, "teamName");
    await t.run(async (ctx) =>
      ctx.db.patch(team, { location: "Las Vegas", nameNormalized: normalizeTeamName("Las Vegas Athletics") }),
    );
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: id });
    expect(res).toEqual({ status: "stale" });
    expect(await t.run(async (ctx) => (await ctx.db.query("teams").collect()).length)).toBe(2);
    expect(await rowsOf(t)).toHaveLength(1);
  });

  test("approve refuses (writing nothing) when another team already holds the name as an alias", async () => {
    const t = convexTest(schema, modules);
    const { team, sportId } = await world(t);
    await seedTeam(t, sportId, { name: "Bystanders", aliases: ["Las Vegas Athletics"] });
    const id = await suggestionIdFor(t, team, "teamName");
    await expect(
      t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: id }),
    ).rejects.toThrow(/couldn't be added/);
    expect(await t.run(async (ctx) => (await ctx.db.query("teams").collect()).length)).toBe(3);
    expect(await get(t, "teams", team)).toMatchObject({ yearsActive: { from: 1968 } });
    expect(await rowsOf(t)).toHaveLength(1);
  });

  test("dismiss adds MLB's full name as an alias, so the row no longer holds", async () => {
    const t = convexTest(schema, modules);
    const { team } = await world(t);
    const id = await suggestionIdFor(t, team, "teamName");

    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.dismiss, { suggestionId: id });
    expect(res).toEqual({ status: "dismissed" });

    const live = await get(t, "teams", team);
    expect(live?.aliases).toEqual(["Las Vegas Athletics"]);
    const index = await t.run(async (ctx) =>
      ctx.db.query("teamAliases").withIndex("by_team_id", (q) => q.eq("teamId", team)).collect(),
    );
    expect(index.map((r) => r.aliasNormalized)).toEqual([normalizeTeamName("Las Vegas Athletics")]);
    expect(await rowsOf(t)).toEqual([]);
    // The same value, raised again, no longer describes a difference.
    expect(
      suggestionStillHolds(
        { kind: "teamName", targetId: team, season: S, updatedAt: 0, mlbLocation: "Las Vegas", mlbName: "Athletics" },
        live!,
      ),
    ).toBe(false);
  });
});

describe("teamParentClub", () => {
  async function world(t: T, mlbParent: boolean) {
    const sportId = await seedSport(t);
    const old = await seedTeam(t, sportId, { name: "Old Parents" });
    const mlb = await seedTeam(t, sportId, { name: "New Parents" });
    const team = await seedTeam(t, sportId, {
      name: "Hounds",
      parentClubs: [
        { parentTeamId: old, fromYear: 2010, toYear: 2018 },
        { parentTeamId: old, fromYear: 2019 },
      ],
    });
    await upsert(t, {
      kind: "teamParentClub",
      targetId: team,
      season: S,
      ...(mlbParent ? { mlbParentTeamId: mlb } : {}),
    });
    return { old, mlb, team };
  }

  test("approve ends the entry covering the season and starts MLB's parent", async () => {
    const t = convexTest(schema, modules);
    const { old, mlb, team } = await world(t, true);
    const id = await suggestionIdFor(t, team, "teamParentClub");
    await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: id });
    expect((await get(t, "teams", team))?.parentClubs).toEqual([
      { parentTeamId: old, fromYear: 2010, toYear: 2018 },
      { parentTeamId: old, fromYear: 2019, toYear: S - 1 },
      { parentTeamId: mlb, fromYear: S },
    ]);
    expect(await rowsOf(t)).toEqual([]);
  });

  test("approve drops an entry that began at the season; no MLB parent leaves none", async () => {
    const t = convexTest(schema, modules);
    const { old, team } = await world(t, false);
    await t.run(async (ctx) =>
      ctx.db.patch(team, { parentClubs: [{ parentTeamId: old, fromYear: S }] }),
    );
    const id = await suggestionIdFor(t, team, "teamParentClub");
    await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: id });
    expect((await get(t, "teams", team))?.parentClubs).toBeUndefined();
  });

  test("dismiss deletes the row and touches nothing else", async () => {
    const t = convexTest(schema, modules);
    const { team } = await world(t, true);
    const before = await get(t, "teams", team);
    const id = await suggestionIdFor(t, team, "teamParentClub");
    expect(
      await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.dismiss, { suggestionId: id }),
    ).toEqual({ status: "dismissed" });
    expect(await get(t, "teams", team)).toEqual(before);
    expect(await rowsOf(t)).toEqual([]);
  });
});

describe("playerName", () => {
  test("approve renames, keeps the old name as an alias and indexes it", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const player = await seedPlayer(t, sportId, "Quill Ferrent");
    await upsert(t, { kind: "playerName", targetId: player, season: S, mlbName: "Quill Ferrant" });
    const id = await suggestionIdFor(t, player, "playerName");

    expect(
      await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: id }),
    ).toEqual({ status: "approved" });

    expect(await get(t, "players", player)).toMatchObject({
      name: "Quill Ferrant",
      nameNormalized: normalizePlayerName("Quill Ferrant"),
      aliases: ["Quill Ferrent"],
    });
    const index = await t.run(async (ctx) =>
      ctx.db.query("playerAliases").withIndex("by_player_id", (q) => q.eq("playerId", player)).collect(),
    );
    expect(index.map((r) => r.aliasNormalized)).toEqual([normalizePlayerName("Quill Ferrent")]);
    expect(await rowsOf(t)).toEqual([]);
  });

  test("approve refuses NAME_TAKEN when another player of the sport holds the name", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const player = await seedPlayer(t, sportId, "Quill Ferrent");
    const other = await seedPlayer(t, sportId, "Quill Ferrant");
    await upsert(t, { kind: "playerName", targetId: player, season: S, mlbName: "Quill Ferrant" });
    const id = await suggestionIdFor(t, player, "playerName");
    await expect(
      t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: id }),
    ).rejects.toThrow(`NAME_TAKEN:${other}`);
    expect(await get(t, "players", player)).toMatchObject({ name: "Quill Ferrent" });
    expect(await rowsOf(t)).toHaveLength(1);
  });

  test("dismiss adds MLB's name as an alias, and the row no longer holds", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const player = await seedPlayer(t, sportId, "Quill Ferrent");
    await upsert(t, { kind: "playerName", targetId: player, season: S, mlbName: "Quill Ferrant" });
    const id = await suggestionIdFor(t, player, "playerName");
    expect(
      await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.dismiss, { suggestionId: id }),
    ).toEqual({ status: "dismissed" });
    const live = await get(t, "players", player);
    expect(live).toMatchObject({ name: "Quill Ferrent", aliases: ["Quill Ferrant"] });
    expect(
      suggestionStillHolds(
        { kind: "playerName", targetId: player, season: S, updatedAt: 0, mlbName: "Quill Ferrant" },
        live!,
      ),
    ).toBe(false);
    expect(await rowsOf(t)).toEqual([]);
  });
});

describe("playerBirthDate", () => {
  test("approve writes the MLB date and its year", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const player = await seedPlayer(t, sportId, "Quill Ferrant", { birthYear: 1990 });
    await upsert(t, {
      kind: "playerBirthDate",
      targetId: player,
      season: S,
      mlbBirthDate: "1991-04-05",
    });
    const id = await suggestionIdFor(t, player, "playerBirthDate");
    await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: id });
    expect(await get(t, "players", player)).toMatchObject({ birthDate: "1991-04-05", birthYear: 1991 });
    expect(await rowsOf(t)).toEqual([]);
  });

  test("dismiss of a dated row deletes it only", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const player = await seedPlayer(t, sportId, "Quill Ferrant", { birthYear: 1990 });
    await upsert(t, { kind: "playerBirthDate", targetId: player, season: S, mlbBirthDate: "1991-04-05" });
    const id = await suggestionIdFor(t, player, "playerBirthDate");
    await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.dismiss, { suggestionId: id });
    expect(await get(t, "players", player)).toMatchObject({ birthYear: 1990 });
    expect(await rowsOf(t)).toEqual([]);
  });

  test("a row with no MLB date has no approve and no dismiss (D10)", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const player = await seedPlayer(t, sportId, "Quill Ferrant", {
      birthYear: 1992,
      birthDate: "1991-04-05",
    });
    await upsert(t, { kind: "playerBirthDate", targetId: player, season: S });
    const id = await suggestionIdFor(t, player, "playerBirthDate");
    await expect(
      t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: id }),
    ).rejects.toThrow();
    await expect(
      t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.dismiss, { suggestionId: id }),
    ).rejects.toThrow();
    expect(await rowsOf(t)).toHaveLength(1);
  });

  test("savePlayerFields raises the row on a contradicting year and clears it on an agreeing one", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const player = await seedPlayer(t, sportId, "Quill Ferrant", {
      birthYear: 1991,
      birthDate: "1991-04-05",
    });
    const admin = t.withIdentity(ADMIN);

    await admin.mutation(api.players.savePlayerFields, { id: player, birthYear: 1993 });
    let rows = await rowsOf(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "playerBirthDate", targetId: player });
    expect(rows[0]).not.toHaveProperty("mlbBirthDate");

    // Saving the same contradiction again writes no second row.
    await admin.mutation(api.players.savePlayerFields, { id: player, birthYear: 1993 });
    expect(await rowsOf(t)).toHaveLength(1);

    await admin.mutation(api.players.savePlayerFields, { id: player, birthYear: 1991 });
    rows = await rowsOf(t);
    expect(rows).toEqual([]);

    // A year edit on a player with no birth date raises nothing.
    const bare = await seedPlayer(t, sportId, "Bare Player");
    await admin.mutation(api.players.savePlayerFields, { id: bare, birthYear: 1980 });
    expect(await rowsOf(t)).toEqual([]);
  });

  test("raiseBirthYearEdit leaves an MLB-dated row alone", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const player = await seedPlayer(t, sportId, "Quill Ferrant", {
      birthYear: 1993,
      birthDate: "1991-04-05",
    });
    await upsert(t, { kind: "playerBirthDate", targetId: player, season: S, mlbBirthDate: "1991-04-05" });
    await t.run((ctx) => raiseBirthYearEdit(ctx, player));
    const rows = await rowsOf(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ mlbBirthDate: "1991-04-05" });
  });
});

describe("playerIdentity", () => {
  async function world(t: T) {
    const sportId = await seedSport(t);
    const teamId = await seedTeam(t, sportId, { name: "Hounds" });
    const a = await seedPlayer(t, sportId, "Quill Ferrant");
    const b = await seedPlayer(t, sportId, "Quill Ferrante");
    await upsert(t, identityDraft(a, { otherPlayerIds: [b], rosterTeamId: teamId, mlbBirthDate: "1991-04-05" }));
    return { sportId, teamId, a, b };
  }

  test("approving a candidate writes the id and the closed stint, and clears every row for that id", async () => {
    const t = convexTest(schema, modules);
    const { teamId, a, b } = await world(t);
    const id = await suggestionIdFor(t, a, "playerIdentity");

    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, {
      suggestionId: id,
      choice: b,
    });
    expect(res).toEqual({ status: "approved", playerId: b });
    expect(await get(t, "players", b)).toMatchObject({
      externalIds: { mlbamId: 987654 },
      teamYears: [{ teamId, fromYear: S, toYear: S }],
    });
    expect((await get(t, "players", a))?.externalIds).toBeUndefined();
    expect(await rowsOf(t)).toEqual([]);
  });

  describe("holderOutsideSport (P19)", () => {
    async function outsideWorld(t: T) {
      const sportId = await seedSport(t);
      const hockey = await t.run(async (ctx) =>
        ctx.db.insert("selectorOptions", {
          level: "sport",
          value: "Hockey",
          platformData: {},
          children: [],
          lastUpdated: 1_700_000_000_000,
        }),
      );
      const teamId = await seedTeam(t, sportId, { name: "Hounds" });
      const holder = await seedPlayer(t, hockey, "Quill Ferrent", { mlbamId: 987654 });
      await upsert(
        t,
        identityDraft(holder, {
          reason: "holderOutsideSport",
          rosterTeamId: teamId,
          mlbBirthDate: "1991-04-05",
        }),
      );
      return { sportId, hockey, teamId, holder };
    }
    const sportsOf = (t: T, playerId: Id<"players">) =>
      t.run(async (ctx) =>
        (await ctx.db.query("playerSports").collect())
          .filter((r) => r.playerId === playerId)
          .map((r) => r.sportId),
      );

    test("the row is live while the holder is outside baseball, and projects no other players", async () => {
      const t = convexTest(schema, modules);
      const { holder } = await outsideWorld(t);
      const view = await t.withIdentity(ADMIN).query(api.mlbSyncSuggestions.forTarget, { targetId: holder });
      expect(view).toHaveLength(1);
      expect(view[0]).toMatchObject({ kind: "playerIdentity", reason: "holderOutsideSport", otherPlayers: [] });
    });

    test("approving 'same as this player' adds baseball, the stint, the birth date and the alias, and clears the row", async () => {
      const t = convexTest(schema, modules);
      const { sportId, hockey, teamId, holder } = await outsideWorld(t);
      const id = await suggestionIdFor(t, holder, "playerIdentity");
      const res = await t
        .withIdentity(ADMIN)
        .mutation(api.mlbSyncSuggestions.approve, { suggestionId: id, choice: holder });
      expect(res).toEqual({ status: "approved", playerId: holder });
      expect(await sportsOf(t, holder)).toEqual([sportId]);
      expect(await get(t, "players", holder)).toMatchObject({
        sportId: hockey,
        externalIds: { mlbamId: 987654 },
        teamYears: [{ teamId, fromYear: S, toYear: S }],
        birthDate: "1991-04-05",
        birthYear: 1991,
        aliases: ["Quill Ferrant"],
      });
      expect(await rowsOf(t)).toEqual([]);
      expect((await t.run((ctx) => ctx.db.query("players").collect())).length).toBe(1);
    });

    test("a birth year MLB contradicts refuses the link without 'choose another', and adds no sport (G2)", async () => {
      const t = convexTest(schema, modules);
      const { holder } = await outsideWorld(t);
      await t.run(async (ctx) => ctx.db.patch(holder, { birthYear: 1985 }));
      const id = await suggestionIdFor(t, holder, "playerIdentity");
      const refusal = t
        .withIdentity(ADMIN)
        .mutation(api.mlbSyncSuggestions.approve, { suggestionId: id, choice: holder });
      await expect(refusal).rejects.toThrow(/birth year contradicts MLB's\. Settle the birth date first\./);
      await expect(refusal).rejects.not.toThrow(/choose another/);
      expect(await sportsOf(t, holder)).toEqual([]);
      expect(await rowsOf(t)).toHaveLength(1);
    });

    test("a player outside the choices is refused and adds no sport (N6)", async () => {
      const t = convexTest(schema, modules);
      const { sportId, holder } = await outsideWorld(t);
      const stranger = await seedPlayer(t, sportId, "Someone Else");
      const id = await suggestionIdFor(t, holder, "playerIdentity");
      await expect(
        t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: id, choice: stranger }),
      ).rejects.toThrow(/isn't one of the choices/);
      expect(await sportsOf(t, holder)).toEqual([]);
      expect(await sportsOf(t, stranger)).toEqual([]);
      expect(await get(t, "players", stranger)).toMatchObject({ name: "Someone Else" });
      expect((await get(t, "players", stranger))?.externalIds).toBeUndefined();
      expect(await rowsOf(t)).toHaveLength(1);
    });

    test("'A new player' is refused: his id is already a player here", async () => {
      const t = convexTest(schema, modules);
      const { holder } = await outsideWorld(t);
      const id = await suggestionIdFor(t, holder, "playerIdentity");
      await expect(
        t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: id, choice: "new" }),
      ).rejects.toThrow(/already a player here/);
      expect(await rowsOf(t)).toHaveLength(1);
      expect(await sportsOf(t, holder)).toEqual([]);
    });

    test("stale once the holder is in baseball, or a second player holds the id; dismiss deletes it", async () => {
      const t = convexTest(schema, modules);
      const { sportId, holder } = await outsideWorld(t);
      const id = await suggestionIdFor(t, holder, "playerIdentity");
      // A second holder: no longer a one-holder question.
      const other = await seedPlayer(t, sportId, "Someone Else", { mlbamId: 987654 });
      expect(
        await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: id, choice: holder }),
      ).toEqual({ status: "stale" });
      await t.run(async (ctx) => ctx.db.patch(other, { externalIds: undefined }));
      // The operator added baseball some other way: nothing left to ask.
      await t.run(async (ctx) => ctx.db.insert("playerSports", { playerId: holder, sportId, nameNormalized: "quill ferrent" }));
      expect(
        await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.dismiss, { suggestionId: id }),
      ).toEqual({ status: "stale" });
      expect(await t.withIdentity(ADMIN).query(api.mlbSyncSuggestions.forTarget, { targetId: holder })).toEqual([]);
    });

    test("dismiss deletes the row and moves nobody", async () => {
      const t = convexTest(schema, modules);
      const { holder } = await outsideWorld(t);
      const id = await suggestionIdFor(t, holder, "playerIdentity");
      expect(
        await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.dismiss, { suggestionId: id }),
      ).toEqual({ status: "dismissed" });
      expect(await rowsOf(t)).toEqual([]);
      expect(await sportsOf(t, holder)).toEqual([]);
    });

    test("the nightly sweep keeps it while outside and drops it once he is in baseball", async () => {
      vi.stubEnv("MLB_SYNC_ENABLED", "true");
      const t = convexTest(schema, modules);
      const { sportId, holder } = await outsideWorld(t);
      const run = () => t.mutation(internal.mlbSyncSuggestions.sweepResolved, { cursor: null });
      expect((await run()).cleared).toBe(0);
      await t.run(async (ctx) => ctx.db.insert("playerSports", { playerId: holder, sportId, nameNormalized: "quill ferrent" }));
      expect((await run()).cleared).toBe(1);
      expect(await rowsOf(t)).toEqual([]);
    });
  });

  test("an MLB name over the alias limit is not stored as an alias, and the link still lands (D4)", async () => {
    const t = convexTest(schema, modules);
    const { teamId, a } = await world(t);
    const long = `Quill ${"Ferrantelongname ".repeat(5)}`.trim();
    expect(long.length).toBeGreaterThan(64);
    await upsert(t, identityDraft(a, { mlbName: long, rosterTeamId: teamId }));
    const id = await suggestionIdFor(t, a, "playerIdentity");
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: id, choice: a });
    expect(res).toEqual({ status: "approved", playerId: a });
    const after = await get(t, "players", a);
    expect(after?.externalIds?.mlbamId).toBe(987654);
    expect(after?.aliases ?? []).toEqual([]);
    expect(after?.teamYears).toEqual([{ teamId, fromYear: S, toYear: S }]);
  });

  test("the stint dedupes the way the loader does: an existing overlapping stint is not doubled", async () => {
    const t = convexTest(schema, modules);
    const { teamId, a } = await world(t);
    await t.run(async (ctx) => ctx.db.patch(a, { teamYears: [{ teamId, fromYear: 2024 }] }));
    const id = await suggestionIdFor(t, a, "playerIdentity");
    await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: id, choice: a });
    expect((await get(t, "players", a))?.teamYears).toEqual([{ teamId, fromYear: 2024 }]);
    expect((await get(t, "players", a))?.externalIds?.mlbamId).toBe(987654);
  });

  // P17: "same as" follows the loader's adopt rules.
  test("a birth year MLB contradicts refuses the answer and writes nothing (P17)", async () => {
    const t = convexTest(schema, modules);
    const { a, b } = await world(t);
    await t.run(async (ctx) => ctx.db.patch(b, { birthYear: 1985 }));
    const id = await suggestionIdFor(t, a, "playerIdentity");
    await expect(
      t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: id, choice: b }),
    ).rejects.toThrow(/birth year contradicts/);
    expect(await get(t, "players", b)).toMatchObject({ birthYear: 1985 });
    expect((await get(t, "players", b))?.externalIds).toBeUndefined();
    expect((await get(t, "players", b))?.birthDate).toBeUndefined();
    expect(await rowsOf(t)).toHaveLength(1);
  });

  test("the birth date is filled where the player has none, never replaced (P17)", async () => {
    const t = convexTest(schema, modules);
    const { sportId, a, b } = await world(t);
    // a: no year at all (the date brings the year); b: a year that agrees.
    await t.run(async (ctx) => ctx.db.patch(b, { birthYear: 1991 }));
    const ida = await suggestionIdFor(t, a, "playerIdentity");
    await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: ida, choice: a });
    expect(await get(t, "players", a)).toMatchObject({ birthDate: "1991-04-05", birthYear: 1991 });

    const c = await seedPlayer(t, sportId, "Quill Ferrantino", { birthYear: 1991 });
    await upsert(t, identityDraft(c, { mlbamId: 987660, mlbBirthDate: "1991-04-05" }));
    await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, {
      suggestionId: await suggestionIdFor(t, c, "playerIdentity"),
      choice: c,
    });
    expect(await get(t, "players", c)).toMatchObject({ birthDate: "1991-04-05", birthYear: 1991 });

    // A different date in the same year is a disagreement, not an overwrite.
    const d = await seedPlayer(t, sportId, "Quill Ferrantis", { birthYear: 1991, birthDate: "1991-06-01" });
    await upsert(t, identityDraft(d, { mlbamId: 987661, mlbBirthDate: "1991-04-05" }));
    await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, {
      suggestionId: await suggestionIdFor(t, d, "playerIdentity"),
      choice: d,
    });
    expect(await get(t, "players", d)).toMatchObject({ birthDate: "1991-06-01", birthYear: 1991 });
    expect((await get(t, "players", d))?.externalIds?.mlbamId).toBe(987661);
  });

  test("MLB's name becomes an alias when it differs from the player's, and only then (P17)", async () => {
    const t = convexTest(schema, modules);
    const { a, b } = await world(t);
    const idb = await suggestionIdFor(t, a, "playerIdentity");
    await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: idb, choice: b });
    // b is "Quill Ferrante"; MLB calls him "Quill Ferrant".
    expect((await get(t, "players", b))?.aliases).toEqual(["Quill Ferrant"]);
    expect(
      await t.run(async (ctx) => (await ctx.db.query("playerAliases").collect()).map((r) => r.playerId)),
    ).toEqual([b]);

    const same = convexTest(schema, modules);
    const w = await world(same);
    await same.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, {
      suggestionId: await suggestionIdFor(same, w.a, "playerIdentity"),
      choice: w.a,
    });
    expect((await get(same, "players", w.a))?.aliases).toBeUndefined();
  });

  // P18: the stint runs the roster pass's classifier.
  test("a stint the season continues is extended, not doubled (P18)", async () => {
    const t = convexTest(schema, modules);
    const { teamId, a } = await world(t);
    await t.run(async (ctx) => ctx.db.patch(a, { teamYears: [{ teamId, fromYear: 2024, toYear: S - 1 }] }));
    await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, {
      suggestionId: await suggestionIdFor(t, a, "playerIdentity"),
      choice: a,
    });
    expect((await get(t, "players", a))?.teamYears).toEqual([{ teamId, fromYear: 2024, toYear: S }]);
  });

  test("a row with no roster team adds no stint (P18: a rehab visit raised it)", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await world(t);
    const solo = await seedPlayer(t, sportId, "Quill Ferrantor");
    await upsert(t, identityDraft(solo, { mlbamId: 987670 }));
    await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, {
      suggestionId: await suggestionIdFor(t, solo, "playerIdentity"),
      choice: solo,
    });
    const after = await get(t, "players", solo);
    expect(after?.externalIds?.mlbamId).toBe(987670);
    expect(after?.teamYears).toBeUndefined();
  });

  test("refuses when another player holds the id, or the chosen one holds a different id", async () => {
    const t = convexTest(schema, modules);
    const { a, b } = await world(t);
    // Two players hold the id; choosing one still leaves the other holding it.
    await upsert(t, identityDraft(a, { reason: "idHeldTwice", otherPlayerIds: [b] }));
    await t.run(async (ctx) => {
      await ctx.db.patch(a, { externalIds: { mlbamId: 987654 } });
      await ctx.db.patch(b, { externalIds: { mlbamId: 987654 } });
    });
    const id = await suggestionIdFor(t, a, "playerIdentity");
    await expect(
      t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: id, choice: a }),
    ).rejects.toThrow(/already holds/);

    // The chosen player already answers to a different MLB person.
    await t.run(async (ctx) => {
      await ctx.db.patch(b, { externalIds: undefined });
      await ctx.db.patch(a, { externalIds: { mlbamId: 900500 } });
    });
    await upsert(t, identityDraft(a, { reason: "holdsOtherId", otherPlayerIds: [b] }));
    const id2 = await suggestionIdFor(t, a, "playerIdentity");
    await expect(
      t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: id2, choice: a }),
    ).rejects.toThrow(/different MLB person/);
    expect((await get(t, "players", a))?.externalIds?.mlbamId).toBe(900500);
  });

  test("refuses a choice that is not one of the candidates, and needs a choice", async () => {
    const t = convexTest(schema, modules);
    const { sportId, a } = await world(t);
    const stranger = await seedPlayer(t, sportId, "Someone Else");
    const id = await suggestionIdFor(t, a, "playerIdentity");
    await expect(
      t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: id, choice: stranger }),
    ).rejects.toThrow(/isn't one of the choices/);
    await expect(
      t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: id }),
    ).rejects.toThrow(/Choose/);
  });

  test("choosing new creates the player with the id and the stint through the roster loader", async () => {
    const t = convexTest(schema, modules);
    const { teamId, a, b } = await world(t);
    const id = await suggestionIdFor(t, a, "playerIdentity");
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, {
      suggestionId: id,
      choice: "new",
    });
    expect(res.status).toBe("approved");
    const created = await get(t, "players", res.playerId!);
    expect(created).toMatchObject({
      name: "Quill Ferrant",
      birthDate: "1991-04-05",
      birthYear: 1991,
      externalIds: { mlbamId: 987654 },
      teamYears: [{ teamId, fromYear: S, toYear: S }],
    });
    expect(res.playerId).not.toBe(a);
    expect(res.playerId).not.toBe(b);
    expect(await rowsOf(t)).toEqual([]);
  });

  test("dismiss deletes that MLB id's rows only", async () => {
    const t = convexTest(schema, modules);
    const { a, b } = await world(t);
    await upsert(t, identityDraft(a, { mlbamId: 987655, mlbName: "Another Person" }));
    const id = await suggestionIdFor(t, a, "playerIdentity");
    const mine = (await rowsOf(t)).find((r) => r._id === id)!;
    expect(mine.kind === "playerIdentity" ? mine.mlbamId : 0).toBeGreaterThan(0);
    await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.dismiss, { suggestionId: id });
    const left = await rowsOf(t);
    expect(left.every((r) => r.kind === "playerIdentity" && r.mlbamId === 987655)).toBe(true);
    expect(left).toHaveLength(1);
    expect(left[0].targetId).toBe(a);
    expect(await get(t, "players", b)).toMatchObject({ name: "Quill Ferrante" });
  });
});

// ---------------------------------------------------------------------------

describe("the admin queries", () => {
  async function world(t: T) {
    const sportId = await seedSport(t);
    const parent = await seedTeam(t, sportId, { location: "Oakland", name: "Elders" });
    const team = await seedTeam(t, sportId, { location: "Oakland", name: "Athletics" });
    const a = await seedPlayer(t, sportId, "Quill Ferrant", { birthYear: 1991 });
    const b = await seedPlayer(t, sportId, "Quill Ferrante", { birthYear: 1992 });
    await upsert(t, { kind: "teamName", targetId: team, season: S, mlbLocation: "Las Vegas", mlbName: "Athletics" });
    await upsert(t, { kind: "teamParentClub", targetId: team, season: S, mlbParentTeamId: parent });
    await upsert(t, identityDraft(a, { otherPlayerIds: [b], rosterTeamId: parent, mlbBirthDate: "1991-04-05" }));
    await upsert(t, { kind: "playerName", targetId: b, season: S, mlbName: "Quill Ferrant Jr" });
    // A row that has stopped holding is invisible to every read.
    await upsert(t, { kind: "playerName", targetId: a, season: S, mlbName: "Quill Ferrant" });
    return { team, parent, a, b };
  }

  test("count, targets and list read live rows by screen; the stale one is not counted", async () => {
    const t = convexTest(schema, modules);
    const { team, a, b } = await world(t);
    const admin = t.withIdentity(ADMIN);

    expect(await admin.query(api.mlbSyncSuggestions.countPending, { screen: "teams" })).toEqual({
      count: 2,
      capped: false,
    });
    expect(await admin.query(api.mlbSyncSuggestions.countPending, { screen: "players" })).toEqual({
      count: 2,
      capped: false,
    });
    const targets = await admin.query(api.mlbSyncSuggestions.pendingTargets, { screen: "players" });
    expect([...targets.targetIds].sort()).toEqual([a, b].sort());
    expect(
      (await admin.query(api.mlbSyncSuggestions.pendingTargets, { screen: "teams" })).targetIds,
    ).toEqual([team]);

    const list = await admin.query(api.mlbSyncSuggestions.listPending, { screen: "teams" });
    expect(list.capped).toBe(false);
    const name = list.rows.find((r) => r.kind === "teamName")!;
    expect(name).toMatchObject({
      targetId: team,
      targetName: "Athletics",
      targetLocation: "Oakland",
      mlbLocation: "Las Vegas",
      mlbName: "Athletics",
      season: S,
    });
    const parentRow = list.rows.find((r) => r.kind === "teamParentClub")!;
    expect(parentRow.mlbParentTeam).toMatchObject({ name: "Elders", location: "Oakland" });

    const players = await admin.query(api.mlbSyncSuggestions.listPending, { screen: "players" });
    const identity = players.rows.find((r) => r.kind === "playerIdentity")!;
    expect(identity).toMatchObject({
      targetId: a,
      reason: "nameTie",
      mlbName: "Quill Ferrant",
      mlbBirthDate: "1991-04-05",
      otherPlayers: [{ _id: b, name: "Quill Ferrante", birthYear: 1992 }],
      rosterTeam: { name: "Elders" },
    });
  });

  test("count and badges examine at most 100 rows in all and say so as a floor (N5)", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    for (let i = 0; i < 60; i++) {
      const id = await seedPlayer(t, sportId, `Quill Namefold${String.fromCharCode(97 + (i % 26))}${i}`);
      await upsert(t, { kind: "playerName", targetId: id, season: S, mlbName: `Quill Renamed${i}` });
    }
    for (let i = 0; i < 60; i++) {
      const id = await seedPlayer(t, sportId, `Quill Birthfold${i}`);
      await upsert(t, { kind: "playerBirthDate", targetId: id, season: S, mlbBirthDate: "1990-01-02" });
    }
    const admin = t.withIdentity(ADMIN);
    const count = await admin.query(api.mlbSyncSuggestions.countPending, { screen: "players" });
    expect(count).toEqual({ count: 100, capped: true });
    const targets = await admin.query(api.mlbSyncSuggestions.pendingTargets, { screen: "players" });
    expect(targets.capped).toBe(true);
    expect(targets.targetIds).toHaveLength(100);
    // The Needs review list is read once, on demand, and keeps its own larger cap.
    const list = await admin.query(api.mlbSyncSuggestions.listPending, { screen: "players" });
    expect(list.rows).toHaveLength(120);
    expect(list.capped).toBe(false);
  });

  test("exactly 100 live rows is not capped, and a stale row is not counted (N5)", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    for (let i = 0; i < 100; i++) {
      const id = await seedPlayer(t, sportId, `Quill Exactly${i}`);
      await upsert(t, { kind: "playerName", targetId: id, season: S, mlbName: `Quill Renamed${i}` });
    }
    const admin = t.withIdentity(ADMIN);
    expect(await admin.query(api.mlbSyncSuggestions.countPending, { screen: "players" })).toEqual({
      count: 100,
      capped: false,
    });
  });

  test("forTarget returns that target's live rows; and no read carries the MLB id", async () => {
    const t = convexTest(schema, modules);
    const { team, a, b } = await world(t);
    const admin = t.withIdentity(ADMIN);

    const forTeam = await admin.query(api.mlbSyncSuggestions.forTarget, { targetId: team });
    expect(forTeam.map((r) => r.kind).sort()).toEqual(["teamName", "teamParentClub"]);
    expect(await admin.query(api.mlbSyncSuggestions.forTarget, { targetId: b })).toHaveLength(1);

    const everything = JSON.stringify([
      await admin.query(api.mlbSyncSuggestions.forTarget, { targetId: a }),
      await admin.query(api.mlbSyncSuggestions.listPending, { screen: "players" }),
      await admin.query(api.mlbSyncSuggestions.listPending, { screen: "teams" }),
      await admin.query(api.mlbSyncSuggestions.pendingTargets, { screen: "players" }),
      await admin.query(api.mlbSyncSuggestions.countPending, { screen: "players" }),
    ]);
    expect(everything).not.toContain("mlbamId");
    expect(everything).not.toContain("externalIds");
    expect(everything).not.toContain("987654");
  });
});

describe("testing.seedMyTestMlbSuggestion", () => {
  test("plants a row on a named player, through the owner's writer", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const player = await seedPlayer(t, sportId, "Quill Ferrent");
    const admin = t.withIdentity(ADMIN);
    const args = {
      kind: "playerName" as const,
      targetName: "Quill Ferrent",
      season: S,
      mlbName: "Quill Ferrant",
    };
    await admin.mutation(api.testing.seedMyTestMlbSuggestion, args);
    await admin.mutation(api.testing.seedMyTestMlbSuggestion, args);
    const rows = await rowsOf(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "playerName", targetId: player, mlbName: "Quill Ferrant" });
    await expect(
      admin.mutation(api.testing.seedMyTestMlbSuggestion, { ...args, targetName: "Nobody At All" }),
    ).rejects.toThrow(/exactly one player/);
  });

  test("refuses an MLB id below the synthetic range (N2)", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await seedPlayer(t, sportId, "Quill Ferrent");
    const admin = t.withIdentity(ADMIN);
    const args = {
      kind: "playerIdentity" as const,
      targetName: "Quill Ferrent",
      season: S,
      mlbName: "Quill Ferrant",
    };
    for (const bad of [0, 1, 660271, 899999, Number.NaN, -Infinity, 900000.5]) {
      await expect(
        admin.mutation(api.testing.seedMyTestMlbSuggestion, { ...args, mlbamId: bad }),
      ).rejects.toThrow(/900000 or higher/);
    }
    expect(await rowsOf(t)).toEqual([]);
    await admin.mutation(api.testing.seedMyTestMlbSuggestion, { ...args, mlbamId: 900000 });
    await admin.mutation(api.testing.seedMyTestMlbSuggestion, { ...args, mlbamId: 900002 });
    expect(await rowsOf(t)).toHaveLength(2);
  });

  test("NEO-678: plants a manager-overlap question, adding the manager stint the nightly would have written", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const ducks = await seedTeam(t, sportId, { location: "Akron", name: "Quackers" });
    const player = await seedPlayer(t, sportId, "Quill Ferrent", {
      teamYears: [{ teamId: ducks, fromYear: S, toYear: S }],
    });
    await seedPlayer(t, sportId, "Bare Ferrent");
    const admin = t.withIdentity(ADMIN);
    const args = {
      kind: "managerPlayingOverlap" as const,
      targetName: "Quill Ferrent",
      season: S,
      rosterTeamName: "Akron Quackers",
    };
    await admin.mutation(api.testing.seedMyTestMlbSuggestion, args);
    await admin.mutation(api.testing.seedMyTestMlbSuggestion, args);
    expect((await get(t, "players", player))?.teamYears).toEqual([
      { teamId: ducks, fromYear: S, toYear: S },
      { teamId: ducks, fromYear: S, toYear: S, role: "manager" },
    ]);
    const rows = await rowsOf(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "managerPlayingOverlap",
      targetId: player,
      season: S,
      teamId: ducks,
      playingStints: [{ fromYear: S }],
    });
    // No playing stint on that team in that season: refused, nothing planted.
    await expect(
      admin.mutation(api.testing.seedMyTestMlbSuggestion, { ...args, targetName: "Bare Ferrent" }),
    ).rejects.toThrow(/playing stint/);
    await expect(
      admin.mutation(api.testing.seedMyTestMlbSuggestion, { ...args, rosterTeamName: undefined }),
    ).rejects.toThrow(/managed team/);
    expect(await rowsOf(t)).toHaveLength(1);
  });

  test("NEO-858: plants a coach-overlap question (source coach), adding the coach stint, and a coach identity question", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const ducks = await seedTeam(t, sportId, { location: "Akron", name: "Quackers" });
    const player = await seedPlayer(t, sportId, "Quill Ferrent", {
      teamYears: [{ teamId: ducks, fromYear: S, toYear: S }],
    });
    const admin = t.withIdentity(ADMIN);
    const args = {
      kind: "managerPlayingOverlap" as const,
      targetName: "Quill Ferrent",
      season: S,
      rosterTeamName: "Akron Quackers",
      source: "coach" as const,
    };
    await admin.mutation(api.testing.seedMyTestMlbSuggestion, args);
    await admin.mutation(api.testing.seedMyTestMlbSuggestion, args);
    expect((await get(t, "players", player))?.teamYears).toEqual([
      { teamId: ducks, fromYear: S, toYear: S },
      { teamId: ducks, fromYear: S, toYear: S, role: "coach" },
    ]);
    const rows = await rowsOf(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "managerPlayingOverlap", targetId: player, teamId: ducks, role: "coach" });
    const [view] = await admin.query(api.mlbSyncSuggestions.forTarget, { targetId: player });
    expect(view).toMatchObject({ overlapRole: "coach" });

    // A coach identity question: `source` coach, the team he coaches.
    await seedPlayer(t, sportId, "Quill Ferrant");
    const other = await seedPlayer(t, sportId, "Quill Ferrante");
    await admin.mutation(api.testing.seedMyTestMlbSuggestion, {
      kind: "playerIdentity",
      targetName: "Quill Ferrant",
      otherPlayerNames: ["Quill Ferrante"],
      season: S,
      mlbamId: 900555,
      mlbName: "Quill Ferrant",
      rosterTeamName: "Akron Quackers",
      source: "coach",
    });
    const identity = (await rowsOf(t)).find((r) => r.kind === "playerIdentity");
    expect(identity).toMatchObject({ source: "coach", rosterTeamId: ducks, otherPlayerIds: [other] });
  });

  test("NEO-678: the manager-overlap case never writes to a player holding a real MLB id", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const ducks = await seedTeam(t, sportId, { location: "Akron", name: "Quackers" });
    const career = [{ teamId: ducks, fromYear: S, toYear: S }];
    const real = await seedPlayer(t, sportId, "Real Person", { teamYears: career });
    const fixture = await seedPlayer(t, sportId, "Quill Ferrent", { teamYears: career });
    await t.run(async (ctx) => {
      await ctx.db.patch(real, { externalIds: { mlbamId: 660271 } });
      await ctx.db.patch(fixture, { externalIds: { mlbamId: 900123 } });
    });
    const admin = t.withIdentity(ADMIN);
    const args = {
      kind: "managerPlayingOverlap" as const,
      season: S,
      rosterTeamName: "Akron Quackers",
    };

    await expect(
      admin.mutation(api.testing.seedMyTestMlbSuggestion, { ...args, targetName: "Real Person" }),
    ).rejects.toThrow(/never writes to a player with a real MLB id/);
    expect((await get(t, "players", real))?.teamYears).toEqual(career);
    expect(await rowsOf(t)).toEqual([]);

    // A fixture MLB id (900000 and up) is the spec's own: planted as usual.
    await admin.mutation(api.testing.seedMyTestMlbSuggestion, { ...args, targetName: "Quill Ferrent" });
    expect((await get(t, "players", fixture))?.teamYears).toEqual([
      ...career,
      { teamId: ducks, fromYear: S, toYear: S, role: "manager" },
    ]);
    expect(await rowsOf(t)).toHaveLength(1);
  });
});

describe("testing.seedMyTestMlbFields", () => {
  test("plants a player's birth date and MLB id, a team's parent clubs and a league's classes", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const league = await seedLeague(t, sportId, "International League");
    const player = await seedPlayer(t, sportId, "Quill Ferrent", { birthYear: 1990 });
    const parent = await seedTeam(t, sportId, { location: "New York", name: "Yankees" });
    const child = await seedTeam(t, sportId, { location: "Toledo", name: "Mud Hens" });
    const admin = t.withIdentity(ADMIN);

    await admin.mutation(api.testing.seedMyTestMlbFields, {
      player: { name: "Quill Ferrent", birthDate: "1991-03-04", mlbamId: 900123 },
      team: {
        name: "Toledo Mud Hens",
        parentClubs: [{ parentTeamName: "New York Yankees", fromYear: 2019, toYear: 2026 }],
      },
      league: {
        name: "International League",
        minorLeagueClasses: [{ class: "aaa", fromYear: 1946 }],
      },
    });

    const rows = await t.run(async (ctx) => ({
      player: await ctx.db.get(player),
      child: await ctx.db.get(child),
      league: await ctx.db.get(league),
    }));
    // birthYear is left as it was: only written when given.
    expect(rows.player).toMatchObject({ birthDate: "1991-03-04", birthYear: 1990 });
    expect(rows.player?.externalIds?.mlbamId).toBe(900123);
    expect(rows.child?.parentClubs).toEqual([{ parentTeamId: parent, fromYear: 2019, toYear: 2026 }]);
    expect(rows.league?.minorLeagueClasses).toEqual([{ class: "aaa", fromYear: 1946 }]);

    await admin.mutation(api.testing.seedMyTestMlbFields, {
      player: { name: "Quill Ferrent", birthDate: "1991-03-05", birthYear: 1991 },
    });
    const again = await t.run(async (ctx) => ctx.db.get(player));
    expect(again).toMatchObject({ birthDate: "1991-03-05", birthYear: 1991 });
    // An id planted earlier stays when a later call does not name one.
    expect(again?.externalIds?.mlbamId).toBe(900123);
  });

  test("plants a league's split season alone, leaving its classes, and takes it off again (NEO-1099)", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const league = await seedLeague(t, sportId, "Two Year League");
    const other = await seedLeague(t, sportId, "Two Year League North");
    const classes = [{ class: "aaa" as const, fromYear: 1946 }];
    await t.run(async (ctx) => ctx.db.patch(league, { minorLeagueClasses: classes }));
    const admin = t.withIdentity(ADMIN);

    await admin.mutation(api.testing.seedMyTestMlbFields, { league: { name: "Two Year League", splitSeason: true } });
    expect(await t.run(async (ctx) => ctx.db.get(league))).toMatchObject({
      splitSeason: true,
      minorLeagueClasses: classes,
    });
    // By exact name: the league whose name only starts the same is untouched.
    expect((await t.run(async (ctx) => ctx.db.get(other)))?.splitSeason).toBeUndefined();

    // Classes alone leave the flag as it is.
    await admin.mutation(api.testing.seedMyTestMlbFields, {
      league: { name: "Two Year League North", splitSeason: true },
    });
    await admin.mutation(api.testing.seedMyTestMlbFields, {
      league: { name: "Two Year League North", minorLeagueClasses: classes },
    });
    expect(await t.run(async (ctx) => ctx.db.get(other))).toMatchObject({
      splitSeason: true,
      minorLeagueClasses: classes,
    });

    await admin.mutation(api.testing.seedMyTestMlbFields, { league: { name: "Two Year League", splitSeason: false } });
    expect(await t.run(async (ctx) => ctx.db.get(league))).not.toHaveProperty("splitSeason");
  });

  test("refuses a split season where testing is off, to a non-admin, and on an unknown league (NEO-1099)", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const league = await seedLeague(t, sportId, "Two Year League");
    const seed = { league: { name: "Two Year League", splitSeason: true } };

    vi.stubEnv("TESTING_RESET_SECRET", "");
    await expect(t.withIdentity(ADMIN).mutation(api.testing.seedMyTestMlbFields, seed)).rejects.toThrow(/not enabled/);
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    await expect(t.mutation(api.testing.seedMyTestMlbFields, seed)).rejects.toThrow();
    await expect(
      t.withIdentity(ADMIN).mutation(api.testing.seedMyTestMlbFields, {
        league: { name: "Two Year", splitSeason: true },
      }),
    ).rejects.toThrow(/exactly one league/);
    expect((await t.run(async (ctx) => ctx.db.get(league)))?.splitSeason).toBeUndefined();
  });

  test("never marks a real league's season: one with an outside id, or its sport's own league (NEO-1099)", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await t.run(async (ctx) => ctx.db.patch(sportId, { sportConfig: { league: "HOME" } }));
    const linked = await seedLeague(t, sportId, "Linked League");
    await t.run(async (ctx) => ctx.db.patch(linked, { externalIds: { wikidataId: "Q1" } }));
    const configured = await seedLeague(t, sportId, "HOME");
    const admin = t.withIdentity(ADMIN);

    for (const [id, name] of [
      [linked, "Linked League"],
      [configured, "HOME"],
    ] as const) {
      for (const splitSeason of [true, false]) {
        await expect(
          admin.mutation(api.testing.seedMyTestMlbFields, { league: { name, splitSeason } }),
        ).rejects.toThrow(/never marks a real league/);
      }
      expect((await t.run(async (ctx) => ctx.db.get(id)))?.splitSeason).toBeUndefined();
    }
    // The class list has its own rule and is still allowed on them.
    await admin.mutation(api.testing.seedMyTestMlbFields, {
      league: { name: "HOME", minorLeagueClasses: [{ class: "aaa", fromYear: 1946 }] },
    });
  });

  test("refuses a bad date, a real-range MLB id, an unknown or ambiguous name, writing nothing", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const player = await seedPlayer(t, sportId, "Quill Ferrent");
    await seedTeam(t, sportId, { location: "Toledo", name: "Mud Hens" });
    const admin = t.withIdentity(ADMIN);

    await expect(
      admin.mutation(api.testing.seedMyTestMlbFields, { player: { name: "Quill Ferrent", birthDate: "1991-02-30" } }),
    ).rejects.toThrow(/real date/);
    for (const bad of [0, 660271, 899999]) {
      await expect(
        admin.mutation(api.testing.seedMyTestMlbFields, { player: { name: "Quill Ferrent", mlbamId: bad } }),
      ).rejects.toThrow(/900000 or higher/);
    }
    await expect(
      admin.mutation(api.testing.seedMyTestMlbFields, { player: { name: "Nobody At All", birthDate: "1991-03-04" } }),
    ).rejects.toThrow(/exactly one player/);
    // A later entry's refusal leaves the earlier one unwritten.
    await expect(
      admin.mutation(api.testing.seedMyTestMlbFields, {
        player: { name: "Quill Ferrent", birthDate: "1991-03-04" },
        team: { name: "Toledo Mud Hens", parentClubs: [{ parentTeamName: "No Such Club", fromYear: 2019 }] },
      }),
    ).rejects.toThrow(/exactly one team/);
    await expect(
      admin.mutation(api.testing.seedMyTestMlbFields, {
        league: { name: "No Such League", minorLeagueClasses: [] },
      }),
    ).rejects.toThrow(/exactly one league/);
    const after = await t.run(async (ctx) => ctx.db.get(player));
    expect(after?.birthDate).toBeUndefined();
    expect(after?.externalIds?.mlbamId).toBeUndefined();
  });

  test("never replaces a real MLB id, a non-empty parent-club list or a non-empty class list (S1)", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const league = await seedLeague(t, sportId, "International League");
    const real = await seedPlayer(t, sportId, "Real Person");
    await t.run(async (ctx) => {
      await ctx.db.patch(real, { externalIds: { mlbamId: 660271 } });
      await ctx.db.patch(league, { minorLeagueClasses: [{ class: "aaa", fromYear: 1946 }] });
    });
    const parent = await seedTeam(t, sportId, { location: "New York", name: "Yankees" });
    const child = await seedTeam(t, sportId, { location: "Toledo", name: "Mud Hens" });
    await t.run(async (ctx) => {
      await ctx.db.patch(child, { parentClubs: [{ parentTeamId: parent, fromYear: 2000 }] });
    });
    const admin = t.withIdentity(ADMIN);

    await expect(
      admin.mutation(api.testing.seedMyTestMlbFields, { player: { name: "Real Person", mlbamId: 900500 } }),
    ).rejects.toThrow(/never replaces a real MLB id/);
    await expect(
      admin.mutation(api.testing.seedMyTestMlbFields, { player: { name: "Real Person", birthDate: "1991-03-04" } }),
    ).rejects.toThrow(/never replaces a real MLB id/);
    await expect(
      admin.mutation(api.testing.seedMyTestMlbFields, {
        team: { name: "Toledo Mud Hens", parentClubs: [{ parentTeamName: "New York Yankees", fromYear: 2019 }] },
      }),
    ).rejects.toThrow(/parent-club list that already has entries/);
    // An empty list is a replacement too: it would wipe the entry.
    await expect(
      admin.mutation(api.testing.seedMyTestMlbFields, {
        team: { name: "Toledo Mud Hens", parentClubs: [] },
      }),
    ).rejects.toThrow(/parent-club list that already has entries/);
    await expect(
      admin.mutation(api.testing.seedMyTestMlbFields, {
        league: { name: "International League", minorLeagueClasses: [{ class: "aa", fromYear: 1960 }] },
      }),
    ).rejects.toThrow(/class list that already has entries/);

    const after = await t.run(async (ctx) => ({
      real: await ctx.db.get(real),
      child: await ctx.db.get(child),
      league: await ctx.db.get(league),
    }));
    expect(after.real?.externalIds?.mlbamId).toBe(660271);
    expect(after.real?.birthDate).toBeUndefined();
    expect(after.child?.parentClubs).toEqual([{ parentTeamId: parent, fromYear: 2000 }]);
    expect(after.league?.minorLeagueClasses).toEqual([{ class: "aaa", fromYear: 1946 }]);
  });

  test("bounds the birth year and the parent-club and class years (N1)", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const league = await seedLeague(t, sportId, "International League");
    const player = await seedPlayer(t, sportId, "Quill Ferrent");
    await seedTeam(t, sportId, { location: "New York", name: "Yankees" });
    const child = await seedTeam(t, sportId, { location: "Toledo", name: "Mud Hens" });
    const admin = t.withIdentity(ADMIN);

    const nextYear = new Date().getUTCFullYear() + 5;
    for (const bad of [Number.NaN, 1000, nextYear, 1990.5, Number.MAX_SAFE_INTEGER + 2]) {
      await expect(
        admin.mutation(api.testing.seedMyTestMlbFields, { player: { name: "Quill Ferrent", birthYear: bad } }),
      ).rejects.toThrow(/birth year is out of range/);
    }
    await expect(
      admin.mutation(api.testing.seedMyTestMlbFields, {
        team: {
          name: "Toledo Mud Hens",
          parentClubs: [{ parentTeamName: "New York Yankees", fromYear: 2020, toYear: 2019 }],
        },
      }),
    ).rejects.toThrow(/from before to/);
    await expect(
      admin.mutation(api.testing.seedMyTestMlbFields, {
        team: { name: "Toledo Mud Hens", parentClubs: [{ parentTeamName: "New York Yankees", fromYear: Number.NaN }] },
      }),
    ).rejects.toThrow(/whole years/);
    await expect(
      admin.mutation(api.testing.seedMyTestMlbFields, {
        league: { name: "International League", minorLeagueClasses: [{ class: "aaa", fromYear: 1990, toYear: 1980 }] },
      }),
    ).rejects.toThrow(/from before to/);

    const after = await t.run(async (ctx) => ({
      player: await ctx.db.get(player),
      child: await ctx.db.get(child),
      league: await ctx.db.get(league),
    }));
    expect(after.player?.birthYear).toBeUndefined();
    expect(after.child?.parentClubs).toBeUndefined();
    expect(after.league?.minorLeagueClasses).toBeUndefined();

    await admin.mutation(api.testing.seedMyTestMlbFields, { player: { name: "Quill Ferrent", birthYear: 1990 } });
    expect((await t.run(async (ctx) => ctx.db.get(player)))?.birthYear).toBe(1990);
  });
});

// ---------------------------------------------------------------------------
// NEO-678: where the person came from (`source`)
// ---------------------------------------------------------------------------

describe("playerIdentity source (NEO-678)", () => {
  async function sourced(t: T, source?: "manager" | "coach" | "draft") {
    const sportId = await seedSport(t);
    const teamId = await seedTeam(t, sportId, { name: "Hounds" });
    const a = await seedPlayer(t, sportId, "Quill Ferrant");
    const b = await seedPlayer(t, sportId, "Quill Ferrante");
    await upsert(
      t,
      identityDraft(a, {
        otherPlayerIds: [b],
        mlbBirthDate: "1991-04-05",
        // A draft pick has no team.
        ...(source !== "draft" ? { rosterTeamId: teamId } : {}),
        ...(source !== undefined ? { source } : {}),
      }),
    );
    return { teamId, a, b };
  }
  const approve = (t: T, suggestionId: Id<"mlbSyncSuggestions">, choice: Id<"players"> | "new") =>
    t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId, choice });

  test("the stored row and its view carry the source; a roster row carries none", async () => {
    const t = convexTest(schema, modules);
    const { a } = await sourced(t, "manager");
    const view = await t.withIdentity(ADMIN).query(api.mlbSyncSuggestions.forTarget, { targetId: a });
    expect(view[0]).toMatchObject({ kind: "playerIdentity", source: "manager" });
    const t2 = convexTest(schema, modules);
    const roster = await sourced(t2);
    const plain = await t2.withIdentity(ADMIN).query(api.mlbSyncSuggestions.forTarget, { targetId: roster.a });
    expect(plain[0]).not.toHaveProperty("source");
  });

  test("a stint view carries the role, so a manager stint can be told from a playing one", async () => {
    const t = convexTest(schema, modules);
    const { teamId, a } = await sourced(t, "manager");
    await t.run(async (ctx) =>
      ctx.db.patch(a, {
        teamYears: [
          { teamId, fromYear: 2019, toYear: 2019 },
          { teamId, fromYear: 2020, toYear: 2020, role: "manager" },
        ],
      }),
    );
    const view = await t.withIdentity(ADMIN).query(api.mlbSyncSuggestions.forTarget, { targetId: a });
    const stints = view[0].kind === "playerIdentity" ? view[0].targetStints : undefined;
    expect(stints?.map((x) => x.role)).toEqual([undefined, "manager"]);
  });

  test("approving 'same' on a manager question writes a manager stint, never a playing one", async () => {
    const t = convexTest(schema, modules);
    const { teamId, a, b } = await sourced(t, "manager");
    const id = await suggestionIdFor(t, a, "playerIdentity");
    await approve(t, id, b);
    expect((await get(t, "players", b))?.teamYears).toEqual([{ teamId, fromYear: S, toYear: S, role: "manager" }]);
  });

  test("approving 'same' extends a manager stint only from a manager stint", async () => {
    const t = convexTest(schema, modules);
    const { teamId, a, b } = await sourced(t, "manager");
    await t.run(async (ctx) =>
      ctx.db.patch(b, {
        teamYears: [
          { teamId, fromYear: S - 3, toYear: S - 1 },
          { teamId, fromYear: S - 2, toYear: S - 1, role: "manager" },
        ],
      }),
    );
    await approve(t, await suggestionIdFor(t, a, "playerIdentity"), b);
    expect((await get(t, "players", b))?.teamYears).toEqual([
      { teamId, fromYear: S - 3, toYear: S - 1 },
      { teamId, fromYear: S - 2, toYear: S, role: "manager" },
    ]);
  });

  test("approving 'new' on a manager question creates the player with a manager stint", async () => {
    const t = convexTest(schema, modules);
    const { teamId, a } = await sourced(t, "manager");
    const res = await approve(t, await suggestionIdFor(t, a, "playerIdentity"), "new");
    expect(res.status).toBe("approved");
    const created = await get(t, "players", res.playerId!);
    expect(created).toMatchObject({
      externalIds: { mlbamId: 987654 },
      teamYears: [{ teamId, fromYear: S, toYear: S, role: "manager" }],
    });
  });

  test("NEO-858: the stored row and its view carry a coach source", async () => {
    const t = convexTest(schema, modules);
    const { a } = await sourced(t, "coach");
    const view = await t.withIdentity(ADMIN).query(api.mlbSyncSuggestions.forTarget, { targetId: a });
    expect(view[0]).toMatchObject({ kind: "playerIdentity", source: "coach" });
  });

  test("NEO-858: approving 'same' on a coach question writes a coach stint, never a playing or a manager one", async () => {
    const t = convexTest(schema, modules);
    const { teamId, a, b } = await sourced(t, "coach");
    await approve(t, await suggestionIdFor(t, a, "playerIdentity"), b);
    expect((await get(t, "players", b))?.teamYears).toEqual([{ teamId, fromYear: S, toYear: S, role: "coach" }]);
  });

  test("NEO-858: approving 'same' extends a coach stint only from a coach stint", async () => {
    const t = convexTest(schema, modules);
    const { teamId, a, b } = await sourced(t, "coach");
    await t.run(async (ctx) =>
      ctx.db.patch(b, {
        teamYears: [
          { teamId, fromYear: S - 3, toYear: S - 1 },
          { teamId, fromYear: S - 2, toYear: S - 1, role: "manager" },
          { teamId, fromYear: S - 2, toYear: S - 1, role: "coach" },
        ],
      }),
    );
    await approve(t, await suggestionIdFor(t, a, "playerIdentity"), b);
    expect((await get(t, "players", b))?.teamYears).toEqual([
      { teamId, fromYear: S - 3, toYear: S - 1 },
      { teamId, fromYear: S - 2, toYear: S - 1, role: "manager" },
      { teamId, fromYear: S - 2, toYear: S, role: "coach" },
    ]);
  });

  test("NEO-858: approving 'new' on a coach question creates the player with a coach stint", async () => {
    const t = convexTest(schema, modules);
    const { teamId, a } = await sourced(t, "coach");
    const res = await approve(t, await suggestionIdFor(t, a, "playerIdentity"), "new");
    expect(res.status).toBe("approved");
    expect(await get(t, "players", res.playerId!)).toMatchObject({
      externalIds: { mlbamId: 987654 },
      teamYears: [{ teamId, fromYear: S, toYear: S, role: "coach" }],
    });
  });

  test("approving a draft question writes no stint, for 'same' and for 'new'", async () => {
    const t = convexTest(schema, modules);
    const { a, b } = await sourced(t, "draft");
    await approve(t, await suggestionIdFor(t, a, "playerIdentity"), b);
    const same = await get(t, "players", b);
    expect(same?.externalIds?.mlbamId).toBe(987654);
    expect(same?.teamYears).toBeUndefined();

    const t2 = convexTest(schema, modules);
    const second = await sourced(t2, "draft");
    const res = await approve(t2, await suggestionIdFor(t2, second.a, "playerIdentity"), "new");
    const created = await get(t2, "players", res.playerId!);
    expect(created?.externalIds?.mlbamId).toBe(987654);
    expect(created?.teamYears).toBeUndefined();
  });

  test("a roster question still writes the playing stint (unchanged)", async () => {
    const t = convexTest(schema, modules);
    const { teamId, a, b } = await sourced(t);
    await approve(t, await suggestionIdFor(t, a, "playerIdentity"), b);
    expect((await get(t, "players", b))?.teamYears).toEqual([{ teamId, fromYear: S, toYear: S }]);
  });
});

// ---------------------------------------------------------------------------
// NEO-678 adversarial pass: approving with a source that no longer matches the career
// ---------------------------------------------------------------------------

describe("playerIdentity source: stale rows (NEO-678 adversarial)", () => {
  async function ask(t: T, source?: "manager" | "draft") {
    const sportId = await seedSport(t);
    const teamId = await seedTeam(t, sportId, { name: "Hounds" });
    const a = await seedPlayer(t, sportId, "Quill Ferrant");
    const b = await seedPlayer(t, sportId, "Quill Ferrante");
    // The row carries a team even for a draft pick: a stale or hand-seeded row must still write no stint.
    await upsert(
      t,
      identityDraft(a, {
        otherPlayerIds: [b],
        mlbBirthDate: "1991-04-05",
        rosterTeamId: teamId,
        ...(source !== undefined ? { source } : {}),
      }),
    );
    return { teamId, a, b };
  }
  const approve = (t: T, suggestionId: Id<"mlbSyncSuggestions">, choice: Id<"players"> | "new") =>
    t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId, choice });

  test("a manager question whose target already holds that manager stint adds nothing", async () => {
    const t = convexTest(schema, modules);
    const { teamId, a, b } = await ask(t, "manager");
    const held = [{ teamId, fromYear: S, toYear: S, role: "manager" as const }];
    await t.run(async (ctx) => ctx.db.patch(b, { teamYears: held }));
    await approve(t, await suggestionIdFor(t, a, "playerIdentity"), b);
    expect((await get(t, "players", b))?.teamYears).toEqual(held);
  });

  test("a manager question beside a playing stint of the same team and season adds a second, manager stint", async () => {
    const t = convexTest(schema, modules);
    const { teamId, a, b } = await ask(t, "manager");
    await t.run(async (ctx) => ctx.db.patch(b, { teamYears: [{ teamId, fromYear: S, toYear: S }] }));
    await approve(t, await suggestionIdFor(t, a, "playerIdentity"), b);
    expect((await get(t, "players", b))?.teamYears).toEqual(
      expect.arrayContaining([
        { teamId, fromYear: S, toYear: S },
        { teamId, fromYear: S, toYear: S, role: "manager" },
      ]),
    );
    expect((await get(t, "players", b))?.teamYears).toHaveLength(2);
  });

  test("a roster question beside a manager stint of the same team and season adds the playing stint and keeps the manager one", async () => {
    const t = convexTest(schema, modules);
    const { teamId, a, b } = await ask(t);
    await t.run(async (ctx) =>
      ctx.db.patch(b, { teamYears: [{ teamId, fromYear: S, toYear: S, role: "manager" }] }),
    );
    await approve(t, await suggestionIdFor(t, a, "playerIdentity"), b);
    expect((await get(t, "players", b))?.teamYears).toEqual(
      expect.arrayContaining([
        { teamId, fromYear: S, toYear: S, role: "manager" },
        { teamId, fromYear: S, toYear: S },
      ]),
    );
    expect((await get(t, "players", b))?.teamYears).toHaveLength(2);
  });

  test("a draft row that still names a team writes no stint on 'same' or on 'new'", async () => {
    const t = convexTest(schema, modules);
    const { a, b } = await ask(t, "draft");
    await approve(t, await suggestionIdFor(t, a, "playerIdentity"), b);
    expect((await get(t, "players", b))?.teamYears).toBeUndefined();

    const t2 = convexTest(schema, modules);
    const second = await ask(t2, "draft");
    const res = await approve(t2, await suggestionIdFor(t2, second.a, "playerIdentity"), "new");
    expect((await get(t2, "players", res.playerId!))?.teamYears).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// NEO-678 — a manager stint the nightly wrote beside a playing stint
// ---------------------------------------------------------------------------

describe("managerPlayingOverlap", () => {
  async function world(t: T) {
    const sportId = await seedSport(t);
    const ducks = await seedTeam(t, sportId, { location: "Akron", name: "Quackers" });
    const other = await seedTeam(t, sportId, { location: "Bowie", name: "Lanterns" });
    const career = [
      { teamId: ducks, fromYear: 2019, toYear: 2020 },
      { teamId: ducks, fromYear: S, toYear: S },
      { teamId: ducks },
      { teamId: ducks, fromYear: S, toYear: S, role: "manager" as const },
      { teamId: other, fromYear: S, toYear: S },
    ];
    const player = await seedPlayer(t, sportId, "Quill Ferrant", { mlbamId: 987654, teamYears: career });
    await upsert(t, {
      kind: "managerPlayingOverlap",
      targetId: player,
      season: S,
      teamId: ducks,
      playingStints: [{ fromYear: S }, {}],
    });
    return { sportId, ducks, other, player, career };
  }

  test("is one row per player and team: a second team's question is its own row", async () => {
    const t = convexTest(schema, modules);
    const { player, ducks, other } = await world(t);
    expect(
      await upsert(t, {
        kind: "managerPlayingOverlap",
        targetId: player,
        season: S,
        teamId: other,
        playingStints: [{ fromYear: S }],
      }),
    ).toBe("inserted");
    // The same team again is the same row: unchanged, then updated for a later season.
    const again = {
      kind: "managerPlayingOverlap" as const,
      targetId: player,
      season: S,
      teamId: ducks,
      playingStints: [{ fromYear: S }, {}],
    };
    expect(await upsert(t, again)).toBe("unchanged");
    expect(await upsert(t, { ...again, season: S + 1 })).toBe("updated");
    expect((await rowsOf(t)).map((r) => r.kind === "managerPlayingOverlap" && r.teamId).sort()).toEqual(
      [ducks, other].sort(),
    );
  });

  test("the admin reads it as a player question: counted, badged, listed and projected without MLB ids", async () => {
    const t = convexTest(schema, modules);
    const { player, ducks } = await world(t);
    const admin = t.withIdentity(ADMIN);
    expect(await admin.query(api.mlbSyncSuggestions.countPending, { screen: "players" })).toEqual({
      count: 1,
      capped: false,
    });
    expect(await admin.query(api.mlbSyncSuggestions.countPending, { screen: "teams" })).toEqual({
      count: 0,
      capped: false,
    });
    expect(
      (await admin.query(api.mlbSyncSuggestions.pendingTargets, { screen: "players" })).targetIds,
    ).toEqual([player]);
    const listed = (await admin.query(api.mlbSyncSuggestions.listPending, { screen: "players" })).rows;
    const [view] = await admin.query(api.mlbSyncSuggestions.forTarget, { targetId: player });
    for (const v of [listed[0], view]) {
      expect(v).toMatchObject({
        kind: "managerPlayingOverlap",
        targetId: player,
        targetName: "Quill Ferrant",
        season: S,
        overlapTeam: { _id: ducks, name: "Quackers", location: "Akron" },
        // Live, in career order, dated before undated; the 2019-2020 stint and the manager stint are not shown.
        playingStints: [{ fromYear: S, toYear: S }, {}],
      });
      expect(v).not.toHaveProperty("mlbamId");
      expect(v).not.toHaveProperty("externalIds");
      expect(v).not.toHaveProperty("teamId");
    }
  });

  test("the sweep clears it once the playing stint goes, or once the manager stint goes", async () => {
    vi.stubEnv("MLB_SYNC_ENABLED", "true");
    const t = convexTest(schema, modules);
    const { player, ducks, career } = await world(t);
    // Still holds: nothing cleared.
    expect((await t.mutation(internal.mlbSyncSuggestions.sweepResolved, {})).cleared).toBe(0);
    // The overlapping playing stints removed by hand: cleared.
    await t.run((ctx) =>
      ctx.db.patch(player, {
        teamYears: career.filter((s) => !(s.teamId === ducks && s.role === undefined && s.toYear !== 2020)),
      }),
    );
    expect((await t.mutation(internal.mlbSyncSuggestions.sweepResolved, {})).cleared).toBe(1);

    // The manager stint removed: cleared.
    await t.run((ctx) => ctx.db.patch(player, { teamYears: career }));
    await upsert(t, {
      kind: "managerPlayingOverlap",
      targetId: player,
      season: S,
      teamId: ducks,
      playingStints: [{ fromYear: S }],
    });
    await t.run((ctx) => ctx.db.patch(player, { teamYears: career.filter((s) => s.role !== "manager") }));
    expect((await t.mutation(internal.mlbSyncSuggestions.sweepResolved, {})).cleared).toBe(1);
    expect(await rowsOf(t)).toEqual([]);
  });

  test("NEO-858: a manager's row has no overlapRole; a coach's row and view carry overlapRole coach", async () => {
    const t = convexTest(schema, modules);
    const { player, ducks, career } = await world(t);
    const admin = t.withIdentity(ADMIN);
    const [manager] = await admin.query(api.mlbSyncSuggestions.forTarget, { targetId: player });
    expect(manager).not.toHaveProperty("overlapRole");
    // The coach question holds only with a coach stint on the career.
    await t.run((ctx) =>
      ctx.db.patch(player, { teamYears: [...career, { teamId: ducks, fromYear: S, toYear: S, role: "coach" as const }] }),
    );
    // The coach question replaces the manager's: one row per player and team, the last write wins.
    expect(
      await upsert(t, {
        kind: "managerPlayingOverlap",
        targetId: player,
        season: S,
        teamId: ducks,
        role: "coach",
        playingStints: [{ fromYear: S }, {}],
      }),
    ).toBe("updated");
    const rows = (await rowsOf(t)).filter((r) => r.kind === "managerPlayingOverlap");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ role: "coach" });
    const listed = (await admin.query(api.mlbSyncSuggestions.listPending, { screen: "players" })).rows;
    const [view] = await admin.query(api.mlbSyncSuggestions.forTarget, { targetId: player });
    for (const v of [listed[0], view]) expect(v).toMatchObject({ kind: "managerPlayingOverlap", overlapRole: "coach" });
  });

  test("NEO-858: a manager then a coach overlap of one player, team and season is one row (role coach); approving drops the playing stints and keeps both staff stints", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const ducks = await seedTeam(t, sportId, { location: "Akron", name: "Quackers" });
    const player = await seedPlayer(t, sportId, "Quill Ferrant", {
      mlbamId: 987654,
      teamYears: [
        { teamId: ducks, fromYear: S, toYear: S },
        { teamId: ducks, fromYear: S, toYear: S, role: "manager" },
        { teamId: ducks, fromYear: S, toYear: S, role: "coach" },
      ],
    });
    const draft = { kind: "managerPlayingOverlap" as const, targetId: player, season: S, teamId: ducks, playingStints: [{ fromYear: S }] };
    expect(await upsert(t, draft)).toBe("inserted");
    expect(await upsert(t, { ...draft, role: "coach" })).toBe("updated");
    expect((await rowsOf(t)).filter((r) => r.kind === "managerPlayingOverlap")).toHaveLength(1);
    const id = await suggestionIdFor(t, player, "managerPlayingOverlap");
    expect(await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: id })).toEqual({ status: "approved" });
    expect((await get(t, "players", player))?.teamYears).toEqual([
      { teamId: ducks, fromYear: S, toYear: S, role: "manager" },
      { teamId: ducks, fromYear: S, toYear: S, role: "coach" },
    ]);
    expect(await rowsOf(t)).toEqual([]);
  });

  test("NEO-858: the sweep keeps a coach question while the coach stint and the playing stint are on the career, and clears it when either goes", async () => {
    vi.stubEnv("MLB_SYNC_ENABLED", "true");
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const ducks = await seedTeam(t, sportId, { location: "Akron", name: "Quackers" });
    const playing = { teamId: ducks, fromYear: S, toYear: S };
    const coach = { teamId: ducks, fromYear: S, toYear: S, role: "coach" as const };
    const manager = { teamId: ducks, fromYear: S, toYear: S, role: "manager" as const };
    const player = await seedPlayer(t, sportId, "Quill Ferrant", { mlbamId: 987654, teamYears: [playing, coach] });
    await upsert(t, { kind: "managerPlayingOverlap", targetId: player, season: S, teamId: ducks, role: "coach", playingStints: [{ fromYear: S }] });
    // Both sides are there: the sweep keeps it (a manager-only check would have cleared it).
    expect((await t.mutation(internal.mlbSyncSuggestions.sweepResolved, {})).cleared).toBe(0);
    expect(await rowsOf(t)).toHaveLength(1);
    // A manager stint in the coach stint's place does not keep a coach question.
    await t.run((ctx) => ctx.db.patch(player, { teamYears: [playing, manager] }));
    expect((await t.mutation(internal.mlbSyncSuggestions.sweepResolved, {})).cleared).toBe(1);
    // The playing stint going clears it too.
    await t.run((ctx) => ctx.db.patch(player, { teamYears: [playing, coach] }));
    await upsert(t, { kind: "managerPlayingOverlap", targetId: player, season: S, teamId: ducks, role: "coach", playingStints: [{ fromYear: S }] });
    await t.run((ctx) => ctx.db.patch(player, { teamYears: [coach] }));
    expect((await t.mutation(internal.mlbSyncSuggestions.sweepResolved, {})).cleared).toBe(1);
    expect(await rowsOf(t)).toEqual([]);
  });

  test("Remove playing stint drops only the overlapping playing stints on that team", async () => {
    const t = convexTest(schema, modules);
    const { player, ducks, other } = await world(t);
    const id = await suggestionIdFor(t, player, "managerPlayingOverlap");
    expect(
      await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: id }),
    ).toEqual({ status: "approved" });
    expect((await get(t, "players", player))?.teamYears).toEqual([
      { teamId: ducks, fromYear: 2019, toYear: 2020 },
      { teamId: ducks, fromYear: S, toYear: S, role: "manager" },
      { teamId: other, fromYear: S, toYear: S },
    ]);
    expect(await rowsOf(t)).toEqual([]);
  });

  test("approve re-reads the live career: an overlap gone since the raise is stale and changes nothing", async () => {
    const t = convexTest(schema, modules);
    const { player, ducks } = await world(t);
    const id = await suggestionIdFor(t, player, "managerPlayingOverlap");
    const left = [
      { teamId: ducks, fromYear: 2019, toYear: 2020 },
      { teamId: ducks, fromYear: S, toYear: S, role: "manager" as const },
    ];
    await t.run((ctx) => ctx.db.patch(player, { teamYears: left }));
    expect(
      await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: id }),
    ).toEqual({ status: "stale" });
    expect((await get(t, "players", player))?.teamYears).toEqual(left);
  });

  test("Keep both deletes the question and changes nothing on the player", async () => {
    const t = convexTest(schema, modules);
    const { player, career } = await world(t);
    const before = await get(t, "players", player);
    const id = await suggestionIdFor(t, player, "managerPlayingOverlap");
    expect(
      await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.dismiss, { suggestionId: id }),
    ).toEqual({ status: "dismissed" });
    expect(await get(t, "players", player)).toEqual(before);
    expect(before?.teamYears).toEqual(career);
    expect(await rowsOf(t)).toEqual([]);
  });

  test("approve and dismiss are admin-only", async () => {
    const t = convexTest(schema, modules);
    const { player } = await world(t);
    const id = await suggestionIdFor(t, player, "managerPlayingOverlap");
    const user = t.withIdentity({ subject: "someone" });
    await expect(user.mutation(api.mlbSyncSuggestions.approve, { suggestionId: id })).rejects.toThrow();
    await expect(user.mutation(api.mlbSyncSuggestions.dismiss, { suggestionId: id })).rejects.toThrow();
    expect(await rowsOf(t)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// NEO-679 — approving 'same' merges a neighbouring stint (extend-back / bridge)
// ---------------------------------------------------------------------------

describe("playerIdentity approve: stint merges (NEO-679)", () => {
  async function ask(t: T, source?: "manager") {
    const sportId = await seedSport(t);
    const teamId = await seedTeam(t, sportId, { name: "Hounds" });
    const otherTeam = await seedTeam(t, sportId, { name: "Lanterns" });
    const a = await seedPlayer(t, sportId, "Quill Ferrant");
    const b = await seedPlayer(t, sportId, "Quill Ferrante");
    await upsert(
      t,
      identityDraft(a, {
        otherPlayerIds: [b],
        mlbBirthDate: "1991-04-05",
        rosterTeamId: teamId,
        ...(source !== undefined ? { source } : {}),
      }),
    );
    return { teamId, otherTeam, a, b };
  }
  const approve = (t: T, suggestionId: Id<"mlbSyncSuggestions">, choice: Id<"players"> | "new") =>
    t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId, choice });
  const setCareer = (t: T, b: Id<"players">, teamYears: NonNullable<Doc<"players">["teamYears"]>) =>
    t.run((ctx) => ctx.db.patch(b, { teamYears }));
  const careerOf = async (t: T, b: Id<"players">) => (await get(t, "players", b))?.teamYears;

  test("a closed stint starting the season after is extended back to the season", async () => {
    const t = convexTest(schema, modules);
    const { teamId, a, b } = await ask(t);
    await setCareer(t, b, [{ teamId, fromYear: S + 1, toYear: S + 3 }]);
    await approve(t, await suggestionIdFor(t, a, "playerIdentity"), b);
    expect(await careerOf(t, b)).toEqual([{ teamId, fromYear: S, toYear: S + 3 }]);
  });

  test("an open stint starting the season after stays open, starting at the season", async () => {
    const t = convexTest(schema, modules);
    const { teamId, a, b } = await ask(t);
    await setCareer(t, b, [{ teamId, fromYear: S + 1 }]);
    await approve(t, await suggestionIdFor(t, a, "playerIdentity"), b);
    expect(await careerOf(t, b)).toEqual([{ teamId, fromYear: S }]);
  });

  test("a stint ending before and one starting after become one, the later entry gone", async () => {
    const t = convexTest(schema, modules);
    const { teamId, otherTeam, a, b } = await ask(t);
    const away = { teamId: otherTeam, fromYear: 2020, toYear: 2022 };
    await setCareer(t, b, [
      { teamId, fromYear: 2019, toYear: S - 1 },
      away,
      { teamId, fromYear: S + 1, toYear: S + 2 },
    ]);
    await approve(t, await suggestionIdFor(t, a, "playerIdentity"), b);
    const career = await careerOf(t, b);
    expect(career).toHaveLength(2);
    expect(career).toEqual(
      expect.arrayContaining([{ teamId, fromYear: 2019, toYear: S + 2 }, away]),
    );
  });

  test("a bridge to an open later stint is open", async () => {
    const t = convexTest(schema, modules);
    const { teamId, a, b } = await ask(t);
    await setCareer(t, b, [
      { teamId, fromYear: 2019, toYear: S - 1 },
      { teamId, fromYear: S + 1 },
    ]);
    await approve(t, await suggestionIdFor(t, a, "playerIdentity"), b);
    expect(await careerOf(t, b)).toEqual([{ teamId, fromYear: 2019 }]);
  });

  test("a manager stint after a playing question does not merge: a separate one-season stint", async () => {
    const t = convexTest(schema, modules);
    const { teamId, a, b } = await ask(t);
    const mgr = { teamId, fromYear: S + 1, toYear: S + 2, role: "manager" as const };
    await setCareer(t, b, [mgr]);
    await approve(t, await suggestionIdFor(t, a, "playerIdentity"), b);
    expect(await careerOf(t, b)).toEqual(
      expect.arrayContaining([mgr, { teamId, fromYear: S, toYear: S }]),
    );
    expect(await careerOf(t, b)).toHaveLength(2);
  });

  test("a playing stint after a manager question does not merge: a separate manager stint", async () => {
    const t = convexTest(schema, modules);
    const { teamId, a, b } = await ask(t, "manager");
    const playing = { teamId, fromYear: S + 1, toYear: S + 2 };
    await setCareer(t, b, [playing]);
    await approve(t, await suggestionIdFor(t, a, "playerIdentity"), b);
    expect(await careerOf(t, b)).toEqual(
      expect.arrayContaining([playing, { teamId, fromYear: S, toYear: S, role: "manager" }]),
    );
    expect(await careerOf(t, b)).toHaveLength(2);
  });

  test("a manager question merges only manager neighbours, and keeps the role", async () => {
    const t = convexTest(schema, modules);
    const { teamId, a, b } = await ask(t, "manager");
    await setCareer(t, b, [
      { teamId, fromYear: 2019, toYear: S - 1, role: "manager" },
      { teamId, fromYear: S + 1, toYear: S + 1, role: "manager" },
      { teamId, fromYear: 2018, toYear: S - 1 },
    ]);
    await approve(t, await suggestionIdFor(t, a, "playerIdentity"), b);
    expect(await careerOf(t, b)).toEqual(
      expect.arrayContaining([
        { teamId, fromYear: 2019, toYear: S + 1, role: "manager" },
        { teamId, fromYear: 2018, toYear: S - 1 },
      ]),
    );
    expect(await careerOf(t, b)).toHaveLength(2);
  });

  test("the neighbour gone between the raise and the approve falls back to a plain new stint", async () => {
    const t = convexTest(schema, modules);
    const { teamId, otherTeam, a, b } = await ask(t);
    await setCareer(t, b, [{ teamId, fromYear: S + 1, toYear: S + 2 }]);
    const id = await suggestionIdFor(t, a, "playerIdentity");
    const unrelated = { teamId: otherTeam, fromYear: 2010, toYear: 2011 };
    await setCareer(t, b, [unrelated]);
    await expect(approve(t, id, b)).resolves.toMatchObject({ status: "approved" });
    expect(await careerOf(t, b)).toEqual(
      expect.arrayContaining([unrelated, { teamId, fromYear: S, toYear: S }]),
    );
    expect(await careerOf(t, b)).toHaveLength(2);
  });

  test("a neighbour on another team is not merged", async () => {
    const t = convexTest(schema, modules);
    const { teamId, otherTeam, a, b } = await ask(t);
    const elsewhere = { teamId: otherTeam, fromYear: S + 1, toYear: S + 2 };
    await setCareer(t, b, [elsewhere]);
    await approve(t, await suggestionIdFor(t, a, "playerIdentity"), b);
    expect(await careerOf(t, b)).toEqual(
      expect.arrayContaining([elsewhere, { teamId, fromYear: S, toYear: S }]),
    );
    expect(await careerOf(t, b)).toHaveLength(2);
  });

  test("two stints both starting the season after: one is extended back, the other is untouched", async () => {
    const t = convexTest(schema, modules);
    const { teamId, a, b } = await ask(t);
    await setCareer(t, b, [
      { teamId, fromYear: S + 1, toYear: S + 1 },
      { teamId, fromYear: S + 1, toYear: S + 4 },
    ]);
    await approve(t, await suggestionIdFor(t, a, "playerIdentity"), b);
    const career = await careerOf(t, b);
    expect(career).toHaveLength(2);
    expect(career?.filter((s) => s.fromYear === S)).toHaveLength(1);
  });

  test("approving twice does not merge twice: the second finds no question", async () => {
    const t = convexTest(schema, modules);
    const { teamId, a, b } = await ask(t);
    await setCareer(t, b, [{ teamId, fromYear: S + 1, toYear: S + 3 }]);
    const id = await suggestionIdFor(t, a, "playerIdentity");
    await approve(t, id, b);
    const after = await careerOf(t, b);
    await approve(t, id, b).catch(() => undefined);
    expect(await careerOf(t, b)).toEqual(after);
    expect(after).toEqual([{ teamId, fromYear: S, toYear: S + 3 }]);
  });
});
