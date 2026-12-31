/**
 * NEO-681 — the Set Up build queue (`convex/setUp.ts`).
 *
 * Tree under test (children in column order):
 *
 *   setName "Chrome" (no cards)
 *     ├─ variantType "Base"
 *     ├─ variantType "Inserts"    ├─ insert "Aces"  └─ parallel "Gold"
 *     │                           └─ insert "Zeds"
 *     └─ variantType "Parallels"  ├─ insert "Silver Wave"   (a base parallel)
 *                                 └─ insert "Bronze Wave"
 *
 * Build order the queue reads: Base, Aces, Zeds, then the parallels: Gold, Silver
 * Wave, Bronze Wave.
 *
 * Scheduled functions stay pending (fake setTimeout), so a test reads what a
 * mutation scheduled instead of running it.
 */

import { convexTest } from "convex-test";
import type { FunctionArgs } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { insertTestCard } from "../lib/testing/card-row";
import { teamRowFields } from "./lib/teamRow";
import {
  GO_JOBS_PER_PAGE,
  LEASE_MS,
  NOT_A_NEW_SET,
  NOTHING_TO_BUILD,
  PICK_PARALLEL_SOURCE_FIRST,
  sweepSetUpStateForDeletedRow,
} from "./setUp";

import { scheduledUsageEvents, usageEventEnvOff, usageEventEnvOn } from "../lib/testing/usage-events";

// NEO-787: the scheduled capture is read from the queue; never sent.
vi.mock("posthog-node", () => ({
  PostHog: class {
    capture() {}
    async shutdown() {}
  },
}));

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin_neo681_setup", role: "admin" };
const MEMBER = { subject: "member_neo681_setup", role: "user" };
const SENTINEL = 1_700_000_000_000;

type T = ReturnType<typeof convexTest>;
type SO = Id<"selectorOptions">;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
});

async function seedWorld(t: T, opts: { withBase?: boolean; subtreeCardCount?: number | null } = {}) {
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
    const set = await row("setName", "Chrome", year, {
      ...(opts.subtreeCardCount === null ? {} : { subtreeCardCount: opts.subtreeCardCount ?? 0 }),
    });
    const base = opts.withBase === false ? undefined : await row("variantType", "Base", set);
    const inserts = await row("variantType", "Inserts", set);
    const parallels = await row("variantType", "Parallels", set);
    const aces = await row("insert", "Aces", inserts);
    const zeds = await row("insert", "Zeds", inserts);
    const gold = await row("parallel", "Gold", aces);
    const silver = await row("insert", "Silver Wave", parallels);
    const bronze = await row("insert", "Bronze Wave", parallels);
    await ctx.db.patch(set, { children: [...(base ? [base] : []), inserts, parallels] });
    await ctx.db.patch(inserts, { children: [aces, zeds] });
    await ctx.db.patch(aces, { children: [gold] });
    await ctx.db.patch(parallels, { children: [silver, bronze] });
    const team = await ctx.db.insert("teams", {
      ...teamRowFields({ location: "Neutral", name: "Neutrals" }),
      sportId: sport,
      lastUpdated: SENTINEL,
    });
    return { sport, year, set, base: base!, inserts, parallels, aces, zeds, gold, silver, bronze, team };
  });
}
type World = Awaited<ReturnType<typeof seedWorld>>;

const asAdmin = (t: T) => t.withIdentity(ADMIN);

/** A staged fetch for a leaf: what a runner has written before it reports `parked`. */
async function stageBatch(t: T, selectorOptionId: SO, batchId: string, count = 1) {
  await t.mutation(internal.checklistCandidates.startCandidateBatch, {
    selectorOptionId,
    batchId,
    userId: ADMIN.subject,
    candidates: Array.from({ length: count }, (_, i) => ({
      cardNumber: String(i + 1),
      cardName: `Card ${i + 1}`,
      platformData: { bsc: { ref: `${batchId}-${i}` } },
      bucket: "matched" as const,
    })),
    readyImmediately: true,
  });
}

async function jobsOf(t: T, setId: SO) {
  return asAdmin(t).query(api.setUp.jobs, { setId });
}
const byName = (rows: Awaited<ReturnType<typeof jobsOf>>, name: string) => {
  const row = rows.find((r) => r.name === name);
  if (!row) throw new Error(`no job named ${name}`);
  return row;
};

/** Marks a job built, as if a runner had reported it. */
async function markBuilt(t: T, jobId: Id<"setUpJobs">) {
  await t.run(async (ctx) => ctx.db.patch(jobId, { status: "built" }));
}

async function addCard(
  t: T,
  w: World,
  selectorOptionId: SO,
  extra: Record<string, unknown> = {},
) {
  return t.run(async (ctx) =>
    insertTestCard(ctx, {
      selectorOptionId,
      cardNumber: "1",
      cardName: "Someone",
      platformData: {},
      teamOnCardIds: [w.team],
      sortOrder: 0,
      lastUpdated: SENTINEL,
      ...extra,
    }),
  );
}

async function scheduled(t: T) {
  return t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).map((j) => ({
      name: j.name,
      args: j.args,
    })),
  );
}

