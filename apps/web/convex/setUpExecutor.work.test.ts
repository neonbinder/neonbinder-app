/**
 * NEO-940 — `setUpExecutor.work`, the BUILD path: what the action reports for a leaf run, a thrown run,
 * and how it keeps the claim's lease alive (`RENEW_MS`) and stops writing when the lease is lost.
 *
 * The browser engine these cases were ported from is gone. Two of its cases have no server equivalent
 * and were dropped with it: `stop()` (a tab no longer runs the queue) and "stop() lets go of every source
 * subscription" (the server holds no subscription).
 *
 * Seams: the leaf build (`buildChecklistLeaf`) is the web's own module, covered in
 * `lib/setUp/leafBuild.test.ts`, so it is a controllable stub here; Clerk is a stubbed `fetch` (never the
 * network); the two internal mutations the action calls (`renewLease`, `settle`) are observed by wrapping
 * their `_handler` (convex-test builds its own mutation around it).
 */

import { convexTest } from "convex-test";
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { ACTOR_REFUSED_FAILURE, RENEW_MS } from "./lib/setUpRunState";
import * as leafBuild from "./lib/setUp/leafBuild";
import * as executor from "./setUpExecutor";

vi.mock("./lib/setUp/leafBuild", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lib/setUp/leafBuild")>()),
  buildChecklistLeaf: vi.fn(),
  buildParallelLeaf: vi.fn(),
}));
// The mock must be cached before convex-test's loader first imports it (concurrent first-import race).
await import("./lib/setUp/leafBuild");

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin_neo940_work", role: "admin" };
const ACTOR = "user_2neo940work";
const SENTINEL = 1_700_000_000_000;

type T = ReturnType<typeof convexTest>;

/** The real rate-limiter component: opening a Clerk session takes a token of the deployment-wide `clerkSignIn` bucket. */
function newT(): T {
  const t = convexTest(schema, modules);
  rateLimiterTest.register(t, "rateLimiter");
  return t;
}
type JobOutcome = leafBuild.JobOutcome;
const buildMock = vi.mocked(leafBuild.buildChecklistLeaf);

const ADMIN_STANDING = () =>
  new Response(JSON.stringify({ id: ACTOR, banned: false, locked: false, public_metadata: { role: "admin" } }), { status: 200 });

/**
 * A Clerk that says yes: an admin actor, a session, a token. `standing(n)` answers the nth read of the
 * actor's account (the first is the pre-job check; later ones are the re-check after a failure).
 */
function stubClerk(standing: (n: number) => Response = ADMIN_STANDING) {
  let seq = 0;
  let userReads = 0;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (/\/v1\/users\/user_\w+$/.test(url) && method === "GET") {
      return standing(++userReads);
    }
    if (url.endsWith("/v1/sign_in_tokens")) return json(200, { token: `ticket_${++seq}_secret` });
    if (url.endsWith("/v1/dev_browser")) return json(200, { token: "dvb_work" });
    if (url.includes("/v1/client/sign_ins")) return json(200, { response: { created_session_id: "sess_work1" } });
    if (/\/tokens\/convex$/.test(url)) return json(200, { jwt: "jwt.minted" });
    if (/\/v1\/sessions\/sess_\w+$/.test(url) && method === "GET") {
      return json(200, { id: "sess_work1", user_id: ACTOR, status: "active" });
    }
    if (/\/revoke$/.test(url)) return json(200, { id: "sess_work1", status: "revoked" });
    throw new Error(`unexpected Clerk call ${method} ${url}`);
  });
}

