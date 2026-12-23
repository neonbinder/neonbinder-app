/**
 * NEO-906 (1b) — the open pass on the server.
 *
 * `tidyOpenPass.runLeaf` runs the SAME `runOpenPass` the browser runs, with the
 * server's memory. These tests drive the browser's side as the web does (its
 * `WalkMemory`, its hooks' calls through the public functions, its rows read
 * from `getCardChecklist`) on one world, and `runLeaf` on an identical one, and
 * hold the two to the same links and the same queued lookups. `runSet`'s cursor
 * and budget are pinned beside them.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import { addPlayer, addTeam, printCard, seedTidyWorld } from "../lib/testing/tidy-world";
import { normalizeEntityName } from "../lib/entities/normalize-name";
import { careerGapPairs, careerGapsByCardFrom } from "./lib/careerGapPairs";
import { walkOrder } from "./lib/tidyWalkOrder";
import { titleDropsOf } from "./features/cardAttention";
import { leafDefaultPrintRun } from "./features/cardAttentionLive";
import { tagMapFromRows } from "./lib/attributeTags";
import {
  WalkMemory,
  runOpenPass as webRunOpenPass,
} from "../components/SetSelector/tidy/walk-memory";

// Faults the tests switch on: the server's own calls (what `tidyOpenPass.ts` imports) throw on
// demand. The browser's path reaches the same functions through the module's own references,
// which a mock of the module's exports does not touch, so the two worlds stay comparable.
const faults = vi.hoisted(() => ({
  facts: false,
  /** `loadLeafChecklistCards` throws for this leaf from its `from`th call on (1 = the first read). */
  leaf: null as { id: string; from: number } | null,
  leafCalls: 0,
  enqueueName: null as string | null,
}));
vi.mock("./selectorOptions", async (importOriginal) => {
  const original = await importOriginal<typeof import("./selectorOptions")>();
  return {
    ...original,
    tidyLeafFactsImpl: (...args: Parameters<typeof original.tidyLeafFactsImpl>) => {
      if (faults.facts) throw new Error("facts are down");
      return original.tidyLeafFactsImpl(...args);
    },
    loadLeafChecklistCards: (...args: Parameters<typeof original.loadLeafChecklistCards>) => {
      if (faults.leaf !== null && (args[1] as string) === faults.leaf.id) {
        faults.leafCalls += 1;
        if (faults.leafCalls >= faults.leaf.from) throw new Error("leaf is too big");
      }
      return original.loadLeafChecklistCards(...args);
    },
  };
});
// Every enqueue (the browser's public one and the server's) normalises each name through this.
vi.mock("./tidyNames", async (importOriginal) => {
  const original = await importOriginal<typeof import("./tidyNames")>();
  return {
    ...original,
    nameAndKey: (raw: string) => {
      if (faults.enqueueName !== null && raw === faults.enqueueName) throw new Error("enqueue is down");
      return original.nameAndKey(raw);
    },
  };
});

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_open_pass_admin", role: "admin" };
const MEMBER = { subject: "user_open_pass_member" };
type T = ReturnType<typeof convexTest>;
type Sel = Id<"selectorOptions">;

