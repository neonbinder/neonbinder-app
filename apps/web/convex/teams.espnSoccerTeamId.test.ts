/**
 * NEO-956 — `espnSoccerTeamId` in `teamDocValidator`.
 *
 * `teamDocValidator` is a hand-kept, STRICT `returns` validator: a team row
 * carrying a field it does not name makes every teams screen throw. A public
 * query handing the stored row back is the reachable surface (typecheck cannot
 * see this copy). Also pinned: the index finds the era rows one id spans, and
 * the schema refuses a non-text id at write.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const MEMBER = { subject: "member_956", role: "user" };

async function seedSport(t: ReturnType<typeof convexTest>) {
  return t.run(async (ctx) =>
    ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Soccer",
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    }),
  );
}

describe("teams.get returns the ESPN soccer team slot (NEO-956)", () => {
  test("a club with the id comes back with it", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const teamId = await t.run(async (ctx) =>
      ctx.db.insert("teams", {
        name: "Quillfeathers",
        location: "Brightwater",
        nameNormalized: "brightwater quillfeathers",
        sportId,
        externalIds: { espnSoccerTeamId: "9400003" },
        lastUpdated: 1_700_000_000_000,
      }),
    );
    const row = await t.withIdentity(MEMBER).query(api.teams.get, { id: teamId });
    expect(row?.externalIds?.espnSoccerTeamId).toBe("9400003");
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
          externalIds: { espnSoccerTeamId: 3 as unknown as string },
          lastUpdated: 1_700_000_000_000,
        }),
      ),
    ).rejects.toThrow();
  });

  test("the index finds every era row one id spans, and no unlinked row", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const make = (name: string, externalIds?: { espnSoccerTeamId?: string; espnNbaTeamId?: string }) =>
      t.run(async (ctx) =>
        ctx.db.insert("teams", {
          name,
          nameNormalized: name.toLowerCase(),
          sportId,
          ...(externalIds ? { externalIds } : {}),
          lastUpdated: 1_700_000_000_000,
        }),
      );
    const eraOne = await make("Quillfeathers One", { espnSoccerTeamId: "3" });
    const eraTwo = await make("Quillfeathers Two", { espnSoccerTeamId: "3" });
    await make("Vasquells", { espnNbaTeamId: "3" });
    const other = await make("Other Club", { espnSoccerTeamId: "4" });
    await make("Unlinked");
    const { byId, linked } = await t.run(async (ctx) => ({
      byId: await ctx.db
        .query("teams")
        .withIndex("by_espn_soccer_team_id", (q) => q.eq("externalIds.espnSoccerTeamId", "3"))
        .take(8),
      linked: await ctx.db
        .query("teams")
        .withIndex("by_espn_soccer_team_id", (q) => q.gt("externalIds.espnSoccerTeamId", ""))
        .take(8),
    }));
    expect(byId.map((r) => r._id).sort()).toEqual([eraOne, eraTwo].sort());
    expect(linked.map((r) => r._id).sort()).toEqual([eraOne, eraTwo, other].sort());
  });
});