describe("eligibility", () => {
  test("a brand-new set with one Base is eligible, with no run yet", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    expect(await asAdmin(t).query(api.setUp.eligibility, { setId: w.set })).toEqual({
      eligible: true,
      hasRun: false,
      linking: false,
    });
  });

  test("a set holding cards, an unknown count or two Bases is not eligible", async () => {
    const t = convexTest(schema, modules);
    const withCards = await seedWorld(t, { subtreeCardCount: 3 });
    const unknown = await seedWorld(t, { subtreeCardCount: null });
    const twoBases = await seedWorld(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Bases",
        parentId: twoBases.set,
        platformData: {},
        children: [],
        lastUpdated: SENTINEL,
      });
    });
    for (const w of [withCards, unknown, twoBases]) {
      expect((await asAdmin(t).query(api.setUp.eligibility, { setId: w.set })).eligible).toBe(false);
    }
  });

  test("NEO-791: a brand-new set with no Base is eligible (the wizard builds whatever types it has)", async () => {
    const t = convexTest(schema, modules);
    const noBase = await seedWorld(t, { withBase: false });
    expect((await asAdmin(t).query(api.setUp.eligibility, { setId: noBase.set })).eligible).toBe(true);
  });

  test("a row that is not a set answers not eligible, no run", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    expect(await asAdmin(t).query(api.setUp.eligibility, { setId: w.aces })).toEqual({
      eligible: false,
      hasRun: false,
      linking: false,
    });
  });

  test("hasRun reads true once Go has made the run", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    expect((await asAdmin(t).query(api.setUp.eligibility, { setId: w.set })).hasRun).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// NEO-779: a set that already has cards, linked
// ---------------------------------------------------------------------------

/**
 * Hands a seeded set the shape of a set a marketplace has: BSC ids on the sport, year and set, a
 * mapped Base (its `variant` tag), and cards counted on the Base and on Aces (an insert with no id
 * of its own, so its fetch would skip BSC).
 */
async function seedLinkable(t: T, opts: { bscOnSet?: boolean; slOnSportYear?: boolean } = {}) {
  const w = await seedWorld(t, { subtreeCardCount: 7 });
  await t.run(async (ctx) => {
    await ctx.db.patch(w.sport, {
      platformData: { bsc: { b0: "baseball" }, ...(opts.slOnSportYear ? { sportlots: { s0: "BB" } } : {}) },
    });
    await ctx.db.patch(w.year, {
      platformData: { bsc: { b0: "2024" }, ...(opts.slOnSportYear ? { sportlots: { s0: "2024" } } : {}) },
    });
    if (opts.bscOnSet !== false) await ctx.db.patch(w.set, { platformData: { bsc: { b0: "chrome" } } });
    await ctx.db.patch(w.inserts, {
      platformData: { bsc: { b0: "inserts" } },
      platformFacets: { bsc: { b0: "variant" } },
      subtreeCardCount: 3,
    });
    await ctx.db.patch(w.base, { cardCount: 4, subtreeCardCount: 4 });
    await ctx.db.patch(w.aces, { cardCount: 3, subtreeCardCount: 3 });
  });
  return w;
}
/** A card holding a BSC ref and the slot it came from, on each part: the part has been linked. */
async function linkParts(t: T, w: World, parts: SO[] = [w.base, w.aces]) {
  for (const part of parts) {
    await addCard(t, w, part, { platformData: { bsc: { ref: `ref-${part}`, src: "b0" } } });
  }
}
const eligibilityOf = (t: T, w: World) => asAdmin(t).query(api.setUp.eligibility, { setId: w.set });
const runOf = (t: T, w: World) =>
  t.run(async (ctx) => ctx.db.query("setUpRuns").withIndex("by_set", (q) => q.eq("setId", w.set)).first());
const jobStatuses = (t: T) =>
  t.run(async (ctx) => (await ctx.db.query("setUpJobs").collect()).map((j) => j.status).sort());

describe("a set with cards a marketplace has not linked (NEO-779)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("is eligible and linking when a part holds cards none of which is linked", async () => {
    const t = convexTest(schema, modules);
    const w = await seedLinkable(t);
    expect(await eligibilityOf(t, w)).toEqual({ eligible: true, hasRun: false, linking: true });
  });

  test("a brand-new set is eligible but does not link", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    expect(await eligibilityOf(t, w)).toEqual({ eligible: true, hasRun: false, linking: false });
  });

  test("a set with cards and no marketplace ids on it is not eligible (a hand-made set keeps its refusal)", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t, { subtreeCardCount: 7 });
    await t.run(async (ctx) => ctx.db.patch(w.aces, { cardCount: 3, subtreeCardCount: 3 }));
    expect((await eligibilityOf(t, w)).eligible).toBe(false);
  });

  test("a set with no BSC set id gets no BSC eligibility", async () => {
    const t = convexTest(schema, modules);
    const w = await seedLinkable(t, { bscOnSet: false });
    expect((await eligibilityOf(t, w)).eligible).toBe(false);
  });

  test("a set with no Base, or two, gets none", async () => {
    const t = convexTest(schema, modules);
    const noBase = await seedLinkable(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(noBase.base, { value: "Core" });
    });
    expect((await eligibilityOf(t, noBase)).eligible).toBe(false);
    const twoBases = await seedLinkable(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Bases",
        parentId: twoBases.set,
        platformData: {},
        children: [],
        lastUpdated: SENTINEL,
      });
    });
    expect((await eligibilityOf(t, twoBases)).eligible).toBe(false);
  });

  test("SportLots counts on its own when unpaused, and a paused SportLots is ignored", async () => {
    const t = convexTest(schema, modules);
    // BSC is fully linked here (the Base is mapped and Aces has its own id), so only SportLots is open.
    const w = await seedLinkable(t, { slOnSportYear: true });
    await t.run(async (ctx) => {
      await ctx.db.patch(w.base, {
        platformData: { bsc: { b0: "base" } },
        platformFacets: { bsc: { b0: "variant" } },
      });
      await ctx.db.patch(w.aces, { platformData: { bsc: { b0: "aces" } } });
    });
    await linkParts(t, w);
    expect((await eligibilityOf(t, w)).eligible).toBe(true);
    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "sportlots");
    expect((await eligibilityOf(t, w)).eligible).toBe(false);
    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "");
    expect((await eligibilityOf(t, w)).eligible).toBe(true);
  });

  test("a Base that holds the variant slot but ref-less cards stays eligible; one ref ends it", async () => {
    const t = convexTest(schema, modules);
    const w = await seedLinkable(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(w.base, {
        platformData: { bsc: { b0: "base" } },
        platformFacets: { bsc: { b0: "variant" } },
      });
      await ctx.db.patch(w.aces, { platformData: { bsc: { b0: "aces" } } });
    });
    await linkParts(t, w, [w.aces]);
    // The Base's cards were never linked, though a sync gave the Base its slot.
    await addCard(t, w, w.base, { cardNumber: "1" });
    await addCard(t, w, w.base, { cardNumber: "2" });
    expect((await eligibilityOf(t, w)).eligible).toBe(true);
    // One card with a BSC ref and the part counts as linked.
    await addCard(t, w, w.base, { cardNumber: "3", platformData: { bsc: { ref: "r3", src: "b0" } } });
    expect((await eligibilityOf(t, w)).eligible).toBe(false);
  });

  test("a part that is fully linked leaves nothing to set up", async () => {
    const t = convexTest(schema, modules);
    const w = await seedLinkable(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(w.base, {
        platformData: { bsc: { b0: "base" } },
        platformFacets: { bsc: { b0: "variant" } },
      });
      await ctx.db.patch(w.aces, { platformData: { bsc: { b0: "aces" } } });
    });
    await linkParts(t, w);
    expect((await eligibilityOf(t, w)).eligible).toBe(false);
  });

  test("go makes a linking run with a job for every leaf; a refused set writes nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedLinkable(t);
    const res = await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    expect(res).toMatchObject({ created: 6, hasMore: false });
    expect((await runOf(t, w))?.linking).toBe(true);
    expect(await eligibilityOf(t, w)).toEqual({ eligible: true, hasRun: true, linking: true });

    const bare = await seedWorld(t, { subtreeCardCount: 7 });
    await expect(asAdmin(t).mutation(api.setUp.go, { setId: bare.set })).rejects.toThrow(NOT_A_NEW_SET);
    expect(await runOf(t, bare)).toBeNull();
  });

  test("a brand-new run is not stamped linking", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    expect((await runOf(t, w))?.linking).toBeUndefined();
  });

  test("a finished run on an eligible set is read as linking and re-armed by go: every job back in the queue, rows kept", async () => {
    const t = convexTest(schema, modules);
    const w = await seedLinkable(t);
    // A run that began on a brand-new set (no latch) and built everything.
    const runId = await t.run(async (ctx) =>
      ctx.db.insert("setUpRuns", { setId: w.set, startedByUserId: ADMIN.subject, startedAt: SENTINEL, lastActivityAt: SENTINEL }),
    );
    const leaves = [w.base, w.aces, w.zeds, w.gold, w.silver, w.bronze];
    const ids = await t.run(async (ctx) => {
      const out: Id<"setUpJobs">[] = [];
      for (const [i, leafId] of leaves.entries()) {
        out.push(
          await ctx.db.insert("setUpJobs", {
            runId,
            setId: w.set,
            leafId,
            kind: leafId === w.gold || leafId === w.silver || leafId === w.bronze ? "parallel" : "checklist",
            status: i === 5 ? "skipped" : "built",
            attempts: 1,
            updatedAt: SENTINEL,
          }),
        );
      }
      return out;
    });
    expect(await eligibilityOf(t, w)).toEqual({ eligible: true, hasRun: true, linking: true });

    const res = await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    expect(res).toEqual({ runId, created: 0, hasMore: false });
    expect((await runOf(t, w))?.linking).toBe(true);
    expect(await jobStatuses(t)).toEqual(Array(6).fill("queued"));
    // The same rows, not new ones.
    expect(await t.run(async (ctx) => (await ctx.db.query("setUpJobs").collect()).map((j) => j._id).sort())).toEqual(
      [...ids].sort(),
    );
  });

  test("a second go while the jobs are queued does not requeue anything", async () => {
    const t = convexTest(schema, modules);
    const w = await seedLinkable(t);
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    const some = await t.run(async (ctx) => (await ctx.db.query("setUpJobs").first())!._id);
    await markBuilt(t, some);
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    expect((await jobStatuses(t)).filter((s) => s === "built")).toHaveLength(1);
  });

  test("a finished run on a set with nothing left to link is left alone", async () => {
    const t = convexTest(schema, modules);
    const w = await seedLinkable(t);
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    await t.run(async (ctx) => {
      for (const job of await ctx.db.query("setUpJobs").collect()) await ctx.db.patch(job._id, { status: "built" });
      await ctx.db.patch(w.base, {
        platformData: { bsc: { b0: "base" } },
        platformFacets: { bsc: { b0: "variant" } },
      });
      await ctx.db.patch(w.aces, { platformData: { bsc: { b0: "aces" } } });
    });
    await linkParts(t, w);
    expect(await eligibilityOf(t, w)).toEqual({ eligible: false, hasRun: true, linking: true });
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    expect(await jobStatuses(t)).toEqual(Array(6).fill("built"));
  });

  test("the Fetch step's first call latches a finished run, without queueing its jobs", async () => {
    const t = convexTest(schema, modules);
    const w = await seedLinkable(t);
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    await t.run(async (ctx) => {
      const run = (await ctx.db.query("setUpRuns").first())!;
      await ctx.db.patch(run._id, { linking: undefined });
      for (const job of await ctx.db.query("setUpJobs").collect()) await ctx.db.patch(job._id, { status: "built" });
    });
    await t.mutation(internal.setUpFetch.startRun, { setId: w.set, userId: ADMIN.subject });
    expect((await runOf(t, w))?.linking).toBe(true);
    expect(await jobStatuses(t)).toEqual(Array(6).fill("built"));
  });

  test("NEO-940: the fetch counters survive the fetch start, the driver's startRun and a re-arming go (production never resets them)", async () => {
    const t = convexTest(schema, modules);
    const w = await seedLinkable(t);
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    await t.run(async (ctx) => {
      for (const job of await ctx.db.query("setUpJobs").collect()) await ctx.db.patch(job._id, { status: "built" });
    });
    // The run is finished and linked; the admin starts the fetch, which makes the driver's counters.
    await asAdmin(t).mutation(api.setUpFetch.start, { setId: w.set });
    const counters = {
      fetchAsks: 3,
      fetchSettledAsk: 2,
      fetchListsState: "done" as const,
      fetchAskAgain: true,
      fetchRetrying: true,
    };
    await t.run(async (ctx) => ctx.db.patch((await ctx.db.query("setUpRuns").first())!._id, counters));

    // The driver's own door (a lists ask) reaches the finished run mid-fetch and keeps the counters.
    await t.mutation(internal.setUpFetch.startRun, { setId: w.set, userId: ADMIN.subject });
    expect(await runOf(t, w)).toMatchObject(counters);

    // Build it re-arms the finished run: the rows go back to the queue, the fetch counters stay.
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    expect(await runOf(t, w)).toMatchObject(counters);
    expect(await jobStatuses(t)).toEqual(Array(6).fill("queued"));
  });

  test("a big re-arm is paged: the first page requeues GO_JOBS_PER_PAGE jobs and schedules the rest", async () => {
    const t = convexTest(schema, modules);
    const w = await seedLinkable(t);
    const total = GO_JOBS_PER_PAGE + 20;
    const runId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("setUpRuns", {
        setId: w.set,
        startedByUserId: ADMIN.subject,
        startedAt: SENTINEL,
        lastActivityAt: SENTINEL,
      });
      for (let i = 0; i < total; i++) {
        await ctx.db.insert("setUpJobs", {
          runId: id,
          setId: w.set,
          leafId: w.aces,
          kind: "checklist",
          status: "built",
          attempts: 1,
          updatedAt: SENTINEL,
        });
      }
      return id;
    });
    const first = await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    expect(first.hasMore).toBe(true);
    expect((await jobStatuses(t)).filter((s) => s === "queued").length).toBeGreaterThanOrEqual(GO_JOBS_PER_PAGE);
    expect((await jobStatuses(t)).filter((s) => s === "queued").length).toBeLessThan(total);
    const next = (await scheduled(t)).find((j) => j.name === "setUp:continueGo");
    const [nextArgs] = next!.args as [{ runId: Id<"setUpRuns">; rearmedAt?: number }];
    expect(nextArgs.runId).toBe(runId);
    expect(nextArgs.rearmedAt).toBeTypeOf("number");

    await t.mutation(internal.setUp.continueGo, nextArgs);
    expect((await jobStatuses(t)).filter((s) => s === "queued").length).toBe(total + 5);
  });
});

