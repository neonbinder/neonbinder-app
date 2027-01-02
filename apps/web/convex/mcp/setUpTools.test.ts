/**
 * NEO-940 — the Set Up tools (`set_setup`, `set_fetch`, `set_build`, `set_build_job`) run against the
 * REAL Convex functions (convex-test), not a fake that answers whatever the test says: what a tool hands
 * the agent is what the server returns, so a session, an actor or a marketplace id in the run, a job or
 * a fetch line must not come out of any of them. Each tool is called through its registry row with a
 * client that is the admin's own identity, as the loopback client is in production.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import type { Doc, Id } from "../_generated/dataModel";
import schema from "../schema";
import { MCP_TOOLS, toolByName, type WriteClient, type WriteToolContext } from "./registry";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("../**/*.*s");

const ADMIN = { subject: "admin_neo940_mcp_tools", role: "admin" };
const NOW = 1_700_000_000_000;

// Values that must never appear in what a tool returns.
const ACTOR_SENTINEL = "user_SENTINEL_actor_7d1f";
const SESSION_SENTINEL = "sess_SENTINEL_session_9a2c";
const RETIRING_SENTINEL = "sess_SENTINEL_retiring_4e71";
const STARTER_SENTINEL = "user_SENTINEL_starter_3b8e";
const PLATFORM_SENTINEL = "PLATFORM_SENTINEL_5e4d";
const BATCH_SENTINEL = "batch_SENTINEL_6c0a";
const SENTINELS = [ACTOR_SENTINEL, SESSION_SENTINEL, RETIRING_SENTINEL, STARTER_SENTINEL, PLATFORM_SENTINEL, BATCH_SENTINEL];

type T = ReturnType<typeof convexTest>;
type SO = Id<"selectorOptions">;

async function seed(t: T) {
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
        lastUpdated: NOW,
        ...extra,
      });
    const sport = await row("sport", "Baseball");
    const year = await row("year", "2024", sport);
    const set = await row("setName", "Chrome", year, { subtreeCardCount: 0 });
    const base = await row("variantType", "Base", set, {
      platformData: { bsc: { b1: PLATFORM_SENTINEL }, sportlots: { s1: PLATFORM_SENTINEL } },
    });
    const inserts = await row("variantType", "Inserts", set);
    const aces = await row("insert", "Aces", inserts);
    const zeds = await row("insert", "Zeds", inserts);
    await ctx.db.patch(set, { children: [base, inserts] });
    const runId = await ctx.db.insert("setUpRuns", {
      setId: set,
      startedByUserId: STARTER_SENTINEL,
      startedAt: 1,
      lastActivityAt: 1,
      actorUserId: ACTOR_SENTINEL,
    });
    // The actor's session row (one per admin): nothing a public function returns may carry it.
    await ctx.db.insert("executorActorSessions", {
      userId: ACTOR_SENTINEL,
      sessionId: SESSION_SENTINEL,
      retiring: [{ sessionId: RETIRING_SENTINEL, since: 1 }],
      createdAt: NOW,
      lastUsedAt: NOW,
    });
    const job = (leafId: SO, status: Doc<"setUpJobs">["status"], extra: Partial<Doc<"setUpJobs">> = {}) =>
      ctx.db.insert("setUpJobs", {
        runId,
        setId: set,
        leafId,
        kind: "checklist",
        status,
        attempts: 1,
        updatedAt: 1,
        ...extra,
      });
    await job(base, "built");
    const failed = await job(aces, "failed", { failure: "BSC would not answer." });
    const skippable = await job(zeds, "failed", { failure: "SportLots would not answer." });
    await ctx.db.insert("marketplaceFetchCache", {
      setId: set,
      side: "bsc",
      kind: "checklist",
      requestKey: `{"v":"${PLATFORM_SENTINEL}"}`,
      domain: "deployment",
      platformValue: PLATFORM_SENTINEL,
      status: "ok",
      generation: 0,
      rowCount: 42,
      label: "2024 Chrome",
      createdByUserId: STARTER_SENTINEL,
    });
    return { set, failed, skippable };
  });
}

/** A tool's context whose client is the admin's own identity on the real functions. */
function contextFor(t: T): WriteToolContext {
  // convex-test's identity handle has the loopback client's own call shape: (reference, args).
  const client = t.withIdentity(ADMIN) as unknown as WriteClient;
  return { feedbackOffered: false, convex: async () => client };
}

const runTool = async (t: T, name: string, args: Record<string, unknown>) => {
  const out = await toolByName(name)!.run(args, contextFor(t));
  return { text: out.text, structured: out.structured };
};

