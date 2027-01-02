/**
 * NEO-1048 and NEO-1176 — `setUp.go`'s two asks from an agent.
 *
 * `onlyNew` is a plain "Build it": rows added since the build are built, and a built row is never
 * queued again, whether its run finished, finished with cards left to link, or was purged.
 * `linkRemaining` is the screen's "Link remaining cards" and never takes a link off.
 *
 * Tree: setName "Chrome" with Base, Inserts (Aces with a sub-variant Gold, Zeds) and Parallels
 * (Silver Wave, Bronze Wave), on BSC ids at sport, year and set.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { ACTIVITY_TOUCH_MS } from "./lib/fetchCacheKey";
import { insertTestCard } from "../lib/testing/card-row";
import {
  EVERY_ROW_BUILT,
  FETCH_BEFORE_LINKING,
  FETCH_STILL_RUNNING,
  GO_JOBS_PER_PAGE,
  NOTHING_LEFT_TO_LINK,
  NOT_A_NEW_SET,
  STILL_BUILDING,
  stillNeedYou,
} from "./setUp";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_neo1048setup", role: "admin" };

/** The server fetch's client, faked where the real one would open a connection. */
const executor = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock("./lib/executorClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lib/executorClient")>()),
  makeExecutorClient: () => executor.client,
}));
const SENTINEL = 1_700_000_000_000;

type T = ReturnType<typeof convexTest>;
type SO = Id<"selectorOptions">;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function seedWorld(t: T, opts: { bsc?: boolean } = {}) {
  return t.run(async (ctx) => {
    const row = (
      level: "sport" | "year" | "setName" | "variantType" | "insert" | "parallel",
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
        lastUpdated: SENTINEL,
        ...extra,
      });
    const linked = (id: string) => (opts.bsc === false ? {} : { platformData: { bsc: { b0: id } } });
    const sport = await row("sport", "Baseball", undefined, linked("baseball"));
    const year = await row("year", "2024", sport, linked("2024"));
    const set = await row("setName", "Chrome", year, { subtreeCardCount: 0, ...linked("chrome") });
    const base = await row("variantType", "Base", set, linked("base"));
    const inserts = await row("variantType", "Inserts", set);
    const parallels = await row("variantType", "Parallels", set);
    const aces = await row("insert", "Aces", inserts);
    const zeds = await row("insert", "Zeds", inserts);
    const gold = await row("parallel", "Gold", aces);
    const silver = await row("insert", "Silver Wave", parallels);
    const bronze = await row("insert", "Bronze Wave", parallels);
    await ctx.db.patch(set, { children: [base, inserts, parallels] });
    return { sport, year, set, base, inserts, parallels, aces, zeds, gold, silver, bronze };
  });
}
type World = Awaited<ReturnType<typeof seedWorld>>;

const leavesOf = (w: World): SO[] => [w.base, w.aces, w.zeds, w.gold, w.silver, w.bronze];
const asAdmin = (t: T) => t.withIdentity(ADMIN);
const go = (t: T, w: World, extra: { onlyNew?: boolean; linkRemaining?: boolean } = {}) =>
  asAdmin(t).mutation(api.setUp.go, { setId: w.set, ...extra });

/** One card on each part, counted on its row; `linked` gives it a BSC ref. */
async function addCards(
  t: T,
  w: World,
  parts: SO[],
  opts: { linked?: boolean; counted?: boolean } = {},
) {
  await t.run(async (ctx) => {
    for (const part of parts) {
      await insertTestCard(ctx, {
        selectorOptionId: part,
        cardNumber: "1",
        cardName: "Someone",
        platformData: opts.linked ? { bsc: { ref: `ref-${part}`, src: "b0" } } : {},
        sortOrder: 0,
        lastUpdated: SENTINEL,
      });
      if (opts.counted !== false) {
        await ctx.db.patch(part, { cardCount: 1, subtreeCardCount: 1 });
      }
    }
    await ctx.db.patch(w.set, { subtreeCardCount: parts.length });
    // The type rows' counts follow their own rows' cards, as the real counters do.
    if (parts.some((part) => [w.aces, w.zeds, w.gold].includes(part))) {
      await ctx.db.patch(w.inserts, { subtreeCardCount: 1 });
    }
    if (parts.some((part) => [w.silver, w.bronze].includes(part))) {
      await ctx.db.patch(w.parallels, { subtreeCardCount: 1 });
    }
  });
}