const live: T[] = [];
const newT = () => {
  const t = convexTest(schema, modules);
  live.push(t);
  return t;
};
beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  // Hold every `runAfter` (the lookup pool hand-off, the reap): they are inspected, never run.
  vi.useFakeTimers({ toFake: ["setTimeout"] });
});
afterEach(async () => {
  faults.facts = false;
  faults.leaf = null;
  faults.leafCalls = 0;
  faults.enqueueName = null;
  // Cancel before the real timers come back (a held job would hang the drain).
  for (const t of live.splice(0)) await cancelScheduled(t);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/**
 * One set with three card-bearing leaves. The Base leaf holds: a name one player
 * answers to (links by itself), a name two players answer to that the set already
 * answered on another card (the set pick), a name no player has and a team name no
 * team has (both queued for lookup). The Insert leaf holds one more lone-match name.
 */
async function seed(t: T) {
  return t.run(async (ctx) => {
    const w = await seedTidyWorld(ctx);
    await ctx.db.patch(w.set, { children: [w.base, w.insert, w.parallel] });
    const gwynn = await addPlayer(ctx, w, "Tony Gwynn", [{ teamId: w.padres, fromYear: 1982, toYear: 2001 }]);
    const padresBo = await addPlayer(ctx, w, "Bo Jackson", [{ teamId: w.padres, fromYear: 2020, toYear: 2025 }]);
    await addPlayer(ctx, w, "Bo Jackson", [{ teamId: w.mets, fromYear: 2020, toYear: 2025 }]);
    const cards = {
      lone: await printCard(ctx, w, { number: "1", pendingPlayerNames: ["Tony Gwynn"] }),
      setPick: await printCard(ctx, w, { number: "2", pendingPlayerNames: ["Bo Jackson"] }),
      answered: await printCard(ctx, w, {
        number: "3",
        extra: { playerIds: [padresBo], playerLinks: [{ playerId: padresBo, nameOnCard: "Bo Jackson" }] },
      }),
      unknownPlayer: await printCard(ctx, w, { number: "4", pendingPlayerNames: ["Nobody Known"] }),
      unknownTeam: await printCard(ctx, w, {
        number: "5",
        extra: { playerIds: [gwynn], playerLinks: [{ playerId: gwynn, nameOnCard: "Tony Gwynn" }] },
        pendingTeamNames: ["Mystery Team"],
      }),
      insert: await printCard(ctx, w, { leaf: w.insert, number: "I1", pendingPlayerNames: ["Tony Gwynn"] }),
    };
    return {
      w: {
        base: w.base,
        insert: w.insert,
        parallel: w.parallel,
        set: w.set,
        sport: w.sport,
        year: w.year,
        league: w.league,
      },
      cards,
    };
  });
}

/** What the open pass changes, by card number and name, so two worlds compare without their ids. */
async function snapshot(t: T) {
  return t.run(async (ctx) => {
    const names = new Map<string, string>();
    for (const p of await ctx.db.query("players").collect()) names.set(p._id as string, p.name);
    const cards = (await ctx.db.query("cardChecklist").collect())
      .map((c) => ({
        number: c.cardNumber,
        pendingPlayers: [...(c.pendingPlayerNames ?? [])].sort(),
        pendingTeams: [...(c.pendingTeamNames ?? [])].sort(),
        players: (c.playerLinks ?? []).map((l) => `${l.nameOnCard}=>${names.get(l.playerId as string)}`).sort(),
      }))
      .sort((a, b) => a.number.localeCompare(b.number));
    const lookups = (await ctx.db.query("tidyLookups").collect())
      .map((r) => `${r.kind}|${r.nameKey}|${r.status}`)
      .sort();
    return { cards, lookups };
  });
}

/** The browser's open pass, driven as `useOpenPass` drives it: its memory, its rows, the public functions. */
async function runInBrowser(t: T, leafId: Sel) {
  const asAdmin = t.withIdentity(ADMIN);
  const readRows = async () => {
    const rows = await asAdmin.query(api.selectorOptions.getCardChecklist, { selectorOptionId: leafId });
    return rows;
  };
  const sportId = await t.run(async (ctx) => {
    let at: Id<"selectorOptions"> | undefined = leafId;
    while (at) {
      const row: { level: string; parentId?: Id<"selectorOptions"> } | null = await ctx.db.get(at);
      if (!row) return undefined;
      if (row.level === "sport") return at;
      at = row.parentId;
    }
    return undefined;
  });

  // The walk's order of events: settle when a card waits, the facts, then the pass.
  await asAdmin.action(api.tidySettleTeamNames.settleTeamNames, { leafId });
  const memory = new WalkMemory();
  memory.setLeaf(leafId);
  memory.loadFacts(() => asAdmin.action(api.selectorOptions.tidyLeafFacts, { selectorOptionId: leafId }));
  for (let i = 0; i < 200 && !memory.factsSettled(); i += 1) await t.run(async () => {});
  expect(memory.factsSettled()).toBe(true);

  let rows = await readRows();
  const gaps = careerGapsByCardFrom(
    rows,
    careerGapPairs(rows).length > 0
      ? await asAdmin.query(api.careerCoverage.careerGaps, { pairs: careerGapPairs(rows) })
      : [],
  );
  const leaf = await asAdmin.query(api.selectorOptions.getSelectorOptionById, { id: leafId });
  const knownTags = tagMapFromRows(await asAdmin.query(api.attributeTags.list, {}));
  const order = walkOrder(rows, gaps, undefined, {
    leafId: leafId as string,
    printRun: leafDefaultPrintRun(leaf?.features),
    titleDrops: leaf ? titleDropsOf(leaf.metadata) : undefined,
    knownTags,
  });
  const pinkIds = order.filter((e) => e.attention.level === "fix").map((e) => e.row._id as string);
  let map = new Map(rows.map((r) => [r._id as string, r]));
  // The browser's rows are live: they reflect every write by the time its tick fires.
  const refreshed = async <R,>(p: Promise<R>): Promise<R> => {
    const out = await p;
    rows = await readRows();
    map = new Map(rows.map((r) => [r._id as string, r]));
    return out;
  };
  await webRunOpenPass(memory, {
    leafId,
    setSportId: sportId,
    cardIds: pinkIds,
    rows: () => map,
    link: (cards) => refreshed(asAdmin.mutation(api.tidyCards.linkOnOpenCards, { cards })),
    linkSetPicks: (args) => refreshed(asAdmin.action(api.tidyCards.linkSetPicks, args)),
    io: {
      enqueue: (args) => refreshed(asAdmin.mutation(api.tidyLookups.enqueue, args)),
      retry: (args) => asAdmin.mutation(api.tidyLookups.retry, args),
      runNow: (args) => asAdmin.action(api.tidyLookups.runNow, args),
    },
    onLinked: () => {},
    // The rows above are already read after every write: nothing is left for the tick to wait on.
    tick: async () => {},
  });
  return { pinkIds };
}

describe("runLeaf: the browser's open pass, on the server", () => {
  test("makes the same links and queues the same lookups as the browser's pass on the same leaf", async () => {
    const browserT = newT();
    const serverT = newT();
    const browserWorld = await seed(browserT);
    const serverWorld = await seed(serverT);
    const before = await snapshot(serverT);

    const { pinkIds } = await runInBrowser(browserT, browserWorld.w.base);
    const out = await serverT.withIdentity(ADMIN).action(api.tidyOpenPass.runLeaf, { leafId: serverWorld.w.base });

    const browser = await snapshot(browserT);
    const server = await snapshot(serverT);
    expect(server).toEqual(browser);

    // The pass did real work (the comparison is not two empty worlds).
    expect(server).not.toEqual(before);
    const byNumber = (s: typeof server, n: string) => s.cards.find((c) => c.number === n)!;
    expect(byNumber(server, "1").players).toEqual(["Tony Gwynn=>Tony Gwynn"]);
    expect(byNumber(server, "1").pendingPlayers).toEqual([]);
    expect(byNumber(server, "2").players).toEqual(["Bo Jackson=>Bo Jackson"]); // the set pick
    expect(byNumber(server, "2").pendingPlayers).toEqual([]);
    expect(server.lookups).toEqual(
      expect.arrayContaining([
        "player|known nobody|queued",
        "team|mystery team|queued",
      ]),
    );
    // The Insert leaf was not asked.
    expect(byNumber(server, "I1").pendingPlayers).toEqual(["Tony Gwynn"]);

    // The summary says what happened.
    expect(out).toEqual({
      leafId: serverWorld.w.base,
      pink: pinkIds.length,
      settled: 0,
      facts: "ready",
      cardsLinked: expect.any(Number),
      lookupsQueued: server.lookups.length,
      failed: false,
    });
    expect(out.cardsLinked).toBeGreaterThanOrEqual(1);
  });

  test("a lookup enqueue that fails leaves the browser's world and the server's the same", async () => {
    faults.enqueueName = "Nobody Known";
    const browserT = newT();
    const serverT = newT();
    const browserWorld = await seed(browserT);
    const serverWorld = await seed(serverT);

    await runInBrowser(browserT, browserWorld.w.base);
    const out = await serverT.withIdentity(ADMIN).action(api.tidyOpenPass.runLeaf, { leafId: serverWorld.w.base });

    const browser = await snapshot(browserT);
    const server = await snapshot(serverT);
    expect(server).toEqual(browser);
    // Nothing queued (the failed call held every name of the leaf's batch), and the links stand.
    expect(server.lookups).toEqual([]);
    expect(server.cards.find((c) => c.number === "1")!.players).toEqual(["Tony Gwynn=>Tony Gwynn"]);
    expect(server.cards.find((c) => c.number === "4")!.pendingPlayers).toEqual(["Nobody Known"]);
    expect(out.failed).toBe(false);
    expect(out.lookupsQueued).toBe(0);
  });

  test("a second pass finds nothing left to link and leaves the cards as they are", async () => {
    const t = newT();
    const world = await seed(t);
    const asAdmin = t.withIdentity(ADMIN);
    await asAdmin.action(api.tidyOpenPass.runLeaf, { leafId: world.w.base });
    const once = await snapshot(t);
    const again = await asAdmin.action(api.tidyOpenPass.runLeaf, { leafId: world.w.base });
    expect(await snapshot(t)).toEqual(once);
    expect(again.cardsLinked).toBe(0);
    expect(again.failed).toBe(false);
  });

  test("runLeafAs runs the same pass for a named user", async () => {
    const t = newT();
    const world = await seed(t);
    const out = await t.action(internal.tidyOpenPass.runLeafAs, {
      userId: ADMIN.subject,
      leafId: world.w.base,
    });
    expect(out.failed).toBe(false);
    const snap = await snapshot(t);
    expect(snap.cards.find((c) => c.number === "1")!.players).toEqual(["Tony Gwynn=>Tony Gwynn"]);
  });

  test("a facts call that throws still links the lone-match names and holds nothing back", async () => {
    faults.facts = true;
    const t = newT();
    const world = await seed(t);
    const out = await t.withIdentity(ADMIN).action(api.tidyOpenPass.runLeaf, { leafId: world.w.base });
    expect(out.facts).toBe("failed");
    expect(out.failed).toBe(false);
    expect(out.cardsLinked).toBeGreaterThanOrEqual(1);
    const snap = await snapshot(t);
    expect(snap.cards.find((c) => c.number === "1")!.players).toEqual(["Tony Gwynn=>Tony Gwynn"]);
    // The names nobody knows are still queued for lookup.
    expect(snap.lookups).toEqual(
      expect.arrayContaining(["player|known nobody|queued", "team|mystery team|queued"]),
    );
  });

  test("a leaf whose reads throw (over the card cap) is refused: only runSet turns a throw into failed", async () => {
    const t = newT();
    const world = await seed(t);
    faults.leaf = { id: world.w.base as string, from: 1 };
    await expect(
      t.withIdentity(ADMIN).action(api.tidyOpenPass.runLeaf, { leafId: world.w.base }),
    ).rejects.toThrow(/leaf is too big/);
    await expect(
      t.action(internal.tidyOpenPass.runLeafAs, { userId: ADMIN.subject, leafId: world.w.base }),
    ).rejects.toThrow(/leaf is too big/);
  });

  test("a leaf that is gone is refused", async () => {
    const t = newT();
    const world = await seed(t);
    await t.run((ctx) => ctx.db.delete(world.w.parallel));
    await expect(
      t.withIdentity(ADMIN).action(api.tidyOpenPass.runLeaf, { leafId: world.w.parallel }),
    ).rejects.toThrow(/gone/i);
  });

  test("a signed-in non-admin is refused before anything is read", async () => {
    const t = newT();
    const world = await seed(t);
    const before = await snapshot(t);
    await expect(
      t.withIdentity(MEMBER).action(api.tidyOpenPass.runLeaf, { leafId: world.w.base }),
    ).rejects.toThrow(/admin access required/i);
    expect(await snapshot(t)).toEqual(before);
  });
});

describe("runSet: the set's card-bearing leaves, a budget and a cursor", () => {
  test("one call with the default budget runs every leaf and is complete", async () => {
    const t = newT();
    const world = await seed(t);
    const out = await t.withIdentity(ADMIN).action(api.tidyOpenPass.runSet, { setId: world.w.set });
    expect(out.complete).toBe(true);
    expect(out.continueCursor).toBeNull();
    expect(out.leaves.map((l) => l.leafId)).toEqual([world.w.base, world.w.insert, world.w.parallel]);
    expect(out.leaves.every((l) => !l.failed)).toBe(true);
    const snap = await snapshot(t);
    // The Insert leaf's card was reached too.
    expect(snap.cards.find((c) => c.number === "I1")!.players).toEqual(["Tony Gwynn=>Tony Gwynn"]);
  });

  test("a public caller's budgetMs is clamped up to 5 s: asking for none still walks every leaf (NEO-928)", async () => {
    const t = newT();
    const world = await seed(t);
    const out = await t
      .withIdentity(ADMIN)
      .action(api.tidyOpenPass.runSet, { setId: world.w.set, budgetMs: 0 });
    // The internal runSetAs honours budgetMs: 0 (one leaf a call); the public action clamps it.
    expect(out.complete).toBe(true);
    expect(out.leaves).toHaveLength(3);
  });

  test("a spent budget stops after one leaf and the cursor carries on from the next", async () => {
    const t = newT();
    const world = await seed(t);
    const seen: Array<Id<"selectorOptions">> = [];
    let cursor: string | undefined;
    let calls = 0;
    for (; calls < 10; calls += 1) {
      const out = await t.action(internal.tidyOpenPass.runSetAs, {
        userId: ADMIN.subject,
        setId: world.w.set,
        ...(cursor ? { cursor } : {}),
        budgetMs: 0,
      });
      // At least one leaf per call, so a spent budget never stalls the walk.
      expect(out.leaves).toHaveLength(1);
      seen.push(out.leaves[0].leafId);
      if (out.complete) {
        expect(out.continueCursor).toBeNull();
        break;
      }
      expect(out.continueCursor).toBe(out.leaves[0].leafId);
      cursor = out.continueCursor!;
    }
    expect(calls).toBe(2);
    expect(seen).toEqual([world.w.base, world.w.insert, world.w.parallel]);
  });

  test("a cursor naming no leaf starts the set over; a repeated pass changes nothing", async () => {
    const t = newT();
    const world = await seed(t);
    const asAdmin = t.withIdentity(ADMIN);
    await asAdmin.action(api.tidyOpenPass.runSet, { setId: world.w.set });
    const once = await snapshot(t);
    const out = await asAdmin.action(api.tidyOpenPass.runSet, {
      setId: world.w.set,
      cursor: world.w.set as string,
    });
    expect(out.leaves).toHaveLength(3);
    expect(await snapshot(t)).toEqual(once);
  });

  test("a leaf that throws after its cards were read is that leaf's failed summary and runSet carries on to the next leaf", async () => {
    const t = newT();
    const world = await seed(t);
    // The leaf's cards read fine twice, then every read throws (whichever step makes it).
    faults.leaf = { id: world.w.base as string, from: 3 };
    const out = await t.withIdentity(ADMIN).action(api.tidyOpenPass.runSet, { setId: world.w.set });
    expect(out.complete).toBe(true);
    expect(out.leaves.map((l) => l.leafId)).toEqual([world.w.base, world.w.insert, world.w.parallel]);
    expect(out.leaves.map((l) => l.failed)).toEqual([true, false, false]);
    // The leaf's own cards were read first: the fault fired on a read after two good ones.
    expect(faults.leafCalls).toBeGreaterThanOrEqual(faults.leaf.from);
    // The leaf after the failed one was reached.
    const snap = await snapshot(t);
    expect(snap.cards.find((c) => c.number === "I1")!.players).toEqual(["Tony Gwynn=>Tony Gwynn"]);
  });

  test("a throw after settle linked a name keeps settle's count in the failed summary", async () => {
    const t = newT();
    const world = await seed(t);
    await t.run(async (ctx) => {
      const teamId = await addTeam(ctx, world.w, "Los Angeles", "Angels");
      await ctx.db.insert("teamAliases", {
        aliasNormalized: normalizeEntityName("LA Angels"),
        sportId: world.w.sport,
        teamId,
      });
      await printCard(ctx, world.w, { number: "9", pendingTeamNames: ["LA Angels"] });
    });
    // Read 1 is the start; the throw is the pass's first read of the cards, after settle.
    faults.leaf = { id: world.w.base as string, from: 2 };
    const out = await t.action(internal.tidyOpenPass.runSetAs, {
      userId: ADMIN.subject,
      setId: world.w.set,
      budgetMs: 0,
    });
    expect(out.leaves).toEqual([
      { leafId: world.w.base, pink: 0, settled: 1, facts: "ready", cardsLinked: 0, lookupsQueued: 0, failed: true },
    ]);
  });

  test("a leaf whose reads throw (over the card cap, deleted mid-run) is its failed summary and the cursor advances", async () => {
    const t = newT();
    const world = await seed(t);
    faults.leaf = { id: world.w.base as string, from: 1 };
    const first = await t.action(internal.tidyOpenPass.runSetAs, {
      userId: ADMIN.subject,
      setId: world.w.set,
      budgetMs: 0,
    });
    expect(first.leaves).toEqual([
      { leafId: world.w.base, pink: 0, settled: 0, facts: "failed", cardsLinked: 0, lookupsQueued: 0, failed: true },
    ]);
    expect(first.complete).toBe(false);
    expect(first.continueCursor).toBe(world.w.base);
    const rest = await t.action(internal.tidyOpenPass.runSetAs, {
      userId: ADMIN.subject,
      setId: world.w.set,
      cursor: first.continueCursor!,
    });
    expect(rest.complete).toBe(true);
    expect(rest.leaves.map((l) => [l.leafId, l.failed])).toEqual([
      [world.w.insert, false],
      [world.w.parallel, false],
    ]);
  });

  test("a year or a sport id is refused: it is not a set", async () => {
    const t = newT();
    const world = await seed(t);
    const asAdmin = t.withIdentity(ADMIN);
    for (const id of [world.w.year, world.w.sport]) {
      await expect(asAdmin.action(api.tidyOpenPass.runSet, { setId: id })).rejects.toThrow(/pick a set/i);
      await expect(
        t.action(internal.tidyOpenPass.runSetAs, { userId: ADMIN.subject, setId: id }),
      ).rejects.toThrow(/pick a set/i);
    }
  });

  test("a signed-in non-admin is refused", async () => {
    const t = newT();
    const world = await seed(t);
    await expect(
      t.withIdentity(MEMBER).action(api.tidyOpenPass.runSet, { setId: world.w.set }),
    ).rejects.toThrow(/admin access required/i);
  });
});