describe("what the Set Up tools hand an agent", () => {
  test("no session, actor, starter, marketplace id or candidate batch comes out of any of the four", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    const seen: string[] = [];
    const take = async (name: string, args: Record<string, unknown>) => {
      const out = await runTool(t, name, args);
      seen.push(out.text, JSON.stringify(out.structured));
      return out;
    };

    const status = await take("set_setup", { setId: w.set });
    // The read carries what an agent needs: rows by status and the failed rows' jobIds.
    expect(status.structured).toMatchObject({
      setup: {
        hasRun: true,
        jobs: { counts: { failed: 2, built: 1 } },
        fetch: { lines: [{ side: "bsc", kind: "checklist", status: "ok", rowCount: 42 }] },
      },
    });
    await take("set_fetch", { setId: w.set });
    await take("set_build_job", { jobId: w.failed, action: "retry" });
    await take("set_build_job", { jobId: w.skippable, action: "skip" });
    await take("set_build", { setId: w.set });
    // A read after the writes: the writes made this admin the run's actor, and still nothing names them.
    await take("set_setup", { setId: w.set });

    const wire = seen.join("\n");
    for (const sentinel of [...SENTINELS, ADMIN.subject]) expect(wire, sentinel).not.toContain(sentinel);
    expect(wire).not.toMatch(/executorSession|executorActorSessions|actorUserId|startedByUserId|platformValue|candidateBatchId/);
  });

  test("set_setup hands the agent a built row's note: jobId, name, both sentences (NEO-1107)", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    const note = {
      check: "1 marketplace card couldn't be placed: #1 Al Ash.",
      leftOff: "1 card was left out because its parent left it out: #2 Bo Birch.",
    };
    const jobId = await t.run(async (ctx) => {
      const built = (await ctx.db.query("setUpJobs").collect()).find((j) => j.status === "built")!;
      await ctx.db.patch(built._id, { note });
      return built._id;
    });
    // The poll's compact form loses none of it.
    for (const args of [{ setId: w.set }, { setId: w.set, compact: true }]) {
      const out = await runTool(t, "set_setup", args);
      expect(out.structured).toMatchObject({
        setup: { jobs: { notes: [{ jobId, name: "Base", ...note }], notesTruncated: false } },
      });
    }
  });

  test("set_setup lists the parallels a set with no Base can pick from, by id and name, and set_build takes one", async () => {
    const t = convexTest(schema, modules);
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
      const type = await row("variantType", "Parallels", set);
      const silver = await row("insert", "Silver", type, { platformData: { bsc: { b1: PLATFORM_SENTINEL } } });
      const gold = await row("insert", "Gold", type, { platformData: { sportlots: { s1: PLATFORM_SENTINEL } } });
      await ctx.db.patch(type, { children: [silver, gold] });
      await ctx.db.insert("setUpRuns", {
        setId: set,
        startedByUserId: STARTER_SENTINEL,
        startedAt: 1,
        lastActivityAt: 1,
        actorUserId: ACTOR_SENTINEL,
      });
      // The actor's session row (one per admin): nothing a public function returns may carry it.
      await ctx.db.insert("executorActorSessions", {
        userId: ACTOR_SENTINEL,
        sessionId: SESSION_SENTINEL,
        retiring: [{ sessionId: RETIRING_SENTINEL, since: 1 }],
        createdAt: NOW,
        lastUsedAt: NOW,
      });
      return { set, type, silver, gold };
    });
    const before = await runTool(t, "set_setup", { setId: w.set });
    expect(before.structured).toMatchObject({
      setup: {
        parallelSource: {
          parallelTypeId: w.type,
          pickOwed: true,
          source: null,
          options: [
            { id: w.silver, name: "Silver" },
            { id: w.gold, name: "Gold" },
          ],
        },
      },
    });
    await runTool(t, "set_build", { setId: w.set, parallelSourceId: w.gold }).catch(() => undefined);
    const after = await runTool(t, "set_setup", { setId: w.set });
    expect(after.structured).toMatchObject({
      setup: { parallelSource: { pickOwed: false, source: { id: w.gold, name: "Gold" }, options: [] } },
    });
    const wire = [before.text, after.text, JSON.stringify(before.structured), JSON.stringify(after.structured)].join("\n");
    for (const sentinel of [...SENTINELS, ADMIN.subject]) expect(wire, sentinel).not.toContain(sentinel);
    expect(wire).not.toMatch(/platformData|platformValue/);
  });

  test("set_build_job hands back a refusal as data: a row that is not failed, and a row that is gone", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    // The first retry puts the row back in the queue; a second finds it no longer failed.
    expect((await runTool(t, "set_build_job", { jobId: w.failed, action: "retry" })).structured).toEqual({ ok: true });
    expect((await runTool(t, "set_build_job", { jobId: w.failed, action: "retry" })).structured).toEqual({
      ok: false,
      reason: "notFailed",
    });
    expect((await runTool(t, "set_build_job", { jobId: w.skippable, action: "skip" })).structured).toEqual({ ok: true });
    expect((await runTool(t, "set_build_job", { jobId: w.skippable, action: "skip" })).structured).toEqual({
      ok: false,
      reason: "notFailed",
    });
  });

  test("the writes make the caller the run's actor, as the web's own buttons do; a read does not", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    const actorOf = () =>
      t.run(async (ctx) => (await ctx.db.query("setUpRuns").first())!.actorUserId);
    await runTool(t, "set_setup", { setId: w.set });
    expect(await actorOf()).toBe(ACTOR_SENTINEL);
    await runTool(t, "set_build_job", { jobId: w.failed, action: "retry" });
    expect(await actorOf()).toBe(ADMIN.subject);
  });

  test("set_setup answers null for a row that is not a set", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    const inserts = await t.run(async (ctx) => (await ctx.db.get(w.failed))!.leafId);
    expect((await runTool(t, "set_setup", { setId: inserts })).structured).toEqual({ setup: null });
  });
});

