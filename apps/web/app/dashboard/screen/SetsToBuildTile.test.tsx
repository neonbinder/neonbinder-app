/**
 * NEO-780 — an admin's "N sets to build" tile on the dashboard: an action that
 * opens /admin/sets-to-build. Nothing at zero, for a non-admin and in the demo (no
 * provider); a blank tile while an admin's count loads (NEO-845). The real hook reads
 * once, only for an admin, and over the one-off lane, never the socket's `useConvex().query`.
 */

import { cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const query = vi.fn();
  const oneOff = vi.fn();
  return { admin: true, ready: true, query, oneOff, client: { query } };
});

vi.mock("convex/react", () => ({ useConvex: () => mocks.client }));
vi.mock("@/src/hooks/useOneOffQuery", () => {
  const lane = {
    query: (...args: unknown[]) => mocks.oneOff(...args),
    get ready() {
      return mocks.ready;
    },
  };
  return { useOneOffQuery: () => lane };
});
vi.mock("@/convex/_generated/api", () => ({ api: { setsToBuild: { setsToBuild: "setsToBuild:setsToBuild" } } }));
vi.mock("@/src/hooks/useIsAdmin", () => ({ useIsAdmin: () => ({ isAdmin: mocks.admin, isLoaded: true }) }));

import { useRealSetsToBuildCount } from "../real/useSetsToBuildCount";
import SetsToBuildTile from "./SetsToBuildTile";
import { SETS_TO_BUILD_HREF, SetsToBuildProvider, type SetsToBuildCount, type SetsToBuildLoading } from "./setsToBuild";

beforeEach(() => {
  mocks.admin = true;
  mocks.ready = true;
  mocks.query.mockReset();
  mocks.oneOff.mockReset();
});
afterEach(cleanup);

function draw(count: SetsToBuildCount | SetsToBuildLoading | null) {
  const tile = (
    <MemoryRouter>
      <SetsToBuildTile />
    </MemoryRouter>
  );
  return render(count ? <SetsToBuildProvider value={count}>{tile}</SetsToBuildProvider> : tile);
}

describe("the sets-to-build tile", () => {
  it("shows the count and opens the Sets to Build tab", () => {
    draw({ count: 12, truncated: false });
    const link = screen.getByRole("link", { name: "12 sets to build Open Sets to Build" });
    expect(link.getAttribute("href")).toBe(SETS_TO_BUILD_HREF);
    expect(link.getAttribute("href")).toBe("/admin/sets-to-build");
  });

  it("is a plain tile, not a labelled landmark", () => {
    draw({ count: 12, truncated: false });
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("says 1 set to build in the singular", () => {
    draw({ count: 1, truncated: false });
    expect(screen.getByRole("link", { name: "1 set to build Open Sets to Build" })).toBeTruthy();
  });

  it("shows the exact count with no plus when the walk finished", () => {
    draw({ count: 357, truncated: false });
    expect(screen.getByRole("link", { name: "357 sets to build Open Sets to Build" })).toBeTruthy();
  });

  it("adds a plus only when the walk stopped early", () => {
    draw({ count: 357, truncated: true });
    expect(screen.getByRole("link", { name: "357+ sets to build Open Sets to Build" })).toBeTruthy();
  });

  it("draws nothing at zero", () => {
    draw({ count: 0, truncated: false });
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("holds a blank tile's place while an admin's count loads, with nothing to read", () => {
    const { container } = draw({ loading: true });
    expect(screen.queryByRole("link")).toBeNull();
    expect(container.textContent).toBe("");
    expect(container.querySelector('[aria-hidden="true"]')).toBeTruthy();
  });

  it("draws nothing without a provider (the demo)", () => {
    draw(null);
    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("the real sets-to-build count", () => {
  it("reads once for an admin and hands back the total and whether the walk stopped early", async () => {
    mocks.oneOff.mockResolvedValue({ sets: [], total: 357, capped: true, truncated: false });
    const { result } = renderHook(() => useRealSetsToBuildCount());
    expect(result.current).toEqual({ loading: true });
    await waitFor(() => expect(result.current).toEqual({ count: 357, truncated: false }));
    expect(mocks.oneOff).toHaveBeenCalledTimes(1);
    // The walk is heavy: it never goes over the shared socket, where it would hold every subscription back.
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("holds an admin's read until the lane is ready: nothing read, still loading, then exactly one read", async () => {
    mocks.ready = false;
    mocks.oneOff.mockResolvedValue({ sets: [], total: 5, capped: false, truncated: false });
    const { result, rerender } = renderHook(() => useRealSetsToBuildCount());
    expect(result.current).toEqual({ loading: true });
    rerender();
    expect(mocks.oneOff).not.toHaveBeenCalled();
    expect(result.current).toEqual({ loading: true });
    mocks.ready = true;
    rerender();
    await waitFor(() => expect(result.current).toEqual({ count: 5, truncated: false }));
    expect(mocks.oneOff).toHaveBeenCalledTimes(1);
  });

  it("draws nothing once a read fails (the reason goes to the console)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.oneOff.mockRejectedValue(new Error("no"));
    const { result } = renderHook(() => useRealSetsToBuildCount());
    await waitFor(() => expect(result.current).toBeNull());
  });

  it("never reads for anyone who is not an admin", () => {
    mocks.admin = false;
    const { result } = renderHook(() => useRealSetsToBuildCount());
    expect(result.current).toBeNull();
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mocks.oneOff).not.toHaveBeenCalled();
  });
});
