/**
 * NEO-942 (P3-B) — Match Cards over the MCP: `matchCards.questions`, `matchCards.confirm` and the commit
 * tail `setUpExecutor.confirmTail`.
 *
 * Seams: Clerk is a stubbed `fetch` (never the network); the loopback client the tail acts through is a fake
 * that calls the same public functions as the admin identity through convex-test; the commit itself
 * (`commitConfirmedCards`, covered in `lib/setUp/leafBuild.test.ts`) is recorded, so what the tail would
 * commit is asserted as data.
 */

import { convexTest } from "convex-test";
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { ACTOR_REFUSED_FAILURE } from "./lib/setUpRunState";
import * as leafBuild from "./lib/setUp/leafBuild";
import { CONFIRM_LEASE_MS } from "./matchCards";
import {
  BATCH_GONE,
  BUILDS_PAUSED,
  CONFIRM_ACTION_LIMIT_MS,
  CONFIRM_TAIL_MARGIN_MS,
  CONFIRMING,
  FETCHED_BY_ANOTHER_ADMIN,
  NOT_PARKED,
  STALE_ATTEMPT,
  STALE_BATCH,
  WRONG_SET,
  type ServerAction,
} from "./lib/matchCards/serverMatch";

const holder = vi.hoisted(() => ({
  make: null as null | ((jwt: string) => unknown),
}));

vi.mock("./lib/setUp/leafBuild", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lib/setUp/leafBuild")>()),
  commitConfirmedCards: vi.fn(),
}));
vi.mock("./lib/executorClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lib/executorClient")>()),
  makeExecutorClient: (jwt: string) => holder.make!(jwt),
}));
await import("./lib/setUp/leafBuild");
await import("./lib/executorClient");

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ACTOR = "user_2neo942actor";
const OTHER = "user_2neo942other";
const ADMIN = { subject: ACTOR, role: "admin" };
const OTHER_ADMIN = { subject: OTHER, role: "admin" };
const MEMBER = { subject: "user_2neo942member", role: "user" };
const BATCH = "batch_neo942";
const SENTINEL = 1_700_000_000_000;
/** Marketplace ids planted on the cards: none may appear in anything the MCP returns or schedules. */
const BSC_REF = "bsc-ref-LEAK-SENTINEL-1";
const BSC_SET = "bsc-set-LEAK-SENTINEL";
const SL_REF = "#Z7 Leak Sentinel Player";
const SL_SET = "sl-set-LEAK-SENTINEL";

type T = ReturnType<typeof convexTest>;
const commitMock = vi.mocked(leafBuild.commitConfirmedCards);

function newT(): T {
  const t = convexTest(schema, modules);
  rateLimiterTest.register(t, "rateLimiter");
  return t;
}

function stubClerk(role: "admin" | "user" = "admin") {
  let seq = 0;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (/\/v1\/users\/user_\w+$/.test(url) && method === "GET") {
      return json(200, { id: ACTOR, banned: false, locked: false, public_metadata: { role } });
    }
    if (url.endsWith("/v1/sign_in_tokens")) return json(200, { token: `ticket_${++seq}_secret` });
    if (url.endsWith("/v1/dev_browser")) return json(200, { token: "dvb_tail" });
    if (url.includes("/v1/client/sign_ins")) return json(200, { response: { created_session_id: "sess_tail1" } });
    if (/\/tokens\/convex$/.test(url)) return json(200, { jwt: "jwt.minted" });
    if (/\/v1\/sessions\/sess_\w+$/.test(url) && method === "GET") {
      return json(200, { id: "sess_tail1", user_id: ACTOR, status: "active" });
    }
    if (/\/revoke$/.test(url)) return json(200, { id: "sess_tail1", status: "revoked" });
    throw new Error(`unexpected Clerk call ${method} ${url}`);
  });
}

type World = { set: Id<"selectorOptions">; leaf: Id<"selectorOptions">; run: Id<"setUpRuns">; job: Id<"setUpJobs"> };

/** A set with a Base leaf, a run started by ACTOR, a parked job at attempt 2, and ACTOR's candidate batch. */
async function parkedWorld(t: T, opts: { batch?: boolean; status?: "parked" | "queued" } = {}): Promise<World> {
  return t.run(async (ctx) => {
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
    const leaf = await row("variantType", "Base", set);
    await ctx.db.patch(set, { children: [leaf] });
    const run = await ctx.db.insert("setUpRuns", {
      setId: set,
      startedByUserId: ACTOR,
      actorUserId: ACTOR,
      startedAt: SENTINEL,
      lastActivityAt: Date.now(),
    });
    const job = await ctx.db.insert("setUpJobs", {
      runId: run,
      setId: set,
      leafId: leaf,
      kind: "checklist",
      status: opts.status ?? "parked",
      attempts: 2,
      candidateBatchId: BATCH,
      sources: ["bsc", "sportlots"],
      updatedAt: Date.now(),
    });
    if (opts.batch !== false) {
      const base = {
        selectorOptionId: leaf,
        batchId: BATCH,
        createdByUserId: ACTOR,
        status: "ready" as const,
        lastUpdated: Date.now(),
      };
      await ctx.db.insert("checklistCandidates", {
        ...base,
        cardNumber: "1",
        cardName: "Barry Bonds",
        players: ["Barry Bonds"],
        platformData: { bsc: { ref: BSC_REF, setId: BSC_SET } },
        bucket: "bscOnly",
        stem: "1",
      });
      await ctx.db.insert("checklistCandidates", {
        ...base,
        cardNumber: "Z7",
        cardName: "Wade Boggs",
        players: ["Wade Boggs"],
        platformData: { sportlots: { ref: SL_REF, setId: SL_SET } },
        bucket: "slOnly",
        stem: "Z7",
      });
      await ctx.db.insert("checklistCandidates", {
        ...base,
        cardNumber: "12",
        cardName: "Mike Piazza",
        players: ["Mike Piazza"],
        platformData: { bsc: { ref: "bsc-12", setId: BSC_SET }, sportlots: { ref: "#12 Mike Piazza", setId: SL_SET } },
        bucket: "matched",
        confidence: 1,
        pairedBy: "number",
        stem: "12",
      });
    }
    return { set, leaf, run, job };
  });
}

const asActor = (t: T) => t.withIdentity(ADMIN);

async function questions(t: T, w: World, extra: Record<string, unknown> = {}) {
  const out = await asActor(t).action(api.matchCards.questions, { setId: w.set, jobId: w.job, ...extra });
  if (!out.ok) throw new Error(`refused: ${out.reason}`);
  return out;
}

const scheduledTails = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter((f) => f.name.includes("matchCards") || f.name.includes("confirmTail")),
  );

beforeEach(() => {
  process.env.CLERK_SECRET_KEY = "sk_test_match_cards_not_a_secret";
  process.env.CLERK_FRONTEND_API_URL = "https://clerk.neonbinder.test";
  process.env.CONVEX_CLOUD_URL = "https://example.convex.cloud";
  stubClerk();
  commitMock.mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  holder.make = null;
  delete process.env.CLERK_SECRET_KEY;
  delete process.env.CLERK_FRONTEND_API_URL;
  delete process.env.CONVEX_CLOUD_URL;
  delete process.env.SET_UP_EXECUTOR_PAUSED;
});

