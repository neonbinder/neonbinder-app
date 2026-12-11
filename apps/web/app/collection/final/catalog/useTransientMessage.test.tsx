import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MESSAGE_MS, useTransientMessage } from "./useTransientMessage";

describe("useTransientMessage (NEO-781)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps a said line until MESSAGE_MS and empties it exactly then", () => {
    const { result } = renderHook(() => useTransientMessage(true));

    act(() => result.current.say("Picked Baseball"));
    act(() => {
      vi.advanceTimersByTime(MESSAGE_MS - 1);
    });
    expect(result.current.message).toBe("Picked Baseball");

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current.message).toBe("");
  });

  it("clear() empties the line at once and the old timer does not fire later", () => {
    const { result } = renderHook(() => useTransientMessage(true));

    act(() => result.current.say("first"));
    act(() => result.current.clear());
    expect(result.current.message).toBe("");
    expect(vi.getTimerCount()).toBe(0);

    act(() => result.current.say("second"));
    act(() => {
      vi.advanceTimersByTime(MESSAGE_MS - 1);
    });
    expect(result.current.message).toBe("second");
  });

  it("a second say() restarts the timer from the new line", () => {
    const { result } = renderHook(() => useTransientMessage(true));

    act(() => result.current.say("one"));
    act(() => {
      vi.advanceTimersByTime(MESSAGE_MS - 1000);
    });
    act(() => result.current.say("two"));
    act(() => {
      vi.advanceTimersByTime(MESSAGE_MS - 1);
    });
    expect(result.current.message).toBe("two");

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current.message).toBe("");
  });

  it("unmounting clears the pending timer", () => {
    const { result, unmount } = renderHook(() => useTransientMessage(true));

    act(() => result.current.say("bye"));
    expect(vi.getTimerCount()).toBe(1);
    unmount();

    expect(vi.getTimerCount()).toBe(0);
  });

  it("starts empty again each time active turns on", () => {
    const { result, rerender } = renderHook(
      ({ open }) => useTransientMessage(open),
      { initialProps: { open: true } },
    );

    act(() => result.current.say("stale"));
    rerender({ open: false });
    expect(result.current.message).toBe("stale");

    rerender({ open: true });
    expect(result.current.message).toBe("");
  });
});
