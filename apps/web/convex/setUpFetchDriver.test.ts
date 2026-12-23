/**
 * NEO-940 — the Set Up fetch on the server: `setUpFetch.start` and `driverState`, the driver's own
 * mutations (lease, generation, remembered arrival, laps, stranded laps) and `drive` itself, with the
 * Clerk session faked. The rules of one lap are in `lib/setUp/fetchDriverLoop.test.ts`; the hook's
 * cases they came from are `useSetUpFetchDriver.test.tsx`'s (NEO-691, NEO-718, NEO-754, NEO-779).
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import {
  FETCH_LEASE_MS,
  FETCH_STRANDED_LAPS,
  FETCH_STRANDED_RETRY_MS,
} from "./lib/setUpFetchRun";
import { effectiveActorOf } from "./lib/setUpRunState";
import type { ActorSessionResult } from "./lib/serverActor";

const session = vi.hoisted(() => ({
  /** What `withActorSession` answers; "run" calls the loop with `client`. */
  next: { kind: "run" } as
    | { kind: "run" }
    | { kind: "answer"; result: unknown },
  client: undefined as unknown,
}));

vi.mock("./lib/serverActor", async (importOriginal) => {
  const original = await importOriginal<typeof import("./lib/serverActor")>();
  return {
    ...original,
    withActorSession: async (_ctx: unknown, _runId: unknown, fn: (client: unknown) => Promise<unknown>) => {
      if (session.next.kind === "answer") return session.next.result as ActorSessionResult<unknown>;
      return { kind: "ok", value: await fn(session.client) };
    },
  };
});

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin_neo940_fetch", role: "admin" };
const OTHER_ADMIN = { subject: "admin_neo940_fetch_other", role: "admin" };
const MEMBER = { subject: "member_neo940_fetch" };
const SENTINEL = 1_700_000_000_000;

type T = ReturnType<typeof convexTest>;
type SO = Id<"selectorOptions">;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  session.next = { kind: "run" };
});
afterEach(() => {
  vi.useRealTimers();
  delete process.env.SET_UP_EXECUTOR_PAUSED;
});

async function seedWorld(t: T) {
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
    const sport = await row("sport", "Baseball");
    const year = await row("year", "2024", sport);
    const set = await row("setName", "Chrome", year, { subtreeCardCount: 0 });
    const base = await row("variantType", "Base", set);
    await ctx.db.patch(set, { children: [base] });
    return { set };
  });
}

const asAdmin = (t: T) => t.withIdentity(ADMIN);
const scheduledNamed = async (t: T, name: string) =>
  (
    await t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()))
  )
    .filter((j) => j.name === name)
      .map((j) => ({ args: (Array.isArray(j.args) ? j.args[0] : j.args) as unknown, state: j.state.kind, scheduledTime: j.scheduledTime }));
const runOf = async (t: T, set: SO): Promise<Doc<"setUpRuns">> => {
  const run = await t.run(async (ctx) =>
    ctx.db.query("setUpRuns").withIndex("by_set", (q) => q.eq("setId", set)).first(),
  );
  if (!run) throw new Error("no run");
  return run;
};
const patchRun = (t: T, runId: Id<"setUpRuns">, patch: Partial<Doc<"setUpRuns">>) =>
  t.run(async (ctx) => ctx.db.patch(runId, patch));

async function addLine(
  t: T,
  set: SO,
  key: string,
  status: Doc<"marketplaceFetchCache">["status"] = "waiting",
  extra: Partial<Doc<"marketplaceFetchCache">> = {},
) {
  return t.run(async (ctx) =>
    ctx.db.insert("marketplaceFetchCache", {
      setId: set,
      side: "bsc",
      kind: "checklist",
      requestKey: key,
      domain: "deployment",
      label: key,
      status,
      generation: 1,
      createdByUserId: ADMIN.subject,
      ...extra,
    }),
  );
}
const lineOf = (t: T, id: Id<"marketplaceFetchCache">) => t.run(async (ctx) => ctx.db.get(id));

/** A set with a run the admin started the fetch on, and its pending drive. */
async function opened(t: T) {
  const { set } = await seedWorld(t);
  await asAdmin(t).mutation(api.setUpFetch.start, { setId: set });
  return { set, run: await runOf(t, set) };
}