describe("matchCards.questions", () => {
  test("lists the columns and the pairs that need someone, with handles, and no marketplace id", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    const out = await questions(t, w);
    expect(out).toMatchObject({ attempt: 2, batchId: BATCH, sources: ["bsc", "sportlots"], offset: 0, nextOffset: null });
    expect(out.counts).toMatchObject({ unmatchedBsc: 1, unmatchedSl: 1 });
    expect(out.items.filter((i) => i.kind === "unmatched").map((i) => i.number).sort()).toEqual(["1", "Z7"]);
    // The clean number-paired card needs nobody and is not listed.
    expect(out.items.map((i) => i.number)).not.toContain("12");
    const text = JSON.stringify(out);
    for (const secret of [BSC_REF, BSC_SET, SL_REF, SL_SET, "bsc-12", "#12 Mike", "Leak Sentinel"]) {
      expect(text).not.toContain(secret);
    }
    expect(out.items.every((i) => /^h_[0-9a-f]{12}$/.test(i.handle))).toBe(true);
  });

  test("pages by offset and limit", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    const first = await questions(t, w, { limit: 1 });
    expect(first.items).toHaveLength(1);
    expect(first.nextOffset).toBe(1);
    const second = await questions(t, w, { offset: first.nextOffset!, limit: 5 });
    expect(second.items).toHaveLength(1);
    expect(second.nextOffset).toBeNull();
    expect(second.items[0].handle).not.toBe(first.items[0].handle);
  });

  test("handles are stable between calls", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    const a = await questions(t, w);
    const b = await questions(t, w);
    expect(b.items.map((i) => i.handle)).toEqual(a.items.map((i) => i.handle));
  });

  test("refuses, as data, a row that is not parked, another set's row, another admin and a vanished batch", async () => {
    const t = newT();
    const queued = await parkedWorld(t, { status: "queued" });
    expect(await asActor(t).action(api.matchCards.questions, { setId: queued.set, jobId: queued.job })).toEqual({
      ok: false,
      reason: NOT_PARKED,
    });
    const w = await parkedWorld(t);
    expect(await asActor(t).action(api.matchCards.questions, { setId: queued.set, jobId: w.job })).toEqual({
      ok: false,
      reason: WRONG_SET,
    });
    expect(await t.withIdentity(OTHER_ADMIN).action(api.matchCards.questions, { setId: w.set, jobId: w.job })).toEqual({
      ok: false,
      reason: FETCHED_BY_ANOTHER_ADMIN,
    });
    const gone = await parkedWorld(t, { batch: false });
    expect(await asActor(t).action(api.matchCards.questions, { setId: gone.set, jobId: gone.job })).toEqual({
      ok: false,
      reason: BATCH_GONE,
    });
  });
});

describe("matchCards.confirm: the gate", () => {
  const KEEP_ALL: ServerAction[] = [{ type: "KEEP_ALL", side: "bsc" }];

  test("a stale attempt, a stale batch and a wrong set are refused and schedule nothing", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    const other = await parkedWorld(t);
    const base = { setId: w.set, jobId: w.job, attempt: 2, batchId: BATCH, actions: KEEP_ALL };
    expect(await asActor(t).action(api.matchCards.confirm, { ...base, attempt: 1 })).toEqual({ ok: false, reason: STALE_ATTEMPT });
    expect(await asActor(t).action(api.matchCards.confirm, { ...base, batchId: "older" })).toEqual({ ok: false, reason: STALE_BATCH });
    expect(await asActor(t).action(api.matchCards.confirm, { ...base, setId: other.set })).toEqual({ ok: false, reason: WRONG_SET });
    expect(await t.withIdentity(OTHER_ADMIN).action(api.matchCards.confirm, base)).toEqual({
      ok: false,
      reason: FETCHED_BY_ANOTHER_ADMIN,
    });
    // The owner is checked before the attempt and the batch: another admin learns nothing about the row.
    expect(await t.withIdentity(OTHER_ADMIN).action(api.matchCards.confirm, { ...base, attempt: 1 })).toEqual({
      ok: false,
      reason: FETCHED_BY_ANOTHER_ADMIN,
    });
    expect(await t.withIdentity(OTHER_ADMIN).action(api.matchCards.confirm, { ...base, batchId: "older" })).toEqual({
      ok: false,
      reason: FETCHED_BY_ANOTHER_ADMIN,
    });
    expect(await scheduledTails(t)).toHaveLength(0);
  });

  test("an unknown handle refuses the whole list, with its place, and schedules nothing", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    const out = await asActor(t).action(api.matchCards.confirm, {
      setId: w.set,
      jobId: w.job,
      attempt: 2,
      batchId: BATCH,
      actions: [KEEP_ALL[0], { type: "KEEP", side: "bsc", card: "h_000000000000" }],
    });
    expect(out).toMatchObject({ ok: false, at: 1 });
    expect(await scheduledTails(t)).toHaveLength(0);
  });

  test("an action the dialog leaves unchanged is refused", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    const out = await asActor(t).action(api.matchCards.confirm, {
      setId: w.set,
      jobId: w.job,
      attempt: 2,
      batchId: BATCH,
      actions: [KEEP_ALL[0], KEEP_ALL[0]],
    });
    expect(out).toMatchObject({ ok: false, at: 1 });
  });

  test("more than 500 actions, or one over 256 KB, is refused before anything is read", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    const base = { setId: w.set, jobId: w.job, attempt: 2, batchId: BATCH };
    const many = await asActor(t).action(api.matchCards.confirm, {
      ...base,
      actions: Array.from({ length: 501 }, () => KEEP_ALL[0]),
    });
    expect(many).toMatchObject({ ok: false, reason: expect.stringMatching(/At most 500/) });
  });

  test("an action outside the allowlist is refused by the validator", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    for (const action of [{ type: "SET_TAGS", tags: [] }, { type: "ABSORB" }, { type: "CHOOSE_NAME", index: 0, side: "bsc" }]) {
      await expect(
        asActor(t).action(api.matchCards.confirm, {
          setId: w.set,
          jobId: w.job,
          attempt: 2,
          batchId: BATCH,
          actions: [action as never],
        }),
      ).rejects.toThrow();
    }
  });

  test("a signed-out caller and a member are refused", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    const args = { setId: w.set, jobId: w.job, attempt: 2, batchId: BATCH, actions: [] };
    await expect(t.action(api.matchCards.confirm, args)).rejects.toThrow(/Not authenticated/);
    await expect(t.withIdentity(MEMBER).action(api.matchCards.confirm, args)).rejects.toThrow(/Admin access required/);
    await expect(t.action(api.matchCards.questions, { setId: w.set, jobId: w.job })).rejects.toThrow(/Not authenticated/);
    await expect(t.withIdentity(MEMBER).action(api.matchCards.questions, { setId: w.set, jobId: w.job })).rejects.toThrow(
      /Admin access required/,
    );
    expect(await scheduledTails(t)).toHaveLength(0);
  });
});

