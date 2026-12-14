import { describe, expect, it } from "vitest";
import { assignStableChunks } from "./stable-chunks";

const ids = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `c${from + i}`);

describe("assignStableChunks", () => {
  it("fills chunks in order, the last one short", () => {
    expect(assignStableChunks([], ids(0, 5), 2)).toEqual([["c0", "c1"], ["c2", "c3"], ["c4"]]);
  });

  it("returns the same array when nothing changed", () => {
    const first = assignStableChunks([], ids(0, 5), 2);
    expect(assignStableChunks(first, ids(0, 5), 2)).toBe(first);
  });

  it("a later page leaves every full chunk exactly as it was", () => {
    const first = assignStableChunks([], ids(0, 5), 2);
    const next = assignStableChunks(first, ids(0, 9), 2);
    expect(next.slice(0, 2)).toEqual(first.slice(0, 2));
    // The very same arrays, so a memoised request keeps its arguments.
    expect(next[0]).toBe(first[0]);
    expect(next[1]).toBe(first[1]);
    expect(next).toEqual([["c0", "c1"], ["c2", "c3"], ["c4", "c5"], ["c6", "c7"], ["c8"]]);
  });

  it("an id that sorts into the middle still joins the tail, not an earlier chunk", () => {
    const first = assignStableChunks([], ["a", "c", "e", "g"], 2);
    const next = assignStableChunks(first, ["a", "b", "c", "e", "g"], 2);
    expect(next[0]).toBe(first[0]);
    expect(next[1]).toBe(first[1]);
    expect(next).toEqual([["a", "c"], ["e", "g"], ["b"]]);
  });

  it("an id that leaves changes only its own chunk", () => {
    const first = assignStableChunks([], ids(0, 6), 2);
    const next = assignStableChunks(first, ids(0, 6).filter((id) => id !== "c2"), 2);
    expect(next).toEqual([["c0", "c1"], ["c3"], ["c4", "c5"]]);
    expect(next[0]).toBe(first[0]);
    expect(next[2]).toBe(first[2]);
  });

  it("never repeats an id", () => {
    const first = assignStableChunks([], ["a", "b", "c"], 2);
    expect(assignStableChunks(first, ["c", "c", "a"], 2)).toEqual([["a"], ["c"]]);
  });

  it("drops a chunk that empties", () => {
    const first = assignStableChunks([], ["a", "b", "c"], 2);
    expect(assignStableChunks(first, ["c"], 2)).toEqual([["c"]]);
  });
});
