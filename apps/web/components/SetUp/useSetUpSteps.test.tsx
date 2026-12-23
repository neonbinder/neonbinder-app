/**
 * NEO-724 — Next goes to the next step that needs the admin: it passes the
 * steps the rail shows checked and lands on Build when every later step is
 * checked. Back, the URL and the rail are as they were.
 */
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NEXT_BUSY_AFTER_MS, useSetUpSteps } from "./SetUpShell";
import { SET_UP_KEEP, nextAnnouncement, setsToBuildReturnPath, type SkippedSteps, type StepKey } from "./steps";

function setup(initialStep: StepKey, done: ReadonlySet<StepKey> | undefined, skipped: SkippedSteps = {}, onNext?: (k: StepKey) => void) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={[`/?step=${initialStep}`]}>{children}</MemoryRouter>
  );
  return renderHook(
    (props: { done?: ReadonlySet<StepKey> }) => ({
      steps: useSetUpSteps({ skipped, done: props.done, onNext }),
      location: useLocation(),
    }),
    { wrapper, initialProps: { done } },
  );
}

describe("useSetUpSteps Next skips checked steps (NEO-724)", () => {
  it("goes to the first following step that is not checked", () => {
    const { result } = setup("checklist", new Set<StepKey>(["checklist", "fetch", "base"]));
    act(() => result.current.steps.go.next());
    expect(result.current.steps.current).toBe("inserts");
    expect(result.current.location.search).toBe("?step=inserts");
  });

  it("passes a checked step in the middle, and a skipped step too", () => {
    const { result } = setup("fetch", new Set<StepKey>(["inserts"]), { parallels: "Not in this set" });
    act(() => result.current.steps.go.next());
    expect(result.current.steps.current).toBe("base");
    act(() => result.current.steps.go.next());
    // inserts is checked, parallels is skipped: the next that needs the admin is group.
    expect(result.current.steps.current).toBe("group");
  });

  it("lands on Build when every following step is checked", () => {
    const { result } = setup("inserts", new Set<StepKey>(["parallels", "group", "attributes", "build"]));
    act(() => result.current.steps.go.next());
    expect(result.current.steps.current).toBe("build");
  });

  it("never targets the step it leaves, even when that step is checked", () => {
    const { result } = setup("fetch", new Set<StepKey>(["fetch", "checklist"]));
    act(() => result.current.steps.go.next());
    expect(result.current.steps.current).toBe("base");
  });

  it("marks the step it leaves, as before", () => {
    const onNext = vi.fn();
    const { result } = setup("checklist", new Set<StepKey>(["fetch"]), {}, onNext);
    act(() => result.current.steps.go.next());
    expect(onNext).toHaveBeenCalledWith("checklist");
  });

  it("reads the marks as they are when Next is pressed, not when the step rendered", () => {
    const { result, rerender } = setup("checklist", new Set());
    const { go } = result.current.steps;
    rerender({ done: new Set<StepKey>(["fetch", "base"]) });
    // `go` taken from the earlier render (a step's own save finishing late) still sees the new marks.
    act(() => go.next());
    expect(result.current.steps.current).toBe("inserts");
  });

  it("with refreshDone, Next picks its target from the marks that read answers, once", async () => {
    let release: (marks: ReadonlySet<StepKey>) => void = () => {};
    const refreshDone = vi.fn(() => new Promise<ReadonlySet<StepKey>>((resolve) => (release = resolve)));
    const wrapper = ({ children }: { children: ReactNode }) => (
      <MemoryRouter initialEntries={["/?step=base"]}>{children}</MemoryRouter>
    );
    const { result } = renderHook(
      () => ({ steps: useSetUpSteps({ skipped: {}, done: new Set<StepKey>(), refreshDone }), location: useLocation() }),
      { wrapper },
    );
    act(() => result.current.steps.go.next());
    act(() => result.current.steps.go.next());
    // Nothing moved while the read was out, and the second press was ignored.
    expect(result.current.steps.current).toBe("base");
    expect(refreshDone).toHaveBeenCalledTimes(1);
    await act(async () => release(new Set<StepKey>(["inserts", "parallels"])));
    expect(result.current.steps.current).toBe("group");
  });

  describe("a Next still waiting on refreshDone", () => {
    function waiting(initialStep: StepKey) {
      let release: (marks: ReadonlySet<StepKey>) => void = () => {};
      const refreshDone = vi.fn(() => new Promise<ReadonlySet<StepKey>>((resolve) => (release = resolve)));
      const wrapper = ({ children }: { children: ReactNode }) => (
        <MemoryRouter initialEntries={["/?step=checklist", `/?step=${initialStep}`]} initialIndex={1}>
          {children}
        </MemoryRouter>
      );
      const hook = renderHook(
        () => ({
          steps: useSetUpSteps({ skipped: {}, done: new Set<StepKey>(), refreshDone }),
          location: useLocation(),
          navigate: useNavigate(),
        }),
        { wrapper },
      );
      return { ...hook, refreshDone, release: (marks: ReadonlySet<StepKey>) => release(marks) };
    }

    it("goes on when nothing else moved", async () => {
      const { result, release } = waiting("fetch");
      act(() => result.current.steps.go.next());
      await act(async () => release(new Set()));
      expect(result.current.steps.current).toBe("base");
    });

    it("drops its move when Back is pressed meanwhile", async () => {
      const { result, release } = waiting("fetch");
      act(() => result.current.steps.go.next());
      act(() => result.current.steps.go.back());
      expect(result.current.steps.current).toBe("checklist");
      await act(async () => release(new Set()));
      expect(result.current.steps.current).toBe("checklist");
    });

    it("drops its move when the admin goes to another step meanwhile (the rail's link, go.to)", async () => {
      const { result, release } = waiting("fetch");
      act(() => result.current.steps.go.next());
      act(() => result.current.steps.go.to("group"));
      await act(async () => release(new Set()));
      expect(result.current.steps.current).toBe("group");
    });

    it("drops its move when the location changes by another route (the browser's Back, a rail link)", async () => {
      const { result, release } = waiting("fetch");
      act(() => result.current.steps.go.next());
      act(() => result.current.navigate(-1));
      await act(async () => release(new Set()));
      expect(result.current.steps.current).toBe("checklist");
    });

    it("lets a Next pressed after the admin moved on go, though the first is still waiting", async () => {
      const { result, refreshDone } = waiting("fetch");
      act(() => result.current.steps.go.next());
      act(() => result.current.steps.go.to("base"));
      act(() => result.current.steps.go.next());
      expect(refreshDone).toHaveBeenCalledTimes(2);
    });
  });

  it("goes to the following step when it is given no marks (the demo)", () => {
    const { result } = setup("checklist", undefined);
    act(() => result.current.steps.go.next());
    expect(result.current.steps.current).toBe("fetch");
  });

  it("leaves Back as it was: the step before in the rail, and a pop when Next pushed from it", () => {
    const { result } = setup("checklist", new Set<StepKey>(["fetch", "base"]));
    act(() => result.current.steps.go.next());
    expect(result.current.steps.current).toBe("inserts");
    // Back is one step at a time: the step before in the rail, checked or not.
    act(() => result.current.steps.go.back());
    expect(result.current.steps.current).toBe("base");
    const pop = setup("checklist", new Set());
    act(() => pop.result.current.steps.go.next());
    expect(pop.result.current.steps.current).toBe("fetch");
    act(() => pop.result.current.steps.go.back());
    expect(pop.result.current.steps.current).toBe("checklist");
    expect(pop.result.current.location.state).toEqual(null);
  });

  it("stays on Build at the end", () => {
    const end = setup("build", new Set());
    act(() => end.result.current.steps.go.next());
    expect(end.result.current.steps.current).toBe("build");
  });
});