describe("setUpFetch.start", () => {
  test("stamps the caller as the actor, makes the on-open ask number 0 and schedules the driver once", async () => {
    const t = convexTest(schema, modules);
    const before = Date.now();
    const { set, run } = await opened(t);
    expect(run.actorUserId).toBe(ADMIN.subject);
    expect(run.actorCleared).toBeUndefined();
    expect(effectiveActorOf(run)).toBe(ADMIN.subject);
    expect(run.fetchAsks).toBe(0);
    expect(run.fetchListsState).toBe("running");
    expect(run.fetchDriverGen).toBe(1);
    expect(run.fetchDriverLeaseUntil!).toBeGreaterThanOrEqual(before + FETCH_LEASE_MS);
    const drives = await scheduledNamed(t, "setUpFetchDriver:drive");
    expect(drives).toHaveLength(1);
    // Scheduler args: the run, the generation and the lap. No user, session or token.
    expect(drives[0]!.args).toEqual({ runId: run._id, gen: 1, lap: 0 });
    expect(await asAdmin(t).query(api.setUpFetch.driverState, { setId: set })).toEqual({
      listsState: "running",
      asks: 0,
      settledAsk: -1,
      retrying: false,
    });
  });

  test("a second start while a driver holds the run schedules nothing; during the lists call it is remembered once (NEO-718)", async () => {
    const t = convexTest(schema, modules);
    const { set } = await opened(t);
    await asAdmin(t).mutation(api.setUpFetch.start, { setId: set });
    await asAdmin(t).mutation(api.setUpFetch.start, { setId: set });
    const run = await runOf(t, set);
    expect(await scheduledNamed(t, "setUpFetchDriver:drive")).toHaveLength(1);
    expect(run.fetchAskAgain).toBe(true);
    // The remembered arrival did not start an ask of its own.
    expect(run.fetchAsks).toBe(0);
  });

  test("an arrival with the lists settled asks again at once and forgets which lines threw; real failures stay failed", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await opened(t);
    const threw = await addLine(t, set, "threw", "failed", { failureKind: "unanswered" });
    const refused = await addLine(t, set, "refused", "failed", { failureKind: "refused" });
    await patchRun(t, run._id, { fetchListsState: "done", fetchSettledAsk: 0 });
    await asAdmin(t).mutation(api.setUpFetch.start, { setId: set });
    const after = await runOf(t, set);
    expect(after).toMatchObject({ fetchAsks: 1, fetchListsState: "running" });
    expect(after.fetchAskAgain).toBeUndefined();
    expect(await lineOf(t, threw)).toMatchObject({ status: "waiting" });
    expect((await lineOf(t, threw))!.failureKind).toBeUndefined();
    expect(await lineOf(t, refused)).toMatchObject({ status: "failed", failureKind: "refused" });
    expect(await scheduledNamed(t, "setUpFetchDriver:drive")).toHaveLength(1);
  });

  test("listsOnly asks the lists again and leaves the lines that threw as they are", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await opened(t);
    const threw = await addLine(t, set, "threw", "failed", { failureKind: "unanswered" });
    await patchRun(t, run._id, { fetchListsState: "done", fetchSettledAsk: 0 });
    await asAdmin(t).mutation(api.setUpFetch.start, { setId: set, listsOnly: true });
    expect(await runOf(t, set)).toMatchObject({ fetchAsks: 1, fetchListsState: "running" });
    expect(await lineOf(t, threw)).toMatchObject({ status: "failed", failureKind: "unanswered" });
  });

  test("listsOnly while the lists call is out is a second ask at once (the tab's askAgain)", async () => {
    const t = convexTest(schema, modules);
    const { set } = await opened(t);
    await asAdmin(t).mutation(api.setUpFetch.start, { setId: set, listsOnly: true });
    const run = await runOf(t, set);
    expect(run.fetchAsks).toBe(1);
    expect(run.fetchAskAgain).toBeUndefined();
  });

  test("a driver whose lease lapsed is replaced: the next generation is scheduled", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await opened(t);
    await patchRun(t, run._id, { fetchDriverLeaseUntil: Date.now() - 1 });
    await asAdmin(t).mutation(api.setUpFetch.start, { setId: set });
    expect((await runOf(t, set)).fetchDriverGen).toBe(2);
    const drives = await scheduledNamed(t, "setUpFetchDriver:drive");
    expect(drives.map((d) => (d.args as { gen: number }).gen).sort()).toEqual([1, 2]);
  });

  test("Retry all marks the retry only when a line failed, and asks the lists again only when they failed", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await opened(t);
    await patchRun(t, run._id, { fetchListsState: "done", fetchSettledAsk: 0 });
    await asAdmin(t).mutation(api.setUpFetch.start, { setId: set, retryFailed: true });
    expect(await runOf(t, set)).toMatchObject({ fetchAsks: 0 });
    expect((await runOf(t, set)).fetchRetrying).toBeUndefined();

    await addLine(t, set, "bad", "failed", { failureKind: "timeout" });
    await asAdmin(t).mutation(api.setUpFetch.start, { setId: set, retryFailed: true });
    expect(await runOf(t, set)).toMatchObject({ fetchRetrying: true, fetchAsks: 0, fetchListsState: "done" });

    await patchRun(t, run._id, { fetchListsState: "failed", fetchRetrying: false });
    await asAdmin(t).mutation(api.setUpFetch.start, { setId: set, retryFailed: true });
    expect(await runOf(t, set)).toMatchObject({ fetchRetrying: true, fetchAsks: 1, fetchListsState: "running" });
  });

  test("the kill switch stamps nothing to run: no driver is scheduled and the fetch state is untouched", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedWorld(t);
    process.env.SET_UP_EXECUTOR_PAUSED = "1";
    await asAdmin(t).mutation(api.setUpFetch.start, { setId: set });
    const run = await runOf(t, set);
    expect(run.fetchDriverGen).toBeUndefined();
    expect(run.fetchAsks).toBeUndefined();
    expect(await scheduledNamed(t, "setUpFetchDriver:drive")).toHaveLength(0);
  });

  test("a second admin's start takes over as the actor", async () => {
    const t = convexTest(schema, modules);
    const { set } = await opened(t);
    await t.withIdentity(OTHER_ADMIN).mutation(api.setUpFetch.start, { setId: set });
    expect((await runOf(t, set)).actorUserId).toBe(OTHER_ADMIN.subject);
  });

  test("a member and a signed-out caller are refused and nothing is written", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedWorld(t);
    await expect(t.withIdentity(MEMBER).mutation(api.setUpFetch.start, { setId: set })).rejects.toThrow(/admin access required/i);
    await expect(t.mutation(api.setUpFetch.start, { setId: set })).rejects.toThrow(/Not authenticated/);
    expect(await t.run(async (ctx) => ctx.db.query("setUpRuns").collect())).toHaveLength(0);
  });

  test("the state reads defaults for a set with no run, and no public return names the actor or a session", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedWorld(t);
    const empty = await asAdmin(t).query(api.setUpFetch.driverState, { setId: set });
    expect(empty).toEqual({ listsState: "running", asks: 0, settledAsk: -1, retrying: false });
    await asAdmin(t).mutation(api.setUpFetch.start, { setId: set });
    const seen = JSON.stringify([
      await asAdmin(t).query(api.setUpFetch.driverState, { setId: set }),
      await asAdmin(t).mutation(api.setUpFetch.start, { setId: set }),
    ]);
    expect(seen).not.toContain(ADMIN.subject);
    expect(seen).not.toContain("actor");
    expect(seen).not.toContain("executorSession");
  });
});