describe("go", () => {
  test("makes the run and one job per Base, insert and parallel, with their kinds", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const res = await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    expect(res).toMatchObject({ created: 6, hasMore: false });

    const rows = await jobsOf(t, w.set);
    expect(rows.map((r) => [r.name, r.level, r.kind, r.status])).toEqual([
      ["Base", "variantType", "checklist", "queued"],
      ["Aces", "insert", "checklist", "queued"],
      ["Zeds", "insert", "checklist", "queued"],
      ["Gold", "parallel", "parallel", "queued"],
      ["Silver Wave", "insert", "parallel", "queued"],
      ["Bronze Wave", "insert", "parallel", "queued"],
    ]);
    // Sources are resolved live: an insert's parallel reads its insert, a base
    // parallel reads the Base.
    expect(byName(rows, "Gold").sourceLeafId).toBe(w.aces);
    expect(byName(rows, "Silver Wave").sourceLeafId).toBe(w.base);
    expect(byName(rows, "Aces").sourceLeafId).toBeUndefined();
  });

  test("schedules the run's 7-day idle check and records it", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const { runId } = await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    const run = await t.run(async (ctx) => ctx.db.get(runId));
    expect(run?.startedByUserId).toBe(ADMIN.subject);
    expect(run?.purgeCheckId).toBeDefined();
    expect((await scheduled(t)).some((j) => j.name === "marketplaceFetchCache:idleCheck")).toBe(true);
  });

  test("is idempotent: a second call makes no run and no job", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const first = await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    const second = await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    expect(second).toEqual({ runId: first.runId, created: 0, hasMore: false });
    expect(await t.run(async (ctx) => (await ctx.db.query("setUpRuns").collect()).length)).toBe(1);
    expect(await t.run(async (ctx) => (await ctx.db.query("setUpJobs").collect()).length)).toBe(6);
  });

  test("a later call adds a job for a leaf made since", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    await t.run(async (ctx) => {
      const late = await ctx.db.insert("selectorOptions", {
        level: "parallel",
        value: "Red",
        parentId: w.aces,
        platformData: {},
        children: [],
        lastUpdated: SENTINEL,
      });
      await ctx.db.patch(w.aces, { children: [w.gold, late] });
    });
    expect((await asAdmin(t).mutation(api.setUp.go, { setId: w.set })).created).toBe(1);
  });

  test("refuses a set with cards and no run, and writes nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t, { subtreeCardCount: 4 });
    await expect(asAdmin(t).mutation(api.setUp.go, { setId: w.set })).rejects.toThrow(NOT_A_NEW_SET);
    expect(await t.run(async (ctx) => (await ctx.db.query("setUpRuns").collect()).length)).toBe(0);
  });

  test("a set that already has a run goes on after its cards land", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    await t.run(async (ctx) => ctx.db.patch(w.set, { subtreeCardCount: 12 }));
    await expect(asAdmin(t).mutation(api.setUp.go, { setId: w.set })).resolves.toMatchObject({
      created: 0,
    });
  });

  test("a big set is made in pages: the first page is full, the next finishes it", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) => {
      const ids: SO[] = [];
      for (let i = 0; i < GO_JOBS_PER_PAGE + 5; i++) {
        ids.push(
          await ctx.db.insert("selectorOptions", {
            level: "insert",
            value: `Extra ${i}`,
            parentId: w.inserts,
            platformData: {},
            children: [],
            lastUpdated: SENTINEL,
          }),
        );
      }
      await ctx.db.patch(w.inserts, { children: [w.aces, w.zeds, ...ids] });
    });
    const first = await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    expect(first.created).toBe(GO_JOBS_PER_PAGE);
    expect(first.hasMore).toBe(true);
    expect((await scheduled(t)).some((j) => j.name === "setUp:continueGo")).toBe(true);

    await t.mutation(internal.setUp.continueGo, { runId: first.runId });
    const total = await t.run(async (ctx) => (await ctx.db.query("setUpJobs").collect()).length);
    expect(total).toBe(6 + GO_JOBS_PER_PAGE + 5);
    expect((await asAdmin(t).mutation(api.setUp.go, { setId: w.set })).created).toBe(0);
  });
});

describe("jobs", () => {
  test("names are live and a job whose leaf is gone is left out", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    await t.run(async (ctx) => {
      await ctx.db.patch(w.aces, { value: "Aces Renamed" });
      await ctx.db.delete(w.zeds);
    });
    const names = (await jobsOf(t, w.set)).map((r) => r.name);
    expect(names).toContain("Aces Renamed");
    expect(names).not.toContain("Zeds");
  });

  test("a building job whose lease ran out reads queued", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    const base = byName(await jobsOf(t, w.set), "Base");
    await asAdmin(t).mutation(api.setUp.claim, { jobId: base.jobId });
    expect(byName(await jobsOf(t, w.set), "Base").status).toBe("building");
    await t.run(async (ctx) => ctx.db.patch(base.jobId, { leaseExpiresAt: Date.now() - 1 }));
    expect(byName(await jobsOf(t, w.set), "Base").status).toBe("queued");
  });

  test("no run, no rows", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    expect(await jobsOf(t, w.set)).toEqual([]);
  });
});

