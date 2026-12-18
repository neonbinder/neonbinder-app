/**
 * NEO-834 — `espnNbaTeamId` and `espnWnbaTeamId` in `teamDocValidator`.
 *
 * `teamDocValidator` is a hand-kept, STRICT `returns` validator: a team row
 * carrying a field it does not name makes every teams screen throw. A public
 * query handing the stored row back is the reachable surface (typecheck cannot
 * see this copy). Also pinned: each league's index finds the era rows one id
 * spans, the two leagues' numbers never meet, and the schema refuses a
 * non-text id at write.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const MEMBER = { subject: "member_834", role: "user" };

async function seedSport(t: ReturnType<typeof convexTest>) {
  return t.run(async (ctx) =>
    ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Basketball",
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    }),
  );
}

describe("teams.get returns the ESPN basketball team slots (NEO-834)", () => {
  test("a team with both ids comes back with both", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const teamId = await t.run(async (ctx) =>
      ctx.db.insert("teams", {
        name: "Quillfeathers",
        location: "Brightwater",
        nameNormalized: "brightwater quillfeathers",
        sportId,
        externalIds: { espnNbaTeamId: "9100003", espnWnbaTeamId: "9200003" },
        lastUpdated: 1_700_000_000_000,
      }),
    );
    const row = await t.withIdentity(MEMBER).query(api.teams.get, { id: teamId });
    expect(row?.externalIds?.espnNbaTeamId).toBe("9100003");
    expect(row?.externalIds?.espnWnbaTeamId).toBe("9200003");
  });

  test("a numeric id cannot be stored in either slot", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    for (const externalIds of [
      { espnNbaTeamId: 3 as unknown as string },
      { espnWnbaTeamId: 3 as unknown as string },
    ]) {
      await expect(
        t.run(async (ctx) =>
          ctx.db.insert("teams", {
            name: "Quillfeathers",
            nameNormalized: "quillfeathers",
            sportId,
            externalIds,
            lastUpdated: 1_700_000_000_000,
          }),
        ),
      ).rejects.toThrow();
    }
  });

  test("each index finds every era row one id spans, and NBA 3 and WNBA 3 find different teams", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const make = (name: string, externalIds?: { espnNbaTeamId?: string; espnWnbaTeamId?: string }) =>
      t.run(async (ctx) =>
        ctx.db.insert("teams", {
          name,
          nameNormalized: name.toLowerCase(),
          sportId,
          ...(externalIds ? { externalIds } : {}),
          lastUpdated: 1_700_000_000_000,
        }),
      );
    const nbaOne = await make("Quillfeathers One", { espnNbaTeamId: "3" });
    const nbaTwo = await make("Quillfeathers Two", { espnNbaTeamId: "3" });
    const wnba = await make("Vasquells", { espnWnbaTeamId: "3" });
    await make("Other Nba", { espnNbaTeamId: "4" });
    await make("Unlinked");
    const byNba = await t.run(async (ctx) =>
      ctx.db
        .query("teams")
        .withIndex("by_espn_nba_team_id", (q) => q.eq("externalIds.espnNbaTeamId", "3"))
        .take(8),
    );
    const byWnba = await t.run(async (ctx) =>
      ctx.db
        .query("teams")
        .withIndex("by_espn_wnba_team_id", (q) => q.eq("externalIds.espnWnbaTeamId", "3"))
        .take(8),
    );
    expect(byNba.map((r) => r._id).sort()).toEqual([nbaOne, nbaTwo].sort());
    expect(byWnba.map((r) => r._id)).toEqual([wnba]);
  });
});

describe("teams.get returns the ESPN college basketball team slot (NEO-835)", () => {
  test("a school with the id comes back with it", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const teamId = await t.run(async (ctx) =>
      ctx.db.insert("teams", {
        name: "Quillfeathers",
        location: "Brightwater State",
        nameNormalized: "brightwater state quillfeathers",
        sportId,
        externalIds: { espnCollegeBasketballTeamId: "9300003" },
        lastUpdated: 1_700_000_000_000,
      }),
    );
    const row = await t.withIdentity(MEMBER).query(api.teams.get, { id: teamId });
    expect(row?.externalIds?.espnCollegeBasketballTeamId).toBe("9300003");
  });

  test("a numeric id cannot be stored", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await expect(
      t.run(async (ctx) =>
        ctx.db.insert("teams", {
          name: "Quillfeathers",
          nameNormalized: "quillfeathers",
          sportId,
          externalIds: { espnCollegeBasketballTeamId: 3 as unknown as string },
          lastUpdated: 1_700_000_000_000,
        }),
      ),
    ).rejects.toThrow();
  });

  test("the index finds every era row one id spans, and never an NBA team with the same number", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const make = (
      name: string,
      externalIds?: { espnNbaTeamId?: string; espnCollegeBasketballTeamId?: string },
    ) =>
      t.run(async (ctx) =>
        ctx.db.insert("teams", {
          name,
          nameNormalized: name.toLowerCase(),
          sportId,
          ...(externalIds ? { externalIds } : {}),
          lastUpdated: 1_700_000_000_000,
        }),
      );
    const eraOne = await make("Quillfeathers One", { espnCollegeBasketballTeamId: "3" });
    const eraTwo = await make("Quillfeathers Two", { espnCollegeBasketballTeamId: "3" });
    const nba = await make("Vasquells", { espnNbaTeamId: "3" });
    const other = await make("Other School", { espnCollegeBasketballTeamId: "4" });
    await make("Unlinked");
    const { byCollege, byNba, linked } = await t.run(async (ctx) => ({
      byCollege: await ctx.db
        .query("teams")
        .withIndex("by_espn_college_basketball_team_id", (q) =>
          q.eq("externalIds.espnCollegeBasketballTeamId", "3"),
        )
        .take(8),
      byNba: await ctx.db
        .query("teams")
        .withIndex("by_espn_nba_team_id", (q) => q.eq("externalIds.espnNbaTeamId", "3"))
        .take(8),
      // The coach pass's read: every linked school, no unlinked row.
      linked: await ctx.db
        .query("teams")
        .withIndex("by_espn_college_basketball_team_id", (q) =>
          q.gt("externalIds.espnCollegeBasketballTeamId", ""),
        )
        .take(8),
    }));
    expect(byCollege.map((r) => r._id).sort()).toEqual([eraOne, eraTwo].sort());
    expect(byNba.map((r) => r._id)).toEqual([nba]);
    expect(linked.map((r) => r._id).sort()).toEqual([eraOne, eraTwo, other].sort());
  });
});
