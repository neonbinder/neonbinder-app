/**
 * NEO-1122 — a source's last team lookup wakes its held parallels (`setUpWake`), with no page open.
 *
 * Driven through the lane's real completion (`bscTeamPool.onBscTeamCheckComplete`): the item itself
 * writes the card before it completes, so each step here stamps the card and then completes it.
 * Scheduled functions stay pending (fake setTimeout), so a test counts the pumps asked for.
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

const pumps = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter(
      (f) => f.name === "setUpExecutor:pump" && f.state.kind === "pending",
    ),
  );

const answer = (t: T, card: Card) =>
  t.run(async (ctx) =>
    ctx.db.patch(card, {
      teamCheckDoneAt: NOW,
      teamCheckOutcome: "answered" as const,
      // No team on this card, and ruled so: not pink, so the source holds nothing back.
      teamNoneConfirmedAt: NOW,
    }),
  );

const complete = (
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
});
