/**
 * NEO-848 — a card page that comes back not done while under the cap is not a
 * count to trust: the split refuses. `convex-test` never ends a page early, so
 * the page reader is replaced here.
 */
import { convexTest } from "convex-test";
import { beforeEach, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import { addPlayer, seedTidyWorld } from "../lib/testing/tidy-world";
import { linkPlayerSourceId } from "./lib/playerSourceIds";

vi.mock("./cardPlayerLinks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./cardPlayerLinks")>()),
  pageCardPlayerLinksForPlayer: async () => ({ cardIds: [], isDone: false, continueCursor: "next" }),
}));

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

beforeEach(() => {
  vi.stubEnv("ALLOW_BULK_LOAD", "true");
});

test("an unfinished page under the cap refuses, and nothing changes", async () => {
  const t = convexTest(schema, modules);
  const player = await t.run(async (ctx) => {
    const base = await seedTidyWorld(ctx, { sportValue: "Football" });
    const id = await addPlayer(ctx, base, "Alder Vance");
    await linkPlayerSourceId(ctx, id, "cfbdAthleteId", "9101001");
    await linkPlayerSourceId(ctx, id, "cfbdAthleteId", "9101002");
    return id;
  });
  const before = await t.run(async (ctx) => ({
    players: await ctx.db.query("players").collect(),
    ids: await ctx.db.query("playerSourceIds").collect(),
  }));
  const out = await t.mutation(internal.playerSplit.splitPlayer, {
    confirm: "BULK_LOAD",
    apply: true,
    playerId: player,
    expect: { name: "Alder Vance", cfbdIds: ["9101001", "9101002"], teamYears: [], aliases: [] },
    keep: { name: "Alder Vance", aliases: [], teamYears: [] },
    people: [{ name: "Alder Vance", aliases: [], cfbdIds: ["9101002"], teamYears: [] }],
  });
  expect(out.status).toBe("refused");
  expect(out.reasons).toEqual(["The card rows could not be counted in one read. Nothing was changed."]);
  expect(
    await t.run(async (ctx) => ({
      players: await ctx.db.query("players").collect(),
      ids: await ctx.db.query("playerSourceIds").collect(),
    })),
  ).toEqual(before);
});
