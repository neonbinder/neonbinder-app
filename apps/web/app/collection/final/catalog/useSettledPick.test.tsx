/** NEO-781 — a pick commits once it has stood still for the delay. */

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SETTLE_MS, useSettledPick } from "./useSettledPick";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

describe("useSettledPick", () => {
  it("commits the pick after 800 ms, not before", () => {
    const commit = vi.fn();
    const { result } = renderHook(() => useSettledPick<string>(commit));
    expect(SETTLE_MS).toBe(800);
    result.current.set("a");
    wait(799);
    expect(commit).not.toHaveBeenCalled();
    wait(1);
    expect(commit).toHaveBeenCalledExactlyOnceWith("a");
  });

  it("a replacement restarts the timer and the first pick never commits", () => {
    const commit = vi.fn();
    const { result } = renderHook(() => useSettledPick<string>(commit));
    result.current.set("a");
    wait(500);
    result.current.set("b");
    wait(500);
    expect(commit).not.toHaveBeenCalled();
    wait(300);
    expect(commit).toHaveBeenCalledExactlyOnceWith("b");
    wait(5000);
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("flush commits a pending pick at once and the timer does not commit it again", () => {
    const commit = vi.fn();
    const { result } = renderHook(() => useSettledPick<string>(commit));
    result.current.set("a");
    result.current.flush();
    expect(commit).toHaveBeenCalledExactlyOnceWith("a");
    wait(5000);
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("flush with nothing pending commits nothing", () => {
    const commit = vi.fn();
    const { result } = renderHook(() => useSettledPick<string>(commit));
    result.current.flush();
    expect(commit).not.toHaveBeenCalled();
  });

  it("cancel drops the pending pick, and a later flush has nothing to commit", () => {
    const commit = vi.fn();
    const { result } = renderHook(() => useSettledPick<string>(commit));
    result.current.set("a");
    result.current.cancel();
    wait(5000);
    result.current.flush();
    expect(commit).not.toHaveBeenCalled();
  });

  it("unmounting drops the pending pick", () => {
    const commit = vi.fn();
    const { result, unmount } = renderHook(() => useSettledPick<string>(commit));
    result.current.set("a");
    unmount();
    wait(5000);
    expect(commit).not.toHaveBeenCalled();
  });

  it("commits through the latest callback, not the one the pick was set under", () => {
    const first = vi.fn();
    const second = vi.fn();
    const { result, rerender } = renderHook(({ cb }) => useSettledPick<string>(cb), { initialProps: { cb: first } });
    result.current.set("a");
    rerender({ cb: second });
    wait(800);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledExactlyOnceWith("a");
  });

  it("a shorter delay can be passed", () => {
    const commit = vi.fn();
    const { result } = renderHook(() => useSettledPick<string>(commit, 100));
    result.current.set("a");
    wait(100);
    expect(commit).toHaveBeenCalledTimes(1);
  });
});
