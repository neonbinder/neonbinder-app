/**
 * NEO-780 — the count behind an admin's "N sets to build" tile on the dashboard
 * (the tile is drawn by `AdminTiles`, tested in `AdminTiles.test.tsx`). The real hook reads
 * once, only for an admin, and over the one-off lane, never the socket's `useConvex()` client.
 */

import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const socket = vi.fn();
  const oneOff = vi.fn();
  return { admin: true, ready: true, socket, oneOff, client: { query: socket, action: socket } };
});

vi.mock("convex/react", () => ({ useConvex: () => mocks.client }));
vi.mock("@/src/hooks/useOneOffQuery", () => {
  const lane = {
    action: (...args: unknown[]) => mocks.oneOff(...args),
    get ready() {
      return mocks.ready;
    },
  };
  return { useOneOffQuery: () => lane };
});
vi.mock("@/convex/_generated/api", () => ({ api: { setsToBuild: { setsToBuild: "setsToBuild:setsToBuild" } } }));
vi.mock("@/src/hooks/useIsAdmin", () => ({ useIsAdmin: () => ({ isAdmin: mocks.admin, isLoaded: true }) }));

import { useRealSetsToBuildCount } from "../real/useSetsToBuildCount";

beforeEach(() => {
  mocks.admin = true;
  mocks.ready = true;
  mocks.socket.mockReset();
  mocks.oneOff.mockReset();
});
afterEach(cleanup);

describe("the real sets-to-build count", () => {
  it("reads once for an admin and hands back the total and whether the walk stopped early", async () => {
    mocks.oneOff.mockResolvedValue({ sets: [], total: 357, capped: true, truncated: false });
    const { result } = renderHook(() => useRealSetsToBuildCount());
    expect(result.current).toEqual({ loading: true });
    await waitFor(() => expect(result.current).toEqual({ count: 357, truncated: false }));
    expect(mocks.oneOff).toHaveBeenCalledTimes(1);
    // The walk is heavy: it never goes over the shared socket, where it would hold every subscription back.
    expect(mocks.socket).not.toHaveBeenCalled();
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
    expect(mocks.socket).not.toHaveBeenCalled();
    expect(mocks.oneOff).not.toHaveBeenCalled();
  });
});