/** A finished run written directly: every leaf built. */
async function finishedRun(t: T, w: World, leaves: SO[] = leavesOf(w), linking?: true) {
  return t.run(async (ctx) => {
    const runId = await ctx.db.insert("setUpRuns", {
      setId: w.set,
      startedByUserId: ADMIN.subject,
      startedAt: SENTINEL,
      lastActivityAt: SENTINEL,
      actorCleared: true,
      ...(linking ? { linking } : {}),
    });
    for (const leafId of leaves) {
      await ctx.db.insert("setUpJobs", {
        runId,
        setId: w.set,
        leafId,
        kind: "checklist",
        status: "built",
        attempts: 1,
        updatedAt: SENTINEL,
      });
    }
    return runId;
  });
}

const runOf = (t: T, w: World) =>
  t.run(async (ctx) => ctx.db.query("setUpRuns").withIndex("by_set", (q) => q.eq("setId", w.set)).first());
const jobs = (t: T) => t.run(async (ctx) => ctx.db.query("setUpJobs").collect());
const queuedLeaves = async (t: T) =>
  (await jobs(t)).filter((job) => job.status === "queued").map((job) => job.leafId);
const cards = (t: T) =>
  t.run(async (ctx) => (await ctx.db.query("cardChecklist").collect()).map((c) => [c._id, c.platformData]));
const scheduledNames = (t: T) =>
  t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).map((j) => j.name));
/** What `set_fetch` calls. The server fetch itself never runs here (timers are faked). */
const startFetch = (t: T, w: World) => asAdmin(t).mutation(api.setUpFetch.start, { setId: w.set });

/** The lists ask `set_fetch` made answers, as the server fetch reports it. */
async function answerFetch(t: T, w: World, ok = true) {
  const run = (await runOf(t, w))!;
  await t.mutation(internal.setUpFetchDriver.listsSettled, {
    runId: run._id,
    gen: run.fetchDriverGen!,
    ask: run.fetchAsks!,
    ok,
  });
}

async function fetched(t: T, w: World) {
  await startFetch(t, w);
  await answerFetch(t, w);
}

const addInsert = (t: T, w: World, value: string) =>
  t.run(async (ctx) =>
    ctx.db.insert("selectorOptions", {
      level: "insert",
      value,
      parentId: w.inserts,
      platformData: {},
      children: [],
      lastUpdated: SENTINEL,
    }),
  );

