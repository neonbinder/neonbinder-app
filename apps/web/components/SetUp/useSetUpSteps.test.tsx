/**
 * NEO-724 — Next goes to the next step that needs the admin: it passes the
 * steps the rail shows checked and lands on Build when every later step is
 * checked. Back, the URL and the rail are as they were.
 */
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { useSetUpSteps } from "./SetUpShell";
import { nextAnnouncement, type SkippedSteps, type StepKey } from "./steps";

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
