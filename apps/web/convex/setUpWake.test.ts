/**
 * NEO-1122 — a source's last team lookup wakes its held parallels (`setUpWake`), with no page open.
 *
 * Driven through the lane's real completion (`bscTeamPool.onBscTeamCheckComplete`): the item itself
 * writes the card before it completes, so each step here stamps the card and then completes it, then
 * runs the wake the completion scheduled. Scheduled functions stay pending (fake setTimeout), so a
 * test counts the pumps asked for.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { bscTeamPool, BSC_TEAM_CHECK_MAX_PASSES } from "./bscTeamPool";
import { wakeSetUpRunAfterTeamLookup } from "./setUpWake";
import { HELD_WINDOW_MS } from "./lib/setUpRunState";
import { insertTestCard } from "../lib/testing/card-row";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

/** The pump ask throws while this is on: a wake that fails. */
const pumpFails = vi.hoisted(() => ({ on: false }));
vi.mock("./setUp", async (importOriginal) => {
  const real = await importOriginal<typeof import("./setUp")>();
  return {
    ...real,
    schedulePump: async (...args: Parameters<typeof real.schedulePump>) => {
      if (pumpFails.on) throw new Error("the pump could not be asked");
      return real.schedulePump(...args);
    },
  };
});

const NOW = 1_800_000_000_000;
/** The run last moved long ago: the pump's own 10-second re-checks are over. */
const STALE = NOW - 2 * HELD_WINDOW_MS;

