/**
 * NEO-691 / NEO-940 — the wizard's fetch hook. The driver itself is the server's
 * (`setUpFetchDriver.drive`, tested in `convex/setUpFetchDriver.test.ts` and
 * `convex/lib/setUp/fetchDriverLoop.test.ts`: the lists once, the lines three at a time, SportLots one
 * at a time, a request that threw not asked again). The hook asks it to start when the wizard opens,
 * once, and reads what it keeps on the run; its return shape is what the Fetch step, Map Base and the
 * page already use.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import type { FetchLine } from "./setUpApi";
import { useSetUpFetchDriver } from "./useSetUpFetchDriver";

const hoisted = vi.hoisted(() => ({
  start: vi.fn((_options?: unknown) => Promise.resolve()),
  fetchLine: vi.fn((_cacheId: string) => Promise.resolve()),
  server: undefined as unknown,
}));
const actions = vi.hoisted(() => ({ fetchLine: (cacheId: string) => hoisted.fetchLine(cacheId) }));

vi.mock("@/components/SetUp/setUpApi", () => ({
  useFetchActions: () => actions,
  useStartFetch: () => hoisted.start,
  useFetchDriverState: (_setId: string, enabled: boolean) => (enabled ? hoisted.server : undefined),
}));

const setId = "set1" as Id<"selectorOptions">;
const serverState = (patch: Partial<{ listsState: string; asks: number; settledAsk: number; retrying: boolean }> = {}) => ({
  listsState: "running",
  asks: 0,
  settledAsk: -1,
  retrying: false,
  ...patch,
});
const line = (cacheId: string, status: string) => ({ cacheId, kind: "checklist", side: "bsc", label: cacheId, status }) as unknown as FetchLine;

beforeEach(() => {
  hoisted.start.mockReset();
  hoisted.start.mockImplementation(() => Promise.resolve());
  hoisted.fetchLine.mockReset();
  hoisted.fetchLine.mockImplementation(() => Promise.resolve());
  hoisted.server = serverState();
});

describe("useSetUpFetchDriver", () => {
  it("starts the server's fetch on mount, once, whatever step is showing", async () => {
    const { result, rerender } = renderHook(() => useSetUpFetchDriver({ setId, enabled: true }));
    expect(hoisted.start).toHaveBeenCalledTimes(1);
    expect(hoisted.start).toHaveBeenCalledWith(undefined);
    rerender();
    expect(hoisted.start).toHaveBeenCalledTimes(1);
    // The lists read as running until the server says otherwise.
    expect(result.current.listsState).toBe("running");
    await act(async () => {});
    hoisted.server = serverState({ listsState: "done", settledAsk: 0 });
    rerender();
    expect(result.current.listsState).toBe("done");
    expect(result.current.settledAsk).toBe(0);
  });

  it("waits until it is enabled", () => {
    const { rerender } = renderHook(({ enabled }: { enabled: boolean }) => useSetUpFetchDriver({ setId, enabled }), {
      initialProps: { enabled: false },
    });
    expect(hoisted.start).not.toHaveBeenCalled();
    rerender({ enabled: true });
    expect(hoisted.start).toHaveBeenCalledTimes(1);
  });

  it("reads the lists as failed when the call to start did not go through, and Try again asks the lists only", async () => {
    hoisted.start.mockImplementationOnce(() => Promise.reject(new Error("offline")));
    const { result } = renderHook(() => useSetUpFetchDriver({ setId, enabled: true }));
    await waitFor(() => expect(result.current.listsState).toBe("failed"));
    act(() => result.current.askAgain());
    expect(result.current.listsState).toBe("running");
    expect(hoisted.start).toHaveBeenLastCalledWith({ listsOnly: true });
    await waitFor(() => expect(hoisted.start).toHaveBeenCalledTimes(2));
  });

  it("shows the server's lists state, ask numbers and Retry all", async () => {
    hoisted.server = serverState({ listsState: "failed", asks: 3, settledAsk: 2, retrying: true });
    const { result } = renderHook(() => useSetUpFetchDriver({ setId, enabled: true }));
    await act(async () => {});
    expect(result.current).toMatchObject({ listsState: "failed", asks: 3, settledAsk: 2, retryingAll: true });
  });

  describe("what each entry point asks of the server", () => {
    it("enter() is the plain start (an arrival), askAgain() lists only, retryAll() Retry all", async () => {
      const { result } = renderHook(() => useSetUpFetchDriver({ setId, enabled: true }));
      await act(async () => {});
      hoisted.start.mockClear();
      await act(async () => result.current.enter());
      expect(hoisted.start).toHaveBeenLastCalledWith(undefined);
      await act(async () => result.current.askAgain());
      expect(hoisted.start).toHaveBeenLastCalledWith({ listsOnly: true });
      await act(async () => result.current.retryAll());
      expect(hoisted.start).toHaveBeenLastCalledWith({ retryFailed: true });
    });

    it("keeps the same entry points from one render to the next (the Fetch step's effect depends on enter)", () => {
      const { result, rerender } = renderHook(() => useSetUpFetchDriver({ setId, enabled: true }));
      const { enter, askAgain, retryAll, retry } = result.current;
      rerender();
      expect(result.current.enter).toBe(enter);
      expect(result.current.askAgain).toBe(askAgain);
      expect(result.current.retryAll).toBe(retryAll);
      expect(result.current.retry).toBe(retry);
    });

    it("reads Retry all as under way from the press, before the server has said so", async () => {
      const { result } = renderHook(() => useSetUpFetchDriver({ setId, enabled: true }));
      await act(async () => {});
      let landed: () => void = () => {};
      hoisted.start.mockImplementationOnce(() => new Promise<void>((resolve) => (landed = resolve)));
      act(() => result.current.retryAll());
      expect(result.current.retryingAll).toBe(true);
      await act(async () => landed());
      expect(result.current.retryingAll).toBe(false);
    });

    it("a line's own Retry asks that one line, as this admin, and never throws into the page", async () => {
      hoisted.fetchLine.mockImplementationOnce(() => Promise.reject(new Error("no answer")));
      const { result } = renderHook(() => useSetUpFetchDriver({ setId, enabled: true }));
      await act(async () => result.current.retry("l1" as never));
      expect(hoisted.fetchLine).toHaveBeenCalledWith("l1");
    });
  });

  it("starts no line itself: lines waiting on the server are the driver's to ask", async () => {
    renderHook(() => useSetUpFetchDriver({ setId, enabled: true }));
    await act(async () => {});
    expect(hoisted.fetchLine).not.toHaveBeenCalled();
  });

  describe("how a line reads", () => {
    it("is its server status; a request the server never answered is stored failed", () => {
      const { result } = renderHook(() => useSetUpFetchDriver({ setId, enabled: true }));
      const { shown } = result.current;
      expect(shown(line("a", "ok"))).toBe("fetched");
      expect(shown(line("a", "failed"))).toBe("failed");
      expect(shown(line("a", "fetching"))).toBe("fetching");
      expect(shown(line("a", "waiting"))).toBe("waiting");
    });
  });
});