describe("claim", () => {
  async function started(t: T) {
    const w = await seedWorld(t);
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    const rows = await jobsOf(t, w.set);
    return { w, id: (name: string) => byName(rows, name).jobId };
  }
  const claim = (t: T, jobId: Id<"setUpJobs">) => asAdmin(t).mutation(api.setUp.claim, { jobId });

  test("takes a queued job: building, a lease, the attempt number", async () => {
    const t = convexTest(schema, modules);
    const { w, id } = await started(t);
    const res = await claim(t, id("Base"));
    expect(res).toEqual({ claimed: true, attempt: 1, kind: "checklist", leafId: w.base });
    const job = await t.run(async (ctx) => ctx.db.get(id("Base")));
    expect(job?.status).toBe("building");
    expect(job!.leaseExpiresAt!).toBeGreaterThan(Date.now() + LEASE_MS - 60_000);
  });

  test("a job that is already building is not claimed twice", async () => {
    const t = convexTest(schema, modules);
    const { id } = await started(t);
    await claim(t, id("Base"));
    expect(await claim(t, id("Base"))).toEqual({ claimed: false, reason: "notQueued" });
  });

  test("an expired lease reads as queued: the job is claimed again, and the dead runner's report is stale", async () => {
    const t = convexTest(schema, modules);
    const { id } = await started(t);
    const first = await claim(t, id("Base"));
    await t.run(async (ctx) => ctx.db.patch(id("Base"), { leaseExpiresAt: Date.now() - 1 }));
    const second = await claim(t, id("Base"));
    expect(first).toMatchObject({ claimed: true, attempt: 1 });
    expect(second).toMatchObject({ claimed: true, attempt: 2 });

    const late = await asAdmin(t).mutation(api.setUp.report, {
      jobId: id("Base"),
      attempt: 1,
      outcome: { kind: "built" },
    });
    expect(late).toEqual({ ok: false, reason: "stale" });
    expect((await t.run(async (ctx) => ctx.db.get(id("Base"))))?.status).toBe("building");
  });

  test("a job whose leaf is gone is not claimed", async () => {
    const t = convexTest(schema, modules);
    const { w, id } = await started(t);
    await t.run(async (ctx) => ctx.db.delete(w.zeds));
    expect(await claim(t, id("Zeds"))).toEqual({ claimed: false, reason: "gone" });
  });

  test("throttle: one checklist job at a time", async () => {
    const t = convexTest(schema, modules);
    const { id } = await started(t);
    expect(await claim(t, id("Base"))).toMatchObject({ claimed: true });
    expect(await claim(t, id("Aces"))).toEqual({ claimed: false, reason: "throttled" });
  });

  test("throttle: two at once, so a parallel runs beside a checklist job but a third waits", async () => {
    const t = convexTest(schema, modules);
    const { w, id } = await started(t);
    // The Base is built and tidy, so the base parallels are free to start.
    await markBuilt(t, id("Base"));
    await addCard(t, w, w.base);

    expect(await claim(t, id("Aces"))).toMatchObject({ claimed: true });
    expect(await claim(t, id("Silver Wave"))).toMatchObject({ claimed: true });
    // Two are building; neither another parallel nor another checklist job starts.
    expect(await claim(t, id("Bronze Wave"))).toEqual({ claimed: false, reason: "throttled" });
    expect(await claim(t, id("Zeds"))).toEqual({ claimed: false, reason: "throttled" });
  });

  test("an expired lease frees its throttle slot", async () => {
    const t = convexTest(schema, modules);
    const { id } = await started(t);
    await claim(t, id("Base"));
    await t.run(async (ctx) => ctx.db.patch(id("Base"), { leaseExpiresAt: Date.now() - 1 }));
    expect(await claim(t, id("Aces"))).toMatchObject({ claimed: true });
  });

  describe("a parallel", () => {
    test("waits while its source's job is not built", async () => {
      const t = convexTest(schema, modules);
      const { id } = await started(t);
      expect(await claim(t, id("Silver Wave"))).toEqual({ claimed: false, reason: "waitingOnSource" });
      expect(await claim(t, id("Gold"))).toEqual({ claimed: false, reason: "waitingOnSource" });
    });

    test("starts once its source is built and every source card is tidy", async () => {
      const t = convexTest(schema, modules);
      const { w, id } = await started(t);
      await markBuilt(t, id("Base"));
      await addCard(t, w, w.base);
      expect(await claim(t, id("Silver Wave"))).toMatchObject({ claimed: true, kind: "parallel" });
    });

    test("a pink source card holds it back (NEO-661), and tidying it lets it start", async () => {
      const t = convexTest(schema, modules);
      const { w, id } = await started(t);
      await markBuilt(t, id("Base"));
      const card = await addCard(t, w, w.base, { pendingPlayerNames: ["S. Ohtani"] });
      expect(await claim(t, id("Silver Wave"))).toEqual({ claimed: false, reason: "tidyUpFirst" });
      await t.run(async (ctx) => ctx.db.patch(card, { pendingPlayerNames: undefined }));
      expect(await claim(t, id("Silver Wave"))).toMatchObject({ claimed: true });
    });

    test("a source card still waiting on its team lookup holds it back", async () => {
      const t = convexTest(schema, modules);
      const { w, id } = await started(t);
      await markBuilt(t, id("Base"));
      await addCard(t, w, w.base, { teamOnCardIds: [], platformData: { bsc: { ref: "r1" } } });
      expect(await claim(t, id("Silver Wave"))).toEqual({ claimed: false, reason: "lookingUpTeams" });
    });

    test("pink wins when both holds are present", async () => {
      const t = convexTest(schema, modules);
      const { w, id } = await started(t);
      await markBuilt(t, id("Base"));
      await addCard(t, w, w.base, { teamOnCardIds: [], platformData: { bsc: { ref: "r1" } } });
      await addCard(t, w, w.base, { cardNumber: "2", pendingPlayerNames: ["A B"] });
      expect(await claim(t, id("Silver Wave"))).toEqual({ claimed: false, reason: "tidyUpFirst" });
    });

    test("its source follows Group Parallels: re-parented, it waits on the new source", async () => {
      const t = convexTest(schema, modules);
      const { w, id } = await started(t);
      await markBuilt(t, id("Base"));
      await addCard(t, w, w.base);
      await addCard(t, w, w.zeds);
      // Gold moves from Aces to Zeds; Zeds' job is not built.
      await t.run(async (ctx) => {
        await ctx.db.patch(w.gold, { parentId: w.zeds });
        await ctx.db.patch(w.aces, { children: [] });
        await ctx.db.patch(w.zeds, { children: [w.gold] });
      });
      expect(await claim(t, id("Gold"))).toEqual({ claimed: false, reason: "waitingOnSource" });
      await markBuilt(t, id("Zeds"));
      expect(await claim(t, id("Gold"))).toMatchObject({ claimed: true });
    });
  });
});

describe("renew", () => {
  async function held(t: T) {
    const w = await seedWorld(t);
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    const row = byName(await jobsOf(t, w.set), "Base");
    const res = await asAdmin(t).mutation(api.setUp.claim, { jobId: row.jobId });
    if (!res.claimed) throw new Error("not claimed");
    return { w, jobId: row.jobId, attempt: res.attempt };
  }
  const renew = (t: T, jobId: Id<"setUpJobs">, attempt: number) =>
    asAdmin(t).mutation(api.setUp.renew, { jobId, attempt });
  const read = (t: T, jobId: Id<"setUpJobs">) => t.run(async (ctx) => ctx.db.get(jobId));

  test("the holder's renew pushes the lease a full lease from now", async () => {
    const t = convexTest(schema, modules);
    const { jobId, attempt } = await held(t);
    await t.run(async (ctx) => ctx.db.patch(jobId, { leaseExpiresAt: Date.now() + 1_000 }));
    expect(await renew(t, jobId, attempt)).toEqual({ ok: true });
    const job = await read(t, jobId);
    expect(job?.status).toBe("building");
    expect(job?.attempts).toBe(attempt);
    expect(job!.leaseExpiresAt!).toBeGreaterThan(Date.now() + LEASE_MS - 60_000);
  });

  test("a renew from an older claim is stale and leaves the lease alone", async () => {
    const t = convexTest(schema, modules);
    const { jobId, attempt } = await held(t);
    await t.run(async (ctx) => ctx.db.patch(jobId, { leaseExpiresAt: Date.now() - 1 }));
    const second = await asAdmin(t).mutation(api.setUp.claim, { jobId });
    expect(second).toMatchObject({ claimed: true, attempt: attempt + 1 });
    const before = (await read(t, jobId))?.leaseExpiresAt;
    expect(await renew(t, jobId, attempt)).toEqual({ ok: false, reason: "stale" });
    expect((await read(t, jobId))?.leaseExpiresAt).toBe(before);
  });

  test("a job that is not building is not renewed (built, queued, parked)", async () => {
    const t = convexTest(schema, modules);
    const { jobId, attempt } = await held(t);
    await asAdmin(t).mutation(api.setUp.report, { jobId, attempt, outcome: { kind: "built" } });
    expect(await renew(t, jobId, attempt)).toEqual({ ok: false, reason: "notBuilding" });
    expect((await read(t, jobId))?.leaseExpiresAt).toBeUndefined();

    await t.run(async (ctx) => ctx.db.patch(jobId, { status: "queued" }));
    expect(await renew(t, jobId, attempt)).toEqual({ ok: false, reason: "notBuilding" });
    await t.run(async (ctx) => ctx.db.patch(jobId, { status: "parked" }));
    expect(await renew(t, jobId, attempt)).toEqual({ ok: false, reason: "notBuilding" });
  });

  test("after the lease ran out: renewed while nobody re-claimed it, stale once someone did", async () => {
    const t = convexTest(schema, modules);
    const { jobId, attempt } = await held(t);
    await t.run(async (ctx) => ctx.db.patch(jobId, { leaseExpiresAt: Date.now() - 1 }));
    expect(await renew(t, jobId, attempt)).toEqual({ ok: true });
    expect((await read(t, jobId))!.leaseExpiresAt!).toBeGreaterThan(Date.now() + LEASE_MS - 60_000);

    await t.run(async (ctx) => ctx.db.patch(jobId, { leaseExpiresAt: Date.now() - 1 }));
    await asAdmin(t).mutation(api.setUp.claim, { jobId });
    expect(await renew(t, jobId, attempt)).toEqual({ ok: false, reason: "stale" });
  });

  test("a job that is gone answers gone", async () => {
    const t = convexTest(schema, modules);
    const { jobId, attempt } = await held(t);
    await t.run(async (ctx) => ctx.db.delete(jobId));
    expect(await renew(t, jobId, attempt)).toEqual({ ok: false, reason: "gone" });
  });
});

