/**
 * NEO-681 (D7) — one build job, run the way the Set Builder runs it.
 *
 * The fakes stand in for Convex only; every decision (the stream gates,
 * `matchCardsNeeded`, `candidatesToPairingCards`, the attached sides) is the
 * production function, so a job that builds or parks here does so for the
 * reason the Set Builder would.
 */

import { describe, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import {
  awaitStreamedBatch,
  buildChecklistLeaf,
  buildParallelLeaf,
  commitConfirmedCards,
  convexLeafBuildDeps,
  HELD_REFUSALS,
  NO_SPORT_ON_SAVE,
  NO_SPORT_ON_SYNC,
  type CandidateBatch,
  type LeafBuildDeps,
  type ParallelBuildDeps,
} from "./leaf-build";
import { SOLO_STREAM_TIMEOUT_MESSAGE } from "../SetSelector/CardChecklist";
import type { PairingResult } from "../SetSelector/CardPairingModal";

const LEAF = "leaf1" as Id<"selectorOptions">;
const SPORT = "sport1" as Id<"selectorOptions">;
const FAST = { pollMs: 1, timeoutMs: 40 };

type Row = { _id?: string; level: string; value?: string; platformData: Record<string, Record<string, string>> };
const row = (level: string, platformData: Row["platformData"] = {}, _id?: string): Row => ({
  _id,
  level,
  value: level,
  platformData,
});
const BSC_CHAIN = [
  row("sport", { bsc: { b0: "baseball" } }, SPORT),
  row("year", { bsc: { b0: "2024" } }),
  row("setName", { bsc: { b0: "2024-topps" } }),
  row("variantType"),
];
const BOTH_CHAIN = [
  row("sport", { bsc: { b0: "baseball" }, sportlots: { s0: "1" } }, SPORT),
  row("year", { bsc: { b0: "2024" }, sportlots: { s0: "2024" } }),
  row("setName", { bsc: { b0: "2024-topps" } }),
  row("variantType", { sportlots: { s0: "884412" } }),
];

const single = (n: string, name: string, over: Record<string, unknown> = {}) => ({
  _id: `c${n}`,
  cardNumber: n,
  cardName: name,
  players: [name],
  bucket: "bscOnly" as const,
  platformData: { bsc: { ref: `bsc-${n}`, setId: "2024-topps" } },
  ...over,
});
const pair = (n: string, name: string, over: Record<string, unknown> = {}) => ({
  _id: `c${n}`,
  cardNumber: n,
  cardName: name,
  players: [name],
  bucket: "matched" as const,
  confidence: 1,
  pairedBy: "name",
  platformData: {
    bsc: { ref: `bsc-${n}`, setId: "2024-topps" },
    sportlots: { ref: `#${n} ${name}`, setId: "884412" },
  },
  ...over,
});

const batchOf = (cards: unknown[], batchId = "b1", over: Partial<CandidateBatch> = {}) =>
  ({ batchId, total: cards.length, ready: cards.length, cards, ...over }) as unknown as CandidateBatch;

type Fetch = Awaited<ReturnType<LeafBuildDeps["fetchChecklist"]>>;
const fetched = (over: Record<string, unknown>, cards: unknown[]) =>
  ({
    success: true,
    message: "Fetched.",
    candidateCount: cards.length,
    candidateBatchId: "b1",
    readyAfterTeams: cards.length,
    sources: ["bsc"],
    attachedSides: ["bsc"],
    pausedSides: [],
    ...over,
  }) as unknown as Fetch;

/** Fake Convex-facing deps; `log` is the order of calls. */
function makeDeps(opts: {
  chain?: Row[] | null;
  cards?: unknown[];
  fetch?: Record<string, unknown>;
  /** The batch the subscription holds once the fetch has returned (default: the cards, whole). */
  streamed?: CandidateBatch | null;
  paused?: string[];
  fetchThrows?: Error;
  commitThrows?: Error;
  resolveThrows?: Error;
}) {
  const log: string[] = [];
  const cards = opts.cards ?? [];
  let current: CandidateBatch | null | undefined;
  const deps = {
    ancestorChain: vi.fn(async () => {
      log.push("chain");
      return (opts.chain === undefined ? BSC_CHAIN : opts.chain) as never;
    }),
    pausedSites: vi.fn(async () => new Set(opts.paused ?? [])),
    fetchChecklist: vi.fn(async () => {
      log.push("fetch");
      if (opts.fetchThrows) throw opts.fetchThrows;
      current = opts.streamed === undefined ? batchOf(cards) : opts.streamed;
      return fetched(opts.fetch ?? {}, cards);
    }),
    watchCandidates: vi.fn(() => ({
      latest: () => current,
      dispose: vi.fn(),
    })),
    resolveEntities: vi.fn(async () => {
      log.push("resolve");
      if (opts.resolveThrows) throw opts.resolveThrows;
      return { batchId: "gate1", gateLinks: [], unknownTeams: [] } as never;
    }),
    commit: vi.fn(async () => {
      log.push("commit");
      if (opts.commitThrows) throw opts.commitThrows;
      return undefined;
    }),
    discard: vi.fn(async () => {
      log.push("discard");
      return undefined;
    }),
  } satisfies LeafBuildDeps;
  return { deps, log };
}

describe("a checklist job (CardChecklist's auto-keep branch)", () => {
  test("a leaf with nothing for the operator builds: fetch, resolve, commit, discard", async () => {
    const cards = [single("1", "Elly De La Cruz"), single("2", "Hunter Greene")];
    const { deps, log } = makeDeps({ cards });
    const outcome = await buildChecklistLeaf(deps, LEAF, FAST);
    expect(outcome).toEqual({ kind: "built" });
    expect(log).toEqual(["chain", "fetch", "resolve", "commit", "discard"]);
    // The commit is handed the cards production's skip path hands it, the gate's batch id, and nothing else.
    const sent = deps.commit.mock.calls[0][0] as unknown as Record<string, unknown>;
    expect(sent.selectorOptionId).toBe(LEAF);
    expect(sent.sportId).toBe(SPORT);
    expect(sent.batchId).toBe("gate1");
    expect((sent.cards as Array<{ cardNumber: string }>).map((c) => c.cardNumber)).toEqual(["1", "2"]);
    expect(sent).not.toHaveProperty("gateLinks");
    expect(sent).not.toHaveProperty("operatorDeleteIds");
  });

  test("the gate's links and unknown teams ride on the commit, only when there are any", async () => {
    const { deps } = makeDeps({ cards: [single("1", "A")] });
    deps.resolveEntities.mockResolvedValue({
      batchId: "g",
      gateLinks: [{ k: 1 }],
      unknownTeams: ["Mudhens"],
    } as never);
    await buildChecklistLeaf(deps, LEAF, FAST);
    const sent = deps.commit.mock.calls[0][0] as unknown as Record<string, unknown>;
    expect(sent.gateLinks).toEqual([{ k: 1 }]);
    expect(sent.gateTeamNames).toEqual(["Mudhens"]);
  });

  test("a card that needs Match Cards parks the job on its batch, writing nothing", async () => {
    // One source, and a card the server paired: the dialog's question.
    const cards = [pair("1", "Elly De La Cruz")];
    const { deps, log } = makeDeps({ cards, fetch: { sources: ["bsc"] } });
    const outcome = await buildChecklistLeaf(deps, LEAF, FAST);
    expect(outcome).toEqual({ kind: "parked", batchId: "b1", sources: ["bsc"] });
    expect(log).toEqual(["chain", "fetch"]);
    expect(deps.resolveEntities).not.toHaveBeenCalled();
    expect(deps.discard).not.toHaveBeenCalled();
  });

  test("two sources, one pair below 100%, parks; all at 100% builds", async () => {
    const fetch = { sources: ["bsc", "sportlots"], attachedSides: ["bsc", "sportlots"] };
    const clean = [pair("1", "A"), pair("2", "B")];
    expect(
      await buildChecklistLeaf(makeDeps({ chain: BOTH_CHAIN, cards: clean, fetch }).deps, LEAF, FAST),
    ).toEqual({ kind: "built" });

    const mixed = [pair("1", "A"), pair("2", "B", { confidence: 0.9 })];
    expect(
      await buildChecklistLeaf(makeDeps({ chain: BOTH_CHAIN, cards: mixed, fetch }).deps, LEAF, FAST),
    ).toEqual({ kind: "parked", batchId: "b1", sources: ["bsc", "sportlots"] });
  });

  test("the sides the client expects and the server reports disagreeing parks, even on a clean batch", async () => {
    // The client reads two sides off the chain; the server fetched one.
    const cards = [single("1", "A")];
    const { deps } = makeDeps({
      chain: BOTH_CHAIN,
      cards,
      fetch: { sources: ["bsc"], attachedSides: ["bsc"] },
    });
    expect(await buildChecklistLeaf(deps, LEAF, FAST)).toEqual({
      kind: "parked",
      batchId: "b1",
      sources: ["bsc"],
    });
    expect(deps.commit).not.toHaveBeenCalled();
  });

  test("a paused side is not expected, as in production (one side left is the solo road)", async () => {
    const { deps } = makeDeps({
      chain: BOTH_CHAIN,
      paused: ["sportlots"],
      cards: [single("1", "A")],
      fetch: { sources: ["bsc"], attachedSides: ["bsc", "sportlots"], pausedSides: ["sportlots"] },
    });
    expect(await buildChecklistLeaf(deps, LEAF, FAST)).toEqual({ kind: "built" });
  });

  test("candidateCount 0 commits an empty checklist, as production does", async () => {
    const { deps, log } = makeDeps({ cards: [] });
    expect(await buildChecklistLeaf(deps, LEAF, FAST)).toEqual({ kind: "built" });
    expect(log).toEqual(["chain", "fetch", "resolve", "commit", "discard"]);
    expect((deps.commit.mock.calls[0][0] as unknown as { cards: unknown[] }).cards).toEqual([]);
  });

  test("a failed fetch is the fetch's own sentence, and the staged rows are dropped", async () => {
    const { deps, log } = makeDeps({ cards: [] });
    deps.fetchChecklist.mockResolvedValue({ success: false, message: "BuySportsCards is not answering." } as never);
    expect(await buildChecklistLeaf(deps, LEAF, FAST)).toEqual({
      kind: "failed",
      failure: "BuySportsCards is not answering.",
    });
    expect(log).toEqual(["chain", "discard"]);
  });

  test("a thrown fetch reads `Error: …`", async () => {
    const { deps } = makeDeps({ fetchThrows: new Error("network down") });
    expect(await buildChecklistLeaf(deps, LEAF, FAST)).toEqual({ kind: "failed", failure: "Error: network down" });
  });

  test("rows that never reach the subscription save nothing and say production's sentence", async () => {
    const { deps } = makeDeps({ cards: [single("1", "A")], streamed: null });
    expect(await buildChecklistLeaf(deps, LEAF, FAST)).toEqual({
      kind: "failed",
      failure: SOLO_STREAM_TIMEOUT_MESSAGE,
    });
    expect(deps.commit).not.toHaveBeenCalled();
    expect(deps.discard).toHaveBeenCalledOnce();
  });

  test("teams that miss the wait still build (production: the cards go in teamless)", async () => {
    const cards = [single("1", "A"), single("2", "B")];
    const { deps } = makeDeps({
      cards,
      streamed: batchOf(cards, "b1", { ready: 1 }),
      fetch: { readyAfterTeams: 2 },
    });
    expect(await buildChecklistLeaf(deps, LEAF, FAST)).toEqual({ kind: "built" });
  });

  test("a row with no sport ancestor fails before anything is fetched", async () => {
    const { deps } = makeDeps({ chain: [row("year"), row("setName")] });
    expect(await buildChecklistLeaf(deps, LEAF, FAST)).toEqual({ kind: "failed", failure: NO_SPORT_ON_SYNC });
    expect(deps.fetchChecklist).not.toHaveBeenCalled();
  });

  test("a commit that throws says `Commit failed: …` and leaves the staged rows", async () => {
    const { deps } = makeDeps({ cards: [single("1", "A")], commitThrows: new Error("prelude: boom") });
    const outcome = await buildChecklistLeaf(deps, LEAF, FAST);
    expect(outcome).toEqual({ kind: "failed", failure: "Commit failed: prelude: boom" });
    expect(deps.discard).not.toHaveBeenCalled();
  });

  test("an abandoned run writes nothing and reports aborted", async () => {
    let abandoned = false;
    const { deps } = makeDeps({ cards: [single("1", "A")] });
    deps.fetchChecklist.mockImplementation(async () => {
      abandoned = true;
      return fetched({}, [single("1", "A")]);
    });
    expect(await buildChecklistLeaf(deps, LEAF, { ...FAST, abandoned: () => abandoned })).toEqual({
      kind: "aborted",
    });
    expect(deps.resolveEntities).not.toHaveBeenCalled();
  });
});

describe("an asked side that returned no cards is the one-source case (NEO-779)", () => {
  const checklistOnly = (n: string, name: string, over: Record<string, unknown> = {}) => ({
    _id: `c${n}`,
    cardNumber: n,
    cardName: name,
    players: [name],
    bucket: "checklistOnly" as const,
    platformData: {},
    ...over,
  });
  const askedTwo = { sources: ["bsc", "checklist"], attachedSides: ["bsc"] };

  test("a brand-new leaf: BSC asked and empty, checklist rows only, keeps every card with no dialog", async () => {
    const cards = [checklistOnly("1", "A"), checklistOnly("2", "B"), checklistOnly("3", "C")];
    const { deps, log } = makeDeps({ cards, fetch: askedTwo });
    expect(await buildChecklistLeaf(deps, LEAF, FAST)).toEqual({ kind: "built" });
    expect(log).toEqual(["chain", "fetch", "resolve", "commit", "discard"]);
    const sent = deps.commit.mock.calls[0][0] as unknown as { cards: Array<{ cardNumber: string }> };
    expect(sent.cards.map((c) => c.cardNumber)).toEqual(["1", "2", "3"]);
  });

  test("two marketplaces asked, one empty: the other's cards are kept with no dialog", async () => {
    const cards = [single("1", "A"), single("2", "B")];
    const { deps } = makeDeps({
      chain: BOTH_CHAIN,
      cards,
      fetch: { sources: ["bsc", "sportlots"], attachedSides: ["bsc", "sportlots"] },
    });
    expect(await buildChecklistLeaf(deps, LEAF, FAST)).toEqual({ kind: "built" });
    expect(deps.commit).toHaveBeenCalledTimes(1);
  });

  test("a side that did answer still goes through matching: unpaired checklist rows park the job", async () => {
    const cards = [
      single("1", "A", { checklistLink: { via: "number", confidence: 1, checklistNumber: "1" } }),
      checklistOnly("2", "B"),
    ];
    const { deps } = makeDeps({ cards, fetch: askedTwo });
    expect(await buildChecklistLeaf(deps, LEAF, FAST)).toEqual({
      kind: "parked",
      batchId: "b1",
      sources: ["bsc", "checklist"],
    });
    expect(deps.commit).not.toHaveBeenCalled();
  });

  test("a linking run: BSC asked and empty, the set's own rows only: no dialog, nothing is written", async () => {
    const cards = [
      checklistOnly("1", "A", { nbCardId: "nb1" }),
      checklistOnly("2", "B", { nbCardId: "nb2" }),
    ];
    const { deps, log } = makeDeps({ cards, fetch: askedTwo });
    expect(await buildChecklistLeaf(deps, LEAF, FAST)).toEqual({ kind: "built" });
    expect(log).toEqual(["chain", "fetch", "resolve", "commit", "discard"]);
    const sent = deps.commit.mock.calls[0][0] as unknown as { cards: unknown[] };
    // No NB row is handed to the commit as a card to keep.
    expect(sent.cards).toEqual([]);
  });

  test("a linking run where only some rows paired never sends the unpaired NB rows as cards", async () => {
    // One source answered (BSC, paired to an NB card); the rest are NB rows only.
    const cards = [
      single("1", "A", { nbCardId: "nb1", checklistLink: { via: "number", confidence: 1, checklistNumber: "1" } }),
    ];
    const { deps } = makeDeps({ cards, fetch: { sources: ["bsc"] } });
    expect(await buildChecklistLeaf(deps, LEAF, FAST)).toEqual({ kind: "built" });
    const sent = deps.commit.mock.calls[0][0] as unknown as { cards: Array<{ nbCardId?: string }> };
    expect(sent.cards.map((c) => c.nbCardId)).toEqual(["nb1"]);
  });
});

describe("the resume tail after Match Cards' Confirm", () => {
  const result = (cards: Array<Record<string, unknown>>) =>
    ({ cards, conflictsByIndex: {} }) as unknown as PairingResult;

  test("resolve, commit, discard on the confirmed cards, and the job is built", async () => {
    const { deps, log } = makeDeps({});
    const confirmed = result([{ cardNumber: "1", cardName: "A", platformData: {} }]);
    expect(await commitConfirmedCards(deps, LEAF, confirmed)).toEqual({ kind: "built" });
    expect(log).toEqual(["chain", "resolve", "commit", "discard"]);
    expect((deps.resolveEntities.mock.calls[0][0] as unknown as { cards: unknown }).cards).toBe(confirmed.cards);
  });

  test("a gate that throws says `Error: …` and bins the staged rows", async () => {
    const { deps } = makeDeps({ resolveThrows: new Error("gate down") });
    expect(await commitConfirmedCards(deps, LEAF, result([]))).toEqual({
      kind: "failed",
      failure: "Error: gate down",
    });
    expect(deps.discard).toHaveBeenCalledOnce();
    expect(deps.commit).not.toHaveBeenCalled();
  });

  test("no sport ancestor says production's save sentence", async () => {
    const { deps } = makeDeps({ chain: null });
    expect(await commitConfirmedCards(deps, LEAF, result([]))).toEqual({ kind: "failed", failure: NO_SPORT_ON_SAVE });
  });
});

describe("awaitStreamedBatch (CardChecklist's loop)", () => {
  const watchOf = (...values: Array<CandidateBatch | null | undefined>) => {
    let i = 0;
    return { latest: () => values[Math.min(i++, values.length - 1)], dispose: () => undefined };
  };
  const fence = { count: 2, batchId: "b1", readyAfterTeams: 2 };

  test("answers when the whole batch is in with its teams", async () => {
    const cards = [single("1", "A"), single("2", "B")];
    const out = await awaitStreamedBatch(watchOf(undefined, batchOf(cards)), fence, undefined, () => false, FAST);
    expect(out?.teamsLate).toBe(false);
  });

  test("a different batch never passes for this run's", async () => {
    const cards = [single("1", "A"), single("2", "B")];
    const out = await awaitStreamedBatch(watchOf(batchOf(cards, "old")), fence, undefined, () => false, FAST);
    expect(out).toBeUndefined();
  });
});

describe("a parallel job (the call ParallelBuildPanel makes)", () => {
  const built = { status: "built" };
  const call = (result: unknown) =>
    ({ buildParallel: vi.fn(async () => result as never) }) satisfies ParallelBuildDeps;

  test("a parallel holding collected cards that only gained new cards is built, not refused (NEO-752)", async () => {
    const deps = call({
      status: "built",
      mode: "addNew",
      added: { count: 2, cards: ["#142 Aidan Hutchinson", "#143 Brian Branch"] },
    });
    expect(await buildParallelLeaf(deps, LEAF)).toEqual({ kind: "built" });
  });

  test("a build that left source cards off says how many (NEO-917)", async () => {
    expect(await buildParallelLeaf(call({ status: "built", notCopied: 3 }), LEAF)).toEqual({
      kind: "built",
      leftOff: 3,
    });
    expect(await buildParallelLeaf(call({ status: "built", notCopied: 0 }), LEAF)).toEqual({ kind: "built" });
  });

  test("built", async () => {
    const deps = call(built);
    expect(await buildParallelLeaf(deps, LEAF)).toEqual({ kind: "built" });
    const sent = deps.buildParallel.mock.calls[0][0] as { parallelId: string; waitKey: string };
    expect(sent.parallelId).toBe(LEAF);
    expect(sent.waitKey).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  });

  test.each(HELD_REFUSALS)("the pink / looking-up refusals are held, not failed: %s", async (reason) => {
    expect(await buildParallelLeaf(call({ status: "blocked", blockedReason: reason }), LEAF)).toEqual({
      kind: "held",
    });
  });

  test("any other refusal fails with production's blockedText, deleted count included", async () => {
    const out = await buildParallelLeaf(
      call({ status: "blocked", blockedReason: "this set has no Base yet", deletedCount: 2 }),
      LEAF,
    );
    expect(out).toEqual({
      kind: "failed",
      failure: "Blocked — this set has no Base yet, after 2 old cards were removed — build it again",
    });
  });

  test("a throw fails with production's failedText", async () => {
    const deps = { buildParallel: vi.fn(async () => Promise.reject(new Error("boom"))) };
    expect(await buildParallelLeaf(deps as never, LEAF)).toEqual({ kind: "failed", failure: "Failed — boom" });
  });
});

describe("link mode (NEO-779)", () => {
  const call = () => ({
    buildParallel: vi.fn(async (_args: { parallelId: string; waitKey: string; linkExisting?: true }) =>
      ({ status: "built", mode: "addNew" }) as never,
    ),
  });

  test("a linking run sends linkExisting; a plain run sends no such key", async () => {
    const linking = call();
    await buildParallelLeaf(linking, LEAF, { linking: true });
    expect(linking.buildParallel.mock.calls[0][0]).toMatchObject({ parallelId: LEAF, linkExisting: true });

    const plain = call();
    await buildParallelLeaf(plain, LEAF);
    expect(plain.buildParallel.mock.calls[0][0]).not.toHaveProperty("linkExisting");
    const off = call();
    await buildParallelLeaf(off, LEAF, { linking: false });
    expect(off.buildParallel.mock.calls[0][0]).not.toHaveProperty("linkExisting");
  });

  test("the wizard's fetch always asks for the leaf's own cards", async () => {
    const action = vi.fn(async (_ref: unknown, _args: Record<string, unknown>) => ({ success: true }));
    const deps = convexLeafBuildDeps({ action } as never);
    await deps.fetchChecklist({ selectorOptionId: LEAF } as never);
    expect(action).toHaveBeenCalledTimes(1);
    expect(action.mock.calls[0][1]).toMatchObject({ selectorOptionId: LEAF, fromNbCards: true });
  });
});
