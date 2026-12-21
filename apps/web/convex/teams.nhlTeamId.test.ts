/**
 * NEO-907 — `nhlTeamId` in `teamDocValidator`.
 *
 * `teamDocValidator` is a hand-kept, STRICT `returns` validator: a team row
 * carrying a field it does not name makes every teams screen throw. A public
 * query handing the stored row back is the reachable surface (typecheck cannot
 * see this copy). Also pinned: the index finds both era rows one id spans, and
 * the schema refuses a non-text id at write.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const MEMBER = { subject: "member_907", role: "user" };

type T = ReturnType<typeof convexTest>;

async function world(t: T) {
  const sportId = await t.run(async (ctx) =>
    ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Hockey",
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    }),
  );
  return (name: string, externalIds?: { nhlTeamId?: string; espnNbaTeamId?: string }) =>
    t.run(async (ctx) =>
      ctx.db.insert("teams", {
        name,
        nameNormalized: name.toLowerCase(),
        sportId,
        ...(externalIds ? { externalIds } : {}),
        lastUpdated: 1_700_000_000_000,
      }),
    );
}

describe("the NHL team slot (NEO-907)", () => {
  test("a team with the id comes back from teams.get with it", async () => {
    const t = convexTest(schema, modules);
    const team = await world(t);
    const id = await team("Quillfeathers", { nhlTeamId: "901" });
    const row = await t.withIdentity(MEMBER).query(api.teams.get, { id });
    expect(row?.externalIds?.nhlTeamId).toBe("901");
  });

  test("a numeric id cannot be stored", async () => {
    const t = convexTest(schema, modules);
    const team = await world(t);
    await expect(team("Quillfeathers", { nhlTeamId: 901 as unknown as string })).rejects.toThrow();
  });

  test("the index finds both era rows one id spans, and no other team", async () => {
    const t = convexTest(schema, modules);
    const team = await world(t);
    const first = await team("Mighty Quillfeathers", { nhlTeamId: "901" });
    const second = await team("Quillfeathers", { nhlTeamId: "901" });
    await team("Vasquells", { nhlTeamId: "902" });
    await team("Other League", { espnNbaTeamId: "901" });
    await team("Unlinked");
    const found = await t.run(async (ctx) =>
      ctx.db
        .query("teams")
        .withIndex("by_nhl_team_id", (q) => q.eq("externalIds.nhlTeamId", "901"))
        .take(8),
    );
    expect(found.map((r) => r._id).sort()).toEqual([first, second].sort());
  });
});
