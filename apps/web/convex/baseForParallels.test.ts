/**
 * NEO-1138 — when a set's empty Base stops counting for its parallels, and the job of a parallel
 * that has since been picked as the source.
 *
 * Tree: setName "Pulse" with an empty Base and a Parallels type (Gold, Silver).
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { insertTestCard } from "../lib/testing/card-row";
import { baseCountsForParallels } from "./baseForParallels";
import { PICK_PARALLEL_SOURCE_FIRST } from "./setUp";
import { setRowChecklistSections } from "./lib/publishedChecklistSections";
import { teamRowFields } from "./lib/teamRow";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin_neo1138_base", role: "admin" };
const NOW = 1_700_000_000_000;

type T = ReturnType<typeof convexTest>;
type SO = Id<"selectorOptions">;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function seed(t: T, opts: { base?: boolean; built?: ("gold" | "silver")[] } = {}) {
  const w = await t.run(async (ctx) => {
    const row = (
      level: "sport" | "year" | "setName" | "variantType" | "insert",
      value: string,
      parentId?: SO,
      extra: Record<string, unknown> = {},
    ) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        ...(parentId ? { parentId } : {}),
        platformData: {},
        children: [],
        lastUpdated: NOW,
        ...extra,
      });
    const sport = await row("sport", "Baseball");
    const year = await row("year", "2024", sport);
    const set = await row("setName", "Pulse", year, { subtreeCardCount: 0 });
    const base = opts.base === false ? null : await row("variantType", "Base", set);
    const parallels = await row("variantType", "Parallels", set, { subtreeCardCount: 0 });
    const gold = await row("insert", "Gold", parallels);
    const silver = await row("insert", "Silver", parallels);
    await ctx.db.patch(set, { children: [...(base ? [base] : []), parallels] });
    return { sport, year, set, base: base as SO, parallels, gold, silver };
  });
  for (const name of opts.built ?? []) await build(t, w, w[name]);
  return w;
}
type World = Awaited<ReturnType<typeof seed>>;

/** One card on a parallel, counted on it and on its type, as the real counters do. */
async function build(t: T, w: World, leaf: SO) {
  await t.run(async (ctx) => {
    await insertTestCard(ctx, {
      selectorOptionId: leaf,
      cardNumber: "1",
      cardName: "Someone",
      platformData: {},
      sortOrder: 0,
      lastUpdated: NOW,
    });
    await ctx.db.patch(leaf, { cardCount: 1, subtreeCardCount: 1 });
    await ctx.db.patch(w.parallels, { subtreeCardCount: 1 });
    await ctx.db.patch(w.set, { subtreeCardCount: 1 });
  });
}

const counts = (t: T, w: World) =>
  t.run(async (ctx) => {
    const types = await ctx.db
      .query("selectorOptions")
      .withIndex("by_level_and_parent", (q) => q.eq("level", "variantType").eq("parentId", w.set))
      .collect();
    return baseCountsForParallels(ctx, (await ctx.db.get(w.base))!, types);
  });

const job = (t: T, w: World, leafId: SO, status: Doc<"setUpJobs">["status"]) =>
  t.run(async (ctx) => {
    const existing = await ctx.db.query("setUpRuns").first();
    const runId =
      existing?._id ??
      (await ctx.db.insert("setUpRuns", {
        setId: w.set,
        startedByUserId: ADMIN.subject,
        startedAt: NOW,
        lastActivityAt: NOW,
        actorCleared: true,
      }));
    return ctx.db.insert("setUpJobs", {
      runId,
      setId: w.set,
      leafId,
      kind: "checklist",
      status,
      attempts: 0,
      updatedAt: NOW,
    });
  });

