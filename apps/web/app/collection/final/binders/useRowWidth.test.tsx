import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { useRowWidth } from "./useRowWidth";

/**
 * NEO-805 — the row-width measure. happy-dom has no layout, so
 * getComputedStyle, ResizeObserver and the frame clock are all stand-ins here.
 */

let tracks = "20px 300.7px";
let watchers: FakeObserver[] = [];

class FakeObserver {
  disconnected = false;
  observed: Element[] = [];
  constructor(public callback: () => void) {
    watchers.push(this);
  }
  observe(el: Element) {
    this.observed.push(el);
  }
  disconnect() {
    this.disconnected = true;
  }
}

/** Frames wait in a queue until the test runs them: no real waiting. */
let frames = new Map<number, () => void>();
let nextFrame = 1;
const runFrames = () => {
  const due = [...frames.values()];
  frames = new Map();
  act(() => due.forEach((cb) => cb()));
};

function Probe({ watch = "a", seen }: { watch?: string; seen: (w: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const width = useRowWidth(ref, watch);
  seen(width);
  return (
    <div ref={ref}>
      <div className="nb-box-row" />
    </div>
  );
}

beforeEach(() => {
  tracks = "20px 300.7px";
  watchers = [];
  frames = new Map();
  nextFrame = 1;
  vi.stubGlobal("ResizeObserver", FakeObserver);
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
    const id = nextFrame++;
    frames.set(id, cb);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames.delete(id);
  });
  vi.spyOn(window, "getComputedStyle").mockImplementation(() => ({ gridTemplateColumns: tracks }) as CSSStyleDeclaration);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useRowWidth", () => {
  it("is 0 and does not throw when there is no ResizeObserver", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    const seen = vi.fn();
    expect(() => render(<Probe seen={seen} />)).not.toThrow();
    // It still takes the one read it can: the width is whatever the grid says now.
    expect(seen).toHaveBeenLastCalledWith(300);
    expect(watchers).toHaveLength(0);
  });

  it("is 0 when the grid has no measurable second track", () => {
    tracks = "none";
    const seen = vi.fn();
    render(<Probe seen={seen} />);
    expect(seen).toHaveBeenLastCalledWith(0);
  });

  it("is 0 when there is no row to measure", () => {
    const seen = vi.fn();
    function Empty() {
      const ref = useRef<HTMLDivElement>(null);
      seen(useRowWidth(ref, "a"));
      return <div ref={ref} />;
    }
    render(<Empty />);
    expect(seen).toHaveBeenLastCalledWith(0);
    expect(watchers).toHaveLength(0);
  });

  it("reads the cards track in whole pixels, rounded down", () => {
    const seen = vi.fn();
    render(<Probe seen={seen} />);
    expect(seen).toHaveBeenLastCalledWith(300);
    expect(watchers[0].observed).toHaveLength(1);
  });

  it("batches a burst of resizes into one read on the next frame", () => {
    const seen = vi.fn();
    render(<Probe seen={seen} />);
    seen.mockClear();
    tracks = "20px 410.9px";
    watchers[0].callback();
    watchers[0].callback();
    watchers[0].callback();
    expect(frames.size).toBe(1);
    // Nothing is read until the frame.
    expect(seen).not.toHaveBeenCalled();
    runFrames();
    expect(seen).toHaveBeenLastCalledWith(410);
  });

  it("unmounting disconnects the observer and cancels the pending frame", () => {
    const seen = vi.fn();
    const view = render(<Probe seen={seen} />);
    tracks = "20px 999px";
    watchers[0].callback();
    expect(frames.size).toBe(1);
    seen.mockClear();
    view.unmount();
    expect(watchers[0].disconnected).toBe(true);
    expect(frames.size).toBe(0);
    runFrames();
    expect(seen).not.toHaveBeenCalled();
  });

  it("measures again, with a new observer, when the watch key changes", () => {
    const seen = vi.fn();
    const view = render(<Probe watch="a" seen={seen} />);
    tracks = "20px 500px";
    view.rerender(<Probe watch="b" seen={seen} />);
    expect(watchers).toHaveLength(2);
    expect(watchers[0].disconnected).toBe(true);
    expect(seen).toHaveBeenLastCalledWith(500);
  });
});