describe("matchCards.confirm: a preview writes nothing, a confirm schedules the tail", () => {
  holdScheduledFunctions();
  test("dryRun answers with the summary and touches nothing", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    const q = await questions(t, w);
    const bsc = q.items.find((i) => i.column === "bsc")!;
    const before = await t.run(async (ctx) => ({
      jobs: await ctx.db.query("setUpJobs").collect(),
      candidates: await ctx.db.query("checklistCandidates").collect(),
      cards: await ctx.db.query("cardChecklist").collect(),
    }));
    const out = await asActor(t).action(api.matchCards.confirm, {
      setId: w.set,
      jobId: w.job,
      attempt: q.attempt,
      batchId: q.batchId,
      actions: [{ type: "KEEP", side: "bsc", card: bsc.handle }],
      dryRun: true,
    });
    expect(out).toMatchObject({ ok: true, dryRun: true, scheduled: false });
    if (!out.ok) throw new Error("unreachable");
    // The pair and the kept BSC card are saved; the SportLots-only card is not.
    expect(out.summary).toMatchObject({ matched: 1, kept: 1, saved: 2, dropped: 1 });
    expect(out.summary.droppedCards).toEqual([{ from: "column", number: "Z7", name: "Wade Boggs" }]);
    expect(JSON.stringify(out)).not.toMatch(/LEAK-SENTINEL/);
    expect(await scheduledTails(t)).toHaveLength(0);
    const after = await t.run(async (ctx) => ({
      jobs: await ctx.db.query("setUpJobs").collect(),
      candidates: await ctx.db.query("checklistCandidates").collect(),
      cards: await ctx.db.query("cardChecklist").collect(),
    }));
    expect(after).toEqual(before);
  });

  test("a real confirm schedules the tail with exactly {jobId, attempt, batchId, lease, actions}: no user, session or token", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    const q = await questions(t, w);
    const actions: ServerAction[] = [{ type: "KEEP_ALL", side: "bsc" }];
    const out = await asActor(t).action(api.matchCards.confirm, {
      setId: w.set,
      jobId: w.job,
      attempt: q.attempt,
      batchId: q.batchId,
      actions,
    });
    expect(out).toMatchObject({ ok: true, dryRun: false, scheduled: true });
    const scheduled = await scheduledTails(t);
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0].name).toBe("setUpExecutor:confirmTail");
    const job = await t.run(async (ctx) => ctx.db.get(w.job));
    // The lease is a number on the row, and the tail is handed that same number.
    expect(typeof job!.confirmingUntil).toBe("number");
    expect(scheduled[0].args).toEqual([{ jobId: w.job, attempt: 2, batchId: BATCH, lease: job!.confirmingUntil, actions }]);
    expect(JSON.stringify(scheduled[0].args)).not.toMatch(/user_|sess_|jwt|token|LEAK-SENTINEL/i);
    // The row is still parked (the tail settles it) and the batch intact.
    expect(job).toMatchObject({ status: "parked", attempts: 2 });
  });
});

/**
 * A scheduled tail must not run behind a test that is reading the row (it would settle it, or reach Clerk
 * after the stub is gone): the scheduler's timers are fake, so what a call schedules stays listed and inert.
 */
function holdScheduledFunctions() {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
}

describe("matchCards.confirm: one tail per row (the lease)", () => {
  holdScheduledFunctions();
  const confirmArgs = (w: World, over: Record<string, unknown> = {}) => ({
    setId: w.set,
    jobId: w.job,
    attempt: 2,
    batchId: BATCH,
    actions: [{ type: "KEEP_ALL", side: "bsc" }] as ServerAction[],
    ...over,
  });

  test("two confirms back to back schedule exactly one tail; the second is told to poll", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    const first = await asActor(t).action(api.matchCards.confirm, confirmArgs(w));
    const second = await asActor(t).action(api.matchCards.confirm, confirmArgs(w));
    expect(first).toMatchObject({ ok: true, scheduled: true });
    expect(second).toEqual({ ok: false, reason: CONFIRMING });
    expect(CONFIRMING).toMatch(/set_setup/);
    expect(await scheduledTails(t)).toHaveLength(1);
  });

  test("two concurrent confirms also give one tail", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    const both = await Promise.all([
      asActor(t).action(api.matchCards.confirm, confirmArgs(w)),
      asActor(t).action(api.matchCards.confirm, confirmArgs(w)),
    ]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(await scheduledTails(t)).toHaveLength(1);
  });

  test("a preview is still answered while a confirm is running, and takes no lease", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    await asActor(t).action(api.matchCards.confirm, confirmArgs(w));
    const preview = await asActor(t).action(api.matchCards.confirm, confirmArgs(w, { dryRun: true }));
    expect(preview).toMatchObject({ ok: true, dryRun: true, scheduled: false });
    expect(await scheduledTails(t)).toHaveLength(1);
  });

  test("a lease whose tail died expires: the row is confirmable again, with a new lease", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    await asActor(t).action(api.matchCards.confirm, confirmArgs(w));
    const stamped = (await t.run(async (ctx) => ctx.db.get(w.job)))!.confirmingUntil!;
    // Still live just before it ends, gone at its end.
    vi.setSystemTime(stamped - 1_000);
    expect(await asActor(t).action(api.matchCards.confirm, confirmArgs(w))).toEqual({ ok: false, reason: CONFIRMING });
    vi.setSystemTime(stamped + 1);
    expect(await asActor(t).action(api.matchCards.confirm, confirmArgs(w))).toMatchObject({ ok: true, scheduled: true });
    const renewed = (await t.run(async (ctx) => ctx.db.get(w.job)))!.confirmingUntil!;
    expect(renewed).toBe(stamped + 1 + CONFIRM_LEASE_MS);
    expect(await scheduledTails(t)).toHaveLength(2);
  });

  test("the lease's last millisecond: a lease ending exactly now is over (the refusal is `confirmingUntil > now`, strictly)", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    await asActor(t).action(api.matchCards.confirm, confirmArgs(w));
    const stamped = (await t.run(async (ctx) => ctx.db.get(w.job)))!.confirmingUntil!;
    // One millisecond before the end it is still live; at `now === confirmingUntil` it is not.
    vi.setSystemTime(stamped - 1);
    expect(await asActor(t).action(api.matchCards.confirm, confirmArgs(w))).toEqual({ ok: false, reason: CONFIRMING });
    vi.setSystemTime(stamped);
    expect(await asActor(t).action(api.matchCards.confirm, confirmArgs(w))).toMatchObject({ ok: true, scheduled: true });
    expect((await t.run(async (ctx) => ctx.db.get(w.job)))!.confirmingUntil).toBe(stamped + CONFIRM_LEASE_MS);
  });

  test("the kill switch refuses a confirm with a sentence, schedules nothing and takes no lease; a preview still answers", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    process.env.SET_UP_EXECUTOR_PAUSED = "1";
    expect(await asActor(t).action(api.matchCards.confirm, confirmArgs(w))).toEqual({ ok: false, reason: BUILDS_PAUSED });
    expect(await asActor(t).action(api.matchCards.confirm, confirmArgs(w, { dryRun: true }))).toMatchObject({ ok: true, dryRun: true });
    expect(await scheduledTails(t)).toHaveLength(0);
    expect((await t.run(async (ctx) => ctx.db.get(w.job)))!.confirmingUntil).toBeUndefined();
  });

  test("set_setup's status shows the parked row as confirming while the lease is live, and not once it has lapsed", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    const open = async () => {
      const status = await asActor(t).query(api.setUpStatus.forSet, { setId: w.set });
      return status!.jobs.open.find((j) => j.jobId === w.job)!;
    };
    expect(await open()).not.toHaveProperty("confirming");
    await asActor(t).action(api.matchCards.confirm, confirmArgs(w));
    expect(await open()).toMatchObject({ status: "parked", confirming: true });
    await t.run(async (ctx) => ctx.db.patch(w.job, { confirmingUntil: 1 }));
    expect(await open()).not.toHaveProperty("confirming");
  });
});