/** One set with a Base leaf, started by `go` and claimed by the pump: a `building` job at attempt 1. */
async function claimedBase(t: T) {
  const ids = await t.run(async (ctx) => {
    const row = (level: "sport" | "year" | "setName" | "variantType", value: string, parentId?: Id<"selectorOptions">) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        ...(parentId ? { parentId } : {}),
        platformData: {},
        children: [],
        lastUpdated: SENTINEL,
        ...(level === "setName" ? { subtreeCardCount: 0 } : {}),
      });
    const sport = await row("sport", "Baseball");
    const year = await row("year", "2024", sport);
    const set = await row("setName", "Chrome", year);
    const base = await row("variantType", "Base", set);
    await ctx.db.patch(set, { children: [base] });
    return { set, base };
  });
  await t.withIdentity(ADMIN).mutation(api.setUp.go, { setId: ids.set });
  const run = (await t.run(async (ctx) => ctx.db.query("setUpRuns").first()))!;
  // A Clerk-shaped actor, so the stubbed Clerk (not the test identity) is what decides.
  await t.run(async (ctx) => ctx.db.patch(run._id, { actorUserId: ACTOR }));
  await t.mutation(internal.setUpExecutor.pump, { runId: run._id });
  // The pump scheduled this job's `work`, and the fake clock would run it when a test moves time:
  // each test calls `work` itself, once.
  await t.run(async (ctx) => {
    for (const fn of await ctx.db.system.query("_scheduled_functions").collect()) {
      if (fn.state.kind === "pending") await ctx.scheduler.cancel(fn._id);
    }
  });
  const job = (await t.run(async (ctx) => ctx.db.query("setUpJobs").first()))!;
  expect(job).toMatchObject({ status: "building", attempts: 1 });
  return { jobId: job._id, runId: run._id };
}

const jobDoc = (t: T, id: Id<"setUpJobs">) => t.run(async (ctx) => ctx.db.get(id));
const work = (t: T, jobId: Id<"setUpJobs">, attempt = 1) => t.action(internal.setUpExecutor.work, { jobId, attempt });

/** Lets the in-process action make progress without advancing the fake timers. */
async function until(condition: () => boolean) {
  for (let i = 0; i < 2_000 && !condition(); i++) await new Promise((r) => setImmediate(r));
  expect(condition()).toBe(true);
}

/**
 * A leaf build that runs `script` as its body. The script runs INSIDE the action (convex-test keeps its
 * context on the async chain, which a fake timer fired from the test body would not carry), so it is
 * where the test moves the clock. `observed` collects what the script saw, asserted after the action.
 */
function scriptedBuild(script: (abandoned: () => boolean, observed: Record<string, unknown>) => Promise<JobOutcome>) {
  const observed: Record<string, unknown> = {};
  buildMock.mockImplementation(async (_deps, _leafId, options) =>
    script(options?.abandoned ?? (() => false), observed),
  );
  return observed;
}
const tick = () => vi.advanceTimersByTimeAsync(RENEW_MS);

let renewArgs: Array<{ jobId: string; attempt: number }>;
let settleArgs: Array<{ jobId: string; attempt: number; outcome: unknown }>;
let renewSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  process.env.CLERK_SECRET_KEY = "sk_test_work_build_not_a_secret";
  process.env.CLERK_FRONTEND_API_URL = "https://clerk.neonbinder.test";
  process.env.CONVEX_CLOUD_URL = "https://example.convex.cloud";
  stubClerk();
  buildMock.mockReset();
  renewArgs = [];
  settleArgs = [];
  const renew = executor.renewLease as unknown as { _handler: (ctx: unknown, args: never) => Promise<unknown> };
  const settle = executor.settle as unknown as { _handler: (ctx: unknown, args: never) => Promise<unknown> };
  const realRenew = renew._handler;
  const realSettle = settle._handler;
  renewSpy = vi.spyOn(renew, "_handler").mockImplementation(async (ctx, args) => {
    renewArgs.push(args as never);
    return realRenew(ctx, args);
  }) as never;
  vi.spyOn(settle, "_handler").mockImplementation(async (ctx, args) => {
    settleArgs.push(args as never);
    return realSettle(ctx, args);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.CLERK_SECRET_KEY;
  delete process.env.CLERK_FRONTEND_API_URL;
  delete process.env.CONVEX_CLOUD_URL;
});