describe("baseCountsForParallels", () => {
  test("an empty Base counts while no parallel holds cards", async () => {
    const t = convexTest(schema, modules);
    expect(await counts(t, await seed(t))).toBe(true);
  });

  test("an empty Base with nothing to build from, beside a built parallel, does not", async () => {
    const t = convexTest(schema, modules);
    expect(await counts(t, await seed(t, { built: ["gold"] }))).toBe(false);
  });

  test("a type whose count is unknown is walked", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { built: ["gold"] });
    await t.run(async (ctx) => ctx.db.patch(w.parallels, { subtreeCardCount: undefined }));
    expect(await counts(t, w)).toBe(false);
  });

  test.each(["bsc", "sportlots"] as const)("a Base linked on %s counts, empty or not", async (side) => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { built: ["gold"] });
    await t.run(async (ctx) => ctx.db.patch(w.base, { platformData: { [side]: { s0: "x" } } }));
    expect(await counts(t, w)).toBe(true);
  });

  test("an unlinked Base counts when the set row holds the SportLots link its fetch walks", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { built: ["gold"] });
    await t.run(async (ctx) => ctx.db.patch(w.set, { platformData: { sportlots: { s0: "x" } } }));
    expect(await counts(t, w)).toBe(true);
  });

  test("the set row's BSC link does not: BSC needs the Base's own", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { built: ["gold"] });
    await t.run(async (ctx) => ctx.db.patch(w.set, { platformData: { bsc: { b0: "x" } } }));
    expect(await counts(t, w)).toBe(false);
  });

  describe("while SportLots is paused", () => {
    beforeEach(() => {
      vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "sportlots");
    });

    test.each([
      ["its own", "base"],
      ["the set row's", "set"],
    ] as const)("a SportLots link (%s) does not count", async (_name, row) => {
      const t = convexTest(schema, modules);
      const w = await seed(t, { built: ["gold"] });
      await t.run(async (ctx) => ctx.db.patch(w[row], { platformData: { sportlots: { s0: "x" } } }));
      expect(await counts(t, w)).toBe(false);
    });

    test("a Base's own BSC link still counts", async () => {
      const t = convexTest(schema, modules);
      const w = await seed(t, { built: ["gold"] });
      await t.run(async (ctx) => ctx.db.patch(w.base, { platformData: { bsc: { b0: "x" } } }));
      expect(await counts(t, w)).toBe(true);
    });
  });

  test("a Base with cards counts, whether or not its count says so", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { built: ["gold"] });
    await t.run(async (ctx) => {
      await insertTestCard(ctx, {
        selectorOptionId: w.base,
        cardNumber: "1",
        cardName: "Someone",
        platformData: {},
        sortOrder: 0,
        lastUpdated: NOW,
      });
    });
    expect(await counts(t, w)).toBe(true);
  });

  test("a Base with a linked checklist section counts", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { built: ["gold"] });
    await t.run(async (ctx) => {
      const checklistId = await ctx.db.insert("publishedChecklists", {
        setId: w.set,
        status: "ready",
        fileName: "checklist.csv",
        format: "csv",
        createdByUserId: ADMIN.subject,
        startedAt: NOW,
        lastActivityAt: NOW,
        finishedAt: NOW,
        sectionCount: 1,
        rowCount: 1,
        byteSize: 1,
      });
      await ctx.db.insert("publishedChecklistSections", {
        checklistId,
        ordinal: 0,
        name: "Base",
        sectionKey: "base",
        rowCount: 1,
        byteSize: 1,
        chunkCount: 1,
      });
      await setRowChecklistSections(ctx, { rowId: w.base, setId: w.set, keys: ["base"], userId: ADMIN.subject });
    });
    expect(await counts(t, w)).toBe(true);
  });

  test.each([
    ["queued", true],
    ["building", true],
    ["parked", false],
    ["failed", false],
    ["built", false],
    ["skipped", false],
  ] as const)("a Base with a %s job: counts %s", async (status, expected) => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { built: ["gold"] });
    await job(t, w, w.base, status);
    expect(await counts(t, w)).toBe(expected);
  });

  test("setParallelsHoldCards answers for the set", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    const holds = () => t.query(internal.baseForParallels.setParallelsHoldCards, { setId: w.set });
    expect(await holds()).toBe(false);
    await build(t, w, w.gold);
    expect(await holds()).toBe(true);
  });
});

