/**
 * NEO-691 — the wizard's fetch driver: it starts on its own, with no Fetch step
 * on screen, asks the marketplaces' lists once, then each waiting checklist line
 * one request at a time, and a request that threw is not asked again by itself.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import type { FetchLine, FetchStatusView } from "./setUpApi";
import { useSetUpFetchDriver } from "./useSetUpFetchDriver";

const hoisted = vi.hoisted(() => ({
  fetchOptions: vi.fn(() => Promise.resolve()),
  fetchLine: vi.fn((_cacheId: string) => Promise.resolve()),
}));
const actions = vi.hoisted(() => ({
  fetchOptions: () => hoisted.fetchOptions(),
  fetchLine: (cacheId: string) => hoisted.fetchLine(cacheId),
}));

vi.mock("@/components/SetUp/setUpApi", () => ({ useFetchActions: () => actions }));

const setId = "set1" as Id<"selectorOptions">;
const line = (cacheId: string, status: string, kind = "checklist") => ({
  cacheId,
  kind,
  side: "bsc",
  label: cacheId,
  status,
});
const statusOf = (...lines: ReturnType<typeof line>[]) => ({ lines }) as unknown as FetchStatusView;

beforeEach(() => {
  hoisted.fetchOptions.mockClear();
  hoisted.fetchLine.mockReset();
  hoisted.fetchLine.mockImplementation(() => Promise.resolve());
});

describe("useSetUpFetchDriver", () => {
  it("asks for the lists on mount, once, whatever step is showing", async () => {
    const { result, rerender } = renderHook(() => useSetUpFetchDriver({ setId, status: undefined, enabled: true }));
    expect(hoisted.fetchOptions).toHaveBeenCalledTimes(1);
    rerender();
    expect(hoisted.fetchOptions).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(result.current.listsState).toBe("done"));
  });

  it("waits until it is enabled", async () => {
    const { rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => useSetUpFetchDriver({ setId, status: undefined, enabled }),
      { initialProps: { enabled: false } },
    );
    expect(hoisted.fetchOptions).not.toHaveBeenCalled();
    rerender({ enabled: true });
    expect(hoisted.fetchOptions).toHaveBeenCalledTimes(1);
  });

  it("fetches the waiting checklist lines one at a time, in order, and leaves options lines alone", async () => {
    let finish: () => void = () => {};
    hoisted.fetchLine.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
    const status = statusOf(line("o", "waiting", "options"), line("a", "waiting"), line("b", "waiting"), line("c", "ok"));
    renderHook(() => useSetUpFetchDriver({ setId, status, enabled: true }));
    await waitFor(() => expect(hoisted.fetchLine).toHaveBeenCalledTimes(1));
    expect(hoisted.fetchLine).toHaveBeenLastCalledWith("a");
    // "a" is still in flight: "b" is not asked yet.
    await act(async () => {});
    expect(hoisted.fetchLine).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    await waitFor(() => expect(hoisted.fetchLine).toHaveBeenCalledTimes(2));
    expect(hoisted.fetchLine.mock.calls.map(([id]) => id)).toEqual(["a", "b"]);
  });

  it("shows a request that threw as not answered, and does not ask it again by itself", async () => {
    hoisted.fetchLine.mockImplementation(() => Promise.reject(new Error("no answer")));
    const status = statusOf(line("a", "waiting"));
    const { result } = renderHook(() => useSetUpFetchDriver({ setId, status, enabled: true }));
    await waitFor(() => expect(result.current.shown(status.lines[0] as FetchLine)).toBe("failed"));
    await act(async () => {});
    expect(hoisted.fetchLine).toHaveBeenCalledTimes(1);
  });
});