describe("what Next announces (NEO-724)", () => {
  it("is silent when Next moved one step and nothing was saved on the way", () => {
    expect(nextAnnouncement("checklist", "fetch", new Set(), false)).toBeNull();
    // A checked step that is not between the two says nothing.
    expect(nextAnnouncement("checklist", "fetch", new Set<StepKey>(["base"]), false)).toBeNull();
  });

  it("names the checked steps Next passed over, with the rail's step names", () => {
    expect(nextAnnouncement("checklist", "base", new Set<StepKey>(["fetch"]), false)).toBe(
      "Skipped Fetch from marketplaces, already done.",
    );
    expect(nextAnnouncement("checklist", "inserts", new Set<StepKey>(["fetch", "base"]), false)).toBe(
      "Skipped Fetch from marketplaces and Map Base, already done.",
    );
  });

  it("says Map Base saved itself, and where Next went", () => {
    expect(nextAnnouncement("base", "inserts", new Set(), true)).toBe("Base set linked. Moved on to Reconcile inserts.");
    expect(nextAnnouncement("base", "parallels", new Set<StepKey>(["inserts"]), true)).toBe(
      "Base set linked. Skipped to Reconcile parallels.",
    );
  });

  it("is left in the entry Next pushes, and only when there is something to say", () => {
    const { result } = setup("checklist", new Set<StepKey>(["fetch"]));
    act(() => result.current.steps.go.next());
    expect(result.current.location.state).toEqual({ from: "checklist", advance: true, announce: "Skipped Fetch from marketplaces, already done." });
    const quiet = setup("checklist", new Set());
    act(() => quiet.result.current.steps.go.next());
    expect(quiet.result.current.location.state).toEqual({ from: "checklist", advance: true });
    const saved = setup("base", new Set());
    act(() => saved.result.current.steps.go.next({ linkedBase: true }));
    expect(saved.result.current.location.state).toMatchObject({ announce: "Base set linked. Moved on to Reconcile inserts." });
  });

  it("ignores an event handed to it by an onClick", () => {
    const { result } = setup("base", new Set());
    act(() => (result.current.steps.go.next as (e: unknown) => void)({ type: "click" }));
    expect(result.current.location.state).toEqual({ from: "base", advance: true });
  });
});

