/**
 * NEO-691 — the wizard's fetch driver: it starts on its own, with no Fetch step
 * on screen, asks the marketplaces' lists once, then the waiting checklist lines up to
 * three requests at a time (NEO-754), in server order, and a request that threw is not
 * asked again by itself.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import type { FetchLine, FetchStatusView } from "./setUpApi";
import { FETCH_LINES_IN_FLIGHT, useSetUpFetchDriver } from "./useSetUpFetchDriver";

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
const line = (cacheId: string, status: string, kind = "checklist", side = "bsc") => ({
  cacheId,
  kind,
  side,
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

  it("fetches the waiting checklist lines in server order, leaving options lines and done lines alone", async () => {
    const status = statusOf(line("o", "waiting", "options"), line("a", "waiting"), line("b", "waiting"), line("c", "ok"));
    renderHook(() => useSetUpFetchDriver({ setId, status, enabled: true }));
    await waitFor(() => expect(hoisted.fetchLine).toHaveBeenCalledTimes(2));
    expect(hoisted.fetchLine.mock.calls.map(([id]) => id)).toEqual(["a", "b"]);
    await act(async () => {});
    expect(hoisted.fetchLine).toHaveBeenCalledTimes(2);
  });

  it("fetches the lines the lists declared even when a side's list did not answer", async () => {
    hoisted.fetchOptions.mockImplementationOnce(() => Promise.reject(new Error("OPTIONS_DID_NOT_ANSWER")));
    const status = statusOf(line("a", "waiting"), line("b", "waiting"));
    const { result } = renderHook(() => useSetUpFetchDriver({ setId, status, enabled: true }));
    await waitFor(() => expect(result.current.listsState).toBe("failed"));
    await waitFor(() => expect(hoisted.fetchLine).toHaveBeenCalledTimes(2));
    expect(hoisted.fetchLine.mock.calls.map(([id]) => id)).toEqual(["a", "b"]);
    // The lists stay failed for the Fetch step's Try again.
    expect(result.current.listsState).toBe("failed");
  });

  describe("several lines at once (NEO-754)", () => {
    // Lines whose requests stay open until the test settles them; tracks the most ever out together.
    const hold = () => {
      const open = new Map<string, { resolve: () => void; reject: () => void }>();
      const seen = { now: 0, most: 0 };
      hoisted.fetchLine.mockImplementation((id: string) => {
        seen.now += 1;
        seen.most = Math.max(seen.most, seen.now);
        return new Promise<void>((resolve, reject) =>
          open.set(id, {
            resolve: () => {
              seen.now -= 1;
              resolve();
            },
            reject: () => {
              seen.now -= 1;
              reject(new Error("no answer"));
            },
          }),
        );
      });
      return { open, seen };
    };
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `l${i + 1}`);
    const callIds = () => hoisted.fetchLine.mock.calls.map(([id]) => id);

    it("keeps at most three in flight and starts the next as each one settles, in server order", async () => {
      expect(FETCH_LINES_IN_FLIGHT).toBe(3);
      const { open, seen } = hold();
      const status = statusOf(...ids(7).map((id) => line(id, "waiting")));
      renderHook(() => useSetUpFetchDriver({ setId, status, enabled: true }));
      await waitFor(() => expect(hoisted.fetchLine).toHaveBeenCalledTimes(3));
      expect(callIds()).toEqual(["l1", "l2", "l3"]);
      await act(async () => {});
      expect(hoisted.fetchLine).toHaveBeenCalledTimes(3);

      // A line finishing out of list order frees one place, which the next line in server order takes.
      await act(async () => open.get("l2")?.resolve());
      await waitFor(() => expect(hoisted.fetchLine).toHaveBeenCalledTimes(4));
      expect(callIds()).toEqual(["l1", "l2", "l3", "l4"]);
      await act(async () => {
        open.get("l1")?.resolve();
        open.get("l3")?.resolve();
      });
      await waitFor(() => expect(hoisted.fetchLine).toHaveBeenCalledTimes(6));
      expect(callIds()).toEqual(["l1", "l2", "l3", "l4", "l5", "l6"]);
      await act(async () => {
        for (const id of ["l4", "l5", "l6"]) open.get(id)?.resolve();
      });
      await waitFor(() => expect(hoisted.fetchLine).toHaveBeenCalledTimes(7));
      await act(async () => open.get("l7")?.resolve());
      expect(seen.most).toBe(3);
      expect(callIds()).toEqual(ids(7));
    });

    it("keeps SportLots lines to one at a time while BSC lines still reach three", async () => {
      const { open } = hold();
      const status = statusOf(
        line("s1", "waiting", "checklist", "sportlots"),
        line("s2", "waiting", "checklist", "sportlots"),
        line("b1", "waiting"),
        line("b2", "waiting"),
        line("b3", "waiting"),
      );
      renderHook(() => useSetUpFetchDriver({ setId, status, enabled: true }));
      // s1 and two BSC lines fill the three places; s2 waits for s1 though a place frees.
      await waitFor(() => expect(hoisted.fetchLine).toHaveBeenCalledTimes(3));
      expect(callIds()).toEqual(["s1", "b1", "b2"]);
      await act(async () => open.get("b1")?.resolve());
      await waitFor(() => expect(hoisted.fetchLine).toHaveBeenCalledTimes(4));
      expect(callIds()).toEqual(["s1", "b1", "b2", "b3"]);
      await act(async () => {});
      expect(callIds()).not.toContain("s2");
      await act(async () => open.get("s1")?.resolve());
      await waitFor(() => expect(callIds()).toContain("s2"));
    });

    it("still reaches three BSC lines when no SportLots line is out", async () => {
      const { seen } = hold();
      const status = statusOf(...ids(4).map((id) => line(id, "waiting")));
      renderHook(() => useSetUpFetchDriver({ setId, status, enabled: true }));
      await waitFor(() => expect(hoisted.fetchLine).toHaveBeenCalledTimes(3));
      expect(seen.most).toBe(3);
    });

    it("starts nothing new once the lists are being asked again, and lets the lines already out finish", async () => {
      const { open } = hold();
      const status = statusOf(...ids(6).map((id) => line(id, "waiting")));
      const { result } = renderHook(() => useSetUpFetchDriver({ setId, status, enabled: true }));
      await waitFor(() => expect(hoisted.fetchLine).toHaveBeenCalledTimes(3));
      let listsBack: () => void = () => {};
      hoisted.fetchOptions.mockImplementationOnce(() => new Promise<void>((resolve) => (listsBack = resolve)));
      act(() => result.current.askAgain());
      expect(result.current.listsState).toBe("running");
      await act(async () => open.get("l1")?.resolve());
      await act(async () => {});
      // The settled line's place stays empty while the lists call is out; the other two are untouched.
      expect(hoisted.fetchLine).toHaveBeenCalledTimes(3);
      await act(async () => listsBack());
      await waitFor(() => expect(result.current.listsState).toBe("done"));
      await waitFor(() => expect(hoisted.fetchLine).toHaveBeenCalledTimes(4));
      expect(callIds()).toEqual(["l1", "l2", "l3", "l4"]);
    });

    it("starts nothing after the wizard unmounts, though lines already out settle quietly", async () => {
      const { open } = hold();
      const status = statusOf(...ids(5).map((id) => line(id, "waiting")));
      const { unmount } = renderHook(() => useSetUpFetchDriver({ setId, status, enabled: true }));
      await waitFor(() => expect(hoisted.fetchLine).toHaveBeenCalledTimes(3));
      unmount();
      await act(async () => {
        for (const id of ["l1", "l2", "l3"]) open.get(id)?.resolve();
      });
      expect(hoisted.fetchLine).toHaveBeenCalledTimes(3);
    });

    it("never fetches a line twice, one the server shows as fetching or done included", async () => {
      const { open } = hold();
      const { rerender } = renderHook(
        ({ status }: { status: FetchStatusView }) => useSetUpFetchDriver({ setId, status, enabled: true }),
        { initialProps: { status: statusOf(line("a", "waiting"), line("b", "waiting")) } },
      );
      await waitFor(() => expect(hoisted.fetchLine).toHaveBeenCalledTimes(2));
      // The server list changes: "a" is still shown waiting (its write has not landed yet), "b" is fetching, "c" is new.
      rerender({ status: statusOf(line("a", "waiting"), line("b", "fetching"), line("c", "waiting"), line("d", "ok")) });
      await waitFor(() => expect(hoisted.fetchLine).toHaveBeenCalledTimes(3));
      await act(async () => {
        for (const id of ["a", "b", "c"]) open.get(id)?.resolve();
      });
      rerender({ status: statusOf(line("a", "waiting"), line("b", "waiting"), line("c", "waiting"), line("d", "ok")) });
      await act(async () => {});
      expect(callIds()).toEqual(["a", "b", "c"]);
    });

    it("does not stall the others when one line throws, and shows it as not answered", async () => {
      const { open } = hold();
      const status = statusOf(...ids(5).map((id) => line(id, "waiting")));
      const { result } = renderHook(() => useSetUpFetchDriver({ setId, status, enabled: true }));
      await waitFor(() => expect(hoisted.fetchLine).toHaveBeenCalledTimes(3));
      await act(async () => open.get("l2")?.reject());
      await waitFor(() => expect(hoisted.fetchLine).toHaveBeenCalledTimes(4));
      expect(result.current.shown(status.lines[1] as FetchLine)).toBe("failed");
      expect(result.current.shown(status.lines[0] as FetchLine)).toBe("waiting");
      await act(async () => {
        for (const id of ["l1", "l3", "l4"]) open.get(id)?.resolve();
      });
      await waitFor(() => expect(hoisted.fetchLine).toHaveBeenCalledTimes(5));
      await act(async () => open.get("l5")?.resolve());
      // The failed line is not asked again by itself.
      expect(callIds()).toEqual(ids(5));
    });

    it("retries a failed line on the admin's call, and Retry all ends once, after its last line settles", async () => {
      const { open } = hold();
      const status = statusOf(line("a", "waiting"), line("b", "waiting"), line("c", "waiting"));
      const { result } = renderHook(() => useSetUpFetchDriver({ setId, status, enabled: true }));
      await waitFor(() => expect(hoisted.fetchLine).toHaveBeenCalledTimes(3));
      await act(async () => {
        open.get("a")?.reject();
        open.get("b")?.reject();
        open.get("c")?.resolve();
      });
      await waitFor(() => expect(result.current.shown(status.lines[0] as FetchLine)).toBe("failed"));
      expect(result.current.retryingAll).toBe(false);

      act(() => result.current.retryAll());
      expect(result.current.retryingAll).toBe(true);
      await waitFor(() => expect(hoisted.fetchLine).toHaveBeenCalledTimes(4));
      expect(callIds().slice(3)).toEqual(["a"]);
      await act(async () => open.get("a")?.resolve());
      await waitFor(() => expect(hoisted.fetchLine).toHaveBeenCalledTimes(5));
      expect(result.current.retryingAll).toBe(true);
      await act(async () => open.get("b")?.resolve());
      await waitFor(() => expect(result.current.retryingAll).toBe(false));
      await act(async () => {});
      expect(hoisted.fetchLine).toHaveBeenCalledTimes(5);
    });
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

  it("starts the Base's lines only once the lists are back, and never asks the line already out again (Map Base)", async () => {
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

    // Map Base's Next: the driver asks the lists again, and the Base's lines appear while that call is out and "a" is still out.
    let listsBack: () => void = () => {};
    hoisted.fetchOptions.mockImplementationOnce(() => new Promise<void>((resolve) => (listsBack = resolve)));
    act(() => result.current.askAgain());
    rerender({ status: statusOf(line("a", "fetching"), line("base-bsc", "waiting"), line("base-sl", "waiting")) });
    await act(async () => {});
    expect(hoisted.fetchLine).toHaveBeenCalledTimes(1);
    await act(async () => listsBack());
    await waitFor(() => expect(result.current.listsState).toBe("done"));
    await waitFor(() => expect(hoisted.fetchLine).toHaveBeenCalledTimes(3));
    expect(hoisted.fetchLine.mock.calls.map(([id]) => id)).toEqual(["a", "base-bsc", "base-sl"]);
    expect(mostAtOnce).toBe(3);
    await act(async () => finishers.forEach((finish) => finish()));
    expect(hoisted.fetchLine).toHaveBeenCalledTimes(3);
  });
});