describe("work: the outcome of a leaf run", () => {
  test("a run that builds is reported built with the claim's attempt", async () => {
    const t = newT();
    const { jobId } = await claimedBase(t);
    buildMock.mockResolvedValue({ kind: "built" });
    await work(t, jobId);
    expect(settleArgs).toEqual([{ jobId, attempt: 1, outcome: { kind: "built" } }]);
    expect(await jobDoc(t, jobId)).toMatchObject({ status: "built" });
  });

  test("a built run's note goes to the job with the settle (NEO-1107)", async () => {
    const t = newT();
    const { jobId } = await claimedBase(t);
    const note = { check: "1 marketplace card couldn't be placed: #1 Al Ash.", leftOff: "Left off." };
    buildMock.mockResolvedValue({ kind: "built", note });
    await work(t, jobId);
    expect(settleArgs).toEqual([{ jobId, attempt: 1, outcome: { kind: "built", note } }]);
    expect(await jobDoc(t, jobId)).toMatchObject({ status: "built", note });
  });

  test("a run that throws is reported failed with production's `Error: <message>` line", async () => {
    const t = newT();
    const { jobId } = await claimedBase(t);
    buildMock.mockRejectedValue(new Error("kaput"));
    await work(t, jobId);
    expect(settleArgs).toEqual([{ jobId, attempt: 1, outcome: { kind: "failed", failure: "Error: kaput" } }]);
    expect(await jobDoc(t, jobId)).toMatchObject({ status: "failed", failure: "Error: kaput" });
  });
});

describe("work: Convex's redacted server error is tried twice more (NEO-1013)", () => {
  const REDACTED = "[Request ID: 9f8e7d6c] Server Error";
  const SENTENCE = "NeonBinder's server hit an error on this row three times. Give it another try.";

  test.each([
    REDACTED,
    `Error: ${REDACTED}`,
    `Commit failed: ${REDACTED}`,
    `Failed — ${REDACTED}`,
    `Error: Commit failed: ${REDACTED}\n  Called by client`,
  ])("is the redacted error and nothing else: %j", (text) => {
    expect(executor.redactedServerErrorId(text)).toBe("9f8e7d6c");
  });

  test.each([
    "kaput",
    "This row stopped three times before it finished. Press Retry.",
    `BuySportsCards answered: ${REDACTED}`,
    `${REDACTED} while saving the card`,
    `${REDACTED}\nUncaught Error: something NB wrote`,
    "[Request ID: 9f8e7d6c] Something else",
  ])("is a failure in its own words: %j", (text) => {
    expect(executor.redactedServerErrorId(text)).toBeNull();
  });

  test("laps 1 and 2 queue the row again and log the request id; the third fails it with the sentence", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const t = newT();
    const { jobId } = await claimedBase(t);
    for (const lap of [1, 2]) {
      // A requeue never carries a build's sentences over to the next try.
      await t.run(async (ctx) => ctx.db.patch(jobId, { note: { check: "1 to check." } }));
      await t.mutation(internal.setUpExecutor.settle, {
        jobId,
        attempt: lap,
        outcome: { kind: "serverError", requestId: `req-${lap}` },
      });
      expect((await jobDoc(t, jobId))!.note).toBeUndefined();
      expect(await jobDoc(t, jobId)).toMatchObject({ status: "queued", strandedLaps: lap });
      expect((await jobDoc(t, jobId))!.failure).toBeUndefined();
      await t.run(async (ctx) =>
        ctx.db.patch(jobId, { status: "building", attempts: lap + 1, leaseExpiresAt: Date.now() + 60_000 }),
      );
    }
    await t.mutation(internal.setUpExecutor.settle, {
      jobId,
      attempt: 3,
      outcome: { kind: "serverError", requestId: "req-3" },
    });
    expect(await jobDoc(t, jobId)).toMatchObject({ status: "failed", failure: SENTENCE });
    expect(warn.mock.calls.map((c) => String(c[0]))).toContain(
      JSON.stringify({ msg: "set_up_server_error", requestId: "req-3", jobId, lap: 3 }),
    );
  });

  test("a sentence NB wrote fails the row at once", async () => {
    stubClerk();
    const t = newT();
    const { jobId } = await claimedBase(t);
    buildMock.mockResolvedValue({ kind: "failed", failure: "Commit failed: That card number is taken." });
    await work(t, jobId);
    expect(await jobDoc(t, jobId)).toMatchObject({
      status: "failed",
      failure: "Commit failed: That card number is taken.",
    });
  });
});

