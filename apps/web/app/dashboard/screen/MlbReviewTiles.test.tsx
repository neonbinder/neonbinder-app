/**
 * NEO-677 — an admin's MLB sync review tiles on the dashboard: a Players and a
 * Teams tile, each with its count, linking into that admin screen in review.
 * A tile with nothing to review, loading counts, a non-admin and the demo
 * (no provider) draw nothing.
 */

import { cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRealMlbReviewCounts } from "../real/useMlbReviewCounts";
import MlbReviewTiles from "./MlbReviewTiles";
import {
  MLB_REVIEW_PLAYERS_HREF,
  MLB_REVIEW_TEAMS_HREF,
  MlbReviewProvider,
  type MlbReviewCount,
  type MlbReviewCounts,
} from "./mlbReview";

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

function draw(counts: MlbReviewCounts | null) {
  const tiles = (
    <MemoryRouter>
      <MlbReviewTiles />
    </MemoryRouter>
  );
  return render(counts ? <MlbReviewProvider value={counts}>{tiles}</MlbReviewProvider> : tiles);
}

const heading = () => screen.queryByRole("heading", { name: "MLB sync: to review" });

describe("the MLB review tiles", () => {
  it("draws a tile per screen with its count, each linking into review", () => {
    draw({ players: { count: 12, capped: false }, teams: { count: 3, capped: false } });
    expect(heading()).toBeTruthy();
    const players = screen.getByRole("link", { name: "Players 12 to review" });
    const teams = screen.getByRole("link", { name: "Teams 3 to review" });
    expect(players.getAttribute("href")).toBe(MLB_REVIEW_PLAYERS_HREF);
    expect(players.getAttribute("href")).toBe("/admin/players?review=1");
    expect(teams.getAttribute("href")).toBe(MLB_REVIEW_TEAMS_HREF);
    expect(teams.getAttribute("href")).toBe("/admin/teams?review=1");
  });

  it("says 100+ when the count is a floor", () => {
    draw({ players: { count: 100, capped: true }, teams: { count: 1, capped: false } });
    expect(screen.getByRole("link", { name: "Players 100+ to review" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Teams 1 to review" })).toBeTruthy();
  });

  it("does not draw a tile with nothing to review", () => {
    draw({ players: { count: 0, capped: false }, teams: { count: 4, capped: false } });
    expect(screen.queryByRole("link", { name: /^Players/ })).toBeNull();
    expect(screen.getByRole("link", { name: "Teams 4 to review" })).toBeTruthy();
  });

  it("draws nothing, heading included, when both are zero", () => {
    const { container } = draw({ players: { count: 0, capped: false }, teams: { count: 0, capped: false } });
    expect(heading()).toBeNull();
    expect(container.innerHTML).toBe("");
  });

  it("draws nothing for a non-admin", () => {
    const { container } = draw({ players: undefined, teams: undefined });
    expect(heading()).toBeNull();
    expect(container.innerHTML).toBe("");
  });

  it("holds the tiles' place with blank, silent blocks while an admin's counts load", () => {
    const { container } = draw({ players: undefined, teams: undefined, loading: true });
    expect(heading()).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    expect(container.textContent).toBe("");
    expect(container.querySelectorAll('[aria-hidden="true"]').length).toBeGreaterThan(0);
  });

  it("draws nothing on a page with no counts (the demo)", () => {
    const { container } = draw(null);
    expect(container.innerHTML).toBe("");
  });
});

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
