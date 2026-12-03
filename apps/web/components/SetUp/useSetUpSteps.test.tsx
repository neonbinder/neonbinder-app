/**
 * NEO-724 — Next goes to the next step that needs the admin: it passes the
 * steps the rail shows checked and lands on Build when every later step is
 * checked. Back, the URL and the rail are as they were.
 */
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { useSetUpSteps } from "./SetUpShell";
import type { SkippedSteps, StepKey } from "./steps";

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