describe("work: a failure the actor's refusal may have caused (the text can be redacted)", () => {
  /** What a production deployment's thrown plain `Error` reads like by the time it reaches the worker. */
  const REDACTED = "[Request ID: 9f8e7d6c] Server Error";
  const demoted = () =>
    new Response(JSON.stringify({ id: ACTOR, banned: false, locked: false, public_metadata: { role: "user" } }), { status: 200 });
  const refusedThen = (after: () => Response) => (n: number) => (n === 1 ? ADMIN_STANDING() : after());
  const actorOf = (t: T, runId: Id<"setUpRuns">) => t.run(async (ctx) => ctx.db.get(runId));

  test.each([
    ["a thrown redacted error", () => buildMock.mockRejectedValue(new Error(REDACTED))],
    ["a returned redacted failure", () => buildMock.mockResolvedValue({ kind: "failed", failure: `Failed — ${REDACTED}` })],
  ])("%s, with Clerk now saying the actor is not an admin: the actor's refusal, the actor cleared", async (_name, arrange) => {
    stubClerk(refusedThen(demoted));
    const t = newT();
    const { jobId, runId } = await claimedBase(t);
    arrange();
    await work(t, jobId);
    expect(settleArgs).toEqual([{ jobId, attempt: 1, outcome: { kind: "actorRefused", observedActor: ACTOR } }]);
    expect(await jobDoc(t, jobId)).toMatchObject({ status: "failed", failure: ACTOR_REFUSED_FAILURE });
    const run = (await actorOf(t, runId))!;
    expect(run.actorUserId).toBeUndefined();
    expect(run.actorCleared).toBe(true);
  });

  test("a missing account is a refusal too", async () => {
    stubClerk(refusedThen(() => new Response("{}", { status: 404 })));
    const t = newT();
    const { jobId } = await claimedBase(t);
    buildMock.mockRejectedValue(new Error(REDACTED));
    await work(t, jobId);
    expect(await jobDoc(t, jobId)).toMatchObject({ status: "failed", failure: ACTOR_REFUSED_FAILURE });
  });

  /** NEO-1013: a redacted server error that is not the actor's refusal is a lap, not the row's end. */
  const anotherLap = { status: "queued", strandedLaps: 1 };
  const serverError = { kind: "serverError", requestId: "9f8e7d6c" };

  test("Clerk saying the actor is still an admin: the row is tried again, the actor kept", async () => {
    stubClerk();
    const t = newT();
    const { jobId, runId } = await claimedBase(t);
    buildMock.mockRejectedValue(new Error(REDACTED));
    await work(t, jobId);
    expect(settleArgs).toEqual([{ jobId, attempt: 1, outcome: serverError }]);
    expect(await jobDoc(t, jobId)).toMatchObject(anotherLap);
    expect((await actorOf(t, runId))!.actorUserId).toBe(ACTOR);
  });

  test.each([
    ["a 5xx", 503],
    ["a 429", 429],
    ["a 408", 408],
  ])("Clerk answering %s after the failure is another try, never an escalation", async (_name, status) => {
    stubClerk(refusedThen(() => new Response("{}", { status })));
    const t = newT();
    const { jobId, runId } = await claimedBase(t);
    buildMock.mockRejectedValue(new Error(REDACTED));
    await work(t, jobId);
    expect(await jobDoc(t, jobId)).toMatchObject(anotherLap);
    expect((await actorOf(t, runId))!.actorUserId).toBe(ACTOR);
  });

  test("a Clerk that cannot answer leaves a trace: a fixed stage and the status, nothing else", async () => {
    stubClerk(refusedThen(() => new Response("{}", { status: 503 })));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const t = newT();
      const { jobId } = await claimedBase(t);
      buildMock.mockRejectedValue(new Error(REDACTED));
      await work(t, jobId);
      const lines = warn.mock.calls.map((c) => String(c[0]));
      expect(lines).toContain(JSON.stringify({ msg: "set_up_executor", stage: "role_lookup", status: 503 }));
      for (const line of lines) expect(line).not.toContain(ACTOR);
    } finally {
      warn.mockRestore();
    }
  });

  test("Clerk unreachable after the failure is another try", async () => {
    stubClerk(
      refusedThen(() => {
        throw new Error("network down");
      }),
    );
    const t = newT();
    const { jobId } = await claimedBase(t);
    buildMock.mockRejectedValue(new Error(REDACTED));
    await work(t, jobId);
    expect(await jobDoc(t, jobId)).toMatchObject(anotherLap);
  });

  test("the text fast path needs no Clerk read: a requireAdmin refusal behind NB's prefix settles at once", async () => {
    stubClerk();
    const t = newT();
    const { jobId } = await claimedBase(t);
    buildMock.mockResolvedValue({ kind: "failed", failure: "Commit failed: Admin access required" });
    await work(t, jobId);
    expect(settleArgs).toEqual([{ jobId, attempt: 1, outcome: { kind: "actorRefused", observedActor: ACTOR } }]);
    expect(await jobDoc(t, jobId)).toMatchObject({ status: "failed", failure: ACTOR_REFUSED_FAILURE });
  });

  test("a build that is not a failure asks Clerk nothing more", async () => {
    let reads = 0;
    stubClerk((n) => {
      reads = n;
      return ADMIN_STANDING();
    });
    const t = newT();
    const { jobId } = await claimedBase(t);
    buildMock.mockResolvedValue({ kind: "built" });
    await work(t, jobId);
    expect(reads).toBe(1);
  });
});