describe("the browser's Match Cards Confirm takes the same lease", () => {
  holdScheduledFunctions();
  const confirmArgs = (w: World, over: Record<string, unknown> = {}) => ({
    setId: w.set,
    jobId: w.job,
    attempt: 2,
    batchId: BATCH,
    actions: [{ type: "KEEP_ALL", side: "bsc" }] as ServerAction[],
    ...over,
  });
  const claim = (t: T, w: World, over: Record<string, unknown> = {}) =>
    asActor(t).mutation(api.matchCards.claimBrowserConfirm, { jobId: w.job, attempt: 2, batchId: BATCH, ...over });

  test("the browser's claim is refused while an agent's confirm holds the row, and takes nothing", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    await asActor(t).action(api.matchCards.confirm, confirmArgs(w));
    const held = (await t.run(async (ctx) => ctx.db.get(w.job)))!.confirmingUntil;
    expect(await claim(t, w)).toEqual({ ok: false, reason: "confirming" });
    expect((await t.run(async (ctx) => ctx.db.get(w.job)))!.confirmingUntil).toBe(held);
    expect(await scheduledTails(t)).toHaveLength(1);
  });

  test("an agent's confirm is refused while the browser holds the row; the browser's claim schedules no tail", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    const taken = await claim(t, w);
    if (!taken.ok) throw new Error("claim refused");
    expect((await t.run(async (ctx) => ctx.db.get(w.job)))!.confirmingUntil).toBe(taken.lease);
    expect(await scheduledTails(t)).toHaveLength(0);
    expect(await asActor(t).action(api.matchCards.confirm, confirmArgs(w))).toEqual({ ok: false, reason: CONFIRMING });
    expect(await scheduledTails(t)).toHaveLength(0);
    // A second browser claim finds the lease too (and says it is a browser's).
    expect(await claim(t, w)).toEqual({ ok: false, reason: "confirmingBrowser" });
  });

  test("after the browser lets go, an agent's confirm goes through; a newer lease is never released by an older one", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    const taken = await claim(t, w);
    if (!taken.ok) throw new Error("claim refused");
    // A release for some other lease value leaves the row's lease alone.
    await asActor(t).mutation(api.matchCards.releaseBrowserConfirm, { jobId: w.job, lease: taken.lease + 1 });
    expect((await t.run(async (ctx) => ctx.db.get(w.job)))!.confirmingUntil).toBe(taken.lease);
    await asActor(t).mutation(api.matchCards.releaseBrowserConfirm, { jobId: w.job, lease: taken.lease });
    expect((await t.run(async (ctx) => ctx.db.get(w.job)))!.confirmingUntil).toBeUndefined();
    expect(await asActor(t).action(api.matchCards.confirm, confirmArgs(w))).toMatchObject({ ok: true, scheduled: true });
  });

  test.each([
    ["a stale attempt", { attempt: 1 }, "staleAttempt"],
    ["a stale batch", { batchId: "older" }, "staleBatch"],
  ])("%s is refused and takes no lease", async (_name, over, reason) => {
    const t = newT();
    const w = await parkedWorld(t);
    expect(await claim(t, w, over)).toEqual({ ok: false, reason });
    expect((await t.run(async (ctx) => ctx.db.get(w.job)))!.confirmingUntil).toBeUndefined();
  });

  test("a row that is not parked is refused", async () => {
    const t = newT();
    const w = await parkedWorld(t, { status: "queued" });
    expect(await claim(t, w)).toEqual({ ok: false, reason: "notParked" });
  });

  test("a lease whose holder died expires: the browser can claim again", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    const taken = await claim(t, w);
    if (!taken.ok) throw new Error("claim refused");
    vi.setSystemTime(taken.lease);
    expect(await claim(t, w)).toMatchObject({ ok: true });
  });

  test("the lease records who holds it: a literal, `browser` for the browser's claim and `tail` for an agent's confirm", async () => {
    const t = newT();
    const browser = await parkedWorld(t);
    await claim(t, browser);
    expect((await t.run(async (ctx) => ctx.db.get(browser.job)))!.confirmingBy).toBe("browser");
    const agent = await parkedWorld(t);
    await asActor(t).action(api.matchCards.confirm, confirmArgs(agent));
    expect((await t.run(async (ctx) => ctx.db.get(agent.job)))!.confirmingBy).toBe("tail");
    // The browser's refusal tells whose lease it ran into, so the Build step never says "an agent" for its own tab.
    expect(await claim(t, agent)).toEqual({ ok: false, reason: "confirming" });
    expect(await claim(t, browser)).toEqual({ ok: false, reason: "confirmingBrowser" });
  });

  describe("another admin's calls", () => {
    const asOther = (t: T) => t.withIdentity(OTHER_ADMIN);

    test("claim is refused and takes no lease; the owner's claim after it still goes through", async () => {
      const t = newT();
      const w = await parkedWorld(t);
      expect(
        await asOther(t).mutation(api.matchCards.claimBrowserConfirm, { jobId: w.job, attempt: 2, batchId: BATCH }),
      ).toEqual({ ok: false, reason: "anotherAdmin" });
      expect((await t.run(async (ctx) => ctx.db.get(w.job)))!.confirmingUntil).toBeUndefined();
      expect(await claim(t, w)).toMatchObject({ ok: true });
    });

    test("renew and release change nothing on a lease that is not theirs", async () => {
      const t = newT();
      const w = await parkedWorld(t);
      const taken = await claim(t, w);
      if (!taken.ok) throw new Error("claim refused");
      vi.setSystemTime(Date.now() + 1_000);
      expect(await asOther(t).mutation(api.matchCards.renewBrowserConfirm, { jobId: w.job, lease: taken.lease })).toEqual({
        ok: false,
        reason: "anotherAdmin",
      });
      await asOther(t).mutation(api.matchCards.releaseBrowserConfirm, { jobId: w.job, lease: taken.lease });
      expect(await t.run(async (ctx) => ctx.db.get(w.job))).toMatchObject({ confirmingUntil: taken.lease, confirmingBy: "browser" });
    });
  });

  describe("a run with no actor (tombstoned after a refused actor)", () => {
    const asOther = (t: T) => t.withIdentity(OTHER_ADMIN);
    const tombstone = (t: T, w: World) =>
      t.run(async (ctx) => ctx.db.patch(w.run, { actorUserId: undefined, actorCleared: true }));

    test("any admin's claim, renew and release go through, as the browser's Confirm did before the actor check", async () => {
      const t = newT();
      const w = await parkedWorld(t);
      await tombstone(t, w);
      const taken = await asOther(t).mutation(api.matchCards.claimBrowserConfirm, { jobId: w.job, attempt: 2, batchId: BATCH });
      if (!taken.ok) throw new Error(`claim refused: ${taken.reason}`);
      expect(await t.run(async (ctx) => ctx.db.get(w.job))).toMatchObject({ confirmingUntil: taken.lease, confirmingBy: "browser" });
      vi.setSystemTime(Date.now() + 1_000);
      const renewed = await asOther(t).mutation(api.matchCards.renewBrowserConfirm, { jobId: w.job, lease: taken.lease });
      expect(renewed).toMatchObject({ ok: true });
      if (!renewed.ok) throw new Error("renew refused");
      await asOther(t).mutation(api.matchCards.releaseBrowserConfirm, { jobId: w.job, lease: renewed.lease });
      expect((await t.run(async (ctx) => ctx.db.get(w.job)))!.confirmingUntil).toBeUndefined();
    });

    test("the MCP's gate is unchanged: a run with no actor still refuses every admin's questions", async () => {
      const t = newT();
      const w = await parkedWorld(t);
      await tombstone(t, w);
      for (const identity of [ADMIN, OTHER_ADMIN]) {
        expect(await t.withIdentity(identity).action(api.matchCards.questions, { setId: w.set, jobId: w.job })).toEqual({
          ok: false,
          reason: FETCHED_BY_ANOTHER_ADMIN,
        });
      }
    });
  });

  describe("the web row says whose hold it is without saying who", () => {
    const rowFor = async (t: T, w: World, as: typeof ADMIN) =>
      (await t.withIdentity(as).query(api.setUp.jobs, { setId: w.set })).find((j) => j.jobId === w.job)!;

    test("heldByYou is on a browser hold for the run's admin only; an agent's hold and a lapsed lease never carry it", async () => {
      const t = newT();
      const w = await parkedWorld(t);
      await claim(t, w);
      expect(await rowFor(t, w, ADMIN)).toMatchObject({ confirming: "browser", heldByYou: true });
      const other = await rowFor(t, w, OTHER_ADMIN);
      expect(other).toMatchObject({ confirming: "browser" });
      expect(other).not.toHaveProperty("heldByYou");
      // No identity travels with it.
      expect(JSON.stringify(other)).not.toContain(ACTOR);
      await t.run(async (ctx) => ctx.db.patch(w.job, { confirmingBy: "tail" }));
      expect(await rowFor(t, w, ADMIN)).not.toHaveProperty("heldByYou");
      await t.run(async (ctx) => ctx.db.patch(w.job, { confirmingBy: "browser", confirmingUntil: 1 }));
      expect(await rowFor(t, w, ADMIN)).not.toHaveProperty("heldByYou");
    });

    test("a run with no actor has no admin whose hold it is", async () => {
      const t = newT();
      const w = await parkedWorld(t);
      await t.run(async (ctx) => ctx.db.patch(w.run, { actorUserId: undefined, actorCleared: true }));
      await t.withIdentity(OTHER_ADMIN).mutation(api.matchCards.claimBrowserConfirm, { jobId: w.job, attempt: 2, batchId: BATCH });
      expect(await rowFor(t, w, OTHER_ADMIN)).toMatchObject({ confirming: "browser" });
      expect(await rowFor(t, w, OTHER_ADMIN)).not.toHaveProperty("heldByYou");
    });
  });

  describe("renew", () => {
    const renew = (t: T, w: World, lease: number) => asActor(t).mutation(api.matchCards.renewBrowserConfirm, { jobId: w.job, lease });

    test("pushes the expiry out by the lease length and answers the new lease to hold", async () => {
      const t = newT();
      const w = await parkedWorld(t);
      const taken = await claim(t, w);
      if (!taken.ok) throw new Error("claim refused");
      vi.setSystemTime(Date.now() + 5 * 60 * 1000);
      const renewed = await renew(t, w, taken.lease);
      expect(renewed).toEqual({ ok: true, lease: Date.now() + CONFIRM_LEASE_MS });
      expect(await t.run(async (ctx) => ctx.db.get(w.job))).toMatchObject({
        confirmingUntil: Date.now() + CONFIRM_LEASE_MS,
        confirmingBy: "browser",
      });
      // The old value is no longer the row's: renewing with it is refused.
      expect(await renew(t, w, taken.lease)).toEqual({ ok: false, reason: "lost" });
    });

    test("is refused once the lease has changed: lapsed and taken by an agent, lapsed alone, released, or not a browser's", async () => {
      const t = newT();
      const w = await parkedWorld(t);
      const taken = await claim(t, w);
      if (!taken.ok) throw new Error("claim refused");
      // The lease lapses; an agent's confirm takes the row.
      vi.setSystemTime(taken.lease);
      await asActor(t).action(api.matchCards.confirm, confirmArgs(w));
      const agentLease = (await t.run(async (ctx) => ctx.db.get(w.job)))!.confirmingUntil;
      expect(await renew(t, w, taken.lease)).toEqual({ ok: false, reason: "lost" });
      // Even handed the agent's own value, a tail's lease is not the browser's to extend.
      expect(await renew(t, w, agentLease!)).toEqual({ ok: false, reason: "lost" });
      expect((await t.run(async (ctx) => ctx.db.get(w.job)))!.confirmingUntil).toBe(agentLease);

      // A lease that ran out with nobody else on the row is gone too: nothing more is written on it.
      const lapsed = await parkedWorld(t);
      const own = await claim(t, lapsed);
      if (!own.ok) throw new Error("claim refused");
      vi.setSystemTime(own.lease);
      expect(await renew(t, lapsed, own.lease)).toEqual({ ok: false, reason: "lost" });

      // A released lease, and a row that moved on, are refused as well.
      const released = await parkedWorld(t);
      const mine = await claim(t, released);
      if (!mine.ok) throw new Error("claim refused");
      await asActor(t).mutation(api.matchCards.releaseBrowserConfirm, { jobId: released.job, lease: mine.lease });
      expect(await renew(t, released, mine.lease)).toEqual({ ok: false, reason: "lost" });
      const moved = await parkedWorld(t);
      const held = await claim(t, moved);
      if (!held.ok) throw new Error("claim refused");
      await t.run(async (ctx) => ctx.db.patch(moved.job, { status: "failed" }));
      expect(await renew(t, moved, held.lease)).toEqual({ ok: false, reason: "lost" });
    });

    test("the browser's release never frees a tail's lease, even given its value", async () => {
      const t = newT();
      const w = await parkedWorld(t);
      await asActor(t).action(api.matchCards.confirm, confirmArgs(w));
      const lease = (await t.run(async (ctx) => ctx.db.get(w.job)))!.confirmingUntil!;
      await asActor(t).mutation(api.matchCards.releaseBrowserConfirm, { jobId: w.job, lease });
      expect((await t.run(async (ctx) => ctx.db.get(w.job)))!.confirmingUntil).toBe(lease);
    });
  });

  describe("the browser's report is bound to its lease (setUp.report)", () => {
    const report = (t: T, w: World, over: Record<string, unknown>) =>
      asActor(t).mutation(api.setUp.report, { jobId: w.job, attempt: 2, outcome: { kind: "built" }, ...over } as never);

    test("a late report after the lease lapsed and an agent took the row neither settles it nor clears the agent's lease", async () => {
      const t = newT();
      const w = await parkedWorld(t);
      const taken = await claim(t, w);
      if (!taken.ok) throw new Error("claim refused");
      vi.setSystemTime(taken.lease);
      await asActor(t).action(api.matchCards.confirm, confirmArgs(w));
      const agentLease = (await t.run(async (ctx) => ctx.db.get(w.job)))!.confirmingUntil;
      expect(await report(t, w, { lease: taken.lease })).toEqual({ ok: false, reason: "stale" });
      expect(await report(t, w, { lease: taken.lease, outcome: { kind: "failed", failure: "x" } })).toEqual({
        ok: false,
        reason: "stale",
      });
      expect(await t.run(async (ctx) => ctx.db.get(w.job))).toMatchObject({
        status: "parked",
        confirmingUntil: agentLease,
        confirmingBy: "tail",
      });
    });

    test("a report that carries the row's own lease settles it and clears the lease and who held it", async () => {
      const t = newT();
      const w = await parkedWorld(t);
      const taken = await claim(t, w);
      if (!taken.ok) throw new Error("claim refused");
      expect(await report(t, w, { lease: taken.lease })).toEqual({ ok: true });
      const job = await t.run(async (ctx) => ctx.db.get(w.job));
      expect(job).toMatchObject({ status: "built" });
      expect(job!.confirmingUntil).toBeUndefined();
      expect(job!.confirmingBy).toBeUndefined();
    });

    test("a lease on a row nobody holds is refused; a report with no lease behaves as before", async () => {
      const t = newT();
      const w = await parkedWorld(t);
      expect(await report(t, w, { lease: 12345 })).toEqual({ ok: false, reason: "stale" });
      expect(await report(t, w, {})).toEqual({ ok: true });
    });

    test("a stale attempt is refused", async () => {
      const t = newT();
      const w = await parkedWorld(t);
      expect(await report(t, w, { attempt: 1 })).toEqual({ ok: false, reason: "stale" });
    });

    test("a report bound to neither a lease nor a batch is refused while a lease is live, and lands once it has lapsed", async () => {
      const t = newT();
      const w = await parkedWorld(t);
      // An agent's confirm holds the row (its tail's report carries a batch; this one carries nothing).
      await asActor(t).action(api.matchCards.confirm, confirmArgs(w));
      const held = (await t.run(async (ctx) => ctx.db.get(w.job)))!;
      expect(held.confirmingBy).toBe("tail");
      expect(await report(t, w, {})).toEqual({ ok: false, reason: "stale" });
      expect(await report(t, w, { outcome: { kind: "failed", failure: "x" } })).toEqual({ ok: false, reason: "stale" });
      // Refused before any patch: the row and the tail's lease are exactly as they were.
      expect(await t.run(async (ctx) => ctx.db.get(w.job))).toEqual(held);
      // The browser's own lease holds against it too.
      const mine = await parkedWorld(t);
      const taken = await claim(t, mine);
      if (!taken.ok) throw new Error("claim refused");
      expect(await report(t, mine, {})).toEqual({ ok: false, reason: "stale" });
      expect(await t.run(async (ctx) => ctx.db.get(mine.job))).toMatchObject({ confirmingUntil: taken.lease, confirmingBy: "browser" });
      // Once the lease has lapsed the report lands as it always did.
      vi.setSystemTime(held.confirmingUntil! + 1);
      expect(await report(t, w, {})).toEqual({ ok: true });
      expect(await t.run(async (ctx) => ctx.db.get(w.job))).toMatchObject({ status: "built" });
    });

    test("another admin's report is refused while a lease is live, even handed the row's own lease, and changes nothing", async () => {
      const t = newT();
      const w = await parkedWorld(t);
      const taken = await claim(t, w);
      if (!taken.ok) throw new Error("claim refused");
      const held = (await t.run(async (ctx) => ctx.db.get(w.job)))!;
      const asOther = (over: Record<string, unknown>) =>
        t.withIdentity(OTHER_ADMIN).mutation(api.setUp.report, {
          jobId: w.job,
          attempt: 2,
          outcome: { kind: "built" },
          ...over,
        } as never);
      expect(await asOther({ lease: taken.lease })).toEqual({ ok: false, reason: "stale" });
      expect(await asOther({ lease: taken.lease, outcome: { kind: "failed", failure: "x" } })).toEqual({
        ok: false,
        reason: "stale",
      });
      expect(await asOther({})).toEqual({ ok: false, reason: "stale" });
      expect(await t.run(async (ctx) => ctx.db.get(w.job))).toEqual(held);
      // The row's own admin, with the same lease, still settles it.
      expect(await report(t, w, { lease: taken.lease })).toEqual({ ok: true });
    });

    test("another admin's report is unchanged once the lease has lapsed, and a run with no actor lets any admin in", async () => {
      const t = newT();
      const w = await parkedWorld(t);
      const taken = await claim(t, w);
      if (!taken.ok) throw new Error("claim refused");
      // Lapsed: the holder gate has nothing to protect, so the report lands as it always did.
      vi.setSystemTime(taken.lease + 1);
      expect(
        await t.withIdentity(OTHER_ADMIN).mutation(api.setUp.report, { jobId: w.job, attempt: 2, outcome: { kind: "built" } }),
      ).toEqual({ ok: true });

      // A run with no actor: any admin may hold and settle the row.
      const free = await parkedWorld(t);
      await t.run(async (ctx) => ctx.db.patch(free.run, { actorUserId: undefined, actorCleared: true }));
      const mine = await t
        .withIdentity(OTHER_ADMIN)
        .mutation(api.matchCards.claimBrowserConfirm, { jobId: free.job, attempt: 2, batchId: BATCH });
      if (!mine.ok) throw new Error("claim refused");
      expect(
        await t
          .withIdentity(OTHER_ADMIN)
          .mutation(api.setUp.report, { jobId: free.job, attempt: 2, outcome: { kind: "built" }, lease: mine.lease }),
      ).toEqual({ ok: true });
    });

    test("the tail's report (bound to its batch) and the browser's (bound to its lease) are not affected", async () => {
      const t = newT();
      const w = await parkedWorld(t);
      const taken = await claim(t, w);
      if (!taken.ok) throw new Error("claim refused");
      expect(await report(t, w, { lease: taken.lease })).toEqual({ ok: true });
      const tail = await parkedWorld(t);
      await asActor(t).action(api.matchCards.confirm, confirmArgs(tail));
      expect(
        await t.mutation(internal.setUpExecutor.settle, {
          jobId: tail.job,
          attempt: 2,
          batchId: BATCH,
          outcome: { kind: "built" },
        }),
      ).toEqual({ ok: true });
    });
  });

  test("the web row (setUp.jobs) says a parked row is confirming while a lease is live, and not once it has lapsed", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    const row = async () => (await asActor(t).query(api.setUp.jobs, { setId: w.set })).find((j) => j.jobId === w.job)!;
    expect(await row()).not.toHaveProperty("confirming");
    await claim(t, w);
    // The admin's own browser holds it: the row says so (and never "an agent").
    expect(await row()).toMatchObject({ status: "parked", confirming: "browser" });
    // An agent's tail holds it.
    await t.run(async (ctx) => ctx.db.patch(w.job, { confirmingBy: "tail" }));
    expect(await row()).toMatchObject({ status: "parked", confirming: "agent" });
    await t.run(async (ctx) => ctx.db.patch(w.job, { confirmingUntil: 1 }));
    expect(await row()).not.toHaveProperty("confirming");
    // A lease on a row that is not parked is not shown.
    await t.run(async (ctx) => ctx.db.patch(w.job, { status: "failed", confirmingUntil: Date.now() + 60_000 }));
    expect(await row()).not.toHaveProperty("confirming");
  });
});