describe("the driver's lease and generation", () => {
  const tick = (t: T, runId: Id<"setUpRuns">, gen: number) =>
    t.mutation(internal.setUpFetchDriver.tick, { runId, gen });

  test("a tick renews the lease and reads the state; the wrong generation, no actor and the kill switch stop it", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await opened(t);
    await patchRun(t, run._id, { fetchDriverLeaseUntil: Date.now() + 1_000 });
    expect(await tick(t, run._id, 1)).toEqual({ ok: true, setId: set, listsState: "running", asks: 0, retrying: false });
    expect((await runOf(t, set)).fetchDriverLeaseUntil!).toBeGreaterThan(Date.now() + FETCH_LEASE_MS - 5_000);
    expect(await tick(t, run._id, 2)).toEqual({ ok: false, reason: "superseded" });
    process.env.SET_UP_EXECUTOR_PAUSED = "1";
    expect(await tick(t, run._id, 1)).toEqual({ ok: false, reason: "paused" });
    delete process.env.SET_UP_EXECUTOR_PAUSED;
    await patchRun(t, run._id, { actorUserId: undefined, actorCleared: true });
    expect(await tick(t, run._id, 1)).toEqual({ ok: false, reason: "noActor" });
  });

  test("a replaced driver cannot settle the lists, finish, reschedule or end the run", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await opened(t);
    const lease = (await runOf(t, set)).fetchDriverLeaseUntil;
    await t.mutation(internal.setUpFetchDriver.listsSettled, { runId: run._id, gen: 9, ask: 0, ok: true });
    expect((await runOf(t, set)).fetchListsState).toBe("running");
    expect(await t.mutation(internal.setUpFetchDriver.finish, { runId: run._id, gen: 9 })).toEqual({ done: true });
    await t.mutation(internal.setUpFetchDriver.reschedule, { runId: run._id, gen: 9, lap: 0 });
    await t.mutation(internal.setUpFetchDriver.end, { runId: run._id, gen: 9, refusedActor: ADMIN.subject });
    const after = await runOf(t, set);
    expect(after.fetchDriverLeaseUntil).toBe(lease);
    expect(after.actorUserId).toBe(ADMIN.subject);
    expect(await scheduledNamed(t, "setUpFetchDriver:drive")).toHaveLength(1);
  });

  test("listsSettled keeps the highest answered ask, and a failed ask leaves it where it was", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await opened(t);
    await t.mutation(internal.setUpFetchDriver.listsSettled, { runId: run._id, gen: 1, ask: 2, ok: true });
    expect(await runOf(t, set)).toMatchObject({ fetchListsState: "done", fetchSettledAsk: 2 });
    await t.mutation(internal.setUpFetchDriver.listsSettled, { runId: run._id, gen: 1, ask: 1, ok: true });
    expect((await runOf(t, set)).fetchSettledAsk).toBe(2);
    await t.mutation(internal.setUpFetchDriver.listsSettled, { runId: run._id, gen: 1, ask: 3, ok: false });
    expect(await runOf(t, set)).toMatchObject({ fetchListsState: "failed", fetchSettledAsk: 2 });
  });

  test("a remembered arrival runs when the lists call settles, done or failed: asked again, lines that threw forgotten", async () => {
    for (const ok of [true, false]) {
      const t = convexTest(schema, modules);
      const { set, run } = await opened(t);
      const threw = await addLine(t, set, "threw", "failed", { failureKind: "unanswered" });
      await asAdmin(t).mutation(api.setUpFetch.start, { setId: set });
      await asAdmin(t).mutation(api.setUpFetch.start, { setId: set });
      expect((await runOf(t, set)).fetchAskAgain).toBe(true);
      await t.mutation(internal.setUpFetchDriver.listsSettled, { runId: run._id, gen: 1, ask: 0, ok });
      const after = await runOf(t, set);
      // Several arrivals made one follow-up: ask number 1, running, remembered flag consumed.
      expect(after).toMatchObject({ fetchAsks: 1, fetchListsState: "running" });
      expect(after.fetchSettledAsk).toBe(ok ? 0 : undefined);
      expect(after.fetchAskAgain).toBeUndefined();
      expect(await lineOf(t, threw)).toMatchObject({ status: "waiting" });
    }
  });

  test("finish clears the lease only when no request is waiting for the driver", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await opened(t);
    const finish = () => t.mutation(internal.setUpFetchDriver.finish, { runId: run._id, gen: 1 });
    expect(await finish()).toEqual({ done: false }); // lists still running
    await patchRun(t, run._id, { fetchListsState: "done", fetchAskAgain: true });
    expect(await finish()).toEqual({ done: false });
    await patchRun(t, run._id, { fetchAskAgain: false, fetchRetrying: true });
    expect(await finish()).toEqual({ done: false });
    await patchRun(t, run._id, { fetchRetrying: false });
    expect(await finish()).toEqual({ done: true });
    expect((await runOf(t, set)).fetchDriverLeaseUntil).toBeUndefined();
    // A start now schedules a new driver, with the next generation.
    await asAdmin(t).mutation(api.setUpFetch.start, { setId: set });
    expect((await runOf(t, set)).fetchDriverGen).toBe(2);
  });

  test("a lap's end schedules lap + 1 under the same generation and renews the lease; the kill switch lets it go", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await opened(t);
    await t.mutation(internal.setUpFetchDriver.reschedule, { runId: run._id, gen: 1, lap: 0 });
    const drives = await scheduledNamed(t, "setUpFetchDriver:drive");
    expect(drives.map((d) => d.args)).toContainEqual({ runId: run._id, gen: 1, lap: 1 });
    process.env.SET_UP_EXECUTOR_PAUSED = "1";
    await t.mutation(internal.setUpFetchDriver.reschedule, { runId: run._id, gen: 1, lap: 1 });
    expect((await scheduledNamed(t, "setUpFetchDriver:drive"))).toHaveLength(2);
    expect((await runOf(t, set)).fetchDriverLeaseUntil).toBeUndefined();
  });

  test("a lap that never reached the fetch is tried again in 30 s, and the third in a row gives up", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await opened(t);
    const waiting = await addLine(t, set, "w", "waiting");
    const ok = await addLine(t, set, "ok", "ok");
    const strand = (stranded: number) =>
      t.mutation(internal.setUpFetchDriver.strand, { runId: run._id, gen: 1, lap: 0, stranded });
    expect(await strand(0)).toEqual({ gaveUp: false });
    const retry = (await scheduledNamed(t, "setUpFetchDriver:drive")).find(
      (d) => (d.args as { stranded?: number }).stranded === 1,
    );
    expect(retry).toBeDefined();
    expect(retry!.scheduledTime - Date.now()).toBeLessThanOrEqual(FETCH_STRANDED_RETRY_MS);
    expect(await strand(1)).toEqual({ gaveUp: false });
    expect(FETCH_STRANDED_LAPS).toBe(3);
    expect(await lineOf(t, waiting)).toMatchObject({ status: "waiting" });
    expect(await strand(2)).toEqual({ gaveUp: true });
    expect(await lineOf(t, waiting)).toMatchObject({ status: "failed", failureKind: "unanswered" });
    expect(await lineOf(t, ok)).toMatchObject({ status: "ok" });
    expect(await runOf(t, set)).toMatchObject({ fetchListsState: "failed" });
    expect((await runOf(t, set)).fetchDriverLeaseUntil).toBeUndefined();
  });

  test("a lap Clerk said wait for is rescheduled at Retry-After or later, uncounted, and never gives up inside the 10-minute budget", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await opened(t);
    const waiting = await addLine(t, set, "w", "waiting");
    const wait = (args: { stranded?: number; waitSince?: number; waits?: number } = {}) =>
      t.mutation(internal.setUpFetchDriver.strand, {
        runId: run._id,
        gen: 1,
        lap: 2,
        stranded: args.stranded ?? 0,
        retryAfterMs: 20_000,
        ...(args.waitSince !== undefined ? { waitSince: args.waitSince, waits: args.waits ?? 0 } : {}),
      });
    const at = Date.now();
    expect(await wait()).toEqual({ gaveUp: false });
    const first = (await scheduledNamed(t, "setUpFetchDriver:drive")).find(
      (d) => (d.args as { waits?: number }).waits === 1,
    )!;
    expect(first.args).toMatchObject({ runId: run._id, gen: 1, lap: 2, waits: 1 });
    expect((first.args as { stranded?: number }).stranded).toBeUndefined();
    expect(first.scheduledTime - at).toBeGreaterThanOrEqual(19_000);
    // The lease outlives the wait, so the run still reads as held by its driver.
    expect((await runOf(t, set)).fetchDriverLeaseUntil! - at).toBeGreaterThan(20_000);

    // Many waits in a row: no lap is counted, no line is failed, no give-up.
    const since = (first.args as { waitSince: number }).waitSince;
    for (let n = 1; n <= 8; n++) expect(await wait({ waitSince: since, waits: n })).toEqual({ gaveUp: false });
    expect(await lineOf(t, waiting)).toMatchObject({ status: "waiting" });
    expect(await runOf(t, set)).toMatchObject({ fetchListsState: "running" });
    expect((await scheduledNamed(t, "setUpFetchDriver:drive")).every((d) => (d.args as { stranded?: number }).stranded === undefined)).toBe(true);
  });

  test("a wait is at least the back-off: with no Retry-After it still waits", async () => {
    const t = convexTest(schema, modules);
    const { run } = await opened(t);
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const at = Date.now();
    await t.mutation(internal.setUpFetchDriver.strand, { runId: run._id, gen: 1, lap: 0, stranded: 0, retryAfterMs: 0 });
    const next = (await scheduledNamed(t, "setUpFetchDriver:drive")).find((d) => (d.args as { waits?: number }).waits === 1)!;
    // First wait: full jitter over 0..5 s; the second over 0..10 s, at half = 2.5 s then 5 s.
    expect(next.scheduledTime - at).toBeGreaterThanOrEqual(2_400);
    expect(next.scheduledTime - at).toBeLessThanOrEqual(2_600);
    vi.restoreAllMocks();
  });

  test("past the 10-minute budget a wait counts as a stranded lap, and the third gives up as it always did", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await opened(t);
    const waiting = await addLine(t, set, "w", "waiting");
    const old = Date.now() - 10 * 60 * 1000 - 1;
    const wait = (stranded: number) =>
      t.mutation(internal.setUpFetchDriver.strand, {
        runId: run._id,
        gen: 1,
        lap: 0,
        stranded,
        retryAfterMs: 1_000,
        waitSince: old,
        waits: 40,
      });
    expect(await wait(0)).toEqual({ gaveUp: false });
    expect((await scheduledNamed(t, "setUpFetchDriver:drive")).map((d) => d.args)).toContainEqual({
      runId: run._id,
      gen: 1,
      lap: 0,
      stranded: 1,
      waitSince: old,
      waits: 41,
    });
    expect(await wait(1)).toEqual({ gaveUp: false });
    expect(await wait(2)).toEqual({ gaveUp: true });
    expect(await lineOf(t, waiting)).toMatchObject({ status: "failed", failureKind: "unanswered" });
  });

  test("a refused actor is cleared; a driver that merely ends keeps it", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await opened(t);
    await t.mutation(internal.setUpFetchDriver.end, { runId: run._id, gen: 1 });
    expect(await runOf(t, set)).toMatchObject({ actorUserId: ADMIN.subject });
    await t.mutation(internal.setUpFetchDriver.end, { runId: run._id, gen: 1, refusedActor: ADMIN.subject });
    const after = await runOf(t, set);
    expect(after.actorUserId).toBeUndefined();
    expect(after.actorCleared).toBe(true);
    expect(after.fetchDriverLeaseUntil).toBeUndefined();
  });

  test("a refusal read for one actor never clears the actor a later start stamped (compare-and-clear)", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await opened(t);
    await patchRun(t, run._id, { actorUserId: "user_2neo940newer" });
    await t.mutation(internal.setUpFetchDriver.end, { runId: run._id, gen: 1, refusedActor: ADMIN.subject });
    const after = await runOf(t, set);
    expect(after.actorUserId).toBe("user_2neo940newer");
    expect(after.actorCleared).toBeUndefined();
    // The lease is still let go.
    expect(after.fetchDriverLeaseUntil).toBeUndefined();
  });

  test("the unanswered mark writes only a waiting line", async () => {
    const t = convexTest(schema, modules);
    const { set } = await opened(t);
    const waiting = await addLine(t, set, "w", "waiting");
    const fetching = await addLine(t, set, "f", "fetching", { attemptStartedAt: Date.now() });
    for (const cacheId of [waiting, fetching]) {
      await t.mutation(internal.setUpFetch.markLineFailed, { cacheId, failureKind: "unanswered" });
    }
    expect(await lineOf(t, waiting)).toMatchObject({ status: "failed", failureKind: "unanswered" });
    expect(await lineOf(t, fetching)).toMatchObject({ status: "fetching" });
  });
});

