/**
 * NEO-677 — `teams.parentClubLabels`: the labels Team Management's "Parent
 * club" lines are written with. Admin only; a projection of name, location and
 * colours, never the whole row.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { MAX_PARENT_CLUBS } from "./lib/parentClubs";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin_677", role: "admin" };
const MEMBER = { subject: "member_677", role: "user" };

async function seed(t: ReturnType<typeof convexTest>) {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      platformData: {},
      children: [],
      lastUpdated: 1,
    });
    const parentId = await ctx.db.insert("teams", {
      name: "Tigers",
      nameNormalized: "detroit tigers",
      location: "Detroit",
      sportId,
      colors: { primary: "#0c2340", secondary: "#fa4616" },
      aliases: ["Bengals"],
      externalIds: { wikidataId: "Q1", espnId: "6", mlbamId: 116 },
      lastUpdated: 1,
    });
    const bareId = await ctx.db.insert("teams", {
      name: "Athletics",
      nameNormalized: "athletics",
      sportId,
      lastUpdated: 1,
    });
    return { parentId, bareId };
  });
}

describe("teams.parentClubLabels", () => {
  test("refuses an anonymous and a non-admin caller", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.query(api.teams.parentClubLabels, { ids: [] }),
    ).rejects.toThrow(/Not authenticated/);
    await expect(
      t.withIdentity(MEMBER).query(api.teams.parentClubLabels, { ids: [] }),
    ).rejects.toThrow();
  });

  test("returns name, location and colours only; never ids or aliases", async () => {
    const t = convexTest(schema, modules);
    const { parentId, bareId } = await seed(t);
    const rows = await t
      .withIdentity(ADMIN)
      .query(api.teams.parentClubLabels, { ids: [parentId, bareId] });
    expect(rows).toEqual([
      {
        _id: parentId,
        name: "Tigers",
        location: "Detroit",
        colors: { primary: "#0c2340", secondary: "#fa4616" },
      },
      { _id: bareId, name: "Athletics" },
    ]);
    const json = JSON.stringify(rows);
    expect(json).not.toMatch(/externalIds|mlbam|wikidata|espn|aliases/i);
  });

  test("reads each distinct id once and leaves out a row that is gone", async () => {
    const t = convexTest(schema, modules);
    const { parentId, bareId } = await seed(t);
    await t.run(async (ctx) => ctx.db.delete(bareId));
    const rows = await t
      .withIdentity(ADMIN)
      .query(api.teams.parentClubLabels, { ids: [parentId, parentId, bareId] });
    expect(rows.map((r) => r._id)).toEqual([parentId]);
  });

  test("refuses more ids than one team can carry", async () => {
    const t = convexTest(schema, modules);
    const { parentId } = await seed(t);
    const ids: Id<"teams">[] = [];
    for (let i = 0; i <= MAX_PARENT_CLUBS; i++) {
      ids.push(
        await t.run(async (ctx) => {
          const base = (await ctx.db.get(parentId))!;
          return ctx.db.insert("teams", {
            name: `Club ${i}`,
            nameNormalized: `club ${i}`,
            sportId: base.sportId,
            lastUpdated: 1,
          });
        }),
      );
    }
    await expect(
      t.withIdentity(ADMIN).query(api.teams.parentClubLabels, { ids }),
    ).rejects.toThrow(/at most/);
  });
});
