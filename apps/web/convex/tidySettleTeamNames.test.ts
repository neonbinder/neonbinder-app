/**
 * NEO-681 — `tidySettleTeamNames.settleTeamNames`: a team name a card waits on
 * is linked once a team answers to it (an alias taught after the cards were
 * saved), by the card save's own resolution, and never otherwise.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import { normalizeEntityName } from "../lib/entities/normalize-name";
import { addTeam, printCard, seedTidyWorld, type TidyWorld } from "../lib/testing/tidy-world";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_settle_admin", role: "admin" };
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

const settle = (t: T, leafId: Id<"selectorOptions">) =>
  t.withIdentity(ADMIN).action(api.tidySettleTeamNames.settleTeamNames, { leafId });
const get = (t: T, id: Id<"cardChecklist">) => t.run((ctx) => ctx.db.get(id));

/** An "Angels" team whose full name is "Los Angeles Angels", plus an alias row for `alias`. */
async function angels(t: T, w: TidyWorld, alias?: string) {
  return t.run(async (ctx) => {
    const teamId = await addTeam(ctx, w, "Los Angeles", "Angels");
    if (alias) {
      await ctx.db.insert("teamAliases", {
        aliasNormalized: normalizeEntityName(alias),
        sportId: w.sport,
        teamId,
      });
    }
    return teamId;
  });
}

describe("settleTeamNames", () => {
  test("links every card waiting on a name the team now answers to, and nothing else", async () => {
    const t = newT();
    const w = await t.run((ctx) => seedTidyWorld(ctx));
    const laa = await angels(t, w, "LA Angels");
    const ids = await t.run(async (ctx) => ({
      a: await printCard(ctx, w, { number: "1", printed: [{ kind: "team", name: "LA Angels" }] }),
      b: await printCard(ctx, w, { number: "2", printed: [{ kind: "team", name: "la angels" }] }),
      other: await printCard(ctx, w, { number: "3", printed: [{ kind: "team", name: "Nowhere Nine" }] }),
      done: await printCard(ctx, w, { number: "4" }),
    }));

    const out = await settle(t, w.base);

    expect(out).toEqual({ linked: 2 });
    for (const id of [ids.a, ids.b]) {
      const c = (await get(t, id))!;
      expect(c.teamOnCardIds).toEqual([laa]);
      expect(c.pendingTeamNames).toBeUndefined();
    }
    // A name no team answers to still waits for the operator.
    expect((await get(t, ids.other))!.pendingTeamNames).toEqual(["Nowhere Nine"]);
    expect((await get(t, ids.other))!.teamOnCardIds ?? []).toEqual([]);
  });

  test("writes nothing before the alias exists, then links, and a second run writes nothing", async () => {
    const t = newT();
    const w = await t.run((ctx) => seedTidyWorld(ctx));
    const laa = await angels(t, w);
    const id = await t.run((ctx) =>
      printCard(ctx, w, { number: "1", printed: [{ kind: "team", name: "LA Angels" }] }),
    );
    expect(await settle(t, w.base)).toEqual({ linked: 0 });
    expect((await get(t, id))!.pendingTeamNames).toEqual(["LA Angels"]);

    await t.run((ctx) =>
      ctx.db.insert("teamAliases", {
        aliasNormalized: normalizeEntityName("LA Angels"),
        sportId: w.sport,
        teamId: laa,
      }),
    );
    expect(await settle(t, w.base)).toEqual({ linked: 1 });
    expect((await get(t, id))!.teamOnCardIds).toEqual([laa]);
    expect(await settle(t, w.base)).toEqual({ linked: 0 });
  });

  test("a name two teams answer to, that the year cannot separate, stays waiting", async () => {
    const t = newT();
    const w = await t.run((ctx) => seedTidyWorld(ctx));
    await t.run(async (ctx) => {
      for (const location of ["Los Angeles", "California"]) {
        const teamId = await addTeam(ctx, w, location, "Angels", {
          yearsActive: { from: 2000, to: 2010 },
        });
        await ctx.db.insert("teamAliases", {
          aliasNormalized: normalizeEntityName("Angels"),
          sportId: w.sport,
          teamId,
        });
      }
    });
    const id = await t.run((ctx) =>
      printCard(ctx, w, { number: "1", printed: [{ kind: "team", name: "Angels" }] }),
    );
    // The set year (2024) covers neither era: no pick, the operator decides.
    expect(await settle(t, w.base)).toEqual({ linked: 0 });
    expect((await get(t, id))!.pendingTeamNames).toEqual(["Angels"]);
  });

  test("a name no team answers to stays waiting on every card it is on, and the others still link", async () => {
    const t = newT();
    const w = await t.run((ctx) => seedTidyWorld(ctx));
    const laa = await angels(t, w, "LA Angels");
    const ids = await t.run(async (ctx) => ({
      nowhere1: await printCard(ctx, w, { number: "1", printed: [{ kind: "team", name: "Nowhere Nine" }] }),
      angels: await printCard(ctx, w, { number: "2", printed: [{ kind: "team", name: "LA Angels" }] }),
      nowhere2: await printCard(ctx, w, { number: "3", printed: [{ kind: "team", name: "nowhere nine" }] }),
    }));
    expect(await settle(t, w.base)).toEqual({ linked: 1 });
    expect((await get(t, ids.angels))!.teamOnCardIds).toEqual([laa]);
    expect((await get(t, ids.nowhere1))!.pendingTeamNames).toEqual(["Nowhere Nine"]);
    expect((await get(t, ids.nowhere2))!.pendingTeamNames).toEqual(["nowhere nine"]);
  });

  test("refuses a signed-out caller and a signed-in non-admin, linking nothing", async () => {
    const t = newT();
    const w = await t.run((ctx) => seedTidyWorld(ctx));
    // A team answers to the waiting name: an admin call would link it.
    await angels(t, w, "LA Angels");
    const id = await t.run((ctx) =>
      printCard(ctx, w, { number: "1", printed: [{ kind: "team", name: "LA Angels" }] }),
    );
    const before = await get(t, id);
    await expect(
      t.action(api.tidySettleTeamNames.settleTeamNames, { leafId: w.base }),
    ).rejects.toThrow(/not authenticated/i);
    await expect(
      t
        .withIdentity({ subject: "user_settle_member" })
        .action(api.tidySettleTeamNames.settleTeamNames, { leafId: w.base }),
    ).rejects.toThrow(/admin/i);
    expect(await get(t, id)).toEqual(before);
    expect(before!.pendingTeamNames).toEqual(["LA Angels"]);
  });
});
