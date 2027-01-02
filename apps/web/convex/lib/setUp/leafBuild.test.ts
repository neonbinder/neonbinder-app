/**
 * NEO-940 — the server's copy of one build job (`leafBuild.ts`), against `LeafBuildDeps` / `ParallelBuildDeps`
 * fakes. The web's `components/SetUp/leaf-build.test.tsx` runs the same module through the web's re-export;
 * this file is the convex-side pin, so the executor's job outcomes cannot drift without a red test here.
 *
 * The fakes stand in for Convex only: every decision (the stream gates, `matchCardsNeeded`,
 * `candidatesToPairingCards`, the attached sides) is the production function.
 */

import { describe, expect, test, vi } from "vitest";
import type { Id } from "../../_generated/dataModel";
import {
  buildChecklistLeaf,
  buildParallelLeaf,
  HELD_REFUSALS,
  NO_SPORT_ON_SAVE,
  NO_SPORT_ON_SYNC,
  NOTHING_BUILT,
  type CandidateBatch,
  type LeafBuildDeps,
  type ParallelBuildDeps,
} from "./leafBuild";
import { SOLO_STREAM_TIMEOUT_MESSAGE } from "./sentences";
import { BLOCKED_NOTHING_BUILT } from "../parallelBuildRefusals";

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