const statusOf = (t: T) =>
  t.run(async (ctx) =>
    Object.fromEntries(
      await Promise.all(
        (await ctx.db.query("setUpJobs").collect()).map(
          async (j) => [(await ctx.db.get(j.leafId))!.value, [j.kind, j.status]] as const,
        ),
      ),
    ),
  );
const go = (t: T, w: World) => asAdmin(t).mutation(api.setUp.go, { setId: w.set });
const asAdmin = (t: T) => t.withIdentity(ADMIN);

describe("a set whose empty Base does not count", () => {
  test("the parallel picker offers a source, and the Build step owes the pick", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { built: ["gold"] });
    const plan = await asAdmin(t).query(api.parallelChecklistBuild.getParallelsForBuild, { sourceId: w.parallels });
    expect(plan.sourcePickable).toBe(true);
    const status = await asAdmin(t).query(api.setUpStatus.forSet, { setId: w.set });
    expect(status!.parallelSource).toMatchObject({ pickOwed: true, source: null });
  });

  test("Build it makes no Base job, and copies the other parallels from the pick", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { built: ["gold"] });
    // A set with cards and no marketplace ids: only an `onlyNew` go opens a run for it.
    await t.run(async (ctx) => {
      await ctx.db.patch(w.parallels, { parallelSourceId: w.gold });
    });
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set, onlyNew: true });
    expect(await statusOf(t)).toEqual({ Silver: ["parallel", "queued"] });
  });
});

describe("the ticket's set: a failed Base job, one list built from the checklist, 61 siblings failed", () => {
  test("the source can be picked, and the siblings build from it", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { built: ["gold"] });
    const siblings = await t.run(async (ctx) => {
      const ids: SO[] = [w.silver];
      for (let i = 0; i < 60; i++) {
        ids.push(
          await ctx.db.insert("selectorOptions", {
            level: "insert",
            value: `Parallel ${i}`,
            parentId: w.parallels,
            platformData: {},
            children: [],
            lastUpdated: NOW,
          }),
        );
      }
      return ids;
    });
    // The built list is tidy: its card has a team, as the parallels' source must.
    await t.run(async (ctx) => {
      const team = await ctx.db.insert("teams", {
        ...teamRowFields({ location: "Neutral", name: "Neutrals" }),
        sportId: w.sport,
        lastUpdated: NOW,
      });
      const card = await ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", w.gold))
        .first();
      await ctx.db.patch(card!._id, { teamOnCardIds: [team] });
    });
    await job(t, w, w.base, "failed");
    for (const leaf of [w.gold, ...siblings]) {
      const id = await job(t, w, leaf, "failed");
      await t.run(async (ctx) => ctx.db.patch(id, { kind: "parallel", failure: "no cards" }));
    }
    const jobFor = (leafId: SO) =>
      t.run(async (ctx) =>
        (await ctx.db.query("setUpJobs").withIndex("by_leaf", (q) => q.eq("leafId", leafId)).first())!,
      );

    // The Base's failed job does not bring it back: a source is owed.
    const plan = await asAdmin(t).query(api.parallelChecklistBuild.getParallelsForBuild, { sourceId: w.parallels });
    expect(plan.sourcePickable).toBe(true);
    await expect(go(t, w)).rejects.toThrow(PICK_PARALLEL_SOURCE_FIRST);

    await asAdmin(t).mutation(api.parallelTypeSource.setParallelTypeSource, {
      parallelTypeId: w.parallels,
      sourceId: w.gold,
    });
    await go(t, w);
    expect(await jobFor(w.gold)).toMatchObject({ kind: "checklist", status: "built" });

    const sibling = await jobFor(w.silver);
    expect(await asAdmin(t).mutation(api.setUp.retry, { jobId: sibling._id })).toEqual({ ok: true });
    expect(await asAdmin(t).mutation(api.setUp.claim, { jobId: sibling._id })).toMatchObject({
      claimed: true,
      kind: "parallel",
    });

    // The Base's failed job is still there to skip, and skipping it takes no sibling with it.
    const base = await jobFor(w.base);
    expect(base.status).toBe("failed");
    expect(await asAdmin(t).mutation(api.setUp.skip, { jobId: base._id })).toEqual({ ok: true });
    expect((await jobFor(siblings[1])).status).toBe("failed");
    expect(siblings).toHaveLength(61);
  });
});