describe("onlyNew: a plain build never queues a built row again", () => {
  test("a finished run: says every row is built and writes nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await addCards(t, w, leavesOf(w), { linked: true });
    const runId = await finishedRun(t, w);
    const before = { run: await runOf(t, w), jobs: await jobs(t) };

    expect(await go(t, w, { onlyNew: true })).toEqual({
      runId,
      created: 0,
      hasMore: false,
      reason: EVERY_ROW_BUILT,
    });
    expect({ run: await runOf(t, w), jobs: await jobs(t) }).toEqual(before);
    expect(await scheduledNames(t)).toEqual([]);
  });

  test("a finished run with cards left to link: nothing requeued, linking not latched", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await addCards(t, w, [w.base, w.aces]);
    await finishedRun(t, w);
    expect((await asAdmin(t).query(api.setUp.eligibility, { setId: w.set })).linking).toBe(true);

    expect(await go(t, w, { onlyNew: true })).toMatchObject({ created: 0, reason: EVERY_ROW_BUILT });
    expect((await jobs(t)).map((job) => job.status)).toEqual(Array(6).fill("built"));
    expect((await runOf(t, w))!.linking).toBeUndefined();

    // A row added since is the only one queued, and the run still does not link.
    const added = await addInsert(t, w, "Added Later");
    expect(await go(t, w, { onlyNew: true })).toMatchObject({ created: 1, hasMore: false });
    expect(await queuedLeaves(t)).toEqual([added]);
    expect((await runOf(t, w))!.linking).toBeUndefined();
  });

  test.each([
    ["with cards left to link", false],
    ["with every card linked", true],
  ])("a purged run %s, every row holding cards: no run is made", async (_name, linked) => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await addCards(t, w, leavesOf(w), { linked });

    expect(await go(t, w, { onlyNew: true })).toEqual({
      created: 0,
      hasMore: false,
      reason: EVERY_ROW_BUILT,
    });
    expect(await runOf(t, w)).toBeNull();
    expect(await jobs(t)).toEqual([]);
  });

  test("a purged run: only the rows with no cards are queued, on a run that does not link", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await addCards(t, w, [w.base, w.aces, w.zeds, w.silver]);

    expect(await go(t, w, { onlyNew: true })).toMatchObject({ created: 2, hasMore: false });
    expect((await queuedLeaves(t)).sort()).toEqual([w.gold, w.bronze].sort());
    expect((await runOf(t, w))!.linking).toBeUndefined();
  });

  test("a set with cards and nothing to link still builds a row added later", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t, { bsc: false });
    await addCards(t, w, leavesOf(w));
    const added = await addInsert(t, w, "Added Later");

    // Production's Build it refuses this set (nothing to link).
    await expect(go(t, w)).rejects.toThrow(NOT_A_NEW_SET);
    expect(await go(t, w, { onlyNew: true })).toMatchObject({ created: 1 });
    expect(await queuedLeaves(t)).toEqual([added]);
    expect((await runOf(t, w))!.linking).toBeUndefined();
  });

  test("a row whose count is unknown but holds a card is left alone", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await addCards(t, w, [w.gold], { counted: false });
    expect(await go(t, w, { onlyNew: true })).toMatchObject({ created: 5 });
    expect(await queuedLeaves(t)).not.toContain(w.gold);
  });

  test("an unfinished run with nothing new is not called built", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await go(t, w, { onlyNew: true });
    const again = await go(t, w, { onlyNew: true });
    expect(again).toMatchObject({ created: 0, hasMore: false });
    expect(again.reason).toBeUndefined();
  });

  test("the later pages keep to rows never built", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const last = await t.run(async (ctx) => {
      const ids: SO[] = [];
      for (let i = 0; i < GO_JOBS_PER_PAGE + 2; i++) {
        ids.push(
          await ctx.db.insert("selectorOptions", {
            level: "insert",
            value: `Insert ${i}`,
            parentId: w.inserts,
            platformData: {},
            children: [],
            lastUpdated: SENTINEL,
          }),
        );
      }
      return ids[ids.length - 1];
    });
    await addCards(t, w, [last]);

    const first = await go(t, w, { onlyNew: true });
    expect(first).toMatchObject({ created: GO_JOBS_PER_PAGE, hasMore: true });
    const next = await t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect()).find((j) => j.name === "setUp:continueGo"),
    );
    expect(next!.args[0]).toEqual({ runId: first.runId, onlyNew: true });
    await t.mutation(internal.setUp.continueGo, { runId: first.runId!, onlyNew: true });

    const made = (await jobs(t)).map((job) => job.leafId);
    expect(made).not.toContain(last);
    // 6 rows of the tree and 302 added, less the one holding a card.
    expect(made).toHaveLength(6 + GO_JOBS_PER_PAGE + 2 - 1);
  });
});