describe("report", () => {
  async function claimed(t: T, name = "Base") {
    const w = await seedWorld(t);
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    const row = byName(await jobsOf(t, w.set), name);
    const res = await asAdmin(t).mutation(api.setUp.claim, { jobId: row.jobId });
    if (!res.claimed) throw new Error("not claimed");
    return { w, jobId: row.jobId, attempt: res.attempt };
  }
  const report = (
    t: T,
    jobId: Id<"setUpJobs">,
    outcome: FunctionArgs<typeof api.setUp.report>["outcome"],
    attempt?: number,
  ) => asAdmin(t).mutation(api.setUp.report, { jobId, ...(attempt ? { attempt } : {}), outcome });
  const statusOf = async (t: T, jobId: Id<"setUpJobs">) =>
    t.run(async (ctx) => ctx.db.get(jobId));

  test("built: the job is built and its lease cleared", async () => {
    const t = convexTest(schema, modules);
    const { jobId, attempt } = await claimed(t);
    expect(await report(t, jobId, { kind: "built" }, attempt)).toEqual({ ok: true });
    const job = await statusOf(t, jobId);
    expect(job?.status).toBe("built");
    expect(job?.leaseExpiresAt).toBeUndefined();
  });

  test("parked: keeps the batch and the sources for Match Cards", async () => {
    const t = convexTest(schema, modules);
    const { w, jobId, attempt } = await claimed(t);
    await stageBatch(t, w.base, "batch-9");
    await report(t, jobId, { kind: "parked", batchId: "batch-9", sources: ["bsc", "checklist"] }, attempt);
    const row = byName(await jobsOf(t, w.set), "Base");
    expect(row).toMatchObject({
      status: "parked",
      candidateBatchId: "batch-9",
      sources: ["bsc", "checklist"],
    });
  });

  test("a parked job reports again: built after Match Cards, or parked on a fresh batch", async () => {
    const t = convexTest(schema, modules);
    const { w, jobId, attempt } = await claimed(t);
    await stageBatch(t, w.base, "b1");
    await report(t, jobId, { kind: "parked", batchId: "b1", sources: ["bsc"] }, attempt);
    await stageBatch(t, w.base, "b2"); // a fresh fetch clears the leaf's earlier batch
    expect(await report(t, jobId, { kind: "parked", batchId: "b2", sources: ["bsc"] })).toEqual({ ok: true });
    expect((await statusOf(t, jobId))?.candidateBatchId).toBe("b2");
    expect(await report(t, jobId, { kind: "built" })).toEqual({ ok: true });
    const job = await statusOf(t, jobId);
    expect(job?.status).toBe("built");
    expect(job?.candidateBatchId).toBeUndefined();
    expect(job?.sources).toBeUndefined();
  });

  test("a parked job is never held", async () => {
    const t = convexTest(schema, modules);
    const { w, jobId, attempt } = await claimed(t);
    await stageBatch(t, w.base, "b1");
    await report(t, jobId, { kind: "parked", batchId: "b1", sources: ["bsc"] }, attempt);
    expect(await report(t, jobId, { kind: "held" })).toEqual({ ok: false, reason: "notBuilding" });
  });

  test("held: back to queued, claimable again", async () => {
    const t = convexTest(schema, modules);
    const { jobId, attempt } = await claimed(t);
    await report(t, jobId, { kind: "held" }, attempt);
    expect((await statusOf(t, jobId))?.status).toBe("queued");
    expect(await asAdmin(t).mutation(api.setUp.claim, { jobId })).toMatchObject({ claimed: true, attempt: 2 });
  });

  test("failed: keeps the sentence, cut at 300 characters", async () => {
    const t = convexTest(schema, modules);
    const { jobId, attempt } = await claimed(t);
    await report(t, jobId, { kind: "failed", failure: "x".repeat(500) }, attempt);
    const job = await statusOf(t, jobId);
    expect(job?.status).toBe("failed");
    expect(job?.failure).toHaveLength(300);
  });

  test("failed with a note: a parallel that wrote no card keeps what to check (NEO-1107)", async () => {
    const t = convexTest(schema, modules);
    const { w, jobId, attempt } = await claimed(t);
    const note = { check: "x".repeat(500) };
    await report(t, jobId, { kind: "failed", failure: "Blocked — nothing to build.", note }, attempt);
    expect((await statusOf(t, jobId))?.note?.check).toHaveLength(300);
    expect(byName(await jobsOf(t, w.set), "Base").check).toHaveLength(300);
  });

  test("a reported note is stripped and cut by code point, never through an emoji (NEO-1107)", async () => {
    const t = convexTest(schema, modules);
    const { jobId, attempt } = await claimed(t);
    const emoji = "\u{1F525}";
    const note = { check: `\u200B${"x".repeat(299)}${emoji}tail`, leftOff: "Di\u200B Dale" };
    await report(t, jobId, { kind: "built", note }, attempt);
    const stored = (await statusOf(t, jobId))?.note;
    expect(stored?.check).toBe(`${"x".repeat(299)}${emoji}`);
    expect(stored?.leftOff).toBe("Di Dale");
  });

  describe("a built parallel's note (NEO-1107)", () => {
    const note = { check: "1 marketplace card couldn't be placed: #1 Al Ash.", leftOff: "Left off." };

    test("is kept on the job, and the ledger's row carries the check sentence only", async () => {
      const t = convexTest(schema, modules);
      const { w, jobId, attempt } = await claimed(t);
      await report(t, jobId, { kind: "built", note }, attempt);
      expect((await statusOf(t, jobId))?.note).toEqual(note);
      const row = byName(await jobsOf(t, w.set), "Base");
      expect(row.check).toBe(note.check);
      expect(row).not.toHaveProperty("note");
      expect(row).not.toHaveProperty("leftOff");
    });

    test("each sentence is cut at 300 characters", async () => {
      const t = convexTest(schema, modules);
      const { jobId, attempt } = await claimed(t);
      await report(t, jobId, { kind: "built", note: { check: "x".repeat(500), leftOff: "y".repeat(500) } }, attempt);
      const job = await statusOf(t, jobId);
      expect(job?.note?.check).toHaveLength(300);
      expect(job?.note?.leftOff).toHaveLength(300);
    });

    test("a built report with no note leaves none", async () => {
      const t = convexTest(schema, modules);
      const { w, jobId, attempt } = await claimed(t);
      await report(t, jobId, { kind: "built" }, attempt);
      expect(await statusOf(t, jobId)).not.toHaveProperty("note");
      expect(byName(await jobsOf(t, w.set), "Base")).not.toHaveProperty("check");
    });

    test("is cleared when the finished run is requeued", async () => {
      const t = convexTest(schema, modules);
      const { jobId, attempt } = await claimed(t);
      await report(t, jobId, { kind: "built", note }, attempt);
      const runId = (await statusOf(t, jobId))!.runId;
      await t.mutation(internal.setUp.continueGo, { runId, rearmedAt: Date.now() + 1_000 });
      const job = await statusOf(t, jobId);
      expect(job?.status).toBe("queued");
      expect(job).not.toHaveProperty("note");
    });

    test("is cleared by a claim and by a retry", async () => {
      const t = convexTest(schema, modules);
      const { jobId } = await claimed(t);
      await t.run(async (ctx) => ctx.db.patch(jobId, { status: "queued", leaseExpiresAt: undefined, note }));
      await asAdmin(t).mutation(api.setUp.claim, { jobId });
      expect(await statusOf(t, jobId)).not.toHaveProperty("note");
      await t.run(async (ctx) => ctx.db.patch(jobId, { status: "failed", failure: "no", note }));
      await asAdmin(t).mutation(api.setUp.retry, { jobId });
      expect(await statusOf(t, jobId)).not.toHaveProperty("note");
    });
  });

  test("a job that is not building (queued, built, failed) refuses a report", async () => {
    const t = convexTest(schema, modules);
    const { jobId, attempt } = await claimed(t);
    await report(t, jobId, { kind: "built" }, attempt);
    expect(await report(t, jobId, { kind: "built" })).toEqual({ ok: false, reason: "notBuilding" });
  });

  test("a deleted job answers gone", async () => {
    const t = convexTest(schema, modules);
    const { jobId } = await claimed(t);
    await t.run(async (ctx) => ctx.db.delete(jobId));
    expect(await report(t, jobId, { kind: "built" })).toEqual({ ok: false, reason: "gone" });
  });

  describe("purge on the last built job", () => {
    test("the cache purge is scheduled only when no job is queued, building, parked or failed", async () => {
      const t = convexTest(schema, modules);
      const w = await seedWorld(t);
      await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
      const rows = await jobsOf(t, w.set);
      const purges = async () => (await scheduled(t)).filter((j) => j.name === "marketplaceFetchCache:purgeSet");

      // Every job but one built.
      for (const row of rows.slice(1)) await markBuilt(t, row.jobId);
      const last = rows[0];
      const claim = await asAdmin(t).mutation(api.setUp.claim, { jobId: last.jobId });
      expect(claim).toMatchObject({ claimed: true });
      // A failed neighbour keeps the run open: no purge.
      await t.run(async (ctx) => {
        const other = rows[1];
        await ctx.db.patch(other.jobId, { status: "failed", failure: "no" });
      });
      await report(t, last.jobId, { kind: "built" });
      expect(await purges()).toEqual([]);

      await t.run(async (ctx) => ctx.db.patch(rows[1].jobId, { status: "queued" }));
      const second = await asAdmin(t).mutation(api.setUp.claim, { jobId: rows[1].jobId });
      expect(second).toMatchObject({ claimed: true });
      await report(t, rows[1].jobId, { kind: "built" });
      expect(await purges()).toEqual([{ name: "marketplaceFetchCache:purgeSet", args: [{ setId: w.set, cacheOnly: true }] }]);
    });
  });
});

