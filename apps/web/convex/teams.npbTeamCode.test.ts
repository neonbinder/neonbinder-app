/**
 * NEO-827 — `npbTeamCode` in `teamDocValidator`.
 *
 * `teamDocValidator` is a hand-kept, STRICT `returns` validator: a team row
 * carrying a field it does not name makes every teams screen throw. A public
 * query handing the stored row back is the reachable surface (typecheck cannot
 * see this copy). Also pinned: the by_npb_team_code index finds the era rows
 * one code spans, and the schema refuses a non-text code at write.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const MEMBER = { subject: "member_827", role: "user" };

async function seedSport(t: ReturnType<typeof convexTest>) {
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

describe("teams.get returns the npbTeamCode slot (NEO-827)", () => {
  test("a team with externalIds.npbTeamCode comes back with it", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const teamId = await t.run(async (ctx) =>
      ctx.db.insert("teams", {
        name: "Giants",
        location: "Yomiuri",
        nameNormalized: "yomiuri giants",
        sportId,
        externalIds: { npbTeamCode: "1947001" },
        lastUpdated: 1_700_000_000_000,
      }),
    );
    const row = await t.withIdentity(MEMBER).query(api.teams.get, { id: teamId });
    expect(row?.externalIds?.npbTeamCode).toBe("1947001");
  });

  test("a numeric npbTeamCode cannot be stored", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await expect(
      t.run(async (ctx) =>
        ctx.db.insert("teams", {
          name: "Giants",
          nameNormalized: "giants",
          sportId,
          externalIds: { npbTeamCode: 1947001 as unknown as string },
          lastUpdated: 1_700_000_000_000,
        }),
      ),
    ).rejects.toThrow();
  });

  test("by_npb_team_code finds every era row one code spans, and no other", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const make = (name: string, npbTeamCode?: string) =>
      t.run(async (ctx) =>
        ctx.db.insert("teams", {
          name,
          nameNormalized: name.toLowerCase(),
          sportId,
          ...(npbTeamCode !== undefined ? { externalIds: { npbTeamCode } } : {}),
          lastUpdated: 1_700_000_000_000,
        }),
      );
    const a = await make("Dragons One", "1954001");
    const b = await make("Dragons Two", "1954001");
    await make("Giants", "1947001");
    await make("Unlinked");
    const found = await t.run(async (ctx) =>
      ctx.db
        .query("teams")
        .withIndex("by_npb_team_code", (q) => q.eq("externalIds.npbTeamCode", "1954001"))
        .take(8),
    );
    expect(found.map((r) => r._id).sort()).toEqual([a, b].sort());
  });
});