describe("work: the lease heartbeat", () => {
  test("a running job renews its lease every RENEW_MS with the claim's attempt, and stops when it ends", async () => {
    const t = newT();
    const { jobId } = await claimedBase(t);
    const seen = scriptedBuild(async (_abandoned, observed) => {
      await vi.advanceTimersByTimeAsync(RENEW_MS - 1);
      observed.beforeFirst = renewArgs.length;
      await tick();
      await until(() => renewArgs.length === 1);
      await tick();
      await until(() => renewArgs.length === 2);
      return { kind: "built" };
    });
    await work(t, jobId);
    expect(seen.beforeFirst).toBe(0);
    expect(renewArgs).toEqual([
      { jobId, attempt: 1 },
      { jobId, attempt: 1 },
    ]);
    expect(settleArgs).toHaveLength(1);
    // The heartbeat ended with the job.
    await vi.advanceTimersByTimeAsync(RENEW_MS * 3);
    expect(renewArgs).toHaveLength(2);
  });

  test("a renew the server refuses abandons the run and the job is never settled", async () => {
    const t = newT();
    const { jobId } = await claimedBase(t);
    const seen = scriptedBuild(async (abandoned, observed) => {
      observed.before = abandoned();
      // Another claim took the job: this attempt is stale.
      await t.run(async (ctx) => ctx.db.patch(jobId, { attempts: 2 }));
      await tick();
      await until(() => renewArgs.length === 1);
      await until(abandoned);
      observed.after = abandoned();
      await tick();
      await tick();
      return { kind: "built" };
    });
    await work(t, jobId);
    expect(seen).toEqual({ before: false, after: true });
    expect(settleArgs).toEqual([]);
    // The lost heartbeat did not keep beating.
    expect(renewArgs).toHaveLength(1);
    expect(await jobDoc(t, jobId)).toMatchObject({ status: "building", attempts: 2 });
  });

  test("a renew that throws is a missed beat: the run keeps beating and still settles", async () => {
    const t = newT();
    const { jobId } = await claimedBase(t);
    renewSpy.mockImplementationOnce(async (_ctx: unknown, args: never) => {
      renewArgs.push(args);
      throw new Error("offline");
    });
    const seen = scriptedBuild(async (abandoned, observed) => {
      await tick();
      await until(() => renewArgs.length === 1);
      observed.afterMiss = abandoned();
      await tick();
      await until(() => renewArgs.length === 2);
      observed.afterNext = abandoned();
      return { kind: "built" };
    });
    await work(t, jobId);
    expect(seen).toEqual({ afterMiss: false, afterNext: false });
    expect(settleArgs).toEqual([{ jobId, attempt: 1, outcome: { kind: "built" } }]);
    expect(await jobDoc(t, jobId)).toMatchObject({ status: "built" });
  });
});
