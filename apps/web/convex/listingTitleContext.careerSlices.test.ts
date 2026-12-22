/**
 * NEO-626 — the gate's career check asks its `coverageForPairs` slices together.
 *
 * Pinned here: the answer is the one the slice-after-slice read gave (the same
 * slices, the same gap lists in the same order, whatever order the answers land
 * in), with no pairs, one slice and many, and at most 8 slices are asked at once.
 */
import { describe, expect, it, vi } from "vitest";
import { buildCareerContext, emptyResolvedNames } from "./listingTitleContext";
import { COVERAGE_PAIRS_PER_INTERNAL_READ } from "./careerCoverage";
import { normalizePlayerName } from "./players";
import { normalizeTeamName } from "./teams";
import type { Id } from "./_generated/dataModel";

const sportId = "sport" as Id<"selectorOptions">;

type Pair = { playerId: Id<"players">; teamId?: Id<"teams"> };
type SliceArgs = { sportId: string; setYear: number; pairs: Pair[] };
type Answer = Array<Pair & { covered: boolean }>;

/** Card `i`: one player, one team; teams repeat across slice boundaries. */
function setOf(count: number) {
  const resolved = emptyResolvedNames();
  resolved.setYear = 1990;
  const cards = Array.from({ length: count }, (_, i) => {
    const player = `Player ${i}`;
    const team = `Team ${Math.floor(i / 70) % 5}`;
    resolved.playerIdByNorm.set(normalizePlayerName(player), `p${i}` as Id<"players">);
    resolved.teamIdByNorm.set(
      normalizeTeamName(team),
      `t${Math.floor(i / 70) % 5}` as Id<"teams">,
    );
    return { cardNumber: String(i), players: [player], teams: [team] };
  });
  return { cards, resolved };
}

/** Every third player's career leaves the card's team out. */
const covered = (pair: Pair) => Number(pair.playerId.slice(1)) % 3 !== 0;
const answerFor = (args: SliceArgs): Answer =>
  args.pairs.map((pair) => ({ ...pair, covered: covered(pair) }));

/** The gap lists the slice-after-slice loop built: card order, first gap first. */
function expectedGaps(count: number) {
  const byTeam = new Map<string, string[]>();
  for (let i = 0; i < count; i += 3) {
    const teamId = `t${Math.floor(i / 70) % 5}`;
    byTeam.set(teamId, [...(byTeam.get(teamId) ?? []), `p${i}`]);
  }
  return Array.from(byTeam, ([teamId, playerIds]) => ({ teamId, playerIds }));
}

/** A `runQuery` whose answers are released by hand. */
function heldQuery() {
  const calls: Array<{ args: SliceArgs; release: () => void }> = [];
  let inFlight = 0;
  let mostInFlight = 0;
  const runQuery = vi.fn(
    (_ref: unknown, args: SliceArgs) =>
      new Promise<Answer>((resolve) => {
        inFlight += 1;
        mostInFlight = Math.max(mostInFlight, inFlight);
        calls.push({
          args,
          release: () => {
            inFlight -= 1;
            resolve(answerFor(args));
          },
        });
      }),
  );
  return { runQuery, calls, mostInFlight: () => mostInFlight };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const run = (count: number, runQuery: unknown) => {
  const { cards, resolved } = setOf(count);
  return buildCareerContext({ runQuery: runQuery as never }, { sportId, cards, resolved });
};

describe("buildCareerContext — the coverage slices", () => {
  it("asks nothing when there are no pairs", async () => {
    const runQuery = vi.fn();
    const context = await run(0, runQuery);
    expect(runQuery).not.toHaveBeenCalled();
    expect(context.gaps).toEqual([]);
  });

  it("asks one slice for a set that fits in one", async () => {
    const runQuery = vi.fn(async (_ref: unknown, args: SliceArgs) => answerFor(args));
    const context = await run(COVERAGE_PAIRS_PER_INTERNAL_READ, runQuery);
    expect(runQuery).toHaveBeenCalledTimes(1);
    expect(runQuery.mock.calls[0][1].pairs).toHaveLength(COVERAGE_PAIRS_PER_INTERNAL_READ);
    expect(context.gaps).toEqual(expectedGaps(COVERAGE_PAIRS_PER_INTERNAL_READ));
  });

  it("asks every slice before the first answers, and keeps slice order when the last lands first", async () => {
    const held = heldQuery();
    const pending = run(350, held.runQuery);
    await flush();
    expect(held.calls).toHaveLength(4);
    for (const call of [...held.calls].reverse()) {
      call.release();
      await flush();
    }
    const context = await pending;
    expect(held.calls.map((c) => c.args.pairs.length)).toEqual([100, 100, 100, 50]);
    expect(held.calls.flatMap((c) => c.args.pairs.map((p) => p.playerId))).toEqual(
      Array.from({ length: 350 }, (_, i) => `p${i}`),
    );
    expect(context.gaps).toEqual(expectedGaps(350));
  });

  it("has at most 8 slices in flight", async () => {
    const held = heldQuery();
    const count = 12 * COVERAGE_PAIRS_PER_INTERNAL_READ;
    const pending = run(count, held.runQuery);
    await flush();
    expect(held.calls).toHaveLength(8);
    for (let next = 0; next < 12; next++) {
      held.calls[next].release();
      await flush();
    }
    expect((await pending).gaps).toEqual(expectedGaps(count));
    expect(held.mostInFlight()).toBe(8);
  });

  it("fails when a slice fails", async () => {
    let asked = 0;
    const runQuery = vi.fn(async (_ref: unknown, args: SliceArgs) => {
      if (++asked === 2) throw new Error("slice failed");
      return answerFor(args);
    });
    await expect(run(300, runQuery)).rejects.toThrow("slice failed");
  });
});
