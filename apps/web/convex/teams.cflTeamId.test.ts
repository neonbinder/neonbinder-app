/**
 * NEO-1033 — `cflTeamId` in `teamDocValidator`.
 *
 * `teamDocValidator` is a hand-kept, STRICT `returns` validator: a team row
 * carrying a field it does not name makes every teams screen throw. A public
 * query handing the stored row back is the reachable surface (typecheck cannot
 * see this copy). Also pinned: the index finds the era rows one id spans, and
 * the schema refuses a non-text id at write. Ids are synthetic (start "99").
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const MEMBER = { subject: "member_1033", role: "user" };

async function seedSport(t: ReturnType<typeof convexTest>) {
  return t.run(async (ctx) =>
    ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Football",
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    }),
  );
}

describe("teams.get returns the cfl.ca team slot (NEO-1033)", () => {
  test("a club with the id comes back with it", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const teamId = await t.run(async (ctx) =>
      ctx.db.insert("teams", {
        name: "Quillfeathers",
        location: "Brightwater",
        nameNormalized: "brightwater quillfeathers",
        sportId,
        externalIds: { cflTeamId: "990003" },
        lastUpdated: 1_700_000_000_000,
      }),
    );
    const row = await t.withIdentity(MEMBER).query(api.teams.get, { id: teamId });
    expect(row?.externalIds?.cflTeamId).toBe("990003");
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
          externalIds: { cflTeamId: 3 as unknown as string },
          lastUpdated: 1_700_000_000_000,
        }),
      ),
    ).rejects.toThrow();
  });

  test("the index finds every era row one id spans, and no unlinked row", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const make = (name: string, externalIds?: { cflTeamId?: string; npbTeamCode?: string }) =>
      t.run(async (ctx) =>
        ctx.db.insert("teams", {
          name,
          nameNormalized: name.toLowerCase(),
          sportId,
          ...(externalIds ? { externalIds } : {}),
          lastUpdated: 1_700_000_000_000,
        }),
      );
    const eraOne = await make("Quillfeathers One", { cflTeamId: "990001" });
    const eraTwo = await make("Quillfeathers Two", { cflTeamId: "990001" });
    await make("Vasquells", { npbTeamCode: "9900001" });
    const other = await make("Other Club", { cflTeamId: "990002" });
    await make("Unlinked");
    const { byId, linked } = await t.run(async (ctx) => ({
      byId: await ctx.db
        .query("teams")
        .withIndex("by_cfl_team_id", (q) => q.eq("externalIds.cflTeamId", "990001"))
        .take(8),
      linked: await ctx.db
        .query("teams")
        .withIndex("by_cfl_team_id", (q) => q.gt("externalIds.cflTeamId", ""))
        .take(8),
    }));
    expect(byId.map((r) => r._id).sort()).toEqual([eraOne, eraTwo].sort());
    expect(linked.map((r) => r._id).sort()).toEqual([eraOne, eraTwo, other].sort());
  });
});
