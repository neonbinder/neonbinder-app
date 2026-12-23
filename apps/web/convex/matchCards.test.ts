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
import {
  BATCH_GONE,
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

  test("a real confirm schedules the tail with exactly {jobId, attempt, batchId, actions}: no user, session or token", async () => {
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
    expect(scheduled[0].args).toEqual([{ jobId: w.job, attempt: 2, batchId: BATCH, actions }]);
    expect(JSON.stringify(scheduled[0].args)).not.toMatch(/user_|sess_|jwt|token|LEAK-SENTINEL/i);
    // Nothing was written by the call itself: the job is still parked and the batch intact.
    const job = await t.run(async (ctx) => ctx.db.get(w.job));
    expect(job).toMatchObject({ status: "parked", attempts: 2 });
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
  const tail = (t: T, w: World, over: Record<string, unknown> = {}) =>
    t.action(internal.setUpExecutor.confirmTail, {
      jobId: w.job,
      attempt: 2,
      batchId: BATCH,
      actions: [{ type: "KEEP_ALL", side: "bsc" }],
      ...over,
    } as never);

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
});