type T = ReturnType<typeof convexTest>;
type SO = Id<"selectorOptions">;
type Card = Id<"cardChecklist">;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(NOW);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(bscTeamPool, "enqueueAction").mockResolvedValue("work" as never);
});
afterEach(() => {
  pumpFails.on = false;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

type Opts = {
  cards?: number;
  run?: boolean;
  sourceStatus?: "built" | "building";
  parallelStatus?: "queued" | "built";
  actor?: boolean;
};

/** A set with a built Base (`cards` cards, all waiting on a lookup) and one queued parallel. */
async function seed(t: T, opts: Opts = {}) {
  return t.run(async (ctx) => {
    const row = (
      level: "sport" | "year" | "setName" | "variantType" | "insert",
      value: string,
      parentId?: SO,
    ) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        ...(parentId ? { parentId } : {}),
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
    const sport = await row("sport", "Baseball");
    const year = await row("year", "2024", sport);
    const set = await row("setName", "Chrome", year);
    const base = await row("variantType", "Base", set);
    const parallels = await row("variantType", "Parallels", set);
    const silver = await row("insert", "Silver Wave", parallels);
    await ctx.db.patch(set, { children: [base, parallels] });
    await ctx.db.patch(parallels, { children: [silver] });
    const cards: Card[] = [];
    for (let n = 1; n <= (opts.cards ?? 3); n += 1) {
      cards.push(
        await insertTestCard(ctx, {
          selectorOptionId: base,
          cardNumber: String(n),
          cardName: `Card ${n}`,
          platformData: { bsc: { ref: `bsc-${n}`, src: "b0" } },
          sortOrder: n,
          lastUpdated: NOW,
        }),
      );
    }
    if (opts.run === false) return { set, base, silver, cards };
    const runId = await ctx.db.insert("setUpRuns", {
      setId: set,
      startedByUserId: "admin_neo1122",
      startedAt: STALE,
      lastActivityAt: STALE,
      lastMovedAt: STALE,
      ...(opts.actor === false ? { actorCleared: true as const } : { actorUserId: "admin_neo1122" }),
    });
    const job = (leafId: SO, kind: "checklist" | "parallel", status: "queued" | "building" | "built") =>
      ctx.db.insert("setUpJobs", {
        runId,
        setId: set,
        leafId,
        kind,
        status,
        attempts: 0,
        updatedAt: STALE,
        ...(status === "building" ? { leaseExpiresAt: NOW + 60_000 } : {}),
      });
    await job(base, "checklist", opts.sourceStatus ?? "built");
    const silverJob = await job(silver, "parallel", opts.parallelStatus ?? "queued");
    return { set, base, silver, cards, runId, silverJob };
  });
}

const pending = (t: T, name: string) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter(
      (f) => f.name === name && f.state.kind === "pending",
    ),
  );
const pumps = (t: T) => pending(t, "setUpExecutor:pump");
const wakes = (t: T) => pending(t, "setUpWake:afterTeamLookup");

/** Runs each scheduled wake as its own transaction, as the scheduler does, and drops it. */
const runWakes = async (t: T) => {
  for (const wake of await wakes(t)) {
    await t.mutation(internal.setUpWake.afterTeamLookup, wake.args[0] as never);
    await t.run(async (ctx) => ctx.scheduler.cancel(wake._id));
  }
};

const answer = (t: T, card: Card) =>
  t.run(async (ctx) =>
    ctx.db.patch(card, {
      teamCheckDoneAt: NOW,
      teamCheckOutcome: "answered" as const,
      // No team on this card, and ruled so: not pink, so the source holds nothing back.
      teamNoneConfirmedAt: NOW,
    }),
  );

const completeOnly = (
  t: T,
  card: Card,
  result: Record<string, unknown> = { kind: "success", returnValue: { outcome: "answered" } },
  pass = 1,
) =>
  t.mutation(internal.bscTeamPool.onBscTeamCheckComplete, {
    workId: "work-1",
    context: { cardChecklistId: card, pass, firstQueuedAt: NOW },
    result,
  } as never);

/** The completion, then the wake it scheduled. */
const complete = async (
  t: T,
  card: Card,
  result?: Record<string, unknown>,
  pass?: number,
) => {
  await completeOnly(t, card, result, pass);
  await runWakes(t);
};

describe("a source's last team lookup wakes the run", () => {
  test("a lane of N cards makes one pump, on the last card, and the held parallel is claimed", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { cards: 6 });
    for (const card of w.cards.slice(0, -1)) {
      await answer(t, card);
      await complete(t, card);
      expect(await pumps(t)).toHaveLength(0);
    }
    await answer(t, w.cards.at(-1)!);
    await complete(t, w.cards.at(-1)!);
    expect(await pumps(t)).toHaveLength(1);

    const run = await t.run(async (ctx) => ctx.db.get(w.runId!));
    expect(run!.lastMovedAt).toBe(STALE);

    await t.mutation(internal.setUpExecutor.pump, { runId: w.runId! });
    const job = await t.run(async (ctx) => ctx.db.get(w.silverJob!));
    expect(job!.status).toBe("building");
  });

  test("giving up on the last card wakes it too", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { cards: 1 });
    await complete(t, w.cards[0], { kind: "failed", error: "x" }, BSC_TEAM_CHECK_MAX_PASSES);
    const card = await t.run(async (ctx) => ctx.db.get(w.cards[0]));
    expect(card!.teamCheckOutcome).toBe("gaveUp");
    expect(await pumps(t)).toHaveLength(1);
  });

  test("a wake that throws does not undo the give-up", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { cards: 1 });
    pumpFails.on = true;
    await completeOnly(t, w.cards[0], { kind: "failed", error: "x" }, BSC_TEAM_CHECK_MAX_PASSES);

    const card = await t.run(async (ctx) => ctx.db.get(w.cards[0]));
    expect(card!.teamCheckOutcome).toBe("gaveUp");
    expect(card!.teamCheckDoneAt).toBe(NOW);
    const [wake] = await wakes(t);
    await expect(
      t.mutation(internal.setUpWake.afterTeamLookup, wake.args[0] as never),
    ).rejects.toThrow("the pump could not be asked");
  });

  test("the completion only schedules the wake: it asks for no pump itself", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { cards: 1 });
    await answer(t, w.cards[0]);
    await completeOnly(t, w.cards[0]);
    expect(await wakes(t)).toHaveLength(1);
    expect(await pumps(t)).toHaveLength(0);
    await runWakes(t);
    expect(await pumps(t)).toHaveLength(1);
  });

  test("a card still waiting anywhere in the source holds the wake, whichever card finished", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { cards: 5 });
    for (const card of w.cards) await answer(t, card);
    const waiting = (card: Card, on: boolean) =>
      t.run(async (ctx) =>
        ctx.db.patch(card, {
          teamCheckDoneAt: on ? undefined : NOW,
          teamNoneConfirmedAt: on ? undefined : NOW,
        }),
      );
    for (const other of w.cards) {
      await waiting(other, true);
      for (const done of w.cards) await complete(t, done);
      expect(await pumps(t)).toHaveLength(0);
      await waiting(other, false);
    }
    await complete(t, w.cards[2]);
    expect(await pumps(t)).toHaveLength(1);
  });

  test("a card pushed back, retried or cancelled wakes nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { cards: 1 });
    await answer(t, w.cards[0]);
    await complete(t, w.cards[0], { kind: "failed", error: "x" }, 1);
    await complete(t, w.cards[0], {
      kind: "success",
      returnValue: { outcome: "deferred", until: NOW + 1_000 },
    });
    await complete(t, w.cards[0], { kind: "canceled" });
    expect(await wakes(t)).toHaveLength(0);
    expect(await pumps(t)).toHaveLength(0);
  });
});