describe("retry", () => {
  test("a failed job goes back to queued with its failure cleared", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    const row = byName(await jobsOf(t, w.set), "Base");
    const c = await asAdmin(t).mutation(api.setUp.claim, { jobId: row.jobId });
    if (!c.claimed) throw new Error("not claimed");
    await asAdmin(t).mutation(api.setUp.report, {
      jobId: row.jobId,
      attempt: c.attempt,
      outcome: { kind: "failed", failure: "BSC would not answer." },
    });
    expect(byName(await jobsOf(t, w.set), "Base")).toMatchObject({
      status: "failed",
      failure: "BSC would not answer.",
    });
    expect(await asAdmin(t).mutation(api.setUp.retry, { jobId: row.jobId })).toEqual({ ok: true });
    const after = byName(await jobsOf(t, w.set), "Base");
    expect(after.status).toBe("queued");
    expect(after.failure).toBeUndefined();
  });

  test("only a failed job retries", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    const row = byName(await jobsOf(t, w.set), "Base");
    expect(await asAdmin(t).mutation(api.setUp.retry, { jobId: row.jobId })).toEqual({
      ok: false,
      reason: "notFailed",
    });
  });
});

describe("skip", () => {
  async function started(t: T) {
    const w = await seedWorld(t);
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    return w;
  }
  const failJob = (t: T, jobId: Id<"setUpJobs">) =>
    t.run(async (ctx) => ctx.db.patch(jobId, { status: "failed", failure: "BSC would not answer.", attempts: 1 }));
  const statusesOf = async (t: T, setId: SO) =>
    Object.fromEntries((await jobsOf(t, setId)).map((row) => [row.name, row.status]));

  test("a failed insert is skipped with its parallels; the leaf and the others are untouched", async () => {
    const t = convexTest(schema, modules);
    const w = await started(t);
    const aces = byName(await jobsOf(t, w.set), "Aces");
    await failJob(t, aces.jobId);
    expect(await asAdmin(t).mutation(api.setUp.skip, { jobId: aces.jobId })).toEqual({ ok: true });
    expect(await statusesOf(t, w.set)).toEqual({
      Base: "queued",
      Aces: "skipped",
      Zeds: "queued",
      Gold: "skipped",
      "Silver Wave": "queued",
      "Bronze Wave": "queued",
    });
    expect(byName(await jobsOf(t, w.set), "Aces").failure).toBeUndefined();
    // Not built, not deleted: the leaf rows are as they were.
    expect(await t.run(async (ctx) => (await ctx.db.get(w.aces))?.value)).toBe("Aces");
    expect(await t.run(async (ctx) => (await ctx.db.get(w.gold))?.value)).toBe("Gold");
  });

  test("the Base skipped takes the base parallels with it, not an insert's parallels", async () => {
    const t = convexTest(schema, modules);
    const w = await started(t);
    const base = byName(await jobsOf(t, w.set), "Base");
    await failJob(t, base.jobId);
    await asAdmin(t).mutation(api.setUp.skip, { jobId: base.jobId });
    expect(await statusesOf(t, w.set)).toEqual({
      Base: "skipped",
      Aces: "queued",
      Zeds: "queued",
      Gold: "queued",
      "Silver Wave": "skipped",
      "Bronze Wave": "skipped",
    });
  });

  test("a dependent that is failed is skipped too; a built one stays built", async () => {
    const t = convexTest(schema, modules);
    const w = await started(t);
    const rows = await jobsOf(t, w.set);
    await failJob(t, byName(rows, "Aces").jobId);
    await failJob(t, byName(rows, "Gold").jobId);
    await asAdmin(t).mutation(api.setUp.skip, { jobId: byName(rows, "Aces").jobId });
    expect((await statusesOf(t, w.set)).Gold).toBe("skipped");

    const t2 = convexTest(schema, modules);
    const w2 = await started(t2);
    const rows2 = await jobsOf(t2, w2.set);
    await markBuilt(t2, byName(rows2, "Gold").jobId);
    await failJob(t2, byName(rows2, "Aces").jobId);
    await asAdmin(t2).mutation(api.setUp.skip, { jobId: byName(rows2, "Aces").jobId });
    expect((await statusesOf(t2, w2.set)).Gold).toBe("built");
  });

  test("only a failed job can be skipped", async () => {
    const t = convexTest(schema, modules);
    const w = await started(t);
    const rows = await jobsOf(t, w.set);
    const base = byName(rows, "Base");
    expect(await asAdmin(t).mutation(api.setUp.skip, { jobId: base.jobId })).toEqual({
      ok: false,
      reason: "notFailed",
    });
    await markBuilt(t, base.jobId);
    expect(await asAdmin(t).mutation(api.setUp.skip, { jobId: base.jobId })).toEqual({
      ok: false,
      reason: "notFailed",
    });
    expect((await statusesOf(t, w.set)).Base).toBe("built");
    await t.run(async (ctx) => ctx.db.delete(base.jobId));
    expect(await asAdmin(t).mutation(api.setUp.skip, { jobId: base.jobId })).toEqual({
      ok: false,
      reason: "gone",
    });
  });

  test("a skipped job is never claimed, retried or skipped again", async () => {
    const t = convexTest(schema, modules);
    const w = await started(t);
    const aces = byName(await jobsOf(t, w.set), "Aces");
    await failJob(t, aces.jobId);
    await asAdmin(t).mutation(api.setUp.skip, { jobId: aces.jobId });
    expect(await asAdmin(t).mutation(api.setUp.claim, { jobId: aces.jobId })).toEqual({
      claimed: false,
      reason: "notQueued",
    });
    expect(await asAdmin(t).mutation(api.setUp.retry, { jobId: aces.jobId })).toEqual({
      ok: false,
      reason: "notFailed",
    });
    expect(await asAdmin(t).mutation(api.setUp.skip, { jobId: aces.jobId })).toEqual({
      ok: false,
      reason: "notFailed",
    });
    const gold = byName(await jobsOf(t, w.set), "Gold");
    expect(await asAdmin(t).mutation(api.setUp.claim, { jobId: gold.jobId })).toEqual({
      claimed: false,
      reason: "notQueued",
    });
  });

  test("skipping the last open job finishes the run: the cache purge is scheduled", async () => {
    const t = convexTest(schema, modules);
    const w = await started(t);
    const rows = await jobsOf(t, w.set);
    for (const row of rows) if (row.name !== "Aces") await markBuilt(t, row.jobId);
    await markBuilt(t, byName(rows, "Gold").jobId);
    const aces = byName(rows, "Aces");
    await failJob(t, aces.jobId);
    const purges = async () => (await scheduled(t)).filter((j) => j.name === "marketplaceFetchCache:purgeSet");
    expect(await purges()).toEqual([]);
    await asAdmin(t).mutation(api.setUp.skip, { jobId: aces.jobId });
    expect(await purges()).toEqual([{ name: "marketplaceFetchCache:purgeSet", args: [{ setId: w.set, cacheOnly: true }] }]);
  });
});

describe("the stale-candidate sweep skips a parked job's batch", () => {
  const OLD = () => Date.now() - 2 * 60 * 60 * 1000;
  async function stage(t: T, selectorOptionId: SO, batchId: string, count: number) {
    await t.mutation(internal.checklistCandidates.startCandidateBatch, {
      selectorOptionId,
      batchId,
      userId: ADMIN.subject,
      candidates: Array.from({ length: count }, (_, i) => ({
        cardNumber: String(i + 1),
        cardName: `Card ${i + 1}`,
        platformData: { bsc: { ref: `${batchId}-${i}` } },
        bucket: "matched" as const,
      })),
      readyImmediately: true,
    });
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("checklistCandidates").collect()) {
        if (row.batchId === batchId) await ctx.db.patch(row._id, { lastUpdated: OLD() });
      }
    });
  }
  const remaining = (t: T) =>
    t.run(async (ctx) => {
      const rows = await ctx.db.query("checklistCandidates").collect();
      const out: Record<string, number> = {};
      for (const r of rows) out[r.batchId] = (out[r.batchId] ?? 0) + 1;
      return out;
    });

  test("an old parked batch stays whole; an old batch nobody holds is reaped", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    const base = byName(await jobsOf(t, w.set), "Base");
    const c = await asAdmin(t).mutation(api.setUp.claim, { jobId: base.jobId });
    if (!c.claimed) throw new Error("not claimed");
    await stage(t, w.base, "b-parked", 4);
    await asAdmin(t).mutation(api.setUp.report, {
      jobId: base.jobId,
      attempt: c.attempt,
      outcome: { kind: "parked", batchId: "b-parked", sources: ["bsc", "checklist"] },
    });
    await stage(t, w.aces, "b-abandoned", 3);
    await stage(t, w.zeds, "b-zzz-abandoned", 2);

    const res = await t.mutation(internal.checklistCandidates.sweepStaleCandidates, {});
    expect(res).toEqual({ deleted: 5, hasMore: false });
    expect(await remaining(t)).toEqual({ "b-parked": 4 });
  });

  test("a batch that stops being parked is swept on the next run", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    const base = byName(await jobsOf(t, w.set), "Base");
    const c = await asAdmin(t).mutation(api.setUp.claim, { jobId: base.jobId });
    if (!c.claimed) throw new Error("not claimed");
    await stage(t, w.base, "b-parked", 2);
    await asAdmin(t).mutation(api.setUp.report, {
      jobId: base.jobId,
      attempt: c.attempt,
      outcome: { kind: "parked", batchId: "b-parked", sources: ["bsc"] },
    });
    await t.mutation(internal.checklistCandidates.sweepStaleCandidates, {});
    expect(await remaining(t)).toEqual({ "b-parked": 2 });

    await asAdmin(t).mutation(api.setUp.report, { jobId: base.jobId, outcome: { kind: "built" } });
    await t.mutation(internal.checklistCandidates.sweepStaleCandidates, {});
    expect(await remaining(t)).toEqual({});
  });
});