describe("linkRemaining: the screen's Link remaining cards", () => {
  test("a finished run with cards left to link is queued again, and no link is touched", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    // Aces holds linked cards; the Base's have no ref, so the set still has a part to link.
    await addCards(t, w, [w.aces], { linked: true });
    await addCards(t, w, [w.base]);
    await finishedRun(t, w);
    await fetched(t, w);
    const before = await cards(t);

    const res = await go(t, w, { linkRemaining: true });
    expect(res.reason).toBeUndefined();
    expect((await jobs(t)).map((job) => job.status)).toEqual(Array(6).fill("queued"));
    expect((await runOf(t, w))!.linking).toBe(true);
    expect(await cards(t)).toEqual(before);
  });

  test("a purged run: a linking run is made over every row, after a fetch", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await addCards(t, w, [w.base, w.aces]);
    expect(await go(t, w, { linkRemaining: true })).toEqual({
      created: 0,
      hasMore: false,
      reason: FETCH_BEFORE_LINKING,
    });
    expect(await runOf(t, w)).toBeNull();
    await fetched(t, w);
    expect(await go(t, w, { linkRemaining: true })).toMatchObject({ created: 6 });
    expect((await runOf(t, w))!.linking).toBe(true);
  });

  test("a run with no job yet links", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await addCards(t, w, [w.base, w.aces]);
    await finishedRun(t, w, []);
    expect(await go(t, w, { linkRemaining: true })).toMatchObject({ reason: FETCH_BEFORE_LINKING });
    await fetched(t, w);
    expect(await go(t, w, { linkRemaining: true })).toMatchObject({ created: 6 });
    expect((await runOf(t, w))!.linking).toBe(true);
  });

  test.each([
    ["every card is linked", true],
    ["a new set has no cards", null],
  ])("nothing to link (%s): the sentence, and nothing written", async (_name, linked) => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    if (linked) {
      await addCards(t, w, leavesOf(w), { linked: true });
      await finishedRun(t, w);
    }
    const before = { run: await runOf(t, w), jobs: await jobs(t) };
    expect(await go(t, w, { linkRemaining: true })).toMatchObject({
      created: 0,
      reason: NOTHING_LEFT_TO_LINK,
    });
    expect({ run: await runOf(t, w), jobs: await jobs(t) }).toEqual(before);
  });

  test.each([
    ["queued", STILL_BUILDING],
    ["failed", stillNeedYou(1)],
    ["parked", stillNeedYou(1)],
  ] as const)("a building run with a %s row is not turned into a linking one", async (status, reason) => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await addCards(t, w, [w.base, w.aces]);
    await finishedRun(t, w);
    await t.run(async (ctx) => {
      const job = (await ctx.db.query("setUpJobs").first()) as Doc<"setUpJobs">;
      await ctx.db.patch(job._id, { status });
    });
    expect(await go(t, w, { linkRemaining: true })).toMatchObject({ reason });
    expect((await runOf(t, w))!.linking).toBeUndefined();
  });

  test.each([
    ["the lists are still coming", { fetchAsks: 1, fetchListsState: "running" as const }, null],
    ["a card line is waiting", { fetchAsks: 1, fetchListsState: "done" as const }, "waiting" as const],
  ])("while %s it waits", async (_name, driver, line) => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await addCards(t, w, [w.base, w.aces]);
    const runId = await finishedRun(t, w);
    await t.run(async (ctx) => {
      await ctx.db.patch(runId, driver);
      if (line) {
        await ctx.db.insert("marketplaceFetchCache", {
          setId: w.set,
          side: "bsc",
          kind: "checklist",
          requestKey: "k",
          domain: "d",
          status: line,
          generation: 0,
          createdByUserId: ADMIN.subject,
        });
      }
    });
    expect(await go(t, w, { linkRemaining: true })).toMatchObject({ reason: FETCH_STILL_RUNNING });
    expect((await jobs(t)).map((job) => job.status)).toEqual(Array(6).fill("built"));
  });

  test("a finished run whose fetch answered before the build ended asks for a new one", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await addCards(t, w, [w.base, w.aces]);
    const runId = await finishedRun(t, w);
    await t.run(async (ctx) =>
      ctx.db.patch(runId, { fetchAsks: 0, fetchSettledAsk: 0, fetchListsState: "done" }),
    );
    const before = await jobs(t);
    expect(await go(t, w, { linkRemaining: true })).toMatchObject({
      created: 0,
      reason: FETCH_BEFORE_LINKING,
    });
    expect(await jobs(t)).toEqual(before);

    await fetched(t, w);
    expect((await go(t, w, { linkRemaining: true })).reason).toBeUndefined();
    expect((await jobs(t)).map((job) => job.status)).toEqual(Array(6).fill("queued"));
  });

  test("the new fetch counts only once its lists have answered", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await addCards(t, w, [w.base, w.aces]);
    await finishedRun(t, w);
    await startFetch(t, w);
    expect(await go(t, w, { linkRemaining: true })).toMatchObject({ reason: FETCH_STILL_RUNNING });
    await answerFetch(t, w, false);
    expect(await go(t, w, { linkRemaining: true })).toMatchObject({ reason: FETCH_BEFORE_LINKING });
    expect((await jobs(t)).map((job) => job.status)).toEqual(Array(6).fill("built"));
  });

  /** A finished run whose fetch answered before the build ended, and not touched since. */
  const staleFetch = async (t: T, w: World) => {
    await addCards(t, w, [w.base, w.aces]);
    const runId = await finishedRun(t, w);
    await t.run(async (ctx) => ctx.db.patch(runId, { fetchAsks: 0, fetchSettledAsk: 0, fetchListsState: "done" }));
    return runId;
  };

  test("Retry all with no failed line asks for no lists, so it does not count", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await staleFetch(t, w);
    await asAdmin(t).mutation(api.setUpFetch.start, { setId: w.set, retryFailed: true });
    expect(await runOf(t, w)).toMatchObject({ fetchAsks: 0 });
    expect((await runOf(t, w))!.fetchAskedAt).toBeUndefined();
    expect(await go(t, w, { linkRemaining: true })).toMatchObject({ reason: FETCH_BEFORE_LINKING });
  });

  test("a fetch while the executor is paused asks nothing, so it does not count", async () => {
    vi.stubEnv("SET_UP_EXECUTOR_PAUSED", "1");
    try {
      const t = convexTest(schema, modules);
      const w = await seedWorld(t);
      await staleFetch(t, w);
      await startFetch(t, w);
      expect(await runOf(t, w)).toMatchObject({ fetchAsks: 0 });
      expect((await runOf(t, w))!.fetchAskedAt).toBeUndefined();
      expect(await go(t, w, { linkRemaining: true })).toMatchObject({ reason: FETCH_BEFORE_LINKING });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test("a fetch remembered while the lists were out counts once it is asked", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await addCards(t, w, [w.base, w.aces]);
    const runId = await finishedRun(t, w);
    await startFetch(t, w);
    // The build ended after that ask went out.
    const builtAt = Date.now() - 60_000;
    await t.run(async (ctx) => {
      await ctx.db.patch(runId, { fetchAskedAt: builtAt - 60_000 });
      for (const job of await ctx.db.query("setUpJobs").collect()) {
        await ctx.db.patch(job._id, { updatedAt: builtAt });
      }
    });
    await startFetch(t, w);
    expect(await runOf(t, w)).toMatchObject({ fetchAskAgain: true, fetchAskedAt: builtAt - 60_000 });
    await answerFetch(t, w);
    await answerFetch(t, w);
    expect((await go(t, w, { linkRemaining: true })).reason).toBeUndefined();
  });

  test("a run touched minutes ago still records the fetch", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await addCards(t, w, [w.base, w.aces]);
    const runId = await finishedRun(t, w);
    const builtAt = Date.now() - 60_000;
    await t.run(async (ctx) => {
      await ctx.db.patch(runId, { lastActivityAt: builtAt });
      for (const job of await ctx.db.query("setUpJobs").collect()) {
        await ctx.db.patch(job._id, { updatedAt: builtAt });
      }
    });
    await fetched(t, w);
    expect((await go(t, w, { linkRemaining: true })).reason).toBeUndefined();
  });
});