describe("the picked source's job that was made as a parallel", () => {
  /** No Base; Gold was picked, then Silver: Silver's job is still the parallel job made for it. */
  async function repicked(t: T) {
    const w = await seed(t, { base: false });
    await t.run(async (ctx) => ctx.db.patch(w.parallels, { parallelSourceId: w.gold }));
    await go(t, w);
    expect(await statusOf(t)).toEqual({ Gold: ["checklist", "queued"], Silver: ["parallel", "queued"] });
    await t.run(async (ctx) => ctx.db.patch(w.parallels, { parallelSourceId: w.silver }));
    return w;
  }

  test("not built: it becomes a checklist job, and a failure and its note are cleared", async () => {
    const t = convexTest(schema, modules);
    const w = await repicked(t);
    await t.run(async (ctx) => {
      const silver = await ctx.db.query("setUpJobs").withIndex("by_leaf", (q) => q.eq("leafId", w.silver)).first();
      await ctx.db.patch(silver!._id, {
        status: "failed",
        failure: "x",
        note: { check: "1 to check." },
        strandedLaps: 2,
      });
    });
    await go(t, w);
    expect((await statusOf(t)).Silver).toEqual(["checklist", "queued"]);
    const silver = await t.run(async (ctx) =>
      ctx.db.query("setUpJobs").withIndex("by_leaf", (q) => q.eq("leafId", w.silver)).first(),
    );
    expect(silver!.failure).toBeUndefined();
    expect(silver!.note).toBeUndefined();
    expect(silver!.strandedLaps).toBeUndefined();
  });

  test("already holding cards: it is built, with no note left over from the parallel job", async () => {
    const t = convexTest(schema, modules);
    const w = await repicked(t);
    await build(t, w, w.silver);
    const silverJob = () =>
      t.run(async (ctx) =>
        (await ctx.db.query("setUpJobs").withIndex("by_leaf", (q) => q.eq("leafId", w.silver)).first())!,
      );
    const { _id } = await silverJob();
    await t.run(async (ctx) =>
      ctx.db.patch(_id, { status: "failed", failure: "x", note: { check: "1 to check." } }),
    );
    await go(t, w);
    expect((await statusOf(t)).Silver).toEqual(["checklist", "built"]);
    // A built row's note is listed by set_setup, so a stale one would be reported for it.
    expect((await silverJob()).note).toBeUndefined();
  });

  test("a skipped row stays skipped", async () => {
    const t = convexTest(schema, modules);
    const w = await repicked(t);
    await t.run(async (ctx) => {
      const silver = await ctx.db.query("setUpJobs").withIndex("by_leaf", (q) => q.eq("leafId", w.silver)).first();
      await ctx.db.patch(silver!._id, { status: "skipped" });
    });
    await go(t, w);
    expect((await statusOf(t)).Silver).toEqual(["parallel", "skipped"]);
  });

  test("the pump does it too, so the pick's own Retry is enough", async () => {
    const t = convexTest(schema, modules);
    const w = await repicked(t);
    const run = (await t.run(async (ctx) => ctx.db.query("setUpRuns").first()))!;
    await t.run(async (ctx) => ctx.db.patch(run._id, { actorUserId: "user_neo1138" }));
    await t.mutation(internal.setUpExecutor.pump, { runId: run._id });
    expect((await statusOf(t)).Silver[0]).toBe("checklist");
  });
});
