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

  it("fetches the lines the lists declared even when a side's list did not answer", async () => {
    hoisted.fetchOptions.mockImplementationOnce(() => Promise.reject(new Error("OPTIONS_DID_NOT_ANSWER")));
    let finish: () => void = () => {};
    hoisted.fetchLine.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
    const status = statusOf(line("a", "waiting"), line("b", "waiting"));
    const { result } = renderHook(() => useSetUpFetchDriver({ setId, status, enabled: true }));
    await waitFor(() => expect(result.current.listsState).toBe("failed"));
    await waitFor(() => expect(hoisted.fetchLine).toHaveBeenCalledTimes(1));
    expect(hoisted.fetchLine).toHaveBeenLastCalledWith("a");
    // One at a time: "b" waits for "a", and the lists stay failed for the Fetch step's Try again.
    await act(async () => {});
    expect(hoisted.fetchLine).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    await waitFor(() => expect(hoisted.fetchLine).toHaveBeenCalledTimes(2));
    expect(hoisted.fetchLine.mock.calls.map(([id]) => id)).toEqual(["a", "b"]);
    expect(result.current.listsState).toBe("failed");
  });

  it("shows a request that threw as not answered, and does not ask it again by itself", async () => {
    hoisted.fetchLine.mockImplementation(() => Promise.reject(new Error("no answer")));
    const status = statusOf(line("a", "waiting"));
    const { result } = renderHook(() => useSetUpFetchDriver({ setId, status, enabled: true }));
    await waitFor(() => expect(result.current.shown(status.lines[0] as FetchLine)).toBe("failed"));
    await act(async () => {});
    expect(hoisted.fetchLine).toHaveBeenCalledTimes(1);
  });

  describe("coming back to the Fetch step (enter)", () => {
    it("remembers an arrival during the opening pass and asks the lists once more when it settles (NEO-718)", async () => {
      let open: () => void = () => {};
      hoisted.fetchOptions.mockImplementationOnce(() => new Promise<void>((resolve) => (open = resolve)));
      const { result } = renderHook(() => useSetUpFetchDriver({ setId, status: undefined, enabled: true }));
      act(() => result.current.enter());
      // Not asked while the opening pass is out.
      expect(hoisted.fetchOptions).toHaveBeenCalledTimes(1);
      await act(async () => open());
      await waitFor(() => expect(hoisted.fetchOptions).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(result.current.listsState).toBe("done"));
      await act(async () => {});
      expect(hoisted.fetchOptions).toHaveBeenCalledTimes(2);
    });

    it("runs the remembered arrival when the opening pass fails too", async () => {
      let fail: () => void = () => {};
      hoisted.fetchOptions.mockImplementationOnce(
        () => new Promise<void>((_resolve, reject) => (fail = () => reject(new Error("OPTIONS_DID_NOT_ANSWER")))),
      );
      const { result } = renderHook(() => useSetUpFetchDriver({ setId, status: undefined, enabled: true }));
      act(() => result.current.enter());
      expect(hoisted.fetchOptions).toHaveBeenCalledTimes(1);
      await act(async () => fail());
      await waitFor(() => expect(hoisted.fetchOptions).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(result.current.listsState).toBe("done"));
    });

    it("makes several arrivals during one run into one follow-up", async () => {
      let open: () => void = () => {};
      hoisted.fetchOptions.mockImplementationOnce(() => new Promise<void>((resolve) => (open = resolve)));
      const { result } = renderHook(() => useSetUpFetchDriver({ setId, status: undefined, enabled: true }));
      act(() => result.current.enter());
      act(() => result.current.enter());
      expect(hoisted.fetchOptions).toHaveBeenCalledTimes(1);
      await act(async () => open());
      await waitFor(() => expect(result.current.listsState).toBe("done"));
      await act(async () => {});
      expect(hoisted.fetchOptions).toHaveBeenCalledTimes(2);
    });

    it("asks the lists at once when idle, with no follow-up after", async () => {
      const { result } = renderHook(() => useSetUpFetchDriver({ setId, status: undefined, enabled: true }));
      await waitFor(() => expect(result.current.listsState).toBe("done"));
      act(() => result.current.enter());
      expect(hoisted.fetchOptions).toHaveBeenCalledTimes(2);
      expect(result.current.listsState).toBe("running");
      await waitFor(() => expect(result.current.listsState).toBe("done"));
      await act(async () => {});
      expect(hoisted.fetchOptions).toHaveBeenCalledTimes(2);
    });

    it("asks the lists again, forgets which lines threw and asks those again", async () => {
      hoisted.fetchLine.mockImplementationOnce(() => Promise.reject(new Error("no answer")));
      const status = statusOf(line("a", "waiting"));
      const { result } = renderHook(() => useSetUpFetchDriver({ setId, status, enabled: true }));
      await waitFor(() => expect(result.current.shown(status.lines[0] as FetchLine)).toBe("failed"));
      expect(hoisted.fetchLine).toHaveBeenCalledTimes(1);

      act(() => result.current.enter());
      expect(hoisted.fetchOptions).toHaveBeenCalledTimes(2);
      // The not-answered mark is cleared at once, and the line is asked again once the lists are back.
      expect(result.current.shown(status.lines[0] as FetchLine)).toBe("waiting");
      await waitFor(() => expect(hoisted.fetchLine).toHaveBeenCalledTimes(2));
      expect(hoisted.fetchLine.mock.calls.map(([id]) => id)).toEqual(["a", "a"]);
    });
  });

  it("keeps one request in flight when the lists are asked for again mid-fetch (Map Base)", async () => {
    let inFlight = 0;
    let mostAtOnce = 0;
    const finishers: Array<() => void> = [];
    hoisted.fetchLine.mockImplementation(() => {
      inFlight += 1;
      mostAtOnce = Math.max(mostAtOnce, inFlight);
      return new Promise<void>((resolve) =>
        finishers.push(() => {
          inFlight -= 1;
          resolve();
        }),
      );
    });
    const { result, rerender } = renderHook(
      ({ status }: { status: FetchStatusView }) => useSetUpFetchDriver({ setId, status, enabled: true }),
      { initialProps: { status: statusOf(line("a", "waiting")) } },
    );
    await waitFor(() => expect(hoisted.fetchLine).toHaveBeenCalledTimes(1));

    // Map Base's Next: the Base's lines appear while "a" is still out, and the driver is asked again.
    rerender({ status: statusOf(line("a", "fetching"), line("base-bsc", "waiting"), line("base-sl", "waiting")) });
    act(() => result.current.askAgain());
    await waitFor(() => expect(result.current.listsState).toBe("done"));
    await act(async () => {});
    expect(hoisted.fetchLine).toHaveBeenCalledTimes(1);

    for (const expected of [2, 3]) {
      await act(async () => finishers.shift()?.());
      await waitFor(() => expect(hoisted.fetchLine).toHaveBeenCalledTimes(expected));
    }
    expect(hoisted.fetchLine.mock.calls.map(([id]) => id)).toEqual(["a", "base-bsc", "base-sl"]);
    expect(mostAtOnce).toBe(1);
  });
});