describe("drive: one lap, as the run's actor", () => {
  const drive = (
    t: T,
    args: { runId: Id<"setUpRuns">; gen: number; lap: number; stranded?: number; waitSince?: number; waits?: number },
  ) =>
    t.action(internal.setUpFetchDriver.drive, args);

  /** A loopback client over the test deployment: the lists declare `declare` lines, a line answers at once. */
  function client(t: T, set: SO, declare: string[]) {
    const calls: string[] = [];
    return {
      calls,
      api: {
        fetchOptions: async () => {
          calls.push("lists");
          for (const key of declare) await addLine(t, set, key, "waiting");
          return null;
        },
        fetchLine: async ({ cacheId }: { cacheId: Id<"marketplaceFetchCache"> }) => {
          calls.push(`line:${(await lineOf(t, cacheId))!.requestKey}`);
          await t.run(async (ctx) => ctx.db.patch(cacheId, { status: "ok", rowCount: 3 }));
          return { status: "ok" as const };
        },
        fetchStatus: async () => {
          const lines = await asAdmin(t).query(api.marketplaceFetchCache.statusForSet, { setId: set });
          return lines;
        },
      },
    };
  }

  test("asks the lists, fetches what they declared and lets go of the run: the whole fetch with no tab", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await opened(t);
    const fake = client(t, set, ["a", "b", "c", "d"]);
    session.client = fake.api;
    await drive(t, { runId: run._id, gen: 1, lap: 0 });
    expect(fake.calls[0]).toBe("lists");
    expect(fake.calls.slice(1).sort()).toEqual(["line:a", "line:b", "line:c", "line:d"]);
    const after = await runOf(t, set);
    expect(after).toMatchObject({ fetchListsState: "done", fetchSettledAsk: 0, fetchAsks: 0 });
    expect(after.fetchDriverLeaseUntil).toBeUndefined();
    expect(after.fetchRetrying).toBeUndefined();
    const lines = await t.run(async (ctx) => ctx.db.query("marketplaceFetchCache").collect());
    expect(lines.every((l) => l.status === "ok")).toBe(true);
  });

  test("an arrival that came in during the lists call is asked once more, after it settles", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await opened(t);
    const fake = client(t, set, ["a"]);
    const first = fake.api.fetchOptions;
    let arrived = false;
    fake.api.fetchOptions = async () => {
      if (!arrived) {
        arrived = true;
        await asAdmin(t).mutation(api.setUpFetch.start, { setId: set });
      }
      return first();
    };
    session.client = fake.api;
    await drive(t, { runId: run._id, gen: 1, lap: 0 });
    expect(fake.calls.filter((c) => c === "lists")).toHaveLength(2);
    expect(await runOf(t, set)).toMatchObject({ fetchAsks: 1, fetchSettledAsk: 1, fetchListsState: "done" });
  });

  test("a driver that was replaced does nothing", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await opened(t);
    const fake = client(t, set, ["a"]);
    session.client = fake.api;
    await drive(t, { runId: run._id, gen: 7, lap: 0 });
    expect(fake.calls).toEqual([]);
    expect(await runOf(t, set)).toMatchObject({ fetchListsState: "running" });
  });

  test("an actor the account check refused ends the driver and clears the actor", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await opened(t);
    session.next = { kind: "answer", result: { kind: "actorRefused", stage: "role", actor: ADMIN.subject } };
    await drive(t, { runId: run._id, gen: 1, lap: 0 });
    const after = await runOf(t, set);
    expect(after.actorUserId).toBeUndefined();
    expect(after.actorCleared).toBe(true);
    expect(after.fetchDriverLeaseUntil).toBeUndefined();
    expect(await scheduledNamed(t, "setUpFetchDriver:drive")).toHaveLength(1);
  });

  describe("a redacted loopback failure is settled by asking Clerk again", () => {
    const REDACTED = "[Request ID: 9f8e7d6c] Server Error";
    const ACTOR_ID = "user_2neo940fetch";
    afterEach(() => {
      vi.unstubAllGlobals();
      delete process.env.CLERK_SECRET_KEY;
      delete process.env.CLERK_FRONTEND_API_URL;
    });

    /** A driver whose lists call throws the redacted text, with Clerk answering the account read as `standing`. */
    async function redacted(standing: () => Response, throws: () => unknown = () => new Error(REDACTED)) {
      const t = convexTest(schema, modules);
      const { set, run } = await opened(t);
      await patchRun(t, run._id, { actorUserId: ACTOR_ID });
      process.env.CLERK_SECRET_KEY = "sk_test_fetch_not_a_secret";
      process.env.CLERK_FRONTEND_API_URL = "https://clerk.neonbinder.test";
      const asked: string[] = [];
      vi.stubGlobal("fetch", async (input: string | URL | Request) => {
        asked.push(String(input));
        return standing();
      });
      const fake = client(t, set, ["a"]);
      fake.api.fetchOptions = async () => {
        throw throws();
      };
      session.client = fake.api;
      await drive(t, { runId: run._id, gen: 1, lap: 0 });
      return { t, set, asked };
    }
    const account = (role: string) => () => new Response(JSON.stringify({ id: ACTOR_ID, public_metadata: { role } }), { status: 200 });

    test("Clerk says the actor is no longer an admin: the driver ends and the actor is cleared", async () => {
      const { t, set, asked } = await redacted(account("user"));
      const after = await runOf(t, set);
      expect(after.actorUserId).toBeUndefined();
      expect(after.actorCleared).toBe(true);
      expect(after.fetchDriverLeaseUntil).toBeUndefined();
      // One account read for the lap, however many calls failed.
      expect(asked).toHaveLength(1);
      expect(asked[0]).toContain(`/v1/users/${ACTOR_ID}`);
    });

    test("Clerk says the actor is still an admin: an ordinary failure, the actor kept", async () => {
      const { t, set } = await redacted(account("admin"));
      const after = await runOf(t, set);
      expect(after.actorUserId).toBe(ACTOR_ID);
      expect(after.actorCleared).toBeFalsy();
    });

    test.each([503, 429])("Clerk answering %s is an ordinary failure, never an escalation", async (status) => {
      const { t, set } = await redacted(() => new Response("{}", { status }));
      const after = await runOf(t, set);
      expect(after.actorUserId).toBe(ACTOR_ID);
      expect(after.actorCleared).toBeFalsy();
    });

    test("the text fast path (a requireAdmin refusal) needs no Clerk read", async () => {
      const { t, set, asked } = await redacted(account("admin"), () => new Error("Failed — Admin access required"));
      expect(asked).toHaveLength(0);
      expect((await runOf(t, set)).actorCleared).toBe(true);
    });
  });

  test("Clerk saying wait is a stranded lap, retried in 30 s; the kill switch mid-flight lets the run go uncounted", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await opened(t);
    session.next = { kind: "answer", result: { kind: "transient", reason: "clerk", stage: "role" } };
    await drive(t, { runId: run._id, gen: 1, lap: 0 });
    const drives = await scheduledNamed(t, "setUpFetchDriver:drive");
    expect(drives.map((d) => d.args)).toContainEqual({ runId: run._id, gen: 1, lap: 0, stranded: 1 });

    session.next = { kind: "answer", result: { kind: "transient", reason: "paused", stage: "paused" } };
    await drive(t, { runId: run._id, gen: 1, lap: 0 });
    expect((await runOf(t, set)).fetchDriverLeaseUntil).toBeUndefined();
    expect(await scheduledNamed(t, "setUpFetchDriver:drive")).toHaveLength(2);
  });

  test("a Clerk wait (429, the sign-in bucket) reschedules the lap at Retry-After or later; no line fails on it alone", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await opened(t);
    const waiting = await addLine(t, set, "w", "waiting");
    session.next = {
      kind: "answer",
      result: { kind: "transient", reason: "clerk", stage: "session_create", retryAfterMs: 30_000 },
    };
    const at = Date.now();
    await drive(t, { runId: run._id, gen: 1, lap: 0 });
    const again = (await scheduledNamed(t, "setUpFetchDriver:drive")).find((d) => (d.args as { waits?: number }).waits === 1)!;
    expect(again.scheduledTime - at).toBeGreaterThanOrEqual(29_000);
    expect(again.args).toMatchObject({ runId: run._id, gen: 1, lap: 0 });
    // A wait's state is two numbers beside the run, the generation and the lap: never an actor, a session or a token.
    expect(Object.keys(again.args as object).sort()).toEqual(["gen", "lap", "runId", "waitSince", "waits"]);
    expect(await lineOf(t, waiting)).toMatchObject({ status: "waiting" });
    // The next lap carries the budget's state; a further wait keeps the first wait's time.
    const { waitSince } = again.args as { waitSince: number };
    await drive(t, { runId: run._id, gen: 1, lap: 0, waitSince, waits: 1 });
    expect((await scheduledNamed(t, "setUpFetchDriver:drive")).map((d) => d.args)).toContainEqual(
      expect.objectContaining({ waitSince, waits: 2 }),
    );
  });

  test("three stranded laps in a row leave the waiting lines as not answered, so the ledger offers Retry all", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await opened(t);
    const waiting = await addLine(t, set, "w", "waiting");
    session.next = { kind: "answer", result: { kind: "transient", reason: "limited", stage: "session_limited" } };
    await drive(t, { runId: run._id, gen: 1, lap: 0, stranded: 2 });
    expect(await lineOf(t, waiting)).toMatchObject({ status: "failed", failureKind: "unanswered" });
    expect(await runOf(t, set)).toMatchObject({ fetchListsState: "failed" });
  });

  test("a lap past its time reschedules lap + 1 and keeps the lease", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await opened(t);
    session.next = { kind: "answer", result: { kind: "ok", value: "lap" } };
    await drive(t, { runId: run._id, gen: 1, lap: 3 });
    const drives = await scheduledNamed(t, "setUpFetchDriver:drive");
    expect(drives.map((d) => d.args)).toContainEqual({ runId: run._id, gen: 1, lap: 4 });
    expect((await runOf(t, set)).fetchDriverLeaseUntil).toBeDefined();
  });
});

describe("what the scheduler carries", () => {
  test("every scheduled function of the fetch carries a run id, a generation and a lap, and nothing else", async () => {
    const t = convexTest(schema, modules);
    await opened(t);
    for (const job of await scheduledNamed(t, "setUpFetchDriver:drive")) {
      expect(Object.keys(job.args as object).sort()).toEqual(["gen", "lap", "runId"]);
    }
  });
});
