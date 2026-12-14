/**
 * NEO-811 (Jason, 2026-12-13): the bar's total is fixed for the sitting and only lifted when
 * the cards counted grow past it.
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useSittingTotal } from "./run-total";

describe("useSittingTotal", () => {
  it("holds the first count for a walk of its own: finishing cards or a bulk fix never lowers it", () => {
    const view = renderHook(({ measured }) => useSittingTotal(measured), { initialProps: { measured: 10 } });
    expect(view.result.current).toBe(10);
    view.rerender({ measured: 9 });
    view.rerender({ measured: 4 });
    expect(view.result.current).toBe(10);
  });

  it("lifts it when what is counted grows, and holds the higher number", () => {
    const view = renderHook(({ measured }) => useSittingTotal(measured), { initialProps: { measured: 10 } });
    view.rerender({ measured: 13 });
    expect(view.result.current).toBe(13);
    view.rerender({ measured: 11 });
    expect(view.result.current).toBe(13);
  });

  it("keeps a run's total in the run, asking it to rise only when the count outgrows it", () => {
    const raiseTotal = vi.fn();
    const view = renderHook(({ measured, total }) => useSittingTotal(measured, { total, raiseTotal }), {
      initialProps: { measured: 8, total: 8 },
    });
    expect(view.result.current).toBe(8);
    expect(raiseTotal).not.toHaveBeenCalled();
    view.rerender({ measured: 6, total: 8 });
    expect(view.result.current).toBe(8);
    expect(raiseTotal).not.toHaveBeenCalled();
    // The bar already draws against the larger count in the render that sees it.
    view.rerender({ measured: 9, total: 8 });
    expect(view.result.current).toBe(9);
    expect(raiseTotal).toHaveBeenLastCalledWith(9);
    // The run took it: no further ask.
    act(() => view.rerender({ measured: 9, total: 9 }));
    expect(raiseTotal).toHaveBeenCalledTimes(1);
  });
});