describe("setUpExecutor.settle bound to a batch", () => {
  holdScheduledFunctions();
  const settle = (t: T, w: World, over: Record<string, unknown>) =>
    t.mutation(internal.setUpExecutor.settle, { jobId: w.job, attempt: 2, outcome: { kind: "built" }, ...over } as never);

  test("a stale tail cannot settle a parked row that was re-parked on a fresh batch (same attempt)", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    // A re-park on a fresh batch keeps the attempt.
    await t.run(async (ctx) => ctx.db.patch(w.job, { candidateBatchId: "batch_fresh" }));
    expect(await settle(t, w, { batchId: BATCH })).toEqual({ ok: false, reason: "stale" });
    expect(await t.run(async (ctx) => ctx.db.get(w.job))).toMatchObject({ status: "parked", candidateBatchId: "batch_fresh" });
    // A failure from the stale tail is refused the same way.
    expect(await settle(t, w, { batchId: BATCH, outcome: { kind: "failed", failure: "x" } })).toEqual({ ok: false, reason: "stale" });
    expect(await t.run(async (ctx) => ctx.db.get(w.job))).toMatchObject({ status: "parked" });
  });

  test("the batch the row sits on settles it, and clears the lease with the rest", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    await t.run(async (ctx) => ctx.db.patch(w.job, { confirmingUntil: Date.now() + 1_000 }));
    expect(await settle(t, w, { batchId: BATCH })).toEqual({ ok: true });
    const job = await t.run(async (ctx) => ctx.db.get(w.job));
    expect(job).toMatchObject({ status: "built" });
    expect(job!.confirmingUntil).toBeUndefined();
  });

  test("a settle with no batch (a build worker's) is unbound, as before", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    expect(await settle(t, w, {})).toEqual({ ok: true });
  });
});