const single = (n: string, name: string) => ({
  _id: `c${n}`,
  cardNumber: n,
  cardName: name,
  players: [name],
  bucket: "bscOnly" as const,
  platformData: { bsc: { ref: `bsc-${n}`, setId: "2024-topps" } },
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

const batchOf = (cards: unknown[], batchId = "b1") =>
  ({ batchId, total: cards.length, ready: cards.length, cards }) as unknown as CandidateBatch;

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

function makeDeps(opts: {
  chain?: Row[] | null;
  cards?: unknown[];
  fetch?: Record<string, unknown>;
  streamed?: CandidateBatch | null;
  paused?: string[];
  commitThrows?: Error;
}) {
  const log: string[] = [];
  const cards = opts.cards ?? [];
  let current: CandidateBatch | null | undefined;
  const dispose = vi.fn();
  const deps = {
    ancestorChain: vi.fn(async () => {
      log.push("chain");
      return (opts.chain === undefined ? BSC_CHAIN : opts.chain) as never;
    }),
    pausedSites: vi.fn(async () => new Set(opts.paused ?? [])),
    fetchChecklist: vi.fn(async () => {
      log.push("fetch");
      current = opts.streamed === undefined ? batchOf(cards) : opts.streamed;
      return fetched(opts.fetch ?? {}, cards);
    }),
    watchCandidates: vi.fn(() => ({ latest: () => current, dispose })),
    resolveEntities: vi.fn(async () => {
      log.push("resolve");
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
  return { deps, log, dispose };
}

describe("buildChecklistLeaf (the server's copy)", () => {
  test("a leaf with nothing for the operator builds: fetch, resolve, commit, discard", async () => {
    const cards = [single("1", "Elly De La Cruz"), single("2", "Hunter Greene")];
    const { deps, log, dispose } = makeDeps({ cards });
    expect(await buildChecklistLeaf(deps, LEAF, FAST)).toEqual({ kind: "built" });
    expect(log).toEqual(["chain", "fetch", "resolve", "commit", "discard"]);
    const sent = deps.commit.mock.calls[0][0] as unknown as Record<string, unknown>;
    expect(sent).toMatchObject({ selectorOptionId: LEAF, sportId: SPORT, batchId: "gate1" });
    expect((sent.cards as Array<{ cardNumber: string }>).map((c) => c.cardNumber)).toEqual(["1", "2"]);
    expect(dispose).toHaveBeenCalledOnce();
  });

  test("a discard that throws still builds, and the log carries a message tag and the error's name only", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const { deps } = makeDeps({ cards: [single("1", "Elly De La Cruz")] });
      deps.discard.mockRejectedValue(new TypeError("SENTINEL_BODY 41 Elly De La Cruz"));
      expect(await buildChecklistLeaf(deps, LEAF, FAST)).toEqual({ kind: "built" });
      expect(warn).toHaveBeenCalledOnce();
      expect(warn.mock.calls[0]).toHaveLength(1);
      expect(JSON.parse(String(warn.mock.calls[0][0]))).toEqual({ msg: "set_up_discard_failed", error: "TypeError" });
      expect(String(warn.mock.calls[0][0])).not.toContain("SENTINEL_BODY");
    } finally {
      warn.mockRestore();
    }
  });

  test("a card that needs Match Cards parks the job on its batch and writes nothing", async () => {
    const { deps, log } = makeDeps({ cards: [pair("1", "Elly De La Cruz")], fetch: { sources: ["bsc"] } });
    expect(await buildChecklistLeaf(deps, LEAF, FAST)).toEqual({ kind: "parked", batchId: "b1", sources: ["bsc"] });
    expect(log).toEqual(["chain", "fetch"]);
  });

  test("two sources: all pairs at 100% builds; one below 100% parks", async () => {
    const fetch = { sources: ["bsc", "sportlots"], attachedSides: ["bsc", "sportlots"] };
    expect(
      await buildChecklistLeaf(
        makeDeps({ chain: BOTH_CHAIN, cards: [pair("1", "A"), pair("2", "B")], fetch }).deps,
        LEAF,
        FAST,
      ),
    ).toEqual({ kind: "built" });
    expect(
      await buildChecklistLeaf(
        makeDeps({ chain: BOTH_CHAIN, cards: [pair("1", "A"), pair("2", "B", { confidence: 0.9 })], fetch }).deps,
        LEAF,
        FAST,
      ),
    ).toEqual({ kind: "parked", batchId: "b1", sources: ["bsc", "sportlots"] });
  });

  test("a paused side is not expected: the side left is the solo road", async () => {
    const { deps } = makeDeps({
      chain: BOTH_CHAIN,
      paused: ["sportlots"],
      cards: [single("1", "A")],
      fetch: { sources: ["bsc"], attachedSides: ["bsc", "sportlots"], pausedSides: ["sportlots"] },
    });
    expect(await buildChecklistLeaf(deps, LEAF, FAST)).toEqual({ kind: "built" });
  });

  test("a failed fetch is the fetch's own sentence and the staged rows are dropped", async () => {
    const { deps, log } = makeDeps({});
    deps.fetchChecklist.mockResolvedValue({ success: false, message: "BuySportsCards is not answering." } as never);
    expect(await buildChecklistLeaf(deps, LEAF, FAST)).toEqual({
      kind: "failed",
      failure: "BuySportsCards is not answering.",
    });
    expect(log).toEqual(["chain", "discard"]);
  });

  test("a thrown fetch reads `Error: ...`", async () => {
    const { deps } = makeDeps({});
    deps.fetchChecklist.mockRejectedValue(new Error("network down"));
    expect(await buildChecklistLeaf(deps, LEAF, FAST)).toEqual({ kind: "failed", failure: "Error: network down" });
  });

  test("rows that never reach the watch save nothing and say the stream-timeout sentence", async () => {
    const { deps } = makeDeps({ cards: [single("1", "A")], streamed: null });
    expect(await buildChecklistLeaf(deps, LEAF, FAST)).toEqual({ kind: "failed", failure: SOLO_STREAM_TIMEOUT_MESSAGE });
    expect(deps.commit).not.toHaveBeenCalled();
    expect(deps.discard).toHaveBeenCalledOnce();
  });

  test("a row with no sport ancestor fails before anything is fetched", async () => {
    const { deps } = makeDeps({ chain: [row("year"), row("setName")] });
    expect(await buildChecklistLeaf(deps, LEAF, FAST)).toEqual({ kind: "failed", failure: NO_SPORT_ON_SYNC });
    expect(NO_SPORT_ON_SAVE).not.toBe(NO_SPORT_ON_SYNC);
    expect(deps.fetchChecklist).not.toHaveBeenCalled();
  });

  test("a commit that throws says `Commit failed: ...` and leaves the staged rows", async () => {
    const { deps } = makeDeps({ cards: [single("1", "A")], commitThrows: new Error("prelude: boom") });
    expect(await buildChecklistLeaf(deps, LEAF, FAST)).toEqual({ kind: "failed", failure: "Commit failed: prelude: boom" });
    expect(deps.discard).not.toHaveBeenCalled();
  });

  test("an abandoned run writes nothing and reports aborted", async () => {
    let abandoned = false;
    const { deps } = makeDeps({ cards: [single("1", "A")] });
    deps.fetchChecklist.mockImplementation(async () => {
      abandoned = true;
      return fetched({}, [single("1", "A")]);
    });
    expect(await buildChecklistLeaf(deps, LEAF, { ...FAST, abandoned: () => abandoned })).toEqual({ kind: "aborted" });
    expect(deps.resolveEntities).not.toHaveBeenCalled();
    expect(deps.commit).not.toHaveBeenCalled();
  });
});

describe("buildParallelLeaf (the server's copy)", () => {
  const call = (result: unknown) =>
    ({ buildParallel: vi.fn(async (_args: { parallelId: string; waitKey: string; linkExisting?: true }) => result as never) }) satisfies ParallelBuildDeps;

  test("a built parallel is built, with a wait key and no link key for a plain run", async () => {
    const deps = call({ status: "built" });
    expect(await buildParallelLeaf(deps, LEAF)).toEqual({ kind: "built" });
    const sent = deps.buildParallel.mock.calls[0][0];
    expect(sent.parallelId).toBe(LEAF);
    expect(sent.waitKey).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(sent).not.toHaveProperty("linkExisting");
  });

  test("a linking run sends linkExisting", async () => {
    const deps = call({ status: "built" });
    await buildParallelLeaf(deps, LEAF, { linking: true });
    expect(deps.buildParallel.mock.calls[0][0]).toMatchObject({ linkExisting: true });
  });

  test.each(HELD_REFUSALS)("the pink / looking-up refusals are held, not failed: %s", async (reason) => {
    expect(await buildParallelLeaf(call({ status: "blocked", blockedReason: reason }), LEAF)).toEqual({ kind: "held" });
  });

  test("any other refusal fails with the blockedText, deleted count included", async () => {
    expect(
      await buildParallelLeaf(call({ status: "blocked", blockedReason: "this set has no Base yet", deletedCount: 2 }), LEAF),
    ).toEqual({
      kind: "failed",
      failure: "Blocked — this set has no Base yet, after 2 old cards were removed — build it again",
    });
  });

  test("a throw fails with the failedText", async () => {
    const deps = { buildParallel: vi.fn(async () => Promise.reject(new Error("boom"))) };
    expect(await buildParallelLeaf(deps as never, LEAF)).toEqual({ kind: "failed", failure: "Failed — boom" });
  });
});

describe("buildParallelLeaf: what a built answer says (NEO-1107)", () => {
  const answer = (result: Record<string, unknown>): ParallelBuildDeps => ({
    buildParallel: vi.fn(async () => result as never),
  });
  const rebuild = {
    status: "built",
    mode: "rebuild",
    copied: 3,
    notCopied: 0,
    skippedChangedSource: 0,
    sidesFetched: ["bsc"],
    extraOnMarketplace: { bsc: { count: 0, cards: [] }, sportlots: { count: 0, cards: [] } },
    cards: { leftOff: [] },
  };

  test("nothing to say: built, with no note", async () => {
    expect(await buildParallelLeaf(answer(rebuild), LEAF)).toEqual({ kind: "built" });
  });

  test("carries both sentences on the built outcome", async () => {
    expect(
      await buildParallelLeaf(
        answer({
          ...rebuild,
          notCopied: 1,
          cards: { leftOff: ["#9 Al Ash"] },
          extraOnMarketplace: { bsc: { count: 1, cards: ["#12 Bo Birch"] }, sportlots: { count: 0, cards: [] } },
        }),
        LEAF,
      ),
    ).toEqual({
      kind: "built",
      note: {
        check: "1 marketplace card couldn't be placed: #12 Bo Birch.",
        leftOff: "1 card from its parent is on no list for this parallel and was left off: #9 Al Ash.",
      },
    });
  });

  test("a first build with no card copied and none added is failed, never built", async () => {
    expect(await buildParallelLeaf(answer({ ...rebuild, copied: 0 }), LEAF)).toEqual({
      kind: "failed",
      failure: `Failed — ${NOTHING_BUILT}`,
    });
  });

  test("a first build that only added the marketplace's own cards is built", async () => {
    expect(
      await buildParallelLeaf(answer({ ...rebuild, copied: 0, added: { count: 2, cards: [] } }), LEAF),
    ).toEqual({ kind: "built" });
  });

  test("an add-only run that found no new card is built", async () => {
    expect(
      await buildParallelLeaf(
        answer({ ...rebuild, mode: "addNew", copied: 0, added: { count: 0, cards: [] } }),
        LEAF,
        { linking: true },
      ),
    ).toEqual({ kind: "built" });
  });

  const nothingBuilt = {
    ...rebuild,
    status: "blocked",
    blockedReason: BLOCKED_NOTHING_BUILT,
    copied: 0,
    notCopied: 4,
    extraOnMarketplace: { bsc: { count: 1, cards: ["#12 Bo Birch"] }, sportlots: { count: 0, cards: [] } },
    leftOutOnSource: { count: 1, cards: ["#5 Fay Fir"] },
  };

  test("a build refused for want of a card keeps what it couldn't place and what it left off", async () => {
    expect(await buildParallelLeaf(answer(nothingBuilt), LEAF)).toEqual({
      kind: "failed",
      failure: `Blocked — ${BLOCKED_NOTHING_BUILT}`,
      note: {
        check: "1 marketplace card couldn't be placed: #12 Bo Birch.",
        leftOff: "5 cards were left off, 4 on no list and 1 left out on its parent: #5 Fay Fir and 4 more.",
      },
    });
  });

  test("with nothing to place or left off, it is a plain failure", async () => {
    expect(
      await buildParallelLeaf(
        answer({
          ...nothingBuilt,
          notCopied: 0,
          extraOnMarketplace: rebuild.extraOnMarketplace,
          leftOutOnSource: { count: 0, cards: [] },
        }),
        LEAF,
      ),
    ).toEqual({ kind: "failed", failure: `Blocked — ${BLOCKED_NOTHING_BUILT}` });
  });

  test("any other refusal carries no note", async () => {
    expect(
      await buildParallelLeaf(answer({ ...nothingBuilt, blockedReason: "this set has no Base yet" }), LEAF),
    ).toEqual({ kind: "failed", failure: "Blocked — this set has no Base yet" });
  });
});