describe("a deleted row takes its Set Up state with it", () => {
  test("a leaf's job goes; the run stays while others are open", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    await asAdmin(t).mutation(api.selectorOptions.deleteSelectorOption, { id: w.zeds });
    const names = (await jobsOf(t, w.set)).map((r) => r.name);
    expect(names).not.toContain("Zeds");
    expect(names).toHaveLength(5);
    expect((await scheduled(t)).filter((j) => j.name === "marketplaceFetchCache:purgeSet")).toEqual([]);
  });

  test("deleting the last open leaf purges the cache, as the last built job does", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    for (const row of await jobsOf(t, w.set)) {
      if (row.name !== "Zeds") await markBuilt(t, row.jobId);
    }
    await asAdmin(t).mutation(api.selectorOptions.deleteSelectorOption, { id: w.zeds });
    expect((await scheduled(t)).filter((j) => j.name === "marketplaceFetchCache:purgeSet")).toEqual([
      { name: "marketplaceFetchCache:purgeSet", args: [{ setId: w.set, cacheOnly: true }] },
    ]);
  });

  test("a set row's run and jobs go, its idle check is cancelled, and everything is purged", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const { runId } = await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    const run = await t.run(async (ctx) => ctx.db.get(runId));
    await t.run(async (ctx) => {
      const set = (await ctx.db.get(w.set))!;
      await sweepSetUpStateForDeletedRow(ctx, set, 500);
    });
    expect(await t.run(async (ctx) => ctx.db.get(runId))).toBeNull();
    expect(await t.run(async (ctx) => (await ctx.db.query("setUpJobs").collect()).length)).toBe(0);
    const idle = await t.run(async (ctx) => ctx.db.system.get(run!.purgeCheckId!));
    expect(idle?.state.kind).toBe("canceled");
    expect((await scheduled(t)).filter((j) => j.name === "marketplaceFetchCache:purgeSet")).toEqual([
      { name: "marketplaceFetchCache:purgeSet", args: [{ setId: w.set }] },
    ]);
  });

  test("past the cap the run stays, so the purge can finish the jobs", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const { runId } = await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    await t.run(async (ctx) => {
      const set = (await ctx.db.get(w.set))!;
      await sweepSetUpStateForDeletedRow(ctx, set, 2);
    });
    expect(await t.run(async (ctx) => ctx.db.get(runId))).not.toBeNull();
    expect(await t.run(async (ctx) => (await ctx.db.query("setUpJobs").collect()).length)).toBe(4);
  });
});

describe("every public function is admin-only", () => {
  test("a signed-out caller and a member are refused, and nothing is written", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const { runId } = await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    void runId;
    const jobId = byName(await jobsOf(t, w.set), "Base").jobId;
    const before = await t.run(async (ctx) => (await ctx.db.query("setUpJobs").collect()).map((j) => [j._id, j.status]));

    const calls: Array<(c: T) => Promise<unknown>> = [
      (c) => c.query(api.setUp.eligibility, { setId: w.set }),
      (c) => c.query(api.setUp.jobs, { setId: w.set }),
      (c) => c.mutation(api.setUp.go, { setId: w.set }),
      (c) => c.mutation(api.setUp.claim, { jobId }),
      (c) => c.mutation(api.setUp.renew, { jobId, attempt: 1 }),
      (c) => c.mutation(api.setUp.report, { jobId, outcome: { kind: "built" } }),
      (c) => c.mutation(api.setUp.retry, { jobId }),
      (c) => c.mutation(api.setUp.skip, { jobId }),
    ];
    for (const call of calls) {
      await expect(call(t)).rejects.toThrow(/not authenticated/i);
      await expect(call(t.withIdentity(MEMBER) as T)).rejects.toThrow(/admin access required/i);
    }
    expect(await t.run(async (ctx) => (await ctx.db.query("setUpJobs").collect()).map((j) => [j._id, j.status]))).toEqual(before);
  });
});

// ---------------------------------------------------------------------------
// NEO-779 adversarial pass: the door and the re-arm against a paused side, an
// unfinished run, and a re-arm page whose jobs were all rebuilt since.
// ---------------------------------------------------------------------------