describe("Next says it is busy once a read is slow (NEO-724, WCAG 4.1.3)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function slow(initialStep: StepKey = "fetch") {
    vi.useFakeTimers();
    let release: (marks: ReadonlySet<StepKey>) => void = () => {};
    let fail: (reason: Error) => void = () => {};
    const refreshDone = vi.fn(
      () =>
        new Promise<ReadonlySet<StepKey>>((resolve, reject) => {
          release = resolve;
          fail = reject;
        }),
    );
    const wrapper = ({ children }: { children: ReactNode }) => (
      <MemoryRouter initialEntries={["/?step=checklist", `/?step=${initialStep}`]} initialIndex={1}>
        {children}
      </MemoryRouter>
    );
    const hook = renderHook(
      () => ({
        steps: useSetUpSteps({ skipped: {}, done: new Set<StepKey>(), refreshDone }),
        navigate: useNavigate(),
      }),
      { wrapper },
    );
    return {
      ...hook,
      refreshDone,
      release: (marks: ReadonlySet<StepKey>) => release(marks),
      fail: (reason: Error) => fail(reason),
    };
  }
  const busy = (r: { current: { steps: { nextBusy: boolean } } }) => r.current.steps.nextBusy;

  it("is not busy before Next is pressed, nor for a read that answers within the delay", async () => {
    const { result, release } = slow();
    expect(busy(result)).toBe(false);
    act(() => result.current.steps.go.next());
    act(() => {
      vi.advanceTimersByTime(NEXT_BUSY_AFTER_MS - 1);
    });
    expect(busy(result)).toBe(false);
    await act(async () => release(new Set()));
    expect(result.current.steps.current).toBe("base");
    act(() => {
      vi.advanceTimersByTime(NEXT_BUSY_AFTER_MS * 2);
    });
    expect(busy(result)).toBe(false);
  });

  it("is busy once the read has waited the delay, and a second press is still ignored", () => {
    const { result, refreshDone } = slow();
    act(() => result.current.steps.go.next());
    act(() => {
      vi.advanceTimersByTime(NEXT_BUSY_AFTER_MS);
    });
    expect(busy(result)).toBe(true);
    act(() => result.current.steps.go.next());
    expect(refreshDone).toHaveBeenCalledTimes(1);
  });

  it("clears when the read answers and Next moves on", async () => {
    const { result, release } = slow();
    act(() => result.current.steps.go.next());
    act(() => {
      vi.advanceTimersByTime(NEXT_BUSY_AFTER_MS);
    });
    await act(async () => release(new Set()));
    expect(result.current.steps.current).toBe("base");
    expect(busy(result)).toBe(false);
  });

  it("clears when the read answers after the admin moved on (the move is dropped)", async () => {
    const { result, release } = slow();
    act(() => result.current.steps.go.next());
    act(() => {
      vi.advanceTimersByTime(NEXT_BUSY_AFTER_MS);
    });
    expect(busy(result)).toBe(true);
    // The step the admin moved to is not waiting on anything: its Next is not busy.
    act(() => result.current.steps.go.back());
    expect(busy(result)).toBe(false);
    await act(async () => release(new Set()));
    expect(result.current.steps.current).toBe("checklist");
    expect(busy(result)).toBe(false);
  });

  it("does not turn busy when the admin left before the delay ran out", () => {
    const { result } = slow();
    act(() => result.current.steps.go.next());
    act(() => result.current.steps.go.to("group"));
    act(() => {
      vi.advanceTimersByTime(NEXT_BUSY_AFTER_MS * 2);
    });
    expect(busy(result)).toBe(false);
  });

  it("clears when the read fails, and a later Next may try again", async () => {
    const { result, fail, refreshDone } = slow();
    // A failed read stays an unhandled rejection, as it was before this ticket (Sentry sees it); this test
    // takes the process's listeners for a moment so the runner does not count it, and reads what it leaves.
    const seen: unknown[] = [];
    const saved = process.listeners("unhandledRejection");
    process.removeAllListeners("unhandledRejection");
    process.on("unhandledRejection", (reason) => seen.push(reason));
    try {
      act(() => result.current.steps.go.next());
      act(() => {
        vi.advanceTimersByTime(NEXT_BUSY_AFTER_MS);
      });
      expect(busy(result)).toBe(true);
      await act(async () => fail(new Error("read failed")));
      expect(busy(result)).toBe(false);
      expect(result.current.steps.current).toBe("fetch");
      act(() => result.current.steps.go.next());
      expect(refreshDone).toHaveBeenCalledTimes(2);
      vi.useRealTimers();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(seen).toHaveLength(1);
    } finally {
      process.removeAllListeners("unhandledRejection");
      for (const listener of saved) process.on("unhandledRejection", listener);
    }
  });

  it("drops its timer when the page unmounts", () => {
    const { result, unmount } = slow();
    act(() => result.current.steps.go.next());
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("never goes busy without refreshDone (the demo)", () => {
    vi.useFakeTimers();
    const { result } = setup("checklist", new Set());
    act(() => result.current.steps.go.next());
    expect(vi.getTimerCount()).toBe(0);
    expect(result.current.steps.nextBusy).toBe(false);
  });
});