describe("the tools that find a set and add a variant type, on the real functions", () => {
  /** A BSC-linked set under a sport, year and brand, whose rows all carry marketplace ids. */
  async function seedCatalog(t: T) {
    return t.run(async (ctx) => {
      const row = (
        level: "sport" | "year" | "manufacturer" | "setName" | "variantType",
        value: string,
        parentId?: SO,
      ) =>
        ctx.db.insert("selectorOptions", {
          level,
          value,
          ...(parentId ? { parentId } : {}),
          platformData: { bsc: { b1: PLATFORM_SENTINEL }, sportlots: { s1: PLATFORM_SENTINEL } },
          children: [],
          lastUpdated: NOW,
        });
      const sport = await row("sport", "Baseball");
      const year = await row("year", String(new Date().getUTCFullYear()), sport);
      const brand = await row("manufacturer", "Topps", year);
      const set = await row("setName", "Chrome", brand);
      await row("variantType", "Inserts", set);
      return { sport, set };
    });
  }

  test("set_search and sets_to_build find the set by NB id and label; set_variant_type_add adds a Base once", async () => {
    const t = convexTest(schema, modules);
    const w = await seedCatalog(t);
    const label = `${new Date().getUTCFullYear()} Topps Chrome`;
    const listed = { setId: w.set, label, sportLabel: "Baseball" };

    const search = await runTool(t, "set_search", { query: "topps chrome" });
    expect(search.structured).toEqual({ sets: [listed], truncated: false });
    const toBuild = await runTool(t, "sets_to_build", {});
    expect(toBuild.structured).toMatchObject({ sets: [listed], total: 1 });

    const added = await runTool(t, "set_variant_type_add", { setId: w.set, type: "base" });
    expect(added.structured).toMatchObject({ ok: true, variantTypeId: expect.any(String) });
    const again = await runTool(t, "set_variant_type_add", { setId: w.set, type: "base" });
    expect(again.structured).toEqual({ ok: false, message: "This set already has a Base." });
    const status = await runTool(t, "set_setup", { setId: w.set, compact: true });
    expect(status.structured).toMatchObject({
      setup: {
        facts: { hasBase: true },
        fetch: {
          lineCounts: { waiting: 0, fetching: 0, ok: 0, failed: 0 },
          notices: { removedLinks: [], removedLinksTotal: 0, sameNameLists: [] },
        },
      },
    });

    for (const out of [search, toBuild, added, again, status]) {
      expect(out.text).not.toContain(PLATFORM_SENTINEL);
      expect(out.text).not.toMatch(/platformData|platformValue/);
    }
  });
});

describe("the registry's rows", () => {
  test("a write row is exactly a sets:build row with no readOnlyHint; a read row is sets:read with it", () => {
    for (const tool of MCP_TOOLS) {
      if (tool.writes) {
        expect(tool.scope, tool.name).toBe("sets:build");
        expect(tool.annotations.readOnlyHint, tool.name).toBeUndefined();
      } else {
        expect(tool.scope, tool.name).toBe("sets:read");
        expect(tool.annotations.readOnlyHint, tool.name).toBe(true);
      }
    }
  });

  test("the four Set Up tools are listed, three of them writes", () => {
    expect(
      ["set_setup", "set_fetch", "set_build", "set_build_job"].map((name) => [name, toolByName(name)?.writes]),
    ).toEqual([
      ["set_setup", false],
      ["set_fetch", true],
      ["set_build", true],
      ["set_build_job", true],
    ]);
  });
});
