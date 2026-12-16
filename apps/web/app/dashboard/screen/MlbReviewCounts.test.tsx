/**
 * NEO-677 — the admin's MLB sync review counts the dashboard reads (the tiles
 * that draw them are `AdminTiles`, tested in `AdminTiles.test.tsx`): one read
 * per screen, once, over the one-off lane, and only for an admin.
 */

import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRealMlbReviewCounts } from "../real/useMlbReviewCounts";

const reads: Array<{ name: string; args: unknown }> = [];
let admin = true;
let laneReady = true;
let answers: Record<string, { targetIds: string[]; capped: boolean } | "fail" | undefined> = {};

const socket = vi.hoisted(() => ({ query: vi.fn(), useQuery: vi.fn() }));

// NEO-845: the counts are read once on the one-off lane, never the socket (`useQuery`, `useConvex().query`).
vi.mock("convex/react", () => ({ useQuery: socket.useQuery, useConvex: () => ({ query: socket.query }) }));
vi.mock("@/src/hooks/useOneOffQuery", () => {
  // One identity for every render, as the real lane's `query` has.
  const lane = {
    get ready() {
      return laneReady;
    },
    query: (ref: never, args: unknown) => {
      reads.push({ name: getFunctionName(ref), args });
      const answer = answers[(args as { screen: string }).screen];
      if (answer === "fail") return Promise.reject(new Error("no"));
      return answer ? Promise.resolve(answer) : new Promise(() => {});
    },
  };
  return { useOneOffQuery: () => lane };
});
vi.mock("@/src/hooks/useIsAdmin", () => ({ useIsAdmin: () => ({ isAdmin: admin, isLoaded: true }) }));

beforeEach(() => {
  reads.length = 0;
  admin = true;
  laneReady = true;
  answers = {};
});
afterEach(cleanup);

describe("the MLB review counts read", () => {
  it("asks pendingTargets for each screen when the user is an admin, counting each target once", async () => {
    answers = {
      players: { targetIds: ["p1", "p1", "p2"], capped: false },
      teams: { targetIds: ["t1", "t2", "t3", "t3", "t3"], capped: true },
    };
    const { result } = renderHook(() => useRealMlbReviewCounts());
    expect(result.current.loading).toBe(true);
    await waitFor(() =>
      expect(result.current).toEqual({
        players: { count: 2, capped: false },
        teams: { count: 3, capped: true },
        loading: false,
      }),
    );
    expect(reads).toEqual([
      { name: "mlbSyncSuggestions:pendingTargets", args: { screen: "players" } },
      { name: "mlbSyncSuggestions:pendingTargets", args: { screen: "teams" } },
    ]);
    // A heavy read never rides the shared socket (NEO-845).
    expect(socket.useQuery).not.toHaveBeenCalled();
    expect(socket.query).not.toHaveBeenCalled();
  });

  it("holds an admin's reads until the lane is ready: nothing read, still loading, then one read per screen", async () => {
    laneReady = false;
    answers = {
      players: { targetIds: ["p1"], capped: false },
      teams: { targetIds: ["t1"], capped: false },
    };
    const { result, rerender } = renderHook(() => useRealMlbReviewCounts());
    expect(result.current.loading).toBe(true);
    rerender();
    expect(reads).toEqual([]);
    expect(result.current.loading).toBe(true);
    laneReady = true;
    rerender();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(reads).toHaveLength(2);
    expect(reads.map((r) => (r.args as { screen: string }).screen).sort()).toEqual(["players", "teams"]);
  });

  it("is loading until both reads answer", async () => {
    answers = { players: { targetIds: ["p1"], capped: false } };
    const { result } = renderHook(() => useRealMlbReviewCounts());
    await waitFor(() => expect(result.current.players).toEqual({ count: 1, capped: false }));
    expect(result.current).toEqual({ players: { count: 1, capped: false }, teams: undefined, loading: true });
  });

  it("skips both reads for a non-admin", () => {
    admin = false;
    const { result } = renderHook(() => useRealMlbReviewCounts());
    expect(result.current).toEqual({ players: undefined, teams: undefined, loading: false });
    expect(reads).toHaveLength(0);
  });

  it("counts nothing for a read that fails, so the tile is not drawn", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    answers = { players: { targetIds: ["p1"], capped: false }, teams: "fail" };
    const { result } = renderHook(() => useRealMlbReviewCounts());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current).toEqual({ players: { count: 1, capped: false }, teams: { count: 0, capped: false }, loading: false });
  });
});