describe("setUpExecutor.confirmTail", () => {
  /** The loopback client as the admin: the same public functions, through convex-test. */
  function actAsAdmin(t: T) {
    const as = t.withIdentity(ADMIN);
    holder.make = () => ({
      readyCandidates: (args: never) => as.query(api.checklistCandidates.getReadyCandidates, args),
      applyPairs: (args: never) => as.action(api.publishedChecklistPairs.applyPublishedChecklistPairs, args),
      commitCards: vi.fn(),
      discardCandidates: vi.fn(),
    });
  }
  const LEASE = Date.now() + CONFIRM_LEASE_MS;
  /** Runs the tail holding the row's lease (stamped here, as `claimConfirm` does) unless `lease` says otherwise. */
  const tail = async (t: T, w: World, over: Record<string, unknown> = {}) => {
    if (!("lease" in over)) await t.run(async (ctx) => ctx.db.patch(w.job, { confirmingUntil: LEASE }));
    return t.action(internal.setUpExecutor.confirmTail, {
      jobId: w.job,
      attempt: 2,
      batchId: BATCH,
      lease: LEASE,
      actions: [{ type: "KEEP_ALL", side: "bsc" }],
      ...over,
    } as never);
  };
  const leaseOf = async (t: T, w: World) => (await t.run(async (ctx) => ctx.db.get(w.job)))!.confirmingUntil;

  test("replays the actions as the actor, commits what the dialog's Confirm would, and settles the row built", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    actAsAdmin(t);
    commitMock.mockResolvedValue({ kind: "built" });
    await tail(t, w);
    expect(commitMock).toHaveBeenCalledTimes(1);
    const [, leafId, result] = commitMock.mock.calls[0];
    expect(leafId).toBe(w.leaf);
    // The pair, plus the kept BSC card; the SportLots-only card is not in it.
    const numbers = (result.cards as Array<{ cardNumber: string }>).map((c) => c.cardNumber).sort();
    expect(numbers).toEqual(["1", "12"]);
    expect(await t.run(async (ctx) => ctx.db.get(w.job))).toMatchObject({ status: "built" });
  });

  test("the tail's commit presents the lease it holds, so the commit's own writes compare it", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    actAsAdmin(t);
    const commitCards = vi.fn(async () => ({}));
    const base = holder.make!;
    holder.make = (jwt) => ({ ...(base(jwt) as object), commitCards });
    commitMock.mockImplementation(async (deps, leafId) => {
      await deps.commit({ selectorOptionId: leafId, sportId: leafId, cards: [] } as never);
      return { kind: "built" };
    });
    await tail(t, w);
    expect(commitCards).toHaveBeenCalledTimes(1);
    expect(commitCards).toHaveBeenCalledWith(expect.objectContaining({ confirmLease: { jobId: w.job, lease: LEASE } }));
  });

  test("the tail's payload equals the preview's summary of the same actions", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    const q = await questions(t, w);
    const actions: ServerAction[] = [{ type: "KEEP_ALL", side: "sl" }];
    const preview = await asActor(t).action(api.matchCards.confirm, {
      setId: w.set,
      jobId: w.job,
      attempt: q.attempt,
      batchId: q.batchId,
      actions,
      dryRun: true,
    });
    actAsAdmin(t);
    commitMock.mockResolvedValue({ kind: "built" });
    await tail(t, w, { actions });
    if (!preview.ok) throw new Error("preview refused");
    expect((commitMock.mock.calls[0][2].cards as unknown[]).length).toBe(preview.summary.saved);
  });

  test("a failed commit settles the row failed with production's `Error:` line", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    actAsAdmin(t);
    commitMock.mockRejectedValue(new Error("kaput"));
    await tail(t, w);
    expect(await t.run(async (ctx) => ctx.db.get(w.job))).toMatchObject({ status: "failed", failure: "Error: kaput" });
  });

  test("an admin demoted since is refused at the account check: the row settles with the fixed sentence and nothing commits", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    stubClerk("user");
    actAsAdmin(t);
    await tail(t, w);
    expect(commitMock).not.toHaveBeenCalled();
    const job = await t.run(async (ctx) => ctx.db.get(w.job));
    expect(job).toMatchObject({ status: "failed", failure: ACTOR_REFUSED_FAILURE });
    const run = await t.run(async (ctx) => ctx.db.get(w.run));
    expect(run).toMatchObject({ actorCleared: true });
  });

  test.each([
    ["a stale attempt", { attempt: 1 }],
    ["a stale batch", { batchId: "older" }],
  ])("%s leaves the row parked and commits nothing", async (_name, over) => {
    const t = newT();
    const w = await parkedWorld(t);
    actAsAdmin(t);
    await tail(t, w, over);
    expect(commitMock).not.toHaveBeenCalled();
    expect(await t.run(async (ctx) => ctx.db.get(w.job))).toMatchObject({ status: "parked" });
  });

  test("a row that is no longer parked is left alone", async () => {
    const t = newT();
    const w = await parkedWorld(t, { status: "queued" });
    actAsAdmin(t);
    await tail(t, w);
    expect(commitMock).not.toHaveBeenCalled();
    expect(await t.run(async (ctx) => ctx.db.get(w.job))).toMatchObject({ status: "queued" });
  });

  test("a batch that vanished since leaves the row parked and commits nothing", async () => {
    const t = newT();
    const w = await parkedWorld(t, { batch: false });
    actAsAdmin(t);
    await tail(t, w);
    expect(commitMock).not.toHaveBeenCalled();
    expect(await t.run(async (ctx) => ctx.db.get(w.job))).toMatchObject({ status: "parked" });
  });

  test("an action that no longer applies commits nothing and leaves the row parked", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    actAsAdmin(t);
    await tail(t, w, { actions: [{ type: "KEEP", side: "bsc", card: "h_000000000000" }] });
    expect(commitMock).not.toHaveBeenCalled();
    expect(await t.run(async (ctx) => ctx.db.get(w.job))).toMatchObject({ status: "parked" });
  });

  test("Clerk saying wait (the account read fails) leaves the row parked, uncounted", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    actAsAdmin(t);
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 503 }));
    await tail(t, w);
    expect(commitMock).not.toHaveBeenCalled();
    expect(await t.run(async (ctx) => ctx.db.get(w.job))).toMatchObject({ status: "parked", attempts: 2 });
  });

  test("a tail that does not hold the row's lease commits nothing and leaves another's lease alone", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    actAsAdmin(t);
    // No lease on the row at all, then a different one: neither is this tail's.
    await tail(t, w, { lease: LEASE });
    expect(commitMock).not.toHaveBeenCalled();
    await t.run(async (ctx) => ctx.db.patch(w.job, { confirmingUntil: LEASE + 5 }));
    await tail(t, w, { lease: LEASE });
    expect(commitMock).not.toHaveBeenCalled();
    expect(await leaseOf(t, w)).toBe(LEASE + 5);
  });

  test("a tail the scheduler starts late (less than an action's limit plus a minute of lease left) commits nothing and lets go; one on time commits", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const t = newT();
      const late = await parkedWorld(t);
      actAsAdmin(t);
      commitMock.mockResolvedValue({ kind: "built" });
      // One millisecond short of an action's limit plus its margin left: it could outlive its lease while a
      // re-confirm takes a new one, so it commits nothing, the row stays parked and the lease is let go.
      vi.setSystemTime(LEASE - CONFIRM_ACTION_LIMIT_MS - CONFIRM_TAIL_MARGIN_MS + 1);
      await tail(t, late);
      expect(commitMock).not.toHaveBeenCalled();
      expect(await t.run(async (ctx) => ctx.db.get(late.job))).toMatchObject({ status: "parked" });
      expect(await leaseOf(t, late)).toBeUndefined();

      // Exactly the limit plus the margin left is enough: the tail commits and settles the row.
      const onTime = await parkedWorld(t);
      vi.setSystemTime(LEASE - CONFIRM_ACTION_LIMIT_MS - CONFIRM_TAIL_MARGIN_MS);
      await tail(t, onTime);
      expect(commitMock).toHaveBeenCalledTimes(1);
      expect(await t.run(async (ctx) => ctx.db.get(onTime.job))).toMatchObject({ status: "built" });
    } finally {
      vi.useRealTimers();
    }
  });

  test("a settled row has let go of the lease", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    actAsAdmin(t);
    commitMock.mockResolvedValue({ kind: "built" });
    await tail(t, w);
    expect(await leaseOf(t, w)).toBeUndefined();
  });

  test.each([
    ["Clerk saying wait", "transient"],
    ["a vanished batch", "batch"],
    ["an action that no longer applies", "action"],
    ["a settle the row refuses (re-parked on a fresh batch)", "stale"],
  ])("%s lets go of the lease and leaves the row parked", async (_name, kind) => {
    const t = newT();
    const w = await parkedWorld(t, { batch: kind !== "batch" });
    actAsAdmin(t);
    if (kind === "transient") vi.stubGlobal("fetch", async () => new Response("{}", { status: 503 }));
    if (kind === "stale") {
      // The row re-parks on a fresh batch while the tail commits: the settle is refused, the lease still goes.
      commitMock.mockImplementation(async () => {
        await t.run(async (ctx) => ctx.db.patch(w.job, { candidateBatchId: "batch_fresh" }));
        return { kind: "built" };
      });
    }
    await tail(t, w, kind === "action" ? { actions: [{ type: "KEEP", side: "bsc", card: "h_000000000000" }] } : {});
    expect(await t.run(async (ctx) => ctx.db.get(w.job))).toMatchObject({ status: "parked" });
    expect(await leaseOf(t, w)).toBeUndefined();
  });

  test("a stale tail's built outcome does not land over a re-park on a fresh batch", async () => {
    const t = newT();
    const w = await parkedWorld(t);
    actAsAdmin(t);
    commitMock.mockImplementation(async () => {
      await t.run(async (ctx) => ctx.db.patch(w.job, { candidateBatchId: "batch_fresh" }));
      return { kind: "built" };
    });
    await tail(t, w);
    expect(await t.run(async (ctx) => ctx.db.get(w.job))).toMatchObject({ status: "parked", candidateBatchId: "batch_fresh" });
  });
});