describe("where the wizard was opened from (NEO-872)", () => {
  it("keeps set, from and sport across a step move, and drops the rest", () => {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <MemoryRouter initialEntries={["/?set=s1&from=sets-to-build&sport=sp-bb&step=checklist&row=r1"]}>{children}</MemoryRouter>
    );
    const { result } = renderHook(() => ({ steps: useSetUpSteps({ skipped: {}, keep: SET_UP_KEEP }), location: useLocation() }), { wrapper });
    act(() => result.current.steps.go.next());
    expect(result.current.location.search).toBe("?set=s1&from=sets-to-build&sport=sp-bb&step=fetch");
  });

  it("returns only to Sets to Build, with the sport when there is one", () => {
    expect(setsToBuildReturnPath(new URLSearchParams("set=s1&from=sets-to-build"))).toBe("/catalog/sets-to-build");
    expect(setsToBuildReturnPath(new URLSearchParams("set=s1&from=sets-to-build&sport=sp-bb"))).toBe("/catalog/sets-to-build?sport=sp-bb");
    expect(setsToBuildReturnPath(new URLSearchParams("set=s1&sport=sp-bb"))).toBeUndefined();
    expect(setsToBuildReturnPath(new URLSearchParams("set=s1&from=%2Fadmin%2Fusers"))).toBeUndefined();
  });
});