describe("NEO-779 adversarial: door and re-arm", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("a set whose only open side is paused is not eligible, and go refuses it without a run", async () => {
    const t = convexTest(schema, modules);
    const w = await seedLinkable(t);
    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "buysportscards");
    expect((await eligibilityOf(t, w)).eligible).toBe(false);
    await expect(asAdmin(t).mutation(api.setUp.go, { setId: w.set })).rejects.toThrow(NOT_A_NEW_SET);
    expect(await runOf(t, w)).toBeNull();
  });

  test("a run with a failed job is not finished: go leaves every job as it stands", async () => {
    const t = convexTest(schema, modules);
    const w = await seedLinkable(t);
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    await t.run(async (ctx) => {
      const jobs = await ctx.db.query("setUpJobs").collect();
      for (const [i, job] of jobs.entries()) {
        await ctx.db.patch(job._id, { status: i === 0 ? "failed" : "built" });
      }
    });
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    expect(await jobStatuses(t)).toEqual(["built", "built", "built", "built", "built", "failed"]);
  });

  test("a re-arm page whose built jobs were all rebuilt since stops: it does not reschedule itself forever", async () => {
    const t = convexTest(schema, modules);
    const w = await seedLinkable(t);
    const rearmedAt = 1_000;
    const runId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("setUpRuns", {
        setId: w.set,
        startedByUserId: ADMIN.subject,
        startedAt: SENTINEL,
        lastActivityAt: SENTINEL,
        linking: true,
      });
      for (const leafId of [w.base, w.aces, w.zeds, w.gold, w.silver, w.bronze]) {
        await ctx.db.insert("setUpJobs", {
          runId: id, setId: w.set, leafId, kind: "checklist", status: "built", attempts: 1, updatedAt: rearmedAt + 1,
        });
      }
      // More than a page of jobs a runner rebuilt after this re-arm began.
      for (let i = 0; i < GO_JOBS_PER_PAGE + 1; i++) {
        await ctx.db.insert("setUpJobs", {
          runId: id, setId: w.set, leafId: w.aces, kind: "checklist", status: "built", attempts: 2, updatedAt: rearmedAt + 1,
        });
      }
      return id;
    });

    await t.mutation(internal.setUp.continueGo, { runId, rearmedAt });

    // Nothing was requeued (every job is newer than the re-arm), so there is no next page to run:
    // a next page here would read the same jobs, requeue none, and schedule itself again.
    expect((await jobStatuses(t)).filter((s) => s === "queued")).toHaveLength(0);
    expect((await scheduled(t)).filter((j) => j.name === "setUp:continueGo")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// NEO-791 — a set with no Base: eligibility, the source's job, and go's refusals.
// ---------------------------------------------------------------------------

describe("NEO-791: a set with no Base", () => {
  /** The no-Base world, with Silver Wave picked as the Parallels type's source (or not). */
  async function noBaseWorld(t: T, opts: { pick?: "silver" | "bronze" | "none"; subtreeCardCount?: number } = {}) {
    const w = await seedWorld(t, { withBase: false, subtreeCardCount: opts.subtreeCardCount ?? 0 });
    const pick = opts.pick ?? "silver";
    if (pick !== "none") {
      await t.run(async (ctx) =>
        ctx.db.patch(w.parallels, { parallelSourceId: pick === "silver" ? w.silver : w.bronze }),
      );
    }
    return w;
  }
  const go = (t: T, w: World) => asAdmin(t).mutation(api.setUp.go, { setId: w.set });
  const statuses = async (t: T, w: World) =>
    Object.fromEntries((await jobsOf(t, w.set)).map((r) => [r.name, [r.kind, r.status]]));

  describe("eligibility", () => {
    test("a set with no variant type at all is not eligible, even at zero cards", async () => {
      const t = convexTest(schema, modules);
      const w = await noBaseWorld(t);
      await t.run(async (ctx) => {
        await ctx.db.delete(w.inserts);
        await ctx.db.delete(w.parallels);
      });
      expect((await eligibilityOf(t, w)).eligible).toBe(false);
      await expect(go(t, w)).rejects.toThrow(NOT_A_NEW_SET);
    });

    test("a zero-card set with no Base but its types is eligible and does not link", async () => {
      const t = convexTest(schema, modules);
      const w = await noBaseWorld(t);
      expect(await eligibilityOf(t, w)).toEqual({ eligible: true, hasRun: false, linking: false });
    });

    test("a no-Base set that holds cards is not eligible", async () => {
      const t = convexTest(schema, modules);
      const w = await noBaseWorld(t, { subtreeCardCount: 3 });
      expect((await eligibilityOf(t, w)).eligible).toBe(false);
    });

    test("a no-Base set whose card count is unknown is not eligible", async () => {
      const t = convexTest(schema, modules);
      const w = await seedWorld(t, { withBase: false, subtreeCardCount: null });
      expect((await eligibilityOf(t, w)).eligible).toBe(false);
    });

    test("several Bases at zero cards are still not eligible", async () => {
      const t = convexTest(schema, modules);
      const w = await seedWorld(t);
      await t.run(async (ctx) =>
        ctx.db.insert("selectorOptions", {
          level: "variantType",
          value: "Bases",
          parentId: w.set,
          platformData: {},
          children: [],
          lastUpdated: SENTINEL,
        }),
      );
      expect((await eligibilityOf(t, w)).eligible).toBe(false);
    });
  });

  describe("enqueueLeaves", () => {
    test("the picked parallel gets a checklist job, its siblings parallel jobs", async () => {
      const t = convexTest(schema, modules);
      const w = await noBaseWorld(t, { pick: "silver" });
      await go(t, w);
      const rows = await jobsOf(t, w.set);
      expect(byName(rows, "Silver Wave")).toMatchObject({ kind: "checklist", level: "insert" });
      expect(byName(rows, "Bronze Wave")).toMatchObject({ kind: "parallel", level: "insert" });
      // The sibling reads the picked parallel; the picked one reads nothing.
      expect(byName(rows, "Bronze Wave").sourceLeafId).toBe(w.silver);
      expect(byName(rows, "Silver Wave").sourceLeafId).toBeUndefined();
      // Inserts and an insert's own parallel are untouched by the pick.
      expect(byName(rows, "Aces")).toMatchObject({ kind: "checklist" });
      expect(byName(rows, "Gold")).toMatchObject({ kind: "parallel", level: "parallel" });
    });

    test("the chosen one is whichever the pick names, not the first row", async () => {
      const t = convexTest(schema, modules);
      const w = await noBaseWorld(t, { pick: "bronze" });
      await go(t, w);
      const rows = await jobsOf(t, w.set);
      expect(byName(rows, "Bronze Wave").kind).toBe("checklist");
      expect(byName(rows, "Silver Wave").kind).toBe("parallel");
    });

    test("a set with a Base ignores a stale pick: every base parallel stays a parallel job", async () => {
      const t = convexTest(schema, modules);
      const w = await seedWorld(t);
      await t.run(async (ctx) => ctx.db.patch(w.parallels, { parallelSourceId: w.silver }));
      await go(t, w);
      const rows = await jobsOf(t, w.set);
      expect(byName(rows, "Silver Wave").kind).toBe("parallel");
      expect(byName(rows, "Silver Wave").sourceLeafId).toBe(w.base);
    });

    test("a sibling waits on the picked parallel's job and starts once it is built and tidy", async () => {
      const t = convexTest(schema, modules);
      const w = await noBaseWorld(t);
      await go(t, w);
      const rows = await jobsOf(t, w.set);
      const claim = (name: string) =>
        asAdmin(t).mutation(api.setUp.claim, { jobId: byName(rows, name).jobId });
      expect(await claim("Bronze Wave")).toEqual({ claimed: false, reason: "waitingOnSource" });
      await markBuilt(t, byName(rows, "Silver Wave").jobId);
      await addCard(t, w, w.silver);
      expect(await claim("Bronze Wave")).toMatchObject({ claimed: true, kind: "parallel" });
    });

    test("skipping the picked parallel's failed job skips its siblings with it", async () => {
      const t = convexTest(schema, modules);
      const w = await noBaseWorld(t);
      await go(t, w);
      const silver = byName(await jobsOf(t, w.set), "Silver Wave");
      await t.run(async (ctx) =>
        ctx.db.patch(silver.jobId, { status: "failed", failure: "BSC would not answer.", attempts: 1 }),
      );
      await asAdmin(t).mutation(api.setUp.skip, { jobId: silver.jobId });
      const s = await statuses(t, w);
      expect(s["Silver Wave"]).toEqual(["checklist", "skipped"]);
      expect(s["Bronze Wave"]).toEqual(["parallel", "skipped"]);
      expect(s["Aces"]).toEqual(["checklist", "queued"]);
    });
  });

  describe("go", () => {
    test("refuses while a Parallel type with rows has no pick, and writes no run and no job", async () => {
      const t = convexTest(schema, modules);
      const w = await noBaseWorld(t, { pick: "none" });
      await expect(go(t, w)).rejects.toThrow(PICK_PARALLEL_SOURCE_FIRST);
      expect(await runOf(t, w)).toBeNull();
      expect(await t.run(async (ctx) => (await ctx.db.query("setUpJobs").collect()).length)).toBe(0);
      expect(await scheduled(t)).toEqual([]);
    });

    test("a pick that sits under another type reads as none and is refused", async () => {
      const t = convexTest(schema, modules);
      const w = await noBaseWorld(t, { pick: "none" });
      await t.run(async (ctx) => ctx.db.patch(w.parallels, { parallelSourceId: w.aces }));
      await expect(go(t, w)).rejects.toThrow(PICK_PARALLEL_SOURCE_FIRST);
    });

    test("a pick whose row is gone reads as none and is refused", async () => {
      const t = convexTest(schema, modules);
      const w = await noBaseWorld(t);
      await t.run(async (ctx) => ctx.db.delete(w.silver));
      // Bronze remains, so the type still holds rows but the pick is dead.
      await expect(go(t, w)).rejects.toThrow(PICK_PARALLEL_SOURCE_FIRST);
    });

    test("goes through once the pick is made", async () => {
      const t = convexTest(schema, modules);
      const w = await noBaseWorld(t, { pick: "none" });
      await expect(go(t, w)).rejects.toThrow(PICK_PARALLEL_SOURCE_FIRST);
      await t.run(async (ctx) => ctx.db.patch(w.parallels, { parallelSourceId: w.silver }));
      await expect(go(t, w)).resolves.toMatchObject({ created: 5 });
    });

    test("an empty Parallel type needs no pick", async () => {
      const t = convexTest(schema, modules);
      const w = await noBaseWorld(t, { pick: "none" });
      await t.run(async (ctx) => {
        await ctx.db.delete(w.silver);
        await ctx.db.delete(w.bronze);
      });
      await expect(go(t, w)).resolves.toMatchObject({ created: 3 });
    });

    test("a set with a Base needs no pick for its Parallel type", async () => {
      const t = convexTest(schema, modules);
      const w = await seedWorld(t);
      await expect(go(t, w)).resolves.toMatchObject({ created: 6 });
    });

    test("refuses a set with nothing to build, rolling back the run", async () => {
      const t = convexTest(schema, modules);
      const w = await seedWorld(t, { withBase: false });
      await t.run(async (ctx) => {
        for (const id of [w.aces, w.zeds, w.silver, w.bronze]) await ctx.db.delete(id);
        await ctx.db.delete(w.gold);
      });
      await expect(go(t, w)).rejects.toThrow(NOTHING_TO_BUILD);
      expect(await runOf(t, w)).toBeNull();
      expect(await scheduled(t)).toEqual([]);
    });

    test("a repeat call on a run that already has jobs is not refused as nothing to build", async () => {
      const t = convexTest(schema, modules);
      const w = await noBaseWorld(t);
      await go(t, w);
      await expect(go(t, w)).resolves.toMatchObject({ created: 0 });
    });
  });
});

describe("usage events (NEO-787)", () => {
  beforeEach(usageEventEnvOn);
  afterEach(usageEventEnvOff);

  test("set_built is sent when the last job builds, not before", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    const rows = await jobsOf(t, w.set);
    for (const row of rows.slice(1)) await markBuilt(t, row.jobId);
    await t.run(async (ctx) => ctx.db.patch(rows[1].jobId, { status: "failed", failure: "no" }));
    const claim = await asAdmin(t).mutation(api.setUp.claim, { jobId: rows[0].jobId });
    expect(claim).toMatchObject({ claimed: true });
    await asAdmin(t).mutation(api.setUp.report, { jobId: rows[0].jobId, outcome: { kind: "built" } });
    expect(await scheduledUsageEvents(t, "set_built")).toEqual([]);
    await t.run(async (ctx) => ctx.db.patch(rows[1].jobId, { status: "queued" }));
    await asAdmin(t).mutation(api.setUp.claim, { jobId: rows[1].jobId });
    await asAdmin(t).mutation(api.setUp.report, { jobId: rows[1].jobId, outcome: { kind: "built" } });
    const sent = await scheduledUsageEvents(t, "set_built");
    expect(sent).toHaveLength(1);
    expect(sent[0].properties).toMatchObject({ mode: "build", jobs: rows.length });
  });

  test("set_built is sent when a skip finishes the run", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    const rows = await jobsOf(t, w.set);
    const failed = rows[0];
    for (const row of rows.slice(1)) await markBuilt(t, row.jobId);
    await t.run(async (ctx) => ctx.db.patch(failed.jobId, { status: "failed", failure: "no", attempts: 1 }));
    await asAdmin(t).mutation(api.setUp.skip, { jobId: failed.jobId });
    expect(await scheduledUsageEvents(t, "set_built")).toHaveLength(1);
  });
});