describe("linkRemaining: only an ask of the lists counts as a fetch since the build", () => {
  const ACTOR_SESSION = "sess_neo1176";
  const BUILT_AGO = 3 * ACTIVITY_TOUCH_MS;
  const IDLE = 2 * ACTIVITY_TOUCH_MS;

  /**
   * A finished run built three hours ago, idle for two, whose lists answered before the build ended.
   * No `fetchAskedAt`: also what a run from before the field looks like.
   */
  async function idleRun(t: T, w: World, driver: Partial<Doc<"setUpRuns">> = {}) {
    await addCards(t, w, [w.base, w.aces]);
    const runId = await finishedRun(t, w);
    await t.run(async (ctx) => {
      await ctx.db.patch(runId, {
        lastActivityAt: Date.now() - IDLE,
        fetchAsks: 0,
        fetchSettledAsk: 0,
        fetchListsState: "done",
        ...driver,
      });
      for (const job of await ctx.db.query("setUpJobs").collect()) {
        await ctx.db.patch(job._id, { updatedAt: Date.now() - BUILT_AGO });
      }
    });
    return runId;
  }

  const addLine = (t: T, w: World, status: Doc<"marketplaceFetchCache">["status"]) =>
    t.run(async (ctx) =>
      ctx.db.insert("marketplaceFetchCache", {
        setId: w.set,
        side: "bsc",
        kind: "checklist",
        requestKey: "k",
        domain: "deployment",
        status,
        generation: 1,
        createdByUserId: ADMIN.subject,
      }),
    );

  /**
   * Runs the drive `start` scheduled, through the real `withActorSession` (so `sessionBegin` touches
   * the run), with Clerk answered by a stubbed `fetch` and the actor's session already stored.
   */
  async function runDrive(t: T, w: World) {
    vi.stubEnv("CLERK_SECRET_KEY", "sk_test_neo1176");
    vi.stubEnv("CLERK_FRONTEND_API_URL", "https://clerk.neonbinder.test");
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith(`/v1/users/${ADMIN.subject}`)) {
        return json({ id: ADMIN.subject, banned: false, locked: false, public_metadata: { role: "admin" } });
      }
      if (url.endsWith(`/v1/sessions/${ACTOR_SESSION}/tokens/convex`)) return json({ jwt: "jwt.neo1176" });
      if (url.endsWith(`/v1/sessions/${ACTOR_SESSION}`)) {
        return json({ id: ACTOR_SESSION, user_id: ADMIN.subject, status: "active" });
      }
      throw new Error(`unexpected Clerk call ${url}`);
    });
    const calls: string[] = [];
    executor.client = {
      fetchOptions: async () => {
        calls.push("lists");
        return null;
      },
      fetchLine: async ({ cacheId }: { cacheId: Id<"marketplaceFetchCache"> }) => {
        calls.push("line");
        await t.run(async (ctx) => ctx.db.patch(cacheId, { status: "ok", rowCount: 1 }));
        return { status: "ok" as const };
      },
      fetchStatus: async () => asAdmin(t).query(api.marketplaceFetchCache.statusForSet, { setId: w.set }),
    };
    await t.run(async (ctx) =>
      ctx.db.insert("executorActorSessions", {
        userId: ADMIN.subject,
        sessionId: ACTOR_SESSION,
        createdAt: Date.now(),
        lastUsedAt: Date.now(),
      }),
    );
    const scheduled = await t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect()).filter(
        (job) => job.name === "setUpFetchDriver:drive",
      ),
    );
    expect(scheduled).toHaveLength(1);
    await t.action(internal.setUpFetchDriver.drive, scheduled[0]!.args[0] as never);
    return calls;
  }

  const idleFor = async (t: T, w: World) => Date.now() - (await runOf(t, w))!.lastActivityAt;

  test("Retry all, with its driver run: the idle run is touched and stays refused", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await idleRun(t, w);
    await addLine(t, w, "failed");
    await asAdmin(t).mutation(api.setUpFetch.start, { setId: w.set, retryFailed: true });
    await t.run(async (ctx) => {
      // The touch under test is the driver's `sessionBegin`: idle again once `start` is through.
      const run = (await ctx.db.query("setUpRuns").first())!;
      await ctx.db.patch(run._id, { lastActivityAt: Date.now() - IDLE });
    });

    expect(await runDrive(t, w)).toEqual(["line"]);

    expect(await idleFor(t, w)).toBeLessThan(ACTIVITY_TOUCH_MS);
    expect((await runOf(t, w))!.fetchAskedAt).toBeUndefined();
    expect(await go(t, w, { linkRemaining: true })).toMatchObject({ reason: FETCH_BEFORE_LINKING });
    expect((await jobs(t)).map((job) => job.status)).toEqual(Array(6).fill("built"));
  });

  test("a single checklist synced on its own: the idle run is touched and stays refused", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await idleRun(t, w);
    const began = await t.mutation(internal.marketplaceFetchCache.begin, {
      setId: w.set,
      side: "bsc",
      kind: "checklist",
      requestKey: "k",
      domain: "deployment",
      createdByUserId: ADMIN.subject,
    });
    if (!began.ok) throw new Error(began.reason);
    await t.run(async (ctx) => ctx.db.patch(began.cacheId, { status: "ok", rowCount: 1 }));

    expect(await idleFor(t, w)).toBeLessThan(ACTIVITY_TOUCH_MS);
    expect(await go(t, w, { linkRemaining: true })).toMatchObject({ reason: FETCH_BEFORE_LINKING });
    expect((await jobs(t)).map((job) => job.status)).toEqual(Array(6).fill("built"));
  });

  test("a fetch that asks the lists and settles opens it", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await idleRun(t, w);
    expect(await go(t, w, { linkRemaining: true })).toMatchObject({ reason: FETCH_BEFORE_LINKING });
    await startFetch(t, w);

    expect(await runDrive(t, w)).toEqual(["lists"]);

    expect((await go(t, w, { linkRemaining: true })).reason).toBeUndefined();
    expect((await jobs(t)).map((job) => job.status)).toEqual(Array(6).fill("queued"));
  });

  test.each([
    ["answered lists", {}],
    ["failed lists", { fetchListsState: "failed" as const }],
    ["lists left running by a driver that is gone", { fetchAsks: 1, fetchListsState: "running" as const }],
    [
      "lists still out with a driver",
      { fetchAsks: 1, fetchListsState: "running" as const, fetchDriverGen: 1, fetchDriverLeaseUntil: Number.MAX_SAFE_INTEGER },
    ],
  ])("a run from before the field, with %s: the next fetch is enough", async (_name, driver) => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await idleRun(t, w, driver);
    await startFetch(t, w);
    await answerFetch(t, w);
    // A fetch asked while the lists were out is asked again by that answer.
    if ((await runOf(t, w))!.fetchListsState === "running") await answerFetch(t, w);
    expect((await go(t, w, { linkRemaining: true })).reason).toBeUndefined();
  });
});