describe("when there is nothing to wake", () => {
  test.each<[string, Opts]>([
    ["a set with no run", { run: false }],
    ["a source still building (its report pumps)", { sourceStatus: "building" }],
    ["a run with nothing queued", { parallelStatus: "built" }],
    ["a run with nobody to act as", { actor: false }],
  ])("%s schedules nothing", async (_name, opts) => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { cards: 1, ...opts });
    await answer(t, w.cards[0]);
    await complete(t, w.cards[0]);
    expect(await pumps(t)).toHaveLength(0);
  });

  test("a card that is gone schedules nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { cards: 1 });
    await t.run(async (ctx) => ctx.db.delete(w.cards[0]));
    await complete(t, w.cards[0], { kind: "success", returnValue: { outcome: "notNeeded" } });
    expect(await pumps(t)).toHaveLength(0);
  });
});

/** Documents the wake reads: it runs at the end of every team lookup. */
describe("the added reads", () => {
  const documentsRead = (t: T, card: Card) =>
    t.run(async (ctx) => {
      const before = (await ctx.meta.getTransactionMetrics()).documentsRead.used;
      await wakeSetUpRunAfterTeamLookup(ctx, card);
      return (await ctx.meta.getTransactionMetrics()).documentsRead.used - before;
    });

  test("no run: the card alone", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { cards: 20, run: false });
    await answer(t, w.cards[0]);
    expect(await documentsRead(t, w.cards[0])).toBe(1);
  });

  test("mid-lane: the card, two jobs, the run and one waiting card", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { cards: 20 });
    await answer(t, w.cards[0]);
    expect(await documentsRead(t, w.cards[0])).toBe(5);
  });

  test("mid-lane with settled cards after the ones waiting: still one card", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { cards: 20 });
    for (const n of [0, 1, 2]) await answer(t, w.cards[n]);
    for (let n = 5; n < 20; n += 1) await answer(t, w.cards[n]);
    expect(await documentsRead(t, w.cards[2])).toBe(5);
  });

  test("one old card waiting behind newer settled ones: two cards, not all of them", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { cards: 20 });
    for (const card of w.cards.slice(1)) await answer(t, card);
    // The card after the finished one (settled), then the source's first (waiting).
    expect(await documentsRead(t, w.cards[5])).toBe(6);
  });

  test("none waiting: every other card is read once, and one pump is asked for", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { cards: 20 });
    for (const card of w.cards) await answer(t, card);
    const reads = await documentsRead(t, w.cards[7]);
    // The card, two jobs, the run, the 19 others, and the pump ask's own read of the run.
    expect(reads).toBeGreaterThanOrEqual(23);
    expect(reads).toBeLessThanOrEqual(26);
    expect(await pumps(t)).toHaveLength(1);
  });
});
