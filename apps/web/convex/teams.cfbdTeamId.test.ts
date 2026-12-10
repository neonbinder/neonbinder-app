/**
 * NEO-772 — `cfbdTeamId` in `teamDocValidator`.
 *
 * The validator is a `returns` validator only (no public mutation takes a team
 * doc as an argument), so the reachable surface is a public query handing the
 * stored row back. Accept: a row carrying the slot comes back through
 * `teams.get` intact (a missing validator field would throw on return).
 * Refuse: the schema rejects a non-numeric id at write, so a bad slot can never
 * reach the validator.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const MEMBER = { subject: "member_772", role: "user" };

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

describe("teams.get returns the cfbdTeamId slot (NEO-772)", () => {
  test("a team with externalIds.cfbdTeamId comes back with it", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const teamId = await t.run(async (ctx) =>
      ctx.db.insert("teams", {
        name: "Crimson Tide",
        location: "Alabama",
        nameNormalized: "alabama crimson tide",
        sportId,
        externalIds: { cfbdTeamId: 333 },
        lastUpdated: 1_700_000_000_000,
      }),
    );
    const row = await t.withIdentity(MEMBER).query(api.teams.get, { id: teamId });
    expect(row?.externalIds?.cfbdTeamId).toBe(333);
  });

  test("a non-numeric cfbdTeamId cannot be stored", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await expect(
      t.run(async (ctx) =>
        ctx.db.insert("teams", {
          name: "Crimson Tide",
          nameNormalized: "crimson tide",
          sportId,
          externalIds: { cfbdTeamId: "333" as unknown as number },
          lastUpdated: 1_700_000_000_000,
        }),
      ),
    ).rejects.toThrow();
  });
});
