/**
 * NEO-780 — an admin's "N sets to build" tile on the dashboard: an action that
 * opens /admin/sets-to-build. Nothing at zero, while the count loads, for a non-admin and in
 * the demo (no provider). The real hook reads once, and only for an admin.
 */

import { cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const query = vi.fn();
  return { admin: true, query, client: { query } };
});

vi.mock("convex/react", () => ({ useConvex: () => mocks.client }));
vi.mock("@/convex/_generated/api", () => ({ api: { setsToBuild: { setsToBuild: "setsToBuild:setsToBuild" } } }));
vi.mock("@/src/hooks/useIsAdmin", () => ({ useIsAdmin: () => ({ isAdmin: mocks.admin, isLoaded: true }) }));

import { useRealSetsToBuildCount } from "../real/useSetsToBuildCount";
import SetsToBuildTile from "./SetsToBuildTile";
import { SETS_TO_BUILD_HREF, SetsToBuildProvider, type SetsToBuildCount } from "./setsToBuild";

beforeEach(() => {
  mocks.admin = true;
  mocks.query.mockReset();
});
afterEach(cleanup);

function draw(count: SetsToBuildCount | null) {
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

  it("draws nothing without a provider (the demo)", () => {
    draw(null);
    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("the real sets-to-build count", () => {
  it("reads once for an admin and hands back the total and whether the walk stopped early", async () => {
    mocks.query.mockResolvedValue({ sets: [], total: 357, capped: true, truncated: false });
    const { result } = renderHook(() => useRealSetsToBuildCount());
    expect(result.current).toBeNull();
    await waitFor(() => expect(result.current).toEqual({ count: 357, truncated: false }));
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });

  it("never reads for anyone who is not an admin", () => {
    mocks.admin = false;
    const { result } = renderHook(() => useRealSetsToBuildCount());
    expect(result.current).toBeNull();
    expect(mocks.query).not.toHaveBeenCalled();
  });
});
